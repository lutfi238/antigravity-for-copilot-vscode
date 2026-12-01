# Changelog

## 0.16.0

### Breaking: Migrate from direct `v1internal` OAuth gateway to official `agy acp` (ACP)

To comply with Google Antigravity Terms of Service Section 6 (which prohibits using Antigravity OAuth tokens in third-party software outside the official runtime), the entire generation and discovery pipeline has been replaced with an Agent Client Protocol (ACP) stdio client over the official `agy` CLI:

- **Replaced transport with `agy acp`:** The extension now spawns the locally installed `agy acp` binary over stdio (`shell: false`), runs `initialize`, `session/new`, `session/set_config_option`, `session/prompt`, `session/cancel`, and `session/close`, and terminates child processes cleanly on error or disposal.
- **Removed all OAuth and direct backend calls:** Deleted the Google OAuth sign-in flow (`antigravity.signIn`, loopback port `51121`, `SecretStorage` token storage/refresh, `src/api/credentials*.ts` build requirement), all `v1internal` / `loadCodeAssist` gateway requests, `agent-metadata.ts` client spoofing, multi-account switching, and all status bar quota/credit/plan polling.
- **Honest Agent-mode and tool-calling behavior:** Copilot tools (`options.tools`) are no longer forwarded to Antigravity, and the provider declares `toolCalling: false`. Requests run inside Antigravity's own agent loop and tools, so Antigravity models appear in Chat/Ask mode rather than Copilot's Agent mode picker.
- **Interactive permission confirmation:** ACP `session/request_permission` requests from `agy` are mapped to modal VS Code confirmation dialogs and fail closed (`cancelled`) if dismissed. Nothing is ever auto-approved.
- **Live model discovery via `agy models`:** Models come exclusively from `agy models` at startup with no hardcoded fallback roster. Effort-tier folding and the **Thinking Effort** picker control remain supported via ACP `thought_level` session config options, clamped to the levels `agy acp` advertises.
- **Thinking & official ACP usage:** `agent_thought_chunk` streams into Copilot Chat's collapsible **Thinking…** card, `tool_call`/`tool_call_update` and `plan` render concise progress updates, and official ACP `usage_update` notifications feed VS Code's Context Window indicator.
- **Cleaned up commands and settings:** Replaced auth/quota commands with `Antigravity: Check agy CLI` and `Antigravity: Refresh Models` (plus an optional terminal shortcut in `Antigravity: Manage` to run `agy`). Removed obsolete settings (`projectId`, `endpoint`, `toolCallIds`, `efficientToolUse`, `modelSelection`, `showStatusBar`) and the `onStartupFinished` activation event. `#antigravityWebSearch` and `#antigravityGenerateImage` remain available via the `agy` CLI.

### Migration notes for 0.15.x and earlier

1. **Old tokens cleared automatically:** On first activation of `0.16.0`, the extension removes its legacy `antigravity.accounts` secret and `antigravity.activeAccount` state.
2. **Sign in via `agy`:** Install the official Antigravity CLI (`agy`) and run `agy` in a terminal to sign in with your Google account. Verify with `agy --version` and `agy models`.
3. **Clean up local builds (contributors):** `src/api/credentials.ts` is no longer used or required by `esbuild.js`; you may delete any local copy left from 0.x.

## 0.15.27

