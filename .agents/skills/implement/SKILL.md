---
name: implement
description: Implement one Stockpot platform ticket from docs/platform/tickets, verify it, review it and open a ready PR.
---

Use the current host’s column throughout. Follow this project workflow once,
even if a personal implement skill also loaded. Respect explicit user overrides.

| Task | Claude Code | Codex |
| --- | --- | --- |
| Behavior change | /mattpocock-skills:tdd | $tdd |
| Independent review | /mattpocock-skills:code-review | $code-review |
| Spec reviewer | opus high | gpt-6.2-sol high |
| Standards reviewer | sonnet high | gpt-6.2-sol high |
| Second failed fix on one error | opus high | gpt-6.2-sol high |
| Serious findings after two review rounds | fresh opus high | fresh gpt-6.3-astra high |

Use the named review skill, never the built-in review command. For other skills
below use the host’s native invocation. Report unavailable roles or tools.
Never count an unperformed review as passed.

## Start one ticket

1. Accept one ticket ID or path. Fetch origin. Fast-forward local main only
   when clean and safe. Preserve unrelated work and report any obstruction.
2. Check the ticket and docs/platform/tickets/README.md on origin/main.
   If the split roadmap or its implementation and testing guides are absent,
   report the planning dependency before coding. Do not substitute an older
   parent ticket.
   Stop on an index, missing ticket, already merged row, unmet deferred
   trigger or unmerged direct prerequisite from either source. Use Git and
   merged PR evidence to resolve stale labels. Handoff references alone
   do not add prerequisites. R01D requires its own independent Sol High
   session, even on Claude. Leave that gate pending if unavailable.
3. Create and attach a dedicated worktree and branch from origin/main.
   Verify `git merge-base --is-ancestor origin/main HEAD` before editing.
   Reuse the assigned worktree on resume. Work only there.

## Plan and implement

- Read applicable AGENTS.md files, the ticket and shared requirements in
  docs/platform/README.md. Use docs/platform/implementation.md and testing.md
  for conventions and proof. Follow Read, Handoff, Files and Test examples
  to the relevant sections only. For engineering, apply engineering.md
  overrides before mapped issue checklists. Checked items still count.
- Before coding, freeze a numbered `## Checklist` in the ticket. Map every
  applicable rule, acceptance item, handoff and worked example to an expected
  result and planned test or inspection. Reference existing items by ID.
  Afterward only tick and attach evidence. Record omissions under `## Gaps`
  and address applicable requirements without rewriting the checklist.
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
3. Once implementation and checks pass, run the review skill with two fresh,
   parallel reviewers on the same diff. Spec also audits checklist completeness.
   Standards checks repository conventions. Batch supported fixes, explain
   exclusions, reverify and return incremental changes to the same reviewers.
   Repeat both full reviews only after substantial changes. Skip review of
   tracker, typo or formatting-only updates.
4. If serious issues survive two rounds, replace the unresolved review with
   a fresh agent from the last row. Give it the diff, failing evidence and
   prior findings. Obtain a root-cause diagnosis before editing, then have
   that agent verify the fix.

## Deliver

- Record tested SHA, commands, results and evidence per acceptance and
  checklist item. Leave unmet items unchecked with reasons. Include changed
  contracts, gaps, limitations and downstream handoffs. Commit the ticket
  with the work. Keep the roadmap and graph accurate. Only a merged PR
  unlocks dependents.
- Fetch origin again. Incorporate base changes, use resolving-merge-conflicts
  if needed and reverify affected behavior. Use --force-with-lease only for
  a rewritten ticket branch. Push and use the pr skill to open a ready PR
  when required checks and reviews pass. Never merge or bypass checks.
- Return PR link or blocker, base and head SHAs, verification, fixed and
  excluded findings, and outstanding gaps.
