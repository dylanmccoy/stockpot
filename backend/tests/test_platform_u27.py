"""U27: the words of the recipe on the shopping list, and the measure that its lines ask in."""
from fractions import Fraction as F
import json

import pytest
from sqlalchemy import event

from tests.platform_fixtures import platform
from tests.test_platform_e03b1 import lifecycle, purge
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food
from tests.test_platform_e05b import BUTTER, choice, cook, line, requirement
from tests.test_platform_e07a import member
from tests.test_platform_h07 import add as type_in
from tests.test_platform_h07 import URL, change, done, listed, put, remove, tick
from tests.test_platform_h08 import add, asked, edit, undo
from tests.test_platform_h09 import buy, on_hand, receive
from tests.test_platform_h09 import undo as take_back
from tests.test_platform_b18 import weighs
from tests.test_platform_p13b2 import Kitchen
from tests.test_platform_stocked_food import written
from tests.test_platform_t01 import model_of

BEANS, TOMATO, FLOUR = "food:black-beans", "food:tomato", "food:all-purpose-flour"
OZ, CUP = F("28.349523125"), F("236.5882365")


def packed(name, food, amount, size, size_unit, unit="can", **more):
    return choice(name, food, amount, unit, package={"value": size, "unit": size_unit}, **more)


def said(client):
    """What each open item says of its recipe, by the name of its food or its own."""
    return {item["food"]["name"] if item["food"] else item["name"]: item["recipe_lines"] for item in listed(client)["items"]}


def only_line(client):
    [item] = listed(client)["items"]
    [found] = item["recipe_lines"]
    return found


def measure(amount, unit, one, size=None, size_unit=None):
    return {"amount": amount, "unit": unit, "size": size, "size_unit": size_unit, "one": str(one)}


@pytest.fixture
def beans(platform):
    alice = platform.register()
    return alice, BEANS


def chili(client, beans, **document):
    return cook(client, "Chili", line("1 can (15 oz) black beans", packed("black beans", beans, "1", "15", "oz")), **document)


def test_items_have_the_lines_of_their_recipe(platform, beans):
    alice, food = beans
    made = cook(alice, "Chili", line("1 can (15 oz) black beans", packed("black beans", food, "1", "15", "oz")),
                line("400 g chopped tomatoes", choice("tomato", TOMATO, "400", state="chop before measuring")),
                line("1 1/2 cups all-purpose flour", choice("all-purpose flour", FLOUR, "3/2", "cup")),
                line("2 ripe tomatoes", choice("tomato", TOMATO, "2", None)), {"text": "a little something"})
    added = add(alice, made)
    assert only_of(added, "Black beans")["recipe_lines"] == [
        {"text": "1 can (15 oz) black beans", "recipe": None, "beside": [], "measure": {
            "amount": "1", "unit": "can", "size": "15", "size_unit": "oz", "one": "136077711/320000"}}]
    found = listed(alice)["items"]
    assert [(item["amount"], [each["text"] for each in item["recipe_lines"]], [each["measure"] for each in item["recipe_lines"]]) for item in found] == [
        ("136077711/320000", ["1 can (15 oz) black beans"], [measure("1", "can", 15 * OZ, "15", "oz")]),
        ("400", ["400 g chopped tomatoes"], [measure("400", "g", 1)]),
        (str(CUP * 3 / 2), ["1 1/2 cups all-purpose flour"], [measure("3/2", "cup", CUP)]),
        ("2", ["2 ripe tomatoes"], [measure("2", "unit", 1)]),
        (None, ["a little something"], [None])]


def only_of(items, food):
    [found] = [item for item in items if item["food"] and item["food"]["name"] == food]
    return found


def test_the_lines_stand_in_the_order_of_the_recipe_and_once(platform, beans):
    """An item also names lines that stock covers, and a line keeps its measure at any scale."""
    alice, _ = beans
    pie = cook(alice, "Pie", line("100 g butter", choice("butter", BUTTER, "100")), line("50 g cold butter", choice("butter", BUTTER, "50")))
    count(alice, BUTTER, "100")
    add(alice, asked(pie, "2"))
    [item] = listed(alice)["items"]
    assert item["amount"] == "200"
    assert [(each["text"], each["measure"]["amount"]) for each in item["recipe_lines"]] == [("100 g butter", "100"), ("50 g cold butter", "50")]


