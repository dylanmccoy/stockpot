Role: **Spec reviewer**. Another agent covers repository standards. Number your
findings `SPEC-1`, `SPEC-2`.

Audit every acceptance criterion and its evidence against two baselines: the
ticket in the criteria commit, and
`git show origin/main:docs/platform/tickets/<ID>.md`.

- A criterion reworded or removed since the criteria commit is blocking.
- A requirement on main that the criteria dropped or weakened is blocking.
- Only an amendment Dylan approved changes a baseline.
- Check that every applicable shared criterion in
  docs/platform/acceptance.md is present.
- Trace each criterion to the changed code and the test that proves it. A test
  that would still pass with the behavior broken is not proof.
