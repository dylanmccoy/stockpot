"""H08: put what recipes lack on the household's shopping list, and take it off again."""
import json

import pytest

from platform_app import shortages
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import dish_of, installation, platform, restore_backup, unread_lines
from tests.test_platform_e03b1 import lifecycle, purge, rows
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food, presence, quantity_mode, recount, track
from tests.test_platform_e05b import BUTTER, OIL, choice, cook, either, butter, line, picked, plan, requirement
from tests.test_platform_e07a import member
from tests.test_platform_h07 import add as type_in
from tests.test_platform_h07 import bought, change, done, failing, listed, put, refused, remove, tick, untick
from tests.test_platform_p13a1a import only
from tests.test_platform_p13b2 import Kitchen as Splitting

URL = "/api/shopping-list/recipes"


def asked(made, scale="1", **choices):
    return {"recipe_id": made["id"], "scale": scale, **choices}


def post(client, *recipes, key="add"):
    return client.post(URL, json={"operation_id": key, "recipes": [
        each if "recipe_id" in each else asked(each) for each in recipes]})


def add(client, *recipes, key="add"):
    return done(post(client, *recipes, key=key))["items"]


def undo(client, key="undo", add="add"):
    return client.post(URL + "/undo", json={"operation_id": key, "add_operation_id": add})


def told(items):
    """What an add said about each item, by name."""
    return [(item["name"], item["amount"], item["unit"], item["status"], item["result"]) for item in items]


def flags(item):
    return item["uncertain"], item["optional"]


def edit(client, made, *lines, key="edit", **changes):
    """Save the recipe again with these lines."""
    now = done(client.get(f"/api/recipes/{made['id']}"))
    return done(client.put(f"/api/recipes/{made['id']}", json={"operation_id": key, "base_revision": now["revision_id"], "document": {
        **now["document"], **({"ingredients": list(lines)} if lines else {}), **changes}}))


def stored(instance):
    with instance.app.state.engine.connect() as c:
        return [dict(row) for row in c.exec_driver_sql("SELECT * FROM shopping_items ORDER BY rowid").mappings()]


def covers(row):
    return json.loads(row["requirement_ids"])


def said(name, kind="to_taste", food_id=None):
    return {"food": name, "amount": {"kind": kind}, **({"food_id": food_id} if food_id else {})}


# What is added


def test_only_what_stock_lacks_is_added(platform):
    alice = platform.register()
    count(alice, BUTTER, "250")
    flour = prepared_food(alice, "Rye flour")
    count(alice, flour, "1000")
    pie = cook(alice, "Pie", butter("100"), line("200 g rye flour", choice("rye flour", flour, "200")))
    assert add(alice, pie, key="enough") == [] == listed(alice)["items"]
    [item] = add(alice, asked(pie, "3"))
    assert item == {
        "id": item["id"], "version": 1, "name": "Butter", "food": {"id": BUTTER, "name": "Butter", "category": {"id": "category:dairy", "name": "Dairy"}},
        "amount": "50", "unit": "g", "state": "", "basis": "", "package_size": None, "packages": None, "amount_edited": False, "food_edited": False,
        "uncertain": False, "optional": False, "recipe": {"id": pie["id"], "revision_id": pie["revision_id"], "title": "Pie"},
        "recipe_lines": [{"text": "100 g butter", "recipe": None, "beside": [],
                          "measure": {"amount": "100", "unit": "g", "size": None, "size_unit": None, "one": "1"}}], "added_from": "recipe", "added_by": "alice", "added_at": item["added_at"], "ticked_by": None, "ticked_at": None,
        "received_purchase_id": None, "received_by": None, "received_at": None, "received_amount": None, "received_unit": None,
        "result": "added", "status": "missing", "earlier_amount": None, "earlier_unit": None}
    assert listed(alice)["items"] == [{name: value for name, value in item.items() if name not in ("result", "status", "earlier_amount", "earlier_unit")}]
    short, = [row for row in plan(alice, [dish_of(pie, "3")])["rows"] if row["shortfall"] != "0"]
    assert (short["food_id"], short["shortfall"]) == (BUTTER, item["amount"])


@pytest.mark.parametrize("amount, held, expected", [
    ({"value": "2"}, ("2", False), None),
    ({"value": "2"}, ("2", True), None),
    ({"min": "2", "max": "3"}, ("2", False), None),
    ({"min": "2", "max": "3"}, ("1", False), ("2", "unit", "missing")),
    ({"min": "2", "max": "3"}, None, ("3", "unit", "missing")),
    ({"value": "2"}, ("0", False), ("2", "unit", "missing")),
    ({"value": "2", "unit": "sprig"}, None, ("2", "sprig", "missing")),
    ({"value": "2", "unit": "sprig"}, ("5", False), ("2", "sprig", "unsure")),
    ({"kind": "to_taste"}, ("1", False), None),
    ({"kind": "to_taste"}, ("0", False), (None, None, "missing")),
    ({"kind": "as_needed"}, None, (None, None, "missing")),
])
def test_each_ingredient_is_sorted_by_what_stock_says(platform, amount, held, expected):
    alice = platform.register()
    egg = prepared_food(alice, "Eggs")
    if held:
        count(alice, egg, held[0], "unit", estimated=held[1])
    made = cook(alice, "Omelette", line("eggs", {"food": "eggs", "food_id": egg, "amount": amount}))
    found = add(alice, made)
    assert [(item["amount"], item["unit"], item["status"]) for item in found] == ([expected] if expected else [])
    assert [flags(item) for item in found] == ([(expected[2] == "unsure", False)] if expected else [])


def test_a_balance_stock_cannot_compare_is_unsure(platform):
    alice = platform.register()
    chopped, jar, stale, none = (prepared_food(alice, name) for name in ("Chopped", "Jar", "Stale", "Nothing left"))
    count(alice, chopped, "50", state="chopped")
    count(alice, jar, "1", "jar")
    count(alice, stale, "50")
    recount(alice, stale)
    count(alice, none, "0", state="chopped")
    made = cook(alice, "Mix", *(line(name, said(name, food_id=food)) for name, food in (
        ("Chopped", chopped), ("Jar", jar), ("Stale", stale), ("Nothing left", none))),
        line("20 g stale", choice("Stale", stale, "20")), line("30 g jar", choice("Jar", jar, "30")))
    assert told(add(alice, made)) == [
        ("Chopped", None, None, "unsure", "added"), ("Stale", None, None, "unsure", "added"), ("Nothing left", None, None, "missing", "added"),
        ("Stale", "20", "g", "unsure", "added"), ("Jar", "30", "g", "unsure", "added")]


def test_a_food_in_another_form_is_unsure(platform):
    alice = platform.register()
    presence(alice, OIL, "available")
    made = cook(alice, "Salad", line("30 g frozen oil", {**choice("olive oil", OIL, "30"), "state": "frozen"}))
    [item] = add(alice, made)
    assert (item["status"], *flags(item), item["amount"]) == ("unsure", True, False, None)


