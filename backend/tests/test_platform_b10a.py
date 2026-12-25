"""B10A: one press on Done saves how it was, what ran out and what is left over, with the cook, through the public API."""
from fractions import Fraction
import json
import sqlite3

import pytest

from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write, installation, meal, platform,
                                     race_writes, recipe, redirect, restore_backup, stock)
from tests.test_platform_b07 import kitchen, noon, pressed
from tests.test_platform_cook_prepared import ask_record, edit as cook_edit, record as record_single, review as review_single
from tests.test_platform_e04c import count, presence, quantity_mode, recount, track
from tests.test_platform_e05a import archive, edit, everything, purge, removal, rows
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, either, line, picked
from tests.test_platform_e07a import as_checks, check, member, opened, step
from tests.test_platform_e07b import on, start as start_timer, write
from tests.test_platform_e09a import RECORDS, URL, balance, change, discard, events, lines, refused, toast, told
from tests.test_platform_e09b import Kitchen, amount as held, ask_review, review
from tests.test_platform_h06 import changed, drop, from_meal, link, listed as planned, plan, shown as shown_plan
from tests.test_platform_h07 import add, failing, listed as shopping, remove, tick
from tests.test_platform_h09 import buy

DAY = "2026-12-25"
SALT, FLOUR = "food:salt", "food:flour"
UNANSWERED = {"rating": None, "note": None}


def finish(client, session, shown, key="done", version=1, **body):
    return client.post(f"{URL}/{session['id']}/complete", json={
        "operation_id": "done " + key, "version": version, "review_id": shown["id"], "deduct": True, "edits": [], **body})


def finished(client, session, shown, key="done", **body):
    response = finish(client, session, shown, key, **body)
    assert response.status_code == 200, response.text
    return response.json()["cook_record"]


def said(scope="dish", rating=None, note=None):
    return {"scope_id": scope, "rating": rating, "note": note}


def rest(scope="dish", portions=3, planned_on=DAY, slot="lunch"):
    return {"scope_id": scope, "portions": portions, "planned_on": planned_on, "slot": slot}


def cooked(client, *made, key="cook", ids=None, **body):
    """Cook recipes as dishes `dish`, or `dish-0` and on, and press Done with these answers."""
    ids = ids or (["dish"] if len(made) == 1 else [f"dish-{index}" for index in range(len(made))])
    session = cook_session(client, [dish_of(each, id=name) for name, each in zip(ids, made)], key)
    return finished(client, session, review(client, session, operation="review " + key), key, **body)


def spoken(client, made):
    shown = client.get(f"/api/recipes/{made['id']}").json()
    return shown["last_rating"], shown["last_note"]


def summary(client, made):
    found = client.get(f"/api/recipe-summaries/{made['id']}").json()
    assert found["last_rating"] == spoken(client, made)[0]
    return found["cooked_count"], found["clean_plates_count"], found["last_rating"]


def on_list(client):
    return [(each["name"], each["food"] and each["food"]["id"], each["added_from"]) for each in shopping(client)["items"]]


def history(client, **query):
    response = client.get(RECORDS, params=query)
    assert response.status_code == 200, response.text
    return response.json()["cook_records"]


class Dinner:
    """Pizza of 1 kg of fresh dough and a salad with an estimate, both cooked at once. The pizza was planned."""

    def __init__(self, client, *lines):
        self.client = client
        count(client, BUTTER, "100")
        self.salad = cook(client, "Salad", ranged(), *lines)
        self.kitchen = Kitchen(client, dish_of(self.salad, id="salad"))
        self.pizza, self.session = self.kitchen.pizza, self.kitchen.session
        planned_pizza = plan(client, recipe_id=self.pizza["id"])
        self.plan = link(client, planned_pizza, session=self.session["id"]).json()
        self.shown = review(client, self.session)
        self.body = {
            "edits": [change(self.shown, 0, "salad", note="Melted")], "deduct": True, "outputs": [self.kitchen.keep()],
            "dishes": [said("pizza", 5, "More lime"), said("salad", 1)],
            "ran_out": [self.kitchen.flour, BUTTER],
            "leftovers": [rest("pizza"), rest("salad", 1, "2026-12-26", "dinner")]}

    def press(self, **changes):
        return finish(self.client, self.session, self.shown, **{**self.body, **changes})


def ranged(low="40", high="60"):
    return line(f"{low}-{high} g butter", {"food": "butter", "food_id": BUTTER, "amount": {"min": low, "max": high, "unit": "g"}})


def saved_meal(client, *made, name="Sunday", operation="meal"):
    return meal(client, [dish_of(each) for each in made], operation, name=name, multiplier="1")


# Pressing Done


def test_done_without_answers_records_the_cook(platform):
    client = platform.register()
    session, made = toast(client)
    record = finished(client, session, review(client, session))
    assert told(record) == [("Butter", "100", "100")] and balance(client) == [("0", False)]
    assert (record["ran_out"], record["leftovers"]) == ([], [])
    assert record["answers"] == {"deduct": True, "edits": [], "outputs": [], "dishes": [], "ran_out": [], "leftovers": []}
    assert [(each["rating"], each["note"]) for each in record["scopes"]] == [(None, None)]
    assert spoken(client, made) == (None, None) and on_list(client) == [] and planned(client, DAY, DAY) == []


def test_each_dish_keeps_its_own_answers(platform):
    client = platform.register()
    made = [cook(client, title) for title in ("Curry", "Rice", "Chutney", "Naan")]
    record = cooked(client, *made, dishes=[
        said("dish-0", 5, " More lime "), said("dish-1", 1, "  \n "), said("dish-2", None, "Too hot"), said("dish-3")])
    kept = [(5, "More lime"), (1, None), (None, "Too hot"), (None, None)]
    assert [(each["rating"], each["note"]) for each in record["scopes"]] == kept
    assert [spoken(client, each) for each in made] == kept
    assert client.get(f"{RECORDS}/{record['id']}").json() == record
    # One recipe on its own keeps the same.
    alone = cook(client, "Soup")
    only, = cooked(client, alone, key="alone", dishes=[said(rating=3, note="Salt")])["scopes"]
    assert (only["rating"], only["note"]) == (3, "Salt") == spoken(client, alone)


