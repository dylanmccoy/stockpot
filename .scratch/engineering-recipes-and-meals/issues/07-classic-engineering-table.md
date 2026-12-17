# 07: Classic engineering table

**What to build:** Render a saved structured recipe as a full, read-only table in the normal recipe experience.

**Blocked by:** 03

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 3, 4, 5, 8, 12

- [x] Show a fixed-width sticky ingredient and amount column, ordered logical stages, merged actions, shaded waiting cells and distinct explicit rests. Never imply an unrelated ingredient joins a merge.
- [x] Display compact action labels, available time, temperature and equipment. Distinguish preparation, combining, heating, resting and finishing with subtle tints and readable text cues.
- [x] Verify real pancake data, parallel branches and a long row in a browser. No checkpoint, cook record or conversion is required to read. Keep plain recipes readable.

## Comments

- Branch: `feat/engineering-recipes-and-meals-07`
- Worktree: `C:\Users\dylan\.codex\worktrees\engineering-recipes-and-meals-07\recipe`
- Verified frontend typecheck, lint, build, 393 unit tests, 24 browser integration tests and full backend pytest on the rebased tree.
- Independent Standards and Spec reviews addressed ancestry caching, accessible column groups, portion formatting and balances, parallel divided ingredients, row grouping and action labels. Ingredient tracing and paired reserve navigation are tracked in ticket 09.
- Rebased onto `112d124` and verified that substitutions, omitted steps and scaled portions appear in the engineering view.
