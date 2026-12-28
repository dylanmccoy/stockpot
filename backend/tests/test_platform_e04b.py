"""E04B expands linked recipes into one batch per sauce and keeps each use."""

from copy import deepcopy
from fractions import Fraction
import hashlib
import json
import tracemalloc

import pytest

from platform_app import meal_plan
from platform_app.ingredient_parser import interpret
from platform_app.persistence import encode
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import (as_saved, fail_after_write, food, installation, platform, race_writes,
                                     recipe, restore_backup, stock)
from tests.test_platform_e04a2 import lasagna, promoted


def line(text, identity, **changes):
    """One interpreted ingredient line. `changes` adjust the parsed amount."""
    reading = interpret(text).model_dump(exclude_none=True)
    reading["requirements"][0]["choices"][0]["amount"].update(changes)
    return {"id": identity, "text": text, "interpretation": reading}


def sauce(leaf=None, yield_=None):
    """400 g of sauce from 200 g tomatoes and one bay leaf that does not scale."""
    leaf = {"scale_mode": "fixed", "quantity": "1"} if leaf is None else leaf
    totals = ([{"ingredient_id": "temp:leaf", "quantity": "1", "unit": "unit"}]
              if "quantity" in leaf else [])
    return {"title": "Sauce",
            "outputs": [{"id": "temp:red", "label": "Sauce",
                         "yield": yield_ or {"amount": "400", "unit": "g"}}],
            "ingredients": [line("200 g tomatoes", "temp:tomatoes"), line("1 bay leaf", "temp:leaf", unit="unit")],
            "steps": [{"id": "temp:stir", "text": "Stir until smooth."}],
            "engineering": {"complete": True, "totals": totals, "actions": [
                {"id": "mix", "step_id": "temp:stir", "label": "Stir", "inputs": [
                    {"source": "ingredient", "source_id": "temp:tomatoes"},
                    {"source": "ingredient", "source_id": "temp:leaf", **leaf}]}]}}


def use(child, amount, unit="g", identity="temp:use", label=None, **fields):
    output = child["document"]["outputs"][0]
    return {"id": identity, "label": label or output["label"], "recipe_id": child["id"],
            "revision_id": child["revision_id"], "output_id": output["id"],
            "amount": amount, "unit": unit, **fields}


def pie(client, child, key="pie", yield_="1"):
    return recipe(client, key, {"title": "Pie",
        "outputs": [{"label": "Pie", "yield": {"amount": yield_, "unit": "unit"}}],
        "ingredients": [line("250 g flour", "temp:flour")],
        "components": [use(child, "0.08", "kg", label="Filling")]})


def dinner(client, leaf=None):
    """Sauce twice: 120 g directly, and 0.08 kg inside a pie."""
    red = recipe(client, "sauce", sauce(leaf))
    tart = pie(client, red)
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(red, "120", identity="temp:left", label="Left"),
        use(tart, "1", "unit", identity="temp:pie", label="Pie")]})
    return red, tart, meal


def paths(meal, tart):
    """The use IDs of the direct sauce, the pie and the sauce inside the pie."""
    left, baked = (entry["id"] for entry in meal["document"]["components"])
    return (left,), (baked,), (baked, tart["document"]["components"][0]["id"])


def plan_url(meal):
    return f"/api/recipes/{meal['id']}/cooking-plan"


def preview(client, meal, version=0, scale="1", **body):
    response = client.post(plan_url(meal) + "/preview", json={
        "base_revision": meal["revision_id"], "version": version, "scale": scale,
        "checked": [], "component_choices": [], "selections": {}, **body})
    assert response.status_code == 200, response.text
    return response.json()


def view(client, meal):
    response = client.get(plan_url(meal))
    assert response.status_code == 200, response.text
    return response.json()


def batches(plan, child):
    """Each batch of one child as its use paths, total, scale and planned amounts."""
    found = {}
    for batch in plan["batches"]:
        if batch["recipe_id"] != child["id"]:
            continue
        found[tuple(sorted(tuple(path) for path in batch["paths"]))] = (
            batch["total"], batch["unit"], batch["scale"],
            {item["food"]: item["amount"] and item["amount"].get("value") for item in batch["inputs"]})
    return found


def test_nested_and_direct_uses_share_one_batch(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, baked, filling = paths(meal, tart)

    plan = view(client, meal)

    assert batches(plan, red) == {
        tuple(sorted([left, filling])): ("200", "g", "1/2", {"tomatoes": "100", "bay leaf": "1"})}
    assert batches(plan, tart) == {(baked,): ("1", "unit", "1", {"flour": "250"})}
    uses = {tuple(entry["path"]): entry for entry in plan["uses"]}
    assert set(uses) == {left, baked, filling}
    assert [uses[path]["demand"] for path in (left, baked, filling)] == ["120", "1", "80"]
    assert uses[filling]["demand_unit"] == "g" and uses[filling]["flags"] == []
    shared = uses[left]["batch_id"]
    assert shared == uses[filling]["batch_id"] != uses[baked]["batch_id"]
    batch = next(entry for entry in plan["batches"] if entry["batch_id"] == shared)
    assert batch["revision_id"] == red["revision_id"]
    assert batch["output_id"] == red["document"]["outputs"][0]["id"]
    assert batch["yield"] == {"amount": "400", "unit": "g"} and batch["problem"] is None
    # Listed as the recipe lists them, whatever their IDs sort like.
    assert batch["paths"] == [list(left), list(filling)]
    assert batch["use_ids"] == [left[-1], filling[-1]]
    # The prepared sauce is a handoff. It never appears as something to get.
    everything = [item["food"] for entry in plan["batches"] for item in entry["inputs"]]
    assert sorted(everything) == ["bay leaf", "flour", "tomatoes"]
    assert plan["requirements"] == [] and plan["expansion"] == {"complete": True, "problem": None}


def custom_sauce():
    return sauce({"scale_mode": "custom", "custom_factor": "3", "quantity": "1"})


def requirement(recipe_, text):
    """The requirement and choice IDs of one ingredient line."""
    entry = next(item for item in recipe_["document"]["ingredients"] if item["text"] == text)
    found = entry["interpretation"]["requirements"][0]
    return found["id"], found["choices"][0]["id"]


def scaled(recipe_, text, mode, **changes):
    identity, choice_id = requirement(recipe_, text)
    return {identity: {"choice_id": choice_id, "scale_mode": mode, **changes}}


def choice(path, child, output=None, **changes):
    """A reviewed pin for one path, at the child's revision as given."""
    return {"path": list(path), "revision_id": child["revision_id"],
            "output_id": output or child["document"]["outputs"][0]["id"], **changes}


def used(plan, path):
    return next(entry for entry in plan["uses"] if tuple(entry["path"]) == tuple(path))


def confirm(client, meal, version, choices=None, operation="confirm", scale="1", **body):
    return client.put(plan_url(meal), json={"operation_id": operation, "base_revision": meal["revision_id"],
                                            "version": version, "scale": scale, "checked": [], "selections": {},
                                            "component_choices": choices or [], **body})


def saved(client, meal, version, choices=None, operation="confirm", **body):
    response = confirm(client, meal, version, choices, operation, **body)
    assert response.status_code == 200, response.text
    return response.json()


def edit(client, current, operation, change):
    document = deepcopy(current["document"])
    change(document)
    response = client.put("/api/recipes/" + current["id"], json={
        "operation_id": operation, "document": fixtures.whole(document), "base_revision": current["revision_id"]})
    assert response.status_code == 200, response.text
    return response.json()


def reyield(client, current, amount, unit="g", operation=None):
    def change(document):
        document["outputs"][0]["yield"] = {"amount": amount, "unit": unit}
    return edit(client, current, operation or "yield-" + amount + unit, change)


def lifecycle(client, current, action, operation=None):
    response = client.post(f"/api/recipes/{current['id']}/{action}", json={
        "operation_id": operation or action, "base_revision": current["revision_id"]})
    assert response.status_code == 200, response.text
    return response.json()


def rows(platform, sql):
    with platform.app.state.engine.connect() as db:
        return [tuple(row) for row in db.exec_driver_sql(sql)]


def stored(platform):
    """Everything a preview or a refused save must leave alone."""
    return [rows(platform, "SELECT * FROM " + table) for table in (
        "cook_plans", "operations", "observations", "recipes", "revisions", "stock_balances", "cook_records",
        "cook_reviews", "grocery_lists")]


def choice_events(platform):
    return [json.loads(envelope) for (envelope,) in rows(
        platform, "SELECT envelope FROM observations WHERE event_key LIKE 'cook.component.%' ORDER BY rowid")]


def test_batch_ids_are_stable(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    first = view(client, meal)
    ids = [batch["batch_id"] for batch in first["batches"]]
    assert len(set(ids)) == 2 and [b["batch_id"] for b in preview(client, meal)["batches"]] == ids
    assert [b["batch_id"] for b in preview(client, meal, scale="2")["batches"]] == ids

    def relabel(document):
        document["components"] = list(reversed(document["components"]))
        for entry in document["components"]:
            entry["label"] = "Renamed " + entry["label"]
    renamed = edit(client, meal, "relabel", relabel)
    assert sorted(b["batch_id"] for b in view(client, renamed)["batches"]) == sorted(ids)


def test_different_outputs_or_choices_stay_apart(platform):
    client = platform.register()
    document = sauce()
    document["outputs"].append({"id": "temp:green", "label": "Green", "yield": {"amount": "400", "unit": "g"}})
    red = recipe(client, "sauce", document)
    green = red["document"]["outputs"][1]["id"]
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(red, "200", identity="temp:a"), use(red, "200", identity="temp:b", output_id=green),
        use(red, "200", identity="temp:c")]})
    a, b, c = ((entry["id"],) for entry in meal["document"]["components"])

    assert set(batches(view(client, meal), red)) == {tuple(sorted([a, c])), (b,)}
    apart = preview(client, meal, component_choices=[
        choice(c, red, selections=scaled(red, "200 g tomatoes", "fixed"))])
    assert batches(apart, red)[(a,)][3] == {"tomatoes": "100", "bay leaf": "1"}
    assert batches(apart, red)[(c,)][3] == {"tomatoes": "200", "bay leaf": "1"}
    assert set(batches(apart, red)) == {(a,), (b,), (c,)}


