"""E04C supplies prepared portions from one stock balance before expanding what is left to make."""

from copy import deepcopy
from fractions import Fraction
import hashlib

import pytest

from platform_app.persistence import encode
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import (discard_success, fail_after_write, installation, platform,
                                     race_writes, recipe, restore_backup)
from tests.test_platform_e04b import (batches, choice_events, confirm, edit, line, plan_url, preview,
                                      rows, sauce, saved, use, used, view)
from tests.platform_fixtures import unkeyed

# Everything a preview, a refused save and a plan's sourcing must leave alone.
STOCK = ("stock_balances", "stock_changes", "foods")
EVERYTHING = (*STOCK, "cook_plans", "operations", "observations", "recipes", "revisions", "grocery_lists")


def quantity_mode(client, food_id):
    body = {"operation_id": "mode-" + food_id, "scope": "food", "target": food_id, "mode": "quantity"}
    previewed = client.post("/api/stock/settings/preview", json=unkeyed(body))
    assert previewed.status_code == 200, previewed.text
    response = client.post("/api/stock/settings", json={**body, "preview_digest": previewed.json()["preview_digest"]})
    assert response.status_code == 200, response.text


def prepared_food(client, name="Red sauce", form="", operation=None):
    response = client.post("/api/catalog/foods", json={"operation_id": operation or "food-" + name + form,
                                                       "name": name, "form": form})
    assert response.status_code == 201, response.text
    identity = response.json()["id"]
    quantity_mode(client, identity)
    return identity


def count(client, food_id, amount, unit="g", state="", basis="", operation=None, version=0, estimated=False):
    response = client.post("/api/stock/change", json={
        "operation_id": operation or " ".join(["count", food_id, unit, state, basis]), "food_id": food_id,
        "action": "recalibrate", "version": version, "amount": amount, "unit": unit, "state": state,
        "basis": basis, "estimated": estimated, "reason": "Count"})
    assert response.status_code == 200, response.text
    return response.json()


def sauce_of(food_id, **changes):
    document = sauce(**changes)
    if food_id:
        document["outputs"][0]["food_id"] = food_id
    return document


def wrapper(client, child, title, leaf, amount, unit="g", food_id=None):
    output = {"label": title, "yield": {"amount": "1", "unit": "unit"}}
    if food_id:
        output["food_id"] = food_id
    return recipe(client, title, {
        "title": title, "outputs": [output], "ingredients": [line(leaf, "temp:base")],
        "components": [use(child, amount, unit, identity="temp:use", label=title + " sauce")]})


def nested(client, food_id=None, topping=("80", "g"), pie_food=None):
    """A dinner that needs sauce twice, each time one level down."""
    red = recipe(client, "sauce", sauce_of(food_id))
    pie = wrapper(client, red, "Pie", "250 g flour", "120", food_id=pie_food)
    bake = wrapper(client, red, "Bake", "100 g cheese", *topping)
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(pie, "1", "unit", identity="temp:pie", label="Pie"),
        use(bake, "1", "unit", identity="temp:bake", label="Bake")]})
    pie_use, bake_use = (entry["id"] for entry in dinner["document"]["components"])
    filling = (pie_use, pie["document"]["components"][0]["id"])
    top = (bake_use, bake["document"]["components"][0]["id"])
    return red, pie, bake, dinner, filling, top


def shares(plan, *paths):
    """Each use as stored, bought and made amounts."""
    return [tuple(used(plan, path)["supply"][name] for name in ("stored", "bought", "made")) for path in paths]


def sauce_batches(plan, child):
    """Each sauce batch's total, scale and planned amounts, however its uses are grouped."""
    return sorted((total, scale, inputs.get("tomatoes"), inputs.get("bay leaf"))
                  for total, _, scale, inputs in batches(plan, child).values())


def chosen(path, child, **changes):
    output = child["document"]["outputs"][0]["id"]
    return {"path": list(path), "revision_id": child["revision_id"], "output_id": output, **changes}


def left(plan):
    return [(balance["recorded"], balance["allocated"], balance["remaining"])
            for balance in plan["prepared_stock"]]


def test_two_nested_uses_share_one_balance(platform):
    client = platform.register()
    food_id = prepared_food(client)
    count(client, food_id, "150")
    red, _, _, dinner, filling, top = nested(client, food_id)

    plan = view(client, dinner)

    # Both uses sit at one level, so the server's use IDs decide who is supplied first.
    first, second = sorted([filling, top])
    need = {filling: 120, top: 80}
    assert shares(plan, first) == [(str(need[first]), "0", "0")]
    assert shares(plan, second) == [(str(150 - need[first]), "0", str(need[second] - 150 + need[first]))]
    assert sauce_batches(plan, red) == [("50", "1/8", "25", "1")]
    assert left(plan) == [("150", "150", "0")]
    balance = plan["prepared_stock"][0]
    assert (balance["food_id"], balance["unit"], balance["version"]) == (food_id, "g", 1)
    supply = used(plan, first)["supply"]
    assert (supply["unit"], supply["needed"], supply["coverage"]) == ("g", str(need[first]), "covered")
    assert supply["food"] == {"id": food_id, "name": "Red sauce"}
    assert supply["shares"] == [{"unit": "g", "state": "", "basis": "", "version": 1,
                                 "amount": str(need[first]), "covers": str(need[first])}]