def test_a_timer_does_not_cost_the_answers(kitchen, noon):
    client = kitchen.register()
    session, made = toast(client)
    identity = session["id"]
    shown = review(client, session)
    timer = start_timer(client, identity, 1, seconds=60).json()["timer_id"]
    noon.advance(61)
    assert on(client, identity, timer, "acknowledge", 2).status_code == 200
    now = opened(client, identity)["version"]
    assert check(client, identity, now, ("dish", "step", step(made))).status_code == 200
    assert write(client, identity, "pause", now + 1).status_code == 200
    assert opened(client, identity)["version"] > 3
    for wrong in (0, None, "1"):
        assert finish(client, session, shown, version=wrong).status_code == 422
    record = finished(client, session, shown, dishes=[said(rating=5, note="Crisp")], ran_out=[BUTTER], leftovers=[rest()])
    assert (record["scopes"][0]["rating"], record["scopes"][0]["note"]) == (5, "Crisp")
    assert on_list(client) == [("Butter", BUTTER, "ran_out")] and len(planned(client, DAY, DAY)) == 1
    # A version that the cook does not have yet is not compared either.
    ahead = cook_session(client, [dish_of(made, id="dish")], "ahead")
    assert finish(client, ahead, review(client, ahead, operation="review ahead"), "ahead", version=999).status_code == 200


def test_a_review_from_before_needs_a_new_one(platform):
    client = platform.register()
    session, _ = toast(client)
    shown = review(client, session)
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE meal_cook_reviews SET review = json_remove(review, '$.foods', '$.scopes[0].lines[0].taken')")
    before = everything(platform)
    refused(finish(client, session, shown, dishes=[said(rating=5)]), 409, "stock_changed")
    assert everything(platform) == before
    record = finished(client, session, review(client, session, operation="again"), "again", dishes=[said(rating=5)])
    assert record["scopes"][0]["rating"] == 5


def test_a_cook_with_open_questions_is_recorded(platform):
    client = platform.register()
    made = cook(client, "Curry", {"text": "1 tsp garam masala"}, {"text": "2 glugs milk"})
    session = pressed(client, recipe_id=made["id"])
    warnings = opened(client, session["id"])["snapshot"]["warnings"]
    shown = review(client, session)
    scope = shown["scopes"][0]["scope_id"]
    record = finished(client, session, shown, dishes=[said(scope, 3)], leftovers=[rest(scope)])
    milk = lines(record, scope)[1]
    assert (milk["actual"], milk["reason"]) == ("0", "Not read, so nothing is taken")
    assert warnings and record["warnings"] == warnings
    assert record["scopes"][0]["rating"] == 3 and planned(client, DAY, DAY)[0]["portions"] == 3