def test_separate_batches_each_need_a_leaf(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, baked, filling = paths(meal, tart)

    plan = preview(client, meal, component_choices=[choice(left, red, separate=True)])

    assert batches(plan, red) == {
        (left,): ("120", "g", "3/10", {"tomatoes": "60", "bay leaf": "1"}),
        (filling,): ("80", "g", "1/5", {"tomatoes": "40", "bay leaf": "1"})}
    assert batches(plan, tart) == {(baked,): ("1", "unit", "1", {"flour": "250"})}
    assert used(plan, left)["separate"] and not used(plan, filling)["separate"]

    double = preview(client, meal, scale="2")
    assert batches(double, tart) == {(baked,): ("2", "unit", "2", {"flour": "500"})}
    assert batches(double, red) == {
        tuple(sorted([left, filling])): ("400", "g", "1", {"tomatoes": "200", "bay leaf": "1"})}


@pytest.mark.parametrize("leaf, complete, chosen, shared, apart", [
    ({"scale_mode": "fixed", "quantity": "1"}, True, False, "1", ("1", "1")),
    ({"scale_mode": "fixed"}, True, False, "1", ("1", "1")),
    ({"scale_mode": "fixed", "quantity": "1"}, False, False, "1", ("1", "1")),
    (None, True, True, "1", ("1", "1")),
    (None, True, False, "1/2", ("3/10", "1/5")),
])
def test_fixed_leaf_counts_once_per_batch(platform, leaf, complete, chosen, shared, apart):
    client = platform.register()
    document = sauce(leaf)
    document["engineering"]["complete"] = complete
    if leaf is None:
        del document["engineering"]
    red = recipe(client, "sauce", document)
    tart = pie(client, red)
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(red, "120", identity="temp:left"), use(tart, "1", "unit", identity="temp:pie")]})
    left, baked, filling = paths(meal, tart)
    fixed = {"selections": scaled(red, "1 bay leaf", "fixed")} if chosen else {}

    together = preview(client, meal, component_choices=[choice(p, red, **fixed) for p in (left, filling)])
    split = preview(client, meal, component_choices=[
        choice(left, red, separate=True, **fixed), choice(filling, red, **fixed)])

    assert batches(together, red)[tuple(sorted([left, filling]))][3] == {"tomatoes": "100", "bay leaf": shared}
    assert [batches(split, red)[(path,)][3]["bay leaf"] for path in (left, filling)] == list(apart)


def test_a_cook_can_scale_a_line_the_recipe_fixes(platform):
    client = platform.register()
    red = recipe(client, "sauce", sauce({"scale_mode": "fixed"}))
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "200", identity="temp:left")]})
    left = (meal["document"]["components"][0]["id"],)

    def leaf(selections):
        plan = client.post(f"/api/recipes/{red['id']}/cooking-plan/preview", json={
            "base_revision": red["revision_id"], "version": 0, "scale": "1/2", "checked": [], "component_choices": [],
            "selections": selections}).json()
        return next(r["amount"]["value"] for r in plan["requirements"] if r["food"] == "bay leaf")

    assert leaf({}) == "1"
    assert leaf(scaled(red, "1 bay leaf", "custom", custom_factor="3")) == "3"
    batch = preview(client, meal, component_choices=[
        choice(left, red, selections=scaled(red, "1 bay leaf", "normal"))])
    assert batches(batch, red)[(left,)][3]["bay leaf"] == "1/2"


@pytest.mark.parametrize("mode,factor,cumin", [("normal", "1", "1"), ("custom", "3", "3"), ("fixed", "1", "1")])
def test_scaling_one_food_leaves_the_rest_of_a_fixed_line(platform, mode, factor, cumin):
    client = platform.register()
    document = sauce({"scale_mode": "fixed"})
    document["engineering"]["complete"] = False
    document["ingredients"][1] = line("1 tsp each cumin and coriander", "temp:leaf")
    red = recipe(client, "sauce", document)
    first = red["document"]["ingredients"][1]["interpretation"]["requirements"][0]
    selection = {"choice_id": first["choices"][0]["id"], "scale_mode": mode, "custom_factor": factor}

    for scale in ("2", "1/2"):
        plan = preview(client, red, scale=scale, selections={first["id"]: selection})
        amounts = {r["food"]: r["amount"]["value"] for r in plan["requirements"]}
        assert (amounts["cumin"], amounts["coriander"]) == (cumin, "1")


@pytest.mark.parametrize("complete", [True, False])
@pytest.mark.parametrize("shares", [({"remainder": True},), ({"quantity": "1"}, {"remainder": True}), ({"quantity": "3"},)])
def test_steps_and_total_agree_on_a_fixed_line(platform, shares, complete):
    client = platform.register()
    document = sauce()
    document["ingredients"][1] = line("3 bay leaves", "temp:leaf", unit="unit")
    graph = document["engineering"]
    graph["complete"], graph["totals"][0]["quantity"] = complete, "3"
    first = graph["actions"][0]
    first["inputs"] = first["inputs"][:1]
    source = {"source": "ingredient", "source_id": "temp:leaf", "scale_mode": "fixed"}
    first["inputs"] += [{**source, **share} for share in shares[:1]]
    for share in shares[1:]:
        document["steps"].append({"id": "temp:rest", "text": "Add the rest."})
        first["outputs"] = [{"id": "temp:base", "label": "Base"}]
        graph["actions"].append({"id": "rest", "step_id": "temp:rest", "label": "Rest", "inputs": [
            {"source": "output", "source_id": "temp:base"}, {**source, **share}]})
    red = recipe(client, "sauce", document)
    plan = preview(client, red, scale="2")

    leaf = next(r for r in plan["requirements"] if r["original"] == "3 bay leaves")
    steps = [i["resolved_quantity"] for i in plan["engineering_inputs"] if i["source_label"] == "3 bay leaves"]
    assert (leaf["amount"]["value"], sum(map(Fraction, steps))) == ("3", 3)
    assert leaf["details"][0] == "The recipe keeps this amount at every cooking scale"


def fixed_leaves(*shares, complete=False, text="3 bay leaves", **changes):
    """Three bay leaves shared between steps, none of which scales unless `changes` says so."""
    document = sauce()
    document["ingredients"][1] = line(text, "temp:leaf", **({"unit": "unit"} if text == "3 bay leaves" else {}))
    graph = document["engineering"]
    graph["complete"], graph["totals"][0]["quantity"] = complete, "3"
    source = {"source": "ingredient", "source_id": "temp:leaf", "scale_mode": "fixed", **changes}
    graph["actions"][0]["inputs"][1:] = [{**source, **share} for share in shares]
    return document


def leaves(plan, line_text="3 bay leaves"):
    """What the plan, and then each step, takes of the line."""
    needed = [r["amount"]["value"] for r in plan["requirements"] if r["original"] == line_text]
    steps = [i["resolved_quantity"] for i in plan["engineering_inputs"] if i["source_label"] == line_text]
    return needed, steps


@pytest.mark.parametrize("shares, steps", [
    (({"quantity": "3"},), ["9"]),
    (({"fraction": "1"},), ["9"]),
    (({"remainder": True},), ["9"]),
    (({"quantity": "1"}, {"fraction": "1/3"}, {"remainder": True}), ["3", "3", "3"]),
    (({"quantity": "1"}, {"quantity": "2", "scale_mode": "proportional"}), ["3", "6"]),
    (({"quantity": "1"}, {"quantity": "2", "scale_mode": "custom", "custom_factor": "2"}), ["3", "6"]),
])
def test_a_draft_step_follows_the_cooks_own_factor(platform, shares, steps):
    """E04B-G4. The factor replaces the recipe's scale for the whole line, once."""
    client = platform.register()
    red = recipe(client, "sauce", fixed_leaves(*shares))

    for scale in ("1", "2", "1/2"):
        plan = preview(client, red, scale=scale, selections=scaled(red, "3 bay leaves", "custom", custom_factor="3"))
        assert leaves(plan) == (["9"], steps), scale
        held = preview(client, red, scale=scale, selections=scaled(red, "3 bay leaves", "fixed"))
        assert leaves(held)[0] == ["3"] and sum(map(Fraction, leaves(held)[1])) == 3, scale


def stocked(client, document, unit="unit"):
    """The recipe with each food of its second line tracked, and one unit of it in the kitchen."""
    from tests.test_platform_e04c import quantity_mode
    for part in document["ingredients"][1]["interpretation"]["requirements"]:
        option = part["choices"][0]
        option["food_id"] = food(client, option["food"], "food " + option["food"])["id"]
        quantity_mode(client, option["food_id"])
        stock(client, option["food_id"], "1", unit, "stock " + option["food"])
    return document


def shopping(plan):
    """What the stock check needs of each known food, and what is left to buy with one in stock."""
    return ([row["needed"][1] for row in plan["stock_check"]["rows"] if row["food_id"]],
            [entry["shortfall"] for entry in plan["stock_check"]["suggestions"] if entry["food_id"]])


@pytest.mark.parametrize("shares, steps", [
    (({"quantity": "3"},), ["9"]),
    (({"quantity": "1"}, {"remainder": True}), ["3", "6"]),
    (({"quantity": "1"}, {"remainder": True, "scale_mode": "proportional"}), ["3", "6"]),
    (({"quantity": "1"}, {"quantity": "2", "scale_mode": "custom", "custom_factor": "2"}), ["3", "6"]),
    (({"quantity": "3", "scale_mode": "custom", "custom_factor": "2"},), ["9"]),
])
def test_the_cooks_own_factor_wins_in_a_complete_recipe(platform, shares, steps):
    """E04B-G6. "Keep original amount" is the cook's own factor too, and "normal" is the recipe's scaling."""
    client = platform.register()
    red = recipe(client, "sauce", stocked(client, fixed_leaves(*shares, complete=True)))
    for scale in ("1", "2", "1/2"):
        plan = preview(client, red, scale=scale, selections=scaled(red, "3 bay leaves", "custom", custom_factor="3"))
        assert leaves(plan) == (["9"], steps) and shopping(plan) == (["9"], ["8"]), scale
        kept = preview(client, red, scale=scale, selections=scaled(red, "3 bay leaves", "fixed"))
        assert leaves(kept) == (["3"], [str(Fraction(step) / 3) for step in steps]) and shopping(kept) == (["3"], ["2"]), scale
        for shown in (plan, kept):
            assert not any("keeps this amount" in d for r in shown["requirements"] for d in r["details"])
        usual = preview(client, red, scale=scale, selections=scaled(red, "3 bay leaves", "normal"))
        assert leaves(usual) == leaves(preview(client, red, scale=scale)), scale


MIXED = ({"quantity": "1"}, {"quantity": "2", "scale_mode": "proportional"})
TRIPLE = {"scale_mode": "custom", "custom_factor": "3"}


