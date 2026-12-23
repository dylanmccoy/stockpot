# Machine-readable error codes instead of English `detail` matching

Status: wontfix
Type: task
Severity: high
Blocked by: —
Parent: ../README.md

## Problem

The FE routes errors by exact `detail` strings, and the two sides disagree:

- List-state 409s use 3 strings: `grocery.py:75` "line is frozen or list is archived", `:84` "list is not active", `:222` "list is archived".
- MSW fixtures invent details the backend never sends (`test/errorHandlers.ts:91-97,320-325` "list is not active" on item routes, "conflict"), so `GroceryListDetail.test.tsx:577-600` passes while prod shows "This item was already added to inventory" for a stale edit on an archived list.
- Add-item on archived list → raw banner, no refetch (`GroceryListDetail.tsx:266-273`).
- "conflict" means both IntegrityError (`main.py:27-30`) and lock timeout (`main.py:62-71`); `isStockConflict` (`lib/apiError.ts:131`) matches any 409, so constraint races say "someone else was updating stock".
- Detail casing/wording inconsistent; 3 copies of `_get_or_404`.

## Options

- **(recommended)** BE error body `{detail, code}` via one helper; codes: `list_archived`, `line_frozen`, `match_name_taken`, `constraint`, `busy`, `not_found`, … IntegrityError maps known unique constraints to a code + field. FE `classifyApiError(err)` returns a discriminated union keyed on `code`. MSW fixtures and `docs/frontend/spec.md` §6 keyed by `code`. Shared generic `get_or_404`.
- Collapse to one string per condition, exported as shared constants.
- Keep strings + backend test asserting every `errorHandlers.ts` detail is emitted by some route.

## Acceptance

- No FE branch compares `detail` text.
- A backend test enumerates every code; FE fixtures import the same list (or are checked against it).
- Stale edit / add on archived list shows the correct message and refetches.

## Source

Wave-1 contract #1, frontend-data (isStockConflict), backend-http #8; cross-seam B #1, #6.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Every platform refusal has a `code` from `refusals.py` or `stale.py`, and the client reads that instead of the message.