@pytest.mark.parametrize("row, expected", [
    # A search for the best split that stopped early leaves "unknown", with or without enough.
    ({"status": "unknown", "needed": ["5", "5"], "allocated": "3", "on_hand": None}, shortages.UNSURE),
    ({"status": "unknown", "needed": ["5", "5"], "allocated": "5", "on_hand": None}, shortages.HAD),
    ({"status": "short", "needed": ["5", "5"], "allocated": "3", "on_hand": None}, shortages.MISSING),
])
def test_a_search_that_stopped_early_is_unsure(row, expected):
    assert shortages.sort(row) == expected


@pytest.mark.parametrize("state, expected", [
    ("half", None), ("available", None), ("full", None), ("low", ("low", False, True)), ("out", ("missing", False, False)), ("unknown", ("unsure", True, False)),
    (None, ("unsure", True, False)), ("untracked", ("unsure", True, False)), ("always", None)])
def test_a_food_marked_present_or_not_has_no_amount(platform, state, expected):
    alice = platform.register()
    if state in ("untracked", "always"):
        track(alice, OIL, state)
    elif state:
        presence(alice, OIL, state)
    found = add(alice, cook(alice, "Salad", line("30 g oil", choice("olive oil", OIL, "30"))))
    assert [(item["status"], *flags(item)) for item in found] == ([expected] if expected else [])
    if found:
        assert (found[0]["amount"], found[0]["unit"]) == (("30", "g") if state == "untracked" else (None, None))


def test_the_amount_is_what_is_short_or_all_that_is_asked(platform):
    alice = platform.register()
    chicken = fixtures.food(alice, "Chicken")["id"]
    made = cook(alice, "Roast", line("1 lb chicken", choice("chicken", chicken, "1", "lb")), line("chicken to taste", said("chicken", food_id=chicken)))
    whole, some = add(alice, asked(made, "2"))
    assert (whole["amount"], whole["unit"], whole["status"]) == ("45359237/50000", "g", "unsure")
    assert (some["amount"], some["unit"], some["status"]) == (None, None, "unsure")


def test_an_ingredient_without_a_food_keeps_its_words(platform):
    alice = platform.register()
    made = cook(alice, "Stew", {"text": "a glug of the good stuff"}, line("200 g gribiche", choice("gribiche", None, "200")),
                line("salt and pepper", said("salt"), interpretation={"requirements": [
                    {"choices": [said("fancy salt")]}, {"choices": [said("odd pepper")]}]}), {"text": "a bay leaf, maybe", "optional": True})
    found = add(alice, asked(made, "2"))
    assert told(found) == [("200 g gribiche", "400", "g", "unsure", "added"), ("fancy salt", None, None, "unsure", "added"),
                           ("odd pepper", None, None, "unsure", "added"), ("a glug of the good stuff", None, None, "unsure", "added"),
                           ("a bay leaf, maybe", None, None, "unsure", "added")]
    assert [flags(item) for item in found] == [(True, False)] * 4 + [(True, True)] and {item["food"] for item in found} == {None}
    # One is renamed by hand and keeps that name. The other follows the recipe.
    glug = done(change(alice, found[3], name="Sherry"))
    same = add(alice, asked(made, "2"), key="again")
    assert same == [{**each, "result": "kept"} for each in [*found[:3], {**glug, "status": "unsure", "earlier_amount": None, "earlier_unit": None}, found[4]]]
    lines = made["document"]["ingredients"]
    edit(alice, made, lines[0] | {"text": "two glugs of the good stuff"}, {"id": lines[1]["id"], "text": "3 l gribiche", "interpretation": {
        "source_text": "3 l gribiche", "requirements": [{"choices": [choice("gribiche", None, "3", "l")]}]}}, *lines[2:])
    after = {item["id"]: item for item in add(alice, made, key="edited")}
    assert len(after) == 5 == len(listed(alice)["items"])
    gribiche = after[found[0]["id"]]
    assert (gribiche["name"], gribiche["amount"], gribiche["unit"], gribiche["earlier_amount"]) == ("3 l gribiche", "3000", "ml", "400")
    assert after[glug["id"]]["name"] == "Sherry"
    # Worded anew without being read again, it is still the same line.
    lines = done(alice.get(f"/api/recipes/{made['id']}"))["document"]["ingredients"]
    edit(alice, made, lines[0], {**lines[1], "text": "gribiche, a lot"}, *lines[2:], key="reworded")
    after = {item["id"]: item for item in add(alice, made, key="unread")}
    assert len(after) == 5 and (after[gribiche["id"]]["name"], after[gribiche["id"]]["amount"], after[gribiche["id"]]["unit"]) == ("gribiche, a lot", None, None)


def test_a_remark_on_a_line_adds_nothing(platform):
    alice = platform.register()
    count(alice, BUTTER, "100")
    reading = {"requirements": [{"choices": [choice("butter", BUTTER, "50")]}], "unresolved": ["cut somehow"]}
    made = cook(alice, "Pie", {"text": "50 g butter, cut somehow", "interpretation": reading})
    assert [warning["code"] for warning in plan(alice, [dish_of(made)])["warnings"]] == ["unread_part"]
    assert add(alice, made) == []
    [item] = add(alice, asked(made, "3"), key="more")
    assert (item["name"], item["amount"], item["status"]) == ("Butter", "50", "missing")


def test_optional_ingredients_are_added_as_optional(platform):
    alice = platform.register()
    made = cook(alice, "Pie", {**butter("50"), "optional": True}, {**line("3 eggs", choice("eggs", prepared_food(alice, "Eggs"), "3", "unit")), "optional": True})
    eggs = requirement(made, 1)
    left_out = {eggs["id"]: {"choice_id": eggs["choices"][0]["id"], "included": False, "inclusion_explicit": True}}
    [item] = add(alice, asked(made, selections=left_out))
    assert (item["name"], item["amount"], item["status"], *flags(item)) == ("Butter", "50", "missing", False, True)


def test_the_strongest_need_sets_the_flags(platform):
    alice = platform.register()
    count(alice, BUTTER, "100")
    optional = {**butter("30"), "optional": True}
    [mixed] = add(alice, asked(cook(alice, "Pie", butter("120"), optional)))
    assert (mixed["amount"], mixed["status"], *flags(mixed)) == ("50", "missing", False, False)
    twice = cook(alice, "Tart", butter("80"))
    [item] = add(alice, asked(twice), asked(twice, "1/2"), key="twice")
    assert (item["amount"], item["result"]) == ("20", "added")
    assert len(covers(stored(platform)[1])) == 1
    # Some butter that cannot be compared makes a required line unsure. An optional shortage does not settle it.
    count(alice, BUTTER, "0", version=1, operation="none")
    chicken = fixtures.food(alice, "Chicken")["id"]
    unsure = line("50 g chicken", choice("chicken", chicken, "50"))
    [doubt] = add(alice, cook(alice, "Roast", unsure, {**unsure, "optional": True}), key="doubt")
    assert (doubt["amount"], doubt["status"], *flags(doubt)) == ("100", "unsure", True, False)