@pytest.mark.parametrize("complete", [True, False])
@pytest.mark.parametrize("shares, scale, needed, steps", [
    (MIXED, "2", "5", ["1", "4"]),
    (MIXED, "1/2", "2", ["1", "1"]),
    (({"quantity": "1"}, {"fraction": "2/3", "scale_mode": "proportional"}), "2", "5", ["1", "4"]),
    (({"quantity": "1"}, {"quantity": "2", **TRIPLE}), "2", "7", ["1", "6"]),
    (({"quantity": "1"}, {"remainder": True, "scale_mode": "proportional"}), "2", "6", ["1", "5"]),
    (({"quantity": "3", **TRIPLE},), "2", "9", ["9"]),
    (({"quantity": "3", **TRIPLE},), "1", "9", ["9"]),
    (({"remainder": True, **TRIPLE},), "2", "9", ["9"]),
    (({"quantity": "1", **TRIPLE}, {"remainder": True, **TRIPLE}), "1/2", "9", ["3", "6"]),
    ((TRIPLE,), "2", "9", [None]),
    (({"quantity": "1", "scale_mode": "proportional"}, {"quantity": "2", "scale_mode": "proportional"}), "2", "6", ["2", "4"]),
])
def test_the_plan_needs_what_the_recipes_own_shares_add_up_to(platform, complete, shares, scale, needed, steps):
    """E04B-G5. A draft and a complete graph, alone, as a linked batch and in a meal."""
    client = platform.register()
    red = recipe(client, "sauce", stocked(client, fixed_leaves(*shares, complete=complete)))
    plan = preview(client, red, scale=scale)
    assert leaves(plan) == ([needed], steps) and shopping(plan) == ([needed], [str(int(needed) - 1)])
    assert not any("keeps this amount" in d for r in plan["requirements"] for d in r["details"])

    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(red, str(400 * Fraction(scale)), identity="temp:left")]})
    left = (meal["document"]["components"][0]["id"],)
    waiting = next(i for b in view(client, meal)["batches"] for i in b["inputs"] if i["original"] == "3 bay leaves")
    shown = waiting["proposed"] if waiting["pending"] else waiting
    # The panel confirms the selection it was shown, which must not move the amount.
    chosen = choice(left, red, selections={waiting["requirement_id"]: waiting["selection"]})
    confirmed = preview(client, meal, component_choices=[chosen])
    assert shown["amount"]["value"] == needed == batches(confirmed, red)[(left,)][3]["bay leaves"]
    dishes = [{**fixtures.dish_of(red, factor=scale), "id": "temp:0"},
              {**fixtures.dish_of(meal, component_choices=[chosen]), "id": "temp:1"}]
    dinner_ = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": dishes}).json()["plan"]["dishes"]
    assert leaves(dinner_[0]) == leaves(dinner_[1]["batches"][0]) == ([needed], steps)


@pytest.mark.parametrize("shares, total, needed, steps", [
    (({"quantity": "1"}, {"quantity": "1", "scale_mode": "proportional"}), "3", "6", ["1", "2"]),
    (({"quantity": "1"}, {"scale_mode": "proportional"}), "3", "6", ["1", None]),
    (({"quantity": "4"}, {"remainder": True, "scale_mode": "proportional"}), "3", "6", ["4", "2"]),
    (({"quantity": "7"}, {"remainder": True, "scale_mode": "proportional"}), "3", "6", ["7", None]),
    (MIXED, None, "6", ["1", "4"]),
    # The line was edited after its total, so the shares no longer cover it.
    (({"quantity": "1"}, {"quantity": "1", "scale_mode": "proportional"}), "2", "6", ["1", "2"]),
    (({"quantity": "1", **TRIPLE},), "3", "9", ["3"]),
])
def test_a_draft_that_leaves_some_unassigned_scales_the_line(platform, shares, total, needed, steps):
    client = platform.register()
    document = fixed_leaves(*shares)
    if total is None:
        document["engineering"]["totals"] = []
    else:
        document["engineering"]["totals"][0]["quantity"] = total
    assert leaves(preview(client, recipe(client, "sauce", document), scale="2")) == ([needed], steps)


def test_a_food_the_cook_leaves_alone_keeps_the_recipes_scaling(platform):
    """E04B-G5. 4 g fixed and 6 g proportional make 16 g of 10 g at scale 2, so 8 g of each food."""
    client = platform.register()
    red = recipe(client, "sauce", nutty({"quantity": "4", "scale_mode": "fixed"}, {"quantity": "6"}))
    assert leaves(preview(client, red, scale="2"), NUTS) == (["8", "8"], ["4", "12"])
    brazil = left_out(red, "brazil nuts")
    assert leaves(preview(client, red, scale="2", selections=brazil), NUTS) == (["8", "8"], [None, None])
    for selection in brazil.values():
        selection.update(included=True, scale_mode="custom", custom_factor="3")
    assert leaves(preview(client, red, scale="2", selections=brazil), NUTS) == (["15", "8"], [None, None])


@pytest.mark.parametrize("complete, mode, changes, needed", [
    (False, "custom", {"custom_factor": "3"}, "9"), (False, "normal", {}, "3/2"), (False, "fixed", {}, "3"),
    (True, "custom", {"custom_factor": "3"}, "9"), (True, "normal", {}, "3"), (True, "fixed", {}, "3")])
@pytest.mark.parametrize("shares", [({"quantity": "3"},), ({"quantity": "1"}, {"quantity": "2"})])
def test_a_batch_step_follows_the_cooks_own_factor(platform, shares, complete, mode, changes, needed):
    client = platform.register()
    red = recipe(client, "sauce", fixed_leaves(*shares, complete=complete))
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "200", identity="temp:left")]})
    left = (meal["document"]["components"][0]["id"],)
    chosen = choice(left, red, selections=scaled(red, "3 bay leaves", mode, **changes))
    dish = {**fixtures.dish_of(meal, component_choices=[chosen]), "id": "temp:0"}
    shown = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": [dish]}).json()
    (batch,) = shown["plan"]["dishes"][0]["batches"]
    needs_, steps = leaves(batch)
    assert needs_ == [needed] and sum(map(Fraction, steps)) == Fraction(needed)


def test_a_draft_step_is_unknown_when_its_foods_scale_apart(platform):
    client = platform.register()
    text = "1 tsp each cumin and coriander"
    red = recipe(client, "sauce", fixed_leaves({"quantity": "1"}, text=text))
    both = [r["id"] for r in red["document"]["ingredients"][1]["interpretation"]["requirements"]]
    chosen = {r["id"]: {"choice_id": r["choices"][0]["id"], "scale_mode": "custom", "custom_factor": "3"}
              for r in red["document"]["ingredients"][1]["interpretation"]["requirements"]}

    assert leaves(preview(client, red, scale="2", selections={both[0]: chosen[both[0]]}), text) == (["3", "1"], [None])
    assert leaves(preview(client, red, scale="2", selections=chosen), text) == (["3", "3"], ["3"])
    assert leaves(preview(client, red, scale="2"), text) == (["1", "1"], ["1"])


NUTS = "5 g brazil nuts and 5 g macadamias"


def nutty(*shares, text=NUTS, optional="line"):
    """Sauce with 10 g of nuts the cook may leave out. Without shares its graph is complete, which refuses a total here."""
    document = fixed_leaves(*shares or [{}], complete=not shares, text=text, scale_mode="proportional")
    document["engineering"]["totals"] = [{"ingredient_id": "temp:leaf", "quantity": "10", "unit": "g"}] if shares else []
    nuts = document["ingredients"][1]
    for part in [nuts] if optional == "line" else nuts["interpretation"]["requirements"]:
        part["optional"] = True
    return document


def left_out(recipe_, *foods, **changes):
    """Selections that omit these foods. `changes` adjust the first."""
    nuts = recipe_["document"]["ingredients"][1]["interpretation"]["requirements"]
    chosen = {r["id"]: {"choice_id": r["choices"][0]["id"], "included": False, "inclusion_explicit": True}
              for r in nuts if r["choices"][0]["food"] in foods}
    next(iter(chosen.values())).update(changes)
    return chosen


def nut_steps(plan):
    return [(i["omitted"], i["resolved_quantity"]) for i in plan["engineering_inputs"] if "nuts" in i["source_label"]]


@pytest.mark.parametrize("optional", ["line", "each food"])
@pytest.mark.parametrize("shares", [(), ({"quantity": "10"},), ({"quantity": "4"}, {"remainder": True}),
                                    ({"quantity": "4", "scale_mode": "fixed"}, {"remainder": True})])
def test_leaving_out_both_foods_omits_the_line_like_one_food(platform, shares, optional):
    """E08A1a-G1. Nothing else in the plan moves."""
    client = platform.register()
    two = recipe(client, "two", nutty(*shares, optional=optional))
    one = recipe(client, "one", nutty(*shares, text="10 g brazil nuts", optional=optional))
    for scale in ("2", "1/4"):
        both = preview(client, two, scale=scale, selections=left_out(two, "brazil nuts", "macadamias"))
        single = preview(client, one, scale=scale, selections=left_out(one, "brazil nuts"))
        assert nut_steps(both) == nut_steps(single) == [(True, None)] * max(len(shares), 1)

        def others(plan):
            return ([(r["food"], r["amount"], r["included"]) for r in plan["requirements"] if r["food"] == "tomatoes"],
                    [i["resolved_quantity"] for i in plan["engineering_inputs"] if i["source_label"] == "200 g tomatoes"],
                    [(r["status"], r["needed"]) for r in plan["stock_check"]["rows"] if r["food"] == "tomatoes"],
                    [(s["food"], s["shortfall"]) for s in plan["stock_check"]["suggestions"]])
        assert others(both) == others(single)
        assert [food for food, _ in others(both)[-1]] == ["tomatoes"]
        assert [r["status"] for r in both["stock_check"]["rows"] if r["food"] != "tomatoes"] == ["omitted"] * 2


def test_foods_left_out_at_different_factors_are_omitted_not_unknown(platform):
    client = platform.register()
    red = recipe(client, "sauce", nutty({"quantity": "10"}))
    chosen = left_out(red, "brazil nuts", "macadamias", scale_mode="custom", custom_factor="3")
    assert nut_steps(preview(client, red, scale="2", selections=chosen)) == [(True, None)]


@pytest.mark.parametrize("shares", [(), ({"quantity": "10"},), ({"quantity": "4"}, {"remainder": True}),
                                    ({"quantity": "10", "scale_mode": "fixed"},)])
def test_leaving_out_one_of_two_foods_makes_the_step_unknown(platform, shares):
    """E08A1a-G2. The line is not omitted, and its whole amount is no longer true."""
    client = platform.register()
    red = recipe(client, "sauce", stocked(client, nutty(*shares), "g"))
    unknown = [(False, None)] * max(len(shares), 1)
    plan = preview(client, red, scale="2", selections=left_out(red, "brazil nuts"))
    assert nut_steps(plan) == unknown
    needed = "5" if any("scale_mode" in share for share in shares) else "10"
    assert [(r["amount"]["value"], r["included"]) for r in plan["requirements"][1:]] == [(needed, False), (needed, True)]
    assert shopping(plan)[1] == [str(int(needed) - 1)]

    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "800", identity="temp:left")]})
    chosen = choice((meal["document"]["components"][0]["id"],), red, selections=left_out(red, "brazil nuts"))
    dishes = [{**fixtures.dish_of(red, factor="2", selections=left_out(red, "brazil nuts")), "id": "temp:0"},
              {**fixtures.dish_of(meal, component_choices=[chosen]), "id": "temp:1"}]
    shown = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": dishes}).json()["plan"]["dishes"]
    assert nut_steps(shown[0]) == nut_steps(shown[1]["batches"][0]) == unknown


