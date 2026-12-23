# Lock contention: stop reads taking the write lock; make "busy" retryable

Status: wontfix — replaced by [H01](../../../docs/platform/tickets/H01.md)
Type: task
Severity: high
Blocked by: 05
Parent: ../README.md

## Problem

Every request opens `BEGIN IMMEDIATE` and writes `last_used_at`, so GETs
serialize behind writers and can time out into 409 "conflict". The FE never
retries 4xx, so GET screens show raw "conflict"; RegisterForm puts it under the
username field. `last_used_at` has no reader.

## Evidence

- `backend/app/database.py:76-89`, `security.py:137-141`, `main.py:62-71`
- `frontend/src/app/queryClient.ts:14-25`, `RegisterForm.tsx:32-38`, `RecipeForm.tsx:834`
- only reader of `last_used_at`: `tests/test_auth.py:439`

## Options

- **(recommended)** Throttle `last_used_at` (bump only if older than ~1 day; see ticket 18 for sliding expiry) and use a deferred transaction for GETs; lock timeout → 503 + `Retry-After` / `code: "busy"`; queryClient retries `busy`; mutations show "busy, try again".
- Keep 409 but let queries retry `code === "busy"`.
- Drop `last_used_at` entirely.

## Acceptance

- A GET does not take the write lock (test with a concurrent writer holding it).
- Lock timeout yields the busy code; FE retries queries and never renders raw "conflict".

## Source

Wave-1 backend-http #4; cross-seam B #2, C #3.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H01](../../../docs/platform/tickets/H01.md). The rest is not carried over.
