# Recipe & Food Inventory

A household app for storing recipes with structured ingredients, tracking
food on hand, checking a recipe against stock, recording cooking, and building
grocery lists from what is missing. A cook may prepare one recipe or a coordinated meal.

## Language

### Households

**Household**:
A private group whose recipes, food inventory, cooking history, and grocery
lists are separate from those of every other household. Households have no
cross-household sharing or relationships.
_Avoid_: account (when referring to the whole household)

### Units and quantities

These terms distinguish the author's wording, accounting and presentation.

**Author's unit**:
The word an ingredient was written with, kept verbatim apart from casing and a
trailing period (`cups`, `tbsp`, `can`). Display only — it never drives math.
_Avoid_: unit (unqualified), raw unit

**Canonical unit**:
The common unit used for arithmetic within a bucket, such as grams or millilitres.
_Avoid_: base unit, normalized unit

**Display unit**:
A preference for showing an amount in a particular activity, such as
shopping in kilograms and cooking in grams.
_Avoid_: preferred unit, user unit

**Unit bucket**:
The compatibility class two amounts must share before they can be added or
netted against each other: `mass`, `volume`, `count`, or `opaque:<token>`.
Amounts in different buckets are never combined.
_Avoid_: dimension (that is the narrower mass/volume/count enum), unit type

**Opaque unit**:
A unit such as can, clove or bunch with no universal conversion. A particular
package or food may supply a conversion for a specific use.
_Avoid_: unknown unit, custom unit

**Accounting unit**:
The household's preferred way of tracking a particular food when a suitable
measurement exists. An accounting preference supplies no conversion evidence.

### Recipes

**Recipe core**:
The title, ingredient lines, complete ordered instructions, headings and available
metadata that let someone read a recipe independently of structured cooking guidance.

**Ingredient occurrence**:
One appearance in the ingredient list. Two mentions of butter in different
groups are distinct occurrences even when they refer to the same food.

**Requirement**:
One food need implied by an occurrence. Salt and pepper imply two needs.
Butter or oil offers two choices for a single need.

**Allocation**:
The part of a requirement or prepared output used by an action, including
a reserved amount or the remainder.

**Revision**:
A saved state of one recipe, including its approved interpretations.

**Variant**:
An independently editable recipe descended from a particular revision.

**Recipe output**:
A named thing one batch of a recipe makes, with an optional yield, that other
recipes can link to. Distinct from the intermediate result of a single action
and from a prepared output, which is what a cook actually produced.

**Linked recipe**:
The child recipe whose output another household recipe uses. The parent keeps
the amount it needs and the child revision it last reviewed.

**Working plan**:
The chosen dishes, scaled amounts, substitutions and sourcing decisions for one cook.

### Food and stock

**Food identity**:
The household's shared meaning for a food across recipes, purchases and stock,
independent of how much is on hand.
_Avoid_: inventory row

**Recalibration**:
A physical check that establishes the new working balance or presence state.

**Prepared output**:
A result of cooking that can be consumed in the same plan or explicitly retained
as food on hand.
