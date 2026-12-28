"""B11B: what to buy soon and why, what the household usually buys, and foods that typed items name.

Unless a test says otherwise, today is Thursday 24 December 2026 in UTC, whatever the server's clock says.
"""
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from fractions import Fraction
from itertools import combinations, count as numbers
import json
from pathlib import Path
import subprocess
import sys
import time

from hypothesis import given, settings, strategies as st
import pytest

from platform_app import food_merge_undo, shopping, stock, stock_settings
from tests.platform_fixtures import cook_session, dish_of, fail_after_write, meal, measurement, platform, race_writes, temporary_platform
from tests.test_platform_b09 import EGG, eggs, fill, queries, summary, unmatched
from tests.test_platform_b10a import finished, on_list
from tests.test_platform_b10b import again, purchase, undone
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food, presence, quantity_mode, recount, track
from tests.test_platform_e05a import archive, edit, everything
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, either, line, picked
from tests.test_platform_e07a import member
from tests.test_platform_e09b import Kitchen as Pizza, review
from tests.test_platform_h06 import cook_record, cooking, from_meal, leftovers, link, plan as plan_meal, record
from tests.test_platform_h07 import add, change as change_item, done, kitchen, listed, pair, post, remove, tick
from tests.test_platform_h09 import buy as put_in_stock, undo as undo_purchase

URL = "/api/shopping-offers"
WEDNESDAY, THURSDAY, FRIDAY, SATURDAY, SUNDAY = (f"2026-12-{day}" for day in range(23, 28))
RICE, LEMON, SALT = "food:jasmine-rice", "food:lemon", "food:salt"
NOTHING = {"buy_soon": [], "usual": [], "buy_too": [], "buy_too_truncated": False, "week": []}
keys = numbers()


def ask(client, today=THURSDAY, zone="UTC"):
    return client.get(URL, params={"today": today, "time_zone": zone})


def read(client, today=THURSDAY, zone="UTC"):
    response = ask(client, today, zone)
    assert response.status_code == 200, response.text
    return response.json()


def planned(client, made, day=FRIDAY, slot="dinner", **body):
    """Plan a recipe or a saved meal."""
    subject = {"recipe_id": made["id"]} if "revision_id" in made else {"meal_id": made["id"]}
    return plan_meal(client, f"plan {next(keys)}", **subject, planned_on=day, slot=slot, **body)


def soon(client, *when):
    """Each food to buy soon, with its status and the day it runs out."""
    return [(each["food"]["name"], each["status"], each["runs_out_on"]) for each in read(client, *when)["buy_soon"]]


def entry_of(client, food, *when):
    return next(each for each in read(client, *when)["buy_soon"] if each["food"]["id"] == food)


def usual(client, *when):
    return [(each["food"]["name"], each["purchase_day_count"]) for each in read(client, *when)["usual"]]


def week(client):
    """How each plan of the week stands, with what it misses and cannot tell."""
    return [(each["title"], each["status"], [one["name"] for one in each["missing"]], [one["text"] for one in each["unsure"]])
            for each in read(client)["week"]]


def rice(amount, unit="g"):
    return line(f"{amount} {unit} jasmine rice", choice("jasmine rice", RICE, amount, unit))


PART = [{"label": "Part", "yield": {"amount": "100", "unit": "g"}}]


def chosen_for(made, *path, **choices):
    return {"path": [*path], "revision_id": made["revision_id"], "output_id": made["document"]["outputs"][0]["id"], **choices}


def links_of(made):
    return [each["id"] for each in made["document"]["components"]]


def scopes(client, session):
    """The IDs of the dishes and linked recipes that a cook session makes."""
    dishes = client.get(f"/api/cook-sessions/{session['id']}").json()["snapshot"]["dishes"]
    return [found for dish in dishes for found in (dish["dish_id"], *(batch["batch_id"] for batch in dish["batches"]))]


def change(client, food, action, amount=None, unit="unit", version=None, **fields):
    """A change of stock by hand, against the balance as it is now, or as it was at this version."""
    if version is None:
        listed = client.get("/api/stock", params={"view": "all"}).json()["foods"]
        held = [row for each in listed if each["id"] == food for row in each["balances"] if row["unit"] == ("presence" if "presence" in fields else unit)]
        version = held[0]["version"] if held else 0
    wanted = {"amount": amount, "unit": unit} if amount is not None else {"unit": unit} if "presence" not in fields else {}
    response = client.post("/api/stock/change", json={
        "operation_id": f"change {next(keys)}", "food_id": food, "action": action, "version": version, **wanted, **fields})
    assert response.status_code == 200, response.text
    return response.json()


def undo(client, food, unit="unit"):
    """Undo the last change of a food."""
    last = client.get(f"/api/stock/history/{food}").json()["changes"][0]
    return change(client, food, "reverse", unit=unit, reverse_id=last["id"])


@pytest.fixture
def at(monkeypatch):
    """Sets the server's clock for changes of stock. Without a time it is noon."""
    def set_to(moment):
        fixed = datetime.fromisoformat(moment if "T" in moment else moment + "T12:00").replace(tzinfo=timezone.utc)

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed.astimezone(tz)

        for module in (stock, stock_settings, food_merge_undo):
            monkeypatch.setattr(module, "datetime", Clock)
    return set_to


@pytest.fixture
def buy(at):
    """Puts one of a food in stock by hand on each of these days."""
    def put(client, food, *days, amount="1", unit="unit"):
        version = None
        for day in days:
            at(day)
            version = change(client, food, "add", amount, unit, version)["version"]
    return put


# What the week needs


def test_two_dinners_share_the_stock_once(platform):
    alice = platform.register()
    count(alice, EGG, "4", "unit")
    rice, toast = cook(alice, "Egg fried rice", eggs("3 eggs", "3")), cook(alice, "Egg toast", eggs("3 eggs", "3"))
    first, second = planned(alice, toast, slot="lunch"), planned(alice, rice)
    [entry] = read(alice)["buy_soon"]
    assert (entry["food"]["name"], entry["status"], entry["runs_out_on"]) == ("Egg", "short", FRIDAY)
    assert entry["reason"] == "Not enough for Egg fried rice on Friday"
    assert [(each["amount"], each["unit"]) for each in entry["left"]] == [("4", "unit")]
    assert entry["needed"] == [{"amount": "6", "unit": "unit", "estimated": False}]
    assert [each["id"] for each in entry["planned_meals"]] == [first["id"], second["id"]]


# Each case has a household of its own and several saves, so it tries fewer than usual.
@pytest.mark.long
@settings(max_examples=40)
@given(asked=st.lists(st.integers(1, 6), min_size=2, max_size=4), spare=st.integers(-6, 2))
def test_plans_never_take_more_than_there_is(tmp_path_factory, asked, spare):
    """Eggs are short on the first day that needs more than there are, and used up when the plans need them all."""
    held, days = max(sum(asked) + spare, 1), (THURSDAY, FRIDAY, SATURDAY, SUNDAY)
    with temporary_platform(tmp_path_factory.getbasetemp()) as platform:
        alice = platform.register()
        count(alice, EGG, str(held), "unit")
        for day, amount in zip(days, asked):
            planned(alice, cook(alice, f"{amount} eggs", eggs(f"{amount} eggs", str(amount))), day)
        found = read(alice)["buy_soon"]
    late = next((day for at, day in enumerate(days[:len(asked)], 1) if sum(asked[:at]) > held), None)
    if late:
        [entry] = found
        assert (entry["status"], entry["runs_out_on"]) == ("short", late)
        assert entry["needed"] == [{"amount": str(sum(asked)), "unit": "unit", "estimated": False}]
    else:
        assert [each["status"] for each in found] == (["used_up"] if held == sum(asked) else [])


def test_later_plans_take_what_is_left(platform):
    alice = platform.register()
    count(alice, BUTTER, "100")
    quantity_mode(alice, OIL)
    count(alice, OIL, "100")
    planned(alice, cook(alice, "Pie", butter("100")), THURSDAY)
    planned(alice, cook(alice, "Bake", either("100")), FRIDAY)
    assert soon(alice) == [("Butter", "used_up", THURSDAY), ("Olive oil", "used_up", FRIDAY)]
    assert week(alice) == [("Pie", "ready", [], []), ("Bake", "ready", [], [])]


def test_prepared_stock_counts_once(platform):
    alice = platform.register()
    food = prepared_food(alice)
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": food}])
    pasta = cook(alice, "Pasta", components=[use(sauce, "100")])
    count(alice, food, "100")
    planned(alice, pasta, THURSDAY)
    planned(alice, pasta, FRIDAY)
    found = {each["food"]["id"]: each for each in read(alice)["buy_soon"]}
    assert found[BUTTER]["status"] == "short" and found[BUTTER]["runs_out_on"] == FRIDAY
    assert found[BUTTER]["needed"] == [{"amount": "50", "unit": "g", "estimated": False}]
    assert (found[food]["status"], found[food]["runs_out_on"]) == ("used_up", THURSDAY)


def test_ranges_and_optional_lines(platform):
    alice = platform.register()
    range_ = {"text": "2-3 eggs", "interpretation": {"requirements": [{"choices": [
        {"food": "egg", "food_id": EGG, "amount": {"min": "2", "max": "3", "unit": "unit"}}]}]}}
    made = cook(alice, "Omelette", range_)
    count(alice, EGG, "4", "unit")
    planned(alice, made, THURSDAY)
    planned(alice, made, FRIDAY)
    assert soon(alice) == [("Egg", "used_up", FRIDAY)]
    assert entry_of(alice, EGG)["needed"] == [{"amount": "4", "unit": "unit", "estimated": False}]
    count(alice, EGG, "5", "unit", operation="again", version=1)
    assert soon(alice) == []
    planned(alice, cook(alice, "Cake", {**eggs("3 eggs", "3"), "optional": True}), THURSDAY, slot="breakfast")
    assert soon(alice) == []


def test_the_reason_says_when_it_runs_out(platform):
    alice = platform.register()
    count(alice, RICE, "500")
    made = cook(alice, "Fried rice", rice("250"))
    planned(alice, made, THURSDAY)
    assert soon(alice) == []
    planned(alice, made, FRIDAY)
    found = entry_of(alice, RICE)
    assert (found["status"], found["reason"], found["runs_out_on"]) == ("used_up", "Enough for Friday, then out", FRIDAY)
    planned(alice, made, SATURDAY)
    planned(alice, made, SUNDAY)
    found = entry_of(alice, RICE)
    assert (found["status"], found["reason"], found["runs_out_on"]) == ("short", "Not enough for Fried rice on Saturday", SATURDAY)
    assert found["needed"] == [{"amount": "1000", "unit": "g", "estimated": False}] and len(found["planned_meals"]) == 4


def test_another_balance_is_still_something_left(platform):
    alice = platform.register()
    count(alice, RICE, "500")
    count(alice, RICE, "200", state="cooked")
    planned(alice, cook(alice, "Fried rice", rice("500")))
    assert soon(alice) == []


def test_the_week_is_seven_days(platform):
    alice = platform.register()
    made = [cook(alice, title, eggs()) for title in ("Before", "First", "Last", "After")]
    for each, day in zip(made, (WEDNESDAY, THURSDAY, "2026-12-30", "2026-12-31")):
        planned(alice, each, day)
    found = read(alice)
    assert [(each["title"], each["planned_on"]) for each in found["week"]] == [("First", THURSDAY), ("Last", "2026-12-30")]
    assert [each["title"] for each in found["buy_soon"][0]["planned_meals"]] == ["First", "Last"]