@pytest.mark.parametrize("asks, expected", [
    ([choice("butter", BUTTER, "1", "tbsp"), choice("ghee", None, "1", "tbsp")], measure(None, "tbsp", CUP / 16)),
    ([{"food": "butter", "food_id": BUTTER, "amount": {"min": "2", "max": "3", "unit": "cup"}}], measure(None, "cup", CUP)),
    ([{"food": "butter", "food_id": BUTTER, "amount": {"sum": [{"value": "1", "unit": "cup"}, {"value": "2", "unit": "tbsp"}]}}], None),
    ([{"food": "butter", "food_id": BUTTER, "amount": {"kind": "to_taste"}}], None),
    ([packed("butter", BUTTER, "1", "1/2", "cup", "stick")], measure("1", "stick", CUP / 2, "1/2", "cup")),
    ([packed("butter", BUTTER, "2", "8", "ounces", "packages")], measure("2", "packages", 8 * OZ, "8", "oz")),
    ([choice("butter", BUTTER, "1", "lb")], measure("1", "lb", 16 * OZ)),
    ([choice("butter", BUTTER, "2", "sprig")], measure("2", "sprig", 1)),
    ([{**choice("butter", BUTTER, "1", "box"), "package": {"value": "4", "unit": "stick", "package": {"value": "4", "unit": "oz"}}}], None),
    ([{**choice("butter", BUTTER, "4", None), "per_item": {"value": "6", "unit": "oz"}}], None),
], ids=["a choice", "a range", "a sum", "to taste", "a stick", "packages", "a pound", "sprigs", "a box of sticks", "each"])
def test_a_line_without_one_measure(platform, asks, expected):
    alice = platform.register()
    add(alice, cook(alice, "Toast", line("the butter", *asks)))
    found = only_line(alice)
    assert (found["text"], found["beside"], found["measure"]) == ("the butter", [], expected)


def test_a_cup_is_one_of_the_recipe_s_own_convention(platform):
    alice = platform.register()
    add(alice, cook(alice, "Pancakes", line("1 cup flour", choice("all-purpose flour", FLOUR, "1", "cup")), convention="metric"))
    assert only_line(alice)["measure"] == measure("1", "cup", 250)


def test_a_line_of_two_foods_names_the_other(platform):
    alice = platform.register()
    salt, pepper = prepared_food(alice, "Smoked salt"), prepared_food(alice, "Long pepper")
    both = {"text": "salt and pepper", "interpretation": {"requirements": [
        {"choices": [{"food": name, "food_id": food, "amount": {"kind": "to_taste"}}]} for name, food in (("smoked salt", salt), ("long pepper", pepper))]}}
    add(alice, cook(alice, "Eggs", both))
    assert said(alice) == {name: [{"text": "salt and pepper", "recipe": None, "beside": [other], "measure": None}]
                           for name, other in (("Smoked salt", "long pepper"), ("Long pepper", "smoked salt"))}


def test_a_linked_recipe_says_whose_line_it_is(platform):
    alice = platform.register()
    sauce = cook(alice, "Tomato sauce", line("400 g chopped tomatoes", choice("tomato", TOMATO, "400")),
                 outputs=[{"label": "Sauce", "yield": {"amount": "300", "unit": "g"}}])
    dinner = cook(alice, "Lasagne", line("100 g tomatoes", choice("tomato", TOMATO, "100")), components=[
        use(sauce, "75", identity="temp:one"), use(sauce, "75", identity="temp:two")])
    add(alice, dinner)
    [item] = listed(alice)["items"]
    assert [(each["recipe"], each["text"], each["measure"]["amount"]) for each in item["recipe_lines"]] == [
        (None, "100 g tomatoes", "100"), ("Tomato sauce", "400 g chopped tomatoes", "400")]


