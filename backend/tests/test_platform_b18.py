"""What a cup of a common food typically weighs, and what a household measured for every recipe (B18)."""
from fractions import Fraction as F
import json
from uuid import uuid4

import pytest

from platform_app import typical_weights
from platform_app.catalog_seed import FOODS
from tests.platform_fixtures import cook_session, dish_of, platform, recipe
from tests.test_platform_b10b import undone
from tests.test_platform_e04c import count as recount, track
from tests.test_platform_e09a import complete, lines, recorded, refused, review
from tests.test_platform_h07 import change, done, listed, tick
from tests.test_platform_h08 import add
from tests.test_platform_h09 import buy, history, on_hand, receive
from tests.test_platform_p13b2 import Kitchen
from tests.test_platform_stocked_food import cooked, status, told, written

AP, FLOUR, WHEAT, BUTTER, SUGAR, RICE, ONION, BROWN, WALNUTS, MACARONI, SPINACH, CHEDDAR, CHICKPEAS = ("food:" + name for name in (
    "all-purpose-flour", "flour", "whole-wheat-flour", "butter", "sugar", "long-grain-rice", "onion", "brown-sugar", "walnuts",
    "macaroni", "spinach", "cheddar", "chickpeas"))
GRAMS = ("g", "", "")
STARTERS = {"food:" + slug: (name, form) for slug, name, form, *_ in FOODS}
EVIDENCE = "/api/measurements/evidence"


@pytest.fixture
def client(platform):
    return platform.register()


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


def count(client, food, amount, unit="g", **changes):
    if food in (SUGAR, BROWN) and not changes:
        track(client, food, "quantity")
    return recount(client, food, amount, unit, **changes)


def takes(client, made, **changes):
    """What Done would take for each food: its name, the rounded amount, the unit and whether that is an estimate."""
    key = str(uuid4())
    shown = lines(review(client, cook_session(client, [dish_of(made, id="dish", **changes)], operation=key), operation="review " + key))
    return [(each["food"], round(float(F(each["taken"])), 1), each["unit"], each["estimated"]) for each in shown if each["food_id"]]


def taken(client, text, convention="us_customary"):
    made = recipe(client, str(uuid4()), {"title": text, "convention": convention, "ingredients": [{"text": text}]})
    [(_, amount, unit, estimated)] = takes(client, made)
    return amount, unit, estimated


def weighs(client, food, grams, key="weigh", unit="cup", **fields):
    """Save what one cup of this food weighs. Without a context it counts in every recipe."""
    return client.post(EVIDENCE, json={
        "operation_id": key, "food": STARTERS[food][0], "food_id": food, "form": STARTERS[food][1],
        "convention": "us_customary", "source": "Kitchen scale", "certainty": "exact", "provenance": "measured",
        "from_amount": {"value": "1", "unit": unit}, "to_amount": {"value": grams, "unit": "g"}, **fields})


# Which weight counts

def test_two_cups_of_flour_take_250_grams(client):
    count(client, AP, "2000")
    made = written(client, "2 cups all-purpose flour")
    assert status(client, made) == "ready"
    record = cooked(client, made)
    assert on_hand(client, AP) == {GRAMS: "1750"}
    undone(client, record)
    assert on_hand(client, AP) == {GRAMS: "2000"}
    [held] = [balance for food in done(client.get("/api/stock", params={"view": "all"}))["foods"] if food["id"] == AP for balance in food["balances"]]
    assert not held["estimated"]


@pytest.mark.parametrize(("food", "text", "grams"), [
    (AP, "1 cup all-purpose flour", 125), (AP, "2 cups flour", 250),
    (BUTTER, "1/2 cup butter", 113.5), (BUTTER, "1/2 cup butter, melted", 113.5), (BUTTER, "1/2 cup butter, softened", 113.5),
    (BUTTER, "2 tbsp butter", 28.4), (BUTTER, "1 cup butter, plus more for the pan", 227),
    (SUGAR, "1 cup sugar", 200), (RICE, "1 cup long-grain rice", 185),
    (BROWN, "1 cup packed brown sugar", 220), (BROWN, "1 cup brown sugar, packed", 220),
    (ONION, "1 cup chopped onion", 160), (ONION, "1 cup sliced onion", 115),
    (WALNUTS, "1 cup walnuts, chopped", 100), (WALNUTS, "1 cup chopped walnuts", 117)])
def test_a_line_takes_the_typical_weight(client, food, text, grams):
    count(client, food, "2000")
    assert taken(client, text) == (grams, "g", True)
    assert told(client, text) == "ready"


@pytest.mark.parametrize(("convention", "grams"), [("us_customary", 125), ("metric", 132.1), ("uk", 150.1)])
def test_a_cup_is_that_of_the_recipe(client, convention, grams):
    count(client, AP, "2000")
    assert taken(client, "1 cup all-purpose flour", convention)[0] == grams