def test_leftovers_and_cooked_plans_need_nothing(platform):
    alice = platform.register()
    pie, cake = cook(alice, "Pie", butter("100")), cook(alice, "Cake", eggs())
    made = planned(alice, cake, THURSDAY)
    link(alice, made, record=cook_record(alice, cake)["id"])
    leftovers(alice, recipe_id=pie["id"])
    found = [("Cake", "nothing_needed", [], []), ("Pie", "nothing_needed", [], [])]
    assert week(alice) == found and soon(alice) == []
    archive(alice, pie)
    archive(alice, cake)
    assert week(alice) == found
    assert {each["food_count"] for each in read(alice)["week"]} == {0}


def test_a_new_household_gets_empty_lists(platform):
    assert read(platform.register()) == NOTHING


def test_reading_changes_nothing(platform):
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    planned(alice, cook(alice, "Cake", eggs("3 eggs", "3"), butter("100")))
    before = everything(platform)
    first = read(alice)
    assert [each["status"] for each in first["buy_soon"]] == ["short", "short"]
    assert read(alice) == first and everything(platform) == before


def test_a_plan_that_cannot_be_worked_out_is_named(platform):
    alice = platform.register()
    count(alice, EGG, "3", "unit")
    old = cook(alice, "Old", eggs("3 eggs", "3"))
    new = cook(alice, "New", eggs("3 eggs", "3"))
    planned(alice, old, THURSDAY)
    planned(alice, meal(alice, [(new, "1"), (old, "1")], name="Both", multiplier="1"), THURSDAY, slot="lunch")
    planned(alice, new, FRIDAY)
    archive(alice, old)
    found = read(alice)
    assert [(each["title"], each["status"], each["problem"], each["food_count"]) for each in found["week"]] == [
        ("Both", "not_worked_out", "recipe_archived", None), ("Old", "not_worked_out", "recipe_archived", None), ("New", "ready", None, 1)]
    assert all(each["reason"] for each in found["week"][:2]) and soon(alice) == [("Egg", "used_up", FRIDAY)]


def test_saved_choices_that_no_longer_fit_are_named(platform):
    alice = platform.register()
    made = cook(alice, "Bake", either("100"))
    quantity_mode(alice, OIL)
    count(alice, OIL, "100")
    dinner = meal(alice, [dish_of(made, selections=picked(made, 0, 1))], name="Dinner", multiplier="1")
    planned(alice, dinner)
    assert week(alice) == [("Dinner", "ready", [], [])] and soon(alice) == [("Olive oil", "used_up", FRIDAY)]
    edit(alice, made, ingredients=[butter("100")])
    [shown] = read(alice)["week"]
    assert (shown["status"], shown["problem"], shown["missing_count"]) == ("not_worked_out", "recipe_changed", None)


def test_a_saved_meal_counts_as_cook_would_start_it(platform):
    alice = platform.register()
    egg, pie = cook(alice, "Egg", eggs()), cook(alice, "Pie", butter("100"))
    dinner = meal(alice, [dish_of(egg, "1/2"), dish_of(pie, included=False)], name="Dinner", multiplier="2")
    planned(alice, dinner, scale="3")
    [entry] = read(alice)["buy_soon"]
    assert (entry["food"]["id"], entry["needed"]) == (EGG, [{"amount": "3", "unit": "unit", "estimated": False}])
    edit(alice, egg, ingredients=[eggs("4 eggs", "4")])
    assert entry_of(alice, EGG)["needed"] == [{"amount": "12", "unit": "unit", "estimated": False}]


def test_a_recorded_dish_does_not_count_twice(platform):
    alice = platform.register()
    soup, bread = cook(alice, "Soup", butter("100")), cook(alice, "Bread", eggs())
    dinner = meal(alice, [(soup, "1"), (bread, "1")], name="Dinner", multiplier="1")
    made = planned(alice, dinner)
    session = from_meal(alice, dinner)
    link(alice, made, session=session["id"])
    assert week(alice) == [("Dinner", "missing", ["Butter", "Egg"], [])]
    record(alice, session, dinner["dishes"][0]["id"])
    assert week(alice) == [("Dinner", "missing", ["Egg"], [])] and soon(alice) == [("Egg", "short", FRIDAY)]


def test_a_recorded_linked_recipe_does_not_count_twice(platform):
    alice = platform.register()
    sauce = cook(alice, "Sauce", butter("100"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}}])
    pasta = cook(alice, "Pasta", eggs(), components=[use(sauce, "100")])
    made = planned(alice, pasta)
    session = cooking(alice, pasta)
    link(alice, made, session=session["id"])
    assert {name for name, _, _ in soon(alice)} == {"Butter", "Egg"}
    batch = next(scope for scope in scopes(alice, session) if scope != "dish-0")
    record(alice, session, batch)
    assert week(alice) == [("Pasta", "missing", ["Egg"], [])] and soon(alice) == [("Egg", "short", FRIDAY)]


def test_each_plan_is_checked_alone(platform):
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    one, two = cook(alice, "Fried egg", eggs()), cook(alice, "Boiled egg", eggs(), butter("5"), unmatched())
    for made, scale in ((one, "1"), (one, "1"), (two, "2")):
        planned(alice, made, scale=scale)
    shown = read(alice)["week"]
    assert [each["status"] for each in shown] == ["ready", "ready", "missing"]
    for each, made, scale in zip(shown, (one, one, two), ("1", "1", "2")):
        alone = summary(alice, made, scale)
        assert {name: each[name] for name in ("status", "food_count", "missing_count", "unsure_count")} == {
            name: alone[name] for name in ("status", "food_count", "missing_count", "unsure_count")}
        assert [each["name"] for each in each["missing"]] == [each["name"] for each in alone["missing"]]
        assert [each["text"] for each in each["unsure"]] == [each["text"] for each in alone["unsure"]]


def test_dishes_of_a_meal_share_stock(platform):
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    one, two, plain = cook(alice, "Fried egg", eggs()), cook(alice, "Boiled egg", eggs()), cook(alice, "Water")
    planned(alice, meal(alice, [(one, "1"), (two, "1"), (plain, "1")], name="Brunch", multiplier="1"))
    [shown] = read(alice)["week"]
    assert (shown["status"], [each["name"] for each in shown["missing"]], shown["food_count"]) == ("missing", ["Egg"], 1)
    assert shown["unsure"] == [{"text": "Water"}]


def test_the_unsure_is_never_listed_as_short(platform):
    alice = platform.register()
    track(alice, OIL, "untracked")
    count(alice, BUTTER, "500")
    recount(alice, BUTTER)
    count(alice, RICE, "500")
    planned(alice, cook(alice, "Pie", butter("100"), line("10 g olive oil", choice("olive oil", OIL, "10")), rice("1", "cup")))
    assert soon(alice) == []
    [(_, status, missing, unsure)] = week(alice)
    assert (status, missing, len(unsure)) == ("unsure", [], 3)


# What ran out or is due


def test_out_ends_after_sixty_days(platform, at):
    alice = platform.register()
    at("2026-10-20")
    change(alice, LEMON, "add", "3")
    change(alice, LEMON, "add", "200", "g")
    change(alice, LEMON, "remove", "3")
    assert soon(alice, "2026-10-20") == []
    at("2026-10-25")
    change(alice, LEMON, "remove", "200", "g")
    assert [(each["status"], each["reason"]) for each in read(alice)["buy_soon"]] == [("out", "None left")]
    assert soon(alice, THURSDAY) == [("Lemon", "out", None)] and soon(alice, FRIDAY) == []


def test_only_running_out_starts_the_sixty_days(platform, at):
    alice = platform.register()
    at("2026-10-24")
    change(alice, LEMON, "add", "1")
    change(alice, LEMON, "remove", "1")
    at("2026-12-20")
    change(alice, LEMON, "recalibrate", "0")
    assert soon(alice) == []
    change(alice, LEMON, "add", "2")
    undo(alice, LEMON)
    assert soon(alice) == [], "It ran out in October, and what was undone never happened"
    change(alice, LEMON, "add", "1")
    change(alice, LEMON, "remove", "1")
    assert soon(alice) == [("Lemon", "out", None)]


def test_an_undone_first_purchase_is_not_out(platform):
    alice = platform.register()
    change(alice, LEMON, "add", "3")
    undo(alice, LEMON)
    assert soon(alice) == []
    change(alice, BUTTER, "recalibrate", "0", "g")
    assert soon(alice) == [("Butter", "out", None)]


def test_a_food_marked_out_is_out_for_sixty_days(platform, at):
    alice = platform.register()
    at("2026-10-25")
    for level in ("half", "out"):
        change(alice, SALT, "recalibrate", presence=level)
    assert soon(alice, THURSDAY) == [("Salt", "out", None)] and soon(alice, FRIDAY) == []
    at("2026-12-20")
    change(alice, SALT, "recalibrate", presence="out")
    assert soon(alice, FRIDAY) == []