def direct(client, food_id=None, amounts=("120", "80"), ingredients=(), yield_=None, unit="g"):
    """A dinner with one sauce use for each amount."""
    red = recipe(client, "sauce", sauce_of(food_id, yield_=yield_))
    dinner = recipe(client, "dinner", {
        "title": "Dinner", "ingredients": list(ingredients),
        "components": [use(red, amount, unit, identity=f"temp:{index}", label=f"Use {amount}")
                       for index, amount in enumerate(amounts)]})
    return red, dinner, [(entry["id"],) for entry in dinner["document"]["components"]]


def stocked(client, amount="150", **balance):
    food_id = prepared_food(client)
    count(client, food_id, amount, **balance)
    return food_id


def snapshot(platform, tables=EVERYTHING):
    return {table: rows(platform, "SELECT * FROM " + table) for table in tables}


def bought(plan):
    """Each grocery suggestion as its food, unit and shortfall."""
    return [(entry["food"], entry["unit"], entry["shortfall"]) for entry in plan["stock_check"]["suggestions"]]


@pytest.mark.parametrize("amount, expected, batch, left_over, held", [
    # The 80 g use takes its 80 g first, whatever the IDs say.
    ("80", [("70", "0", "50"), ("80", "0", "0")], [("50", "1/8", "25", "1")], "0", "0"),
    # More than the use needs stays held and supplies nobody else.
    ("200", [("0", "0", "120"), ("80", "0", "0")], [("120", "3/10", "60", "1")], "70", "70"),
])
def test_explicit_allocation_comes_first(platform, amount, expected, batch, left_over, held):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id)

    plan = preview(client, dinner, component_choices=[chosen(top, red, stock_amount=amount)])

    assert shares(plan, filling, top) == expected
    assert sauce_batches(plan, red) == batch
    assert left(plan)[0][2] == left_over
    assert used(plan, top)["supply"]["held"] == held == plan["prepared_stock"][0]["held"]


@pytest.mark.parametrize("given", [0, 1])
def test_an_explicit_amount_on_either_direct_use_leaves_the_rest_for_the_other(platform, given):
    client = platform.register()
    food_id = stocked(client)
    red, dinner, uses = direct(client, food_id, ("120", "120"))

    plan = preview(client, dinner, component_choices=[chosen(uses[given], red, stock_amount="80")])

    assert shares(plan, uses[given], uses[1 - given]) == [("80", "0", "40"), ("70", "0", "50")]


def test_reordering_uses_keeps_the_allocation(platform):
    client = platform.register()
    food_id = stocked(client)
    _, dinner, uses = direct(client, food_id)
    before = {tuple(entry["path"]): entry["supply"] for entry in view(client, dinner)["uses"]}

    moved = edit(client, dinner, "reorder", lambda document: document["components"].reverse())

    plan = view(client, moved)
    assert [entry["path"] for entry in plan["uses"]] == [list(path) for path in reversed(uses)]
    assert {tuple(entry["path"]): entry["supply"] for entry in plan["uses"]} == before
    # The first ID takes all it needs, so the order of the recipe's list decided nothing.
    assert before[sorted(uses)[0]]["coverage"] == "covered"


def test_separate_batches_share_the_same_stock(platform):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id)

    plan = preview(client, dinner, component_choices=[
        chosen(filling, red, separate=True), chosen(top, red, stock_amount="50")])

    assert shares(plan, filling, top) == [("100", "0", "20"), ("50", "0", "30")]
    assert sauce_batches(plan, red) == [("20", "1/20", "10", "1"), ("30", "3/40", "15", "1")]
    assert left(plan) == [("150", "150", "0")]


def test_a_nested_use_sees_what_is_left(platform):
    client = platform.register()
    food_id = stocked(client)
    red = recipe(client, "sauce", sauce_of(food_id))
    pie = wrapper(client, red, "Pie", "250 g flour", "80")
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(pie, "1", "unit", identity="temp:pie", label="Pie"),
        use(red, "120", identity="temp:direct", label="Direct")]})
    baked, direct_use = [(entry["id"],) for entry in dinner["document"]["components"]]
    filling = (baked[0], pie["document"]["components"][0]["id"])

    plan = view(client, dinner)

    # The shorter path is supplied first.
    assert shares(plan, direct_use, filling) == [("120", "0", "0"), ("30", "0", "50")]
    assert left(plan) == [("150", "150", "0")]


def test_covering_a_parent_from_stock_removes_what_it_would_need(platform):
    client = platform.register()
    pie_food = prepared_food(client, "Baked pie", operation="pie-food")
    count(client, pie_food, "1", "unit")
    food_id = stocked(client)
    red, pie, _, dinner, filling, top = nested(client, food_id, pie_food=pie_food)
    baked = filling[:1]

    plan = view(client, dinner)

    assert shares(plan, baked) == [("1", "0", "0")]
    assert used(plan, filling)["supply"]["coverage"] == "not_needed"
    assert shares(plan, filling, top) == [("0", "0", "0"), ("80", "0", "0")]
    assert batches(plan, red) == {} and batches(plan, pie) == {}
    assert used(plan, filling)["batch_id"] is None and used(plan, top)["batch_id"] is None
    assert plan["expansion"]["complete"]
    assert [(b["food_id"], b["remaining"]) for b in plan["prepared_stock"] if b["food_id"] == food_id] == [
        (food_id, "70")]


