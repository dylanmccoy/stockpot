**Recheck.** You already reviewed this branch. Review only what changed since.

1. For each open finding, read the current code and either close it or keep it
   in `blocking` under the same ID. Weigh any evidence that disputes it.
2. Review the fix diff for new problems. Follow changed functions, contracts
   and types into their callers and tests, even where those files are unchanged.
3. Say if a fix makes earlier criterion evidence stale.

Unchanged code you already accepted stays accepted unless the fix affects it.
