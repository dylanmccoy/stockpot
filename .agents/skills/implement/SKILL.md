---
name: implement
description: Implement one Stockpot platform ticket from docs/platform/tickets, verify it, review it and finish with a ready PR that passes every gate.
---

Use the current host’s column throughout. Follow this project workflow once,
even if a personal implement skill also loaded. Respect explicit user overrides,
except that nothing relaxes the [gates](#gates).

| Task | Claude Code | Codex |
| --- | --- | --- |
| Behavior change | /mattpocock-skills:tdd | $tdd |
| Independent review | /mattpocock-skills:code-review | $code-review |
| Spec reviewer | opus high | gpt-6.2-sol high |
| Standards reviewer | sonnet high | gpt-6.2-sol high |
| Attack before review | sonnet high | gpt-6.2-sol high |
| Second failed fix on one error, or a fix that adds a blocking bug | opus high | gpt-6.2-sol high |
| Blocking findings after two review rounds | fresh opus high | fresh gpt-6.3-astra high |

Use the named review skill, never the built-in review command. For other skills
below use the host’s native invocation. Report unavailable roles or tools.
Never count an unperformed review as passed.

## Gates

The ticket is finished only when its PR is ready. A PR is ready only when all
of these hold. There are no waivers or exceptions.

- Every acceptance criterion is ticked and has a row in the ticket's
  [proof table](../../../docs/platform/testing.md#record-a-result), including the applicable
  [shared criteria](../../../docs/platform/acceptance.md#shared-criteria).
  Partial, failed and unverified all count as unmet.
- Both reviews ran and no **blocking** finding is open. One closes only when
  it is fixed and the reviewer confirms, or the reviewer withdraws it. The
  implementer cannot close or exclude one alone.
- Every behavior change since the review went back to the same reviewers.
- Required checks pass.

A draft PR is unfinished work. Keep working until every gate holds. Stop early
only when progress needs something you cannot obtain or decide, then report
the ticket as **not finished** with the exact blocker.

## Commands

These do the fixed steps. Run them from `backend/` and act on what they print
instead of repeating their checks by hand. Options and exit codes are in
[testing.md](../../../docs/platform/testing.md#ticket-workflow-commands).

| When | `uv run python -m scripts.ticket_workflow` |
| --- | --- |
| Starting or resuming | `start <ID> --agent <claude or codex>` |
| After the criteria commit | `draft <ID>` |
| After ticket edits | `criteria <ID>` |
| Before each review round | `preflight <ID>` |
| Finishing | `ready <ID> --reviewed <sha> --mark --wait` |

If a command is wrong or unavailable, say so and do that step by hand.

## Start one ticket

1. Accept one ticket ID or path. Run `start`. It checks main’s roadmap, merged
   PRs and prerequisites, then makes or resumes the ticket’s worktree. Work only
   in the worktree it prints. If it refuses, report the reason and stop.
2. Handoff references alone do not add prerequisites. Use `--trigger-met` only
   after Dylan confirms a deferred trigger. R01D requires its own fresh
   session that built none of the candidate and gathered none of its evidence.
3. Before any code, complete the criteria and Ready check in
   docs/platform/implementation.md. Have a fresh agent on the Spec reviewer's
   model write or check them, never the implementer. Commit the result alone
   as the **criteria commit**. Run `draft` before any code, so
   parallel tickets can see which schema modules it touches. Continue without approval,
   unless the ticket is over the [size limit](../../../docs/platform/implementation.md#size-limit).
   The roadmap lists tickets that started before the criteria commit was required.
4. Keep `progress.md` at the path `start` prints, in under 20 lines. Record
   decisions, criteria done, the current step, failing tests with the fixes
   tried, and the next action. Update it after each group of criteria and before a
   review or a long test run. Read it first after a compaction, a usage limit or a restart.

## Plan and implement

- Read applicable AGENTS.md files, the ticket and shared requirements in
  docs/platform/README.md. Use docs/platform/implementation.md and testing.md
  for conventions and proof. Follow Read, Handoff, Files and Test examples
  to the relevant sections only. For engineering, apply engineering.md
  overrides before mapped issue checklists. Checked items still count.
- `## Acceptance` is the only checklist. Plan a test or inspection for each
  criterion before coding. After the criteria commit only tick, update the
  proof table or add a criterion. Never reword, merge, weaken or remove one,
  except through an approved [amendment](../../../docs/platform/implementation.md#amend-a-criterion).
  Steps, handoffs and shared requirements still apply when no criterion
  repeats them.
- Log these in docs/platform/followups.md and link the ID from the ticket.
  Do not add a `## Gaps` section.
  - Open decision: pick a default and continue. Log it only if it
    [qualifies](../../../docs/platform/followups.md#what-to-log). Stop and ask Dylan if
    it contradicts a criterion. No default may tell a cook something false.
  - Pre-existing bug or gap: fix it if small and in code you are touching.
    Otherwise log it, with an [owner](../../../docs/platform/followups.md#owners-and-sweeps)
    if a cook can see it. It blocks if a criterion depends on it.
  - Unmet criterion: never log it there. It blocks this PR.
- For code that reads free text, follow [reading free text](../../../docs/platform/implementation.md#read-free-text)
  before writing any pattern.
- Follow the numbered steps one behavior at a time. Use codebase-design
  before adding a module, table or shared interface. Use the host’s TDD
  skill for behavior changes, failing test first. Reuse existing patterns.
  Keep sibling work, unrelated refactors and speculative abstractions out.
- Isolate databases, services, fixtures and accounts. Never modify household
  data or production, deploy, or transfer private material externally.
  For local AI read docs/local-ai-handoff.md, inspect D:\idlellm read-only,
  stay on loopback and respect the resource governor.

## Verify and review

1. Run focused checks as you go. Use diagnosing-bugs on a non-obvious
   failure or after one failed fix. After two failed fixes on the same error,
   stop editing and dispatch the diagnosis agent in the table before retrying.
2. Run applicable full suites, builds and signed-in journeys per testing.md.
   Keep summaries, failures and retry results. Never weaken checks. Repeat
   applicable verification after substantive fixes. Reuse evidence for
   unchanged code.
3. Only if the branch adds or changes concurrent writes, merging of saved state,
   recovery or process control, dispatch the attack agent once before the first
   review. Skip it for every other ticket and never repeat it. Give it the
   ticket, the diff and the
   [attack brief](../stockpot-implement/briefs/attack.md), not your reasoning.
   Write each credible scenario as a test. Fix the ones that fail, keep the
   tests that protect a rule and drop the rest.
4. For visual criteria, save screenshots under `frontend/shots/`. Playwright
   empties `test-results/` on every run. List each visual criterion with its
   file, and check that every file exists and shows the required width, text size
   and state. Give reviewers that list.
5. Once implementation and checks pass, fill in `## Verification`, commit and run
   `preflight <ID>`. Never dispatch a reviewer while it fails. Then run the review
   skill with two fresh, parallel reviewers on the same diff.
   - Spec audits every criterion and its evidence. Give it the output of
     `criteria <ID>`, which compares the wording with the criteria commit and
     main and lists missing shared criteria. Each failure is blocking. Spec
     judges what it leaves open: changed text elsewhere in the ticket, whether
     Dylan approved each amendment and whether each exclusion is right. A
     requirement on main that the criteria dropped or weakened is blocking.
     Give it the outcome question from the [Spec brief](../stockpot-implement/briefs/spec.md).
     Anything false it finds is blocking, even if the register logs it.
   - Standards checks repository conventions.
   - Both label each finding **blocking** or **note** and list every blocking
     one, whatever the report length. Unmet ticket requirements, bugs the diff
     adds or worsens and broken documented rules block. Style opinions and
     code smells are notes. Notes are optional. Pre-existing bugs follow the
     logging rule above.
   Post each round, and the attack pass, as a
   [PR comment](../../../docs/platform/testing.md#review-comments). Never write them into the ticket.
6. Fix blocking findings in a batch, reverify and run `preflight` again. If a fix
   adds a new blocking bug, stop patching. Get a root-cause diagnosis from the agent
   in the table and reconsider the design before the next edit. Dispute a finding
   by giving the reviewer evidence. Return every fix commit to the same reviewers. If one is
   unavailable, give a fresh reviewer the diff and prior findings. Repeat both
   full reviews only after substantial changes. Skip review of
   docs-only tracker or typo updates. Format code before review, since `ready`
   counts any later change outside docs/ as unreviewed.
7. If blocking findings survive two rounds, replace the unresolved review with
   a fresh agent from the last row. Give it the diff, failing evidence and
   prior findings. Obtain a root-cause diagnosis before editing, then have
   that agent verify the fix.

## Deliver

- Finish the ticket's `## Verification` as
  [testing.md](../../../docs/platform/testing.md#finish-the-ticket) sets out: tested SHA,
  commands, one proof table, changed contracts, downstream handoffs and register
  IDs. Leave unmet criteria unticked with the reason in their row.
  Commit the ticket and register with the work. Keep the roadmap and graph
  accurate. Only a merged PR unlocks dependents. Tell Dylan if a
  [gap sweep](../../../docs/platform/followups.md#owners-and-sweeps) is due.
- Bring in main with the [refresh-pr](../refresh-pr/SKILL.md) steps. Return
  conflict resolutions that change behavior to the reviewers. Use
  --force-with-lease only for a rewritten ticket branch.
- Push and use the pr skill to update the draft PR. Keep the title `draft` gave
  it, so the merge is recorded on main. While it is a draft, list its unmet
  criteria and open blocking findings first in the body and keep working.
- Once both reviewers clear a commit, push and run `ready` with that commit’s
  SHA, `--mark` and `--wait`. It checks every [gate](#gates) except the
  reviewers’ judgment, waits up to 45 minutes for CI and marks the PR ready. Run
  it in the background if the host wakes you when it ends. Otherwise give it a
  50-minute timeout. Never write your own CI watcher. Fix what it reports. Never mark the PR ready another
  way. Return it to draft and resume work if a gate stops holding. Never merge
  or bypass checks.
- Start the final report with **finished** (ready PR) or **not finished** and
  the blocker. Opening a draft never counts as finished. Include the PR link,
  base and head SHAs, verification, findings fixed or withdrawn, and new
  followups.md IDs.
