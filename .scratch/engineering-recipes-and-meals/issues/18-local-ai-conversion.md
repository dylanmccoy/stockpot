# 18: Local AI conversion

**What to build:** Use a configured local provider to draft structure for a saved recipe or pasted text.

**Blocked by:** 16

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 23, 25, 26, 27

- [ ] Allow selecting and testing a local provider, then explicitly requesting a draft with the destination and source visible. Route the result through shared review.
- [ ] Keep manual entry available when the service is absent, times out or returns incomplete data. Retain corrections on retry and never fall back silently to hosted conversion.
- [ ] Exercise success, timeout and malformed output with a controlled local response. Verify no external requests and no automatic recipe writes.
