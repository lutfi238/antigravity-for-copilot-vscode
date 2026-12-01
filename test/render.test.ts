import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { buildPromptBlocks, extractConversation } from '../src/provider/history';
import { promptForPermission } from '../src/provider/permissions';
import {
	closeThinkingPart,
	createUsageDataPart,
	newRenderState,
	renderSessionUpdate,
	stopReasonNote,
} from '../src/provider/render';

afterEach(() => {
	vi.restoreAllMocks();
});

function msg(role: number, ...content: unknown[]): vscode.LanguageModelChatRequestMessage {
	return { role, content } as vscode.LanguageModelChatRequestMessage;
}

describe('extractConversation and buildPromptBlocks', () => {
	it('strips system messages and Copilot tool call/result parts while keeping text and images', () => {
		const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
		const extracted = extractConversation([
			msg(0, new vscode.LanguageModelTextPart('Copilot system tool harness instructions')),
			msg(vscode.LanguageModelChatMessageRole.User, new vscode.LanguageModelTextPart('First question')),
			msg(
				vscode.LanguageModelChatMessageRole.Assistant,
				new vscode.LanguageModelToolCallPart('call-1', 'copilot_readFile', { path: 'a.ts' }),
				new vscode.LanguageModelTextPart('First answer'),
			),
			msg(
				vscode.LanguageModelChatMessageRole.User,
				new vscode.LanguageModelToolResultPart('call-1', [new vscode.LanguageModelTextPart('file contents')]),
			),
			msg(
				vscode.LanguageModelChatMessageRole.User,
				new vscode.LanguageModelTextPart('Look at this screenshot'),
				vscode.LanguageModelDataPart.image(png, 'image/png'),
			),
		]);

		expect(extracted.priorTurns).toHaveLength(2);
		expect(extracted.priorTurns[0].text).toBe('First question');
		expect(extracted.priorTurns[1].text).toBe('First answer');
		expect(extracted.latestUserTurn.text).toBe('Look at this screenshot');
		expect(extracted.latestUserTurn.images).toHaveLength(1);
		expect(extracted.priorFingerprint).toBeDefined();

		// Reused session sends only latest user turn + image.
		const reusedBlocks = buildPromptBlocks(extracted, true);
		expect(reusedBlocks).toHaveLength(2);
		expect(reusedBlocks[0]).toEqual({ type: 'text', text: 'Look at this screenshot' });
		expect(reusedBlocks[1]).toEqual({
			type: 'image',
			mimeType: 'image/png',
			data: Buffer.from(png).toString('base64'),
		});

		// Fresh session includes prior transcript without Copilot system or tool harness text.
		const freshBlocks = buildPromptBlocks(extracted, false);
		expect((freshBlocks[0] as { text: string }).text).toContain('First question');
		expect((freshBlocks[0] as { text: string }).text).toContain('First answer');
		expect((freshBlocks[0] as { text: string }).text).not.toContain('Copilot system');
		expect((freshBlocks[0] as { text: string }).text).not.toContain('copilot_readFile');
	});
});

