# 15: Visual drag-and-drop authoring

**What to build:** Connect ingredients and earlier results to actions directly from the engineering diagram.

**Blocked by:** 05, 07

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 16, 22

- [x] Show valid targets and preview the affected links. Drop to add or move a connection and support cancellation without losing unrelated edits.
- [x] Apply the same validation and repair rules as selectors. Keep an equivalent keyboard-accessible selector workflow for every drag operation.
- [x] Save and reopen a diagram edited by dragging. Verify the traditional method agrees and cyclic drops leave the valid recipe intact.

## Comments

Branch `codex/engineering-recipes-and-meals-15`. Worktree `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-15/recipe`.

The editable engineering table supports input moves, cancellation, keyboard menus and instruction repair. Verified with frontend, backend and browser tests.
