"""A preference's explanation and the value that takes effect come from one path."""
import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

from platform_app import learning_evidence, preferences
from platform_app.main import create_app
from platform_app.preference_subjects import CAPABILITIES
from tests.test_platform_p18 import choice, draft, op, purchase_size, quantity, recipe
from tests.test_platform_p25 import explain, historical_choice, onion_recipe, post, register
from tests.test_platform_p26 import choose_size, evidence, flour_recipe, measure_recipe, set_tracking, tracking

ACCOUNTING = 'accounting:["id:food:flour","","consumption"]'
PURCHASE = 'purchase:["food:flour","g","",""]'


@pytest.fixture
def household(tmp_path):
    db = tmp_path / "preferences.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        yield client, register(client), db


def override(client, auth, capability, subject, value):
    response = post(client, auth, "override", capability=capability, subject=subject, value=value)
    assert response.status_code == 200, response.text


def shown(client, auth, saved, **options):
    response = client.post("/api/recipes/" + saved["id"] + "/measurements", headers=auth, json=options)
    assert response.status_code == 200, response.text
    return next(iter(response.json()["lines"].values()))[0]["text"]


def account_in(client, auth, unit):
    response = client.post("/api/measurements/accounting", headers=auth, json={
        "operation_id": op(), "food": "Wheat flour", "food_id": "food:flour", "state": "",
        "basis": "consumption", "unit": unit})
    assert response.status_code == 200, response.text


def learn_accounting(db, unit):
    """Two choices whose saved unit is gone, as only a fixture can leave them."""
    with sqlite3.connect(db) as c:
        actor, household = c.execute("SELECT id, household_id FROM users").fetchone()
        for day in (1, 2):
            event = {"version": 1, "actor_id": actor, "household_id": household,
                     "time": f"2026-01-0{day}T00:00:00+00:00", "action": "measurement.accounting",
                     "source": "Wheat flour", "revision": None, "suggestion": None, "alternatives": None,
                     "result": unit, "choice": "deliberate",
                     "context": {"food_key": "id:food:flour", "state": "", "basis": "consumption"}}
            c.execute("INSERT INTO observations VALUES (?, ?, ?, ?, ?, ?)",
                      (op(), household, actor, op(), "measurement.accounting", json.dumps(event)))


def test_manual_personal_units_take_effect(household):
    client, auth, _ = household
    bread = measure_recipe(client, auth)
    assert shown(client, auth, bread, mode="personal") == "1 cup"
    override(client, auth, "display.personal_units", "personal.units", "metric")
    assert client.get("/api/preferences/display", headers=auth).json() == {"mode": "metric"}
    assert shown(client, auth, bread, mode="personal") == "250 ml"
    # Leaving the personal view alone still shows the author's words.
    assert shown(client, auth, bread, mode="original") == "1 cup"
    assert client.post("/api/preferences/display", headers=auth,
                       json={"operation_id": op(), "mode": "us"}).status_code == 200
    assert client.get("/api/preferences/display", headers=auth).json() == {"mode": "us"}


def test_manual_accounting_unit_takes_effect(household):
    client, auth, _ = household
    flour = flour_recipe(client, auth)
    assert shown(client, auth, flour, accounting=True) == "200 g"
    override(client, auth, "measurement.accounting", ACCOUNTING, "kg")
    unit = {"food_key": "id:food:flour", "state": "", "basis": "consumption", "unit": "kg"}
    assert client.get("/api/measurements/accounting", headers=auth).json() == {"preferences": [unit]}
    assert shown(client, auth, flour, accounting=True) == "1/5 kg"
    assert shown(client, auth, flour) == "200 g"
    food = client.get("/api/catalog/foods/food:flour", headers=auth).json()
    assert food["knowledge"]["accounting"] == [unit]
    account_in(client, auth, "lb")
    assert client.get("/api/measurements/accounting", headers=auth).json() == {"preferences": [{**unit, "unit": "lb"}]}


def test_a_food_without_its_own_unit_is_explained_by_the_personal_one(household):
    client, auth, _ = household
    subject = 'display:["cooking","food","food:flour"]'
    override(client, auth, "display.personal_units", "personal.units", "metric")
    assert explain(client, auth, "display.personal_units", subject)["value"] == "metric"
    override(client, auth, "display.personal_units", 'display:["cooking","category","category:pantry"]', "kg")
    found = explain(client, auth, "display.personal_units", subject)
    assert (found["value"], found["origin"]) == ("kg", "manual_category")
    # A choice for one activity says nothing about another.
    assert explain(client, auth, "display.personal_units",
                   'display:["shopping","food","food:flour"]')["value"] == "metric"


def test_learned_accounting_unit_takes_effect_until_learning_is_off(household):
    client, auth, db = household
    flour = flour_recipe(client, auth)
    learn_accounting(db, "kg")
    assert explain(client, auth, "measurement.accounting", ACCOUNTING)["origin"] == "learned"
    assert shown(client, auth, flour, accounting=True) == "1/5 kg"
    assert post(client, auth, "control", capability="measurement.accounting", enabled=False).status_code == 200
    assert shown(client, auth, flour, accounting=True) == "200 g"


