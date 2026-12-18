# 38: Complete release acceptance

**What to build:** Verify the complete signed-in experience on a populated household deployment and resolve integration gaps before release.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 1–51

- [x] Run all eight acceptance scenarios from the parent spec through the appropriate existing browser, HTTP and controlled-provider boundaries. Include legacy clients, household privacy, accessibility, print, mobile and disabled AI.
- [x] Exercise cross-feature combinations including substitutions and custom scaling across nested meals, prepared stock shared by dishes, independent serving changes, unique references, view changes during guidance, and retry-safe partial completion. Confirm saved meals survive restart.
- [x] Upgrade a populated prior database and exercise backup and restore without losing earlier recipes, inventory, grocery lists or history. Verify the production build excludes prototype fixtures and controls. Record outcomes and resolve regressions before declaring release readiness.


## Comments

Branch `codex/engineering-recipes-and-meals-38` in the isolated ticket worktree. Added release acceptance checks for a populated legacy database and nested meal planning, and fixed linked-method printing for recipes and meals. See [release acceptance evidence](../release-acceptance.md) for scenario coverage and verification boundaries.