def test_what_a_linked_recipe_makes_has_no_line(platform):
    alice = platform.register()
    soup = cook(alice, "Soup", line("x", choice("butter", BUTTER, "1")))
    put(platform, "Sauce", recipe_id=soup["id"], revision_id=soup["revision_id"], requirement_ids='[{"path":["a use"]}]')
    put(platform, "Older", recipe_id=soup["id"], revision_id=soup["revision_id"], requirement_ids=json.dumps(
        [{"path": ["a use"], "requirement_id": requirement(soup)["id"]}, {"path": [], "ingredient_id": "gone"}]))
    assert said(alice) == {"Sauce": [], "Older": []}


def test_an_item_without_a_recipe_has_none(platform):
    alice = platform.register()
    type_in(alice, "2 lemons")
    assert [item["recipe_lines"] for item in listed(alice)["items"]] == [[]]


@pytest.mark.parametrize("by_hand", [{"amount": "900"}, {"food_id": BUTTER}, {"packages": 2, "package_size": "500"}])
def test_an_item_that_someone_changed_has_the_words_without_the_measure(beans, by_hand):
    alice, food = beans
    add(alice, chili(alice, food))
    done(change(alice, listed(alice)["items"][0], **by_hand))
    assert only_line(alice) == {"text": "1 can (15 oz) black beans", "recipe": None, "beside": [], "measure": None}


def test_another_name_keeps_the_measure(beans):
    alice, food = beans
    add(alice, chili(alice, food))
    done(change(alice, listed(alice)["items"][0], name="Beans"))
    assert only_line(alice)["measure"]["unit"] == "can"


def test_a_substitute_has_the_words_of_the_line_only(platform):
    alice = platform.register()
    made = cook(alice, "Rice", line("1 tbsp butter", choice("butter", BUTTER, "1", "tbsp")))
    need = requirement(made)
    add(alice, asked(made, selections={need["id"]: {"choice_id": need["choices"][0]["id"], "explicit": True, "substitute": "ghee"}}))
    assert said(alice) == {"ghee": [{"text": "1 tbsp butter", "recipe": None, "beside": [], "measure": None}]}


def test_a_merged_food_is_the_same_food(platform):
    kitchen = Kitchen(platform)
    a, b = kitchen.named("Garden scallions", "Market scallions")
    add(kitchen.client, kitchen.cook("Soup", (a, "100")))
    kitchen.merge(a, b)
    assert only_line(kitchen.client)["measure"] == measure("100", "g", 1)


def test_words_come_from_the_revision_of_the_item(platform, beans):
    alice, food = beans
    made = chili(alice, food)
    add(alice, made)
    edit(alice, made, line("2 big cans black beans", packed("black beans", food, "2", "28", "oz")), title="Better chili")
    [item] = listed(alice)["items"]
    assert (item["recipe"]["title"], item["recipe_lines"][0]["text"]) == ("Chili", "1 can (15 oz) black beans")
    add(alice, made, key="again")
    [item] = listed(alice)["items"]
    assert (item["recipe"]["title"], item["recipe_lines"][0]["text"]) == ("Better chili", "2 big cans black beans")
    done(undo(alice, add="again"))
    [item] = listed(alice)["items"]
    assert (item["recipe"]["title"], item["recipe_lines"][0]["text"]) == ("Chili", "1 can (15 oz) black beans")


def test_a_removed_recipe_leaves_no_words(platform, beans):
    alice, food = beans
    made = chili(alice, food)
    add(alice, made)
    [item] = listed(alice)["items"]
    ticked = done(tick(alice, item, key="the tick"))
    assert "15 oz" in json.dumps(ticked)
    done(lifecycle(alice, made["id"], "archive"))
    done(purge(alice, made["id"]))
    [item] = listed(alice)["items"]
    assert (item["name"], item["recipe"], item["added_from"], item["recipe_lines"]) == ("Black beans", None, "recipe", [])
    with platform.app.state.engine.connect() as c:
        for table in ("operations", "observations", "shopping_items"):
            assert "15 oz" not in json.dumps([[*map(str, row)] for row in c.exec_driver_sql(f"SELECT * FROM {table}")]), table


