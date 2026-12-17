# 04: Divided ingredients and reserved portions

**What to build:** Split a measured ingredient or intermediate output between uses while keeping its total authoritative.

**Blocked by:** 03

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 7, 18

- [x] Allocate 70 g and the remainder of 100 g butter to different steps. Show 30 g remaining and count 100 g once in requirements.
- [x] Accept compatible measured amounts and proportions. Flag excess, unassigned quantity, conflicting remainders and incompatible unit buckets before marking structure complete. Preserve to-taste inputs.
- [x] Test a 150 ml cooking-water reserve followed by reuse. Saving and reopening retains the relationship without creating extra grocery demand.

## Comments

- Branch `feat/engineering-recipes-and-meals-04` in `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-04/recipe`.
- Implemented measured portions, proportions, remainders and to-taste allocations for ingredients and named results. Recipe balances flag inconsistent allocations while preserving draft edits. Requirements and groceries use the original ingredient totals.
- Independent specification and standards reviews completed. Addressed remainder ordering, unit conversion, shared balance calculation, response types and stale allocation validation.