def test_a_food_out_too_long_is_not_due(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-10-01", "2026-10-08", "2026-10-15")
    change(alice, LEMON, "remove", "3")
    assert soon(alice, "2026-12-14") == [("Lemon", "out", None)] and soon(alice, "2026-12-15") == []


def test_low_is_under_a_quarter(platform):
    alice = platform.register()
    count(alice, BUTTER, "400")
    change(alice, BUTTER, "remove", "300", "g")
    assert soon(alice) == []
    change(alice, BUTTER, "remove", "1", "g")
    [entry] = read(alice)["buy_soon"]
    assert (entry["status"], entry["reason"], entry["left"][0]["amount"], entry["left"][0]["level"]) == ("low", "Running low", "99", 99 / 400)
    change(alice, BUTTER, "recalibrate", "1", "unit")
    assert soon(alice) == [], "The highest level decides"
    presence(alice, SALT, "low")
    assert [(each["food"]["name"], each["presence"], each["left"]) for each in read(alice)["buy_soon"]] == [("Salt", "low", [])]


def test_an_uncounted_balance_says_nothing(platform):
    alice = platform.register()
    count(alice, BUTTER, "0")
    count(alice, BUTTER, "3", "unit")
    recount(alice, BUTTER)
    change(alice, BUTTER, "recalibrate", "0", "g")
    assert soon(alice) == []


def test_a_balance_that_needs_a_count_comes_last(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-12-01", "2026-12-02", "2026-12-03")
    change(alice, LEMON, "add", "200", "g")
    recount(alice, LEMON)
    change(alice, LEMON, "recalibrate", "0")
    [entry] = read(alice)["buy_soon"]
    assert (entry["status"], [(each["amount"], each["unit"], each["level"]) for each in entry["left"]]) == (
        "due", [("0", "unit", 0), (None, "g", None)])


def test_due_starts_on_the_day_of_the_median_gap(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-12-01", "2026-12-08")
    assert soon(alice, "2027-06-01") == [], "Two days are no habit"
    buy(alice, LEMON, "2026-12-16")
    assert soon(alice, WEDNESDAY) == []
    [entry] = read(alice)["buy_soon"]
    assert (entry["status"], entry["reason"]) == ("due", "You buy it about every 8 days. Last bought 8 days ago")
    assert entry_of(alice, LEMON, FRIDAY)["reason"] == "You buy it about every 8 days. Last bought 9 days ago"
    assert soon(alice, "2029-01-01") == [("Lemon", "due", None)]


def test_a_daily_habit_reads_well(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-12-21", "2026-12-22", WEDNESDAY)
    assert entry_of(alice, LEMON)["reason"] == "You buy it about every day. Last bought 1 day ago"
    assert soon(alice, WEDNESDAY) == []


def test_each_food_is_listed_once_in_order(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-12-01", "2026-12-02", "2026-12-03")
    for food in (BUTTER, EGG):
        count(alice, food, "0", "g" if food == BUTTER else "unit")
    presence(alice, SALT, "low")
    count(alice, RICE, "100")
    planned(alice, cook(alice, "Rice", rice("100")), FRIDAY)
    planned(alice, cook(alice, "Cake", eggs()), SATURDAY)
    assert soon(alice) == [("Jasmine rice", "used_up", FRIDAY), ("Egg", "short", SATURDAY), ("Butter", "out", None),
                           ("Salt", "low", None), ("Lemon", "due", None)]


def test_an_entry_says_what_is_left_and_needed(platform):
    alice = platform.register()
    count(alice, BUTTER, "400")
    change(alice, BUTTER, "remove", "350", "g")
    count(alice, BUTTER, "2", "unit", state="cold")
    made = planned(alice, cook(alice, "Pie", butter("20"), {**line("some butter", {"food": "butter", "food_id": BUTTER, "amount": {"kind": "unspecified"}})}))
    [entry] = [each for each in read(alice)["buy_soon"]] or [None]
    assert entry is None, "The cold one is full"
    change(alice, BUTTER, "remove", "2", "unit", state="cold")
    entry = entry_of(alice, BUTTER)
    assert entry["status"] == "low" and entry["food"]["category"] == {"id": "category:dairy", "name": "Dairy"}
    assert entry["left"] == [
        {"amount": "50", "unit": "g", "state": "", "basis": "", "estimated": False, "level": 0.125},
        {"amount": "0", "unit": "unit", "state": "cold", "basis": "", "estimated": False, "level": 0}]
    assert entry["needed"] == [{"amount": "20", "unit": "g", "estimated": False}]
    assert entry["planned_meals"] == [{"id": made["id"], "title": "Pie", "planned_on": FRIDAY}]


# Purchases and usual items


def test_usual_needs_three_days_in_ninety(platform, buy):
    alice = platform.register()
    first = date(2026, 12, 24) - timedelta(89)
    buy(alice, LEMON, first.isoformat(), "2026-10-10", "2026-12-24T09:00", "2026-12-24T10:00")
    change(alice, LEMON, "remove", "3")
    assert usual(alice) == [("Lemon", 3)] and usual(alice, FRIDAY) == []
    buy(alice, EGG, "2026-12-20", "2026-12-21", "2026-12-22", WEDNESDAY)
    change(alice, EGG, "remove", "4")
    assert usual(alice) == [("Egg", 4), ("Lemon", 3)]


@pytest.mark.parametrize("used, offered", [("50", False), ("51", True)])
def test_half_a_bar_is_plentiful(platform, buy, used, offered):
    alice = platform.register()
    for day, gone in (("2026-12-20", "100"), ("2026-12-21", "100"), ("2026-12-22", used)):
        buy(alice, LEMON, day, amount="100")
        change(alice, LEMON, "remove", gone)
    assert usual(alice) == ([("Lemon", 3)] if offered else [])


@pytest.mark.parametrize("level, listed", [("available", False), ("full", False), ("half", True), ("low", True), ("unknown", True)])
def test_usual_leaves_out_plenty(platform, at, level, listed):
    alice = platform.register()
    for day in ("2026-12-20", "2026-12-21", "2026-12-22"):
        at(day)
        change(alice, SALT, "add", unit="presence")
    change(alice, SALT, "recalibrate", presence=level)
    assert usual(alice) == ([("Salt", 3)] if listed else [])


def test_untracked_foods_are_not_offered(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-12-01", "2026-12-02", "2026-12-03")
    change(alice, LEMON, "remove", "3")
    assert usual(alice) == [("Lemon", 3)] and soon(alice) == [("Lemon", "out", None)]
    for mode in ("untracked", "always"):
        track(alice, LEMON, mode)
        found = read(alice)
        assert (found["buy_soon"], found["usual"]) == ([], [])


def test_only_the_way_it_is_tracked_now_counts(platform):
    alice = platform.register()
    presence(alice, SALT, "out")
    assert soon(alice) == [("Salt", "out", None)]
    quantity_mode(alice, SALT)
    assert soon(alice) == []
    count(alice, SALT, "500")
    assert soon(alice) == []


def test_what_counts_as_a_purchase(platform, at):
    alice = platform.register()
    at("2026-12-20")
    [lemons] = add(alice, {"name": "lemons", "food_id": LEMON, "amount": "2", "unit": "unit"}, key="first")
    put_in_stock(alice, lemons, key="receive first")
    at("2026-12-21")
    change(alice, LEMON, "add", "1")
    at("2026-12-22")
    change(alice, LEMON, "recalibrate", "9")
    change(alice, LEMON, "add", "1")
    undo(alice, LEMON)
    change(alice, LEMON, "remove", "9")
    assert usual(alice) == []
    at(WEDNESDAY)
    change(alice, LEMON, "add", "1")
    change(alice, LEMON, "remove", "1")
    assert usual(alice) == [("Lemon", 3)]


def test_an_undone_shopping_trip_is_no_purchase(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-12-20", "2026-12-21")
    [lemons] = add(alice, {"name": "lemons", "food_id": LEMON, "amount": "2", "unit": "unit"})
    change(alice, LEMON, "remove", "2")
    purchase = put_in_stock(alice, lemons)
    assert usual(alice) == []
    done(undo_purchase(alice, purchase))
    done(remove(alice, listed(alice)["items"][0]))
    buy(alice, LEMON, "2026-12-22")
    change(alice, LEMON, "remove", "1")
    assert usual(alice) == [("Lemon", 3)]


def test_merged_foods_count_as_one(kitchen, pair, buy):
    alice, (garden, market) = kitchen.client, pair
    buy(alice, garden, "2026-12-01", "2026-12-08", unit="g")
    buy(alice, market, "2026-12-08", "2026-12-16", unit="g")
    change(alice, garden, "remove", "2", "g")
    change(alice, market, "remove", "2", "g")
    assert usual(alice) == [] and [status for _, status, _ in soon(alice, WEDNESDAY)] == ["out", "out"]
    merge = kitchen.merge(garden, market)
    name = kitchen.name(market)
    assert usual(alice) == [(name, 3)] and soon(alice) == [(name, "out", None)]
    [item] = add(alice, {"name": "Something green", "food_id": garden})
    assert read(alice) == NOTHING
    done(remove(alice, item))
    kitchen.part(merge)
    assert usual(alice) == [] and [status for _, status, _ in soon(alice)] == ["out", "out"]


def test_a_merged_food_ran_out_when_both_had(kitchen, pair, at):
    alice, (garden, market) = kitchen.client, pair
    at("2026-10-01")
    change(alice, garden, "add", "5", "g")
    change(alice, garden, "remove", "5", "g")
    change(alice, market, "add", "5", "g")
    at("2026-12-01")
    change(alice, market, "remove", "5", "g")
    kitchen.merge(garden, market)
    assert soon(alice) == [(kitchen.name(market), "out", None)]


def test_leftovers_are_not_offered(platform):
    alice = platform.register()
    pizza = Pizza(alice)
    pizza.record(pizza.keep())
    dough = alice.get("/api/stock").json()["foods"]
    name = next(each["name"] for each in dough if each["id"] == pizza.food)
    held = {each["id"]: each["balances"] for each in dough}[pizza.food]
    assert held and name not in [found for found, *_ in soon(alice)]
    change(alice, pizza.food, "remove", str(int(held[0]["value"]) - 1), "g")
    assert name not in [found for found, *_ in soon(alice)]
    planned(alice, cook(alice, "Bread", line("1 g dough", choice("dough", pizza.food, "1"))))
    assert name not in [found for found, *_ in soon(alice)], "The week uses up the last of it"
    change(alice, pizza.food, "remove", "1", "g")
    assert (name, "short", FRIDAY) in soon(alice)


def test_food_on_the_list_is_not_offered(platform, buy):
    alice = platform.register()
    buy(alice, LEMON, "2026-12-20", "2026-12-21", "2026-12-22")
    change(alice, LEMON, "remove", "3")
    for title in ("Lemon tart", "Lemonade"):
        planned(alice, cook(alice, title, line("1 lemon", choice("lemon", LEMON, "1", "unit"))))
    found = read(alice)
    assert [[each["food"]["id"] for each in found[part]] for part in ("buy_soon", "usual", "buy_too")] == [[LEMON]] * 3
    assert found["buy_too"][0]["recipes"] == sorted(found["buy_too"][0]["recipes"], key=lambda each: each["title"]) and [
        each["title"] for each in found["buy_too"][0]["recipes"]] == ["Lemon tart", "Lemonade"]
    gone = {**NOTHING, "week": found["week"]}
    for number, item in enumerate(({"name": "Something", "food_id": LEMON}, {"name": "LEMONS", "food_id": None})):
        [saved] = add(alice, item, key=f"add {number}")
        assert read(alice) == gone and [each["missing"] for each in gone["week"]] == [[{"food_id": LEMON, "name": "Lemon"}]] * 2
        saved = done(tick(alice, saved, key=f"tick {number}"))
        assert read(alice) == gone, "A ticked item is still to be received"
        done(remove(alice, saved, key=f"remove {number}"))
        assert read(alice) == found
    add(alice, {"name": "Lemon juice", "food_id": None}, key="other")
    assert read(alice) == found


def test_buy_too_needs_two_recipes(platform):
    alice = platform.register()
    cook(alice, "Zesty tart", eggs())
    assert read(alice)["buy_too"] == []
    cook(alice, "Apple tart", eggs())
    cook(alice, "Unsure tart", eggs(), unmatched())
    cook(alice, "Two things", eggs(), butter("5"))
    [found] = read(alice)["buy_too"]
    assert (found["food"]["name"], [each["title"] for each in found["recipes"]]) == ("Egg", ["Apple tart", "Zesty tart"])
    others = [("lemon", LEMON), ("jasmine rice", RICE), ("butter", BUTTER)]
    for name, food in others:
        for number in range(3 if food == RICE else 2):
            cook(alice, f"{name} {number}", line(f"1 {name}", choice(name, food, "1", "unit")))
    found = read(alice)
    assert ([each["food"]["name"] for each in found["buy_too"]], found["buy_too_truncated"]) == (["Jasmine rice", "Butter", "Egg"], True)


# Days, time and households


@pytest.mark.parametrize("zone, today, moment, days", [
    ("Pacific/Kiritimati", FRIDAY, "2026-12-24T10:30", 0), ("UTC", FRIDAY, "2026-12-24T10:30", 1),
    ("Pacific/Pago_Pago", FRIDAY, "2026-12-24T10:30", 2), ("UTC", THURSDAY, "2026-12-26T10:30", 0),
    ("America/New_York", "2026-03-10", "2026-03-08T04:30", 3), ("America/New_York", "2026-03-10", "2026-03-09T04:30", 1),
    ("America/New_York", "2026-11-03", "2026-11-01T04:30", 2), ("America/New_York", "2026-11-03", "2026-11-02T04:30", 2)])
def test_days_are_counted_in_the_browsers_zone(platform, buy, zone, today, moment, days):
    alice = platform.register()
    last = date.fromisoformat(today) - timedelta(days)
    earlier = [(last - timedelta(gap)).isoformat() + "T18:00" for gap in (2, 1)] if days < 2 or zone != "UTC" else []
    buy(alice, LEMON, *earlier, moment)
    found = read(alice, today, zone)
    if days:
        assert found["buy_soon"][0]["reason"] == f"You buy it about every day. Last bought {days} day{'s' if days > 1 else ''} ago"
    else:
        assert found["buy_soon"] == [] and not found["usual"]


def test_the_number_of_queries_does_not_grow(platform):
    alice = platform.register()
    counts, made = [], []
    for rounds in (1, 5):
        fill(platform, len(made) * 10, 3 * rounds, linked=True)
        for _ in range(rounds):
            number = len(made)
            food = prepared_food(alice, f"Broth {number}", operation=f"broth {number}")
            for _ in range(3):
                change(alice, food, "add", "1", "g")
            sauce = cook(alice, f"Sauce {number}", butter("10"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}}])
            soup = cook(alice, f"Soup {number}", either("10"), components=[use(sauce, "50")])
            dinner = meal(alice, [(soup, "1"), (soup, "2")], operation=f"meal {number}", name=f"Meal {number}")
            edit(alice, soup, operation=f"edit {number}", title=f"Soup {number}, better")
            planned(alice, soup, slot="lunch")
            planned(alice, dinner, slot="lunch")
            other = meal(alice, [(sauce, "1")], operation=f"other {number}", name=f"Sauces {number}")
            session = from_meal(alice, other, key=f"cook meal {number}")
            link(alice, planned(alice, other, SATURDAY), key=f"meal {number}", session=session["id"])
            session = cooking(alice, sauce, key=f"cook {number}")
            link(alice, planned(alice, sauce, SUNDAY), key=f"{number}", session=session["id"])
            made.append(soup)
        with queries(platform) as statements:
            assert len(read(alice)["week"]) == 4 * len(made)
        counts.append(len(statements))
    assert counts[0] == counts[1] < 100


@pytest.mark.alone
def test_a_full_week_answers_in_time(platform):
    """B11B-A17. The best of three reads."""
    alice = platform.register()
    fill(platform, 0, 300)
    recipes = alice.get("/api/recipes").json()["recipes"][:21]
    for number, made in enumerate(recipes):
        planned(alice, made, (date(2026, 12, 24) + timedelta(number // 3)).isoformat(), ("breakfast", "lunch", "dinner")[number % 3])
    took = []
    for _ in range(3):
        started = time.perf_counter()
        shown = read(alice)
        took.append(time.perf_counter() - started)
        assert len(shown["week"]) == 21
    print("best of three:", min(took))
    assert min(took) <= 3, took


def test_only_the_household_reads(platform, buy):
    alice, bob = platform.register(), platform.register("bob")
    buy(bob, LEMON, "2026-12-20", "2026-12-21", "2026-12-22")
    change(bob, LEMON, "remove", "3")
    for title in ("One", "Two"):
        planned(bob, cook(bob, title, eggs()))
    found = read(bob)
    assert [len(found[part]) for part in ("buy_soon", "usual", "buy_too", "week")] == [2, 1, 1, 2]
    assert read(alice) == NOTHING
    add(alice, {"name": "Lemon", "food_id": LEMON})
    assert read(bob) == found
    assert read(member(platform, "cara")) == read(alice)
    with platform.client() as stranger:
        assert ask(stranger).status_code == 401


def test_invalid_input_is_refused(platform):
    alice = platform.register()
    good = {"today": THURSDAY, "time_zone": "UTC"}
    for wrong in ({"today": None}, {"today": "2026-02-30"}, {"today": "20261224"}, {"time_zone": None}, {"time_zone": "Mars/Olympus"}):
        response = alice.get(URL, params={name: value for name, value in {**good, **wrong}.items() if value})
        assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_request"), wrong


def test_levels_are_those_of_the_stock_list(platform):
    alice = platform.register()
    count(alice, BUTTER, "300")
    change(alice, BUTTER, "remove", "240", "g")
    [entry], [food] = read(alice)["buy_soon"], [each for each in alice.get("/api/stock").json()["foods"] if each["id"] == BUTTER]
    assert [each["level"] for each in entry["left"]] == [each["level"] for each in food["balances"]] == [0.2]


# Adding to the list


def as_added(item):
    return (item["food"] and item["food"]["name"], *(item[name] for name in ("amount", "unit", "package_size", "packages")))


EMPTY = (None,) * 5


@pytest.mark.parametrize("text, expected", [
    ("2 lemons", ("Lemon", "2", "unit", None, None)), ("a dozen eggs", ("Egg", "1", "dozen", None, None)),
    ("1.5 kg potatoes", ("Potato", "3/2", "kg", None, None)), ("milk", ("Milk", None, None, None, None)),
    ("2 14-oz cans diced tomatoes", ("Canned diced tomatoes", None, "oz", "14", 2)),
    ("2-3 lemons", ("Lemon", None, None, None, None)), ("about 2 lb potatoes", ("Potato", None, None, None, None)),
    ("2 lemons, organic", ("Lemon", "2", "unit", None, None)),
    *((text, EMPTY) for text in ("butter, plus 2 eggs", "100 g butter, plus 200 g butter", "milk or cream", "salt and pepper",
                                 "2 dragon fruit", "2 lemons for Friday", "Milk\u200b\u0000" * 9, "((", "0 lemons", "x" * 300))])
def test_a_typed_item_gets_its_food(platform, text, expected):
    alice = platform.register()
    [item] = add(alice, text)
    assert (item["name"], as_added(item), item["added_from"]) == (text, expected, "typed")
    assert not item["food_edited"] and not item["amount_edited"] and not item["uncertain"]
    assert listed(alice)["items"] == [item]


def test_what_was_sent_stays(platform):
    alice = platform.register()
    items = add(alice, {"name": "2 lemons", "amount": "5"}, {"name": "2 lemons", "amount": None}, {"name": "2 lemons", "unit": "bag"},
                {"name": "2 lemons", "packages": None}, {"name": "2 lemons", "food_id": None}, {"name": "2 lemons", "food_id": EGG})
    assert [as_added(item) for item in items] == [
        ("Lemon", "5", None, None, None), ("Lemon", None, None, None, None), ("Lemon", None, "bag", None, None),
        ("Lemon", None, None, None, None), EMPTY, ("Egg", None, None, None, None)]


def test_a_cleared_food_stays_away(platform):
    alice = platform.register()
    [item] = add(alice, "2 lemons")
    item = done(change_item(alice, item, food_id=None))
    item = done(change_item(alice, item, "rename", name="3 lemons"))
    item = done(tick(alice, item))
    purchase = done(alice.post("/api/shopping-list/receive", json={"operation_id": "receive", "items": [
        {"id": item["id"], "version": item["version"]}]}))["received_purchase_id"]
    if purchase:
        done(undo_purchase(alice, purchase))
    assert [(each["name"], each["food"]) for each in listed(alice)["items"]] == [("3 lemons", None)]


def test_a_typed_item_can_be_received(platform):
    alice = platform.register()
    [item] = add(alice, "2 lemons")
    put_in_stock(alice, item)
    [food] = [each for each in alice.get("/api/stock").json()["foods"] if each["id"] == LEMON]
    assert [(row["value"], row["unit"]) for row in food["balances"]] == [("2", "unit")]


def test_an_item_keeps_the_offer_it_came_from(platform):
    alice = platform.register()
    sent = [{"name": "2 lemons", "food_id": LEMON, "added_from": reason} for reason in ("buy_soon", "usual", "buy_too", "typed")]
    items = add(alice, *sent, "2 lemons")
    assert [item["added_from"] for item in items] == ["buy_soon", "usual", "buy_too", "typed", "typed"] and listed(alice)["items"] == items
    assert [as_added(item)[1] for item in items] == [None] * 4 + ["2"]
    for wrong in ("recipe", "ran_out", "other", None):
        assert post(alice, {"name": "Lemon", "food_id": LEMON, "added_from": wrong}, key="wrong").status_code == 422
    for reason in ("buy_soon", "usual", "buy_too"):
        for food in ({}, {"food_id": None}):
            response = post(alice, "Tea", {"name": "Lemon", "added_from": reason, **food}, key="wrong")
            assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_request")
    assert listed(alice)["items"] == items


def observed(platform):
    with platform.app.state.engine.connect() as c:
        return [each for each in (json.loads(row[0]) for row in c.exec_driver_sql("SELECT envelope FROM observations ORDER BY rowid"))
                if each["action"].startswith("shopping.")]


def new_food(client, name, approved=True):
    made = done(client.post("/api/catalog/foods", json={"operation_id": "food " + name, "name": name, "form": ""}), 201)
    if approved:
        done(client.post(f"/api/catalog/foods/{made['id']}/approve", json={"operation_id": "approve " + name}))
    return made


def test_a_repeated_add_is_stored_once(platform):
    alice = platform.register()
    first = add(alice, "2 dragon fruit", {"name": "Lemon", "food_id": LEMON, "added_from": "usual"})
    new_food(alice, "Dragon fruit")
    assert add(alice, "2 dragon fruit", {"name": "Lemon", "food_id": LEMON, "added_from": "usual"}) == first
    for other in ({"name": "2 dragon fruit", "food_id": None}, {"name": "Lemon", "food_id": LEMON, "added_from": "buy_soon"}):
        response = post(alice, *(["2 dragon fruit"] if "added_from" in other else []), other)
        assert (response.status_code, response.json()["detail"]["code"]) == (409, "key_reused")
    events = observed(platform)
    assert [json.loads(each["result"])["added_from"] for each in events] == ["typed", "usual"]
    assert as_added(add(alice, "2 dragon fruit", key="later")[0])[:2] == ("Dragon fruit", "2")


def test_a_retry_reads_no_line_again(platform, monkeypatch):
    alice = platform.register()
    first = add(alice, "2 lemons")

    def broken(text):
        raise AssertionError(text)

    monkeypatch.setattr(shopping, "read_line", broken)
    assert add(alice, "2 lemons") == first


def test_two_devices_add_a_typed_item_once(platform):
    alice = platform.register()
    left, right = race_writes(platform.app.state.engine, lambda: post(alice, "2 lemons"), lambda: post(alice, "2 lemons"))
    assert done(left, 201) == done(right, 201) == {"items": listed(alice)["items"]} and len(observed(platform)) == 1


def test_a_failed_add_leaves_nothing(platform):
    alice = platform.register()
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        add(alice, "2 lemons", "3 eggs")
    assert everything(platform) == before
    assert [as_added(item)[0] for item in add(alice, "2 lemons", "3 eggs")] == ["Lemon", "Egg"]
    assert len(observed(platform)) == 2


def test_what_the_app_found_is_no_choice_of_the_cook(platform):
    alice = platform.register()
    add(alice, "2 lemons", "2 14-oz cans diced tomatoes", "Tea leaves for Friday", {"name": "2 lemons", "food_id": LEMON})
    found, canned, nothing, chosen = observed(platform)
    sent = {"food_id": None, "amount": None, "unit": None, "package_size": None, "packages": None, "added_from": "typed"}
    assert json.loads(found["result"]) == json.loads(canned["result"]) == json.loads(nothing["result"]) == sent
    assert json.loads(found["context"]["found"]) == {"food_id": LEMON, "amount": "2", "unit": "unit", "package_size": None, "packages": None}
    assert json.loads(canned["context"]["found"])["packages"] == 2 and nothing["context"] is None and chosen["context"] is None
    assert json.loads(chosen["result"]) == {**sent, "food_id": LEMON}


def test_reading_a_typed_line_holds_no_lock(platform, monkeypatch):
    alice, mia = platform.register(), member(platform)
    read_line, saved = shopping.read_line, []

    def slowly(text):
        saved.append(add(mia, {"name": "Tea", "food_id": None}, key=f"meanwhile {len(saved)}"))
        return read_line(text)

    monkeypatch.setattr(shopping, "read_line", slowly)
    assert as_added(add(alice, "2 lemons")[0])[0] == "Lemon" and len(saved) == 1


def test_only_foods_of_the_household_match(platform):
    alice, bob = platform.register(), platform.register("bob")
    theirs = new_food(bob, "Dragon fruit")
    new_food(alice, "Pitahaya", approved=False)
    assert [as_added(item) for item in add(alice, "2 dragon fruit", "2 pitahaya")] == [EMPTY, EMPTY]
    response = post(alice, "Tea", {"name": "Fruit", "food_id": theirs["id"], "added_from": "usual"}, key="theirs")
    assert response.status_code == 404 and len(listed(alice)["items"]) == 2
    with platform.client() as stranger:
        assert post(stranger, "2 lemons").status_code == 401


def test_amounts_that_cannot_be_calculated_are_named(platform):
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    fried = cook(alice, "Fried egg", eggs())
    feast = meal(alice, [(fried, "1")], name="Feast", multiplier="1")
    planned(alice, feast, THURSDAY, scale="2")
    done(alice.put(f"/api/meals/{feast['id']}", json={
        "operation_id": "more", "version": feast["version"], "name": "Feast", "multiplier": "1000", "dishes": feast["dishes"]}))
    planned(alice, fried, FRIDAY)
    shown = read(alice)["week"]
    assert [(each["title"], each["status"], each["problem"]) for each in shown] == [
        ("Feast", "not_worked_out", "cannot_calculate"), ("Fried egg", "ready", None)]
    assert soon(alice) == [("Egg", "used_up", FRIDAY)]


def test_plans_of_a_day_take_stock_in_their_order(platform):
    alice = platform.register()
    count(alice, EGG, "3", "unit")
    one, two = cook(alice, "First", eggs("3 eggs", "3")), cook(alice, "Second", eggs())
    planned(alice, one, slot="dinner")
    planned(alice, two, slot="dinner")
    planned(alice, two, slot="snack")
    planned(alice, two, slot="breakfast")
    titles = [each["title"] for each in read(alice)["week"]]
    assert titles[0] == "Second" and entry_of(alice, EGG)["reason"] == "Not enough for First on Friday"


@pytest.mark.parametrize("roughly", [False, True])
def test_a_need_is_said_in_the_unit_of_stock(platform, roughly):
    alice = platform.register()
    flour = {"id": prepared_food(alice, "Fixture flour"), "name": "Fixture flour"}
    measurement(alice, flour, to_amount={"value": "120", "unit": "g", "approximate": roughly})
    count(alice, flour["id"], "300")
    made = cook(alice, "Bread", line("2 cups fixture flour", choice("Fixture flour", flour["id"], "2", "cup")), convention="metric")
    dinner = meal(alice, [dish_of(made, selections=picked(made, 0, 0, measurement_context="level"))], multiplier="1")
    planned(alice, dinner)
    planned(alice, dinner)
    entry = entry_of(alice, flour["id"])
    assert (entry["status"], entry["left"][0]["unit"], entry["needed"]) == (
        "short", "g", [{"amount": "480", "unit": "g", "estimated": roughly}])


def test_what_a_cook_kept_is_for_others(platform):
    alice = platform.register()
    pizza = Pizza(alice)  # 1 kg of dough from 700 g flour: 400 g for the pizza and 600 g extra.
    link(alice, planned(alice, pizza.pizza, THURSDAY), session=pizza.session["id"])
    pizza.record(pizza.keep())
    assert pizza.stock() == ("300", "600")
    planned(alice, cook(alice, "Calzone", components=[use(pizza.dough, "700")]))
    assert soon(alice) == [], "The calzone takes the 600 g, and 70 g of 300 g flour for the rest"


@pytest.mark.parametrize("levels", [False, True])
def test_an_undone_merge_starts_no_new_sixty_days(kitchen, pair, at, levels):
    alice, (garden, market) = kitchen.client, pair
    at("2026-09-01")
    if levels:
        for food in pair:
            track(alice, food, "presence")
        change(alice, market, "recalibrate", presence="out")
    else:
        change(alice, market, "add", "5", "g")
        change(alice, market, "remove", "5", "g")
    at("2026-12-01")
    change(alice, garden, "recalibrate", **({"presence": "available"} if levels else {"amount": "5", "unit": "g"}))
    assert soon(alice) == []
    at(WEDNESDAY)
    kitchen.part(kitchen.merge(garden, market))
    assert soon(alice) == []


def test_a_recorded_dish_does_not_stop_the_rest(platform):
    alice = platform.register()
    soup, bread = cook(alice, "Soup", butter("100")), cook(alice, "Bread", eggs())
    dinner = meal(alice, [(soup, "1"), (bread, "1")], name="Dinner", multiplier="1")
    session = from_meal(alice, dinner)
    link(alice, planned(alice, dinner), session=session["id"])
    record(alice, session, dinner["dishes"][0]["id"])
    archive(alice, soup)
    assert week(alice) == [("Dinner", "missing", ["Egg"], [])] and soon(alice) == [("Egg", "short", FRIDAY)]


@pytest.mark.parametrize("text", ["99999999999999999999 14-oz cans diced tomatoes", "2000000 14-oz cans diced tomatoes", "99999999999999999999 lemons"])
def test_a_typed_amount_past_the_limits_is_left_out(platform, text):
    [item] = add(platform.register(), text)
    assert item["name"] == text and as_added(item)[0] and as_added(item)[1:] == (None,) * 4


def test_linked_recipes_count_at_every_depth(platform):
    alice = platform.register()
    count(alice, BUTTER, "100")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}}])
    pasta = cook(alice, "Pasta", components=[use(sauce, "100")], outputs=[{"label": "Pasta", "yield": {"amount": "1", "unit": "unit"}}])
    feast = cook(alice, "Feast", components=[use(pasta, "1", "unit")])
    planned(alice, feast, THURSDAY)
    planned(alice, feast, FRIDAY)
    assert soon(alice) == [("Butter", "used_up", FRIDAY)]
    planned(alice, feast, SATURDAY)
    assert soon(alice) == [("Butter", "short", SATURDAY)]


def test_the_rest_of_a_meal_is_judged_like_any_other(platform):
    alice = platform.register()
    soup, sauce = cook(alice, "Soup", butter("100")), cook(alice, "Sauce", eggs(), outputs=[{"label": "Sauce", "yield": {"amount": "1", "unit": "unit"}}])
    water, pasta = cook(alice, "Water"), cook(alice, "Pasta", components=[use(sauce, "1", "unit")])
    dinner = meal(alice, [(soup, "1"), (water, "1"), (pasta, "1")], name="Dinner", multiplier="1")
    session = from_meal(alice, dinner)
    link(alice, planned(alice, dinner), session=session["id"])
    record(alice, session, dinner["dishes"][0]["id"])
    assert week(alice) == [("Dinner", "missing", ["Egg"], ["Water"])]
    record(alice, session, next(scope for scope in scopes(alice, session) if scope not in [dish["id"] for dish in dinner["dishes"]]), key="more", version=2)
    assert week(alice) == [("Dinner", "unsure", [], ["Water"])], "The pasta was made from its sauce"
    record(alice, session, dinner["dishes"][1]["id"], key="last", version=3)
    assert week(alice) == [("Dinner", "nothing_needed", [], [])]


@pytest.mark.parametrize("as_meal", [False, True])
def test_a_recorded_linked_recipe_can_be_edited(platform, as_meal):
    alice = platform.register()
    count(alice, BUTTER, "100")
    sauce = cook(alice, "Sauce", butter("100"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}}])
    pasta = cook(alice, "Pasta", eggs(), components=[use(sauce, "100")])
    dinner = meal(alice, [(pasta, "1")], name="Pasta", multiplier="1")
    session = from_meal(alice, dinner) if as_meal else cooking(alice, pasta)
    link(alice, planned(alice, dinner if as_meal else pasta), session=session["id"])
    [dish, batch] = scopes(alice, session)
    record(alice, session, batch)

    def only_the_egg():
        assert week(alice) == [("Pasta", "missing", ["Egg"], [])] and soon(alice) == [("Egg", "short", FRIDAY)]

    only_the_egg()
    better = edit(alice, sauce, "retitle", title="Better sauce")
    only_the_egg()
    better = edit(alice, better, "more", ingredients=[butter("110")])
    only_the_egg()
    pinned = {**pasta["document"]["components"][0], "revision_id": better["revision_id"]}
    pasta = edit(alice, pasta, "pin", components=[pinned])
    only_the_egg()
    edit(alice, pasta, "replace", components=[use(better, "100", identity="temp:other")])
    only_the_egg()


@pytest.mark.parametrize("sauce_made", [False, True])
def test_a_started_cook_keeps_the_recipe_of_its_start(platform, sauce_made):
    """The pasta was started with sauce. A link changed to pesto after that is for the next pasta."""
    alice = platform.register()
    quantity_mode(alice, RICE)
    sauce, pesto = cook(alice, "Sauce", butter("100"), outputs=PART), cook(alice, "Pesto", rice("50"), outputs=PART)
    pasta = cook(alice, "Pasta", eggs(), components=[use(sauce, "100")])
    session = cooking(alice, pasta)
    link(alice, planned(alice, pasta), session=session["id"])
    if sauce_made:
        record(alice, session, scopes(alice, session)[1])
    [kept] = links_of(pasta)
    edit(alice, pasta, "pesto", components=[{**use(pesto, "100"), "id": kept}])
    this_one = ("Pasta", "missing", ["Egg"] if sauce_made else ["Egg", "Butter"], [])
    assert week(alice) == [this_one]
    planned(alice, pasta, SATURDAY)
    assert week(alice) == [this_one, ("Pasta", "missing", ["Egg", "Jasmine rice"], [])]


def test_a_line_corrected_after_the_start_is_for_the_next_cook(platform):
    alice = platform.register()
    soup = cook(alice, "Soup", {"text": "a bit of this"})
    link(alice, planned(alice, soup), session=cooking(alice, soup)["id"])
    edit(alice, soup, "correct", ingredients=[eggs()])
    planned(alice, soup, SATURDAY)
    assert week(alice) == [("Soup", "unsure", [], ["a bit of this"]), ("Soup", "missing", ["Egg"], [])]


def test_a_started_cook_goes_on_when_its_recipe_is_archived(platform):
    alice = platform.register()
    soup = cook(alice, "Soup", eggs())
    link(alice, planned(alice, soup), session=cooking(alice, soup)["id"])
    planned(alice, soup, SATURDAY)
    archive(alice, soup)
    assert [(each["status"], each["problem"]) for each in read(alice)["week"]] == [("missing", None), ("not_worked_out", "recipe_archived")]


def test_a_started_cook_needs_the_food_that_its_own_became(kitchen, pair):
    """A merge after Start moves what the cook needs to the food in use. That goes for a line and for a portion set aside."""
    alice, (garden, market) = kitchen.client, pair
    count(alice, garden, "100")
    count(alice, market, "0")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": garden}])
    salad = cook(alice, "Salad", line("30 g garden scallions", choice("garden scallions", garden, "30")), components=[use(sauce, "100")])
    link(alice, planned(alice, salad), session=cooking(alice, salad)["id"])
    assert entry_of(alice, garden)["needed"] == [{"amount": "130", "unit": "g", "estimated": False}]
    merge = kitchen.merge(garden, market)
    assert soon(alice) == [(kitchen.name(market), "short", FRIDAY)]
    assert entry_of(alice, market)["needed"] == [{"amount": "130", "unit": "g", "estimated": False}]
    kitchen.part(merge)
    assert entry_of(alice, garden)["needed"] == [{"amount": "130", "unit": "g", "estimated": False}]


def test_a_started_cook_counts_as_it_was_started(platform):
    """The plan is for one portion with butter. The cook started two with olive oil."""
    alice = platform.register()
    quantity_mode(alice, OIL)
    count(alice, BUTTER, "50")
    fried = cook(alice, "Fried", either("50"))
    plan = planned(alice, fried)
    assert soon(alice) == [("Butter", "used_up", FRIDAY)]
    session = cook_session(alice, [dish_of(fried, "2", id="fried", selections=picked(fried, 0, 1))])
    link(alice, plan, session=session["id"])
    assert soon(alice) == [("Olive oil", "short", FRIDAY)]
    assert entry_of(alice, OIL)["needed"] == [{"amount": "100", "unit": "g", "estimated": False}]


def bought_and_made(alice, food):
    """A dinner with two portions of sauce: one to buy and one to make. Returns its cook session."""
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": food}])
    pasta = cook(alice, "Pasta", components=[use(sauce, "100", identity=f"temp:{name}") for name in ("bought", "made")])
    pick = {"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
            "output_id": sauce["document"]["outputs"][0]["id"], "sourcing": "buy"}
    dinner = meal(alice, [dish_of(pasta, component_choices=[pick])], name="Dinner", multiplier="1")
    session = from_meal(alice, dinner)
    link(alice, planned(alice, dinner), session=session["id"])
    return session


def test_a_portion_to_buy_is_still_needed_after_its_batch(platform):
    alice = platform.register()
    food = prepared_food(alice)
    session = bought_and_made(alice, food)
    record(alice, session, scopes(alice, session)[1])
    [entry] = read(alice)["buy_soon"]
    assert (entry["food"]["id"], entry["status"]) == (food, "short")
    assert entry["needed"] == [{"amount": "100", "unit": "g", "estimated": False}]
    [plan] = read(alice)["week"]
    assert (plan["status"], [each["food_id"] for each in plan["missing"]]) == ("missing", [food])
    count(alice, food, "100")
    assert [each["status"] for each in read(alice)["buy_soon"]] == ["used_up"] and read(alice)["week"][0]["status"] == "ready"


def test_a_portion_nobody_counts_is_unsure(platform):
    alice = platform.register()
    food = prepared_food(alice)
    session = bought_and_made(alice, food)
    record(alice, session, scopes(alice, session)[1])
    track(alice, food, "untracked")
    found = read(alice)
    assert found["buy_soon"] == [] and (found["week"][0]["status"], found["week"][0]["missing"]) == ("unsure", [])


def test_a_recorded_dish_buys_nothing_more(platform):
    alice = platform.register()
    session = bought_and_made(alice, prepared_food(alice))
    record(alice, session, scopes(alice, session)[0])
    assert soon(alice) == [("Butter", "short", FRIDAY)] and week(alice) == [("Dinner", "missing", ["Butter"], [])]


def test_a_batch_stays_as_planned_after_its_dish(platform):
    """The pasta took 40 g of sauce from stock and is recorded. The other 60 g, with 30 g of butter, is not."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "40")
    count(alice, BUTTER, "30")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": food}])
    dinner = meal(alice, [(cook(alice, "Pasta", components=[use(sauce, "100")]), "1")], name="Dinner", multiplier="1")
    session = from_meal(alice, dinner)
    link(alice, planned(alice, dinner), session=session["id"])
    record(alice, session, scopes(alice, session)[0])
    change(alice, food, "remove", "40", "g")

    def only_30_g_of_butter():
        assert week(alice) == [("Dinner", "ready", [], [])]
        entry = entry_of(alice, BUTTER)
        assert (entry["status"], entry["needed"]) == ("used_up", [{"amount": "30", "unit": "g", "estimated": False}])

    only_30_g_of_butter()
    change(alice, food, "add", "100", "g")
    only_30_g_of_butter()
    edit(alice, sauce, "retitle", title="Better sauce")
    only_30_g_of_butter()
    change(alice, BUTTER, "remove", "30", "g")
    assert week(alice) == [("Dinner", "missing", ["Butter"], [])]


def test_what_a_recorded_batch_links_still_counts(platform):
    """The filling of a pie is recorded. The sauce in it is not, and neither is the pie."""
    alice = platform.register()
    output = [{"label": "Part", "yield": {"amount": "100", "unit": "g"}}]
    sauce = cook(alice, "Sauce", butter("50"), outputs=output)
    filling = cook(alice, "Filling", rice("5"), components=[use(sauce, "100")], outputs=output)
    pie = cook(alice, "Pie", eggs(), components=[use(filling, "200")])
    session = cooking(alice, pie)
    link(alice, planned(alice, pie), session=session["id"])
    parts = {batch["title"]: batch["batch_id"] for batch in
             alice.get(f"/api/cook-sessions/{session['id']}").json()["snapshot"]["dishes"][0]["batches"]}
    record(alice, session, parts["Filling"])
    assert {name for name, _, _ in soon(alice)} == {"Egg", "Butter"}
    assert entry_of(alice, BUTTER)["needed"] == [{"amount": "100", "unit": "g", "estimated": False}]
    record(alice, session, parts["Sauce"], key="sauce", version=2)
    assert week(alice) == [("Pie", "missing", ["Egg"], [])]


@pytest.mark.parametrize("extra", [None, "50"])
@pytest.mark.parametrize("edited", [False, True])
@pytest.mark.parametrize("size", [0, 1, 2, 3])
def test_whatever_is_recorded_only_the_rest_counts(platform, size, edited, extra):
    """A pie has filling and sauce, and the filling has sauce too. Each part has a food of its own, and any can be recorded first."""
    foods = {"Pie": ("Egg", "3"), "Filling": ("Jasmine rice", "10"), "Sauce": ("Butter", "150" if extra is None else "175")}
    for number, recorded in enumerate(combinations(foods, size)):
        alice = platform.register(f"cook{number}")
        quantity_mode(alice, RICE)
        output = [{"label": "Part", "yield": {"amount": "100", "unit": "g"}}]
        sauce = cook(alice, "Sauce", butter("50"), outputs=output)
        filling = cook(alice, "Filling", rice("5"), components=[use(sauce, "100")], outputs=output)
        pie = cook(alice, "Pie", eggs("3 eggs", "3"), components=[use(filling, "200"), use(sauce, "100", identity="temp:direct")])
        pick = {"path": [pie["document"]["components"][1]["id"]], "revision_id": sauce["revision_id"],
                "output_id": sauce["document"]["outputs"][0]["id"], **({"extra_amount": extra} if extra else {})}
        # Bread keeps the plan open once every part of the pie is recorded.
        dinner = meal(alice, [dish_of(pie, component_choices=[pick]), dish_of(cook(alice, "Bread", {"text": "1 g salt", "interpretation": {
            "requirements": [{"choices": [{"food": "salt", "food_id": SALT, "amount": {"value": "1", "unit": "g"}}]}]}}))], name="Dinner", multiplier="1")
        session = from_meal(alice, dinner)
        link(alice, planned(alice, dinner), session=session["id"])
        shown = alice.get(f"/api/cook-sessions/{session['id']}").json()["snapshot"]["dishes"][0]
        parts = {"Pie": [shown["dish_id"]]}
        for batch in shown["batches"]:
            parts.setdefault(batch["title"], []).append(batch["batch_id"])
        if recorded:
            record(alice, session, *(scope for title in recorded for scope in parts[title]))
        if edited:
            edit(alice, sauce, "retitle", title="Better sauce")
            edit(alice, filling, "retitle filling", title="Better filling")
        found = read(alice)
        needed = {each["food"]["name"]: int(each["needed"][0]["amount"]) for each in found["buy_soon"] if each["food"]["id"] != SALT}
        expected = {name: int(amount) for title, (name, amount) in foods.items() if title not in recorded}
        assert needed == expected, recorded


def test_two_portions_nobody_counts_are_two(platform):
    alice = platform.register()
    pastas, foods = [], []
    for name in ("Red sauce", "Green sauce"):
        foods.append(prepared_food(alice, name))
        count(alice, foods[-1], "40")
        sauce = cook(alice, name, butter("50"), outputs=[{"label": name, "yield": {"amount": "100", "unit": "g"}, "food_id": foods[-1]}])
        pastas.append((cook(alice, f"Pasta with {name}", components=[use(sauce, "100")]), "1"))
    dinner = meal(alice, pastas, name="Dinner", multiplier="1")
    session = from_meal(alice, dinner)
    link(alice, planned(alice, dinner), session=session["id"])
    _, first, _, second = scopes(alice, session)
    record(alice, session, first, second)
    for food in foods:
        track(alice, food, "untracked")
    assert week(alice) == [("Dinner", "unsure", [], ["Red sauce", "Green sauce"])]


def test_stock_that_a_cook_waits_for_counts_once(platform):
    """Friday's pasta made 60 g of its sauce and waits for the 40 g in stock, which Thursday's dip takes."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "40")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": food}])
    pasta = cook(alice, "Pasta", components=[use(sauce, "100")])
    session = cooking(alice, pasta)
    link(alice, planned(alice, pasta), session=session["id"])
    record(alice, session, scopes(alice, session)[1])
    planned(alice, cook(alice, "Dip", components=[use(sauce, "40")]), THURSDAY)
    [entry] = read(alice)["buy_soon"]
    assert (entry["food"]["id"], entry["status"], entry["runs_out_on"]) == (food, "short", FRIDAY)
    assert entry["needed"] == [{"amount": "80", "unit": "g", "estimated": False}]
    assert [each["status"] for each in read(alice)["week"]] == ["ready", "ready"]
    count(alice, food, "0", operation="gone", version=1)
    assert [each["status"] for each in read(alice)["week"]] == ["missing", "missing"]


