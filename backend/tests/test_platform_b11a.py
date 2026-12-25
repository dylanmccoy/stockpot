"""B11A: up to five recipes for a dinner, each with its reasons.

Unless a test says otherwise, the dinner is on Thursday 24 December 2026 in UTC, whatever the server's clock says.
"""
from datetime import date, datetime, timedelta, timezone
from itertools import count as numbers
import sqlite3
import time

from pydantic import TypeAdapter
import pytest

from platform_app import cook_records, dinner_ideas, meal_completion, stock
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import dish_of, food as new_food, meal, platform, recipe
from tests.test_platform_b09 import EGG, eggs, fill, listed, queries, unmatched, written
from tests.test_platform_b10a import cooked as cook_together, rest, said
from tests.test_platform_b10b import undone
from tests.test_platform_b11b import LEMON, RICE, at as stock_at, buy, change, planned, rice, undo
from tests.test_platform_cook_prepared import record, review
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food, presence, quantity_mode, recount, track
from tests.test_platform_e05a import archive, edit, everything
from tests.test_platform_e05b import BUTTER, butter, choice, cook, line
from tests.test_platform_e07a import abandon, member
from tests.test_platform_e09b import Kitchen as Pizza
from tests.test_platform_h06 import cook_record, cooking, leftovers, link, ok
from tests.test_platform_h07 import kitchen, pair

URL = "/api/dinner-ideas"
THURSDAY = "2026-12-24"
MILK, CREAM, HEAVY_CREAM, THIGH = "food:milk", "food:cream", "food:heavy-cream", "food:chicken-thigh"
COMPLETE, CHECK = "You have everything", "Check your stock first"
NEW, USE = ("never_cooked", "Something new"), ("use_it_up", "Use it up")
keys = numbers()


def ask(client, day=THURSDAY, zone="UTC"):
    return client.get(URL, params={"planned_on": day, "time_zone": zone})


def read(client, *when):
    response = ask(client, *when)
    assert response.status_code == 200, response.text
    TypeAdapter(dinner_ideas.DinnerIdeas).validate_python(response.json(), strict=True, extra="forbid")
    return response.json()["ideas"]


def ideas(client, *when):
    """The kind and title of each idea."""
    return [(each["kind"], each["recipe"]["title"]) for each in read(client, *when)]


def reasons(client, *when):
    return {each["recipe"]["title"]: each["reasons"] for each in read(client, *when)}


def before(days, day=THURSDAY):
    return (date.fromisoformat(day) - timedelta(days)).isoformat()


def some(name, food, amount="1", unit="unit", **fields):
    """A line that asks for some of a food."""
    return line(f"{amount} {unit} {name}", choice(name, food, amount, unit), **fields)


@pytest.fixture
def at(stock_at, monkeypatch):
    """Sets the server's clock for changes of stock and for cooks."""
    def set_to(moment):
        stock_at(moment)
        for module in (cook_records, meal_completion):
            monkeypatch.setattr(module, "datetime", stock.datetime)
    return set_to


@pytest.fixture
def cooked(at):
    """Cooks a recipe at a time, without touching stock."""
    def once(client, made, moment, rating=None):
        at(moment)
        key = next(keys)
        record(client, review(client, made, f"review {key}"), f"cook {key}", deduct=False, **({"rating": rating} if rating else {}))
    return once


# The read


def test_an_idea_has_its_recipe_and_reasons(platform, buy):
    alice = platform.register()
    buy(alice, HEAVY_CREAM, before(6), unit="ml", amount="500")
    made = cook(alice, "Cream of tomato soup", some("cream", CREAM, "100", "ml"), some("2 glugs milk", None), total_minutes=40)
    [idea] = read(alice)
    assert idea == {"kind": "use_it_up", "label": "Use it up", "reasons": ["Heavy cream bought on Friday", CHECK], "recipe": listed(alice)[0]}
    assert idea["recipe"]["id"] == made["id"]
    assert read(member(platform)) == [idea]


def test_the_same_date_gives_the_same_ideas(platform, at, buy):
    alice = platform.register()
    buy(alice, EGG, before(5))
    for number in range(8):
        recipe(alice, f"make {number}", {"title": f"Dinner {number % 3}", "ingredients": [*([eggs()] if number % 2 else []), butter("5")]})
    first = read(alice)
    at("2031-01-01")
    assert read(alice) == first and len(first) == 5
    assert ideas(alice, "2026-12-27")[0][0] == "use_it_up", "Bought 8 days before a later day"
    assert "use_it_up" not in dict(ideas(alice, "2026-12-20")), "Bought a day before an earlier one"


