# Feature: plan meals around what is on sale

Type: grilling
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer). This is the parent of the tickets that come out of it

## Question

Can the app know what is on sale at the household’s store, and what should it do with that?

**What Dylan wrote** · “feature idea for meal planning: link whats on sale at local grocery store”

## What is known

- The app has no stores, prices or brands. [U27](../../../docs/platform/tickets/U27.md) left prices and brands out.
- [Dinner ideas](../../../docs/platform/tickets/B11A.md) already rank recipes by what is at home and what was bought lately. A sale could be one more reason.
- The app matches the words of an ingredient to a food. An offer such as “Boneless pork loin, family pack” would need the same matching.
- **Not researched** · Which stores publish their offers in a form that a program may read, on what terms, and at what cost.

## Brainstorm

1. Which stores? The answer decides whether this can be done at all.
2. What is it for: choosing dinners, changing the shopping list, or knowing when to stock up?
3. Is an offer enough, or are prices needed?
4. Is typing or photographing a flyer acceptable, if no store can be read?
5. May the app ask an outside service, and what may that service learn about the household?

## Likely pieces

1. **Research first** · For each store that Dylan names: source, terms, cost, and how fresh it is.
2. Offers as records of their own, matched to foods.
3. “On sale” as a reason in dinner ideas.
4. A mark on the shopping list.

Recommendation: name the stores, then run piece 1 alone. Stop there if no source is allowed.

## Done when

The stores are named, the research has a yes or no for each, and what is left is cut into platform tickets.