def test_a_covered_batch_needs_no_ingredients(platform):
    client = platform.register()
    food_id = stocked(client, "200")
    red, _, _, dinner, filling, top = nested(client, food_id)

    plan = view(client, dinner)

    assert shares(plan, filling, top) == [("120", "0", "0"), ("80", "0", "0")]
    # Not even the bay leaf that never scales.
    assert batches(plan, red) == {} and plan["expansion"]["complete"]


def test_make_all_and_repeated_previews_leave_stock_alone(platform):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id)
    before = snapshot(platform)
    make_all = [chosen(filling, red, sourcing="make_all"), chosen(top, red, sourcing="make_all")]

    first = preview(client, dinner, component_choices=make_all)
    again = preview(client, dinner, component_choices=make_all)

    assert first == again
    assert shares(first, filling, top) == [("0", "0", "120"), ("0", "0", "80")]
    assert used(first, top)["supply"]["coverage"] == "skipped"
    assert sauce_batches(first, red) == [("200", "1/2", "100", "1")]
    assert left(first) == [("150", "0", "150")]
    for _ in range(2):
        assert left(preview(client, dinner)) == [("150", "150", "0")]
    assert snapshot(platform) == before


def test_only_the_mapped_food_supplies_a_use(platform):
    client = platform.register()
    stocked_food = stocked(client)
    other_food = prepared_food(client, "Cream sauce")
    # A food that reads like the output, with stock of its own, is never matched by name.
    namesake = prepared_food(client, "Sauce")
    count(client, namesake, "500")
    red = recipe(client, "sauce", sauce_of(stocked_food))
    cream = recipe(client, "cream", sauce_of(other_food))
    loose = recipe(client, "loose", sauce_of(None))
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(child, "100", identity=f"temp:{index}", label="Sauce")
        for index, child in enumerate((red, cream, loose))]})
    first, second, third = [(entry["id"],) for entry in dinner["document"]["components"]]

    plan = view(client, dinner)

    assert shares(plan, first, second, third) == [("100", "0", "0"), ("0", "0", "100"), ("0", "0", "100")]
    assert used(plan, second)["supply"]["coverage"] == "short"
    unmapped = used(plan, third)["supply"]
    assert (unmapped["coverage"], unmapped["review"], unmapped["food"]) == ("unknown", ["unmapped"], None)
    # An unmapped output still expands from its known yield.
    assert sauce_batches(plan, loose) == [("100", "1/4", "50", "1")]
    assert [b["food_id"] for b in plan["prepared_stock"]] == [stocked_food]


def recount(client, food_id):
    """Change how the food is tracked and back, which leaves its balances stale."""
    for index, mode in enumerate(("untracked", "quantity")):
        body = {"operation_id": f"recount-{index}-{food_id}", "scope": "food", "target": food_id, "mode": mode}
        token = client.post("/api/stock/settings/preview", json=unkeyed(body)).json()["preview_digest"]
        assert client.post("/api/stock/settings", json={**body, "preview_digest": token}).status_code == 200


def track(client, food_id, mode):
    body = {"operation_id": mode + food_id, "scope": "food", "target": food_id, "mode": mode}
    token = client.post("/api/stock/settings/preview", json=unkeyed(body)).json()["preview_digest"]
    assert client.post("/api/stock/settings", json={**body, "preview_digest": token}).status_code == 200


def presence(client, food_id, state):
    track(client, food_id, "presence")
    response = client.post("/api/stock/change", json={
        "operation_id": "presence-" + food_id, "food_id": food_id, "action": "recalibrate",
        "version": 0, "presence": state, "reason": "Looked"})
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("arrange, review, coverage, recorded", [
    (lambda c, f: (count(c, f, "150"), track(c, f, "untracked")), ["untracked"], "unknown", ["150"]),
    (lambda c, f: presence(c, f, "available"), ["presence"], "unknown", ["available"]),
    (lambda c, f: presence(c, f, "out"), [], "short", ["out"]),
    (lambda c, f: (count(c, f, "150"), recount(c, f)), ["stale"], "unknown", ["150"]),
    (lambda c, f: count(c, f, "150", state="frozen"), ["state"], "unknown", ["150"]),
    (lambda c, f: count(c, f, "1", "jar"), ["measure"], "unknown", ["1"]),
    (lambda c, f: count(c, f, "1", "jar", basis="large"), ["measure"], "unknown", ["1"]),
    (lambda c, f: count(c, f, "150", basis="drained"), ["measure"], "unknown", ["150"]),
    (lambda c, f: count(c, f, "150", "ml"), ["measure"], "unknown", ["150"]),
    (lambda c, f: count(c, f, "0", state="frozen"), [], "short", ["0"]),
    (lambda c, f: None, [], "short", []),
])
def test_unusable_stock_supplies_nothing_and_stays_visible(platform, arrange, review, coverage, recorded):
    client = platform.register()
    food_id = prepared_food(client)
    arrange(client, food_id)
    red, dinner, uses = direct(client, food_id, ("120",))

    plan = view(client, dinner)

    supply = used(plan, uses[0])["supply"]
    assert shares(plan, uses[0]) == [("0", "0", "120")]
    assert (supply["review"], supply["coverage"]) == (review, coverage)
    assert [entry["value"] for entry in supply["recorded"]] == recorded
    assert supply["shares"] == []