def test_a_new_household_gets_ideas(platform):
    alice = platform.register()
    assert read(alice) == []
    cook(alice, "Tea")
    assert [(each["kind"], each["label"], each["reasons"]) for each in read(alice)] == [(*NEW, ["Not cooked yet", CHECK])]
    for number in range(6):
        cook(alice, f"Pie {number}", butter("100"), eggs())
    assert ideas(alice) == [("never_cooked", f"Pie {number}") for number in range(5)]
    assert reasons(alice)["Pie 0"] == ["Not cooked yet", "Missing 2 of 2"]


def test_reading_changes_nothing(platform, buy):
    alice = platform.register()
    buy(alice, EGG, before(5))
    cook(alice, "Omelette", eggs())
    unchanged = everything(platform)
    assert read(alice) == read(alice) and read(alice, "2026-12-30")
    assert everything(platform) == unchanged


def test_plans_take_nothing_from_an_idea(platform):
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    planned(alice, cook(alice, "Fried egg", eggs()), before(-6))
    cook(alice, "Boiled egg", eggs())
    planned(alice, cook(alice, "Egg toast", eggs()), before(1))
    assert ideas(alice) == [("everything_here", "Boiled egg")]


def test_only_the_household_reads(platform, buy, cooked):
    alice, bob = platform.register(), platform.register("bob")
    made = cook(alice, "Omelette", eggs(), butter("10"))
    alone = read(alice)
    buy(bob, EGG, before(5))
    bobs = cook(bob, "Omelette", eggs())
    cooked(bob, bobs, before(40), 1)
    planned(bob, meal(bob, [(bobs, "1")]), THURSDAY)
    assert read(alice) == alone and [each["recipe"]["id"] for each in alone] == [made["id"]]
    assert read(bob) == []
    with platform.client() as stranger:
        assert ask(stranger).status_code == 401


def test_invalid_input_is_refused(platform):
    alice = platform.register()
    good = {"planned_on": THURSDAY, "time_zone": "UTC"}
    for wrong in ({"planned_on": None}, {"planned_on": "2026-02-30"}, {"planned_on": "20261224"}, {"time_zone": None}, {"time_zone": "Mars/Olympus"}):
        response = alice.get(URL, params={name: value for name, value in {**good, **wrong}.items() if value})
        assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_request"), wrong
    for day in ("2000-01-01", "2999-12-31"):
        assert read(alice, day) == []


# Kinds and places


def test_each_kind_picks_its_recipe(platform, buy, cooked):
    alice = platform.register()
    buy(alice, EGG, before(5))
    count(alice, RICE, "500")
    cooks = {"Omelette": (eggs(), some("milk", MILK), butter("5")), "Rice": (rice("100"),), "Toast": (butter("5"), some("milk", MILK)),
             "Curry": (butter("5"), some("milk", MILK), some("lemon", LEMON)), "Stew": (butter("5"), some("milk", MILK), some("lemon", LEMON), unmatched()),
             "Tart": (butter("5"),)}
    made = {title: cook(alice, title, *lines, **({"total_minutes": 25} if title == "Toast" else {})) for title, lines in cooks.items()}
    for title in ("Omelette", "Rice", "Toast", "Tart"):
        cooked(alice, made[title], before(10), 3)
    cooked(alice, made["Curry"], before(10), 5)
    cooked(alice, made["Stew"], "2026-11-12")
    assert [(each["kind"], each["label"], each["recipe"]["title"], each["reasons"]) for each in read(alice)] == [
        ("use_it_up", "Use it up", "Omelette", ["Egg bought on Saturday", "Missing 2 of 3"]),
        ("everything_here", "Everything is here", "Rice", [COMPLETE]),
        ("quick", "Quick", "Toast", ["Ready in 25 minutes", "Missing 2 of 2"]),
        ("liked", "House favourite", "Curry", ["Clean plates once", "Missing 3 of 3"]),
        ("not_lately", "Not had for a while", "Stew", ["Last cooked on November 12", "Not everything is here"])]
    archive(alice, made["Stew"])
    assert read(alice)[-1] == {"kind": "one_missing", "label": "One item away", "reasons": ["Only missing: Butter"],
                               "recipe": next(each for each in listed(alice) if each["title"] == "Tart")}