def test_a_recorded_linked_recipe_still_takes_its_stock(platform):
    """40 g of sauce was there, so the cook made only the other 60 g."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "40")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": food}])
    pasta = cook(alice, "Pasta", components=[use(sauce, "100")])
    session = cooking(alice, pasta)
    link(alice, planned(alice, pasta, THURSDAY), session=session["id"])
    record(alice, session, scopes(alice, session)[1])
    planned(alice, cook(alice, "Dip", components=[use(sauce, "40")]), FRIDAY)
    found = {each["food"]["id"]: each for each in read(alice)["buy_soon"]}
    assert (found[food]["status"], found[food]["runs_out_on"]) == ("used_up", THURSDAY)
    assert found[food]["needed"] == [{"amount": "40", "unit": "g", "estimated": False}]
    assert (found[BUTTER]["status"], found[BUTTER]["needed"]) == ("short", [{"amount": "20", "unit": "g", "estimated": False}])


def started(client, *dishes):
    """Dinner of these dishes, planned and being cooked. Returns the session and the scope of each batch, by title in order."""
    dinner = meal(client, [*dishes], name="Dinner", multiplier="1")
    session = from_meal(client, dinner)
    link(client, planned(client, dinner), session=session["id"])
    shown = client.get(f"/api/cook-sessions/{session['id']}").json()["snapshot"]["dishes"]
    batches = {}
    for batch in (batch for dish in shown for batch in dish["batches"]):
        batches.setdefault(batch["title"], []).append(batch["batch_id"])
    return session, [dish["dish_id"] for dish in shown], batches


def test_a_part_without_a_recipe_does_not_stop_the_read(platform):
    """The gravy of a recorded pasta names no recipe, so nobody can plan it. The bread and the sauce still count."""
    alice = platform.register()
    sauce = cook(alice, "Sauce", butter("50"), outputs=PART)
    gravy = {"id": "temp:gravy", "label": "Old gravy", "recipe_id": None, "revision_id": None, "output_id": None, "amount": "10", "unit": "g"}
    pasta = cook(alice, "Pasta", components=[use(sauce, "100"), gravy])
    session, dishes, _ = started(alice, (pasta, "1"), (cook(alice, "Bread", eggs()), "1"))
    record(alice, session, dishes[0])
    assert soon(alice) == [("Butter", "short", FRIDAY), ("Egg", "short", FRIDAY)]


def test_a_dish_can_have_the_longest_id(platform):
    alice = platform.register()
    sauce = cook(alice, "Sauce", butter("50"), outputs=PART)
    filling = cook(alice, "Filling", eggs(), components=[use(sauce, "100")], outputs=PART)
    pie = cook(alice, "Pie", components=[use(filling, "100")])
    session = cook_session(alice, [dish_of(pie, id="d" * 128)])
    link(alice, planned(alice, pie), session=session["id"])
    batches = alice.get(f"/api/cook-sessions/{session['id']}").json()["snapshot"]["dishes"][0]["batches"]
    record(alice, session, next(each["batch_id"] for each in batches if each["title"] == "Filling"))
    assert soon(alice) == [("Butter", "short", FRIDAY)]


def test_stock_stays_with_the_portion_it_was_set_aside_for(platform):
    """Two pies need 100 g of filling, and one gets 40 g from stock. Its sauce is recorded, so the other one waits for 50 g of butter."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "40")
    count(alice, BUTTER, "0")
    sauce = cook(alice, "Sauce", butter("50"), outputs=PART)
    filling = cook(alice, "Filling", components=[use(sauce, "100")], outputs=[{**PART[0], "food_id": food}])
    pies = cook(alice, "Pies", components=[use(filling, "100", identity=f"temp:{number}") for number in (1, 2)])
    apart = [chosen for each in links_of(pies) for chosen in (
        chosen_for(filling, each, separate=True), chosen_for(sauce, each, *links_of(filling), separate=True))]
    session, _, batches = started(alice, dish_of(pies, component_choices=apart))
    assert entry_of(alice, BUTTER)["needed"] == [{"amount": "80", "unit": "g", "estimated": False}]
    shown = alice.get(f"/api/cook-sessions/{session['id']}").json()["snapshot"]["dishes"][0]["batches"]
    small = min((each for each in shown if each["title"] == "Sauce"), key=lambda each: float(each["inputs"][0]["amount"]["value"]))
    record(alice, session, small["batch_id"])
    assert entry_of(alice, BUTTER)["needed"] == [{"amount": "50", "unit": "g", "estimated": False}]


