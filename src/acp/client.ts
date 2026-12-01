import { log } from '../log';
import { JsonRpcConnection, JsonRpcError } from './jsonrpc';
import { AgyProcess, SpawnedAcpProcess } from './process';
import {
	ACP_PROTOCOL_VERSION,
	CloseSessionParams,
	InitializeParams,
	InitializeResult,
	NewSessionParams,
	NewSessionResult,
	PromptParams,
	PromptResult,
	RequestPermissionParams,
	RequestPermissionResult,
	SessionNotificationParams,
	SessionUpdate,
	SetSessionConfigOptionParams,
	SetSessionConfigOptionResult,
} from './protocol';

export type PermissionHandler = (
	params: RequestPermissionParams,
) => Promise<RequestPermissionResult>;

export type SessionUpdateListener = (update: SessionUpdate) => void;

export type ProcessFactory = (options: { command: string; cwd: string }) => SpawnedAcpProcess;

export interface AcpClientOptions {
	readonly resolveCommand: () => string;
	readonly resolveDefaultCwd: () => string;
	readonly clientVersion: string;
	readonly permissionHandler?: PermissionHandler;
	readonly processFactory?: ProcessFactory;
	readonly initializeTimeoutMs?: number;
	readonly cancelTimeoutMs?: number;
}

const DEFAULT_INITIALIZE_TIMEOUT_MS = 15_000;
const DEFAULT_CANCEL_TIMEOUT_MS = 4_000;

interface ActiveRuntime {
	readonly process: SpawnedAcpProcess;
	readonly rpc: JsonRpcConnection;
	readonly initResult: InitializeResult;
}

/**
 * Manages the stdio JSON-RPC connection to a single `agy acp` subprocess.
 *
 * Lazily spawns and initializes the server on first use, dispatches `session/update`
 * notifications per session, forwards `session/request_permission` to the user without
 * ever auto-approving, and guarantees clean process shutdown on errors or disposal.
 */
export class AcpClient {
	private runtime?: ActiveRuntime;
	private starting?: Promise<ActiveRuntime>;
	private disposed = false;
	private permissionHandler?: PermissionHandler;
	private readonly updateListeners = new Map<string, SessionUpdateListener>();
	private readonly resetListeners = new Set<() => void>();
	private readonly initializeTimeoutMs: number;
	private readonly cancelTimeoutMs: number;
	private readonly processFactory: ProcessFactory;

	constructor(private readonly options: AcpClientOptions) {
		this.permissionHandler = options.permissionHandler;
		this.initializeTimeoutMs = options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS;
		this.cancelTimeoutMs = options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS;
		this.processFactory = options.processFactory ?? ((opts) => new AgyProcess(opts));
	}

	setPermissionHandler(handler: PermissionHandler): void {
		this.permissionHandler = handler;
	}

	onReset(listener: () => void): () => void {
		this.resetListeners.add(listener);
		return () => {
			this.resetListeners.delete(listener);
		};
	}

	async ensureInitialized(op: string, signal?: AbortSignal): Promise<InitializeResult> {
		const runtime = await this.getRuntime(op, signal);
		return runtime.initResult;
	}

	async newSession(op: string, params: NewSessionParams, signal?: AbortSignal): Promise<NewSessionResult> {
		const runtime = await this.getRuntime(op, signal);
		return runtime.rpc.request<NewSessionResult>('session/new', params, signal);
	}

	async setConfigOption(
		op: string,
		params: SetSessionConfigOptionParams,
		signal?: AbortSignal,
	): Promise<SetSessionConfigOptionResult> {
		const runtime = await this.getRuntime(op, signal);
		return runtime.rpc.request<SetSessionConfigOptionResult>('session/set_config_option', params, signal);
	}

