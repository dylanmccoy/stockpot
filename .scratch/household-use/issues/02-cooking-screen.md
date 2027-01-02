# Design: what a cook sees while cooking

Type: prototype
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer)

## Question

How does the app show the current step, how is a step marked as done, and where does the cook happen: on the recipe page, on a page of its own, or in a sheet over the recipe?

## What Dylan wrote

- “Weird to open up a new page for cook and survey […] It can be a new site page, but it should look like that (in browser is okay, add to home screen is weird, maybe we can just not support that)”
- “Tapping a step only seems to check steps above, not clear how to mark as done”
- “I dont like the top (current step) component”
- 2027-01-02: “I think tapping steps also shouldnt progress in a cook”

## How it works today

| Thing | Today | Decided in |
| --- | --- | --- |
| Tap a step | “I am here”: the steps before it become done, it and the later ones do not. Tapping the current step does nothing | U10-A37 |
| Mark one step done | Tap a later step, let its timers end, or tick it under “Checks and timers” | U10-A1, U10-A28 |
| The last step | No later step to tap. Tick it under “Checks and timers”, or just press Finish | |
| The top component | `CookPanel`, a dark card “Now cooking”: the step again with its amounts and times, “Kitchen view”, “Checks and timers” and “Finish together” | U10-A25 to A36, U10-D9 |
| The cook’s own page | `/cooking/{id}`, for checks, named timers, the schedule and guided cooking | U10-A36 |
| The survey | `/cooking/{id}/finish`, a page of its own | U12-D1 |

- All of these are pages of one app, and no new tab opens. An iframe would add nothing.
- On the Home Screen there is no Back button of the browser, so a page without a way back feels like another app. [U38](../../../docs/platform/tickets/U38.md) repairs the way back now and does not wait for this session.
- [U39](../../../docs/platform/tickets/U39.md) makes a tap show at once and moves shopping out from between the steps. It does not wait either. It has merged.
- [U42](../../../docs/platform/tickets/U42.md) and [U43](../../../docs/platform/tickets/U43.md) make Cook the only way to start a cook, and it asks first. They do not wait.
- **A tap on a step cannot just be switched off.** It is the only direct way to go on from the recipe page. What is left then is starting a timer, or ticking under “Checks and timers”. So it needs the answer to question 2 first, and then replaces U10-A37, B07-A9 and most of U39.
- Timers and alarms do not depend on the top card. They live in the bar at the bottom.
- The card is the only place for the step of a linked recipe or a second dish, and the way to the schedule.

## Decide in the session

1. What is wrong with the top card: that it repeats the highlighted step, its height, its dark look or its number of buttons?
2. How is a step marked done? For example a check on each step, a “Done, next step” button, or a second tap on the current step. A tap on a step no longer moves the cook, by Dylan’s note of 2027-01-02.
3. Can one step be un-done alone, or is the order always kept?
4. Are cook and finish pages, sheets over the recipe, or part of the recipe page?
5. Does the app support the Home Screen? iOS opens an added site as an app by default, so “not supported” means saying so, not switching it off.
6. What does a meal of two dishes show?
7. Does starting a timer still make its step the current one?

## Prototypes to compare

On a phone at 390 px, with a recipe of eight steps, one running timer and one linked recipe:

- **A** · No top card. The current step grows in place and holds “Done” and its times. The bar at the bottom holds the timers and Finish.
- **B** · A thin line at the top, “Step 3 of 8 · Next”, that stays while scrolling.
- **C** · Today’s card, with “Done, next step” as its only large button and the rest behind “…”.

Start with A. It answers the notes on the card, on “done” and on tapping with one change.

## Done when

- Dylan has picked one after trying it on the phone, and the seven questions have answers here.
- The work is cut into platform tickets that name the criteria they replace.
