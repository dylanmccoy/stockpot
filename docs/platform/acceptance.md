# Platform acceptance review

**Approved by Dylan on 2026-12-20** · Baseline `f55162f` · [Roadmap](tickets/README.md) · [Shared criteria](#shared-criteria) · [Ready review](#ready-review) · [Decisions and follow-ups](followups.md)

48 planned tickets without a PR, six deferred tickets and E02A1 for the fixes to #194.
[P22A1a](tickets/P22A1a.md#acceptance), [E03A1](tickets/E03A1.md#acceptance) and [E04A1](tickets/E04A1.md#acceptance) already have PRs. They keep their original acceptance items and gain 30 numbered criteria for the fixes that batches 2, 6 and 7 assign to them. These are not in the totals below.
The [roadmap](tickets/README.md) tracks dependencies. Approval leaves ticket status, prerequisites and deferred triggers unchanged.

Dylan approved all 16 batches together, covering 1,554 criteria across 55 tickets and 34 shared rules. The [decision record](followups.md#decisions) gives the rationale and the [gap register](followups.md#bugs-and-gaps) assigns each reported limitation.
The named owner supplies the fix. Successor tickets repeat the checks in their own journeys.
Unchecked boxes track implementation evidence separately from behavior approval.
The commit recording this approval fixes the reviewed behavior for all 16 batches.

**Added on 2026-12-23** · A review of the open tickets appended seven criteria for known gaps: E03B2-A28, E05B-A31 to A33, E05C-A27 and A28, and P13A1b-A28. Dylan accepted them the same day. E05C-A29 to A31 follow his choice to share meal grocery lists ([E05C-D1](followups.md#decisions)). All ten are outside the totals above. No approved criterion changed in that review.

**Amended on 2026-12-23** · Dylan asked whether R01D needs one named model. It does not. R01D-A1 now requires a fresh session that built none of the candidate and gathered none of its evidence. It said “A fresh independent Sol High session owns the verdict.”

The same day 21 criteria were reworded to match the code: E07A-A23, E05B-A22, E05C-A9, P13A1a-A1 and A14, P13A1b-A12 and A22, P13A2a-A16 and A17, P13A2b-A11, P13B1-A12, P13B2-A16, P23B4-A11, A13 to A15 and A20, P24-A12, A14 and A15, and P27B-A3. Dylan approved E07A-A23 and asked for the rest to follow the code. The commit that changed them holds the old wording and reasons.

The same day Dylan approved a change to R01B1-A18, because [H03](tickets/H03.md) adds a scheduled backup. It said “The report identifies the missing recovery UI and scheduler.”

| Batch | Area | Tickets |
| --- | --- | --- |
| [1](#batch-1) | First review | P07B · P23A1 · R01A · E02A1 |
| [2](#batch-2) | Assisted review | P22A1b · P22A2 · P22B |
| [3](#batch-3) | Evaluation runs and bundles | P23A2 · P23B1a · P23B1b |
| [4](#batch-4) | Evaluation decisions | P23B2 · P23B3 · P23B4 |
| [5](#batch-5) | Recipe views and editing | E02A2 · E02A3 · E02A4 · E02B1 · E02B2 |
| [6](#batch-6) | Conversion and images | E03A2 · E03A3 · E03B1 · E03B2 |
| [7](#batch-7) | Linked recipes | E04A2 · E04B · E04C |
| [8](#batch-8) | Meal plans | E05A · E05B · E05C |
| [9](#batch-9) | Meal views | E06A · E06B |
| [10](#batch-10) | Cook sessions | E07A · E07B |
| [11](#batch-11) | Scheduling | E08A1a · E08A1b · E08A2 · E08B |
| [12](#batch-12) | Recording | E09A · E09B |
| [13](#batch-13) | Food references | P13A1a · P13A1b · P13A2a |
| [14](#batch-14) | Merges and splits | P13A2b · P13B1 · P13B2 |
| [15](#batch-15) | Release rehearsal | R01B1 · R01B2 · R01C1 · R01C2 · R01D |
| [16](#batch-16) | Deferred | P27A · P27B · P30 · P31A · P31B · P24 |

## Fresh schema amendment

On 2026-12-20 Dylan chose a fresh development schema because no development SQL data needs conversion. [F03-D1](followups.md#decisions) supersedes only the historical upgrade requirements below. The original approval and counts above describe the earlier review. Keep the same criterion IDs and collect fresh evidence.

| Criterion | Previous requirement at `640456c` | Current proof |
| --- | --- | --- |
| S19 | Upgrade a populated prior platform copy | Restart the populated current schema and compare records |
| [P22A1a-A2](tickets/P22A1a.md#acceptance) | Migrate populated job storage | Restart and restore acknowledged and uncertain jobs |
| [E05C-A22](tickets/E05C.md#received-purchases-and-history) | Preserve recipe list uniqueness through upgrade | Verify uniqueness after restart with both owner types |
| [R01B1-A9–A14 and A19](tickets/R01B1.md#populated-restart-and-rollback) | Prior-schema upgrade and v10 → v11 grocery and cook rehearsal | Verify IDs, counts, received purchases, history and sign-in across restart. Record independent results. A21 adds safe rejection of incompatible files. |

The [original criteria](https://github.com/dylanmccoy/stockpot/tree/640456c/docs/platform) remain in Git. S18 still requires fresh creation and S20 still requires staged recovery. Retain version checks for records, payloads and manifests.

## Shared criteria

Apply the [platform requirements](README.md#shared-requirements-for-every-ticket) to each affected behavior.
The criteria commit adds one box per rule that applies to the ticket, such as `P07B-S3`, and lists the rest with a reason. Those boxes block the ticket like any other criterion.
Each rule applies only to the named surface. A solver with no route has no HTTP checks.
Keep results with the ticket so one passing feature cannot stand in for another.

| ID | Applies to | Expected result |
| --- | --- | --- |
| S1 | Household routes | Signed-out requests return 401. |
| S2 | Household records | A foreign ID, including a nested reference or download, returns 404 without exposing data. |
| S3 | Validated input | Invalid request data returns 422 before any effects. |
| S4 | Versioned writes | A new operation with a stale version returns 409. |
| S5 | Retriable writes | Replaying an identical operation after a lost reply returns the original result even if the base version advanced. |
| S6 | Retriable writes | Reusing the same key with changed input returns 409. |
| S7 | Concurrent writes | Two devices submitting the same operation commit one set of effects. |
| S8 | Multi-step writes | Failure after the first write rolls back every effect, including observations and saved replies. |
| S9 | Household observations | Each deliberate action covered by the [observation contract](spec.md#learning-without-maintenance) records one event per effect across retries. |
| S10 | Review and preview | Unconfirmed choices leave authoritative records unchanged except explicitly saved drafts or reviews. |
| S11 | Generated results | A result identifies its frozen inputs and versions. |
| S12 | Assisted work | Manual completion remains available without a provider. |
| S13 | External transfers | No private content leaves the agreed boundary without disclosure and the agreed action. |
| S14 | Source and edits | A later generated result cannot overwrite manual corrections. |
| S15 | Source and edits | Original evidence remains readable until authorized removal. |
| S16 | New AI capabilities | Controlled examples reproduce the documented [scorecard](evaluation.md#scorecard) on replay, including abstention and failure cases. |
| S17 | Evaluation | Fixture results never contribute to household learning. |
| S18 | Persisted state | A fresh installation can create and reopen the new records. |
| S19 | Persisted state | Restarting on a populated current-schema file preserves record IDs, values and references without duplication. |
| S20 | Persisted state | A staged backup restore recovers the new records and references. |
| S21 | Durable references | Permanent removal rechecks active dependencies before committing. |
| S22 | Editable UI | A conflict leaves local edits recoverable. |
| S23 | Signed-in UI | A late response cannot update a different account or revision. |
| S24 | Private drafts | Signing out clears private browser drafts. |
| S25 | Changed journeys | The primary action is reachable by keyboard with visible focus. |
| S26 | Changed journeys | A phone user can complete the action by touch without a long press. |
| S27 | Changed journeys | Status and warnings are understandable without color. |
| S28 | Saved UI state | Reload displays the confirmed state. |
| S29 | Incomplete features | An unavailable action explains why it cannot run. |
| S30 | Physical stock | An unconfirmed write never displays as a completed change. |
| S31 | Display changes | Changing presentation alone creates no recipe revision. |
| S32 | UI controls | Each interactive control has an accessible name. |
| S33 | Stored or derived choices | Automatic choices supply no deliberate learning evidence. |
| S34 | Product journeys | The action uses the platform’s single inventory model. |

## Ready review

1. Follow the [criteria and Ready check](implementation.md#criteria-and-ready-check). A fresh reviewer compares the approved behavior with shipped prerequisites and [assigned follow-ups](followups.md). Escalate contradictions to Dylan before coding.
2. Add test names and paths, applicable API fields and failures, inherited limits and the owning schema module for persisted state. Existing file pointers and focused commands remain planning guidance.
3. Record the reviewed `main` revision in the ticket branch's criteria commit before implementation. Keep all approved IDs and wording unless Dylan approves an [amendment](implementation.md#amend-a-criterion). The [roadmap](tickets/README.md#available-at-the-merge-snapshot) covers work already in progress.
4. Use the [fixture rules](testing.md#fixture-rules) and [evidence guide](testing.md#finish-the-ticket). Cover authenticated writes through the real app, races on separate connections and controlled providers. Use signed-in browser journeys and component tests for changed screens. Visually inspect diagrams, sticky layouts and print. Record each result against its ID, including limitations and the original outcome of retries.

## Batch 1

**First review** · Approved

- **P07B** counts calls across the import. Continuing notes cannot replenish core attempts. Resetting exhausted active time requires confirmation. P07B also owns the shared retry path inherited from P21B.
- **P23A1** treats unlike manifests as a mismatch. The two-occurrence recall example uses a controlled split separate from the frozen P09 baseline.
- **R01A** requires the WSL fixture rehearsal for C42. Report real broker coverage separately.
- **E02A1** reads the order saved in the editor. Merge participating occurrence rows and keep switches temporary unless explicitly saved. Read authored rest instructions as cues. Only recorded intervals affect scheduling. See [E02A1-D1 and D2](followups.md#decisions).

- [P07B — Regenerate one import stage](tickets/P07B.md#acceptance)
- [P23A1 — Compare frozen offline runs](tickets/P23A1.md#acceptance)
- [R01A — Rehearse supervised worker recovery](tickets/R01A.md#acceptance)
- [E02A1 — Read a scaled engineering table](tickets/E02A1.md#acceptance)

## Batch 2

**Assisted review** · Approved

- **P22A1a** owns durable terminal states and refusal of cancelled or superseded work, including after lease expiry. **P22A1b** records provider outcomes through those transitions. Verify [P22A1a-D1 through D3](followups.md#retired) on the merged prerequisite.
- Polls cost no calls. Explicit same-attempt resubmission costs one. Continuation extends the selected budget without resetting spent retries.
- **P22B** owns local unverified discovery. P23B2 owns review and export.

- [P22A1b — Run owned jobs alongside imports](tickets/P22A1b.md#acceptance)
- [P22A2 — Review ranked food candidates](tickets/P22A2.md#acceptance)
- [P22B — Review measurement spans and unknowns](tickets/P22B.md#acceptance)

## Batch 3

**Evaluation runs and bundles** · Approved

- **P23A2** allows uncertain identity for ordinary runs only. Missing compute evidence stays unknown.
- **P23B1a** owns reviewed bytes, including optional artifacts. **P23B1b** validates the entire file before publication. Imported claims grant no local rights.

- [P23A2 — Replay sequential queued evaluations](tickets/P23A2.md#acceptance)
- [P23B1a — Preview and export redacted bundles](tickets/P23B1a.md#acceptance)
- [P23B1b — Validate and import evaluation bundles](tickets/P23B1b.md#acceptance)

## Batch 4

**Evaluation decisions** · Approved

- **P23B2** groups syndicated sources before deduplication. Family restrictions outrank individual permissions.
- **P23B3** requires separate local training consent. Use a controlled imported case to verify restrictions independently of P23B1b’s route.
- **P23B4** reports insufficient evidence for unverified repeats. A critical regression blocks promotion even if coverage improves.

- [P23B2 — Curate and replay challenge sets](tickets/P23B2.md#acceptance)
- [P23B3 — Export reviewed training examples](tickets/P23B3.md#acceptance)
- [P23B4 — Report advisory model qualification](tickets/P23B4.md#acceptance)

## Batch 5

**Recipe views and editing** · Approved

- **E02A2** owns responsive reading and recipe group collapse. Auto picks the table at 768 CSS px. E02A3 owns requested wake lock in reference mode. E07B owns active cooking.
- **E02B1** changes links in the recipe draft. **E02B2** stores personal placement only. Recipe print belongs to E02A4 and meal print to E06B.

- [E02A2 — Trace ingredients and switch layouts](tickets/E02A2.md#acceptance)
- [E02A3 — Use kitchen display controls](tickets/E02A3.md#acceptance)
- [E02A4 — Print both recipe formats](tickets/E02A4.md#acceptance)
- [E02B1 — Edit diagram connections](tickets/E02B1.md#acceptance)
- [E02B2 — Save manual diagram layout](tickets/E02B2.md#acceptance)

## Batch 6

**Conversion and images** · Approved

- **E03A1** blocks invented allocations. Accept exact conversions and reviewed source wording tied to the correct occurrence. Verify [E03A1-G1](followups.md#bugs-and-gaps) before dependent conversions.
- **E03A2** owns [correction transfer](tickets/E03A2.md#carry-corrections-to-the-latest-revision) in the shared review. Preserve the old review and bind a new draft to the latest revision on request. Resolve changed or missing references before approval. Use a controlled preview for [relink warnings](tickets/E03A2.md#prompt-link-warnings) until E04A1 lands.
- **E03B1** separates shared image bytes from individual transcripts. E03B2 requires a capable local destination and individual decisions on disputed readings.

- [E03A2 — Exchange engineering prompts manually](tickets/E03A2.md#acceptance)
- [E03A3 — Request a local graph conversion](tickets/E03A3.md#acceptance)
- [E03B1 — Review images with manual transcription](tickets/E03B1.md#acceptance)
- [E03B2 — Review local image recognition](tickets/E03B2.md#acceptance)

## Batch 7

**Linked recipes** · Approved

- **E04B** permits reading flagged links but blocks automatic expansion until the changed output is reviewed. A confirmed choice belongs to the plan. Historical pins stay fixed.
- **E04C** allocates compatible stock before expanding the remainder. Only E09B credits actual retained yield.
- **E04A1** preserves links on in-place relabelling by stable use ID. Copies require local relinking. Historical pins block purge. **E04A2** verifies [round trips](tickets/E04A2.md#linked-component-interchange) after promotion.

- [E04A2 — Promote a group into a linked child](tickets/E04A2.md#acceptance)
- [E04B — Scale linked batches by yield](tickets/E04B.md#acceptance)
- [E04C — Allocate prepared stock before expansion](tickets/E04C.md#acceptance)

## Batch 8

**Meal plans** · Approved

- **E05A** keeps one-offs local until an explicit save. E05C freezes a snapshot for shopping even for a one-off.
- **E05B** prioritizes explicit choices, then feasible coverage over learned preferences. Exhausted search leaves an unresolved decision. Receiving a purchase credits the purchased pack, independent of the shortfall.

- [E05A — Save named and temporary meals](tickets/E05A.md#acceptance)
- [E05B — Resolve meal quantities and choices](tickets/E05B.md#acceptance)
- [E05C — Shop from a resolved meal](tickets/E05C.md#acceptance)

## Batch 9

**Meal views** · Approved

- **E06A** defaults complex meals to groups. The overlay uses one server allocation. E06B prints every included batch once, even when collapsed.

- [E06A — Read grouped dishes and meal availability](tickets/E06A.md#acceptance)
- [E06B — Use kitchen and print views for meals](tickets/E06B.md#acceptance)

## Batch 10

**Cook sessions** · Approved

- **E07A** separates recipe checks from session progress. **E07B** takes time from the server. Pausing guidance leaves timer deadlines running unless a timer is paused separately.

- [E07A — Start and resume a pinned cook session](tickets/E07A.md#acceptance)
- [E07B — Manage timers and pause cooking](tickets/E07B.md#acceptance)

## Batch 11

**Scheduling** · Approved

- **E08A1a** reports estimates on search cutoff. E08A1b dates the same intervals. E08A2 assumes no shared oven capacity until confirmed. E08B moves only affected unfinished work.
- Use the same four-dish fixture throughout. Potatoes take 5 active + 30 passive + 5 active minutes. During the boil, asparagus takes 5 + 15, sauce 5 + 10 and steak 10 + 5 rest. Hold until all are ready, then plate for 5 minutes. One cook with sufficient tools finishes in 45 minutes.

- [E08A1a — Solve a one-cook schedule](tickets/E08A1a.md#acceptance)
- [E08A1b — Save and display dated schedules](tickets/E08A1b.md#acceptance)
- [E08A2 — Explain equipment and timing conflicts](tickets/E08A2.md#acceptance)
- [E08B — Reschedule delays and switch guidance modes](tickets/E08B.md#acceptance)

## Batch 12

**Recording** · Approved

- **E09A** owns one completion per recorded batch across actors. **E09B** separates a fresh handoff from stored output. A retry returns the committed result even if tracking has changed since.

- [E09A — Record a whole meal once](tickets/E09A.md#acceptance)
- [E09B — Record partial batches and leftovers](tickets/E09B.md#acceptance)

## Batch 13

**Food references** · Approved

- **P13A1a** inventories catalog and stock effects privately. P13A1b adds household preview. P13A2a resolves live IDs without exposing merge writes. Original IDs remain readable in immutable records.

- [P13A1a — Inventory catalog and stock effects](tickets/P13A1a.md#acceptance)
- [P13A1b — Review all food merge references](tickets/P13A1b.md#acceptance)
- [P13A2a — Resolve live food IDs across consumers](tickets/P13A2a.md#acceptance)

## Batch 14

**Merges and splits** · Approved

- **P13A2b** requires reviewed decisions for every conflict. **P13B1** tests ownership of later activity, even when totals match again. **P13B2** reconciles ambiguous current quantities and can exclude ambiguous learning evidence.

- [P13A2b — Commit a reviewed food merge](tickets/P13A2b.md#acceptance)
- [P13B1 — Undo a separable merge](tickets/P13B1.md#acceptance)
- [P13B2 — Reconcile a manual food split](tickets/P13B2.md#acceptance)

## Batch 15

**Release rehearsal** · Approved

- **R01B1** saves received purchases and a cook record on the candidate’s fresh schema, restarts and saves a second cook record. The prior build uses its own compatible copy.
- **R01B2** requires reconciliation before restored queue work restarts. R01C1 and R01C2 share the same build. R01C2 verifies [correction transfer and component links](tickets/R01C2.md#recovery-across-features) together. **R01D** requires an independent reviewer to issue the verdict.

- [R01B1 — Verify fresh installation and restart](tickets/R01B1.md#acceptance)
- [R01B2 — Verify recovery and household isolation](tickets/R01B2.md#acceptance)
- [R01C1 — Verify import, shopping and evaluation](tickets/R01C1.md#acceptance)
- [R01C2 — Verify cooking and device coverage](tickets/R01C2.md#acceptance)
- [R01D — Independently verify the release candidate](tickets/R01D.md#acceptance)

## Batch 16

**Deferred** · Approved

- Keep all six conditional after R01D. P27A/B share the rendering trigger. P31A/B share the retention trigger. Evaluate P30 and P24 independently. No trigger starts work automatically.
- **P27** fails closed without isolation. **P30** requires enforceable subscription-only execution. **P31** retains a reference exactly at the cutoff. **P24** exposes only selected redacted development cases.

- [P27A — Prove renderer isolation and limits](tickets/P27A.md#acceptance)
- [P27B — Review rendered public captures](tickets/P27B.md#acceptance)
- [P30 — Invoke an approved subscription CLI](tickets/P30.md#acceptance)
- [P31A — Preview evidence retention by category](tickets/P31A.md#acceptance)
- [P31B — Apply a retention policy safely](tickets/P31B.md#acceptance)
- [P24 — Improve deterministic coverage with Codex](tickets/P24.md#acceptance)