def porridge(complete=True, oats=None, share=None, **first_line):
    """A 90 g bowl of oats and nuts. One action takes 60 g of it and the next takes the rest."""
    lines = [line("80 g oats", "temp:oats"), line("10 g nuts", "temp:nuts")]
    for each in lines:
        each["optional"] = True
    choices = lines[0]["interpretation"]["requirements"][0]["choices"]
    choices.append({**deepcopy(choices[0]), "food": "barley"})
    lines[0]["interpretation"].update(first_line)
    bowl = {"source": "output", "source_id": "temp:bowl"}
    return {"title": "Porridge", "ingredients": lines,
            "outputs": [{"id": "temp:porridge", "label": "Porridge", "yield": {"amount": "90", "unit": "g"}}],
            "steps": [{"id": "temp:" + name, "text": name} for name in ("soak", "stir", "top")],
            "engineering": {"complete": complete, "totals": [], "actions": [
                {"id": "soak", "step_id": "temp:soak", "label": "Soak",
                 "outputs": [{"id": "temp:bowl", "label": "Bowl", "quantity": "90", "unit": "g"}], "inputs": [
                     {"source": "ingredient", "source_id": "temp:oats", **(oats or {})},
                     {"source": "ingredient", "source_id": "temp:nuts"}]},
                {"id": "stir", "step_id": "temp:stir", "label": "Stir", "inputs": [{**bowl, "quantity": "60", **(share or {})}]},
                {"id": "top", "step_id": "temp:top", "label": "Top", "inputs": [{**bowl, "remainder": True}]}]}}


def result_shares(plan):
    return [i["resolved_quantity"] for i in plan["engineering_inputs"] if i["source"] == "output"]


def bowls(plan):
    """What the plan multiplies the yield by, and the shares of the bowl."""
    shares = result_shares(plan)
    assert bool(plan["changed_results"]) == (shares == [None, None])
    return plan["yield_scale"], shares


NOT_WORKED_OUT = (None, [None, None])


@pytest.mark.parametrize("document, scale, oats, expected", [
    ({}, "1", {}, ("1", ["60", "30"])),
    ({}, "2", {}, ("2", ["120", "60"])),
    ({"complete": False}, "2", {}, ("2", ["120", "60"])),
    ({}, "2", {"included": False, "inclusion_explicit": True}, NOT_WORKED_OUT),
    ({}, "1", {"included": False, "inclusion_explicit": True}, NOT_WORKED_OUT),
    ({"complete": False}, "2", {"included": False, "inclusion_explicit": True}, NOT_WORKED_OUT),
    ({}, "2", {"substitute": "millet", "explicit": True}, NOT_WORKED_OUT),
    ({}, "1", {"substitute": "millet", "explicit": True, "substitution_factor": "3/2"}, NOT_WORKED_OUT),
    ({}, "2", {"other": True, "explicit": True}, NOT_WORKED_OUT),
    ({}, "2", {"scale_mode": "custom", "custom_factor": "3"}, NOT_WORKED_OUT),
    ({}, "2", {"scale_mode": "custom", "custom_factor": "2"}, ("2", ["120", "60"])),
    ({}, "2", {"scale_mode": "fixed"}, NOT_WORKED_OUT),
    # The cook's own factor replaces the one the recipe's steps have.
    ({"oats": {"scale_mode": "fixed"}}, "2", {"scale_mode": "custom", "custom_factor": "2"}, ("2", ["120", "60"])),
    # What the recipe itself holds, for a line or for a share of the bowl.
    ({"oats": {"scale_mode": "fixed"}}, "2", {}, NOT_WORKED_OUT),
    ({"oats": {"scale_mode": "custom", "custom_factor": "3"}}, "1", {}, NOT_WORKED_OUT),
    # The bowl still holds 180 g, so what a fixed share takes and leaves is known.
    ({"share": {"scale_mode": "fixed"}}, "2", {}, (None, ["60", "120"])),
    ({"share": {"scale_mode": "fixed"}}, "1", {}, ("1", ["60", "30"])),
    # Lines nobody could read count, except at the recipe's own size.
    ({"unresolved": ["plus 1 tbsp for greasing"]}, "2", {}, NOT_WORKED_OUT),
    ({"unresolved": ["plus 1 tbsp for greasing"]}, "1", {}, ("1", ["60", "30"])),
    ({"requirements": []}, "2", {}, NOT_WORKED_OUT),
    ({"requirements": []}, "1", {}, ("1", ["60", "30"])),
])
def test_results_scale_only_with_the_whole_recipe(platform, document, scale, oats, expected):
    """E02A4-G5. Alone, as a dish and as a linked batch."""
    client = platform.register()
    made = recipe(client, "porridge", porridge(**document))
    chosen = {}
    if oats:
        asked = made["document"]["ingredients"][0]["interpretation"]["requirements"][0]
        pick = asked["choices"][1 if oats.get("other") else 0]["id"]
        chosen = {asked["id"]: {"choice_id": pick, **{k: v for k, v in oats.items() if k != "other"}}}
    plan = preview(client, made, scale=scale, selections=chosen)
    assert bowls(plan) == expected

    meal = recipe(client, "breakfast", {"title": "Breakfast", "components": [
        use(made, str(90 * Fraction(scale)), identity="temp:left")]})
    linked = choice((meal["document"]["components"][0]["id"],), made, selections=chosen)
    dishes = [{**fixtures.dish_of(made, factor=scale, selections=chosen), "id": "temp:0"},
              {**fixtures.dish_of(meal, component_choices=[linked]), "id": "temp:1"}]
    shown = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": dishes}).json()["plan"]["dishes"]
    assert bowls(shown[0]) == bowls(shown[1]["batches"][0]) == expected
    # A linked recipe's own changes do not alter how much of it the plan needs.
    assert shown[1]["yield_scale"] == "1"


@pytest.mark.parametrize("complete, change, water, sauce_", [
    (True, None, "300", "160"), (True, "pepper", "300", None), (True, "unread", "300", None),
    (True, "pasta", None, "160"), (True, "fixed share", "150", "160"),
    # Nobody knows where these go: the garnish has no action, and a draft may miss a link.
    (True, "parsley", None, None), (False, "pepper", None, None)])
def test_a_change_reaches_only_the_results_made_from_it(platform, complete, change, water, sauce_):
    """E02A4-G5. E02A4-A10 keeps 300 ml of pasta water at scale 2 beside a line nobody read."""
    client = platform.register()
    lines = [{**line(f"100 g {name}", "temp:" + name), "optional": True} for name in ("pasta", "pepper", "parsley")]
    if change == "unread":
        lines[1] = {"id": "temp:pepper", "text": "a grind of the pink one"}
    results = {"pasta": ("water", "150", "ml"), "pepper": ("sauce", "80", "g")}
    made = recipe(client, "pasta", {"title": "Pasta", "ingredients": lines,
        "steps": [{"id": "temp:do-" + name, "text": name} for name in (*results, "toss", "serve")],
        "engineering": {"complete": complete, "totals": [], "actions": [
            *({"id": name, "step_id": "temp:do-" + name, "label": name,
               "inputs": [{"source": "ingredient", "source_id": "temp:" + name}],
               "outputs": [{"id": "temp:" + output, "label": output, "quantity": quantity, "unit": unit}]}
              for name, (output, quantity, unit) in results.items()),
            {"id": "toss", "step_id": "temp:do-toss", "label": "toss", "outputs": [
                {"id": "temp:dish", "label": "dish", "quantity": "300", "unit": "g"}], "inputs": [
                {"source": "output", "source_id": "temp:water", "quantity": "150",
                 "scale_mode": "fixed" if change == "fixed share" else "proportional"},
                {"source": "output", "source_id": "temp:sauce", "quantity": "80"}]},
            {"id": "serve", "step_id": "temp:do-serve", "label": "serve", "inputs": [
                {"source": "output", "source_id": "temp:dish", "quantity": "300"}]}]}})
    asked = [each["interpretation"]["requirements"][0] for each in made["document"]["ingredients"]
             if each["text"] == f"100 g {change}"]
    plan = preview(client, made, scale="2", selections={
        each["id"]: {"choice_id": each["choices"][0]["id"], "included": False, "inclusion_explicit": True}
        for each in asked})
    assert result_shares(plan) == [water, sauce_, None if change else "600"]
    assert plan["yield_scale"] == (None if change else "2")


def test_a_change_reaches_a_result_whose_action_names_no_input(platform):
    client = platform.register()
    document = porridge()
    soak = document["engineering"]["actions"][0]
    document["steps"].insert(1, {"id": "temp:press", "text": "press"})
    document["engineering"]["actions"].insert(1, {
        "id": "press", "step_id": "temp:press", "label": "Press", "prerequisites": ["soak"], "outputs": soak.pop("outputs")})
    made = recipe(client, "porridge", document)
    assert bowls(preview(client, made, scale="2")) == ("2", ["120", "60"])
    asked = made["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    without = {asked["id"]: {"choice_id": asked["choices"][0]["id"], "included": False, "inclusion_explicit": True}}
    assert bowls(preview(client, made, scale="2", selections=without)) == NOT_WORKED_OUT


def test_shares_larger_than_their_result_are_not_worked_out(platform):
    """At half size the bowl holds 45 g, which cannot give a fixed 60 g."""
    client = platform.register()
    document = porridge(share={"scale_mode": "fixed"})
    document["engineering"]["actions"][2]["inputs"][0] = {"source": "output", "source_id": "temp:bowl", "quantity": "30"}
    made = recipe(client, "porridge", document)
    assert bowls(preview(client, made, scale="2")) == (None, ["60", "60"])
    assert bowls(preview(client, made, scale="1/2")) == NOT_WORKED_OUT


def test_the_cook_can_undo_the_recipes_own_factor(platform):
    client = platform.register()
    made = recipe(client, "porridge", porridge(oats={"scale_mode": "custom", "custom_factor": "3"}))
    assert bowls(preview(client, made)) == NOT_WORKED_OUT
    assert bowls(preview(client, made, selections=scaled(made, "80 g oats", "fixed"))) == ("1", ["60", "30"])


def test_a_required_food_beside_an_optional_one_cannot_be_left_out(platform):
    client = platform.register()
    document = nutty(optional="each food")
    document["ingredients"][1]["interpretation"]["requirements"][1]["optional"] = False
    red = recipe(client, "sauce", document)
    refused = client.post(plan_url(red) + "/preview", json={
        "base_revision": red["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [],
        "selections": left_out(red, "brazil nuts", "macadamias")})
    assert (refused.status_code, refused.json()["detail"]["message"]) == (422, "Only optional requirements can be omitted")


@pytest.mark.parametrize("shares", [(), ({"quantity": "10"},)])
def test_a_meal_batch_omits_a_line_with_both_foods_left_out(platform, shares):
    client = platform.register()
    red = recipe(client, "sauce", nutty(*shares))
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "200", identity="temp:left")]})
    left = (meal["document"]["components"][0]["id"],)
    chosen = choice(left, red, selections=left_out(red, "brazil nuts", "macadamias"))
    dish = {**fixtures.dish_of(meal, component_choices=[chosen]), "id": "temp:0"}
    shown = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": [dish]}).json()
    (batch,) = shown["plan"]["dishes"][0]["batches"]
    assert nut_steps(batch) == [(True, None)]


