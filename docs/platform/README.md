# Recipe platform plan

[Backend map](../../backend/platform_app/AGENTS.md) · [Frontend map](../../frontend/src/platform/AGENTS.md) · [Implementation guide](implementation.md) · [Test commands](testing.md) · [Ticket order](tickets/README.md) · [Acceptance criteria](acceptance.md) · [Decisions and gaps](followups.md)

**First internal milestone** — Save a noisy webpage as an editable traditional recipe with its source, grouped ingredients and complete ordered steps. The first four [tickets](tickets/README.md) demonstrate this without inference, inventory setup or engineering conversion.

**Development before household use** — Build and test incrementally against a fresh installation. No interim deployment, dual writes, transitional UI or personal use is required. Keep reproducible seed data and controlled provider fixtures separate from household records. Include two users, noisy pages, ambiguous quantities, overlapping stock, pending jobs and a partially completed meal as those features arrive. Simulated choices test replay and isolation but cannot establish actual household preferences or real-world accuracy.

R01 verifies the integrated application including coordinated meals. It is a readiness checkpoint, not a deployment instruction. [Household use](tickets/README.md#household-use) prepares the deployment that Dylan switches to afterwards. Four conditional follow-ups stay last in this same backlog. They can be exercised with representative fixtures before first use. Record any unmet trigger and rerun affected release checks before adoption.

**Architecture decision** — Replace the intertwined recipe and inventory models on a fresh SQLite schema. Keep the useful Python and React infrastructure. [F03](tickets/F03.md) creates the current schema directly from feature definitions. [H02](tickets/H02.md) froze it as version 1. Each later change is a [new version with a migration](implementation.md#schema-changes). Only the `migrate` command moves a file, and it keeps the original.

## Reading order

| Document | Decision it owns |
| --- | --- |
| [Architecture assessment](architecture.md) | Evidence from the current code, alternatives, reuse, storage, transaction and rollout strategy |
| [Platform data model](data-model.md) | Shipped storage, relationships and executable examples |
| [Product specification](spec.md) | Recipe lifecycle, stock, shopping, personalization and interaction rules |
| [Domain glossary](../../CONTEXT.md) | Shared terms |
| [API conventions](api-conventions.md) | Names, errors, edits, previews, approvals, lists and background jobs in the JSON API |
| [Recipe document and measurements](measurements.md) | YAML/JSON shapes, relationships, scaling, conversions and test examples |
| [Import and inference](import.md) | Source acquisition, validation, queued jobs and review |
| [Evaluation and improvement](evaluation.md) | Datasets, scoring, replay and reviewed Codex-assisted improvements |
| [Engineering and meals](engineering.md) | Coordinated cooking, retained scenarios and mapping of all 38 earlier issues |
| [Household operation](operations.md) | Install, update, back up and roll back on the household PC, and the switch from v1 |
| [Release report](release-report.md) | The candidate, how it was checked, and what it cannot do |
| [Roadmap](tickets/README.md) | Direct prerequisites, release passes, household use and deferred tickets |
| [Foundation](tickets/README.md#foundation) and [parallel plan](tickets/parallel-plan.md) | Five prerequisites, queue ownership and handoffs for remaining tickets |
| [Acceptance criteria](acceptance.md) | Approved behavior for the original 16 batches and shared criteria for all tickets |
| [Decisions and gaps](followups.md) | Choices made during implementation, plus known bugs and gaps with their owners |
| [Separate local AI handoff](../local-ai-handoff.md) | What Stockpot needs from the queue, which another project owns |

These documents govern the next build. [Household privacy](../adr/0001-independent-households.md) remains in force. V1 plans do not apply. The [engineering reconciliation](engineering.md) states which earlier requirements carry forward. The broker handoff creates no delivery dependency. Decisions about preferred libraries, migration tooling and numerical guardrails are initial engineering recommendations subject to evidence.

## Shared requirements for every ticket

Use the [implementation guide](implementation.md) to locate the existing code
and the [testing guide](testing.md) to choose fixtures, run checks and record evidence.

- Work through the smallest usable path from a household action to a visible result. Keep incomplete capabilities explicitly unavailable. Do not run two competing inventory models or require a model to save a recipe.
- Enforce sign-in and household ownership. Preserve original evidence and manual corrections. Version generated results and maintain a manual path. Never transfer data externally without the agreed action and disclosure.
- Test the documented public behavior. Use pure fixtures for math and parsing, the real FastAPI factory for authenticated writes, file-backed two-connection tests for races, and controlled HTTP, clocks and model responses. Include negative cases and rollback. Avoid dependence on live accounts.
- Cover changed user journeys with Vitest and signed-in Playwright against an isolated backend. Check saved state after reload, keyboard and phone use. Add deliberate visual inspection for diagrams, print and sticky layouts. Extend backup fixtures when persistence changes.
- Include examples and a replayable scorer for each new AI capability. Keep evaluation effects separate from household data. Do not promote a parser rule based only on model agreement.
- Capture the [observation contract](spec.md#learning-without-maintenance) wherever an action first ships. Test that retries record it once. Scoring and personalization arrive later.
- Record changed contracts, evidence and dependencies in the ticket. Record limitations, pre-existing bugs and [decisions that qualify](followups.md#what-to-log) in the [register](followups.md) and link their IDs. A ticket is finished only when every acceptance criterion is met, no blocking review finding is open and its PR is ready. There are no waivers. The implementation session owns its review and revisions. Planning artifacts confer no permission to start development or reset data.

## Release checks

| Journey | Required result |
| --- | --- |
| First import with providers off | Paste or submit a public page with two recipes and extra prose. Review one grouped recipe, correct a field and reopen it with attribution and ordered steps. No graph or food setup required |
| Busy PC | Save while inference waits. Edit sugar, restart, receive a late comparison. Preserve the household edit and distinguish it from the verified source |
| Shopping through cooking | Plan optional garnish and an alternative, net shared stock once, buy package sizes, record actual use and recalibrate. A retry cannot duplicate effects or undo the latest physical check |
| Revision and learning | Compare, restore and create a variant while an earlier cook session remains reproducible. Change a learning rule and replay. Verify override and reset behavior and isolation between users |
| Parser evaluation | Export reviewed challenge examples, measure deterministic coverage, reject an invented conversion and reproduce the baseline without the dedicated Codex workflow |
| Coordinated dinner | Complete all eight [engineering examples](engineering.md#acceptance-ownership), including partial yields, cross-device conflicts, time shifts and printable views |
| Recovery | Restore a populated new-baseline backup with shared artifacts, observations, outstanding work and history. Reject a damaged copy before touching the live installation |

## Deferred

Public sharing, unrelated households in one deployment, repeating meal plans, calendar sync, arbitrary branching methods, full offline synchronization, barcode or purchase-lot requirements, a browser extension, cumulative weighing, automatic code deployment, model training, generic inference scheduling and paid API routing are outside this release. Revisit site-specific extraction rules only after recurring failures justify them.
