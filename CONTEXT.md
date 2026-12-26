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

**Join code**:
A code that a household member makes to add one person to that household. It
works once, for 24 hours.
_Avoid_: invitation, registration code

**Registration code**:
The installation's own code for starting a new household.
_Avoid_: join code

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
measurement exists. An accounting preference supplies no measurement evidence.

**Unit conversion**:
Expressing the same amount in another unit, such as cups of flour in grams.
_Avoid_: conversion (unqualified)

### Recipes

**Recipe core**:
The title, ingredients, complete ordered instructions, headings and available
metadata that let someone read a recipe independently of structured cooking guidance.

**Ingredient**:
One entry in a recipe's ingredient list. Butter listed in two groups is two
ingredients and one food.
_Avoid_: ingredient occurrence, ingredient line

**Requirement**:
One food need implied by an ingredient. Salt and pepper imply two needs.
Butter or oil offers two choices for a single need.

**Allocation**:
The part of a requirement or prepared output used by an action, including
a reserved amount or the remainder.

**Revision**:
A saved state of one recipe, including its approved interpretations.
_Avoid_: revision for an import draft

**Restore**:
To make an earlier revision's content the recipe's current state.
_Avoid_: restore for bringing back an archived recipe

**Unarchive**:
To return an archived recipe to the library.
_Avoid_: restore

**Picture**:
What stands for a recipe on screen: one uploaded photo or one chosen drawing. It
belongs to the recipe, not to a revision. With neither, the app draws the dish itself.
_Avoid_: image (that is an uploaded page of recipe text)

**Tag**:
A word the household puts on a recipe to find it again, such as "weeknight". It belongs to
the recipe, not to a revision, and every member sees and changes the same ones.
_Avoid_: category (that groups foods), label

**Variant**:
An independently editable recipe descended from a particular revision.
_Avoid_: fork

**Recipe output**:
A named thing one batch of a recipe makes, with an optional yield, that other
recipes can link to. Distinct from the intermediate result of a single action
and from a prepared output, which is what a cook actually produced.

**Linked recipe**:
The child recipe whose output another household recipe uses. The parent keeps
the amount it needs and the child revision it last reviewed.

**Engineering conversion**:
Turning a recipe's written steps into linked actions for the engineering view.
_Avoid_: conversion (unqualified)

**Suggested diagram**:
An engineering conversion that the app asked the local model for by itself after an
import. It is shown once it has an answer.
_Avoid_: automatic conversion

**Cooking phase**:
One part of the engineering view, holding actions that sit at the same point in
the method, such as mixing, resting or baking.
_Avoid_: stage, column

### Changes awaiting approval

**Proposal**:
A suggested change that takes effect only when someone approves it.
_Avoid_: draft, review

**Draft**:
Saved work that is still being edited.
_Avoid_: proposal, review

**Review**:
The act of checking a proposal or draft before approving it. Two are saved: a cook
review, which checks the planned stock changes before a cook record is made, and the
decision about a challenge case.
_Avoid_: review for the proposal or draft itself

### Importing recipes

**Import link**:
A pasted web address whose page the app reads by itself. Its **stage** says how far it is,
from waiting to saved. The import is made once the page was read.
_Avoid_: URL import, background job

**Import draft**:
One saved state of a recipe being imported, before it is approved.
_Avoid_: import revision

**Doubt**:
One place in an import or a suggested diagram where a person should look before
accepting it, such as an amount that the page and its data give differently.
_Avoid_: warning, issue, conflict

**Import task**:
One job in turning a source into a recipe, such as extracting it or finding
extra notes. Each can be rerun without the others.
_Avoid_: import stage, import step

### Cooking

**Cook**:
A person preparing food.
_Avoid_: cook for the occasion or its saved result

**Meal**:
A set of dishes planned together, which can be cooked many times.

**One-off meal**:
A meal used without being saved.
_Avoid_: working plan

**Planned meal**:
A recipe, a saved meal or leftovers that the household put on a day, at breakfast, lunch,
dinner or as a snack. It starts no cook.
_Avoid_: cooking plan (that is how one recipe or meal will be cooked), scheduled meal

**Dinner idea**:
A recipe the app offers for a dinner, with its reasons. The app finds it by fixed rules and plans nothing itself.
_Avoid_: suggestion, recommendation