def test_old_items_have_words(platform, beans):
    """An item that the version before stored is a row like any other. Nothing about it is new in the table."""
    alice, food = beans
    made = chili(alice, food)
    put(platform, "Black beans", food_id=food, amount="136077711/320000", unit="g", recipe_id=made["id"], revision_id=made["revision_id"],
        requirement_ids=json.dumps([{"path": [], "requirement_id": requirement(made)["id"]}]))
    assert only_line(alice)["measure"] == measure("1", "can", 15 * OZ, "15", "oz")


def test_only_the_household_reads_the_words(platform, beans):
    alice, food = beans
    add(alice, chili(alice, food))
    stranger = platform.register("bob")
    assert listed(stranger) == {"items": [], "bought_items": [], "bought_items_truncated": False}
    assert said(member(platform)) == said(alice)


def test_every_reply_with_items_has_their_words(platform, beans):
    alice, food = beans
    add(alice, chili(alice, food))
    [item] = listed(alice)["items"]
    words = item["recipe_lines"]
    item = done(tick(alice, item))
    bought = done(receive(alice, item))
    assert item["recipe_lines"] == bought["bought_items"][0]["recipe_lines"] == listed(alice)["bought_items"][0]["recipe_lines"] == words
    returned = done(take_back(alice, bought["received_purchase_id"]))
    assert returned["items"][0]["recipe_lines"] == words
    model_of(platform.app, "GET", URL, 200).validate_python(listed(alice), strict=True, extra="forbid")


def test_buying_puts_the_exact_amount_in_stock(platform, beans):
    """The words are no amount: 425 g at home and two cans wanted leaves a little more than a can."""
    alice, food = beans
    count(alice, food, "425")
    add(alice, asked(chili(alice, food), "2"))
    [item] = listed(alice)["items"]
    assert F(item["amount"]) == 30 * OZ - 425
    purchase = buy(alice, item)
    [value] = on_hand(alice, food).values()
    assert F(value) == 30 * OZ
    done(take_back(alice, purchase))
    assert [*on_hand(alice, food).values()] == ["425"]


def test_words_take_one_read(platform, beans):
    """However many items a list has, their recipes are read together."""
    alice, food = beans
    made = chili(alice, food)
    asked_of = []
    event.listen(platform.app.state.engine, "before_cursor_execute", lambda c, cursor, sql, *_: asked_of.append(sql))

    def reads():
        asked_of.clear()
        listed(alice)
        return len(asked_of)

    link = {"food_id": food, "amount": "1", "unit": "g", "recipe_id": made["id"], "revision_id": made["revision_id"],
            "requirement_ids": json.dumps([{"path": [], "requirement_id": requirement(made)["id"]}])}
    put(platform, "Beans", **link)
    few = reads()
    for number in range(40):
        put(platform, f"Beans {number}", **link)
    assert reads() == few and len(listed(alice)["items"]) == 41


@pytest.mark.parametrize("held, asked_for", [
    ("62.5", ("125", True, False)), ("100", ("175/2", True, False)), ("200", (None, False, True)), ("500", None)])
def test_a_cup_that_the_list_counts_in_grams_says_what_one_weighs(platform, held, asked_for):
    alice = platform.register()
    count(alice, FLOUR, held)
    add(alice, asked(written(alice, "1 1/2 cups all-purpose flour")))
    items = listed(alice)["items"]
    if not asked_for:
        assert items == []
        return
    [item] = items
    assert (item["amount"], item.get("estimated", False), item["uncertain"]) == asked_for
    assert item["recipe_lines"][0]["measure"] == measure("3/2", "cup", "125")


@pytest.mark.parametrize("text, expected", [
    ("2 cups (260 g) all-purpose flour", ("2", "cup", "130")), ("8 tbsp all-purpose flour", ("8", "tbsp", "125/16"))])
def test_one_is_a_part_of_all_that_a_line_weighs(platform, text, expected):
    alice = platform.register()
    count(alice, FLOUR, "10")
    add(alice, asked(written(alice, text)))
    assert only_line(alice)["measure"] == measure(*expected)


def test_a_cup_weighs_what_the_household_measured(platform):
    alice = platform.register()
    done(weighs(alice, FLOUR, "140"))
    count(alice, FLOUR, "70")
    add(alice, asked(written(alice, "1 1/2 cups all-purpose flour")))
    assert only_line(alice)["measure"] == measure("3/2", "cup", "140")


