# 18: Local AI conversion

**What to build:** Use a configured local provider to draft structure for a saved recipe or pasted text.

**Blocked by:** 16

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 23, 25, 26, 27

- [x] Allow selecting and testing a local provider, then explicitly requesting a draft with the destination and source visible. Route the result through shared review.
- [x] Keep manual entry available when the service is absent, times out or returns incomplete data. Retain corrections on retry and never fall back silently to hosted conversion.
- [x] Exercise success, timeout and malformed output with a controlled local response. Verify no external requests and no automatic recipe writes.

## Comments

Branch: `feat/engineering-recipes-and-meals-18`

Worktree: `C:\Users\dylan\.codex\worktrees\engineering-recipes-and-meals-18\recipe`