@pytest.mark.parametrize("unit, basis, size", [
    ("bottle", "16 US fl oz bottle", "473.176473"), ("bottle", "16 us fluid ounces", "473.176473"),
    ("jar", "1 UK pint jar", "568.26125"), ("can", "2 metric cups", "500"), ("bottle", "500 ml bottle", "500"),
    ("ml", "16 US fl oz bottle", "1"),  # Counted in millilitres, so the size of a full one does not matter.
    # The region decides the size of a volume, and nothing says it here.
    ("bottle", "16 fl oz bottle", None), ("bottle", "16 fl oz", None), ("can", "2 cups", None),
    # An ounce of a region can be a weight or a volume.
    ("bottle", "16 imperial oz bottle", None), ("bottle", "16 US oz", None),
    # It describes another package, or no measure that the region has.
    ("bottle", "16 US fl oz can", None), ("can", "8 metric fl oz can", None), ("can", "2 US cans", None),
])
def test_a_package_in_a_volume_of_a_region_counts(platform, unit, basis, size):
    client = platform.register()
    food_id = stocked(client, "120" if unit == "ml" else "1", unit=unit, basis=basis)
    red, dinner, uses = direct(client, food_id, ("120",), yield_={"amount": "400", "unit": "ml"}, unit="ml")

    supply = used(view(client, dinner), uses[0])["supply"]

    assert (supply["stored"], supply["review"]) == (("120", []) if size else ("0", ["measure"]))
    assert [(share["unit"], share["amount"]) for share in supply["shares"]] == (
        [(unit, str(120 / Fraction(size)))] if size else [])


def test_stock_of_another_form_supplies_nothing(platform):
    client = platform.register()
    plain = prepared_food(client)
    frozen = prepared_food(client, "Frozen red sauce", form="frozen")
    count(client, frozen, "500")
    _, dinner, uses = direct(client, plain, ("120",))

    plan = view(client, dinner)

    assert shares(plan, uses[0]) == [("0", "0", "120")]


@pytest.mark.parametrize("balance, share", [
    ({"amount": "1", "unit": "jar", "basis": "400 g"}, {"unit": "jar", "amount": "3/10", "covers": "120"}),
    ({"amount": "0.5", "unit": "kg"}, {"unit": "g", "amount": "120", "covers": "120"}),
    ({"amount": "150", "unit": "g", "estimated": True}, {"unit": "g", "amount": "120", "covers": "120"}),
])
def test_a_package_of_known_size_or_an_estimate_counts(platform, balance, share):
    client = platform.register()
    food_id = prepared_food(client)
    count(client, food_id, **balance)
    _, dinner, uses = direct(client, food_id, ("120",))

    plan = view(client, dinner)

    supply = used(plan, uses[0])["supply"]
    assert (supply["stored"], supply["review"], supply["coverage"]) == ("120", [], "covered")
    assert {name: supply["shares"][0][name] for name in share} == share
    assert plan["prepared_stock"][0]["estimated"] == balance.get("estimated", False)


def test_an_unusable_yield_blocks_only_the_fresh_part(platform):
    client = platform.register()
    food_id = stocked(client, "100")
    # The sauce yields a volume, so 120 g of it cannot be turned into batches.
    red, dinner, uses = direct(client, food_id, ("120",), yield_={"amount": "400", "unit": "ml"})

    plan = view(client, dinner)

    supply = used(plan, uses[0])["supply"]
    assert used(plan, uses[0])["flags"] == ["incompatible"]
    assert (supply["stored"], supply["made"], supply["unresolved"]) == ("100", "0", "20")
    assert plan["batches"][0]["problem"] == "incompatible" and not plan["expansion"]["complete"]

    bought_rest = preview(client, dinner, component_choices=[chosen(uses[0], red, sourcing="buy")])
    assert shares(bought_rest, uses[0]) == [("100", "20", "0")]
    assert bought_rest["batches"] == [] and bought_rest["expansion"]["complete"]


def test_an_output_without_a_yield_can_be_stored_or_bought(platform):
    client = platform.register()
    food_id = stocked(client, "100")
    document = sauce_of(food_id)
    del document["outputs"][0]["yield"]
    red = recipe(client, "sauce", document)
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "120")]})
    path = (dinner["document"]["components"][0]["id"],)

    plan = view(client, dinner)
    supply = used(plan, path)["supply"]
    assert used(plan, path)["flags"] == ["unknown_yield"]
    assert (supply["stored"], supply["unresolved"], supply["coverage"]) == ("100", "20", "short")
    assert not plan["expansion"]["complete"]

    bought_rest = preview(client, dinner, component_choices=[chosen(path, red, sourcing="buy")])
    assert shares(bought_rest, path) == [("100", "20", "0")] and bought_rest["expansion"]["complete"]

    count(client, food_id, "200", operation="more", version=1)
    assert view(client, dinner)["expansion"]["complete"]


