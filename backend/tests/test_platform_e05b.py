"""E05B: one dinner's quantities, choices and stock through the public API."""
from fractions import Fraction
import hashlib
import itertools
import random

import pytest

from platform_app.persistence import encode
from platform_app.stock_check import certainly_missing
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import dish_of, food, installation, meal, platform, recipe, restore_backup  # noqa: F401
from tests.test_platform_e04b import evidence, preview as plan_preview, reyield, sauce as plain_sauce, use, view as plan_view
from tests.test_platform_e04c import count, prepared_food, quantity_mode
from tests.test_platform_e05a import edit, everything, purge, put, removal, archive, review, rows, view

BUTTER, OIL = "food:butter", "food:olive-oil"


def choice(name, food_id, amount, unit="g", **extra):
    return {"food": name, "amount": {"value": amount, "unit": unit}, **({"food_id": food_id} if food_id else {}), **extra}


def line(text, *choices, **changes):
    return {"text": text, "interpretation": {"requirements": [{"choices": list(choices)}]}, **changes}


def butter(amount):
    return line(f"{amount} g butter", choice("butter", BUTTER, amount))


def either(amount, oil=None):
    return line(f"{amount} g butter or olive oil", choice("butter", BUTTER, amount),
                choice("olive oil", OIL, oil or amount))


def cook(client, title, *lines, **document):
    return recipe(client, title, {"title": title, "ingredients": list(lines), **document})


def requirement(made, index=0):
    return made["document"]["ingredients"][index]["interpretation"]["requirements"][0]


def picked(made, index, option, **changes):
    asked = requirement(made, index)
    return {asked["id"]: {"choice_id": asked["choices"][option]["id"], "explicit": True, **changes}}


def ask(client, dishes, multiplier="1", **changes):
    """The response to a preview. Dishes without an ID are named by position."""
    named = [{**dish, "id": dish["id"] or f"temp:{index}"} for index, dish in enumerate(dishes)]
    return client.post("/api/meals/preview", json={"multiplier": multiplier, "dishes": named, **changes})


def preview(client, dishes, multiplier="1", **changes):
    response = ask(client, dishes, multiplier, **changes)
    assert response.status_code == 200, response.text
    return response.json()


def plan(client, dishes, multiplier="1", **changes):
    shown = preview(client, dishes, multiplier, **changes)
    assert shown["ready"], shown
    return shown["plan"]


def need(found, name):
    match, = [entry for entry in found["needs"] if entry["food"].casefold() == name.casefold()]
    return match


def taken(found, name):
    """What each line of one food needs and gets, in dinner order."""
    return [(row["needed"][1], row["allocated"]) for row in found["rows"] if row["food"] == name]


def to_buy(found):
    return [(entry["food"], entry["unit"], entry["shortfall"]) for entry in found["suggestions"]]


def steak_dinner(client):
    """Steak ×4, mash ×6, asparagus omitted, sauce ×1. One portion each."""
    potatoes = food(client, "Potatoes")["id"]
    steak = cook(client, "Steak", butter("10"))
    mash = cook(client, "Mash", line("225 g potatoes", choice("potatoes", potatoes, "225")), butter("10"))
    asparagus = cook(client, "Asparagus", butter("20"))
    sauce = cook(client, "Sauce", butter("30"))
    return [dish_of(steak, "4"), dish_of(mash, "6"), dish_of(asparagus, included=False), dish_of(sauce)]


# Dinner totals


