#!/usr/bin/env bash
# Check the local model, open the ticket's worktree and start Pi in it.
# Usage: start-ticket.sh <ticket-ID> [--anyway] [--dry-run]
# --anyway starts a ticket the audit keeps for a stronger implementer.
set -euo pipefail

ticket="${1:?usage: start-ticket.sh <ticket-ID> [--anyway] [--dry-run]}"
shift
anyway='' dry=''
for flag in "$@"; do
  case "$flag" in
    --anyway) anyway=1 ;;
    --dry-run) dry=1 ;;
    *) echo "unknown option: $flag" >&2; exit 2 ;;
  esac
done
[[ "$ticket" =~ ^[A-Z][A-Za-z0-9]+$ ]] || { echo "not a ticket ID: $ticket" >&2; exit 2; }

skill="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
common="$(git -C "$skill" rev-parse --path-format=absolute --git-common-dir)"
root="$(dirname "$common")"

audit="$root/docs/platform/implementation-audit.md"
row="$( { grep -F "| [$ticket](" "$audit" 2>/dev/null || true; } | head -1)"
lead="$(cut -d'|' -f3 <<<"$row" | xargs)"
case "$lead" in
  Expert | Independent)
    echo "$ticket is $lead in the audit. Start it with Claude or Codex, or pass --anyway." >&2
    [[ -n "$anyway" ]] || exit 1 ;;
  "") echo "No audit row for $ticket. Check its difficulty yourself." >&2 ;;
esac

status="$(curl -s -m 5 http://127.0.0.1:8080/control/status || true)"
[[ -n "$status" ]] || { echo "idlellm is not answering on port 8080." >&2; exit 1; }
mode="$(jq -r .override <<<"$status")"
context="$(jq -r .coding_context <<<"$status")"
if [[ "$mode" != coding || ! "$context" =~ ^(128|256|512)k ]]; then
  echo "idlellm is in $mode mode with $context context. Select Coding at 128K or more." >&2
  exit 1
fi

name="stockpot-${ticket,,}"
worktree="$root/.claude/worktrees/$name"
if [[ -n "$dry" ]]; then
  echo "would start $ticket (${lead:-no audit row}) in $worktree on pi/$name"
  exit 0
fi
# Checks prerequisites, then creates or resumes the worktree.
cd "$skill/../../../backend"
started="$(python3 -m scripts.ticket_workflow start "$ticket" --agent pi)" || { echo "$started" >&2; exit 1; }
echo "$started"
cd "$(sed -n 's/^Worktree · //p' <<<"$started")"
# The audit may not be committed yet, so pass its row along.
exec pi --model idlellm/muse-glimmer-1.5 --name "$ticket" --skill "$skill" \
  "/skill:stockpot-implement $ticket${row:+ Audit row: $row}"