def test_each_recipe_takes_one_place(platform, buy, cooked):
    alice = platform.register()
    buy(alice, EGG, before(5), amount="9")
    for number in range(3):
        made = cook(alice, f"Egg {number}", eggs(), total_minutes=10)
        cooked(alice, made, before(40 - number), 5)
    assert ideas(alice) == [("use_it_up", "Egg 0"), ("everything_here", "Egg 1"), ("quick", "Egg 2")]
    for number in range(3, 6):
        cooked(alice, cook(alice, f"Egg {number}", eggs(), total_minutes=10), before(40 - number), 5)
    cook(alice, "Pie", butter("5"))
    assert ideas(alice) == [("use_it_up", "Egg 0"), ("everything_here", "Egg 1"), ("quick", "Egg 2"), ("liked", "Egg 3"), ("not_lately", "Egg 4")]


def test_empty_places_are_filled(platform, cooked):
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    cooked(alice, cook(alice, "Omelette", eggs()), before(8))
    cooked(alice, cook(alice, "Old pie", butter("5")), before(30))
    cooked(alice, cook(alice, "Tart", butter("5")), before(8))
    for title in ("New pie", "Better pie"):
        cook(alice, title, butter("5"))
    cooked(alice, cook(alice, "Fresh pie", butter("5"), rice("5")), before(8))
    # The kind has the first new one, then one item away has its turn, and the rest is filled.
    assert ideas(alice) == [("everything_here", "Omelette"), ("never_cooked", "Better pie"), ("one_missing", "New pie"), ("not_lately", "Old pie")]


def test_the_order_within_a_kind(platform, cooked):
    alice = platform.register()
    cook(alice, "Nothing")
    cook(alice, "Optional", butter("5") | {"optional": True})
    cook(alice, "All unsure", unmatched(), unmatched("1 cup koji"))
    for title, day in (("Same day b", "2026-10-02T01:00"), ("same day A", "2026-10-02T23:00"), ("Longest ago", "2026-10-01")):
        cooked(alice, cook(alice, title, butter("5"), rice("5")), day)
    assert ideas(alice) == [("never_cooked", "All unsure"), *(("not_lately", title) for title in ("Longest ago", "same day A", "Same day b")),
                            ("never_cooked", "Nothing")]
    one, other = sorted((cook(alice, "Zucchini", rice("5"), butter("5"))["id"], cook(alice, "zucchini", rice("5"), butter("5"))["id"]))
    found = [each["recipe"]["id"] for each in read(alice) if each["recipe"]["title"].casefold() == "zucchini"]
    assert found == [one, other]


# Use it up


def test_the_oldest_food_is_used_first(platform, buy):
    alice = platform.register()
    buy(alice, MILK, before(5), unit="ml", amount="500")
    buy(alice, EGG, before(4), amount="9")
    cook(alice, "Omelette", eggs())
    cook(alice, "Porridge", some("milk", MILK, "100", "ml"), butter("5"))
    assert ideas(alice) == [("use_it_up", "Porridge"), ("everything_here", "Omelette")]
    cook(alice, "Pancakes", eggs(), some("milk", MILK, "100", "ml"))
    assert ideas(alice)[0] == ("use_it_up", "Pancakes") and reasons(alice)["Pancakes"] == ["Milk bought on Saturday", COMPLETE]
    salmon, steak = ("salmon", "food:salmon"), ("New York strip steak", "food:strip-steak")
    for _, food in (salmon, steak):
        buy(alice, food, before(6), unit="g", amount="500")
    cook(alice, "Surf and turf", some(*salmon, "100", "g"), some(*steak, "100", "g"))
    assert reasons(alice)["Surf and turf"][0] == "New York strip steak bought on Friday", "Of two bought on a day the name decides"


@pytest.mark.parametrize("days, counts", [(2, False), (3, True), (14, True), (15, False)])
def test_the_last_purchase_decides(platform, buy, days, counts):
    alice = platform.register()
    cook(alice, "Omelette", eggs())
    buy(alice, EGG, before(days))
    assert ideas(alice)[0][0] == ("use_it_up" if counts else "everything_here")
    if counts:
        buy(alice, EGG, before(2))
        assert ideas(alice)[0][0] == "everything_here"
        undo(alice, EGG)
        assert ideas(alice)[0][0] == "use_it_up"


