# 31: Persistent self-paced cooking

**What to build:** Start a self-paced session with optional checks and timers, pause it and resume on another device.

**Blocked by:** 03

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 40, 41, 46, 47, 48

- [ ] Capture resolved inputs, instructions, quantities, timing, equipment and source revisions at start. Save progress and absolute timer deadlines server-side. Later source edits do not change the active cook.
- [ ] Refresh, resume, pause, explicitly pause a timer or abandon. Running timers continue while guidance is paused and show elapsed deadlines on return. Request wake lock during active cooking where supported.
- [ ] Verify two signed-in clients and controlled time. Reject conflicting stale edits recoverably. Abandonment alone never deducts stock or creates a completion. Plain reference remains available outside a session.
