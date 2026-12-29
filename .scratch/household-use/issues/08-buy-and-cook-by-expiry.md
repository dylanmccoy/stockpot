# Feature: buy and cook before food goes bad

Type: grilling
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer). This is the parent of the tickets that come out of it

## Question

How does the app learn when food goes bad, and what does it do with that?

**What Dylan wrote** · “Buying/cooking based off expiration”

## What is known

- Stock keeps no dates of expiry. It knows when a food was bought through the app.
- [Dinner ideas](../../../docs/platform/tickets/B11A.md) already have a rule for fresh food that was bought some days ago and should be used up.
- [Buy soon](../../../docs/platform/tickets/B11B.md) looks at what the week needs, what ran out and what is usually bought.
- Stock keeps one amount for a food, not one for each package. Two cartons of milk with two dates are one amount today.

## Brainstorm

1. Where does a date come from: typed, photographed, or guessed from the kind of food and the day it was bought?
2. How much typing after a shop is acceptable? A guess with one tap to correct may be all that lasts.
3. Which foods? Perhaps only meat, fish, dairy, produce and leftovers.
4. What changes when a food is opened or frozen?
5. What does the app do: a list “Use soon”, dinner ideas, a warning before buying more, or a message?
6. How does it word a guess, so that nobody eats or throws away food because of it?

## Likely pieces

1. Usual days for each kind of food, as a guess that is named as one.
2. “Use soon” on Stock and Meals.
3. A stronger reason in dinner ideas.
4. Not buying more of what must be used first.
5. Dates for each package, only if the guess is not enough. This one changes how stock is stored.

Recommendation: start with 1 and 2. They need no typing and show whether dates for each package are worth it.

## Done when

The questions have answers here, and the first piece is a platform ticket.
