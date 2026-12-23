# Clarify availability / grocery line DTOs: `amount_basis`, `groups[]`, bucket, dead fields

Status: wontfix
Type: task
Severity: med
Blocked by: —
Parent: ../README.md

## Problem

- `nettable` means different things: availability missing → `false`, grocery missing → `true`; to-taste "salt" grocery line shows the "amount uncertain" badge (`GroceryListDetail.tsx:814`).
- Group data is denormalized onto every line; `RecipeDetail.tsx:134-185` rebuilds groups from a composite key and an undocumented "to-taste first" ordering and recomputes a missing tally beside `all_available`.
- `unit_bucket` string (`"opaque:can"`) renders raw in the Inventory table and is parsed on both sides.
- `normalized_name` on inventory/grocery Read schemas is unused by the FE; submit recomputes it (`grocery.py:322`).
- `status`/`source` are bare `str` in BE schemas (`?status=bogus` → `[]`).

## Evidence

- `services/inventory_math.py:268-272,302-311,397,413`; `schemas/recipe.py:238-252`; `schemas/inventory.py:47,61`; `schemas/grocery.py:133`; `types.ts:155,183,231,233,270,277`; `Inventory.tsx:194-207,483`

## Options

- **(recommended)** `amount_basis: "exact"|"uncertain"|"none"` on both DTOs; availability returns `groups[]` (key, unit, need/have/short, status, member ids, has_to_taste); bucket as `{kind, token, canonical_unit}`; `Literal[...]` for status/source + `CheckConstraint`; drop `normalized_name` from inventory/grocery Read schemas.
- Minimal: align `nettable` semantics, FE checks `quantity === null` first, add `bucketLabel()`.

## Acceptance

- To-taste grocery lines show no uncertainty badge; RecipeDetail renders from `groups[]` without regrouping.
- OpenAPI shows enums for status/source.

## Source

Cross-seam A #3, #5, #6, #8; wave-1 backend-http #6.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Reshapes v1 responses that go away with v1.
