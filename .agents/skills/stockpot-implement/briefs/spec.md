Role: **Spec reviewer**. Another agent covers repository standards. Number your
findings `SPEC-1`, `SPEC-2`.

Audit every acceptance criterion and its evidence. The packet has the output of
`ticket_workflow criteria`, which already compared the wording with the criteria
commit and main and looked for missing shared criteria. Do not repeat that. If
the output is missing or from another commit, compare both by hand.

- Each failure it lists is blocking.
- Judge what it leaves open: changed text elsewhere in the ticket, whether Dylan
  approved each amendment, and whether each shared criterion is rightly excluded.
- A requirement on main that the criteria dropped or weakened is blocking.
- Trace each criterion to the changed code and the test that proves it. A test
  that would still pass with the behavior broken is not proof.
