# Never drop 422 issues; make domain 422s field-shaped

Status: wontfix
Type: task
Severity: high
Blocked by: —
Parent: ../README.md

## Problem

1. `lib/apiError.ts:271-280` puts every Pydantic issue into `fieldErrors` and suppresses the toast, but pages read fixed keys only. Keys like `tags.0`, `steps.0`, `unit` (over-long tag / step / grocery unit) are shown nowhere — save silently fails.
2. Domain rules raised as bare-string 422s land in a banner, not on the field/row; the recipe one loses its row index and fires on whitespace-only items that Pydantic `min_length=1` lets through.

## Evidence

- Pages: `RecipeForm.tsx:542`, `GroceryListDetail.tsx:274-275,341-342`
- Limits: `schemas/recipe.py:16-17,37`, `schemas/grocery.py:42,56`
- String 422s: `routers/recipes.py:78-81`, `inventory.py:58-60,119-121,135-137,144-146`, `grocery.py:258-265`

## Options

- **(recommended)** `useFormErrors(keys)` returns `unclaimed`; unclaimed issues render in a form banner ("Tag 1: at most 50 characters"). BE raises domain rules as `RequestValidationError`-shaped issues with a real `loc` via one helper (or moves them into Pydantic validators with `str_strip_whitespace`).
- FE maps by prefix (`tags.*`, `steps.N`) + an oracle row per list field.

## Acceptance

- Every 422 issue is visible somewhere (test: over-long tag, step, grocery unit).
- Whitespace-only ingredient item is rejected on its row.

## Source

Cross-seam B #3, #4; wave-1 backend-http #3 (null checks).

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Fixes v1 forms. The platform answers every invalid request with a message and the fields at fault.
