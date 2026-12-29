# Feature: staples and specialties

Type: grilling
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer). This is the parent of the tickets that come out of it

## Question

What should the app do differently for a staple than for a specialty?

**What Dylan wrote** · “Tag ingredients by category (staples, speciality)”

## What is known

- Each food already has a category for what it is: herbs, oils, sauces, baking, produce, dairy, protein and pantry. It decides how stock is kept, by level or by amount.
- “Staple” is another question: is it always at home? Olive oil and saffron can share a category and differ here.
- A food can be set to “always at home” today. Then no recipe asks for it.
- [Tags](../../../docs/platform/tickets/U25.md) are for recipes only.
- [U40](../../../docs/platform/tickets/U40.md) says why a food is “Not sure” and lets it be set there. It does not wait for this session.

## Brainstorm

1. What is it for: fewer “Not sure” and “Missing”, a check before shopping, ideas that need no special trip, or finding foods?
2. Are there just the two, or any tag that you like?
3. Who decides: a list that comes with the app, what is bought often, or a tap on a food?
4. Does an unchecked staple count as at home? That changes B09-A21, which never lets a recipe be ready on a guess.
5. Is it one answer for the household?

## Likely pieces

1. A mark “staple” on a food, with a first guess.
2. Recipes count staples apart: “Missing 2, and check 3 staples”.
3. “Check the staples” once a week, which fills the shopping list.
4. A mark or filter for recipes that need a specialty.

Recommendation: settle question 1 first. If the answer is only fewer “Not sure”, see whether U40 is enough.

## Done when

The questions have answers here, and the first piece is a platform ticket.
