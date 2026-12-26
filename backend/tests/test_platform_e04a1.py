"""E04A1 links a saved child output without copying or breaking either recipe."""

from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
import json

from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.main import create_app
from tests import platform_fixtures as fixtures
from tests.test_platform_p01 import app, client, register, save
from tests.platform_fixtures import as_saved, purge_preview


def url(recipe):
    return "/api/recipes/" + recipe["id"]


def create(client, auth, key, document):
    response = save(client, auth, key, document)
    assert response.status_code == 201, response.text
    return fixtures.recipe_of(response.json())


def edit(client, auth, recipe, key, document):
    return save(client, auth, key, fixtures.whole(document), recipe["id"], recipe["revision_id"])


def sauce(**output):
    entry = {"id": "temp:out", "label": "Sauce", "yield": {"amount": "400", "unit": "g"}, **output}
    return {"title": "Sauce", "ingredients": [{"text": "200 g tomatoes"}],
            "steps": [{"text": "Simmer tomatoes."}], "outputs": [entry]}


def test_outputs_keep_stable_ids_and_reopen(client):
    auth = register(client)
    linked = create(client, auth, "linked", sauce(food_id="food:garlic"))
    plain = create(client, auth, "plain", sauce())
    output = linked["document"]["outputs"][0]
    assert output["id"] != "temp:out"
    assert output["yield"] == {"amount": "400", "unit": "g"}
    assert output["food_id"] == "food:garlic"
    assert "food_id" not in plain["document"]["outputs"][0]
    assert as_saved(client.get(url(linked), headers=auth).json()) == linked

    unchanged = edit(client, auth, linked, "noop", linked["document"]).json()
    assert unchanged["revision_id"] == linked["revision_id"]

    document = linked["document"]
    document["outputs"][0]["yield"] = {"amount": "500", "unit": "g"}
    changed = edit(client, auth, linked, "yield", document).json()
    assert changed["number"] == 2
    assert changed["document"]["outputs"][0]["id"] == output["id"]

    del changed["document"]["outputs"][0]["yield"]
    unknown = edit(client, auth, changed, "unknown", changed["document"]).json()
    assert "yield" not in unknown["document"]["outputs"][0]
    assert as_saved(client.get(url(linked), headers=auth).json()) == fixtures.recipe_of(unknown)


def test_invalid_yield_and_foreign_identities_change_nothing(client):
    alice, bob = register(client), register(client, "bob")
    foreign_food = client.post("/api/catalog/foods", headers=bob, json={
        "operation_id": "food", "name": "Bob paste", "form": ""}).json()["id"]
    recipe = create(client, alice, "sauce", sauce())
    for key, bad in (("zero", {"yield": {"amount": "0", "unit": "g"}}),
                     ("negative", {"yield": {"amount": "-1", "unit": "g"}}),
                     ("half", {"yield": {"amount": "400"}}),
                     ("blank", {"yield": {"amount": "400", "unit": " "}})):
        assert save(client, alice, key, sauce(**bad)).status_code == 422, key
    assert save(client, alice, "food", sauce(food_id=foreign_food)).status_code == 404

    document = deepcopy(recipe["document"])
    document["outputs"][0]["id"] = "someone-elses-output"
    assert edit(client, alice, recipe, "foreign-output", document).status_code == 422
    document["outputs"] = [{"id": "temp:a", "label": "One"}, {"id": "temp:a", "label": "Two"}]
    assert edit(client, alice, recipe, "duplicate", document).status_code == 422
    assert as_saved(client.get(url(recipe), headers=alice).json()) == recipe
    assert [r["id"] for r in client.get("/api/recipes", headers=alice).json()["recipes"]] == [recipe["id"]]


def use(child, identity="temp:use", **fields):
    """A parent's request for part of the child's first output, as reviewed now."""
    output = child["document"]["outputs"][0]
    return {"id": identity, "label": child["document"]["title"], "recipe_id": child["id"],
            "revision_id": child["revision_id"], "output_id": output["id"],
            "amount": "100", "unit": "g", **fields}


