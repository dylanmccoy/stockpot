# 33: Adaptive scheduling and equipment warnings

**What to build:** Adapt unfinished work when cooking runs late and identify equipment conflicts.

**Blocked by:** 32

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 44, 45

- [ ] Recalculate upcoming work on progress changes, preserving actual starts, completed steps and running deadlines. Show the original target, revised finish and delay.
- [ ] Warn about concurrent exclusive tools and incompatible oven temperatures, naming affected tasks. Missing optional equipment data never blocks use.
- [ ] Delay a critical step and separately delay a task with spare time. Verify the timeline changes only as necessary and never silently shortens a duration. Exercise conflicting and compatible oven use.
