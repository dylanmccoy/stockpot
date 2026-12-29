# Design: adding a recipe apart from searching

Type: prototype
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer)

## Question

How does a cook add a recipe, if the search box only searches?

## What Dylan wrote

“i feel like the search doubling as recipe import is weird”

## How it works today

- One box on Recipes searches and imports. A pasted link starts its import at once (U04B-A3, U04B-D1).
- “New recipe” starts an empty one by hand.
- Under More are “Paste or upload a recipe” and “Recipe from an image”.
- Nothing in view says “Import a link”.
- The old import page is for dev mode only, because two ways to import confuse (U04B-D4).
- U04B-D1 is to be looked at again when cooks paste the wrong thing. This note is another reason.
- [U35](../../../docs/platform/tickets/U35.md) makes the box say that an import has started. It does not wait for this session.

## Decide in the session

1. One “Add recipe” button that offers a link, text, a photo and by hand?
2. What does a link do when it is pasted into search: import as today, offer “Import this page”, or only search?
3. Could Add read the clipboard, so that adding stays one tap and a paste? iOS asks for permission each time.
4. Is the share menu of the phone the better way in? An iOS Shortcut could do it. See [Siri](06-siri.md).
5. Where do running and failed imports stand?

## Recommendation to start from

“Add recipe” opens a sheet with one box for a link or text, and buttons for a photo and by hand. The search box searches only, and offers “Import this page” when a link is pasted.

## Done when

- Dylan has picked one after trying it on the phone.
- The work is cut into platform tickets that name the criteria of [U04B](../../../docs/platform/tickets/U04B.md) they replace.
