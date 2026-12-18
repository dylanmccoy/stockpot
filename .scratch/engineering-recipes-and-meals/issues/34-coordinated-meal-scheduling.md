# 34: Coordinated meal scheduling

**What to build:** Guide a complete dinner toward one serving time while allowing self-paced cooking across dishes.

**Blocked by:** 24, 33

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 34, 41, 42, 43, 44, 45, 46, 47

- [x] Resolve included dishes and portions into one session snapshot. Interleave work across dishes with one cook, shared equipment warnings, rests, holding and final plating.
- [x] Show dish context and identify unknown timing or missing dependencies. Offer manual repair or self-paced progress. Keep a running dinner stable when saved recipes or meal defaults change.
- [x] Use the four-dish 45-minute sample with sufficient equipment. Verify a 17:45 start for 18:30, shift the target by 45 minutes, then delay a critical task and confirm revised timing after resume.


## Comments

Implemented on `codex/engineering-recipes-and-meals-34` in
`C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-34/recipe`.
Meal setup starts a guided session against its frozen dishes and common
serving target. The schedule shows per-dish holding and the serving milestone.
The four-dish timing, target shift, critical delay, resume, source edits and
timer deadlines are covered by deterministic API tests. Both Sol High
reviews were addressed. Scheduling and browser tests passed. Frontend
typecheck, lint, unit tests and build passed. The backend suite passed
1,082 tests with one deployment timing failure that passed on isolated rerun.
