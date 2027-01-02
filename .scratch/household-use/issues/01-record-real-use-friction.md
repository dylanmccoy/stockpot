# Record friction from real household use

Type: task
Status: open
Blocked by: nothing. The household uses the platform since 2026-12-28 ([H03](../../../docs/platform/tickets/H03.md))
Parent: none. It was ticket 03 of an earlier map, whose tickets 04, 05 and 07 it names below

## Question

The owner has not used the app for real yet — the ordering instinct behind this
whole route was explicitly a guess, and there is no data in the database. Three
map tickets (04, 05, 07) are decisions that should be answered by evidence
rather than guessed now.

Not a decision — manual work. HITL: only the household can generate this.

### Checklist

Once the deployment track has landed, cook from the app for a few weeks and
keep a running note of:

1. Every moment something took more taps or more typing than it should have.
2. Every quantity that displayed in a unit that made you do mental arithmetic
   (the known case: add `2 lb`, the grocery list asks for `453.592 g`).
3. Every ingredient that failed to match inventory when it obviously should
   have (the known case: recipe `onion, diced` vs inventory `onion`).
4. Whether inventory stayed accurate — and if it drifted, what caused the
   drift: forgetting to log shopping, forgetting to cook-deduct, or wanting to
   undo something already applied.
5. Anything annoying that is in none of the project's documents.

### Answer records

The friction list, linked to the [platform roadmap](../../../docs/platform/tickets/README.md) where a
ticket matches. Item 4's answer is what ticket 07 needs. Item 5 is what would
graduate the map's "whether a fifth track exists" fog.

## Comments

- 2026-12-23: Now about the platform, not v1. Start once the household uses it. Items 1, 4 and 5 stand.
  Units and food matching (items 2 and 3) were redesigned, so note any amount that reads wrong and any
  line whose food you keep correcting. A page that fails to import is evidence for P27, and a correction
  that keeps coming back is evidence for P24.
