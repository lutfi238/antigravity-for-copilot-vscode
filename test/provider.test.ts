import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { AcpClient } from '../src/acp/client';
import { SpawnedAcpProcess } from '../src/acp/process';
import { SessionConfigOption } from '../src/acp/protocol';
import { SessionPool } from '../src/acp/sessions';
import { AgyCliStatus } from '../src/cli/status';
import { AntigravityProvider } from '../src/provider/provider';

afterEach(() => {
	vi.restoreAllMocks();
});

const SAMPLE_CONFIG: SessionConfigOption[] = [
	{
		id: 'model',
		name: 'Model',
		category: 'model',
		type: 'select',
		currentValue: 'gemini-4-neon',
		options: [
			{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
			{ value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
		],
	},
	{
		id: 'thought_level',
		name: 'Thinking Level',
		category: 'thought_level',
		type: 'select',
		currentValue: 'high',
		options: [
			{ value: 'low', name: 'Low' },
			{ value: 'medium', name: 'Medium' },
			{ value: 'high', name: 'High' },
			{ value: 'xhigh', name: 'Extra' },
		],
	},
];

function createStubAcpProcess(promptsSeen: Array<{ sessionId: string; prompt: unknown[] }>) {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const exitListeners: Array<(info: { code: number | null; signal: NodeJS.Signals | null }) => void> = [];
	const configCalls: Array<{ configId: string; value: string }> = [];
	let sessionCounter = 0;
	let buf = '';

	const write = (msg: Record<string, unknown>) => stdout.write(`${JSON.stringify(msg)}\n`);

	stdin.on('data', (chunk: Buffer | string) => {
		buf += chunk.toString('utf8');
		let idx: number;
		while ((idx = buf.indexOf('\n')) >= 0) {
			const line = buf.slice(0, idx).trim();
			buf = buf.slice(idx + 1);
			if (!line) continue;
			const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
			if (msg.method === 'initialize') {
				write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'agy', version: '1.5.21' } } });
			} else if (msg.method === 'session/new') {
				sessionCounter++;
				write({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `s-${sessionCounter}`, configOptions: SAMPLE_CONFIG } });
			} else if (msg.method === 'session/set_config_option') {
				const p = msg.params as { configId: string; value: string };
				configCalls.push(p);
				write({ jsonrpc: '2.0', id: msg.id, result: { configOptions: SAMPLE_CONFIG } });
			} else if (msg.method === 'session/prompt') {
				const p = msg.params as { sessionId: string; prompt: unknown[] };
				promptsSeen.push(p);
				write({
					jsonrpc: '2.0',
					method: 'session/update',
					params: {
						sessionId: p.sessionId,
						update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Plan it.' } },
					},
				});
				write({
					jsonrpc: '2.0',
					method: 'session/update',
					params: {
						sessionId: p.sessionId,
						update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Reply ${promptsSeen.length}` } },
					},
				});
				write({
					jsonrpc: '2.0',
					method: 'session/update',
					params: {
						sessionId: p.sessionId,
						update: { sessionUpdate: 'usage_update', used: 256, size: 1048576 },
					},
				});
				write({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
			} else if (msg.method === 'session/close') {
				write({ jsonrpc: '2.0', id: msg.id, result: {} });
			}
		}
	});

	const proc: SpawnedAcpProcess = {
		stdin,
		stdout,
		pid: 4242,
		onExit(listener) {
			exitListeners.push(listener);
		},
		async dispose() {
			stdin.end();
			stdout.end();
			for (const l of exitListeners.splice(0)) l({ code: 0, signal: null });
		},
	};
	return { proc, configCalls, getSessionCount: () => sessionCounter };
}

function token(cancelled = false): vscode.CancellationToken {
	return {
		isCancellationRequested: cancelled,
		onCancellationRequested: () => ({ dispose() {} }),
	};
}

describe('AntigravityProvider (ACP)', () => {
	it('discovers only models reported by agy models, folds tiers, and declares toolCalling=false', async () => {
		const promptsSeen: Array<{ sessionId: string; prompt: unknown[] }> = [];
		const stub = createStubAcpProcess(promptsSeen);
		const acp = new AcpClient({
			resolveCommand: () => 'agy',
			resolveDefaultCwd: () => process.cwd(),
			clientVersion: '1.0.0',
			processFactory: () => stub.proc,
		});
		const sessions = new SessionPool(acp);
		const readyStatus: AgyCliStatus = {
			state: 'ready',
			command: 'agy',
			version: '1.5.21',
			models: [
				{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
				{ id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
				{ id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
			],
		};

		const provider = new AntigravityProvider({
			acp,
			sessions,
			checkStatus: async () => readyStatus,
		});

		const offered = await provider.provideLanguageModelChatInformation({ silent: true }, token());
		expect(offered).toHaveLength(1);
		expect(offered[0].id).toBe('gemini-4-neon');
		expect(offered[0].name).toBe('Gemini 4 Neon');
		expect(offered[0].capabilities).toEqual({ toolCalling: false, imageInput: true });
		expect(offered[0].configurationSchema?.properties.reasoningEffort?.enum).toEqual(['low', 'high', 'xhigh']);

		provider.dispose();
	});

	it('returns empty models and warns only when non-silent if agy is missing or not logged in', async () => {
		const warnSpy = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as never);
		const acp = new AcpClient({
			resolveCommand: () => 'agy',
			resolveDefaultCwd: () => process.cwd(),
			clientVersion: '1.0.0',
		});
		const sessions = new SessionPool(acp);
		const provider = new AntigravityProvider({
			acp,
			sessions,
			checkStatus: async () => ({
				state: 'not_logged_in',
				command: 'agy',
				version: '1.5.21',
				message: 'Please run agy to sign in.',
			}),
		});

		expect(await provider.provideLanguageModelChatInformation({ silent: true }, token())).toEqual([]);
		expect(warnSpy).not.toHaveBeenCalled();

		expect(await provider.provideLanguageModelChatInformation({ silent: false }, token())).toEqual([]);
		expect(warnSpy).toHaveBeenCalledOnce();

		provider.dispose();
	});

	it('streams thinking, answer, and usage via ACP, ignores Copilot tools, and reuses session on turn 2', async () => {
		const promptsSeen: Array<{ sessionId: string; prompt: unknown[] }> = [];
		const stub = createStubAcpProcess(promptsSeen);
		const acp = new AcpClient({
			resolveCommand: () => 'agy',
			resolveDefaultCwd: () => process.cwd(),
			clientVersion: '1.0.0',
			processFactory: () => stub.proc,
		});
		const sessions = new SessionPool(acp);

		const provider = new AntigravityProvider({
			acp,
			sessions,
			checkStatus: async () => ({
				state: 'ready',
				command: 'agy',
				version: '1.5.21',
				models: [
					{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
					{ id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
				],
			}),
		});

		const [model] = await provider.provideLanguageModelChatInformation({ silent: true }, token());
		const turn1Parts: vscode.LanguageModelResponsePart[] = [];
		await provider.provideLanguageModelChatResponse(
			model,
			[{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('Hello')] } as never],
			{
				tools: [{ name: 'copilot_editFile', description: 'Should never be sent', inputSchema: {} }],
				modelOptions: {},
				modelConfiguration: { reasoningEffort: 'low' },
			} as never,
			{ report: (part) => turn1Parts.push(part) },
			token(),
		);

		expect(stub.configCalls).toContainEqual({ sessionId: 's-1', configId: 'thought_level', value: 'low' });
		expect(turn1Parts.some((p) => p instanceof vscode.LanguageModelThinkingPart)).toBe(true);
		expect(
			turn1Parts
				.filter((p): p is vscode.LanguageModelTextPart => p instanceof vscode.LanguageModelTextPart)
				.map((p) => p.value)
				.join(''),
		).toBe('Reply 1');
		expect(
			turn1Parts.some((p) => p instanceof vscode.LanguageModelDataPart && p.mimeType === 'usage'),
		).toBe(true);
		// Copilot tool definitions never enter the ACP prompt.
		expect(JSON.stringify(promptsSeen[0])).not.toContain('copilot_editFile');

		// Turn 2 with matching prior history reuses the existing ACP session and sends only the new user prompt.
		const turn2Parts: vscode.LanguageModelResponsePart[] = [];
		await provider.provideLanguageModelChatResponse(
			model,
			[
				{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('Hello')] } as never,
				{ role: vscode.LanguageModelChatMessageRole.Assistant, content: [new vscode.LanguageModelTextPart('Reply 1')] } as never,
				{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart('Follow-up')] } as never,
			],
			{ tools: [], modelOptions: {} } as never,
			{ report: (part) => turn2Parts.push(part) },
			token(),
		);

		expect(stub.getSessionCount()).toBe(1);
		expect(promptsSeen).toHaveLength(2);
		expect(promptsSeen[1].prompt).toEqual([{ type: 'text', text: 'Follow-up' }]);

		provider.dispose();
	});
});
