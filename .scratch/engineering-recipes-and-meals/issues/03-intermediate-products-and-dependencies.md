# 03: Intermediate products and dependencies

**What to build:** Name the result of a step and use it in later actions so independent branches can converge.

**Blocked by:** 02

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 15, 17, 19

- [ ] Build dry and wet mixtures independently, fold both into batter and use the batter in a later step. Preserve named outputs and explicit ordering constraints on reload.
- [ ] Allow an output to feed several later steps. Reject cycles, missing inputs and orders that violate prerequisites with actionable errors.
- [ ] Round-trip the pancake method through the real app and verify that a failed cyclic edit leaves the last valid version available.
