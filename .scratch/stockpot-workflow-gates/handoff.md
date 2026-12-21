# Handoff: make acceptance criteria and review block Stockpot PRs

**Date** · 2026-12-20 · **Base** · `origin/main` `f55162f`

**Status** · Workflow edits drafted, not committed. No PR was edited, commented on or merged.

## Goal

Stop platform tickets from shipping as ready PRs with unfinished work listed under "Gaps".

| # | Deliverable | State |
| --- | --- | --- |
| 1 | New gating rules in the implement skill and its guides | Drafted in `.claude/worktrees/stockpot-workflow-gates`, uncommitted |
| 2 | Central `docs/platform/followups.md`, seeded from the four open PRs | File created with empty tables. Rows to add |
| 3 | Behavior criteria for all open tickets, drafted now and approved in batches | To do, needs Dylan's approval before each ticket is coded |
| 4 | Fixes to PRs #195 and #194, then merges in order | To do, after 1 |

Do 1 and 2 as one docs-only PR. Merge it first so the PR fixes run under the new rules.

## What Dylan decided

- Predefined acceptance criteria are blocking.
- Reviewer feedback is blocking.
- Pre-existing bugs and gaps are fixed or written down.
- Decisions are recorded centrally so they can be changed later.
- Write behavior criteria for all open tickets now. Add implementation details when a ticket becomes Ready.

## Proposed, not yet confirmed

Confirm these with Dylan before merging the docs PR.

1. Drop the per-ticket `## Checklist`. Use detailed acceptance criteria as the only list.
2. Reviewers label each finding **blocking** or **note**. Spec misses, bugs and broken documented rules block. Style opinions do not.
3. Keep the register in one file, `docs/platform/followups.md`.

## Why gaps keep happening

| Cause | Evidence |
| --- | --- |
| The workflow allows it | `SKILL.md:83` says to leave unmet items unchecked with reasons. Nothing says that blocks the ready PR at `SKILL.md:89` |
| Findings are not binding | #194's spec reviewer listed unmet acceptance items and said they "need sign-off or follow-up". The ready PR opened about 3 minutes later |
| The implementer rewrites its own checklist | #194 froze it in `38ce0d9`, then reworded it in `2c1a09d` to match its tests. Item 13 went from "scale and selections" to "scale and amounts", which hid a real gap |
| The re-review was skipped | #195 fixed review findings in `bfe212e` and never sent them back to the reviewers |
| "Gaps" mixes four things | Later scope, design choices, limitations and unfinished work share one heading |
| Criteria are too dense | 58 ticket files have exactly two unticked boxes, each holding several assertions |
| Some rules are outside Acceptance | "Show the same temporary choices in both views" is only in E02A1's Handoff |
| Parallel tickets collide | #194, #195 and #197 each define a different schema v15 |

Model choice may also matter. #194 and #195 ran on Haiku 5.5, #196 and #197 on Sonnet 5.5. That is two each on different tickets, so treat it as a hint.

## 1. Workflow changes

### Rules to write

| Item | Rule |
| --- | --- |
| Acceptance criterion unmet | Blocks. The PR stays a draft unless Dylan waives it. Record the waiver beside the criterion |
| Blocking review finding | Blocks until it is fixed, the reviewer withdraws it, or Dylan waives it. The implementer cannot exclude it alone |
| Review note | Optional. Does not block |
| Fix commit after review | Goes back to the same reviewers before the PR is ready |
| Pre-existing bug | Fix it if small and in code being touched. Otherwise log it. It blocks if a criterion depends on it |
| Open decision | Pick a default, log it and continue. Stop and ask if it contradicts a criterion |
| Acceptance text | The implementer may tick, attach evidence or propose additions. It may not reword or remove |
| Spec review baseline | Compare with the ticket on `origin/main`, not the branch copy |
| Schema version | Reserve the number in the roadmap before coding |
| Starting a ticket | Stop unless its approved criteria and Ready check are on `origin/main` |