def test_a_chosen_food_survives_an_edit_of_its_recipe(platform):
    alice = platform.register()
    quantity_mode(alice, OIL)
    count(alice, OIL, "50")
    sauce = cook(alice, "Sauce", either("50"), outputs=PART)
    pasta = cook(alice, "Pasta", components=[use(sauce, "100")])
    session, dishes, _ = started(alice, dish_of(pasta, component_choices=[
        chosen_for(sauce, *links_of(pasta), selections=picked(sauce, 0, 1))]), (cook(alice, "Bread", eggs()), "1"))
    record(alice, session, dishes[0])
    count(alice, BUTTER, "50")
    for title in ("Sauce", "Better sauce"):
        assert soon(alice) == [("Egg", "short", FRIDAY), ("Olive oil", "used_up", FRIDAY)], title
        edit(alice, sauce, "retitle", title="Better sauce")


def test_a_portion_to_buy_takes_no_stock_of_the_others(platform):
    """The pizza has the 100 g of sauce in stock. The pasta has one portion that was made, and one to buy."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "100")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": food}])
    pasta = cook(alice, "Pasta", components=[use(sauce, "100", identity=f"temp:{name}") for name in ("bought", "made")])
    bought, made = links_of(pasta)
    session, _, batches = started(alice, dish_of(cook(alice, "Pizza", components=[use(sauce, "100")])), dish_of(pasta, component_choices=[
        chosen_for(sauce, bought, sourcing="buy", stock_amount="0"), chosen_for(sauce, made, sourcing="make_all")]))
    record(alice, session, *batches["Sauce"])
    assert soon(alice) == [("Red sauce", "short", FRIDAY)]
    assert entry_of(alice, food)["needed"] == [{"amount": "200", "unit": "g", "estimated": False}]


def links_below(recipes, made, above=()):
    """Every link of a recipe at any depth: its path, and the recipe it names."""
    for each in made["document"]["components"]:
        below = recipes[each["recipe_id"]]
        yield (*above, each["id"]), below
        yield from links_below(recipes, below, (*above, each["id"]))


def grams(amount, unit, estimated=False):
    """A jar holds 40 g."""
    return Fraction(amount) * (40 if unit == "jar" else 1)


# Each case has a household of its own and many saves, so it tries fewer than usual.
@pytest.mark.long
@settings(max_examples=40, deadline=None)
@given(draw=st.randoms(use_true_random=False))
def test_a_started_cook_needs_what_a_cook_review_would_take(tmp_path_factory, draw):
    """Any dinner with linked recipes and lines of two foods, any choices and stock, any parts recorded, and stock counted again after Start."""
    with temporary_platform(tmp_path_factory.getbasetemp()) as platform:
        alice = platform.register()
        quantity_mode(alice, RICE)
        quantity_mode(alice, OIL)
        for food in (BUTTER, OIL):
            count(alice, food, draw.choice(["0", "30", "500"]))
        kept = {name: prepared_food(alice, name) for name in ("Red sauce", "Green sauce", "Filling")}
        parts = [[{**PART[0], "food_id": food}] for food in kept.values()]
        red = cook(alice, "Red", either("50"), outputs=parts[0])
        green = cook(alice, "Green", rice("10"), outputs=parts[1])
        filling = cook(alice, "Full", either("20"), outputs=parts[2],
                       components=[use(red, "60", identity="temp:red"), use(green, "30", identity="temp:green")])
        recipes, dishes = {each["id"]: each for each in (red, green, filling)}, []
        for number in range(2):
            made = cook(alice, f"Dish {number}", eggs(), components=[
                use(draw.choice([red, green, filling, filling]), draw.choice(["50", "100", "150"]), identity=f"temp:{each}") for each in range(draw.randint(1, 3))])
            choices = [chosen_for(below, *path, **draw.choice([
                {}, {"sourcing": "buy"}, {"sourcing": "make_all"}, {"stock_amount": "10"}, {"extra_amount": "40"}, {"separate": True}]))
                for path, below in links_below(recipes, made) if draw.random() < 0.6]
            dishes.append(dish_of(made, draw.choice(["1", "1/3", "2"]), component_choices=choices))
        for food in kept.values():
            if draw.random() < 0.7:
                count(alice, food, draw.choice(["15", "40", "90", "400"]))
            if draw.random() < 0.4:
                count(alice, food, draw.choice(["1", "3"]), "jar", basis="40 g")
        # Bread keeps the plan open when all else is recorded.
        session, dish_ids, batches = started(alice, *dishes, (cook(alice, "Bread", line("1 g salt", choice("salt", SALT, "1"))), "1"))
        everything = [*dish_ids, *(scope for made in batches.values() for scope in made)]
        recorded = {scope for scope in everything if scope != dish_ids[-1] and draw.random() < 0.5}
        if recorded:
            record(alice, session, *recorded)
        for food in (BUTTER, OIL, *kept.values()):
            if draw.random() < 0.4:
                change(alice, food, "recalibrate", draw.choice(["0", "30", "200"]), "g", reason="Counted again")

        expected, taken = defaultdict(Fraction), defaultdict(Fraction)
        for scope in review(alice, session, *(each for each in everything if each not in recorded),
                            operation="look", version=2 if recorded else 1)["scopes"]:
            for each in scope["lines"]:
                expected[each["food"].casefold()] += grams(each["requested"], each["unit"])
                taken[each["food"].casefold()] += grams(each["actual"], each["unit"])
        # A food that is out is named too when nothing needs it.
        needed = {each["food"]["name"].casefold(): sum(grams(**amount) for amount in each["needed"])
                  for each in read(alice)["buy_soon"] if each["needed"]}
        held = {food["name"].casefold(): sum(grams(row["value"], row["unit"]) for row in food["balances"] if row["unit"] != "presence")
                for food in alice.get("/api/stock", params={"view": "all"}).json()["foods"]}
    # There is some left of a food that is not named. Nobody counts salt.
    left_out = {food for food, amount in expected.items() if amount and food not in needed}
    assert not {food for food in left_out - {"salt"} if held[food] <= taken[food]}
    assert {food: amount for food, amount in needed.items() if food != "salt"} == {
        food: amount for food, amount in expected.items() if amount and food not in left_out | {"salt"}}


def test_a_started_cook_holds_the_food_it_picked(platform):
    """Friday's bake was started with butter. Thursday's pie needs the same butter, and there is oil too."""
    alice = platform.register()
    quantity_mode(alice, OIL)
    count(alice, BUTTER, "50")
    count(alice, OIL, "50")
    bake = cook(alice, "Bake", either("50"))
    link(alice, planned(alice, bake), session=cooking(alice, bake)["id"])
    assert (soon(alice), week(alice)) == ([("Butter", "used_up", FRIDAY)], [("Bake", "ready", [], [])])
    planned(alice, cook(alice, "Pie", butter("50")), THURSDAY)
    assert soon(alice) == [("Butter", "short", FRIDAY)]
    change(alice, BUTTER, "remove", "50", "g")
    assert week(alice) == [("Pie", "missing", ["Butter"], []), ("Bake", "missing", ["Butter"], [])]


def as_started(client, made, day=FRIDAY, key="start", **choices):
    """Plan a recipe and start it, and return the plan and its session."""
    plan, session = planned(client, made, day), cook_session(client, [dish_of(made, id=f"dish {key}", **choices)], key)
    link(client, plan, key=key, session=session["id"])
    return plan, session


def test_a_split_after_the_start_is_followed(kitchen, pair):
    """A split says that the cook's scallions, and the sauce set aside for it, are the ones from the garden."""
    alice, (garden, market) = kitchen.client, pair
    count(alice, garden, "200")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": garden}])
    salad = cook(alice, "Salad", line("40 g garden scallions", choice("garden scallions", garden, "40")), components=[use(sauce, "100")])
    merge = kitchen.merge(garden, market)
    as_started(alice, salad)
    assert week(alice) == [("Salad", "ready", [], [])]
    kitchen.split(merge, *kitchen.name_food(merge, garden, "cook_session"))
    assert (week(alice), soon(alice)) == ([("Salad", "ready", [], [])], [])
    change(alice, garden, "remove", "100", "g")
    assert soon(alice) == [(kitchen.name(garden), "short", FRIDAY)]
    assert entry_of(alice, garden)["needed"] == [{"amount": "140", "unit": "g", "estimated": False}]