def made(title, *components, **output):
    entry = {"label": title, "yield": {"amount": "400", "unit": "g"}, **output}
    return {"title": title, "steps": [{"text": "Make " + title + "."}], "outputs": [entry],
            "components": list(components)}


def chain(client, auth):
    """Lasagna takes sauce twice and sauce takes stock."""
    stock = create(client, auth, "stock", made("Stock"))
    tomato = create(client, auth, "tomato", made("Sauce", use(stock)))
    lasagna = create(client, auth, "lasagna", made(
        "Lasagna", use(tomato, "temp:bottom"), use(tomato, "temp:top", amount="1/2", unit="kg")))
    return stock, tomato, lasagna


def test_nested_links_reject_cycles_and_name_the_path(client):
    auth = register(client)
    stock, tomato, lasagna = chain(client, auth)
    bottom, top = lasagna["document"]["components"]
    assert bottom["id"] != top["id"] and not bottom["id"].startswith("temp:")
    assert (top["recipe_id"], top["amount"], top["unit"]) == (tomato["id"], "1/2", "kg")

    looped = deepcopy(stock["document"])
    looped["components"] = [use(lasagna)]
    rejected = edit(client, auth, stock, "loop", looped)
    assert rejected.status_code == 422, rejected.text
    detail = rejected.json()["detail"]
    assert detail["message"] == "Recipe links form a cycle: Stock → Lasagna → Sauce → Stock"
    assert [node["id"] for node in detail["path"]] == [stock["id"], lasagna["id"], tomato["id"], stock["id"]]

    looped["components"] = [use(stock)]
    assert edit(client, auth, stock, "self", looped).status_code == 422
    assert as_saved(client.get(url(stock), headers=auth).json()) == stock

    # A second path to the same child is not a cycle.
    both = create(client, auth, "both", made("Pie", use(tomato, "temp:a"), use(stock, "temp:b")))
    assert len(both["document"]["components"]) == 2


def test_foreign_and_mismatched_links_are_rejected(client):
    alice, bob = register(client), register(client, "bob")
    mine = create(client, alice, "mine", made("Sauce"))
    other = create(client, alice, "other", made("Stock"))
    theirs = create(client, bob, "theirs", made("Bob sauce"))
    for key, expected, link in (
            ("foreign", 404, use(theirs)),
            ("revision", 404, use(mine, revision_id=theirs["revision_id"])),
            ("sibling-revision", 404, use(mine, revision_id=other["revision_id"])),
            ("output", 422, use(mine, output_id=other["document"]["outputs"][0]["id"])),
            ("zero", 422, use(mine, amount="0")),
            ("partial", 422, {**use(mine), "output_id": None}),
            ("duplicate", 422, use(mine, identity="someone-elses-use"))):
        response = save(client, alice, key, made("Parent", link))
        assert response.status_code == expected, (key, response.text)
    assert len(client.get("/api/recipes", headers=alice).json()["recipes"]) == 2
    # Editing an existing parent is refused the same way and writes no revision.
    document = {**mine["document"], "components": [use(theirs)]}
    assert edit(client, alice, mine, "foreign-edit", document).status_code == 404
    assert as_saved(client.get(url(mine), headers=alice).json()) == mine


def lifecycle(client, auth, recipe, name, key, **fields):
    return client.post(url(recipe) + "/" + name, headers=auth,
                       json={"operation_id": key, "base_revision": recipe["revision_id"], **fields})


def test_reciprocal_links_raced_from_two_devices_save_once(client, app):
    auth = register(client)
    first = create(client, auth, "first", made("First"))
    second = create(client, auth, "second", made("Second"))

    def link(pair, attempt):
        parent, child = pair
        document = {**parent["document"], "components": [use(child)]}
        with TestClient(app) as device:
            return edit(device, auth, parent, f"link-{attempt}-{parent['id']}", document).status_code

    for attempt in range(5):
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(link, [(first, second), (second, first)], [attempt] * 2)) == [200, 422]
        for name, recipe in (("first", first), ("second", second)):
            current = client.get(url(recipe), headers=auth).json()
            if current["document"].pop("components", None):
                recipe.update(edit(client, auth, current, f"unlink-{name}-{attempt}", current["document"]).json())


