# Design: changing a diagram, and looking at others

Type: prototype
Status: ready-for-human
Blocked by: nothing. Try a diagram after [E10](../../../docs/platform/tickets/E10.md) and [U41](../../../docs/platform/tickets/U41.md) first
Parent: [friction log](01-record-real-use-friction.md#answer)

**What Dylan wrote** · “diagram also has no option to change look at ones”

This can mean two things. Both are true today:

- One cannot change what stands under “things to look at”.
- One cannot change a diagram or look at other ones.

## How it works today

| Thing | On the check page | Elsewhere |
| --- | --- | --- |
| Order of the steps, “Happens after” | Can be changed | |
| Amounts, foods, names and times | Cannot, on purpose (U09B-D3) | Dev mode only |
| A thing to look at | Tapping it only goes there | |
| A diagram that was accepted | | The Diagram tab shows it. It cannot be changed or made again without dev mode (U09B-A39) |
| Earlier or other suggestions | Only the newest has a link | No list |

U09B-D3 says to think again when someone “often meets a diagram that they cannot fix”. That is now.

## Decide in the session

1. Which did you mean, and for which recipe?
2. Is it enough to answer each thing where it stands? For example “How much butter goes in here?” with the amounts of the recipe to pick from.
3. Is “Make another” better than repairing one? Should it say what was wrong with the last?
4. Can an accepted diagram be changed or replaced without dev mode?
5. Do earlier diagrams need a list, or only the one before?

## Prototypes to compare

- **A** · Each thing to look at opens a small sheet with its one question, and answering it removes it from the list.
- **B** · “Make another”, and the two diagrams to choose from.
- **C** · The whole editor of dev mode, made for a phone.

Start with A. Most doubts are one missing amount or one wrong order.

## Done when

- Dylan has repaired a real diagram with a prototype on the phone, and the questions have answers here.
- The work is cut into platform tickets that name U09B-D1, D3, A19 and A39 where they change.
