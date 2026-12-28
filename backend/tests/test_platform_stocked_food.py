"""What is done to a food at home, and its size, never make it another food in stock or on a shopping list (R01C1-G3, R01C1-G4)."""
import json
from pathlib import Path

import pytest

from platform_app import groceries, preferences
from platform_app.database import write_transaction
from platform_app.ingredient_parser import interpret
from platform_app.plan_lines import choice_label
from platform_app.preference_subjects import subject_key
from platform_app.stocked_food import CUTS, in_words, place
from tests.platform_fixtures import cook_session, dish_of, platform, recipe
from tests.test_platform_b10b import undone
from tests.test_platform_e04c import count
from tests.test_platform_e05b import choice, line, picked, plan
from tests.test_platform_e09a import complete, recorded, refused, review
from tests.test_platform_h07 import done, listed, tick
from tests.test_platform_h07 import add as type_in
from tests.test_platform_h08 import add, stored
from tests.test_platform_h09 import buy, history, on_hand, receive
from tests.test_platform_h09 import undo as undo_purchase
from tests.test_platform_p13b2 import Kitchen
from tests.test_platform_stock_spellings import change, saved_apart, undo

ONION, CARROT, GARLIC, EGG, PARMESAN = ("food:" + name for name in ("onion", "carrot", "garlic", "egg", "parmesan"))
AFTER, BEFORE = "chop after measuring", "chop before measuring"
PLAIN = ("unit", "", "")


@pytest.fixture
def client(platform):
    return platform.register()


def written(client, *lines):
    """A recipe with these lines, as the rules read them."""
    title = " and ".join(lines)
    return recipe(client, title, {"title": title, "convention": "us_customary", "ingredients": [{"text": each} for each in lines]})


def cook_plan(client, made, scale):
    """The grocery draft of a cook of this many times the recipe, with nothing in stock."""
    made = done(client.get("/api/recipes/" + made["id"]))
    path = f"/api/recipes/{made['id']}/cooking-plan"
    version = done(client.get(path))["version"]
    saved = done(client.put(path, json={"operation_id": "scale " + scale, "base_revision": made["revision_id"], "version": version,
                                        "scale": scale, "checked": [], "component_choices": [], "selections": {}}))
    return done(client.post(path + "/groceries", json={"operation_id": "draft " + scale, "version": saved["version"]}), 201)


def status(client, made):
    return done(client.get(f"/api/recipe-summaries/{made['id']}"))["status"]


def told(client, text):
    """What the recipe list says of a recipe with this line."""
    return status(client, written(client, text))


def wants(items):
    return [(item["food"]["id"], item["amount"], item["unit"], item["state"], item["basis"], item["status"]) for item in items]


def weighs(client, food, state, grams, unit="cup", **fields):
    done(client.post("/api/measurements/evidence", json={
        "operation_id": f"{food} {state} {unit}", "food": food.removeprefix("food:").replace("-", " "), "food_id": food, "form": "fresh", "state": state,
        "convention": "us_customary", "basis": "consumption", "source": "Kitchen scale", "certainty": "exact", "context": "general", "provenance": "measured",
        "from_amount": {"value": "1", "unit": unit}, "to_amount": {"value": grams, "unit": "g"}, **fields}))


def cooked(client, made):
    session = cook_session(client, [dish_of(made, id="dish")])
    return recorded(client, session, review(client, session))


# The rule


CASES = json.loads((Path(__file__).parent / "fixtures" / "stocked_food.json").read_text())  # The pages read them too.


@pytest.mark.parametrize("unit, state, basis, kept_state, kept_basis", [
    *CASES["places"], ("cup", AFTER, "", "", ""), ("cup", BEFORE, "", BEFORE, ""), (None, BEFORE, "", "", "")])
def test_only_what_names_another_thing_to_have_is_kept(unit, state, basis, kept_state, kept_basis):
    found = place(unit, state, basis)
    assert found == (unit, kept_state, kept_basis)
    assert place(*found) == found


