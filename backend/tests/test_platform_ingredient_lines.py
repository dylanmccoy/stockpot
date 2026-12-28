"""Everyday ingredient lines, followed from the wording to the shopping list.

Each case in `fixtures/ingredient_lines.json` says what a cook would understand. A stage may fail to
read a line and say so. It may never show or save a different amount, or drop one without a word.
"""

from fractions import Fraction
import json
from pathlib import Path
import re

import pytest

from tests import platform_fixtures as fixtures

CASES = json.loads((Path(__file__).parent / "fixtures/ingredient_lines.json").read_text(encoding="utf-8"))["cases"]
# The starter food that a case means by a name, where the two differ. These lines count cans and sticks.
NAMED = {"diced tomatoes": "Canned diced tomatoes", "chopped tomatoes": "Canned diced tomatoes",
         "pumpkin": "Canned pumpkin", "cinnamon": "Cinnamon sticks"}
# Written out so that the test does not trust the code it checks. US customary, in g, ml or a count.
SIZES = {"tsp": ("ml", "4.92892159375"), "tbsp": ("ml", "14.78676478125"), "cup": ("ml", "236.5882365"),
         "quart": ("ml", "946.352946"), "ml": ("ml", "1"), "g": ("g", "1"), "kg": ("g", "1000"),
         "oz": ("g", "28.349523125"), "lb": ("g", "453.59237"), "fl oz": ("ml", "29.5735295625"), "dozen": ("unit", "12"), "": ("unit", "1")}


COUNTED = {"clove", "can", "bunch", "jar", "package"}  # Named units that stock can count. It lists the rest without an amount.


def parts(amount):
    """"2-3 tbsp" as [(2, 3, "tbsp")], with one entry for each term of a sum."""
    found = []
    for term in amount.split(" + "):
        number, _, unit = term.partition(" ")
        low, _, high = number.partition("-")
        found.append((Fraction(low), Fraction(high or low), unit))
    return found


def shown(amount):
    """A saved or planned amount in the words the cases use, or None when it has no number."""
    if amount["kind"] != "measured":
        return None
    return [(Fraction(term["value"] or term["min"]), Fraction(term["value"] or term["max"]), term.get("unit") or "")
            for term in amount.get("sum") or [amount]]


def scaled(amount, scale):
    return [(low * scale, high * scale, unit) for low, high, unit in parts(amount)]


def to_buy(need, scale):
    """The unit and amount an empty kitchen lacks. A cut food with a weight is `bought` whole, by that weight."""
    if "holds" in need:
        (count, _, _), = parts(need["amount"])
        (size, _, inner), = parts(need["holds"])
        unit, grams = SIZES[inner]
        return unit, count * size * Fraction(grams) * scale
    found = [(SIZES.get(unit, (unit, "1")), high) for _, high, unit in scaled(need.get("bought", need["amount"]), scale)]
    return found[0][0][0], sum(high * Fraction(size) for (_, size), high in found)


