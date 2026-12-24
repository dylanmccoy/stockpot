"""U03B: what the app learned is named in a cook's words, from this household and the shared catalog only."""
import json
import sqlite3
import uuid

import pytest
from fastapi.testclient import TestClient

from platform_app.main import create_app
from platform_app.preference_subjects import subject_key


def op():
    return uuid.uuid4().hex


def register(client, name):
    response = client.post("/api/register", json={"username": name, "password": "password123"},
                           headers={"X-Registration-Code": "fixture"})
    assert response.status_code == 201, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def post(client, auth, path, body, status=201):
    response = client.post("/api" + path, headers=auth, json={"operation_id": op(), **body})
    assert response.status_code == status, response.text
    return response.json()


def choose(client, auth, capability, subject, value):
    post(client, auth, "/learning/override", {"capability": capability, "subject": subject, "value": value}, 200)


def named(client, auth, capability):
    response = client.get("/api/learning/preferences", headers=auth, params={"capability": capability})
    assert response.status_code == 200, response.text
    return {row["subject"]: (row["subject_name"], row["value_name"]) for row in response.json()["preferences"]}


def soup(client, auth, food="Basil"):
    """A recipe with one ingredient that can be left out."""
    document = {"title": "Tomato soup", "ingredients": [{"text": food, "optional": True, "interpretation": {
        "requirements": [{"choices": [{"food": food, "amount": {"value": "1", "unit": "unit"}}]}]}}],
        "steps": [{"text": "Cook."}]}
    return post(client, auth, "/recipes", {"document": document})


@pytest.fixture
def db(tmp_path):
    return tmp_path / "names.sqlite"


@pytest.fixture
def client(db):
    with TestClient(create_app(db, "fixture")) as client:
        yield client


@pytest.mark.parametrize("capability, subject, value, words", [
    ("food.choice", "food:onion", "food:yellow-onion", ("Onion", "Yellow onion")),
    ("display.personal_units", "personal.units", "weight_first", ("All foods", "by weight first")),
    ("display.personal_units", subject_key("display", "shopping", "food", "food:onion"), "lb",
     ("Onion, when shopping", "lb")),
    ("display.personal_units", subject_key("display", "cooking", "category", "category:produce"), "metric",
     ("Produce, when cooking", "metric")),
    ("display.personal_units", subject_key("display", "inventory", "name", "star fruit"), "us",
     ("star fruit, in stock", "US")),
    ("stock.tracking", "category:produce", "presence", ("Produce", "only whether there is some")),
    ("purchase.size", subject_key("purchase", "food:onion", "kg", "", ""), "5", ("Onion", "5 kg")),
    ("purchase.size", subject_key("purchase", "food:onion", "g", "chopped", "purchase"), "250",
     ("Onion, chopped, as bought", "250 g")),
    ("measurement.accounting", subject_key("accounting", "id:food:onion", "", "purchase"), "g",
     ("Onion, as bought", "g")),
    ("measurement.accounting", subject_key("accounting", "name:star fruit", "", "usable"), "g",
     ("star fruit, ready to use", "g")),
])
def test_learned_choices_have_names(client, capability, subject, value, words):
    auth = register(client, "alice")
    choose(client, auth, capability, subject, value)
    assert named(client, auth, capability)[subject] == words


def test_what_a_name_means_a_substitute_and_an_estimate_are_named(client):
    auth = register(client, "alice")
    identity = subject_key("identity", "brown onion", "fresh")
    estimate = subject_key("estimate", "id:food:onion", "chopped", "", "usable", "metric", "general", "volume", "mass")
    for capability, subject in (("food.identity", identity), ("food.substitution", "food:onion"),
                                ("measurement.estimate", estimate)):
        # A reset lists a subject that nothing was learned about.
        post(client, auth, "/learning/reset", {"capability": capability, "subject": subject}, 200)
    assert named(client, auth, "food.identity") == {identity: ("“brown onion”, fresh", None)}
    assert named(client, auth, "food.substitution") == {"food:onion": ("Onion", None)}
    assert named(client, auth, "measurement.estimate") == {
        estimate: ("Onion, chopped, ready to use, from volume to weight", None)}


def test_an_optional_ingredient_is_named_with_its_recipe(client):
    auth = register(client, "alice")
    recipe = soup(client, auth)
    requirement = recipe["document"]["ingredients"][0]["interpretation"]["requirements"][0]["id"]
    subject = subject_key("optional", recipe["id"], requirement)
    choose(client, auth, "cook.optional", subject, "omit")
    assert named(client, auth, "cook.optional") == {subject: ("Basil in Tomato soup", "leave out")}
    # A later revision without it: the last one that had it names it.
    document = {**recipe["document"], "title": "Plain soup", "ingredients": []}
    saved = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": op(), "base_revision": recipe["revision_id"], "document": document})
    assert saved.status_code == 200, saved.text
    assert named(client, auth, "cook.optional") == {subject: ("Basil in Plain soup", "leave out")}


def test_foods_that_share_a_name_say_their_form(client):
    auth = register(client, "alice")
    food = post(client, auth, "/catalog/foods", {"name": "Onion", "form": "dried"})
    choose(client, auth, "purchase.size", subject_key("purchase", food["id"], "g", "", ""), "50")
    assert named(client, auth, "purchase.size") == {
        subject_key("purchase", food["id"], "g", "", ""): ("Onion (dried)", "50 g")}


def test_learned_choices_have_names_of_this_household_only(client, db):
    alice, bob = register(client, "alice"), register(client, "bob")
    # Bob's own food of the same name must not make Alice's need its form.
    post(client, bob, "/catalog/foods", {"name": "Onion", "form": "secret"})
    secret = post(client, bob, "/catalog/foods", {"name": "Secret bulb", "form": ""})
    choose(client, alice, "food.choice", "food:onion", "food:yellow-onion")
    assert named(client, alice, "food.choice") == {"food:onion": ("Onion", "Yellow onion")}
    # Even a stored value that names another household's food gives no name away.
    with sqlite3.connect(db) as connection:
        connection.execute("UPDATE learning_overrides SET value=?", (secret["id"],))
    assert named(client, alice, "food.choice") == {"food:onion": ("Onion", None)}
    assert "Secret" not in json.dumps(named(client, alice, "food.choice"))
