# 36: Partial completion and leftovers

**What to build:** Record only finished components, retain surplus and resume or abandon remaining work.

**Blocked by:** 35

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 38, 39, 48, 49, 50, 51

- [x] Select completed components and review actual inputs, output, quantity used now and optional stock changes. Persist what was recorded so later completion cannot charge the raw inputs twice.
- [x] Make 1 kg of dough, use 400 g now and offer 600 g for stock. Distinguish consuming stored output later from using a fresh portion already accounted for.
- [x] Verify pause, partial recording, reload, finish and abandon. Retry the same partial operation and simulate a failed credit. History, yields and deductions remain atomic and correct.

## Comments

Branch `codex/engineering-recipes-and-meals-36` in `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-36/recipe`. Added transactional partial recording, retained-yield accounting, review and history UI, and regression coverage for retries, legacy sessions, rollback and browser reload.
