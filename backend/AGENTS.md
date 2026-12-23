# backend/AGENTS.md

## Platform work

[Backend platform map](platform_app/AGENTS.md) pairs each feature with source files, requirements and tests.

Use [the platform plan](../docs/platform/README.md) and its ticket contracts.
Start with the [platform file map](../docs/platform/implementation.md#find-the-existing-path),
[transaction rules](../docs/platform/implementation.md#authenticated-reads-and-writes)
and [platform tests](../docs/platform/testing.md).
Use a separate, unused database path after a
[schema change](../docs/platform/implementation.md#schema-changes). Never reset a
database as a side effect of model changes.

## V1 maintenance

For `app/`, read the [v1 map](app/AGENTS.md): spec sections, file map, tests and
invariants. Skip it for platform work.

## Commands

Full table in root `AGENTS.md`. From `backend/`: `uv run pytest -n auto --dist worksteal` (all),
`uv run pytest tests/test_inventory.py::test_name` (one).
