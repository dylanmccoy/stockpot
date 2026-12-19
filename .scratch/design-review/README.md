# Design review 2026-09-26

Status: open
Source: 7 per-seam + 4 cross-seam reviewer agents (read-only). Findings cite `path:line` as of commit `8e50f50`.

Tickets are fix units, not 1:1 with findings — related findings are grouped.
`Status:` uses the triage labels in `docs/agents/triage-labels.md`;
`needs-triage` = a real design choice is open.

## Tickets

| # | Ticket | Sev | Status | Blocked by |
|---|---|---|---|---|
| 01 | [Ops CLIs must target the live DB explicitly](issues/01-ops-clis-explicit-db.md) | high | ready-for-agent | — |
| 02 | [Isolate prod config from dev `.env` files](issues/02-prod-env-isolation.md) | high | needs-triage | — |
| 03 | [Shared maintenance / DB lock](issues/03-maintenance-lock.md) | high | ready-for-agent | — |
| 04 | [Schema version gate](issues/04-schema-version-gate.md) | med-high | needs-triage | — (see post-v1 08) |
| 05 | [Machine-readable error codes](issues/05-structured-error-codes.md) | high | ready-for-agent | — |
| 06 | [Lock contention / retryable busy](issues/06-lock-busy-semantics.md) | high | ready-for-agent | 05 |
| 07 | [Never drop 422 issues](issues/07-unclaimed-validation-errors.md) | high | ready-for-agent | — |
| 08 | [Idempotent writes](issues/08-idempotent-writes.md) | med | needs-triage | — |
| 09 | [Auth session resilience](issues/09-auth-session-resilience.md) | med-high | ready-for-agent | — |
| 10 | [Grocery submit keeps `display_unit`](issues/10-grocery-submit-display-unit.md) | high | ready-for-agent | — |
| 11 | [Exact unit factors + tolerance](issues/11-float-factor-tolerance.md) | high | ready-for-agent | — |
| 12 | [Single unit vocabulary FE/BE](issues/12-unit-vocabulary-single-source.md) | med | needs-triage | — |
| 13 | [Availability / grocery DTO shape](issues/13-availability-grocery-dto-shape.md) | med | needs-triage | — |
| 14 | [Backend inventory core refactor](issues/14-backend-inventory-core-refactor.md) | med | ready-for-agent | 11 |
| 15 | [Ops Python consolidation](issues/15-ops-python-consolidation.md) | med | ready-for-agent | 01 |
| 16 | [Deploy script hardening](issues/16-deploy-script-hardening.md) | med | ready-for-agent | 03 |
| 17 | [Deploy test hermeticity](issues/17-deploy-test-hermeticity.md) | med | ready-for-agent | 02 |
| 18 | [Auth/session policy gaps](issues/18-auth-session-policy.md) | low-med | needs-triage | — |
| 19 | [CI / verification gaps](issues/19-ci-and-verification-gaps.md) | med | ready-for-agent | — |
| 20 | [OpenAPI type codegen + integration E2E](issues/20-contract-codegen.md) | high | needs-triage | 13 |
| 21 | [Frontend query layer](issues/21-frontend-query-layer.md) | med | ready-for-agent | 05 |
| 22 | [Frontend page decomposition](issues/22-frontend-page-decomposition.md) | med | ready-for-agent | 12, 21 |
| 23 | [Docs / agent map cleanup](issues/23-docs-and-agent-map-cleanup.md) | med | ready-for-agent | — |

Author-unit display downstream ("2 cups" → "473 ml") is not a ticket here — it
is `post-v1-route` ticket 04; evidence appended there.

## Suggested order

1. 01, 02 — live-host correctness
2. 03 — one lock fixes the deploy races, unenforced "writers stopped", unlocked DB swaps
3. 04 — before the first `models.py` change
4. 05 → 06, 07 — one error contract
5. 10, 11, 12, 13 — unit/quantity ownership
6. 14–23 — maintainability