class Kitchen:
    """One household with nothing in stock and every food counted."""

    def __init__(self, platform):
        self.client = platform.register()
        self.foods, self.keys = {}, 0

    def key(self):
        self.keys += 1
        return f"key-{self.keys}"

    def post(self, path, status=(200, 201), **body):
        if not path.endswith("/preview"):
            body = {"operation_id": self.key(), **body}
        response = self.client.post(path, json=body)
        assert response.status_code in status, response.text
        return response.json()

    def starter(self, name):
        """The starter food with this name, in the singular or the plural, or None."""
        found = self.client.get("/api/catalog/search", params={"q": name}).json()["foods"]
        return next((food["id"] for food in found if food["state"] == "curated" and food["score"] >= 0.95), None)

    def food(self, name):
        if name not in self.foods:
            identity = self.starter(NAMED.get(name, name)) or self.post("/api/catalog/foods", name=name, form="")["id"]
            setting = {"scope": "food", "target": identity, "mode": "quantity"}
            token = self.post("/api/stock/settings/preview", **setting)["preview_digest"]
            self.post("/api/stock/settings", **setting, preview_digest=token)
            self.foods[name] = identity
        return self.foods[name]

    def read(self, recipe):
        return self.client.get("/api/recipes/" + recipe["id"]).json()

    def approved(self, case):
        """Save the line and choose each food it names, unless saving matched it. Wording nobody can read
        refuses that step."""
        document = {"title": "Supper", "ingredients": [{"id": "temp:line", "text": case["line"]}]}
        recipe = fixtures.recipe(self.client, self.key(), document)
        for position, need in enumerate(case["needs"]):
            for choice, option in enumerate([need, *need.get("or", [])]):
                food = self.food(option["food"])
                recipe = self.read(recipe)
                proposal = self.post(
                    f"/api/recipes/{recipe['id']}/food-proposals", (201, 409, 422), base_revision=recipe["revision_id"],
                    ingredient_id=recipe["document"]["ingredients"][0]["id"], rank=False,
                    choice={"requirement": position, "choice": choice})
                if "id" in proposal:
                    self.post(f"/api/food-proposals/{proposal['id']}/approve", base_revision=recipe["revision_id"],
                              food_id=food)
                elif proposal["detail"]["code"] == "blocked":
                    assert proposal["detail"]["message"] == "This choice already has a food."
        return self.read(recipe)

    def fixed(self, recipe):
        """A copy of a recipe, with the same foods, whose step keeps the amount of its line."""
        copy = self.post(f"/api/recipes/{recipe['id']}/variants", base_revision=recipe["revision_id"],
                         revision_id=recipe["revision_id"])
        document = self.read(copy)["document"]
        saved = self.client.put(f"/api/recipes/{copy['id']}", json={
            "operation_id": self.key(), "base_revision": copy["revision_id"], "document": document | {
                "steps": [{"id": "temp:step", "text": "Stir."}], "engineering": {
                    "complete": False, "totals": [], "actions": [{
                        "id": "stir", "step_id": "temp:step", "label": "Stir", "inputs": [
                            {"source": "ingredient", "source_id": document["ingredients"][0]["id"],
                             "scale_mode": "fixed"}]}]}}})
        assert saved.status_code == 200, saved.text
        return {"id": copy["id"], "revision_id": saved.json()["revision_id"]}

    def plan(self, recipe, scale):
        return self.post(f"/api/recipes/{recipe['id']}/cooking-plan/preview", base_revision=recipe["revision_id"],
                         version=0, scale=scale, selections={}, checked=[], component_choices=[])

    def draft(self, recipe, scale):
        saved = self.client.put(f"/api/recipes/{recipe['id']}/cooking-plan", json={
            "operation_id": self.key(), "base_revision": recipe["revision_id"], "version": 0, "scale": scale,
            "checked": [], "component_choices": [], "selections": {}})
        assert saved.status_code == 200, saved.text
        return self.post(f"/api/recipes/{recipe['id']}/cooking-plan/groceries", version=saved.json()["version"])


@pytest.fixture(scope="module")
def kitchen(tmp_path_factory):
    with fixtures.installation(tmp_path_factory.mktemp("lines") / "platform.sqlite") as platform:
        yield Kitchen(platform)


@pytest.fixture(scope="module")
def approved(kitchen, request):
    """The recipe of one case, saved once for all tests of its line."""
    return kitchen.approved(request.param)


def for_each(cases):
    """Run a test for each case with its recipe. Tests of the same line run one after the other."""
    def mark(test):
        return pytest.mark.parametrize("approved, case", [pytest.param(case, case, id=case["line"]) for case in cases],
                                       indirect=["approved"], scope="module")(test)
    return mark


