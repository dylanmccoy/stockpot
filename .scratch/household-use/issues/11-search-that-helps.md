# Feature: search that completes and forgives typing errors

Type: grilling
Status: ready-for-human
Blocked by: nothing
Parent: [friction log](01-record-real-use-friction.md#answer). This is the parent of the tickets that come out of it

**What Dylan wrote** · “autocomplete/fuzzy search -> research existing tools or apps that do it”

## Recommendation

- **Build it with what is here.** Base UI, which the app uses already, has an [Autocomplete](https://base-ui.com/react/components/autocomplete) that allows free text and a matcher of one’s own.
- **One matcher in the browser** for foods and tags. There are a few hundred of each.
- **No search server and no Postgres.** The lists are small.

[B21](../../../docs/platform/tickets/B21.md) repairs the worst part now and does not wait: a search for “oil” finds no oil.

## How each box works today

| Box | Suggests while typing? | Part of a word | Typing errors | Other names |
| --- | --- | --- | --- | --- |
| Recipes, titles | Yes | Yes | No | – |
| Recipes, ingredients and steps | Yes, after a moment | Start of the last word | No | – |
| Stock | Yes | Yes | No | **No** · “scallions” finds nothing |
| Tags | Yes | Yes | No | – |
| Foods, and choosing a food | **No**, only after Enter | **Poorly** ([B21](../../../docs/platform/tickets/B21.md)) | Some | Yes |
| Add on Shopping | **No suggestions** | – | – | – |

## What others do

| App or tool | What it does | For us |
| --- | --- | --- |
| [Paprika](https://www.paprikaapp.com/help/v4/ios/groceries/) | Completes a grocery item while one types, in a card below the box, and picks the aisle | The model for Add on Shopping |
| [Tandoor](https://raw.githubusercontent.com/TandoorRecipes/recipes/develop/cookbook/templates/search_info.html) | Typing errors by groups of three letters. Needs Postgres | Its many search settings are what to avoid |
| Mealie | Says it forgives typing errors, with Postgres. Seen in search results only. Its page on this could not be read | – |
| [uFuzzy](https://github.com/leeoniya/uFuzzy) | 7.5 KB, MIT, made for lists like these. Allows one error in a word | The choice if our own matcher is not enough |
| [Fuse.js](https://github.com/krisk/Fuse) | More settings and a score | More than we need |
| [RapidFuzz](https://github.com/rapidfuzz/RapidFuzz) | Python, MIT. A fast likeness of words | For the server, if `difflib` gets slow |
| SQLite [trigram](https://sqlite.org/fts5.html) | Finds parts of words, not typing errors | U24 decided against it |
| SQLite [spellfix1](https://sqlite.org/spellfix1.html) | Typing errors, but is not part of normal SQLite | No |

Nothing was found on AnyList.

## Brainstorm

1. Which box matters most? Recommendation: Add on Shopping, then choosing a food.
2. Does a suggestion on Shopping link the food, or only fill in the text? Linking helps stock later.
3. What comes first: foods bought often, foods in stock, or the best match?
4. Should titles of recipes forgive typing errors too, or only when nothing was found?
5. Does Stock look for typed text only when it is sent (U15-A26 says that typing sends nothing), or is every other name sent along?

## Likely pieces

1. [B21](../../../docs/platform/tickets/B21.md) · A better order for the food search. Ready now.
2. Stock finds other names, such as “scallions”.
3. Choosing a food searches while one types.
4. Add on Shopping suggests foods.
5. Recipe titles forgive one typing error when nothing else fits.

## Done when

The questions have answers here, and pieces 2 to 5 are platform tickets or are dropped.
