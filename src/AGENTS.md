# Source

## Purpose

- Own the extension runtime and coordinate the CLI, ACP client, model discovery, LanguageModelChatProvider, optional `agy` tools, and UI domains.

## Ownership

- `extension.ts` performs one-way cleanup of legacy 0.x storage keys, constructs shared ACP/session/provider services, registers commands and tools, and binds disposables to `context.subscriptions`.
- `config.ts` reads `antigravity.*` settings (`cliPath`, `reasoningEffort`, `showThinking`, `effortSelection`, `hiddenModels`) and notifies on model/CLI-affecting changes.
- `log.ts` owns structured operation logging and redaction.
- `timing.ts` records ACP generation phase milestones and terminal summaries using monotonic time and fixed phase names.
- `cli/agyPath.ts` resolves the `agy` binary path (`antigravity.cliPath`, `AGY_PATH`, standard Windows `%LOCALAPPDATA%\agy\bin\agy.EXE`, or `PATH`).
- `cli/status.ts` runs `agy --version` and `agy models` (`shell: false`) to classify CLI readiness without exposing raw stderr.
- `agyCli.ts` and `webSearch.ts` run the bounded `antigravity_web_search` VS Code tool via the local `agy` CLI.
- `agyImage.ts`, `imageGeneration.ts`, and `imageArtifacts.ts` run the bounded `antigravity_generate_image` VS Code tool and persist validated raster previews.

## Local Contracts

- Register the provider under vendor id `antigravity`; keep command ids and settings synchronized with `package.json`.
- Always spawn `agy` with `shell: false` and explicit argument arrays.
- Never touch Google OAuth credentials, never poll quota/usage, and never forward Copilot tools to `agy acp`.
- Never log prompts, reasoning text, tool arguments/results, raw CLI stderr, or credentials.
- Keep optional `agy` sidecar tools (`agyCli.ts`, `agyImage.ts`) bounded and validated as documented in their tests.
- Feature-detect VS Code runtime APIs that are newer than or absent from `@types/vscode` (such as `LanguageModelThinkingPart` and `configurationSchema`).

## Verification

- `npm run typecheck`
- `npm test`
- `npm run check`

## Child DOX Index

- [`acp/AGENTS.md`](acp/AGENTS.md) — ACP v1 protocol types, JSON-RPC over stdio, `agy acp` process supervision, client, and session pool.
- [`models/AGENTS.md`](models/AGENTS.md) — `agy models` output parsing, tier folding, and Thinking Effort schema.
- [`provider/AGENTS.md`](provider/AGENTS.md) — `LanguageModelChatProvider`, conversation extraction, ACP update rendering, and modal permission handling.
- [`ui/AGENTS.md`](ui/AGENTS.md) — `Antigravity: Manage` QuickPick, CLI status check, and terminal login shortcut.