@pytest.mark.parametrize("state, words", CASES["words"])
def test_a_state_in_words(state, words):
    assert in_words(state) == words


def test_the_pages_know_every_word_of_a_cut():
    assert CASES["cuts"] == sorted(CUTS)


def test_every_cut_that_the_reader_writes_is_known():
    for text in ("1 onion, chopped", "2 cups peeled and diced carrots", "2 cups thinly sliced leeks", "3 eggs, beaten"):
        [state] = {choice.state for need in interpret(text).requirements for choice in need.choices}
        assert "measuring" in state and place("unit", state, "").state == "", text


# Readiness


@pytest.mark.parametrize("text, food, amount, unit", [
    ("1 onion, chopped", ONION, "1", "unit"),
    ("1 chopped onion", ONION, "1", "unit"),
    ("1 medium onion", ONION, "1", "unit"),
    ("1 large onion, finely chopped", ONION, "1", "unit"),
    ("2 minced garlic cloves", GARLIC, "2", "clove"),
    ("2 large garlic cloves, minced", GARLIC, "2", "clove"),
    ("2 large eggs", EGG, "2", "unit"),
    ("3 large eggs, beaten", EGG, "3", "unit"),
    ("200 g grated parmesan", PARMESAN, "200", "g"),
])
def test_a_cut_or_sized_line_is_met_by_the_plain_food(client, text, food, amount, unit):
    made = written(client, text)
    assert status(client, made) == "missing"
    assert wants(add(client, made)) == [(food, amount, unit, "", "", "missing")]
    count(client, food, amount, unit)
    assert status(client, made) == "ready"
    cooked(client, made)
    assert on_hand(client, food) == {(unit, "", ""): "0"}


@pytest.mark.parametrize("basis", ["large", "small", "Medium"])
def test_six_eggs_are_six_eggs(platform, client, basis):
    saved_apart(platform, "6", EGG, unit="unit", basis=basis)
    assert on_hand(client, EGG) == {PLAIN: "6"}
    assert [told(client, text) for text in ("6 eggs", "6 large eggs", "6 small eggs", "7 large eggs")] == [*["ready"] * 3, "missing"]


def test_too_little_is_missing_and_not_unsure(client):
    count(client, ONION, "1", "unit")
    assert wants(add(client, written(client, "3 onions, chopped"))) == [(ONION, "2", "unit", "", "", "missing")]


def test_a_volume_of_cut_food_without_a_weight_stays_as_written(client):
    leek = "food:leek"
    made = written(client, "2 cups chopped leek")
    assert (status(client, made), [(item["unit"], item["state"]) for item in add(client, made)]) == ("missing", [("ml", BEFORE)])
    count(client, leek, "1000", "g")
    assert status(client, made) == "unsure"
    assert told(client, "2 cups leek, chopped") == "unsure"


def two_cups(client, **told):
    """A recipe with 2 cups of chopped onion, for which its author says more."""
    return recipe(client, "Soup", {"title": "Soup", "ingredients": [
        line("2 cups chopped onion", choice("onion", ONION, "2", "cup", state=BEFORE, **told))]})


def test_a_weight_that_the_recipe_gives_is_of_the_plain_food(client):
    made = two_cups(client, equivalents=[{"amount": {"value": "320", "unit": "g"}}])
    assert wants(add(client, made)) == [(ONION, "320", "g", "", "", "missing")]
    count(client, ONION, "1000", "g")
    assert status(client, made) == "ready"
    cooked(client, made)
    assert on_hand(client, ONION) == {("g", "", ""): "680"}