def test_restoring_an_old_link_rechecks_the_current_graph(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent = create(client, auth, "parent", made("Lasagna", use(child)))
    linked = parent["revision_id"]
    unlinked_document = deepcopy(parent["document"])
    del unlinked_document["components"]
    unlinked = edit(client, auth, parent, "unlink", unlinked_document).json()

    reversed_document = {**child["document"], "components": [use(parent)]}
    reverse = edit(client, auth, child, "reverse", reversed_document)
    assert reverse.status_code == 200, reverse.text
    blocked = lifecycle(client, auth, unlinked, "restore", "blocked", revision_id=linked)
    assert blocked.status_code == 422 and "cycle" in blocked.text

    assert edit(client, auth, reverse.json(), "drop", child["document"]).status_code == 200
    restored = lifecycle(client, auth, unlinked, "restore", "restored", revision_id=linked)
    assert restored.status_code == 200, restored.text
    for field in ("components", "outputs"):
        assert restored.json()["document"][field] == parent["document"][field]
    assert as_saved(client.get(url(parent), headers=auth).json()) == restored.json()


def test_archive_and_purge_protect_a_child_with_two_parents(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parents = [create(client, auth, name, {**made(name, use(child)),
               "ingredients": [{"id": "temp:flour", "text": "100 g flour"}],
               "engineering": {"complete": False,
                               "totals": [{"ingredient_id": "temp:flour", "quantity": "100", "unit": "g"}]}})
               for name in ("Lasagna", "Pasta")]
    # Lasagna drops its link but keeps the revision that holds it.
    lighter = deepcopy(parents[0]["document"])
    del lighter["components"]
    parents[0] = edit(client, auth, parents[0], "lighter", lighter).json()

    archived = lifecycle(client, auth, child, "archive", "archive").json()
    preview = purge_preview(client, url(child), headers=auth)
    assert preview["dependent_recipes"] == sorted([
        {"id": parents[0]["id"], "title": "Lasagna", "current": False},
        {"id": parents[1]["id"], "title": "Pasta", "current": True}], key=lambda item: item["id"])
    blocked = lifecycle(client, auth, archived, "purge", "blocked", preview_digest=preview["preview_digest"])
    assert blocked.status_code == 409 and "link" in blocked.json()["detail"]["message"]

    restored = lifecycle(client, auth, archived, "unarchive", "unarchive").json()
    assert client.get(url(parents[1]), headers=auth).json()["document"] == parents[1]["document"]
    archived = lifecycle(client, auth, restored, "archive", "again").json()

    for number, parent in enumerate(parents):
        gone = lifecycle(client, auth, parent, "archive", f"a{number}").json()
        confirmation = purge_preview(client, url(parent), headers=auth)["preview_digest"]
        assert lifecycle(client, auth, gone, "purge", f"p{number}", preview_digest=confirmation).status_code == 200
        if number == 0:
            held = purge_preview(client, url(child), headers=auth)
            assert [item["id"] for item in held["dependent_recipes"]] == [parents[1]["id"]]
            assert lifecycle(client, auth, archived, "purge", "one-left",
                             preview_digest=held["preview_digest"]).status_code == 409
    preview = purge_preview(client, url(child), headers=auth)
    assert "dependent_recipes" not in preview
    assert lifecycle(client, auth, archived, "purge", "removed",
                     preview_digest=preview["preview_digest"]).json() == {"removed": child["id"]}


def test_a_link_added_after_the_preview_stops_the_purge(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    archived = lifecycle(client, auth, child, "archive", "archive").json()
    preview = purge_preview(client, url(child), headers=auth)
    create(client, auth, "parent", made("Lasagna", use(child)))
    assert lifecycle(client, auth, archived, "purge", "purge",
                     preview_digest=preview["preview_digest"]).status_code == 409
    assert client.get(url(child), headers=auth).status_code == 200


def test_links_survive_a_staged_backup_restore(client, app, tmp_path):
    auth = register(client)
    stock, tomato, lasagna = chain(client, auth)
    fed = deepcopy(tomato["document"])
    fed["outputs"][0]["food_id"] = "food:garlic"
    tomato = fixtures.recipe_of(edit(client, auth, tomato, "food", fed).json())
    links = [*tomato["document"]["components"], *lasagna["document"]["components"]]
    flags = review(client, auth, *links)
    assert [state["flags"] for state in flags] == [[], ["changed"], ["changed"]]

    database = app.state.engine.url.database
    backup = create_platform_backup(database, tmp_path / "backups")
    stage_restore(backup["manifest_path"], tmp_path / "staged.sqlite")
    reopened = create_app(tmp_path / "staged.sqlite", "fixture-code")
    with TestClient(reopened) as other:
        token = other.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        for recipe in (stock, tomato, lasagna):
            assert as_saved(other.get(url(recipe), headers=headers).json()) == recipe
        assert review(other, headers, *links) == flags
    reopened.state.engine.dispose()


def review(client, auth, *components):
    response = client.post("/api/components/review", headers=auth, json={"components": list(components)})
    assert response.status_code == 200, response.text
    return response.json()["links"]


def test_review_shows_both_revisions_without_editing_the_parent(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent = create(client, auth, "parent", made("Lasagna", use(child)))
    link = parent["document"]["components"][0]
    [fresh] = review(client, auth, link)
    assert fresh["id"] == link["id"] and fresh["flags"] == []
    assert fresh["reviewed"] == fresh["current"]

    document = deepcopy(child["document"])
    document["steps"][0]["text"] = "Simmer for an hour."
    document["outputs"][0]["yield"] = {"amount": "800", "unit": "g"}
    changed = edit(client, auth, child, "change", document).json()

    [state] = review(client, auth, client.get(url(parent), headers=auth).json()["document"]["components"][0])
    assert state["flags"] == ["changed"]
    assert state["reviewed"] == {"revision_id": child["revision_id"], "number": 1, "title": "Sauce",
        "output": child["document"]["outputs"][0], "ingredients": [], "steps": ["Make Sauce."]}
    assert state["current"] == {"revision_id": changed["revision_id"], "number": 2, "title": "Sauce",
        "output": changed["document"]["outputs"][0], "ingredients": [], "steps": ["Simmer for an hour."]}
    assert as_saved(client.get(url(parent), headers=auth).json()) == parent


def test_review_flags_what_needs_repair_before_reuse(client):
    alice, bob = register(client), register(client, "bob")
    child = create(client, alice, "child", made("Sauce"))
    link = use(child)
    assert review(client, alice, {**link, "unit": "ml"})[0]["flags"] == ["incompatible"]
    assert review(client, alice, {**link, "unit": "kg"})[0]["flags"] == []
    assert review(client, alice, {**link, "unit": "loaf"})[0]["flags"] == ["incompatible"]
    unlinked = {"id": "temp:u", "label": "Sauce", "amount": "1", "unit": "cup"}
    assert review(client, alice, unlinked) == [
        {"id": "temp:u", "flags": ["unlinked"], "reviewed": None, "current": None}]
    # Another household's recipe reads the same as one that never existed.
    assert review(client, bob, link) == [{"id": "temp:use", "flags": ["missing"], "reviewed": None, "current": None}]

    batch = create(client, alice, "batch", {"title": "Dough", "outputs": [
        {"id": "temp:o", "label": "Balls", "yield": {"amount": "6", "unit": "Balls"}}]})
    assert review(client, alice, use(batch, unit="balls"))[0]["flags"] == []

    unknown = deepcopy(child["document"])
    del unknown["outputs"][0]["yield"]
    child = edit(client, alice, child, "unknown", unknown).json()
    assert review(client, alice, link)[0]["flags"] == ["changed", "unknown_yield"]

    removed = deepcopy(child["document"])
    del removed["outputs"]
    child = edit(client, alice, child, "removed", removed).json()
    lifecycle(client, alice, child, "archive", "archive")
    [state] = review(client, alice, link)
    assert state["flags"] == ["changed", "archived", "missing_output"]
    assert state["current"]["output"] is None and state["reviewed"]["output"]["yield"]["amount"] == "400"
    assert client.post("/api/components/review", json={"components": [link]}).status_code == 401


def kitchen(client, auth):
    """A parent whose complete graph consumes the linked sauce in one action."""
    child = create(client, auth, "child", made("Sauce", food_id="food:garlic"))
    parent = create(client, auth, "parent", {
        "title": "Lasagna", "ingredients": [{"id": "temp:pasta", "text": "250 g pasta"}],
        "steps": [{"id": "temp:layer", "text": "Layer pasta with sauce."}],
        "components": [use(child, action_id="layer")],
        "outputs": [{"id": "temp:dish", "label": "Dish"}],
        "engineering": {"complete": True, "totals": [], "actions": [
            {"id": "layer", "step_id": "temp:layer", "label": "Layer",
             "inputs": [{"source": "ingredient", "source_id": "temp:pasta"}]}]}})
    return child, parent


def test_consuming_action_must_exist_once_the_graph_is_complete(client):
    auth = register(client)
    child, parent = kitchen(client, auth)
    document = deepcopy(parent["document"])
    document["components"][0]["action_id"] = "gone"
    assert edit(client, auth, parent, "bad", document).status_code == 422
    document["engineering"]["complete"] = False
    assert edit(client, auth, parent, "draft", document).status_code == 200


def observations(app, operation):
    with app.state.engine.connect() as connection:
        return sorted(json.loads(row)["action"] for row in connection.execute(text(
            "SELECT envelope FROM observations WHERE operation_id = :operation"),
            {"operation": operation}).scalars())


def test_link_and_output_choices_are_observed_once(client, app):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    parent = create(client, auth, "parent", made("Lasagna"))
    document = deepcopy(parent["document"])
    document["components"] = [use(child)]
    document["outputs"][0]["food_id"] = "food:garlic"
    saved = edit(client, auth, parent, "link", document)
    assert saved.status_code == 200, saved.text
    assert edit(client, auth, parent, "link", document).json() == saved.json()
    assert observations(app, "link") == ["recipe.output_food_selected", "recipe.saved"]

    document = deepcopy(saved.json()["document"])
    document["components"][0]["amount"] = "150"
    assert edit(client, auth, saved.json(), "amount", document).status_code == 200
    assert observations(app, "amount") == ["recipe.saved"]
    assert save(client, auth, "refused", made("Bad", use(child, output_id="nope"))).status_code == 422
    assert observations(app, "refused") == []


def test_link_edits_are_revisions_and_retries_replay(client, app):
    auth = register(client)
    child, parent = kitchen(client, auth)
    document = deepcopy(parent["document"])
    document["components"][0]["amount"] = "150"
    second = edit(client, auth, parent, "amount", document).json()
    assert second["number"] == 2
    assert second["document"]["components"][0]["id"] == parent["document"]["components"][0]["id"]
    assert edit(client, auth, parent, "amount", document).json() == second
    assert edit(client, auth, parent, "stale", document).status_code == 409
    changes = client.get(url(parent) + "/compare", headers=auth, params={
        "before": parent["revision_id"], "after": second["revision_id"]}).json()["changes"]
    assert [(c["field"], c["kind"], c["after"]["amount"]) for c in changes] == [("components", "replaced", "150")]
    removed = deepcopy(second["document"])
    del removed["components"], removed["outputs"]
    third = edit(client, auth, second, "removed", removed).json()
    changes = client.get(url(parent) + "/compare", headers=auth, params={
        "before": second["revision_id"], "after": third["revision_id"]}).json()["changes"]
    assert sorted((c["field"], c["kind"]) for c in changes) == [("components", "removed"), ("outputs", "removed")]


def test_a_save_made_before_links_existed_still_replays(client, app):
    """The stored fingerprint of a plain save must not depend on fields it never had."""
    auth = register(client)
    first = save(client, auth, "plain", {"title": "Toast"}).json()
    with app.state.engine.connect() as connection:
        stored = connection.execute(text("SELECT payload_hash FROM operations")).scalar_one()
    assert stored == fixtures.request_hash("recipe.save", {"base_revision": None, "document": {"title": "Toast"}},
                                           recipe_id=None)
    assert save(client, auth, "plain", {"title": "Toast"}).json() == first


def test_fork_keeps_links_under_new_identities(client):
    auth = register(client)
    child, parent = kitchen(client, auth)
    fork = lifecycle(client, auth, parent, "variants", "fork", revision_id=parent["revision_id"])
    assert fork.status_code == 201, fork.text
    document = fork.json()["document"]
    [link], [original] = document["components"], parent["document"]["components"]
    assert link["id"] != original["id"]
    assert {k: v for k, v in link.items() if k not in ("id", "action_id")} == \
        {k: v for k, v in original.items() if k not in ("id", "action_id")}
    assert link["action_id"] == document["engineering"]["actions"][0]["id"] != original["action_id"]
    assert document["outputs"][0]["id"] != parent["document"]["outputs"][0]["id"]


def test_linking_adds_no_shopping_demand_or_stock_effect(client):
    auth = register(client)
    child = create(client, auth, "child", {**made("Sauce"), "ingredients": [{"text": "200 g tomatoes"}]})
    parent = create(client, auth, "parent", {
        "title": "Lasagna", "ingredients": [{"text": "250 g pasta"}], "components": [use(child)]})
    plan = client.put(url(parent) + "/cooking-plan", headers=auth, json={"operation_id": "plan",
        "base_revision": parent["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [],
        "selections": {}})
    assert plan.status_code == 200, plan.text
    draft = client.post(url(parent) + "/cooking-plan/groceries", headers=auth,
                        json={"operation_id": "shop", "version": plan.json()["version"]})
    assert draft.status_code == 201, draft.text
    assert "pasta" in draft.text
    # E04B lists linked needs per batch, and U11A judges them with the rest in `summary`.
    # They still reach no requirement, stock row or grocery line.
    linked = ("component_choices", "uses", "batches", "expansion", "summary")
    own = json.dumps({name: value for name, value in plan.json().items() if name not in linked})
    for text in (own, draft.text):
        assert "tomato" not in text and "Sauce" not in text
    stock = client.get("/api/stock", headers=auth)
    assert stock.status_code == 200 and stock.json() == {"foods": []}, stock.text


def interchange_edit(client, auth, recipe, key, payload):
    return client.put(url(recipe) + "/interchange", headers=auth, json={
        "operation_id": key, "base_revision": recipe["revision_id"], "format": "json",
        "content": json.dumps(payload)})


def test_export_omits_household_ids_and_an_edit_keeps_links(client):
    auth = register(client)
    child, parent = kitchen(client, auth)
    linked = child["document"]["outputs"][0]["id"]
    for recipe, private in ((child, ["food:garlic"]), (parent, [child["id"], child["revision_id"], linked])):
        exported = client.get(url(recipe) + "/export?format=json", headers=auth).json()["content"]
        for household_value in private:
            assert household_value not in exported
        same = interchange_edit(client, auth, recipe, "same-" + recipe["id"], json.loads(exported))
        assert same.status_code == 200, same.text
        assert same.json()["revision_id"] == recipe["revision_id"]

    payload = json.loads(client.get(url(parent) + "/export?format=json", headers=auth).json()["content"])
    payload["components"][0]["amount"] = "200"
    amended = interchange_edit(client, auth, parent, "amount", payload).json()
    assert amended["document"]["components"] == [{**parent["document"]["components"][0], "amount": "200"}]


def test_import_as_new_flags_links_for_relinking(client):
    alice, bob = register(client), register(client, "bob")
    child, parent = kitchen(client, alice)
    content = client.get(url(parent) + "/export?format=yaml", headers=alice).json()["content"]
    body = {"format": "yaml", "content": content}
    preview = client.post("/api/interchange/preview", headers=bob, json={**body, "mode": "import"}).json()
    assert preview["summary"]["unlinked_components_count"] == 1
    imported = client.post("/api/interchange/import", headers=bob, json={**body, "operation_id": "import"})
    assert imported.status_code == 201, imported.text
    document = imported.json()["document"]
    [link] = document["components"]
    assert set(link) == {"id", "label", "amount", "unit", "action_id"}
    assert link["id"] != parent["document"]["components"][0]["id"]
    assert link["action_id"] == document["engineering"]["actions"][0]["id"]
    assert document["outputs"][0]["label"] == "Dish"
    assert review(client, bob, link)[0]["flags"] == ["unlinked"]


def test_outputs_and_links_added_during_import_review_reach_the_recipe(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    draft = client.post("/api/imports", content=b"<h1>Lasagna</h1><h2>Ingredients</h2><ul><li>Pasta</li></ul>",
                        headers={**auth, "Content-Type": "text/html", "X-Operation-Key": "paste"}).json()
    document = {**draft["document"], "components": [use(child)],
                "outputs": [{"id": "temp:dish", "label": "Dish"}]}
    corrected = client.put(f"/api/imports/{draft['id']}", headers=auth, json={
        "operation_id": "correct", "draft_id": draft["draft_id"], "document": document})
    assert corrected.status_code == 200, corrected.text
    approved = client.post(f"/api/imports/{draft['id']}/approve", headers=auth,
                           json={"operation_id": "approve", "draft_id": corrected.json()["draft_id"]})
    assert approved.status_code == 200, approved.text
    saved = client.get("/api/recipes/" + approved.json()["recipe_id"], headers=auth).json()["document"]
    assert saved["components"][0]["recipe_id"] == child["id"]
    assert saved["outputs"][0]["label"] == "Dish"


def test_renaming_an_output_in_an_export_keeps_its_food(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce", food_id="food:garlic"))
    payload = json.loads(client.get(url(child) + "/export?format=json", headers=auth).json()["content"])
    payload["outputs"][0]["label"] = "Red sauce"
    renamed = interchange_edit(client, auth, child, "rename", payload)
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["document"]["outputs"][0]["food_id"] == "food:garlic"


def test_the_edit_preview_reports_what_saving_would_refuse(client):
    auth = register(client)
    stock, tomato, lasagna = chain(client, auth)
    payload = json.loads(client.get(url(stock) + "/export?format=json", headers=auth).json()["content"])
    for key, link, message in (("cycle", use(lasagna), "cycle"),
                               ("foreign", use(tomato, recipe_id="nobody"), "Linked recipe not found")):
        body = {"format": "json", "mode": "edit", "recipe_id": stock["id"],
                "content": json.dumps({**payload, "components": [link]})}
        preview = client.post("/api/interchange/preview", headers=auth, json=body).json()
        assert not preview["valid"] and message in preview["errors"][0]["message"], (key, preview)


def test_review_needs_only_the_link_and_its_unit(client):
    auth = register(client)
    child = create(client, auth, "child", made("Sauce"))
    link = {k: v for k, v in use(child).items() if k not in ("label", "amount")}
    assert review(client, auth, link)[0]["flags"] == []
    half = {key: value for key, value in link.items() if key != "output_id"}
    assert client.post("/api/components/review", headers=auth, json={"components": [half]}).status_code == 422


def test_a_prompt_response_that_saving_would_refuse_does_not_validate(client):
    auth = register(client)
    stock, _, lasagna = chain(client, auth)
    exported = client.post(url(stock) + "/prompt-exchanges", headers=auth,
                           json={"operation_id": "export-stock"}).json()
    payload = json.loads(client.get(url(stock) + "/export?format=json", headers=auth).json()["content"])
    answer = json.dumps({**payload, "components": [use(lasagna)]})
    checked = client.post("/api/prompt-exchanges/" + exported["id"] + "/validate", headers=auth,
                          json={"format": "json", "response": answer}).json()
    assert not checked["valid"] and "cycle" in checked["errors"][0]["message"], checked
    assert checked["exchange"]["state"] == "exported"


def test_a_relabelled_use_keeps_its_link_in_place_and_needs_one_in_a_copy(client):
    auth = register(client)
    child, parent = kitchen(client, auth)
    [original] = parent["document"]["components"]
    payload = json.loads(client.get(url(parent) + "/export?format=json", headers=auth).json()["content"])
    payload["components"][0]["label"] = "Pesto"
    preview = client.post("/api/interchange/preview", headers=auth, json={
        "format": "json", "content": json.dumps(payload), "mode": "edit", "recipe_id": parent["id"]}).json()
    assert preview["valid"] and "unlinked_components_count" not in preview["summary"], preview

    saved = interchange_edit(client, auth, parent, "relabel", payload)
    assert saved.status_code == 200, saved.text
    [link] = saved.json()["document"]["components"]
    assert link == {**original, "label": "Pesto"}
    [state] = review(client, auth, link)
    assert state["flags"] == []
    assert state["reviewed"]["revision_id"] == child["revision_id"]
    assert state["reviewed"]["output"] == child["document"]["outputs"][0]

    body = {"format": "json", "content": json.dumps(payload)}
    preview = client.post("/api/interchange/preview", headers=auth, json={**body, "mode": "import"}).json()
    assert preview["summary"]["unlinked_components_count"] == 1
    copy = client.post("/api/interchange/import", headers=auth, json={**body, "operation_id": "copy"})
    assert copy.status_code == 201, copy.text
    [unlinked] = copy.json()["document"]["components"]
    assert unlinked["id"] != original["id"]
    assert not {"recipe_id", "revision_id", "output_id"} & set(unlinked)


def chosen(app):
    """The output foods recorded as a deliberate choice, oldest first."""
    with app.state.engine.connect() as connection:
        events = [json.loads(row) for row in connection.execute(text(
            "SELECT envelope FROM observations ORDER BY rowid")).scalars()]
    return [event["result"] for event in events if event["action"] == "recipe.output_food_selected"]


def test_a_copied_output_food_is_not_recorded_as_a_choice(client, app):
    auth = register(client)
    first = create(client, auth, "sauce", sauce(food_id="food:garlic"))
    assert chosen(app) == ["food:garlic"]

    fork = lifecycle(client, auth, first, "variants", "fork", revision_id=first["revision_id"])
    assert fork.status_code == 201, fork.text

    other = deepcopy(first["document"])
    other["outputs"][0]["food_id"] = "food:onion"
    second = edit(client, auth, first, "onion", other).json()
    restored = lifecycle(client, auth, second, "restore", "restore", revision_id=first["revision_id"])
    assert restored.status_code == 200, restored.text
    assert chosen(app) == ["food:garlic", "food:onion"]

    # Another device removes the output, then a recovered draft offers it back as new.
    removed = deepcopy(restored.json()["document"])
    del removed["outputs"]
    third = edit(client, auth, restored.json(), "remove", removed).json()
    # A recovered draft offers a removed entry back as temp:<its ID>, even if renamed meanwhile.
    recovered = deepcopy(first["document"])
    recovered["outputs"][0]["id"] = "temp:" + first["document"]["outputs"][0]["id"]
    recovered["outputs"][0]["label"] = "Renamed in the draft"
    fourth = edit(client, auth, third, "recovered", recovered)
    assert fourth.status_code == 200, fourth.text

    payload = json.loads(client.get(url(first) + "/export?format=json", headers=auth).json()["content"])
    payload["outputs"][0]["label"] = "Red sauce"
    assert interchange_edit(client, auth, fourth.json(), "rename", payload).status_code == 200
    body = {"operation_id": "copy", "format": "json", "content": json.dumps(payload)}
    assert client.post("/api/interchange/import", headers=auth, json=body).status_code == 201
    assert chosen(app) == ["food:garlic", "food:onion"]


def test_adding_an_output_again_is_a_new_choice(client, app):
    auth = register(client)
    first = create(client, auth, "sauce", sauce(food_id="food:garlic"))
    removed = deepcopy(first["document"])
    del removed["outputs"]
    second = edit(client, auth, first, "remove", removed).json()
    again = deepcopy(first["document"])
    again["outputs"][0]["id"] = "temp:typed-again"
    third = edit(client, auth, second, "again", again)
    assert third.status_code == 200, third.text
    assert chosen(app) == ["food:garlic", "food:garlic"]

    removed = deepcopy(third.json()["document"])
    del removed["outputs"]
    fourth = edit(client, auth, third.json(), "remove-again", removed).json()
    changed = deepcopy(first["document"])
    changed["outputs"][0].update(id="temp:" + first["document"]["outputs"][0]["id"], food_id="food:onion")
    assert edit(client, auth, fourth, "recovered-and-changed", changed).status_code == 200
    assert chosen(app) == ["food:garlic", "food:garlic", "food:onion"]