def test_units_tried_in_the_personal_view_leave_a_foods_own_unit(household):
    client, auth, _ = household
    bread, flour = measure_recipe(client, auth), flour_recipe(client, auth)
    override(client, auth, "display.personal_units", "personal.units", "original")
    override(client, auth, "display.personal_units", 'display:["cooking","food","food:flour"]', "kg")
    assert shown(client, auth, bread, mode="personal", personal="metric") == "250 ml"
    assert shown(client, auth, flour, mode="personal", personal="us") == "1/5 kg"


# One entry per setting that takes effect: its subject, what a cook sees happen, and the
# ways to choose a value, weakest first. Each way must win over the ones before it.
def food_used(client, auth, db):
    for food in ("yellow-onion", "red-onion"):
        if not client.get("/api/stock/history/food:" + food, headers=auth).json()["changes"]:
            quantity(client, auth, "food:" + food, "100")
    onion = recipe(client, auth, [("100 g onion", [choice("Onion", "onion")], False)])
    plan = client.get("/api/recipes/" + onion["id"] + "/cooking-plan", headers=auth).json()
    row = plan["stock_check"]["rows"][0]
    return row["food_preference"]["value"] if "food_preference" in row else "food:onion"


def learn_food(client, auth, db):
    onion = onion_recipe(client, auth)
    for _ in range(2):
        historical_choice(db, "alice", onion, "food:yellow-onion", ["food:yellow-onion", "food:red-onion"])


def learn_tracking(client, auth, db):
    for mode in ("quantity", "quantity", None):
        set_tracking(client, auth, "category", "category:herbs", mode)


def learn_size(client, auth, db):
    for _ in range(2):
        choose_size(client, auth, draft(client, auth, flour_recipe(client, auth)), "500")


def manual(capability, subject, value):
    return value, lambda client, auth, db: override(client, auth, capability, subject, value)


def display(client, auth, mode):
    response = client.post("/api/preferences/display", headers=auth, json={"operation_id": op(), "mode": mode})
    assert response.status_code == 200, response.text


EFFECTS = {
    "food.choice": ("food:onion", food_used, "food:onion", [
        ("food:yellow-onion", learn_food),
        manual("food.choice", "food:onion", "food:red-onion")]),
    "stock.tracking": ("food:cumin", lambda client, auth, db: tracking(client, auth, "food:cumin")["mode"], "presence", [
        ("quantity", learn_tracking),
        manual("stock.tracking", "category:herbs", "always"),
        ("untracked", lambda client, auth, db: set_tracking(client, auth, "category", "category:herbs", "untracked")),
        ("presence", lambda client, auth, db: set_tracking(client, auth, "food", "food:cumin", "presence"))]),
    "purchase.size": (PURCHASE, lambda client, auth, db:
                      draft(client, auth, flour_recipe(client, auth))["lines"][0]["package_size"], None, [
        ("500", learn_size),
        manual("purchase.size", PURCHASE, "600"),
        ("750", lambda client, auth, db: purchase_size(client, auth, "food:flour", "g", "750"))]),
    "display.personal_units": ("personal.units", lambda client, auth, db:
                               client.get("/api/preferences/display", headers=auth).json()["mode"], "original", [
        manual("display.personal_units", "personal.units", "metric"),
        ("us", lambda client, auth, db: display(client, auth, "us"))]),
    "measurement.accounting": (ACCOUNTING, lambda client, auth, db: next(
        (row["unit"] for row in client.get("/api/measurements/accounting", headers=auth).json()["preferences"]), None),
        None, [
        ("kg", lambda client, auth, db: learn_accounting(db, "kg")),
        manual("measurement.accounting", ACCOUNTING, "oz"),
        ("lb", lambda client, auth, db: account_in(client, auth, "lb"))]),
}
SUGGESTED = {"food.identity", "food.substitution", "measurement.estimate"}


@pytest.mark.parametrize("capability", sorted(EFFECTS))
def test_the_explanation_is_the_value_in_effect(household, capability):
    client, auth, db = household
    subject, effect, default, choices = EFFECTS[capability]
    available = ["food:onion", "food:yellow-onion", "food:red-onion"] if capability == "food.choice" else None
    for expected, choose in [(default, lambda *_: None), *choices]:
        choose(client, auth, db)
        found = explain(client, auth, capability, subject, available)
        assert (found["value"], effect(client, auth, db)) == (expected, expected), found


