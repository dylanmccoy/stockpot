# 29: Engineering inventory overlay

**What to build:** Check on-hand amounts beside engineering ingredients without cluttering the default reference.

**Blocked by:** 07

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Story 37

- [x] Provide an opt-in overlay showing sufficient, short, missing and uncertain availability in text. Keep unmeasured inputs distinct from measured shortages.
- [x] Reuse availability results for effective quantities. Explain combined demand for repeated ingredients without allocating the full stock independently to each row.
- [x] Exercise scaling, incompatible units, zero stock, monochrome and turning the overlay off. Verify reading availability causes no stock or history writes.

## Comments

Branch: `feat/engineering-recipes-and-meals-29`

Worktree: `C:\Users\dylan\.codex\worktrees\engineering-recipes-and-meals-29\recipe`

The opt-in overlay uses the existing availability report for effective quantities. Repeated ingredients show combined demand and shared compatible stock. Unmeasured inputs remain distinct from shortages.