def test_a_changed_child_draws_no_stock_and_buys_nothing(platform):
    client = platform.register()
    food_id = stocked(client)
    red, dinner, uses = direct(client, food_id, ("120",))
    edit(client, red, "rename", lambda document: document.update(title="Newer sauce"))

    plan = preview(client, dinner, component_choices=[chosen(uses[0], red, sourcing="buy")])

    supply = used(plan, uses[0])["supply"]
    assert (supply["stored"], supply["bought"], supply["unresolved"], supply["coverage"]) == (
        "0", "0", "120", "unknown")
    assert bought(plan) == [] and plan["prepared_stock"] == []


def test_buying_adds_only_the_uncovered_sauce(platform):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id)
    before = snapshot(platform, STOCK)

    plan = saved(client, dinner, 0, [chosen(filling, red, sourcing="buy"), chosen(top, red, sourcing="buy")])
    draft = client.post(plan_url(dinner) + "/groceries", json={"operation_id": "draft",
                                                              "version": plan["version"]})

    assert sum(int(used(plan, path)["supply"]["bought"]) for path in (filling, top)) == 50
    assert batches(plan, red) == {} and plan["expansion"]["complete"]
    assert bought(plan) == [("Red sauce", "g", "50")]
    assert plan["stock_check"]["required"] == "short" and plan["stock_check"]["rows"] == []
    assert draft.status_code == 201, draft.text
    assert [(entry["food_id"], entry["unit"], entry["shortfall"]) for entry in draft.json()["lines"]] == [
        (food_id, "g", "50")]
    assert snapshot(platform, STOCK) == before


def readiness(plan):
    checked = plan["stock_check"]
    return checked["required"], plan["stock"], checked.get("linked_unchecked", False)


def test_a_plan_with_a_fresh_batch_is_not_called_ready(platform):
    """Nothing checks a batch's own ingredients yet, so an empty kitchen must not read as ready."""
    client = platform.register()
    red, _, _, dinner, filling, _ = nested(client)

    plan = saved(client, dinner, 0, [])

    assert plan["expansion"]["complete"] and batches(plan, red)
    assert readiness(plan) == ("uncertain", "unknown", True)
    assert readiness(view(client, dinner)) == ("uncertain", "unknown", True)

    edit(client, red, "rename", lambda document: document.update(title="Redder sauce"))
    blocked = view(client, dinner)
    assert not blocked["expansion"]["complete"]
    assert readiness(blocked) == ("uncertain", "unknown", True)


def test_uses_covered_by_stock_can_be_ready(platform):
    client = platform.register()
    _, dinner, _ = direct(client, stocked(client, "200"))
    plan = view(client, dinner)
    assert plan["batches"] == [] and readiness(plan) == ("ready", "sufficient", False)


def test_a_shortfall_outranks_unchecked_batches(platform):
    client = platform.register()
    food_id = prepared_food(client)
    red, dinner, uses = direct(client, food_id)
    plan = preview(client, dinner, component_choices=[chosen(uses[0], red, sourcing="buy")])
    assert batches(plan, red) and readiness(plan) == ("short", "short", True)


def test_bought_and_made_remainders_stay_apart(platform):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id)

    plan = preview(client, dinner, component_choices=[
        chosen(filling, red, sourcing="buy"), chosen(top, red, stock_amount="50")])

    assert shares(plan, filling, top) == [("100", "20", "0"), ("50", "0", "30")]
    assert sauce_batches(plan, red) == [("30", "3/40", "15", "1")]
    assert bought(plan) == [("Red sauce", "g", "20")]


def test_the_failure_fixture(platform):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id, topping=("80", "ml"))
    before = snapshot(platform, STOCK)

    one = preview(client, dinner, component_choices=[chosen(filling, red, sourcing="buy")])
    assert shares(one, filling, top) == [("120", "0", "0"), ("0", "0", "0")]
    supply = used(one, top)["supply"]
    assert (supply["unit"], supply["unresolved"], supply["coverage"], supply["review"]) == (
        "ml", "80", "unknown", ["measure"])
    batch = next(b for b in one["batches"] if b["recipe_id"] == red["id"])
    assert (batch["problem"], batch["inputs"]) == ("incompatible", [])
    assert not one["expansion"]["complete"] and left(one) == [("150", "120", "30")]

    both = preview(client, dinner, component_choices=[
        chosen(filling, red, sourcing="buy"), chosen(top, red, sourcing="buy")])
    assert shares(both, filling, top) == [("120", "0", "0"), ("0", "80", "0")]
    assert batches(both, red) == {} and both["expansion"]["complete"]
    assert bought(both) == [("Red sauce", "ml", "80")] and left(both) == [("150", "120", "30")]
    assert snapshot(platform, STOCK) == before

    measured = client.post("/api/measurements/evidence", json={
        "operation_id": "density", "food": "Red sauce", "food_id": food_id,
        "from_amount": {"value": "1", "unit": "ml"}, "to_amount": {"value": "1.05", "unit": "g"},
        "convention": "us_customary", "context": "tin", "source": "kitchen scale",
        "certainty": "exact", "provenance": "measured"})
    assert measured.status_code == 200, measured.text
    exact = preview(client, dinner, component_choices=[chosen(top, red, measurement_context="tin")])
    assert sauce_batches(exact, red) == [("54", "27/200", "27", "1")]
    assert left(exact) == [("150", "150", "0")]