def test_a_fixed_choice_on_one_path_splits_the_batch(platform):
    client = platform.register()
    document = sauce({})
    del document["engineering"]
    red = recipe(client, "sauce", document)
    tart = pie(client, red)
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(red, "120", identity="temp:left"), use(tart, "1", "unit", identity="temp:pie")]})
    left, _, filling = paths(meal, tart)

    plan = preview(client, meal, component_choices=[
        choice(left, red, selections=scaled(red, "1 bay leaf", "fixed"))])

    assert batches(plan, red) == {(left,): ("120", "g", "3/10", {"tomatoes": "60", "bay leaf": "1"}),
                                  (filling,): ("80", "g", "1/5", {"tomatoes": "40", "bay leaf": "1/5"})}


def custom_dinner(client, factor, quantity, complete):
    """A sauce whose bay leaf is scaled by the recipe's own factor, used directly and in a pie."""
    document = sauce({"scale_mode": "custom", "custom_factor": factor, **({"quantity": quantity} if quantity else {})})
    document["engineering"]["complete"] = complete
    red = recipe(client, "sauce", document)
    tart = pie(client, red)
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(red, "120", identity="temp:left"), use(tart, "1", "unit", identity="temp:pie")]})
    left, _, filling = paths(meal, tart)
    return red, meal, (left, filling)


# A recipe may hold a factor that a cook could not type: 0, above 1000 or over 20 characters.
@pytest.mark.parametrize("factor, counted", [("3", "3"), ("0", "0"), ("1001", "1001"),
                                             ("1.000000001", "1000000001/1000000000")])
@pytest.mark.parametrize("quantity, complete", [("1", True), (None, True), ("1", False), (None, False)])
def test_custom_scale_waits_for_review(platform, quantity, complete, factor, counted):
    client = platform.register()
    red, meal, both = custom_dinner(client, factor, quantity, complete)

    waiting = view(client, meal)
    leaf = next(i for b in waiting["batches"] for i in b["inputs"] if i["food"] == "bay leaf")
    assert leaf["pending"] == "custom_scale" and leaf["amount"] is None and leaf["display"] is None
    assert leaf["proposed"]["amount"]["value"] == counted and leaf["set_by_recipe"]
    assert waiting["expansion"] == {"complete": False, "problem": None}

    # The panel confirms the selection it was shown.
    selection = {leaf["requirement_id"]: leaf["selection"]}
    plan = saved(client, meal, 0, [choice(p, red, selections=selection) for p in both])
    together = tuple(sorted(both))
    assert batches(plan, red)[together][3] == {"tomatoes": "100", "bay leaf": counted}
    assert plan["expansion"]["complete"]
    assert batches(view(client, meal), red)[together][3]["bay leaf"] == counted


def bay(plan):
    return next(i for b in plan["batches"] for i in b["inputs"] if "bay" in i["original"])


@pytest.mark.parametrize("complete", [True, False])
@pytest.mark.parametrize("mode, changes, counted", [
    ("normal", {}, "3"), ("fixed", {}, "1"), ("custom", {"custom_factor": "5"}, "5")])
def test_the_cooks_factor_wins_over_the_recipes_in_a_batch(platform, complete, mode, changes, counted):
    """E04B-D5. As in the recipe's own plan."""
    client = platform.register()
    red, meal, both = custom_dinner(client, "3", None, complete)
    chosen = scaled(red, "1 bay leaf", mode, **changes)
    alone = preview(client, red, selections=chosen)
    assert next(r["amount"]["value"] for r in alone["requirements"] if r["food"] == "bay leaf") == counted

    plan = saved(client, meal, 0, [choice(p, red, selections=chosen) for p in both])

    for shown in (plan, view(client, meal)):
        assert batches(shown, red)[tuple(sorted(both))][3] == {"tomatoes": "100", "bay leaf": counted}
        assert shown["expansion"]["complete"]
        assert (bay(shown)["recipe_scaling"], bay(shown)["set_by_recipe"]) == (True, mode == "normal")


def test_uses_with_different_factors_make_their_own_batches(platform):
    client = platform.register()
    red, meal, (left, filling) = custom_dinner(client, "3", None, True)
    plan = preview(client, meal, component_choices=[
        choice(left, red, selections=scaled(red, "1 bay leaf", "custom", custom_factor="5")),
        choice(filling, red, selections=scaled(red, "1 bay leaf", "normal"))])
    assert [batches(plan, red)[(path,)][3]["bay leaf"] for path in (left, filling)] == ["5", "3"]


def test_the_cooks_factor_wins_in_a_meal_and_its_steps(platform):
    client = platform.register()
    red = recipe(client, "sauce", stocked(client, fixed_leaves({"quantity": "3", **TRIPLE}, complete=True)))
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "400", identity="temp:left")]})
    left = (meal["document"]["components"][0]["id"],)
    five = choice(left, red, selections=scaled(red, "3 bay leaves", "custom", custom_factor="5"))
    dish = {**fixtures.dish_of(meal, component_choices=[five]), "id": "temp:0"}
    dinner_ = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": [dish]}).json()["plan"]
    assert leaves(dinner_["dishes"][0]["batches"][0]) == (["15"], ["15"])


@pytest.mark.parametrize("leaf, complete, default, normal", [
    # A complete graph keeps the amount it states, so "normal" is the recipe's own amount.
    ({"scale_mode": "fixed", "quantity": "1"}, True, (True, True, "1"), (True, True, "1")),
    # Otherwise "normal" is the batch scale, which is the cook's choice.
    ({"scale_mode": "fixed"}, True, (False, True, "1"), (False, False, "1/2")),
    ({"scale_mode": "fixed"}, False, (False, True, "1"), (False, False, "1/2")),
    ({"scale_mode": "fixed", "quantity": "1"}, False, (False, True, "1"), (False, False, "1/2")),
])
def test_a_batch_says_whether_the_recipe_or_the_cook_scales_a_line(platform, leaf, complete, default, normal):
    client = platform.register()
    document = sauce(leaf)
    document["engineering"]["complete"] = complete
    red = recipe(client, "sauce", document)
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "200", identity="temp:left")]})
    left = (meal["document"]["components"][0]["id"],)

    def shown(mode=None, **changes):
        selections = scaled(red, "1 bay leaf", mode, **changes) if mode else {}
        found = bay(preview(client, meal, component_choices=[choice(left, red, selections=selections)]))
        return found["recipe_scaling"], found["set_by_recipe"], found["amount"]["value"]

    assert shown() == shown("fixed") == default
    assert shown("normal") == normal
    assert shown("custom", custom_factor="5") == (default[0], False, "5")


@pytest.mark.parametrize("shares, complete, recipes", [
    (({"quantity": "1", "scale_mode": "fixed"}, {"quantity": "2", **TRIPLE}), False, True),
    (({"quantity": "1", "scale_mode": "fixed"}, {"quantity": "2", **TRIPLE}), True, True),
    (({"quantity": "1", "scale_mode": "custom", "custom_factor": "2"}, {"quantity": "2", **TRIPLE}), False, True),
    # A remainder does not say how much it takes, so the line follows the batch.
    (({"quantity": "1", "scale_mode": "fixed"}, {"remainder": True, **TRIPLE}), True, False),
    # A share on the batch scale moves the line with it.
    (({"quantity": "1", "scale_mode": "proportional"}, {"quantity": "2", **TRIPLE}), True, False),
])
def test_only_steps_that_hold_a_line_make_it_the_recipes(platform, shares, complete, recipes):
    """`set_by_recipe` means that a batch of any size gives the line the same amount."""
    client = platform.register()
    red = recipe(client, "sauce", fixed_leaves(*shares, complete=complete))
    found = []
    for scale in ("1/2", "2"):
        meal = recipe(client, "dinner-" + scale, {"title": "Dinner", "components": [
            use(red, str(400 * Fraction(scale)), identity="temp:left")]})
        left = (meal["document"]["components"][0]["id"],)
        plan = preview(client, meal, component_choices=[choice(left, red, selections=scaled(red, "3 bay leaves", "normal"))])
        found.append(bay(plan))
    assert (found[0]["amount"] == found[1]["amount"]) is recipes
    assert all(each["set_by_recipe"] is recipes for each in found)


PROPORTIONAL = {"scale_mode": "proportional"}


@pytest.mark.parametrize("complete", [False, True])
@pytest.mark.parametrize("shares, recipes", [
    (({"quantity": "1", **TRIPLE}, {"quantity": "2", **PROPORTIONAL}), True),
    (({"quantity": "1"}, {"quantity": "2", **PROPORTIONAL}), True),
    # This one meets the cooking scale at 2, and only there.
    (({"quantity": "1", "scale_mode": "custom", "custom_factor": "2"}, {"quantity": "2", **PROPORTIONAL}), True),
    (({"quantity": "3", **TRIPLE},), True),
    (({"quantity": "3"},), True),
    # A remainder does not say how much it takes, so the line follows the scale.
    (({"quantity": "1"}, {"remainder": True, **PROPORTIONAL}), False),
    (({"quantity": "3", **PROPORTIONAL},), False),
])
def test_the_first_scaling_choice_says_what_it_does(platform, shares, recipes, complete):
    """E04B-G8. "Use cooking scale" and "Use batch scale" are only for a line that gets that scale at every size."""
    client = platform.register()
    red = recipe(client, "sauce", fixed_leaves(*shares, complete=complete))
    normal = scaled(red, "3 bay leaves", "normal")

    def alone(scale):
        plan = preview(client, red, scale=scale, selections=normal)
        return next(r for r in plan["requirements"] if r["original"] == "3 bay leaves")

    def linked(scale):
        meal = recipe(client, "dinner-" + scale, {"title": "Dinner", "components": [
            use(red, str(400 * Fraction(scale)), identity="temp:left")]})
        left = (meal["document"]["components"][0]["id"],)
        return bay(preview(client, meal, component_choices=[choice(left, red, selections=normal)]))

    def says(shown):
        """What each size reads, which must match how the amounts move."""
        sizes = {scale: shown(scale) for scale in ("1/2", "2", "3")}
        follows = all(Fraction(each["amount"]["value"]) == 3 * Fraction(scale) for scale, each in sizes.items())
        assert {each["recipe_scaling"] for each in sizes.values()} == {not follows}
        return not follows

    assert says(alone) is recipes
    # In a batch, "normal" replaces a line that a draft holds fixed. See E04B-D5.
    assert says(linked) is (recipes and (complete or shares != ({"quantity": "3"},)))


