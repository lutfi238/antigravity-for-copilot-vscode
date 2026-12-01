import { spawn } from 'node:child_process';
import * as vscode from 'vscode';
import { DiscoveredModel, parseAgyModelsOutput } from '../models/discovery';

const VERSION_TIMEOUT_MS = 5_000;
const MODELS_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 256 * 1024;

export interface CommandRunResult {
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number | null;
}

export type CommandRunner = (
	command: string,
	args: readonly string[],
	timeoutMs: number,
	token?: vscode.CancellationToken,
) => Promise<CommandRunResult>;

export type AgyCliStatus =
	| {
		readonly state: 'ready';
		readonly command: string;
		readonly version: string;
		readonly models: readonly DiscoveredModel[];
	}
	| {
		readonly state: 'not_found';
		readonly command: string;
		readonly message: string;
	}
	| {
		readonly state: 'not_logged_in';
		readonly command: string;
		readonly version: string;
		readonly message: string;
	}
	| {
		readonly state: 'error';
		readonly command: string;
		readonly version?: string;
		readonly message: string;
	};

export function runAgySubcommand(
	command: string,
	args: readonly string[],
	timeoutMs: number,
	token?: vscode.CancellationToken,
): Promise<CommandRunResult> {
	if (token?.isCancellationRequested) {
		return Promise.reject(new vscode.CancellationError());
	}

	return new Promise<CommandRunResult>((resolve, reject) => {
		const child = spawn(command, [...args], {
			env: process.env,
			shell: false,
			windowsHide: true,
			stdio: ['ignore', 'pipe', 'pipe'],
		});

		let stdout = '';
		let stderr = '';
		let totalBytes = 0;
		let settled = false;
		let overflowed = false;

		const cleanup = () => {
			clearTimeout(timer);
			cancelSub?.dispose();
		};

		const finish = (err?: Error, result?: CommandRunResult) => {
			if (settled) {
				return;
			}
			settled = true;
			cleanup();
			if (err) {
				reject(err);
			} else if (result) {
				resolve(result);
			}
		};

		const timer = setTimeout(() => {
			child.kill();
			finish(new Error(`Timed out waiting for \`agy ${args.join(' ')}\`.`));
		}, timeoutMs);
		timer.unref?.();

		const cancelSub = token?.onCancellationRequested(() => {
			child.kill();
			finish(new vscode.CancellationError());
		});

		const append = (chunk: Buffer | string, target: 'stdout' | 'stderr') => {
			if (overflowed) {
				return;
			}
			const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
			totalBytes += Buffer.byteLength(text, 'utf8');
			if (totalBytes > MAX_OUTPUT_BYTES) {
				overflowed = true;
				child.kill();
				finish(new Error(`Output from \`agy ${args.join(' ')}\` exceeded the safety limit.`));
				return;
			}
			if (target === 'stdout') {
				stdout += text;
			} else {
				stderr += text;
			}
		};

		child.stdout.on('data', (chunk: Buffer | string) => append(chunk, 'stdout'));
		child.stderr.on('data', (chunk: Buffer | string) => append(chunk, 'stderr'));

		child.once('error', (error: NodeJS.ErrnoException) => {
			if (token?.isCancellationRequested) {
				finish(new vscode.CancellationError());
				return;
			}
			finish(error);
		});

		child.once('close', (code) => {
			if (token?.isCancellationRequested) {
				finish(new vscode.CancellationError());
				return;
			}
			finish(undefined, { stdout, stderr, exitCode: code });
		});

		if (token?.isCancellationRequested) {
			child.kill();
			finish(new vscode.CancellationError());
		}
	});
}

export function parseAgyVersion(output: string): string | undefined {
	for (const line of output.split(/\r?\n/)) {
		const match = /^(?:agy\s+|v)?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/i.exec(line.trim());
		if (match) {
			return match[1];
		}
	}
	return undefined;
}

const AUTH_ERROR_PATTERN =
	/not\s+logged\s+in|not\s+authenticated|unauthenticated|sign\s*in|log\s*in|login\s+required|no\s+credentials|missing\s+credentials|auth(?:entication)?\s+(?:required|failed|expired)|oauth|run\s+`?agy`?\s+to\s+log\s*in/i;

function looksLikeAuthFailure(text: string): boolean {
	return AUTH_ERROR_PATTERN.test(text);
}

function isEnoent(error: unknown): boolean {
	return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Checks whether the official `agy` CLI is installed, runnable, and authenticated,
 * returning the models reported by `agy models`.
 *
 * Raw stderr is inspected only to classify auth failures and is never returned or logged.
 */
export async function checkAgyStatus(
	command: string,
	token?: vscode.CancellationToken,
	runner: CommandRunner = runAgySubcommand,
): Promise<AgyCliStatus> {
	let versionResult: CommandRunResult;
	try {
		versionResult = await runner(command, ['--version'], VERSION_TIMEOUT_MS, token);
	} catch (error) {
		if (error instanceof vscode.CancellationError) {
			throw error;
		}
		if (isEnoent(error)) {
			return {
				state: 'not_found',
				command,
				message: `Antigravity CLI (\`agy\`) was not found at "${command}". Install the Antigravity CLI or set \`antigravity.cliPath\`.`,
			};
		}
		const code = (error as NodeJS.ErrnoException)?.code;
		return {
			state: 'error',
			command,
			message: code
				? `Could not run Antigravity CLI at "${command}" (${code}).`
				: `Could not check Antigravity CLI version.`,
		};
	}

	const version = parseAgyVersion(`${versionResult.stdout}\n${versionResult.stderr}`);
	if (versionResult.exitCode !== 0 || !version) {
		return {
			state: 'error',
			command,
			message: `The executable at "${command}" did not report a valid \`agy\` version. Verify \`antigravity.cliPath\`.`,
		};
	}

	let modelsResult: CommandRunResult;
	try {
		modelsResult = await runner(command, ['models'], MODELS_TIMEOUT_MS, token);
	} catch (error) {
		if (error instanceof vscode.CancellationError) {
			throw error;
		}
		if (isEnoent(error)) {
			return {
				state: 'not_found',
				command,
				message: `Antigravity CLI (\`agy\`) was not found at "${command}". Install the Antigravity CLI or set \`antigravity.cliPath\`.`,
			};
		}
		return {
			state: 'error',
			command,
			version,
			message: 'Timed out or failed while running `agy models`. Check your network connection and `agy` setup.',
		};
	}

	const models = parseAgyModelsOutput(modelsResult.stdout);
	const combinedDiagnostic = `${modelsResult.stderr}\n${modelsResult.stdout}`;

	if (modelsResult.exitCode !== 0) {
		if (looksLikeAuthFailure(combinedDiagnostic)) {
			return {
				state: 'not_logged_in',
				command,
				version,
				message: 'Antigravity CLI is installed but not signed in. Run `agy` in a terminal to sign in with your Google account, then refresh models.',
			};
		}
		return {
			state: 'error',
			command,
			version,
			message: `\`agy models\` exited with code ${modelsResult.exitCode ?? 'unknown'}. Make sure you are signed in to \`agy\` and try again.`,
		};
	}

	if (models.length === 0) {
		return {
			state: 'not_logged_in',
			command,
			version,
			message: 'Antigravity CLI returned no models. Make sure you have signed in by running `agy` in a terminal, then refresh models.',
		};
	}

	return {
		state: 'ready',
		command,
		version,
		models,
	};
}
