"""U07: reading one line for the editor, what counts as the cook's choice, and models for the replies it reads."""
from copy import deepcopy
import json

import pytest
from pydantic import TypeAdapter

from tests.platform_fixtures import food, measurement, platform, stock
from tests.test_platform_b03a import alice, chosen, create, envelopes, foods, put, reading, saved
from tests.test_platform_e04b import use

INTERPRET = "/api/ingredients/interpret"


def read(client, text, **fields):
    return client.post(INTERPRET, json={"text": text, **fields})


def without_ids(value):
    if isinstance(value, dict):
        return {name: without_ids(each) for name, each in value.items() if name != "id" and each is not None}
    return [without_ids(each) for each in value] if isinstance(value, list) else value


def fits(app, method, path, reply, status=200):
    """Check a real reply against what its route says that it replies."""
    route = next(route for route in app.routes if route.path == path and method in route.methods)
    TypeAdapter(route.responses[status]["model"]).validate_python(reply, strict=True, extra="forbid")


# --- Reading one line ---------------------------------------------------------

@pytest.mark.parametrize("line", ["2 eggs", "1 cup milk or cream", "2 eggs or 1 dragon fruit", "1 lb chicken breast, diced"])
def test_match_returns_what_a_save_stores(alice, line):
    shown = saved(read(alice, line, match=True))
    assert shown["automatic"] is True and shown["source_text"] == line
    assert without_ids(shown) == without_ids(reading(create(alice, line)))
    # An ID that no saved line has would be refused on save.
    assert all(each["id"] is None for need in shown["requirements"] for each in [need, *need["choices"]])


def test_match_finds_the_egg(alice):
    [[choice]] = [need["choices"] for need in saved(read(alice, "2 eggs", match=True))["requirements"]]
    assert (choice["food"], choice["food_id"], choice["amount"]["value"]) == ("Egg", "food:egg", "2")


def test_without_a_food_or_match_the_reply_is_the_old_one(alice):
    plain = saved(read(alice, "1 dragon fruit"))
    assert "automatic" not in plain or plain["automatic"] is None
    assert without_ids(saved(read(alice, "1 dragon fruit", match=True))) == without_ids(plain)
    assert "food:egg" not in read(alice, "2 eggs").text
    assert read(alice, "2 eggs").json() == read(alice, "2 eggs", match=False).json()


def test_match_needs_a_person(platform, alice):
    assert read(platform.client(), "2 eggs", match=True).status_code == 401


def test_match_stays_in_the_household(platform, alice):
    bob = platform.register("bob")
    theirs = food(bob, "Dragon fruit")
    saved(bob.post(f"/api/catalog/foods/{theirs['id']}/approve", json={"operation_id": "approve"}))
    assert theirs["id"] not in read(alice, "1 dragon fruit", match=True).text
    assert theirs["id"] in read(bob, "1 dragon fruit", match=True).text


@pytest.mark.parametrize("fields", [{"match": "yes"}, {"match": 1}, {"match": None}, {"text": "a" * 4001}, {"other": True}])
def test_an_invalid_question_is_refused(alice, fields):
    assert read(alice, **{"text": "2 eggs", "match": True, **fields}).status_code == 422


def test_reading_a_line_stores_nothing(platform, alice):
    def everything():
        with platform.app.state.engine.connect() as db:
            tables = db.exec_driver_sql("SELECT name FROM sqlite_master WHERE type='table'").scalars().all()
            return {table: db.exec_driver_sql(f'SELECT * FROM "{table}"').all() for table in tables}
    before = everything()
    saved(read(alice, "2 eggs", match=True))
    assert everything() == before


# --- Whose choice a food is ---------------------------------------------------

def edited(document, **changes):
    """The first line as the editor sends it once a cook changed a field: the app's reading, without its mark."""
    found = deepcopy(document)
    line = found["ingredients"][0]
    line["interpretation"].pop("automatic", None)
    line["interpretation"]["requirements"][0].update(changes)
    return found


def test_a_found_food_is_no_choice_on_a_new_line(platform, alice):
    shown = saved(read(alice, "1 onion", match=True))
    del shown["automatic"]
    shown["requirements"][0]["optional"] = True
    made = create(alice, {"text": "1 onion", "interpretation": shown})
    assert foods(made) == [[["food:onion"]]] and reading(made)["requirements"][0]["optional"] is True
    assert reading(made).get("automatic") is None and envelopes(platform, "food.selected") == []


