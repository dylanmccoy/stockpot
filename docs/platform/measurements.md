# Recipe document and measurement contract

[Plan](README.md) · [Product behavior](spec.md)

## Interchange v1

One Pydantic contract accepts JSON and a safe YAML subset. Use ordered lists, strings, booleans and finite numbers. Accept positive fraction strings for exact ratios. Reject duplicate keys, custom constructors, aliases, excessive nesting, oversized collections, nonfinite values, invalid relationships and unsupported versions before saving. No arbitrary expressions. Report paths and repair hints. Preserve the input on failure. Validate references and household ownership again at approval. Import external IDs in a fresh namespace with internal references remapped. Resolve food names or portable keys to local candidates, never trust foreign database IDs.

Only version and title are required in a document. Empty lists are valid. Abbreviated plain ingredient and step strings expand to occurrences and steps with fresh IDs. Emit stable IDs on full export. An occurrence owns original wording, a group and zero or more interpreted requirements. It may be marked `optional`, as a step may. A requirement has one or more choices, of which one is used. Independent requirements on one line all apply. A choice may carry food, amount, size, state, form constraint, preparation sequence, purpose, notes and measurement relationships. Unknown meanings stay in unresolved evidence and are excluded from math.

The user chooses the operation explicitly. External import creates a new recipe and remaps identifiers. In-place editing checks the expected base revision and preserves IDs belonging to that recipe, including step and action references. Assign new IDs only to additions. Preview removals and affected links. Reject duplicates, foreign references and stale edits. Formatting changes alone create no revision. A variant has its own identity and lineage. Restoring a revision preserves its internal links.

```yaml
version: 1
title: Chickpea skillet
convention: us_customary
ingredient_groups:
  - {id: g1, title: Skillet}
ingredients:
  - id: i1
    group: g1
    original: "1 × 400 g can chickpeas, drained (240 g drained)"
    requirements:
      - id: r1
        choices:
          - id: c1
            food: Canned chickpeas
            amount: {value: 1, unit: can}
            package: {value: 400, unit: g}
            preparation: [drain]
            yield: {value: 240, unit: g, state: drained}
  - id: i2
    group: g1
    original: "2–3 large cloves garlic, minced, or 1 tsp garlic powder"
    requirements:
      - id: r2
        choices:
          - id: c2
            food: Garlic
            amount: {min: 2, max: 3, unit: clove}
            size: large
            preparation: [mince]
          - id: c3
            food: Garlic powder
            amount: {value: 1, unit: tsp}
  - id: i3
    original: "Salt and pepper to taste (optional)"
    requirements:
      - id: r3
        optional: true
        choices:
          - {id: c4, food: Salt, amount: {kind: to_taste}}
      - id: r4
        optional: true
        choices:
          - {id: c5, food: Pepper, amount: {kind: to_taste}}
instruction_groups:
  - {id: m1, title: Finish}
steps:
  - {id: s1, group: m1, text: "Warm the drained chickpeas with the garlic."}
  - {id: s2, group: m1, text: "Season to taste, if desired.", optional: true}
```

`servings` is how many people one batch serves, a whole number from 1 to 1,000. `total_minutes` is the time from start to finish, a whole number from 1 to 10,080, which is one week. Both are optional. A missing or null value means nobody gave it, never zero, and an export leaves it out.

An ingredient's `interpretation` may say `automatic: true`. The app then read the line and found its foods by itself when the recipe was saved ([B03A](tickets/B03A.md)), and nobody chose them. It covers every choice of the line. Only `true` is ever stored or exported. A document may send it, but it stays only while the reading is what the app saved or finds itself. Leave it out after changing a reading, and the reading is yours.

The document has no fields yet for attribution, author, URL, single times such as preparing or resting, equipment, notes, tags, cuisine or language. Unknown fields are refused. An imported line with no trustworthy parse remains usable with its original text. Optional engineering data references these same IDs. Full portable export includes approved structure. It leaves out private history and observations.

### Outputs and linked recipes

