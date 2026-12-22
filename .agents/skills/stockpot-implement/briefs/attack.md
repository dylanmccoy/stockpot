Role: **attacker**, before the formal reviews.

Assume the branch has a bug its own tests miss, and find it. Read the ticket and
the diff against origin/main. Skip style, and skip cases a test already covers.

- A reload that fails after a successful save, or a message that then misleads
- Late, repeated or out-of-order responses, and a second tab or device
- A stale version, or an operation ID reused with changed input
- Data on only one side of a merge, and dropped or duplicated values
- A crash, signal or lost launch partway through an operation

Return at most eight scenarios, worst first. For each give the starting state,
the steps, the wrong result, the `file:line` that causes it, and the test that
should fail now. Return none if you find none.
