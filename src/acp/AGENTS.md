# ACP Client

## Purpose

- Spawn the official `agy acp` binary over stdio and implement the Agent Client Protocol (ACP) v1 client lifecycle without touching Google credentials or undocumented HTTP endpoints.

## Ownership

- `protocol.ts` defines the minimal ACP v1 JSON-RPC request, response, notification, and permission types aligned with the official schema.
- `jsonrpc.ts` owns newline-delimited JSON-RPC 2.0 framing, request correlation, abort handling, and agent-to-client request dispatch.
- `process.ts` spawns `agy acp` with `shell: false`, drains stderr without logging raw backend output, and terminates process trees cleanly on dispose or failure.
- `client.ts` manages lazy initialization, `session/new`, `session/set_config_option`, `session/prompt`, `session/cancel`, `session/close`, `session/update` routing, and `session/request_permission` dispatch.
- `sessions.ts` maps stateless VS Code chat turns onto bounded LRU ACP sessions and configures model + `thought_level` options against the live `configOptions` reported by `agy acp`.

## Local Contracts

- Always spawn `agy` with `shell: false` and an explicit argument array (`['acp']`). Never pass `--dangerously-skip-permissions`.
- Declare `fs` and `terminal` client capabilities as `false` and refuse unexpected agent-to-client methods with JSON-RPC `-32601`.
- Never auto-approve `session/request_permission`; fail closed (`{ outcome: { outcome: 'cancelled' } }`) if no handler is registered or the user dismisses confirmation.
- On cancellation, send `session/cancel` and recycle the server process if it does not settle within the cancel timeout, leaving no zombie processes.
- Never log prompts, reasoning text, raw tool inputs/outputs, stderr, or credentials.

## Verification

- `npm test -- test/acp.test.ts`
- `npm run typecheck`