def test_two_recipes_share_stock_and_keep_their_own_items(platform):
    alice = platform.register()
    count(alice, BUTTER, "100")
    soup, stew = cook(alice, "Soup", butter("150")), cook(alice, "Stew", butter("80"))
    found = add(alice, soup, stew)
    assert [(item["recipe"]["title"], item["amount"]) for item in found] == [("Soup", "50"), ("Stew", "80")]
    assert add(alice, stew, key="alone") == [], "Alone it has enough"
    assert [item["amount"] for item in listed(alice)["items"]] == ["50", "80"], "What is no longer short stays"


# Linked recipes


def linked(client, *lines, amount="100", food_id=None, title="Sauce", **parent):
    """A dish that uses `amount` g of a sauce, which makes 400 g."""
    sauce = cook(client, title, *lines, outputs=[{"label": title, "yield": {"amount": "400", "unit": "g"}, **({"food_id": food_id} if food_id else {})}])
    return sauce, cook(client, "Dish with " + title, components=[use(sauce, amount)], **parent)


def chosen(made, revision, **changes):
    entry = made["document"]["components"][0]
    return [{"path": [entry["id"]], "revision_id": revision["revision_id"], "output_id": revision["document"]["outputs"][0]["id"], **changes}]


def test_a_linked_recipe_brings_its_ingredients(platform):
    alice = platform.register()
    sauce, dish = linked(alice, butter("200"), {"text": "something green"}, ingredients=[butter("10")])
    found = add(alice, asked(dish, "2"))
    assert told(found) == [("Butter", "120", "g", "missing", "added"), ("something green", None, None, "unsure", "added")]
    assert {item["recipe"]["title"] for item in found} == {"Dish with Sauce"}
    path = [dish["document"]["components"][0]["id"]]
    mixed, green = stored(platform)
    assert covers(mixed) == [
        {"path": [], "requirement_id": requirement(dish)["id"]},
        {"path": path, "requirement_id": requirement(sauce)["id"], "revision_id": sauce["revision_id"]}]
    assert covers(green) == [{"path": path, "ingredient_id": sauce["document"]["ingredients"][1]["id"], "revision_id": sauce["revision_id"],
                              "words": "something green"}]


def test_nothing_the_recipe_needs_is_dropped(platform):
    """What cannot be worked out is one unsure item, never silence."""
    alice = platform.register()
    sauce, dish = linked(alice, butter("200"))
    entry = dish["document"]["components"][0]
    edit(alice, sauce, butter("300"))
    [item] = add(alice, dish)
    assert (item["name"], item["amount"], item["unit"], item["status"], *flags(item)) == ("Sauce", "100", "g", "unsure", True, False)
    assert covers(only(stored(platform))) == [{"path": [entry["id"]], "revision_id": sauce["revision_id"], "output_id": entry["output_id"],
                                               "words": "Sauce"}]
    old, dish = linked(alice, butter("200"), title="Old")
    done(lifecycle(alice, old["id"], "archive"))
    assert told(add(alice, dish, key="archived")) == [("Old", "100", "g", "unsure", "added")]


def test_an_amount_that_waits_for_the_cook_is_unsure(platform):
    alice = platform.register()
    count(alice, BUTTER, "1000")
    graph = {"complete": True, "totals": [], "actions": [{"id": "mix", "step_id": "temp:stir", "label": "Stir", "inputs": [
        {"source": "ingredient", "source_id": "temp:butter", "scale_mode": "custom", "custom_factor": "1/2"}]}]}
    sauce = cook(alice, "Sauce", {**butter("20"), "id": "temp:butter"}, steps=[{"id": "temp:stir", "text": "Stir."}], engineering=graph,
                 outputs=[{"label": "Sauce", "yield": {"amount": "400", "unit": "g"}}])
    dish = cook(alice, "Dish", components=[use(sauce, "100")])
    assert "pending_scale" in [warning["code"] for warning in plan(alice, [dish_of(dish)])["warnings"]]
    [item] = add(alice, dish)
    assert (item["name"], item["food"]["id"], item["amount"], item["unit"], item["status"]) == ("Butter", BUTTER, None, None, "unsure")