describe('renderSessionUpdate', () => {
	it('renders agent_thought_chunk to native Thinking part with closing sentinel before answer', () => {
		const reported: vscode.LanguageModelResponsePart[] = [];
		const state = newRenderState();
		const ctx = { showThinking: true, progress: { report: (p: vscode.LanguageModelResponsePart) => reported.push(p) } };

		renderSessionUpdate(
			{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Step 1. ' } },
			ctx,
			state,
		);
		renderSessionUpdate(
			{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Step 2.' } },
			ctx,
			state,
		);
		renderSessionUpdate(
			{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Final answer.' } },
			ctx,
			state,
		);
		closeThinkingPart(ctx, state);

		expect(reported).toHaveLength(4);
		expect(reported[0]).toBeInstanceOf(vscode.LanguageModelThinkingPart);
		expect(reported[1]).toBeInstanceOf(vscode.LanguageModelThinkingPart);
		expect((reported[2] as unknown as { metadata: Record<string, unknown> }).metadata).toEqual({
			vscode_reasoning_done: true,
		});
		expect(reported[3]).toBeInstanceOf(vscode.LanguageModelTextPart);
		expect((reported[3] as vscode.LanguageModelTextPart).value).toBe('Final answer.');
		expect(state.thoughtParts).toBe(2);
	});

	it('hides thinking chunks when showThinking is false while still counting them', () => {
		const reported: vscode.LanguageModelResponsePart[] = [];
		const state = newRenderState();
		const ctx = { showThinking: false, progress: { report: (p: vscode.LanguageModelResponsePart) => reported.push(p) } };

		renderSessionUpdate(
			{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hidden reasoning' } },
			ctx,
			state,
		);
		renderSessionUpdate(
			{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Visible answer' } },
			ctx,
			state,
		);

		expect(state.thoughtParts).toBe(1);
		expect(reported).toHaveLength(1);
		expect((reported[0] as vscode.LanguageModelTextPart).value).toBe('Visible answer');
	});

	it('renders concise deduplicated tool status lines and plan checklists without raw inputs', () => {
		const reported: vscode.LanguageModelResponsePart[] = [];
		const state = newRenderState();
		const ctx = { showThinking: true, progress: { report: (p: vscode.LanguageModelResponsePart) => reported.push(p) } };

		renderSessionUpdate(
			{
				sessionUpdate: 'tool_call',
				toolCallId: 'tc-1',
				title: 'Read README.md',
				kind: 'read',
				status: 'in_progress',
				rawInput: { secretArg: 'must-not-render' },
			} as never,
			ctx,
			state,
		);
		// Duplicate status update should be ignored.
		renderSessionUpdate(
			{
				sessionUpdate: 'tool_call_update',
				toolCallId: 'tc-1',
				title: 'Read README.md',
				status: 'in_progress',
			},
			ctx,
			state,
		);
		renderSessionUpdate(
			{
				sessionUpdate: 'tool_call_update',
				toolCallId: 'tc-1',
				status: 'completed',
			},
			ctx,
			state,
		);
		renderSessionUpdate(
			{
				sessionUpdate: 'plan',
				entries: [
					{ content: 'Inspect files', status: 'completed' },
					{ content: 'Run tests', status: 'in_progress' },
				],
			},
			ctx,
			state,
		);

		const text = reported
			.filter((p): p is vscode.LanguageModelTextPart => p instanceof vscode.LanguageModelTextPart)
			.map((p) => p.value)
			.join('');

		expect(state.toolEvents).toBe(2);
		expect(text).toContain('Read README.md [read] — running');
		expect(text).toContain('Read README.md [read] — completed');
		expect(text).not.toContain('must-not-render');
		expect(text).toContain('- [x] Inspect files');
		expect(text).toContain('- [ ] Run tests _(in progress)_');
	});

	it('converts official ACP usage_update into VS Code usage data part and formats stop reasons', () => {
		const state = newRenderState();
		renderSessionUpdate(
			{ sessionUpdate: 'usage_update', used: 4096, size: 1048576 },
			{ showThinking: true, progress: { report() {} } },
			state,
		);

		const part = createUsageDataPart(state.usage);
		expect(part?.mimeType).toBe('usage');
		expect(JSON.parse(new TextDecoder().decode(part!.data))).toEqual({
			prompt_tokens: 4096,
			completion_tokens: 0,
			total_tokens: 4096,
		});

		expect(createUsageDataPart({ used: 0, size: 1048576 })).toBeUndefined();
		expect(stopReasonNote('max_tokens')).toContain('truncated');
		expect(stopReasonNote('refusal')).toContain('declined');
		expect(stopReasonNote('end_turn')).toBeUndefined();
	});
});

describe('promptForPermission', () => {
	it('presents modal confirmation and returns selected optionId when user chooses', async () => {
		const spy = vi.spyOn(vscode.window, 'showWarningMessage').mockImplementation((async (
			_message: unknown,
			_options: unknown,
			...items: Array<{ title: string; optionId: string }>
		) => items[0]) as never);

		const result = await promptForPermission({
			sessionId: 's1',
			toolCall: {
				toolCallId: 'tc1',
				title: 'Edit src/index.ts',
				kind: 'edit',
				locations: [{ path: '/repo/src/index.ts', line: 12 }],
			},
			options: [
				{ optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' },
				{ optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
			],
		});

		expect(spy).toHaveBeenCalledOnce();
		expect(spy.mock.calls[0][1]).toMatchObject({ modal: true });
		expect(result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow_once' } });
	});

	it('returns cancelled when user dismisses the modal dialog (never auto-approves)', async () => {
		vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as never);
		const result = await promptForPermission({
			sessionId: 's1',
			toolCall: { toolCallId: 'tc2', title: 'Run npm test', kind: 'execute' },
			options: [{ optionId: 'allow_once', name: 'Allow Once', kind: 'allow_once' }],
		});
		expect(result).toEqual({ outcome: { outcome: 'cancelled' } });
	});
});
