# Design: one way to open menus and tools

Type: prototype
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer)

## Question

Does every “…” menu, and every tool behind one, open as a sheet from the bottom of a phone?

## What Dylan wrote

- “Should we standardize ... menu to use bottomsheets or smth instead of appearing inline”
- “Change what i use whats the purpose? How does it work? Its also not clear that its a separate component that needs to be closed.”

## How it works today

| Opened from | Opens as |
| --- | --- |
| “…” of a recipe, with 11 to 13 items | Popover |
| “…” of a planned meal | Popover |
| A running timer | Popover |
| “⋯” of a shopping line | Sheet |
| “…” of a diagram: on a recipe, while cooking, in a meal | **In the page, and pushes it down** |
| “⋯ Advanced import” | **In the page, and pushes it down** |
| A tool from the recipe menu: Change what I use, Units and measurements, Print, Refresh from source | **In the page, below the recipe** (U05A-A47, U11A-A14) |

- The shared parts are `Menu` (popover), `Sheet` and `Dialog` (`parts/Dialog.tsx`), and `More` (in the page).
- Back closes a sheet or dialog. It does not close a popover.
- **Change what I use** saves a plan for one recipe: which food for each line, lines to leave out, other amounts, and where a linked recipe comes from. The page, Shopping and Cook follow it once it is saved (U11A-D2).
- [U32](../../../docs/platform/tickets/U32.md) closes an open tool when the tab changes and says in one line what it is for. It does not wait for this session.

## Decide in the session

1. Do all “…” menus become sheets on a phone and stay popovers on a desktop?
2. Which tools fit a sheet, and which need a page? Change what I use can be long, and holds unsaved choices.
3. Does pulling a sheet down close it? What if it holds something unsaved?
4. Is “Change what I use” the right name? Others: “My version”, “Swap or skip ingredients”.
5. Would swapping belong in the sheet of an ingredient, so that most cooks never need the tool?
6. Which of the 11 to 13 items of the recipe menu can go?

## Recommendation to start from

- `Menu` becomes a sheet below 44rem. That changes the three popovers in one place.
- The diagram menus use `Menu` too, so nothing pushes the page.
- Tools open in a sheet of nearly full height, with their title and × always in view.

## Done when

- A prototype with one menu, one short tool and Change what I use was tried on the phone.
- The table above has a last column, “Will open as”, and the work is cut into platform tickets.
