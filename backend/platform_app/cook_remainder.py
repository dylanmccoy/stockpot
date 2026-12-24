"""What a running cook still needs, checked against the stock of now.

The cook goes on with what its snapshot froze at Start, and recording takes just that. So nothing is planned again
here. A part is a dish or a batch of a linked recipe, by its scope ID. The snapshot keeps its food IDs, and stock
answers for the food that each stands for now.
"""
from collections import defaultdict
from fractions import Fraction

from platform_app import cook_plan, food_redirects, meal_plan, meals, stock_check


def steps(household, snapshot, recorded, recipe_id=None):
    """The rest of a cook as functions that work it out for a household, in the order they take stock.

    What was set aside for a part that is still to come goes first, and what the cook chose to buy last. `recipe_id`
    leaves out the dishes of other recipes.
    """
    dishes = [_Dish(dish, recorded) for dish in snapshot["dishes"] if recipe_id in (None, dish["recipe_id"])]
    found = [lambda now: _parts(now, snapshot, [dish for dish in dishes if dish.open])]
    from_stock, to_buy = defaultdict(Fraction), defaultdict(Fraction)
    for supply in (use["supply"] for dish in dishes for use in dish.uses if dish.user(use) not in recorded and use["supply"]["food"]):
        food_id = food_redirects.resolve(household.redirects, supply["food"]["id"])
        for share in supply["shares"]:
            from_stock[food_id, share["unit"]] += Fraction(share["amount"])
        if Fraction(supply["bought"]):
            to_buy[food_id, supply["unit"]] += Fraction(supply["bought"])
    if from_stock:
        found.insert(0, lambda now: _portions(now, from_stock))
    if to_buy:
        found.append(lambda now: _portions(now, to_buy))
    return found


class _Dish:
    """A dish of a snapshot with the parts that are not recorded."""

    def __init__(self, frozen, recorded):
        self.frozen, self.uses, self.recorded = frozen, frozen["uses"], recorded
        self.scopes = {(): frozen["dish_id"], **{tuple(use["path"]): use["batch_id"] for use in frozen["uses"]}}
        self.batches = [batch for batch in frozen["batches"] if batch["batch_id"] not in recorded]
        self.open = [part for part in (frozen, *self.batches) if (part.get("batch_id") or frozen["dish_id"]) not in recorded]

    def user(self, use):
        """The part that a linked recipe goes into."""
        return self.scopes[tuple(use["path"][:-1])]

    def view(self):
        """The dish as a worked out plan shows it. `steps` counts what its links take or buy, so here they only make."""
        # A link that could not be planned has no batch. Its dish still waits for it.
        kept = [use for use in self.uses if (use["batch_id"] or self.user(use)) not in self.recorded]
        return {**self.frozen, "batches": self.batches,
                "uses": [{**use, "supply": {**use["supply"], "stored": "0", "bought": "0", "shares": []}} for use in kept],
                # Whether anything of it was recorded.
                "begun": not self.recorded.isdisjoint(self.scopes.values())}


def _parts(household, snapshot, dishes):
    """The open parts of these dishes, as `meal_plan.work_out` returns them."""
    planned = {(row["dish_id"], row["batch_id"], row["requirement_id"]) for row in snapshot["rows"]}
    parts, views = [], {}
    for dish in dishes:
        dish_id = dish.frozen["dish_id"]
        views[dish_id] = dish.view()
        for part in dish.open:
            scope = {"dish_id": dish_id, "batch_id": part.get("batch_id")}
            # A line without a row still waits for its amount, and the warnings say so.
            lines = [line for line in part.get("requirements", ()) if (*scope.values(), line["id"]) in planned]
            parts.append(stock_check.Part(part["document"], {"requirements": lines, "unresolved": []}, scope, settled=True))
    _, checked = stock_check.allocate_parts(household.stocked, parts)
    open_scopes = {(part.scope["dish_id"], part.scope["batch_id"]) for part in parts}
    links = {(dish_id, tuple(use["path"])) for dish_id, view in views.items() for use in view["uses"]}
    return {"expansion": snapshot["expansion"], "dishes": [*views.values()], "rows": checked["rows"], "needs": [], "suggestions": [],
            "warnings": [warning for warning in snapshot["warnings"] if (
                (warning["dish_id"], tuple(warning["path"])) in links if "path" in warning
                else (warning["dish_id"], warning.get("batch_id")) in open_scopes)]}


def _portions(household, amounts):
    """Portions of prepared foods, by food and unit, worked out like the lines of a recipe."""
    lines = []
    for number, ((food_id, unit), amount) in enumerate(amounts.items()):
        identity, name = f"portion-{number}", household.stocked.foods[food_id]["name"]
        choice = {"id": identity, "food": name, "food_id": food_id, "amount": {"kind": "measured", "value": str(amount), "unit": unit}}
        lines.append({"id": identity, "text": name, "interpretation": {"requirements": [{"id": identity, "choices": [choice]}]}})
    document = {"title": "Portions", "ingredients": lines}
    dish = meals.Dish(id="portions", recipe_id="portions", revision_id="portions")
    return meal_plan.work_out(household, [meal_plan.OpenDish(dish, document, "1", *cook_plan.plan_lines_for(None, document, "1"))])