def test_a_line_buys_and_cooks_the_weight_that_it_states(client):
    made = written(client, "1 cup chopped onion (120 g)")
    [item] = add(client, made)
    assert wants([item]) == [(ONION, "120", "g", "", "", "missing")]
    drafts = [cook_plan(client, made, scale)["lines"] for scale in ("1", "2", "1/2")]
    assert [[(row["shortfall"], row["unit"]) for row in rows] for rows in drafts] == [[("120", "g")], [("240", "g")], [("60", "g")]]
    buy(client, done(tick(client, item)))
    assert on_hand(client, ONION) == {("g", "", ""): "120"}
    assert status(client, made) == "ready"
    record = cooked(client, made)
    assert on_hand(client, ONION) == {("g", "", ""): "0"}
    undone(client, record)
    assert on_hand(client, ONION) == {("g", "", ""): "120"}


def in_plan(client, made):
    """What a dinner takes with the household's own measurements, and what it still needs."""
    [row] = plan(client, [dish_of(made, selections=picked(made, 0, 0, measurement_context="general"))])["rows"]
    return row["unit"], row["allocated"], row["shortfall"]


def test_a_weight_that_the_household_measured_is_of_the_plain_food(client):
    made = written(client, "2 cups chopped onion")
    weighs(client, ONION, BEFORE, "160")
    count(client, ONION, "1000", "g")
    assert in_plan(client, made) == ("g", "320", "0")


def test_the_weight_of_a_cut_food_becomes_a_count_of_the_plain_one(client):
    made = written(client, "2 cups chopped onion")
    weighs(client, ONION, BEFORE, "160")
    count(client, ONION, "4", "unit")
    assert in_plan(client, made)[1] == "0"
    weighs(client, ONION, "", "80", unit="unit")
    assert in_plan(client, made) == ("unit", "4", "0")


@pytest.mark.parametrize("text", ["1 large onion", "1 onion, chopped"])
def test_a_measured_onion_is_found_by_weight(client, text):
    count(client, ONION, "150", "g")
    made = written(client, text)
    assert status(client, made) == "unsure"
    weighs(client, ONION, "", "150", unit="unit")
    assert in_plan(client, made) == ("g", "150", "0")


# A cut in front of a container is part of what one buys


OLIVES, DICED, MUSHROOM = "food:black-olives", "food:canned-diced-tomatoes", "food:mushroom"


@pytest.mark.parametrize("text, food, amount, unit, cut", [
    ("1 can sliced black olives", OLIVES, "1", "can", "sliced"),
    ("1 can (400 g) sliced black olives", OLIVES, "400", "g", "sliced"),
    ("2 (400 g) cans sliced black olives, drained", OLIVES, "800", "g", "sliced"),
    ("1 package sliced mushrooms", MUSHROOM, "1", "package", "sliced"),
    ("1 (200 g) package thinly sliced mushrooms", MUSHROOM, "200", "g", "thinly sliced")])
def test_a_container_of_cut_food_is_bought_as_that(client, text, food, amount, unit, cut):
    made = written(client, text)
    count(client, food, "5000", unit)
    assert status(client, made) == "unsure"
    count(client, food, "0", unit, operation="none", version=1)
    [item] = add(client, made)
    assert (item["food"]["id"], item["amount"], item["unit"], item["state"]) == (food, amount, unit, cut)
    count(client, food, "7", unit, operation="some", version=2)
    buy(client, done(tick(client, item)))
    assert on_hand(client, food) == {(unit, "", ""): "7", (unit, cut, ""): amount}
    assert status(client, made) == "ready"
    record = cooked(client, made)
    assert on_hand(client, food) == {(unit, "", ""): "7", (unit, cut, ""): "0"}
    undone(client, record)
    assert status(client, made) == "ready"


@pytest.mark.parametrize("text, food, unit", [
    ("1 can black olives, sliced", OLIVES, "can"),
    ("1 can (400 g) black olives, sliced", OLIVES, "g"),
    ("1 can drained and rinsed black beans", "food:black-beans", "can"),
    ("1 can (400 g) drained black beans", "food:black-beans", "g"),
    ("1 (8 oz) package cream cheese, cubed", "food:cream-cheese", "g"),
    ("400 g chopped mushrooms", MUSHROOM, "g")])
