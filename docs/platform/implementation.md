# Implement a platform ticket

Start with the assigned [ticket or slice](tickets/README.md) and the
[shared requirements](README.md#shared-requirements-for-every-ticket).
Use this guide for code locations and [testing](testing.md) for proof.
Use [install](install.md) only for a manual, isolated installation.
[Household operation](operations.md) is for the household PC.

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
   Old issue statuses and dependencies do not govern this build.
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
  first. Ignore prior completion marks and test paths.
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
[frontend/src/platform](../../frontend/src/platform).
Python names below omit `.py`, React names omit `.tsx`. IDs identify example
tests in [the test map](testing.md#choose-the-test).

| If changing | Backend starting points | Frontend starting points | Examples |
| --- | --- | --- | --- |
| [Recipe saves and history](spec.md#capture-and-edit) | `recipes`, `history`, `interchange` | `main`, `HistoryPanel`, `InterchangePanel`, `draftStorage.ts` | P01, P06, P08 |
| [Source capture and approval](import.md#from-noisy-html-to-a-draft) | `public_url`, `capture`, `cards`, `imports` | `review/`, `draftMerge.ts` | P02–P04, U08A |
| [Queued inference](import.md#durable-workflow) | `selection`, `stages`, `worker_ticks`, `queue_client` | `LocalCheckPanel` | P20, P21A/B |
| [Evaluation](evaluation.md#replay-and-promotion) or manual exchange | `evaluation`, `selection_benchmark`, `prompt_exchange` | `PromptExchangePanel`, `ConversionReview` | P09, P28 |
| [Food identity](spec.md#household-catalog) and [measurement](measurements.md#calculation-rules) | `ingredient_models` ([which reader](../../backend/platform_app/AGENTS.md#read-the-foods-of-a-recipe)), `ingredient_parser`, `catalog_routes`, `catalog`, `units`, `measurements`, `measurement_evidence` | `IngredientReview`, `Catalog`, `MeasurementPanel`, `MeasurementEvidencePanel` | P10–P12, P14 |
| [Stock and shopping](spec.md#tracking-and-purchases) | `stock_routes`, `stock`, `stock_check`, `groceries` | `Stock`, `Shopping` | P16–P18 |
| [Actions, plans and cooks](engineering.md#active-behavior) | `engineering`, `cook_plan`, `cook_records` | `EngineeringEditor`, `recipe/plan/`, `finish/` | E01, P15, P19 |
| [Learning and preferences](spec.md#learning-without-maintenance) | `preferences`, `preference_subjects`, `observations`, `learning`, `learning_evidence`, `learning_scoring` | `PreferencesPanel`, `QuickQuantity` | P25, P26, P29 |
| [Persistence and recovery](architecture.md#persistence-and-integrity) | `database`, `schema`, `*_schema`, `persistence`, `backup` | Check the restored journey in its panel | F03, P05, P26 |

## Implement one behavior at a time

Write the smallest failing public test. Make it pass using the existing path.
Run the relevant [failure cases](testing.md#choose-the-test) before moving on.
Apply only the sections below that the change touches.

### What a nightly update compares

An [update at night](operations.md#update-each-night) lets the old and the new release read one copy of the database, and goes back if they differ.
If your change reads recipes, stock, the shopping list, plans or running cooks differently on purpose, raise the version of that part in
[readings.py](../../backend/platform_app/readings.py). Otherwise no night installs it, nor anything after it.

### What’s new

If a cook notices your change, add one line at the end of [`whats_new.txt`](../../backend/platform_app/whats_new.txt) in the same pull request, in plain words and without a ticket ID. Settings shows the lines that the last update brought, so never reword or remove an old one.

### Ask the owner

- **Another module** · Use only its public names. If you need a private one, give it a public
  name that says what callers get. `ruff` and
  [a test](../../backend/tests/test_platform_boundaries.py) refuse the rest.
- **An object with behavior** · Ask it for the result, as in `household.without(taken)`. Do
  not change its fields, use its internals such as a thread or process, or repeat its rules.
  A part that it offers can be asked too: `household.stocked.balances_of(food_id)`.
- **Values** · Any path is fine through rows, documents, replies, props and dataclasses that only
  hold values, such as `line["choices"][0]["id"]`. So are chains of a library or the DOM.
- Add no method that only shortens such a path. Add one when callers repeat a rule or
  depend on how the owner works inside.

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
   and its [generated types](#types-of-the-api) in [measurementApi.ts](../../frontend/src/platform/measurementApi.ts).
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

The household keeps its database across releases, so every change to a table or starter food needs a migration
([F03-D1](followups.md#decisions)). A **version** is the complete set of table definitions and starter foods. A file
records which one it has. A build creates and opens only the last one and knows how to reach it from each earlier one.

| Piece | Where |
| --- | --- |
| Definitions | `SCHEMA = Feature(ddl=…, seeds=…)` in the feature's `*_schema.py` |
| Registration | One entry in `FEATURES` in [database.py](../../backend/platform_app/database.py) |
| Versions | One file each in [schema_versions](../../backend/platform_app/schema_versions). Version 1 is the baseline |
| Steps | `STEPS` in [migrations.py](../../backend/platform_app/migrations.py), one for each version after the first |
| Moving a file | [upgrade.py](../../backend/platform_app/upgrade.py), run by the [`migrate` command](install.md#move-to-a-newer-version) |

**Do this for every change**

1. Check [the data model](data-model.md) for the owner and shared IDs. Add a new table that shares IDs with others.
2. Edit the definitions as in the cases below. Write them as a new file should have them, never as `ALTER TABLE`. For a new
   column, search `platform_app` for `INSERT INTO <table>` and give each one the new value, unless it lists its columns and the new one has a `DEFAULT`.
3. From `backend/`, run `uv run python -m scripts.freeze_schema`. It writes the next version file, such as `schema_versions/0002.json`.
4. Add one step to `migrations.py` under the number of that file. It covers every change of that version:

   ```python
   def _add_meal_note(move):
       move.rebuild("meals", {"note": "''"})

   STEPS: dict[int, Callable[[Move], None]] = {2: _add_meal_note}
   ```

5. Run `uv run pytest tests/test_platform_h02.py::test_every_schema_change_has_a_migration`. It fails until steps 3 and 4 are done and lead to exactly the definitions of step 2.
6. List what is new for the shared tests, and prove the step on records, both as below.
7. Run the whole backend suite. Step 5 alone does not find a write or list that you missed.

| Change | Definitions | In the step |
| --- | --- | --- |
| New table, index or trigger, or a changed index or trigger | Add or edit its statement | Nothing. They are made for you |
| New full-text table (`CREATE VIRTUAL TABLE … USING fts5`) | Add its statement. The version file names no helper table of SQLite, and [schema.py](../../backend/platform_app/schema.py) checks their columns | Fill it. No key guards it, so its owner removes a row and then runs `'rebuild'`, or the words stay in the file |
| Changed full-text table, or other text put into one | The same | `DROP TABLE`, then the new `CREATE VIRTUAL TABLE`, and fill it anew. The step that filled it before keeps a copy of the code as it was |
| New column | Edit its `CREATE TABLE` in place | `move.rebuild("meals", {"note": "''"})`. The value is SQL and can use the old columns. A nullable one needs `"NULL"`. One with a `DEFAULT` needs no value |
| Changed type, check, key or default, or only other spacing in the SQL | The same | `move.rebuild("meals")`, with a value for each column whose content changes |
| Removed column | The same | `move.rebuild("meals", removed=("note",))` |
| Removed table | Remove its statements | `move.run("DROP TABLE meals")` |
| New or changed starter food, name or relationship | Edit [catalog_seed.py](../../backend/platform_app/catalog_seed.py). Keep the ID of a row that exists. A row that comes back gets its former ID. Raise `SEED_VERSION` | Nothing. Rows are added and corrected by ID |
| Removed starter food | Remove its row | Nothing. It stays in files that have it, because recipes and stock name it |

If nothing is left to do, the step is `lambda move: None`. `move.run(sql, values)` runs any other statement. A step runs on a copy, in one transaction, without indexes, triggers
or foreign keys. The result must match the new definitions, or the file stays as it was. In one step, rebuild a table before you update its rows.

**New table**

- Add the `CREATE` statements to the owner's schema module. Copy a small one such as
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

- Import a new module in `database.py` and add it once to `FEATURES`, after any table its triggers or seeds need.
- Put rows that every installation needs in `seeds`, as `(insert SQL, values)`. A seeded table needs an `id` column.

**List what is new**

- Each new column that can hold text goes in [food_references.py](../../backend/tests/food_references.py), which says how.
- A new table needs a write that fills it, with a sample in the [write contract](../../backend/tests/test_platform_write_contract.py). If its write comes with a
  later ticket, name it with that reason in `UNFILLED` of [test_platform_persistence_contract.py](../../backend/tests/test_platform_persistence_contract.py),
  and give it a row in the `filled` fixture of [test_platform_h02.py](../../backend/tests/test_platform_h02.py).

**Prove it**

- Move records from the version before in a test of your ticket, such as `tests/test_platform_<ticket>.py`:

  ```python
  from tests.test_platform_h02 import make_old

  def test_meals_get_an_empty_note(tmp_path):
      source, target = migrations.versions()[:2]  # Versions 1 and 2. Pin yours, because more will follow.
      path = make_old(tmp_path / "platform.sqlite", source.number)
      with closing(sqlite3.connect(path, isolation_level=None)) as db:  # `advance` starts its own transactions.
          db.execute("INSERT INTO households VALUES ('h')")
          db.execute("INSERT INTO meals VALUES ('m', 'h', 'Sunday', '2', 3)")
          migrations.advance(db, source, target)
          assert db.execute("SELECT * FROM meals").fetchall() == [("m", "h", "Sunday", "2", 3, "")]
  ```

- [S18–S20](acceptance.md#shared-criteria) are creation, restart and restore. `uv run pytest tests/test_platform_f03.py tests/test_platform_persistence_contract.py`
  checks them for every registered table, in a file filled by every retryable write. It also fails on a recipe reference that purge does not handle.
- [test_platform_h02.py](../../backend/tests/test_platform_h02.py) moves such a file on to [invented later versions](../../backend/tests/later_build.py). Beyond the row for a table without a write, it needs no edit.
- `restore` and backup checks also run on every earlier version. If you rename or remove a table or column that
  [backup.py](../../backend/platform_app/backup.py) names, such as `sessions` or `join_codes`, make it work for both.

**Rules**

- **Merged** · Never change or delete a merged version file or step. Household files may depend on it. Make the next version instead.
- **Not merged yet** · Edited the definitions again? Delete your own new version file and run `freeze_schema` again.
- **Another ticket merged a version first** · Git reports a conflict on the version file. Keep main's file and step. Delete yours, run `freeze_schema` for the next number and move your step to it.
- **Your own development file** · Run `migrate` on it, or use an unused path. A file made from an unmerged version cannot be migrated.
- **Existing databases** · Never delete, repair or convert one by hand. Keep every path of the household out of development.
- **Other versions** · Document, event, job and manifest versions stay as they are.

### Browser changes

Start in the screen that shows the feature, such as
[RecipePage](../../frontend/src/platform/RecipePage.tsx).
Each page has an address and a file in [pages](../../frontend/src/platform/pages/AGENTS.md). Use
[api.ts](../../frontend/src/platform/api.ts) `request<T>("/recipes")` for
JSON. It adds `/api` and the session token. Use the route's [generated types](#types-of-the-api) where it has them,
handle `RequestError`, and use the existing sign-out path on 401.
Build a new or finished screen from the [theme and parts](../../frontend/src/platform/parts/AGENTS.md). Only paper and kitchen view have a `.css` file beside the component, and `platform.css` holds what those share with the screens. [A test](../../frontend/src/platform/styles.test.ts) refuses a class borrowed from another component's file, a class that nothing uses, and any color outside the theme. Follow the [interaction contract](spec.md#interaction-contract).

Retain the payload and operation ID across a lost response. Give a changed
submission a new ID. Preserve edits on conflict, distinguish failed refresh
from failed save, and prevent late responses from updating a different
account or revision. Scope private drafts and clear them on sign-out.

### Types of the API

`npm run api:types` in `frontend/` writes [apiSchema.d.ts](../../frontend/src/platform/apiSchema.d.ts) from the server's routes and models. It takes about 5 s and needs no server.

- **When** · After each change to a route or model, its docstring included, and after each merge of main. Commit the file. Never edit it or resolve a conflict in it by hand. `preflight` and CI fail while it is out of date.
- **A branch without the file yet** · Merge main, run `npm ci` in `frontend/`, then `npm run api:types`, and commit the file. Do it before you add a route or change one. Until then the command is not there.
- **A body** · `Body<"ObservationInput">` from [api.ts](../../frontend/src/platform/api.ts), by the name of the model. Put the type on the object where it is built, or TypeScript does not notice a renamed optional field. Keep a type written by hand where the client's value differs on purpose, such as a draft.
- **A reply** · `Reply<"SavedEvidence">`. A ticket that rebuilds a screen describes the replies which that screen reads. Leave the others.
- **Describe a reply** · Add `responses={200: {"model": SavedEvidence}}` to the route. Never add `response_model` or a return type to the handler. They change the reply, also a saved one.
  - Write a `TypedDict` of its own beside the code that makes the reply, as in [measurement_evidence](../../backend/platform_app/measurement_evidence.py). Every key is required. Use `NotRequired` only for one that some reply lacks.
  - Do not share a model with a body, because both then get another name. Nor reuse a class name of another module.
  - Validate real replies against it with `strict=True, extra="forbid"`, as in [T01](../../backend/tests/test_platform_t01.py).
- **Merge order** · Before a PR that changes or uses these types merges, if main changed them since its last push, run [`merges`](testing.md#ticket-workflow-commands).

### Work the app does itself

For slow work without a model, copy [import_links](../../backend/platform_app/import_links.py). It claims with `claim_local`
of [owned_jobs](../../backend/platform_app/owned_jobs.py) and runs in the [threads](../../backend/platform_app/background_threads.py)
of the web process. Name a new kind in `_FOR_THE_QUEUE`, so that the worker leaves it alone. Put each write inside `threads.saving()`,
because the file can be copied as soon as the app has ended.

### Queued inference

[Worker.tick](../../backend/platform_app/worker_ticks.py) alternates between import stages
and jobs tied to a proposal, evaluation run, conversion or image. For a new task, enqueue
through [owned_jobs](../../backend/platform_app/owned_jobs.py), offer a `Handler` of
[owner_work](../../backend/platform_app/owner_work.py) as `HANDLER` and list it in `HANDLERS` of
[worker_ticks](../../backend/platform_app/worker_ticks.py). Copy the
synthetic one in [test_platform_p22a1b.py](../../backend/tests/test_platform_p22a1b.py).
Keep selection and supplemental notes on the existing import path.

Persist intent, release the transaction, perform bounded work, then verify
the claim, revision and attempt before applying a result. Follow the
[inference contract](import.md#inference-seam) for uncertain submission,
cancellation and limits. Keep manual approval available. Use a controlled
provider and [replayable scorer](evaluation.md#required-for-every-ai-capability)
for each new AI capability.

Finish with [verification and ticket evidence](testing.md#finish-the-ticket).
