import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { resolveAgyCommand } from '../src/cli/agyPath';
import { checkAgyStatus, CommandRunner, parseAgyVersion } from '../src/cli/status';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('resolveAgyCommand', () => {
	it('prefers explicit antigravity.cliPath when not default', () => {
		vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
			get: (key: string) => (key === 'cliPath' ? '/custom/bin/agy' : undefined),
		} as never);
		expect(resolveAgyCommand({ AGY_PATH: '/env/agy', LOCALAPPDATA: 'C:\\Local' }, 'win32', () => true)).toBe(
			'/custom/bin/agy',
		);
	});

	it('falls back to AGY_PATH when cliPath is default', () => {
		vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
			get: () => undefined,
		} as never);
		expect(resolveAgyCommand({ AGY_PATH: '/env/agy', LOCALAPPDATA: 'C:\\Local' }, 'win32', () => true)).toBe(
			'/env/agy',
		);
	});

	it('detects standard Windows installation path when present', () => {
		vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
			get: () => undefined,
		} as never);
		const expected = path.join('C:\\Users\\demo\\AppData\\Local', 'agy', 'bin', 'agy.EXE');
		expect(
			resolveAgyCommand({ LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' }, 'win32', (p) => p === expected),
		).toBe(expected);
	});

	it('falls back to agy on PATH when no override or Windows binary exists', () => {
		vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({
			get: () => undefined,
		} as never);
		expect(resolveAgyCommand({}, 'linux', () => false)).toBe('agy');
	});
});

describe('parseAgyVersion', () => {
	it('parses bare, prefixed, and multiline version output', () => {
		expect(parseAgyVersion('1.5.21\n')).toBe('1.5.21');
		expect(parseAgyVersion('agy 1.6.0-beta.1')).toBe('1.6.0-beta.1');
		expect(parseAgyVersion('v2.0.0')).toBe('2.0.0');
		expect(parseAgyVersion('no version here')).toBeUndefined();
	});
});

describe('checkAgyStatus', () => {
	it('reports ready with parsed models when version and models succeed', async () => {
		const runner: CommandRunner = async (_cmd, args) => {
			if (args[0] === '--version') {
				return { stdout: '1.5.21\n', stderr: '', exitCode: 0 };
			}
			return {
				stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\n',
				stderr: 'Fetching available models...\n',
				exitCode: 0,
			};
		};
		const status = await checkAgyStatus('agy', undefined, runner);
		expect(status.state).toBe('ready');
		if (status.state === 'ready') {
			expect(status.version).toBe('1.5.21');
			expect(status.models).toHaveLength(2);
			expect(status.models[0].id).toBe('gemini-4-neon-high');
		}
	});

	it('reports not_found on ENOENT', async () => {
		const runner: CommandRunner = async () => {
			const err = new Error('spawn ENOENT') as NodeJS.ErrnoException;
			err.code = 'ENOENT';
			throw err;
		};
		const status = await checkAgyStatus('missing-agy', undefined, runner);
		expect(status.state).toBe('not_found');
		expect(status.message).toContain('antigravity.cliPath');
	});

	it('classifies auth failure from stderr without leaking raw stderr', async () => {
		const runner: CommandRunner = async (_cmd, args) => {
			if (args[0] === '--version') {
				return { stdout: '1.5.21', stderr: '', exitCode: 0 };
			}
			return {
				stdout: '',
				stderr: 'Error: Not logged in. Secret debug detail ya29.secret_token_value',
				exitCode: 1,
			};
		};
		const status = await checkAgyStatus('agy', undefined, runner);
		expect(status.state).toBe('not_logged_in');
		expect(status.message).not.toContain('ya29.secret_token_value');
		expect(status.message).not.toContain('Secret debug detail');
	});

	it('treats empty model output as not_logged_in', async () => {
		const runner: CommandRunner = async (_cmd, args) => {
			if (args[0] === '--version') {
				return { stdout: '1.5.21', stderr: '', exitCode: 0 };
			}
			return { stdout: '\n', stderr: '', exitCode: 0 };
		};
		const status = await checkAgyStatus('agy', undefined, runner);
		expect(status.state).toBe('not_logged_in');
	});

	it('propagates cancellation errors without swallowing them', async () => {
		const runner: CommandRunner = async () => {
			throw new vscode.CancellationError();
		};
		await expect(checkAgyStatus('agy', undefined, runner)).rejects.toBeInstanceOf(vscode.CancellationError);
	});
});