def test_what_is_done_at_home_to_a_container_goes(client, text, food, unit):
    made = written(client, text)
    [item] = add(client, made)
    assert (item["food"]["id"], item["unit"], item["state"]) == (food, unit, "")
    count(client, food, "5000", unit)
    assert status(client, made) == "ready"


@pytest.mark.parametrize("text, unit", [
    ("1 can diced tomatoes", "can"), ("1 can chopped tomatoes", "can"), ("1 can (14.5 oz) diced tomatoes, drained", "g"),
    ("2 cans (14 oz) diced tomatoes", "g"), ("1 (14.5 oz) can diced tomatoes", "g"), ("1 can canned diced tomatoes", "can")])
def test_a_name_that_has_the_cut_says_it_once(client, text, unit):
    made = written(client, text)
    [item] = add(client, made)
    assert (item["food"]["id"], item["food"]["name"], item["unit"], item["state"]) == (DICED, "Canned diced tomatoes", unit, "")
    shown = plan(client, [dish_of(made)])
    assert [(need["unit"], need["state"]) for need in shown["needs"]] == [(unit, "")]
    assert "diced Canned" not in json.dumps(shown)
    count(client, DICED, "3000", unit)
    assert status(client, made) == "ready"


@pytest.mark.parametrize("text, unit, state", [
    ("400 g canned diced tomatoes", "g", "chopped"), ("1 cup drained and chopped canned diced tomatoes", "ml", "")])
def test_a_name_that_has_a_cut_hides_no_other_state(client, text, unit, state):
    count(client, DICED, "5000", unit, state=state)
    assert told(client, text) == "unsure"


def test_a_label_says_a_cut_once():
    def label(food, state):
        return choice_label({"food": food, "state": state, "amount": {"value": "1", "unit": "cup"}})

    assert label("Canned diced tomatoes", "dice before measuring") == "Canned diced tomatoes"
    assert label("onion", BEFORE) == "chopped onion"


def test_a_unit_saved_for_the_food_is_of_its_cut_cans_too(client):
    done(client.post("/api/measurements/accounting", json={
        "operation_id": "ounces", "food": "black olives", "food_id": OLIVES, "state": "", "basis": "consumption", "unit": "oz"}))
    [need] = plan(client, [dish_of(written(client, "1 can (8 oz) sliced black olives"))])["needs"]
    assert (need["state"], need["accounting"]["unit"], need["accounting"]["needed"]) == ("sliced", "oz", ["8", "8"])


@pytest.mark.parametrize("state, basis", [("diced", None), ("chopped", None), ("diced", "usable"), ("dice before measuring", "usable")])
def test_a_can_with_a_typed_cut_is_ready_once_bought(client, state, basis):
    made = recipe(client, "Stew", {"title": "Stew", "ingredients": [
        line("1 can tomatoes", choice("Canned diced tomatoes", DICED, "1", "can", state=state, basis=basis or "consumption"))]})
    [item] = add(client, made)
    buy(client, done(tick(client, item)))
    assert status(client, made) == "ready"


@pytest.mark.parametrize("unit", ["g", "can"])
def test_a_cut_that_a_merge_puts_beside_its_name_still_counts(platform, unit):
    kitchen = Kitchen(platform)
    (gone, olives), client = kitchen.named("Ripe olives", "Sliced ripe olives"), kitchen.client
    count(client, gone, "400", unit, state="sliced")
    kitchen.merge(gone, olives)
    made = recipe(client, "Salad", {"title": "Salad", "ingredients": [
        line("1 can olives", choice("Sliced ripe olives", olives, "1", "can", state="slice before measuring", **(
            {"package": {"value": "400", "unit": "g"}} if unit == "g" else {})))]})
    assert status(client, made) == "ready"


def test_older_cans_of_a_name_that_has_the_cut_still_count(platform, client):
    made = written(client, "1 can diced tomatoes")
    add(client, made)
    with write_transaction(platform.app.state.engine) as c:
        c.exec_driver_sql("UPDATE shopping_items SET state='dice before measuring'")
    [older] = listed(client)["items"]
    assert (older["unit"], older["state"]) == ("can", "")
    saved_apart(platform, "1", DICED, unit="can", state="dice before measuring")
    assert status(client, made) == "ready"


