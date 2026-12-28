#!/usr/bin/env bash
# Runs part I of N of the platform browser tests: platform-e2e/shard.sh I/N [playwright arguments or files]
#
# Every Nth test goes to the same part. Playwright's own `--shard` cuts the list in file order, so
# the longest files land in one part. Here the copies that `--repeat-each` makes stay together.
set -euo pipefail
cd "$(dirname "$0")/.."

part=${1%/*} count=${1#*/}
shift
if ! ((part >= 1 && part <= count)); then
  echo "Part $part is not between 1 and $count." >&2
  exit 2
fi

run=(npx playwright test --config playwright.platform.config.ts "$@")
mkdir -p node_modules/.cache
all=$(mktemp node_modules/.cache/platform-e2e-XXXXXX)
list=$(mktemp node_modules/.cache/platform-e2e-XXXXXX)
trap 'rm -f "$all" "$list"' EXIT

# Without the copies, or each of them would be one more line.
"${run[@]}" --repeat-each 1 --reporter list --list >"$all"
grep ' › ' "$all" | awk -v part="$part" -v count="$count" 'NR % count == part % count' >"$list" || true

# The total that Playwright reports has to be the number of lines, or a test would be left out.
total=$(sed -n 's/^Total: \([0-9]*\) tests\{0,1\} in .*/\1/p' "$all")
found=$(grep -c ' › ' "$all" || true)
if [[ $total != "$found" ]]; then
  echo "Playwright lists ${total:-no} tests, but $found were read." >&2
  exit 1
fi
if [[ ! -s $list ]]; then
  echo "Part $part of $count has no tests."
  exit 0
fi
echo "Part $part of $count: $(wc -l <"$list") of $total tests."
"${run[@]}" --test-list "$list"