`outputs` lists what one batch makes. `components` lists each use of another recipe's output. Both are omitted when empty.

```json
{
  "outputs": [{"id": "o1", "label": "Tomato sauce", "yield": {"amount": "400", "unit": "g"}}],
  "components": [{"id": "u1", "label": "Stock · Vegetable stock", "amount": "200", "unit": "ml", "action_id": "a1"}]
}
```

A stored output may name a household `food_id`. A stored use names `recipe_id`, `revision_id` and `output_id`. Exports omit all four. An in-place edit keeps them while the entry's ID stands, so renaming an output keeps its food and relabelling a use keeps its link. An import as a new recipe marks every use for relinking.

### Other valid choice fragments

```yaml
- food: All-purpose flour
  amount: {value: 1, unit: cup}
  equivalents: [{value: 120, unit: g, source: author}]
- food: Milk
  amount:
    sum: [{value: 1, unit: cup}, {value: 2, unit: tbsp}]
- food: Feta
  amount: {value: "1/2", unit: block}
  package: {value: 200, unit: g}
- food: Chicken breast
  amount: {value: 3, unit: unit}
  per_item: {value: 200, unit: g, approximate: true}
  form_constraint: whole
- food: Chocolate
  amount: {value: 2, unit: box}
  package: {value: 6, unit: bar, package: {value: 50, unit: g}}
- food: Olive oil
  amount: {value: 2, unit: tbsp}
  additional: [{kind: as_needed, purpose: greasing}]
```

Keep alternative measurement labels separate from alternative foods. Support one of value, ordered bounds, sum, or an amount kind such as to_taste, as_needed or unspecified. Approximation qualifies any measured amount. Treat a pinch or handful as an informal contextual unit. For a divided amount, set a divided marker on the requirement. Link allocations later. Only a total is counted for purchasing.

## Calculation rules

1. Resolve convention from explicit source, then supported contextual evidence, then configurable fallback. Show an inferred convention and allow correction. Keep the author's token and exact fraction. Version the regional table including US customary, metric and applicable UK measures. Distinguish mass ounces, fluid ounces and regional spoon definitions. Do not infer historical conventions from language alone.
2. Normalize to g, ml, count or an opaque token. Use consistent decimal or rational factors and preserve precision until presentation. Derive related measures from a consistent definition so rounding cannot accumulate. Convert temperatures independently of scaling. Keep compatible bucket math separate from food-dependent conversion.
3. Package and per-item factors multiply, including nested factors. Sum only compatible terms. Equivalent measurements represent one amount. A yield describes a change of state. Label each value with basis, provenance, version and certainty. An opaque package count cannot imply a particular net weight without evidence. Separate stock with distinct unknown package sizes.
4. Resolve purchase, consumption and usable amounts independently when the source distinguishes them. Prefer exact compatible conversion, applicable author equivalence, known package fact, verified household measurement, reviewed reference, then derived comparable estimate. AI-only suggestions require review. Prefer direct paths, prevent cycles, propagate uncertainty and flag conflicting evidence. Do not translate a drained weight back into packaged stock without applicable yield evidence.
5. Collect explicit recipe equivalences as candidate observations by source family, food, form, preparation stage and convention. Deduplicate syndicated copies. Track before/after chopping and cooked/raw distinctions. Repeated confirmation of a proposed estimate supplies no new measurement. Keep assumptions inspectable. Do not rewrite historical deductions after changing a factor.
6. Scale requirements and allocations before rounding. Preserve practical rounding suggestions independently. Keep package contents fixed while scaling the number needed. A fractional egg remains fractional even if the suggested purchase is two. Fixed/custom scaling is available for incidental ingredients, equipment and batches. A factor the cook gives a line, or “Keep original amount”, replaces the scaling of every step's share of it. Otherwise the recipe's own scaling applies, and a line needs what its steps' scaled shares add up to. If all its shares are fixed, or all have one custom factor, the whole line takes that. In a draft graph whose mixed shares leave part of the line unassigned, the line follows the cooking scale. A step's amount is unknown when its line's foods are scaled apart or only some are left out. Times and temperatures stay fixed by default.
7. Account in a preferred unit per food when justified. Preserve the source bucket when conversion is uncertain. Avoid storing two spendable balances for equivalent representations. Display original, personal, metric, US or weight-first measurements. A temporary compatible choice changes only presentation. Remember on request per activity and food, then fall back through category and personal defaults. Mark estimates and offer the evidence behind them. Cumulative scale targets are a future cooking enhancement.

