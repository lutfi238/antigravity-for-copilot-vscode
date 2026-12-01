import * as vscode from 'vscode';
import { PlanEntry, SessionUpdate, StopReason, ToolCallUpdatePayload, UsageUpdatePayload } from '../acp/protocol';

const USAGE_DATA_PART_MIME = 'usage';

/**
 * VS Code ships `LanguageModelThinkingPart` at runtime but does not declare it in
 * `@types/vscode` 1.108, so we feature-detect it and fall back to a blockquote.
 */
type VSCodeWithThinkingPart = typeof vscode & {
	LanguageModelThinkingPart?: new (
		value: string | string[],
		id?: string,
		metadata?: { readonly [key: string]: unknown },
	) => unknown;
};

export function createThinkingPart(
	value: string,
	id?: string,
	metadata?: { readonly [key: string]: unknown },
): vscode.LanguageModelResponsePart | undefined {
	const ThinkingPart = (vscode as VSCodeWithThinkingPart).LanguageModelThinkingPart;
	if (typeof ThinkingPart !== 'function') {
		return undefined;
	}
	return new ThinkingPart(value, id, metadata) as vscode.LanguageModelResponsePart;
}

export interface RenderContext {
	readonly showThinking: boolean;
	readonly progress: vscode.Progress<vscode.LanguageModelResponsePart>;
	readonly onPart?: (kind: 'thought' | 'answer' | 'tool') => void;
}

interface TrackedTool {
	title: string;
	kind?: string;
	lastStatus?: string;
}

export interface RenderState {
	thinkingOpen: boolean;
	readonly thinkingId: string;
	thoughtParts: number;
	answerChunks: number;
	toolEvents: number;
	reportedText: string;
	usage?: UsageUpdatePayload;
	readonly tools: Map<string, TrackedTool>;
}

export function newRenderState(): RenderState {
	return {
		thinkingOpen: false,
		thinkingId: `acp_${Date.now().toString(36)}`,
		thoughtParts: 0,
		answerChunks: 0,
		toolEvents: 0,
		reportedText: '',
		tools: new Map(),
	};
}

/**
 * Closes an open thinking block using VS Code's `vscode_reasoning_done` sentinel
 * so Copilot Chat separates the answer from the reasoning card.
 */
export function closeThinkingPart(
	context: Pick<RenderContext, 'progress'>,
	state: RenderState,
): void {
	if (!state.thinkingOpen) {
		return;
	}
	const done = createThinkingPart('', '', { vscode_reasoning_done: true });
	if (done) {
		context.progress.report(done);
	} else {
		context.progress.report(new vscode.LanguageModelTextPart('\n\n'));
	}
	state.thinkingOpen = false;
}

/** Renders one ACP `session/update` notification into VS Code response parts. */
export function renderSessionUpdate(
	update: SessionUpdate,
	context: RenderContext,
	state: RenderState,
): void {
	switch (update.sessionUpdate) {
		case 'agent_thought_chunk':
			renderThoughtChunk(extractText(update.content), context, state);
			return;

		case 'agent_message_chunk':
			renderMessageChunk(extractText(update.content), context, state);
			return;

		case 'tool_call':
		case 'tool_call_update':
			renderToolUpdate(update as ToolCallUpdatePayload, context, state);
			return;

		case 'plan':
			if (Array.isArray(update.entries)) {
				renderPlan(update.entries, context, state);
			}
			return;

		case 'usage_update': {
			const usageUpdate = update as UsageUpdatePayload;
			if (typeof usageUpdate.used === 'number' && typeof usageUpdate.size === 'number') {
				state.usage = {
					used: usageUpdate.used,
					size: usageUpdate.size,
					cost: usageUpdate.cost,
				};
			}
			return;
		}

		default:
			return;
	}
}

function renderThoughtChunk(text: string, context: RenderContext, state: RenderState): void {
	if (!text) {
		return;
	}
	state.thoughtParts++;
	context.onPart?.('thought');
	if (!context.showThinking) {
		return;
	}

	const thinking = createThinkingPart(text, state.thinkingId);
	if (thinking) {
		state.thinkingOpen = true;
		context.progress.report(thinking);
		return;
	}

	if (!state.thinkingOpen) {
		state.thinkingOpen = true;
		context.progress.report(new vscode.LanguageModelTextPart('> **Thinking**\n>\n> '));
	}
	context.progress.report(new vscode.LanguageModelTextPart(text.replace(/\n/g, '\n> ')));
}

