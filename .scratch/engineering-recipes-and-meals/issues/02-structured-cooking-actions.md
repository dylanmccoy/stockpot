# 02: Structured cooking actions

**What to build:** Use selectors to connect ingredients to actions while writing a traditional recipe.

**Blocked by:** 01

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 14, 15, 19, 20

- [x] Save and reopen an action with a compact label, full instruction, multiple ingredient inputs, optional equipment, temperature and separate active and passive durations.
- [x] Support a standalone task such as preheating. Distinguish unknown timing from zero duration and reject invalid durations and foreign ingredient references.
- [x] Verify through the editor and API that linked and plain steps coexist, ordinary paste and quick saves work, and a compact label never overwrites prose.

## Comments

- Branch `feat/engineering-recipes-and-meals-02`
- Worktree `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-02/recipe`
- Base `6c1e542`
- Standards and specification reviews identified equipment round-trip, validation, and linked-ingredient removal issues. The fixes include regression tests and a title-only editor save.
- The final checks passed with 933 backend tests, 375 frontend tests, typecheck, lint, build, 14 real-backend integration tests, and 12 production smoke tests.
- The default visual command on Windows also selected production tests against Vite and lacked Windows screenshot baselines. Production tests passed separately against the built app with an isolated WSL backend.
