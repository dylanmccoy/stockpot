# Keep the session on non-401 `/me` failures; move `me` into TanStack Query

Status: wontfix
Type: task
Severity: med-high
Blocked by: —
Parent: ../README.md

## Problem

`AuthProvider.tsx:171-173` clears the token on any `/me` failure, including
status 0 and a 502 from Tailscale Serve during a deploy restart — opening the
app on weak signal signs the user out. `me` lives in `useState` outside Query
(breaks the "all server state via Query" invariant); the 401 handler is a
module-level singleton; logout with an expired token clears twice; no
cross-tab `storage` sync.

## Evidence

- `frontend/src/auth/AuthProvider.tsx:23-58,90-98,171-184`, `api/client.ts:45-50,89-91,106-110`, `app/connectivity.ts`

## Options

- **(recommended)** `me` = `useQuery(['auth','me'], {enabled: !!token})`; clear only on 401 (via the existing handler → `setQueryData(null)`); otherwise show retry/offline; add `storage` listener for `recipe.token`.
- Minimal: `if (err.status === 401) clearSession()`.

## Acceptance

- `/me` returning 0 or 502 keeps the token and shows a retry state (test).
- Logout in one tab logs out the others.

## Source

Cross-seam C #2; wave-1 frontend-data (auth outside Query).

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. The platform signs out only on a 401.
