# Exact unit factors + tolerance in netting (phantom shortfalls)

Status: wontfix
Type: task
Severity: high
Blocked by: —
Parent: ../README.md

## Problem

Rounded US-volume factors disagree (16 × 14.7868 ≠ 236.588). Need 16 tbsp
sugar, have 1 cup → status `short`, `group_short=0.0008`; grocery emits a
0.0008 ml line; cook logs "clamped to 0". All `short <= 0` / `remaining <= 0`
checks are exact float compares.

## Evidence

- `backend/app/units.py:154-156`; `services/inventory_math.py:290,407,529`

## Options

- **(recommended)** Derive volume factors from one exact root (tsp = 4.92892159375 ml; tbsp = 3 tsp; cup = 16 tbsp; …) and add `covers(have, need)` with a relative epsilon used at all three netting sites.
- Store base amounts as `Decimal` / integer micro-units.

## Acceptance

- Tests: tbsp↔cup, tsp↔tbsp round-trips yield `ok`, no grocery line, no clamp.

## Source

Wave-1 domain #1.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Reproduced on 2026-12-23, in v1 code only. Platform units are exact fractions.
