# 37: Concurrent completion and duplicate-deduction protection

**What to build:** Recover safely when two devices record the same dinner or a response is lost.

**Blocked by:** 36

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 46, 48, 49, 50, 51

- [ ] Return the recorded outcome for an identical retry. Surface a recoverable conflict and refreshed state for stale incompatible edits, including a partial completion racing a full one.
- [ ] Keep exactly one effect per recorded component across retries. Serialize overlapping stock changes and preserve valid audit amounts even for independent meals using the same last stock.
- [ ] Exercise two independent connections against file-backed storage, a lost response and a forced rollback. Verify visible history and inventory after each race and demonstrate recovery through the UI.
