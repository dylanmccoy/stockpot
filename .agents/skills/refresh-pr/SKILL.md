---
name: refresh-pr
description: Bring origin/main into a PR branch, resolve every conflict and re-verify. Use when a PR is behind main or conflicts with it.
---

1. Start clean, on the PR branch. Run `git fetch origin`, then
   `git merge --ff-only @{u}`. Another session may have merged main already.
2. Run `git merge origin/main`.
3. List conflicts with `git diff --name-only --diff-filter=U`. Read the whole
   list. Never pipe it or the merge output through `head` or `tail`.
4. Resolve each file with the resolving-merge-conflicts skill. Keep the intent of
   both sides. Ask Dylan if the two contradict.
   Never resolve `frontend/src/platform/apiSchema.d.ts` by hand. Step 5 writes it.
5. After every merge, also one without conflicts, run `npm run api:types` in
   `frontend/` and add the file. Run `npm ci` first if `package-lock.json` changed.
6. Before committing, check that step 3 lists nothing and that
   `git diff --check HEAD | grep "conflict marker"` finds nothing.
7. Look for breaks Git cannot see. For each name, signature, constant or version
   main changed, search the branch's code, tests and fixtures for the old one.
8. Run the type check, lint and tests for files that conflicted or that both sides
   changed. CI runs the full suites.
9. Commit, then push. Open or update the PR only now.
10. Report the conflicts and how each was resolved, the test results and the CI
   state. Say which resolutions changed behavior, since those need another review.
