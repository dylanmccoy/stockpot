# Display-unit conversion: which preference wins?

Type: grilling
Status: wontfix
Blocked by: 03
Parent: ../map.md

## Question

Every quantity outside a recipe body is emitted in its bucket's **canonical
unit** (decision #P5). So `2 lb` of chicken becomes a grocery line asking for
`453.592 g`, and `1 cup` of stock reports availability in `ml`. `features.md`
deferred this because the *conversion* is trivial (`units.from_base` already
exists and already returns `None` for an incomparable target) while the
*preference source* is a real design question.

Decide:

1. **Where the preference comes from.** Per-inventory-row `display_unit` (the
   column exists, and `InventoryItemRead.display_quantity` already demonstrates
   the pattern)? A per-user setting? A `?units=` request parameter? Or match
   the unit the recipe ingredient was authored in — which is what the original
   feature request actually asked for?
2. **Which responses convert.** Availability `need_unit` / `group_unit`,
   generated grocery-line `unit`, cook-log quantities — all, or some?
3. **Whether the canonical value stays in the payload** alongside the converted
   one, so tests and clients keep an unambiguous number.
4. **What happens when conversion is impossible** — cross-bucket, or an opaque
   unit like `can`. Existing uncertainty behaviour must not be papered over
   with a guessed conversion.

### Constraints

- **Nothing about storage changes.** `quantity_base` stays canonical, and the
  R-7 locked oracles stay expressed in canonical units. This is a
  serialization-layer decision only.
- Read `CONTEXT.md` first: *author's unit*, *canonical unit*, *display unit*,
  and *unit bucket* are four different things and this ticket touches all four.
  If the decision needs a fifth term, add it there.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. The platform keeps written amounts and has its own display preferences.

**2026-09-26 — design review evidence** (`.scratch/design-review/`, cross-seam A #2):
author unit is dropped after the recipe body; every downstream screen shows
canonical units. Probe: "2 cups milk, 3 cans tomatoes" → availability need
"473 ml", grocery "237 ml milk"; the same RecipeDetail page shows "2 cups" in
the ingredient list and "473 ml" in availability (`RecipeDetail.tsx:80` vs
`:167-170`). Two rounding policies for one value: display 3 sig figs
(`lib/format.ts:41`) vs edit draft `toPrecision(6)` (`GroceryListDetail.tsx:84`,
`Inventory.tsx:221`). Reviewer's recommendation: backend emits
`display: {amount, unit}` per line, chosen as inventory `display_unit` →
group's first author unit → canonical. Related fix ticket:
`design-review/issues/10` (submit clobbers `display_unit`).
