# Grocery submit must not overwrite inventory `display_unit`

Status: ready-for-agent
Type: task
Severity: high
Blocked by: —
Parent: ../README.md

## Problem

Generated grocery lines carry the canonical unit; submit passes it into the
inventory upsert whose `coalesce(excluded.display_unit, …)` overwrites the
user's preference. Probe: milk with `display_unit="Cups."` → after submitting a
"2 cups milk" line → `display_unit="ml"`, rendered "473 ml".

## Evidence

- `services/inventory_math.py:160,375-400`, `routers/grocery.py:320-347`, `routers/inventory.py:85`, `pages/Inventory.tsx:121-123`

## Options

- **(recommended)** Submit sends `display_unit=None` for `source="generated"` lines.
- Only PATCH sets `display_unit`; POST and submit never touch it.

## Acceptance

- Backend test: submit of a generated line leaves an existing `display_unit` unchanged; new rows still get one.

## Source

Cross-seam A #1. Related: post-v1-route ticket 04 (display-unit preference).