def test_an_optional_ingredient_follows_its_explanation(household):
    client, auth, _ = household
    dish = recipe(client, auth, [("100 g butter (optional)", [choice("Butter", "butter")], True)])
    url = "/api/recipes/" + dish["id"] + "/cooking-plan"
    key = next(iter(client.get(url, headers=auth).json()["selections"]))
    subject = "optional:" + json.dumps([dish["id"], key], separators=(",", ":"))

    def agrees(value, origin):
        plan = client.get(url, headers=auth).json()
        found = explain(client, auth, "cook.optional", subject)
        preference = plan["requirements"][0]["optional_preference"]
        assert (found["value"], found["origin"]) == (value, origin)
        assert (preference["origin"], preference["reason"]) == (origin, found["reason"])
        assert plan["selections"][key]["included"] is (value == "include")
        return plan

    plan = agrees("include", "curated")
    for included in (False, True, False):
        plan["selections"][key].update(included=included, inclusion_explicit=True)
        response = client.put(url, headers=auth, json={
            "operation_id": op(), "base_revision": dish["revision_id"], "version": plan["version"], "scale": "1",
            "selections": plan["selections"], "checked": [], "component_choices": []})
        assert response.status_code == 200, response.text
        plan = response.json()
    assert client.request("DELETE", url, headers=auth, json={
        "operation_id": op(), "version": plan["version"]}).status_code == 200
    agrees("omit", "learned")
    override(client, auth, "cook.optional", subject, "include")
    agrees("include", "manual")


def test_every_setting_is_compared_with_its_effect():
    assert set(CAPABILITIES) == {*EFFECTS, "cook.optional"} | SUGGESTED


def test_a_suggestion_waits_for_confirmation(household):
    client, auth, _ = household
    for _ in range(2):
        evidence(client, auth)
    listed = client.get("/api/learning/preferences", headers=auth,
                        params={"capability": "measurement.estimate"}).json()["preferences"]
    assert [(p["origin"], p["requires_confirmation"], p["estimated"]) for p in listed] == [("suggested", True, True)]
    with client.app.state.engine.connect() as c:
        row = c.exec_driver_sql("SELECT id, household_id FROM users").one()
        actor = {"id": row[0], "household_id": row[1]}
        assert preferences.read(c, actor, "measurement.estimate").known() == {}


def test_learned_personal_units_are_listed_but_not_applied(household):
    client, auth, _ = household
    subject = 'display:["cooking","food","food:flour"]'
    flour = flour_recipe(client, auth)
    for _ in range(2):
        override(client, auth, "display.personal_units", subject, "kg")
    assert client.get("/api/preferences/display", headers=auth).json() == {"mode": "original", "scoped": True}
    override(client, auth, "display.personal_units", subject, None)
    found = explain(client, auth, "display.personal_units", subject)
    assert (found["value"], found["origin"], found["counts"]["deliberate"]) == ("original", "curated", 2)
    listed = client.get("/api/learning/preferences", headers=auth,
                        params={"capability": "display.personal_units"}).json()["preferences"]
    assert next(p for p in listed if p["subject"] == subject)["candidate"] == "kg"
    assert shown(client, auth, flour, mode="personal") == "200 g"
    assert client.get("/api/preferences/display", headers=auth).json() == {"mode": "original"}


def test_a_tracking_preview_shows_both_modes(household):
    client, auth, _ = household
    set_tracking(client, auth, "category", "category:herbs", "quantity")
    preview = client.post("/api/stock/settings/preview", headers=auth, json={
        "scope": "category", "target": "category:herbs", "mode": "always"}).json()
    cumin = next(food for food in preview["affected"] if food["id"] == "food:cumin")
    assert (preview["current"], cumin["mode"], cumin["next_mode"]) == ("quantity", "quantity", "always")
    assert tracking(client, auth, "food:cumin")["mode"] == "quantity"


def test_another_household_keeps_its_own_preferences(household):
    client, auth, _ = household
    other = register(client, "bob")
    purchase_size(client, auth, "food:flour", "g", "750")
    override(client, auth, "measurement.accounting", ACCOUNTING, "kg")
    override(client, auth, "display.personal_units", "personal.units", "metric")
    assert draft(client, other, flour_recipe(client, other))["lines"][0]["package_size"] is None
    assert explain(client, other, "purchase.size", PURCHASE)["value"] is None
    assert client.get("/api/measurements/accounting", headers=other).json() == {"preferences": []}
    assert client.get("/api/preferences/display", headers=other).json() == {"mode": "original"}


def test_a_set_category_needs_no_evidence(household, monkeypatch):
    client, auth, _ = household
    replays = []
    calculate = learning_evidence.calculate
    monkeypatch.setattr(learning_evidence, "calculate",
                        lambda *args: replays.append(args[2]) or calculate(*args))
    set_tracking(client, auth, "category", "category:pantry", "quantity")
    foods = [choice("Wheat flour", "flour", "200"), choice("All-purpose flour", "all-purpose-flour", "100")]
    current = draft(client, auth, recipe(client, auth, [(food["food"], [food], False) for food in foods]))
    replays.clear()
    assert client.get("/api/groceries/" + current["id"], headers=auth).status_code == 200
    assert client.get("/api/stock/history/food:flour", headers=auth).status_code == 200
    assert replays == []
    # Without a set category, one list replays the evidence once, however many foods it has.
    set_tracking(client, auth, "category", "category:pantry", None)
    replays.clear()
    assert client.get("/api/groceries/" + current["id"], headers=auth).status_code == 200
    assert replays == ["stock.tracking"]
