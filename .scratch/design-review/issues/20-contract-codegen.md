# Generate `types.ts` from OpenAPI; real-backend E2E per resource

Status: wontfix
Type: task
Severity: high
Blocked by: 13
Parent: ../README.md

## Problem

`types.ts` is a hand mirror kept in sync by dated diff logs (three copies of
the contract: FE types, FE spec §5, BE spec §5). FE unions (`GroceryListStatus`,
`GroceryLineSource`, `AvailabilityStatus`) have no BE counterpart. Stale header
path (`docs/spec.md`), dead duplicate `ApiError` interface. Real-backend E2E
covers only auth + recipes — grocery, inventory, cook are MSW-only, which is
where the error-string drift (ticket 05) survived.

## Options

- **(recommended)** BE `Literal[...]` enums (ticket 13) → `openapi-typescript` generation + CI diff check; drop FE spec §5 copy; add one happy path + one 409 path per resource to `test:integration`.
- Keep manual mirror + backend JSON-schema snapshot test against MSW fixtures.

## Acceptance

- CI fails when BE schemas change without regenerating types.
- Integration suite covers grocery create→submit→archive, inventory collision, cook.

## Source

Wave-1 contract #2, #3; frontend-data (types.ts).

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. Generates types for the v1 API. Platform browser journeys run against the real backend.