def test_stale_stock_is_made_again_and_marked_unknown(platform):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id)
    recount(client, food_id)

    plan = view(client, dinner)

    assert shares(plan, filling, top) == [("0", "0", "120"), ("0", "0", "80")]
    for path in (filling, top):
        supply = used(plan, path)["supply"]
        assert (supply["coverage"], supply["review"]) == ("unknown", ["stale"])
    assert sauce_batches(plan, red) == [("200", "1/2", "100", "1")]


@pytest.mark.parametrize("unit, mode", [("g", "presence"), ("handful", "quantity")])
def test_an_uncounted_purchase_names_its_amount(platform, unit, mode):
    client = platform.register()
    food_id = prepared_food(client)
    if mode == "presence":
        presence(client, food_id, "out")
    red, dinner, uses = direct(client, food_id, ("2",), unit=unit)

    plan = preview(client, dinner, component_choices=[chosen(uses[0], red, sourcing="buy")])

    line_, = plan["stock_check"]["suggestions"]
    assert (line_["food_id"], line_["unit"], line_["shortfall"]) == (food_id, None, None)
    assert line_["original"] == "Use 2 · 2 " + unit
    assert plan["stock_check"]["required"] == "short"


def test_a_food_always_available_covers_the_use(platform):
    client = platform.register()
    food_id = prepared_food(client)
    track(client, food_id, "always")
    _, dinner, uses = direct(client, food_id, ("120",))

    plan = view(client, dinner)

    supply = used(plan, uses[0])["supply"]
    assert (supply["stored"], supply["coverage"]) == ("120", "always")
    assert plan["batches"] == [] and plan["prepared_stock"] == []


def test_buying_needs_a_mapped_food(platform):
    client = platform.register()
    red, dinner, uses = direct(client, None, ("120",))
    before = snapshot(platform)
    choices = [chosen(uses[0], red, sourcing="buy")]

    for response in (
        client.post(plan_url(dinner) + "/preview", json={
            "base_revision": dinner["revision_id"], "version": 0, "scale": "1", "selections": {},
            "checked": [], "component_choices": choices}),
        confirm(client, dinner, 0, choices),
    ):
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == {
            "code": "invalid_request", "message": "Link a food to this output before buying it", "paths": [list(uses[0])]}
    assert snapshot(platform) == before


def test_an_ingredient_line_gets_what_linked_uses_leave(platform):
    client = platform.register()
    food_id = stocked(client)
    reading = line("100 g red sauce", "temp:line")
    reading["interpretation"]["requirements"][0]["choices"][0]["food_id"] = food_id
    red, dinner, uses = direct(client, food_id, ("120",), ingredients=[reading])

    plan = view(client, dinner)

    assert shares(plan, uses[0]) == [("120", "0", "0")]
    row, = plan["stock_check"]["rows"]
    assert (row["allocated"], row["shortfall"], row["status"]) == ("30", "70", "short")
    assert row["stock_detail"][0]["value"] == "150"
    assert left(plan) == [("150", "120", "30")]
    assert bought(plan) == [("Red sauce", "g", "70")]

    buying = preview(client, dinner, component_choices=[
        chosen(uses[0], red, sourcing="buy", stock_amount="20")])
    assert shares(buying, uses[0]) == [("20", "100", "0")]
    # The line gets its 100 g, and the purchase is the use's own.
    assert bought(buying) == [("Red sauce", "g", "100")]


def test_planned_extra_credits_no_stock_or_catalog(platform):
    client = platform.register()
    food_id = stocked(client)
    red, _, _, dinner, filling, top = nested(client, food_id)
    keep = prepared_food(client, "Spare sauce")
    before = snapshot(platform, STOCK)
    extra = [chosen(top, red, stock_amount="80"), chosen(filling, red, extra_amount="150")]

    plan = preview(client, dinner, component_choices=extra)

    assert shares(plan, filling, top) == [("70", "0", "50"), ("80", "0", "0")]
    assert sauce_batches(plan, red) == [("200", "1/2", "100", "1")]
    batch = next(b for b in plan["batches"] if b["recipe_id"] == red["id"])
    assert (batch["needed"], batch["extra"], batch["total"], batch["retained"]) == ("50", "150", "200", [])
    assert snapshot(platform, STOCK) == before

    kept = preview(client, dinner, component_choices=[
        extra[0], chosen(filling, red, extra_amount="150", retained_food_id=keep)])
    batch = next(b for b in kept["batches"] if b["recipe_id"] == red["id"])
    assert batch["retained"] == [{"path": list(filling), "amount": "150", "food_id": keep, "food": "Spare sauce"}]
    assert [b["food_id"] for b in kept["prepared_stock"]] == [food_id]
    saved(client, dinner, 0, [extra[0], chosen(filling, red, extra_amount="150", retained_food_id=keep)])
    assert snapshot(platform, STOCK) == before


def test_extra_yield_is_made_even_when_stock_covers_the_use(platform):
    client = platform.register()
    food_id = stocked(client, "200")
    red, dinner, uses = direct(client, food_id, ("120",))

    plan = preview(client, dinner, component_choices=[chosen(uses[0], red, extra_amount="100")])

    assert shares(plan, uses[0]) == [("120", "0", "0")]
    assert sauce_batches(plan, red) == [("100", "1/4", "50", "1")]