def test_stock_without_a_purchase_has_no_day(platform, at):
    alice = platform.register()
    at(before(5))
    count(alice, EGG, "5", "unit")
    cook(alice, "Omelette", eggs())
    pizza = Pizza(alice)
    pizza.record(pizza.keep())
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE foods SET category_id='category:protein' WHERE id=?", (pizza.food,))
    cook(alice, "Calzone", some("dough", pizza.food, "100", "g"))
    assert {"Omelette", "Calzone"} <= reasons(alice).keys() and "use_it_up" not in dict(ideas(alice))


def test_only_three_categories_count(platform, buy):
    alice = platform.register()
    own = alice.post("/api/catalog/categories", json={"operation_id": "own", "name": "Fresh things"}).json()["id"]
    foods = {name: new_food(alice, name, name, category_id=category)["id"]
             for name, category in (("Garden shoots", "category:produce"), ("Odd cheese", own), ("Mystery", None))}
    for food in foods.values():
        quantity_mode(alice, food)
    foods |= {"Butter": BUTTER, "Egg": EGG, "Jasmine rice": RICE}
    for name, food in foods.items():
        unit = "g" if food in (BUTTER, RICE) else "unit"
        buy(alice, food, before(5), unit=unit)
        made = cook(alice, f"{name} soup", some(name, food, "1", unit))
        assert ideas(alice) == [("use_it_up" if name in ("Garden shoots", "Butter", "Egg") else "everything_here", f"{name} soup")]
        archive(alice, made)


def test_merged_foods_count_as_one(kitchen, pair, buy):
    alice, (garden, market) = kitchen.client, pair
    buy(alice, garden, before(4), unit="g", amount="5")
    buy(alice, market, before(20), unit="g", amount="5")
    cook(alice, "Market soup", some("Market scallions", market, "1", "g"))
    assert ideas(alice) == [("everything_here", "Market soup")]
    merge = kitchen.merge(garden, market)
    assert reasons(alice) == {"Market soup": [f"{kitchen.name(market)} bought on Sunday", COMPLETE]}
    kitchen.part(merge)
    assert ideas(alice) == [("everything_here", "Market soup")]


def test_a_recipe_uses_what_it_would_take(platform, buy, at):
    alice = platform.register()
    buy(alice, HEAVY_CREAM, before(6), unit="ml", amount="500")
    buy(alice, THIGH, before(8), unit="g", amount="200")
    cream, chicken = some("cream", CREAM, "100", "ml"), some("chicken thigh", THIGH, "500", "g")
    soup = cook(alice, "Soup", cream, chicken)
    assert reasons(alice) == {"Soup": ["Heavy cream bought on Friday", "Only missing: Chicken thigh"]}
    archive(alice, soup)
    # Optional, too little, unsure, and a line that has some beside one that lacks it.
    for number, lines in enumerate([[butter("5"), cream | {"optional": True}], [chicken], [some("cream", CREAM, "1", "bunch")],
                                    [some("cream", CREAM, "400", "ml"), some("cream", CREAM, "400", "ml")]]):
        made = cook(alice, f"Dinner {number}", *lines)
        assert [kind for kind, _ in ideas(alice)] == ["never_cooked"], number
        archive(alice, made)
    cook(alice, "Sauce", cream)
    for mode in ("untracked", "always"):
        track(alice, HEAVY_CREAM, mode)
        assert "use_it_up" not in dict(ideas(alice)), mode
    recount(alice, HEAVY_CREAM)
    assert ideas(alice) == [("never_cooked", "Sauce")] and reasons(alice)["Sauce"][1] == CHECK


def test_an_unsure_line_uses_nothing(platform, buy):
    alice = platform.register()
    buy(alice, BUTTER, before(5), unit="g", amount="500")
    for number, text in enumerate(("100 g butter, then 2 cups chicken broth", "100 g butter, plus 2 tbsp for dusting")):
        made = written(alice, f"Dish {number}", text)
        assert reasons(alice) == {f"Dish {number}": ["Not cooked yet", CHECK]}, text
        archive(alice, made)
    written(alice, "Bake", "100 g butter, then 2 cups chicken broth", "50 g butter")
    assert reasons(alice)["Bake"] == ["Butter bought on Saturday", CHECK], "The other line does"


TASTE = line("cream, to taste", {"food": "cream", "food_id": CREAM, "amount": {"kind": "to_taste"}})