## Typical weights

A cup is a volume and stock counts flour in grams. [`stock_check`](../../backend/platform_app/stock_check.py) asks these in turn. The first that gives a weight counts, and two of one kind that disagree stop it:

1. What the recipe states, and what the household measured in a context that the plan names.
2. What the household measured without a context, first for the food that leaves stock and then for the food of the line.
3. What a cup of the food that leaves stock [typically weighs](testing.md#reference-weights). It is always an estimate.

| Rule for a typical weight | Why |
| --- | --- |
| None for a line with words that nobody read, except how much more is needed, what it is for, and the words below | “1 cup rice, cooked” would take raw rice |
| Ready needs 25% more than it says, and missing means less than 80% of it. Between them the line is not sure | Scooped flour weighs a fifth more than spooned flour |
| Lines that share stock are judged together | Two lines could each pass alone |
| None for a food that the household made. A merged food has what its starter foods agree on | Nobody knows what it weighs |
| “Packed” counts where the table was packed, as for brown sugar. “Melted” and “softened” count for butter, also where the reader left them over | A cup of it weighs the same |
| What it leaves of a balance for another line is an estimate too, and so is what that line is short of. If the line is short of the same with cups of 80% of the weight, that is exact | 300 g beside 2 cups: with 400 g at home about 150 g is missing, with 100 g it is 300 g |
| A later plan of the week is “not enough” or “then out” only if it is so with cups of 80% of the weight too | 540 g at home, 2 cups on Monday and 300 g on Tuesday: “Buy soon” says nothing |
| It never scales a linked recipe, and counts as no evidence | Only an exact amount may |
| A balance in another unit that only a typical weight compares stays out where the others are enough | An exact line would become an estimate for nothing |

A weight that the household measured without a context follows these too:

- It is not for a cup or a weight with words that nobody read. A cup of raw rice says nothing of “1 cup rice, cooked”.
- It counts for melted and softened butter and for packed brown sugar, which the table weighs alike. One saved as packed goes first there.
- A typed food name is of the one food that has exactly that name.

## Required examples

P14 verifies the measurement relationships and calculations in isolation. P17 verifies shortages and package suggestions, P18 verifies actual credits, P19 verifies consumption, and R01 checks the full sequence.

| Input | Expected behavior |
| --- | --- |
| Two 400 g cans, 500 g purchase size, empty stock | Need 800 g, propose two purchases, retain 200 g after consumption |
| Half a 200 g block | Require 100 g and suggest one block if absent |
| 1 cup flour (120 g) | Use one equivalent once. Double to 240 g. A conflicting 500 g equivalent triggers review |
| 1 cup plus 2 tbsp | Add once under a single convention. Preserve both expressions |
| 3 whole chicken breasts around 200 g each | Approximate 600 g cannot establish three stuffable pieces |
| 400 g can, 240 g drained | One can consumed or 240 g compatible drained stock. Never charge both |
| 2 boxes of 6 bars of 50 g | 12 bars or 600 g total |
| 2–3 cloves with 1, 2 or 3 available | Short, minimum met or fully covered. Plan to upper bound and confirm actual use |
| Oil plus extra for greasing | Deduct only a known or confirmed amount. Preserve additional unquantified use |
| Small wineglass of stock | Preserve size and count, abstain from ml conversion |
| 1 tsp each cumin and coriander | Two requirements with one teaspoon each |
| 100 g butter, use some then remainder | One requirement. No invented split. An explicit 60 g first allocation leaves 40 g |
