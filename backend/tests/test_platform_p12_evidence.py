"""Catalog choice evidence survives saves without leaking local IDs on export."""
import json

from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.main import create_app
from tests.test_platform_p12 import register


def test_directed_satisfaction_and_candidate_evidence(tmp_path):
    app = create_app(tmp_path / "evidence.sqlite", "fixture")
    with TestClient(app) as client:
        alice, bob = register(client, "alice"), register(client, "bob")
        parsed = client.post("/api/ingredients/interpret", headers=alice, json={"text": "1 onion"}).json()
        choice = parsed["requirements"][0]["choices"][0]
        choice.update(food="Yellow onion", food_id="food:yellow-onion",
                      satisfaction={"relation_id": "relation:yellow-onion", "requested_food": "Onion"},
                      selection_evidence={"suggestion": "food:onion", "alternatives": ["food:yellow-onion"]})
        payload = {"operation_id": "save", "document": {"title": "Soup",
                   "ingredients": [{"text": "1 onion", "interpretation": parsed}]}}
        saved = client.post("/api/recipes", headers=alice, json=payload)
        assert saved.status_code == 201, saved.text
        stored_choice = saved.json()["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
        assert stored_choice["satisfaction"]["requested_form"] == "fresh"
        assert client.post("/api/recipes", headers=alice, json=payload).json() == saved.json()
        with app.state.engine.connect() as connection:
            events = [json.loads(row[0]) for row in connection.execute(text("SELECT envelope FROM observations"))]
        selected = [e for e in events if e["action"] == "food.satisfied"]
        assert len(selected) == 1
        assert selected[0]["suggestion"] == "food:onion"
        assert selected[0]["alternatives"] == ["food:yellow-onion"]
        for fmt in ("json", "yaml"):
            content = client.get("/api/recipes/" + saved.json()["id"] + "/export?format=" + fmt, headers=alice).json()["content"]
            assert "relation:yellow-onion" not in content
            assert "food:yellow-onion" not in content
            assert "requested_food" in content
            noop = client.put("/api/recipes/" + saved.json()["id"] + "/interchange", headers=alice, json={
                "operation_id": "noop-" + fmt, "base_revision": saved.json()["revision_id"],
                "format": fmt, "content": content})
            assert noop.status_code == 200, noop.text
            assert noop.json()["revision_id"] == saved.json()["revision_id"]
            imported = client.post("/api/interchange/import", headers=bob, json={
                "operation_id": "copy-" + fmt, "format": fmt, "content": content})
            assert imported.status_code == 201, imported.text
            portable = imported.json()["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
            assert not portable.get("food_id") and not portable.get("selection_evidence")
            assert portable["satisfaction"]["requested_food"] == "Onion"
            assert portable["satisfaction"]["requested_form"] == "fresh"
            assert not portable["satisfaction"].get("relation_id")
        choice["satisfaction"]["requested_form"] = "dried"
        payload["operation_id"] = "wrong-form"
        assert client.post("/api/recipes", headers=alice, json=payload).status_code == 422
        choice["satisfaction"]["requested_form"] = "fresh"
        choice["satisfaction"]["requested_food"] = "Garlic"
        payload["operation_id"] = "bad"
        assert client.post("/api/recipes", headers=alice, json=payload).status_code == 422
        choice["satisfaction"]["requested_food"] = "Onion"
        private = client.post("/api/catalog/foods", headers=bob, json={"operation_id": "private", "name": "Private herb"}).json()
        choice["selection_evidence"]["alternatives"] = [private["id"]]
        payload["operation_id"] = "foreign"
        assert client.post("/api/recipes", headers=alice, json=payload).status_code == 404
    app.state.engine.dispose()


def test_search_distinguishes_same_name_target_forms(tmp_path):
    app = create_app(tmp_path / "forms.sqlite", "fixture")
    with TestClient(app) as client:
        auth = register(client, "alice")
        def post(path, payload):
            response = client.post("/api/catalog/" + path, headers=auth, json=payload)
            assert response.status_code == 201, response.text
            return response.json()
        targets = [post("foods", {"operation_id": form, "name": "Mint", "form": form})
                   for form in ("fresh", "dried")]
        blend = post("foods", {"operation_id": "blend", "name": "Mint blend"})
        for target in targets:
            for kind in ("satisfies", "substitute"):
                payload = {"operation_id": target["form"] + kind, "target_id": target["id"],
                           "kind": kind, "note": "Test relationship"}
                if kind == "substitute":
                    payload.update(quantity_factor="1", requested_unit="g", substitute_unit="g")
                post("foods/" + blend["id"] + "/relations", payload)
        results = client.get("/api/catalog/search?q=mint", headers=auth).json()["foods"]
        relations = next(food for food in results if food["id"] == blend["id"])["relationships"]
        assert {(r["kind"], r["target_form"]) for r in relations} == {
            (kind, form) for kind in ("satisfies", "substitute") for form in ("fresh", "dried")}
    app.state.engine.dispose()
