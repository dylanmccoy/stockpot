# 37: Concurrent completion and duplicate-deduction protection

**What to build:** Recover safely when two devices record the same dinner or a response is lost.

**Blocked by:** 36

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 46, 48, 49, 50, 51

- [x] Return the recorded outcome for an identical retry. Surface a recoverable conflict and refreshed state for stale incompatible edits, including a partial completion racing a full one.
- [x] Keep exactly one effect per recorded component across retries. Serialize overlapping stock changes and preserve valid audit amounts even for independent meals using the same last stock.
- [x] Exercise two independent connections against file-backed storage, a lost response and a forced rollback. Verify visible history and inventory after each race and demonstrate recovery through the UI.

## Comments

- Implemented in `codex/engineering-recipes-and-meals-37`.
- Worktree: `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-37/recipe`.
- Verified concurrent recording, lost-response recovery and rollback with file-backed tests and browser coverage.
