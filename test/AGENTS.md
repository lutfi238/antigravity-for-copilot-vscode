# Tests

## Purpose

- Verify deterministic CLI resolution/status, model discovery/folding, JSON-RPC/ACP transport, subprocess shutdown, rendering, permission prompts, and provider behavior offline without an Extension Development Host or live Antigravity account.

## Ownership

- `cli.test.ts` covers `resolveAgyCommand`, `parseAgyVersion`, and `checkAgyStatus` (`ready`, `not_found`, `not_logged_in`, stderr redaction, cancellation).
- `models.test.ts` covers `parseAgyModelsOutput`, tier extraction, `buildCatalog` collapsing/expansion, `buildConfigurationSchema`, `clampEffort`, `resolveEffort`, and `isHiddenModel`.
- `acp.test.ts` covers `JsonRpcConnection` framing/errors/dispatch, `AgyProcess` real-Node-child spawning and forced cleanup, `AcpClient` initialization/updates/permissions/cancel-timeout recycling, and `SessionPool` validation/clamping/reuse.
- `render.test.ts` covers `extractConversation`, `buildPromptBlocks`, `renderSessionUpdate` (thinking/text/tools/plan/usage/stop reasons), and `promptForPermission` modal fail-closed behavior.
- `provider.test.ts` covers `AntigravityProvider` model discovery, `toolCalling: false`, non-ready notifications, full ACP prompt streaming, Copilot-tool omission, and multi-turn session reuse.
- `log.test.ts` covers structured log formatting and undefined-field omission.
- `agyCli.test.ts` and `agyCliIntegration.test.ts` cover bounded native web-search CLI execution and version enforcement.
- `agyImage.test.ts` and `imageArtifacts.test.ts` cover native image-generation CLI validation and local preview persistence.
- `vscode-stub.ts` supplies the runtime VS Code classes, enums, and mocked namespaces required by Vitest.

## Local Contracts

- Tests must be deterministic and offline; do not call Google, Antigravity, or the real `agy` account/backend.
- Never place credentials, tokens, or real prompt data in fixtures.
- Extend `vscode-stub.ts` with only the minimal behavior needed by tests.

## Verification

- `npm test`
- `npm run check`
