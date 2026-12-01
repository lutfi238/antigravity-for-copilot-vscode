import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { ContentBlock, ImageContentBlock } from '../acp/protocol';

export interface ConversationTurn {
	readonly role: 'user' | 'assistant';
	readonly text: string;
	readonly images: readonly ImageContentBlock[];
}

export interface ExtractedConversation {
	readonly priorTurns: readonly ConversationTurn[];
	readonly latestUserTurn: ConversationTurn;
	/** Fingerprint of turns before the latest user message, used to match reusable ACP sessions. */
	readonly priorFingerprint?: string;
}

/**
 * Extracts user and assistant turns from VS Code's chat history.
 *
 * System messages (which carry Copilot's own tool-harness instructions), tool call parts,
 * tool result parts, and private metadata parts are deliberately omitted because `agy acp`
 * runs Antigravity's own agent loop and tools rather than acting as a proxy for Copilot tools.
 */
export function extractConversation(
	messages: readonly vscode.LanguageModelChatRequestMessage[],
): ExtractedConversation {
	const turns: ConversationTurn[] = [];

	for (const message of messages) {
		const role =
			message.role === vscode.LanguageModelChatMessageRole.User
				? 'user'
				: message.role === vscode.LanguageModelChatMessageRole.Assistant
					? 'assistant'
					: undefined;
		if (!role) {
			continue;
		}

		const textChunks: string[] = [];
		const images: ImageContentBlock[] = [];

		for (const part of message.content) {
			if (part instanceof vscode.LanguageModelTextPart) {
				if (part.value) {
					textChunks.push(part.value);
				}
			} else if (part instanceof vscode.LanguageModelDataPart) {
				if (part.mimeType.toLowerCase().startsWith('image/') && part.data.byteLength > 0) {
					images.push({
						type: 'image',
						mimeType: part.mimeType,
						data: Buffer.from(part.data).toString('base64'),
					});
				}
			}
			// Ignore LanguageModelToolCallPart, LanguageModelToolResultPart, and non-image DataParts.
		}

		const text = textChunks.join('');
		if (!text.trim() && images.length === 0) {
			continue;
		}

		turns.push({ role, text, images });
	}

	// Find the last user turn to send as the active prompt.
	let lastUserIndex = -1;
	for (let i = turns.length - 1; i >= 0; i--) {
		if (turns[i].role === 'user') {
			lastUserIndex = i;
			break;
		}
	}

	if (lastUserIndex === -1) {
		throw new Error('No user message found in the chat request.');
	}

	const priorTurns = turns.slice(0, lastUserIndex);
	const latestUserTurn = turns[lastUserIndex];
	const priorFingerprint = priorTurns.length > 0 ? fingerprintTurns(priorTurns) : undefined;

	return { priorTurns, latestUserTurn, priorFingerprint };
}

/** Deterministic SHA-256 fingerprint of conversation text turns for ACP session matching. */
export function fingerprintTurns(turns: readonly Pick<ConversationTurn, 'role' | 'text'>[]): string {
	const hash = createHash('sha256');
	for (const turn of turns) {
		hash.update(turn.role);
		hash.update('\0');
		hash.update(turn.text.trim());
		hash.update('\x1e');
	}
	return hash.digest('hex');
}

/** Builds the ACP `session/prompt` ContentBlock array for either a reused or fresh session. */
export function buildPromptBlocks(
	extracted: ExtractedConversation,
	reusedSession: boolean,
): ContentBlock[] {
	const blocks: ContentBlock[] = [];

	if (!reusedSession && extracted.priorTurns.length > 0) {
		const transcript = extracted.priorTurns
			.map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}:\n${turn.text.trim()}`)
			.join('\n\n');
		const currentText = extracted.latestUserTurn.text.trim();
		const combined = currentText
			? `Previous conversation context:\n\n${transcript}\n\nCurrent user request:\n${currentText}`
			: `Previous conversation context:\n\n${transcript}`;
		blocks.push({ type: 'text', text: combined });
	} else if (extracted.latestUserTurn.text.length > 0) {
		blocks.push({ type: 'text', text: extracted.latestUserTurn.text });
	}

	for (const image of extracted.latestUserTurn.images) {
		blocks.push(image);
	}

	if (blocks.length === 0) {
		blocks.push({ type: 'text', text: '' });
	}

	return blocks;
}
