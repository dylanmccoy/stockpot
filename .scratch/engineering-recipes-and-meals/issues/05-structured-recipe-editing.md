# 05: Structured recipe editing

**What to build:** Repair the affected parts of a structured recipe when inputs or steps change.

**Blocked by:** 03

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 14, 22

- [x] Before deleting a shared ingredient or output, list every affected step. Allow remapping, removal of affected links or cancellation.
- [x] Preserve unrelated branches and prose. Allow saving an incomplete recipe with explicit repair needs while preventing a broken graph from appearing complete.
- [x] Exercise reorder, cancellation, correction, reload and conflicting edits from another client. Never silently attach a link to the wrong occurrence.

Implemented with explicit link repair choices, persisted repair needs and revision conflict detection. Frontend typecheck, lint, build and 380 unit tests passed. The backend suite passed except for the unrelated deployment keeper test, which also failed on the base revision. Added browser coverage for conflicting edits and reordered duplicate ingredients.
