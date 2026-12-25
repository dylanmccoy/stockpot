"""What a running cook still needs, checked against the stock of now.

The cook goes on with what its snapshot froze at Start, and recording takes just that. So nothing is planned again, and
the lines and prepared portions come from `meal_deductions`, as they do for recording. A part is a dish or a batch of a
linked recipe, by its scope ID.
"""
from dataclasses import dataclass
from fractions import Fraction

from platform_app import cook_plan, cook_sessions, draw_down, food_redirects, meal_deductions, meal_plan, meals, split_answers, stock_check


@dataclass(frozen=True)
class Portion:
    """A prepared portion that was set aside. Only its own balance can give it. Without one, nobody can tell how it stands."""

    name: str
    food_id: str | None
    place: draw_down.BalanceKey | None = None
    amount: Fraction = Fraction()


def under_way(household, identities):
    """The snapshot of each of these cook sessions with the foods it means now, and the scopes it recorded, by ID."""
    connection, actor, stocked = household.connection, household.actor, household.stocked
    answers = split_answers.of_sessions(connection, actor["household_id"])

    def supplied(supply, food):
        return meal_deductions.moved_to(supply, food, household.convert, lambda each: stocked.foods[each]["name"],
                                        lambda each: stocked.mode(stocked.foods[each]["id"]))

    return {identity: (meal_deductions.reassigned(snapshot, answers.get(identity), supplied), recorded)
            for identity, (snapshot, recorded) in cook_sessions.under_way(connection, actor, identities).items()}


class Remainder:
    """The parts of a cook that are not recorded. `recipe_id` leaves out the dishes of other recipes."""

    def __init__(self, household, snapshot, recorded, recipe_id=None):
        self.redirects, self.recorded = household.redirects, recorded
        self.snapshot = {**snapshot, "dishes": [dish for dish in snapshot["dishes"] if recipe_id in (None, dish["recipe_id"])]}
        self.parts = {dish["dish_id"]: {*meal_deductions.parts_of(dish)} for dish in self.snapshot["dishes"]}
        everything = {scope for parts in self.parts.values() for scope in parts}
        self.begun, self.scopes = not recorded.isdisjoint(everything), everything - recorded
        self.portions, self.lines, self.asking = [], {}, set()
        for dish in self.snapshot["dishes"]:
            for line in meal_deductions.prepared_lines(dish):
                # What could not be planned has a warning.
                if line.scope_id in self.scopes and line.untaken not in ("unmade", "extra"):
                    self.asking.add(dish["dish_id"])
                    self._ask(line, household.stocked)

    def _ask(self, line, stocked):
        """Sort one prepared portion by where it is to come from."""
        food_id = line.food_id and food_redirects.resolve(self.redirects, line.food_id)
        if not food_id or line.untaken == "unmeasured":
            self.portions.append(Portion(line.view["original"], food_id))
        elif line.row and stocked.mode(food_id) == "quantity":
            [source] = line.row["deduction_resources"]
            self.portions.append(Portion(stocked.foods[food_id]["name"], food_id, draw_down.BalanceKey(*source["key"])._replace(food_id=food_id),
                                         Fraction(line.row["requested"]) / Fraction(source["factor"])))
        else:
            # To buy, always on hand at Start, or no longer counted. How the food is tracked now decides.
            place = food_id, line.view["unit"]
            self.lines[place] = self.lines.get(place, 0) + Fraction(line.view["requested"])

    def steps(self):
        """The rest of the cook as functions that work it out for a household, in the order they take stock.

        What was set aside goes first, as when a cook records, and what has no place in stock last.
        """
        return [lambda now: {**_NOTHING, "portions": self.portions}, self._open_parts, *([self._other_lines] if self.lines else [])]

    def _open_parts(self, household):
        """The dishes and batches that are open, as `meal_plan.work_out` returns them."""
        scope_of = {scope: {"dish_id": dish_id, "batch_id": None if scope == dish_id else scope}
                    for dish_id, scopes in self.parts.items() for scope in scopes}
        parts = {scope: stock_check.Part(part["document"], {"requirements": [
            {**line, "source_choice": food_redirects.live_choice(self.redirects, line["source_choice"])} for _, line in lines],
            "unresolved": []}, scope_of[scope], settled=True) for scope, part, lines in meal_deductions.pinned(self.snapshot, self.scopes)}
        _, checked = stock_check.allocate_parts(household.stocked, [*parts.values()])
        views = [self._view(dish, parts) for dish in self.snapshot["dishes"] if self.parts[dish["dish_id"]] & self.scopes]
        links = {(dish["dish_id"], tuple(use["path"])) for dish in views for use in dish["uses"]}
        return {**_NOTHING, "expansion": self.snapshot["expansion"], "dishes": views, "rows": checked["rows"], "warnings": [
            warning for warning in self.snapshot["warnings"] if (
                (warning["dish_id"], tuple(warning["path"])) in links if "path" in warning
                else (warning.get("batch_id") or warning["dish_id"]) in self.scopes)]}

    def _view(self, dish, parts):
        """A dish with its open parts. What its links take or buy is asked in the other steps, so here they only make."""
        dish_id, users = dish["dish_id"], meal_deductions.users_of(dish)

        def lines(scope):
            return {"requirements": parts[scope].plan["requirements"]} if scope in parts else {}

        # A link that could not be planned has no batch. Its dish still waits for it.
        waiting = [use for use in dish["uses"] if (use["batch_id"] or users.get(tuple(use["path"][:-1]))) in self.scopes]
        return {**dish, **lines(dish_id),
                "batches": [{**batch, **lines(scope)} for scope, batch in meal_deductions.batches_of(dish).items() if scope in self.scopes],
                "uses": [{**use, "supply": {**use["supply"], "stored": "0", "bought": "0", "shares": []}} for use in waiting],
                # Whether it asks for something beside this, or did.
                "asks_more": dish_id in self.asking or not self.recorded.isdisjoint(self.parts[dish_id])}

    def _other_lines(self, household):
        """The prepared foods without a place in stock, worked out like the lines of a recipe."""
        ingredients, selections = [], {}
        for number, ((food_id, unit), amount) in enumerate(self.lines.items()):
            identity, name = f"portion-{number}", household.stocked.foods[food_id]["name"]
            choice = {"id": identity, "food": name, "food_id": food_id, "amount": {"kind": "measured", "value": str(amount), "unit": unit}}
            ingredients.append({"id": identity, "text": name, "interpretation": {"requirements": [{"id": identity, "choices": [choice]}]}})
            # No other food will do.
            selections[identity] = {"choice_id": identity, "explicit": True, "stock_food_id": food_id}
        document = {"title": "Portions", "ingredients": ingredients}
        dish = meals.Dish(id="portions", recipe_id="portions", revision_id="portions", selections=selections)
        return meal_plan.work_out(household, [meal_plan.OpenDish(dish, document, "1", *cook_plan.plan_lines_for(None, document, "1", selections))])


_NOTHING = {"expansion": {"complete": True, "problem": None}, "dishes": [], "rows": [], "warnings": [], "needs": [], "suggestions": []}