@pytest.mark.parametrize("when", ["before", "after"])
@pytest.mark.parametrize("unit, stocked", [("g", "g"), ("unit", "unit"), ("cup", "ml")])
def test_a_usable_amount_is_not_of_the_plain_food(client, unit, stocked, when):
    state = f"drain {when} measuring"
    made = recipe(client, "Dip", {"title": "Dip", "ingredients": [
        line("2 drained carrots", choice("carrot", CARROT, "2", unit, basis="usable", state=state))]})
    count(client, CARROT, "1000", stocked)
    assert status(client, made) == "unsure"
    [item] = add(client, made)
    kept = state if (stocked, when) == ("ml", "before") else "drained"
    assert (item["unit"], item["state"]) == (stocked, kept)
    buy(client, done(tick(client, item)))
    assert on_hand(client, CARROT) == {(stocked, "", ""): "1000", (stocked, kept, ""): item["amount"]}
    assert status(client, made) == "ready"
    record = cooked(client, made)
    assert on_hand(client, CARROT) == {(stocked, "", ""): "1000", (stocked, kept, ""): "0"}
    undone(client, record)
    assert status(client, made) == "ready"


def test_one_volume_meets_a_usable_line_and_another(client):
    made = [recipe(client, name, {"title": name, "ingredients": [
        line("2 cups drained carrots", choice("carrot", CARROT, "2", "cup", state="drain before measuring", **basis))]})
        for name, basis in (("Dip", {"basis": "usable"}), ("Soup", {}))]
    assert {item["state"] for item in add(client, *made)} == {"drain before measuring"}
    count(client, CARROT, "1000", "ml", state="drain before measuring")
    assert [status(client, each) for each in made] == ["ready"] * 2


@pytest.mark.parametrize("other, told", [("1 egg, beaten", "13/12"), ("1 egg", None)])
def test_a_need_is_told_in_the_unit_that_was_saved_for_that_cut(client, other, told):
    done(client.post("/api/measurements/accounting", json={
        "operation_id": "dozens", "food": "egg", "food_id": EGG, "state": "beat after measuring", "basis": "consumption", "unit": "dozen"}))
    [found] = plan(client, [dish_of(written(client, text)) for text in ("12 eggs, beaten", other)])["needs"]
    assert (found["unit"], found["needed"], found["state"]) == ("unit", ["13", "13"], "")
    assert (found["accounting"] and found["accounting"]["needed"][0]) == told


@pytest.mark.parametrize("state", ["cooked", "frozen", "chopped", "cooked before measuring"])
def test_a_state_that_names_another_thing_stays_apart(client, state):
    count(client, CARROT, "5", "unit", state=state)
    assert (told(client, "2 carrots"), told(client, "2 carrots, chopped")) == ("unsure", "unsure")
    assert on_hand(client, CARROT) == {("unit", state, ""): "5"}


def test_packages_stay_apart(client):
    count(client, EGG, "1", "package", basis="500 g")
    count(client, EGG, "1", "package", basis="large")
    assert set(on_hand(client, EGG)) == {("package", "", "500 g"), ("package", "", "large")}


# Buying, cooking and undo


def test_chopped_plain_and_sliced_onions_are_bought_and_cooked_as_onions(client):
    recipes = [written(client, text) for text in ("1 onion, chopped", "1 onion", "1 onion, sliced")]
    items = add(client, *recipes)
    assert {(item["unit"], item["state"], item["basis"]) for item in items} == {PLAIN}
    ticked = [done(tick(client, item, key="tick " + item["id"])) for item in items]
    buy(client, *ticked)
    assert on_hand(client, ONION) == {PLAIN: "3"}
    assert [status(client, each) for each in recipes] == ["ready"] * 3
    record = cooked(client, recipes[0])
    assert on_hand(client, ONION) == {PLAIN: "2"}
    undone(client, record)
    assert on_hand(client, ONION) == {PLAIN: "3"}