### Files to edit

- `.agents/skills/implement/SKILL.md`
  - "Start one ticket" step 2: stop if approved criteria or the Ready check are missing.
  - Lines 46–50: replace the checklist and `## Gaps` step.
  - Line 70: the spec reviewer audits acceptance against `origin/main`.
  - Lines 71–72: "explain exclusions" currently lets the implementer overrule a finding.
  - Lines 82–92: make unmet criteria and open blocking findings a draft PR. Point gaps to `followups.md`.
- `docs/platform/implementation.md`
  - "Before editing" step 3 and the changed-API paragraph after it refer to the checklist.
  - "Schema changes" needs the reserved version rule.
- `docs/platform/testing.md`
  - "Finish the ticket" says to leave unverified items open. Say that this blocks.
- `docs/platform/tickets/README.md`
  - Add the reserved schema version and link the register.
- `docs/platform/README.md`
  - "Record changed contracts, evidence, limitations and dependencies in the ticket" should point limitations to the register.

The Claude skills in `.claude/skills/implement/` and `.claude/skills/stockpot-implement/` only point to this file, so they need no change.

Leave the checklists already in merged tickets and the four open PRs. Apply the acceptance gate to those PRs anyway.

## 2. Central register

`docs/platform/followups.md` already exists with empty tables in the `stockpot-workflow-gates` worktree, branch `claude/stockpot-workflow-gates`. Fill it there. Do not create a second branch or copy.

| Table | Columns |
| --- | --- |
| Decisions | ID, choice made, alternative, why, what it affects, revisit when |
| Bugs and gaps | ID, problem, how to reproduce, found in, owning ticket, status |

- Use IDs like `E03A1-D1` and `P22A1a-G1`. Tickets link to the ID instead of repeating the text.
- Every entry needs an owning ticket or a revisit trigger.
- Never put an unmet acceptance criterion here.

### Seed entries

These rows replace the earlier short list. Owners and triggers are recommendations until Dylan confirms them. Every column is filled, so do not use `—`.

**Decisions**

