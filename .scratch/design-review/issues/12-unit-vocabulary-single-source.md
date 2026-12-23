# One unit vocabulary + parser grammar shared by backend and frontend

Status: wontfix
Type: task
Severity: med
Blocked by: —
Parent: ../README.md

## Problem

Unit tables, singularize and fraction grammar exist in 3–4 places and have drifted:

- FE singularize lacks irregulars / `-ies` / `-oes` / `-zes`: a stored "loaves" item is `opaque:loaf` on the BE but `opaque:loave` on the FE, so `Inventory.tsx:288-293` blocks a valid edit ("berries", "potatoes" likewise).
- Fraction sets differ: `lib/parseIngredients.ts:10-11` vs `lib/parseIngredientLine.ts:277-284` vs `ingredient_parse.py`.
- Author-unit normalization (lowercase, strip `.`) runs on recipe writes only (`routers/recipes.py:48-60`), not inventory PATCH/POST or manual grocery lines — `"Cups."`, `"Each"`, `"G"` break FE exact checks (`RecipeDetail.tsx:61`, `GroceryListDetail.tsx:31`, `format.ts:41`).
- Unit-token cleaning hand-rolled 3× on the BE (`units.py:243`, `ingredient_parse.py:195`, `recipes.py:48`); private `_singularize_token` imported across modules.
- Parser misses "1 ½ cups", "1½", "1-2 cups" (garbage `normalized_name`).

Triage: shared fixture corpus vs. `/api/units` endpoint vs. build-time generation.

## Options

- **(recommended)** BE: public `clean_unit_text()` / `normalize_unit_token()` / `author_unit()` in `units.py`, applied at every write. FE: one `lib/units.ts` + `lib/quantity.ts` (exact port). A shared JSON golden corpus (`input → expected`) run by pytest and vitest. Optionally add whole+vulgar and range support (paired spec + test change).
- `GET /api/units` vocabulary; FE stops copying tables (also serves ticket 13's bucket labels).
- `POST /api/ingredients/parse` preview; delete the TS parser.

## Acceptance

- Shared corpus green on both sides; "loaves" edit accepted.
- Inventory/grocery writes store normalized author units.

## Source

Wave-1 domain #7, #8, #9; frontend-data (unit table x3, fraction grammar); frontend-UI (Inventory unit tables); cross-seam A #4.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Shares v1's two unit parsers. The platform converts and parses amounts on the server.
