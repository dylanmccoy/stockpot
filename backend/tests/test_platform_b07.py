"""B07: start a cook and its first timer in one request, and read where every cook is."""
from fractions import Fraction
import json
import sqlite3

import pytest

from tests.platform_fixtures import (Clock, cook_session, dish_of, fail_after_write, installation, meal, previewed,
                                     race_writes, recipe, stock)
from tests.test_platform_e04b import sauce, use
from tests.test_platform_e04c import quantity_mode
from tests.test_platform_e05a import archive, edit, everything, purge, put as save_meal, removal, rows
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, either, line, linked, picked, requirement
from tests.test_platform_e07a import abandon, as_checks, check, mash, member, opened, pasta, step, usually
from tests.test_platform_e07b import iso, moment, on, refusal, saved, start as start_timer, write
from tests.test_platform_e08a1a import action, method
from tests.test_platform_e08a1b import put as schedule
from tests.test_platform_e09b import done, review
from tests.test_platform_h06 import changed, listed as planned_on, observed, ok, plan, shown

URL = "/api/cook-sessions"
READS = ("timers", "forgotten", "remaining_minutes", "parts")


@pytest.fixture
def noon():
    clock = Clock()
    clock.value = moment("12:00")
    return clock


@pytest.fixture
def kitchen(tmp_path, noon):
    with installation(tmp_path / "platform.sqlite", clock=noon) as instance:
        yield instance


def soup(client, title="Soup", steps=3, **document):
    return recipe(client, "make " + title, {"title": title, "steps": [
        {"text": text} for text in ("Chop the onions.", "Simmer for 10 minutes.", "Serve.")[:steps]], **document})


def dinner(client):
    """Chop, then simmer, beside bake."""
    return recipe(client, "dinner", method(action("chop", "10"), action("simmer", "0", "30", after=["chop"]),
                                           action("bake", "5", "40")))


def press(client, key="press", **body):
    return client.post(URL, json={"operation_id": "start " + key, **body})


def pressed(client, key="press", **body):
    response = press(client, key, **body)
    assert response.status_code == 201, response.text
    return response.json()


def timer(step_id, scope_id=None, label="Simmer", seconds=600):
    named = {"step_id": step_id, **({"scope_id": scope_id} if scope_id else {})}
    return {"label": label, "duration_seconds": seconds, "step": named}


def cooks(client):
    response = client.get(URL)
    assert response.status_code == 200, response.text
    return response.json()["cook_sessions"]


def part(client, identity, index=0):
    return opened(client, identity)["parts"][index]


def current(client, identity, index=0):
    found = part(client, identity, index)["current_step"]
    return found and found["step_number"]


def minutes(client, identity):
    found = opened(client, identity)["remaining_minutes"]
    assert found == next(each["remaining_minutes"] for each in cooks(client) if each["id"] == identity)
    return found


def scope(client, identity, index=0):
    return opened(client, identity)["parts"][index]["scope_id"]


def move(client, identity, version, scope_id, step_id, operation=None):
    return client.post(f"{URL}/{identity}/move", json={
        "operation_id": operation or f"move-{version}", "version": version,
        "step": {"scope_id": scope_id, "step_id": step_id}})


def still(client, identity, operation="still"):
    return client.post(f"{URL}/{identity}/still-cooking", json={"operation_id": operation})


def timed(client, identity, version, scope_id, step_id, seconds=600, operation=None):
    return saved(start_timer(client, identity, version, seconds=seconds, operation=operation or f"timed-{version}",
                             step={"scope_id": scope_id, "step_id": step_id}), version + 1)


def refused(platform, response, status, code):
    detail = response.json()["detail"]
    assert (response.status_code, detail["code"]) == (status, code), response.text
    return detail


def record(client, identity, *scopes, key="record", deduct=False):
    version = opened(client, identity)["version"]
    seen = review(client, {"id": identity}, *scopes, operation="review " + key, version=version)
    return done(client, {"id": identity}, seen, operation=key, version=version, deduct=deduct)


# Start