def test_a_portion_to_buy_is_added_and_not_its_ingredients(platform):
    alice = platform.register()
    red, blue, odd = prepared_food(alice, "Red sauce"), prepared_food(alice, "Blue sauce"), prepared_food(alice, "Odd sauce")
    count(alice, red, "30")
    count(alice, odd, "1", "jar")
    presence(alice, blue, "out")
    for name, food, expected in (("Red", red, ("70", "g", "missing")), ("Blue", blue, (None, None, "missing")), ("Odd", odd, ("100", "g", "unsure"))):
        sauce, dish = linked(alice, butter("200"), food_id=food, title=name)
        [item] = add(alice, asked(dish, component_choices=chosen(dish, sauce, sourcing="buy")), key="buy " + name)
        assert (item["food"]["id"], item["amount"], item["unit"], item["status"]) == (food, *expected)
        output = sauce["document"]["outputs"][0]["id"]
        assert covers(stored(platform)[-1]) == [{"path": [dish["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
                                                 "output_id": output}]


def test_a_merge_follows_the_chosen_linked_revision(platform):
    kitchen = Splitting(platform)
    alice, (a, b) = kitchen.client, kitchen.named("Garden scallions", "Market scallions")
    quantity_mode(alice, a)
    quantity_mode(alice, b)
    sauce, dish = linked(alice, line("200 g market", choice("Market scallions", b, "200")))
    newer = edit(alice, sauce, line("200 g garden", choice("Garden scallions", a, "200")))
    [item] = add(alice, asked(dish, component_choices=chosen(dish, newer)))
    assert (item["food"]["id"], item["amount"]) == (a, "50")
    assert covers(only(stored(platform)))[0]["revision_id"] == newer["revision_id"]
    merged = kitchen.merge(a, b)
    # Without the revision, the recipe's own link would say that the item is for the market kind.
    assert kitchen.undoable(merged)["separable"]
    item = only(listed(alice)["items"])
    done(remove(alice, item))
    add(alice, asked(dish, component_choices=chosen(dish, newer)), key="after")
    assert stored(platform)[0]["food_id"] == b
    question = only(kitchen.questions(merged, "shopping_item"))
    assert (question["foods"], question["proposed"]) == ([a], a)


# Adding again


def test_adding_again_updates_the_same_items(platform):
    alice = platform.register()
    mia = member(platform)
    count(alice, BUTTER, "50")
    pie = cook(alice, "Pie", butter("100"))
    [item] = add(alice, pie)
    ticked = done(tick(mia, item))
    [less] = add(mia, asked(pie, "3/4"), key="less")
    assert (less["amount"], less["earlier_amount"], less["result"], less["ticked_by"], less["version"]) == ("25", "50", "changed", "mia", 3)
    [more] = add(mia, asked(pie, "2"), key="more")
    assert more == {**item, "amount": "150", "earlier_amount": "25", "earlier_unit": "g", "result": "changed", "version": 4}
    assert ticked["ticked_by"] == "mia" and more["ticked_by"] is None and more["added_by"] == "alice"
    count(alice, BUTTER, "500", version=1, operation="shopped")
    assert add(alice, pie, key="enough") == [] and only(listed(alice)["items"])["amount"] == "150"
    # A bought item is a record. The next need gets its own.
    done(remove(alice, only(listed(alice)["items"])))
    put(platform, "Butter", food_id=BUTTER, amount="50", unit="g", recipe_id=pie["id"], revision_id=pie["revision_id"],
        requirement_ids=json.dumps([{"path": [], "requirement_id": requirement(pie)["id"]}]), **bought(platform))
    [new] = add(alice, asked(pie, "6"), key="next")
    assert (new["amount"], new["result"]) == ("100", "added")


def test_adding_again_without_a_change_keeps_everything(platform):
    alice = platform.register()
    count(alice, BUTTER, "50")
    pie = cook(alice, "Pie", butter("40"), {"text": "a mystery"}, butter("30"), line("oil", said("olive oil", food_id=OIL)))
    first = add(alice, pie)
    assert [item["result"] for item in first] == ["added"] * 3
    [short] = [item for item in first if item["name"] == "Butter"]
    ticked = done(tick(alice, short))
    before = rows(platform)
    again = add(alice, pie, key="again")
    assert again == [{**item, "result": "kept", **({"ticked_by": "alice", "ticked_at": ticked["ticked_at"], "version": 2} if item is short else {})}
                     for item in first]
    after = rows(platform)
    assert {name for name in before if before[name] != after[name]} == {"operations"}
    # Saving the recipe with another title changes no need, and the item keeps its version.
    edit(alice, pie, title="Tart")
    assert [item["result"] for item in add(alice, pie, key="retitled")] == ["kept"] * 3


def test_a_line_keeps_its_item_when_stock_picks_another_food(platform):
    """The item stays with its food, for as much of that food as is short."""
    alice = platform.register()
    quantity_mode(alice, OIL)
    pie = cook(alice, "Pie", either("100"))
    [item] = add(alice, pie)
    count(alice, OIL, "60")
    assert only(plan(alice, [dish_of(pie)])["rows"])["food_id"] == OIL
    assert add(alice, pie, key="again") == [{**item, "result": "kept"}]
    [more] = add(alice, asked(pie, "2"), key="twice")
    assert (more["id"], more["food"]["id"], more["name"], more["amount"]) == (item["id"], BUTTER, "Butter", "200")
    assert len(listed(alice)["items"]) == 1
    # Choosing the oil is a decision of the cook, so it is added.
    assert only(add(alice, asked(pie, selections=picked(pie, 0, 1)), key="oil"))["result"] == "added"


def test_a_line_keeps_its_item_when_a_food_that_satisfies_it_is_picked(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"))
    [item] = add(alice, pie)
    count(alice, "food:unsalted-butter", "10")
    assert only(plan(alice, [dish_of(pie)])["rows"])["food_id"] == "food:unsalted-butter"
    assert add(alice, pie, key="again") == [{**item, "result": "kept"}]


@pytest.mark.parametrize("together", [True, False])
def test_lines_that_keep_their_food_share_its_stock_once(platform, together):
    alice = platform.register()
    quantity_mode(alice, OIL)
    made = [cook(alice, "Both", either("100"), either("100"))] if together else [cook(alice, "Pie", either("100")), cook(alice, "Tart", either("100"))]

    def asks(key):
        return sum(int(item["amount"]) for item in add(alice, *made, key=key))
    assert asks("first") == 200
    count(alice, BUTTER, "50")
    count(alice, OIL, "60")
    assert {row["food_id"] for row in plan(alice, [{**dish_of(each), "id": f"temp:{n}"} for n, each in enumerate(made)])["rows"]} == {BUTTER, OIL}
    assert asks("again") == 150 == asks("and again")
    items = listed(alice)["items"]
    assert [item["food"]["id"] for item in items] == [BUTTER] * (1 if together else 2)
    count(alice, BUTTER, "200", version=1, operation="shopped")
    assert add(alice, *made, key="enough") == []


def test_one_line_of_an_item_moving_to_another_food_leaves_it_whole(platform):
    alice = platform.register()
    quantity_mode(alice, OIL)
    pie = cook(alice, "Pie", butter("40"), either("100"))
    [item] = add(alice, pie)
    count(alice, OIL, "60")
    assert add(alice, pie, key="again") == [{**item, "result": "kept"}] and item["amount"] == "140"
    [more] = add(alice, asked(pie, "2"), key="twice")
    assert (more["id"], more["amount"], more["result"]) == (item["id"], "280", "changed")
    # Without an amount to compare, the butter is still one item.
    presence(alice, BUTTER, "out")
    [plain] = add(alice, pie, key="present or not")
    assert (plain["id"], plain["amount"], plain["status"]) == (item["id"], None, "missing")


def test_a_kept_food_that_is_out_is_missing(platform):
    """What is left of the other food does not cover the line, so nothing is in doubt."""
    alice = platform.register()
    presence(alice, BUTTER, "out")
    quantity_mode(alice, OIL)
    pie = cook(alice, "Pie", either("100"))
    [item] = add(alice, asked(pie, selections=picked(pie, 0, 0)))
    count(alice, OIL, "60")
    assert add(alice, pie, key="again") == [{**item, "result": "kept"}] and item["status"] == "missing"


def test_a_line_of_a_linked_recipe_keeps_its_food(platform):
    alice = platform.register()
    quantity_mode(alice, OIL)
    _, dish = linked(alice, either("200"))
    [item] = add(alice, dish)
    count(alice, OIL, "20")
    assert item["amount"] == "50" and add(alice, dish, key="again") == [{**item, "result": "kept"}]
    assert only(add(alice, asked(dish, "2"), key="twice"))["amount"] == "100"


def test_keeping_a_food_takes_no_stock_from_a_line_that_needs_it(platform):
    """The line with a choice still comes last, as it did when its item was added."""
    alice = platform.register()
    quantity_mode(alice, OIL)
    count(alice, BUTTER, "100")
    pie, tart = cook(alice, "Pie", either("100")), cook(alice, "Tart", butter("100"))
    [item] = add(alice, pie, tart)
    assert (item["recipe"]["title"], item["food"]["id"], item["amount"]) == ("Pie", BUTTER, "100")
    count(alice, OIL, "10")
    assert add(alice, pie, tart, key="again") == [{**item, "result": "kept"}]


def test_a_line_keeps_its_item_when_its_food_is_tracked_another_way(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"), butter("40"))
    [item] = add(alice, pie)
    done(tick(alice, item))
    presence(alice, BUTTER, "out")
    [plain] = add(alice, pie, key="present or not")
    assert (plain["id"], plain["amount"], plain["unit"], plain["earlier_amount"], plain["ticked_by"]) == (item["id"], None, None, "140", "alice")
    assert only(add(alice, pie, key="again"))["result"] == "kept" and len(listed(alice)["items"]) == 1
    quantity_mode(alice, BUTTER)
    [counted] = add(alice, pie, key="counted")
    assert (counted["id"], counted["amount"], counted["unit"], counted["ticked_by"]) == (item["id"], "140", "g", None)
    assert (plain["earlier_unit"], counted["earlier_amount"], counted["earlier_unit"]) == ("g", None, None)
    done(undo(alice, add="counted"))
    assert without(only(listed(alice)["items"])) == {**without(plain), "version": 5}


def test_reading_a_line_gives_its_item_the_food(platform, unread_lines):
    alice = platform.register()
    made = cook(alice, "Stew", {"text": "a knob of butter"}, line("200 g butter", choice("gribiche", None, "200")))
    first = add(alice, made)
    lines = made["document"]["ingredients"]
    unread = {"source_text": "a knob of butter", "requirements": [{"choices": [choice("butter", BUTTER, "30")]}]}
    held = lines[1]["interpretation"]["requirements"][0]
    named = {**lines[1]["interpretation"], "requirements": [{**held, "choices": [{**held["choices"][0], "food": "butter", "food_id": BUTTER}]}]}
    edited = done(change(alice, only([each for each in first if each["unit"]]), amount="500"))
    edit(alice, made, {**lines[0], "interpretation": unread}, {**lines[1], "interpretation": named})
    found = {each["id"]: each for each in add(alice, made, key="read")}
    assert set(found) == {each["id"] for each in first} == {each["id"] for each in listed(alice)["items"]}
    assert found.pop(edited["id"])["amount"] == "500"
    [knob] = found.values()
    assert (knob["name"], knob["food"]["id"], knob["amount"], knob["uncertain"]) == ("Butter", BUTTER, "30", False)
    done(undo(alice, add="read"))
    assert {each["name"]: each["food"] for each in listed(alice)["items"]} == {"a knob of butter": None, "200 g butter": None}


def test_a_line_read_as_two_foods_keeps_both(platform, unread_lines):
    alice = platform.register()
    made = cook(alice, "Stew", {"text": "salt and pepper"})
    [unread] = add(alice, made)
    [one] = made["document"]["ingredients"]
    edit(alice, made, {**one, "interpretation": {"source_text": one["text"], "requirements": [
        {"choices": [said("fancy salt")]}, {"choices": [said("odd pepper")]}]}})
    found = add(alice, made, key="read")
    assert [(each["name"], each["result"]) for each in found] == [("fancy salt", "changed"), ("odd pepper", "added")]
    assert found[0]["id"] == unread["id"] and [each["result"] for each in add(alice, made, key="again")] == ["kept", "kept"]


def test_alternatives_without_a_food_keep_their_units_apart(platform):
    alice = platform.register()
    made = cook(alice, "Dip", line("200 g gribiche or 100 ml aioli", choice("gribiche", None, "200"), choice("aioli", None, "100", "ml")))
    both = asked(made, selections=picked(made, 0, 0)), asked(made, selections=picked(made, 0, 1))
    assert [(each["amount"], each["unit"]) for each in add(alice, *both)] == [("200", "g"), ("100", "ml")]
    assert [each["result"] for each in add(alice, *both, key="again")] == ["kept", "kept"]


@pytest.mark.parametrize("state, expected", [("untracked", "unsure"), ("unknown", "unsure"), (None, "unsure"), ("out", "missing")])
def test_an_alternative_nobody_checked_leaves_doubt(platform, state, expected):
    """“To taste” is judged as an amount is: the other food may well do, so nothing is called missing."""
    alice = platform.register()
    if state == "untracked":
        track(alice, OIL, state)
    elif state:
        presence(alice, OIL, state)
    taste = cook(alice, "Pan", line("butter or olive oil", said("butter", food_id=BUTTER), said("olive oil", food_id=OIL)))
    assert [item["status"] for item in add(alice, taste)] == [expected]
    assert [item["status"] for item in add(alice, cook(alice, "Pie", either("100")), key="amount")] == [expected]


def test_other_items_for_the_same_food_stay(platform):
    alice = platform.register()
    pie, tart = cook(alice, "Pie", butter("100")), cook(alice, "Tart", butter("100"))
    [typed] = type_in(alice, {"name": "Butter", "food_id": BUTTER, "amount": "1", "unit": "kg"}, key="typed")
    add(alice, tart, key="tart")
    before = listed(alice)["items"]
    [item] = add(alice, asked(pie, "2"))
    assert item["result"] == "added" and listed(alice)["items"][:2] == before and before[0] == typed


def test_an_item_edited_by_hand_stands_for_its_needs(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"), butter("40"))
    [item] = add(alice, pie)
    assert item["amount"] == "140"
    edited = done(change(alice, item, amount="500"))
    [kept] = add(alice, asked(pie, "2"), key="again")
    assert kept == {**edited, "result": "kept", "status": "missing", "earlier_amount": None, "earlier_unit": None}
    lines = pie["document"]["ingredients"]
    edit(alice, pie, *lines, butter("25"))
    found = add(alice, pie, key="third line")
    assert [(each["id"] == item["id"], each["amount"], each["result"]) for each in found] == [(True, "500", "kept"), (False, "25", "added")]
    # Another food picked by hand stands for the same needs.
    margarine = fixtures.food(alice, "Margarine")["id"]
    other = done(change(alice, edited, "another food", food_id=margarine))
    assert [each["result"] for each in add(alice, pie, key="other food")] == ["kept", "kept"]
    assert listed(alice)["items"][0] == other


def test_an_edit_also_speaks_for_lines_that_stock_covered(platform):
    alice = platform.register()
    count(alice, BUTTER, "50")
    pie = cook(alice, "Pie", butter("100"), butter("40"))
    [item] = add(alice, pie)
    assert item["amount"] == "90" and len(covers(only(stored(platform)))) == 2
    count(alice, BUTTER, "100", version=1, operation="some")
    [item] = add(alice, pie, key="more")
    edited = done(change(alice, item, amount="250"))
    for amount, version in (("110", 2), ("60", 3), ("0", 4)):
        count(alice, BUTTER, amount, version=version, operation=amount)
        assert [each["id"] for each in add(alice, pie, key="with " + amount)] == [item["id"]]
    assert only(listed(alice)["items"]) == edited


def test_a_chosen_substitute_is_checked_and_added(platform):
    alice = platform.register()
    presence(alice, OIL, "out")
    count(alice, BUTTER, "1000")
    pie = cook(alice, "Pie", either("100"))
    assert add(alice, pie, key="default") == []
    [oil] = add(alice, asked(pie, selections=picked(pie, 0, 1)), key="oil")
    assert (oil["food"]["id"], oil["status"]) == (OIL, "missing")
    typed = asked(pie, "2", selections=picked(pie, 0, 0, substitute="ghee", substitution_factor="1/2"))
    [ghee] = add(alice, typed, key="ghee")
    assert (ghee["name"], ghee["food"], ghee["amount"], ghee["status"], ghee["uncertain"]) == ("ghee", None, "100", "unsure", True)
    assert covers(stored(platform)[-1])[0]["substitute"] == "ghee"
    renamed = done(change(alice, ghee, name="Good ghee"))
    [same] = add(alice, typed, key="again")
    assert (same["id"], same["name"], same["result"]) == (ghee["id"], "Good ghee", "kept")
    edited = done(change(alice, renamed, "amount", amount="80"))
    [lard] = add(alice, asked(pie, selections=picked(pie, 0, 0, substitute="lard")), key="lard")
    assert (lard["name"], lard["result"]) == ("lard", "added") and edited in listed(alice)["items"]


def test_another_choice_is_added_beside_an_edited_amount(platform):
    alice = platform.register()
    quantity_mode(alice, OIL)
    pie = cook(alice, "Pie", either("100"))
    [item] = add(alice, asked(pie, selections=picked(pie, 0, 0)))
    done(change(alice, item, amount="150"))
    # Stock alone may pick the oil now, and the edited butter still stands for the line.
    count(alice, OIL, "60")
    [kept] = add(alice, pie, key="stock")
    assert (kept["id"], kept["result"]) == (item["id"], "kept")
    found = add(alice, asked(pie, selections=picked(pie, 0, 1)), key="cook")
    assert [(each["food"]["id"], each["amount"], each["result"]) for each in found] == [(OIL, "40", "added")]


def test_a_hand_edit_settles_an_uncertain_item(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", {"text": "a mystery"})
    fields = ({"amount": "2"}, {"unit": "kg"}, {"food_id": BUTTER}, {"unit": "g", "package_size": "200"})
    for number, sent in enumerate(fields):
        [item] = add(alice, pie, key=f"add {number}")
        item = done(change(alice, item, f"name {number}", name="Named"))
        item = done(tick(alice, item, f"tick {number}"))
        assert item["uncertain"] is True
        item = done(change(alice, item, f"edit {number}", **sent))
        assert item["uncertain"] is False, sent
        assert only(add(alice, pie, key=f"again {number}"))["uncertain"] is False
        done(remove(alice, item, f"remove {number}"))


def test_several_open_items_for_one_food_count_each_need_once(platform):
    kitchen = Splitting(platform)
    alice, (a, b) = kitchen.client, kitchen.named("Garden scallions", "Market scallions")
    quantity_mode(alice, a)
    quantity_mode(alice, b)
    pie = cook(alice, "Pie", line("100 g a", choice("Garden scallions", a, "100")), line("40 g b", choice("Market scallions", b, "40")))
    assert [item["amount"] for item in add(alice, pie)] == ["100", "40"]
    kitchen.merge(a, b)
    assert [item["result"] for item in add(alice, pie, key="merged")] == ["kept", "kept"]
    found = add(alice, asked(pie, "2"), key="more")
    assert [item["amount"] for item in found] == ["200", "80"]
    assert [row["food_id"] for row in stored(platform)] == [a, b], "The stored food stays"
    edit(alice, pie, *pie["document"]["ingredients"], line("5 g b", choice("Market scallions", b, "5")))
    assert [item["amount"] for item in add(alice, asked(pie, "2"), key="third")] == ["210", "80"]
    assert [item["result"] for item in add(alice, asked(pie, "2"), key="same")] == ["kept", "kept"]


# Undo


def without(item):
    return {name: value for name, value in item.items() if name not in ("result", "status", "earlier_amount", "earlier_unit")}


def test_undo_puts_the_list_back(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"), {"text": "a mystery"})
    first = add(alice, pie)
    item = done(tick(alice, first[0]))
    lines = pie["document"]["ingredients"]
    edit(alice, pie, *lines, line("3 eggs", choice("eggs", prepared_food(alice, "Eggs"), "3", "unit")))
    found = add(alice, asked(pie, "2"), key="more")
    assert sorted(each["result"] for each in found) == ["added", "changed", "kept"]
    reply = done(undo(alice, add="more"))
    eggs = only([each for each in found if each["result"] == "added"])
    assert reply == {"items": [{**item, "version": 4}], "removed_item_ids": [eggs["id"]]}
    assert listed(alice)["items"] == [{**item, "version": 4}, without(first[1])]
    again = add(alice, asked(pie, "2"), key="once more")
    assert sorted((each["name"], each["result"]) for each in again) == [("Butter", "changed"), ("Eggs", "added"), ("a mystery", "kept")]
    assert again[0]["amount"] == "200"
    nothing = add(alice, asked(pie, "2"), key="nothing")
    assert {each["result"] for each in nothing} == {"kept"}
    assert done(undo(alice, "none", add="nothing")) == {"items": [], "removed_item_ids": []}


def test_undo_gives_back_everything_the_add_changed(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", {"text": "a glug"}, {**butter("100"), "optional": True})
    first = add(alice, pie)
    kept = stored(platform)
    lines = pie["document"]["ingredients"]
    edit(alice, pie, {**lines[0], "text": "two glugs"}, {**lines[1], "optional": False})
    assert {item["result"] for item in add(alice, pie, key="edited")} == {"changed"}
    done(undo(alice, add="edited"))
    assert stored(platform) == [{**row, "version": 3} for row in kept]
    assert [item["name"] for item in listed(alice)["items"]] == [item["name"] for item in first]


def test_undo_is_refused_once_an_item_changed(platform):
    alice = platform.register()
    mia = member(platform)
    pie = cook(alice, "Pie", butter("100"), {"text": "a mystery"})
    done(tick(alice, add(alice, pie)[0]))
    first = add(alice, asked(pie, "2"), key="more")
    item = done(tick(mia, first[0]))
    before = rows(platform)
    assert refused(undo(alice, add="more"), 409, "shopping_item_changed")["item_ids"] == [item["id"]]
    assert rows(platform) == before and item["amount"] == "200"
    done(untick(mia, item))
    refused(undo(alice, "still", add="more"), 409, "shopping_item_changed")
    # What was only kept does not hold up an undo, and a later add does.
    done(change(mia, first[1], name="Known"))
    third = add(alice, asked(pie, "3"), key="third")
    refused(undo(alice, "earlier", add="more"), 409, "shopping_item_changed")
    assert done(undo(alice, "latest", add="third"))["items"][0]["amount"] == "200"
    refused(undo(alice, "twice", add="third"), 409, "shopping_item_changed")
    assert third[1]["result"] == "kept"
    # The amount is the one that the earlier add left, but a later add changed the item.
    refused(undo(alice, "in turn", add="more"), 409, "shopping_item_changed")
    done(remove(mia, listed(alice)["items"][0]))
    tart = add(alice, cook(alice, "Tart", butter("5")), key="tart")
    done(remove(mia, tart[0], "gone"))
    refused(undo(alice, "removed", add="tart"), 409, "shopping_item_changed")


def receive(client, item, key="buy", **bought):
    return done(client.post("/api/shopping-list/receive", json={
        "operation_id": key, "items": [{"id": item["id"], "version": item["version"], **bought}]}))


def give_back(client, received, key="return"):
    return done(client.post(f"/api/shopping-list/received-purchases/{received['received_purchase_id']}/undo", json={"operation_id": key}))


def test_an_add_can_be_undone_only_while_nothing_of_it_is_bought(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"))
    [item] = add(alice, pie)
    received = receive(alice, item)
    assert received["left_items"] == [] and add(alice, pie, key="in stock") == []
    before = rows(platform)
    refused(undo(alice), 409, "shopping_item_changed")
    assert rows(platform) == before
    give_back(alice, received)
    assert done(undo(alice, "after the return")) == {"items": [], "removed_item_ids": [item["id"]]}


def test_an_undo_never_takes_back_another_persons_add(platform):
    alice = platform.register()
    mia = member(platform)
    pie = cook(alice, "Pie", butter("100"))
    add(alice, pie)
    add(alice, asked(pie, "2"), key="twice")
    done(undo(alice, add="twice"))
    [hers] = add(mia, asked(pie, "2"), key="hers")
    assert (hers["amount"], hers["result"]) == ("200", "changed")
    refused(undo(alice, "once more", add="twice"), 409, "shopping_item_changed")
    # Neither do two purchases that were taken back hide a change between them.
    for number in range(2):
        [item] = listed(alice)["items"]
        give_back(alice, receive(alice, item, f"buy {number}"), f"return {number}")
    refused(undo(alice, "and again", add="twice"), 409, "shopping_item_changed")
    assert done(undo(mia, "hers back", add="hers"))["items"][0]["amount"] == "100"


def test_an_item_whose_purchase_was_taken_back_shares_the_need(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"))
    [item] = add(alice, pie)
    received = receive(alice, item)
    [more] = add(alice, asked(pie, "3"), key="more")
    assert (more["amount"], more["result"]) == ("200", "added")
    give_back(alice, received)
    again = add(alice, asked(pie, "3"), key="again")
    # The return leaves a 0 that nobody counted, so what they still share is uncertain now (U19-A13).
    assert [(each["id"], each["amount"], each["uncertain"], each["result"]) for each in again] == [
        (item["id"], "100", True, "changed"), (more["id"], "200", True, "changed")]


@pytest.mark.parametrize("sent_back", [True, False])
def test_buying_an_exact_amount_covers_the_recipe(platform, sent_back):
    alice = platform.register()
    chicken = prepared_food(alice, "Chicken")
    roast = asked(cook(alice, "Roast", line("1 lb chicken", choice("Chicken", chicken, "1", "lb"))), "1/13")
    [item] = add(alice, roast)
    assert item["amount"] == "45359237/1300000"
    received = receive(alice, item, **({"amount": item["amount"], "unit": item["unit"]} if sent_back else {}))
    assert received["left_items"] == [] and only(received["bought_items"])["received_amount"] == item["amount"]
    assert add(alice, roast, key="enough") == []


def test_only_the_person_who_added_can_undo(platform):
    alice = platform.register()
    mia = member(platform)
    pie = cook(alice, "Pie", butter("100"))
    add(alice, pie)
    type_in(alice, "Milk", key="typed")
    before = rows(platform)
    for client, name in ((mia, "add"), (alice, "typed"), (alice, "never"), (alice, "Pie")):
        refused(undo(client, add=name), 404, "not_found")
    assert rows(platform) == before


def test_a_removed_recipe_ends_its_undo(platform):
    alice = platform.register()
    pie, tart = cook(alice, "Pie", butter("100")), cook(alice, "Tart", butter("50"))
    add(alice, pie, tart)
    done(lifecycle(alice, pie["id"], "archive"))
    done(purge(alice, pie["id"]))
    before = rows(platform)
    refused(undo(alice), 410, "removed")
    refused(post(alice, pie, tart), 410, "removed")
    assert rows(platform) == before and [item["recipe"] and item["recipe"]["title"] for item in listed(alice)["items"]] == [None, "Tart"]


# Refusals and retries


def test_one_refused_recipe_adds_nothing(platform):
    alice = platform.register()
    pie, old = cook(alice, "Pie", butter("100")), cook(alice, "Old", butter("100"))
    done(lifecycle(alice, old["id"], "archive"))
    before = rows(platform)
    assert refused(post(alice, pie, old), 409, "recipe_archived")["recipe_id"] == old["id"]
    wrong = {"nothing": {"choice_id": "x", "explicit": True}}
    detail = refused(post(alice, pie, asked(pie, selections=wrong)), 422, "invalid_request")
    assert (detail["recipe_id"], detail["incompatible"], detail["incompatible_components"]) == (pie["id"], ["nothing"], [])
    choices = [{"path": ["nowhere"], "revision_id": "r", "output_id": "o"}]
    detail = refused(post(alice, asked(pie, component_choices=choices)), 422, "invalid_request")
    assert detail["incompatible_components"] == [["nowhere"]]
    refused(post(alice, asked(pie, component_choices=choices * 2)), 422, "invalid_request")
    assert rows(platform) == before


def test_too_many_linked_recipes_are_refused(platform, monkeypatch):
    alice = platform.register()
    _, dish = linked(alice, butter("200"))
    monkeypatch.setattr("platform_app.component_batches.MAX_PATHS", 0)
    before = rows(platform)
    refused(post(alice, dish), 422, "invalid_request")
    assert rows(platform) == before


def test_an_invalid_request_changes_nothing(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"))
    before = rows(platform)
    wrong = [{"scale": None}, {"scale": "0"}, {"scale": "1001"}, {"scale": "-1"}, {"scale": "two"}, {"scale": 2}, {"servings": 4}, {"revision_id": "r"}]
    for fields in wrong:
        refused(post(alice, {**asked(pie), **fields}), 422, "invalid_request")
    refused(post(alice, {"recipe_id": pie["id"]}), 422, "invalid_request")
    refused(post(alice), 422, "invalid_request")
    refused(post(alice, *[pie] * 51), 422, "invalid_request")
    for url, body in ((URL, {"recipes": [asked(pie)]}), (URL + "/undo", {"add_operation_id": "add"})):
        for key in ({}, {"operation_id": ""}, {"operation_id": "internal:x"}):
            refused(alice.post(url, json={**body, **key}), 422, "invalid_request")
    refused(alice.post(URL + "/undo", json={"operation_id": "x"}), 422, "invalid_request")
    assert rows(platform) == before
    [item] = add(alice, *[pie] * 50, key="most")
    assert item["amount"] == "5000"


def test_only_the_household_adds_and_undoes(platform):
    alice, bob, guest = platform.register(), platform.register("bob"), platform.client()
    pie, his = cook(alice, "Pie", butter("100")), cook(bob, "His", butter("100"))
    secret = fixtures.food(bob, "Secret")["id"]
    add(alice, pie, key="hers")
    before = rows(platform)
    for response in (post(guest, pie), undo(guest, add="hers")):
        assert response.status_code == 401
    refused(post(alice, pie, his), 404, "not_found")
    refused(post(alice, pie, {"recipe_id": "none", "scale": "1"}), 404, "not_found")
    refused(post(alice, asked(pie, selections=picked(pie, 0, 0, stock_food_id=secret))), 404, "not_found")
    refused(undo(bob, add="hers"), 404, "not_found")
    assert rows(platform) == before and listed(bob)["items"] == []


def test_a_retry_returns_the_first_reply(platform):
    alice = platform.register()
    pie, tart = cook(alice, "Pie", butter("100")), cook(alice, "Tart", butter("100"))
    first = done(post(alice, pie))
    assert set(first) == {"items"}
    count(alice, BUTTER, "90")
    done(tick(alice, first["items"][0]))
    edit(alice, pie, butter("7"))
    assert done(post(alice, pie)) == first
    for other in (tart, asked(pie, "2"), asked(pie, selections=picked(pie, 0, 0)), asked(pie, "1.0")):
        refused(post(alice, other), 409, "key_reused")
    refused(undo(alice, "add"), 409, "key_reused")
    found = done(post(alice, tart, key="tart"))
    gone = done(undo(alice, add="tart"))
    assert gone == {"items": [], "removed_item_ids": [found["items"][0]["id"]]} == done(undo(alice, add="tart"))
    refused(undo(alice, add="add"), 409, "key_reused")
    assert done(post(alice, tart, key="tart")) == found and len(listed(alice)["items"]) == 1


def test_two_devices_add_the_same_recipe_once(platform):
    alice = platform.register()
    phone = platform.login()
    pie = cook(alice, "Pie", butter("100"), {"text": "a mystery"})
    replies = fixtures.race_writes(platform.app.state.engine, *(lambda client=client: post(client, pie) for client in (alice, phone)))
    first, second = (done(reply)["items"] for reply in replies)
    assert first == second and [without(item) for item in first] == listed(alice)["items"] and len(first) == 2


def test_a_failure_at_any_write_changes_nothing(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", butter("100"), {"text": "a mystery"})
    # An item and its event each, and the saved reply.
    assert failing(platform, lambda: post(alice, pie)) == 5
    lines = pie["document"]["ingredients"]
    edit(alice, pie, *lines, line("3 eggs", choice("eggs", prepared_food(alice, "Eggs"), "3", "unit")))
    assert failing(platform, lambda: post(alice, asked(pie, "2"), key="more")) == 5
    assert failing(platform, lambda: undo(alice, add="more")) == 5


def test_adding_and_undoing_change_no_stock(platform):
    alice = platform.register()
    count(alice, BUTTER, "50")

    def held():
        found = rows(platform)
        return {name: found[name] for name in found if name not in ("shopping_items", "operations", "observations", "learning_observation_order")}
    pie = cook(alice, "Pie", butter("100"))
    before = held()
    add(alice, pie)
    done(undo(alice))
    assert held() == before and before["stock_balances"]


def test_each_item_records_one_observation(platform):
    alice = platform.register()
    capabilities = "food.choice", "purchase.size", "food.identity", "stock.tracking"

    def learned():
        return [done(alice.get(f"/api/learning/preferences?capability={name}")) for name in capabilities]

    def events():
        with platform.app.state.engine.connect() as c:
            return [json.loads(text) for text, in c.exec_driver_sql("SELECT envelope FROM observations WHERE operation_id<>'Pie' ORDER BY rowid")]
    pie = cook(alice, "Pie", either("100"), {"text": "Grandma's mystery"})
    before = learned()
    add(alice, pie)
    add(alice, pie)
    add(alice, asked(pie, "2"), key="more")
    done(undo(alice, add="more"))
    done(undo(alice, add="more"))
    found = events()
    assert [event["action"] for event in found] == ["shopping.item_" + what for what in ("added", "added", "changed", "changed")]
    assert "Grandma" not in json.dumps(found) and learned() == before
    tart = cook(alice, "Tart", butter("1"))
    add(alice, tart, key="tart")
    done(undo(alice, "tart gone", add="tart"))
    assert events()[-1]["action"] == "shopping.item_removed"


def test_a_restored_add_can_be_undone(tmp_path):
    source, target = tmp_path / "source.sqlite", tmp_path / "target.sqlite"
    with installation(source) as instance:
        alice = instance.register()
        sauce, dish = linked(alice, butter("200"), {"text": "something green"})
        add(alice, dish, key="first")
        found = add(alice, asked(dish, "2"))
        kept = stored(instance)
    with installation(source) as instance:
        assert stored(instance) == kept
    restore_backup(source, target)
    with installation(target) as instance:
        alice = instance.login()
        assert stored(instance) == kept and listed(alice)["items"] == [without(item) for item in found]
        assert only(done(undo(alice))["items"])["amount"] == "50"


# The sorting alone


def test_sorting_reads_no_database(platform):
    """Another ticket sorts every recipe from rows it has loaded once."""
    alice = platform.register()
    sauce, dish = linked(alice, butter("200"), {"text": "something green"}, ingredients=[butter("10")])
    shown = json.loads(json.dumps(plan(alice, [dish_of(dish)])))
    assert [(need.sort, need.optional, need.food_id, need.amount) for need in shortages.needs(shown)] == [
        (shortages.MISSING, False, BUTTER, 10), (shortages.MISSING, False, BUTTER, 50), (shortages.UNSURE, False, None, None)]
    assert [shortages.sort(row) for row in shown["rows"]] == [shortages.MISSING] * 2
