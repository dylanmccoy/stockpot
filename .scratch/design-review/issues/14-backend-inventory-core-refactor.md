# Deduplicate inventory netting, upsert and ORM↔calc adapters

Status: wontfix
Type: task
Severity: med
Blocked by: 11
Parent: ../README.md

## Problem

- Netting (pos/compat/incomp filter + short/covered decision) copied 3× in `check_availability` / `generate_lines` / `deduct_calc` (`inventory_math.py:279-314,376-414,470-508`).
- "opaque → raw else `to_base`" fallback repeated at 5 call sites; buckets stringly typed `"opaque:<tok>"`; statuses/reasons magic strings.
- `add_quantities` dead/duplicate branches (`units.py:406-454`).
- `parse_ingredient` returns a dict splatted into `RecipeIngredient(**row)` (`recipes.py:75,94-97`).
- Inventory upsert copied line-for-line into grocery submit (`inventory.py:63-101`, `grocery.py:329-356`).
- `_stock_rows` / `_req_lines` duplicated (`recipes.py:102-131`, `grocery.py:88-98,139-157`); unused `aggregate(multiplier=)`.
- Fat PATCH/submit handlers (`inventory.py:104-183`, `grocery.py:291-360,431-475`).

## Options

- **(recommended)** `units.to_canonical()` total function + `Bucket` value object + `StrEnum`s; `net_group()` used by all three calcs; `ParsedIngredient` dataclass; `services/inventory_repo.py` (`upsert_inventory`) + adapters (`stock_rows`, `req_lines`); handlers split validate → plan → apply.
- Incremental: extract upsert + adapters only.

## Acceptance

- Existing pytest suite green, no behaviour change; each duplicated block exists once.

## Source

Wave-1 domain #2–#6, #10; backend-http #1–#3.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Refactors v1 inventory code that goes away with v1.
