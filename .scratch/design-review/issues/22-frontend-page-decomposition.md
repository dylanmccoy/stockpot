# Slim god-pages; shared UI primitives; fix confirm double-delete

Status: wontfix
Type: task
Severity: med
Blocked by: 12, 21
Parent: ../README.md

## Problem

- Pages double as domain libs: RecipeForm 936 lines, GroceryListDetail 846, Inventory 720, RecipeDetail 615; ~28 non-component exports.
- Copy-pasted display helpers: `withUnitWord`/`COUNT_UNITS`, `asOpenableUrl`, `String(Number(x.toPrecision(6)))` ×5 — drift already (`Inventory.tsx:121`).
- Load/error/empty states ×7 (TSX + CSS), inconsistent skeletons, raw `error.message` shown.
- Confirm dialog + mutation boilerplate ×5; **GroceryLists closes before settle with no pending guard → double-delete possible** (`GroceryLists.tsx:247-251,347-366`).
- GroceryListDetail 13-prop drilling + reset triplet ×4; same in Inventory.
- `useEffect` misuse (`RecipeList.tsx:264`, `GroceryCreateDialog.tsx:56`, `History.tsx:403`); `selected.size` counts deleted ids (`RecipeList.tsx:400,404`).
- `.cta` duplicates Button CSS; page test providers duplicated (order differs); `role="alert"` on every field error; no `document.title`.

## Options

- **(recommended)** Move logic to `lib/`/`features/<x>/model.ts`; `lib/format.ts` `formatAmount`/`quantityToField`, `lib/url.ts`; `<QueryState>`, `<ConfirmDialog pending>`, `ButtonLink`; `useLineEditor()`; `useInfiniteQuery` for History; `test/render.tsx` `renderRoute` + `fixtures.ts`; field errors via `aria-describedby`, one form alert, `usePageTitle()`.

## Acceptance

- No page > ~400 lines; no non-component exports from `pages/`; GroceryLists delete is pending-guarded (test).

## Source

Wave-1 frontend-UI #1–#3, #5–#10.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Refactors v1 pages that go away with v1.