def test_a_line_without_an_amount_uses_what_is_there(platform, buy):
    alice = platform.register()
    buy(alice, CREAM, before(5), unit="ml", amount="500")
    cook(alice, "Sauce", TASTE)
    assert reasons(alice)["Sauce"][0] == "Cream bought on Saturday"
    change(alice, CREAM, "remove", "500", "ml")
    count(alice, HEAVY_CREAM, "500", "ml")
    assert ideas(alice) == [("everything_here", "Sauce")], "There is no cream left"
    change(alice, HEAVY_CREAM, "remove", "500", "ml")
    buy(alice, HEAVY_CREAM, before(4), unit="ml", amount="500")
    assert reasons(alice)["Sauce"][0] == "Heavy cream bought on Sunday"
    recount(alice, HEAVY_CREAM)
    assert "use_it_up" not in dict(ideas(alice)), "Nobody knows what is left"


def test_a_food_that_is_always_there_leaves_the_others_alone(platform, buy):
    alice = platform.register()
    track(alice, "food:olive-oil", "always")
    buy(alice, BUTTER, before(5), unit="g", amount="500")
    toast = cook(alice, "Toast", line("20 g olive oil or butter", choice("olive oil", "food:olive-oil", "20", "g"), choice("butter", BUTTER, "20", "g")))
    assert reasons(alice) == {"Toast": [COMPLETE]}
    archive(alice, toast)
    track(alice, CREAM, "always")
    buy(alice, HEAVY_CREAM, before(5), unit="ml", amount="500")
    cook(alice, "Sauce", some("cream", CREAM, "100", "ml"))
    cook(alice, "Soup", TASTE)
    assert "use_it_up" not in dict(ideas(alice))


@pytest.mark.parametrize("frozen, fresh, named", [(before(5), before(2), None), (before(2), before(5), "Heavy cream bought on Saturday")])
def test_a_line_without_an_amount_leaves_frozen_food_alone(platform, buy, at, frozen, fresh, named):
    alice = platform.register()
    at(frozen)
    change(alice, CREAM, "add", "500", "ml", state="frozen")
    buy(alice, HEAVY_CREAM, fresh, unit="ml", amount="500")
    made = {"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": prepared_food(alice)}
    sauce = cook(alice, "Sauce", TASTE, outputs=[made])
    assert reasons(alice) == {"Sauce": [*([named] if named else []), COMPLETE]}
    cook(alice, "Pasta", components=[use(sauce, "100")])
    planned(alice, sauce, THURSDAY)
    assert reasons(alice) == {"Pasta": [*([named] if named else []), COMPLETE]}


def test_a_food_that_one_line_lacks_is_not_used_by_another(platform, buy):
    alice = platform.register()
    buy(alice, HEAVY_CREAM, before(6), unit="ml", amount="100")
    cook(alice, "Soup", some("cream", CREAM, "100", "ml"), some("cream", CREAM, "400", "ml"))
    assert reasons(alice) == {"Soup": ["Not cooked yet", "Only missing: Cream"]}


def test_a_little_is_enough(platform, at):
    alice = platform.register()
    track(alice, HEAVY_CREAM, "presence")
    at(before(5))
    change(alice, HEAVY_CREAM, "add", unit="presence")
    change(alice, HEAVY_CREAM, "recalibrate", presence="low")
    cook(alice, "Sauce", some("heavy cream", HEAVY_CREAM, "100", "ml"))
    assert reasons(alice) == {"Sauce": ["Heavy cream bought on Saturday", COMPLETE]}
    change(alice, HEAVY_CREAM, "recalibrate", presence="out")
    assert ideas(alice) == [("never_cooked", "Sauce")]


def test_a_linked_recipe_uses_its_ingredients(platform, buy):
    alice = platform.register()
    food = prepared_food(alice)
    buy(alice, BUTTER, before(5), unit="g", amount="500")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": food}])
    cook(alice, "Pasta", components=[use(sauce, "100")])
    planned(alice, sauce, THURSDAY)
    assert reasons(alice) == {"Pasta": ["Butter bought on Saturday", COMPLETE]}, "A linked recipe is not itself planned"
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE foods SET category_id='category:dairy' WHERE id=?", (food,))
    buy(alice, food, before(6), unit="g", amount="100")
    assert ideas(alice) == [("everything_here", "Pasta")]


# The other kinds


