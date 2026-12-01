import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';

export interface SpawnedAcpProcess {
	readonly stdin: Writable;
	readonly stdout: Readable;
	readonly pid?: number;
	onExit(listener: (info: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => void): void;
	dispose(): Promise<void>;
}

export interface AgyProcessOptions {
	readonly command: string;
	readonly args?: readonly string[];
	readonly cwd: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly gracefulExitMs?: number;
}

const DEFAULT_GRACEFUL_EXIT_MS = 500;

/**
 * Spawns and supervises one `agy acp` stdio subprocess.
 *
 * - Always uses `shell: false` with an explicit argument array.
 * - Drains stderr without ever logging or buffering raw backend output.
 * - Tears down child process trees on Windows (`taskkill /T /F`) when graceful
 *   stdin EOF exit does not complete in time, preventing zombie workers.
 */
export class AgyProcess implements SpawnedAcpProcess {
	private readonly child: ChildProcessWithoutNullStreams;
	private readonly exitListeners = new Set<
		(info: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => void
	>();
	private exited = false;
	private disposing?: Promise<void>;
	private readonly gracefulExitMs: number;

	constructor(options: AgyProcessOptions) {
		this.gracefulExitMs = options.gracefulExitMs ?? DEFAULT_GRACEFUL_EXIT_MS;
		const args = options.args ? [...options.args] : ['acp'];

		this.child = spawn(options.command, args, {
			cwd: options.cwd,
			env: options.env ?? process.env,
			shell: false,
			windowsHide: true,
			stdio: ['pipe', 'pipe', 'pipe'],
		});

		// Drain stderr so backpressure never stalls the server, without recording raw output.
		this.child.stderr.resume();

		this.child.once('error', (error: NodeJS.ErrnoException) => {
			this.notifyExit({ code: null, signal: null, error });
		});

		this.child.once('exit', (code, signal) => {
			this.notifyExit({ code, signal });
		});
	}

	get stdin(): Writable {
		return this.child.stdin;
	}

	get stdout(): Readable {
		return this.child.stdout;
	}

	get pid(): number | undefined {
		return this.child.pid;
	}

	onExit(listener: (info: { code: number | null; signal: NodeJS.Signals | null; error?: Error }) => void): void {
		if (this.exited) {
			listener({ code: this.child.exitCode, signal: this.child.signalCode });
			return;
		}
		this.exitListeners.add(listener);
	}

	dispose(): Promise<void> {
		if (this.disposing) {
			return this.disposing;
		}
		this.disposing = this.shutdown();
		return this.disposing;
	}

	private async shutdown(): Promise<void> {
		if (this.exited) {
			return;
		}

		const waitForExit = new Promise<void>((resolve) => {
			if (this.exited) {
				resolve();
				return;
			}
			const done = () => resolve();
			this.exitListeners.add(done);
		});

		try {
			this.child.stdin.end();
		} catch {
			// Ignore write-after-end errors.
		}

		const graceful = await raceTimeout(waitForExit, this.gracefulExitMs);
		if (graceful || this.exited) {
			return;
		}

		this.forceKill();
		await raceTimeout(waitForExit, 1_500);
	}

	private forceKill(): void {
		if (this.exited) {
			return;
		}
		const pid = this.child.pid;
		if (process.platform === 'win32' && pid !== undefined) {
			try {
				const killer = spawn('taskkill', ['/T', '/F', '/PID', String(pid)], {
					shell: false,
					windowsHide: true,
					stdio: 'ignore',
				});
				killer.unref();
				return;
			} catch {
				// Fall through to child.kill().
			}
		}
		try {
			this.child.kill('SIGTERM');
		} catch {
			// Ignore ESRCH.
		}
		const killTimer = setTimeout(() => {
			if (!this.exited) {
				try {
					this.child.kill('SIGKILL');
				} catch {
					// Ignore ESRCH.
				}
			}
		}, 400);
		killTimer.unref?.();
	}

	private notifyExit(info: { code: number | null; signal: NodeJS.Signals | null; error?: Error }): void {
		if (this.exited) {
			return;
		}
		this.exited = true;
		for (const listener of this.exitListeners) {
			try {
				listener(info);
			} catch {
				// Ignore listener errors during exit.
			}
		}
		this.exitListeners.clear();
	}
}

function raceTimeout(promise: Promise<void>, ms: number): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => resolve(false), ms);
		timer.unref?.();
		void promise.then(() => {
			clearTimeout(timer);
			resolve(true);
		});
	});
}
