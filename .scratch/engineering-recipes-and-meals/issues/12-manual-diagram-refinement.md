# 12: Manual diagram refinement

**What to build:** Refine an automatically arranged diagram and reopen it with those choices intact.

**Blocked by:** 07

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Story 21

- [x] Reorder compatible ingredient rows, reposition independent branches and adjust widths. Allow restoring automatic layout.
- [x] Constrain invalid moves and avoid merges over unrelated inputs. Reapply valid refinements after edits while falling back safely for deleted elements.
- [x] Check that layout edits survive reload and preserve the method, links, ingredient totals and logical prerequisites in traditional view.

## Comments

- Branch `feat/engineering-recipes-and-meals-12`
- Worktree `C:\Users\dylan\.codex\worktrees\engineering-recipes-and-meals-12\recipe`
- Layout refinements persist in the current browser for each recipe. The recipe method and links remain unchanged.
