"""U03B: what the app learned is named in a cook's words, from this household and the shared catalog only."""
import json
import sqlite3
import uuid

import pytest

from platform_app.preference_subjects import subject_key
from tests.platform_fixtures import platform


def post(client, path, body, status=201):
    response = client.post("/api" + path, json={"operation_id": uuid.uuid4().hex, **body})
    assert response.status_code == status, response.text
    return response.json()


def choose(client, capability, subject, value):
    post(client, "/learning/override", {"capability": capability, "subject": subject, "value": value}, 200)


def listed(client, capability):
    response = client.get("/api/learning/preferences", params={"capability": capability})
    assert response.status_code == 200, response.text
    return {row["subject"]: row for row in response.json()["preferences"]}


def named(client, capability):
    return {subject: (row["subject_name"], row["value_name"]) for subject, row in listed(client, capability).items()}


def soup(client, food="Basil"):
    """A recipe with one ingredient that can be left out."""
    document = {"title": "Tomato soup", "ingredients": [{"text": food, "optional": True, "interpretation": {
        "requirements": [{"choices": [{"food": food, "amount": {"value": "1", "unit": "unit"}}]}]}}],
        "steps": [{"text": "Cook."}]}
    return post(client, "/recipes", {"document": document})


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
def test_learned_choices_have_names(platform, capability, subject, value, words):
    client = platform.register()
    choose(client, capability, subject, value)
    assert named(client, capability)[subject] == words


def test_what_a_name_means_a_substitute_and_an_estimate_are_named(platform):
    client = platform.register()
    identity = subject_key("identity", "brown onion", "fresh")
    estimate = subject_key("estimate", "id:food:onion", "chopped", "", "usable", "metric", "general", "volume", "mass")
    for capability, subject in (("food.identity", identity), ("food.substitution", "food:onion"),
                                ("measurement.estimate", estimate)):
        # A reset lists a subject that nothing was learned about.
        post(client, "/learning/reset", {"capability": capability, "subject": subject}, 200)
    assert named(client, "food.identity") == {identity: ("“brown onion”, fresh", None)}
    assert named(client, "food.substitution") == {"food:onion": ("Onion", None)}
    assert named(client, "measurement.estimate") == {
        estimate: ("Onion, chopped, ready to use, from volume to weight", None)}


def test_an_optional_ingredient_is_named_with_its_recipe(platform):
    client = platform.register()
    recipe = soup(client)
    requirement = recipe["document"]["ingredients"][0]["interpretation"]["requirements"][0]["id"]
    subject = subject_key("optional", recipe["id"], requirement)
    choose(client, "cook.optional", subject, "omit")
    assert named(client, "cook.optional") == {subject: ("Basil in Tomato soup", "leave out")}
    # A later revision without it: the last one that had it names it.
    document = {**recipe["document"], "title": "Plain soup", "ingredients": []}
    saved = client.put("/api/recipes/" + recipe["id"], json={
        "operation_id": uuid.uuid4().hex, "base_revision": recipe["revision_id"], "document": document})
    assert saved.status_code == 200, saved.text
    assert named(client, "cook.optional") == {subject: ("Basil in Plain soup", "leave out")}


def test_foods_that_share_a_name_say_their_form(platform):
    client = platform.register()
    food = post(client, "/catalog/foods", {"name": "Onion", "form": "dried"})
    choose(client, "purchase.size", subject_key("purchase", food["id"], "g", "", ""), "50")
    assert named(client, "purchase.size") == {
        subject_key("purchase", food["id"], "g", "", ""): ("Onion (dried)", "50 g")}


def test_learned_choices_have_names_of_this_household_only(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    # Bob's own food of the same name must not make Alice's need its form.
    post(bob, "/catalog/foods", {"name": "Onion", "form": "secret"})
    secret = post(bob, "/catalog/foods", {"name": "Secret bulb", "form": ""})
    choose(alice, "food.choice", "food:onion", "food:yellow-onion")
    assert named(alice, "food.choice") == {"food:onion": ("Onion", "Yellow onion")}
    # Even a stored value that names another household's food gives no name away.
    with sqlite3.connect(platform.path) as connection:
        connection.execute("UPDATE learning_overrides SET value=?", (secret["id"],))
    assert named(alice, "food.choice") == {"food:onion": ("Onion", None)}
    assert "Secret" not in json.dumps(named(alice, "food.choice"))


def test_a_unit_that_is_not_in_use_is_not_named_as_the_choice(platform):
    client = platform.register()
    shopping = subject_key("display", "shopping", "food", "food:onion")
    for value in ("lb", None, "lb", None):
        choose(client, "display.personal_units", shopping, value)
    row = listed(client, "display.personal_units")[shopping]
    assert (row["value"], row["value_name"], row["origin"]) == ("original", "as the recipe says", "curated")


@pytest.mark.parametrize("quantity, complete, title, code", [
    ("100", True, "Soup", None),
    ("250", True, "Soup", "diagram_does_not_fit"),
    ("250", False, "Soup", None),
    # Something else is wrong, with or without the diagram.
    ("100", True, "", "invalid_request"),
])
def test_a_refusal_says_that_only_the_diagram_is_in_the_way(platform, quantity, complete, title, code):
    client = platform.register()
    document = {"title": title, "ingredients": [{"id": "temp:flour", "text": f"{quantity} g flour"}],
                "steps": [{"id": "temp:mix", "text": "Mix."}],
                "engineering": {"complete": complete, "totals": [{"ingredient_id": "temp:flour", "quantity": "100", "unit": "g"}],
                                "actions": [{"id": "act", "step_id": "temp:mix", "label": "Mix", "inputs": [
                                    {"source": "ingredient", "source_id": "temp:flour", "quantity": "100"}],
                                    "outputs": [{"id": "out", "label": "Dough"}]}]}}
    reply = post(client, "/recipes", {"document": document}, 422 if code else 201)
    assert (reply.get("detail") or {}).get("code") == code
