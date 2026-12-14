# 24: Named and one-off meals

**What to build:** Assemble a dinner from existing household recipes, cook from its traditional reference or save it for reuse.

**Blocked by:** None (can start immediately)

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 30, 31, 32, 33

- [x] Add, replace, reorder and omit dishes. Require one included dish. Support plain recipes immediately, with independent portions and proportional whole-meal scaling.
- [x] Persist named meals with default choices across devices. Keep one-off changes separate until explicit save or save-as. Flag missing or incompatible recipes before reuse.
- [x] Verify four steaks with six portions of potatoes, omitting asparagus for one run. Reopen the saved original from another device. Keep meals private to the household and document the single-event scope.

## Comments

Implemented and verified on branch feat/engineering-recipes-and-meals-24 in worktree /mnt/c/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-24/recipe. Final follow-up review findings were addressed. Verification includes 911 backend tests passing (4 unchanged deploy tests also fail on the isolated base), 9 focused meal tests passing, 372 frontend unit tests, typecheck, lint, production build, changed-file Prettier, and 12/12 real browser integrations.
