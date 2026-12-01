# Provider

## Purpose

- Implement VS Code's `LanguageModelChatProvider` over `agy acp`, translating chat history into ACP turns, streaming ACP updates into Copilot Chat parts, and routing `session/request_permission` to modal VS Code confirmations.

## Ownership

- `provider.ts` orchestrates CLI status checks, model picker catalog exposure, ACP session acquisition, prompt execution, cancellation, usage reporting, and clean disposal.
- `history.ts` extracts user/assistant turns and image attachments from VS Code messages, discards Copilot system/tool parts, and computes deterministic SHA-256 history fingerprints for ACP session reuse.
- `render.ts` renders `agent_thought_chunk` (native `LanguageModelThinkingPart` + `vscode_reasoning_done` sentinel + blockquote fallback), `agent_message_chunk`, concise `tool_call`/`tool_call_update` lines, `plan` checklists, and official ACP `usage_update` data parts.
- `permissions.ts` presents `session/request_permission` callbacks in a modal VS Code warning dialog and fails closed (`cancelled`) on dismissal.

## Local Contracts

- Never forward Copilot `options.tools` to `agy acp`; declare `capabilities.toolCalling = false` honestly because Antigravity runs its own agent loop and tools.
- Never auto-approve permission requests.
- Never log prompts, reasoning text, tool inputs/outputs, stderr, or credentials.
- Pass a valid absolute workspace directory as `cwd` to `session/new`, falling back to a temporary directory cleaned up on disposal when no workspace folder is open.

## Verification

- `npm test -- test/provider.test.ts test/render.test.ts`
- `npm run typecheck`
