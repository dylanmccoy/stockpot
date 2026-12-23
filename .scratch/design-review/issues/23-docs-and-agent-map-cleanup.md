# Fix contradictory / dead agent docs; trim doc sprawl

Status: wontfix — replaced by [H04](../../../docs/platform/tickets/H04.md)
Type: task
Severity: med
Blocked by: —
Parent: ../README.md

## Problem

- `backend/CLAUDE.md:65` says handlers commit + `db.refresh()`; code only `flush()`es (TransactionRoute commits).
- Dead `docs/spec.md` references: `types.ts:1-6`, `test/handlers.ts:1`, `pages/Inventory.tsx:127,267`, `playwright.production.config.ts:15`, `docs/decisions.md:168-173,468-473`, README.
- Per-area CLAUDE.md files still carry archived-process rules (R-7 non-green oracles, phase checkboxes) and point at archived plans.
- CONTEXT.md contradicts code ("base unit" listed under Avoid but used everywhere; "all stored amounts canonical" false for recipe/manual grocery quantities) and lacks match name, availability status, group, grocery line source, cook deduction, display quantity.
- README is 1343 lines, ~1170 of them operator runbooks; ticket IDs embedded in code comments; `conftest.py:75-83` stale comment.

## Options

- **(recommended)** Fix the commit line; grep-fix dead paths + add a CI grep guard; strip archived-process rules; update CONTEXT.md; move runbooks to `docs/runbooks/` (or `docs/deployment.md`); drop ticket IDs from comments.

## Acceptance

- `grep -r "docs/spec.md"` returns nothing outside `.scratch/`; CONTEXT.md glossary matches code terms.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H04](../../../docs/platform/tickets/H04.md). The rest is not carried over.
- 2026-12-22: v1 maps moved to `backend/app/AGENTS.md` and `docs/frontend/v1-map.md`.
  Removed the informal frontend spec and finished planning docs. Everything else above
  still needs a check against current code.

## Source

Wave-1 contract #7–#10; backend-http (commit line); cross-seam A #7.