def test_dishes_can_be_finished_one_by_one(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    curry, rice = cook(client, "Curry", butter("40")), cook(client, "Rice", butter("10"))
    session = cook_session(client, [dish_of(curry, id="curry"), dish_of(rice, id="rice")])
    first = finished(client, session, review(client, session, "curry"), "first",
                     dishes=[said("curry", 5, "More lime")], ran_out=[BUTTER], leftovers=[rest("curry")])
    assert spoken(client, curry) == (5, "More lime") and balance(client) == [("0", False)]
    assert len(on_list(client)) == len(planned(client, DAY, DAY)) == 1
    # A dish that is not in this review is not answered with it.
    shown = review(client, session, operation="rest", version=2)
    assert finish(client, session, shown, dishes=[said("curry", 1)]).status_code == 422
    last = finished(client, session, shown, "last", dishes=[said("rice", 1)])
    assert client.get(f"{RECORDS}/{first['id']}").json() == first
    assert (spoken(client, curry), spoken(client, rice)) == ((5, "More lime"), (1, None))
    assert [(each["scope_id"], each["rating"]) for each in last["scopes"]] == [("rice", 1)]
    assert len(on_list(client)) == len(planned(client, DAY, DAY)) == 1


def test_changed_stock_keeps_the_answers(platform):
    client = platform.register()
    session, _ = toast(client, stocked="80")
    answers = {"dishes": [said(rating=5, note="More lime")], "leftovers": [rest()]}
    shown = review(client, session)
    count(client, BUTTER, "80", operation="guess", version=1, estimated=True)
    before = everything(platform)
    refused(finish(client, session, shown, **answers), 409, "stock_changed")
    assert everything(platform) == before
    newer = review(client, session, operation="newer")
    refused(finish(client, session, shown, **answers), 404, "not_found")
    assert discard(client, session, newer).status_code == 200
    refused(finish(client, session, newer, **answers), 404, "not_found")
    refused(ask_review(client, session, operation="old", version=2), 409, "cook_session_changed")
    record = finished(client, session, review(client, session, operation="last"), **answers)
    assert (told(record), record["scopes"][0]["note"]) == ([("Butter", "100", "80")], "More lime")


# Ratings and notes


def test_a_recipe_shows_its_last_rating_and_note(platform):
    client = platform.register()
    made = cook(client, "Soup", butter("10"))
    assert {"last_rating", "last_note"}.isdisjoint(client.post("/api/recipes", json={
        "operation_id": "plain", "document": {"title": "Plain"}}).json())
    assert spoken(client, made) == (None, None)
    record_single(client, review_single(client, made), rating=3, feedback="Less salt")
    assert spoken(client, made) == (3, "Less salt")
    rated = cooked(client, made, key="rated", dishes=[said(rating=5)])
    assert spoken(client, made) == (5, "Less salt")
    cooked(client, made, key="silent")
    assert spoken(client, made) == (5, "Less salt")
    assert {"last_rating", "last_note"}.isdisjoint(edit(client, made, title="Broth"))
    assert spoken(client, made) == (5, "Less salt") and spoken(member(platform), made) == (5, "Less salt")
    assert client.post(f"{RECORDS}/{rated['id']}/undo", json={"operation_id": "undo"}).status_code == 200
    assert spoken(client, made) == (3, "Less salt")


def test_meal_ratings_count_in_the_summaries(platform):
    client = platform.register()
    curry, rice = cook(client, "Curry"), cook(client, "Rice")
    for number, rating in enumerate((5, 3)):
        cooked(client, curry, rice, key=f"cook-{number}", dishes=[said("dish-0", rating)])
    assert (summary(client, curry), summary(client, rice)) == ((2, 1, 3), (2, 0, None))
    listed = {each["id"]: each for each in client.get("/api/recipe-summaries").json()["recipes"]}
    assert (listed[curry["id"]]["clean_plates_count"], listed[curry["id"]]["last_rating"]) == (1, 3)


def test_two_dishes_of_one_recipe_count_once(platform):
    client = platform.register()
    made = cook(client, "Curry")
    # Answered in the other order: the place in the meal decides, not that in the request.
    cooked(client, made, made, dishes=[said("dish-1", 1, "Second"), said("dish-0", 5, "First")])
    assert (summary(client, made), spoken(client, made)) == ((1, 0, 1), (1, "Second"))

    other = cook(client, "Rice")
    session = cook_session(client, [dish_of(other, id="one"), dish_of(other, id="two")], "apart")
    finished(client, session, review(client, session, "two", operation="two"), "two", dishes=[said("two", 1, "Early")])
    finished(client, session, review(client, session, "one", operation="one", version=2), "one", dishes=[said("one", 5, "Late")])
    assert (summary(client, other), spoken(client, other)) == ((1, 1, 5), (5, "Late"))


def test_a_rating_has_the_time_of_its_own_record(platform):
    client = platform.register()
    made = cook(client, "Curry")
    session = cook_session(client, [dish_of(made, id="one"), dish_of(made, id="two")])
    finished(client, session, review(client, session, "one"), "one", dishes=[said("one", 5, "Old")])
    cooked(client, made, key="between", dishes=[said(rating=3, note="New")])
    finished(client, session, review(client, session, operation="two", version=2), "two")
    assert (summary(client, made), spoken(client, made)) == ((2, 1, 3), (3, "New"))


def test_past_cooks_of_a_saved_meal(platform):
    client = platform.register()
    curry, rice = cook(client, "Curry"), cook(client, "Rice")
    sunday, monday = saved_meal(client, curry, rice), saved_meal(client, rice, name="Monday", operation="monday")
    made = []
    for key, chosen in (("one", sunday), ("two", monday), ("three", sunday)):
        session = from_meal(client, chosen, key)
        shown = review(client, session, operation="review " + key)
        made.append(finished(client, session, shown, key, dishes=[
            said(scope["scope_id"], 5, key) for scope in shown["scopes"] if scope["recipe_id"] == rice["id"]]))
    cooked(client, curry, key="alone")
    first, other, last = made
    assert [each["id"] for each in history(client, meal_id=sunday["id"])] == [last["id"], first["id"]]
    assert [each["id"] for each in history(client, meal_id=monday["id"])] == [other["id"]]
    assert history(client, meal_id=monday["id"], recipe_id=curry["id"]) == []
    assert len(history(client, meal_id=sunday["id"], recipe_id=curry["id"])) == 2 and len(history(client)) == 4
    assert history(client, meal_id=sunday["id"])[0]["dishes"] == [
        {"scope_id": scope["scope_id"], "recipe_id": each["id"], "title": title, "rating": rating, "note": note}
        for scope, each, title, rating, note in zip(last["scopes"], (curry, rice), ("Curry", "Rice"), (None, 5), (None, "three"))]


def test_a_record_from_before_still_reads(platform):
    client = platform.register()
    made = cook(client, "Curry")
    record = cooked(client, made, dishes=[said(rating=5, note="Kept")])
    old = {name: value for name, value in record.items() if name not in ("ran_out", "leftovers", "answers")}
    old["scopes"] = [{name: value for name, value in scope.items() if name not in UNANSWERED} for scope in old["scopes"]]
    with sqlite3.connect(platform.path) as db:
        trigger, = db.execute("SELECT sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='meal_cook_records' AND sql LIKE '%UPDATE%'").fetchone()
        name, = db.execute("SELECT name FROM sqlite_schema WHERE sql = ?", (trigger,)).fetchone()
        db.execute(f"DROP TRIGGER {name}")
        db.execute("UPDATE meal_cook_records SET result = ?", (json.dumps(old),))
        db.execute(trigger)
    assert client.get(f"{RECORDS}/{record['id']}").json() == old
    assert [(each["rating"], each["note"]) for each in history(client)[0]["dishes"]] == [(None, None)]
    assert (summary(client, made), spoken(client, made)) == ((1, 0, None), (None, None))


# What ran out


def test_a_review_lists_the_foods_it_uses(platform):
    client = platform.register()
    quantity_mode(client, OIL)
    count(client, BUTTER, "100")
    count(client, BUTTER, "1", "can", basis="400 g")
    presence(client, SALT, "low")
    salty = line("5 g salt", choice("salt", SALT, "5"))
    evening = Kitchen(client, dish_of(cook(client, "Salad", salty, either("10")), id="salad"))
    made = cook(client, "Curry", butter("10"), {**line("1 g garam masala", choice("garam masala", "food:garam-masala", "1")), "optional": True},
                either("20"), {"text": "a handful of love"}, butter("5"))
    chosen = {**picked(made, 1, 0, included=False, inclusion_explicit=True), **picked(made, 2, 1)}
    session = cook_session(client, [dish_of(made, id=name, selections=chosen) for name in ("curry", "again")], "curries")
    before = everything(platform)
    shown = review(client, session, "curry")
    assert changed(before, everything(platform)) <= {"meal_cook_reviews", "operations"}
    listed = {each["id"]: each for each in shown["foods"]}
    # Two dishes use both once, and the optional spice is left out.
    assert [each["id"] for each in shown["foods"]] == [BUTTER, OIL]
    assert listed[BUTTER] == {"id": BUTTER, "name": "Butter", "mode": "quantity", "stock": [
        {"unit": "can", "state": "", "basis": "400 g", "value": "1", "estimated": False, "stale": False, "version": 1},
        {"unit": "g", "state": "", "basis": "", "value": "100", "estimated": False, "stale": False, "version": 1}]}
    assert (listed[OIL]["mode"], listed[OIL]["stock"]) == ("quantity", [])

    # A batch names what it is made of and not what is made of it. Food tracked by level has one row.
    found = review(client, evening.session, operation="evening")["foods"]
    salt, = [each for each in found if each["id"] == SALT]
    assert (salt["name"], salt["mode"]) == ("Salt", "presence") and salt["stock"] == [{"unit": "presence", "state": "", "basis": "", "value": "low",
                                  "estimated": False, "stale": False, "version": 1}]
    assert evening.flour in [each["id"] for each in found] and evening.food not in [each["id"] for each in found]


def test_a_substitute_cannot_run_out(platform):
    """Stock never lowers for one, and it may be no food of the catalog."""
    client = platform.register()
    made = cook(client, "Toast", butter("10"))
    session = cook_session(client, [dish_of(made, id="dish", selections=picked(
        made, 0, 0, substitute="ghee", substitution_factor="1"))])
    assert review(client, session)["foods"] == []


def test_an_old_way_of_tracking_is_not_listed(platform):
    client = platform.register()
    presence(client, BUTTER, "full")
    track(client, BUTTER, "quantity")
    session, _ = toast(client, stocked=None)
    shown = review(client, session)
    assert shown["foods"] == [{"id": BUTTER, "name": "Butter", "mode": "quantity", "stock": []}]
    only, = finished(client, session, shown, ran_out=[BUTTER])["ran_out"]
    assert only["stock_changes"] == [] and only["shopping_item_id"]


def test_a_counted_food_that_ran_out_reads_zero_everywhere(platform):
    client = platform.register()
    count(client, BUTTER, "20", state="frozen")
    count(client, BUTTER, "1", "can", basis="400 g")
    recount(client, BUTTER)
    count(client, BUTTER, "0", state="melted")
    count(client, BUTTER, "250", estimated=True)
    session, _ = toast(client, stocked=None)
    shown = review(client, session)
    record = finished(client, session, shown, ran_out=[BUTTER])
    assert sorted(balance(client)) == [("0", False)] * 4
    only, = record["ran_out"]
    assert (only["food_id"], only["food"], only["mode"]) == (BUTTER, "Butter", "quantity")
    told_changes = {(each["unit"], each["state"], each["basis"]): (each["before"], each["after"]) for each in only["stock_changes"]}
    assert told_changes[("g", "", "")] == ("150", "0") and ("g", "melted", "") not in told_changes
    assert set(told_changes) == {("g", "", ""), ("g", "frozen", ""), ("can", "", "400 g")}
    reasons = rows(platform, "SELECT reason FROM stock_changes WHERE reason LIKE 'Ran out%'")
    assert set(reasons) == {(f"Ran out in cook {record['id']}",)} and len(reasons) == len(only["stock_changes"])


@pytest.mark.parametrize("level", ["full", "low", "unknown", None, "out"])
def test_a_level_goes_to_out(platform, level):
    client = platform.register()
    presence(client, BUTTER, level) if level else track(client, BUTTER, "presence")
    session, _ = toast(client, stocked=None)
    record = finished(client, session, review(client, session), ran_out=[BUTTER])
    assert balance(client) == [("out", False)]
    changes = [(each["before"], each["after"]) for each in record["ran_out"][0]["stock_changes"]]
    assert changes == ([] if level == "out" else [(level or "unknown", "out")])
    assert on_list(client) == [("Butter", BUTTER, "ran_out")]


@pytest.mark.parametrize("mode", ["untracked", "always", "quantity"])
def test_an_untracked_food_only_goes_on_the_list(platform, mode):
    client = platform.register()
    if mode != "quantity":
        count(client, BUTTER, "70")
        track(client, BUTTER, mode)
    session, _ = toast(client, stocked=None)
    before = everything(platform)
    record = finished(client, session, review(client, session), ran_out=[BUTTER])
    after = everything(platform)
    assert [after[name] for name in after if name.startswith("stock_")] == [before[name] for name in before if name.startswith("stock_")]
    only, = record["ran_out"]
    assert (only["mode"], only["stock_changes"]) == (mode, []) and on_list(client) == [("Butter", BUTTER, "ran_out")]


def test_a_food_is_listed_once(platform):
    client = platform.register()
    foods = {name: ident for name, ident in (("Butter", BUTTER), ("Salt", SALT), ("Olive oil", OIL))}

    def ran_out(key, *names):
        made = cook(client, "Dish " + key, *(line(f"1 g {name}", choice(name.lower(), foods[name], "1")) for name in names))
        record = cooked(client, made, key=key, ran_out=[foods[name] for name in names])
        return [each["shopping_item_id"] for each in record["ran_out"]]

    first, = ran_out("one", "Butter")
    item, = shopping(client)["items"]
    assert (item["id"], item["name"], item["food"]["id"], item["amount"], item["unit"], item["added_from"]) == (
        first, "Butter", BUTTER, None, None, "ran_out")
    assert ran_out("again", "Butter") == [None]
    ticked = tick(client, item).json()
    assert ran_out("ticked", "Butter") == [None]
    buy(client, (ticked, {"amount": "100", "unit": "g"}))
    second, = ran_out("bought", "Butter")
    assert second not in (None, first)
    assert remove(client, next(each for each in shopping(client)["items"] if each["id"] == second)).is_success

    # A line that a cook typed by hand says the same without a food, and another food with this name does not.
    typed, = add(client, {"name": " BUTTER", "food_id": None}, key="type")
    assert (typed["food"], ran_out("typed", "Butter")) == (None, [None])
    assert remove(client, typed, "typed away").is_success
    add(client, {"name": "Butter", "food_id": OIL}, key="add other")
    assert ran_out("other", "Butter", "Salt")[0] is not None
    household, = rows(platform, "SELECT household_id FROM users WHERE username='alice'")[0]
    redirect(platform.app.state.engine, household, OIL, "food:ghee")
    foods["Ghee"] = "food:ghee"
    assert ran_out("merged", "Ghee") == [None]


def test_a_food_that_changed_since_is_not_emptied(platform):
    client = platform.register()
    presence(client, BUTTER, "low")
    presence(client, SALT, "low")
    made = cook(client, "Curry", butter("5"), line("5 g salt", choice("salt", SALT, "5")))
    session = cook_session(client, [dish_of(made, id="dish")])
    shown = review(client, session)

    def set_level(value, version, key, food=BUTTER):
        assert client.post("/api/stock/change", json={
            "operation_id": key, "food_id": food, "action": "recalibrate", "version": version, "presence": value,
            "reason": "Bought"}).status_code == 200
    set_level("full", 1, "bought")
    before = everything(platform)
    for deduct in (True, False):
        detail = refused(finish(client, session, shown, ran_out=[BUTTER], deduct=deduct), 409, "stock_changed")
        assert "food_id" not in detail and "Butter" in detail["message"]
    # The same level again was still looked at since.
    set_level("low", 2, "back")
    refused(finish(client, session, shown, ran_out=[BUTTER]), 409, "stock_changed")
    assert balance(client) == [("low", False)] and before["meal_cook_records"] == []
    finished(client, session, shown, ran_out=[SALT])
    assert (balance(client), balance(client, SALT)) == ([("low", False)], [("out", False)])

    counted = cook_session(client, [dish_of(made, id="dish")], "counted")
    shown = review(client, counted, operation="tracked")
    track(client, BUTTER, "untracked")
    refused(finish(client, counted, shown, "tracked", ran_out=[BUTTER], deduct=False), 409, "stock_changed")


def test_a_merged_food_is_not_emptied_by_its_old_name(platform):
    client = platform.register()
    session, _ = toast(client, stocked=None)
    shown = review(client, session)
    household, = rows(platform, "SELECT household_id FROM users WHERE username='alice'")[0]
    redirect(platform.app.state.engine, household, BUTTER, "food:ghee")
    refused(finish(client, session, shown, ran_out=[BUTTER], deduct=False), 409, "stock_changed")


def test_a_food_that_ran_out_is_missing(platform):
    client = platform.register()
    session, made = toast(client, "10", stocked="500")
    assert client.get(f"/api/recipe-summaries/{made['id']}").json()["status"] == "ready"
    finished(client, session, review(client, session), ran_out=[BUTTER])
    assert balance(client) == [("0", False)]
    shown = client.get(f"/api/recipe-summaries/{made['id']}").json()
    assert (shown["status"], [each["name"] for each in shown["missing"]]) == ("missing", ["Butter"])


# Leftovers


def test_leftovers_are_planned(platform):
    client = platform.register()
    curry, rice = cook(client, "Curry"), cook(client, "Rice")
    first = plan(client, recipe_id=rice["id"], planned_on=DAY, slot="lunch")
    record = cooked(client, curry, rice, leftovers=[rest("dish-0")])
    before, made = planned(client, DAY, DAY)
    assert before["id"] == first["id"] and before["version"] == first["version"]
    assert (made["kind"], made["recipe_id"], made["portions"], made["planned_on"], made["slot"], made["leftover_of_id"]) == (
        "leftovers", curry["id"], 3, DAY, "lunch", None)
    assert record["leftovers"] == [{**rest("dish-0"), "planned_meal_id": made["id"], "leftover_of_id": None, "problem": None, "reason": None}]

    sunday = saved_meal(client, curry, rice)
    session = from_meal(client, sunday)
    record = finished(client, session, review(client, session, operation="whole"), "whole", leftovers=[rest(None, 2, "2026-12-26", "dinner")])
    only, = planned(client, "2026-12-26", "2026-12-26")
    assert (only["kind"], only["meal_id"], only["recipe_id"], only["portions"]) == ("leftovers", sunday["id"], None, 2)
    assert record["leftovers"][0]["planned_meal_id"] == only["id"]


def test_leftovers_name_the_plan_that_was_cooked(platform):
    client = platform.register()
    curry, rice = cook(client, "Curry"), cook(client, "Rice")

    def rows_of(saved):
        return rows(platform, f"SELECT * FROM planned_meals WHERE id = '{saved['id']}'")
    session = cook_session(client, [dish_of(curry, id="curry"), dish_of(rice, id="rice")])
    cooking = link(client, plan(client, recipe_id=curry["id"]), session=session["id"]).json()
    before = rows_of(cooking)
    record = finished(client, session, review(client, session), leftovers=[rest("curry"), rest("rice")])
    assert [each["leftover_of_id"] for each in record["leftovers"]] == [cooking["id"], None]
    assert rows_of(cooking) == before and shown_plan(client, cooking)["status"] == "cooked"
    assert [each["leftover_of_id"] for each in planned(client, DAY, DAY)] == [cooking["id"], None]

    sunday = saved_meal(client, curry, rice)
    for key, scoped in (("whole", False), ("dish", True)):
        session = from_meal(client, sunday, key)
        saved = link(client, plan(client, key, meal_id=sunday["id"]), key, session=session["id"]).json()
        shown = review(client, session, operation="review " + key)
        only, = finished(client, session, shown, key, leftovers=[
            rest(shown["scopes"][0]["scope_id"] if scoped else None)])["leftovers"]
        assert only["leftover_of_id"] == (None if scoped else saved["id"]) and shown_plan(client, saved)["status"] == "cooked"


def fill_day(client, made, many):
    for number in range(many):
        plan(client, f"full-{number}", recipe_id=made["id"], planned_on=DAY)


def test_leftovers_that_cannot_be_planned_say_why(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    curry, rice = cook(client, "Curry", butter("10")), cook(client, "Rice")
    fill_day(client, rice, 19)
    session = cook_session(client, [dish_of(curry, id="curry"), dish_of(rice, id="rice")])
    record = finished(client, session, review(client, session), dishes=[said("rice", 5)], ran_out=[BUTTER],
                      leftovers=[rest("curry"), rest("rice")])
    first, second = record["leftovers"]
    assert first["planned_meal_id"] and first["problem"] is None
    assert (second["planned_meal_id"], second["leftover_of_id"], second["problem"]) == (None, None, "day_full") and "20" in second["reason"]
    assert len(planned(client, DAY, DAY)) == 20 and balance(client) == [("0", False)] and spoken(client, rice)[0] == 5

    session = cook_session(client, [dish_of(curry, id="curry")], "cook archived")
    shown = review(client, session, operation="archived")
    archive(client, curry)
    only, = finished(client, session, shown, "archived", leftovers=[rest("curry", planned_on="2026-12-27")])["leftovers"]
    assert (only["planned_meal_id"], only["problem"]) == (None, "recipe_archived") and only["reason"]

    sunday = saved_meal(client, rice)
    session = from_meal(client, sunday)
    first = finished(client, session, review(client, session, operation="deleted first"), "deleted first")
    # Deleting is refused while a cook goes on, so only the copy of a cook that was taken back can miss its meal.
    assert client.request("DELETE", f"/api/meals/{sunday['id']}", json={"operation_id": "delete", "version": sunday["version"]}).is_success
    session = client.post(f"{RECORDS}/{first['id']}/undo", json={"operation_id": "undo"}).json()
    shown = review(client, session, operation="deleted")
    only, = finished(client, session, shown, "deleted", leftovers=[rest(None, planned_on="2026-12-27")])["leftovers"]
    assert (only["planned_meal_id"], only["problem"]) == (None, "meal_deleted") and only["reason"]
    assert planned(client, "2026-12-27", "2026-12-27") == []


# Stock and estimates


def test_done_accepts_the_listed_estimates(platform):
    client = platform.register()
    made = cook(client, "Toast", butter("100"), line("2 glugs milk", choice("milk", None, "2", "glug")))
    count(client, BUTTER, "1000", estimated=True)

    def finish_with(key, *edits):
        session = cook_session(client, [dish_of(made, id="dish")], key)
        shown = review(client, session, operation="review " + key)
        assert (lines(shown)[0]["needs_approval"], lines(shown)[0]["taken"]) == (True, "100")
        return finished(client, session, shown, key, edits=[change(shown, index, **fields) for index, fields in edits])

    def taken(record):
        first, second = lines(record)
        return first["actual"], first["estimate_accepted"], first["note"], second["note"]
    assert taken(finish_with("silent")) == ("100", True, "", "")
    declined = finish_with("declined", (0, {"accept_estimate": False}))
    assert taken(declined) == ("0", False, "", "") and lines(declined)[0]["reason"] == "Estimate not approved"
    assert taken(finish_with("noted", (0, {"note": "Melted"}), (1, {"note": "Oat"}))) == ("100", True, "Melted", "Oat")
    assert taken(finish_with("explicit", (0, {"accept_estimate": True}))) == ("100", True, "", "")
    assert taken(finish_with("skipped", (0, {"skip": True})))[:2] == ("0", False)
    assert balance(client) == [("700", True)]
    told_apart = [event["choice"] for key, event in events(platform, "cook.consume") if key.endswith(lines(declined)[0]["line_id"] + '"]')]
    assert told_apart == ["passive", "passive", "deliberate", "deliberate", "deliberate"]


def test_a_trusted_estimate_can_be_declined(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    assert client.post("/api/preferences/trusted-estimates", json={"operation_id": "trust", "enabled": True}).is_success
    first, second = cook(client, "Range", ranged()), cook(client, "Exact", butter("30"))
    session = cook_session(client, [dish_of(first, id="range"), dish_of(second, id="exact")])
    shown = review(client, session)
    assert [(lines(shown, scope)[0]["taken"], lines(shown, scope)[0]["needs_approval"]) for scope in ("range", "exact")] == [
        ("60", False), ("30", False)]
    record = finished(client, session, shown, edits=[change(shown, 0, scope, accept_estimate=False) for scope in ("range", "exact")])
    assert [(lines(record, scope)[0]["actual"], lines(record, scope)[0]["reason"]) for scope in ("range", "exact")] == [
        ("0", "Estimate not approved"), ("30", "Deducted")]
    assert balance(client) == [("70", False)]


def test_a_review_shows_what_done_takes(platform):
    client = platform.register()
    count(client, BUTTER, "80")
    first, second = cook(client, "Range", ranged()), cook(client, "Exact", butter("50"))
    session = cook_session(client, [dish_of(first, id="range"), dish_of(second, id="exact")])
    shown = review(client, session)
    range_line, exact = lines(shown, "range")[0], lines(shown, "exact")[0]
    assert [(each["actual"], each["taken"], each["needs_approval"]) for each in (range_line, exact)] == [
        ("0", "60", True), ("50", "20", False)]
    assert balance(client) == [("80", False)]
    record = finished(client, session, shown)
    assert [lines(record, scope)[0]["actual"] for scope in ("range", "exact")] == ["60", "20"]
    assert not any("taken" in each for scope in record["scopes"] for each in scope["lines"])


def test_done_without_lowering_stock(platform):
    evening = Dinner(platform.register())
    client, before = evening.client, evening.kitchen.stock()
    record = evening.press(deduct=False, ran_out=[BUTTER]).json()["cook_record"]
    # What the cook keeps as a food is added all the same.
    assert before == ("1000", None) and evening.kitchen.stock() == ("1000", "600")
    assert balance(client) == [("0", False)] and record["ran_out"][0]["stock_changes"][0]["before"] == "100"
    assert {each["actual"] for scope in record["scopes"] for each in scope["lines"]} == {"0"}
    assert not any(each["estimate_accepted"] for scope in record["scopes"] for each in scope["lines"])


def test_single_recipe_recording_is_untouched(platform):
    client = platform.register()
    count(client, BUTTER, "100", estimated=True)
    made = cook(client, "Toast", butter("40"))
    record_single(client, review_single(client, made, "review one"), "one", rating=4)
    assert balance(client) == [("100", True)] and spoken(client, made) == (4, None)
    shown = review_single(client, made, "review two")
    record_single(client, shown, "two", edits=[cook_edit(shown, accept_estimate=True)], rating=2)
    assert balance(client) == [("60", True)] and spoken(client, made) == (2, None)
    assert ask_record(client, review_single(client, made, "review three"), "three", rating=6).status_code == 422


def test_a_meal_takes_a_very_long_fraction(platform):
    from tests.test_platform_exact_amounts import flour, measurement, session_of
    client = platform.register()
    stock(client, FLOUR, "3000", "ml", "flour")
    measurement(client, {"id": FLOUR, "name": "wheat flour"}, "cup", convention="us_customary")
    session = session_of(client, cook(client, "Bread", flour("1", "lb")))
    record = finished(client, session, review(client, session))
    assert lines(record)[0]["actual"] == "7154307927210367/8000000000000"
    assert balance(client, FLOUR) == [("16845692072789633/8000000000000", False)]


# The record


def test_the_record_keeps_what_an_undo_needs(platform):
    evening = Dinner(platform.register())
    client, sent = evening.client, evening.body
    add(client, {"name": "butter", "food_id": None})
    record = evening.press().json()["cook_record"]
    assert client.get(f"{RECORDS}/{record['id']}").json() == record
    answers = record["answers"]
    # An edit without `accept_estimate` is kept without it, or sending it again would say more than the cook did.
    assert answers == sent and "accept_estimate" not in answers["edits"][0]
    flour, spread = record["ran_out"]
    assert (flour["food"], spread["food"], spread["shopping_item_id"]) == ("Pizza flour", "Butter", None)
    assert [each["id"] for each in shopping(client)["items"] if each["food"]] == [flour["shopping_item_id"]]
    assert [(each["unit"], each["before"], each["after"]) for each in flour["stock_changes"]] == [("g", "300", "0")]
    named = {each["id"] for food in record["ran_out"] for each in food["stock_changes"]}
    assert named == {ident for ident, in rows(platform, "SELECT id FROM stock_changes WHERE reason LIKE 'Ran out%'")}
    plans = {each["id"] for each in planned(client, DAY, "2026-12-26")}
    assert {each["planned_meal_id"] for each in record["leftovers"]} == plans and len(plans) == 2
    assert [each["leftover_of_id"] for each in record["leftovers"]] == [evening.plan["id"], None]
    batch = next(scope for scope in record["scopes"] if scope["batch_id"])
    assert (batch["rating"], batch["note"]) == (None, None)


def test_each_answer_is_observed_once(platform):
    evening = Dinner(platform.register())
    discard_success(evening.press)
    assert evening.press().status_code == 200
    found = events(platform, "")
    kinds = {}
    for key, event in found:
        if key.startswith(("cook.rated:", "cook.ran_out:")):
            assert event["choice"] == "deliberate"
        kinds.setdefault(key.split(":")[0], []).append(key)
    assert (len(kinds["cook.rated"]), len(kinds["cook.ran_out"])) == (2, 2)
    assert sum(key.startswith("planned_meal.saved:") for key, _ in found) == 2
    assert len(rows(platform, "SELECT 1 FROM shopping_items")) == 2
    assert sum(event["action"].startswith("shopping") for _, event in found) == 2
    assert not any("More lime" in json.dumps(event) for _, event in found)


# All or nothing


def test_a_failure_after_any_write_leaves_nothing(platform):
    evening = Dinner(platform.register())
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        evening.press()
    assert everything(platform) == before
    assert failing(platform, evening.press) > 25
    record = evening.press().json()["cook_record"]
    after = everything(platform)
    assert {"stock_balances", "stock_changes", "shopping_items", "planned_meals", "meal_cook_records", "meal_cook_scopes",
            "observations", "operations", "meal_cook_reviews"} <= changed(before, after)
    assert record["ran_out"] and record["leftovers"] and evening.kitchen.stock() == ("0", "600")


def test_a_malformed_done_changes_nothing(platform):
    client = platform.register()
    evening = Dinner(client)
    batch, flour = evening.kitchen.batch, evening.kitchen.flour
    before = everything(platform)
    refusals = [
        *({"dishes": [said("pizza", rating)]} for rating in (4, 0, 2, 6, "5", True, 3.5)),
        {"dishes": [said("pizza", note="x" * 4001)]}, {"dishes": [said(batch, 5)]}, {"dishes": [said("other", 5)]},
        {"dishes": [said("pizza", 5), said("pizza", 5)]},
        {"ran_out": [OIL]}, {"ran_out": [flour, flour]}, {"ran_out": [evening.kitchen.food]},
        *({"leftovers": [rest("pizza", portions)]} for portions in (0, 1001, 1.5, True)),
        {"leftovers": [rest("pizza", planned_on="2026-13-01")]}, {"leftovers": [rest("pizza", slot="brunch")]},
        {"leftovers": [rest("pizza"), rest("pizza", slot="dinner")]}, {"leftovers": [rest(batch)]}, {"leftovers": [rest(None)]},
        {"leftovers": [{name: value for name, value in rest().items() if name != "scope_id"}]},
        {"outputs": [evening.kitchen.keep(credit={"food_id": flour})], "ran_out": [flour]}]
    for body in refusals:
        response = evening.press(**body)
        assert response.status_code == 422, (body, response.text)
    assert everything(platform) == before

    curry, rice = cook(client, "Curry"), cook(client, "Rice")
    session = from_meal(client, saved_meal(client, curry, rice))
    whole = review(client, session, operation="whole")
    one, two = [scope["scope_id"] for scope in whole["scopes"]]
    before = everything(platform)
    assert finish(client, session, whole, leftovers=[rest(None), rest(one)]).status_code == 422
    assert finish(client, session, whole, leftovers=[rest(None), rest(None)]).status_code == 422
    assert everything(platform) == before
    some = review(client, session, one, operation="some")
    assert finish(client, session, some, leftovers=[rest(None)]).status_code == 422
    finished(client, session, some, "one")
    # The last part can plan what is left of the whole.
    last = finished(client, session, review(client, session, operation="last", version=2), "last", leftovers=[rest(None)])
    assert last["leftovers"][0]["planned_meal_id"] and two == last["scopes"][0]["scope_id"]


def test_a_repeat_returns_the_first_answer(platform):
    evening = Dinner(platform.register())
    client = evening.client
    discard_success(evening.press)
    first = evening.press().json()
    count(client, BUTTER, "900", operation="counted", version=3)
    for each in planned(client, DAY, "2026-12-26"):
        assert drop(client, each, each["id"]).is_success
    items = shopping(client)["items"]
    buy(client, *[(tick(client, item, item["id"]).json(), {"amount": "100", "unit": "g"}) for item in items])
    before = everything(platform)
    again = evening.press()
    assert (again.status_code, again.json()) == (200, first) and everything(platform) == before
    others = [{"dishes": [said("pizza", 3, "More lime"), said("salad", 1)]}, {"dishes": [said("pizza", 5, "More salt"), said("salad", 1)]},
              {"ran_out": [BUTTER]}, {"leftovers": [rest("pizza", 4)]}, {"leftovers": [rest("pizza", planned_on="2026-12-27")]},
              {"leftovers": [rest("pizza", slot="snack")]}, {"deduct": False}]
    for other in others:
        refused(evening.press(**other), 409, "key_reused")
    assert everything(platform) == before


def test_two_devices_finish_once(platform):
    evening = Dinner(platform.register())
    phone = platform.login()
    left, right = race_writes(platform.app.state.engine, evening.press,
                              lambda: finish(phone, evening.session, evening.shown, **evening.body))
    assert (left.status_code, right.status_code) == (200, 200) and left.json() == right.json()
    once(platform, evening)


def once(platform, evening):
    assert evening.kitchen.stock() == ("0", "600") and balance(evening.client) == [("0", False)]
    assert len(rows(platform, "SELECT 1 FROM meal_cook_records")) == 1
    assert len(on_list(evening.client)) == 2 and len(planned(evening.client, DAY, "2026-12-26")) == 2


def test_only_the_household_finishes_and_reads(platform):
    alice, bob, guest = platform.register(), platform.register("bob"), platform.client()
    made = cook(alice, "Curry")
    sunday = saved_meal(alice, made)
    session = from_meal(alice, sunday)
    shown = review(alice, session)
    before = everything(platform)
    refused(finish(bob, session, shown), 404, "not_found")
    refused(ask_review(bob, session, operation="bob"), 404, "not_found")
    refused(finish(alice, {"id": "unknown"}, shown), 404, "not_found")
    for client, status in ((guest, 401), (bob, 404)):
        assert client.get(RECORDS, params={"meal_id": sunday["id"]}).status_code == status
        assert client.get(RECORDS, params={"recipe_id": made["id"]}).status_code == status
        assert client.get(f"/api/recipes/{made['id']}").status_code == status
    assert finish(guest, session, shown).status_code == ask_review(guest, session, operation="guest").status_code == 401
    assert everything(platform) == before
    record = finished(alice, session, shown)
    assert bob.get(f"{RECORDS}/{record['id']}").status_code == 404 and guest.get(f"{RECORDS}/{record['id']}").status_code == 401
    assert history(bob) == [] and alice.get(RECORDS, params={"meal_id": "unknown"}).status_code == 404
    assert alice.request("DELETE", f"/api/meals/{sunday['id']}", json={"operation_id": "gone", "version": sunday["version"]}).is_success
    assert alice.get(RECORDS, params={"meal_id": sunday["id"]}).status_code == 404 and len(history(alice)) == 1


# Two at once


@pytest.mark.parametrize("whole", [True, False])
def test_two_people_press_done(platform, whole):
    evening = Dinner(platform.register())
    mia, client = member(platform), evening.client
    scopes = [] if whole else ["pizza", evening.kitchen.batch]
    body = evening.body if whole else {**evening.body, "edits": [], "dishes": [said("pizza", 5)],
                                       "ran_out": [evening.kitchen.flour], "leftovers": [rest("pizza")]}
    mine = review(client, evening.session, *scopes, operation="mine")
    theirs = review(mia, evening.session, *scopes, operation="theirs")
    replies = race_writes(platform.app.state.engine, lambda: finish(client, evening.session, mine, "mine", **body),
                          lambda: finish(mia, evening.session, theirs, "theirs", **body))
    assert sorted(each.status_code for each in replies) == [200, 409 if whole else 404]
    lost, = [each for each in replies if not each.is_success]
    refused(lost, lost.status_code, "already_closed" if whole else "not_found")
    if whole:
        once(platform, evening)
    else:
        assert evening.kitchen.stock() == ("0", "600") and len(on_list(client)) == len(planned(client, DAY, DAY)) == 1
        assert opened(client, evening.session["id"])["state"] == "active"


def both(platform, first, second):
    """The same two writes at once, and then what came first is in the hands of SQLite."""
    return race_writes(platform.app.state.engine, first, second)


@pytest.mark.parametrize("order", ["purchase", "done", "race"])
def test_done_races_a_purchase(platform, order):
    client = platform.register()
    mia = member(platform)
    session, _ = toast(client)
    item, = add(mia, {"name": "Butter", "food_id": BUTTER, "amount": "500", "unit": "g"})
    ticked = tick(mia, item).json()
    shown = review(client, session)

    def done():
        return finish(client, session, shown, ran_out=[BUTTER])

    def purchase():
        return mia.post("/api/shopping-list/receive", json={"operation_id": "buy", "items": [{"id": item["id"], "version": ticked["version"]}]})
    if order == "race":
        finish_reply, bought = both(platform, done, purchase)
    else:
        calls = {"purchase": purchase, "done": done}
        replies = {name: calls[name]() for name in (order, *(calls.keys() - {order}))}
        finish_reply, bought = replies["done"], replies["purchase"]
        assert finish_reply.is_success == (order == "done")
    assert bought.is_success and bought.json()["left_items"] == [], bought.text
    if finish_reply.is_success:
        assert balance(client) == [("500", False)]
    else:
        refused(finish_reply, 409, "stock_changed")
        assert balance(client) == [("600", False)] and rows(platform, "SELECT 1 FROM meal_cook_records") == []


@pytest.mark.parametrize("order", ["remove", "done", "race"])
def test_done_races_a_change_of_the_plan(platform, order):
    client = platform.register()
    mia, made = member(platform), cook(client, "Curry")
    session = cook_session(client, [dish_of(made, id="dish")])
    saved = link(client, plan(client, recipe_id=made["id"]), session=session["id"]).json()
    shown = review(client, session)
    calls = {"done": lambda: finish(client, session, shown, leftovers=[rest()]), "remove": lambda: drop(mia, saved)}
    if order == "race":
        both(platform, calls["done"], calls["remove"])
    else:
        for name in (order, *(calls.keys() - {order})):
            assert calls[name]().is_success
    only, = planned(client, DAY, DAY)
    assert (only["kind"], only["portions"], only["leftover_of_id"]) == ("leftovers", 3, None)
    assert opened(client, session["id"])["state"] == "completed" and planned(client) == []


def test_done_races_for_the_last_place_of_a_day(platform):
    client = platform.register()
    mia, made = member(platform), cook(client, "Curry")
    fill_day(client, made, 19)
    session = cook_session(client, [dish_of(made, id="dish")])
    shown = review(client, session)
    done, other = both(platform, lambda: finish(client, session, shown, leftovers=[rest()]),
                       lambda: mia.post("/api/planned-meals", json={"operation_id": "last", "planned_on": DAY, "slot": "dinner",
                                                                    "kind": "cook", "recipe_id": made["id"]}))
    only, = done.json()["cook_record"]["leftovers"]
    assert done.status_code == 200 and (only["problem"] == "day_full") == other.is_success
    assert len(planned(client, DAY, DAY)) == 20


@pytest.mark.parametrize("order", ["add", "done", "race"])
def test_done_races_a_change_of_the_list(platform, order):
    client = platform.register()
    mia = member(platform)
    session, _ = toast(client)
    shown = review(client, session)
    calls = {"done": lambda: finish(client, session, shown, ran_out=[BUTTER]),
             "add": lambda: mia.post("/api/shopping-list/items", json={
                 "operation_id": "add", "items": [{"name": "Butter", "food_id": BUTTER}]})}
    if order == "race":
        done, added = both(platform, calls["done"], calls["add"])
    else:
        replies = {name: calls[name]() for name in (order, *(calls.keys() - {order}))}
        done, added = replies["done"], replies["add"]
    assert done.is_success and added.is_success
    item = done.json()["cook_record"]["ran_out"][0]["shopping_item_id"]
    reasons = sorted(reason for *_, reason in on_list(client))
    assert reasons == (["ran_out", "typed"] if item else ["typed"])
    assert order == "race" or (item is None) == (order == "add")


# Kept


def test_answers_survive_restart_and_restore(tmp_path):
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path) as instance:
        evening = Dinner(instance.register())
        record = evening.press().json()["cook_record"]
        before = everything(instance)
        read = [(spoken(evening.client, each), summary(evening.client, each)) for each in (evening.pizza, evening.salad)]
        told_history = history(evening.client)
        list_and_plan = shopping(evening.client), planned(evening.client, DAY, "2026-12-26")
    restore_backup(path, restored)
    for place in (path, restored):
        with installation(place) as instance:
            found = everything(instance)
            assert {name for name in before if before[name] != found[name]} <= {"sessions"}
            client = instance.login()
            assert client.get(f"{RECORDS}/{record['id']}").json() == record
            assert [(spoken(client, each), summary(client, each)) for each in (evening.pizza, evening.salad)] == read
            assert history(client) == told_history
            assert (shopping(client), planned(client, DAY, "2026-12-26")) == list_and_plan


def test_a_rated_recipe_is_not_removed(platform):
    client = platform.register()
    made = cook(client, "Curry")
    cooked(client, made, dishes=[said(rating=5)], leftovers=[rest()])
    archive(client, made)
    preview = removal(client, made)
    assert preview["blocked_reason"]
    before = everything(platform)
    assert purge(client, made, preview["preview_digest"], "purge").status_code == 409
    assert everything(platform) == before
