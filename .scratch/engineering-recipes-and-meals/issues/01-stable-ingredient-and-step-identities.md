# 01: Stable ingredient and step identities

**What to build:** Edit a saved recipe without losing the identity of ingredients or instructions. Establish this behavior before attaching relationships to them.

**Blocked by:** None (can start immediately)

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 14, 22

- [x] Open a populated pre-feature database and edit a title-only recipe, a prose recipe and a recipe with duplicate ingredient names. Each remains readable through legacy clients.
- [x] Move two identical occurrences, edit one and save twice. Retained rows and steps keep their own identities across reloads, even when storage replaces rows. New occurrences get distinct identities.
- [x] Exercise create, reorder, insert and removal through authenticated requests and a real editor round trip. Failed saves leave the prior revision intact.


## Comments

Implemented on branch feat/engineering-recipes-and-meals-01 in worktree /mnt/c/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-01/recipe. Added durable step identity rows and identity-aware full replacements; ingredient IDs now survive editor edits, reorder and insertion. Verified the pre-feature database upgrade path, authenticated API rollback, and real editor reload/save behavior.


Final follow-up after review on 156240c: corrected the frontend API mirror for explicit edit serialization, including persisted IDs and raw_text on retained untouched pasted rows. Added duplicate ingredient and step coverage where an ID-less legacy element precedes a reserved explicit ID, and moved the legacy-read no-backfill assertion into the transaction tests. Ingredient sequence high-water initialization/flush now happens once per request rather than once per pasted ingredient. Checks: focused backend tests passed; frontend typecheck, lint, all 363 unit tests, build, and changed-file Prettier passed; real backend/editor integration passed 12/12. Full backend suite: 909 passed, four unchanged deploy tests failed; all four also fail on unmodified baseline 720c4cd.