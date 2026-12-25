"""E04A1 ownership on restore and the shared acceptance rules, through the real app."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.main import create_app
from tests.platform_fixtures import as_saved, recipe_of, whole
from tests.test_platform_e04a1 import (chain, create, edit, interchange_edit, lifecycle, made,
                                       observations, review, sauce, url, use)
from tests.test_platform_p01 import app, client, register, save
from tests.platform_fixtures import purge_preview


def stored(app):
    """Everything a refused or read-only request must leave alone."""
    with app.state.engine.connect() as connection:
        return {table: [tuple(row) for row in connection.execute(text("SELECT * FROM " + table + " ORDER BY rowid"))]
                for table in ("recipes", "revisions", "observations", "operations")}


def give(app, table, identity, owner):
    """Move one record to another household, as no route can."""
    with app.state.engine.begin() as connection:
        household = connection.execute(text("SELECT household_id FROM recipes WHERE id = :id"),
                                       {"id": owner}).scalar_one()
        connection.execute(text("UPDATE " + table + " SET household_id = :household WHERE id = :id"),
                           {"household": household, "id": identity})


def food(client, auth, name):
    response = client.post("/api/catalog/foods", headers=auth,
                           json={"operation_id": "food-" + name, "name": name, "form": ""})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def export(client, auth, recipe):
    return json.loads(client.get(url(recipe) + "/export?format=json", headers=auth).json()["content"])


def exchange(client, auth, recipe, key):
    response = client.post(url(recipe) + "/prompt-exchanges", headers=auth, json={"operation_id": key})
    assert response.status_code == 201, response.text
    return response.json()


def answer(client, auth, started, payload):
    return client.post("/api/prompt-exchanges/" + started["id"] + "/validate", headers=auth,
                       json={"format": "json", "response": json.dumps(payload)})


def linked_then_unlinked(client, auth, child):
    """A parent whose head no longer links the child, with the linked revision still in history."""
    parent = create(client, auth, "parent", made("Lasagna", use(child)))
    document = deepcopy(parent["document"])
    del document["components"]
    return parent, recipe_of(edit(client, auth, parent, "unlink", document).json())


def test_restoring_a_link_to_another_households_recipe_is_refused(client, app):
    auth, bob = register(client), register(client, "bob")
    child = create(client, auth, "child", made("Sauce"))
    parent, head = linked_then_unlinked(client, auth, child)
    give(app, "recipes", child["id"], create(client, bob, "bob", made("Stew"))["id"])
    before = stored(app)

    refused = lifecycle(client, auth, head, "restore", "restore", revision_id=parent["revision_id"])
    assert refused.status_code == 404 and refused.json()["detail"]["message"] == "Linked recipe not found"
    assert as_saved(client.get(url(parent), headers=auth).json()) == head
    assert stored(app) == before


def test_restoring_an_output_food_of_another_household_is_refused(client, app):
    auth, bob = register(client), register(client, "bob")
    paste = food(client, auth, "Paste")
    first = create(client, auth, "sauce", sauce(food_id=paste))
    document = deepcopy(first["document"])
    del document["outputs"][0]["food_id"]
    head = edit(client, auth, first, "drop", document).json()
    give(app, "foods", paste, create(client, bob, "bob", made("Stew"))["id"])
    before = stored(app)

    refused = lifecycle(client, auth, head, "restore", "restore", revision_id=first["revision_id"])
    assert refused.status_code == 404
    assert stored(app) == before


def test_signed_out_link_requests_are_refused(client, app):
    auth = register(client)
    stock, tomato, lasagna = chain(client, auth)
    before = stored(app)
    body = {"operation_id": "out", "base_revision": lasagna["revision_id"], "document": lasagna["document"]}
    for response in (
        client.post("/api/components/review", json={"components": lasagna["document"]["components"]}),
        client.post("/api/recipes", json={**body, "base_revision": None}),
        client.put(url(lasagna), json=body),
        client.post(url(lasagna) + "/restore", json={"operation_id": "out", "base_revision": lasagna["revision_id"],
                                                    "revision_id": lasagna["revision_id"]}),
        client.get(url(tomato) + "/dependencies"),
        client.post(url(tomato) + "/purge", json={"operation_id": "out", "base_revision": tomato["revision_id"],
                                                 "preview_digest": "x"}),
    ):
        assert response.status_code == 401, response.text
    assert stored(app) == before


def test_another_households_references_are_404_and_show_nothing(client, app):
    auth, bob = register(client), register(client, "bob")
    theirs = create(client, bob, "theirs", {**made("Secret stew"), "ingredients": [{"text": "Secret spice"}]})
    their_food = food(client, bob, "Bobpaste")
    mine = create(client, auth, "mine", made("Sauce"))
    before = stored(app)

    for key, document in (("recipe", made("Lasagna", use(theirs))),
                          ("revision", made("Lasagna", use(mine, revision_id=theirs["revision_id"]))),
                          ("food", sauce(food_id=their_food))):
        assert save(client, auth, key, document).status_code == 404, key
    assert stored(app) == before

    payload = export(client, auth, mine)
    for number, bad in enumerate(({"components": [use(theirs)]},
            {"components": [use(mine, revision_id=theirs["revision_id"])]},
            {"outputs": [{**payload["outputs"][0], "food_id": their_food}]})):
        body = {"format": "json", "mode": "edit", "recipe_id": mine["id"],
                "content": json.dumps({**payload, **bad})}
        preview = client.post("/api/interchange/preview", headers=auth, json=body)
        assert not preview.json()["valid"] and "not found" in preview.json()["errors"][0]["message"]
        checked = answer(client, auth, exchange(client, auth, mine, f"x-{number}"), {**payload, **bad}).json()
        assert not checked["valid"] and "not found" in checked["errors"][0]["message"]

    response = client.post("/api/components/review", headers=auth, json={"components": [use(theirs)]})
    assert response.json() == {"links": [{"id": "temp:use", "flags": ["missing"], "reviewed": None, "current": None}]}
    assert "Secret" not in response.text


def test_invalid_links_are_refused_before_anything_is_written(client, app):
    auth = register(client)
    stock, tomato, lasagna = chain(client, auth)
    before = stored(app)
    link = use(tomato)
    partial = {key: value for key, value in link.items() if key != "output_id"}
    for key, recipe, change in (
        ("zero", stock, {"outputs": [{"id": "temp:o", "label": "O", "yield": {"amount": "0", "unit": "g"}}]}),
        ("negative", stock, {"outputs": [{"id": "temp:o", "label": "O", "yield": {"amount": "-2", "unit": "g"}}]}),
        ("half", stock, {"outputs": [{"id": "temp:o", "label": "O", "yield": {"unit": "g"}}]}),
        ("blank", lasagna, {"components": [{**link, "unit": " "}]}),
        ("duplicate-output", stock, {"outputs": [{"id": "temp:o", "label": "A"}, {"id": "temp:o", "label": "B"}]}),
        ("duplicate-use", lasagna, {"components": [link, link]}),
        ("unknown-output", stock, {"outputs": [{"id": "nope", "label": "A"}]}),
        ("unknown-use", lasagna, {"components": [{**link, "id": "nope"}]}),
        ("partial", lasagna, {"components": [partial]}),
        ("self", stock, {"components": [use(stock)]}),
        ("cycle", stock, {"components": [use(lasagna)]}),
    ):
        response = edit(client, auth, recipe, key, {**recipe["document"], **change})
        assert response.status_code == 422, (key, response.text)
    assert stored(app) == before


def test_a_stale_base_is_refused(client, app):
    auth = register(client)
    stock, tomato, lasagna = chain(client, auth)
    document = deepcopy(lasagna["document"])
    document["components"][0]["amount"] = "150"
    edit(client, auth, lasagna, "first", document)
    before = stored(app)
    document["components"][0]["amount"] = "175"
    assert edit(client, auth, lasagna, "second", document).status_code == 409
    assert stored(app) == before


def test_a_link_save_replays_after_the_head_moves_and_refuses_changed_input(client, app):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    other = create(client, auth, "other", made("Gravy"))
    parent = create(client, auth, "parent", {**made("Lasagna"), "engineering": {"complete": False, "totals": []}})
    document = {**parent["document"], "components": [use(child)]}
    linked = edit(client, auth, parent, "link", document)
    assert linked.status_code == 200, linked.text
    later = deepcopy(linked.json()["document"])
    later["components"][0]["amount"] = "150"
    edit(client, auth, linked.json(), "later", later)
    before = stored(app)

    assert edit(client, auth, parent, "link", document).json() == linked.json()
    for key, change in (("amount", {"amount": "101"}), ("unit", {"unit": "kg"}), ("action_id", {"action_id": "a"}),
                        ("link", {"recipe_id": other["id"], "revision_id": other["revision_id"],
                                  "output_id": other["document"]["outputs"][0]["id"]})):
        changed = {**document, "components": [{**document["components"][0], **change}]}
        assert edit(client, auth, parent, "link", changed).status_code == 409, key
    reyield = {**document, "outputs": [{**document["outputs"][0], "yield": {"amount": "401", "unit": "g"}}]}
    assert edit(client, auth, parent, "link", reyield).status_code == 409
    assert stored(app) == before


def test_two_devices_sending_one_link_save_commit_one_set_of_effects(client, app):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent = create(client, auth, "parent", made("Lasagna"))
    document = {**parent["document"], "components": [use(child)],
                "outputs": [{**parent["document"]["outputs"][0], "food_id": "food:garlic"}]}

    def send(_):
        with TestClient(app) as device:
            response = edit(device, auth, parent, "same", document)
            return response.status_code, response.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(send, range(2))
    assert first == second and first[0] == 200, (first, second)
    assert first[1]["number"] == 2
    assert observations(app, "same") == ["recipe.output_food_selected", "recipe.saved"]
    with app.state.engine.connect() as connection:
        key, envelope = connection.execute(text("""SELECT event_key, envelope FROM observations
            WHERE operation_id = 'same' AND event_key LIKE 'output.%'""")).one()
    assert key == "output.food_selected:" + first[1]["document"]["outputs"][0]["id"]
    assert json.loads(envelope)["result"] == "food:garlic"


def test_refused_restores_and_purges_leave_no_trace(client, app):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent, head = linked_then_unlinked(client, auth, child)
    looped = edit(client, auth, child, "loop", {**child["document"], "components": [use(parent)]}).json()
    before = stored(app)
    refused = lifecycle(client, auth, head, "restore", "cycle", revision_id=parent["revision_id"])
    assert refused.status_code == 422
    assert stored(app) == before

    lone = create(client, auth, "lone", made("Pesto"))
    archived = lifecycle(client, auth, lone, "archive", "archive").json()
    preview = purge_preview(client, url(lone), headers=auth)
    create(client, auth, "late", made("Pasta", use(lone)))
    before = stored(app)
    purge = lifecycle(client, auth, archived, "purge", "purge", preview_digest=preview["preview_digest"])
    assert purge.status_code == 409
    assert stored(app) == before
    assert looped["number"] == 2


def test_reviews_and_previews_change_nothing_and_name_what_they_compared(client, app):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent = create(client, auth, "parent", made("Lasagna", use(child)))
    changed = edit(client, auth, child, "change", {**child["document"], "title": "Red sauce"}).json()
    started = exchange(client, auth, parent, "exchange")
    payload = export(client, auth, parent)
    before = stored(app)

    [state] = review(client, auth, parent["document"]["components"][0])
    assert [(s["revision_id"], s["number"]) for s in (state["reviewed"], state["current"])] == \
        [(child["revision_id"], 1), (changed["revision_id"], 2)]
    client.get(url(child) + "/dependencies", headers=auth)
    client.get(url(parent) + "/history", headers=auth)
    client.get(url(parent) + "/compare", headers=auth,
               params={"before": parent["revision_id"], "after": parent["revision_id"]})
    client.get("/api/recipes", headers=auth)
    client.get("/api/catalog/search?q=garlic", headers=auth)
    for mode in ("import", "edit"):
        response = client.post("/api/interchange/preview", headers=auth, json={
            "format": "json", "content": json.dumps(payload), "mode": mode, "recipe_id": parent["id"]})
        assert response.json()["valid"], response.text
    checked = answer(client, auth, started, {**payload, "title": "Baked lasagna"}).json()
    assert checked["valid"] and checked["current_revision"] == parent["revision_id"], checked
    assert stored(app) == before
    assert as_saved(client.get(url(parent), headers=auth).json()) == parent


def test_export_and_prompt_leave_out_household_links_and_the_child_recipe(client):
    auth = register(client)
    paste = food(client, auth, "Paste")
    child = create(client, auth, "child", {**made("Sauce"), "ingredients": [{"text": "7 sun-dried tomatoes"}],
                                           "steps": [{"text": "Reduce very slowly."}]})
    parent = create(client, auth, "parent", made("Lasagna", use(child), food_id=paste))
    [link] = parent["document"]["components"]
    preview = client.post(url(parent) + "/prompt-exchanges/preview", headers=auth, json={})
    assert preview.status_code == 200, preview.text
    for content in (json.dumps(export(client, auth, parent)), preview.text,
                    json.dumps(exchange(client, auth, parent, "exchange"))):
        for private in (paste, link["recipe_id"], link["revision_id"], link["output_id"],
                        "sun-dried", "Reduce very slowly"):
            assert private not in content, private


def test_approving_a_prompt_response_keeps_manual_links_and_foods(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent = create(client, auth, "parent", {**made("Lasagna", use(child, action_id="a"), food_id="food:garlic"),
                                             "engineering": {"complete": False, "totals": []}})
    started = exchange(client, auth, parent, "exchange")
    assert answer(client, auth, started, {**export(client, auth, parent), "title": "Baked lasagna"}).json()["valid"]
    approved = client.post("/api/prompt-exchanges/" + started["id"] + "/approve", headers=auth,
                           json={"operation_id": "approve"})
    assert approved.status_code == 200, approved.text
    document = approved.json()["recipe"]["document"]
    assert document["title"] == "Baked lasagna"
    for field in ("components", "outputs"):
        assert document[field] == parent["document"][field]


def test_the_reviewed_revision_stays_readable_after_the_child_moves_on(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent = create(client, auth, "parent", made("Lasagna", use(child)))
    [link] = parent["document"]["components"]
    changed = edit(client, auth, child, "change", {**child["document"], "title": "Red sauce"}).json()
    archived = lifecycle(client, auth, changed, "archive", "archive").json()

    def reviewed():
        [state] = review(client, auth, link)
        history = client.get(url(child) + "/history", headers=auth).json()
        assert child["revision_id"] in json.dumps(history)
        return state["reviewed"]["revision_id"], state["reviewed"]["title"]

    assert reviewed() == (child["revision_id"], "Sauce")
    lifecycle(client, auth, archived, "unarchive", "unarchive")
    restored = lifecycle(client, auth, changed, "restore", "restore", revision_id=child["revision_id"])
    assert restored.status_code == 200, restored.text
    assert reviewed() == (child["revision_id"], "Sauce")


def test_archive_and_purge_add_no_demand_or_stock(client):
    auth = register(client)
    child = create(client, auth, "child", {**made("Sauce"), "ingredients": [{"text": "200 g tomatoes"}]})
    parent = create(client, auth, "parent", made("Lasagna", use(child)))
    assert save(client, auth, "unknown-food", sauce(food_id="food:nowhere")).status_code == 404
    def demand():
        with client.app.state.engine.connect() as connection:
            return {table: connection.execute(text("SELECT count(*) FROM " + table)).scalar_one()
                    for table in ("grocery_lists", "stock_balances", "stock_changes")}

    assert demand() == {"grocery_lists": 0, "stock_balances": 0, "stock_changes": 0}
    for number, recipe in enumerate((parent, child)):
        archived = lifecycle(client, auth, recipe, "archive", f"a{number}").json()
        confirmation = purge_preview(client, url(recipe), headers=auth)["preview_digest"]
        assert lifecycle(client, auth, archived, "purge", f"p{number}",
                         preview_digest=confirmation).status_code == 200
    stock = client.get("/api/stock", headers=auth)
    assert stock.status_code == 200 and stock.json() == {"foods": []}, stock.text
    assert demand() == {"grocery_lists": 0, "stock_balances": 0, "stock_changes": 0}


def test_interchange_edit_refusals_match_the_save(client, app):
    """An approved in-place edit goes through the same checks as the editor."""
    auth = register(client)
    stock, tomato, lasagna = chain(client, auth)
    before = stored(app)
    payload = {**export(client, auth, stock), "components": [use(lasagna)]}
    assert interchange_edit(client, auth, stock, "cycle", payload).status_code == 422
    assert stored(app) == before


def test_saved_documents_name_every_field_and_reopen_as_they_were(client, app):
    auth = register(client)
    pancakes = create(client, auth, "pancakes", {"title": "Pancakes", "steps": [{"text": "Fry."}]})
    edit(client, auth, pancakes, "thinner", {**pancakes["document"], "title": "Pancakes, thinner"})
    create(client, auth, "toast", {"title": "Toast"})

    def revisions():
        with app.state.engine.connect() as connection:
            return connection.execute(text("SELECT id, document FROM revisions ORDER BY rowid")).fetchall()

    before = revisions()
    every_field = set(whole({"title": ""}))
    assert len(before) == 3 and all(set(json.loads(row.document)) == every_field for row in before)
    reopened = create_app(Path(app.state.engine.url.database), "fixture-code")
    with TestClient(reopened) as other:
        recipes = [other.get(url(summary), headers=auth).json()
                   for summary in other.get("/api/recipes", headers=auth).json()["recipes"]]
        assert sorted(r["document"]["title"] for r in recipes) == ["Pancakes, thinner", "Toast"]
        for number, recipe in enumerate(recipes):
            assert set(recipe["document"]) == every_field
            unchanged = edit(other, auth, recipe, f"noop-{number}", recipe["document"])
            assert unchanged.json()["revision_id"] == recipe["revision_id"], unchanged.text
    reopened.state.engine.dispose()
    assert revisions() == before


def test_a_fork_or_restore_records_no_ingredient_food_choice(client, app):
    auth = register(client)
    # Not the food that the app finds for these words, which nobody chose (U07-S33).
    line = {"text": "1 onion", "interpretation": {"requirements": [
        {"choices": [{"food": "Shallot", "food_id": "food:shallot"}]}]}}
    first = create(client, auth, "first", {"title": "Sauce", "ingredients": [line]})
    bare = {"title": "Sauce", "ingredients": [{"id": first["document"]["ingredients"][0]["id"], "text": "Salt"}]}
    second = edit(client, auth, first, "bare", bare).json()

    def selections():
        return [row for row in stored(app)["observations"] if "food.selected" in str(row)]

    before = selections()
    assert before
    assert lifecycle(client, auth, second, "variants", "fork", revision_id=first["revision_id"]).status_code == 201
    restored = lifecycle(client, auth, second, "restore", "restore", revision_id=first["revision_id"])
    assert restored.status_code == 200, restored.text
    assert selections() == before