def test_nothing_unsure_is_called_complete(platform):
    alice = platform.register()
    count(alice, EGG, "9", "unit")
    cook(alice, "Unsure", eggs(), unmatched())
    cook(alice, "One and unsure", eggs(), butter("5"), unmatched())
    cook(alice, "Quick egg", eggs(), total_minutes=1)
    cook(alice, "Slow egg", eggs(), total_minutes=99)
    assert [(each["kind"], each["reasons"]) for each in read(alice)] == [
        ("everything_here", [COMPLETE, "Ready in 1 minute"]), ("never_cooked", ["Not cooked yet", COMPLETE]),
        ("never_cooked", ["Not cooked yet", CHECK]), ("never_cooked", ["Not cooked yet", "Not everything is here"])]


def test_quick_ends_at_thirty_minutes(platform, cooked):
    alice = platform.register()
    for title, minutes in (("A", None), ("B", 31), ("C", 30)):
        cooked(alice, cook(alice, title, butter("5"), rice("5"), total_minutes=minutes), before(9))
    assert ideas(alice) == [("quick", "C")] and reasons(alice)["C"][0] == "Ready in 30 minutes"


@pytest.mark.parametrize("rating, kinds", [(None, []), (1, None), (2, None), (3, []), (4, ["liked"]), (5, ["liked"])])
def test_ratings_decide_what_is_liked_and_left_out(platform, cooked, rating, kinds):
    alice = platform.register()
    made = cook(alice, "Pie", butter("5"), rice("5"))
    cooked(alice, made, before(9), rating)
    cooked(alice, made, before(8))
    assert [kind for kind, _ in ideas(alice)] == (kinds or [])
    # After a while it comes back, unless the last word on it was bad.
    assert [kind for kind, _ in ideas(alice, "2027-02-01")] == ([] if kinds is None else kinds or ["not_lately"])
    cooked(alice, made, before(7), 4 if rating in (1, 2) else 1)
    assert [kind for kind, _ in ideas(alice)] == (["liked"] if rating in (1, 2) else [])


def test_a_while_is_twenty_eight_days(platform, cooked):
    alice = platform.register()
    for title, days in (("A", 27), ("B", 28), ("C", 400)):
        cooked(alice, cook(alice, title, butter("5"), rice("5")), before(days))
    cook(alice, "D", butter("5"), rice("5"))
    assert ideas(alice) == [("never_cooked", "D"), ("not_lately", "C"), ("not_lately", "B")]


def test_an_undone_cook_does_not_count(tmp_path):
    clock = fixtures.Clock()
    with fixtures.installation(tmp_path / "platform.sqlite", clock=clock) as platform:
        alice = platform.register()
        made = cook(alice, "Toast", butter("10"), rice("5"))
        records = []
        for number in range(2):
            records.append(cook_together(alice, made, key=f"cook {number}", dishes=[said(rating=5 - 4 * number)]))
            clock.advance(40 * 86_400)
            alice = platform.login()

        day = "2000-02-22"
        assert ideas(alice, day) == [], "Rated 1 on 21 February"
        undone(alice, records[1], "undo last")
        assert reasons(alice, day)["Toast"][0] == "Clean plates once"
        assert read(alice, day)[0]["recipe"]["last_cooked_at"].startswith("1970-01-12")
        undone(alice, records[0], "undo first")
        assert ideas(alice, day) == [("never_cooked", "Toast")]


# Left out


@pytest.mark.parametrize("days, left_out", [(0, True), (6, True), (7, False)])
def test_a_recipe_cooked_this_week_is_left_out(platform, cooked, days, left_out):
    alice = platform.register()
    count(alice, EGG, "9", "unit")
    made = cook(alice, "Omelette", eggs(), total_minutes=10)
    cooked(alice, made, "2026-11-01", 5)
    cooked(alice, made, before(days), 5)
    assert ideas(alice) == ([] if left_out else [("everything_here", "Omelette")])
    assert ideas(alice, before(days - 7)) == [("everything_here", "Omelette")], "It is back 7 days after the cook"


@pytest.mark.parametrize("moment, left_out", [("2026-12-18T04:59", False), ("2026-12-18T05:00", True)])
def test_a_cook_before_midnight_was_the_day_before(platform, cooked, moment, left_out):
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    cooked(alice, cook(alice, "Omelette", eggs()), moment)
    assert ideas(alice, THURSDAY, "America/New_York") == ([] if left_out else [("everything_here", "Omelette")])
    assert ideas(alice, THURSDAY, "UTC") == []


