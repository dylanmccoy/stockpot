# 35: Complete meals and record cooking history

**What to build:** Use Mark as cooked for an entire meal, with reviewable consumption and optional deduction.

**Blocked by:** 27, 30, 31

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 47, 49, 50, 51

- [x] Record a meal from its resolved snapshot with attributable dish history. Show stock discrepancies, recheck current stock inside the transaction and allow recording without deduction.
- [x] Deduct compatible stock in the existing deterministic order, clamp at zero and retain requested, actual, before and after values in canonical units. Keep prepared and raw requirements distinct.
- [x] Use a stable completion identity and revision check from the first write. Verify duplicate submission, rollback, insufficient stock, no deduction and source edits after start through authenticated requests.

## Comments

Branch `feat/engineering-recipes-and-meals-35` in `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-35/recipe`. Completion records use the frozen session, transactional stock checks and a stable request identity.
