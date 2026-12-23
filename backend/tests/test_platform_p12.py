"""Catalog identity, privacy, direction and transaction boundaries."""
import json

from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.database import open_database
from platform_app.main import create_app


def register(client, name):
    response = client.post("/api/register", headers={"X-Registration-Code": "fixture"},
                           json={"username": name, "password": "password123"})
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


def test_catalog_scoping_relationships_and_retry(tmp_path):
    app = create_app(tmp_path / "catalog.sqlite", "fixture")
    with TestClient(app) as client:
        a, b = register(client, "alice"), register(client, "bob")
        assert client.get("/api/catalog/search?q=garlic").status_code == 401

        def search(q, auth=a):
            return client.get("/api/catalog/search", params={"q": q}, headers=auth).json()["foods"]

        def post(path, data, auth=a):
            return client.post("/api/catalog/" + path, headers=auth, json=data)

        assert search("scallion")[0]["id"] == "food:green-onion"
        onion = {f["id"]: f for f in search("onion")}
        assert onion["food:yellow-onion"]["relationships"][0]["kind"] == "satisfies"
        assert "relationships" not in search("yellow onion")[0]
        assert search("garlic powder")[0]["id"] == "food:garlic-powder"
        assert {f["id"] for f in search("cream")} >= {"food:cream", "food:heavy-cream"}
        category = post("categories", {"operation_id": "cat", "name": "Garden"}).json()
        payload = {"operation_id": "food", "name": "Garden garlic", "form": "minced", "category_id": category["id"]}
        response = post("foods", payload)
        assert response.status_code == 201
        food = response.json()
        assert post("foods", payload).json() == food
        assert post("foods", {**payload, "name": "Different"}).status_code == 409
        assert client.get("/api/catalog/foods/" + food["id"], headers=b).status_code == 404
        assert all(f["id"] != food["id"] for f in search("Garden garlic", b))
        assert post("foods", {"operation_id": "foreign-category", "name": "Other", "category_id": category["id"]}, b).status_code == 404
        assert post("foods/" + food["id"] + "/approve", {"operation_id": "approve"}).json()["state"] == "approved"
        alias = post("foods/" + food["id"] + "/aliases", {"operation_id": "alias", "name": "My garlic"})
        assert alias.status_code == 201
        assert search("my garlic")[0]["id"] == food["id"]
        assert post("foods/" + food["id"] + "/aliases", {"operation_id": "dup", "name": "scallion"}).status_code == 409
        assert post("foods/" + food["id"] + "/relations", {
            "operation_id": "satisfies", "target_id": "food:garlic", "kind": "satisfies", "note": "Fresh form"
        }).status_code == 201
        assert post("foods/food:garlic/relations", {
            "operation_id": "cycle", "target_id": food["id"], "kind": "satisfies", "note": "cycle"
        }).status_code == 422
        assert post("foods/food:garlic-powder/relations", {
            "operation_id": "bad-factor", "target_id": "food:garlic", "kind": "substitute", "note": "adjust"
        }).status_code == 422
        sub = post("foods/food:garlic-powder/relations", {
            "operation_id": "sub", "target_id": "food:garlic", "kind": "substitute",
            "note": "Adjust quantity", "quantity_factor": "1/8", "requested_unit": "clove", "substitute_unit": "tsp"
        })
        assert sub.status_code == 201
        assert {f["id"]: f for f in search("garlic")}["food:garlic-powder"]["relationships"][0]["quantity_factor"] == "1/8"
        assert post("foods/food:garlic/approve", {"operation_id": "global"}).status_code == 403
        assert post("foods/" + food["id"] + "/aliases", {"operation_id": "other", "name": "x"}, b).status_code == 404
    app.state.engine.dispose()


