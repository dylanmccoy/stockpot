# Implement a platform ticket

Start with the assigned [ticket or slice](tickets/README.md) and the
[shared requirements](README.md#shared-requirements-for-every-ticket).
Use this guide for code locations and [testing](testing.md) for proof.
Use [install](install.md) only for a manual, isolated installation.

## Criteria and Ready check

Do both before any code. They need no manual approval, unless the ticket is over
the [size limit](#size-limit). A fresh agent, not the
implementer, writes or checks them. Commit the result alone as the first commit
on the ticket branch. Push it and open a draft PR before any code. Reviewers
compare later edits with that commit. Add this line under the ticket's
**Status**.

```md
**Ready check** · <date> · against `<main SHA>`
```

1. **Criteria** — One assertion per box, each with an ID such as `P07B-A1`.
   State the user action, expected result, worked examples with exact values,
   error, ownership and retry rules, and what must not change. Cover the steps,
   handoffs and [shared requirements](README.md#shared-requirements-for-every-ticket).
   Keep every requirement already in the ticket. Pick a default for each open
   choice, and log it if it [qualifies](followups.md#what-to-log). Ask Dylan only when requirements
   contradict each other. Find every contradiction now and ask about all of
   them in one message, with a recommended answer for each. If the ticket already has such criteria, check them
   instead of rewriting them. Add one unticked box for each
   [shared criterion](acceptance.md#shared-criteria) that applies, such as
   `P07B-S3`. List the IDs that do not apply on one line with the reason.
2. **Ready check** — Run once direct prerequisites merge. Compare the criteria
   with what those tickets shipped and with the register. Add
   planned tests as the [proof table](testing.md#record-a-result), exact API fields, inherited limits and the
   [owning schema module](#schema-changes) for any storage change.

### Size limit

A ticket may have at most **60** criteria of its own, the `A` boxes. Shared `S`
boxes do not count. Over the limit, do not commit the criteria or write code. Ask
Dylan, with a recommendation:

- each slice's outcome, criteria and order
- criteria the ticket's outcome does not need, as candidates to drop
- why to keep it whole, if you would

On a split, add the slices to the [roadmap](tickets/README.md) in a docs PR of
their own and start the first once that merges. To keep it whole, add
`**Size** · <count> criteria · kept whole by Dylan <date>` under the Ready check
line. A ticket whose criteria commit predates this rule carries on.

### Plan limit

The Ready check details may take at most **400 words**, for any implementer. Criteria
and the proof table do not count.

| Include | Leave out |
| --- | --- |
| The one contract most likely to be built wrong, with exact fields and ownership | Contracts that the criteria already state |
| One failure example with its exact result | A worked example per criterion |
| What the ticket assumes that the code contradicts | Files, helpers and functions the implementer can find |
| For a smaller model on a Guided or Expert ticket, the first failing test and the code to copy | Build order, wording and layout that no criterion fixes |

If a detail must hold, make it a criterion. If 400 words cannot settle the contract,
the ticket is probably too big. Ask Dylan about a split.

### Amend a criterion

If a criterion proves wrong or impossible after the criteria commit, stop and
ask Dylan. Change it only with his explicit approval, in a commit that contains
nothing else and records the date, old wording and reason. End its message with
an `Amends: P07B-A3` line for each criterion. That commit becomes the baseline
for review. An amendment is not a waiver. The new criterion must
still be met.

## Using the foundation

Use the [foundation](tickets/README.md#foundation): F01's shared examples,
F02's isolated fixtures and F03's current schema for each applicable
ticket. Follow F05's saved reply and registration pattern where the operation
has the same semantics. Keep specialized owner checks.
Use F04 to check dependencies and evidence. Reviewers still judge the results.

## Before editing

1. Run [`start`](testing.md#ticket-workflow-commands). It checks prerequisites
   against merged PRs and creates the worktree from `origin/main`. A split parent indexes its slices. Implement only the assigned row.
2. Read the ticket’s **Handoff** and the matching row below. Follow the
   linked prerequisites for original evidence and limitations. Check the
   [register](followups.md) for entries this ticket owns. For
   engineering work, follow the [crosswalk](engineering.md#ticket-crosswalk)
   to the relevant original checklists. Apply the
   [superseding decisions](engineering.md#superseded-assumptions) first.
   Old issue statuses, dependencies and v1 implementations do not govern this build.
3. Check that each acceptance criterion gives a starting fixture, action,
   visible result, persisted effects and test name. The acceptance section is
   the only checklist. Tick it or add a criterion. Reword or
   remove one only through an [approved amendment](#amend-a-criterion). Name the files to change and
   what remains with the next ticket. If a prerequisite is missing, name the missing
   behavior and continue independent checks. The ticket is not finished
   while a criterion depends on it.

For a changed API, the Ready check pins the method, path, request, success and
failure in the acceptance criteria. For example, P01 accepts
`POST /api/recipes` with `{"operation_id":"create-1","document":{"title":"Soup"}}`.
Expect 201 with `id` and `revision_id`. Repeat the same request and expect the
same IDs. Change the title under that key and expect 409 with no second recipe.

## Ticket conventions

- Each open row describes one session. Implement its numbered steps, then
  prove its checks and fill in the proof table. Keep sibling features out of scope.
  For linked original issues apply [platform overrides](engineering.md#superseded-assumptions)
  first. Ignore prior completion marks and v1 test paths.
  A deferred row also needs its [trigger](tickets/README.md#deferred-within-this-backlog).
- Paths in **Files** start at the repository root. Linked files exist on the
  planning baseline. A ticket ID beside a filename names the prerequisite
  that introduces it. **New** names are proposed destinations.
- Route names in tickets are relative to `/api`. Follow the
  [API conventions](api-conventions.md) for new routes. Use the
  [authenticated write pattern](#authenticated-reads-and-writes). Derive
  household and actor on the server. Return 401 signed out, 404 for foreign
  references, 422 for invalid input and 409 for stale state or key reuse with
  changed input. Keep the user's edits available after a conflict.
- A preview is read-only unless the ticket explicitly persists a review.
  Use `operation_id` for retries.
  Supply the expected version of each existing target. Use `base_revision` for recipe edits. Return the saved ID
  and new version or revision. Recompute preview digests over canonical server
  values, including IDs and mutable versions, before applying changes.
- Use the existing observation contract for deliberate household actions.
  Keep evaluation data out of learning. Follow the [schema and restore checklist](#schema-changes) for any new stored state.
- Run backend commands in `backend/` and browser commands in `frontend/`.
  Use [isolated fixtures](testing.md#fixture-rules). The focused commands
  assume the ticket's tests have been added. Run the applicable full suites
  and [record evidence](testing.md#finish-the-ticket) before closing a row.

## Find the existing path

Use the [backend map](../../backend/platform_app/AGENTS.md) or [frontend map](../../frontend/src/platform/AGENTS.md) for links to specific files and tests.

Search within [backend/platform_app](../../backend/platform_app) and
[frontend/src/platform](../../frontend/src/platform). The similarly named v1
features in `backend/app` and `frontend/src/pages` use different contracts.
Python names below omit `.py`, React names omit `.tsx`. IDs identify example
tests in [the test map](testing.md#choose-the-test).

| If changing | Backend starting points | Frontend starting points | Examples |
| --- | --- | --- | --- |
| [Recipe saves and history](spec.md#capture-and-edit) | `recipes`, `history`, `interchange` | `main`, `HistoryPanel`, `InterchangePanel`, `draftStorage.ts` | P01, P06, P08 |
| [Source capture and approval](import.md#from-noisy-html-to-a-draft) | `public_url`, `capture`, `cards`, `imports` | `ImportWorkspace`, `draftMerge.ts` | P02–P04 |
| [Queued inference](import.md#durable-workflow) | `selection`, `stages`, `worker_ticks`, `queue_client` | `LocalCheckPanel` | P20, P21A/B |
| [Evaluation](evaluation.md#replay-and-promotion) or manual exchange | `evaluation`, `selection_benchmark`, `prompt_exchange` | `PromptExchangePanel`, `ConversionReview` | P09, P28 |
| [Food identity](spec.md#household-catalog) and [measurement](measurements.md#calculation-rules) | `ingredient_parser`, `catalog_routes`, `catalog`, `units`, `measurements`, `measurement_evidence` | `IngredientReview`, `Catalog`, `MeasurementPanel`, `MeasurementEvidencePanel` | P10–P12, P14 |
| [Stock and shopping](spec.md#tracking-and-purchases) | `stock_routes`, `stock`, `stock_check`, `groceries` | `StockPanel`, `GroceryDraftPanel` | P16–P18 |
| [Actions, plans and cooks](engineering.md#active-behavior) | `engineering`, `cook_plan`, `cook_records` | `EngineeringEditor`, `CookPlanPanel`, `CookReviewPanel` | E01, P15, P19 |
| [Learning and preferences](spec.md#learning-without-maintenance) | `preferences`, `preference_subjects`, `observations`, `learning`, `learning_evidence`, `learning_scoring` | `PreferencesPanel`, `QuickQuantity` | P25, P26, P29 |
| [Persistence and recovery](architecture.md#persistence-and-integrity) | `database`, `schema`, `*_schema`, `persistence`, `backup` | Check the restored journey in its panel | F03, P05, P26 |

## Implement one behavior at a time

Write the smallest failing public test. Make it pass using the existing path.
Run the relevant [failure cases](testing.md#choose-the-test) before moving on.
Apply only the sections below that the change touches.

### Authenticated reads and writes

- Add the route to its feature's `install`, in `<feature>_routes.py` or the feature
  module. [main.py](../../backend/platform_app/main.py) `create_app` only lists the
  features, so a new one needs a single line there. Follow
  the neighboring route's request model and `Depends(authenticate)`. Derive
  the user and household from the actor. Scope every referenced object,
  including nested IDs and downloaded evidence. Use `read_transaction` for a
  consistent multi-query snapshot.
- For a retryable write, follow [save_recipe](../../backend/platform_app/recipes.py).
  `operations.run` opens the transaction and checks the key and request **before**
  your change compares the current revision. A lost response can leave a
  successful client's base revision stale. It returns the saved reply for an
  identical retry and refuses a key used for anything else.
- For a new operation, recheck ownership, version and mutable constraints
  inside the transaction. Pass the same connection to helpers. Commit the
  effects, saved reply and [observations](spec.md#learning-without-maintenance)
  together. Use a stable event key per effect. Unknown alternatives are
  `null`, a known empty set is `[]`. The transaction context owns rollback.
- For edits, preserve stable IDs and immutable history. Keep display changes
  separate from recipe revisions. When adding durable recipe references,
  extend [history.dependencies](../../backend/platform_app/history.py)
  and recheck [permanent removal](spec.md#archive-and-restore) on commit.

- Give each new write route a sample in
  [test_platform_write_contract.py](../../backend/tests/test_platform_write_contract.py),
  or a reason it needs no key. The test then checks sign-in, household, replay
  and changed input for every field. It fails until the route is listed.

### Read free text

Recipe and evidence wording is open-ended, so a list of phrases to reject never ends.

- Accept only wording that proves the reading. Everything else stays unclear and
  goes to a person.
- Collect real phrases with their expected readings in one parametrized test before
  writing a pattern. Include phrases that must stay unclear.
- Add ingredient phrases to the shared [ingredient lines](testing.md#ingredient-lines).
- When a review finds a phrase that slips through, narrow what is accepted. Do not
  add an exception.

### Add a retryable measurement action

The evidence and accounting forms share one registration point on each side.
To add another action in the same feature, keep both entry points unchanged.

1. **Server** · [create_app](../../backend/platform_app/main.py) calls
   [measurement_routes.install](../../backend/platform_app/measurement_routes.py)
   once with the app, authenticator and engine. Add the sibling route there.
   Use `Depends(authenticate)` and pass the actor and engine to the feature.
2. **Write** · Follow [save_evidence](../../backend/platform_app/measurement_evidence.py).
   Call [operations.run](../../backend/platform_app/operations.py) with a stable
   action name and `operations.sent(payload, recipe_id=recipe_id)`, naming each
   record from the URL. It refuses reserved keys, returns the saved response to
   the same request and refuses a key used for anything else. Only a new
   operation runs `change(connection)`. Pass `about` as well (see below). Check ownership and mutable state there,
   write the change, record the deliberate observation and return the result.
   `run` stores that result on the same connection and commits.
3. **Browser** · [RecipePage](../../frontend/src/platform/RecipePage.tsx) mounts
   [MeasurementPanel](../../frontend/src/platform/MeasurementPanel.tsx) once
   per recipe and revision. Add a sibling form in
   [MeasurementEvidencePanel](../../frontend/src/platform/MeasurementEvidencePanel.tsx)
   and its request type in [measurementApi.ts](../../frontend/src/platform/measurementApi.ts).
   Send it with `write` from [usePanelRequest](../../frontend/src/platform/usePanelRequest.ts).
   It adds the key and keeps it until the server accepts or refuses the save.
   Report a subsequent refresh failure separately from the save.

Every new write uses `operations.run`. Rules for saved replies:

- The same request means the same action, URL records and fields the client
  **sent**. A field added later needs no special case.
- A save made inside another write calls `write_recipe` or `persist_document`
  with that write's key. It saves no reply of its own.
- Work done before the transaction, such as reading a file, looks for a saved
  reply first with `operations.prior`.
- `about` lists the records whose removal must erase the reply. List every recipe
  the reply names, or the write contract fails. Removal calls `operations.forget`.
- Refuse an out-of-date version with `stale_edit` from
  [stale.py](../../backend/platform_app/stale.py) and list its code in the write contract.
- Meal completion keys stay separate.

See the [module tests](../../backend/tests/test_platform_operations.py), the
[write contract](../../backend/tests/test_platform_write_contract.py) and the
[retry and rollback tests](../../backend/tests/test_platform_f05.py).

### Schema changes

[F03-D1](followups.md#decisions) applies while platform data is disposable.
There is one current schema and no upgrade path. Startup, backup and restore
share one check against the registered definitions.

| Piece | Where |
| --- | --- |
| Definitions | `SCHEMA = Feature(ddl=…, seeds=…)` in the feature's `*_schema.py` |
| Registration | One entry in `FEATURES` in [database.py](../../backend/platform_app/database.py) |
| Creation and check | [schema.py](../../backend/platform_app/schema.py). Features never edit it |

**Add a table**

1. Check [the data model](data-model.md) for the owner and shared IDs.
2. Add the `CREATE` statements to the owner's schema module. Copy a small one such as
   [view_schema.py](../../backend/platform_app/view_schema.py) for a new feature.

   ```python
   from platform_app.schema import Feature

   SCHEMA = Feature(ddl=(
       """CREATE TABLE meals (
           id TEXT PRIMARY KEY NOT NULL,
           household_id TEXT NOT NULL REFERENCES households(id),
           name TEXT NOT NULL
       )""",
       "CREATE INDEX meals_household ON meals(household_id)",
   ))
   ```

3. For a new module, import it in `database.py` and add it once to `FEATURES`.
   Place it after any table its triggers or seeds need. An existing module is already registered.
4. Put rows that every installation needs in `seeds`, as `(insert SQL, values)`.
   A seeded table needs an `id` column.

**Change a column** · Edit its `CREATE TABLE` in place. Never write `ALTER TABLE`.

**What follows from either edit**

- The schema identity changes by itself. No number, table list or backup map to update.
- Older files and backups are rejected unchanged. This includes formatting-only
  SQL edits. Use an unused path per worktree and rebuild records through the
  current public operations.
- Never delete, repair, overwrite or convert an existing database. Keep
  household and v1 paths separate.
- Document, event, job and manifest versions stay as they are.

**Prove it** · Run [S18–S20](acceptance.md#shared-criteria) on the combined definitions.
Create, restart populated and restore to a different path. Compare actual records
and references. [test_platform_f03.py](../../backend/tests/test_platform_f03.py)
already checks the mechanism for every registered feature.
[test_platform_persistence_contract.py](../../backend/tests/test_platform_persistence_contract.py)
restarts, restores and purges one file filled by every retryable write. It fails
on a table that stays empty and on a recipe reference that purge does not handle.

**Before retaining real data** · All three are required.

1. Freeze the adopted schema and its identity as the baseline.
2. For each later incompatible change, write a versioned forward migration and
   test it on a populated copy.
3. Write and rehearse a recovery plan that pairs each backup with the build that made it.

### Browser changes

Start in the screen that shows the feature, such as
[RecipePage](../../frontend/src/platform/RecipePage.tsx).
Each page has an address and a file in [pages](../../frontend/src/platform/pages/AGENTS.md). Use
[api.ts](../../frontend/src/platform/api.ts) `request<T>("/recipes")` for
JSON. It adds `/api` and the session token. Match the route's wire types,
handle `RequestError`, and use the existing sign-out path on 401.
Build a new or finished screen from the [theme and parts](../../frontend/src/platform/parts/AGENTS.md). An old screen keeps its styles in a `.css` file beside it and shared ones in `platform.css`. [A test](../../frontend/src/platform/styles.test.ts) refuses a class borrowed from another component's file, and any color outside the theme. Follow the [interaction contract](spec.md#interaction-contract).

Retain the payload and operation ID across a lost response. Give a changed
submission a new ID. Preserve edits on conflict, distinguish failed refresh
from failed save, and prevent late responses from updating a different
account or revision. Scope private drafts and clear them on sign-out.

### Queued inference

[Worker.tick](../../backend/platform_app/worker_ticks.py) alternates between import stages
and jobs tied to a proposal, evaluation run, conversion or image. For a new task, enqueue
through [owned_jobs](../../backend/platform_app/owned_jobs.py) and register a `Handler`
in `HANDLERS` of [owner_work](../../backend/platform_app/owner_work.py). Copy the
synthetic one in [test_platform_p22a1b.py](../../backend/tests/test_platform_p22a1b.py).
Keep selection and supplemental notes on the existing import path.

Persist intent, release the transaction, perform bounded work, then verify
the claim, revision and attempt before applying a result. Follow the
[inference contract](import.md#inference-seam) for uncertain submission,
cancellation and limits. Keep manual approval available. Use a controlled
provider and [replayable scorer](evaluation.md#required-for-every-ai-capability)
for each new AI capability.

Finish with [verification and ticket evidence](testing.md#finish-the-ticket).
