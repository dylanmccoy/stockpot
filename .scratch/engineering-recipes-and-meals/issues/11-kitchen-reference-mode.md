# 11: Kitchen reference mode

**What to build:** Open the complete recipe in a distraction-free kitchen display that requires no interaction while cooking.

**Blocked by:** 08

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 3, 11, 12

- [x] Provide fullscreen with a clear exit and a usable fallback, adjustable density and text size, light and dark appearance, and a monochrome option with readable contrast.
- [x] Offer screen wake lock on request. Handle denial, unsupported devices, visibility changes and release on exit. Keep the recipe readable throughout.
- [x] Verify both formats with keyboard and touch, including leaving fullscreen. Reading and changing display settings never create cooking history or deduct inventory.


## Comments

Branch `feat/engineering-recipes-and-meals-11` in `C:\Users\dylan\.codex\worktrees\engineering-recipes-and-meals-11\recipe`. Kitchen reference supports both formats, fullscreen fallback and screen wake lock. Standards and Spec reviews addressed focus isolation, table density and monochrome cues, and scaled quantities.
