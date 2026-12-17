# 05: Structured recipe editing

**What to build:** Repair the affected parts of a structured recipe when inputs or steps change.

**Blocked by:** 03

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 14, 22

- [x] Before deleting a shared ingredient or output, list every affected step. Allow remapping, removal of affected links or cancellation.
- [x] Preserve unrelated branches and prose. Allow saving an incomplete recipe with explicit repair needs while preventing a broken graph from appearing complete.
- [x] Exercise reorder, cancellation, correction, reload and conflicting edits from another client. Never silently attach a link to the wrong occurrence.

Implemented with explicit link repair choices, persisted repair needs and revision conflict detection. The full backend suite, frontend typecheck, lint and build, 385 frontend tests, and 20 browser integration tests passed. Coverage includes conflicting edits, duplicate ingredient reorder, divided portions and remapping ingredients with alternatives.
