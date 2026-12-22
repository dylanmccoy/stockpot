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

Then ask the **outcome question** of every screen, message, export and saved value
the diff changes: what would a cook wrongly believe or do? Try cases the criteria
leave out, such as an empty kitchen, a linked recipe or an odd unit.

- Blocking: the diff shows or saves something false, such as "ready" with nothing
  in stock, or "2 glugs milk" saved as 2 milk.
- It blocks even when every criterion passes or the register logs it as a decision.
- A note beside a false status does not fix it. A status that says "unchecked" does.
- Put the cases you tried in `notes`, even when you found nothing.