def confirmed(client, amount="150"):
    """A nested dinner with stock, and choices that buy for the pie and make for the bake."""
    food_id = stocked(client, amount)
    red, _, _, dinner, filling, top = nested(client, food_id)
    choices = [chosen(filling, red, sourcing="buy"), chosen(top, red, stock_amount="50")]
    return food_id, red, dinner, filling, top, choices


def sources(plan):
    """The sourcing fields each stored choice kept."""
    return sorted(sorted((name, value) for name, value in choice.items()
                         if name in ("sourcing", "stock_amount", "extra_amount", "retained_food_id"))
                  for choice in plan["component_choices"])


def test_sourcing_survives_reopen_restart_and_restore(tmp_path):
    source = tmp_path / "platform.sqlite"
    with installation(source) as first:
        client = first.register()
        _, _, dinner, filling, top, choices = confirmed(client)
        plan = saved(client, dinner, 0, choices)
        assert sources(plan) == [[("sourcing", "buy")], [("stock_amount", "50")]]
        assert view(client, dinner)["uses"] == plan["uses"]
    target = tmp_path / "restored.sqlite"
    restore_backup(source, target)
    for path in (source, target):
        with installation(path) as again:
            reopened = view(again.login(), dinner)
            for name in ("component_choices", "uses", "batches", "prepared_stock", "stock_check"):
                assert reopened[name] == plan[name], name
            assert len(rows(again, "SELECT * FROM cook_plans")) == 1
            assert len(rows(again, "SELECT * FROM stock_balances")) == 1


def test_old_and_lost_replies_replay(platform):
    client = platform.register()
    food_id, red, dinner, filling, top, choices = confirmed(client)
    # A client from before sourcing existed sends only E04B's six choice fields.
    old_choices = [{**chosen(filling, red), "separate": False, "selections": {}, "measurement_context": ""}]
    body = {"operation_id": "old", "base_revision": dinner["revision_id"], "version": 0, "scale": "1",
            "selections": {}, "checked": [], "component_choices": old_choices}
    fingerprint = fixtures.request_hash("cook_plan.save", {
        key: value for key, value in body.items() if key != "operation_id"}, recipe_id=dinner["id"])
    first = client.put(plan_url(dinner), json=body)
    assert first.status_code == 200, first.text
    assert rows(platform, "SELECT payload_hash FROM operations WHERE operation_id='old'") == [(fingerprint,)]
    assert client.put(plan_url(dinner), json=body).json() == first.json()

    version = first.json()["version"]
    discard_success(lambda: confirm(client, dinner, version, choices, "sourced"))
    stored = saved(client, dinner, version, choices, "sourced")
    count(client, food_id, "0", operation="empty", version=1)
    saved(client, dinner, stored["version"], [], "clear")

    # The first result comes back, not one worked out from the stock and plan now.
    assert saved(client, dinner, version, choices, "sourced") == stored
    assert client.put(plan_url(dinner), json=body).json() == first.json()
    for changed in (chosen(top, red, stock_amount="60"), chosen(top, red, sourcing="buy", stock_amount="50")):
        assert confirm(client, dinner, version, [choices[0], changed], "sourced").status_code == 409
    assert confirm(client, dinner, version, choices, "stale").status_code == 409


INVALID_SOURCING = [
    ({"sourcing": "borrow"}, 422),
    ({"stock_amount": "-1"}, 422),
    ({"stock_amount": "lots"}, 422),
    ({"stock_amount": "1/0"}, 422),
    ({"sourcing": "make_all", "stock_amount": "0"}, 422),
    ({"extra_amount": "0"}, 422),
    ({"retained_food_id": "food:butter"}, 422),
    ({"extra_amount": "1", "retained_food_id": "food:missing"}, 404),
    ({"extra_amount": "1", "retained_food_id": "foreign"}, 404),
]


def test_foreign_and_invalid_sourcing_changes_nothing(platform):
    client = platform.register()
    _, red, dinner, filling, _, _ = confirmed(client)
    other = platform.register("bob")
    foreign = prepared_food(other, "Bob sauce")
    before = snapshot(platform)
    for change, status in INVALID_SOURCING:
        change = {name: foreign if value == "foreign" else value for name, value in change.items()}
        choices = [chosen(filling, red, **change)]

        for response in (
            client.post(plan_url(dinner) + "/preview", json={
                "base_revision": dinner["revision_id"], "version": 0, "scale": "1", "selections": {},
                "checked": [], "component_choices": choices}),
            confirm(client, dinner, 0, choices),
        ):
            assert response.status_code == status, (change, response.text)
            assert "Bob" not in response.text
        assert snapshot(platform) == before, change


def test_extra_needs_a_yield(platform):
    client = platform.register()
    document = sauce_of(None)
    del document["outputs"][0]["yield"]
    red = recipe(client, "sauce", document)
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "120")]})
    path = (dinner["document"]["components"][0]["id"],)

    response = confirm(client, dinner, 0, [chosen(path, red, extra_amount="50")])

    assert response.status_code == 422 and response.json()["detail"]["message"] == "Extra yield needs an output with a yield"


