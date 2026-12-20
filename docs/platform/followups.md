# Decisions and known gaps

[Planning index](README.md) · [Ticket order](tickets/README.md) · [Implementation](implementation.md) · [Approved acceptance criteria](acceptance.md)

One register for choices that may change later and for problems outside the ticket that found them.

- Use the finding ticket's ID plus `D` or `G` and a number, such as `E03A1-D1` or `P22A1a-G1`. Never reuse an ID.
- Link the ID from the ticket instead of repeating the text.
- Give every entry an owning ticket or a revisit trigger.
- Never log an unmet acceptance criterion here. It [blocks its own PR](testing.md#finish-the-ticket).
- A row never blocks a PR by itself. If an open PR must fix a gap, add a criterion to its ticket and link that from the row.
- Add entries in the PR that finds them. Keep both sides when parallel branches conflict.
- Keep closed rows. Set a gap's status to the fixing PR. Point a replaced decision to its successor.

## Decisions

| ID | Choice | Alternative | Why | Affects | Revisit when |
| --- | --- | --- | --- | --- | --- |
| E02A1-D1 | Use explicit authored rest instructions for display. Schedule only recorded intervals. | Guess timing from keywords or diagram gaps | “Rest of the butter” gives no duration. | [Reading](tickets/E02A1.md#rest-instructions), [scheduling](tickets/E08A1a.md#timing-evidence) | E01 adds structured action types. |
| E02A1-D2 | Reorder in the editor. Keep view switches temporary until the reader explicitly saves a preference. | Edit from the table or save every switch | [Presentation](engineering.md#active-behavior) separates reading, recipe edits and personal settings. | [Reader preferences](tickets/E02A1.md#reader-preferences), [layout](tickets/E02B2.md#acceptance) | The editor and reader share an editing mode. |
| E03A1-D1 | Block invented splits. Accept exact compatible conversions or a reviewed source passage identifying the occurrence and amount. | Warn only or require a literal unit and word order | [Calculation rules](measurements.md#calculation-rules) preserve evidence and uncertainty. Confirmation cannot invent an amount. | [E03A1](tickets/E03A1.md), [manual exchange](tickets/E03A2.md#allocation-evidence), [local conversion](tickets/E03A3.md#source-evidence) | Supported measures or evidence types change. |
| E03A2-D1 | Offer a separate draft against the latest revision after explicit comparison. Carry unchanged matches by stable ID and require conflict resolution. | Overwrite or silently retarget the existing review | [Source history](spec.md#capture-and-edit) preserves corrections and provenance. | [E03A2](tickets/E03A2.md#carry-corrections-to-the-latest-revision) | Revision or occurrence identity changes. |
| P22A1a-D1 | Extend only the exhausted call or measured-time allowance for the confirmed owner and task. Keep the three-retry ceiling. | Reset all counters | [Inference limits](import.md#inference-seam) bound repeated failures. | [P22A1b](tickets/P22A1b.md#budgets), [import guards](tickets/P07B.md#continuation-boundaries) | The guard policy changes. |
| P22A1a-D2 | Count every submission, including explicit same-attempt resubmission. Polls cost zero. | Count all queue traffic | Waiting for a remote job consumes no new inference. | [Recovery](tickets/P22A1b.md#recovery) | A poll can initiate new inference. |
| P22A1a-D3 | P22A1a stores terminal cancellation and failure and refuses cancelled or superseded dispatch. P22A1b maps remote outcomes to those states. | Let the worker infer finality on each restart | A [durable attempt](import.md#durable-workflow) must survive lease expiry and restart. | [P22A1a](tickets/P22A1a.md), [worker checks](tickets/P22A1b.md#owned-job-recovery-after-restart) | Broker reconciliation changes. |
| E04A1-D1 | Flag incompatible units and archived children on save. Keep links readable. Block new expansion until the path is usable and the current output reviewed. | Refuse to open the parent or silently scale | [Composition](engineering.md#active-behavior) allows repair before use. | [E04B](tickets/E04B.md#blocked-use-paths), [meal repair](tickets/E05A.md#acceptance) | Output compatibility changes. |
| E04A1-D2 | Retained historical links block child purge. Recheck ownership on restore. | Check current parent heads only | [Archive and restore](spec.md#archive-and-restore) protects reproducible history. | [E04A1](tickets/E04A1.md), [restore checks](tickets/E04A2.md#linked-component-interchange) | A retention change removes the last reference. |
| E04A1-D3 | Relabelling a use in an exported file drops its link and marks it for relinking | Keep the link by use ID | Exports omit household IDs, so the label is the only description of the target | Export and edit | Superseded by E04A1-D4 for in-place edits |
| E04A1-D4 | Preserve the link by use ID on in-place relabel. Import copies with fresh IDs and explicit local relinking. | Match labels or trust exported IDs | [Interchange](measurements.md#interchange-v1) distinguishes edits from copies. | [E04A1](tickets/E04A1.md), [promotion](tickets/E04A2.md#linked-component-interchange), [release](tickets/R01C2.md#recovery-across-features) | Interchange gains portable component identities. |
| E04A1-D5 | A recovered draft offers an output removed elsewhere back as `temp:<old ID>`. Saving it with the food that ID held records no food choice. | Match label and food | The sent ID tells a recovered entry from one typed again, which is a fresh choice. | [E04A1](tickets/E04A1.md) | Clients send explicit choice evidence. |
| E04A1-D6 | Import-review drafts may hold unchecked links. Approval validates them. | Check every draft save | [Interchange](measurements.md#interchange-v1) rechecks references and ownership at approval. | [E04A1](tickets/E04A1.md) | Draft links are used before approval. |
| E04A1-D7 | A use keeps `recipe_id`, `revision_id` and `output_id` as flat fields. | Nest a `link` object | The shape was fixed before implementation and is shared with interchange. | [E04A1](tickets/E04A1.md), [E05A](tickets/E05A.md) | Component identities become portable. |

## Bugs and gaps

These are reports from the reviewed branches. The owner fixes the original behavior. Later checks exercise it again through a different user journey.
Close each entry only with a passing reproduction on the integrated revision.

| ID | Problem | How to reproduce | Found in | Owning ticket | Status |
| --- | --- | --- | --- | --- | --- |
| E03A1-G1 | Wording can block supported amounts or assign them to the wrong food. | Try “the butter (60 g)”, “a tablespoon of the oil” and 500 g from 1 kg. Check that “50 g butter cookies” supplies no butter allocation. | [#197](https://github.com/dylanmccoy/stockpot/pull/197) | [E03A1](tickets/E03A1.md) | Open. Blocks its PR as [E03A1-A3 to A13](tickets/E03A1.md#acceptance). [Regression cases](tickets/E03A2.md#allocation-evidence) |
| E03A1-G2 | Corrections cannot follow a newer source revision. | Correct a duration, edit the source on a second device, then try to reuse the correction after the conflict. | [#197](https://github.com/dylanmccoy/stockpot/pull/197) | [E03A2](tickets/E03A2.md#carry-corrections-to-the-latest-revision) | Open. [Cross-device check](tickets/R01C2.md#recovery-across-features) |
| E04A1-G2 | An in-place relabel drops the child link. | Export YAML, edit only the use label, save against the original revision and open the child. | [#196](https://github.com/dylanmccoy/stockpot/pull/196) | [E04A1](tickets/E04A1.md) | Fixed by [#196](https://github.com/dylanmccoy/stockpot/pull/196) under [E04A1-A5 to A8](tickets/E04A1.md#acceptance). [Round trip](tickets/E04A2.md#linked-component-interchange) |
| E04A1-G1 | Prompt approval can conceal a component that needs relinking. | Validate a response with an unresolved child. Check the preview’s `unlinked_components_count` against what the screen shows. | [#196](https://github.com/dylanmccoy/stockpot/pull/196) | [E03A2](tickets/E03A2.md#prompt-link-warnings) | Open. [Integrated check](tickets/R01C2.md#recovery-across-features) |
| E04A1-G3 | Forking or restoring recorded copied ingredient food choices as deliberate. | Save an approved food choice, fork the recipe and list `food.selected` observations. | [#196](https://github.com/dylanmccoy/stockpot/pull/196) | [E04A1](tickets/E04A1.md) | Fixed by [#196](https://github.com/dylanmccoy/stockpot/pull/196) |
| E04A1-G4 | The “Linked by” note is read once when the editor opens and does not name the output each parent uses. | Open a child with two parents using different outputs. | [#196](https://github.com/dylanmccoy/stockpot/pull/196) | Revisit when a child has several used outputs | Open |
| E04A1-G5 | `npm run format:check` fails on platform files already on `main`. New files from #196 are formatted. CI has no format step. | From `frontend/` run `npm run format:check`. | [#196](https://github.com/dylanmccoy/stockpot/pull/196) | Revisit when CI adds a format check | Open |
| E04A1-G6 | After a lost save reply, new ingredient and step lines get second identities on the next save. | Add a line, save, drop the reply, edit, save, keep the draft and save again. Compare line IDs. | [#196](https://github.com/dylanmccoy/stockpot/pull/196). Read from code, on `main` before it | Revisit when lines gain links that must survive recovery | Open |
| P22A1a-G1 | A remote job failure cannot be recorded. There is no failed state | Acknowledge a job, then have the provider report failure | [#195](https://github.com/dylanmccoy/stockpot/pull/195) | [P22A1a](tickets/P22A1a.md) for the failed state, [P22A1b](tickets/P22A1b.md#owned-job-recovery-after-restart) for the worker | Open. Blocks its PR as [P22A1a-A7 to A15](tickets/P22A1a.md#acceptance). The worker part stays with P22A1b. |
