# Design: filling stock for the first time

Type: prototype
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer)

**What Dylan wrote** · “Adding stock at the beginning should be easier”

## Question

How does a household say what is at home in a few minutes, without typing each food?

## How it works today

- The empty page says “No stock yet” and how it fills up. It has no list and no button (U15-A5, on purpose).
- Foods go in one at a time. Olive oil takes typing and three taps. A counted food such as onions also needs an amount and a unit.
- Nothing takes several foods at once. Shopping does, but that records a purchase.
- The app has 379 starter foods. 124 are kept by level (herbs, oils, sauces, baking) and 254 by amount (pantry, produce, dairy, protein). Nothing marks which ones are common.

## Decide in the session

1. What does the list offer: about 50 common foods, or the foods of your saved recipes? Recommendation: your recipes first, since those decide what is “Missing”.
2. What does one tap mean? Recommendation: “Plenty”.
3. **What about foods kept by amount?** One tap cannot say how much rice there is. Keep ticked ones by level, ask for an amount, or offer only the 124?
4. Is it only for an empty page, or also “Check the shelf” later? That is close to “Check the staples” in [09](09-staples-and-specialties.md).
5. One Undo for the whole list?

## Prototypes to compare

On a phone at 390 px:

- **A** · “What do you have?” A list by shelf with a tick for each food, and one Save.
- **B** · One card at a time: Out, A little, Plenty, Skip.
- **C** · Paste or dictate a list. The app finds the foods and shows them before saving.

Start with A.

## Done when

- Dylan has filled stock for the foods of ten recipes with one of them, and the questions have answers here.
- The work is cut into platform tickets. They name U15-A5 and U15-D2, which change, and add one request for many foods.