def test_another_household_and_signed_out_readers_get_nothing(platform):
    client = platform.register()
    _, red, dinner, filling, _, choices = confirmed(client)
    other = platform.register("bob")
    stranger = platform.client()
    body = {"base_revision": dinner["revision_id"], "version": 0, "scale": "1", "selections": {},
            "checked": [], "component_choices": choices}
    for caller, status in ((other, 404), (stranger, 401)):
        for response in (caller.get(plan_url(dinner)), caller.post(plan_url(dinner) + "/preview", json=body),
                         confirm(caller, dinner, 0, choices)):
            assert response.status_code == status, response.text

    # Bob's own recipe cannot reach Alice's sauce or her stock of it.
    theirs = recipe(other, "bob-dinner", {"title": "Dinner"})
    response = other.post(plan_url(theirs) + "/preview", json={
        "base_revision": theirs["revision_id"], "version": 0, "scale": "1", "selections": {},
            "checked": [], "component_choices": choices})
    assert response.status_code == 422 and "Red sauce" not in response.text


def test_another_households_stock_never_supplies_a_use(platform):
    client = platform.register()
    other = platform.register("bob")
    quantity_mode(client, "food:butter")
    quantity_mode(other, "food:butter")
    count(other, "food:butter", "500")
    _, dinner, uses = direct(client, "food:butter", ("120",))

    plan = view(client, dinner)

    assert shares(plan, uses[0]) == [("0", "0", "120")] and plan["prepared_stock"] == []


def test_two_devices_confirm_sourcing_once(platform):
    client = platform.register()
    _, _, dinner, _, _, choices = confirmed(client)
    second = platform.login()

    a, b = race_writes(platform.app.state.engine,
                       lambda: confirm(client, dinner, 0, choices), lambda: confirm(second, dinner, 0, choices))

    assert [a.status_code, b.status_code] == [200, 200] and a.json() == b.json()
    assert len(rows(platform, "SELECT * FROM cook_plans")) == 1 and len(choice_events(platform)) == 2


def test_failed_sourcing_save_leaves_nothing(platform):
    client = platform.register()
    _, _, dinner, _, _, choices = confirmed(client)
    before = snapshot(platform)

    with fail_after_write(platform.app.state.engine), pytest.raises(Exception):
        confirm(client, dinner, 0, choices)

    assert snapshot(platform) == before
    assert saved(client, dinner, 0, choices)["expansion"]["complete"]


def test_sourcing_is_observed_once_per_path(platform):
    client = platform.register()
    _, red, dinner, filling, top, choices = confirmed(client)
    first = saved(client, dinner, 0, [chosen(filling, red), chosen(top, red, sourcing="make")], "defaults")
    assert choice_events(platform) == [] and sources(first) == [[], []]
    preview(client, dinner, first["version"], component_choices=choices)
    assert choice_events(platform) == []

    second = saved(client, dinner, first["version"], choices, "choose")
    saved(client, dinner, first["version"], choices, "choose")

    assert len(choice_events(platform)) == 2
    saved(client, dinner, second["version"], choices, "same")
    assert len(choice_events(platform)) == 2


def test_a_hold_for_a_use_that_is_never_reached_is_released(platform):
    client = platform.register()
    pie_food = prepared_food(client, "Baked pie", operation="pie-food")
    count(client, pie_food, "100", "g")
    food_id = stocked(client)
    red = recipe(client, "sauce", sauce_of(food_id))
    pie = wrapper(client, red, "Pie", "250 g flour", "120", food_id=pie_food)
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [
        use(pie, "100", identity="temp:pie", label="Pie"), use(red, "80", identity="temp:direct", label="Direct")]})
    baked, direct_use = [(entry["id"],) for entry in dinner["document"]["components"]]
    filling = (baked[0], pie["document"]["components"][0]["id"])
    saved(client, dinner, 0, [chosen(filling, red, stock_amount="120"), chosen(direct_use, red, sourcing="buy")])
    # The pie's yield is one unit, so its own batch can no longer be worked out from grams.
    count(client, pie_food, "0", "g", operation="eaten", version=1)

    plan = view(client, dinner)

    assert [tuple(entry["path"]) for entry in plan["uses"]] == [baked, direct_use]
    assert shares(plan, direct_use) == [("80", "0", "0")]
    assert bought(plan) == []
    assert [(b["held"], b["remaining"]) for b in plan["prepared_stock"] if b["food_id"] == food_id] == [("0", "70")]


@pytest.mark.parametrize("amount", ["0", "50"])
def test_an_always_available_food_is_never_bought_or_made(platform, amount):
    client = platform.register()
    food_id = prepared_food(client)
    track(client, food_id, "always")
    red, dinner, uses = direct(client, food_id, ("120",))

    plan = preview(client, dinner, component_choices=[
        chosen(uses[0], red, stock_amount=amount, sourcing="buy")])

    assert shares(plan, uses[0]) == [("120", "0", "0")]
    assert bought(plan) == [] and plan["batches"] == []


def test_held_stock_is_not_given_to_an_ingredient_line(platform):
    client = platform.register()
    food_id = stocked(client)
    reading = line("100 g red sauce", "temp:line")
    reading["interpretation"]["requirements"][0]["choices"][0]["food_id"] = food_id
    red, dinner, uses = direct(client, food_id, ("80",), ingredients=[reading])

    plan = preview(client, dinner, component_choices=[chosen(uses[0], red, stock_amount="200")])

    assert used(plan, uses[0])["supply"]["held"] == "70"
    row, = plan["stock_check"]["rows"]
    assert (row["allocated"], row["shortfall"]) == ("0", "100")