function renderMessageChunk(text: string, context: RenderContext, state: RenderState): void {
	if (!text) {
		return;
	}
	closeThinkingPart(context, state);
	state.answerChunks++;
	state.reportedText += text;
	context.onPart?.('answer');
	context.progress.report(new vscode.LanguageModelTextPart(text));
}

function renderToolUpdate(
	payload: ToolCallUpdatePayload,
	context: RenderContext,
	state: RenderState,
): void {
	const existing = state.tools.get(payload.toolCallId);
	const title = cleanLabel(payload.title ?? payload.name ?? existing?.title ?? 'Antigravity tool');
	const kind = payload.kind ?? existing?.kind ?? undefined;
	const status = payload.status ?? existing?.lastStatus ?? 'in_progress';

	// Skip duplicate updates that do not change the visible status or title.
	if (existing && existing.title === title && existing.lastStatus === status) {
		return;
	}

	state.tools.set(payload.toolCallId, { title, kind, lastStatus: status });
	state.toolEvents++;
	closeThinkingPart(context, state);
	context.onPart?.('tool');

	const statusLabel = formatToolStatus(status);
	const kindSuffix = kind ? ` [${cleanLabel(kind)}]` : '';
	const prefix = state.reportedText.length > 0 && !state.reportedText.endsWith('\n') ? '\n\n' : '';
	const line = `${prefix}> _Antigravity tool: ${title}${kindSuffix} — ${statusLabel}_\n\n`;
	state.reportedText += line;
	context.progress.report(new vscode.LanguageModelTextPart(line));
}

function renderPlan(
	entries: readonly PlanEntry[],
	context: RenderContext,
	state: RenderState,
): void {
	if (entries.length === 0) {
		return;
	}
	closeThinkingPart(context, state);
	const lines = entries.map((entry) => {
		const check = entry.status === 'completed' ? 'x' : ' ';
		const suffix = entry.status === 'in_progress' ? ' _(in progress)_' : '';
		return `- [${check}] ${entry.content.trim()}${suffix}`;
	});
	const prefix = state.reportedText.length > 0 && !state.reportedText.endsWith('\n') ? '\n\n' : '';
	const block = `${prefix}**Plan**\n${lines.join('\n')}\n\n`;
	state.reportedText += block;
	context.progress.report(new vscode.LanguageModelTextPart(block));
}

/**
 * Converts official ACP `usage_update` counts into VS Code's private `usage` data part
 * so the Context Window indicator reflects tokens reported by `agy acp`.
 */
export function createUsageDataPart(
	usage: UsageUpdatePayload | undefined,
): vscode.LanguageModelDataPart | undefined {
	if (!usage || !Number.isFinite(usage.used) || usage.used <= 0) {
		return undefined;
	}
	const used = Math.max(0, Math.floor(usage.used));
	return new vscode.LanguageModelDataPart(
		new TextEncoder().encode(
			JSON.stringify({
				prompt_tokens: used,
				completion_tokens: 0,
				total_tokens: used,
			}),
		),
		USAGE_DATA_PART_MIME,
	);
}

/** Human-readable note appended when ACP finishes with a non-standard stop reason. */
export function stopReasonNote(stopReason: StopReason | undefined): string | undefined {
	switch (stopReason) {
		case 'max_tokens':
			return '\n\n_[Response truncated: Antigravity reached its token limit.]_';
		case 'max_turn_requests':
			return '\n\n_[Stopped: Antigravity reached the maximum number of agent steps for this turn.]_';
		case 'refusal':
			return '\n\n_[Antigravity declined to complete this request.]_';
		default:
			return undefined;
	}
}

function extractText(content: unknown): string {
	if (!content || typeof content !== 'object') {
		return '';
	}
	const block = content as Record<string, unknown>;
	if (block.type === 'text' && typeof block.text === 'string') {
		return block.text;
	}
	return '';
}

function cleanLabel(value: string): string {
	return value.replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
}

function formatToolStatus(status: string): string {
	switch (status) {
		case 'pending':
			return 'pending';
		case 'in_progress':
			return 'running';
		case 'completed':
			return 'completed';
		case 'failed':
			return 'failed';
		default:
			return cleanLabel(status);
	}
}
