# Antigravity Model Bridge

## Purpose

- Provide a VS Code Language Model Chat Provider with vendor id `antigravity`.
- Connect Copilot Chat to Google's official `agy` CLI via the Agent Client Protocol (`agy acp` over stdio), without touching Google OAuth credentials or undocumented HTTP endpoints.
- Keep CLI invocation, ACP session management, permission confirmation, model discovery, and streaming inside the local VS Code UI extension host.

## Repository Contracts

- Comply with Google Antigravity Terms of Service Section 6: never implement Google OAuth, store/refresh Google tokens, impersonate official clients, call undocumented `v1internal` endpoints, support multi-account rotation, or poll backend quota/usage (including `agy -p /usage`).
- Keep the extension unofficial disclaimer and Antigravity Terms reference in user-facing documentation.
- Require VS Code `^1.108.0`; the extension runs as `extensionKind: ["ui"]` so the local `agy` binary can be spawned directly.
- Never forward Copilot `options.tools` as model-level function calls to `agy`; declare `toolCalling: false` honestly and let `agy` run its own agent loop and tools.
- Never auto-approve `session/request_permission` and never pass `--dangerously-skip-permissions`.
- Never log prompts, reasoning text, tool inputs/outputs, raw CLI stderr, or credentials.
- Do not commit generated `dist/` output or packaged `.vsix` artifacts unless a release workflow explicitly requires them.

## Work Guidance

- Read this file, then follow the Child DOX Index to every path being changed.
- Keep `package.json`, README configuration/commands, and implementation behavior aligned when changing public features.
- Add release-facing changes to `CHANGELOG.md`; do not use it as an implementation diary.
- Never use an `## Unreleased` heading. Write entries under the next real version number at the top of `CHANGELOG.md`, and bump `package.json` to that same version when packaging or publishing.
- Preserve user-owned worktree changes and never commit unless explicitly requested.

## Verification

- Full check: `npm run check` (typecheck, Vitest, then esbuild bundle).
- Type-only check: `npm run typecheck`.
- Tests: `npm test`.
- VSIX packaging: `npm run package:vsix`.
- Publishing: attach the packaged VSIX to a GitHub release; `.github/workflows/publish.yml` publishes that exact asset with Trusted Publishing (OIDC).
- Live end-to-end ACP prompts, permission dialogs, and VS Code picker rendering still require an Extension Development Host (`F5`) with a signed-in `agy` CLI.

## Child DOX Index

- [`.github/AGENTS.md`](.github/AGENTS.md) — release publishing workflow and workflow verification.
- [`src/AGENTS.md`](src/AGENTS.md) — extension lifecycle, CLI/ACP/models/provider/UI orchestration, configuration, logging, and source-domain index.
- [`test/AGENTS.md`](test/AGENTS.md) — Vitest contracts, coverage map, and VS Code test stub.
- Root-owned files: `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `esbuild.js`, `icon.build.cjs`, `README.md`, `CHANGELOG.md`, `LICENSE`, `ANTIGRAVITY_CAPABILITIES.md`, and `media/`.
