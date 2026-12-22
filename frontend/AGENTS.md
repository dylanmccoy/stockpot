# frontend/AGENTS.md

## Platform work

[Frontend platform map](src/platform/AGENTS.md) pairs each feature with source files, requirements and tests.

For platform work, use the [platform plan](../docs/platform/README.md) and
its active tickets. Start with the [platform file map](../docs/platform/implementation.md#find-the-existing-path),
[browser conventions](../docs/platform/implementation.md#browser-changes)
and [platform tests](../docs/platform/testing.md).

## V1 maintenance

For `src/` outside `src/platform/`, read the [v1 map](../docs/frontend/v1-map.md):
spec sections, file map, tests and invariants. Skip it for platform work.

## Commands

Full table in root `AGENTS.md`. From `frontend/`: `npm run test:run` (all),
`npm run test:run -- src/pages/RecipeForm.test.tsx` (one file).