def test_a_cup_without_a_known_weight_has_no_measure(platform):
    """Bread flour has no typical weight. The list then asks for cups with a doubt, and an item in grams stays in grams."""
    alice = platform.register()
    made = written(alice, "1 1/2 cups bread flour")
    [need] = [need for each in made["document"]["ingredients"] for need in each["interpretation"]["requirements"]]
    food = need["choices"][0]["food_id"]
    count(alice, food, "500")
    add(alice, asked(made))
    [item] = listed(alice)["items"]
    assert (item["unit"], item["uncertain"], only_line(alice)["measure"]) == ("ml", True, measure("3/2", "cup", CUP))
    put(platform, "Bread flour", food_id=food, amount="100", unit="g", recipe_id=made["id"], revision_id=made["revision_id"],
        requirement_ids=json.dumps([{"path": [], "requirement_id": need["id"]}]))
    assert [each["recipe_lines"][0]["measure"] for each in listed(alice)["items"] if each["unit"] == "g"] == [None]


@pytest.mark.parametrize("before, after", [
    (None, {}), ("140", {}), ("140", {"to_amount": {"value": "120", "unit": "g", "approximate": True}})])
def test_a_later_weight_leaves_what_is_on_the_list(platform, before, after):
    """The grams of the item are from when it was added, and so is the weight of its cup."""
    alice = platform.register()
    if before:
        done(weighs(alice, FLOUR, before))
    count(alice, FLOUR, "0")
    made = written(alice, "2 cups all-purpose flour")
    add(alice, asked(made))
    then = listed(alice)["items"]
    assert then[0]["recipe_lines"][0]["measure"]["one"] == str(F(then[0]["amount"]) / 2) == (before or "125")
    done(weighs(alice, FLOUR, "150", key="again", **after))
    assert listed(alice)["items"] == then
    if not before:
        add(alice, asked(made), key="once more")
        [item] = listed(alice)["items"]
        assert (item["amount"], item["recipe_lines"][0]["measure"]["one"]) == ("300", "150")


def test_adding_again_keeps_an_item_from_before(platform):
    """An item from before has no weight of its cup. That alone does not change it, but another amount does."""
    alice = platform.register()
    count(alice, FLOUR, "0")
    made = written(alice, "2 cups all-purpose flour")
    add(alice, asked(made))
    with platform.app.state.engine.begin() as c:
        c.exec_driver_sql("UPDATE shopping_items SET requirement_ids=json_remove(requirement_ids,'$[0].one')")
    [before] = listed(alice)["items"]
    assert before["recipe_lines"][0]["measure"] is None
    [again] = add(alice, asked(made), key="again")
    assert (again["result"], again["version"]) == ("kept", before["version"])
    assert listed(alice)["items"] == [before]
    count(alice, FLOUR, "125", operation="some", version=1)
    [less] = add(alice, asked(made), key="less")
    assert (less["result"], less["amount"], less["recipe_lines"][0]["measure"]["one"]) == ("changed", "125", "125")


@pytest.mark.parametrize("text, food, one", [
    ("2 cups chopped onion", "food:onion", None), ("1 cup walnuts, chopped", "food:walnuts", "100"),
    ("1/4 cup melted butter", BUTTER, "227")])
def test_a_cup_of_a_cut_food_is_no_cup_of_the_food(platform, text, food, one):
    """The title names the food alone, and a cup of chopped onion is not a cup of onions."""
    alice = platform.register()
    count(alice, food, "0")
    add(alice, asked(written(alice, text)))
    [item] = listed(alice)["items"]
    assert (item["unit"], item["estimated"]) == ("g", True)
    found = item["recipe_lines"][0]["measure"]
    assert (found and found["one"]) == one


def test_the_list_reads_no_weights(platform, beans):
    alice, _ = beans
    count(alice, FLOUR, "0")
    add(alice, asked(written(alice, "1 cup all-purpose flour")))
    asked_of = []
    event.listen(platform.app.state.engine, "before_cursor_execute", lambda c, cursor, sql, *_: asked_of.append(sql))
    assert only_line(alice)["measure"]["one"] == "125"
    assert asked_of and not [sql for sql in asked_of if "measurement" in sql]

