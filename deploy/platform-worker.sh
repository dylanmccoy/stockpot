#!/usr/bin/env bash
# Supervise the platform worker of an ISOLATED installation (ticket R01A).
#
#   deploy/platform-worker.sh start|run|status|stop --root <absolute directory>
#
# STOCKPOT_PLATFORM_DB (inside that directory) and STOCKPOT_PLATFORM_INFERENCE_URL
# (loopback) come from the environment. Commands, exit codes and files are in
# docs/platform/install.md. It never reads the settings of the household and
# registers nothing to start at boot.

set -euo pipefail
backend="$(cd "$(dirname "${BASH_SOURCE[0]}")/../backend" && pwd)"
python="$backend/.venv/bin/python"
if [ ! -x "$python" ]; then
  echo "platform-worker: run 'uv sync' in $backend first" >&2
  exit 2
fi
cd "$backend"
exec "$python" -m platform_app.worker_supervisor "$@"
