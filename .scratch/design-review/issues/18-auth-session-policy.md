# Auth/session policy gaps (expiry, password change UI, throttling, CORS, token storage)

Status: wontfix — replaced by [H01](../../../docs/platform/tickets/H01.md)
Type: task
Severity: low-med
Blocked by: —
Parent: ../README.md

## Problem

- Expiry is a fixed 30 days from login (`security.py:59-61`); daily users are hard-logged-out mid-edit (cache cleared). `last_used_at` written but unread (see ticket 06).
- `POST /api/auth/change-password` exists (`routers/auth.py:316-358`) but has no UI (`types.ts:83-86`, `UserMenu.tsx:294-315`) — every rotation needs the owner to stop the app.
- No login throttling; behind Tailscale Serve all clients are 127.0.0.1; `Tailscale-User-Login` ignored.
- CORS configured (`config.py:15`, `main.py:139-145`) but dev uses the Vite proxy and prod is same-origin.
- Session tokens stored plaintext; expired rows never pruned (`security.py:58-72`, `models.py:55`).
- 3× `get_settings`, dead `settings` param in `get_current_user` (`security.py:78,96`).

## Options

- **(recommended)** Sliding expiry bumped ≤ once/day; "Change password" in UserMenu (adopt returned token); per-username failure backoff + document "tailnet ACL is the perimeter" in `docs/decisions.md`; `cors_origins=[]` default, middleware only when set; store `sha256(token)`; prune expired on login; single `SettingsDep`.

## Acceptance

- Each accepted bullet has a test; declined bullets recorded in `docs/decisions.md`.

## Source

Cross-seam C #3–#6; wave-1 backend-http #5, #9.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H01](../../../docs/platform/tickets/H01.md). The rest is not carried over.
