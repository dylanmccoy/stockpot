#!/usr/bin/env bash
# One read-only Codex turn. Prompt on stdin, JSONL events on stdout.
# Usage: codex-dispatch.sh <model> <worktree> [thread-id]
# With a thread ID the same agent continues. SCHEMA=<file> asks for structured output.
set -euo pipefail

usage="usage: codex-dispatch.sh <model> <worktree> [thread-id]"
model="${1:?$usage}"
dir="${2:?$usage}"
thread="${3:-}"
[[ -d "$dir" ]] || { echo "not a directory: $dir" >&2; exit 2; }
command -v codex >/dev/null || { echo "codex CLI not found on PATH" >&2; exit 3; }

args=(--json -m "$model" -c 'model_reasoning_effort="high"' -c 'sandbox_mode="read-only"')
[[ -n "${SCHEMA:-}" ]] && args+=(--output-schema "$SCHEMA")

cd "$dir"
# `resume` has no --no-subagents flag. The thread keeps its first choice.
if [[ -n "$thread" ]]; then
  exec codex exec resume "${args[@]}" "$thread" -
fi
exec codex exec --no-subagents "${args[@]}" -
