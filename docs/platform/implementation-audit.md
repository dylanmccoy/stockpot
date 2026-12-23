# Choosing an implementer for the platform backlog

**Opus 5.6 high can take every open ticket.** [R01D](tickets/R01D.md) needs a fresh session. The leads below say how hard a ticket is and which contract to settle first. Keep both independent reviews on every ticket.

These are judgments from the ticket text and the code on 2026-12-23. The [roadmap](tickets/README.md) controls eligibility. Merged tickets are no longer listed.

| Lead | What it means |
| --- | --- |
| Glimmer | Existing patterns cover most of it. |
| Guided | One contract is tricky. Pin it with an exact failure case before coding. |
| Expert | It owns a core algorithm, data integrity or isolation. Use a strong implementer. |
| Independent | R01D needs a fresh session that built none of the candidate and gathered none of its evidence. |

The [roadmap](tickets/README.md) says which tickets are ready. A ticket marked “Proposed” has its criteria approved in its [Ready check](implementation.md#criteria-and-ready-check). Every other ticket has approved criteria and gets its [Ready check](implementation.md#criteria-and-ready-check) when it starts. The counts below exclude [shared criteria](acceptance.md#shared-criteria).

## Feature

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [P13B2](tickets/P13B2.md) · Food split | Expert | 23 | Prove exact allocation per bucket, stale rejection and routing of old evidence while keeping history and pending work interpretable. |
| [P23A3](tickets/P23A3.md) · Evaluation records | Expert | 9 | Keep raw answers out of every reply and export. Show that a late answer to a removed recipe is not stored. |

## Household use

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | --- | --- |
| [H01](tickets/H01.md) · Accounts | Expert | 50 | Prove that a join code works once under a race, that no private draft crosses people, and that a late reply never reaches the next person. |
| [H05](tickets/H05.md) · Recipe pictures | Expert | 13 | Count every use before bytes are deleted. Prove that two people changing one picture lose nothing silently, and that no picture reaches a recipe revision. |
| [H06](tickets/H06.md) · Planned meals | Expert | 15 | Prove that removing a recipe or a meal takes its plans and nothing else, and that planning changes no stock, list or cook. |
| [H07](tickets/H07.md) · Shopping list | Expert | 11 | Undo and split a food merge with items on the list. Show that two people never overwrite each other, and that every later column is there. |
| [H08](tickets/H08.md) · Add from a recipe | Expert | 8 | Add twice, at another scale and after a hand edit, and count the rows. Share stock once between recipes. |
| [H09](tickets/H09.md) · Put in stock | Expert | 9 | Repeat and race one receipt, and credit once. Undo everything or nothing after each later change of the stock. |
| [H02](tickets/H02.md) · Real records | Expert | 16 | Kill a migration at every step and show the original file unchanged. Refuse any path that was not given. |
| [H03](tickets/H03.md) · Deployment | Expert | 19 | Fail an update at every step and show the previous release running on its own copy. Leave v1 untouched. |

## Release checks

Keep the same candidate and report across all five tickets. Glimmer can gather evidence on the guided rows. Each reviewer checks what the evidence actually proves.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [R01B1](tickets/R01B1.md) · Installation | Guided | 21 | Use a candidate manifest, populated restart and distinct rollback copy. Capture IDs, counts and incompatible-file refusal. |
| [R01B2](tickets/R01B2.md) · Recovery | Guided | 31 | Script interruption, staged restore and replay with the same keys. Check 2 × 500 g less 800 g leaves 200 g and compare cross-household access. |
| [R01C1](tickets/R01C1.md) · Household journeys | Guided | 31 | Map each journey to same-build evidence. Include platform browser runs, actual saved effects and deterministic evaluation replay. |
| [R01C2](tickets/R01C2.md) · Devices and cooking | Guided | 53 | Map all eight scenarios to devices and the same candidate. Plan A44–53 explicitly and leave missing device or visual proof open. |
| [R01D](tickets/R01D.md) · Release verdict | Independent | 23 | Use a fresh independent session, on another model family if available. Reproduce disputed results and the required races on the pinned candidate. |

## Deferred work

These are estimates for after the [individual triggers](tickets/README.md#deferred-within-this-backlog) hold.

| Ticket | Lead | Checks | Focus for the Ready check and tests |
| --- | --- | ---: | --- |
| [H04](tickets/H04.md) · Retire v1 | Guided | 9 | Move the shared parser first and prove equal results. Leave the v1 files on the PC alone. |
| [P27A](tickets/P27A.md) · Renderer isolation | Expert | 24 | Prove the disposable network boundary, subrequest limits and teardown before enabling rendering. |
| [P27B](tickets/P27B.md) · Rendered capture | Guided | 20 | Reuse the proven adapter. Check explicit consent, revision binding, quotas and separate inert evidence. |
| [P30](tickets/P30.md) · Subscription adapter | Expert | 33 | Prove the chosen CLI can enforce account mode, isolation and no paid fallback with a fake executable. This ticket concerns the app itself. |
| [P31A](tickets/P31A.md) · Retention preview | Guided | 21 | Use a fixed cutoff and one blob shared by eligible and protected references. Count only actually reclaimable bytes. |
| [P31B](tickets/P31B.md) · Retention execution | Expert | 22 | Recheck policy and protections under lock per batch. Test interruption and a new reference before last-copy removal. |
| [P24](tickets/P24.md) · Rule evaluation | Guided | 29 | Define a reviewed redacted packet, matching baseline and candidate fixtures, separate sealed evaluation and rollback. Keep sharing manual. |

## Using the plans in Pi

Follow the [Pi workflow](../../.agents/skills/stockpot-implement/SKILL.md#in-pi) and the [project gates](../../.agents/skills/implement/SKILL.md#gates). From the repository root, preview the assignment before launching a ticket.

```sh
.agents/skills/stockpot-implement/scripts/start-ticket.sh R01B1 --dry-run
.agents/skills/stockpot-implement/scripts/start-ticket.sh R01B1
```

The [launcher](../../.agents/skills/stockpot-implement/scripts/start-ticket.sh) reads the lead from column two of each ticket table. Keep that column and the ticket link format intact. A dry run checks the local coding mode, context setting and ticket routing. The real run also checks prerequisites through [`start`](testing.md#ticket-workflow-commands).

- **Criteria.** For Guided tickets, ask the reviewer to supply the plan during the Ready check.
- **Verification.** Glimmer runs the [applicable checks](testing.md#finish-the-ticket) and prepares one packet per revision with commands, results, evidence paths and gaps. Use [platform Playwright](../../frontend/playwright.platform.config.ts) for signed-in journeys. Keep separate ports per worktree and inspect visual evidence.
- **Review.** Use the Pi skill's `round` command once per round. It handles both reviewers and tracks follow-up sessions. Running the standalone review skill as well would duplicate work. Keep missing or failed reviews pending.

Compare similar tickets by **Codex usage per ready PR**, including criteria, coordination, reviewer calls, fixes and escalation. Track Claude usage, elapsed time, review rounds and missed requirements separately. Count delegated work too. Use CLI usage records for attribution and the [account usage dashboard](https://learn.chatgpt.com/docs/pricing) for actual allowance changes. Avoid extrapolating from the first two tickets alone.