def test_what_the_panel_says_about_a_line_is_not_part_of_a_dinners_fingerprint(platform):
    """A list made before these fields existed is still found by its fingerprint."""
    client = platform.register()
    red, meal, _ = custom_dinner(client, "3", None, True)
    dish = {**fixtures.dish_of(meal), "id": "temp:0"}
    dinner_ = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": [dish]}).json()["plan"]
    told = ("recipe_scaling", "changed_results", "yield_scale")
    assert all(name in json.dumps(dinner_) for name in told)
    assert not any(name in json.dumps(meal_plan._facts(dinner_)) for name in told)


def primes_below(limit):
    for n in range(limit, 1, -1):
        if all(n % d for d in range(2, int(n ** 0.5) + 1)):
            yield n


# The second case is also far over 1000 batches, which must not be checked first.
@pytest.mark.parametrize("numerator, extra", [("1", []), ("999999999", ["500000"])])
def test_a_total_too_precise_to_write_is_a_batch_problem(platform, numerator, extra):
    client = platform.register()
    red = recipe(client, "sauce", sauce())
    primes = primes_below(999_999_999)
    parts = []
    for n in range(5):
        tart = recipe(client, f"pie-{n}", {"title": "Pie",
            "outputs": [{"label": "Pie", "yield": {"amount": "1", "unit": "unit"}}],
            "components": [use(red, f"{numerator}/{next(primes)}", identity=f"temp:{i}") for i in range(100)]})
        parts.append(use(tart, "1", "unit", identity=f"temp:{n}"))
    parts += [use(red, amount, identity=f"temp:extra-{n}") for n, amount in enumerate(extra)]
    meal = recipe(client, "dinner", {"title": "Dinner", "ingredients": [line("250 g flour", "temp:flour")],
                                     "components": parts})

    plan = view(client, meal)

    batch = next(b for b in plan["batches"] if b["recipe_id"] == red["id"])
    assert (batch["problem"], batch["total"], batch["scale"], batch["inputs"]) == ("scale_limit", None, None, [])
    assert [item["food"] for item in plan["requirements"]] == ["flour"]
    assert saved(client, meal, 0, [])["expansion"] == {"complete": False, "problem": None}


def two_pies(client):
    red = recipe(client, "sauce", sauce())
    tart = pie(client, red, yield_="2")
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(tart, "1", "unit", identity="temp:a"), use(tart, "1", "unit", identity="temp:b")]})
    a, b = ((entry["id"],) for entry in meal["document"]["components"])
    inner = tart["document"]["components"][0]["id"]
    return red, tart, meal, a, b, (*a, inner), (*b, inner)


def test_a_shared_parent_batch_passes_its_need_on_once(platform):
    client = platform.register()
    red, tart, meal, a, b, a_sauce, b_sauce = two_pies(client)
    once = ("80", "g", "1/5", {"tomatoes": "40", "bay leaf": "1"})

    plan = view(client, meal)
    assert batches(plan, tart) == {tuple(sorted([a, b])): ("2", "unit", "1", {"flour": "250"})}
    assert batches(plan, red) == {tuple(sorted([a_sauce, b_sauce])): once}

    plan = preview(client, meal, component_choices=[choice(a, tart, separate=True)])
    assert batches(plan, tart) == {(p,): ("1", "unit", "1/2", {"flour": "125"}) for p in (a, b)}
    assert batches(plan, red) == {tuple(sorted([a_sauce, b_sauce])): once}

    plan = preview(client, meal, component_choices=[choice(a_sauce, red, separate=True)])
    assert batches(plan, tart) == {(p,): ("1", "unit", "1/2", {"flour": "125"}) for p in (a, b)}
    assert batches(plan, red) == {
        (p,): ("40", "g", "1/10", {"tomatoes": "20", "bay leaf": "1"}) for p in (a_sauce, b_sauce)}


def needs(plan):
    """The plan's own requirements and every batch input, added by food."""
    found = {}
    for item in [*plan["requirements"], *(i for b in plan["batches"] for i in b["inputs"])]:
        found[item["food"]] = found.get(item["food"], 0) + Fraction(item["amount"]["value"])
    return found


def test_a_promoted_child_expands_like_a_linked_one(platform):
    client = platform.register()
    document = lasagna()
    for index, entry in enumerate(document["ingredients"]):
        document["ingredients"][index] = {**line(entry["text"], entry["id"]), "group": entry["group"]}
    parent = recipe(client, document=document)
    before = needs(view(client, parent))

    _, parent, child = promoted(client, parent)
    plan = view(client, parent)

    assert needs(plan) == before == {"butter": 100, "tomatoes": 400, "pasta": 250}
    assert [batch["recipe_id"] for batch in plan["batches"]] == [child["id"]]
    assert plan["expansion"]["complete"]


def test_linked_needs_stay_out_of_stock_and_groceries(platform):
    client = platform.register()
    red = recipe(client, "sauce", sauce())
    meal = recipe(client, "dinner", {"title": "Dinner", "ingredients": [line("250 g pasta", "temp:pasta")],
                                     "components": [use(red, "200")]})
    before = rows(platform, "SELECT * FROM stock_balances"), rows(platform, "SELECT * FROM stock_changes")

    plan = saved(client, meal, 0, [])
    draft = client.post(plan_url(meal) + "/groceries", json={"operation_id": "draft", "version": plan["version"]})

    assert draft.status_code == 201, draft.text
    assert [r["food"] for r in plan["requirements"]] == ["pasta"]
    assert [r["food"] for r in plan["stock_check"]["rows"]] == ["pasta"]
    assert [entry["food"] for entry in draft.json()["lines"]] == ["pasta"]
    assert [i["food"] for i in plan["batches"][0]["inputs"]] == ["tomatoes", "bay leaf"]
    assert (rows(platform, "SELECT * FROM stock_balances"), rows(platform, "SELECT * FROM stock_changes")) == before


