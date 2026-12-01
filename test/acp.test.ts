import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpClient } from '../src/acp/client';
import { JsonRpcConnection, JsonRpcError } from '../src/acp/jsonrpc';
import { AgyProcess, SpawnedAcpProcess } from '../src/acp/process';
import { RequestPermissionParams, SessionConfigOption, SessionUpdate } from '../src/acp/protocol';
import { SessionPool } from '../src/acp/sessions';

const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

interface FakeAgentServer {
	readonly process: SpawnedAcpProcess;
	readonly received: Array<Record<string, unknown>>;
	sendToClient(message: Record<string, unknown>): void;
	triggerExit(code?: number | null): void;
	disposed: boolean;
}

function createFakeAgent(
	onClientMessage: (msg: Record<string, unknown>, server: FakeAgentServer) => void,
): FakeAgentServer {
	const clientToAgent = new PassThrough();
	const agentToClient = new PassThrough();
	const exitListeners: Array<(info: { code: number | null; signal: NodeJS.Signals | null }) => void> = [];
	let buf = '';

	const server: FakeAgentServer = {
		received: [],
		disposed: false,
		sendToClient(message) {
			agentToClient.write(`${JSON.stringify(message)}\n`);
		},
		triggerExit(code = 0) {
			agentToClient.end();
			for (const listener of exitListeners.splice(0)) {
				listener({ code, signal: null });
			}
		},
		process: {
			stdin: clientToAgent,
			stdout: agentToClient,
			pid: 99999,
			onExit(listener) {
				exitListeners.push(listener);
			},
			async dispose() {
				server.disposed = true;
				clientToAgent.end();
				agentToClient.end();
				for (const listener of exitListeners.splice(0)) {
					listener({ code: 0, signal: null });
				}
			},
		},
	};

	clientToAgent.on('data', (chunk: Buffer | string) => {
		buf += chunk.toString('utf8');
		let idx: number;
		while ((idx = buf.indexOf('\n')) >= 0) {
			const line = buf.slice(0, idx).trim();
			buf = buf.slice(idx + 1);
			if (!line) continue;
			const msg = JSON.parse(line) as Record<string, unknown>;
			server.received.push(msg);
			onClientMessage(msg, server);
		}
	});

	return server;
}

const DEFAULT_CONFIG_OPTIONS: SessionConfigOption[] = [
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

describe('JsonRpcConnection', () => {
	it('handles chunked frames, CRLF, malformed lines, requests, notifications, and errors', async () => {
		const inbound = new PassThrough();
		const outbound = new PassThrough();
		const sent: Array<Record<string, unknown>> = [];
		outbound.on('data', (chunk) => {
			for (const line of chunk.toString('utf8').split('\n')) {
				if (line.trim()) sent.push(JSON.parse(line));
			}
		});

		const rpc = new JsonRpcConnection(inbound, outbound);
		const notifications: Array<{ method: string; params: unknown }> = [];
		rpc.onNotification((method, params) => notifications.push({ method, params }));
		rpc.onRequest(async (method) => {
			if (method === 'ping') return { pong: true };
			throw new JsonRpcError(-32601, 'Not supported');
		});

		const reqPromise = rpc.request<{ ok: boolean }>('test/call', { a: 1 });
		expect(sent[0]).toEqual({ jsonrpc: '2.0', id: 1, method: 'test/call', params: { a: 1 } });

		// Send non-JSON noise + split response across chunks with CRLF.
		inbound.write('not valid json\r\n{"jsonrpc":"2.0",');
		inbound.write('"id":1,"result":{"ok":true}}\r\n');
		await expect(reqPromise).resolves.toEqual({ ok: true });

		// Send notification + incoming request (supported and unsupported).
		inbound.write('{"jsonrpc":"2.0","method":"session/update","params":{"x":1}}\n');
		inbound.write('{"jsonrpc":"2.0","id":"srv-1","method":"ping","params":{}}\n');
		inbound.write('{"jsonrpc":"2.0","id":"srv-2","method":"fs/read_text_file","params":{}}\n');

		await new Promise((r) => setTimeout(r, 20));
		expect(notifications).toEqual([{ method: 'session/update', params: { x: 1 } }]);
		expect(sent).toContainEqual({ jsonrpc: '2.0', id: 'srv-1', result: { pong: true } });
		expect(sent).toContainEqual({
			jsonrpc: '2.0',
			id: 'srv-2',
			error: { code: -32601, message: 'Not supported' },
		});

		// Pending request rejects when stream closes.
		const pending = rpc.request('will/close');
		inbound.end();
		await expect(pending).rejects.toThrow(/closed/i);
	});
});

describe('AgyProcess lifecycle', () => {
	it('spawns cleanly without a shell and shuts down gracefully on dispose', async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-proc-test-'));
		tempDirs.push(dir);
		const scriptPath = path.join(dir, 'echo-agent.cjs');
		await fs.writeFile(
			scriptPath,
			[
				'process.stdin.setEncoding("utf8");',
				'process.stderr.write("diagnostic noise that must never appear\\n");',
				'process.stdin.on("data", (d) => {',
				'  for (const line of d.split("\\n")) {',
				'    if (!line.trim()) continue;',
				'    const m = JSON.parse(line);',
				'    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { ok: true } }) + "\\n");',
				'  }',
				'});',
				'process.stdin.on("end", () => process.exit(0));',
			].join('\n'),
			'utf8',
		);

		const proc = new AgyProcess({
			command: process.execPath,
			args: [scriptPath],
			cwd: dir,
			gracefulExitMs: 500,
		});
		const rpc = new JsonRpcConnection(proc.stdout, proc.stdin);
		await expect(rpc.request('ping')).resolves.toEqual({ ok: true });
		rpc.dispose();
		await proc.dispose();
	});

	it('force-terminates an unresponsive subprocess on dispose without hanging', async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-proc-hang-'));
		tempDirs.push(dir);
		const scriptPath = path.join(dir, 'stubborn.cjs');
		await fs.writeFile(
			scriptPath,
			'setInterval(() => {}, 10000); process.stdin.resume();',
			'utf8',
		);

		const proc = new AgyProcess({
			command: process.execPath,
			args: [scriptPath],
			cwd: dir,
			gracefulExitMs: 100,
		});
		let exited = false;
		proc.onExit(() => {
			exited = true;
		});
		await proc.dispose();
		expect(exited).toBe(true);
	});
});

