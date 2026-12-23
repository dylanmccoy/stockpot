# Design review 2026-09-26

Status: closed 2026-12-23 — v1 is being retired. What the platform still needs moved to
[H01 to H04](../../docs/platform/tickets/README.md#household-use).
Source: 7 per-seam + 4 cross-seam reviewer agents (read-only). Findings cite `path:line` as of commit `8e50f50`.

Tickets are fix units, not 1:1 with findings — related findings are grouped.
`Status:` uses the triage labels in `docs/agents/triage-labels.md`;
`needs-triage` = a real design choice is open.

## Tickets

| # | Ticket | Sev | Status | Blocked by |
|---|---|---|---|---|
| 01 | [Ops CLIs must target the live DB explicitly](issues/01-ops-clis-explicit-db.md) | high | moved to [H02](../../docs/platform/tickets/H02.md) | — |
| 02 | [Isolate prod config from dev `.env` files](issues/02-prod-env-isolation.md) | high | moved to [H03](../../docs/platform/tickets/H03.md) | — |
| 03 | [Shared maintenance / DB lock](issues/03-maintenance-lock.md) | high | moved to [H03](../../docs/platform/tickets/H03.md) | — |
| 04 | [Schema version gate](issues/04-schema-version-gate.md) | med-high | wontfix | — (see post-v1 08) |
| 05 | [Machine-readable error codes](issues/05-structured-error-codes.md) | high | wontfix | — |
| 06 | [Lock contention / retryable busy](issues/06-lock-busy-semantics.md) | high | moved to [H01](../../docs/platform/tickets/H01.md) | 05 |
| 07 | [Never drop 422 issues](issues/07-unclaimed-validation-errors.md) | high | wontfix | — |
| 08 | [Idempotent writes](issues/08-idempotent-writes.md) | med | wontfix | — |
| 09 | [Auth session resilience](issues/09-auth-session-resilience.md) | med-high | wontfix | — |
| 10 | [Grocery submit keeps `display_unit`](issues/10-grocery-submit-display-unit.md) | high | wontfix | — |
| 11 | [Exact unit factors + tolerance](issues/11-float-factor-tolerance.md) | high | wontfix | — |
| 12 | [Single unit vocabulary FE/BE](issues/12-unit-vocabulary-single-source.md) | med | wontfix | — |
| 13 | [Availability / grocery DTO shape](issues/13-availability-grocery-dto-shape.md) | med | wontfix | — |
| 14 | [Backend inventory core refactor](issues/14-backend-inventory-core-refactor.md) | med | wontfix | 11 |
| 15 | [Ops Python consolidation](issues/15-ops-python-consolidation.md) | med | moved to [H02](../../docs/platform/tickets/H02.md) | 01 |
| 16 | [Deploy script hardening](issues/16-deploy-script-hardening.md) | med | moved to [H03](../../docs/platform/tickets/H03.md) | 03 |
| 17 | [Deploy test hermeticity](issues/17-deploy-test-hermeticity.md) | med | moved to [H03](../../docs/platform/tickets/H03.md) | 02 |
| 18 | [Auth/session policy gaps](issues/18-auth-session-policy.md) | low-med | moved to [H01](../../docs/platform/tickets/H01.md) | — |
| 19 | [CI / verification gaps](issues/19-ci-and-verification-gaps.md) | med | moved to [H04](../../docs/platform/tickets/H04.md) | — |
| 20 | [OpenAPI type codegen + integration E2E](issues/20-contract-codegen.md) | high | wontfix | 13 |
| 21 | [Frontend query layer](issues/21-frontend-query-layer.md) | med | wontfix | 05 |
| 22 | [Frontend page decomposition](issues/22-frontend-page-decomposition.md) | med | wontfix | 12, 21 |
| 23 | [Docs / agent map cleanup](issues/23-docs-and-agent-map-cleanup.md) | med | moved to [H04](../../docs/platform/tickets/H04.md) | — |

Author-unit display downstream ("2 cups" → "473 ml") is not a ticket here — it
was `post-v1-route` ticket 04, also closed.
