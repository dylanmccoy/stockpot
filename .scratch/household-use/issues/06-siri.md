# Feature: talk to the app through Siri

Type: grilling
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer). This is the parent of the tickets that come out of it

## Question

What should Siri do for the household, and how does it prove who is asking?

**What Dylan wrote** · “Hook up browser app w siri?”

## What is known

- A web app cannot add its own Siri commands. An iOS Shortcut can: it has a name that Siri hears, and it can call the app’s API.
- The phone must have Tailscale on, or the app cannot be reached.
- The only key today is a sign-in token. It can do everything, ends 30 days after its last use, and ends when the password changes elsewhere. It should not sit in a Shortcut.

| Command | Fit today |
| --- | --- |
| “Add milk to the shopping list” | Good. One request, `POST /api/shopping-list/items`, and a repeat adds nothing twice |
| “What’s for dinner?” | Good. Reads the plans of the day |
| “Import this page” from the share menu | Not checked. See [adding a recipe](04-adding-a-recipe.md) |
| “Start a timer for step 4” | Poor. It needs a running cook, and Siri has timers |

## Brainstorm

1. Which commands would the two of you use each week?
2. Whose name does an item carry, if a HomePod hears it?
3. What does Siri say back, also when the PC is off or Tailscale is down?
4. How does a Shortcut get onto both phones?

## Likely pieces

1. A key for one device, made and removed in Settings, that can only do what its command needs.
2. A reply in one sentence that Siri can speak.
3. The Shortcut “Add to shopping”, and a page in Settings that explains it.
4. “What’s for dinner?”

Recommendation: 1 to 3 first. Shopping is the command with the most use and the least risk.

## Done when

The first commands are chosen, the questions have answers here, and the pieces are platform tickets.