**Cooking plan**:
The scaled amounts, substitutions and sourcing decisions for cooking one recipe
or meal.
_Avoid_: working plan, cook plan

**Cook session**:
One occasion of cooking a recipe or meal, with its progress and timers.
_Avoid_: session (unqualified)

**Cook record**:
The saved result of cooking, including what was taken from stock. It never changes. That of a whole recipe or meal can be
taken back, which returns the stock and opens a copy of the cook session.
_Avoid_: completion, a cook

### Food and stock

**Food identity**:
The household's shared meaning for a food across recipes, purchases and stock,
independent of how much is on hand.
_Avoid_: inventory row

**Recalibration**:
A physical check that establishes the new working balance or stock level.

**Stock level**:
How much of a food is left. A food tracked by presence has a word: out, a little, half,
plenty or full. A counted one has its amount as a part of the most there was since it
last ran out. The first count since then is also compared with the package size.
_Avoid_: status, which is what a recipe's stock check says

**Prepared output**:
A result of cooking that can be consumed in the same plan or explicitly retained
as food on hand.

### Shopping

**Grocery list**:
Foods to buy for one recipe or one meal, with what has been bought and what is still outstanding.
_Avoid_: grocery draft, shopping list

**Shopping list**:
The household's one running list of things to buy, whatever they are for. Anyone in the
household can add an item, change it, tick it or remove it.
_Avoid_: grocery list (that belongs to one recipe or meal)

**Shopping offer**:
A food the app suggests to buy and why: something to buy soon, a usual item, or one that would complete recipes.
Only a person puts it on the shopping list.
_Avoid_: recommendation, reminder

**Received purchase**:
Groceries marked as bought, and added to stock where the food is tracked. On the shopping list
it can be undone, all of it or nothing.
_Avoid_: receipt

**Receipt**:
The proof of purchase a shop gives.
_Avoid_: receipt for a received purchase or a saved reply

### Preferences

**Preference**:
What a household or a person wants for one setting of one subject, such as how a food is
tracked or which units someone reads. A saved setting wins over a manual preference, which
wins over a learned one.
_Avoid_: Default for a saved value, override (that is the manual kind only)

**Manual preference**:
A value someone set by hand for one subject, on the learning screen or by remembering a
food's unit on a recipe. It ranks below a value saved on the setting's own screen.
_Avoid_: Explicit choice (that is made for one cook)

**Learned preference**:
A value worked out from comparable past choices. It applies only while learning is on for that
setting. Some learned values are only suggested and wait for a person to confirm them.
_Avoid_: Prediction, automatic setting

**Chef mode**:
How the screens look for someone who only wants to cook: the app's inner workings are left out.
Everyone starts in it.
_Avoid_: Basic mode, simple mode

**Dev mode**:
How the screens look for someone who also wants to see the app's inner workings, such as
evaluation and model details. It is a personal display choice and gives no extra rights.
_Avoid_: Admin mode, developer permission

### Evaluation

**Evaluation bundle**:
A file that carries reviewed evaluation cases from one installation to another.
What it says about license and verification is a claim until someone here checks it.
_Avoid_: export (unqualified), archive

**Evaluation namespace**:
The cases of one imported evaluation bundle, kept apart from every other case. The
screen calls them imported cases.
_Avoid_: dataset (that is a registered one), manifest

**Challenge case**:
A result worth a second look, such as a disputed or unfamiliar one, with all evidence
of the same input from the same source family. A person verifies or rejects it.
_Avoid_: candidate (that is one saved line of unknown wording), defect

**Source family**:
The sources that copy each other, under one name. It starts as the web address, page
or recipe a case came from, and a household can assign another.
_Avoid_: recipe family, group

**Qualification**:
A saved judgment of whether repeated runs support reviewing one model against another.
It is advice and changes no model.
_Avoid_: promotion, approval

**Training consent**:
A household's decision that one evaluation case may leave as a training example. It covers that
case in that dataset as it was then, and it can be revoked.
_Avoid_: permission claim (what a file says about itself), license, approval

### Signing in and saving

**Session**:
A signed-in period on one device. Cooking progress is a cook session.

**Idempotency key**:
The identifier that marks repeated attempts at one change as the same attempt.
_Avoid_: operation key, retry key

**Saved reply**:
The stored answer to a change, returned when the same change is sent again so it
takes effect only once.
_Avoid_: receipt, operation receipt