- Fix an HTTP 400 when Copilot Chat history contains a `stateful_marker`. Skip these continuation markers when translating messages and tool results so Antigravity receives only the conversation content and attachments. [Issue #7](https://github.com/lutfi238/antigravity-for-copilot-vscode/issues/7)

## 0.15.26

- Describe the extension as a bridge for Gemini and Claude models instead of naming the current roster in the marketplace description and the README lead. A fixed list goes stale as models are added or retired (GPT-OSS is expected to be dropped), while discovery remains the authority on what the picker offers.

## 0.15.25

- Forward the picker's Thinking Effort for a discovered Gemini route whose id publishes no tier. `applyThinking` read `thinkingLevel` only from `model.thinkingTier`, so a route like `gemini-4-hydrogen-sonar` — the only Hydrogen entry this plan discovers — sent `thinkingConfig` with no `thinkingLevel` at all. The log recorded `effort=medium` while the wire carried nothing. The requested effort is now used when the id has no tier, and an id that does publish one still wins, because the id is the route. `effort=off` still sends no level.
- Offer a Thinking Effort ladder on such a route, so the control exists for the value the request can now carry. Orchestrator stays without a control: Google documents it as a fixed configuration that ignores effort, and it is now marked `fixedEffort` rather than relying on its id having no tier.
- Offer only `low`, `medium`, `high` on a tierless route. A live run of `gemini-4-hydrogen-sonar` proved those three are served and that `xhigh` is not: five consecutive requests returned `400 INVALID_ARGUMENT: Thinking level is unsupported: THINKING_LEVEL_XHIGH`. Offering `xhigh` there let the picker produce a request that could never succeed. `xhigh` remains available where discovery published it as its own model id, since the id is then the route.
- Clamp a requested effort at the request boundary, not only in the picker. VS Code persists the per-model selection and `antigravity.reasoningEffort` holds a global default, so a saved `xhigh` still reached a tierless route after XHigh was removed from the dropdown — and the gateway answers it with `400 INVALID_ARGUMENT`. A tierless route now falls back to `high`; collapsed and fixed-configuration entries are untouched, since `resolveTier` already resolves their level against the published tier ids.
- Log `thinkingLevel` and `thinkingBudget` on `chat request` as transmitted. The previous line recorded the requested `effort`, which is not always what the wire carried: a tiered id sends its own level, a fixed-configuration model sends none, and an untiered route forwards the picker's choice. `thinkingLevel=none` now states that directly instead of leaving it to inference from later token counts.
- Add a development-only `Antigravity (Dev): Probe Effort Support` command for the F5 Extension Development Host, contributed in `package.json` and hidden from the palette by the `antigravity.devProbe` context key so it is invocable without appearing in a release. It tests a model id against each `thinkingLevel`, or a base id against its tier suffixes, so "which efforts does this model accept" is answered by the gateway instead of guessed from its name. Every level run includes a no-level baseline and a `bogus-level` negative control, with `includeThoughts` held constant on every case so `thinkingLevel` is the only field that varies. Results are request-acceptance evidence only: a served request does not prove an unknown level was honored, a refused control does not prove valid levels are accepted, identical thought-token counts are inconclusive under a 32-token cap, and a `400` needs its reason read before any conclusion. The probe is bounded before it sends anything: a modal confirmation lists each request, a run is capped at 12 cases (the cap is applied after input, so a pasted list cannot exceed it, and any dropped cases are disclosed), and each case has a 45-second deadline. Cancel now aborts project resolution too, not only the generation request, and the cancellation listener is disposed when the run ends. A drained stream that yields no candidate, text, or usage is reported `inconclusive`, and an `error` object delivered inside the stream is surfaced — `readSse` never raises either, so a clean EOF alone is not evidence. The module is stripped from packaged builds (`__DEV_PROBE__` is false under `--production`) and gated again by `ExtensionMode`.
- Log the raw discovered model ids on `discovery roster` lines, split so no part exceeds the 200-character log limit that would otherwise render the whole list as `<N chars>`. Curation filters entries for reasons the previous log could not reconstruct, so a picker row without a Thinking Effort control could not be traced back to what the gateway actually returned. Entries the gateway returns without a usable `displayName` are marked `(unnamed)` — the picker then falls back to `prettify(id)`, which is how an internal slot can acquire a plausible-looking name; this does not prove the field was absent on the wire. `(disabled)` marks a plan placeholder. Ids and markers only; no prompts or account identifiers.
- Keep `gemini-4-hydrogen-sonar` as a picker row. It appeared in discovery on Google AI Pro accounts on 2026-11-17 and answers requests, so it is a working route rather than an internal alias; it publishes no effort tier in its id, which is why it has no Thinking Effort control. Add a regression test pinning that curation keeps it and still folds the tier-publishing Hydrogen siblings around it.

## 0.15.24

- Render `toolMode` by name (`auto` or `required`) instead of the raw numeric enum in `chat request`, and omit fields whose value is `undefined` from every log line. A gateway field that was never sent now reads as absence rather than `cachedTokens=undefined`, while a real `0` still prints.
- Log `attachments` on `chat request`: the number of `inlineData` parts sent for that turn, covering images in messages and images returned by tools. `attachments: 0` proves the model received no image, so image forwarding can be verified from the log rather than by asking the model what it saw.
- Forward images returned by tools (screenshots, browser captures, image generation) to the model as `inlineData` parts beside the `functionResponse`. `functionResponse.response` is a protobuf Struct that cannot hold bytes, so a non-text tool result previously reached the model only as a `[image/png, 1234 bytes]` placeholder, breaking any loop where the model must see what a tool produced. Text-like data still folds into `output`, and an image-only result keeps a non-empty `(image attached)` output.

## 0.15.20

- Add **Refresh models and quota now** and **Manage accounts** links to the status bar tooltip, so a forced refresh does not require knowing the command palette entry. The underlying `antigravity.refresh` command already bypassed the one-minute cache; this only makes it reachable from the bar. Tooltip markdown is now trusted so the `command:` links respond.
- Refresh the quota status bar when the VS Code window regains focus, once the last fetch is more than a minute old. Nothing polls, so a bar left in the background previously kept showing whatever it last fetched until a manual refresh. The handler is a no-op while signed out or when the snapshot is still fresh, since a refresh invalidates the discovery, quota, and plan caches.
- Label the status bar tooltip's timestamp **Model list updated** instead of **Quota updated**. The value is the model-discovery time, so the old label misreported when quota was last read; Gemini limits keep their own **Limits updated** line.

## 0.15.19

- Recognize `xhigh` (`XHigh`) effort tiers, so `Gemini 4 Hydrogen` collapses into a single picker entry offering Low, Medium, High, and XHigh Thinking Effort instead of appearing twice. A model without an XHigh variant falls back to its strongest standard tier rather than producing an unroutable id, and an unavailable configured default now prefers `high` over the most expensive tier.
- Keep the Thinking Effort control when discovery sends a bare display name for every tier ("Gemini 4 Hydrogen" for high/medium/low/xhigh). Curation previously deduped those siblings away and `collapseTiers` saw a single untiered model, so the picker silently offered no effort choices for Gemini 4 Argon, Carbon, and Hydrogen; the tier is now derived from the model id in both places.
- Drop `disabled: true` plan placeholders and `*-worker-*` server-side aliases from discovery so they no longer reach the picker or the quota display. Keep `Orchestrator (Argon)` when discovery reports it, with the 65,536-token synchronous output limit and no invented effort tier. Gemini 4 Carbon now takes the same 65,536-token synchronous limit instead of falling through to the Gemini Pro cap.
- Update the CLI fingerprint `User-Agent` to the installed 1.5.9 build (`cl=1021519450`) so gateway discovery matches a current client. This changes the identity sent to an undocumented endpoint; re-verify discovery on a live account before relying on newly reported models.

## 0.15.18

- Restrict Web Search to an isolated temporary custom agent with a fresh name per run, a `search_web` tool allowlist, and inherited customizations/MCP disabled. Web Search now requires **agy 1.3.4 or newer**, checked before starting an agent turn.
- Verify the search agent's identity and exactly one native search invocation. Reject unexpected tools/subagents, malformed transcripts, and oversized output; clean up temporary workspaces after success, failure, or cancellation.
- Sanitize tool schemas with an explicit gateway allowlist to prevent unknown JSON Schema and MCP keywords from reaching the protobuf validator.
- Fix sanitized tool-name collisions that could overwrite reverse mappings and route calls to the wrong tool.
- Fix OAuth cancellation-listener and timeout cleanup on success, error, timeout, or cancellation, and handle early or in-flight Web Search cancellation consistently.
- Update `undici` to 7.30.1.

## 0.15.17

- Show standard Gemini's five-hour and weekly quota separately, with each limit's own remaining percentage and local reset time. Read the backend's explicit quota-summary buckets instead of assigning a period to model-discovery percentages.
- Load Gemini limits in the background with an account-bound, one-minute cache and a five-second timeout. Keep missing limits unknown, fall back to the existing discovery display when unavailable, and clear stale results on refresh or account changes. Argon and Claude/GPT displays are unchanged.

## 0.15.16

- Display discovered Gemini 4 Argon quota separately from standard Gemini and Claude/GPT-OSS. Omit the Argon section on accounts that do not report it, preserve exhausted versus unknown balances, and clear it when switching accounts.
- Recognize Argon as a separate Gemini product line for generation curation, retain its discovered effort tiers in the combined picker, and use its documented 65,536-token synchronous output limit.
- Update CLI fingerprint User-Agent version to `1.4.0` to match the current Antigravity CLI release.
- Continue to use only discovered Argon models; no guessed IDs, unavailable placeholders, or new credit-spending behavior.
- Thanks to [@Jollyproxi](https://github.com/Jollyproxi) for the Argon support in [PR #4](https://github.com/lutfi238/antigravity-for-copilot-vscode/pull/4).

## 0.15.15

- Fix requests rejected by the gateway when tool schemas contain boolean or numeric enums and constants, including deeply nested properties. Preserve their types and express unsupported value restrictions as description hints while retaining string enums.

## 0.15.14

- Include the reported Google One AI credit balance in the status bar and a separate AI credits tooltip section, alongside the existing Gemini and Claude/GPT baseline quotas.
- Reuse background account metadata and its cache for credits; preserve exact integer balances and explicit zero, while showing "Not reported" for missing or malformed balances. This display does not enable credit spending.

## 0.15.13

- Show the account's reported plan beside compact Gemini and Claude/GPT quota summaries. The tooltip separates account/plan, remaining quota and local reset times for each group, actual picker model count, and quota update time.
- Load plan metadata in the background with a short timeout and per-account cache. Prefer the backend's paid tier, show "Not reported" when unavailable, and discard stale results after account changes or refreshes.

## 0.15.12

- Save validated generated images in extension storage and return local image-preview Markdown plus Open image links alongside tool image data.
- Append missing image previews to a completed Antigravity answer using verified artifacts from the current turn; avoid duplicate embeds and replaying images on later questions. Cancelled, failed, and tool-calling responses do not receive appended previews.
- Preserve usable tool image output if preview storage is unavailable. Rendering of local previews still depends on the Copilot host; direct file links are included for access.

## 0.15.11

- Support the built-in `image-generator` subagent introduced in agy 1.2.16, while retaining the legacy direct `generate_image` route. Validate the delegated agent identity and recover raster artifacts only from the parent and explicitly linked image session.
- Distinguish a missing CLI from permission waits, CLI failures, absent image actions, and missing generated artifacts. Preserve native error details before diagnosing absent tool calls; document that the executable is `agy`.
- Reject oversized image streams instead of accepting an unverifiable partial transcript, and add content-free image-run diagnostics.

## 0.15.10

- Fix the default model picker still showing Gemini 3 Flash and 3.5 Flash from successful gateway discovery. `latest` now keeps only the newest discovered generation per Gemini product line and all its effort tiers; `all` remains the explicit option for older discovered models. Discovered Claude, GPT-OSS, and new Gemini product lines remain available.

## 0.15.9

- Refresh model descriptions for Gemini 3.8 Flash, Claude Sonnet/Opus 4.6/5.5, and GPT-OSS 120B; make account-dependent availability explicit without synthesizing Claude IDs.
- Reduce the discovery fallback to the current CLI-verified roster, removing retired Gemini Flash generations and Gemini 3.1 Pro.
- Document discovery-based handling of Gemini 4 Argon without unavailable placeholders, clarify legacy curation behavior, and correct the claim that Gemini Flash never returns thought text. Mark the older capability audit as historical.

## 0.15.8

- Add configurable, default-on Gemini tool-use guidance for focused research, reuse of existing evidence, and grouping independent read-only calls. Keeps user/host instructions and required validation authoritative; leaves available tools, history, effort, and requested tool mode intact.
- Record the applied guidance revision and emitted tool-call count in request diagnostics for comparison. Fewer tool calls and lower latency remain dependent on model behavior and require live verification.

## 0.15.7

- Exclude temporary investigation files from VSIX packages.
- Align Gemini thinking configuration with the resolved model tier when using the combined picker, including unavailable-tier fallback.
- Stop cancelled chat requests during project/token preparation and pending SSE reads; prevent later generation sends while allowing shared authentication work to finish for other requests.
- Add privacy-safe per-request phase timings, retry attempt diagnostics, UTF-8 request sizes, and cached-token counts to help distinguish preparation, network, and response latency.

## 0.15.6

- Combine Gemini Pro, Flash, and other Gemini models into one Gemini quota indicator, matching the native Antigravity usage groups. Keep Claude/GPT separate and use the lowest reported remaining quota within each group.

## 0.15.5

- Add contributor credit to [@SamiMitwalli](https://github.com/SamiMitwalli) for the Claude tool-call fix in 0.15.4. This documentation-only repack keeps the same runtime bundle as 0.15.4.

## 0.15.4

- Fix Claude models rejecting tool-using requests with
  `messages.N.content.M.tool_use.id: Field required`. The gateway forwards Claude
  requests to Anthropic, which requires a non-empty id on every `tool_use` block, but
  the bridge sent Gemini `functionCall` parts carrying only a name. Tool-call ids are
  now forwarded for Claude models, where Gemini already pairs calls to results by name
  and keeps its existing shape. The new `antigravity.toolCallIds` setting selects
  `claude` (default), `all`, or `off`.

## 0.15.3

- Mention the Antigravity backend in web-search and image-generation tool descriptions and progress messages.
- Exclude generated code-graph reports from the extension package.

## 0.15.2

- Close native VS Code thinking parts with the `vscode_reasoning_done` sentinel
  before the answer, tool calls, and end of stream, preventing Agent-mode answers
  from rendering as an unfinished reasoning box.

## 0.15.1

- Fix image generation when newer Agy CLI streams omit `output_path`: recover
  recent raster artifacts from the matching conversation directory and validate
  them before attaching them to Copilot.

## 0.15.0

- Add an `antigravity_generate_image` VS Code tool backed by the installed `agy`
  CLI's native `generate_image` capability. Generated PNG, JPEG, GIF, and WebP
  artifacts are validated and attached inline to the Copilot tool result.
- Support optional `1:1`, `16:9`, `9:16`, `4:3`, and `3:4` aspect-ratio hints while
  keeping generated artifact reads restricted to Antigravity's own brain folders.

## 0.14.0

- Add an `antigravity_web_search` VS Code tool backed by the installed `agy`
  CLI's native `search_web` capability, with grounded markdown and source URLs.
- Filter Gaussian/Codex's incompatible `codexForCopilot_searchWeb` marker from
  Antigravity requests so Gemini no longer attempts a Codex-only hosted tool.

## 0.13.4

- Generate globally unique tool-call ids across provider responses so repeated
  Agent-mode calls do not leave Copilot permission prompts or tool results stuck.

## 0.13.3

- Strip recursive `x-*` vendor metadata from MCP tool schemas before Gemini
  serialization, fixing `x-mcp-header` payload errors in Agent mode.

## 0.13.2

- Report completed Gemini/Antigravity token usage to VS Code's Context Window widget, matching
  the usage data-part contract used by native providers such as Codex.
- Ignore that internal usage metadata when replaying conversation history to the gateway.

## 0.13.1

- Fix Gemini 3.8 Flash still missing at runtime after 0.13.0: follow Antigravity CLI
  1.1.25 by discovering models from the daily gateway before the stale production
  catalogue, update the CLI fingerprint, and include all three 3.8 effort tiers in the
  offline fallback roster.

## 0.13.0

- Track Antigravity published model list as a rolling window rather than a floor. The
  list showed 3.5/3.6/3.7 Flash, then 3.6/3.7/3.8 once 3.8 shipped: three generations
  per line, oldest retiring as a new one lands. Encoding the window means Gemini 3.8
  Flash appears and 3.5 leaves without a code change, and the same will hold for 3.9.

## 0.12.3

- Correct the settings descriptions, which still described the superseded
  "newest generation only" rule.

## 0.12.2

- Log which models the picker ended up offering, by id. A count alone cannot tell you
  which entry is the unexpected one.
- Refresh the README for Gemini 3.8 Flash, which the generation floor already picks up
  without a code change.

## 0.12.1

- Keep every Gemini 3 Flash generation. Antigravity lists 3.5, 3.6 and 3.7 Flash as
  three separate choices; 0.12.0 pruned to the newest of each line and dropped two of
  them. The rule is now a floor — Gemini 3 and newer, minus Flash Lite — which matches
  the published list instead of inferring one.

## 0.12.0

- Match the picker to Antigravity own model list. Flash Lite is a line the backend can
  route to but that Antigravity never offers as a choice, so it no longer appears;
  `modelSelection: all` still includes it.

## 0.11.0

- Rewrite tool-schema sanitization against the contract the shipping client uses. Two
  validators run in series and both must pass: the gateway parses `parameters` with
  protobuf JSON and rejects any unknown key, then Claude requests are forwarded to
  Anthropic, which validates JSON Schema draft 2020-12.
- Types are now lowercase for every model. Uppercase proto enum names happened to pass
  the gateway but are exactly what Anthropic rejects; the 0.10.0 dialect split traded
  one failure for the other.
- Dropped constraints (`pattern`, `minLength`, `format`, ...) are folded into the
  description instead of vanishing, so the model still knows about them.
- Empty object schemas gain a placeholder property, which Claude validated tool mode
  requires.

## 0.10.0

- Fix Claude and GPT-OSS failing every request with "input_schema: JSON schema is
  invalid. It must match JSON Schema draft 2020-12". The gateway speaks Gemini wire
  format for all models but does not validate tool schemas itself: Gemini goes to a
  protobuf validator that demands uppercase type enums, while Claude is forwarded to
  Anthropic, which requires real JSON Schema and rejects those same uppercase types.
  Schemas are now sanitized per model family.
- Property names are no longer filtered as if they were keywords, so a tool parameter
  called `tags`, `scope` or `order` survives.

## 0.9.0

- Fix the Thinking Effort control never taking effect. VS Code delivers the model
  pickers `configurationSchema` selection on `options.modelConfiguration`, a field
  `@types/vscode` does not declare; `modelOptions` carries only its own internal keys
  (`_conversationId`, `_enableThinking`, ...). Reading only `modelOptions` meant every
  request silently fell back to `antigravity.reasoningEffort`, so picking High or Low
  still sent `gemini-3.7-flash-medium`.
- The effort is now read from `modelConfiguration`, `modelOptions` and `configuration`,
  tolerating the alternate key shapes, and the log names which channel supplied it.

## 0.8.1

- Log how the thinking effort was resolved: `effort`, `effortFrom=picker|setting`,
  `modelOptionKeys` and `thoughtsRequested`. Without these there is no way to tell a
  picker selection that never arrives from one that arrives and is honoured.

## 0.8.0

- Show reasoning in Copilot Chat's own collapsible **Thinking…** block.
  `LanguageModelThinkingPart` exists in the VS Code runtime but is not declared in
  `@types/vscode`; it is now feature-detected, with the previous markdown blockquote
  kept as the fallback for builds that lack it. Streamed reasoning chunks share one id
  so they group into a single block.
- `antigravity.showThinking` now defaults to on, since the native block is collapsed
  and does not crowd the answer.

## 0.7.0

- New icon.
- Keep the name "Antigravity Model Bridge". The marketplace rejects any display name containing
  "Antigravity for Copilot", which an extension already uses, so the shorter and longer
  variants of that phrasing are both unavailable.

## 0.6.0

- Rename the extension to "Antigravity For Copilot - Use your Antigravity with VS Code Agent". The plain "Antigravity for Copilot" is already
  taken on the marketplace, so the longer form doubles as the differentiator and says
  what it does.

## 0.5.1

- Correct the listing: `effortSelection` defaults to `setting`, not `tiers`, and
  `reasoningEffort` is the starting value for the picker control rather than the only
  way to set effort.

## 0.5.0

- Add a **Thinking Effort** control next to the model in the picker, via the
  `configurationSchema` field on the model information object. The field is absent from
  `@types/vscode` but the VS Code runtime honours it, and the selection arrives back as
  `modelOptions` on the request — so a third-party provider can offer the same
  per-request effort control Copilot's own models have.
- Only the tiers the backend actually routes are offered: Gemini 3.1 Pro exposes High
  and Low but no Medium, because no such model id exists. Claude takes an arbitrary
  numeric budget, so all three are genuine.
- `antigravity.effortSelection` now defaults to `setting`: one entry per model with the
  effort control, rather than a picker row per tier.
- `antigravity.reasoningEffort` becomes the starting value; a picker selection wins for
  that request.

## 0.4.0

- Add `antigravity.effortSelection`. Antigravity exposes each effort tier as a separate
  model id, so the picker carried one row per tier. Setting this to `setting` folds them
  into a single entry per model and takes the tier from `antigravity.reasoningEffort`,
  cutting the list from 9 entries to 6. The default is unchanged, because the picker is
  the only per-request effort control the VS Code provider API allows.

## 0.3.1

- Rewrite the README, which is also the marketplace listing.
- Keep OAuth client credentials out of version control: `src/api/credentials.ts` is
  git-ignored and generated from a committed template, and the build refuses to run
  without it rather than producing an extension that cannot authenticate.
- Read the extension id from the extension context instead of hardcoding it, so the
  "Open Settings" action survives a publisher rename.

## 0.3.0

- Request and render model reasoning behind `antigravity.showThinking`. Gemini receives
  `thinkingLevel` (recovered from the model id), Claude keeps its numeric budget.
  VS Code exposes no thinking part to third-party providers, so reasoning renders as a
  blockquote rather than a collapsible block.
- Declare `engines.vscode: ^1.108.0` honestly — `LanguageModelDataPart` (image input)
  does not exist before 1.108, and npm had been masking this by resolving `^1.104.0`
  to a much newer types package.

## 0.2.0

- Curate the discovered catalogue. Antigravity lists every routable model, including
  `Tab_*` autocomplete models, `Chat_NNNNN` internal aliases, `*tiered*` routing
  aliases, image models, duplicate display names, and every past generation.
  Default `latest` keeps only the newest generation of each Gemini line; set
  `antigravity.modelSelection` to `all` to opt out. 27 models becomes 9.

## 0.1.1

- Replace the schema denylist with an allowlist of the 19 fields the gateway's `Schema`
  proto defines. The gateway parses with protobuf JSON and hard-fails on any unknown
  key, so one VS Code extension keyword (`enumDescriptions`) anywhere in a 40-tool
  payload failed the whole request.
- Stringify non-string enum members, map `type: [T, "null"]` to `nullable`, and infer
  `STRING` for a bare `enum`.

## 0.1.0

- Correct the wire protocol against the shipping client: the daily host is
  `daily-cloudcode-pa.googleapis.com` (not the `.sandbox.` variant), the User-Agent is
  the Antigravity CLI identity, and content requests send no `X-Goog-Api-Client`,
  `Client-Metadata` or `Accept` header.
- Send the agent request envelope: `requestType`, a five-segment `requestId`, telemetry
  `labels`, and an FNV-1a session id, in the field order the client emits.
- Use the real model ids, including the irregular `gemini-pro-agent` and
  `gemini-3-flash-agent` top tiers.

## 0.0.2

- Parse `fetchAvailableModels` as a map keyed by model id rather than an array. The
  mismatch threw, was swallowed, and silently substituted a stale hardcoded roster with
  no quota — which looked identical to an account with no access.
- Split quota into three buckets (Gemini Pro, Gemini Flash, Claude/GPT); Flash refills
  far faster than Pro.
- Stop sending numeric thinking budgets to Gemini, which takes a level string.

## 0.0.1

- Initial Language Model Provider registration, OAuth sign-in, and streaming.
