# Choosing an implementer for the platform backlog

**Opus 5.6 high can take every open ticket.** [R01D](tickets/R01D.md) needs a fresh session. The leads below say how hard a ticket is and which contract to settle first. Keep both independent reviews on every ticket.

These are judgments from the ticket text and the code on 2026-12-23. The [roadmap](tickets/README.md) controls eligibility. Merged tickets are no longer listed.

| Lead | Planned | Deferred | What it means |
| --- | ---: | ---: | --- |
| Glimmer | 3 | 0 | Existing patterns cover most of it. |
| Guided | 15 | 3 | One contract is tricky. Pin it with an exact failure case before coding. |
| Expert | 10 | 3 | It owns a core algorithm, data integrity or isolation. Use a strong implementer. |
| Independent | 1 | 0 | R01D needs a fresh session that built none of the candidate and gathered none of its evidence. |

Each ticket has approved acceptance criteria and gets its [Ready check](implementation.md#criteria-and-ready-check) when it starts. The counts below exclude [shared criteria](acceptance.md#shared-criteria).

## Startable now

| Ticket | Before starting |
| --- | --- |
| [E05B](tickets/E05B.md) | Start here. 17 other feature tickets wait on it, directly or through others. |
| [P23B1a](tickets/P23B1a.md) | Nothing. P23B1b and P23B3 follow it. |
| [E03B2](tickets/E03B2.md) | Try one real image against the queue. None has been sent yet. |
| [P23B4](tickets/P23B4.md) | Nothing. Its first step makes verified model identity possible ([P23A2-G1](followups.md#bugs-and-gaps)). |

## Queue A

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [E05B](tickets/E05B.md) · Meal resolution | Expert | 49 | Joint choices and recursive expansion share one stock pool. Derive expected results for competing dishes before optimizing. |
| [E07A](tickets/E07A.md) · Pinned cooks | Guided | 26 | Specify the frozen snapshot fields and digest. Test two devices starting and editing the same cook session, then abandoning without deductions. |
| [E07B](tickets/E07B.md) · Timers | Guided | 22 | Write a clock-driven transition table for guidance pause, timer pause, expiry, acknowledgement and cross-device reload. |
| [E09A](tickets/E09A.md) · Meal completion | Expert | 29 | Design the transaction around replay before version checks and one effect per batch across actors. Race different keys and inject failure. |
| [E09B](tickets/E09B.md) · Partial completion | Expert | 27 | Prove conservation and exactly one credit through partial, retry and final completion. Separate fresh handoffs from later stock use. |
| [E05C](tickets/E05C.md) · Meal shopping | Guided | 51 | Pin both grocery owner shapes and uniqueness rules. Test stale digests, retry, received purchases and restart for both. |
| [E06A](tickets/E06A.md) · Meal views | Glimmer | 28 | Render server totals. Test repeated dishes, one shared batch, a collapsed destination and a late preview. |
| [E06B](tickets/E06B.md) · Meal display and print | Glimmer | 22 | Reuse the kitchen and print controls. Inspect repeated headers, one copy per batch and unchanged on-screen state. |
| [P13A1a](tickets/P13A1a.md) · Food impact | Guided | 22 | Recheck its list of food references against E05C and E09B. Specify compatible buckets and prove a read-only result without a route. |
| [P13A1b](tickets/P13A1b.md) · Merge preview | Guided | 28 | List each editable, pinned and immutable reference with ID and version. Change one of each and verify digest coverage. |
| [P13A2a](tickets/P13A2a.md) · Live food identity | Expert | 21 | Audit every consumer of live IDs against immutable records. Exercise a pinned cook after a redirect and preserve original facts. |
| [P13A2b](tickets/P13A2b.md) · Food merge | Expert | 24 | Revalidate the full preview under lock. Prove paired transfers, redirects and journal roll back together. |
| [P13B1](tickets/P13B1.md) · Merge undo | Expert | 22 | Define when later changes can be attributed unambiguously. Contrast independent edits with a shared change that must block reversal. |
| [P13B2](tickets/P13B2.md) · Food split | Expert | 23 | Prove exact allocation per bucket, stale rejection and routing of old evidence while keeping history and pending work interpretable. |

## Queue B

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [E03B2](tickets/E03B2.md) · Image recognition | Guided | 28 | Define region and disputed-span examples, capability checks and races with manual edits. Use the E03B1 transcript contract. |
| [P23B1a](tickets/P23B1a.md) · Bundle export | Expert | 24 | Define permitted fields and free-text review. Exercise redaction, sealed families, attachments and preview drift before download. |
| [P23B1b](tickets/P23B1b.md) · Bundle import | Guided | 21 | Reuse canonicalization. Build malformed and mixed-validity fixtures. Verify zero partial publication and no permission grants from imported claims. |
| [E08A1a](tickets/E08A1a.md) · Schedule solver | Expert | 29 | Use small schedules with independently known bounds and optima. Exercise the search cap so estimates cannot imply impossibility. |
| [E08A1b](tickets/E08A1b.md) · Dated schedules | Guided | 23 | Freeze a clock and time zone across a date boundary. Pin unknown durations, stale edits and unchanged running deadlines. |
| [E08A2](tickets/E08A2.md) · Equipment conflicts | Guided | 18 | Give exact half-open intervals for passive occupancy, touching endpoints and conflicting oven temperatures. Check downstream times. |
| [E08B](tickets/E08B.md) · Rescheduling | Expert | 21 | Work through a delay with ongoing occupancy, actual starts and timers. Preserve frozen events across mode switches and concurrent updates. |
| [P23B2](tickets/P23B2.md) · Challenge sets | Guided | 25 | Pin family-first deduplication, evidence retention and missing-source eligibility. Replay the verified subset offline. |
| [P23B3](tickets/P23B3.md) · Training export | Guided | 27 | Reuse reviewed redaction. Provide an eligibility table for local rights, imported claims, sealed families and revocation between preview and export. |
| [P23B4](tickets/P23B4.md) · Advisory comparison | Glimmer | 25 | Table-test evidence requirements, hard blockers and human review using immutable runs. Verify the active model stays unchanged. |

## Household use

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | --- | --- |
| [H01](tickets/H01.md) · Accounts | Expert | 50 | Prove that a join code works once under a race, that no private draft crosses people, and that a late reply never reaches the next person. |
| [H02](tickets/H02.md) · Real records | Expert | 16 | Kill a migration at every step and show the original file unchanged. Refuse any path that was not given. |
| [H03](tickets/H03.md) · Deployment | Expert | 19 | Fail an update at every step and show the previous release running on its own copy. Leave v1 untouched. |

## Release checks

Keep the same candidate and report across all five tickets. Glimmer can gather evidence on the guided rows. Each reviewer checks what the evidence actually proves.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [R01B1](tickets/R01B1.md) · Installation | Guided | 21 | Use a candidate manifest, populated restart and distinct rollback copy. Capture IDs, counts and incompatible-file refusal. |
| [R01B2](tickets/R01B2.md) · Recovery | Guided | 32 | Script interruption, staged restore and replay with the same keys. Check 2 × 500 g less 800 g leaves 200 g and compare cross-household access. |
| [R01C1](tickets/R01C1.md) · Household journeys | Guided | 31 | Map each journey to same-build evidence. Include platform browser runs, actual saved effects and deterministic evaluation replay. |
| [R01C2](tickets/R01C2.md) · Devices and cooking | Guided | 53 | Map all eight scenarios to devices and the same candidate. Plan A44–53 explicitly and leave missing device or visual proof open. |
| [R01D](tickets/R01D.md) · Release verdict | Independent | 23 | Use a fresh independent session, on another model family if available. Reproduce disputed results and the required races on the pinned candidate. |

## Deferred work

These are estimates for after the [individual triggers](tickets/README.md#deferred-within-this-backlog) hold.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [H04](tickets/H04.md) · Retire v1 | Guided | 8 | Move the shared parser first and prove equal results. Leave the v1 files on the PC alone. |
| [P27A](tickets/P27A.md) · Renderer isolation | Expert | 24 | Prove the disposable network boundary, subrequest limits and teardown before enabling rendering. |
| [P27B](tickets/P27B.md) · Rendered capture | Guided | 20 | Reuse the proven adapter. Check explicit consent, revision binding, quotas and separate inert evidence. |
| [P30](tickets/P30.md) · Subscription adapter | Expert | 33 | Prove the chosen CLI can enforce account mode, isolation and no paid fallback with a fake executable. This ticket concerns the app itself. |
| [P31A](tickets/P31A.md) · Retention preview | Guided | 21 | Use a fixed cutoff and one blob shared by eligible and protected references. Count only actually reclaimable bytes. |
| [P31B](tickets/P31B.md) · Retention execution | Expert | 22 | Recheck policy and protections under lock per batch. Test interruption and a new reference before last-copy removal. |
| [P24](tickets/P24.md) · Rule evaluation | Guided | 29 | Define a reviewed redacted packet, matching baseline and candidate fixtures, separate sealed evaluation and rollback. Keep sharing manual. |

## Using the plans in Pi

Follow the [Pi workflow](../../.agents/skills/stockpot-implement/SKILL.md#in-pi) and the [project gates](../../.agents/skills/implement/SKILL.md#gates). From the repository root, preview the assignment before launching a ticket.

```sh
.agents/skills/stockpot-implement/scripts/start-ticket.sh E07A --dry-run
.agents/skills/stockpot-implement/scripts/start-ticket.sh E07A
```

The [launcher](../../.agents/skills/stockpot-implement/scripts/start-ticket.sh) reads the lead from column two of each ticket table. Keep that column and the ticket link format intact. A dry run checks the local coding mode, context setting and ticket routing. The real run also checks prerequisites through [`start`](testing.md#ticket-workflow-commands).

- **Criteria.** For Guided tickets, ask the reviewer to supply the plan during the Ready check.
- **Verification.** Glimmer runs the [applicable checks](testing.md#finish-the-ticket) and prepares one packet per revision with commands, results, evidence paths and gaps. Use [platform Playwright](../../frontend/playwright.platform.config.ts) for signed-in journeys. Keep separate ports per worktree and inspect visual evidence.
- **Review.** Use the Pi skill's `round` command once per round. It handles both reviewers and tracks follow-up sessions. Running the standalone review skill as well would duplicate work. Keep missing or failed reviews pending.

Compare similar tickets by **Codex usage per ready PR**, including criteria, coordination, reviewer calls, fixes and escalation. Track Claude usage, elapsed time, review rounds and missed requirements separately. Count delegated work too. Use CLI usage records for attribution and the [account usage dashboard](https://learn.chatgpt.com/docs/pricing) for actual allowance changes. Avoid extrapolating from the first two tickets alone.