def judge(need, food_id, choice, unresolved, scale):
    """"read", "unclear" or what is wrong, for one need of one line at one stage."""
    if choice is None:
        return "unclear" if unresolved else "the line vanished"
    amount = shown(choice["amount"])
    if amount is None:
        if choice["amount"]["kind"] == need["amount"].replace(" ", "_") or need["amount"] == "unstated":
            return "read"
        return "unclear" if unresolved else f"lost {need['amount']} without a word"
    if need["amount"] in ("unstated", "to taste", "as needed") or amount != scaled(need["amount"], scale):
        return f"shows {choice['amount']} for {need['amount']} × {scale}"
    if "holds" in need and (not choice.get("package") or shown(choice["package"]) != parts(need["holds"])):
        return f"lost the size, {need['holds']}, without a word"
    return "read" if choice["food_id"] == food_id else "read, but as another food"


def verdict(found):
    """The worst result of a line. Anything besides "read" and "unclear" is a defect."""
    return next((r for r in found if r not in ("read", "unclear")), "unclear" if "unclear" in found else "read")


@for_each(CASES)
def test_a_line_keeps_its_meaning(kitchen, approved, case):
    recipe = approved
    line = recipe["document"]["ingredients"][0]
    reading = line.get("interpretation") or {}
    results = {"saved": [], "half": [], "double": []}
    plans = {"half": ("1/2", kitchen.plan(recipe, "1/2")), "double": ("2", kitchen.plan(recipe, "2"))}
    for position, need in enumerate(case["needs"]):
        food_id = kitchen.food(need["food"])
        requirement = (reading.get("requirements") or [])[position:position + 1]
        for choice, option in enumerate([need, *need.get("or", [])]):
            results["saved"].append(judge(
                option, kitchen.food(option["food"]), requirement[0]["choices"][choice] if requirement else None,
                bool(reading.get("unresolved") or not requirement), 1))
        for stage, (scale, plan) in plans.items():
            planned = plan["requirements"][position:position + 1]
            results[stage].append(judge(need, food_id, planned[0]["choice"] if planned else None,
                                        bool(plan["unresolved"]), Fraction(scale)))
    found = {stage: verdict(each) for stage, each in results.items()}
    for stage in case.get("gap", {}).get("stages", ()):  # Logged in followups.md. Close it there and here together.
        assert found.pop(stage) not in ("read", "unclear")
    assert found == dict.fromkeys(found, case["result"])

    if "half" in case.get("gap", {}).get("stages", ()):
        return
    lines = kitchen.draft(recipe, "2")["lines"]
    if case["result"] == "unclear":
        assert any(item["uncertain"] and item["food"] == case["line"] for item in lines)
    for need in case["needs"]:
        found = [item for item in lines if item["food_id"] == kitchen.food(need["food"])]
        amounts = [(item["unit"], Fraction(item["shortfall"])) for item in found if item["shortfall"] is not None]
        if case["result"] == "read" and re.match(r"\d", need["amount"]) and all(
                unit in SIZES or unit in COUNTED for _, _, unit in parts(need["amount"])):
            # A cut food is bought by its typical weight.
            assert amounts == [to_buy({**need, "amount": need.get("weighs", need["amount"])}, 2)]
        else:
            assert all(item["uncertain"] for item in found)
            assert amounts == [], "An amount nobody read is on the shopping list"


@for_each([c for c in CASES if c["result"] == "read" and "half" not in c.get("gap", {}).get("stages", ())])
def test_a_fixed_line_does_not_scale(kitchen, approved, case):
    """One bay leaf stays one bay leaf, however large the pot."""
    recipe = kitchen.fixed(approved)
    needed = []
    for scale in ("1/2", "2"):
        plan = kitchen.plan(recipe, scale)
        planned = plan["requirements"]
        needed.append([row["needed"] for row in plan["stock_check"]["rows"]])
        assert [judge(need, kitchen.food(need["food"]), planned[position]["choice"], False, 1)
                for position, need in enumerate(case["needs"])] == ["read"] * len(case["needs"])
    assert needed[0] == needed[1]
