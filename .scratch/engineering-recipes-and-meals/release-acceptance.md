# Engineering recipes and meals release acceptance

The checks use a signed-in household, disposable SQLite databases and isolated browser ports. No live household deployment or data was touched.

| Scenario | Evidence |
| --- | --- |
| Pancakes | `frontend/e2e/recipes.integration.spec.ts` covers manual links, reordered identities, doubled portions, branch views and rejected cycles. `recipe-scaling.integration.spec.ts` and `guided-schedule.integration.spec.ts` cover scaling and unchanged timing. Reference checks leave history and stock untouched in `kitchen-reference.integration.spec.ts`. |
| Carbonara | `recipes.integration.spec.ts` verifies the 150 ml reserve and no extra grocery demand. `engineering-trace.integration.spec.ts` follows scoped references with keyboard and touch at double scale. |
| Lasagna | `component-engineering.integration.spec.ts` covers grouped and unified views, scaled linked methods, narrow layout, scoped references, landscape PDF and both meal print formats. It also checks stock and purchase sourcing in print. `test_recipe_components.py` covers nested batches, cycle rejection and edits. `test_recipes.py` covers divided quantities. |
| Steak dinner | `test_meal_requirements.py::test_steak_dinner_combines_before_netting_and_generates_one_shortfall` checks 1,350 g potatoes, 130 g butter and a single 30 g shortfall against 100 g stock. `recipes.integration.spec.ts` reopens a named meal in a second browser context and changes one run without changing the saved plan. |
| Timing | `test_cooking_schedule.py` checks the 45-minute plan, target shift, delay, equipment conflicts, missing durations and persisted timers. `test_release_cross_feature.py` checks midnight rollover. `guided-schedule.integration.spec.ts` changes views during a running session and checks the timer, schedule and checks. |
| Partial cooking | `test_partial_completion.py`, `test_meal_recording_concurrency.py` and `test_meal_completion.py` cover frozen sources, retained yield, abandonment, no-deduction recording, concurrent retries and rollback. `partial-completion.integration.spec.ts` and `recording-retry.integration.spec.ts` cover reload and lost responses. |
| Conversion | `conversion.integration.spec.ts`, `website-import.integration.spec.ts`, `image-import.integration.spec.ts`, `manual-conversion.integration.spec.ts`, `local-conversion.integration.spec.ts` and `hosted-conversion.integration.spec.ts` exercise review and recovery. HTTP tests in `test_hosted_conversion.py`, `test_local_conversion.py` and `test_conversion_drafts.py` check consent, disabled providers, redaction and provenance using controlled providers. |
| Accessibility and preferences | `recipe-layout.integration.spec.ts`, `engineering-trace.integration.spec.ts`, `kitchen-reference.integration.spec.ts` and `recipe-print.integration.spec.ts` cover responsive layouts, focus, touch, appearance and print. `KitchenReference.test.tsx` covers denied wake lock. `test_format_preferences.py` and `recipe-formats.integration.spec.ts` check personal preferences and precedence. |

## Cross-feature and upgrade checks

- `test_release_cross_feature.py` combines a nested saved substitution, fixed scaling, independent dish portions and shared prepared stock. Requirements, grocery and cooking snapshots agree, and planning leaves stock untouched.
- `test_release_upgrade.py` opens a synthetic populated database generated through the pre-feature app at `720c4cd`. It checks legacy recipes, inventory, checked groceries and audit history, saves a new meal, restarts, backs up and restores, then repeats the checks. The fixture removes session tokens.
- `smoke.production.spec.ts` serves the production build from FastAPI and checks that both development routes return the in-app not-found page. The built assets were also scanned for prototype module names and distinctive fixture text.
- Legacy update compatibility and authentication are exercised in `test_recipes.py` and `test_meals.py`. Conversion drafts and personal preferences have separate access checks.

## Verification

- Backend full suite passed with 1,105 tests before the final midnight test was added. The two cross-feature tests passed afterward. The final suite collects 1,106 tests.
- Frontend typecheck, lint, 457 unit tests and production build passed.
- Production browser suite passed all 13 tests. The final integration browser suite passed all 52 tests, including the linked-meal print and stock/purchase checks.

Browser checks use emulated viewport and touch settings. Physical devices, live AI services and live household deployment were outside this verification.
