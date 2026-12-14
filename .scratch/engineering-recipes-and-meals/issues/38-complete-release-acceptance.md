# 38: Complete release acceptance

**What to build:** Verify the complete signed-in experience on a populated household deployment and resolve integration gaps before release.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 1–51

- [ ] Run all eight acceptance scenarios from the parent spec through the appropriate existing browser, HTTP and controlled-provider boundaries. Include legacy clients, household privacy, accessibility, print, mobile and disabled AI.
- [ ] Exercise cross-feature combinations including substitutions and custom scaling across nested meals, prepared stock shared by dishes, independent serving changes, unique references, view changes during guidance, and retry-safe partial completion. Confirm saved meals survive restart.
- [ ] Upgrade a populated prior database and exercise backup and restore without losing earlier recipes, inventory, grocery lists or history. Verify the production build excludes prototype fixtures and controls. Record outcomes and resolve regressions before declaring release readiness.