- 2026-12-29: First notes from Dylan, sorted under [Answer](#answer). The log stays open for more.
- 2027-01-02: More notes from Dylan, all from an iPhone, sorted in the same way.

## Answer

### Notes of 2026-12-29

Each cause was looked up in the code at `7385ebfb`. Nothing was tried on an iPhone, and no household record was read.

**Ready for an agent**, on the [roadmap](../../../docs/platform/tickets/README.md#from-using-the-app):

| Note | Ticket | Found |
| --- | --- | --- |
| Menu bar too close to the swipe line | [U28](../../../docs/platform/tickets/U28.md) | The app leaves no room for it |
| Swiping an ingredient reloads the page | [U28](../../../docs/platform/tickets/U28.md) | Likely pull to refresh in Safari. Not proven |
| Undo messages should fade | [U29](../../../docs/platform/tickets/U29.md) | They should after 10 seconds. A touch probably holds them |
| Jarring movement on undo of a meal | [U30](../../../docs/platform/tickets/U30.md) | Two causes, for a planned meal and for a finished cook |
| Light and dark not in Settings | [U31](../../../docs/platform/tickets/U31.md) | It follows the device only |
| Change what I use stays open after the diagram | [U32](../../../docs/platform/tickets/U32.md) | Proven, and true of every tool |
| Batch size in one tap | [U33](../../../docs/platform/tickets/U33.md) | Doubling a recipe for 6 takes six taps |
| See the password | [U34](../../../docs/platform/tickets/U34.md) | No box has it |
| A pasted link did not fill in text | [U35](../../../docs/platform/tickets/U35.md) | On purpose, but the sign that it started can be out of view |
| Search should clear on reload | [U35](../../../docs/platform/tickets/U35.md) | A reload clears it. The menu and an app that comes back do not |
| “Use this” twice, looking the same | [U36](../../../docs/platform/tickets/U36.md) | Proven. It also asks about lines that mean the same |
| What are metric and US units? | [U37](../../../docs/platform/tickets/U37.md) | Never explained, and “Metric” means two things |
| Cook and survey feel like another page | [U38](../../../docs/platform/tickets/U38.md) | The way back to the recipe is lost. The rest is in 02 |
| Steps stuck and mixed up with shopping | [U39](../../../docs/platform/tickets/U39.md) | Shopping stands between the step and the steps. A hanging request blocks later taps |
| Olive oil is “Not sure” | [U40](../../../docs/platform/tickets/U40.md) | Likely never checked. The page does not say why |
| Ingredients with lots of notes | [B19](../../../docs/platform/tickets/B19.md), [B20](../../../docs/platform/tickets/B20.md) | Proven with examples: dashes, stars and brackets |
| Simple logging, “like log4j2” | [H15](../../../docs/platform/tickets/H15.md), [H14](../../../docs/platform/tickets/H14.md) | The app never sets up logging, and a fault on a phone leaves no trace |

**Ready for a design session with Dylan:**

| Note | Ticket |
| --- | --- |
| Cook and survey as pages, how to mark a step done, the current step at the top | [02](02-cooking-screen.md) |
| “…” menus as sheets, what Change what I use is for | [03](03-menus-and-tools.md) |
| Search doubles as import | [04](04-adding-a-recipe.md) |
| A status whenever AI works, how diagrams are made | [05](05-ai-at-work.md) |

**Larger features, ready to brainstorm and break down:**

| Note | Ticket |
| --- | --- |
| Siri | [06](06-siri.md) |
| What is on sale at the store | [07](07-sales-at-the-store.md) |
| Buying and cooking by expiry | [08](08-buy-and-cook-by-expiry.md) |
| Staples and specialties | [09](09-staples-and-specialties.md) |

**Question for Dylan** · Should one choice of units count in the whole app (U37)?

### Notes of 2027-01-02

Each cause was looked up in the code at `a3e231da`. “Proven” means that the code was run or leaves no other way. Nothing was tried on an iPhone, and no household record was read. Dylan sent two screenshots later that day, and E12 and U48 come from them.

**Ready for an agent**, on the [roadmap](../../../docs/platform/tickets/README.md#from-using-the-app):

| Note | Ticket | Found |
| --- | --- | --- |
| Accept goes back to the check | [E10](../../../docs/platform/tickets/E10.md), [E11](../../../docs/platform/tickets/E11.md) | Proven that one total for eggs, cloves or cans blocks Accept. Whether it was your diagram is open |
| No exact amount, though there is one | [E12](../../../docs/platform/tickets/E12.md), [U41](../../../docs/platform/tickets/U41.md) | Proven. The check sets the app’s own reading aside and reads the line again with weaker rules |
| The menu bar in the middle | [U48](../../../docs/platform/tickets/U48.md) | A screenshot shows it 328 px too high with the list below it. Very likely a fault of iOS after the keyboard was open |
| Autocomplete and fuzzy search | [B21](../../../docs/platform/tickets/B21.md) | Proven. A food search for “oil” finds no oil |
| Ingredient parsing | [B22](../../../docs/platform/tickets/B22.md), [B23](../../../docs/platform/tickets/B23.md) | Proven with examples. B19 and B20 do not cover most of them |
| No timers outside a cook | [U42](../../../docs/platform/tickets/U42.md) | A time starts a cook and a timer today |
| Confirm the start of a cook | [U43](../../../docs/platform/tickets/U43.md) | One tap starts it, without Undo |
| “Missing x y z” is too big, and a confirmation | [U44](../../../docs/platform/tickets/U44.md) | At least 144 px, also when nothing is missing. Read as confirming Add to Shopping |
| Found food does not look like a button | [U45](../../../docs/platform/tickets/U45.md) | It has no border or sign. The solid button makes a new food |
| “No food is tracked another way after this” | [U46](../../../docs/platform/tickets/U46.md) | It means that nothing changes |
| Cursor before the typed text | [U47](../../../docs/platform/tickets/U47.md) | Likely how iOS places a tap. Not proven |

**Ready for a design session with Dylan:**

| Note | Ticket |
| --- | --- |
| Tapping steps should not move a cook | [02](02-cooking-screen.md), which already had how to mark a step done |
| Adding stock at the beginning | [12](12-first-stock.md) |
| Changing a diagram and looking at others | [13](13-change-a-diagram.md) |

**Larger feature, ready to brainstorm and break down:**

| Note | Ticket |
| --- | --- |
| Autocomplete and fuzzy search everywhere, with the research | [11](11-search-that-helps.md) |

**Question for Dylan** · When the app learns to read more lines, should it read the lines of saved recipes again that it could not read before? Today they stay as they were ([B03A-D2](../../../docs/platform/followups.md#decisions), B15-A13), so [B20](../../../docs/platform/tickets/B20.md), [B22](../../../docs/platform/tickets/B22.md) and [B23](../../../docs/platform/tickets/B23.md) help new recipes only.
