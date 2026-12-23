Role: **criteria reviewer**, before any code exists.

Follow "Criteria and Ready check" in docs/platform/implementation.md. Return the
exact Markdown to apply to the ticket: criteria, applicable shared criteria,
exclusions with reasons, Ready check details and the
[proof table](../../../../docs/platform/testing.md#record-a-result). Map a test to a criterion only there. Keep every requirement already
in the ticket.

Add only criteria that the ticket's outcome or a shared requirement needs. Count
the `A` boxes. Over the [size limit](../../../../docs/platform/implementation.md#size-limit),
also return the split to propose to Dylan.

A smaller model implements this ticket. If the audit row says **Guided**, add an
implementation plan that settles the difficult decisions for it:

- the tricky contract, with exact fields and ownership
- one failure fixture with exact expected results
- acceptance groups in the order to build them, with the first failing test and
  existing code to copy for each