def test_changed_child_blocks_until_approved(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, baked, filling = paths(meal, tart)
    newer = reyield(client, red, "200")
    before = stored(platform)

    for plan in (view(client, meal), preview(client, meal)):
        for path in (left, filling):
            entry = used(plan, path)
            assert entry["flags"] == ["changed"] and entry["batch_id"] is None and entry["demand"] is None
            assert entry["revision_id"] == entry["pinned_revision_id"] == red["revision_id"]
            assert entry["reviewed"]["output"]["yield"] == {"amount": "400", "unit": "g"}
            assert entry["current"]["output"]["yield"] == {"amount": "200", "unit": "g"}
        assert batches(plan, red) == {} and batches(plan, tart) == {(baked,): ("1", "unit", "1", {"flour": "250"})}
        assert not plan["expansion"]["complete"]

    one = preview(client, meal, component_choices=[choice(left, newer)])
    assert batches(one, red) == {(left,): ("120", "g", "3/5", {"tomatoes": "120", "bay leaf": "1"})}
    assert used(one, filling)["flags"] == ["changed"]

    both = preview(client, meal, component_choices=[choice(left, newer), choice(filling, newer)])
    assert batches(both, red) == {
        tuple(sorted([left, filling])): ("200", "g", "1", {"tomatoes": "200", "bay leaf": "1"})}
    assert used(both, left)["flags"] == [] and used(both, left)["revision_id"] == newer["revision_id"]

    later = view(client, meal)
    assert later["version"] == 0 and later["component_choices"] == [] and batches(later, red) == {}
    assert stored(platform) == before


def test_confirmed_choice_survives_reopen(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    newer = reyield(client, red, "200")

    plan = saved(client, meal, 0, [choice(left, newer), choice(filling, newer)])

    expected = [{"path": list(p), "revision_id": newer["revision_id"], "output_id": "", "separate": False,
                 "selections": {}, "measurement_context": ""} for p in sorted([left, filling])]
    for entry in expected:
        entry["output_id"] = red["document"]["outputs"][0]["id"]
    data = json.loads(rows(platform, "SELECT data FROM cook_plans")[0][0])
    assert data == {"scale": "1", "selections": {}, "checked": [], "component_choices": expected}
    for reader in (client, platform.login()):
        reopened = view(reader, meal)
        assert reopened["version"] == plan["version"] and reopened["revision_id"] == meal["revision_id"]
        assert reopened["component_choices"] == expected
        entry = used(reopened, left)
        assert (entry["pinned_revision_id"], entry["revision_id"]) == (red["revision_id"], newer["revision_id"])
        assert entry["demand"] == "120" and entry["flags"] == []
        assert entry["batch_id"] == used(reopened, filling)["batch_id"] is not None
        assert batches(reopened, red)[tuple(sorted([left, filling]))][3]["tomatoes"] == "200"
        assert reopened["batches"] == plan["batches"]


def test_child_changes_again_before_plan_save(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    r2 = reyield(client, red, "200")
    working = [choice(left, r2), choice(filling, r2)]
    assert preview(client, meal, component_choices=working)["expansion"]["complete"]
    r3 = reyield(client, r2, "100")
    before = stored(platform)

    response = confirm(client, meal, 0, working)

    assert response.status_code == 409, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "linked_recipe_changed"
    assert detail["paths"] == [list(p) for p in sorted([left, filling])]
    assert stored(platform) == before
    again = preview(client, meal, component_choices=working)
    entry = used(again, left)
    assert entry["flags"] == ["changed"] and batches(again, red) == {}
    assert entry["reviewed"]["output"]["yield"]["amount"] == "200"
    assert entry["current"]["output"]["yield"]["amount"] == "100"

    plan = saved(client, meal, 0, [choice(left, r3), choice(filling, r3)])
    assert batches(plan, red) == {
        tuple(sorted([left, filling])): ("200", "g", "2", {"tomatoes": "400", "bay leaf": "1"})}


def test_a_confirmed_pin_stays_saveable_after_the_child_moves_on(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    r2 = reyield(client, red, "200")
    working = [choice(left, r2), choice(filling, r2)]
    first = saved(client, meal, 0, working)
    reyield(client, r2, "100")

    assert used(view(client, meal), left)["flags"] == ["changed"]
    second = saved(client, meal, first["version"], first["component_choices"], "checks", checked=[])
    third = saved(client, meal, second["version"], working, operation="repeat")

    assert second["component_choices"] == third["component_choices"] == first["component_choices"]
    assert used(third, left)["revision_id"] == r2["revision_id"] and used(third, left)["flags"] == ["changed"]


def test_failed_confirmation_leaves_nothing(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    newer = reyield(client, red, "200")
    working = [choice(left, newer), choice(filling, newer)]
    before = stored(platform)

    with fail_after_write(platform.app.state.engine), pytest.raises(Exception):
        confirm(client, meal, 0, working)

    assert stored(platform) == before
    assert saved(client, meal, 0, working)["expansion"]["complete"]


def test_review_leaves_parent_and_cooks_unchanged(platform):
    client = platform.register()
    red = recipe(client, "sauce", sauce())
    meal = recipe(client, "dinner", {"title": "Dinner", "ingredients": [line("250 g pasta", "temp:pasta")],
                                     "components": [use(red, "200")]})
    path = (meal["document"]["components"][0]["id"],)
    plan = saved(client, meal, 0, [], operation="plan")
    body = {"version": plan["version"], "base_revision": plan["revision_id"],
            "choices": {r["requirement_id"]: [r["choice_id"], r["food_id"]] for r in plan["stock_check"]["rows"]}}
    reviews = [client.post(f"/api/recipes/{meal['id']}/cook-reviews", json={"operation_id": name, **body})
               for name in ("finished", "pending")]
    assert [r.status_code for r in reviews] == [201, 201], reviews[0].text
    done = client.post("/api/cook-records", json={
        "operation_id": "cooked", "review_id": reviews[0].json()["id"], "deduct": False})
    assert done.status_code in (200, 201), done.text
    cooks = rows(platform, "SELECT * FROM cook_records"), rows(platform, "SELECT * FROM cook_reviews")
    newer = reyield(client, red, "200")

    preview(client, meal, plan["version"], component_choices=[choice(path, newer)])
    saved(client, meal, plan["version"], [choice(path, newer)])

    assert (rows(platform, "SELECT * FROM cook_records"), rows(platform, "SELECT * FROM cook_reviews")) == cooks
    assert as_saved(client.get("/api/recipes/" + meal["id"]).json()) == meal
    old = client.get(f"/api/recipes/{red['id']}/history").json()["revisions"][-1]
    assert old["id"] == red["revision_id"] and old["document"] == red["document"]


def test_changing_the_scale_carries_the_choices_sent(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    body = {"operation_id": "old", "base_revision": meal["revision_id"], "version": 0, "scale": "1",
            "component_choices": [], "selections": {}, "checked": []}
    first = client.put(plan_url(meal), json=body)
    assert first.status_code == 200, first.text
    fingerprint = fixtures.request_hash("cook_plan.save", {
        key: value for key, value in body.items() if key != "operation_id"}, recipe_id=meal["id"])
    assert rows(platform, "SELECT payload_hash FROM operations WHERE operation_id='old'") == [(fingerprint,)]
    assert client.put(plan_url(meal), json=body).json() == first.json()

    newer = reyield(client, red, "200")
    chosen = saved(client, meal, first.json()["version"], [choice(left, newer), choice(filling, newer)], "choose")
    kept = saved(client, meal, chosen["version"], chosen["component_choices"], "scale", scale="2")
    assert kept["component_choices"] == chosen["component_choices"]
    # The reply shows the linked recipes' batches, so removing any of them must erase it.
    about = json.loads(rows(platform, "SELECT about FROM operations WHERE operation_id='scale'")[0][0])
    assert about == sorted({meal["id"], tart["id"], red["id"]})
    assert batches(kept, red)[tuple(sorted([left, filling]))][3]["tomatoes"] == "400"

    cleared = saved(client, meal, kept["version"], [], "clear")
    assert cleared["component_choices"] == [] and used(cleared, left)["flags"] == ["changed"]
    assert "component_choices" not in json.loads(rows(platform, "SELECT data FROM cook_plans")[0][0])


def test_lost_confirmation_replays(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    r2 = reyield(client, red, "200")
    working = [choice(left, r2), choice(filling, r2)]
    first = saved(client, meal, 0, working)
    saved(client, meal, first["version"], [], "clear")
    reyield(client, r2, "100")

    replay = saved(client, meal, 0, working)
    assert replay == {**first, "id": meal["id"]}
    assert confirm(client, meal, 0, [choice(left, r2)]).status_code == 409


def test_discard_and_other_actors_do_not_share_approval(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    newer = reyield(client, red, "200")
    other = platform.register("bob")
    with platform.app.state.engine.begin() as db:
        db.exec_driver_sql("""UPDATE users SET household_id =
            (SELECT household_id FROM users WHERE username='alice') WHERE username='bob'""")
    plan = saved(client, meal, 0, [choice(left, newer), choice(filling, newer)])

    theirs = view(other, meal)
    assert theirs["component_choices"] == [] and used(theirs, left)["flags"] == ["changed"]
    discarded = client.request("DELETE", plan_url(meal), json={"operation_id": "discard", "version": plan["version"]})
    assert discarded.status_code == 200, discarded.text
    mine = view(client, meal)
    assert mine["component_choices"] == [] and used(mine, left)["flags"] == ["changed"]


def test_confirmed_revision_blocks_purge(platform):
    client = platform.register()
    red = recipe(client, "sauce", sauce())
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "200")]})
    path = (meal["document"]["components"][0]["id"],)
    url = f"/api/recipes/{red['id']}/dependencies"
    assert "dependent_cooking_plan_count" not in client.get(url).json()
    saved(client, meal, 0, [choice(path, red, separate=True)])

    found = client.get(url).json()

    assert found["dependent_cooking_plan_count"] == 1
    gone = lifecycle(client, red, "archive")
    refused = client.post(f"/api/recipes/{red['id']}/purge", json={
        "operation_id": "purge", "base_revision": gone["revision_id"],
        "preview_digest": fixtures.purge_preview(client, f"/api/recipes/{red['id']}")["preview_digest"]})
    assert refused.status_code == 409, refused.text


def test_foreign_and_invalid_choices_change_nothing(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, baked, filling = paths(meal, tart)
    other = platform.register("bob")
    theirs = recipe(other, "theirs", sauce())
    their_food = food(other)["id"]
    tomatoes = requirement(red, "200 g tomatoes")
    before = stored(platform)

    def selecting(**changes):
        return choice(left, red, selections={tomatoes[0]: {"choice_id": tomatoes[1], **changes}})

    refused = {
        422: [[choice(["nope"], red)], [choice([*left, "nope"], red)], [choice(left, red)] * 2,
              [choice(left, red, output="nope")], [choice(left, red, selections={"nope": {"choice_id": "x"}})],
              [selecting(choice_id="nope")], [choice((*left, *filling), red)], [choice([], red)],
              [choice(["x"] * 21, red)], [choice(left, red, measurement_context="x" * 301)]],
        404: [[choice(left, theirs)], [choice(left, tart)],
              [selecting(explicit=True, stock_food_id=their_food)]],
    }
    for status, cases in refused.items():
        for case in cases:
            for response in (confirm(client, meal, 0, case), client.post(plan_url(meal) + "/preview", json={
                    "base_revision": meal["revision_id"], "version": 0, "scale": "1", "selections": {},
                    "checked": [], "component_choices": case})):
                assert response.status_code == status, (case, response.text)
    assert other.get(plan_url(meal)).status_code == 404
    assert confirm(other, meal, 0, []).status_code == 404
    signed_out = platform.client()
    assert signed_out.get(plan_url(meal)).status_code == 401
    assert confirm(signed_out, meal, 0, []).status_code == 401
    assert signed_out.post(plan_url(meal) + "/preview", json={}).status_code == 401
    assert stored(platform) == before


def test_stale_plan_version_is_refused(platform):
    client = platform.register()
    _, _, meal = dinner(client)
    saved(client, meal, 0, [])

    assert confirm(client, meal, 0, [], "stale").status_code == 409


def test_two_devices_confirm_once(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    newer = reyield(client, red, "200")
    working = [choice(left, newer), choice(filling, newer)]
    second = platform.login()

    a, b = race_writes(platform.app.state.engine,
                       lambda: confirm(client, meal, 0, working), lambda: confirm(second, meal, 0, working))

    assert [a.status_code, b.status_code] == [200, 200] and a.json() == b.json()
    assert len(rows(platform, "SELECT * FROM cook_plans")) == 1 and len(choice_events(platform)) == 2


def test_confirmation_is_observed_once_per_path(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, _, filling = paths(meal, tart)
    first = saved(client, meal, 0, [choice(left, red), choice(filling, red)], "defaults")
    assert choice_events(platform) == []
    newer = reyield(client, red, "200")
    preview(client, meal, first["version"], component_choices=[choice(left, newer)])
    assert choice_events(platform) == []

    working = [choice(left, newer), choice(filling, red)]
    second = saved(client, meal, first["version"], working, "approve")
    saved(client, meal, first["version"], working, "approve")
    third = saved(client, meal, second["version"], working, "again")
    saved(client, meal, third["version"], [], "clear")

    events = choice_events(platform)
    assert [(e["action"], e["choice"], e["source"], e["revision"]) for e in events] == [
        ("cook.component", "deliberate", meal["id"], meal["revision_id"])] * 2
    assert [json.loads(e["context"]["path"]) for e in events] == [list(left)] * 2
    assert json.loads(events[0]["result"])["revision_id"] == newer["revision_id"]
    assert events[1]["result"] == "default"


def test_confirmed_choices_survive_restart_and_staged_restore(tmp_path):
    source = tmp_path / "platform.sqlite"
    with installation(source) as first:
        client = first.register()
        red, tart, meal = dinner(client)
        left, _, filling = paths(meal, tart)
        newer = reyield(client, red, "200")
        plan = saved(client, meal, 0, [choice(left, newer), choice(filling, newer)])
    target = tmp_path / "restored.sqlite"
    restore_backup(source, target)
    for path in (source, target):
        with installation(path) as again:
            reopened = view(again.login(), meal)
            assert reopened["component_choices"] == plan["component_choices"]
            assert reopened["batches"] == plan["batches"]
            assert len(rows(again, "SELECT * FROM cook_plans")) == 1


def test_unlinked_and_unknown_yields_stay_unresolved(platform):
    client = platform.register()
    unknown = sauce()
    del unknown["outputs"][0]["yield"]
    vague = recipe(client, "vague", unknown)
    red = recipe(client, "sauce", sauce())
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(vague, "100", identity="temp:vague"), {"id": "temp:loose", "label": "Loose", "amount": "1", "unit": "g"},
        use(red, "100", identity="temp:zero")]})
    no_yield, loose, zero = ((entry["id"],) for entry in meal["document"]["components"])
    # A save refuses a zero yield, so only SQL can leave one behind.
    document = deepcopy(red["document"])
    document["outputs"][0]["yield"]["amount"] = "0"
    with platform.app.state.engine.begin() as db:
        db.exec_driver_sql("DROP TRIGGER immutable_revision_update")
        db.exec_driver_sql("UPDATE revisions SET document=? WHERE id=?", (json.dumps(document), red["revision_id"]))

    plan = view(client, meal)

    assert [used(plan, p)["flags"] for p in (no_yield, loose, zero)] == [
        ["unknown_yield"], ["unlinked"], ["unknown_yield"]]
    assert plan["batches"] == [] and not plan["expansion"]["complete"]
    assert all(used(plan, p)["demand"] is None and used(plan, p)["batch_id"] is None for p in (no_yield, loose, zero))


def mixed(client, unit="ml", yield_unit="g", food_id=None):
    """200 g of sauce and a second use measured in another unit."""
    document = sauce()
    document["outputs"][0]["yield"]["unit"] = yield_unit
    if food_id:
        document["outputs"][0]["food_id"] = food_id
    red = recipe(client, "sauce", document)
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(red, "120", yield_unit, identity="temp:a"), use(red, "80", unit, identity="temp:b")]})
    a, b = ((entry["id"],) for entry in meal["document"]["components"])
    return red, meal, a, b


def evidence(client, item, operation="evidence", basis="consumption", source="1", target="1.05", context="warm"):
    response = client.post("/api/measurements/evidence", json={
        "operation_id": operation, "food": item["name"], "food_id": item["id"], "basis": basis,
        "from_amount": {"value": source, "unit": "ml"}, "to_amount": {"value": target, "unit": "g"},
        "convention": "us_customary", "context": context, "source": "kitchen scale",
        "certainty": "exact", "provenance": "measured"})
    assert response.status_code == 200, response.text


def test_incompatible_units_block_the_batch(platform):
    client = platform.register()
    item = food(client, "Fixture sauce")
    red, meal, a, b = mixed(client, food_id=item["id"])

    plan = view(client, meal)

    assert used(plan, b)["flags"] == ["incompatible"] and used(plan, b)["demand"] is None
    assert used(plan, a)["flags"] == [] and used(plan, a)["demand"] == "120"
    batch = plan["batches"][0]
    assert batch["batch_id"] == used(plan, a)["batch_id"] == used(plan, b)["batch_id"]
    assert (batch["problem"], batch["total"], batch["scale"], batch["inputs"]) == ("incompatible", None, None, [])
    assert not plan["expansion"]["complete"]
    # A substitution factor on a child ingredient never converts the sum.
    tomatoes = scaled(red, "200 g tomatoes", "normal", substitute="passata", substitution_factor="2", explicit=True)
    plan = preview(client, meal, component_choices=[choice(p, red, selections=tomatoes) for p in (a, b)])
    assert plan["batches"][0]["problem"] == "incompatible"
    # Separating the use that cannot convert releases the other.
    plan = preview(client, meal, component_choices=[choice(b, red, separate=True)])
    assert batches(plan, red)[(a,)][2] == "3/10" and batches(plan, red)[(b,)][0] is None


@pytest.mark.parametrize("unit, yield_unit", [("g", "ml"), ("ml", "g")])
def test_one_way_evidence_is_not_reversed(platform, unit, yield_unit):
    client = platform.register()
    item = food(client, "Fixture sauce")
    evidence(client, item, basis="usable", source="1000", target="900")
    red, meal, a, b = mixed(client, unit, yield_unit, item["id"])

    plan = preview(client, meal, component_choices=[choice(b, red, measurement_context="warm")])

    assert used(plan, b)["flags"] == ["incompatible"] and plan["batches"][0]["total"] is None


def test_approving_a_revision_without_compatible_units_stays_unresolved(platform):
    client = platform.register()
    red = recipe(client, "sauce", sauce())
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "200")]})
    path = (meal["document"]["components"][0]["id"],)
    newer = reyield(client, red, "200", "ml")

    plan = preview(client, meal, component_choices=[choice(path, newer)])

    assert used(plan, path)["flags"] == ["incompatible"]
    assert plan["batches"][0]["problem"] == "incompatible" and plan["batches"][0]["inputs"] == []


