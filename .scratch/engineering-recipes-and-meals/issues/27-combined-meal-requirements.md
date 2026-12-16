# 27: Combined meal requirements

**What to build:** Check the entire dinner against stock and create one grocery list for the shortfall.

**Blocked by:** 24

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 32, 35, 37

- [x] Aggregate included dishes by normalized food and compatible unit bucket before netting. Retain dish provenance, the author’s unit in recipe presentation, and canonical units in stock math.
- [x] Respect opaque tokens, uncertain positive stock, to-taste quantities and inventory display preferences. Recalculate after scaling and omissions without changing stock.
- [x] Verify the approved dinner with four steaks, six potato portions and no asparagus needs 1,350 g potatoes and 130 g butter. With 100 g compatible butter, generate a single 30 g shortfall.

## Comments

- Branch `feat/engineering-recipes-and-meals-27`
- Worktree `/mnt/c/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-27/recipe`
- Verified the four-dish dinner through the API and browser, including one 30 g butter shortfall and unchanged stock.
- Backend suite passed (927 collected), frontend suite passed (375), and all 14 browser integration tests passed. Frontend typecheck, lint and production build passed.
- Independent Standards and Spec reviews found issues with unit handling, display and omitted dishes. The fixes were verified with regression tests. No review findings remain open.
- Kept the grocery construction and included-dish validators local. Extracting shared helpers would broaden the change without affecting the reviewed behavior.
