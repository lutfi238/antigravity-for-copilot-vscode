# Antigravity Model Bridge

An unofficial VS Code Language Model Provider that connects Copilot Chat to Google's official Antigravity CLI (`agy acp`) over the [Agent Client Protocol (ACP)](https://agentclientprotocol.com).

[![Install](https://img.shields.io/badge/VS_Code-Install-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=lutfi.antigravity-for-copilot)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> **Unofficial.** Not affiliated with, endorsed by, or supported by Google. This extension does not handle Google credentials or call Antigravity HTTP endpoints directly; it acts purely as an ACP stdio client to the locally installed `agy` binary. Usage remains subject to the [Google Antigravity Terms of Service](https://antigravity.google/docs/ide/extensions/acp) (including Section 6 on third-party clients).

## How ACP works (important behavior change)

Starting with **0.16.0**, the extension no longer signs into Google via OAuth or sends raw model requests to Antigravity endpoints. Instead, it spawns the official `agy acp` binary over stdio and communicates via ACP:

- **Antigravity's agent loop, not a raw model proxy.** When you send a message, `agy acp` runs Antigravity's own agent loop and its own built-in tools (plus any MCP servers you configured in `agy mcp`).
- **Copilot tools are not forwarded.** VS Code / Copilot tool definitions are ignored and never sent to `agy`. Using an ACP server as a raw function-calling proxy for an external agent harness is not supported.
- **Impact on Copilot Agent mode.** Because the provider honestly declares `toolCalling: false`, Antigravity models appear in standard **Chat / Ask** mode rather than Copilot's **Agent** mode model picker. Within Chat, `agy` can still inspect files, plan, and perform workspace actions using its own tools, with every permission request confirmed in VS Code.
- **Explicit permissions only.** Every ACP `session/request_permission` callback from `agy` opens a modal VS Code confirmation dialog. Dismissing the dialog cancels the request — nothing is ever auto-approved.
- **Zero credential handling & zero background polling.** The extension never reads, stores, or refreshes Google tokens, never switches accounts, and never polls quota or `/usage` in the background.

## Highlights

- **Official `agy acp` stdio client** — spawns `agy acp` without a shell, maps multi-turn Copilot chats onto bounded LRU ACP sessions, supports `session/cancel`, and terminates child processes cleanly on disposal or error.
- **Live model discovery via `agy models`** — populates the picker strictly from what `agy models` returns for your signed-in CLI. No hardcoded fallback roster and no guessed model IDs.
- **Thinking Effort control** — folds sibling effort tiers (for example Low / Medium / High / XHigh) into one picker entry with a **Thinking Effort** dropdown mapped to ACP's `thought_level` session config option, clamped to the levels `agy acp` reports for the selected model.
- **Native Thinking blocks** — streams ACP `agent_thought_chunk` updates into Copilot Chat's collapsible **Thinking…** card (with a blockquote fallback on older VS Code builds).
- **Official ACP usage reporting** — forwards `usage_update` notifications emitted by `agy acp` to VS Code's Context Window widget.
- **Antigravity Web Search & Image Generation tools** — `#antigravityWebSearch` and `#antigravityGenerateImage` remain available for other Copilot models in Agent mode, invoking the locally installed `agy` CLI.

## Requirements

- **VS Code 1.108.0 or later**
- **Official Antigravity CLI (`agy`)** installed locally and already signed in

The extension runs in the local UI extension host (`extensionKind: ["ui"]`) so it invokes your local `agy` binary directly.

## Get started

1. Install the official Antigravity CLI (`agy`) and sign in by running `agy` in a terminal.
   - Verify with `agy --version` and `agy models`.
2. Install this extension in VS Code.
   - If `agy` is not on your `PATH`, set `antigravity.cliPath` (or `AGY_PATH`). On Windows, `%LOCALAPPDATA%\agy\bin\agy.EXE` is detected automatically.
3. Open Copilot Chat and select an Antigravity model from the picker.
   - Use **`Antigravity: Check agy CLI`** or **`Antigravity: Manage`** from the Command Palette if models do not appear.

## Model availability & limitations

- The picker lists **only** the models returned by `agy models`. If a model family (such as Claude or GPT-OSS) is not returned by `agy models`, it will not appear.
- Model availability for third-party ACP clients is controlled entirely by Google Antigravity and your account tier; third-party ACP clients may be limited to Gemini models depending on current Antigravity policy.
- If `agy` is missing or not signed in, the extension offers no models and displays an actionable notice instead of falling back to a hardcoded list.

### Effort tiers

By default (`antigravity.effortSelection: "setting"`), sibling tiers returned by `agy models` (such as `gemini-4-neon-low`, `-medium`, `-high`, `-xhigh`) are folded into a single picker row with a **Thinking Effort** dropdown. At request time, the extension sets the ACP session's `model` and `thought_level` via `session/set_config_option`, clamping the requested effort to the options `agy acp` actually advertises for that model. Models without multiple tiers (such as Orchestrator routes) appear without an effort dropdown.

Set `antigravity.effortSelection` to `"tiers"` if you prefer one picker entry per tier returned by `agy models`.

## Commands

- `Antigravity: Manage` — view CLI status, open `agy` in a terminal to sign in, refresh models, open logs, or open settings
- `Antigravity: Refresh Models` — re-run `agy models` and update the VS Code model picker
- `Antigravity: Check agy CLI` — verify `agy --version` and `agy models`
- `Antigravity: Open Logs` — open the Antigravity output channel

## Configuration

Under **Settings → Extensions → Antigravity**:

- `antigravity.cliPath` — path to the `agy` executable (default: `agy`; checks `AGY_PATH` and `%LOCALAPPDATA%\agy\bin\agy.EXE` on Windows)
- `antigravity.reasoningEffort` — default thinking effort (`low`, `medium`, `high`, `xhigh`; default `medium`) when nothing is picked per-model
- `antigravity.showThinking` — show streamed `agent_thought_chunk` reasoning in Copilot Chat (default `true`)
- `antigravity.effortSelection` — `setting` (default, one row per model with Thinking Effort control) or `tiers` (one row per tier)
- `antigravity.hiddenModels` — model IDs (base ID or full tier ID) to hide from the picker

## Web Search & Image Generation tools

When using other Copilot models in Agent mode, you can still attach:

- **`#antigravityWebSearch`** — runs a bounded headless `agy` execution isolated to `search_web` (requires `agy` 1.3.4+) and returns a grounded markdown answer with citations.
- **`#antigravityGenerateImage`** — invokes `agy`'s built-in `image-generator` subagent (with legacy `generate_image` support), validates raster output bytes inside Antigravity's session directories, and saves local previews under extension global storage.

## Privacy & diagnostics

Structured logs go to the **Antigravity** output channel (level controlled by **Developer: Set Log Level…**). Logs record only operation IDs, phase timings, model/effort selections, and counts — never prompts, reasoning text, tool inputs/outputs, raw CLI stderr, or credentials.

## Migrating from 0.15.x and earlier

1. On first activation of **0.16.0**, the extension automatically deletes its legacy stored OAuth keys (`antigravity.accounts` in SecretStorage and `antigravity.activeAccount` in globalState).
2. Install the official `agy` CLI and sign in directly by running `agy` in a terminal.
3. Removed features: in-extension Google OAuth sign-in, multi-account switching, status bar quota/credit polling, and obsolete settings (`projectId`, `endpoint`, `toolCallIds`, `efficientToolUse`, `modelSelection`, `showStatusBar`).

## Develop locally

```bash
npm install
npm run check          # typecheck + vitest + esbuild bundle
npm run package:vsix
```

No OAuth credentials file is needed to build or test. Press <kbd>F5</kbd> to launch an Extension Development Host.

## Contributors

- [@SamiMitwalli](https://github.com/SamiMitwalli) — historical Claude compatibility contributions ([PR #2](https://github.com/lutfi238/antigravity-for-copilot-vscode/pull/2)).
- [@Jollyproxi](https://github.com/Jollyproxi) — historical model/effort tier contributions ([PR #4](https://github.com/lutfi238/antigravity-for-copilot-vscode/pull/4), [PR #6](https://github.com/lutfi238/antigravity-for-copilot-vscode/pull/6)).

## License

MIT. Antigravity, Gemini and Google Cloud are trademarks of Google LLC.