def test_a_found_food_is_no_choice_after_other_words(platform, alice):
    made = create(alice, chosen("1 cup flour", "Bread flour", "food:bread-flour"))
    assert len(envelopes(platform, "food.selected")) == 1
    shown = saved(read(alice, "1 cup rice", match=True))
    after = edited(made["document"])
    line = after["ingredients"][0]
    line["text"] = line["interpretation"]["source_text"] = "1 cup rice"
    line["interpretation"]["requirements"][0]["choices"][0].update(
        {name: shown["requirements"][0]["choices"][0][name] for name in ("food", "food_id")}, notes="The good one")
    after = saved(put(alice, made, after, "rice"))
    assert foods(after) == [[["food:rice"]]]
    assert len(envelopes(platform, "food.selected")) == 1


def test_another_food_is_a_choice(platform, alice):
    create(alice, chosen("1 onion"))
    [event] = envelopes(platform, "food.selected")
    assert (event["result"], event["choice"]) == ("food:shallot", "deliberate")


def test_a_food_picked_from_the_catalog_is_a_choice(platform, alice):
    """The picker says what it offered, so the cook saw the others."""
    line = chosen("1 onion", "Onion", "food:onion")
    line["interpretation"]["requirements"][0]["choices"][0]["selection_evidence"] = {
        "suggestion": "food:onion", "alternatives": ["food:shallot"]}
    create(alice, line)
    [event] = envelopes(platform, "food.selected")
    assert (event["result"], event["alternatives"]) == ("food:onion", ["food:shallot"])


# --- What the replies look like -----------------------------------------------

def test_real_replies_fit_their_models(platform, alice):
    app = platform.app
    for text, match in (("2 eggs", True), ("1 dragon fruit", True), ("2 eggs", False), ("1 cup milk or cream", True)):
        fits(app, "POST", INTERPRET, saved(read(alice, text, match=match)))
    document = {"title": "Sauce", "outputs": [{"label": "Sauce", "yield": {"amount": "200", "unit": "g"}}],
                "ingredients": [{"text": "2 eggs"}], "steps": [{"text": "Stir."}]}
    made = saved(alice.post("/api/recipes", json={"operation_id": "sauce", "document": document}), 201)
    fits(app, "POST", "/api/recipes", made, 201)
    again = saved(put(alice, made))
    more = saved(put(alice, made, key="more", title="Red sauce"))
    for reply in (again, more):
        fits(app, "PUT", "/api/recipes/{recipe_id}", reply)

    links = [use(made, "100"), {"label": "Rice"}, use(made, "100", "cup"), {**use(made, "100"), "revision_id": "none"}]
    questions = [{name: value for name, value in link.items() if name not in ("label", "amount", "id")} for link in links]
    review = saved(alice.post("/api/components/review", json={"components": questions}))
    assert [link["flags"] for link in review["links"]] == [["changed"], ["unlinked"], ["changed", "incompatible"], ["missing"]]
    fits(app, "POST", "/api/components/review", review)


def test_real_food_replies_fit_their_models(platform, alice):
    search, detail = "/api/catalog/search", "/api/catalog/foods/{identity}"
    for words in ("onion", "garlic", "zzzz", "cream"):
        fits(platform.app, "GET", search, saved(alice.get(search, params={"q": words})))
    mine = food(alice, "Plot garlic")
    path = "/api/catalog/foods/" + mine["id"]
    saved(alice.post(path + "/aliases", json={"operation_id": "alias", "name": "Garden garlic"}), 201)
    saved(alice.post(path + "/relations", json={
        "operation_id": "relation", "target_id": "food:garlic", "kind": "satisfies", "note": "From the garden"}), 201)
    measurement(alice, mine)
    create(alice, chosen("1 clove garlic", mine["name"], mine["id"]))
    stock(alice)
    saved(alice.post("/api/groceries/purchase-defaults", json={
        "operation_id": "size", "food_id": "food:butter", "unit": "g", "size": "250", "version": 0}))
    shown = {food_id: saved(alice.get("/api/catalog/foods/" + food_id))
             for food_id in (mine["id"], "food:garlic", "food:butter", "food:egg")}
    assert all(shown[mine["id"]][name] for name in ("aliases", "relations", "recipes"))
    assert shown[mine["id"]]["knowledge"]["evidence"]
    assert all(shown["food:butter"]["knowledge"][name] for name in ("stock", "history", "purchase_defaults"))
    for reply in shown.values():
        fits(platform.app, "GET", detail, reply)
    assert json.dumps(saved(alice.get(search, params={"q": "garlic"}))).count("target_form")