def test_a_cook_and_its_first_timer_start_together_or_not_at_all(kitchen):
    client = kitchen.register()
    made = soup(client)
    dinner_plan = plan(client, recipe_id=made["id"])
    before = everything(kitchen)
    body = {"recipe_id": made["id"], "planned_meal_id": dinner_plan["id"], "timer": timer(step(made, 1))}
    refused(kitchen, press(client, **{**body, "timer": timer("no-such-step")}), 422, "invalid_request")
    assert everything(kitchen) == before
    with fail_after_write(kitchen.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        press(client, **body)
    assert everything(kitchen) == before
    started = pressed(client, **body)
    assert (started["version"], started["state"], started["reused"]) == (1, "active", False)
    assert started["timers"] == [{
        "id": started["timer_id"], "label": "Simmer", "action": None, "duration_seconds": 600, "state": "running",
        "step": {"scope_id": scope(client, started["id"]), "step_id": step(made, 1)},
        "deadline_at": iso("12:10"), "remaining_seconds": None}]
    assert current(client, started["id"]) == 2
    with fail_after_write(kitchen.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        move(client, started["id"], 1, scope(client, started["id"]), step(made, 2))
    assert (opened(client, started["id"])["version"], current(client, started["id"])) == (1, 2)


def test_a_second_start_goes_on_with_the_same_cook(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    first = pressed(client, "one", recipe_id=made["id"], scale="2", timer=timer(step(made)))
    noon.advance(60)
    second = pressed(member(kitchen), "two", recipe_id=made["id"], scale="3", timer=timer(step(made, 1)))
    assert (second["id"], second["reused"], second["version"]) == (first["id"], True, 2)
    assert first["timer_id"] != second["timer_id"] and len(second["timers"]) == 2
    archived = edit(client, made, title="Soup of the day")
    archive(client, archived)
    third = pressed(client, "three", recipe_id=made["id"])
    assert (third["id"], third["reused"], third["version"], third["timer_id"]) == (first["id"], True, 3, None)
    found = opened(client, first["id"])
    assert (found["snapshot"]["dishes"][0]["scale"], found["snapshot"]["dishes"][0]["revision_id"]) == (
        "2", made["revision_id"])
    assert len(cooks(client)) == 1


def test_the_newest_cook_goes_on(kitchen, noon):
    client = kitchen.register()
    made, bread = soup(client), soup(client, "Bread")
    old = cook_session(client, [dish_of(made, id="a")], "old")["id"]
    noon.advance(1)
    new = cook_session(client, [dish_of(bread, id="b"), dish_of(made, "3", id="a")], "new")["id"]
    assert pressed(client, recipe_id=made["id"])["id"] == new != old


def test_a_forgotten_cook_of_a_meal_does_not_go_on(kitchen, noon):
    client = kitchen.register()
    dinner_meal = meal(client, [(soup(client), "1")], multiplier="1")
    first = pressed(client, "one", meal_id=dinner_meal["id"])
    noon.advance(12 * 3600 - 1)
    same = pressed(client, "two", meal_id=dinner_meal["id"])
    assert (same["id"], same["reused"]) == (first["id"], True)
    noon.advance(12 * 3600)
    new = pressed(client, "three", meal_id=dinner_meal["id"])
    assert new["id"] != first["id"] and new["reused"] is False


def test_a_reviewed_start_works_as_before(kitchen):
    client = kitchen.register()
    made = soup(client)
    body = previewed(client, [dish_of(made, id="a")])
    ids = {press(client, key, **body).json()["id"] for key in ("one", "two")}
    assert len(ids) == 2
    reply = press(client, "three", **body).json()
    assert not {"reused", "timer_id"} & reply.keys()
    before = everything(kitchen)
    for extra in ({"timer": timer(step(made))}, {"planned_meal_id": "none"}, {"recipe_id": made["id"]}, {"scale": "1"}):
        refused(kitchen, press(client, "four", **body, **extra), 422, "invalid_request")
    detail = refused(kitchen, press(client, "four", **{**body, "preview_digest": None}), 422, "invalid_request")
    assert [each["field"] for each in detail["fields"]] == ["preview_digest"]
    detail = refused(kitchen, press(client, "four", preview_digest="x"), 422, "invalid_request")
    assert detail["fields"] == [{"field": "dishes", "message": "Field required"}]
    assert everything(kitchen) == before


def test_a_recipe_starts_at_a_scale(kitchen):
    client = kitchen.register()
    optional = {"optional": True}
    made = recipe(client, "make", {"title": "Toast", "steps": [{"text": "Toast it."}], "ingredients": [
        butter("50"), {**either("20"), **optional}]})
    head = edit(client, made, title="Better toast")
    usually(client, head, 1, "omit", "usually")
    # A saved cooking plan is not read.
    url = f"/api/recipes/{made['id']}/cooking-plan"
    ok(client.put(url, json={"operation_id": "plan", "base_revision": head["revision_id"], "version": 0, "scale": "5",
                             "selections": {}, "checked": [], "component_choices": []}))
    started = pressed(client, recipe_id=made["id"], scale="2")
    snapshot = opened(client, started["id"])["snapshot"]
    dish, = snapshot["dishes"]
    assert (dish["scale"], dish["revision_id"], snapshot["meal"]) == ("2", head["revision_id"], None)
    expected = client.post("/api/meals/preview", json={
        "multiplier": "1", "dishes": [dish_of(head, "2", id=dish["dish_id"])]}).json()
    assert {name: snapshot[name] for name in ("dishes", "rows", "warnings", "expansion")} == {
        name: expected["plan"][name] for name in ("dishes", "rows", "warnings", "expansion")}
    assert snapshot["preview_digest"] == expected["preview_digest"]
    assert [each["included"] for each in dish["requirements"]] == [True, False]
    assert abandon(client, started["id"], 1).status_code == 200
    again = pressed(client, "again", recipe_id=made["id"])
    assert opened(client, again["id"])["snapshot"]["dishes"][0]["scale"] == "1"


def test_a_multiplier_replaces_that_of_the_meal(kitchen):
    client = kitchen.register()
    dinner_meal = meal(client, [(soup(client), "1/2")], multiplier="2")
    for key, sent, scale in (("own", {}, "1"), ("sent", {"multiplier": "3"}, "3/2")):
        started = pressed(client, key, meal_id=dinner_meal["id"], **sent)
        snapshot = opened(client, started["id"])["snapshot"]
        assert (snapshot["dishes"][0]["scale"], snapshot["meal"]["id"]) == (scale, dinner_meal["id"])
        assert abandon(client, started["id"], 1, "abandon " + key).status_code == 200


def test_a_linked_recipe_never_stops_a_start(kitchen):
    client = kitchen.register()
    red, dish = pasta(client)
    chosen = meal(client, [linked(dish_of(dish), red, client)], multiplier="1")
    changed_red = edit(client, red, title="Red sauce again")
    started = pressed(client, recipe_id=dish["id"])
    warning, = [each for each in opened(client, started["id"])["snapshot"]["warnings"] if each["code"] == "not_expanded"]
    assert warning["flags"] == ["changed"] and minutes(client, started["id"]) is None
    of_meal = pressed(client, "meal", meal_id=chosen["id"])["id"]
    assert opened(client, of_meal)["snapshot"]["warnings"] == [{**warning, "dish_id": chosen["dishes"][0]["id"]}]
    abandon(client, started["id"], 1)
    abandon(client, of_meal, 1, "abandon meal")
    archive(client, changed_red)
    started = pressed(client, "archived", recipe_id=dish["id"])
    assert "archived" in opened(client, started["id"])["snapshot"]["warnings"][0]["flags"]


def test_a_linked_recipe_that_is_gone_never_stops_a_start(kitchen):
    client = kitchen.register()
    red, dish = pasta(client)
    chosen = meal(client, [linked(dish_of(dish), red, client)], multiplier="1")
    # Removal refuses a recipe that is linked, so only damage does this.
    kitchen.register("bob")
    with sqlite3.connect(kitchen.path) as db:
        db.execute("UPDATE recipes SET household_id=(SELECT household_id FROM users WHERE username='bob') WHERE id=?",
                   (red["id"],))
    for key, body in (("recipe", {"recipe_id": dish["id"]}), ("meal", {"meal_id": chosen["id"]})):
        snapshot = opened(client, pressed(client, key, **body)["id"])["snapshot"]
        assert [each["flags"] for each in snapshot["warnings"]] == [["missing"]]
        assert snapshot["dishes"][0]["component_choices"] == []


def test_a_changed_dish_cooks_what_is_current(kitchen):
    client = kitchen.register()
    made = recipe(client, "make", {"title": "Toast", "steps": [{"text": "Toast it."}], "ingredients": [either("20")]})
    kept = meal(client, [dish_of(made, selections=picked(made, 0, 1))], multiplier="1")
    head = edit(client, made, title="Better toast")
    dish, = opened(client, pressed(client, meal_id=kept["id"])["id"])["snapshot"]["dishes"]
    assert (dish["revision_id"], dish["title"]) == (head["revision_id"], "Better toast")
    asked, = dish["requirements"]
    assert asked["choice"]["id"] == asked["choices"][1]["id"]
    after = client.get(f"/api/meals/{kept['id']}").json()
    assert (after["version"], after["dishes"][0]["revision_id"]) == (kept["version"], made["revision_id"])


def test_a_dish_that_cannot_be_cooked_starts_nothing(kitchen):
    client = kitchen.register()
    made = recipe(client, "make", {"title": "Toast", "steps": [{"text": "Toast it."}], "ingredients": [either("20")]})
    kept = meal(client, [dish_of(made, selections=picked(made, 0, 1))], multiplier="1")
    head = edit(client, made, ingredients=[butter("20")])
    before = everything(kitchen)
    detail = refused(kitchen, press(client, meal_id=kept["id"]), 409, "recipe_changed")
    assert (detail["dish_id"], detail["current_revision"]) == (kept["dishes"][0]["id"], head["revision_id"])
    assert everything(kitchen) == before
    archive(client, head)
    before = everything(kitchen)
    detail = refused(kitchen, press(client, meal_id=kept["id"]), 409, "recipe_archived")
    assert detail["dish_id"] == kept["dishes"][0]["id"]
    assert everything(kitchen) == before


def test_an_archived_recipe_starts_nothing(kitchen):
    client = kitchen.register()
    made = soup(client)
    archive(client, made)
    before = everything(kitchen)
    refused(kitchen, press(client, recipe_id=made["id"]), 409, "recipe_archived")
    assert everything(kitchen) == before


def test_only_a_cook_that_still_makes_it_is_reused(kitchen, noon):
    client = kitchen.register()
    red, dish = pasta(client)
    bread = soup(client, "Bread")
    parent = cook_session(client, [dish_of(dish, id="pasta"), dish_of(bread, id="bread")], "parent")["id"]
    # Only a linked recipe there.
    own = pressed(client, "red", recipe_id=red["id"])
    assert own["id"] != parent and not own["reused"]
    # A saved meal of the same dishes.
    same = meal(client, [(dish, "1"), (bread, "1")], multiplier="1")
    of_meal = pressed(client, "meal", meal_id=same["id"])
    assert of_meal["id"] != parent and pressed(client, "meal again", meal_id=same["id"])["id"] == of_meal["id"]
    abandon(client, of_meal["id"], 2)
    # Its only dish of the recipe is recorded.
    assert pressed(client, "bread", recipe_id=bread["id"])["id"] == parent
    record(client, parent, "bread")
    second = pressed(client, "second pot", recipe_id=bread["id"])
    assert second["id"] != parent and not second["reused"]
    # Forgotten.
    noon.advance(12 * 60 * 60)
    assert pressed(client, "next day", recipe_id=bread["id"])["id"] not in {parent, second["id"]}


def test_a_first_timer_finds_its_step(kitchen):
    client = kitchen.register()
    made = soup(client)
    both = cook_session(client, [dish_of(made, id="a"), dish_of(made, id="b")], "both")["id"]
    first = pressed(client, "one", recipe_id=made["id"], timer=timer(step(made, 1)))
    assert first["id"] == both and first["timers"][0]["step"]["scope_id"] == "a"
    record(client, both, "a")
    later = pressed(client, "two", recipe_id=made["id"], timer=timer(step(made, 1)))
    assert later["id"] == both and later["timers"][-1]["step"]["scope_id"] == "b"
    # A saved meal names its dish, or a part of the cook that goes on.
    red, dish = pasta(client)
    kept = meal(client, [(dish, "1"), (made, "1")], multiplier="1")
    own = kept["dishes"][1]["id"]
    started = pressed(client, "meal", meal_id=kept["id"], timer=timer(step(made, 2), own))
    assert started["timers"][0]["step"] == {"scope_id": own, "step_id": step(made, 2)}
    batch, = [each["scope_id"] for each in opened(client, started["id"])["parts"] if each["batch_id"]]
    again = pressed(client, "batch", meal_id=kept["id"], timer=timer(step(red), batch))
    assert (again["id"], again["timers"][-1]["step"]["scope_id"]) == (started["id"], batch)


def test_a_step_that_the_cook_lacks(kitchen):
    client = kitchen.register()
    made = soup(client)
    kept = meal(client, [(made, "1")], multiplier="1")
    own = kept["dishes"][0]["id"]
    recipe_cook = pressed(client, "one", recipe_id=made["id"])["id"]
    meal_cook = pressed(client, "meal one", meal_id=kept["id"])["id"]
    # The newest cook with the recipe as a dish is that of the meal.
    head = edit(client, made, steps=[*made["document"]["steps"], {"text": "Rest for 5 minutes."}])
    for key, body in (("recipe", {"recipe_id": made["id"], "timer": timer(step(head, 3), label="Rest")}),
                      ("meal", {"meal_id": kept["id"], "timer": timer(step(head, 3), own, label="Rest")})):
        found = pressed(client, key, **body)
        assert found["id"] in (recipe_cook, meal_cook) and found["reused"]
        assert (found["timers"][-1]["label"], found["timers"][-1]["step"], found["checks"]) == ("Rest", None, [])
    before = everything(kitchen)
    for body in ({"recipe_id": made["id"], "timer": timer("nowhere")}, {"meal_id": kept["id"], "timer": timer("nowhere", own)},
                 {"meal_id": kept["id"], "timer": timer(step(made), "nowhere")}):
        refused(kitchen, press(client, "wrong", **body), 422, "invalid_request")
    assert everything(kitchen) == before


def test_a_recorded_dish_of_a_meal_gets_no_step(kitchen):
    client = kitchen.register()
    made, bread = soup(client), soup(client, "Bread")
    kept = meal(client, [(made, "1"), (bread, "1")], multiplier="1")
    own = kept["dishes"][0]["id"]
    started = pressed(client, "one", meal_id=kept["id"])["id"]
    record(client, started, own)
    again = pressed(client, "two", meal_id=kept["id"], timer=timer(step(made, 1), own))
    assert (again["id"], again["timers"][0]["step"], again["checks"], again["checks_version"]) == (started, None, [], 1)


def test_a_malformed_start_changes_nothing(kitchen):
    client = kitchen.register()
    made = soup(client)
    kept = meal(client, [(made, "3")], multiplier="1")
    by_recipe, by_meal, first = {"recipe_id": made["id"]}, {"meal_id": kept["id"]}, timer(step(made))
    before = everything(kitchen)
    wrong = [{}, {**by_recipe, **by_meal}, {**by_recipe, "multiplier": "1"}, {**by_meal, "scale": "1"},
             {**by_meal, "version": 1}, {**by_recipe, "dishes": []},
             *({**by_recipe, "scale": value} for value in (None, "0", "1001", "abc")),
             *({**by_meal, "multiplier": value} for value in (None, "0", "1001", "abc", "334")),
             {**by_recipe, "timer": timer(step(made), "a")}, {**by_meal, "timer": first},
             {**by_recipe, "timer": {**first, "step": None}},
             *({**by_recipe, "timer": {name: value for name, value in first.items() if name != gone}} for gone in ("step", "label")),
             *({**by_recipe, "timer": {**first, "duration_seconds": value}} for value in (0, 604801, "600"))]
    for body in wrong:
        refused(kitchen, press(client, **body), 422, "invalid_request")
        assert everything(kitchen) == before, body


# Two people at once


@pytest.mark.parametrize("kind", ["recipe", "meal"])
def test_two_people_cook_at_once(kitchen, kind):
    alice = kitchen.register()
    mia = member(kitchen)
    made = soup(alice)
    kept = meal(alice, [(made, "1")])
    body = {"recipe_id": made["id"]} if kind == "recipe" else {"meal_id": kept["id"]}
    first, second = race_writes(kitchen.app.state.engine, lambda: press(alice, "a", **body), lambda: press(mia, "m", **body))
    assert first.status_code == second.status_code == 201
    assert first.json()["id"] == second.json()["id"] and len(cooks(alice)) == 1
    assert sorted((reply.json()["reused"], reply.json()["version"]) for reply in (first, second)) == [(False, 1), (True, 2)]


def test_a_start_races_a_stock_change(kitchen):
    alice = kitchen.register()
    mia = member(kitchen)
    made = recipe(alice, "make", {"title": "Toast", "steps": [{"text": "Toast it."}], "ingredients": [butter("50")]})
    body = {"operation_id": "stock", "food_id": BUTTER, "action": "recalibrate", "version": 0, "amount": "10", "unit": "g",
            "reason": "Counted"}
    started, counted = race_writes(kitchen.app.state.engine, lambda: press(alice, recipe_id=made["id"]),
                                   lambda: mia.post("/api/stock/change", json=body))
    assert (started.status_code, counted.status_code) == (201, 200), (started.text, counted.text)
    # Too little, and again after another change.
    assert abandon(alice, started.json()["id"], 1).status_code == 200
    assert pressed(alice, "short", recipe_id=made["id"])["reused"] is False


def test_two_people_cook_one_plan_at_once(kitchen):
    alice = kitchen.register()
    mia = member(kitchen)
    made = soup(alice)
    one, two = (plan(alice, key, recipe_id=made["id"]) for key in ("one", "two"))
    body = {"recipe_id": made["id"], "timer": timer(step(made))}
    first, second = race_writes(kitchen.app.state.engine, lambda: press(alice, "a", **body, planned_meal_id=one["id"]),
                                lambda: press(mia, "m", **body, planned_meal_id=one["id"]))
    assert first.json()["id"] == second.json()["id"], (first.text, second.text)
    assert (shown(alice, one)["status"], shown(alice, one)["version"]) == ("cooking", 2)
    assert len(observed(kitchen)) == 3
    # One Start sent from two devices is a retry.
    other = kitchen.login()
    same = race_writes(kitchen.app.state.engine, lambda: press(alice, "same", **body, planned_meal_id=two["id"]),
                       lambda: press(other, "same", **body, planned_meal_id=two["id"]))
    assert same[0].json() == same[1].json() and same[0].json()["id"] != first.json()["id"]
    assert len(same[0].json()["timers"]) == 1
    assert [each["cook_session_id"] for each in planned_on(alice)] == [first.json()["id"], same[0].json()["id"]]


def test_two_plans_of_one_recipe_race(kitchen):
    alice = kitchen.register()
    mia = member(kitchen)
    made = soup(alice)
    plans = [plan(alice, key, recipe_id=made["id"]) for key in ("one", "two")]
    replies = race_writes(kitchen.app.state.engine, *(
        lambda who=who, each=each: press(who, "go", recipe_id=made["id"], planned_meal_id=each["id"])
        for who, each in zip((alice, mia), plans)))
    ids = [reply.json()["id"] for reply in replies]
    assert ids[0] != ids[1]
    assert [(each["status"], each["cook_session_id"]) for each in planned_on(alice)] == [("cooking", ids[0]), ("cooking", ids[1])]


# Planned meals


def test_a_second_plan_gets_its_own_cook(kitchen):
    client = kitchen.register()
    made = soup(client)
    one, two = (plan(client, key, recipe_id=made["id"]) for key in ("one", "two"))
    first = pressed(client, "one", recipe_id=made["id"], planned_meal_id=one["id"])
    assert pressed(client, "again", recipe_id=made["id"], planned_meal_id=one["id"])["id"] == first["id"]
    second = pressed(client, "two", recipe_id=made["id"], planned_meal_id=two["id"])
    assert second["id"] != first["id"]
    record(client, second["id"])
    assert [(each["status"], each["cook_session_id"]) for each in planned_on(client)] == [
        ("cooking", first["id"]), ("cooked", second["id"])]


def test_a_start_links_its_plan(kitchen):
    client = kitchen.register()
    made = soup(client)
    kept = meal(client, [(made, "1")], multiplier="2")
    of_recipe = plan(client, "recipe", recipe_id=made["id"], scale="3")
    of_meal = plan(client, "meal", meal_id=kept["id"], scale="3/2")
    before = everything(kitchen)
    for key, body, planned, scale in (
            ("recipe", {"recipe_id": made["id"]}, of_recipe, "3"), ("meal", {"meal_id": kept["id"]}, of_meal, "3")):
        started = pressed(client, key, **body, planned_meal_id=planned["id"])
        assert pressed(client, key, **body, planned_meal_id=planned["id"]) == started
        assert opened(client, started["id"])["snapshot"]["dishes"][0]["scale"] == scale
        after = shown(client, planned)
        assert (after["version"], after["cook_session_id"], after["status"]) == (2, started["id"], "cooking")
        abandon(client, started["id"], started["version"], "abandon " + key)
    assert changed(before, everything(kitchen)) == {
        "cook_sessions", "cook_session_pins", "planned_meals", "operations", "observations", "learning_observation_order",
        "sqlite_sequence"}
    events = [event for event in observed(kitchen) if event["action"] == "planned_meal.cook"]
    assert [(event["result"], event["source"], event["choice"]) for event in events] == [
        ("linked", of_recipe["id"], "deliberate"), ("linked", of_meal["id"], "deliberate")]
    assert all("title" not in event["context"] and event["context"]["cook_session_id"] for event in events)


def test_a_long_scale_still_cooks(kitchen):
    client = kitchen.register()
    kept = meal(client, [(soup(client), "1")], multiplier="1.12345678901234567")
    planned = plan(client, meal_id=kept["id"], scale="1.12345678901234567")
    started = pressed(client, meal_id=kept["id"], planned_meal_id=planned["id"])
    assert Fraction(opened(client, started["id"])["snapshot"]["dishes"][0]["scale"]) == Fraction("1.12345678901234567") ** 2


def test_a_plan_that_does_not_fit_starts_nothing(kitchen):
    client = kitchen.register()
    made, bread = soup(client), soup(client, "Bread")
    kept = meal(client, [(made, "1")])
    of_bread, of_meal = plan(client, "bread", recipe_id=bread["id"]), plan(client, "meal", meal_id=kept["id"])
    left = plan(client, "left", recipe_id=made["id"], kind="leftovers", portions=2)
    cooked = plan(client, "cooked", recipe_id=made["id"])
    record(client, pressed(client, "cook", recipe_id=made["id"], planned_meal_id=cooked["id"])["id"])
    before = everything(kitchen)
    for body in ({"recipe_id": made["id"], "planned_meal_id": of_bread["id"]}, {"recipe_id": made["id"], "planned_meal_id": of_meal["id"]},
                 {"meal_id": kept["id"], "planned_meal_id": of_bread["id"]}, {"recipe_id": made["id"], "planned_meal_id": left["id"]}):
        refused(kitchen, press(client, **body), 422, "invalid_request")
    detail = refused(kitchen, press(client, recipe_id=made["id"], planned_meal_id=cooked["id"]), 409, "wrong_state")
    assert (detail["planned_meal_id"], detail["status"]) == (cooked["id"], "cooked")
    assert everything(kitchen) == before


def test_a_plan_keeps_or_replaces_its_cook(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    planned = plan(client, recipe_id=made["id"])
    first = pressed(client, "one", recipe_id=made["id"], planned_meal_id=planned["id"])["id"]
    noon.advance(13 * 60 * 60)
    newer = pressed(client, "newer", recipe_id=made["id"])["id"]
    assert newer != first
    events = observed(kitchen)
    again = pressed(client, "again", recipe_id=made["id"], planned_meal_id=planned["id"])
    assert (again["id"], again["version"], shown(client, planned)["version"]) == (first, 2, 2)
    assert observed(kitchen) == events and opened(client, first)["forgotten"] is False
    abandon(client, first, 2)
    assert shown(client, planned)["status"] == "planned"
    assert pressed(client, "relink", recipe_id=made["id"], planned_meal_id=planned["id"])["id"] == newer
    assert (shown(client, planned)["cook_session_id"], shown(client, planned)["version"]) == (newer, 3)


# Timers and steps


def test_another_device_reads_a_pause_and_a_check(kitchen):
    a, b = kitchen.register(), kitchen.login()
    made = soup(a)
    identity = pressed(a, recipe_id=made["id"], timer=timer(step(made)))
    own, running = scope(a, identity["id"]), identity["timer_id"]
    saved(on(a, identity["id"], running, "pause", 1), 2)
    assert cooks(b)[0]["timers"][0]["status"] == opened(b, identity["id"])["timers"][0]["status"] == "paused"
    saved(check(a, identity["id"], 2, (own, "step", step(made))), 3)
    assert cooks(b)[0]["parts"][0]["done_step_ids"] == [step(made)]
    assert current(b, identity["id"]) == 2


def test_a_timer_write_ignores_the_version(kitchen, noon):
    a, b = kitchen.register(), kitchen.login()
    made = soup(a)
    identity = pressed(a, recipe_id=made["id"])["id"]
    own = scope(a, identity)
    saved(check(a, identity, 1, (own, "step", step(made))), 2)
    timer_id = saved(start_timer(b, identity, 1), 3)["timer_id"]
    for version, act in ((1, "pause"), (99, "resume"), (2, "cancel")):
        assert on(b, identity, timer_id, act, version).status_code == 200, act
    second = saved(start_timer(b, identity, 50, operation="second"), 7)["timer_id"]
    noon.advance(600)
    assert on(b, identity, second, "acknowledge", 1).status_code == 200
    assert refusal(on(b, identity, second, "cancel", 8), "wrong_state")["status"] == "acknowledged"
    assert on(b, identity, second, "cancel", 0, "zero").status_code == 422
    abandon(a, identity, 8)
    refusal(start_timer(b, identity, 9, operation="late"), "already_closed")
    refusal(on(b, identity, second, "cancel", 9, "late cancel"), "already_closed")


def test_two_devices_pause_a_timer_once(kitchen, noon):
    a, b = kitchen.register(), kitchen.login()
    started = pressed(a, recipe_id=soup(a)["id"])
    timer_id = saved(start_timer(a, started["id"], 1), 2)["timer_id"]
    noon.advance(60)
    replies = race_writes(kitchen.app.state.engine, lambda: on(a, started["id"], timer_id, "pause", 2, "a"),
                          lambda: on(b, started["id"], timer_id, "pause", 2, "b"))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    refusal(next(reply for reply in replies if reply.status_code == 409), "wrong_state")
    found = opened(a, started["id"])
    assert (found["version"], found["timers"][0]["remaining_seconds"]) == (3, 540)


@pytest.mark.parametrize("ends", [("cancel", "cancel"), ("acknowledge", "acknowledge")])
def test_a_timer_ends_once(kitchen, noon, ends):
    a, b = kitchen.register(), kitchen.login()
    made = soup(a)
    started = pressed(a, recipe_id=made["id"], timer=timer(step(made)))
    if "acknowledge" in ends:
        noon.advance(600)
    replies = race_writes(kitchen.app.state.engine, *(
        lambda who=who, act=act, key=key: on(who, started["id"], started["timer_id"], act, 1, key)
        for who, act, key in zip((a, b), ends, "ab")))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    assert (opened(a, started["id"])["version"], opened(a, started["id"])["timers"]) == (2, [])
    assert [state for state, in rows(kitchen, "SELECT state FROM cook_session_timers")] == [
        {"cancel": "cancelled", "acknowledge": "acknowledged"}[ends[0]]]


def test_overdue_follows_the_server_and_stock_stays(kitchen, noon):
    client = kitchen.register()
    made = recipe(client, "make", {"title": "Toast", "steps": [{"text": "Toast it."}], "ingredients": [butter("50")]})
    stock(client)
    before = client.get("/api/stock?view=all").json()
    started = pressed(client, recipe_id=made["id"], timer=timer(step(made)))
    for time, status in (("12:09:59", "running"), ("12:10", "overdue")):
        noon.value = moment(time)
        reply = client.get(URL).json()
        assert (reply["read_at"], reply["cook_sessions"][0]["timers"][0]["status"]) == (iso(time), status)
        assert opened(client, started["id"])["timers"][0]["status"] == status
    saved(on(client, started["id"], started["timer_id"], "acknowledge", 1), 2)
    assert client.get("/api/stock?view=all").json() == before


def test_a_step_is_done_when_every_timer_is_overdue(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    identity = pressed(client, recipe_id=made["id"], timer=timer(step(made)))["id"]
    own = scope(client, identity)
    timed(client, identity, 1, own, step(made), 1200)
    noon.value = moment("12:10")
    assert current(client, identity) == 1
    noon.value = moment("12:20")
    found = opened(client, identity)
    assert (found["version"], found["checks"]) == (2, [])
    assert (found["parts"][0]["done_step_ids"], current(client, identity)) == ([step(made)], 2)


def test_a_timer_moves_the_current_step(kitchen):
    client = kitchen.register()
    made = soup(client)
    identity = cook_session(client, [dish_of(made, id="a"), dish_of(made, id="b")])["id"]
    one, two, three = (step(made, index) for index in range(3))
    reply = timed(client, identity, 1, "a", three)
    assert reply["checks"] == as_checks(("a", "step", one), ("a", "step", two)) and reply["checks_version"] == 2
    assert (current(client, identity), current(client, identity, 1)) == (3, 1)
    # Again on the same step changes no check.
    assert timed(client, identity, 2, "a", three)["checks_version"] == 2
    saved(check(client, identity, 3, ("a", "step", three)), 4)
    reply = timed(client, identity, 4, "a", two)
    assert reply["checks"] == as_checks(("a", "step", one), ("a", "step", three)) and reply["checks_version"] == 5
    assert current(client, identity) == 2


def test_the_last_timer_checks_its_step(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    identity = pressed(client, recipe_id=made["id"], timer=timer(step(made)))
    first, identity = identity["timer_id"], identity["id"]
    own = scope(client, identity)
    second = timed(client, identity, 1, own, step(made))["timer_id"]
    noon.advance(600)
    # The other one is overdue too, and still open.
    assert saved(on(client, identity, first, "acknowledge", 2), 3)["checks"] == []
    reply = saved(on(client, identity, second, "acknowledge", 3), 4)
    assert (reply["checks"], reply["checks_version"]) == (as_checks((own, "step", step(made))), 4)
    third = timed(client, identity, 4, own, step(made, 1))["timer_id"]
    reply = saved(on(client, identity, third, "cancel", 5), 6)
    assert (reply["checks"], reply["checks_version"]) == (as_checks((own, "step", step(made))), 4)
    # A step that was checked meanwhile changes nothing.
    fourth = timed(client, identity, 6, own, step(made, 1))["timer_id"]
    saved(check(client, identity, 7, (own, "step", step(made, 1))), 8)
    noon.advance(600)
    assert saved(on(client, identity, fourth, "acknowledge", 8), 9)["checks_version"] == 8


def test_other_timers_check_nothing(kitchen, noon):
    client = kitchen.register()
    made = mash(client)
    identity = cook_session(client, [dish_of(made, id="mash")])["id"]
    rest = saved(start_timer(client, identity, 1, action={"scope_id": "mash", "action_id": "rest"}), 2)["timer_id"]
    loose = saved(start_timer(client, identity, 2), 3)["timer_id"]
    noon.advance(600)
    assert current(client, identity) == 1
    for version, timer_id in ((3, rest), (4, loose)):
        reply = saved(on(client, identity, timer_id, "acknowledge", version), version + 1)
        assert (reply["checks"], reply["checks_version"]) == ([], 1)
    assert current(client, identity) == 1


def test_a_move_makes_a_step_current(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    identity = cook_session(client, [dish_of(made, id="a"), dish_of(made, id="b")])["id"]
    one, two, three = (step(made, index) for index in range(3))
    ended = timed(client, identity, 1, "a", two)["timer_id"]
    running = timed(client, identity, 2, "a", two, 3000)["timer_id"]
    elsewhere = timed(client, identity, 3, "a", three)["timer_id"]
    other = timed(client, identity, 4, "b", two)["timer_id"]
    noon.advance(600)
    saved(check(client, identity, 5, ("a", "step", three), ("b", "step", three)), 6)
    reply = saved(move(client, identity, 6, "a", two), 7)
    assert reply["checks"] == as_checks(("a", "step", one), ("b", "step", one), ("b", "step", three))
    assert reply["checks_version"] == 7
    assert [each["id"] for each in reply["timers"]] == [running, elsewhere, other]
    assert current(client, identity) == 2
    # The same move again changes no check.
    assert saved(move(client, identity, 7, "a", two), 8)["checks_version"] == 7
    assert dict(rows(kitchen, "SELECT id, state FROM cook_session_timers"))[ended] == "acknowledged"


def test_moving_back_reopens_a_step_whose_timer_ended(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    started = pressed(client, recipe_id=made["id"], timer=timer(step(made, 1)))
    noon.advance(600)
    assert current(client, started["id"]) == 3
    saved(move(client, started["id"], 1, scope(client, started["id"]), step(made, 1)), 2)
    assert current(client, started["id"]) == 2 and opened(client, started["id"])["timers"] == []


def test_a_move_elsewhere_is_refused(kitchen):
    client = kitchen.register()
    made, bread = soup(client), soup(client, "Bread")
    identity = cook_session(client, [dish_of(made, id="a"), dish_of(bread, id="b")])["id"]
    record(client, identity, "b")
    version = opened(client, identity)["version"]
    before = everything(kitchen)
    for scope_id, step_id in (("a", step(bread)), ("none", step(made)), ("a", "none")):
        refused(kitchen, move(client, identity, version, scope_id, step_id), 422, "invalid_request")
    assert refused(kitchen, move(client, identity, version, "b", step(bread)), 409, "wrong_state")["scope_id"] == "b"
    assert everything(kitchen) == before


def test_a_stale_move_changes_nothing(kitchen):
    client = kitchen.register()
    made = soup(client)
    identity = pressed(client, recipe_id=made["id"])["id"]
    own = scope(client, identity)
    seen = saved(check(client, identity, 1, (own, "step", step(made))), 2)
    before = everything(kitchen)
    detail = refusal(move(client, identity, 1, own, step(made, 2)), "cook_session_changed")
    assert {name: detail[name] for name in ("version", "checks", "timers")} == {
        name: seen[name] for name in ("version", "checks", "timers")}
    assert everything(kitchen) == before


# Reads


def test_both_reads_say_the_same(kitchen):
    client = kitchen.register()
    made = soup(client)
    kept = meal(client, [(made, "1")], multiplier="2")
    pressed(client, "meal", meal_id=kept["id"], timer=timer(step(made, 1), kept["dishes"][0]["id"]))
    pressed(client, "bread", recipe_id=soup(client, "Bread")["id"])
    for entry in cooks(client):
        found = opened(client, entry["id"])
        assert entry.keys() == {"id", "version", "started_at", "started_by", "meal_name", "dish_titles", *READS}
        assert {name: entry[name] for name in READS} == {name: found[name] for name in READS}
    entry, = [each for each in cooks(client) if each["meal_name"]]
    assert entry["parts"] == [{
        "scope_id": kept["dishes"][0]["id"], "dish_id": kept["dishes"][0]["id"], "batch_id": None, "recipe_id": made["id"],
        "revision_id": made["revision_id"], "title": "Soup", "scale": "2", "recorded": False,
        "done_step_ids": [step(made)], "current_step": {
            "step_id": step(made, 1), "step_number": 2, "step_count": 3, "text": "Simmer for 10 minutes.",
            "times": [{"start": 11, "end": 21, "min_seconds": 600, "max_seconds": 600}], "written_amounts": [],
            "ingredients": []}}]


def test_a_part_without_a_current_step(kitchen):
    client = kitchen.register()
    made, bread, bare = soup(client), soup(client, "Bread"), recipe(client, "bare", {"title": "Bare"})
    identity = cook_session(client, [dish_of(made, id="a"), dish_of(bread, id="b"), dish_of(bare, id="c")])["id"]
    record(client, identity, "b")
    version = opened(client, identity)["version"]
    saved(check(client, identity, version, *(("a", "step", step(made, index)) for index in range(3))), version + 1)
    found = opened(client, identity)["parts"]
    assert [(each["current_step"], each["recorded"]) for each in found] == [(None, False), (None, True), (None, False)]
    other = pressed(client, "other", recipe_id=made["id"])["id"]
    other_version = opened(client, other)["version"]
    abandon(client, other, other_version)
    closed = opened(client, other)
    assert closed["parts"][0]["current_step"] is None
    assert (closed["remaining_minutes"], closed["forgotten"], closed["timers"]) == (None, False, [])


def choosy(client):
    """One step that uses four ingredients, one of them optional and one with an alternative."""
    lines = [butter("50"), {**line("20 g salt", choice("salt", None, "20")), "optional": True},
             line("30 g flour", choice("flour", None, "30")), line("40 g olive oil", choice("olive oil", OIL, "40"))]
    return recipe(client, "choosy", {"title": "Choosy", "ingredients": lines, "steps": [
        {"text": "Melt 50 g butter with 20 g salt, 30 g flour and 40 g olive oil."}]})


def test_a_current_step_follows_what_the_cook_chose(kitchen):
    client = kitchen.register()
    made = choosy(client)
    selections = {
        **{requirement(made, 1)["id"]: {"choice_id": requirement(made, 1)["choices"][0]["id"], "included": False, "inclusion_explicit": True}},
        **{requirement(made, 2)["id"]: {"choice_id": requirement(made, 2)["choices"][0]["id"], "explicit": True, "substitute": "rice flour"}},
        **{requirement(made, 3)["id"]: {"choice_id": requirement(made, 3)["choices"][0]["id"], "scale_mode": "fixed"}}}
    plain = pressed(client, recipe_id=made["id"], scale="2")["id"]
    chosen = cook_session(client, [dish_of(made, "2", id="a", selections=selections)], "chosen")["id"]
    names = [each["id"] for each in made["document"]["ingredients"]]
    found = part(client, plain)["current_step"]
    assert [(each["ingredient_id"], each["amount"]["value"]) for each in found["ingredients"]] == [
        *zip(names, ("100", "40", "60", "80"))]
    assert not any(each["as_written"] for each in found["written_amounts"]) and len(found["written_amounts"]) == 4
    found = part(client, chosen)["current_step"]
    assert [(each["ingredient_id"], each["amount"] and each["amount"]["value"]) for each in found["ingredients"]] == [
        (names[0], "100"), (names[2], None), (names[3], None)]
    assert [(each["as_written"], each["ingredient_id"]) for each in found["written_amounts"]] == [
        (False, names[0]), (True, None), (True, None), (True, None)]


def test_a_batch_says_only_amounts_that_are_sure(kitchen):
    client = kitchen.register()
    red = recipe(client, "red", {**sauce(), "steps": [{"id": "temp:stir", "text": "Stir 200 g tomatoes and 1 bay leaf."}]})
    lines = [each["id"] for each in red["document"]["ingredients"]]

    def shown_for(name, amount, unit):
        made = recipe(client, name, {"title": name, "steps": [{"text": "Boil."}], "components": [use(red, amount, unit)]})
        return part(client, pressed(client, name, recipe_id=made["id"])["id"], 1)
    known, unknown = shown_for("known", "200", "g"), shown_for("unknown", "1", "cup")
    # The leaf waits for the cook to say how it scales.
    assert known["scale"] == "1/2" and [
        (each["ingredient_id"], each["amount"] and each["amount"]["value"]) for each in known["current_step"]["ingredients"]
    ] == [(lines[0], "100"), (lines[1], None)]
    assert [each["as_written"] for each in known["current_step"]["written_amounts"]] == [False, True]
    assert unknown["scale"] is None
    assert [each["amount"] for each in unknown["current_step"]["ingredients"]] == [None, None]
    assert all(each["as_written"] and each["amount"] is None for each in unknown["current_step"]["written_amounts"])


def test_a_food_that_stock_picked_is_not_the_recipes_amount(kitchen):
    client = kitchen.register()
    made = recipe(client, "make", {"title": "Toast", "ingredients": [either("20", "15")], "steps": [
        {"text": "Fry it in 20 g butter."}]})
    quantity_mode(client, OIL)
    stock(client, OIL, "500")
    dish = opened(client, pressed(client, recipe_id=made["id"])["id"])
    assert dish["snapshot"]["dishes"][0]["requirements"][0]["choice"]["food_id"] == OIL
    found = dish["parts"][0]["current_step"]
    assert [each["amount"] for each in found["ingredients"]] in ([], [None])
    assert [(each["as_written"], each["amount"]) for each in found["written_amounts"]] == [(True, None)]


# Minutes left


def test_unknown_minutes_are_null(kitchen):
    client = kitchen.register()
    red = recipe(client, "red", {**sauce(), "engineering": None})
    whole = [action("a", "5", "0"), action("b", "5", "0", after=["a"])]
    unknown = {
        "none": {"title": "None", "steps": [{"text": "Cook."}]},
        "incomplete": method(*whole, complete=False),
        "untimed": method(whole[0], action("b", None, None, after=["a"])),
        "unlinked step": method(*whole, steps=["temp:serve"]),
        "unknown method": method(*whole, components=[use(red, "200", action_id="b")]),
    }
    for name, document in unknown.items():
        made = recipe(client, name, {**document, "title": name})
        assert minutes(client, pressed(client, name, recipe_id=made["id"])["id"]) is None, name
    # Known again once what is unknown is done.
    made = recipe(client, "late", {**unknown["unlinked step"], "title": "Late"})
    identity = pressed(client, "late", recipe_id=made["id"])["id"]
    saved(check(client, identity, 1, (scope(client, identity), "step", step(made, 2))), 2)
    assert minutes(client, identity) == 10
    # A linked recipe that no action uses.
    child = recipe(client, "child", {**sauce(), "engineering": method(action("mix", "5", "0"))["engineering"],
                                     "steps": method(action("mix", "5", "0"))["steps"]})
    made = recipe(client, "unplaced", {**method(*whole, components=[use(child, "200")]), "title": "Unplaced"})
    identity = pressed(client, "unplaced", recipe_id=made["id"])["id"]
    assert minutes(client, identity) is None
    saved(check(client, identity, 1, *((scope(client, identity), "step", step(made, index)) for index in range(2))), 2)
    assert minutes(client, identity) is None


def test_the_diagram_gives_the_minutes(kitchen):
    client = kitchen.register()
    made = dinner(client)
    identity = pressed(client, recipe_id=made["id"])["id"]
    own = scope(client, identity)
    assert minutes(client, identity) == 45
    saved(check(client, identity, 1, (own, "step", step(made, 2))), 2)
    assert minutes(client, identity) == 40
    saved(check(client, identity, 2, (own, "step", step(made)), (own, "step", step(made, 1))), 3)
    assert minutes(client, identity) == 0
    apart = recipe(client, "apart", {**method(*(action(name, "20", "0") for name in "abc")), "title": "Apart"})
    assert minutes(client, pressed(client, "apart", recipe_id=apart["id"])["id"]) == 60


def test_only_what_is_left_counts(kitchen):
    client = kitchen.register()
    child = recipe(client, "child", {**sauce(), "engineering": method(action("mix", "5", "20"))["engineering"],
                                     "steps": method(action("mix", "5", "20"))["steps"]})
    parent = recipe(client, "parent", {**method(action("boil", "1", "9"), action("toss", "2", "0", after=["boil"]), components=[
        use(child, "200", action_id="toss")]), "title": "Parent"})
    identity = pressed(client, recipe_id=parent["id"])["id"]
    # 25 for the batch, and then 2.
    assert minutes(client, identity) == 27
    batch = scope(client, identity, 1)
    record(client, identity, batch)
    assert minutes(client, identity) == 12
    version = opened(client, identity)["version"]
    saved(schedule(client, identity, version, plating_minutes="0"), version + 1)
    own = scope(client, identity)
    for act in ("start", "complete"):
        version = opened(client, identity)["version"]
        assert client.post(f"{URL}/{identity}/tasks/{own}:action:boil/{act}", json={
            "operation_id": act, "version": version}).status_code == 200
    assert minutes(client, identity) == 2


def test_an_optional_action_left_out_counts_nothing(kitchen):
    client = kitchen.register()
    nuts = {**line("20 g walnuts", choice("walnuts", None, "20")), "optional": True, "id": "temp:nuts"}
    made = recipe(client, "cake", {**method(action("mix", "5", "0"), action("toast", "15", "0", optional=True, inputs=[
        {"source": "ingredient", "source_id": "temp:nuts"}])), "ingredients": [nuts]})
    left_out = {requirement(made)["id"]: {"choice_id": requirement(made)["choices"][0]["id"], "included": False,
                                          "inclusion_explicit": True}}
    assert minutes(client, cook_session(client, [dish_of(made, id="a")], "with")["id"]) == 20
    assert minutes(client, cook_session(client, [dish_of(made, id="a", selections=left_out)], "without")["id"]) == 5


def test_a_saved_schedule_gives_the_minutes(kitchen, noon):
    client = kitchen.register()
    made = dinner(client)
    noon.value = moment("17:00")
    identity = pressed(client, recipe_id=made["id"])["id"]
    found = saved(schedule(client, identity, 1, ready_by_at=iso("18:30")), 2)["schedule"]
    assert found["finish_at"] == iso("18:30")
    noon.value = moment("18:05:30")
    assert minutes(client, identity) == 25
    noon.value = moment("18:30")
    assert minutes(client, identity) == 45
    # It cannot tell a finish either.
    vague = recipe(client, "vague", {**method(action("a", None, None)), "title": "Vague"})
    identity = pressed(client, "vague", recipe_id=vague["id"])["id"]
    assert saved(schedule(client, identity, 1, "plan vague"), 2)["schedule"]["finish_at"] is None
    assert minutes(client, identity) is None


def test_a_running_timer_shortens_its_step(kitchen, noon):
    client = kitchen.register()
    made = dinner(client)
    identity = pressed(client, recipe_id=made["id"])["id"]
    own = scope(client, identity)
    saved(check(client, identity, 1, (own, "step", step(made, 2))), 2)
    timed(client, identity, 2, own, step(made, 1), 1800)
    noon.advance(690)
    assert minutes(client, identity) == 19
    # A second, younger timer does not count twice, and a paused one stands still.
    second = timed(client, identity, 3, own, step(made, 1), 900)["timer_id"]
    assert minutes(client, identity) == 19
    noon.advance(60)
    saved(on(client, identity, second, "pause", 4), 5)
    noon.advance(3600)
    # The first is over. The step still has its paused timer with 14 minutes to go, so it is not done.
    assert minutes(client, identity) == 14 and current(client, identity) == 2


def test_a_timer_shortens_only_a_step_of_one_action(kitchen, noon):
    client = kitchen.register()
    document = method(action("sear", "2", "8"), action("rest", "0", "20", after=["sear"]))
    document["engineering"]["actions"][1]["step_id"] = document["steps"][0]["id"]
    made = recipe(client, "steak", {**document, "steps": document["steps"][:1]})
    started = pressed(client, recipe_id=made["id"], timer=timer(step(made)))
    noon.advance(300)
    assert minutes(client, started["id"]) == 30


def test_a_timer_that_runs_holds_dinner_back(kitchen, noon):
    client = kitchen.register()
    made = recipe(client, "broth", method(action("stock", "5", "120"), action("chop", "10", "0"),
                                          action("fry", "5", "0", after=["chop"]), action("pour", "3", "0", after=["stock", "fry"])))
    started = pressed(client, recipe_id=made["id"], timer=timer(step(made), seconds=7200))
    identity, own = started["id"], scope(client, started["id"])
    assert minutes(client, identity) == 128
    # On to the frying. The stock still simmers, and is poured after that.
    saved(move(client, identity, 1, own, step(made, 2)), 2)
    assert minutes(client, identity) == 123
    noon.advance(119 * 60)
    assert minutes(client, identity) == 8
    saved(move(client, identity, 2, own, step(made, 3)), 3)
    assert minutes(client, identity) == 4
    # Everything is checked, but for the timer.
    saved(check(client, identity, 3, (own, "step", step(made, 3))), 4)
    assert minutes(client, identity) == 1
    noon.advance(60)
    assert minutes(client, identity) == 0


def test_a_timer_of_a_step_without_an_action_counts(kitchen):
    client = kitchen.register()
    made = recipe(client, "rested", method(action("mix", "5", "0"), action("bake", "5", "0", after=["mix"]),
                                           steps=["temp:rest"]))
    started = pressed(client, recipe_id=made["id"], timer=timer(step(made, 2), seconds=1800))
    identity, own = started["id"], scope(client, started["id"])
    # That step is not done, and the diagram says nothing about it.
    assert minutes(client, identity) is None
    saved(check(client, identity, 1, (own, "step", step(made, 2))), 2)
    assert minutes(client, identity) == 30
    saved(check(client, identity, 2, *((own, "step", step(made, index)) for index in range(2))), 3)
    assert minutes(client, identity) == 30


def test_a_timer_ends_after_the_schedule(kitchen, noon):
    client = kitchen.register()
    made = recipe(client, "late", method(action("simmer", "0", "20"), action("serve", "5", "0", after=["simmer"])))
    identity = pressed(client, recipe_id=made["id"])["id"]
    saved(schedule(client, identity, 1, ready_by_at=iso("12:30")), 2)
    noon.advance(10 * 60)
    assert minutes(client, identity) == 20
    # The simmering starts late and takes longer. The serving waits for it.
    timed(client, identity, 2, scope(client, identity), step(made), 2400)
    assert minutes(client, identity) == 45
    noon.advance(60)
    assert minutes(client, identity) == 44


def test_a_schedule_that_nobody_follows_gives_no_minutes(kitchen, noon):
    client = kitchen.register()
    made = dinner(client)
    identity = pressed(client, recipe_id=made["id"])["id"]
    saved(schedule(client, identity, 1, ready_by_at=iso("18:00")), 2)
    assert minutes(client, identity) == 360
    saved(write(client, identity, "pause", 2), 3)
    assert minutes(client, identity) == 45
    saved(write(client, identity, "resume", 3), 4)
    assert minutes(client, identity) == 360
    own = scope(client, identity)
    saved(check(client, identity, 4, *((own, "step", step(made, index)) for index in range(3))), 5)
    assert minutes(client, identity) == 0


# Forgotten


def test_a_cook_is_forgotten_after_twelve_hours(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    noon.value = moment("08:00")
    started = pressed(client, recipe_id=made["id"], timer=timer(step(made, 1)))
    for time, forgotten in (("19:59:59", False), ("20:00", True)):
        noon.value = moment(time)
        assert cooks(client)[0]["forgotten"] is opened(client, started["id"])["forgotten"] is forgotten
    found = opened(client, started["id"])
    assert (found["state"], len(found["timers"]), len(found["checks"]), found["version"]) == ("active", 1, 1, 1)
    before = everything(kitchen)
    assert saved(still(client, started["id"]), 2)["checks"] == found["checks"]
    assert changed(before, everything(kitchen)) == {"cook_sessions", "operations"}
    assert opened(client, started["id"])["forgotten"] is False
    abandon(client, started["id"], 2)
    refusal(still(client, started["id"], "late"), "already_closed")


def test_two_people_are_still_cooking(kitchen, noon):
    alice = kitchen.register()
    mia = member(kitchen)
    identity = pressed(alice, recipe_id=soup(alice)["id"])["id"]
    noon.advance(13 * 60 * 60)
    replies = race_writes(kitchen.app.state.engine, lambda: still(alice, identity), lambda: still(mia, identity))
    assert [reply.status_code for reply in replies] == [200, 200]
    assert sorted(reply.json()["version"] for reply in replies) == [2, 3]


# Afterwards


@pytest.mark.parametrize("kind", ["recipe", "meal", "planned"])
def test_every_kind_of_start_can_be_recorded(kitchen, kind):
    client = kitchen.register()
    made = recipe(client, "make", {"title": "Toast", "steps": [{"text": "Toast it."}], "ingredients": [butter("50")]})
    kept = meal(client, [(made, "1")], multiplier="1")
    stock(client, amount="600")
    planned = plan(client, recipe_id=made["id"])
    body = {"recipe": {"recipe_id": made["id"]}, "meal": {"meal_id": kept["id"]},
            "planned": {"recipe_id": made["id"], "planned_meal_id": planned["id"]}}[kind]
    started = pressed(client, **body, timer=timer(step(made), kept["dishes"][0]["id"] if kind == "meal" else None))
    record(client, started["id"], deduct=True)
    assert opened(client, started["id"])["state"] == "completed" and cooks(client) == []
    held, = [each for each in client.get("/api/stock?view=all").json()["foods"] if each["id"] == BUTTER]
    assert [each["value"] for each in held["balances"]] == ["550"]
    assert shown(client, planned)["status"] == ("cooked" if kind == "planned" else "planned")


# Who, and again


def test_starts_and_reads_stay_in_the_household(kitchen):
    client, bob, guest = kitchen.register(), kitchen.register("bob"), kitchen.client()
    made = soup(client)
    kept, planned = meal(client, [(made, "1")]), plan(client, recipe_id=made["id"])
    own = soup(bob, "Bread")
    identity = pressed(client, recipe_id=made["id"])["id"]
    before = everything(kitchen)
    calls = [lambda who: press(who, "x", recipe_id=made["id"]), lambda who: press(who, "x", meal_id=kept["id"]),
             lambda who: press(who, "x", recipe_id=own["id"], planned_meal_id=planned["id"]),
             lambda who: move(who, identity, 1, "a", "b"), lambda who: still(who, identity),
             lambda who: who.get(f"{URL}/{identity}")]
    for call in calls:
        assert call(guest).status_code == 401
        assert call(bob).status_code == 404
    assert guest.get(URL).status_code == 401 and cooks(bob) == []
    assert everything(kitchen) == before


def test_a_retry_returns_the_first_reply(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    planned = plan(client, recipe_id=made["id"])
    body = {"recipe_id": made["id"], "scale": "1", "planned_meal_id": planned["id"], "timer": timer(step(made))}
    first = pressed(client, "key", **body)
    own = scope(client, first["id"])
    moved = saved(move(client, first["id"], 1, own, step(made, 1), "move"), 2)
    kept = saved(still(client, first["id"]), 3)
    abandon(client, first["id"], 3)
    before = everything(kitchen)
    assert pressed(client, "key", **body) == first
    assert move(client, first["id"], 1, own, step(made, 1), "move").json() == moved
    assert still(client, first["id"]).json() == kept
    other = soup(client, "Bread")
    before = everything(kitchen)
    for change in ({"recipe_id": other["id"]}, {"scale": "2"}, {"planned_meal_id": None}, {"timer": timer(step(made, 1))},
                   {"timer": timer(step(made), label="Boil")}, {"timer": timer(step(made), seconds=601)}, {"timer": None}):
        refusal(press(client, "key", **{**body, **change}), "key_reused")
    assert everything(kitchen) == before


def test_a_recipe_being_cooked_is_not_removed(kitchen):
    client = kitchen.register()
    made = soup(client)
    identity = pressed(client, recipe_id=made["id"])["id"]
    archive(client, made)
    refused_removal = purge(client, made, removal(client, made)["preview_digest"], "purge")
    assert refused_removal.status_code == 409 and opened(client, identity)["state"] == "active"
    abandon(client, identity, 1)
    assert purge(client, made, removal(client, made)["preview_digest"], "purge again").status_code == 200


def test_only_the_plan_link_is_observed(kitchen, noon):
    client = kitchen.register()
    made = soup(client)
    planned = plan(client, recipe_id=made["id"])
    before = [json.loads(envelope)["action"] for envelope, in rows(kitchen, "SELECT envelope FROM observations ORDER BY rowid")]
    started = pressed(client, "one", recipe_id=made["id"], timer=timer(step(made)))
    pressed(client, "two", recipe_id=made["id"], planned_meal_id=planned["id"])
    own = scope(client, started["id"])
    noon.advance(600)
    saved(on(client, started["id"], started["timer_id"], "acknowledge", 2), 3)
    saved(move(client, started["id"], 3, own, step(made)), 4)
    saved(still(client, started["id"]), 5)
    after = [json.loads(envelope)["action"] for envelope, in rows(kitchen, "SELECT envelope FROM observations ORDER BY rowid")]
    assert after == [*before, "planned_meal.cook"]
