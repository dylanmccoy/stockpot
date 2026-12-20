# Decisions and known gaps

[Planning index](README.md) · [Ticket order](tickets/README.md) · [Implementation](implementation.md)

One register for choices that may change later and for problems outside the ticket that found them.

- Use the finding ticket's ID plus `D` or `G` and a number, such as `E03A1-D1` or `P22A1a-G1`. Never reuse an ID.
- Link the ID from the ticket instead of repeating the text.
- Give every entry an owning ticket or a revisit trigger.
- Never log an unmet acceptance criterion here. It [blocks its own PR](testing.md#finish-the-ticket).
- Add entries in the PR that finds them. Keep both sides when parallel branches conflict.
- Keep closed rows. Set a gap's status to the fixing PR. Point a replaced decision to its successor.

## Decisions

| ID | Choice made | Alternative | Why | Affects | Revisit when |
| --- | --- | --- | --- | --- | --- |
| E03A1-D1 | An ingredient split the source never states blocks approval | Flag it and let the cook approve | An invented amount would drive stock and schedules | Conversion approval, E03A2, E03A3 | E03A2's Ready check |
| P22A1a-D1 | Continuing an owner extends calls and active time, not the three retries | Reset or extend retries too | Literal reading of the [inference seam](import.md#inference-seam), which sets three retries per failed task | Owned job budgets | P22A1b's Ready check |
| P22A1a-D2 | Only submissions count as calls. Polls do not | Count every request | The limit is on inference calls, and a poll runs no inference | Owned job budgets | P22A1b's Ready check |
| E04A1-D1 | Incompatible units and archived children are flagged, not refused | Refuse the save | The ticket asks to flag them before reuse | Linked recipes, E04B | E04B's Ready check |
| E04A1-D2 | Old parent revisions also block purging a child | Check only the current parent revision | An old revision can be restored later | Permanent removal | First complaint that a child cannot be purged |
| E04A1-D3 | Relabelling a use in an exported file drops its link and marks it for relinking | Keep the link by use ID | Exports omit household IDs, so the label is the only description of the target | Export and edit | First complaint about a lost link |
| E02A1-D1 | Rest or wait is guessed from words in the action | Add a rest field to the graph | The graph has no rest field | Engineering table shading | E02A2's Ready check |

## Bugs and gaps

| ID | Problem | How to reproduce | Found in | Owning ticket or trigger | Status |
| --- | --- | --- | --- | --- | --- |
| E03A1-G1 | Honest wording is blocked as an unstated split. Possible fix: unit conversion plus a "source states this" confirmation | Allocate 60 g from 100 g butter when the step says "the butter (60 g)". Also "a tablespoon of the oil", or "500 g flour" from a 1 kg total | [#197](https://github.com/dylanmccoy/stockpot/pull/197) | E03A2 | Open |
| E03A1-G2 | Edits cannot be carried to a newer recipe revision | Edit a draft, save the recipe elsewhere, then approve. It returns 409 and keeps the edits, but a new draft starts from the saved recipe and they must be copied by hand | [#197](https://github.com/dylanmccoy/stockpot/pull/197) | E03A3. Decide at its Ready check, since it already merges proposals with user edits | Open |
| E04A1-G1 | A pasted prompt response that drops a link shows no relink warning. The API returns `unlinked_components_count`, but no screen shows it for prompt responses | Relabel a linked use in the response, then validate it | [#196](https://github.com/dylanmccoy/stockpot/pull/196) | E03A2, which builds that screen | Open |
| P22A1a-G1 | A remote job failure cannot be recorded. There is no failed state | Acknowledge a job, then have the provider report failure | [#195](https://github.com/dylanmccoy/stockpot/pull/195) | P22A1b | Open |
