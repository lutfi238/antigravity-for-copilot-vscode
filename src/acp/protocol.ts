/**
 * Minimal Agent Client Protocol (ACP) v1 types aligned with the official schema
 * (`@agentclientprotocol/sdk` v2.12.0 `schema/v1/schema.json`) and observed `agy acp` frames.
 */

export const ACP_PROTOCOL_VERSION = 1;

export type JsonRpcId = number | string;

export interface JsonRpcErrorObject {
	readonly code: number;
	readonly message: string;
	readonly data?: unknown;
}

export interface InitializeParams {
	readonly protocolVersion: number;
	readonly clientCapabilities: {
		readonly fs?: {
			readonly readTextFile?: boolean;
			readonly writeTextFile?: boolean;
		};
		readonly terminal?: boolean;
	};
	readonly clientInfo: {
		readonly name: string;
		readonly version: string;
	};
}

export interface InitializeResult {
	readonly protocolVersion: number;
	readonly agentInfo?: {
		readonly name?: string;
		readonly version?: string;
	};
	readonly agentCapabilities?: {
		readonly promptCapabilities?: {
			readonly image?: boolean;
			readonly audio?: boolean;
			readonly embeddedContext?: boolean;
		};
		readonly sessionCapabilities?: {
			readonly close?: Record<string, unknown>;
			readonly resume?: Record<string, unknown>;
		};
	};
}

export interface McpServerStdio {
	readonly name: string;
	readonly command: string;
	readonly args: readonly string[];
	readonly env: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

export interface McpServerHttp {
	readonly type: 'http' | 'sse';
	readonly name: string;
	readonly url: string;
	readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>;
}

export type McpServer = McpServerStdio | McpServerHttp;

export interface NewSessionParams {
	readonly cwd: string;
	readonly mcpServers: readonly McpServer[];
}

export interface SessionConfigSelectOption {
	readonly value: string;
	readonly name: string;
	readonly description?: string | null;
}

export interface SessionConfigSelectGroup {
	readonly group: string;
	readonly name: string;
	readonly options: readonly SessionConfigSelectOption[];
}

export interface SessionConfigOption {
	readonly id: string;
	readonly name: string;
	readonly category?: string;
	readonly type: string;
	readonly currentValue?: string | boolean;
	readonly options?: ReadonlyArray<SessionConfigSelectOption | SessionConfigSelectGroup>;
}

export interface NewSessionResult {
	readonly sessionId: string;
	readonly configOptions?: readonly SessionConfigOption[];
	readonly models?: {
		readonly availableModels?: ReadonlyArray<{ readonly modelId: string; readonly name: string }>;
		readonly currentModelId?: string;
	};
}

export interface SetSessionConfigOptionParams {
	readonly sessionId: string;
	readonly configId: string;
	readonly value: string;
}

export interface SetSessionConfigOptionResult {
	readonly configOptions?: readonly SessionConfigOption[];
}

export interface CloseSessionParams {
	readonly sessionId: string;
}

export interface CancelNotificationParams {
	readonly sessionId: string;
}

export interface TextContentBlock {
	readonly type: 'text';
	readonly text: string;
}

export interface ImageContentBlock {
	readonly type: 'image';
	readonly data: string;
	readonly mimeType: string;
}

export type ContentBlock = TextContentBlock | ImageContentBlock | { readonly type: string; readonly [key: string]: unknown };

export interface PromptParams {
	readonly sessionId: string;
	readonly prompt: readonly ContentBlock[];
}

export type StopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | string;

export interface PromptResult {
	readonly stopReason: StopReason;
}

export type ToolCallStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | string;

export interface ToolCallLocation {
	readonly path: string;
	readonly line?: number | null;
}

export interface ToolCallUpdatePayload {
	readonly toolCallId: string;
	readonly title?: string | null;
	readonly name?: string | null;
	readonly kind?: string | null;
	readonly status?: ToolCallStatus | null;
	readonly locations?: readonly ToolCallLocation[] | null;
}

export interface PlanEntry {
	readonly content: string;
	readonly priority?: string;
	readonly status?: string;
}

export interface UsageUpdatePayload {
	readonly used: number;
	readonly size: number;
	readonly cost?: { readonly amount: number; readonly currency: string } | null;
}

export type SessionUpdate =
	| { readonly sessionUpdate: 'agent_message_chunk'; readonly content: ContentBlock }
	| { readonly sessionUpdate: 'agent_thought_chunk'; readonly content: ContentBlock }
	| ({ readonly sessionUpdate: 'tool_call'; readonly title: string } & ToolCallUpdatePayload)
	| ({ readonly sessionUpdate: 'tool_call_update' } & ToolCallUpdatePayload)
	| { readonly sessionUpdate: 'plan'; readonly entries: readonly PlanEntry[] }
	| ({ readonly sessionUpdate: 'usage_update' } & UsageUpdatePayload)
	| { readonly sessionUpdate: 'config_option_update'; readonly configOptions: readonly SessionConfigOption[] }
	| { readonly sessionUpdate: 'notice'; readonly severity?: string; readonly title?: string }
	| { readonly sessionUpdate: string; readonly [key: string]: unknown };

export interface SessionNotificationParams {
	readonly sessionId: string;
	readonly update: SessionUpdate;
}

export type PermissionOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string;

export interface PermissionOption {
	readonly optionId: string;
	readonly name: string;
	readonly kind: PermissionOptionKind;
}

export interface RequestPermissionParams {
	readonly sessionId: string;
	readonly toolCall: ToolCallUpdatePayload;
	readonly options: readonly PermissionOption[];
}

export type RequestPermissionOutcome =
	| { readonly outcome: 'cancelled' }
	| { readonly outcome: 'selected'; readonly optionId: string };

export interface RequestPermissionResult {
	readonly outcome: RequestPermissionOutcome;
}

/** Flattens both plain and grouped select options from a SessionConfigOption. */
export function selectOptionsOf(option: SessionConfigOption | undefined): SessionConfigSelectOption[] {
	if (!option?.options) {
		return [];
	}
	const result: SessionConfigSelectOption[] = [];
	for (const entry of option.options) {
		if ('options' in entry && Array.isArray(entry.options)) {
			result.push(...entry.options);
		} else if ('value' in entry && typeof entry.value === 'string') {
			result.push(entry);
		}
	}
	return result;
}

export function findConfigOption(
	options: readonly SessionConfigOption[] | undefined,
	categoryOrId: string,
): SessionConfigOption | undefined {
	return options?.find((opt) => opt.category === categoryOrId || opt.id === categoryOrId);
}
