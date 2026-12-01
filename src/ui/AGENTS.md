# Extension UI

## Purpose

- Present CLI status, model refresh, logs, settings, and an optional terminal shortcut to run `agy` through native VS Code UI.

## Ownership

- `manage.ts` owns the `Antigravity: Manage` QuickPick, `Antigravity: Check agy CLI` command, and `openAgyLoginTerminal()` helper.

## Local Contracts

- Never handle OAuth flows, read/store credentials, manage multiple accounts, or display polled backend quota/credit status bars.
- `openAgyLoginTerminal()` only opens a VS Code terminal running the resolved `agy` executable so the user authenticates directly with the official CLI.
- User-facing errors must be actionable and must never reveal raw CLI stderr, credentials, prompts, or tool data.

## Verification

- `npm run typecheck`
- Exercise QuickPick, Check CLI, and modal permission dialogs in an Extension Development Host (`F5`).
