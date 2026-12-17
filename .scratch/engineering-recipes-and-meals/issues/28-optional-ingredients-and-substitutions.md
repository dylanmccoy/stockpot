# 28: Optional ingredients and substitutions

**What to build:** Choose whether to include an optional ingredient or use an alternative for the current cook.

**Blocked by:** 02

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 36, 49

- [x] Author optional inputs and alternatives with their own amounts and units. Change the working selection without changing the saved defaults unless explicitly requested.
- [x] Use the selected input in instructions, requirements, stock checks, grocery lines and the existing Mark as cooked action. Preserve choices across view changes.
- [x] Test butter versus oil and omitted garnish from selection through deduction. Reopen the source recipe and verify temporary choices did not alter it.

## Comments

- Branch: `feat/engineering-recipes-and-meals-28`
- Worktree: `/mnt/c/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-28/recipe`
- Implemented working ingredient selections, explicit default saving, and shared resolution for recipe, meal, grocery and cooking flows.
