# CI / local verification gaps

Status: wontfix — replaced by [H04](../../../docs/platform/tickets/H04.md)
Type: task
Severity: med
Blocked by: —
Parent: ../README.md

## Problem

- CI does not run: pylint (`make lint-backend`), `npm run format:check`, `shellcheck -x deploy/*.sh`, the visual `test:e2e` suite (baselines committed), PSScriptAnalyzer.
- Default `playwright.config.ts:21-25` `testIgnore` misses `*.production.spec.ts`, so `test:e2e` runs prod smoke against the dev server.
- 5 Playwright configs repeat `forbidOnly/retries/reporter/trace`; ports 8971-8977 hardcoded; CI jobs repeat setup steps.
- Local `make test` ≠ CI set; no single "verify everything" command. README CI section omits `test:e2e:deployment-update`; CLAUDE.md command table omits `test:e2e:deployment*`.

## Options

- **(recommended)** `make verify` mirroring CI 1:1 and CI calls make targets; add the missing linters/suites; allow-list `testMatch` per config via a `baseConfig()` helper (or one config with `projects`); composite action for shared CI setup.

## Acceptance

- CI runs pylint, format:check, shellcheck, visual e2e; `npm run test:e2e` runs only visual specs.

## Source

Wave-1 contract #4–#6, #10; deploy #9; cross-seam D #7.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H04](../../../docs/platform/tickets/H04.md). The rest is not carried over.