def test_the_steak_dinner_totals(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    found = plan(client, dishes)

    total = need(found, "butter")
    assert (total["needed"], total["allocated"], total["shortfall"], total["status"]) == (
        ["130", "130"], "100", "30", "short")
    shares = total["contributions"]
    assert [(s["dish_id"], s["needed"][1], s["shortfall"]) for s in shares] == [
        ("temp:0", "40", "0"), ("temp:1", "60", "0"), ("temp:3", "30", "30")]
    assert [(s["recipe_id"], s["revision_id"]) for s in shares] == [
        (dish["recipe_id"], dish["revision_id"]) for dish in (dishes[0], dishes[1], dishes[3])]
    potatoes = need(found, "potatoes")
    # Nobody tracks potatoes, and the total still shows.
    assert (potatoes["needed"], potatoes["shortfall"], potatoes["status"]) == (["1350", "1350"], None, "unknown")
    assert [entry["dish_id"] for entry in found["dishes"]] == ["temp:0", "temp:1", "temp:3"]
    assert "temp:2" not in encode(found["needs"]) + encode(found["rows"])

    suggested, = [entry for entry in found["suggestions"] if entry["food_id"] == BUTTER]
    assert (suggested["shortfall"], [s["needed"][1] for s in suggested["contributions"]]) == ("30", ["40", "60", "30"])


@pytest.mark.parametrize("stocked, needed", [("100", "160"), ("0", "260")])
def test_a_shortage_stays_with_the_food_asked_for(platform, stocked, needed):
    client = platform.register()
    count(client, BUTTER, stocked)
    found = plan(client, steak_dinner(client), "2")
    assert need(found, "butter")["needed"] == ["260", "260"]
    assert need(found, "potatoes")["needed"] == ["2700", "2700"]
    # Unsalted butter would satisfy each line, but there is none to use.
    assert [entry for entry in to_buy(found) if "utter" in entry[0]] == [("Butter", "g", needed)]


def test_a_food_that_satisfies_the_line_still_covers_it(platform):
    client = platform.register()
    count(client, "food:unsalted-butter", "100")
    found = plan(client, steak_dinner(client))
    total = need(found, "butter")
    assert (total["needed"], total["allocated"], total["shortfall"]) == (["130", "130"], "100", "30")
    # Shopping asks for butter, and still lists the lines the other food covers.
    suggested, = [entry for entry in found["suggestions"] if entry["food_id"] == BUTTER]
    assert (suggested["shortfall"], len(suggested["contributions"])) == ("30", 3)


def test_two_dishes_of_one_recipe_stay_apart(platform):
    client = platform.register()
    red = recipe(client, "red", plain_sauce())
    made = cook(client, "Toast", butter("10"), line("1 slice sourdough", choice("sourdough", None, "1", "slice")),
                {"text": "Something nice"}, components=[use(red, "200")])
    found = plan(client, [dish_of(made), dish_of(made, "2")])
    assert need(found, "butter")["needed"] == ["30", "30"]
    assert len({(row["dish_id"], row["batch_id"], row["requirement_id"]) for row in found["rows"]}) == len(found["rows"]) == 8
    batches = [batch["batch_id"] for dish in found["dishes"] for batch in dish["batches"]]
    assert len(set(batches)) == 2
    assert [w["dish_id"] for w in found["warnings"] if w["code"] == "unresolved_line"] == ["temp:0", "temp:1"]
    # Lines without a food cannot be added up, so each dish asks for its own.
    apart = [(entry["dish_id"], entry["contributions"][0]["dish_id"]) for entry in found["suggestions"]
             if entry["food"] in ("sourdough", "Something nice")]
    assert sorted(apart) == [("temp:0", "temp:0")] * 2 + [("temp:1", "temp:1")] * 2


# Joint choices


def both(client, amount="100"):
    quantity_mode(client, OIL)
    count(client, BUTTER, amount)
    count(client, OIL, amount)


@pytest.mark.parametrize("turned", [False, True])
def test_joint_choices_in_either_dish_order(platform, turned):
    client = platform.register()
    both(client)
    cake, greens = cook(client, "Cake", butter("100")), cook(client, "Greens", either("100"))
    dishes = [dish_of(cake), dish_of(greens)]
    found = plan(client, dishes[::-1] if turned else dishes)
    assert found["required"] == "ready" and to_buy(found) == []
    assert taken(found, "Butter") == taken(found, "Olive oil") == [("100", "100")]
    assert need(found, "olive oil")["contributions"][0]["recipe_id"] == greens["id"]

    pinned = [dish_of(cake, selections=picked(cake, 0, 0)), dish_of(greens, selections=picked(greens, 0, 0))]
    short = plan(client, pinned[::-1] if turned else pinned)
    assert short["required"] == "short" and to_buy(short) == [("Butter", "g", "100")]
    assert need(short, "butter")["needed"] == ["200", "200"]


def fat_that_either_supplies(client):
    """A household food that butter and olive oil both satisfy."""
    fat = food(client, "Cooking fat")["id"]
    for name in (BUTTER, OIL):
        response = client.post(f"/api/catalog/foods/{name}/relations", json={
            "operation_id": "fat-" + name, "target_id": fat, "kind": "satisfies", "note": "Either works"})
        assert response.status_code == 201, response.text
    quantity_mode(client, fat)
    return fat


def test_a_learned_preference_yields_to_coverage(platform):
    client = platform.register()
    fat = fat_that_either_supplies(client)
    both(client)
    fry = cook(client, "Fry", line("100 g cooking fat", choice("cooking fat", fat, "100")))
    for index in range(2):
        taught = cook(client, f"Taught {index}", line("100 g cooking fat", choice("cooking fat", fat, "100")))
        shown = plan_view(client, taught)
        saved = client.put(f"/api/recipes/{taught['id']}/cooking-plan", json={
            "operation_id": f"teach-{index}", "base_revision": taught["revision_id"], "version": 0, "scale": "1",
            "checked": [], "component_choices": [],
            "selections": {name: {**value, "explicit": True, "stock_food_id": BUTTER}
                           for name, value in shown["selections"].items()}})
        assert saved.status_code == 200, saved.text

    alone = plan(client, [dish_of(fry)])["rows"][0]
    assert (alone["food_id"], alone["food_preference"]["origin"]) == (BUTTER, "learned")
    cake = cook(client, "Cake", butter("100"))
    found = plan(client, [dish_of(fry), dish_of(cake)])
    assert found["required"] == "ready"
    assert found["rows"][0]["food_id"] == OIL and found["rows"][0]["food_preference"]["origin"] == "learned"


def test_exhausted_search_is_unresolved(platform):
    client = platform.register()
    both(client, "10")
    made = cook(client, "Many", *[either("1") for _ in range(26)])
    found = plan(client, [dish_of(made), dish_of(made)])
    states = [row["status"] for row in found["rows"]]
    assert found["search_limited"] and found["required"] == "uncertain"
    assert (states.count("sufficient"), states.count("unknown")) == (20, 32)
    # Nobody proved these short, so none is called missing.
    assert {entry["shortfall_min"] for entry in found["needs"]} == {"0"}


def test_optional_and_alternative_choices(platform):
    client = platform.register()
    quantity_mode(client, OIL)
    count(client, OIL, "200", "ml")
    made = cook(client, "Greens", line("30 g butter or 20 ml olive oil", choice("butter", BUTTER, "30"),
                                       choice("olive oil", OIL, "20", "ml")),
                line("5 g butter to finish", choice("butter", BUTTER, "5"), optional=True),
                steps=[{"text": "Melt the butter."}], convention="metric")
    dish = dish_of(made, "2")
    found = plan(client, [dish])
    assert need(found, "olive oil")["needed"] == ["40", "40"] and need(found, "butter")["needed"] == ["10", "10"]
    step, = found["dishes"][0]["steps"]
    assert "Use olive oil · 40 ml" in step["adjustments"]
    # Stock picked the oil. Nothing says the cook did.
    assert found["dishes"][0]["requirements"][0]["explicit"] is False

    garnish = requirement(made, 1)["id"]
    left_out = {garnish: {"choice_id": requirement(made, 1)["choices"][0]["id"], "included": False,
                          "inclusion_explicit": True}}
    without = plan(client, [{**dish, "selections": left_out}])
    assert [entry["food"] for entry in without["needs"]] == ["Olive oil"]
    seen = review(client, [dish])["dishes"][0]["requirements"]
    assert [entry["included"] for entry in seen] == [True, True]

    # A preference to omit it applies here as it does to the recipe's own plan.
    remembered = client.post("/api/learning/override", json={
        "operation_id": "omit", "capability": "cook.optional", "subject": subject(made, garnish), "value": "omit"})
    assert remembered.status_code == 200, remembered.text
    shown = preview(client, [dish])
    assert [entry["food"] for entry in shown["plan"]["needs"]] == ["Olive oil"]
    assert [entry["included"] for entry in shown["dishes"][0]["requirements"]] == [True, False]
    wanted = {garnish: {**left_out[garnish], "included": True}}
    assert need(plan(client, [{**dish, "selections": wanted}]), "butter")["needed"] == ["10", "10"]


def subject(made, identity):
    from platform_app.preference_subjects import subject_key
    return subject_key("optional", made["id"], identity)


# Prepared and raw stock


def competing(client, red_sauce="150", **changes):
    """Pasta and Pizza use Red sauce. Salad, Greens and Cake want what its batches want."""
    tomato = prepared_food(client, "Tomatoes")
    quantity_mode(client, OIL)
    count(client, BUTTER, "100")
    count(client, OIL, "100")
    count(client, tomato, "80")
    red = prepared_food(client)
    count(client, red, red_sauce)
    sauce = recipe(client, "red", {
        "title": "Sauce", "outputs": [{"id": "temp:red", "label": "Sauce", "food_id": red,
                                       "yield": {"amount": "400", "unit": "g"}}],
        "ingredients": [{**line("200 g tomatoes", choice("tomatoes", tomato, "200")), "id": "temp:t"},
                        {**either("80"), "id": "temp:f"},
                        {**line("1 bay leaf", choice("bay leaf", None, "1", "unit")), "id": "temp:leaf"}],
        "steps": [{"id": "temp:s", "text": "Stir."}],
        "engineering": {"complete": True, "totals": [{"ingredient_id": "temp:leaf", "quantity": "1", "unit": "unit"}],
                        "actions": [{"id": "mix", "step_id": "temp:s", "label": "Stir", "inputs": [
                            {"source": "ingredient", "source_id": "temp:t"},
                            {"source": "ingredient", "source_id": "temp:f"},
                            {"source": "ingredient", "source_id": "temp:leaf", "scale_mode": "fixed", "quantity": "1"}]}]}})
    pasta = cook(client, "Pasta", components=[use(sauce, "200")])
    pizza = cook(client, "Pizza", components=[use(sauce, "150")])
    salad = cook(client, "Salad", line("50 g tomatoes", choice("tomatoes", tomato, "50")))
    greens, cake = cook(client, "Greens", either("50")), cook(client, "Cake", butter("100"))
    return red, sauce, [dish_of(made, id=made["document"]["title"]) for made in (pasta, pizza, salad, greens, cake)]


def linked(dish, sauce, client, **changes):
    """The dish with a choice for its one linked use."""
    document = client.get(f"/api/recipes/{dish['recipe_id']}").json()["document"]
    return {**dish, "component_choices": [{
        "path": [document["components"][0]["id"]], "revision_id": sauce["revision_id"],
        "output_id": sauce["document"]["outputs"][0]["id"], **changes}]}


AS_LISTED = {"Pasta": ("150", "0", "50"), "Pizza": ("0", "0", "150")}
PIZZA_FIRST = {"Pasta": ("0", "0", "200"), "Pizza": ("150", "0", "0")}


@pytest.mark.parametrize("turned, changes, shares, batches, tomatoes, oil, leaves", [
    (False, None, AS_LISTED, {"Pasta": ("1/8", "25", "10"), "Pizza": ("3/8", "75", "30")}, ("150", "70"), "90", 2),
    (True, None, PIZZA_FIRST, {"Pasta": ("1/2", "100", "40")}, ("150", "70"), "90", 1),
    (False, {"stock_amount": "150"}, PIZZA_FIRST, {"Pasta": ("1/2", "100", "40")}, ("150", "70"), "90", 1),
    (True, {"stock_amount": "150"}, PIZZA_FIRST, {"Pasta": ("1/2", "100", "40")}, ("150", "70"), "90", 1),
    (False, {"sourcing": "buy"}, {"Pasta": ("150", "0", "50"), "Pizza": ("0", "150", "0")},
     {"Pasta": ("1/8", "25", "10")}, ("75", "0"), "60", 1),
])
def test_the_competing_dinner(platform, turned, changes, shares, batches, tomatoes, oil, leaves):
    client = platform.register()
    red, sauce, dishes = competing(client)
    if changes:
        dishes[1] = linked(dishes[1], sauce, client, **changes)
    if turned:
        dishes[:2] = dishes[1::-1]
    found = plan(client, dishes)

    supplies = {dish["dish_id"]: dish["uses"][0]["supply"] for dish in found["dishes"] if dish["uses"]}
    assert {name: (s["stored"], s["bought"], s["made"]) for name, s in supplies.items()} == shares
    made = {dish["dish_id"]: batch for dish in found["dishes"] for batch in dish["batches"]}
    assert {name: (b["scale"], *(i["amount"]["value"] for i in b["inputs"][:2])) for name, b in made.items()} == batches
    # The batch shows the oil it will use, and keeps the line open for stock to decide again.
    for batch in made.values():
        fat = batch["inputs"][1]
        assert (fat["food"], fat["selection"]["explicit"], batch["requirements"][1]["food"]) == ("olive oil", False, "olive oil")
        assert fat["selection"]["choice_id"] == requirement(sauce, 1)["choices"][0]["id"]

    total = need(found, "tomatoes")
    assert (total["needed"][1], total["shortfall"]) == tomatoes
    assert need(found, "olive oil")["needed"][1] == need(found, "olive oil")["allocated"] == oil
    assert need(found, "butter")["allocated"] == "100"
    assert len([entry for entry in found["needs"] if entry["food"] == "bay leaf"]) == leaves
    assert [(b["recorded"], b["allocated"], b["remaining"]) for b in found["prepared_stock"]] == [("150", "150", "0")]
    # Every balance is spent once, whoever draws on it.
    spent = {}
    for row in found["rows"]:
        if row["needed"]:
            spent[row["food"]] = spent.get(row["food"], 0) + Fraction(row["allocated"])
    assert spent["Butter"] <= 100 and spent["Olive oil"] <= 100 and spent["Tomatoes"] <= 80


def test_the_batches_share_raw_stock_with_the_dishes(platform):
    client = platform.register()
    _, _, dishes = competing(client)
    found = plan(client, dishes)
    assert taken(found, "Tomatoes") == [("25", "25"), ("75", "55"), ("50", "0")]
    shares = need(found, "tomatoes")["contributions"]
    assert [(s["dish_id"], bool(s["batch_id"]), len(s["paths"]), s["shortfall"]) for s in shares] == [
        ("Pasta", True, 1, "0"), ("Pizza", True, 1, "20"), ("Salad", False, 0, "50")]
    assert sorted(to_buy(found)) == [("Tomatoes", "g", "70"), ("bay leaf", None, None), ("bay leaf", None, None)]
    assert found["required"] == "short"


def test_bought_portions_are_a_need_of_their_own(platform):
    client = platform.register()
    red, sauce, dishes = competing(client)
    dishes[1] = linked(dishes[1], sauce, client, sourcing="buy")
    found = plan(client, dishes)
    assert ("Red sauce", "g", "150") in to_buy(found)
    bought = need(found, "Red sauce")
    share, = bought["contributions"]
    assert (bought["needed"], bought["shortfall"], bought["status"]) == (["150", "150"], "150", "short")
    assert (share["dish_id"], share["requirement_id"], share["recipe_id"]) == ("Pizza", None, sauce["id"])
    assert share["paths"] == [dishes[1]["component_choices"][0]["path"]]


def test_a_line_gets_what_linked_uses_leave(platform):
    client = platform.register()
    red, _, dishes = competing(client, "400")
    dip = cook(client, "Dip", line("60 g red sauce", choice("red sauce", red, "60")))
    found = plan(client, [dish_of(dip, id="Dip"), *dishes])
    assert not any(dish["batches"] for dish in found["dishes"])
    row = found["rows"][0]
    assert (row["dish_id"], row["allocated"], row["shortfall"]) == ("Dip", "50", "10")


def test_one_recipe_expands_as_before(platform):
    client = platform.register()
    _, sauce, dishes = competing(client)
    pasta = client.get(f"/api/recipes/{dishes[0]['recipe_id']}").json()
    shown = plan_view(client, pasta)
    batch, = shown["batches"]
    inputs = sorted([requirement(sauce, index)["id"], requirement(sauce, index)["choices"][0]["id"], True, None, None, "1",
                     "fixed" if index == 2 else "normal", None, "", False] for index in range(3))
    key = hashlib.sha256(encode([sauce["id"], sauce["revision_id"], sauce["document"]["outputs"][0]["id"], inputs, []
                                 ]).encode()).hexdigest()
    path = [pasta["document"]["components"][0]["id"]]
    assert batch["batch_id"] == hashlib.sha256(encode(["batch-1", pasta["id"], key, [path]]).encode()).hexdigest()
    # Its raw ingredients stay out of the recipe's own stock check, which says so.
    assert shown["stock_check"]["rows"] == [] and shown["stock_check"]["linked_unchecked"] is True
    assert [item["food"] for item in batch["inputs"]] == ["tomatoes", "butter", "bay leaf"]


def test_the_meal_limit_on_linked_uses(platform):
    client = platform.register()
    red = recipe(client, "red", plain_sauce())
    many = cook(client, "Many", components=[use(red, "1", identity=f"temp:{i}", label=str(i)) for i in range(100)])
    fits = plan(client, [dish_of(many)] * 10)
    assert fits["expansion"]["problem"] is None and sum(len(d["uses"]) for d in fits["dishes"]) == 1000
    found = plan(client, [dish_of(many)] * 11)
    assert found["expansion"] == {"complete": False, "problem": "too_many_paths"}
    assert [(d["uses"], d["batches"]) for d in found["dishes"]] == [([], [])] * 11
    assert found["required"] == "uncertain"


def test_a_changed_linked_recipe_waits_for_approval(platform):
    client = platform.register()
    red = recipe(client, "red", plain_sauce())
    pasta = cook(client, "Pasta", components=[use(red, "200")])
    head = reyield(client, red, "200")
    found = plan(client, [dish_of(pasta)])
    assert (found["needs"], found["rows"], found["required"]) == ([], [], "uncertain")
    warning, = found["warnings"]
    assert (warning["code"], warning["dish_id"], warning["flags"]) == ("not_expanded", "temp:0", ["changed"])
    approved = preview(client, [linked(dish_of(pasta), head, client)])
    assert need(approved["plan"], "tomatoes")["needed"] == ["200", "200"]
    batch, = approved["plan"]["dishes"][0]["batches"]
    assert batch["revision_id"] == head["revision_id"]
    # Another revision of the linked recipe is another plan, though it needs the same.
    renamed = edit(client, head, title="Red sauce again")
    again = preview(client, [linked(dish_of(pasta), renamed, client)])
    assert need(again["plan"], "tomatoes")["needed"] == ["200", "200"]
    assert again["plan"]["dishes"][0]["batches"][0]["revision_id"] == renamed["revision_id"]
    assert again["preview_digest"] != approved["preview_digest"]


def test_an_extra_that_cannot_be_made_is_not_ready(platform):
    client = platform.register()
    red, sauce, (pasta, *_) = competing(client, red_sauce="200")
    assert plan(client, [pasta])["required"] == "ready"
    found = plan(client, [linked(pasta, sauce, client, extra_amount="500000")])
    assert (found["expansion"]["complete"], found["required"]) == (False, "uncertain")
    warning, = found["warnings"]
    assert (warning["code"], warning["problem"], warning["dish_id"]) == ("not_expanded", "scale_limit", "Pasta")


# Uncertain needs


def test_uncertain_needs_are_never_definite(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    count(client, BUTTER, "2", "bag")
    made = cook(client, "Bake", butter("130"), {"text": "A knob of something"},
                line("Salt to taste", {"food": "salt", "food_id": "food:salt", "amount": {"kind": "to_taste"}}),
                line("Half the leftover butter", {"food": "butter", "food_id": BUTTER, "amount": {"kind": "unspecified"}}))
    found = plan(client, [dish_of(made)])
    total = need(found, "butter")
    assert (total["shortfall"], total["shortfall_min"], total["status"]) == ("30", "0", "unknown")
    row = found["rows"][0]
    assert row["status"] == "unknown" and ("bag", "2") in [(d["unit"], d["value"]) for d in row["stock_detail"]]
    # Neither the salt nor the leftover adds an amount.
    assert total["needed"] == ["130", "130"] and [entry["food"] for entry in found["needs"]] == ["Butter"]
    leftover = found["rows"][2]
    assert (leftover["status"], leftover["shortfall"]) == ("unknown", None)
    assert found["required"] == "uncertain"
    assert [(w["code"], w["text"]) for w in found["warnings"]] == [("unresolved_line", "A knob of something")]


def test_a_remainder_without_a_total_stays_unknown(platform):
    client = platform.register()
    made = recipe(client, "cake", {"title": "Cake", "ingredients": [{**butter("100"), "id": "temp:b"}],
                                   "steps": [{"id": "temp:s", "text": "Mix."}],
                                   "engineering": {"complete": False, "totals": [], "actions": [
                                       {"id": "mix", "step_id": "temp:s", "label": "Mix", "inputs": [
                                           {"source": "ingredient", "source_id": "temp:b", "remainder": True}]}]}})
    found = plan(client, [dish_of(made, "2")])
    assert [item["resolved_quantity"] for item in found["dishes"][0]["engineering_inputs"]] == [None]


def test_a_substitute_without_evidence_needs_review(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    made = cook(client, "Cake", butter("50"))
    swapped = dish_of(made, selections=picked(made, 0, 0, substitute="ghee", substitution_factor="1/2"))
    found = plan(client, [swapped, dish_of(made)])
    warning, = found["warnings"]
    assert (warning["code"], warning["dish_id"], warning["text"]) == ("unverified_substitute", "temp:0", "ghee instead of butter")
    ghee = need(found, "ghee")
    assert (ghee["needed"], ghee["status"], ghee["shortfall"], ghee["food_id"]) == (["25", "25"], "unknown", None, None)
    assert need(found, "butter")["status"] == "sufficient" and found["required"] == "uncertain"


def test_a_line_waiting_for_its_factor_counts_nothing_yet(platform):
    client = platform.register()
    red = recipe(client, "red", plain_sauce({"scale_mode": "custom", "custom_factor": "3", "quantity": "1"}))
    pasta = cook(client, "Pasta", components=[use(red, "200")])
    found = plan(client, [dish_of(pasta)])
    assert [w["code"] for w in found["warnings"]] == ["pending_scale"]
    assert [entry["food"] for entry in found["needs"]] == ["tomatoes"] and len(found["rows"]) == 1
    assert found["required"] == "uncertain"


def test_totals_in_accounting_and_opaque_units(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    assert need(plan(client, dishes), "butter")["accounting"] is None

    def prefer(name, food_id, unit):
        response = client.post("/api/measurements/accounting", json={
            "operation_id": "unit-" + unit, "food": name, "food_id": food_id, "basis": "consumption", "unit": unit})
        assert response.status_code == 200, response.text
    prefer("butter", BUTTER, "kg")
    total = need(plan(client, dishes), "butter")
    assert total["accounting"] == {"unit": "kg", "needed": ["13/100", "13/100"], "allocated": "1/10",
                                   "shortfall": "3/100", "shortfall_min": "3/100", "estimated": False}
    assert (total["unit"], total["needed"]) == ("g", ["130", "130"])
    # Without evidence a cup of butter cannot be told, so grams stay.
    prefer("butter", BUTTER, "cup")
    assert need(plan(client, dishes), "butter")["accounting"] is None

    garlic = [line(f"{amount} {unit} garlic", choice("garlic", "food:garlic", amount, unit))
              for amount, unit in (("2", "cloves"), ("3", "clove"), ("1", "bulb"))]
    thyme = [line(f"{amount} sprigs thyme", choice("thyme", None, amount, "sprig")) for amount in ("1", "2")]
    found = plan(client, [dish_of(cook(client, "One", garlic[0], garlic[2], thyme[0])),
                          dish_of(cook(client, "Two", garlic[1], thyme[1]))])
    assert [(e["unit"], e["needed"][1]) for e in found["needs"] if e["food"] == "Garlic"] == [("clove", "5"), ("bulb", "1")]
    # Thyme has no linked food, so two dishes' sprigs might not be the same thing.
    assert [(e["unit"], e["needed"][1]) for e in found["needs"] if e["food"] == "thyme"] == [("sprig", "1"), ("sprig", "2")]


# What a preview is and is not


def test_the_digest_follows_what_it_read(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    count(client, "food:milk", "1", "l")
    dishes = steak_dinner(client)
    first = preview(client, dishes)
    assert len(first["preview_digest"]) == 64 and preview(client, dishes) == first
    count(client, "food:milk", "2", "l", version=1, operation="milk")
    assert preview(client, dishes)["preview_digest"] == first["preview_digest"]
    count(client, BUTTER, "100", version=1, operation="again")
    counted = preview(client, dishes)
    assert counted["preview_digest"] != first["preview_digest"] and counted["plan"] == first["plan"]
    head = edit(client, {"id": dishes[3]["recipe_id"], "revision_id": dishes[3]["revision_id"],
                         "document": client.get(f"/api/recipes/{dishes[3]['recipe_id']}").json()["document"]}, title="Sauce 2")
    moved = [*dishes[:3], {**dishes[3], "revision_id": head["revision_id"]}]
    after = preview(client, moved)
    assert after["preview_digest"] != counted["preview_digest"]
    assert after["plan"]["dishes"][2]["revision_id"] == head["revision_id"]


def test_a_preview_writes_nothing(platform):
    client = platform.register()
    _, sauce, dishes = competing(client)
    saved = meal(client, [{**dish, "id": None} for dish in dishes], multiplier="1")
    before = everything(platform)
    dishes[1] = linked(dishes[1], sauce, client, stock_amount="20", extra_amount="50", separate=True)
    shown = preview(client, dishes, "3")
    assert shown["ready"] and shown["plan"]["suggestions"]
    assert preview(client, saved["dishes"], meal_id=saved["id"], version=saved["version"])["ready"]
    assert everything(platform) == before


def test_a_stale_meal_version_is_refused(platform):
    client = platform.register()
    saved = meal(client, steak_dinner(client), multiplier="1")
    newer = put(client, saved, "bigger", multiplier="2").json()
    before = everything(platform)
    refused = ask(client, saved["dishes"], meal_id=saved["id"], version=saved["version"])
    assert refused.status_code == 409
    assert (refused.json()["detail"]["code"], refused.json()["detail"]["version"]) == ("meal_changed", newer["version"])
    assert everything(platform) == before
    assert preview(client, saved["dishes"], meal_id=saved["id"], version=newer["version"])["preview_digest"]


def test_preview_refusals(platform):
    a, b = platform.register(), platform.register("bob")
    made = cook(a, "Cake", butter("50"))
    red = recipe(a, "red", plain_sauce())
    pasta = cook(a, "Pasta", components=[use(red, "200")])
    saved = meal(a, [(made,)], multiplier="1")
    theirs = food(b, "Secret fat")["id"]
    good = {**dish_of(made), "id": "temp:a"}

    signed_out = platform.client()
    assert ask(signed_out, [good]).status_code == 401
    # Another household's meal and foods do not exist here. Its recipes are links that need repair.
    assert ask(b, [good], meal_id=saved["id"], version=1).status_code == 404
    pinned = {**good, "selections": picked(made, 0, 0, stock_food_id=theirs)}
    assert ask(a, [pinned]).status_code == 404
    keep = linked({**dish_of(pasta), "id": "temp:p"}, red, a, extra_amount="10", retained_food_id=theirs)
    assert ask(a, [keep]).status_code == 404
    foreign = preview(b, [good])
    assert (foreign["ready"], foreign["plan"], foreign["dishes"][0]["flags"]) == (False, None, ["missing"])
    assert "Cake" not in encode(foreign)
    own = cook(b, "Own", components=[use(recipe(b, "red-b", plain_sauce()), "200")])
    crossed = linked({**dish_of(own), "id": "temp:o"}, red, b)
    assert preview(b, [crossed])["dishes"][0]["incompatible_components"] == [crossed["component_choices"][0]["path"]]

    twice = linked({**dish_of(pasta), "id": "temp:p"}, red, a)
    twice["component_choices"] *= 2
    bodies = [{"dishes": [good, good]}, {"dishes": [{**good, "id": None}]}, {"dishes": [{**good, "id": ""}]},
              {"dishes": [good], "version": 1}, {"dishes": [good], "meal_id": saved["id"]}, {"dishes": [twice]},
              {"dishes": [{**good, "factor": "0"}]}, {"dishes": [good], "multiplier": "1001"},
              {"dishes": [good], "operation_id": "no"}]
    for body in bodies:
        refused = a.post("/api/meals/preview", json=body)
        assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "invalid_request"), body


def test_a_dish_that_cannot_be_resolved_is_named(platform):
    client = platform.register()
    made = cook(client, "Cake", butter("50"))
    other = food(client, "Suet")["id"]
    bad = {**dish_of(made, selections=picked(made, 0, 0, stock_food_id=other)), "id": "temp:bad"}
    refused = ask(client, [{**dish_of(made), "id": "temp:a"}, bad])
    assert refused.status_code == 422
    assert (refused.json()["detail"]["code"], refused.json()["detail"]["dish_id"]) == ("invalid_request", "temp:bad")


def test_amounts_too_precise_to_add_up_name_their_dish(platform):
    client = platform.register()
    primes = [n for n in range(3, 9000, 2) if all(n % d for d in range(3, int(n ** .5) + 1, 2))][-400:]
    red = recipe(client, "red", plain_sauce())
    dishes = []
    for index in range(4):
        made = cook(client, f"Fine {index}", components=[
            use(red, f"1/{prime}", identity=f"temp:{prime}", label=str(prime)) for prime in primes[index::4]])
        # Apart, each use is its own batch with its own denominator.
        dishes.append(dish_of(made, component_choices=[
            {"path": [entry["id"]], "revision_id": red["revision_id"],
             "output_id": red["document"]["outputs"][0]["id"], "separate": True}
            for entry in made["document"]["components"]]))
    assert preview(client, dishes[:2])["plan"]["needs"]
    refused = ask(client, dishes)
    assert refused.status_code == 422 and refused.json()["detail"]["dish_id"] in ("temp:2", "temp:3")


# Saved and unready meals


def test_an_unready_meal_allocates_nothing(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    sauce = client.get(f"/api/recipes/{dishes[3]['recipe_id']}").json()
    edit(client, sauce, title="Sauce 2")
    shown = preview(client, dishes)
    assert (shown["ready"], shown["plan"], shown["preview_digest"]) == (False, None, None)
    assert [dish["flags"] for dish in shown["dishes"]] == [[], [], [], ["changed"]]
    # The same dish left out needs no repair.
    assert plan(client, [*dishes[:3], {**dishes[3], "included": False}])
    empty = preview(client, [{**dish, "included": False} for dish in dishes])
    assert (empty["ready"], empty["plan"]) == (False, None)


def nested_dish(client):
    """A dish that reaches a sauce through a pie, with a choice at each level."""
    red = recipe(client, "red", plain_sauce())
    pie = recipe(client, "pie", {"title": "Pie", "outputs": [{"label": "Pie", "yield": {"amount": "1", "unit": "unit"}}],
                                 "components": [use(red, "100")]})
    dinner = cook(client, "Dinner", components=[use(pie, "1", "unit")])
    top = [dinner["document"]["components"][0]["id"]]
    low = [*top, pie["document"]["components"][0]["id"]]
    choices = [{"path": low, "revision_id": red["revision_id"], "output_id": red["document"]["outputs"][0]["id"],
                "extra_amount": "20"},
               {"path": top, "revision_id": pie["revision_id"], "output_id": pie["document"]["outputs"][0]["id"]}]
    return red, pie, dinner, choices


def test_a_choice_that_no_longer_fits_is_named(platform):
    client = platform.register()
    red, pie, dinner, choices = nested_dish(client)
    dish = {**dish_of(dinner, component_choices=choices), "id": "temp:d"}
    assert plan(client, [dish])
    emptied = edit(client, dinner, components=[])
    shown = preview(client, [{**dish, "revision_id": emptied["revision_id"]}])
    broken = shown["dishes"][0]
    assert broken["incompatible_components"] == [choices[1]["path"], choices[0]["path"]]
    assert (shown["ready"], shown["plan"], broken["flags"], broken["incompatible"]) == (False, None, [], [])
    # A bad choice above hides whatever is chosen below it.
    choices[1]["output_id"] = "gone"
    shown = review(client, [dish])
    assert shown["dishes"][0]["incompatible_components"] == [choices[1]["path"], choices[0]["path"]]
    kept = {**dish, "id": None}
    assert client.post("/api/meals", json={"operation_id": "bad", "name": "Bad", "dishes": [kept]}).status_code == 422
    assert rows(platform, "SELECT 1 FROM meals") == []


def test_linked_choices_survive_save_restart_and_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    with installation(path) as first:
        client = first.register()
        red, _, dinner, choices = nested_dish(client)
        body = {"operation_id": "meal", "name": "Pie night", "multiplier": "1",
                "dishes": [dish_of(dinner, component_choices=choices), dish_of(dinner)]}
        response = client.post("/api/meals", json=body)
        assert response.status_code == 201, response.text
        saved = response.json()
        # A parent's choice is listed before the one below it, and defaults stay out.
        assert [c["path"] for c in saved["dishes"][0]["component_choices"]] == [choices[1]["path"], choices[0]["path"]]
        assert saved["dishes"][0]["component_choices"][1]["extra_amount"] == "20"
        assert "sourcing" not in saved["dishes"][0]["component_choices"][0] and saved["dishes"][1]["component_choices"] == []
        seen = view(client, saved["id"])
        assert [d["component_choices"] for d in seen["dishes"]] == [d["component_choices"] for d in saved["dishes"]]
        assert client.post("/api/meals", json=body).json() == saved
        changed = {**body, "dishes": [dish_of(dinner), dish_of(dinner)]}
        assert client.post("/api/meals", json=changed).status_code == 409

        cleared = [{**d, "component_choices": []} for d in saved["dishes"]]
        updated = put(client, saved, "clear", dishes=cleared).json()
        assert put(client, saved, "clear", dishes=cleared).json() == updated and updated["version"] == 2
        assert put(client, saved, "stale").status_code == 409
        missing = [{k: v for k, v in d.items() if k != "component_choices"} for d in saved["dishes"]]
        assert put(client, updated, "missing", dishes=missing).status_code == 422
        put(client, updated, "back", dishes=saved["dishes"])
        seen = view(client, saved["id"])
        assert (seen["version"], seen["dishes"]) == (3, view(client, saved["id"])["dishes"])
        actions = [envelope for envelope, in rows(first, "SELECT envelope FROM observations ORDER BY rowid")]
        assert sum('"action":"meal.saved"' in e for e in actions) == 3
        assert not any('"action":"cook.' in e for e in actions)
    with installation(path) as again:
        assert view(again.login(), saved["id"]) == seen
    restore_backup(path, tmp_path / "restored.sqlite")
    with installation(tmp_path / "restored.sqlite") as after:
        assert view(after.login(), saved["id"]) == seen


def test_a_linked_choice_protects_its_recipe(platform):
    client = platform.register()
    red, _, dinner, choices = nested_dish(client)
    archive(client, red)
    earlier = removal(client, red)
    assert "dependent_meals" not in earlier
    saved = meal(client, [dish_of(dinner, component_choices=choices, included=False), dish_of(cook(client, "Bread"))])
    assert purge(client, red, earlier["preview_digest"], "stale").status_code == 409
    blocked = removal(client, red)
    assert blocked["dependent_meals"] == [{"id": saved["id"], "name": "Steak dinner"}]
    assert purge(client, red, blocked["preview_digest"], "blocked").status_code == 409


def test_converted_evidence_reaches_the_total(platform):
    client = platform.register()
    flour = food(client, "Rye flour")
    fixtures.measurement(client, flour)
    quantity_mode(client, flour["id"])
    count(client, flour["id"], "100")
    made = cook(client, "Loaf", line("2 cups rye flour", choice("rye flour", flour["id"], "2", "cup")), convention="metric")
    dish = dish_of(made, selections=picked(made, 0, 0, measurement_context="level"))
    total = need(plan(client, [dish]), "rye flour")
    assert (total["unit"], total["needed"], total["shortfall"]) == ("g", ["240", "240"], "140")
    # Without the context the cups cannot be weighed, and nothing definite is said.
    vague = need(plan(client, [dish_of(made)]), "rye flour")
    assert (vague["unit"], vague["status"], vague["shortfall_min"]) == ("ml", "unknown", "0")


def test_an_approximate_amount_stays_approximate_in_the_household_unit(platform):
    client = platform.register()
    count(client, BUTTER, "1000")
    response = client.post("/api/measurements/accounting", json={
        "operation_id": "kg", "food": "butter", "food_id": BUTTER, "basis": "consumption", "unit": "kg"})
    assert response.status_code == 200, response.text
    about = line("about 500 g butter", {**choice("butter", BUTTER, "500"),
                                        "amount": {"value": "500", "unit": "g", "approximate": True}})
    total = need(plan(client, [dish_of(cook(client, "Cake", about))]), "butter")
    assert (total["estimated"], total["accounting"]["estimated"]) == (True, True)


def test_presence_reaches_the_totals(platform):
    client = platform.register()
    for name, presence in ((BUTTER, "out"), (OIL, "low")):
        mode = {"scope": "food", "target": name, "mode": "presence"}
        digest = client.post("/api/stock/settings/preview", json=mode).json()["preview_digest"]
        assert client.post("/api/stock/settings", json={
            **mode, "operation_id": "mode-" + presence, "preview_digest": digest}).status_code == 200
        body = {"operation_id": "is-" + presence, "food_id": name, "action": "recalibrate", "version": 0,
                "presence": presence, "reason": "Shelf check"}
        response = client.post("/api/stock/change", json=body)
        assert response.status_code == 200, response.text
    made = cook(client, "Bread", butter("50"), line("50 g olive oil", choice("olive oil", OIL, "50")),
                line("Butter to taste", {"food": "butter", "food_id": BUTTER, "amount": {"kind": "to_taste"}}))
    found = plan(client, [dish_of(made)])
    assert (need(found, "butter")["status"], need(found, "olive oil")["status"]) == ("short", "low")
    assert found["required"] == "short"
    unmeasured, = [share for entry in found["suggestions"] for share in entry["contributions"] if share["needed"] is None]
    assert (unmeasured["status"], unmeasured["shortfall"], unmeasured["shortfall_min"]) == ("out", None, "0")


def test_a_read_line_with_a_leftover_word_is_counted(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    crushed = butter("50")
    crushed["text"] += ", crushed"
    crushed["interpretation"]["unresolved"] = ["crushed"]
    garnish = line("5 g olive oil, warm (optional)", choice("olive oil", OIL, "5"), optional=True)
    garnish["interpretation"]["unresolved"] = ["warm"]
    made = cook(client, "Bread", crushed, garnish)
    found = plan(client, [dish_of(made)])
    assert need(found, "butter")["needed"] == ["50", "50"]
    assert [(w["code"], w["text"], w["fragments"], w["optional"]) for w in found["warnings"]] == [
        ("unread_part", "50 g butter, crushed", ["crushed"], False),
        ("unread_part", "5 g olive oil, warm (optional)", ["warm"], True)]
    # Leaving the line out leaves nothing about it to check.
    bare = plan(client, [dish_of(made, selections=picked(made, 1, 0, included=False, inclusion_explicit=True))])
    assert [w["text"] for w in bare["warnings"]] == ["50 g butter, crushed"] and bare["optional"] == "ready"


@pytest.mark.parametrize("turned", [False, True])
@pytest.mark.parametrize("stock, total, required", [
    ("100", ("0", "20", "unknown"), "uncertain"), ("90", ("10", "30", "short"), "short")])
def test_a_range_shares_its_doubt_with_the_other_dishes(platform, turned, stock, total, required):
    """80–100 g and 20 g need at least 100 g, whichever dish comes first."""
    client = platform.register()
    count(client, BUTTER, stock)
    wide = line("80-100 g butter", {"food": "butter", "food_id": BUTTER, "amount": {"min": "80", "max": "100", "unit": "g"}})
    dishes = [dish_of(cook(client, "Wide", wide)), dish_of(cook(client, "Thin", butter("20")))]
    found = plan(client, dishes[::-1] if turned else dishes)
    asked = need(found, "butter")
    assert (asked["needed"], asked["shortfall_min"], asked["shortfall"], asked["status"]) == (["100", "120"], *total)
    assert found["required"] == required


@pytest.mark.parametrize("asked, oil, butter_stock, most", [
    (either("100"), "bottle", None, "100"),  # Butter first, though the bottle may be enough.
    (line("100 g butter or lard", choice("butter", BUTTER, "100"), choice("lard", None, "100")), "bottle", "40", "60"),
    (butter("100"), None, "40", "60")])  # The bags hold a butter that would do.
def test_stock_of_another_food_that_would_do_keeps_a_shortage_uncertain(platform, asked, oil, butter_stock, most):
    client = platform.register()
    quantity_mode(client, OIL)
    if butter_stock:
        count(client, BUTTER, butter_stock)
    if oil:
        count(client, OIL, "1", oil)
    else:
        count(client, "food:unsalted-butter", "2", "bag")
    found = plan(client, [dish_of(cook(client, "Fry", asked))])
    total, = found["needs"]
    assert (total["shortfall_min"], total["shortfall"], total["status"]) == ("0", most, "unknown")
    assert found["required"] == "uncertain"
    # Asking for the butter that is short settles it.
    if oil:
        made = cook(client, "Only butter", butter("100"))
        assert plan(client, [dish_of(made)])["required"] == "short"


UNSALTED = "food:unsalted-butter"


def span(low, high, *foods):
    return line(f"{low}-{high} g " + " or ".join(name for name, _ in foods), *(
        {"food": name, "food_id": food_id, "amount": {"min": low, "max": high, "unit": "g"}} for name, food_id in foods))


@pytest.mark.parametrize("turned", [False, True])
def test_low_ends_that_fit_another_plan_are_not_short(platform, turned):
    """The plan for the high ends uses both butters. The low ends need only the first."""
    client = platform.register()
    count(client, BUTTER, "100")
    count(client, UNSALTED, "45")
    dishes = [dish_of(cook(client, "Wide", span("50", "100", ("butter", BUTTER)))), dish_of(cook(client, "Thin", butter("50")))]
    found = plan(client, dishes[::-1] if turned else dishes)
    assert (need(found, "butter")["shortfall_min"], found["required"]) == ("0", "uncertain")


def test_ranges_that_trade_their_alternatives_are_not_short(platform):
    """60 + 40 g oil and 80 g butter fit."""
    client = platform.register()
    quantity_mode(client, OIL)
    count(client, BUTTER, "100")
    count(client, OIL, "100")
    fats = ("butter", BUTTER), ("olive oil", OIL)
    made = cook(client, "Fry", span("60", "100", *fats), span("40", "60", *fats), span("80", "100", fats[0]))
    found = plan(client, [dish_of(made)])
    assert found["required"] == "uncertain" and {entry["shortfall_min"] for entry in found["needs"]} == {"0"}


def test_two_foods_can_cover_one_line_together(platform):
    client = platform.register()
    count(client, BUTTER, "60")
    count(client, UNSALTED, "60")
    dishes = [dish_of(cook(client, title, butter("100"))) for title in ("One", "Two")]
    assert plan(client, dishes[:1])["required"] == "uncertain"
    assert plan(client, dishes)["required"] == "short"


def test_doubt_about_one_line_frees_stock_for_another(platform):
    """Nobody knows about the lard. If it is there, the butter is free for the other dish."""
    client = platform.register()
    quantity_mode(client, OIL)
    count(client, BUTTER, "100")
    lard = line("100 g butter or lard", choice("butter", BUTTER, "100"), choice("lard", None, "100"))
    dishes = [dish_of(cook(client, "Pie", lard)), dish_of(cook(client, "Fry", either("100")))]
    assert plan(client, dishes)["required"] == "uncertain"


def test_loose_and_packed_stock_of_one_food_is_plainly_short(platform):
    client = platform.register()
    count(client, BUTTER, "60")
    count(client, BUTTER, "40", basis="250 g pack")
    found = plan(client, [dish_of(cook(client, title, butter("100"))) for title in ("One", "Two")])
    total = need(found, "butter")
    assert (total["shortfall_min"], found["required"], found["search_limited"]) == ("100", "short", False)


def test_a_line_left_out_never_limits_the_search(platform):
    client = platform.register()
    count(client, BUTTER, "60")
    count(client, BUTTER, "40", basis="250 g pack")
    garnish = line("5 g butter (optional)", choice("butter", BUTTER, "5"), optional=True)
    made = cook(client, "Bake", butter("30"), butter("30"), garnish)
    found = plan(client, [dish_of(made, selections=picked(made, 2, 0, included=False, inclusion_explicit=True))])
    assert (found["required"], found["search_limited"]) == ("ready", False)


def test_missing_in_the_best_case_means_no_plan_covers_it():
    """Compares small random dinners with every way to share their stock."""
    kinds = {"butter": ["butter", "unsalted"], "oil": ["oil"], "unsalted": ["unsalted"]}
    seen = set()
    for seed in range(400):
        draw = random.Random(seed)
        stock = {name: draw.choice([0, 20, 45, 60, 100, 140]) for name in ("butter", "unsalted", "oil")}
        items, lines = [], []
        for _ in range(draw.randint(2, 4)):
            low = Fraction(draw.choice([20, 40, 50, 80, 100]))
            wanted = draw.choice([["butter"], ["butter", "oil"], ["oil", "butter"], ["oil"], ["unsalted"]])
            lines.append((low, wanted))
            options = [{"choice_id": kind, "food_id": name, "status": "quantity", "need": (low, low * 2),
                        "uncertain_stock": False, "resources": [
                            {"key": name, "capacity": Fraction(stock[name]), "factor": Fraction(1)}]}
                       for kind in wanted for name in kinds[kind]]
            items.append({"optional": False, "eligible": options, "options": options})

        def fits(picks):
            # Each set of foods must hold what the lines that can use nothing else need.
            return all(sum(low for (low, _), kind in zip(lines, picks) if set(kinds[kind]) <= set(held))
                       <= sum(stock[name] for name in held)
                       for size in range(4) for held in itertools.combinations(stock, size))
        covered = any(fits(picks) for picks in itertools.product(*(wanted for _, wanted in lines)))
        assert any(certainly_missing(items)) is not covered, seed
        seen.add(covered)
    assert seen == {True, False}