| ID | Choice made | Alternative | Why | Affects | Revisit when |
| --- | --- | --- | --- | --- | --- |
| E03A1-D1 | An ingredient split the source never states blocks approval | Flag it and let the cook approve | An invented amount would drive stock and schedules | Conversion approval, E03A2, E03A3 | E03A2's Ready check |
| P22A1a-D1 | Continuing an owner extends calls and active time, not the three retries | Reset or extend retries too | Literal reading of the [inference seam](../../docs/platform/import.md#inference-seam), which sets three retries per failed task | Owned job budgets | P22A1b's Ready check |
| P22A1a-D2 | Only submissions count as calls. Polls do not | Count every request | The limit is on inference calls, and a poll runs no inference | Owned job budgets | P22A1b's Ready check |
| E04A1-D1 | Incompatible units and archived children are flagged, not refused | Refuse the save | The ticket asks to flag them before reuse | Linked recipes, E04B | E04B's Ready check |
| E04A1-D2 | Old parent revisions also block purging a child | Check only the current parent revision | An old revision can be restored later | Permanent removal | First complaint that a child cannot be purged |
| E04A1-D3 | Relabelling a use in an exported file drops its link and marks it for relinking | Keep the link by use ID | Exports omit household IDs, so the label is the only description of the target | Export and edit | First complaint about a lost link |
| E02A1-D1 | Rest or wait is guessed from words in the action | Add a rest field to the graph | The graph has no rest field | Engineering table shading | E02A2's Ready check |

**Bugs and gaps**

| ID | Problem | How to reproduce | Found in | Owner or trigger | Status |
| --- | --- | --- | --- | --- | --- |
| E03A1-G1 | Honest wording is blocked as an unstated split. Possible fix: unit conversion plus a "source states this" confirmation | Allocate 60 g from 100 g butter when the step says "the butter (60 g)". Also "a tablespoon of the oil", or "500 g flour" from a 1 kg total | #197 | E03A2 | Open |
| E03A1-G2 | Edits cannot be carried to a newer recipe revision | Edit a draft, save the recipe elsewhere, then approve. It returns 409 and keeps the edits, but a new draft starts from the saved recipe and they must be copied by hand | #197 | E03A3. Decide at its Ready check, since it already merges proposals with user edits | Open |
| E04A1-G1 | A pasted prompt response that drops a link shows no relink warning. The API returns `unlinked_components_count`, but no screen shows it for prompt responses | Relabel a linked use in the response, then validate it | #196 | E03A2, which builds that screen | Open |
| P22A1a-G1 | A remote job failure cannot be recorded. There is no failed state | Acknowledge a job, then have the provider report failure | #195 | P22A1b | Open |

Do not log these. They are fixed in their own PRs: #195's resend and cancellation bugs, #194's unmet items and table gaps, and #196's row 9.

Nineteen ticket files on `main` also have a Gaps or Limitations section. Migrate only items that are still open, in a separate pass. Find them with:

```bash
grep -lE '^## (Gaps|Limitations)' docs/platform/tickets/*.md
```

## 3. Acceptance criteria

Write the behavior now. Add the details that depend on earlier tickets later.

| Write now, for every open ticket | Add when the ticket becomes Ready |
| --- | --- |
| User action and expected result | Test names and file paths |
| Worked examples with exact values | Exact API fields, if an earlier ticket defines them |
| Error, ownership and retry rules | Reserved schema version |
| What must not change | Limits inherited from earlier tickets |

### Draft now

- Scope is the 54 open tickets without a PR: 48 planned and 6 deferred, as counted in the roadmap at `f55162f`. Also expand E02A1 before its fixes start.
- Use one assertion per box, each with an ID such as `P07B-A1`.
- Cover acceptance, implementation steps, handoffs and the shared rules in `docs/platform/README.md`.
- Flag contradictions, ambiguities and rules no ticket owns. Put choices that need Dylan at the top of each batch. Do not settle them silently.
- The criteria writer must not be the session that implements the ticket.

### Approve in batches

Expect roughly 1,000 criteria, based on an average of 19 checklist items in the four PRs. Vague criteria become blocking rules, so keep batches small enough to review properly.

1. P07B, P23A1, R01A and E02A1.
2. The other planned tickets, grouped by area (E02, E03, P13 and so on) in roadmap order.
3. The six deferred tickets. They may never be triggered.

Merge each approved batch to `main`. A ticket cannot start until its criteria are there.

### Check again at Ready

- Add the right-hand column of the table above.
- Compare the criteria with what earlier tickets actually shipped and with `followups.md`.
- Changes to approved behavior go back to Dylan. Added details do not.
- Merge the result to `main` before coding.

[PR #196's ticket](https://github.com/dylanmccoy/stockpot/blob/claude/stockpot-e04a1/docs/platform/tickets/E04A1.md) has a good 20-row model to copy.

## 4. The open PRs

CI was green on all four heads below. The review covered the diffs, session transcripts and small backend probes. It did not rerun the full suites or open the app. E03A1's UI was not read.

| PR | Head | Score | Action |
| --- | --- | --- | --- |
| [#196 E04A1](https://github.com/dylanmccoy/stockpot/pull/196) | `7c119b8` | 9/10 | Add the row 9 test, then merge first. No defects found, no migration |
| [#195 P22A1a](https://github.com/dylanmccoy/stockpot/pull/195) | `bfe212e` | 6.5/10 | Fix, re-review, merge as schema v15 |
| [#197 E03A1](https://github.com/dylanmccoy/stockpot/pull/197) | `997303a` | 8/10 | Rebase as v16. Dylan decides on E03A1-D1 |
| [#194 E02A1](https://github.com/dylanmccoy/stockpot/pull/194) | `95c5444` | 4.5/10 | Back to draft, finish, rebase as v17 |

Merge conflicts to expect: only #195 and #196 merge cleanly together. #196 and #197 conflict in 11 files.

A database created on one v15 branch opens on another without an error but lacks that branch's tables. Do not reuse development databases across these branches.

### #196 fix

Checklist row 9 is marked Partial. Restoring a parent should recheck that its linked child still belongs to the household, but no test proves it.

The code already does this. A scratch test at `7c119b8` moved the child to another household and restored the old parent revision. It returned 404 and left the parent unchanged.

1. Add that test to `backend/tests/test_platform_e04a1.py`, next to `test_restoring_an_old_link_rechecks_the_current_graph`.
2. Change row 9 to Pass and remove its Gaps line.
3. Send the commit to the same reviewers, then merge when Dylan asks.

### #195 fixes

1. **Cancelled or outdated work is sent again.** Reproduced with `platform_app.owned_jobs`:
   1. `enqueue`, then `claim` at time 0. The job is `sending`.
   2. `cancel` it, or `enqueue` a newer `input_version` for the same owner.
   3. `claim` after the lease expires. The job becomes `uncertain` with `cancel_requested = 1`.
   4. `retry_uncertain`, then `claim`. It is dispatched again with `calls = 2`.

   Expected: `retry_uncertain` refuses a job that is cancelled or superseded, and `claim` never submits one.
2. **No final state for a cancelled remote job.** `submitted` with `cancel_requested = 1` is returned for polling forever. Nothing moves it to `cancelled`.
3. **No failed state.** A remote failure cannot be recorded. Assign it to P22A1b, log it as `P22A1a-G1` and include it in P22A1b's criteria.
4. The ticket still says Planned and its acceptance boxes are unticked.

### #194 fixes

Unmet acceptance:

- Test that times stay fixed when the recipe is doubled.
- Test reordering. The session read it as a table-editing feature. It more likely means the layout stays correct after the recipe is reordered. Confirm with Dylan.
- Assert that choices and checks survive switching back.
- Test two users with different personal defaults. `testing.md` says to seed them in one household.
- Run and inspect the journey on desktop, including a long row.

Missing behavior:

- The table ignores plan choices. The cook plan returns the substitute food and `omitted: true`, but `EngineeringTable.tsx` reads neither. From the code, a substitute keeps its old label and an omitted ingredient shows "amount unknown". This was not checked in the browser.
- Merges are text notes, not merged cells. Rows are chains, though the ticket asks for ingredient occurrences.
- Every switch saves a recipe override. The ticket wants the current selection to win without being saved.

## Sessions

Send PR fixes to the existing ticket sessions rather than starting new ones.

| Ticket | Session ID |
| --- | --- |
| E02A1 | `local_591dea4f-59d2-413a-ba15-006abe30aff6` |
| P22A1a | `local_f42c110c-2ab6-4090-8367-7a12e787577d` |
| E04A1 | `local_561e1e03-02ac-46b9-8b82-220cb01840a8` |
| E03A1 | `local_642c687c-69b4-4684-a3b3-27335d8450b1` |

## Watch out for

- `docs/platform/tickets/dependency-graph.html` has an uncommitted change in the main checkout that predates this work. Leave it alone.
- Use the existing `stockpot-workflow-gates` worktree and branch for the docs PR.
- Never merge a PR unless Dylan asks.

## Done when

- A ticket with an unmet criterion or open blocking finding can only produce a draft PR, and no guide says otherwise.
- `followups.md` exists, and every entry has an owner or trigger.
- Every planned ticket has approved single-assertion behavior criteria on `main`. Deferred tickets are drafted or explicitly left until triggered.
- The workflow requires the Ready check before coding.
- #195 and #194 pass re-review under the new rules.