def test_eggs_of_any_size_go_from_one_dozen(client):
    count(client, EGG, "12", "unit")
    two, three = written(client, "2 large eggs"), written(client, "3 large eggs, beaten")
    record = cooked(client, two)
    assert on_hand(client, EGG) == {PLAIN: "10"}
    undone(client, record)
    assert on_hand(client, EGG) == {PLAIN: "12"}
    assert add(client, two, three) == []


# What was saved before


def test_a_balance_saved_with_a_cut_is_part_of_the_plain_food(platform, client):
    saved_apart(platform, "3", ONION, unit="unit", state=AFTER)
    assert on_hand(client, ONION) == {PLAIN: "3"}
    assert told(client, "3 onions") == "ready"
    count(client, ONION, "5", "unit", version=1)
    assert on_hand(client, ONION) == {PLAIN: "5"}


def test_what_was_bought_beside_the_plain_food_adds_up(platform, client):
    count(client, ONION, "1", "unit")
    saved_apart(platform, "3", ONION, unit="unit", state=AFTER)
    saved_apart(platform, "2", ONION, unit="unit", basis="medium")
    assert on_hand(client, ONION) == {PLAIN: "6"}
    assert told(client, "6 onions") == "ready"
    cooked(client, written(client, "5 onions, chopped"))
    assert on_hand(client, ONION) == {PLAIN: "1"}


def test_a_count_of_two_older_amounts_fills_the_bar(platform, client):
    count(client, ONION, "1", "unit")
    saved_apart(platform, "3", ONION, unit="unit", state=AFTER)
    done(change(client, amount="4", version=2, food=ONION, unit="unit"))
    [food] = [each for each in done(client.get("/api/stock", params={"view": "all"}))["foods"] if each["id"] == ONION]
    assert [(row["value"], row["level"]) for row in food["balances"]] == [("4", 1)]


def test_a_size_that_someone_saved_wins_over_a_learned_one(monkeypatch):
    class Sizes:
        def known(self):
            return {subject_key("purchase", ONION, "g", state, ""): {"value": size, "reason": "", "origin": origin}
                    for state, size, origin in ((AFTER, "400", "explicit_household"), ("", "500", "learned"))}

        def saved_version(self, subject):
            return 1

    monkeypatch.setattr(preferences, "read", lambda *_: Sizes())
    assert preferences.purchase_sizes(None, {})[ONION, "g", "", ""]["size"] == "400"


def test_a_change_of_an_older_balance_can_be_undone(platform, client):
    entry = saved_apart(platform, "3", ONION, unit="unit", state=AFTER, basis="large")
    [shown] = history(client, ONION)
    assert (shown["state"], shown["basis"]) == ("", "")
    done(undo(client, entry, 1, food=ONION))
    assert on_hand(client, ONION).get(PLAIN, "0") == "0"


def test_an_older_line_of_the_list_is_bought_as_the_plain_food(platform, client):
    [item] = type_in(client, {"name": "Onion", "food_id": ONION, "amount": "2", "unit": "unit"})
    with write_transaction(platform.app.state.engine) as connection:
        connection.exec_driver_sql("UPDATE shopping_items SET state=?, basis='medium'", (AFTER,))
    [item] = listed(client)["items"]
    assert (item["state"], item["basis"]) == ("", "")
    [again] = add(client, written(client, "3 onions, sliced"), key="again")
    assert (again["state"], again["basis"]) == ("", "")
    purchase = buy(client, done(tick(client, item)))
    assert on_hand(client, ONION) == {PLAIN: "2"}
    done(undo_purchase(client, purchase))
    assert on_hand(client, ONION) == {PLAIN: "0"}
    assert [row["state"] for row in stored(platform)][:1] == [AFTER]


