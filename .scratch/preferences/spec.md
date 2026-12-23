# One module for reading a preference

Status: done 2026-12-23 (#288) · Candidate 1 of the 2026-12-23 architecture review · Scope `backend/platform_app/`

A [preference](../../CONTEXT.md) is what a household or person wants for one setting of one
subject. It can be saved on the setting's own screen, set by hand for one subject, or learned
from past choices.

The explanation and the working value were computed separately, so they could disagree. One
module, `preferences.py`, now answers both.

Plain refactor PR with two bug fixes, not a platform ticket.

## Faults this fixes

Checked against `49684da6`.

| Fault | Now |
| --- | --- |
| A manual `personal.units` is accepted and explained, but recipes and `GET /api/preferences/display` still use the author's units. | It takes effect |
| A manual `measurement.accounting` unit is accepted and explained, but amounts and `GET /api/measurements/accounting` ignore it. | It takes effect |
| A food with no units of its own is explained as “Original author units” although the person set `personal.units` by hand. | Explained by the personal units |
| Tracking precedence is written three times: `stock.setting`, `stock_settings.preview` and `explain_preference`. | Written once |
| Preference readers sit in a cycle of 16 modules, hidden by imports inside functions. | No cycle is left, together with the [cooking plan work](../cooking-plan/spec.md) |

## Interface

```python
settings = preferences.read(connection, actor, "stock.tracking")
settings.choose(subject)              # {"value", "origin", "reason", …}
settings.known()                      # {subject: choice} for every subject with its own value
settings.with_saved(subject, value)   # the same settings after a save, for previews
settings.explain(subject, available, explicit)   # the choice with its evidence
settings.default(subject)             # what applies when nobody chose
settings.saved_value(subject)         # what the setting's own screen stored
settings.saved_version(subject)       # the version a later save must name

preferences.purchase_sizes(connection, actor)
preferences.accounting_units(connection, actor)
preferences.personal_units(connection, actor)
```

- `read` returns one setting for one reader. Its tables are read once, on first need.
- `explain` returns what `choose` returns, plus counts, confidence and learning state.
- The learning screen lists subjects from `saved`, `manual` and `learned`. The personal view asks
  `subjects` for the ones an ingredient has. Nothing else reads the parts.
- The last three give `choose` results in the shape their callers and routes already used.
- `stock.setting` and `stock.tracking_preferences` keep their signatures and ask this module.

## Rules

**Which value wins**

- For each subject: saved, then manual, then learned.
- Then the next subject in the chain, then the setting's default.

| Setting | Chain | Default |
| --- | --- | --- |
| `stock.tracking` | food, then its category | curated mode |
| `display.personal_units` | activity and food, activity and category, `personal.units` | the author's units |
| `food.choice` | the food | the requested food |
| `cook.optional` | recipe and requirement | include |
| `purchase.size`, `measurement.accounting` | one subject | none |

**What was learned**

- It applies only while learning is on for that setting. Saved and manual values stay.
- Only categories are learned for tracking. A food whose category is set reads no evidence.
- `measurement.accounting`: a learned unit applies, as the explanation already said. P25 and P26 do
  not forbid it. In practice a saved unit always covers it, because each choice saves one too.
- `display.personal_units`: learned units are listed as a candidate and never applied, as before.
- `food.identity`, `food.substitution` and `measurement.estimate` only suggest. `known()` returns
  nothing for them, so no workflow can apply one without a confirmation.

**Food choice**

- `explain` honours a manual food that is not on hand and says so with `available: false`.
- It withholds a learned food unless the caller says that food is available.
- The stock check prefers the same food among the ones it can use.

**Trying units out**

- The units picked in the personal view stand in for the person's saved units.
- A food or category with units of its own keeps them.

## Visible changes

- The two manual preferences above take effect.
- A learned accounting unit takes effect too. It was only explained before.
- A food explained by hand-set `personal.units` has the new origin `manual_personal`.
- `GET /api/learning/explain` gives the evidence counts of an undecided display unit, as the list did.
- The cooking plan words a preferred food as the learning screen does: “Saved personal preference”
  and “Previous comparable personal choices”, each with “personal” added.

## Where things moved

| Part | From | To |
| --- | --- | --- |
| Unit names, factors and sums | `measurements.py` | `units.py` |
| Owners and subject names | `learning.py` | `preference_subjects.py` |
| Reading and scoring evidence | `learning.py` | `learning_evidence.py` |
| `requirements(document)` | `cook_plan.py` | `ingredient_models.py` |
| Evidence, accounting and sizes of a food's detail | `catalog.detail` | its route |

## Left out

- Saving. Each setting's own module still writes its table, and `learning.py` writes manual values.
- Saved purchase sizes with their version, read by `groceries.defaults`, the food detail, the stock
  list and `stock_packages`. None of them uses a manual or learned size.
- `view_preferences.py` and trusted estimates. They have no manual or learned values. The recipe view
  keeps its own rule: this recipe, then the person's default.
- `draw_down.take` and `groceries.receive_line` still read tracking once per line. A food whose category
  has no saved mode replays the evidence each time, as before.
- Browser code.
