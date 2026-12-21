#!/usr/bin/env bash
# One read-only Claude Code turn. Prompt on stdin, result JSON on stdout.
# Usage: claude-dispatch.sh <model> <worktree> [session-id]
# With a session ID the same agent continues. SCHEMA=<file> asks for structured output.
set -euo pipefail

usage="usage: claude-dispatch.sh <model> <worktree> [session-id]"
model="${1:?$usage}"
dir="${2:?$usage}"
session="${3:-}"
[[ -d "$dir" ]] || { echo "not a directory: $dir" >&2; exit 2; }
command -v claude >/dev/null || { echo "claude CLI not found on PATH" >&2; exit 3; }

args=(-p --model "$model" --effort high --permission-mode plan --output-format json
  --strict-mcp-config --disallowedTools "Agent,Skill,Edit,Write,NotebookEdit")
[[ -n "${SCHEMA:-}" ]] && args+=(--json-schema "$(<"$SCHEMA")")
[[ -n "$session" ]] && args+=(--resume "$session")

cd "$dir"
exec claude "${args[@]}"
