---
name: stockpot-implement
description: Implement one Stockpot platform ticket from docs/platform/tickets, verify it, review it and finish with a ready PR that passes every gate.
disable-model-invocation: true
---

Read the sibling `implement` skill (`../implement/SKILL.md`, i.e.
`.agents/skills/implement/SKILL.md` from the repository root) and follow it
once for the ticket given with this invocation. In Claude Code or Codex, use
that host's column and skip the rest of this file.

## In Pi

You are the implementer. Stronger read-only agents write the criteria, review
and diagnose through `scripts/review.py` (paths relative to this skill). This
section replaces the host column and steps 3–7 of "Verify and review". Every
gate still applies.

| Role | Runs as | How |
| --- | --- | --- |
| Code, tests, browser runs, fixes | You | |
| Criteria, Ready check, Guided plan | Opus high | `ask criteria` |
| Attack before the first round | Sonnet high | `ask attack` |
| Final check of visual criteria | Sonnet high | `ask visual` |
| Diagnosis after two failed fixes | Opus high | `ask diagnosis` |
| Spec and Standards review | Opus high, Sonnet high | `round` |

When Claude reports a usage limit, repeat the command with `--codex <role>` to
run that role on Sol high. Record the substitution in the PR.

When a step names a skill, read its `SKILL.md`. The exception is `code-review`:
`round` replaces it, because that skill starts two more reviewers.

### Start

Dylan runs `scripts/start-ticket.sh <ID>`, which checks the local model, runs
`start` and opens Pi in the worktree. If `git rev-parse --show-toplevel` is not the
ticket's worktree, give Dylan that command and stop.

In `progress.md` also record the criteria commit, the current acceptance group
and the last test result.

### Build one acceptance group at a time

1. Write the failing test, make it pass, run the focused checks, commit.
2. For a UI change, open your own phone and desktop screenshots and fix what
   looks wrong. Do this once per group, since each image takes 15–40 seconds.
3. When the same test still fails after two fixes, stop editing and run
   `ask diagnosis` with the failure output and both diffs.

A group is done when each of its criteria has a passing test or a named
inspection. Visual criteria stay unticked until `ask visual` passes them.
Save its screenshots under `frontend/shots/`, which Playwright does not empty.

### Packet

Write `packet.md` beside `progress.md` before each call. The script adds the
commits, diff command and changed files.

- Ticket path and criteria commit SHA
- Audit row from the launch message, for `ask criteria`
- Output of `uv run python -m scripts.platform_tickets --evidence <ID>`
- Output of `uv run python -m scripts.ticket_workflow preflight <ID>`. Never start a
  round while it fails
- Output of `uv run python -m scripts.ticket_workflow criteria <ID>`
- Test commands with results and the commit they ran on, including failures
- Rule files that apply to the changed paths
- Known gaps, and evidence for any finding you dispute
- Each visual criterion with its screenshot path from the repository root, for
  `ask visual`. It refuses to start while a file is missing

### Review

Only if the branch adds or changes concurrent writes, merging of saved state,
recovery or process control, run `ask attack` once before round 1. Write each
credible scenario as a test, and fix the ones that fail.

Commit everything, then run this with a 50-minute timeout:

```sh
scripts/review.py round --worktree <worktree> --packet <packet>
```

Round 1 reviews the whole branch. Round 2 resumes the same reviewers with only
the changes since, and the script widens that when a small diff would mislead.

| Exit | Do this |
| --- | --- |
| 0 | Both reviews are clean at this commit. Continue to Deliver |
| 1 | Fix every blocking finding in one batch, reverify, commit, run `round` again. If a fix caused a new one, run `ask diagnosis` before editing |
| 2 | A review is pending. Resolve the reported cause and run it again |
| 10 | Stop and wait for Dylan |

Run `round` again after any later behavior change, including a conflict
resolution. Only a reviewer closes a finding. `ready` reads the rounds itself, so
omit `--reviewed`.

### Wait for Dylan

After two rounds with blocking findings, stop editing. Keep the PR a draft and
report **not finished**. For each open finding give:

- the reviewer's claim and failure scenario
- what you changed for it, and why it did not settle the finding
- your view, and the choices you see with the one you recommend

Then end your turn. After Dylan replies, follow the direction, commit, and run
`round --human-ok` for one more round. That flag needs a reply from Dylan in
this session. A changed criterion still needs an approved
[amendment](../../../docs/platform/implementation.md#amend-a-criterion).