def test_an_undone_cook_leaves_nothing_out(tmp_path):
    clock = fixtures.Clock()
    clock.value = datetime(2026, 12, 23, 18, tzinfo=timezone.utc).timestamp()
    with fixtures.installation(tmp_path / "platform.sqlite", clock=clock) as platform:
        alice = platform.register()
        made = cook(alice, "Toast", butter("10"))
        made_last = cook_together(alice, made, dishes=[said(rating=1)], leftovers=[rest(planned_on="2026-12-25")])
        assert ideas(alice) == []
        undone(alice, made_last)
        assert ideas(alice) == [("never_cooked", "Toast")], "The leftovers it planned are gone too"


@pytest.mark.parametrize("day, left_out", [("2026-12-17", False), ("2026-12-18", True), (THURSDAY, True), ("2026-12-30", True), ("2026-12-31", False)])
def test_a_planned_recipe_is_left_out(platform, day, left_out):
    alice = platform.register()
    soup, bread = cook(alice, "Soup", butter("5")), cook(alice, "Bread", butter("5"))
    planned(alice, soup, day, slot="breakfast")
    leftovers(alice, recipe_id=bread["id"], planned_on=day)
    assert len(ideas(alice)) == (0 if left_out else 2)


def test_a_plan_counts_whatever_became_of_it(platform):
    alice = platform.register()
    made = [cook(alice, title, butter("5")) for title in ("Soup", "Bread", "Stew", "Free")]
    plans = [planned(alice, each, THURSDAY) for each in made[:3]]
    ok(link(alice, plans[0], "cooked", record=cook_record(alice, made[0])["id"]))
    ok(link(alice, plans[1], "cooking", session=cooking(alice, made[1], key="bread")["id"]))
    session = cooking(alice, made[2], key="stew")
    ok(link(alice, plans[2], "abandoned", session=session["id"]))
    ok(abandon(alice, session["id"], 1))
    assert ideas(alice) == [("never_cooked", "Free")]


def test_dishes_of_a_planned_meal_are_left_out(platform):
    alice = platform.register()
    soup, bread, salad = (cook(alice, title, butter("5")) for title in ("Soup", "Bread", "Salad"))
    dinner = meal(alice, [(soup, "1"), dish_of(bread, included=False), (salad, "1")])
    archive(alice, salad)
    planned(alice, dinner, "2026-12-30")
    assert ideas(alice) == [("never_cooked", "Bread")]


# Words


def test_the_words_of_each_reason(platform, buy, cooked):
    alice = platform.register()
    yogurt, jack = "food:greek-yogurt", "food:monterey-jack"
    buy(alice, yogurt, before(6), unit="g", amount="50")
    made = cook(alice, "Dip", some("Greek yogurt", yogurt, "5", "g"), some("Monterey Jack", jack, "5", "g"))
    assert reasons(alice)["Dip"] == ["Greek yogurt bought on Friday", "Only missing: Monterey Jack"]
    assert reasons(alice, "2026-12-25")["Dip"][0] == "Greek yogurt bought on December 18", "Seven days before"
    cooked(alice, made, "2025-12-20", 4)
    assert reasons(alice, "2026-12-20")["Dip"] == ["Last rated 4 out of 5", "Only missing: Monterey Jack"]
    for times, said in enumerate(("once", "twice", "3 times"), 1):
        cooked(alice, made, f"2025-12-{20 + times}", 5)
        assert reasons(alice, "2026-12-20")["Dip"][0] == f"Clean plates {said}"
    cooked(alice, made, "2025-12-28", 3)
    assert reasons(alice, "2026-12-20")["Dip"][0] == "Last cooked on December 28, 2025"
    assert reasons(alice, "2026-02-01")["Dip"][0] == "Last cooked on December 28, 2025"
    count(alice, jack, "50")
    assert reasons(alice, "2026-12-20")["Dip"] == [COMPLETE]
    cooked(alice, made, "2025-12-29", 4)
    assert reasons(alice, "2026-12-20")["Dip"] == [COMPLETE, "Last rated 4 out of 5"]