def test_explicit_resolution_no_silent_remap_and_backup(tmp_path):
    db = tmp_path / "recipes.sqlite"
    app = create_app(db, "fixture")
    with TestClient(app) as client:
        a, b = register(client, "alice"), register(client, "bob")
        parsed = client.post("/api/ingredients/interpret", headers=a, json={"text": "2 cloves garlic"}).json()
        choice = parsed["requirements"][0]["choices"][0]
        choice["food"] = "Garlic"
        doc = {"title": "Soup", "ingredients": [{"text": "2 cloves garlic", "interpretation": parsed}]}
        create = client.post("/api/recipes", headers=a, json={"operation_id": "create", "document": doc})
        assert create.status_code == 201, create.text
        recipe = create.json()
        assert client.get("/api/catalog/attention", headers=a).json()["recipes"][0]["id"] == recipe["id"]
        assert client.get("/api/catalog/attention", headers=b).json()["recipes"] == []
        saved_doc = recipe["document"]
        selected = saved_doc["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
        selected["food_id"] = "food:garlic"
        edit = {"operation_id": "resolve", "base_revision": recipe["revision_id"], "document": saved_doc}
        resolved = client.put("/api/recipes/" + recipe["id"], headers=a, json=edit)
        assert resolved.status_code == 200, resolved.text
        assert client.put("/api/recipes/" + recipe["id"], headers=a, json=edit).json() == resolved.json()
        assert client.get("/api/catalog/attention", headers=a).json()["recipes"] == []
        assert client.get("/api/catalog/foods/food:garlic", headers=a).json()["recipes"][0]["id"] == recipe["id"]
        assert client.get("/api/catalog/foods/food:garlic", headers=b).json()["recipes"] == []
        selected["food"] = "Onion"
        edit["base_revision"] = resolved.json()["revision_id"]
        edit["operation_id"] = "bad"
        assert client.put("/api/recipes/" + recipe["id"], headers=a, json=edit).status_code == 422
        assert client.get("/api/recipes/" + recipe["id"], headers=a).json()["revision_id"] == resolved.json()["revision_id"]
        content = client.get("/api/recipes/" + recipe["id"] + "/export?format=json", headers=a).json()["content"]
        imported = client.post("/api/interchange/import", headers=b, json={
            "operation_id": "copy", "format": "json", "content": content})
        assert imported.status_code == 201, imported.text
        assert not imported.json()["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0].get("food_id")
        category = client.post("/api/catalog/categories", headers=a, json={"operation_id": "category", "name": "Garden"}).json()
        food_payload = {"operation_id": "garden", "name": "Garden garlic", "category_id": category["id"]}
        food = client.post("/api/catalog/foods", headers=a, json=food_payload).json()
        alias = client.post("/api/catalog/foods/" + food["id"] + "/aliases", headers=a,
                            json={"operation_id": "alias", "name": "Plot garlic"})
        assert alias.status_code == 201
        relation = client.post("/api/catalog/foods/" + food["id"] + "/relations", headers=a,
                              json={"operation_id": "relation", "target_id": "food:garlic",
                                    "kind": "satisfies", "note": "Garden harvest"})
        assert relation.status_code == 201
    app.state.engine.dispose()
    backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restore.sqlite"
    assert stage_restore(backup["manifest_path"], restored)["platform_db_version"] == backup["manifest"]["platform_db_version"]
    restored_app = create_app(restored, "fixture")
    with TestClient(restored_app) as client:
        assert client.get("/api/catalog/foods/" + food["id"], headers=a).status_code == 401
        def login(name):
            response = client.post("/api/login", json={"username": name, "password": "password123"})
            assert response.status_code == 200
            return {"Authorization": "Bearer " + response.json()["token"]}
        a, b = login("alice"), login("bob")
        detail = client.get("/api/catalog/foods/" + food["id"], headers=a)
        assert detail.status_code == 200
        assert detail.json()["aliases"][0]["name"] == "Plot garlic"
        assert detail.json()["relations"][0]["target_id"] == "food:garlic"
        assert client.get("/api/catalog/foods/" + food["id"], headers=b).status_code == 404
        assert client.post("/api/catalog/foods", headers=a, json=food_payload).json() == food
        assert client.get("/api/recipes/" + recipe["id"], headers=a).status_code == 200
    restored_app.state.engine.dispose()


def test_fresh_file_has_curated_foods(tmp_path):
    engine = open_database(tmp_path / "fresh.sqlite")
    with engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM foods WHERE state='curated'")).scalar_one() >= 10
    engine.dispose()


def test_replay_candidate_benchmark(tmp_path):
    from pathlib import Path
    from platform_app.catalog_benchmark import replay
    engine = open_database(tmp_path / "benchmark.sqlite")
    cases = json.loads((Path(__file__).parent / "fixtures/catalog_p12.json").read_text())
    with engine.connect() as c:
        first = replay(c, "synthetic-household", cases)
        assert first == replay(c, "synthetic-household", cases)
    assert first["top_one"] == first["total"], first
    assert all(row["recall_at_three"] == 1 for row in first["cases"]), first
    engine.dispose()


def test_substitution_is_explicit_and_observed_once(tmp_path):
    app = create_app(tmp_path / "sub.sqlite", "fixture")
    with TestClient(app) as client:
        auth = register(client, "alice")
        rel = client.post("/api/catalog/foods/food:garlic-powder/relations", headers=auth, json={
            "operation_id": "rel", "target_id": "food:garlic", "kind": "substitute",
            "quantity_factor": "1/8", "requested_unit": "clove", "substitute_unit": "tsp", "note": "Household-approved test ratio"}).json()
        interpretation = client.post("/api/ingredients/interpret", headers=auth, json={"text": "2 cloves garlic"}).json()
        choice = interpretation["requirements"][0]["choices"][0]
        choice.update(food="Garlic powder", food_id="food:garlic-powder",
                      substitution={"relation_id": rel["id"], "requested_food": "Garlic", "quantity_factor": "1/8",
                                        "requested_amount": {"kind": "measured", "value": "2", "unit": "clove", "approximate": False}})
        choice["amount"] = {"kind": "measured", "value": "1/4", "unit": "tsp"}
        payload = {"operation_id": "save", "document": {"title": "Soup",
                   "ingredients": [{"text": "2 cloves garlic", "interpretation": interpretation}]}}
        result = client.post("/api/recipes", headers=auth, json=payload)
        assert result.status_code == 201, result.text
        assert client.post("/api/recipes", headers=auth, json=payload).json() == result.json()
        stored_choice = result.json()["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
        assert stored_choice["substitution"]["requested_form"] == "fresh"
        with app.state.engine.connect() as c:
            events = [json.loads(r[0]) for r in c.execute(text("SELECT envelope FROM observations"))]
        assert sum(e["action"] == "food.substituted" for e in events) == 1
        recipe_id, revision = result.json()["id"], result.json()["revision_id"]
        for fmt in ("json", "yaml"):
            exported = client.get("/api/recipes/" + recipe_id + "/export?format=" + fmt, headers=auth).json()["content"]
            assert rel["id"] not in exported and "food:garlic-powder" not in exported
            assert "requested_amount" in exported
            noop = client.put("/api/recipes/" + recipe_id + "/interchange", headers=auth, json={
                "operation_id": "noop-" + fmt, "base_revision": revision, "format": fmt, "content": exported})
            assert noop.status_code == 200, noop.text
            assert noop.json()["revision_id"] == revision
        content = client.get("/api/recipes/" + recipe_id + "/export?format=json", headers=auth).json()["content"]
        edited = json.loads(content)
        edited["title"] = "Garlic soup"
        title_edit = client.put("/api/recipes/" + recipe_id + "/interchange", headers=auth, json={
            "operation_id": "title-edit", "base_revision": revision, "format": "json", "content": json.dumps(edited)})
        assert title_edit.status_code == 200, title_edit.text
        linked = title_edit.json()["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
        assert linked["food_id"] == "food:garlic-powder"
        assert linked["substitution"]["relation_id"] == rel["id"]
        copied = client.post("/api/interchange/import", headers=auth, json={
            "operation_id": "copy", "format": "json", "content": content})
        assert copied.status_code == 201, copied.text
        portable = copied.json()["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
        assert portable["substitution"]["relation_id"] is None
        assert portable["substitution"]["requested_amount"]["value"] == "2"
        assert portable.get("food_id") is None
        choice["amount"]["value"] = "10"
        payload["operation_id"] = "bad-quantity"
        assert client.post("/api/recipes", headers=auth, json=payload).status_code == 422
        choice["amount"]["value"] = "1/4"
        choice["substitution"]["quantity_factor"] = "1/4"
        payload["operation_id"] = "invalid"
        assert client.post("/api/recipes", headers=auth, json=payload).status_code == 422
    app.state.engine.dispose()


def test_relationships_remain_distinct_and_foreign_ids_rejected(tmp_path):
    app = create_app(tmp_path / "relationships.sqlite", "fixture")
    with TestClient(app) as client:
        a, b = register(client, "alice"), register(client, "bob")
        path = "/api/catalog/foods/food:yellow-onion/relations"
        relation = client.post(path, headers=a, json={
            "operation_id": "sub", "target_id": "food:onion", "kind": "substitute",
            "quantity_factor": "1", "requested_unit": "g", "substitute_unit": "g", "note": "Fixture"})
        assert relation.status_code == 201
        food = next(f for f in client.get("/api/catalog/search?q=onion", headers=a).json()["foods"]
                    if f["id"] == "food:yellow-onion")
        assert {r["kind"] for r in food["relationships"]} == {"satisfies", "substitute"}
        private = client.post("/api/catalog/foods", headers=a, json={
            "operation_id": "private", "name": "Private food"}).json()
        assert client.post("/api/catalog/foods/food:onion/relations", headers=b, json={
            "operation_id": "foreign", "target_id": private["id"], "kind": "satisfies", "note": "Invalid"}).status_code == 404
        parsed = client.post("/api/ingredients/interpret", headers=b, json={"text": "1 onion"}).json()
        parsed["requirements"][0]["choices"][0].update(food="Private food", food_id=private["id"])
        assert client.post("/api/recipes", headers=b, json={"operation_id": "bad",
            "document": {"title": "Soup", "ingredients": [{"text": "1 onion", "interpretation": parsed}]}}).status_code == 404
    app.state.engine.dispose()


def test_file_edit_preview_refuses_the_food_its_save_refuses(tmp_path):
    app = create_app(tmp_path / "preview.sqlite", "fixture")
    with TestClient(app) as client:
        auth = register(client, "alice")
        saved = client.post("/api/recipes", headers=auth, json={"operation_id": "save", "document": {
            "title": "Soup", "ingredients": [{"text": "2 cloves garlic", "interpretation": client.post(
                "/api/ingredients/interpret", headers=auth, json={"text": "2 cloves garlic"}).json()}]}}).json()
        base = "/api/recipes/" + saved["id"]
        content = json.loads(client.get(base + "/export?format=json", headers=auth).json()["content"])
        choice = content["ingredients"][0]["requirements"][0]["choices"][0]
        choice["food_id"] = "food:butter"
        sent = {"format": "json", "content": json.dumps(content), "base_revision": saved["revision_id"]}
        seen = client.post("/api/interchange/preview", headers=auth,
                           json={**sent, "mode": "edit", "recipe_id": saved["id"]}).json()
        refused = client.put(base + "/interchange", headers=auth, json={**sent, "operation_id": "edit"})
        assert refused.status_code == 422, refused.text
        assert not seen["valid"]
        assert seen["errors"] == [{"path": "ingredients", "message": refused.json()["detail"]["message"],
                                   "hint": "Repair the food choices."}]
    app.state.engine.dispose()
