# Prevent double-apply on retried non-idempotent writes

Status: wontfix
Type: task
Severity: med
Blocked by: —
Parent: ../README.md

## Problem

`TransactionRoute` commits before the response is sent. A dropped response
becomes status 0 and the UI says "Something went wrong. Try again." Retrying
cook or inventory POST (additive upsert) deducts/adds stock twice; recipe and
grocery create duplicate. Flaky in-store Wi-Fi is an explicit use case.

## Evidence

- `backend/app/database.py:127-140`, `routers/inventory.py:63-101`
- `frontend/src/api/client.ts:89-92`, `lib/apiError.ts:245`, `RecipeDetail.tsx:322-324`, `queryClient.ts:39-42`

## Options

- **(recommended)** `Idempotency-Key` header generated per mutation attempt in `client.ts`; BE stores key → response for cook, inventory POST, create routes; replay returns the first result.
- On status 0 for these mutations: "may have saved — check before retrying" + invalidate affected queries.
- Accept and document.

## Acceptance

- Replaying a cook request with the same key deducts once (backend test).

## Source

Cross-seam B #5.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Platform writes run through `operations.run`, which returns the saved reply when the same request is repeated.
