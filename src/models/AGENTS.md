# Models

## Purpose

- Parse the live model list from `agy models`, fold effort tiers into VS Code picker entries, and build the Thinking Effort configuration schema.

## Ownership

- `discovery.ts` parses `agy models` tab-separated stdout into `{ id, name }` entries.
- `catalog.ts` derives base model IDs and effort tiers, folds multi-tier siblings for `effortSelection: "setting"`, builds `configurationSchema`, and resolves/clamps requested efforts.

## Local Contracts

- Never hardcode a fallback model roster or synthesize model IDs that `agy models` did not return.
- Fold sibling tiers by `baseModelId(id)` so each collapsed row maps cleanly to the ACP `configOptions` `model` value and `thought_level` value.
- Only offer Thinking Effort levels that were actually published by `agy models`, and clamp requested efforts against the session's live ACP `thought_level` options before calling `session/set_config_option`.

## Verification

- `npm test -- test/models.test.ts`
- `npm run typecheck`
