# 03: Intermediate products and dependencies

**What to build:** Name the result of a step and use it in later actions so independent branches can converge.

**Blocked by:** 02

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 15, 17, 19

- [x] Build dry and wet mixtures independently, fold both into batter and use the batter in a later step. Preserve named outputs and explicit ordering constraints on reload.
- [x] Allow an output to feed several later steps. Reject cycles, missing inputs and orders that violate prerequisites with actionable errors.
- [x] Round-trip the pancake method through the real app and verify that a failed cyclic edit leaves the last valid version available.

## Comments

Implemented on branch feat/engineering-recipes-and-meals-03 in worktree /mnt/c/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-03/recipe. Named results and prerequisites use stable step identities. The editor exposes unavailable links for repair and the API rejects cycles, missing references and invalid ordering without changing the saved recipe.

Standards and Spec reviews identified hidden invalid links, inconsistent API types and insufficient error context. Corrections are covered by the pancake browser scenario, including a rejected cyclic edit and unlinking an unavailable result. Frontend typecheck, lint, build, 378 unit tests and 16 real-backend browser tests passed. Full backend suite passed.