def test_measured_evidence_converts_a_demand(platform):
    client = platform.register()
    item = food(client, "Fixture sauce")
    evidence(client, item)
    red, meal, a, b = mixed(client, food_id=item["id"])
    assert view(client, meal)["batches"][0]["problem"] == "incompatible"

    plan = preview(client, meal, component_choices=[choice(b, red, measurement_context="warm")])

    assert used(plan, b)["demand"] == "84" and used(plan, b)["flags"] == []
    assert batches(plan, red) == {tuple(sorted([a, b])): ("204", "g", "51/100", {"tomatoes": "102", "bay leaf": "1"})}


def test_archived_child_is_readable_but_cannot_expand(platform):
    client = platform.register()
    red, tart, meal = dinner(client)
    left, baked, filling = paths(meal, tart)
    original = view(client, meal)
    lifecycle(client, red, "archive")

    plan = view(client, meal)

    for path in (left, filling):
        entry = used(plan, path)
        assert entry["flags"] == ["archived"] and entry["batch_id"] is None
        assert entry["reviewed"]["output"] == red["document"]["outputs"][0]
    review = client.post("/api/components/review", json={"components": [meal["document"]["components"][0]]})
    assert review.json()["links"][0]["reviewed"]["steps"] == ["Stir until smooth."]
    assert batches(plan, red) == {} and batches(plan, tart) == {(baked,): ("1", "unit", "1", {"flour": "250"})}

    lifecycle(client, red, "unarchive")
    restored = view(client, meal)
    assert restored["batches"] == original["batches"]
    assert used(restored, left)["revision_id"] == red["revision_id"]


def test_scale_problems_cycles_and_limits_leave_the_plan_open(platform):
    client = platform.register()
    red = recipe(client, "sauce", sauce())
    document = sauce()
    document["engineering"]["totals"].append({"ingredient_id": "temp:tomatoes", "quantity": "200", "unit": "g"})
    document["engineering"]["actions"][0]["inputs"][0].update(quantity="150", scale_mode="fixed")
    document["engineering"]["actions"][0]["inputs"].append(
        {"source": "ingredient", "source_id": "temp:tomatoes", "remainder": True})
    stuck = recipe(client, "stuck", document)
    meal = recipe(client, "dinner", {"title": "Dinner", "ingredients": [line("250 g pasta", "temp:pasta")],
                                     "components": [use(stuck, "200", identity="temp:stuck"),
                                                    use(red, "500000", identity="temp:huge")]})

    plan = saved(client, meal, 0, [])

    assert sorted(b["problem"] for b in plan["batches"]) == ["scale_conflict", "scale_limit"]
    assert all(b["inputs"] == [] for b in plan["batches"])
    assert [r["food"] for r in plan["requirements"]] == ["pasta"] and not plan["expansion"]["complete"]


def test_a_path_back_to_an_ancestor_is_not_expanded(platform):
    client = platform.register()
    red = recipe(client, "sauce", sauce())
    meal = recipe(client, "dinner", {"title": "Dinner", "outputs": [
        {"label": "Dinner", "yield": {"amount": "1", "unit": "unit"}}], "components": [use(red, "200")]})
    path = (meal["document"]["components"][0]["id"],)
    saved(client, meal, 0, [])

    def drop(document):
        del document["components"]
    bare = edit(client, meal, "drop", drop)

    def back(document):
        document["components"] = [use(bare, "1", "unit")]
    looping = edit(client, red, "back", back)
    inner = (*path, looping["document"]["components"][0]["id"])

    plan = preview(client, meal, view(client, meal)["version"], component_choices=[choice(path, looping)])

    assert used(plan, inner)["flags"] == ["cycle"] and used(plan, inner)["batch_id"] is None
    assert [b["recipe_id"] for b in plan["batches"]] == [red["id"]]


@pytest.mark.parametrize("shape", ["paths", "depth"])
def test_a_plan_over_the_limit_opens_without_batches(platform, shape):
    client = platform.register()
    child = recipe(client, "leaf", sauce())
    if shape == "paths":
        child = recipe(client, "middle", {"title": "Middle", "outputs": [
            {"label": "Middle", "yield": {"amount": "1", "unit": "unit"}}],
            "components": [use(child, "1", identity=f"temp:{n}") for n in range(10)]})
        parts = [use(child, "1", "unit", identity=f"temp:{n}") for n in range(100)]
    else:
        for level in range(20):
            unit = "g" if level == 0 else "unit"
            child = recipe(client, f"level-{level}", {"title": "Level", "outputs": [
                {"label": "Level", "yield": {"amount": "1", "unit": "unit"}}],
                "components": [use(child, "1", unit)]})
        parts = [use(child, "1", "unit")]
    meal = recipe(client, "dinner", {"title": "Dinner", "components": parts})

    plan = view(client, meal)

    assert plan["expansion"] == {"complete": False, "problem": "too_many_paths"}
    assert plan["uses"] == [] and plan["batches"] == []
    assert saved(client, meal, 0, [])["expansion"]["problem"] == "too_many_paths"


def test_a_chain_at_the_depth_limit_expands_cheaply(platform):
    client = platform.register()
    child = recipe(client, "level-0", {"title": "Level", "outputs": [
        {"label": "Level", "yield": {"amount": "1", "unit": "unit"}}]})
    for level in range(1, 20):
        child = recipe(client, f"level-{level}", {"title": "Level", "outputs": [
            {"label": "Level", "yield": {"amount": "1", "unit": "unit"}}],
            "components": [use(child, "1", "unit")]})
    meal = recipe(client, "dinner", {"title": "Dinner", "components": [use(child, "1", "unit")]})

    tracemalloc.start()
    try:
        plan = view(client, meal)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()

    assert plan["expansion"] == {"complete": True, "problem": None} and len(plan["batches"]) == 20
    # Grouping keys that carried their children's text doubled at every level.
    assert peak < 4_000_000, peak


def test_a_recipe_without_links_has_an_empty_expansion(platform):
    client = platform.register()
    plain = recipe(client, "plain", {"title": "Plain"})

    plan = view(client, plain)

    assert (plan["component_choices"], plan["uses"], plan["batches"]) == ([], [], [])
    assert plan["expansion"] == {"complete": True, "problem": None}
