# Frontend query keys, mutation hooks and invalidation in the api layer

Status: wontfix
Type: task
Severity: med
Blocked by: 05
Parent: ../README.md

## Problem

- Query keys are string literals per page (`"recipe"` vs `"recipes"`, `"cook-logs"` vs `"recipe-cook-logs"`, `"grocery"` for both index and detail); only Inventory hoists its key.
- Invalidation decided per page: grocery submit doesn't invalidate availability; recipe delete never removes `["recipe",id]`/`["availability",id]`; inventory mutations rely on `staleTime:0`.
- `useMutation` + conflict-refetch + toast boilerplate repeated in `GroceryListDetail.tsx:229-413`, `Inventory.tsx:342-395`, `RecipeDetail.tsx:307-330`, `RecipeForm.tsx:816-876`.
- `lib/apiError.ts` mixes pure parsing with React (`useMemo`) and UI copy.
- Adapter `signal` params dead; query strings built 3 ways.

## Options

- **(recommended)** `api/queryKeys.ts` hierarchical factory; `api/hooks/use<Resource>.ts` owning invalidation fan-out and conflict refetch (pages keep toasts/nav); split `lib/apiError.ts` pure vs `errorRouting.ts`; `client.get(path, {query, signal})`.
- Keys factory only.

## Acceptance

- No string-literal query keys in `pages/`; invalidation matrix lives in one module with tests.

## Source

Wave-1 frontend-data #1, #2, #8, #9; frontend-UI #4.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Refactors v1 pages that go away with v1.