describe('AcpClient and SessionPool', () => {
	it('runs initialize -> session/new -> set_config_option -> prompt, handles permission and refuses fs callbacks', async () => {
		const updates: SessionUpdate[] = [];
		const permRequests: RequestPermissionParams[] = [];

		const fake = createFakeAgent((msg, srv) => {
			if (msg.method === 'initialize') {
				srv.sendToClient({
					jsonrpc: '2.0',
					id: msg.id,
					result: { protocolVersion: 1, agentInfo: { name: 'Fake ACP', version: '1.0' } },
				});
			} else if (msg.method === 'session/new') {
				srv.sendToClient({
					jsonrpc: '2.0',
					id: msg.id,
					result: { sessionId: 'sess-1', configOptions: DEFAULT_CONFIG_OPTIONS },
				});
			} else if (msg.method === 'session/set_config_option') {
				const p = msg.params as { configId: string; value: string };
				// When switching to Claude, remove xhigh from thought_level to test live clamping!
				const nextOpts: SessionConfigOption[] = p.configId === 'model' && p.value === 'claude-opus-5-5'
					? [
						{ ...DEFAULT_CONFIG_OPTIONS[0], currentValue: 'claude-opus-5-5' },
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
							],
						},
					]
					: DEFAULT_CONFIG_OPTIONS;
				srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: { configOptions: nextOpts } });
			} else if (msg.method === 'session/prompt') {
				// Agent asks for permission AND tries an unsupported fs/read_text_file callback.
				srv.sendToClient({
					jsonrpc: '2.0',
					id: 'fs-1',
					method: 'fs/read_text_file',
					params: { path: '/etc/passwd' },
				});
				srv.sendToClient({
					jsonrpc: '2.0',
					id: 'perm-1',
					method: 'session/request_permission',
					params: {
						sessionId: 'sess-1',
						toolCall: { toolCallId: 'tc-1', title: 'Edit app.ts', kind: 'edit' },
						options: [
							{ optionId: 'allow', name: 'Allow Once', kind: 'allow_once' },
							{ optionId: 'reject', name: 'Reject', kind: 'reject_once' },
						],
					},
				});
				srv.sendToClient({
					jsonrpc: '2.0',
					method: 'session/update',
					params: {
						sessionId: 'sess-1',
						update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } },
					},
				});
				srv.sendToClient({
					jsonrpc: '2.0',
					method: 'session/update',
					params: {
						sessionId: 'sess-1',
						update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } },
					},
				});
				setTimeout(() => {
					srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
				}, 20);
			} else if (msg.method === 'session/close') {
				srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: {} });
			}
		});

		const client = new AcpClient({
			resolveCommand: () => 'agy',
			resolveDefaultCwd: () => '/workspace',
			clientVersion: '1.0.0',
			processFactory: () => fake.process,
			permissionHandler: async (params) => {
				permRequests.push(params);
				return { outcome: { outcome: 'selected', optionId: 'allow' } };
			},
		});
		const pool = new SessionPool(client);

		// Request xhigh on claude-opus-5-5 -> should clamp to 'high' based on updated configOptions!
		const acquired = await pool.acquire({
			op: 'op1',
			cwd: '/workspace',
			baseModelId: 'claude-opus-5-5',
			requestedEffort: 'xhigh',
		});
		expect(acquired.reused).toBe(false);
		expect(acquired.appliedEffort).toBe('high');

		const promptRes = await client.prompt(
			'op1',
			{ sessionId: acquired.session.sessionId, prompt: [{ type: 'text', text: 'hi' }] },
			(u) => updates.push(u),
		);
		expect(promptRes.stopReason).toBe('end_turn');
		expect(updates).toHaveLength(2);
		expect(permRequests).toHaveLength(1);

		// Verify fs/read_text_file was rejected with -32601 and permission got selected outcome.
		expect(fake.received).toContainEqual({
			jsonrpc: '2.0',
			id: 'fs-1',
			error: { code: -32601, message: 'Client method not supported: fs/read_text_file' },
		});
		expect(fake.received).toContainEqual({
			jsonrpc: '2.0',
			id: 'perm-1',
			result: { outcome: { outcome: 'selected', optionId: 'allow' } },
		});

		// Reuse session on turn 2 with matching fingerprint.
		pool.commit(acquired.session.sessionId, 'fp-turn-1');
		const acquired2 = await pool.acquire({
			op: 'op2',
			cwd: '/workspace',
			baseModelId: 'claude-opus-5-5',
			requestedEffort: 'low',
			priorFingerprint: 'fp-turn-1',
		});
		expect(acquired2.reused).toBe(true);
		expect(acquired2.session.sessionId).toBe('sess-1');
		expect(acquired2.appliedEffort).toBe('low');

		await pool.dispose();
		await client.dispose();
		expect(fake.disposed).toBe(true);
	});

	it('fails closed on session/request_permission when no handler is registered (never auto-approves)', async () => {
		const fake = createFakeAgent((msg, srv) => {
			if (msg.method === 'initialize') {
				srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
			} else if (msg.method === 'session/prompt') {
				srv.sendToClient({
					jsonrpc: '2.0',
					id: 'perm-failclosed',
					method: 'session/request_permission',
					params: {
						sessionId: 's1',
						toolCall: { toolCallId: 'tc', title: 'Run shell', kind: 'execute' },
						options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
					},
				});
				setTimeout(() => {
					srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
				}, 20);
			} else if (msg.method === 'session/close') {
				srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: {} });
			}
		});

		const client = new AcpClient({
			resolveCommand: () => 'agy',
			resolveDefaultCwd: () => '/workspace',
			clientVersion: '1.0.0',
			processFactory: () => fake.process,
		});
		await client.prompt('op', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] }, () => {});
		expect(fake.received).toContainEqual({
			jsonrpc: '2.0',
			id: 'perm-failclosed',
			result: { outcome: { outcome: 'cancelled' } },
		});
		await client.dispose();
	});

	it('sends session/cancel on abort and restarts process if server hangs past cancel timeout', async () => {
		let spawnCount = 0;
		const fakes: FakeAgentServer[] = [];
		const client = new AcpClient({
			resolveCommand: () => 'agy',
			resolveDefaultCwd: () => '/workspace',
			clientVersion: '1.0.0',
			cancelTimeoutMs: 60,
			processFactory: () => {
				spawnCount++;
				const srv = createFakeAgent((msg, s) => {
					if (msg.method === 'initialize') {
						s.sendToClient({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
					}
					// Intentionally never reply to session/prompt to test cancel timeout recycling.
				});
				fakes.push(srv);
				return srv.process;
			},
		});

		const ac = new AbortController();
		const p = client.prompt('op', { sessionId: 's-hang', prompt: [{ type: 'text', text: 'slow' }] }, () => {}, ac.signal);
		await new Promise((r) => setTimeout(r, 20));
		ac.abort();
		await expect(p).rejects.toThrow();

		expect(spawnCount).toBe(1);
		expect(fakes[0].received).toContainEqual({
			jsonrpc: '2.0',
			method: 'session/cancel',
			params: { sessionId: 's-hang' },
		});
		expect(fakes[0].disposed).toBe(true);
		await client.dispose();
	});

	it('rejects unavailable models in SessionPool instead of silently using the default model', async () => {
		const fake = createFakeAgent((msg, srv) => {
			if (msg.method === 'initialize') {
				srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
			} else if (msg.method === 'session/new') {
				srv.sendToClient({
					jsonrpc: '2.0',
					id: msg.id,
					result: { sessionId: 's-bad', configOptions: DEFAULT_CONFIG_OPTIONS },
				});
			} else if (msg.method === 'session/close') {
				srv.sendToClient({ jsonrpc: '2.0', id: msg.id, result: {} });
			}
		});

		const client = new AcpClient({
			resolveCommand: () => 'agy',
			resolveDefaultCwd: () => '/workspace',
			clientVersion: '1.0.0',
			processFactory: () => fake.process,
		});
		const pool = new SessionPool(client);

		await expect(
			pool.acquire({ op: 'op', cwd: '/workspace', baseModelId: 'gpt-oss-120b' }),
		).rejects.toThrow(/not offered/i);

		await pool.dispose();
		await client.dispose();
	});
});
