# backend/platform_app

Use the assigned [roadmap row](../../docs/platform/tickets/README.md), its handoff and the [platform contracts](../../docs/platform/README.md#shared-requirements-for-every-ticket). The parent app’s v1 file map and phase rules apply only to v1.

Start at [main.create_app](main.py) for authentication, feature wiring and the application engine. Routes live in `<feature>_routes` or the feature module's `install`. Add a new feature with one `install` line there. [from_environment](main.py) serves a configured installation. For tests use a temporary SQLite path and registration code.

## Find a change

Start with one row. Test links open the matching HTTP or pure fixture suite in `backend/tests/`.

| Requirement | Python modules | Tests |
| --- | --- | --- |
| [Sign-in and recipe saves](../../docs/platform/spec.md#capture-and-edit) | [`main`](main.py) (sign-in), [`recipe_routes`](recipe_routes.py), [`recipes`](recipes.py), [`operations`](operations.py) (retries), [`persistence`](persistence.py), [`observations`](observations.py) | [P01](../tests/test_platform_p01.py), [operations](../tests/test_platform_operations.py) |
| [History, forks and purge](../../docs/platform/spec.md#archive-and-restore) | [`recipe_routes`](recipe_routes.py), [`history`](history.py), [`recipes`](recipes.py) | [P06](../tests/test_platform_p06.py) |
| [Schema and staged restore](../../docs/platform/architecture.md#persistence-and-integrity) | [`database`](database.py) (registry, startup), [`schema`](schema.py) (create, check), `<feature>_schema`, [`backup`](backup.py) | [F03](../tests/test_platform_f03.py), [every table](../tests/test_platform_persistence_contract.py), [P05](../tests/test_platform_p05.py), [P26](../tests/test_platform_p26.py) |
| [Paste, URL and card review](../../docs/platform/import.md#from-noisy-html-to-a-draft) | [`import_routes`](import_routes.py), [`capture`](capture.py), [`public_url`](public_url.py), [`cards`](cards.py), [`imports`](imports.py) | [P02](../tests/test_platform_p02.py), [P03](../tests/test_platform_p03.py), [P04](../tests/test_platform_p04.py) |
| [Image review and transcription](../../docs/platform/tickets/E03B1.md#ready-check) | [`image_source`](image_source.py) (routes, transcript, approval, release), [`image_copy`](image_copy.py) (bounded decoding, sanitized copy) | [E03B1](../tests/test_platform_e03b1.py) |
| [Local reading of an image](../../docs/platform/tickets/E03B2.md#ready-check) | [`recognition_routes`](recognition_routes.py), [`recognition`](recognition.py) (request, acceptance, handler), [`recognition_jobs`](recognition_jobs.py) (view, refusals, stop, forget), [`page_reading`](page_reading.py) (prompt, answer rules, accepted text), [`recognition_benchmark`](recognition_benchmark.py) | [E03B2](../tests/test_platform_e03b2.py) |
| [Refresh and merge from source](../../docs/platform/tickets/P07.md) | [`import_routes`](import_routes.py), [`refresh`](refresh.py) | [P07](../tests/test_platform_p07.py) |
| [Queued verification](../../docs/platform/import.md#inference-seam) | [`import_routes`](import_routes.py), [`stages`](stages.py), [`stage_schema`](stage_schema.py), [`selection`](selection.py), [`worker`](worker.py) (process), [`worker_ticks`](worker_ticks.py) (the work), [`queue_client`](queue_client.py) | [P20](../tests/test_platform_p20.py), [P21A](../tests/test_platform_p21a.py), [P21B](../tests/test_platform_p21b.py) |
| [Regeneration, card checks and limits](../../docs/platform/tickets/P07B.md) | [`regeneration`](regeneration.py) (routes), [`import_decisions`](import_decisions.py) (what is sent and judged), [`import_limits`](import_limits.py) (calls, time, extensions), [`stages`](stages.py), [`refresh`](refresh.py) (extraction proposals) | [P07B](../tests/test_platform_p07b.py) |
| [Isolated worker supervision](../../docs/platform/install.md#supervise-an-isolated-worker) | [`worker_supervisor`](worker_supervisor.py), [`platform-worker.sh`](../../deploy/platform-worker.sh) | [R01A](../tests/test_platform_r01a.py) |
| [Owner-scoped durable jobs](../../docs/platform/tickets/P22A1b.md) | [`owned_jobs`](owned_jobs.py) (storage), [`owner_work`](owner_work.py) (handlers, dispatch), [`worker_ticks`](worker_ticks.py) | [P22A1a](../tests/test_platform_p22a1a.py), [P22A1b](../tests/test_platform_p22a1b.py) |
| [Food choice for one line](../../docs/platform/tickets/P22A2.md#routes) | [`food_resolution`](food_resolution.py) (routes, eligibility, handler), [`food_resolution_benchmark`](food_resolution_benchmark.py) | [P22A2](../tests/test_platform_p22a2.py) |
| [Measurement span review](../../docs/platform/tickets/P22B.md#routes) | [`food_resolution`](food_resolution.py) (routes, handler, approval), [`span_resolution`](span_resolution.py) (rules), [`span_resolution_benchmark`](span_resolution_benchmark.py) | [P22B](../tests/test_platform_p22b.py) |
| [Offline scoring](../../docs/platform/evaluation.md#scorecard) | [`evaluation`](evaluation.py), [`selection_benchmark`](selection_benchmark.py), [`catalog_benchmark`](catalog_benchmark.py), [`ingredient_benchmark`](ingredient_benchmark.py) | [P09](../tests/test_platform_p09.py), [P10](../tests/test_platform_p10.py), [P12](../tests/test_platform_p12.py), [P20](../tests/test_platform_p20.py) |
| [Saved evaluation runs](../../docs/platform/tickets/P23A1.md#acceptance) | [`evaluation_runs`](evaluation_runs.py), [`evaluation_runs_schema`](evaluation_runs_schema.py), [`evaluation`](evaluation.py) (the child process) | [P23A1](../tests/test_platform_p23a1.py) |
| [Queued evaluation runs](../../docs/platform/tickets/P23A2.md#build-plan) | [`evaluation_queue`](evaluation_queue.py) (states, handler, view), [`evaluation_workflows`](evaluation_workflows.py) (adapters, recorded-answer replay), [`evaluation_runs`](evaluation_runs.py) (routes, comparison) | [P23A2](../tests/test_platform_p23a2.py) |
| [Evaluation bundles](../../docs/platform/tickets/P23B1a.md#ready-check-details) | [`evaluation_bundle`](evaluation_bundle.py) (case reader, sealed families, redaction, preview, export), [`session_values`](session_values.py) (session and cookie values in page text) | [P23B1a](../tests/test_platform_p23b1a.py) |
| [Imported evaluation cases](../../docs/platform/tickets/P23B1b.md#ready-check-details) | [`evaluation_import`](evaluation_import.py) (checks a whole bundle, preview, import), [`evaluation_namespaces`](evaluation_namespaces.py) (storage, the folder a replay reads), [`evaluation_runs`](evaluation_runs.py) (offline replay) | [P23B1b](../tests/test_platform_p23b1b.py) |
| [Training examples](../../docs/platform/tickets/P23B3.md#eligibility-table) | [`training_export`](training_export.py) (consent, eligibility, lines, download), [`evaluation_bundle`](evaluation_bundle.py) (reader, sealed families, redaction) | [P23B3](../tests/test_platform_p23b3.py) |
| [Model qualification](../../docs/platform/tickets/P23B4.md#ready-check) | [`qualification`](qualification.py) (`judge` holds every rule and is pure, then the routes), [`evaluation_queue`](evaluation_queue.py) (identity, evidence) | [P23B4](../tests/test_platform_p23b4.py) |
| [Interchange and manual prompts](../../docs/platform/measurements.md#interchange-v1) | [`interchange_routes`](interchange_routes.py), [`interchange`](interchange.py), [`prompt_exchange_routes`](prompt_exchange_routes.py), [`prompt_exchange`](prompt_exchange.py) | [P08](../tests/test_platform_p08.py), [P28](../tests/test_platform_p28.py), [E03A2](../tests/test_platform_e03a2.py) |
| [Ingredient choices](../../docs/platform/measurements.md#required-examples) | [`recipe_routes`](recipe_routes.py), [`ingredient_models`](ingredient_models.py), [`ingredient_parser`](ingredient_parser.py) | [P10](../tests/test_platform_p10.py) |
| [Units and evidence](../../docs/platform/measurements.md#calculation-rules) | [`measurement_routes`](measurement_routes.py), [`units`](units.py) (unit names and factors), [`measurements`](measurements.py), [`measurement_evidence`](measurement_evidence.py) | [F05](../tests/test_platform_f05.py), [P11](../tests/test_platform_p11.py), [P11_review](../tests/test_platform_p11_review.py), [P12_evidence](../tests/test_platform_p12_evidence.py), [P14](../tests/test_platform_p14.py) |
| [Household foods](../../docs/platform/spec.md#household-catalog) | [`catalog_routes`](catalog_routes.py), [`catalog`](catalog.py), [`catalog_schema`](catalog_schema.py), [`catalog_values`](catalog_values.py), [`catalog_seed`](catalog_seed.py) | [P12](../tests/test_platform_p12.py), [P29_knowledge](../tests/test_platform_p29_knowledge.py) |
| [Stock and tracking](../../docs/platform/spec.md#tracking-and-purchases) | [`stock_routes`](stock_routes.py), [`stock`](stock.py), [`stock_settings`](stock_settings.py), [`stock_packages`](stock_packages.py), [`stock_schema`](stock_schema.py) | [P16](../tests/test_platform_p16.py), [P29](../tests/test_platform_p29.py) |
| [Plans and availability](../../.scratch/engineering-recipes-and-meals/spec.md#meal-composition-and-inventory) | [`cook_routes`](cook_routes.py), [`cook_plan`](cook_plan.py) (`open_plan` loads and refuses), [`plan_lines`](plan_lines.py) (pure scaling and choices), [`stock_check`](stock_check.py) | [opening](../tests/test_platform_cooking_plan.py), [P15](../tests/test_platform_p15.py), [P17](../tests/test_platform_p17.py) |
| [Shopping and receipts](../../docs/platform/spec.md#tracking-and-purchases) | [`groceries`](groceries.py), [`cook_routes`](cook_routes.py) (creation), [`grocery_schema`](grocery_schema.py) | [P17](../tests/test_platform_p17.py), [P18](../tests/test_platform_p18.py) |
| [Shopping for a meal](../../docs/platform/tickets/E05C.md) | [`groceries`](groceries.py) (`create_for_meal`), [`grocery_meals`](grocery_meals.py) (the frozen dinner), [`meals_routes`](meals_routes.py), [`grocery_schema`](grocery_schema.py) | [E05C](../tests/test_platform_e05c.py) |
| [Actions and completion](../../docs/platform/engineering.md#active-behavior) | [`cook_routes`](cook_routes.py), [`engineering`](engineering.py), [`cook_records`](cook_records.py), [`draw_down`](draw_down.py) (what a cook takes from stock) | [E01](../tests/test_platform_e01.py), [E02B1](../tests/test_platform_e02b1.py), [P19](../tests/test_platform_p19.py) |
| [Recipe view format](../../docs/platform/tickets/E02A1.md#acceptance) | [`preference_routes`](preference_routes.py), [`view_preferences`](view_preferences.py), [`view_schema`](view_schema.py) | [E02A1](../tests/test_platform_e02a1.py) |
| [Kitchen display settings](../../docs/platform/tickets/E02A3.md#acceptance) | [`preference_routes`](preference_routes.py), [`view_preferences`](view_preferences.py), [`view_schema`](view_schema.py) | [E02A3](../tests/test_platform_e02a3.py) |
| [Diagram layout](../../docs/platform/tickets/E02B2.md#ready-check-details) | [`preference_routes`](preference_routes.py), [`view_preferences`](view_preferences.py), [`view_schema`](view_schema.py) | [E02B2](../tests/test_platform_e02b2.py) |
| [Conversion reviews](../../docs/platform/engineering.md#active-behavior) | [`conversion_routes`](conversion_routes.py), [`conversion`](conversion.py), [`conversion_transfer`](conversion_transfer.py), [`amount_evidence`](amount_evidence.py), [`conversion_benchmark`](conversion_benchmark.py) | [E03A1](../tests/test_platform_e03a1.py), [E03A2](../tests/test_platform_e03a2.py) |
| [Local graph conversion](../../docs/platform/tickets/E03A3.md#build-plan) | [`conversion_generate`](conversion_generate.py) (request, availability, handler, merge), [`conversion_jobs`](conversion_jobs.py) (latest job, stop, forget) | [E03A3](../tests/test_platform_e03a3.py) |
| [Recipe outputs and links](../../docs/platform/tickets/E04A1.md) | [`recipe_routes`](recipe_routes.py) (review), [`components`](components.py), [`recipes`](recipes.py) | [E04A1](../tests/test_platform_e04a1.py), [shared rules](../tests/test_platform_e04a1_shared.py) |
| [Group promotion](../../docs/platform/tickets/E04A2.md) | [`promotion`](promotion.py), [`recipes`](recipes.py), [`components`](components.py) | [E04A2](../tests/test_platform_e04a2.py) |
| [Linked batches in a plan](../../docs/platform/tickets/E04B.md) | [`component_batches`](component_batches.py), [`cook_plan`](cook_plan.py) | [E04B](../tests/test_platform_e04b.py) |
| [Prepared stock for linked uses](../../docs/platform/tickets/E04C.md) | [`prepared_stock`](prepared_stock.py), [`component_batches`](component_batches.py), [`stock_check`](stock_check.py) | [E04C](../tests/test_platform_e04c.py) |
| [Quantities and stock for a meal](../../docs/platform/tickets/E05B.md) | [`meal_plan`](meal_plan.py) (preview, combined needs, digest), [`component_batches`](component_batches.py), [`stock_check`](stock_check.py) (`check_parts`) | [E05B](../tests/test_platform_e05b.py) |
| [Named and one-off meals](../../docs/platform/tickets/E05A.md) | [`meals`](meals.py), [`meals_routes`](meals_routes.py), [`meals_schema`](meals_schema.py) | [E05A](../tests/test_platform_e05a.py) |
| [Cook sessions](../../docs/platform/tickets/E07A.md) | [`cook_sessions`](cook_sessions.py) (start, frozen snapshot, checks, timers, guidance pause, abandon), [`cook_sessions_routes`](cook_sessions_routes.py), [`cook_sessions_schema`](cook_sessions_schema.py), [`meal_plan`](meal_plan.py) (the reviewed plan), [`history`](history.py) (removal) | [E07A](../tests/test_platform_e07a.py), [E07B](../tests/test_platform_e07b.py) (a fixture clock drives the timers) |
| [One-cook schedule](../../docs/platform/tickets/E08A1a.md#ready-check-details) | [`schedule`](schedule.py) (`solve` is pure: tasks from the frozen snapshot, search, target, missing times) | [E08A1a](../tests/test_platform_e08a1a.py) |
| [Reading a preference](../../.scratch/preferences/spec.md) | [`preferences`](preferences.py) (value, origin and reason for every setting), [`preference_subjects`](preference_subjects.py) (owners and subject names), [`learning_evidence`](learning_evidence.py) (what was learned) | [Preferences](../tests/test_platform_preferences.py) |
| [Learning and overrides](../../docs/platform/spec.md#learning-without-maintenance) | [`observations`](observations.py), [`learning`](learning.py) (routes and writes), [`learning_schema`](learning_schema.py), [`learning_scoring`](learning_scoring.py) | [P25](../tests/test_platform_p25.py), [P26](../tests/test_platform_p26.py) |

## Schema owners

Each module holds one feature's tables, indexes, triggers and seeds.

| Owner | Definitions |
| --- | --- |
| Accounts in [`main`](main.py) | [`accounts_schema`](accounts_schema.py) |
| [`recipes`](recipes.py), [`operations`](operations.py), [`observations`](observations.py), [`history`](history.py) | [`recipes_schema`](recipes_schema.py), [`operations_schema`](operations_schema.py), [`observations_schema`](observations_schema.py), [`history_schema`](history_schema.py) |
| [`imports`](imports.py), [`stages`](stages.py), [`prompt_exchange`](prompt_exchange.py) | [`imports_schema`](imports_schema.py), [`stage_schema`](stage_schema.py), [`prompt_exchange_schema`](prompt_exchange_schema.py) |
| [`image_source`](image_source.py) | [`image_source_schema`](image_source_schema.py) |
| [`recognition`](recognition.py) | [`recognition_schema`](recognition_schema.py) |
| [`owned_jobs`](owned_jobs.py), [`conversion`](conversion.py) | [`owned_jobs_schema`](owned_jobs_schema.py), [`conversion_schema`](conversion_schema.py) |
| [`measurements`](measurements.py), [`measurement_evidence`](measurement_evidence.py) | [`measurements_schema`](measurements_schema.py), [`measurement_evidence_schema`](measurement_evidence_schema.py) |
| [`catalog`](catalog.py), [`stock`](stock.py), [`groceries`](groceries.py) | [`catalog_schema`](catalog_schema.py) with [`catalog_seed`](catalog_seed.py), [`stock_schema`](stock_schema.py), [`grocery_schema`](grocery_schema.py) |
| [`cook_plan`](cook_plan.py), [`cook_records`](cook_records.py) | [`cook_plan_schema`](cook_plan_schema.py), [`cook_records_schema`](cook_records_schema.py) |
| [`meals`](meals.py) | [`meals_schema`](meals_schema.py) |
| [`cook_sessions`](cook_sessions.py) | [`cook_sessions_schema`](cook_sessions_schema.py) |
| [`food_resolution`](food_resolution.py), [`span_resolution`](span_resolution.py) | [`food_resolution_schema`](food_resolution_schema.py), [`span_resolution_schema`](span_resolution_schema.py) |
| [`view_preferences`](view_preferences.py), [`learning`](learning.py) | [`view_schema`](view_schema.py), [`learning_schema`](learning_schema.py) |
| [`evaluation_runs`](evaluation_runs.py), [`evaluation_queue`](evaluation_queue.py) | [`evaluation_runs_schema`](evaluation_runs_schema.py) |
| [`evaluation_namespaces`](evaluation_namespaces.py) | [`evaluation_namespaces_schema`](evaluation_namespaces_schema.py) |
| [`qualification`](qualification.py) | [`qualification_schema`](qualification_schema.py) |
| [`training_export`](training_export.py) | [`training_export_schema`](training_export_schema.py) |

## Boundaries

- Derive user and household from the authenticated actor. Check nested IDs. Use `read_transaction` for a consistent snapshot. Make every new write through [operations.run](operations.py), which checks for a saved reply before the feature checks stale versions and stores it with the effects and observations.
- Give each new write route a sample in the [write contract](../tests/test_platform_write_contract.py). Refuse a stale edit through [stale.py](stale.py), and list its code there. Every other refusal code is in [refusals.py](refusals.py).
- Cut a long list short through [lists.py](lists.py).
- Start every action on a cooking plan with [cook_plan.open_plan](cook_plan.py), and deduct a cook only through [draw_down.take](draw_down.py). See the [rules](../../.scratch/cooking-plan/spec.md#rules).
- Keep revisions immutable. Extend [history.dependencies](history.py) when adding a durable reference. Add it to `REMOVAL_BLOCKS` there if it must stop a permanent removal. Recheck dependencies on purge. Follow the [schema policy](../../docs/platform/implementation.md#schema-changes). Edit the feature's `*_schema` module, import a new one in `database.py`, register it once in `FEATURES` and prove fresh creation, populated restart and same-schema restore.
- Store and release source bytes only through `keep_bytes`, `stored_bytes` and `release_bytes` in [imports.py](imports.py). A new table that names a blob must be counted there.
- Keep HTTP and model work outside transactions. [Worker.tick](worker_ticks.py) alternates between import stages and owner jobs. Register an owner's `Handler` in [`owner_work`](owner_work.py) and let [`owned_jobs`](owned_jobs.py) own every state change. Use the [fake queue](../tests/fake_queue.py) for tests.
- Use [platform_browser_server.py](../tests/platform_browser_server.py) for isolated signed-in browser tests. Keep v1 data untouched.

## Verify

From `backend/` run `uv run pytest tests/test_platform_p01.py` with the relevant suite substituted. Run `uv run pytest -n auto --dist worksteal` for the backend pass.

[Implementation rules](../../docs/platform/implementation.md#ticket-conventions) · [Isolated fixtures](../../docs/platform/testing.md#fixture-rules) · [Required suites and evidence](../../docs/platform/testing.md#finish-the-ticket)