@pytest.mark.parametrize("rating, second", [(4, "Last rated 4 out of 5"), (3, "Ready in 20 minutes")])
def test_a_liked_recipe_says_so_before_it_says_that_it_is_quick(platform, cooked, rating, second):
    alice = platform.register()
    count(alice, EGG, "50", "unit")
    for name in "ABC":
        lines = [eggs()] if name == "A" else [eggs(), butter("5")]
        cooked(alice, cook(alice, name, *lines, total_minutes=20), before(20), rating)
    # A has everything. B is the quick one and C, when it is liked, the favourite. One more is an item away.
    other = cook(alice, "D", eggs(), butter("5"), total_minutes=20)
    cooked(alice, other, before(20), rating)
    found = {each["kind"]: each["reasons"] for each in read(alice)}
    assert found["everything_here"] == [COMPLETE, second]
    assert found["one_missing"] == ["Only missing: Butter", second]


# Days and speed


@pytest.mark.parametrize("zone, moment, day, days", [
    ("America/New_York", "2026-03-08T04:30", "2026-03-10", 3), ("America/New_York", "2026-03-09T04:30", "2026-03-11", 2),
    ("America/New_York", "2026-11-01T04:30", "2026-11-03", 2), ("America/New_York", "2026-11-02T04:30", "2026-11-04", 3),
    ("Pacific/Kiritimati", "2026-12-10T10:30", THURSDAY, 13), ("UTC", "2026-12-10T10:30", THURSDAY, 14),
    ("Pacific/Pago_Pago", "2026-12-10T10:30", THURSDAY, 15), ("UTC", "2026-12-25T10:30", THURSDAY, 0)])
def test_purchases_are_counted_in_the_browsers_zone(platform, buy, zone, moment, day, days):
    alice = platform.register()
    buy(alice, EGG, moment)
    cook(alice, "Omelette", eggs())
    [idea] = read(alice, day, zone)
    bought = date.fromisoformat(before(days, day))
    named = f"{bought:%A}" if days < 7 else f"{bought:%B} {bought.day}"
    assert idea["kind"] == ("use_it_up" if 3 <= days <= 14 else "everything_here")
    assert idea["reasons"][0] == (f"Egg bought on {named}" if 3 <= days <= 14 else COMPLETE)


@pytest.mark.parametrize("zone, days", [("Pacific/Kiritimati", 27), ("UTC", 28), ("Pacific/Pago_Pago", 29)])
def test_cooks_are_counted_in_the_browsers_zone(platform, cooked, zone, days):
    alice = platform.register()
    cooked(alice, cook(alice, "Pie", butter("5"), rice("5")), "2026-11-26T10:30")
    found = read(alice, THURSDAY, zone)
    assert [each["reasons"][0] for each in found] == ([f"Last cooked on November {54 - days}"] if days >= 28 else [])
    assert ideas(alice, "2026-11-20", zone) == [], "A cook after the day counts as that day"


def test_the_number_of_queries_does_not_grow(platform, at, buy, cooked):
    alice = platform.register()
    counts, made = [], []
    for rounds in (1, 5):
        fill(platform, len(made) * 10, 3 * rounds, linked=True)
        for _ in range(rounds):
            number = len(made)
            food = prepared_food(alice, f"Broth {number}", operation=f"broth {number}")
            buy(alice, food, before(5), before(4), unit="g")
            soup = cook(alice, f"Soup {number}", butter("10"), some(f"Broth {number}", food, "1", "g"))
            cooked(alice, soup, before(30 + number), 4)
            planned(alice, soup, before(2), slot="lunch")
            dinner = meal(alice, [(soup, "1"), (soup, "2")], operation=f"meal {number}", name=f"Meal {number}")
            planned(alice, dinner, before(-2), slot="lunch")
            session = cooking(alice, soup, key=f"session {number}")
            link(alice, planned(alice, soup, before(1), slot="lunch"), key=f"{number}", session=session["id"])
            made.append(soup)
        with queries(platform) as statements:
            assert read(alice)
        counts.append(len(statements))
    assert counts[0] == counts[1] < 100


@pytest.mark.alone
def test_300_recipes_answer_in_time(platform, buy):
    """B11A-A42. The best of three reads, since other tests run beside this one."""
    alice = platform.register()
    fill(platform, 0, 300)
    recipes = alice.get("/api/recipes").json()["recipes"]
    for number in range(13):
        planned(alice, recipes[number], before(6 - number))
    buy(alice, EGG, *(before(days % 30) for days in range(300)))
    took = []
    for _ in range(3):
        started = time.perf_counter()
        assert len(read(alice)) == 5
        took.append(time.perf_counter() - started)
    print("best of three:", min(took))
    assert min(took) <= 3, took
