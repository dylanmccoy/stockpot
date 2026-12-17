# 09: Ingredient tracing and linked references

**What to build:** Follow ingredients through downstream actions and navigate between a reserved portion and its later uses.

**Blocked by:** 04, 07

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 6, 7, 9

- [x] Highlight every affected branch on selection. Show distinct paired textual references for separate reserves and highlight all matching endpoints on activation.
- [x] Support keyboard, touch and pointer navigation, bringing off-screen details into view. Allow clearing the selection and reading full prose without changing recipe data.
- [x] Test carbonara and a second independent reserve in one diagram. Confirm scaling preserves the pair and tapping an unrelated action clears stale emphasis.

## Comments

Branch `feat/engineering-recipes-and-meals-09`

Worktree `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-09/recipe`

Implemented trace selection, paired reserve references, keyboard and touch navigation, focus restoration, and selection preservation across formats. Standards and Spec review findings were addressed. Verified frontend typecheck, lint, build, 409 unit tests and 28 browser integration tests. The backend suite passed before rebasing. Two deployment tests failed during the combined run while another worktree used the same ports; both passed on isolated rerun.