def test_older_reviews_take_from_the_plain_food(platform):
    """A cook reviewed before this release names its balance with the state that the reader wrote."""
    kitchen = Kitchen(platform)
    client = kitchen.client
    count(client, ONION, "4", "unit")
    made = written(client, "1 onion, chopped")
    session = cook_session(client, [dish_of(made, id="dish")])
    alone, meal = kitchen.review(made, kitchen.confirmed(made)), review(client, session)
    with platform.app.state.engine.begin() as db:
        for table, column, new, old in (("cook_reviews", "snapshot", '"unit","",""', f'"unit","{AFTER}",""'),
                                        ("meal_cook_reviews", "review", '"state":""', f'"state":"{AFTER}"')):
            db.exec_driver_sql(f"UPDATE {table} SET {column}=replace({column}, ?, ?)", (new, old))
            assert AFTER in db.exec_driver_sql(f"SELECT {column} FROM {table}").scalar_one()
    # A dinner asks for another look when what it takes reads differently.
    refused(complete(client, session, meal), 409, "stock_changed")
    recorded(client, session, review(client, session, "again"), operation="recorded again")
    assert on_hand(client, ONION) == {PLAIN: "3"}
    kitchen.send("/cook-records", {"review_id": alone["id"]})
    assert on_hand(client, ONION) == {PLAIN: "2"}


def test_the_plain_package_size_wins_over_an_older_one(platform):
    kitchen = Kitchen(platform)
    for state, size in (("", "500"), ("sliced before measuring", "300")):
        kitchen.default(ONION, size, "ml", state=state)
    with platform.app.state.engine.begin() as db:
        # Both were saved for grams, under what the reader wrote.
        db.exec_driver_sql("UPDATE purchase_defaults SET unit='g'")
    with platform.app.state.engine.connect() as db:
        household = db.exec_driver_sql("SELECT household_id FROM users").scalar_one()
        found = {key[1:]: row["size"] for key, row in groceries.defaults(db, household).items()}
    assert found == {("g", "", ""): "500"}


def test_a_size_saved_for_a_cut_food_is_of_the_plain_one(client):
    def save(state, size, version):
        return done(client.post("/api/groceries/purchase-defaults", json={
            "operation_id": size, "food_id": ONION, "unit": "g", "state": state, "basis": "", "size": size, "version": version}))
    assert (save(AFTER, "400", 0)["state"], save("", "500", 1)["version"]) == ("", 2)


def test_a_merge_adds_up_what_was_cut(platform):
    kitchen = Kitchen(platform)
    source, survivor = kitchen.pair()
    kitchen.stock(source, "2", "unit")
    saved_apart(platform, "3", source, unit="unit", state=AFTER)
    kitchen.stock(survivor, "4", "unit")
    kitchen.merge(source, survivor)
    assert on_hand(kitchen.client, survivor) == {PLAIN: "9"}
    assert not any(row["stale"] for row in kitchen.rows_of(survivor))


def test_an_undone_merge_gives_back_the_bars_of_what_was_cut(platform):
    kitchen = Kitchen(platform)
    (gone, kept), client = kitchen.pair(), kitchen.client
    count(client, gone, "2", "unit")
    saved_apart(platform, "3", gone, unit="unit", state=AFTER, action="add")
    count(client, kept, "10", "unit")
    done(change(client, "remove", "6", version=1, key="use", food=kept, unit="unit"))

    def bars():
        foods = done(client.get("/api/stock", params={"view": "all"}))["foods"]
        return {food["id"]: [(row["value"], row["level"]) for row in food["balances"]] for food in foods if food["id"] in (gone, kept)}

    before = bars()
    assert before == {gone: [("5", 1)], kept: [("4", 0.4)]}
    path = f"/api/foods/merges/{kitchen.merge(gone, kept)['id']}/undo"
    preview = done(client.post(path + "/preview", json={}))
    done(client.post(path, json={"preview_digest": preview["preview_digest"], "operation_id": "back"}))
    assert bars() == before
