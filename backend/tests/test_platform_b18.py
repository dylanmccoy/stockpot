"""What a cup of a common food typically weighs, and what a household measured for every recipe (B18)."""
from fractions import Fraction as F
import json
import re
import sqlite3
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

from hypothesis import given, strategies as st
import pytest

from platform_app import shortages, stock_check, typical_weights
from platform_app.catalog_seed import FOODS
from platform_app.measurement_evidence import EvidenceByFood
from platform_app.plan_lines import resolve_plan
from tests.platform_fixtures import cook_session, dish_of, installation, platform, recipe, restore_backup
from tests.test_platform_b10b import undone
from tests.test_platform_e03b1 import purge
from tests.test_platform_e04b import batches, preview, use
from tests.test_platform_e04c import count as recount, track
from tests.test_platform_e05a import archive
from tests.test_platform_e05b import plan
from tests.test_platform_e09a import RECORDS, complete, lines, recorded, refused, review
from tests.test_platform_h06 import plan as on_calendar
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


def weighs(client, food, grams, key="weigh", unit="cup", name=None, **fields):
    """Save what one cup of this food weighs. Without a context it counts in every recipe."""
    return client.post(EVIDENCE, json={
        "operation_id": key, "food": name or STARTERS[food][0], "food_id": food, "form": STARTERS[food][1],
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


def test_an_undone_or_split_merge_gives_each_food_its_own_weight(kitchen):
    for food in (AP, WHEAT):
        kitchen.stock(food, "2000")
    first = kitchen.merge(WHEAT, AP)
    assert told(kitchen.client, "1 cup all-purpose flour") == "unsure"
    kitchen.part(first)
    assert taken(kitchen.client, "1 cup all-purpose flour") == (125, "g", True)
    second = kitchen.merge(WHEAT, AP)
    kitchen.use_up(AP)
    kitchen.split(second, kitchen.shares(second, "1960", "2000"))
    assert [taken(kitchen.client, f"1 cup {name}")[0] for name in ("all-purpose flour", "whole wheat flour")] == [125, 120]


def test_no_typical_weight_scales_a_linked_recipe(client):
    """Its flour is counted in grams, but nobody knows how much of a batch a cup of it is."""
    mix = recipe(client, "mix", {"title": "Mix", "ingredients": [{"text": "2 cups all-purpose flour"}],
                                 "outputs": [{"label": "Mix", "yield": {"amount": "500", "unit": "g"}, "food_id": AP}]})
    cake = recipe(client, "cake", {"title": "Cake", "components": [use(mix, "2", "cup")]})
    [(_, _, scale, inputs)] = batches(preview(client, cake), mix).values()
    assert (scale, inputs) == (None, {})


def test_149_rows_convert():
    table = json.loads(typical_weights.TABLE.read_text(encoding="utf-8"))["weights"]
    stated = [each for weights in typical_weights.rows().values() for name, each in weights.items()
              if not name.endswith(" after measuring") and name not in ("packed", "firmly packed", "melted", "softened")]
    assert (len(table), len(stated)) == (173, 149)


# Enough or not

@pytest.mark.parametrize(("held", "says"), [("313", "ready"), ("312", "unsure"), ("250", "unsure"), ("200", "unsure"), ("199", "missing"), ("0", "missing")])
def test_stock_near_a_typical_weight_is_not_sure(client, held, says):
    count(client, AP, held)
    made = written(client, "2 cups all-purpose flour")
    [idea] = done(client.get("/api/dinner-ideas", params={"time_zone": "UTC", "planned_on": "2026-12-28"}))["ideas"]
    assert (idea["recipe"]["status"], idea["kind"] == "everything_here") == (says, says == "ready")
    on_calendar(client, recipe_id=made["id"], planned_on="2026-12-28", slot="dinner")
    [listing] = done(client.get("/api/recipe-summaries"))["recipes"]
    [dinner] = done(client.get("/api/shopping-offers", params={"time_zone": "UTC", "today": "2026-12-28"}))["week"]
    assert [status(client, made), listing["status"], dinner["status"]] == [says] * 3


@pytest.mark.parametrize(("texts", "held", "says"), [
    (("2 cups all-purpose flour", "2 cups all-purpose flour"), "625", "ready"), (("2 cups all-purpose flour", "2 cups all-purpose flour"), "624", "unsure"),
    (("300 g all-purpose flour", "2 cups all-purpose flour"), "1225/2", "ready"), (("2 cups all-purpose flour", "300 g all-purpose flour"), "612", "unsure")])
def test_lines_that_share_stock_count_together(client, texts, held, says):
    count(client, AP, held)
    assert status(client, written(client, *texts)) == says


@pytest.mark.parametrize(("held", "wanted"), [
    ("300", (None, "g", True, False)), ("260", (None, "g", True, False)), ("230", ("20", "g", True, True)), ("150", ("100", "g", False, True))])
def test_flour_near_the_estimate_is_the_flour_at_home(client, held, wanted):
    """Not the plain flour that the line names, of which there is none."""
    count(client, AP, held)
    made = written(client, "2 cups flour")
    assert wants(client, made) == [("All-purpose flour", *wanted)]
    assert takes(client, made) == [("All-purpose flour", min(float(held), 250), "g", True)]


@pytest.mark.parametrize("volume", ["0", "10"])
def test_grams_that_are_enough_need_no_estimate(client, volume):
    count(client, AP, "300")
    recount(client, AP, volume, "ml", operation="ml")
    made = written(client, "300 g all-purpose flour")
    assert (status(client, made), takes(client, made), add(client, made)) == ("ready", [("All-purpose flour", 300, "g", False)], [])


def test_an_empty_volume_makes_no_estimate(client):
    count(client, AP, "0", "ml")
    assert wants(client, written(client, "300 g all-purpose flour")) == [("All-purpose flour", "300", "g", False, False)]


def test_volume_and_grams_add_up(client):
    count(client, AP, "200")
    recount(client, AP, "1000", "ml", operation="ml")
    assert told(client, "300 g all-purpose flour") == "ready"


def shared(amounts, held):
    """What the stock check says of lines with these amounts of flour, of which this many grams are at home."""
    document = {"ingredients": [{"id": f"line {n}", "text": "", "interpretation": {"requirements": [{"id": f"need {n}", "choices": [{
        "id": f"choice {n}", "food": "All-purpose flour", "food_id": AP, "amount": {"kind": "measured", "value": str(value), "unit": unit}}]}]}}
        for n, (value, unit) in enumerate(amounts)]}
    stocked = stock_check.Stocked(
        foods={AP: {"id": AP, "name": "All-purpose flour", "form": ""}}, relations={}, favourites={}, purchase_sizes={},
        balances={AP: [{"food_id": AP, "unit": "g", "state": "", "basis": "", "value": str(held), "estimated": 0, "stale": 0, "version": 1}]},
        tracking=cast(Any, SimpleNamespace(redirects={}, choose=lambda food: {"value": "quantity"})), evidence=EvidenceByFood({}, {}, typical_weights.TypicalWeights({})))
    return stock_check.allocate_parts(stocked, [stock_check.Part(document, resolve_plan(document))])[1]["rows"]


CUPS = st.lists(st.integers(1, 12), min_size=1, max_size=3)  # Quarters of a cup.


@given(CUPS, st.lists(st.integers(1, 600), max_size=2), st.integers(0, 2500), st.integers(-3, 3), st.booleans())
def test_ready_and_missing_keep_their_margins(cups, grams, held, off, near):
    """However many lines share one balance, whatever their order, and also within grams of a margin."""
    estimate, exact = sum(F(125 * each, 4) for each in cups), sum(grams)
    ready, least = exact + estimate * F(5, 4), exact + estimate * F(4, 5)
    stock = max(F(0), (ready if held % 2 else least) + F(off, 2)) if near else F(held)
    lines = [(F(each, 4), "cup") for each in cups] + [(F(each), "g") for each in grams]
    rows = shared(lines[held % len(lines):] + lines[:held % len(lines)], stock)
    said = "ready" if all(shortages.sort(row) == shortages.HAD for row in rows) else (
        "missing" if any(shortages.sort(row) == shortages.MISSING for row in rows) else "unsure")
    assert said == ("ready" if stock >= ready else "missing" if stock < least else "unsure")
    assert sum(F(row["allocated"]) for row in rows) == min(stock, exact + estimate)


@given(st.lists(st.tuples(st.integers(1, 12), st.booleans()), min_size=1, max_size=4), st.integers(0, 1500))
def test_a_shortage_is_an_estimate_where_the_weight_of_a_cup_changes_it(needs, held):
    """The stock that is left for a line is exact as long as cups of 80% of the weight before it leave the same."""
    rows = {row["requirement_id"]: row for row in shared([(F(size, 4), "cup") if cups else (F(size * 50), "g") for size, cups in needs], held)}
    left = [F(held), F(held)]
    for n, (size, cups) in enumerate(needs):
        asked = [F(125 * size, 4), F(25 * size)] if cups else [F(size * 50)] * 2
        short = [each - min(each, some) for each, some in zip(asked, left)]
        before, left = left, [some - min(each, some) for each, some in zip(asked, left)]
        assert F(rows[f"need {n}"]["shortfall"]) == short[0]
        assert rows[f"need {n}"].get("shortfall_estimated", False) == bool(short[0] and (cups or before[0] != before[1]))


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


@pytest.mark.parametrize(("food", "own", "text"), [
    (BUTTER, "250", "1 cup butter, melted"), (BUTTER, "250", "1 cup butter, softened"), (BUTTER, "250", "1 cup melted butter"),
    (BROWN, "190", "1 cup packed brown sugar"), (BROWN, "190", "1 cup brown sugar, packed"), (WALNUTS, "110", "1 cup walnuts, chopped"),
    (AP, "130", "1 cup all-purpose flour, plus more for dusting"), (AP, "130", "1 cup flour, divided")])
def test_a_household_weight_goes_before_the_table_in_every_wording(client, food, own, text):
    count(client, food, "2000")
    done(weighs(client, food, own))
    assert taken(client, text) == (int(own), "g", False)


def test_what_was_weighed_packed_counts_first_for_packed(client):
    count(client, BROWN, "2000")
    done(weighs(client, BROWN, "150", key="loose"))
    done(weighs(client, BROWN, "230", key="packed", state="packed"))
    assert [taken(client, text)[0] for text in ("1 cup packed brown sugar", "1 cup brown sugar, packed", "1 cup brown sugar")] == [230, 230, 150]


@pytest.mark.parametrize(("food", "text"), [
    (RICE, "1 cup long-grain rice, cooked"), (SPINACH, "1 cup spinach, cooked and squeezed dry"), (AP, "1 cup all-purpose flour, sifted"),
    (ONION, "1 cup chopped onion, cooked")])
def test_a_household_weight_is_not_for_words_that_nobody_read(client, food, text):
    """A cup that was weighed raw says nothing of a cooked one, on no page."""
    count(client, food, "2000")
    done(weighs(client, food, "190"))
    assert (told(client, text), taken(client, text)[0]) == ("unsure", 0)
    made = written(client, text)
    shown = done(client.post(f"/api/recipes/{made['id']}/measurements", json={"mode": "weight_first"}))["lines"]
    without_ids = re.sub(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", "", str(shown))  # An ID can have these digits too.
    assert "190" not in without_ids and "236" in without_ids


def test_a_typed_name_is_of_the_food_that_has_it(client):
    count(client, AP, "2000")
    count(client, ONION, "2000", operation="onion")
    done(weighs(client, AP, "150", name="all-purpose  Flour", food_id=None))
    done(weighs(client, ONION, "140", key="onion weighs", name="onion", food_id=None, form=""))
    done(weighs(client, AP, "99", key="unknown", name="Moon flour", food_id=None))
    assert taken(client, "1 cup all-purpose flour") == (150, "g", False)
    assert taken(client, "1 cup onion") == (140, "g", False)
    done(weighs(client, AP, "160", key="limited", name="Butter", food_id=None, context="level"))
    count(client, BUTTER, "2000", operation="butter")
    assert taken(client, "1 cup butter") == (227, "g", True)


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


def test_a_lost_reply_leaves_one_correction(platform, client):
    first = done(weighs(client, AP, "130", context="level"))
    again = [done(weighs(client, AP, "130", key="everywhere", supersedes=first["id"])) for _ in range(2)]
    assert again[0] == again[1]
    assert [(each["id"], each["context"]) for each in done(client.get(EVIDENCE))["evidence"]] == [(again[0]["id"], "")]
    with sqlite3.connect(platform.path) as db:
        kept = [json.loads(value) for value, in db.execute("SELECT payload FROM measurement_evidence")]
    assert {each["context"] for each in kept} == {"level", ""}, "The replaced one can still be read"
    assert [each["action"] for each in seen(platform, "measurement.evidence")] == ["measurement.evidence"] * 2


def test_a_recorded_cook_keeps_its_amounts(client):
    count(client, AP, "2000")
    record = cooked(client, written(client, "2 cups all-purpose flour"))
    before = done(client.get(f"{RECORDS}/{record['id']}"))
    first = done(weighs(client, AP, "130"))
    done(weighs(client, AP, "140", key="corrected", supersedes=first["id"]))
    assert done(client.get(f"{RECORDS}/{record['id']}")) == before
    assert held(client) == ("1750", True)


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


@pytest.mark.parametrize(("held", "wanted"), [("240", "310"), ("320", "230"), ("400", "150"), ("500", "50"), ("613", None)])
@pytest.mark.parametrize("apart", [True, False])
def test_what_an_estimate_leaves_is_an_estimate(client, held, wanted, apart):
    """The 300 g are exact, but nobody knows how much flour the cups leave for them."""
    texts = ["2 cups all-purpose flour", "300 g all-purpose flour"]
    count(client, AP, held)
    made = [written(client, text) for text in texts] if apart else [written(client, *texts)]
    items = [item for item in add(client, *made) if item["amount"]]
    assert (str(sum(F(item["amount"]) for item in items)) if items else None) == wanted
    assert all(item["estimated"] for item in items)
    [need] = plan(client, [dish_of(each) for each in made])["needs"]
    exact = need["contributions"][1]
    assert exact.get("shortfall_estimated", False) == need.get("shortfall_estimated", False) == bool(wanted) and "amount_estimated" not in exact


AS_GRAMS = {"2 cups flour": "250 g flour", "1 cup flour": "125 g flour", "1/2 cup flour": "62.5 g flour", "2 tbsp flour": "15.6 g flour"}


@pytest.mark.parametrize("texts", [("2 cups flour", "2 tbsp flour"), ("2 cups flour", "1 cup flour"), ("1 cup flour", "2 cups flour", "1/2 cup flour")])
@pytest.mark.parametrize("home", ["240", "260", "300", "400", "450"])
def test_cups_take_what_their_grams_would(client, texts, home):
    """A line near its margin is no miss, or the search would leave its flour on the shelf and ask for another food."""
    count(client, AP, home)
    for each in (texts, texts[::-1]):
        cups, grams = (takes(client, written(client, *lines_)) for lines_ in (each, [AS_GRAMS[text] for text in each]))
        assert [taken_[:2] for taken_ in cups] == [taken_[:2] for taken_ in grams]


def test_two_near_lines_ask_for_the_flour_at_home(client):
    count(client, AP, "260")
    assert {name for name, *_ in wants(client, written(client, "2 cups flour", "2 tbsp flour"))} == {"All-purpose flour"}


def test_a_food_that_is_surely_enough_goes_before_one_near_its_margin(client):
    count(client, AP, "260")
    count(client, WHEAT, "1000", operation="wheat")
    assert told(client, "2 cups all-purpose flour or whole wheat flour") == "ready"


@pytest.mark.parametrize(("home", "texts", "says"), [
    ("500", ("2 cups all-purpose flour", "250 g all-purpose flour"), None), ("550", ("2 cups all-purpose flour", "300 g all-purpose flour"), None),
    ("540", ("2 cups all-purpose flour", "300 g all-purpose flour"), None), ("900", ("2 cups all-purpose flour", "300 g all-purpose flour"), None),
    ("499", ("2 cups all-purpose flour", "300 g all-purpose flour"), "Tuesday"), ("250", ("2 cups all-purpose flour", "300 g all-purpose flour"), "Tuesday"),
    # What is short has the name of the food at home as long as some of it is left, and else that of the line.
    ("240", ("2 cups flour", "300 g flour"), "Tuesday"), ("500", ("2 cups flour", "250 g flour", "300 g flour"), "Wednesday"),
    ("500", ("2 cups flour", "2 cups flour", "300 g flour"), "Wednesday")])
def test_a_later_plan_is_not_judged_by_an_exact_rest(client, home, texts, says):
    """The cups of Monday can be 200 g, so 540 g may do for Tuesday, and 500 g may be too little."""
    count(client, AP, home)
    for day, text in enumerate(texts, 28):
        on_calendar(client, f"plan {day}", recipe_id=written(client, text)["id"], planned_on=f"2026-12-{day}", slot="dinner")
    found = done(client.get("/api/shopping-offers", params={"time_zone": "UTC", "today": "2026-12-28"}))["buy_soon"]
    assert [each["reason"].split()[-1] for each in found if each["status"] in ("short", "used_up")] == ([says] if says else [])
    assert not any(each["status"] == "used_up" for each in found)


@pytest.mark.parametrize(("home", "monday", "tuesday"), [
    ("350", "1 cup flour", ("250 g flour", "150 g flour")), ("450", "2 cups flour", ("250 g flour", "150 g flour")),
    ("400", "1 cup flour", ("300 g flour", "100 g flour")), ("350", "2 cups flour", ("150 g flour", "1/2 cup flour"))])
def test_a_plan_that_lacks_flour_either_way_says_so(client, home, monday, tuesday):
    """Which of its two lines goes without depends on how much the cups of Monday leave."""
    count(client, AP, home)
    for day, texts in (("28", [monday]), ("29", tuesday)):
        on_calendar(client, "plan " + day, recipe_id=written(client, *texts)["id"], planned_on="2026-12-" + day, slot="dinner")
    found = done(client.get("/api/shopping-offers", params={"time_zone": "UTC", "today": "2026-12-28"}))["buy_soon"]
    assert [(each["food"]["name"], each["reason"].split()[-1]) for each in found if each["status"] == "short"] == [("Wheat flour", "Tuesday")]


def test_a_kind_that_is_out_says_nothing_of_the_others(client):
    """Jasmine rice is rice too. With light cups on Monday the other rice is enough for Tuesday."""
    count(client, RICE, "640")
    for day, texts in (("28", ["2 cups long-grain rice"]), ("29", ["300 g rice", "100 g jasmine rice"])):
        on_calendar(client, "plan " + day, recipe_id=written(client, *texts)["id"], planned_on="2026-12-" + day, slot="dinner")
    found = done(client.get("/api/shopping-offers", params={"time_zone": "UTC", "today": "2026-12-28"}))["buy_soon"]
    assert [each["food"]["name"] for each in found] == ["Jasmine rice"]


@pytest.mark.parametrize(("held_", "bought", "about"), [("0", "300", False), ("100", "300", False), ("200", "300", False), ("240", "300", True), ("400", "150", True)])
def test_what_is_missing_either_way_is_exact(client, held_, bought, about):
    """With 200 g or less the cups take it all, also at the low end of what they weigh."""
    count(client, AP, held_)
    made = [written(client, "2 cups all-purpose flour"), written(client, "300 g all-purpose flour")]
    [grams] = [item for item in add(client, *made) if item["recipe"]["title"] == "300 g all-purpose flour"]
    assert (grams["amount"], grams.get("estimated", False)) == (bought, about)
    buy(client, done(tick(client, grams)))
    assert held(client) == (str(int(held_) + int(bought)), about)


@pytest.mark.parametrize(("grams", "volume", "text", "short"), [
    ("100", "200", "300 g all-purpose flour", 94.3), ("0", "200", "300 g all-purpose flour", 194.3), ("50", "400", "300 g all-purpose flour", 38.7),
    ("100", "200", "2 cups all-purpose flour", 83.9)])
def test_a_shortage_beside_a_volume_is_an_estimate(client, grams, volume, text, short):
    """The line and both balances are exact. How much of one the other is, is not."""
    count(client, AP, grams)
    recount(client, AP, volume, "ml", operation="ml")
    made = written(client, text)
    [item] = add(client, made)
    assert (round(float(F(item["amount"])), 1), item["estimated"]) == (short, True)
    [need] = plan(client, [dish_of(made)])["needs"]
    assert need["shortfall_estimated"] and need["allocated_estimated"]
    buy(client, done(tick(client, item)))
    [flour] = [each for each in done(client.get("/api/stock", params={"view": "all"}))["foods"] if each["id"] == AP]
    assert any(row["estimated"] for row in flour["balances"])


@pytest.mark.parametrize(("home", "text", "takes_", "about"), [
    ([("100", "g", ""), ("200", "ml", "")], "300 g all-purpose flour", 205.7, [False, True]),
    ([("200", "ml", "")], "300 g all-purpose flour", 200, [False]), ([("200", "ml", "")], "2 cups all-purpose flour", 200, [False]),
    ([("200", "g", "")], "4 cups all-purpose flour", 200, [False]), ([("1", "bag", "200 g")], "4 cups all-purpose flour", 200, [False]),
    ([("1", "bag", "200 g")], "300 g all-purpose flour", 200, [False])])
def test_what_a_balance_gives_is_an_estimate_by_the_weight_of_a_cup_only(client, home, text, takes_, about):
    """An exact bag gives its 200 g whatever a cup weighs. 200 ml do not say how many grams they are."""
    for value, unit, basis in home:
        recount(client, AP, value, unit, basis=basis, operation=unit)
    session = cook_session(client, [dish_of(written(client, text), id="dish")])
    shown = review(client, session)
    [line] = lines(shown)
    changes = lines(recorded(client, session, shown))[0]["changes"]
    assert round(float(F(line["taken"])), 1) == takes_
    for found in (line["on_hand"], changes):
        assert [each.get("measure_estimated", False) for each in sorted(found, key=lambda each: each["unit"])] == about


@pytest.mark.parametrize(("home", "about"), [("100", False), ("200", False), ("240", True), ("2000", True)])
def test_a_dinner_that_uses_up_exact_stock_takes_an_exact_amount(client, home, about):
    count(client, AP, home)
    [need] = plan(client, [dish_of(written(client, "2 cups all-purpose flour"))])["needs"]
    assert need.get("allocated_estimated", False) == about


def test_a_total_says_about_as_its_line_does(client):
    count(client, AP, "400")
    needs = plan(client, [dish_of(written(client, "2 cups flour")), dish_of(written(client, "300 g all-purpose flour (optional)"))])["needs"]
    [need] = [each for each in needs if each["contributions"][0]["needed"][1] == "300"]
    assert (need["shortfall"], need["estimated"], need["shortfall_estimated"]) == ("150", False, True)


@pytest.mark.parametrize("trusted", [False, True])
@pytest.mark.parametrize(("home", "edit", "takes_", "about"), [("400", {}, "150", True), ("260", {"skip": True}, "260", False), ("260", {"accept_estimate": False}, "260", False)])
def test_the_record_says_about_only_after_an_estimate(client, home, edit, takes_, about, trusted):
    if trusted:
        done(client.post("/api/preferences/trusted-estimates", json={"operation_id": "trust", "enabled": True}))
    count(client, AP, home)
    session = cook_session(client, [dish_of(written(client, "2 cups all-purpose flour", "300 g all-purpose flour"), id="dish")])
    shown = review(client, session)
    edits = [{"scope_id": "dish", "line_id": lines(shown)[0]["line_id"], **edit}] if edit else []
    grams = lines(recorded(client, session, shown, edits=edits))[1]
    [change] = grams["changes"]
    assert (grams["actual"], change.get("before_estimated", False)) == (takes_, about) and "shortfall_estimated" not in grams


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


def test_a_changed_amount_goes_in_stock_as_typed(client):
    """On the list, and while it is put in stock."""
    count(client, AP, "0")
    recount(client, AP, "100", operation="100", version=1)
    made = written(client, "2 cups all-purpose flour")
    [item] = add(client, made)
    typed = done(change(client, item, amount="160", unit="g"))
    assert "estimated" not in typed
    item = done(tick(client, typed))
    purchase = buy(client, item)
    assert held(client) == ("260", False)
    done(client.post(f"/api/shopping-list/received-purchases/{purchase}/undo", json={"operation_id": "back"}))
    [again] = listed(client)["items"]
    done(receive(client, (again, {"amount": "150", "unit": "g"}), key="typed"))
    assert held(client) == ("250", False)


def held(client, food=AP):
    [balance] = [row for each in done(client.get("/api/stock", params={"view": "all"}))["foods"] if each["id"] == food for row in each["balances"]]
    return balance["value"], balance["estimated"]


def test_a_gone_recipe_leaves_its_estimate(client):
    count(client, AP, "100")
    made = written(client, "2 cups all-purpose flour")
    [item] = add(client, made)
    assert item["estimated"]
    archive(client, made)
    done(purge(client, made["id"]))
    [left] = listed(client)["items"]
    assert (left["amount"], left["estimated"], left["added_from"], left["recipe"]) == ("150", True, "recipe", None)
    buy(client, done(tick(client, left)))
    assert held(client) == ("250", True)


@pytest.fixture
def before(monkeypatch):
    """Do something as the app did it before it knew typical weights."""
    def act(make):
        with monkeypatch.context() as patched:
            patched.setattr(typical_weights.TypicalWeights, "of", lambda self, food: None)
            return make()
    return act


def test_an_item_from_before_becomes_one_line_in_grams(client, before):
    count(client, AP, "100")
    made = written(client, "2 cups all-purpose flour")
    [old] = before(lambda: add(client, made))
    assert old["unit"] == "ml"
    assert [item["id"] for item in listed(client)["items"]] == [old["id"]]
    add(client, made, key="again")
    [item] = listed(client)["items"]
    assert (item["amount"], item["unit"], item["estimated"]) == ("150", "g", True)
    recount(client, AP, "50", operation="less", version=1)
    [item] = add(client, made, key="more")
    assert (item["amount"], item["earlier_amount"], item["earlier_estimated"]) == ("200", "150", True)


def test_a_review_from_before_takes_nothing(client, before):
    count(client, AP, "2000")
    session = cook_session(client, [dish_of(written(client, "2 cups all-purpose flour"), id="dish")])
    shown = before(lambda: review(client, session))
    assert lines(shown)[0]["taken"] == "0"
    refused(complete(client, session, shown), 409, "stock_changed")
    assert held(client) == ("2000", False)
    shown = review(client, session, "new")
    assert [(line["taken"], line["unit"], line["estimated"]) for line in lines(shown)] == [("250", "g", True)]
    recorded(client, session, shown, operation="now")
    assert held(client) == ("1750", True)


def test_a_cook_from_before_stays_as_it_was(client, before):
    count(client, AP, "2000")
    made = written(client, "2 cups all-purpose flour")
    record = before(lambda: cooked(client, made))
    count(client, AP, "1900", version=1, operation="recount")
    undone(client, record)
    assert held(client) == ("1900", False)


def seen(platform, action):
    """What was observed of one kind of act."""
    with sqlite3.connect(platform.path) as db:
        found = [json.loads(row) for row, in db.execute("SELECT envelope FROM observations ORDER BY rowid")]
    return [each for each in found if each["action"] == action]


STORED = "stock_balances stock_changes measurement_evidence shopping_items cook_records meal_cook_records observations".split()


def stored(platform):
    with sqlite3.connect(platform.path) as db:
        return {table: sorted(map(repr, db.execute(f"SELECT * FROM {table}"))) for table in STORED}


def test_looking_changes_nothing(platform, client, before):
    count(client, AP, "100")
    made = written(client, "2 cups all-purpose flour")
    done(weighs(client, RICE, "180", context="level"))
    before(lambda: add(client, made))
    before(lambda: cooked(client, written(client, "50 g all-purpose flour")))
    session = cook_session(client, [dish_of(made, id="dish")], operation="second")
    rows = stored(platform)
    review(client, session, "look")
    for page in ("recipes", "recipe-summaries", f"recipe-summaries/{made['id']}", "stock", "shopping-list", "measurements/evidence", "shopping-offers",
                 f"stock/history/{AP}", "dinner-ideas"):
        done(client.get("/api/" + page, params={"time_zone": "UTC", "today": "2026-12-28", "planned_on": "2026-12-28"} if page in ("shopping-offers", "dinner-ideas") else {}))
    done(client.post(f"/api/recipes/{made['id']}/measurements", json={}))
    assert stored(platform) == rows


@pytest.mark.parametrize("trusted", [True, False])
def test_finish_asks_before_it_takes_an_estimate(client, trusted):
    done(client.post("/api/preferences/trusted-estimates", json={"operation_id": "trust", "enabled": trusted}))
    count(client, AP, "2000")
    session = cook_session(client, [dish_of(written(client, "2 cups all-purpose flour"), id="dish")])
    shown = review(client, session)
    [line] = lines(shown)
    assert (line["requested"], line["taken"], line["estimated"], line["needs_approval"]) == ("250", "250", True, not trusted)
    recorded(client, session, shown)
    assert held(client) == ("1750", True)


def test_a_typical_weight_that_nobody_touched_is_passive(platform, client):
    count(client, AP, "2000")
    session = cook_session(client, [dish_of(written(client, "2 cups all-purpose flour"), id="dish")])
    recorded(client, session, review(client, session))
    assert [each["choice"] for each in seen(platform, "cook.consume")] == ["passive"]


def test_a_backup_keeps_about_and_measurements(tmp_path):
    path, copy = tmp_path / "platform.sqlite", tmp_path / "copy.sqlite"
    with installation(path) as instance:
        client = instance.register()
        count(client, AP, "2000")
        cooked(client, written(client, "2 cups all-purpose flour"))
        done(weighs(client, RICE, "180"))
        rows = stored(instance)
    restore_backup(path, copy)
    with installation(copy) as instance:
        assert stored(instance) == rows
        assert held(instance.login()) == ("1750", True)


def test_a_purchase_keeps_about(client):
    count(client, AP, "2000")
    cooked(client, written(client, "2 cups all-purpose flour"))
    [item] = add(client, written(client, "3 kg all-purpose flour"))
    done(receive(client, (done(tick(client, item)), {"amount": "1", "unit": "kg"})))
    assert held(client) == ("2750", True)


# A dinner

def test_dinner_totals_say_about(client):
    count(client, AP, "2000")
    found = plan(client, [dish_of(written(client, text)) for text in ("2 cups all-purpose flour", "300 g all-purpose flour")])
    [need] = found["needs"]
    assert [(share["needed"][1], share["unit"], bool(share.get("amount_estimated"))) for share in need["contributions"]] == [
        ("250", "g", True), ("300", "g", False)]


def readiness(client, *made):
    return plan(client, [dish_of(each) for each in made])["required"]


def test_a_dinner_is_ready_with_the_margin(client):
    made = written(client, "2 cups all-purpose flour")
    count(client, AP, "313", estimated=True)
    first = readiness(client, made)
    recount(client, AP, "312", operation="less", version=1)
    assert (first, readiness(client, made)) == ("ready", "uncertain")


# Others

def test_another_household_measures_for_itself(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    count(bob, AP, "2000")
    held = done(weighs(alice, AP, "130"))
    assert taken(bob, "2 cups all-purpose flour") == (250, "g", True)
    body = {name: held[name] for name in ("food", "food_id", "form", "convention", "source", "certainty", "provenance", "from_amount", "to_amount")}
    refused(bob.post(EVIDENCE, json={**body, "operation_id": "mine", "supersedes": held["id"]}), 409, "evidence_changed")


def test_a_typical_weight_is_no_evidence(client):
    """It is in no list of measurements, and a recipe says nothing of it in an export."""
    made = written(client, "2 cups all-purpose flour")
    assert done(client.get(EVIDENCE))["evidence"] == [] and done(client.get("/api/measurements/candidates"))["candidates"] == []
    exported = client.get(f"/api/recipes/{made['id']}/export", params={"format": "json"}).text
    assert "2 cups" in exported and not any(word in exported for word in ("USDA", "typical", '125"', '250"'))


def test_an_accepted_estimate_and_raw_for_cooked_change_nothing(client):
    count(client, AP, "2000")
    done(weighs(client, AP, "150", key="accepted", provenance="accepted_estimate", certainty="estimated"))
    assert taken(client, "2 cups all-purpose flour") == (250, "g", True)
    count(client, RICE, "2000")
    done(weighs(client, RICE, "190", state="raw"))
    done(weighs(client, RICE, "190", key="plain"))
    choice = {"food": "Long-grain rice", "food_id": RICE, "state": "cooked", "amount": {"value": "1", "unit": "cup"}}
    cooked_rice = recipe(client, "bowl", {"title": "Bowl", "convention": "us_customary", "ingredients": [
        {"text": "1 cup cooked long-grain rice", "interpretation": {"requirements": [{"choices": [choice]}]}}]})
    assert (status(client, cooked_rice), takes(client, cooked_rice)[0][1]) == ("unsure", 0)
    done(weighs(client, RICE, "160", key="cooked", state="cooked"))
    count(client, RICE, "1000", state="cooked", operation="cooked rice")
    assert (status(client, cooked_rice), takes(client, cooked_rice)[0][1:3]) == ("ready", (160, "g"))
    written(client, "1 cup all-purpose flour (120 g)")
    assert taken(client, "1 cup all-purpose flour") == (125, "g", True)


def test_a_page_shows_grams_for_cups(client):
    made = written(client, "2 cups all-purpose flour", "1 cup long-grain rice, cooked")
    shown = done(client.post(f"/api/recipes/{made['id']}/measurements", json={"mode": "weight_first"}))["lines"]
    first, second = [shown[line["id"]][0] for line in made["document"]["ingredients"]]
    assert (first["text"], first["estimated"]) == ("250 g", True) and "g" in first["units"]
    assert "g" not in second["units"]


OFF = [F(4, 5), F(9, 10), F(1), F(11, 10), F(5, 4)]


@given(st.lists(st.tuples(st.integers(1, 9), st.booleans(), st.booleans()), min_size=1, max_size=4),
       st.lists(st.tuples(st.sampled_from(["g", "ml"]), st.integers(0, 20), st.booleans()), min_size=1, max_size=2, unique_by=lambda each: each[0]))
def test_an_amount_is_an_estimate_where_another_weight_changes_it(needs, home):
    """What is really there, in grams, for cups up to 20% lighter and 25% heavier, and as much for a balance that is an estimate."""
    cup = F("236.5882365")
    document = {"ingredients": [{"id": f"line {n}", "text": "", "interpretation": {"requirements": [{
        "id": f"need {n}", "optional": optional, "choices": [{"id": f"choice {n}", "food": "All-purpose flour", "food_id": AP, "amount": {
            "kind": "measured", "value": str(F(size, 2) if cups else size * 50), "unit": "cup" if cups else "g"}}]}]}}
        for n, (size, cups, optional) in enumerate(needs)]}
    lines_ = resolve_plan(document)
    lines_["requirements"] = [{**each, "included": True} for each in lines_["requirements"]]
    stocked = stock_check.Stocked(
        foods={AP: {"id": AP, "name": "All-purpose flour", "form": ""}}, relations={}, favourites={}, purchase_sizes={},
        balances={AP: [{"food_id": AP, "unit": unit, "state": "", "basis": "", "value": str(value * 50), "estimated": int(about), "stale": 0, "version": 1}
                       for unit, value, about in home]},
        tracking=cast(Any, SimpleNamespace(redirects={}, choose=lambda food: {"value": "quantity"})), evidence=EvidenceByFood({}, {}, typical_weights.TypicalWeights({})))
    _, checked, _, [takes_], _ = stock_check.allocate_parts(stocked, [stock_check.Part(document, lines_)])
    rows = sorted(checked["rows"], key=lambda row: row["deduction_priority"])

    def really(weight, held):
        """What each line lacks and takes, in the unit of its row."""
        grams = {"g": F(1), "ml": 125 * weight / cup}
        left, found = {unit: value * 50 * grams[unit] * (held if about else 1) for unit, value, about in home}, {}
        for row in rows:
            size, cups, _ = needs[int(row["requirement_id"].split()[1])]
            lacks = asked = F(125 * size, 2) * weight if cups else F(size * 50)
            for source in row["deduction_resources"]:
                used = min(left[source["key"][1]], lacks)
                left[source["key"][1]] -= used
                lacks -= used
            found[row["requirement_id"]] = [round(each / grams[row["unit"]], 6) for each in (lacks, asked - lacks)]
        return found
    shown, others = really(F(1), F(1)), [really(weight, held) for weight in OFF for held in OFF]
    for row in rows:
        name = row["requirement_id"]
        assert [round(F(row[each]), 6) for each in ("shortfall", "allocated")] == shown[name]
        assert row.get("shortfall_estimated", False) == bool(shown[name][0] and any(each[name][0] != shown[name][0] for each in others))
    if len({row["unit"] for row in rows}) == 1:
        total = lambda found: round(sum(taken_ for _, taken_ in found.values()), 4)
        assert (len({round(sum(each), 4) for each in zip(*takes_.values())}) > 1) == any(total(each) != total(shown) for each in others)