@pytest.mark.parametrize(("food", "text"), [
    (RICE, "1 cup long-grain rice, cooked"), (RICE, "1 cup long-grain rice, rinsed"), (MACARONI, "1 cup macaroni, cooked"),
    (SPINACH, "1 cup spinach, cooked and squeezed dry"), (SPINACH, "1 cup packed spinach"), (AP, "1 cup all-purpose flour, sifted"),
    (BROWN, "1 cup brown sugar"), (ONION, "1 cup onion"), (ONION, "1 cup onion, chopped"), (CHEDDAR, "1 cup shredded cheddar"),
    (CHICKPEAS, "1 cup chickpeas"), (ONION, "1 onion"), (BUTTER, "1 stick butter")])
def test_a_line_in_doubt_has_no_typical_weight(client, food, text):
    count(client, food, "2000")
    assert told(client, text) == "unsure"
    assert taken(client, text)[0] == 0


@pytest.mark.parametrize("remark", ["plus more for dusting", "for serving", "divided", "or to taste", "plus more as needed"])
def test_a_remark_on_how_much_more_keeps_the_weight(client, remark):
    count(client, AP, "2000")
    assert taken(client, f"1 cup all-purpose flour, {remark}")[0] == 125


def test_the_first_weight_that_is_known_counts(client):
    count(client, AP, "2000")
    assert taken(client, "1 cup flour (120 g)") == (120, "g", False)
    done(weighs(client, FLOUR, "130"))
    text = "1 cup flour"
    assert taken(client, text) == (130, "g", False)
    done(weighs(client, AP, "140", key="ap"))
    assert taken(client, text) == (140, "g", False)


def test_measurements_that_disagree_stay_unsure(client):
    count(client, AP, "2000")
    done(weighs(client, AP, "130", key="one"))
    done(weighs(client, AP, "140", key="two"))
    assert told(client, "1 cup all-purpose flour") == "unsure"


def test_grams_are_taken_from_a_volume(client):
    count(client, AP, "1000", "ml")
    assert told(client, "250 g all-purpose flour") == "ready"
    assert taken(client, "250 g all-purpose flour") == (473.2, "ml", True)


def test_only_starter_foods_have_a_typical_weight(kitchen):
    own = kitchen.food("Spelt flour")
    kitchen.stock(own, "2000")
    assert told(kitchen.client, "1 cup spelt flour") == "unsure"


def test_merged_foods_agree_on_a_weight_or_have_none():
    alone = typical_weights.TypicalWeights({})
    assert alone.of(AP)[""].grams == "125"
    assert typical_weights.TypicalWeights({WHEAT: AP}).of(AP) is None
    assert typical_weights.TypicalWeights({FLOUR: AP}).of(AP) == (alone.of(AP) if alone.of(FLOUR) == alone.of(AP) else None)
    assert typical_weights.TypicalWeights({"own": AP}).of(AP) == alone.of(AP)
    assert typical_weights.TypicalWeights({AP: "own"}).of("own") == alone.of(AP)


def test_149_rows_convert():
    table = json.loads(typical_weights.TABLE.read_text(encoding="utf-8"))["weights"]
    stated = [each for weights in typical_weights.rows().values() for name, each in weights.items()
              if not name.endswith(" after measuring") and name not in ("packed", "firmly packed", "melted", "softened")]
    assert (len(table), len(stated)) == (173, 149)


# Enough or not

@pytest.mark.parametrize(("held", "says"), [("313", "ready"), ("312", "unsure"), ("250", "unsure"), ("200", "unsure"), ("199", "missing"), ("0", "missing")])
def test_stock_near_a_typical_weight_is_not_sure(client, held, says):
    count(client, AP, held)
    assert told(client, "2 cups all-purpose flour") == says


@pytest.mark.parametrize(("texts", "held", "says"), [
    (("2 cups all-purpose flour", "2 cups all-purpose flour"), "625", "ready"), (("2 cups all-purpose flour", "2 cups all-purpose flour"), "624", "unsure"),
    (("300 g all-purpose flour", "2 cups all-purpose flour"), "1225/2", "ready"), (("2 cups all-purpose flour", "300 g all-purpose flour"), "612", "unsure")])
def test_lines_that_share_stock_count_together(client, texts, held, says):
    count(client, AP, held)
    assert status(client, written(client, *texts)) == says


# What the household measured

def test_a_measurement_without_a_context_counts_everywhere(client):
    count(client, AP, "2000")
    saved = done(weighs(client, AP, "130"))
    assert saved["context"] == ""
    assert taken(client, "2 cups all-purpose flour") == (260, "g", False)
    assert taken(client, "1 cup all-purpose flour", "metric") == (137.4, "g", False)