def test_answers_of_splits_take_no_more_queries(kitchen):
    counts = []
    for rounds in (1, 3):
        for number in range(len(counts) * 10, len(counts) * 10 + rounds):
            garden, market = kitchen.named(f"Garden herb {number}", f"Market herb {number}")
            count(kitchen.client, garden, "200")
            sauce = cook(kitchen.client, f"Sauce {number}", butter("50"), outputs=[{**PART[0], "food_id": garden}])
            merge = kitchen.merge(garden, market)
            as_started(kitchen.client, cook(kitchen.client, f"Salad {number}", components=[use(sauce, "100")]), key=f"start {number}")
            kitchen.split(merge, *kitchen.name_food(merge, garden, "cook_session"))
        with queries(kitchen.instance) as statements:
            assert {each["status"] for each in read(kitchen.client)["week"]} == {"ready"}
        counts.append(len(statements))
    assert counts[0] == counts[1]


@pytest.mark.parametrize("always", [False, True])
def test_a_dish_that_only_takes_a_prepared_food_stays_ready(platform, always):
    """It looks like a dish that requires nothing, which would be unsure."""
    alice = platform.register()
    food = prepared_food(alice)
    if always:
        track(alice, food, "always")
    else:
        count(alice, food, "500")
    count(alice, EGG, "9", "unit")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": food}])
    dinner = meal(alice, [(cook(alice, "Pasta", components=[use(sauce, "100")]), "1"), (cook(alice, "Bread", eggs()), "1")], name="Dinner", multiplier="1")
    plan = planned(alice, dinner)
    [before] = read(alice)["week"]
    assert (before["status"], before["food_count"]) == ("ready", 2)
    session = from_meal(alice, dinner)
    link(alice, plan, session=session["id"])
    assert read(alice)["week"] == [before]
    record(alice, session, scopes(alice, session)[0])
    [after] = read(alice)["week"]
    assert (after["status"], after["food_count"]) == ("ready", 1)


