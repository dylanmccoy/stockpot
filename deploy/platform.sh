#!/usr/bin/env bash
# Install and run the platform for a household (ticket H03).
#
#   deploy/platform.sh <operator file> <command> [options]
#
# Commands, settings and exit codes are in docs/platform/operations.md. An installation has its own copy of this
# script in each release, and `platform.sh` in its folder leads to the one in use. It never sources lib.sh or
# deploy.env, which belong to the earlier app.

set -euo pipefail
backend="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../backend" && pwd)"
# A relative path would mean another file from here, and the command refuses one.
cd "$backend"
exec python3 -E -s -m platform_deploy "$@"
