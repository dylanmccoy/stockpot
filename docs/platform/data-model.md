# Platform storage and shared IDs

[Plan](README.md) · [F01](tickets/F01.md) · [Executable examples](../../backend/tests/test_platform_f01.py)

A component use identifies one request. A batch identifies the work shared by those requests.
Follow [two uses](examples/batch.json) into [one cook](examples/session.json) and [the surviving food](examples/redirects.json).
The [job](examples/job.json) and [evaluation](examples/manifest.json) reuse synthetic inputs only.
The [relationships](#proposed-relationships) after the shipped contracts have shipped too.

## Shipped inventory

Fresh temporary SQLite file at `9a282523b0b26383af14a8d1bfabc07bd66cfa02` (main).
51 application tables and eight explicit indexes. SQLite owns internal tables and
generates the other indexes from primary and unique keys. They follow the table owner.
Each row names its [platform](../../backend/platform_app) module.
[F03](tickets/F03.md) moved each owner's SQL into that feature's `*_schema` module.
See the [owner map](../../backend/platform_app/AGENTS.md#schema-owners).
Every saved reply stores an actor, operation ID, request hash, original response
and the records it is about. [Six feature stores](../../.scratch/operation-receipts/spec.md)
merged into `operations` after that baseline, so 45 of the 51 tables remain.
The table below adds fifteen later ones. The owner map covers the rest.

| Table | Named indexes | Feature owner | Persisted meaning |
| --- | --- | --- | --- |
| `platform_version` | — | `database.py` | Single compatibility marker |
| `households` | — | `accounts_schema.py` | Private data boundary |
| `users` | — | `accounts_schema.py` | Username, password hash and household |
| `sessions` | — | `accounts_schema.py` | Expiring login token hash → user |
| `join_codes` | `join_codes_household` | `accounts_schema.py` | Hash of a code that adds one member, who made it, its state and expiry |
| `recipes` | — | `recipes.py` | Household head, archive state and fork source revision |
| `revisions` | — | `recipes.py` | Immutable numbered document, parent, author and reason |
| `revision_foods` | `revision_foods_revision` | `recipes_schema.py` | A copy of the foods that each current revision names, by the ID in the document ([ADR 0002](../adr/0002-recipe-json-is-the-source-of-truth.md)). A new revision and a removal change it, through `recipe_foods.py` |
| `recipe_words` | none, as a full-text table (FTS5) finds words by itself | `recipes_schema.py` | A copy of the title, ingredient lines and steps of each recipe's current revision, archived ones too. A new revision and a removal change it, through `recipe_words.py`. SQLite keeps five helper tables beside it |
| `operations` | — | `operations.py` | One saved reply per client write, with the records whose removal erases it |
| `observations` | — | `observations.py` | Versioned event per actor, operation and effect key |
| `purge_authorizations` | — | `history.py` | Temporary revision deletion gate |
| `source_blobs` | — | `source_blobs.py` | Compressed bytes per household and uncompressed digest |
| `import_sources` | — | `imports.py` | Origin, method, media, capture date and blob reference |
| `recipe_pictures` | `recipe_pictures_blob` | `recipe_pictures_schema.py` | A recipe’s one photo or chosen drawing, with its own version |
| `recipe_tags` | none, a unique key finds a name | `recipe_tags_schema.py` | A word that a household puts on its recipes, as first written, a form to compare it by, and a version. It goes with its last recipe |
| `tagged_recipes` | `tagged_recipes_tag` | `recipe_tags_schema.py` | Which recipe has which tag. No revision has a part in it |
| `imports` | — | `imports.py` | Source, draft head, state and optional saved recipe |
| `import_drafts` | — | `imports.py` | Immutable parented document and actor |
| `import_runs` | — | `imports.py` | Versioned extraction evidence |
| `import_stages` | `import_stages_due`, `import_stages_import`, `import_stages_budget` | `stage_schema.py` | Selection and notes attempts, lease, external_id, frozen scope, prompt hash, the model’s answer, decisions and active time |
| `import_stage_grants` | — | `stage_schema.py` | One row per confirmed extension. Raises one limit for one original import and task |
| `prompt_exchanges` | — | `prompt_exchange.py` | Actor, base, prompt digest, draft and applied revision |
| `owned_jobs` | `owned_jobs_due`, `owned_jobs_owner` | `owned_jobs.py` | Owner attempts, provider acknowledgement, prompt hash and the model’s answer |
| `owned_job_grants` | `owned_job_grants_owner` | `owned_jobs.py` | One row per continuation, keyed by household and operation. Raises one limit for one owner and task |
| `conversions` | — | `conversion.py` | Pinned engineering review and disposition, its exchange or transfer origin and conflicts |
| `personal_display_preferences` | — | `measurements.py` | User's measurement display mode |
| `household_measurement_settings` | — | `measurements.py` | Household estimate trust |
| `measurement_evidence` | — | `measurement_evidence.py` | Immutable attributed measurement payload |
| `measurement_preferences` | — | `measurement_evidence.py` | Household unit per food key, state and basis |
| `recipe_view_preferences` | — | `view_schema.py` | Reader format and version per user |
| `recipe_view_overrides` | — | `view_schema.py` | Format per user and recipe |
| `kitchen_view_preferences` | — | `view_schema.py` | Kitchen display settings and version per user |
| `recipe_diagram_layouts` | — | `view_schema.py` | Row order, stage widths, version and source revision per user and recipe |
| `interface_preferences` | — | `view_schema.py` | Chef or dev mode and version per user |
| `household_settings` | — | `view_schema.py` | Usual dinner time and version per household |
| `food_categories` | `category_scope_name` | `catalog_schema.py` | Scoped normalized category |
| `foods` | `food_scope_name_form` | `catalog_schema.py` | Scoped food, form, category and state |
| `food_aliases` | `alias_scope_name` | `catalog_schema.py` | Scoped normalized alias → food |
| `food_relations` | `relation_scope` | `catalog_schema.py` | Directed satisfaction or substitution with evidence |
| `stock_settings` | — | `stock_schema.py` | Tracking mode and version per scope and target |
| `stock_balances` | — | `stock_schema.py` | Household food, unit, state and basis → versioned balance |
| `stock_changes` | — | `stock_schema.py` | Ordered before/after ledger with reversal links |
| `grocery_lists` | — | `grocery_schema.py` | Household list and decisions, owned by a recipe revision with its plan version, or by one `grocery_meals` row |
| `grocery_meals`, `grocery_meal_revisions` | `grocery_meal_revisions_revision` | `grocery_schema.py` | The dinner a meal list was made for, frozen, and every recipe revision it uses |
| `shopping_items` | `shopping_items_household`, `shopping_items_recipe` | `shopping_schema.py` | One thing on the household’s shopping list, with its own version, why it is there, who ticked it and what was bought ([H07](tickets/H07.md#the-table)) |
| `purchase_defaults` | — | `grocery_schema.py` | Versioned package size by food and bucket |
| `cook_plans` | — | `cook_plan.py` | Personal recipe revision, version and working choices |
| `cook_reviews` | — | `cook_records.py` | Actor's frozen plan and stock review |
| `cook_records` | — | `cook_records.py` | Immutable result per review with revision and effects |
| `planned_meals` | `planned_meals_day`, `planned_meals_recipe`, `planned_meals_meal`, `planned_meals_cook_session` | `planned_meals_schema.py` | A recipe, a saved meal or leftovers on one day, with the cook that fulfilled it |
| `learning_observation_order` | — | `learning_schema.py` | Observation sequence for replay |
| `learning_invalidations` | — | `learning_schema.py` | Attributed supersession history |
| `learning_state` | — | `learning_schema.py` | Active rule version and enabled flag |
| `learning_rules` | — | `learning_schema.py` | Versioned rules per household, owner and capability |
| `learning_runs` | — | `learning_schema.py` | Fingerprint and result of replay |
| `learning_resets` | — | `learning_schema.py` | Subject cutoffs |
| `learning_disabled` | — | `learning_schema.py` | Disabled sequence intervals |
| `learning_overrides` | — | `learning_schema.py` | Explicit subject choices |

Only five tables start populated. Initialization leaves one `platform_version` row, the schema identity.
[Catalog seed](../../backend/platform_app/catalog_seed.py) version `2026-12-2` owns the
eight categories, 378 foods, their aliases and 48 directed relations. One more
food is `food:tap-water`, added separately by [stock_schema.py](../../backend/platform_app/stock_schema.py)
as curated Tap water with six aliases and no category. Dylan decides what is in the list ([B12](tickets/B12.md)). Retain both seed sources, their exact IDs
and normalized values, all with null household.
All other tables start empty. No registration or household defaults are seed data.

Revision, import draft, measurement, stock and cook record immutability triggers follow their tables.
Learning owns `order_learning_observation` on observations. [F03](tickets/F03.md#verification)
compared every column, constraint, trigger and seed with this baseline.
[`test_fresh_file_matches_registered_definitions`](../../backend/tests/test_platform_f03.py)
now checks fresh creation against the current feature definitions.

## Shipped contracts

**Version boundaries.** The schema identity marks database compatibility only. It is
derived from the current definitions and seeds, stored in `platform_version` and compared
together with the file's actual structure. Each identity that shipped has a number, its
[schema version](implementation.md#schema-changes).
Keep recipe `document.version` 1, observation envelope 1, backup manifest
`schema_version` 1 and evaluation formats independent. A revision ID selects
immutable content. Its number orders history. A mutable plan, preference or review
version tests freshness (treat it as opaque). An owner input version orders work.
An attempt identifies a try against that input. Neither is a database version.

**Recipes and review.** [Document](../../backend/platform_app/recipes.py) belongs
to a revision. Its groups, ingredient lines, choices, steps, actions and results
have occurrence IDs. Action `step_id` resolves to the full prose. Prerequisites
and input allocations stay in that graph. [E04A1](tickets/E04A1.md) adds
`outputs[]` and `components[]` to the same JSON. A use has its own `id` and
optional parent `action_id`. Its flat `recipe_id`, `revision_id`, `output_id`
are all present or all absent (relink needed). Resolve output inside the reviewed
child revision. Check the household and cycles. Preserve IDs on in-place relabel.
A same-household fork gives uses, actions and outputs fresh IDs, remaps local
action references and keeps the reviewed child links. A portable import as a copy
gets fresh IDs and requires explicit local relinking. Never join by label.
An optional output `food_id` maps prepared stock. Missing yield stays unknown.

[B03A](tickets/B03A.md) adds `automatic` to a line's `interpretation`. True means that saving
the recipe read the line and matched its foods, and nobody chose them. The field is absent
otherwise. Read a cook's choice only where it is absent. `recipe.saved` covers a match, and
no `food.selected` is recorded. The number of foods without a match is in the save's reply only.

[E03A1](tickets/E03A1.md) stores a household review, attributed to its actor.
POST `/api/recipes/{id}/engineering-conversions` pins `base_revision`. PATCH
`/api/engineering-conversions/{id}` checks draft `version` and keeps the edited `document`,
marked `passages`, `provenance` and `warnings` separate from source. All writes
carry `operation_id`. Only an explicit approve decision against a current base
and valid complete graph can apply the edit and record `applied_revision`.
Reject or cancel closes the review. A changed source leaves edits available.
Keep the source prose and reviewed allocation evidence. Unknown time and yield
stay warnings. A generated answer is merged into the draft and never overwrites
corrections.

[E03A2](tickets/E03A2.md) adds three columns to `conversions`. `exchange_id` is the
`engineering-exchange/1` response the review opened, unique across reviews. Once
held, the exchange takes no further validation or decision of its own, and
`conversion.decide` closes both records with the same `applied_revision`.
`origin_conversion_id` names the review a transferred draft came from.
`conflicts` is what a transfer could not carry, each blocking approval until it
is repaired or discarded. A transfer creates a new review against the latest
revision and leaves the earlier one unchanged.

[E03A3](tickets/E03A3.md) adds `conversions.generated`, a list of
`{from, record}`. A record is one applied local answer as `{graph, job_id,
attempt, input_version, source_digest, versions, requested}`. `from` is the
review version from which the saved draft was built on it. The base of the next
merge is the record for the draft's version, and a save naming `drafted_from`
brings back the base of that version. The request is an `owned_jobs` row with
owner `conversion`, the review ID, task `graph-conversion` and the review
`version` as `input_version`. POST `/api/engineering-conversions/{id}/generate`,
`/generate/cancel` and `/availability` drive it. A review view adds
`generation`, `generated` (the current base) and, outside the saved reply,
`local`. An answer applies only while the review, its version, its source and
the recipe head are unchanged. A disagreement is a conflict whose ID starts
`generated:` and ends with `#` and a digest of the generated value. It is not
transferred to a later revision. Permanent removal forgets the wording the jobs
carry.

[B05](tickets/B05.md) opens a review by itself after an import. Its `provenance.method`
is `automatic`, and `provenance.automatic` is true until a person edits, requests or
decides it. Its job holds `automatic` in `requested`, so the worker sends it only
while no import check and no other job needs the queue. A new recipe revision, archiving
or a person's own draft closes such a review.

**Images.** [E03B1](tickets/E03B1.md) adds two tables in
[image_source_schema.py](../../backend/platform_app/image_source_schema.py).
`image_sources` holds one upload: digest, size, origin, attribution, capture time,
state and pin. `image_transcripts` holds its one text and `version`. The sanitized
bytes stay in `source_blobs`, shared per household and digest by images, imports and recipe pictures.
[Release](../../backend/platform_app/source_blobs.py) counts all three reference tables and
deletes bytes with the last reference. Identical uploads never share a transcript.
PATCH and approve check the transcript `version`. Approval saves one recipe and
pins `recipe_id`, `approved_revision`, `approved_version` and `reading_rules` in
that transaction, then freezes the text. Purge clears the recipe and revision
links and keeps the image. Recipe reads carry `source_image_id`. Conversion
`provenance` copies the pin and image facts, never the live transcript.
[E03B2](tickets/E03B2.md) asks for a reading as an owned job of kind `image_source`,
bound to the transcript `version` and the image `digest`. The job row holds the
reading. `image_reading_decisions` in
[recognition_schema.py](../../backend/platform_app/recognition_schema.py) holds what
a person decided when they accepted it. Accepting writes text through the same
versioned update as PATCH. Removing the image deletes both.

**Recipe pictures.** [H05](tickets/H05.md) adds `recipe_pictures` in
[recipe_pictures_schema.py](../../backend/platform_app/recipe_pictures_schema.py), at most
one row per recipe. A row holds either a photo (`digest`, `media_type`, `width`, `height`
and a nullable `origin`) or a `drawing` as JSON. The database refuses both and neither.
Its `version` is random, because clearing deletes the row. No revision, recipe read or
export names it. A variant copies the row, and purge deletes it and releases its bytes.
Routes and drawing fields are in the [ticket](tickets/H05.md#routes-and-drawing-fields).

**Planned meals.** [H06](tickets/H06.md) adds `planned_meals` in
[planned_meals_schema.py](../../backend/platform_app/planned_meals_schema.py), one row per
plan. It names a recipe, not a revision, or a saved meal. The database keeps that subject and
the `kind` for good. `planned_on` is a plain date without a time zone, sent by the client.
A cook link names a `cook_records` row or a cook session. Whether the plan is cooked is
worked out from it on each read. Purge deletes a recipe's plans, and deleting a saved meal
deletes its plans. Routes and columns are in the [ticket](tickets/H06.md#the-table).

**Food proposals.** [P22A2](tickets/P22A2.md) adds `food_proposals` in
[food_resolution_schema.py](../../backend/platform_app/food_resolution_schema.py).
One row compares one ingredient choice at a pinned revision and freezes the line,
the eligible catalog foods and the import evidence. One proposal stays open per
occurrence, requirement and choice. A ranking job only orders frozen food IDs.
Approval is the only write. It rechecks the pinned revision, the food and its
relationship, then saves `selection_evidence` on a new revision. Purge forgets the
proposals and their job text. Routes and states are in the
[ticket](tickets/P22A2.md#routes).

**Measurement reviews.** [P22B](tickets/P22B.md) adds task `measurement-spans` to
`food_proposals`, with no requirement or choice and one open review per line.
The frozen input is the raw line, the import conflict and the source family.
The answer names spans by code-point offsets.
[span_resolution.py](../../backend/platform_app/span_resolution.py) checks every
span and claim against the frozen line. A term retry is a new owner input version,
and the view folds the completed jobs. Approving saves only what the ingredient
parser reads from the chosen parts. `challenge_candidates` in
[span_resolution_schema.py](../../backend/platform_app/span_resolution_schema.py)
keeps one unverified record of unfamiliar wording per household, proposal,
occurrence and proposal digest. It is inserted with the job result and removed
by purge. Its review state is not stored there. Routes are in the
[ticket](tickets/P22B.md#routes).

**Reader and cook.** GET/PATCH `/api/preferences/recipe-view` uses a private
user default (`format`, initially traditional at `version` 0). For a recipe,
GET returns nullable `recipe_override` and the resulting `effective` format.
PATCH takes `operation_id` and reader `version`. To set an override send
`recipe_id` and `recipe_format`, null to clear. The version covers both. A temporary
switch saves nothing. Neither format changes the recipe or another user's view.
Keep measurement display mode separate.

GET/PUT `/api/preferences/kitchen-view` holds the reader's `density`, `text_size`,
`theme` and `monochrome` under its own `version`. PUT takes `operation_id`, `version`
and all four. Kitchen view, fullscreen and the screen wake request are never stored.
`theme` is `device` until someone chooses `light` or `dark`. The browser turns `device`
into the light or dark of that device.

GET/PUT `/api/preferences/interface` holds one person's `mode`, `chef` until they choose
`dev`. Mode is a display choice and no permission, so no other read may depend on it.
GET/PUT `/api/preferences/household` holds the `dinner_at` that all members share, `18:30`
until one of them changes it. It is the clock at home as `HH:MM`, with no time zone
([B01-D1](followups.md#decisions)). Each of the two has its own `version`. A read stores no row.

[Cook plans](../../backend/platform_app/cook_plan.py) pin actor and recipe
choices, scale and checks to a revision. Preview is read-only. Save checks
`base_revision` and `version`. P19 freezes that plan and selected choices in
an actor's review. POST `/api/cook-records` takes `operation_id`, `review_id`, optional
edits and deduction flag. A unique review produces one record containing
requested and actual amounts and linked stock changes. `retained` is text only.
Keep this independent of session progress and completion keys.

**Jobs.** [Owned jobs](../../backend/platform_app/owned_jobs.py) keys one attempt
by household, owner kind and ID, input version and digest, task and attempt.
The job ID is generated separately. No generic owner foreign key or actor column
exists. An [import link](tickets/B04.md#for-later-tickets) is the owner ID of its jobs and has no other record.
Every other owner must authorize the actor via its own record and verify the
current version before publishing. An ID in payload text grants no access.
Import stages still use `external_id`. [Owner work](../../backend/platform_app/owner_work.py)
dispatches owned jobs in turn with imports. Each owner kind has one handler in `HANDLERS` of
[worker_ticks](../../backend/platform_app/worker_ticks.py), with its tasks and `load`, `validate` and `apply`. `food_proposal` has tasks `food-rank` ([P22A2](tickets/P22A2.md)) and `measurement-spans` ([P22B](tickets/P22B.md)).

Same key and frozen text replay the row. Different bytes under that key or a
second digest at the same owner version conflict. Commit the 120-second claim
before I/O. An acknowledged `remote_id` resumes by poll. A lost acknowledgement
stays uncertain pending explicit resolution. Never infer active time from waiting.
Per owner, allow 100 submissions and 3600 measured active seconds across its tasks.
Per task, allow three retries. Each `owned_job_grants` row records one continuation
by `operation_id`. It raises `calls` or `active_time` for one task, never retries.
Resubmission costs a call, polling costs none. A connection that fails before
sending returns its call. Active time is unknown after a preemption that a poll
saw, a lost acknowledgement or an end without start and finish times. Unknown time
stops nothing. Check household, live claim, cancellation and
owner version on return. Superseded work cannot publish.

`prompt_sha256` names the messages sent last. `answer` keeps the first 20,000
characters of what the model said, also when it was refused, and `answer_cut` says
that more came. No job reply, log or export holds them. `forget` clears all three,
and an answer that arrives after a removal is not stored. [P23A3](tickets/P23A3.md#ready-check)

`import_stages` keeps the same facts as `prompt_sha256`, `raw_output` and
`raw_output_cut`, also for a substituted model. Deleting the import clears them. A
retry reads `raw_output` only after `invalid_result`, so it never builds on an answer
that failed as `model_substituted`.

After `uncertain_submission` a hash names messages that may never have arrived.

## Proposed relationships

These are the logical keys that each producer implemented.
Every reference below stays within one authenticated household unless explicitly
private to an actor. IDs in the examples are synthetic. Scope them even when two
examples happen to use the same string.

| First producer and feature | Key, scope and cardinality | Readers and constraints | Version and lifetime |
| --- | --- | --- | --- |
| [E04B](tickets/E04B.md) components | Actor's plan + parent use path → one reviewed child revision and output per use | E04C, E05B, E07A compare heads and show old and new yields. Confirm changed paths explicitly | Check plan version and heads on save. Drop provisional choices on discard. Saved links protect revisions until replaced or released |
| E04B expansion | Within a resolved plan, one batch ID → one or more qualified use paths | E04C, E05B, E07A, E08A1b and E09B share only compatible revision, output and choices. Explicit separation stays separate | Stable on identical inputs. Recompute on review changes. Preview expires with inputs, copies live with the pin |
| [E04C](tickets/E04C.md) prepared allocation | Actor preview + use path → zero or more compatible stock bucket shares plus buy and make amounts | E05B and shopping consume remaining availability. Allocate explicit then stable uses, expand only fresh remainder, fixed input once per batch | Snapshot balance versions. Discard preview without reserving stock. Freeze accepted shares on start |
| [E05A](tickets/E05A.md) meals | Household meal ID → ordered dish IDs, each linked to one recipe and reviewed revision | E05B and E07A retain separate repeats, positive factors, inclusion and overrides. Protect linked recipes | Expected meal version. Unlink on replace or removal. One-off drafts stay local |
| [E05B](tickets/E05B.md) resolution | Household meal → one preview with many dish, batch and need shares | E05C and E07A validate the digest of revisions, choices, scale, allocations and stock versions. [E06A](tickets/E06A.md) renders dish, batch and use paths against one remaining pool | Optional saved meal version. Refresh stale digest. Preview writes nothing and expires on change |
| [E05C](tickets/E05C.md) groceries | Household snapshot ID → one grocery list. Freeze linked revisions, dish choices and line contributions even for one-offs | P17, P18 and P13 read exactly one owner per list. Use a unique meal snapshot or the existing recipe, revision and plan version binding, preserving uniqueness on actor, recipe and plan version | Check E05B digest under lock. Freeze snapshot, version list edits, recheck tracking and package versions on receipt. Keep list and snapshot while receipts exist. Protect referenced revisions until release |
| [E07A](tickets/E07A.md) cook sessions | Household session ID → one immutable snapshot, many scoped checks by dish, batch and ingredient | E08 and E09 read frozen instructions, graph, scale, choices, equipment, timing and references. Recheck digest and heads on start | Session version guards explicit updates. Every write that raises it also sets `touched_at`, the last activity, which no reply returns ([B01](tickets/B01.md)). Active pins block purge. Abandon releases active work without stock changes. Preserve any recorded history. Undoing a record opens a copy of its session, whose snapshot names that record as `undone_record_id` ([B10B](tickets/B10B.md)) |
| [E07B](tickets/E07B.md) timers | Household session + stable timer ID → one timer, optionally linked to a scoped action or a scoped step, never both ([B01](tickets/B01.md)) | Resumed devices, E08A1b and E08B keep the UTC deadline or paused remaining duration. Pausing guidance never pauses a timer | Session version guards changes. Keep expired deadlines until acknowledged, never revive cancelled timers. Remove with session |
| [E08A1a](tickets/E08A1a.md) relative tasks | Each frozen household session graph → many tasks. Scope by dish or shared batch, then action ID or traditional step ID | E08A1b uses pinned prerequisites, handoffs and cues. Preserve unknown timing for steps without actions | Derived from a single snapshot version. Discard solver output on input change |
| [E08A1b](tickets/E08A1b.md) schedule | Household session + scoped task → dated active and passive intervals | E08A2, E08B and resumed devices read the pinned graph, preserve running deadlines and show uncertainty | Check session version on save. Replace unfinished schedule only. Remove with session |
| [E09A](tickets/E09A.md) meal review | Household session and reviewing actor → pending review of pinned batches, revisions and proposed deductions | E09A and E09B compare live stock and accept edits without deducting on preview | Bind to session version, recheck stock at completion. It lists the foods it uses with their stock ([B10A](tickets/B10A.md)). Protect revisions until review is discarded or superseded by history |
| [E09A](tickets/E09A.md) completion | Household session + operation ID → one saved reply. Unique session + batch across actors → at most one recording. One cook session → several records, each of some parts ([E09B](tickets/E09B.md)) | Cook history and stock read effects and dish shares. Reuse P19 deduction logic, clamp at zero and take the estimates that the review lists. What ran out, leftovers, ratings and notes are saved in the same write ([B10A](tickets/B10A.md)) | Check replay, then that the cook session is open and that the review is still there and true. The session version is not compared. Keep immutable results, stock change, shopping item and planned meal IDs, the answers as sent and revision references after close. `meal_cook_undos` says who undid a record and when ([B10B](tickets/B10B.md)). It is as immutable as the record |
| [E09B](tickets/E09B.md) partial output | Recorded batch → one conserved split and zero or one approved retained credit in household stock | Remaining review, history and future stock checks skip recorded raw inputs. Fresh handoff creates no credit | Session and stock versions. Retain partial cook records and shares through final completion. Corrections preserve original ledger |
| [P13A2a](tickets/P13A2a.md) catalog | Household + retired food → one active successor path, many sources may converge | Live consumers below. Reject loops, missing targets and foreign IDs. | Per-edge version. Retain chain and original labels while referenced, including history |
| [P13A2b](tickets/P13A2b.md) merge | Household merge ID → actor, decisions, prior bindings, transfers and redirect | P13 recovery and audit use original contributions. Recompute reviewed impact, keep incompatible buckets separate | Reject stale digest. Keep resulting versions and immutable evidence through reversal |
| [P22A1b](tickets/P22A1b.md) dispatch | One registered handler per owner kind, many attempts per authorized owner | P22A2, P22B, P23A2, E03A3 and E03B2 load, validate and apply through the owning feature | Check input version and claim. Keep frozen attempts and grants. Invalidate pending publication before owner removal |
| [P23A1](tickets/P23A1.md) evaluation | Household developer run ID → one registered manifest or imported namespace, many cases and exclusions | Comparison and later evaluation read hashes, versions, first outputs, timing and errors in isolation | Immutable run and manifest versions. Preserve inputs and results for replay. No household learning or silent replacement |
| [P23A2](tickets/P23A2.md) queued evaluation | Household run ID → its frozen cases, then one attempt per case and pass, each with at most one owned job. A saved answer points to one original attempt | [P23B](tickets/P23B.md) reads versions, requested and reported identity, answers, calls and times. Jobs keep the remote ID and are not copied | A case and a finished attempt or run never change. One running queued run per household and one active attempt per run. No household learning or import stage writes |
| [P23B1b](tickets/P23B1b.md) imported cases | Household namespace ID → one whole imported bundle, its cases by `case_id` and its attached sources | [P23A1](tickets/P23A1.md) replays a namespace offline by its ID | A namespace and its cases never change or go away. License and verification are claims of the file. No export, training, live run or household learning |
| [P23B2](tickets/P23B2.md) challenge cases | No row for a case. It is computed from evaluation attempts, imports and `challenge_candidates`. `challenge_decisions` holds one decision on one piece of evidence and a hash of its input. `challenge_families` holds one household assignment of a recorded family after another, the newest in force | The panel lists, reviews and exports cases. Bundles and training exports read the assignments when they look for held-out relations | A saved row never changes. Only permanent removal of the recipe or import takes it away. `expected` holds the answer that was given, which for a page has its lines. No source text, household learning, run or parser rule |
| [P23B4](tickets/P23B4.md) qualification | Household qualification ID → the evaluation runs of a baseline and a candidate set, with recorded findings and a rationale | The panel reopens it. Its report is computed from the runs on every read, beside the verdict and rules version that were saved | A saved qualification never changes, and neither do its runs. Advice only. No active model, household learning or training export |
| [P23B3](tickets/P23B3.md) training export | Household + dataset + case → one numbered decision after another, the newest in force. Household export ID → the case IDs, line digests and consent versions of one file made for download | Eligibility reads the decisions with the datasets. The panel shows the newest one. Nothing reads an export record yet | Saved rows never change. An allow holds a digest of the whole case, so any change needs a new one. A repeated download builds the file again and rechecks consent. No text, recipe reference or household learning |

A task key includes the kind of each ID. Two servings of the same traditional
recipe as dishes d1 and d2 can each have step s1 without any action or batch.
Schedule (dish d1, step s1) and (dish d2, step s1) separately. Keep their prose
and cues even with no known time. Both plates in the example instead point to
one (batch b1, action mix). Timers have their own identity even on that action.

### Conflicts, retention and recovery

- For household routes require sign-in (401), hide foreign or absent records (404)
  and reject malformed input (422). The fixture checks instead name the broken
  reference locally. Recheck nested references. Reject incompatible, unlinked,
  archived or unknown-yield paths for new expansion until reviewed. Do not infer
  equivalence or invert one-way evidence.
- For writes, check the actor's saved reply before stale versions. Identical retries
  return it. Changed key payload, digest drift or stale version
  returns 409 with edits available for review. A second key cannot reuse a recorded
  batch. Commit stock, observations, history, session and saved reply together or roll
  back all of them. Only deliberate choices provide deliberate evidence. Provisional
  allocation, redirects, suggestions and fixture replay never do.
- [History dependencies](../../backend/platform_app/history.py) currently rechecks
  the removal preview and confirmation in the purge transaction. Archive first.
  Variants, retained parent links including historical revisions, cooking plans, pending
  cook reviews, cook records, grocery lists, open conversions that a person has worked on and
  open prompt exchanges block removal. Closed conversions and prompt exchanges go with the
  recipe, as do view overrides and planned meals.
  Detach imports, preserve source bytes and suppress resurrection from saved replies.
  Keep original evidence readable until authorized removal releases its final
  eligible reference. Saved paths, meals, meal grocery snapshots, active cook
  sessions, pending cook reviews of meals and their cook records block removal too. A retained cook record or pending cook review
  protects all linked revisions even if the meal or cooking plan is gone.
- [Staged recovery](../../backend/platform_app/backup.py) must preserve households
  and memberships, every ID and link above, revision JSON and edits, private settings,
  source metadata and bytes, import attempts, owner jobs with budgets and remote
  IDs, stock balances and history, saved replies, observation order and learning state.
  Restore both list owner shapes and their received purchases, snapshot contributions,
  pending cook reviews of meals, cook session pins, scoped tasks, timer IDs and deadlines,
  completion shares, grants, redirects and frozen runs.
  Validate compatibility, integrity, foreign keys, blob hashes and nested ownership
  in staging. Reject a damaged candidate before publication, never overwrite a live
  file and invalidate login sessions. Compare populated restart and restored copies.
  See [F03](tickets/F03.md) for stronger structure checks and the development policy.

### Which food ID to read

[P13A1a](tickets/P13A1a.md#food-references) lists every place that stores a food ID. [P13A1b](tickets/P13A1b.md) previews both sides before a merge.
Include every decision and version in the digest. P13A2a resolves A → B → C on read.
P13A2b alone publishes the merge.

| Consumer | Live work | Retained evidence |
| --- | --- | --- |
| Catalog | Resolve aliases, category choices, relation endpoints and conversions. Review new self-links and ambiguous evidence | Original food labels, relationship decisions and measurement evidence |
| Tracking and shopping | Resolve settings, package defaults, checks, compatible balances, open grocery bindings and purchases to C. Transfer compatible contributions once | Received purchases, stock changes and previous bucket identities |
| Recipes and cooking | Resolve plan choices, prepared food links, lists, resumed deductions and approved partial credits to C | Revision text, original IDs, pinned instructions, recorded shares and earlier credits |
| Learning | Resolve IDs as rankings are computed from observations, on every read. Review explicit overrides | Raw events, reset boundaries and historical choices. Missing alternatives prove no equivalence |

## Reading the five examples

Run `uv run pytest tests/test_platform_f01.py` from `backend/`. The fixtures are
linked projections of one synthetic dinner. They omit unrelated request fields.
They exercise existing validation, restart and offline replay without adding a
runtime model. [F01-D1](followups.md#decisions) records a design default.

**Notation.** Each file is an object with integer `schema_version` 1 for the
example format (P09 manifest format for the evaluation). All listed fields are
required in these examples unless marked optional. Scalar values are strings
unless stated otherwise. IDs are opaque, arrays preserve order, versions and
attempts are positive integers. All quantities use exact numeric strings unless
a field explicitly specifies integer grams. Never coerce unknown to zero.

### Expansion

[batch.json](examples/batch.json) starts with a household and two saved documents.
The child makes 400 g. The parent requests 120 g and 80 g. With no prepared
allocation, (120 + 80) / 400 gives one half-batch. The 200 g proportional tomato
line contributes 100 g once. The two use IDs keep the plate shares distinct.

| Producer | Fields and meaning |
| --- | --- |
| P01 and E04A1 | Root `household_id` scopes the parent object. Child object repeats `household_id` for ownership verification. Each has recipe `id`, `revision_id` and `document` object with integer `version` and `title` |
| P01 and E01 | Optional `ingredients` and `steps` arrays contain `id` and `text`. Optional `engineering.actions` array entries have `id`, `step_id`, `label` and optional `active_minutes`, `passive_minutes` (minutes). Absence means unknown |
| E04A1 | Optional `outputs` and `components` arrays have `id` and `label`. Each output's optional `yield` object and each use have positive `amount` and `unit` (g here). Link IDs follow the shipped contract above |
| E04B and E05B | `batches` array contains `batch_id`, ordered `use_ids` array scoped by this single parent, dimensionless fraction `scale` and one illustrated `input` object. Its `line_id` identifies the child occurrence, `food_id` a resolved plan choice, `amount` and `unit` the expanded need. An unresolved food needs review |

### Cooking

[session.json](examples/session.json) uses the same `household_id`. It shows
three moments. At start the cook pins r1. Editing the head to r2 cannot replace
“Stir until smooth.” Scheduling advances this example's session from version 1
to 2 even though a firm finish remains unknown. The cook can finish manually.

| Producer | Fields and meaning |
| --- | --- |
| E07A | `pin` object with `session_id`, initial `version`, `parent_revision_id`, child `recipe_id` and `revision_id`. Copy one `batch`, `step` and `action` object using the expansion shapes |
| E08A1b | `schedule` object with `session_id`, expected `version`, `batch_id`, `action_id`, ISO 8601 `start_at` in UTC and IANA `time_zone`. Minute fields `active_minutes` and `passive_minutes` are nullable. Null active time prevents a firm `finish_at` (nullable UTC timestamp). Passive "0" is explicit |
| E09A | `completion` object with `session_id`, expected `version`, retry key `operation_id`, `recorded_batch_ids` array and `effects` array. Each illustrated deduction records `batch_id`, canonical `food_id`, `unit`, `before`, `actual` and `after` (g). This combines the effect and its single balance change for readability |
| E09B | One recorded batch here. `used_g`, `retained_g`, `discarded_g` are nonnegative integer grams summing to 200. All 200 g go directly to the plates. No retained credit or second deduction |

### Redirects

[redirects.json](examples/redirects.json) scopes all objects by `household_id`.
P13A2a projects the catalog as a `foods` array of `id`, `label` and Boolean
`active`. Each edge in `redirects` has food IDs `from` and `to` plus `version`.
The historical projection `history` preserves the pre-merge `revision_id`,
`food_id` and `label` from the original choice. A is still “Roma tomatoes”.
The live session deduction follows A → B → C and moves C from 350 g to 250 g.

### Restart

[job.json](examples/job.json) separates a synthetic handler's `owner` object
(`household_id`, `actor_id`, `id`, `version`) from P22A1a's `enqueue` arguments.
The handler supplies `household_id`, `owner_kind`, `owner_id`, `task`, `attempt`,
`input_version` matching the owner and `input_digest` (lowercase SHA-256 hex of
the exact UTF-8 `frozen_input` string). That JSON text contains `actor_id`,
`recipe_id`, `revision_id` and step `text`. Owner version 2 can still review r1.
The queue supplies `remote_id` on acknowledgement only. It is absent before
acknowledgement. The test supplies synthetic clock seconds and reopens the same
file to verify polling, without a provider.

### Offline evaluation

[manifest.json](examples/manifest.json) uses P09's `dataset_version` and `cases`
array. Each case has unique `id`, `source_family`, `split`, `review_level`,
relative `input_path` and `input_sha256` (lowercase hex of file bytes).
Both cases stay in one synthetic regression family. The fixture also freezes
`baseline`, `baseline_version` and expected `exclusions` (array of case `id`,
`split`, `reason`) for comparison with P09 replay. These extra fields describe
the run, beyond the manifest loader's required keys. Neither input is verified
source material. Replay verifies both hashes and excludes both before extraction,
so there is no accuracy score. Treat a changed hash as a new dataset requiring
review. Keep held-out families sealed. No observations, credentials or live
household input enter the evaluator.
