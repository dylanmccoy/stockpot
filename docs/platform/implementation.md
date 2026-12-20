# Implement a platform ticket

Start with the assigned [ticket or slice](tickets/README.md) and the
[shared requirements](README.md#shared-requirements-for-every-ticket).
Use this guide for code locations and [testing](testing.md) for proof.
Use [install](install.md) only for a manual, isolated installation.

## Criteria and Ready check

Do both before any code. They need no manual approval. A fresh agent, not the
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
   Keep every requirement already in the ticket. Log open choices with a
   default in the [register](followups.md). Ask Dylan only when requirements
   contradict each other. If the ticket already has such criteria, check them
   instead of rewriting them. Add one unticked box for each
   [shared criterion](acceptance.md#shared-criteria) that applies, such as
   `P07B-S3`. List the IDs that do not apply on one line with the reason.
2. **Ready check** — Run once direct prerequisites merge. Compare the criteria
   with what those tickets shipped and with the register. Add
   test names and paths, exact API fields, inherited limits and the
   [owning schema module](#schema-changes) for any storage change.

### Amend a criterion

If a criterion proves wrong or impossible after the criteria commit, stop and
ask Dylan. Change it only with his explicit approval, in a commit that contains
nothing else and records the date, old wording and reason. That commit becomes
the baseline for review. An amendment is not a waiver. The new criterion must
still be met.

## Using the foundation

After [both queues](tickets/README.md#foundation) merge, use F01's shared
examples, F02's isolated fixtures and F03's current schema for each applicable
ticket. Follow F05's receipt and registration pattern where the operation
has the same semantics. Keep specialized completion keys and owner checks.
Use F04 to check dependencies and evidence. Reviewers still judge the results.

## Before editing

1. Run `git fetch origin`. Create the ticket worktree from `origin/main`.
   In it, check `git merge-base --is-ancestor origin/main HEAD` exits 0.
   Verify direct prerequisites against merged changes and tests when status
   labels are stale. A split parent indexes its slices. Implement only the assigned row.
2. Read the ticket’s **Handoff** and the matching row below. Follow the
   linked prerequisites for original evidence and limitations. Check the
   [register](followups.md) for entries this ticket owns. For
   engineering work, follow the [crosswalk](engineering.md#ticket-crosswalk)
   to the relevant original checklists. Apply the
   [superseding decisions](engineering.md#superseded-assumptions) first.
   Old issue statuses, dependencies and v1 implementations do not govern this build.
3. Check that each acceptance criterion gives a starting fixture, action,
   visible result, persisted effects and test name. The acceptance section is
   the only checklist. Tick it, attach evidence or add a criterion. Reword or
   remove one only through an [approved amendment](#amend-a-criterion). Name the files to change and
   what remains with the next ticket. Log any choice the spec leaves open in
   the [register](followups.md). If a prerequisite is missing, name the missing
   behavior and continue independent checks. The ticket is not finished
   while a criterion depends on it.

For a changed API, the Ready check pins the method, path, request, success and
failure in the acceptance criteria. For example, P01 accepts
`POST /api/recipes` with `{"operation_id":"create-1","document":{"title":"Soup"}}`.
Expect 201 with `id` and `revision_id`. Repeat the same request and expect the
same IDs. Change the title under that key and expect 409 with no second recipe.

## Ticket conventions

- Each open row describes one session. Implement its numbered steps, then
  prove its checks and record evidence. Keep sibling features out of scope.
  For linked original issues apply [platform overrides](engineering.md#superseded-assumptions)
  first. Ignore prior completion marks and v1 test paths.
  A deferred row also needs its [trigger](tickets/README.md#deferred-within-this-backlog).
- Paths in **Files** start at the repository root. Linked files exist on the
  planning baseline. A ticket ID beside a filename names the prerequisite
  that introduces it. **New** names are proposed destinations.
- Route names in tickets are relative to `/api`. Use the
  [authenticated write pattern](#authenticated-reads-and-writes). Derive
  household and actor on the server. Return 401 signed out, 404 for foreign
  references, 422 for invalid input and 409 for stale state or key reuse with
  changed input. Keep the user's edits available after a conflict.
- A preview is read-only unless the ticket explicitly persists a review.
  Use `operation_id` for retries (`completion_id` on meal completion).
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
| [Queued inference](import.md#durable-workflow) | `selection`, `stages`, `worker`, `queue_client` | `LocalCheckPanel` | P20, P21A/B |
| [Evaluation](evaluation.md#replay-and-promotion) or manual exchange | `evaluation`, `selection_benchmark`, `prompt_exchange` | P28 provides an API. See `InterchangePanel` for editor patterns | P09, P28 |
| [Food identity](spec.md#household-catalog) and [measurement](measurements.md#calculation-rules) | `ingredient_parser`, `catalog_routes`, `catalog`, `measurements`, `measurement_evidence` | `IngredientReview`, `Catalog`, `MeasurementPanel`, `MeasurementEvidencePanel` | P10–P12, P14 |
| [Stock and shopping](spec.md#tracking-and-purchases) | `stock_routes`, `stock`, `stock_check`, `groceries` | `StockPanel`, `GroceryDraftPanel` | P16–P18 |
| [Actions, plans and cooks](engineering.md#active-behavior) | `engineering`, `cook_plan`, `cook_records` | `EngineeringEditor`, `CookPlanPanel`, `CookReviewPanel` | E01, P15, P19 |
| [Learning and preferences](spec.md#learning-without-maintenance) | `observations`, `learning`, `learning_scoring` | `PreferencesPanel`, `QuickQuantity` | P25, P26, P29 |
| [Persistence and recovery](architecture.md#persistence-and-integrity) | `database`, `persistence`, `backup` | Check the restored journey in its panel | P05, P26 |

## Implement one behavior at a time

Write the smallest failing public test. Make it pass using the existing path.
Run the relevant [failure cases](testing.md#choose-the-test) before moving on.
Apply only the sections below that the change touches.

### Authenticated reads and writes

- Start at [main.py](../../backend/platform_app/main.py) `create_app`. Follow
  the neighboring route's request model and `Depends(authenticate)`. Derive
  the user and household from the actor. Scope every referenced object,
  including nested IDs and downloaded evidence. Use `read_transaction` for a
  consistent multi-query snapshot.
- For a retryable write, follow [save_recipe](../../backend/platform_app/recipes.py).
  Within one `write_transaction(engine)`, check the actor's operation ID and
  request fingerprint **before** comparing the current revision. A lost
  response can leave a successful client's base revision stale. Return the
  original result for an identical retry, respect removal or cancellation
  markers, and reject different input under the same key.
- For a new operation, recheck ownership, version and mutable constraints
  inside the transaction. Pass the same connection to helpers. Commit the
  effects, receipt and [observations](spec.md#learning-without-maintenance)
  together. Use a stable event key per effect. Unknown alternatives are
  `null`, a known empty set is `[]`. The transaction context owns rollback.
- For edits, preserve stable IDs and immutable history. Keep display changes
  separate from recipe revisions. When adding durable recipe references,
  extend [history.dependencies](../../backend/platform_app/history.py)
  and recheck [permanent removal](spec.md#archive-and-restore) on commit.

### Schema changes

[F03-D1](followups.md#decisions) applies while platform data is disposable.
Only the [three existing PRs](tickets/README.md#schema-versions) use the
transition sequence. [F03](tickets/F03.md) replaces it with direct creation.

1. Check [F01](tickets/F01.md) for ownership and shared IDs. After F03, edit
   the feature's definitions for tables, keys, indexes, constraints and seeds.
   Register them once for fresh creation and compatibility checks. Leave
   unrelated modules alone. No new migration number or historical backup map
   is required. Preserve document, event and concurrency versions.
2. Use an unused platform path per worktree when the schema changes. Rebuild
   synthetic records through the current public operations. Never delete,
   silently repair, overwrite or convert an existing database. Reject
   incompatible files before writes. Keep household and v1 paths separate.
3. Run [S18–S20](acceptance.md#shared-criteria) on the combined definitions.
   Prove creation, populated restart and staged restore to a different path.
   Compare actual records and references. Check incompatible and damaged
   input leaves source and destination untouched.
4. Before retaining real data, freeze the adopted schema. For subsequent
   incompatible changes require versioned forward migrations, populated
   upgrade tests and recovery with the matching build and backup.

### Browser changes

Start in [main.tsx](../../frontend/src/platform/main.tsx). Use
[api.ts](../../frontend/src/platform/api.ts) `request<T>("/recipes")` for
JSON. It adds `/api` and the session token. Match the route's wire types,
handle `RequestError`, and use the existing sign-out path on 401.
Keep styles in `platform.css` and follow the [interaction contract](spec.md#interaction-contract).

Retain the payload and operation ID across a lost response. Give a changed
submission a new ID. Preserve edits on conflict, distinguish failed refresh
from failed save, and prevent late responses from updating a different
account or revision. Scope private drafts and clear them on sign-out.

### Queued inference

[Worker.tick](../../backend/platform_app/worker.py) currently reads import stages.
[P22A1a](tickets/P22A1a.md) persists owner claims.
[P22A1b](tickets/P22A1b.md) adds a second source of work for jobs tied to a
proposal, evaluation run or conversion. Use its owner registry for new tasks.
Keep selection and supplemental notes on the existing import path.

Persist intent, release the transaction, perform bounded work, then verify
the claim, revision and attempt before applying a result. Follow the
[inference contract](import.md#inference-seam) for uncertain submission,
cancellation and limits. Keep manual approval available. Use a controlled
provider and [replayable scorer](evaluation.md#required-for-every-ai-capability)
for each new AI capability.

Finish with [verification and ticket evidence](testing.md#finish-the-ticket).
