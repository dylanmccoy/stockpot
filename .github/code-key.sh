#!/usr/bin/env bash
# Prints one key for all the code of the current commit. Two commits with the same key differ only in
# docs, which `ci.yml` does not test. Keep the patterns equal to `paths` there.
set -euo pipefail

git ls-tree -r --full-tree HEAD |
  awk -F '\t' '$2 ~ /^backend\/tests\/fixtures\// || !($2 ~ /^docs\// || $2 ~ /\.md$/)' |
  sha256sum | cut -d ' ' -f 1