	async closeSession(sessionId: string): Promise<void> {
		const runtime = this.runtime;
		if (!runtime || runtime.rpc.isClosed) {
			return;
		}
		const params: CloseSessionParams = { sessionId };
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 1_000);
		timer.unref?.();
		try {
			await runtime.rpc.request('session/close', params, controller.signal);
		} catch {
			// Best-effort cleanup; some sessions may already be closed or gone.
		} finally {
			clearTimeout(timer);
		}
	}

	cancel(sessionId: string): void {
		const runtime = this.runtime;
		if (!runtime || runtime.rpc.isClosed) {
			return;
		}
		runtime.rpc.notify('session/cancel', { sessionId });
	}

	async prompt(
		op: string,
		params: PromptParams,
		onUpdate: SessionUpdateListener,
		signal?: AbortSignal,
	): Promise<PromptResult> {
		if (signal?.aborted) {
			throw new Error('Prompt aborted.');
		}
		const runtime = await this.getRuntime(op, signal);
		this.updateListeners.set(params.sessionId, onUpdate);

		let cancelTimer: ReturnType<typeof setTimeout> | undefined;
		let cancelled = false;

		const onAbort = () => {
			if (cancelled) {
				return;
			}
			cancelled = true;
			log.info(op, 'acp session/cancel sent', { sessionId: params.sessionId });
			runtime.rpc.notify('session/cancel', { sessionId: params.sessionId });

			// If the server ignores cancellation and hangs, recycle the process so it cannot wedge.
			cancelTimer = setTimeout(() => {
				log.warn(op, 'acp cancel timed out, restarting server');
				void this.restart();
			}, this.cancelTimeoutMs);
			cancelTimer.unref?.();
		};

		signal?.addEventListener('abort', onAbort, { once: true });

		try {
			// Intentionally do NOT pass `signal` to rpc.request here so we wait for the
			// agent's cancelled PromptResult (bounded by cancelTimer) rather than abandoning
			// an in-flight turn on the shared session.
			const result = await runtime.rpc.request<PromptResult>('session/prompt', params);
			return result;
		} finally {
			if (cancelTimer !== undefined) {
				clearTimeout(cancelTimer);
			}
			signal?.removeEventListener('abort', onAbort);
			if (this.updateListeners.get(params.sessionId) === onUpdate) {
				this.updateListeners.delete(params.sessionId);
			}
		}
	}

	async restart(): Promise<void> {
		const previous = this.runtime;
		this.runtime = undefined;
		this.starting = undefined;
		this.updateListeners.clear();
		this.notifyReset();
		if (previous) {
			previous.rpc.dispose();
			await previous.process.dispose();
		}
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		await this.restart();
		this.resetListeners.clear();
	}

	private async getRuntime(op: string, signal?: AbortSignal): Promise<ActiveRuntime> {
		if (this.disposed) {
			throw new Error('ACP client has been disposed.');
		}
		if (this.runtime && !this.runtime.rpc.isClosed) {
			return this.runtime;
		}
		if (!this.starting) {
			this.starting = this.startRuntime(op).finally(() => {
				this.starting = undefined;
			});
		}
		if (!signal) {
			return this.starting;
		}
		return awaitWithAbort(this.starting, signal);
	}

	private async startRuntime(op: string): Promise<ActiveRuntime> {
		const command = this.options.resolveCommand();
		const cwd = this.options.resolveDefaultCwd();
		log.info(op, 'acp spawning server', { command });

		const proc = this.processFactory({ command, cwd });
		const rpc = new JsonRpcConnection(proc.stdout, proc.stdin);

		rpc.onNotification((method, params) => {
			if (method !== 'session/update' || !params || typeof params !== 'object') {
				return;
			}
			const notification = params as SessionNotificationParams;
			if (typeof notification.sessionId !== 'string' || !notification.update) {
				return;
			}
			const listener = this.updateListeners.get(notification.sessionId);
			listener?.(notification.update);
		});

		rpc.onRequest(async (method, params) => {
			if (method === 'session/request_permission') {
				return this.handlePermissionRequest(params as RequestPermissionParams);
			}
			// We declare fs and terminal capabilities as false; refuse unexpected client callbacks.
			throw new JsonRpcError(-32601, `Client method not supported: ${method}`);
		});

		proc.onExit((info) => {
			log.info(op, 'acp server exited', { code: info.code ?? 'none', signal: info.signal ?? 'none' });
			rpc.dispose();
			if (this.runtime?.process === proc) {
				this.runtime = undefined;
				this.updateListeners.clear();
				this.notifyReset();
			}
		});

		const initController = new AbortController();
		const initTimer = setTimeout(() => initController.abort(), this.initializeTimeoutMs);
		initTimer.unref?.();

		try {
			const initParams: InitializeParams = {
				protocolVersion: ACP_PROTOCOL_VERSION,
				clientCapabilities: {
					fs: { readTextFile: false, writeTextFile: false },
					terminal: false,
				},
				clientInfo: {
					name: 'antigravity-for-copilot',
					version: this.options.clientVersion,
				},
			};
			const initResult = await rpc.request<InitializeResult>('initialize', initParams, initController.signal);
			clearTimeout(initTimer);

			if (this.disposed) {
				rpc.dispose();
				await proc.dispose();
				throw new Error('ACP client has been disposed.');
			}

			log.info(op, 'acp initialized', {
				protocolVersion: initResult.protocolVersion,
				agentName: initResult.agentInfo?.name,
				agentVersion: initResult.agentInfo?.version,
			});

			const runtime: ActiveRuntime = { process: proc, rpc, initResult };
			this.runtime = runtime;
			return runtime;
		} catch (error) {
			clearTimeout(initTimer);
			rpc.dispose();
			await proc.dispose();
			const err = error as NodeJS.ErrnoException;
			if (err?.code === 'ENOENT') {
				throw new Error(
					`Antigravity CLI (\`agy\`) was not found at "${command}". Install the Antigravity CLI or set \`antigravity.cliPath\`.`,
				);
			}
			if (initController.signal.aborted) {
				throw new Error('Timed out initializing `agy acp`. Check that `agy` is installed and signed in.');
			}
			throw error instanceof Error ? error : new Error('Failed to initialize `agy acp`.');
		}
	}

	private async handlePermissionRequest(
		params: RequestPermissionParams,
	): Promise<RequestPermissionResult> {
		if (!this.permissionHandler) {
			// Fail closed: never auto-approve.
			return { outcome: { outcome: 'cancelled' } };
		}
		try {
			const result = await this.permissionHandler(params);
			if (!result || !result.outcome) {
				return { outcome: { outcome: 'cancelled' } };
			}
			return result;
		} catch {
			return { outcome: { outcome: 'cancelled' } };
		}
	}

	private notifyReset(): void {
		for (const listener of this.resetListeners) {
			try {
				listener();
			} catch {
				// Ignore listener errors.
			}
		}
	}
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		return Promise.reject(new Error('Request aborted.'));
	}
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(new Error('Request aborted.'));
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}