def test_a_spoon_weighs_a_cup(client):
    count(client, AP, "2000")
    done(weighs(client, AP, "8", unit="tbsp"))
    assert taken(client, "1 cup all-purpose flour") == (128, "g", False)


def test_a_context_limits_a_measurement_until_it_is_corrected(client):
    count(client, AP, "2000")
    held = done(weighs(client, AP, "130", context="level"))
    assert taken(client, "1 cup all-purpose flour") == (125, "g", True)
    body = {**{name: held[name] for name in ("food", "food_id", "form", "convention", "source", "certainty", "provenance", "from_amount", "to_amount")}}
    done(client.post(EVIDENCE, json={**body, "operation_id": "everywhere", "supersedes": held["id"]}))
    assert taken(client, "1 cup all-purpose flour, for dusting") == (130, "g", False)
    refused(client.post(EVIDENCE, json={**body, "operation_id": "again", "supersedes": held["id"]}), 409, "evidence_changed")


def test_the_context_a_plan_names_comes_first(client):
    count(client, AP, "2000")
    done(weighs(client, AP, "130", key="all"))
    done(weighs(client, AP, "140", key="level", context="level"))
    made = written(client, "1 cup all-purpose flour")
    need = made["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    pick = {need["id"]: {"choice_id": need["choices"][0]["id"], "measurement_context": "level"}}
    assert takes(client, made, selections=pick)[0][1] == 140
    assert takes(client, written(client, "1 cup all-purpose flour, divided"))[0][1] == 130


def test_a_context_is_at_most_300_characters(client):
    assert weighs(client, AP, "130", context="x" * 301).status_code == 422
    assert done(weighs(client, AP, "130", context="  "))["context"] == ""


# Cooking

def test_a_cook_says_about_until_a_count(client):
    count(client, AP, "2000")
    cooked(client, written(client, "2 cups all-purpose flour"))

    def held():
        [food] = [each for each in done(client.get("/api/stock", params={"view": "all"}))["foods"] if each["id"] == AP]
        return food["balances"][0]
    assert (held()["value"], held()["estimated"]) == ("1750", True)
    count(client, AP, "1700", version=held()["version"], operation="recount")
    assert (held()["value"], held()["estimated"]) == ("1700", False)


def test_a_declined_estimate_takes_nothing(client):
    count(client, AP, "2000")
    session = cook_session(client, [dish_of(written(client, "2 cups all-purpose flour"), id="dish")])
    shown = review(client, session)
    [line] = lines(shown)
    recorded(client, session, shown, edits=[{"scope_id": "dish", "line_id": line["line_id"], "accept_estimate": False}])
    assert on_hand(client, AP) == {GRAMS: "2000"}


# The shopping list

def wants(client, *made):
    """What an add puts on the list: name, amount, unit, whether to check first and whether the amount is an estimate."""
    return [(item["name"], item["amount"], item["unit"], item["uncertain"], item.get("estimated", False)) for item in add(client, *made, key=str(uuid4()))]


@pytest.mark.parametrize(("held", "wanted"), [
    ("100", [("150", "g", False, True)]), ("230", [("20", "g", True, True)]), ("250", [(None, "g", True, False)]),
    ("312", [(None, "g", True, False)]), ("313", [])])
def test_the_list_asks_for_what_is_missing(client, held, wanted):
    count(client, AP, held)
    assert [each[1:] for each in wants(client, written(client, "2 cups all-purpose flour"))] == wanted


def test_cups_and_grams_share_one_line(client):
    count(client, AP, "100")
    add(client, written(client, "2 cups all-purpose flour"), written(client, "300 g all-purpose flour"))
    assert sum(F(item["amount"]) for item in listed(client)["items"]) == 450
    assert {item["unit"] for item in listed(client)["items"]} == {"g"}


def test_without_any_at_home_the_unit_stays(client):
    [(_, amount, unit, _, estimated)] = wants(client, written(client, "2 cups all-purpose flour"))
    assert (unit == "g", estimated) == (False, False)
    [(_, amount, unit, _, estimated)] = wants(client, written(client, "2 cups chopped onion"))
    assert (amount, unit, estimated) == ("320", "g", True)


def test_what_nobody_changed_goes_in_stock_as_an_estimate(client):
    count(client, AP, "100")
    [item] = add(client, written(client, "2 cups all-purpose flour"))
    ticked = done(tick(client, item))
    buy(client, ticked.get("item", ticked))
    [held] = [row for food in done(client.get("/api/stock", params={"view": "all"}))["foods"] if food["id"] == AP for row in food["balances"]]
    assert (held["value"], held["estimated"]) == ("250", True)
