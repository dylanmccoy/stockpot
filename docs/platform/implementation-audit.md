# Choosing an implementer for the platform backlog

**Try Muse Glimmer 1.5 on 35 of 48 planned tickets.** Start with E02A2, then try P23A1 with its Guided plan checked by the criteria reviewer. Keep both independent reviews on every ticket.

This is a judgment from the ticket text, handoffs and existing patterns at `e23e108` on 2026-12-21. No model runs or savings measurements went into these estimates. The [roadmap](tickets/README.md) controls eligibility. Revisit each assignment after its prerequisites land.

| Lead | Planned | Deferred | How to run it |
| --- | ---: | ---: | --- |
| Glimmer | 8 | 0 | An existing pattern and concrete expected results give Glimmer enough direction after the normal Ready check. |
| Guided | 27 | 3 | Glimmer implements. In the existing Ready check, have the stronger reviewer pin the tricky contract, one failure fixture with exact results and the order of work. |
| Expert | 12 | 3 | A stronger implementer owns the core algorithm, data integrity or isolation boundary. Glimmer can prepare fixtures, UI and routine tests. Keep independent reviewers. |
| Independent | 1 | 0 | R01D requires a fresh independent Sol High session. |

All 54 tickets have approved, sequential acceptance IDs and focused commands. The tables count 1,351 planned and 149 deferred assertions before applicable [shared criteria](acceptance.md#shared-criteria). None yet records a [Ready check](implementation.md#criteria-and-ready-check). Plan by acceptance group, including work absent from numbered steps. Keep one branch and PR per ticket.

## First assignments

Ten tickets have merged prerequisites. Follow the [queue order](tickets/parallel-plan.md) and check current file overlap before starting concurrent work.

- **Glimmer** · E02A2, E05A
- **Guided** · P23A1, E04A2, E04B, P07B, E03A2, R01A
- **Expert** · P22A1b, E03B1

For **E02A2**, include [RecipeFormat.tsx](../../frontend/src/platform/RecipeFormat.tsx) in discovery. It renders the table and holds temporary format state. Start with a same-name branch and a 150 ml reserve at 2×. Expect 300 ml at both endpoints, only the selected path highlighted and focus restored on return. Switch widths between 390 and 768 px mid-trace, then exercise hidden groups. Check 320 px at 200% text separately.

For **P23A1**, [evaluation.py](../../backend/platform_app/evaluation.py) replaces socket functions process-wide. Have the reviewer specify how to launch, time out and reap the child, then record a failed run. First demonstrate A8–12 with a blocked child and concurrent API activity. Add retries, frozen results, comparison and recovery. Use the five eligible and four excluded cases as a fixed reference.

## Queue A

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [E02A2](tickets/E02A2.md) · Trace and layouts | Glimmer | 30 | Start with occurrence → output → use IDs. Test duplicate labels and 2× reserve before layout. Include A26–30 for rest text and collapsed groups. |
| [E02A3](tickets/E02A3.md) · Kitchen controls | Glimmer | 25 | Test denied and late wake-lock grants, hide/show and exit. Separate temporary device state from saved preferences. |
| [E04A2](tickets/E04A2.md) · Group promotion | Guided | 43 | Map A1–12 preview, A13–24 atomic save and A25–43 interchange separately. Pin which IDs survive in-place edits versus external imports. |
| [E04B](tickets/E04B.md) · Batch expansion | Guided | 31 | Give exact expected batches for repeated paths, fixed inputs and stale child heads. Include the per-path confirmation write. |
| [E04C](tickets/E04C.md) · Prepared stock | Guided | 23 | Trace one finite balance through two nested uses, explicit allocations first. Check bought and made remainders independently. |
| [E05A](tickets/E05A.md) · Saved meals | Glimmer | 25 | Use the existing versioned write and purge checks. Exercise repeated dishes, Save as and changed heads while the one-off plan stays local. |
| [E05B](tickets/E05B.md) · Meal resolution | Expert | 30 | Joint choices and recursive expansion share one stock pool. Derive expected results for competing dishes before optimizing. |
| [E07A](tickets/E07A.md) · Pinned cooks | Guided | 26 | Specify the frozen snapshot fields and digest. Test two devices starting and editing the same session, then abandoning without deductions. |
| [E07B](tickets/E07B.md) · Timers | Guided | 22 | Write a clock-driven transition table for guidance pause, timer pause, expiry, acknowledgement and cross-device reload. |
| [E09A](tickets/E09A.md) · Meal completion | Expert | 29 | Design the transaction around replay before version checks and one effect per batch across actors. Race different keys and inject failure. |
| [E09B](tickets/E09B.md) · Partial completion | Expert | 27 | Prove conservation and exactly one credit through partial, retry and final completion. Separate fresh handoffs from later stock use. |
| [E05C](tickets/E05C.md) · Meal shopping | Guided | 26 | Pin both grocery owner shapes and uniqueness rules. Test stale digests, retry, received purchases and restart for both. |
| [E02A4](tickets/E02A4.md) · Recipe print | Glimmer | 22 | Inspect a multipage PDF in both formats for clipping, last instruction and repeated headers. Test cancel separately. |
| [E02B1](tickets/E02B1.md) · Diagram edits | Glimmer | 20 | Use one draft edit for keyboard and drag. Invalid moves preserve dirty fields and the last valid graph. |
| [E02B2](tickets/E02B2.md) · Saved layout | Guided | 19 | Define a sparse override fixture across revisions with obsolete IDs, invalid moves and two users. Preserve recipe content. |
| [E06A](tickets/E06A.md) · Meal views | Glimmer | 28 | Render server totals. Test repeated dishes, one shared batch, a collapsed destination and a late preview. |
| [E06B](tickets/E06B.md) · Meal display and print | Glimmer | 22 | Reuse the kitchen and print controls. Inspect repeated headers, one copy per batch and unchanged on-screen state. |
| [P13A1a](tickets/P13A1a.md) · Food impact | Guided | 22 | Resolve how to fixture redirects before P13A2a introduces storage. Specify compatible buckets and prove a read-only result without a route. |
| [P13A1b](tickets/P13A1b.md) · Merge preview | Guided | 27 | List each editable, pinned and immutable reference with ID and version. Change one of each and verify digest coverage. |
| [P13A2a](tickets/P13A2a.md) · Live food identity | Expert | 21 | Audit every consumer of live IDs against immutable records. Exercise a pinned cook after a redirect and preserve original facts. |
| [P13A2b](tickets/P13A2b.md) · Food merge | Expert | 24 | Revalidate the full preview under lock. Prove paired transfers, redirects, journal and rebuilt projections roll back together. |
| [P13B1](tickets/P13B1.md) · Merge undo | Expert | 22 | Define when later changes can be attributed unambiguously. Contrast independent edits with a shared change that must block reversal. |
| [P13B2](tickets/P13B2.md) · Food split | Expert | 23 | Prove exact allocation per bucket, stale rejection and atomic projection rebuild while keeping history and pending work interpretable. |

## Queue B

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [P23A1](tickets/P23A1.md) · Offline runs | Guided | 28 | Specify the child process time limit, failure state, operation replay and comparison contract. Prove unrelated API networking and writes continue. |
| [P22A1b](tickets/P22A1b.md) · Worker dispatch | Expert | 47 | Map claims, acknowledgement loss, cancellation and restart before coding. Test stale publications, fairness and budget boundaries with the fake clock. |
| [P22A2](tickets/P22A2.md) · Food ranking | Guided | 28 | Use the merged worker pattern. Specify the race between manual approval and late results, plus invalid candidate IDs. |
| [P22B](tickets/P22B.md) · Measurement spans | Guided | 35 | Pin code-point offsets with a non-BMP fixture and partial approval. Verify challenge evidence is recorded exactly once. |
| [P07B](tickets/P07B.md) · Stage regeneration | Guided | 49 | Plan A1–14 retained data, A15–29 verification, A30–45 limits and A46–49 continuation separately. Trace retry counters and unchanged siblings. |
| [P23A2](tickets/P23A2.md) · Queued evaluations | Guided | 31 | Specify case × repetition state, external ID recovery, cancel and uncertain submission. Check isolation from imports and learning. |
| [E03A2](tickets/E03A2.md) · Manual exchange | Guided | 62 | Plan A1–25 exchange and approval, A26–39 evidence, A40–61 correction transfer and A62 warnings. Pin both versions and the single revision writer. |
| [E03A3](tickets/E03A3.md) · Local conversion | Guided | 30 | Map request, review and source versions. Test corrections during generation, cancellation, late results and offline scoring. |
| [E03B1](tickets/E03B1.md) · Image intake | Expert | 29 | Bound decoding before allocation and strip metadata. Verify separate transcript ownership for identical bytes, restore and atomic approval. |
| [E03B2](tickets/E03B2.md) · Image recognition | Guided | 27 | Define region and disputed-span examples, capability checks and races with manual edits. Use the E03B1 transcript contract. |
| [R01A](tickets/R01A.md) · Worker recovery | Guided | 25 | Map supervisor, worker and child PIDs to an isolated installation. Test each loss, duplicate start and clean stop without touching host services. |
| [P23B1a](tickets/P23B1a.md) · Bundle export | Expert | 24 | Define permitted fields and free-text review. Exercise redaction, sealed families, attachments and preview drift before download. |
| [P23B1b](tickets/P23B1b.md) · Bundle import | Guided | 21 | Reuse canonicalization. Build malformed and mixed-validity fixtures. Verify zero partial publication and no permission grants from imported claims. |
| [E08A1a](tickets/E08A1a.md) · Schedule solver | Expert | 29 | Use small schedules with independently known bounds and optima. Exercise the search cap so estimates cannot imply impossibility. |
| [E08A1b](tickets/E08A1b.md) · Dated schedules | Guided | 23 | Freeze a clock and time zone across a date boundary. Pin unknown durations, stale edits and unchanged running deadlines. |
| [E08A2](tickets/E08A2.md) · Equipment conflicts | Guided | 18 | Give exact half-open intervals for passive occupancy, touching endpoints and conflicting oven temperatures. Check downstream times. |
| [E08B](tickets/E08B.md) · Rescheduling | Expert | 21 | Work through a delay with ongoing occupancy, actual starts and timers. Preserve frozen events across mode switches and concurrent updates. |
| [P23B2](tickets/P23B2.md) · Challenge sets | Guided | 25 | Pin family-first deduplication, evidence retention and missing-source eligibility. Replay the verified subset offline. |
| [P23B3](tickets/P23B3.md) · Training export | Guided | 27 | Reuse reviewed redaction. Provide an eligibility table for local rights, imported claims, sealed families and revocation between preview and export. |
| [P23B4](tickets/P23B4.md) · Advisory comparison | Glimmer | 25 | Table-test evidence requirements, hard blockers and human review using immutable runs. Verify the active model stays unchanged. |

## Release checks

Keep the same candidate and report across all five tickets. Glimmer can gather evidence on the guided rows. Each reviewer checks what the evidence actually proves.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [R01B1](tickets/R01B1.md) · Installation | Guided | 21 | Use a candidate manifest, populated restart and distinct rollback copy. Capture IDs, counts and incompatible-file refusal. |
| [R01B2](tickets/R01B2.md) · Recovery | Guided | 32 | Script interruption, staged restore and replay with the same keys. Check 2 × 500 g less 800 g leaves 200 g and compare cross-household access. |
| [R01C1](tickets/R01C1.md) · Household journeys | Guided | 31 | Map each journey to same-build evidence. Include platform browser runs, actual saved effects and deterministic evaluation replay. |
| [R01C2](tickets/R01C2.md) · Devices and cooking | Guided | 53 | Map all eight scenarios to devices and the same candidate. Plan A44–53 explicitly and leave missing device or visual proof open. |
| [R01D](tickets/R01D.md) · Release verdict | Independent | 23 | Use the mandatory fresh independent Sol High session. Reproduce disputed results and the required races on the pinned candidate. |

## Deferred work

These are estimates for after the [individual triggers](tickets/README.md#deferred-within-this-backlog) hold.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [P27A](tickets/P27A.md) · Renderer isolation | Expert | 24 | Prove the disposable network boundary, subrequest limits and teardown before enabling rendering. |
| [P27B](tickets/P27B.md) · Rendered capture | Guided | 20 | Reuse the proven adapter. Check explicit consent, revision binding, quotas and separate inert evidence. |
| [P30](tickets/P30.md) · Subscription adapter | Expert | 33 | Prove the chosen CLI can enforce account mode, isolation and no paid fallback with a fake executable. This ticket concerns the app itself. |
| [P31A](tickets/P31A.md) · Retention preview | Guided | 21 | Use a fixed cutoff and one blob shared by eligible and protected references. Count only actually reclaimable bytes. |
| [P31B](tickets/P31B.md) · Retention execution | Expert | 22 | Recheck policy and protections under lock per batch. Test interruption and a new reference before last-copy removal. |
| [P24](tickets/P24.md) · Rule evaluation | Guided | 29 | Define a reviewed redacted packet, matching baseline and candidate fixtures, separate sealed evaluation and rollback. Keep sharing manual. |

## Using the plans in Pi

Follow the [Pi workflow](../../.agents/skills/stockpot-implement/SKILL.md#in-pi) and the [project gates](../../.agents/skills/implement/SKILL.md#gates). From the repository root, preview the assignment before launching a ticket.

```sh
.agents/skills/stockpot-implement/scripts/start-ticket.sh P23A1 --dry-run
.agents/skills/stockpot-implement/scripts/start-ticket.sh P23A1
```

The [launcher](../../.agents/skills/stockpot-implement/scripts/start-ticket.sh) reads the lead from column two of each ticket table. Keep that column and the ticket link format intact. A dry run checks the local coding mode, context setting and ticket routing. The real run also checks prerequisites through [`start`](testing.md#ticket-workflow-commands).

- **Criteria.** For the six Guided tickets under First assignments, include the existing Guided implementation plan in the criteria review. Check it against the latest main and resolve any drift in place. For later Guided tickets, ask the reviewer to supply the plan during the Ready check.
- **Verification.** Glimmer runs the [applicable checks](testing.md#finish-the-ticket) and prepares one packet per revision with commands, results, evidence paths and gaps. Use [platform Playwright](../../frontend/playwright.platform.config.ts) for signed-in journeys. Keep separate ports per worktree and inspect visual evidence.
- **Review.** Use the Pi skill's `round` command once per round. It handles both reviewers and tracks follow-up sessions. Running the standalone review skill as well would duplicate work. Keep missing or failed reviews pending.

Compare similar tickets by **Codex usage per ready PR**, including criteria, coordination, reviewer calls, fixes and escalation. Track Claude usage, elapsed time, review rounds and missed requirements separately. Count delegated work too. Use CLI usage records for attribution and the [account usage dashboard](https://learn.chatgpt.com/docs/pricing) for actual allowance changes. Avoid extrapolating from the first two tickets alone.
