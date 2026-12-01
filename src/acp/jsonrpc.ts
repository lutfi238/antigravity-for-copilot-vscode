import { Readable, Writable } from 'node:stream';
import { JsonRpcErrorObject, JsonRpcId } from './protocol';

export class JsonRpcError extends Error {
	constructor(
		public readonly code: number,
		message: string,
		public readonly data?: unknown,
	) {
		super(message);
		this.name = 'JsonRpcError';
	}
}

export type IncomingRequestHandler = (method: string, params: unknown) => Promise<unknown>;
export type IncomingNotificationHandler = (method: string, params: unknown) => void;

interface PendingRequest {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly cleanup?: () => void;
}

interface RawMessage {
	readonly jsonrpc?: string;
	readonly id?: JsonRpcId;
	readonly method?: string;
	readonly params?: unknown;
	readonly result?: unknown;
	readonly error?: JsonRpcErrorObject;
}

const MAX_LINE_BYTES = 16 * 1024 * 1024;

/**
 * Minimal newline-delimited JSON-RPC 2.0 connection over stdio streams.
 *
 * Never logs payloads; treats malformed non-JSON lines defensively so a stray
 * banner line on stdout cannot wedge pending requests.
 */
export class JsonRpcConnection {
	private nextId = 1;
	private buffer = '';
	private closed = false;
	private readonly pending = new Map<JsonRpcId, PendingRequest>();
	private requestHandler?: IncomingRequestHandler;
	private notificationHandler?: IncomingNotificationHandler;
	private readonly closeListeners = new Set<(error?: Error) => void>();

	constructor(
		private readonly input: Readable,
		private readonly output: Writable,
	) {
		this.input.on('data', this.onData);
		this.input.once('end', () => this.handleClose(new Error('ACP connection closed.')));
		this.input.once('error', (err) => this.handleClose(err));
		this.output.on('error', (err) => this.handleClose(err));
	}

	onRequest(handler: IncomingRequestHandler): void {
		this.requestHandler = handler;
	}

	onNotification(handler: IncomingNotificationHandler): void {
		this.notificationHandler = handler;
	}

	onClose(listener: (error?: Error) => void): () => void {
		this.closeListeners.add(listener);
		return () => {
			this.closeListeners.delete(listener);
		};
	}

	get isClosed(): boolean {
		return this.closed;
	}

	request<TResult>(method: string, params?: unknown, signal?: AbortSignal): Promise<TResult> {
		if (this.closed) {
			return Promise.reject(new Error('ACP connection is closed.'));
		}
		if (signal?.aborted) {
			return Promise.reject(new Error('Request aborted.'));
		}

		const id = this.nextId++;
		return new Promise<TResult>((resolve, reject) => {
			const onAbort = () => {
				if (this.pending.delete(id)) {
					reject(new Error('Request aborted.'));
				}
			};
			signal?.addEventListener('abort', onAbort, { once: true });

			this.pending.set(id, {
				resolve: (value) => resolve(value as TResult),
				reject,
				cleanup: () => signal?.removeEventListener('abort', onAbort),
			});

			this.send({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
		});
	}

	notify(method: string, params?: unknown): void {
		if (this.closed) {
			return;
		}
		this.send({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
	}

	dispose(): void {
		this.handleClose(new Error('ACP connection disposed.'));
	}

	private send(message: Record<string, unknown>): void {
		if (this.closed) {
			return;
		}
		try {
			this.output.write(`${JSON.stringify(message)}\n`);
		} catch (error) {
			this.handleClose(error instanceof Error ? error : new Error('Failed to write to ACP stdin.'));
		}
	}

	private readonly onData = (chunk: Buffer | string): void => {
		if (this.closed) {
			return;
		}
		this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
		if (Buffer.byteLength(this.buffer, 'utf8') > MAX_LINE_BYTES && !this.buffer.includes('\n')) {
			this.handleClose(new Error('ACP frame exceeded maximum line size.'));
			return;
		}

		let newlineIndex: number;
		while ((newlineIndex = this.buffer.indexOf('\n')) >= 0) {
			const rawLine = this.buffer.slice(0, newlineIndex).replace(/\r$/, '').trim();
			this.buffer = this.buffer.slice(newlineIndex + 1);
			if (!rawLine) {
				continue;
			}
			this.handleLine(rawLine);
		}
	};

	private handleLine(line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			return;
		}
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return;
		}
		const msg = parsed as RawMessage;

		// Incoming request or notification from the agent.
		if (typeof msg.method === 'string') {
			if (msg.id !== undefined) {
				void this.dispatchRequest(msg.id, msg.method, msg.params);
			} else {
				try {
					this.notificationHandler?.(msg.method, msg.params);
				} catch {
					// Never let a listener exception tear down the stdio pump.
				}
			}
			return;
		}

		// Response to one of our outgoing requests.
		if (msg.id !== undefined) {
			const entry = this.pending.get(msg.id);
			if (!entry) {
				return;
			}
			this.pending.delete(msg.id);
			entry.cleanup?.();
			if (msg.error) {
				entry.reject(new JsonRpcError(msg.error.code, msg.error.message, msg.error.data));
			} else {
				entry.resolve(msg.result);
			}
		}
	}

	private async dispatchRequest(id: JsonRpcId, method: string, params: unknown): Promise<void> {
		if (!this.requestHandler) {
			this.send({
				jsonrpc: '2.0',
				id,
				error: { code: -32601, message: `Method not found: ${method}` },
			});
			return;
		}
		try {
			const result = await this.requestHandler(method, params);
			this.send({ jsonrpc: '2.0', id, result });
		} catch (error) {
			const rpcError = error instanceof JsonRpcError
				? { code: error.code, message: error.message }
				: { code: -32603, message: error instanceof Error ? error.message : 'Internal error' };
			this.send({ jsonrpc: '2.0', id, error: rpcError });
		}
	}

	private handleClose(error?: Error): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.input.off('data', this.onData);
		const failure = error ?? new Error('ACP connection closed.');
		for (const [, entry] of this.pending) {
			entry.cleanup?.();
			entry.reject(failure);
		}
		this.pending.clear();
		for (const listener of this.closeListeners) {
			try {
				listener(failure);
			} catch {
				// Ignore listener errors during teardown.
			}
		}
		this.closeListeners.clear();
	}
}