def test_two_plans_of_one_cook_need_its_food_once(platform):
    """One cook makes the pasta for Friday's plan of it, and is the dinner of pasta and bread that Saturday has."""
    alice = platform.register()
    count(alice, EGG, "1", "unit")
    count(alice, BUTTER, "0")
    pasta = cook(alice, "Pasta", eggs())
    dinner = meal(alice, [(pasta, "1"), (cook(alice, "Bread", butter("10")), "1")], name="Dinner", multiplier="1")
    session = from_meal(alice, dinner)
    for key, made, day in (("pasta", pasta, FRIDAY), ("dinner", dinner, SATURDAY)):
        link(alice, planned(alice, made, day), key=key, session=session["id"])
    assert soon(alice) == [("Egg", "used_up", FRIDAY), ("Butter", "short", SATURDAY)]
    egg = entry_of(alice, EGG)
    assert egg["needed"] == [{"amount": "1", "unit": "unit", "estimated": False}]
    assert [each["title"] for each in egg["planned_meals"]] == ["Pasta"]
    assert week(alice) == [("Pasta", "ready", [], []), ("Dinner", "missing", ["Butter"], [])]


def test_an_undone_cook_reads_as_before_done(platform):
    """The undo opens a copy for both plans of the cook. It needs all of it again, once."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "100")
    count(alice, BUTTER, "60")
    count(alice, EGG, "1", "unit")
    sauce = cook(alice, "Sauce", rice("50"), outputs=[{**PART[0], "food_id": food}])
    pasta = cook(alice, "Pasta", eggs(), butter("20"), components=[use(sauce, "100")])
    dinner = meal(alice, [(pasta, "1"), (cook(alice, "Bread", butter("10")), "1")], name="Dinner", multiplier="1")
    session = from_meal(alice, dinner)
    for key, made, day in (("pasta", pasta, FRIDAY), ("dinner", dinner, SATURDAY)):
        link(alice, planned(alice, made, day), key=key, session=session["id"])
    before = read(alice)
    assert soon(alice) == [("Egg", "used_up", FRIDAY), ("Red sauce", "used_up", FRIDAY)]
    cooked = finished(alice, session, review(alice, session), ran_out=[BUTTER])
    assert {each["status"] for each in read(alice)["week"]} == {"nothing_needed"} and [name for name, *_ in on_list(alice)] == ["Butter"]
    copy = undone(alice, cooked)
    assert read(alice) == before
    again(alice, copy)
    assert {each["status"] for each in read(alice)["week"]} == {"nothing_needed"}


def test_the_offers_done_and_undo_agree_which_item_means_a_food(kitchen, pair):
    """An item without a food says the one that was merged away, in another number."""
    alice, (garden, market) = kitchen.client, pair
    count(alice, market, "20")
    kitchen.merge(garden, market)
    planned(alice, cook(alice, "Salad", line("50 g market scallions", choice("market scallions", market, "50"))))
    assert soon(alice) == [(kitchen.name(market), "short", FRIDAY)]
    add(alice, {"name": "Garden scallion", "food_id": None}, key="typed")
    assert soon(alice) == []
    session = cook_session(alice, [dish_of(cook(alice, "Rolls", line("20 g market scallions", choice("market scallions", market, "20"))), id="dish")])
    cooked = finished(alice, session, review(alice, session), ran_out=[market])
    assert [name for name, *_ in on_list(alice)] == ["Garden scallion"]
    copy = undone(alice, cooked)
    assert copy["answers"]["ran_out"] == [market]
    purchase(alice, "Garden scallion")
    assert alice.get(f"/api/cook-sessions/{copy['id']}").json()["answers"]["ran_out"] == []


def test_a_portion_comes_only_from_where_it_was_set_aside(platform):
    """The 40 g jars are gone. Done cannot take the 100 g jars, so nobody can tell."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "3", unit="jar", basis="40 g")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": food}])
    as_started(alice, cook(alice, "Pasta", components=[use(sauce, "100")]))
    assert week(alice) == [("Pasta", "ready", [], [])]
    count(alice, food, "3", unit="jar", basis="100 g")
    change(alice, food, "recalibrate", "0", "jar", basis="40 g", reason="Eaten")
    assert (week(alice), soon(alice)) == ([("Pasta", "unsure", [], ["Red sauce"])], [])
    change(alice, food, "recalibrate", "0", "jar", basis="100 g", reason="Eaten")
    assert (week(alice), soon(alice)) == ([("Pasta", "missing", ["Red sauce"], [])], [("Red sauce", "short", FRIDAY)])


