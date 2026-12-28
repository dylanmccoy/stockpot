# Architecture assessment

[Plan](README.md) · 18 December 2026 · Decisions for the next build

## Recommendation

Rebuild the recipe and stock data model together on a fresh schema. Keep a single deployable application with an independently runnable import worker and an external inference endpoint. The expensive mistakes to avoid are losing source evidence, coupling shopping to recipe wording, and keeping a SQLite write lock while waiting for inference. A stack migration would address none of those problems.

Use one installation per private household under [ADR 0001](../adr/0001-independent-households.md). A couple of installations can share the Windows inference host if client access is isolated. Do not open registration across unrelated households. Scope downloads, jobs, artifacts, preferences, exports and learning with the same care as recipes. Verify household membership on every object reference. Global knowledge consists only of read-only bundled defaults.

## Findings and change decisions

Written on 18 December 2026, before the platform was built. “The current app” is v1, at the tag `v1-last`.

| Evidence in the current app | Decision and cost |
| --- | --- |
| [Recipe input](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/schemas/recipe.py) permits title-only saves, ordered strings, one amount and unit. [Updates](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/routers/recipes.py) replace children. | Replace persistence and editor payloads together. Stable IDs for occurrences, options, groups, steps, actions and outputs make semantic diffs and engineering links possible. Preserve quick entry. Old IDs, payload compatibility and v1 import are unnecessary. |
| [Models](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/models.py) and [inventory math](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/services/inventory_math.py) join through normalized names and assume missing quantity means to taste. | Use catalog identity, amount intent and compatible measurements. Retain pure aggregation and deduction behavior where tests still express the product. Name normalization becomes candidate search. No shadow inventory. |
| [Units](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/units.py) hard-codes one cup and spoon convention. [Inventory](https://github.com/dylanmccoy/stockpot/blob/v1-last/frontend/src/pages/Inventory.tsx) already shows server-converted amounts. | Centralize convention resolution, evidence, scalable ranges, rounding and presentation in one measurement module. Keep applicable unit factors and math tests. Do not also compute food conversions in TypeScript. |
| [Database hooks](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/database.py) start BEGIN IMMEDIATE. [Startup](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/main.py) creates missing tables. | Keep SQLAlchemy and SQLite. Give reads deferred sessions, keep short serialized write transactions for competing mutations. [F03](tickets/F03.md) builds the current schema directly from feature-owned definitions. Startup and recovery check compatibility before use. |
| [Backup](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/backup.py) and [restore](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/app/restore.py) assume database contents define the backup. | Preserve a single consistent SQLite backup by default. Validate each referenced artifact on restore. Keep CLI and staging safeguards. |
| [Backend](https://github.com/dylanmccoy/stockpot/blob/v1-last/backend/pyproject.toml) already uses Python, FastAPI and Pydantic. [Frontend](https://github.com/dylanmccoy/stockpot/blob/v1-last/frontend/package.json) already has React, TypeScript, React Query, Vitest and Playwright. | Keep these for typed validation, access to Python parsers, asynchronous UI states and existing signed-in test coverage. Rebuild domain screens and query contracts. Generate or contract-test TypeScript shapes against backend schemas. |
| [Deployment](https://github.com/dylanmccoy/stockpot/blob/v1-last/docs/deployment.md) targets WSL on Windows. [Local AI](../local-ai-handoff.md) already queues work in Windows. | Preserve sign-in, provisioning, recovery, app shell and deployment where verified. Exercise Windows loopback reachability from WSL before enabling inference. Keep the proxy private. Run the worker under the existing supervision approach with a heartbeat and restart policy. |

A full rewrite would require re-proving authentication, deployment and concurrent writes without improving recipe semantics. A staged v1 migration would carry temporary matching rules and duplicate representations. Use a separate development database path and baseline schema. Never silently drop, replace or upgrade a v1 file. Retain a recoverable reference to the old build. Cut over only after the release checks. The baseline is frozen as version 1. Every later change of a table or starter food has a tested [forward migration](implementation.md#schema-changes). Roll back with the prior build and its own compatible copy. See [F03-D1](followups.md#decisions).

## Module interfaces and ownership

| Module | What callers ask for | What stays inside |
| --- | --- | --- |
| Recipes | Save against a base revision, compare, restore, fork | Stable ID checks, validation, lineage, version readers and reference updates |
| Acquisition | Capture public URL, text, HTML or image and return source ID | Destination policy, limits, content hashes, inert storage and attribution |
| Imports | Start, inspect, correct, cancel, replay or approve a draft | Workflow versions, candidate reconciliation, progress and durable evidence |
| Interpretation | Interpret an occurrence against a pinned catalog and rule set | Parsers, candidate ranking, alternatives and unresolved spans |
| Measurements | Resolve, scale, convert or format with evidence | Convention, arithmetic, package basis, estimates and conflicts |
| Working plans | Resolve selected dishes, yields, options and quantities | One expansion for availability, groceries, cooking and diagrams |
| Stock | Inspect, add, consume, recalibrate, remove or reverse | Nonnegative balances, compatible allocation, history, concurrency and reversals |
| Cooking | Start, adjust, resume, schedule and record completion | Pinned plan, timing, deductions, retained outputs and feedback |
| Learning | Record observed choices, explain or rebuild preferences | Consent settings, timestamps, rule versions, precedence and resets |
| Evaluations | Freeze examples, replay, score and compare | Dataset splits, provider adapters, run manifests and reports |

Use ordinary Python modules. Keep adapters at the seams that vary today, especially acquisition, inference, parsers and time. Tests call the same interfaces as the application. Avoid an internal network of processes, a workflow language or a second inference scheduler.

## Persistence and integrity

- Keep recipe identity, current revision pointer, lineage, immutable revision contents, household/user IDs and searchable links in SQLite. A validated versioned JSON snapshot owns revision content. Rebuild lookup rows from it in the same transaction. Add them only when a feature needs them ([ADR 0002](../adr/0002-recipe-json-is-the-source-of-truth.md)). YAML is interchangeable text. Keep immutable document IDs separate from database row IDs.
- Store food, approved aliases and relationships, measurement evidence, category defaults, stock balances and changes, grocery decisions, meal plans, sessions, completions and preferences relationally. Require unique stock identity per food, compatible bucket and relevant state/package basis. Track display preferences separately. Rebuild learned preferences from observations.
- Store import records, source references, draft versions, stage attempts, external job IDs and review decisions independently of saved recipes. Start with immutable compressed SQLite BLOBs keyed by digest of the uncompressed bytes within a household. Separate reference metadata from payloads. Compress and hash before the short transaction that stores bytes and links them. Fetch bytes only on demand.
- P02 measured representative pages, images and traces against a file-backed comparison fixture. Record size, backup/restore time and concurrent write delay. P05 confirms the choice in a populated rehearsal. Prefer one SQLite snapshot unless measurements justify separate storage. Keep put, fetch and release operations local to one module. Do not build two production implementations. A later external store would need a coordinated snapshot manifest and crash recovery.
- Restore into staging and validate versions, foreign keys and all referenced digests before swapping. Retain captured material indefinitely. Record category and capture time on each reference for future policy. Explicit deletion checks shared references and active obligations, previews impact and leaves a visible removed-source marker where appropriate. Delete bytes only after the final eligible reference is released. Never resurrect deleted evidence through replay.
- Bind mutations to authenticated actors and revision tokens. Stale updates return a conflict with a recovery path. A repeated operation key with the same payload returns its original outcome. Reject different payloads under that key. Check, mutate and log in one transaction. Keep file processing, model calls, fetching and wait time outside it.
- One worker may claim a stage with a lease, commit, execute externally and apply a result only if the claim and inputs still match. Recovery must tolerate a crash after external submission. See [import contract](import.md). Polling must not starve purchases and cooking.

## Reuse decisions

| Candidate | Decision and proof required |
| --- | --- |
| [recipe-scrapers](https://docs.recipe-scrapers.com/) | First HTML adapter. Pass captured HTML and origin, prohibit secondary fetching, verify group retention and attribution. Supplement with a DOM parser and generic schema extraction where fixtures show gaps. |
| [ingredient-parser](https://ingredient-parser.readthedocs.io/en/stable/tutorials/examples.html) | Adopted as a checked backup in [B13](tickets/B13.md), pinned to 2.11.0. The rules read first. Its answer counts only when the rules read the same food, amount and unit from the rest of the line. MIT, and its model is in the package, so it never uses the network. Only [`ingredient_backup.py`](../../backend/platform_app/ingredient_backup.py) imports it. A new version is a reviewed change with a new benchmark. |
| RapidFuzz, Pint, YAML safe loader, Playwright | Evaluate fuzzy lookup on catalog recall, conversion library on regional factors and footprint, YAML on safe round trips. Use isolated rendering only for missing dynamic content. No library decides food equivalence. |
| [Promptfoo](https://www.promptfoo.dev/docs/usage/self-hosting/) and pytest | Start with pytest and application-owned scorers. Add an optional comparison adapter if it saves report tooling. Keep the corpus portable. |
| [Tev1](https://ollama.com/library/tev1), [Nimble](https://ollama.com/library/nimble) | Optional classification experiments through an available adapter. No dependency on a weight file, server brand or GPU. Jev-style decisions need no paid account. |

Before adoption check license, maintenance, Python compatibility, offline behavior and reproducible versions. These are design choices pending fixture comparisons. No performance or model quality claims have been established. Reassess storage or scheduling only on measured problems in this workload.