@pytest.mark.parametrize("eaten", [("60", "g", ""), ("1", "jar", "40 g")])
def test_portions_of_one_food_are_judged_together(platform, eaten):
    """The cook set 60 g and a 40 g jar aside. What one portion takes is not left for the other."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "60")
    count(alice, food, "1", "jar", basis="40 g")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": food}])
    as_started(alice, cook(alice, "Pasta", components=[use(sauce, "100")]))
    assert (week(alice), soon(alice)) == ([("Pasta", "ready", [], [])], [("Red sauce", "used_up", FRIDAY)])
    amount, unit, basis = eaten
    change(alice, food, "remove", amount, unit, basis=basis)
    assert (week(alice), soon(alice)) == ([("Pasta", "missing", ["Red sauce"], [])], [("Red sauce", "short", FRIDAY)])


def test_two_started_cooks_that_set_the_same_sauce_aside_run_short(platform):
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "60")
    count(alice, food, "1", "jar", basis="40 g")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": food}])
    as_started(alice, cook(alice, "Pizza", components=[use(sauce, "30")]), THURSDAY, key="pizza")
    as_started(alice, cook(alice, "Pasta", components=[use(sauce, "100")]), key="pasta")
    assert week(alice) == [("Pizza", "ready", [], []), ("Pasta", "ready", [], [])]
    assert soon(alice) == [("Red sauce", "short", FRIDAY)]


@pytest.mark.parametrize("both", [True, False])
def test_a_cook_started_with_sauce_that_an_earlier_plan_needs_lacks_it(platform, both):
    """Friday's cook set the 100 g aside and planned to make none, so sauce is missing, and no butter."""
    alice = platform.register()
    food = prepared_food(alice)
    count(alice, food, "100")
    count(alice, BUTTER, "0")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": food}])
    pizza, pasta = (cook(alice, name, components=[use(sauce, "100")]) for name in ("Pizza", "Pasta"))
    if both:
        as_started(alice, pizza, THURSDAY, key="start pizza")
    else:
        planned(alice, pizza, THURSDAY)
    as_started(alice, pasta, key="start pasta")
    assert [each for each in soon(alice) if each[0] == "Red sauce"] == [("Red sauce", "short", FRIDAY)]
    assert entry_of(alice, food)["needed"] == [{"amount": "200", "unit": "g", "estimated": False}]
    # Butter is out, and nothing needs it.
    assert entry_of(alice, BUTTER)["needed"] == []


def test_a_portion_that_was_always_there_can_run_out(platform):
    """It was always on hand at Start, and is counted since."""
    alice = platform.register()
    food = prepared_food(alice)
    track(alice, food, "always")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{**PART[0], "food_id": food}])
    as_started(alice, cook(alice, "Pasta", components=[use(sauce, "100")]))
    assert (week(alice), soon(alice)) == ([("Pasta", "ready", [], [])], [])
    track(alice, food, "quantity")
    count(alice, food, "0")
    assert (week(alice), soon(alice)) == ([("Pasta", "missing", ["Red sauce"], [])], [("Red sauce", "short", FRIDAY)])


def test_foods_merged_after_the_start_count_as_one(kitchen, pair):
    alice, (garden, market) = kitchen.client, pair
    for food in pair:
        count(alice, food, "100")
    salad = cook(alice, "Salad", *(line(f"10 g {name}", choice(name, food, "10")) for name, food in (("garden scallions", garden), ("market scallions", market))))
    as_started(alice, salad)
    assert [each["food_count"] for each in read(alice)["week"]] == [2]
    kitchen.merge(garden, market)
    assert [each["food_count"] for each in read(alice)["week"]] == [1]


def test_portions_nobody_counts_are_named_apart(platform):
    """One sauce came from stock and one is to buy. Neither is counted since."""
    alice = platform.register()
    foods = {name: prepared_food(alice, name) for name in ("Red sauce", "Green sauce")}
    count(alice, foods["Red sauce"], "100")
    red, green = (cook(alice, name, butter("50"), outputs=[{**PART[0], "food_id": food}]) for name, food in foods.items())
    pasta = cook(alice, "Pasta", components=[use(red, "100", identity="temp:red"), use(green, "100", identity="temp:green")])
    started(alice, dish_of(pasta, component_choices=[chosen_for(green, links_of(pasta)[1], sourcing="buy")]))
    for food in foods.values():
        track(alice, food, "untracked")
    [[title, status, missing, unsure]] = week(alice)
    assert (title, status, missing, sorted(unsure)) == ("Dinner", "unsure", [], ["Green sauce", "Red sauce"])


def test_a_dish_that_requires_nothing_stays_unsure(platform):
    """Something else of the same cook was recorded, which says nothing about the water."""
    alice = platform.register()
    water, soup = cook(alice, "Water"), cook(alice, "Soup", eggs())
    session = cooking(alice, water, soup)
    link(alice, planned(alice, water), session=session["id"])
    assert week(alice) == [("Water", "unsure", [], [])]
    record(alice, session, "dish-1")
    assert week(alice) == [("Water", "unsure", [], [])]


@pytest.mark.parametrize("first", ["stock, buy_soon", "buy_soon, stock"])
def test_the_levels_keep_their_order_in_the_schema(first):
    """The API types follow this order. `stock` has the same levels in another one."""
    code = (f"from platform_app import {first}; from pydantic import TypeAdapter; "
            "print(TypeAdapter(buy_soon.BuySoon).json_schema()['properties']['presence']['anyOf'][0]['enum'])")
    run = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=Path(__file__).parents[1])
    assert run.stdout.strip() == "['available', 'full', 'half', 'low', 'out', 'unknown']", run.stderr
