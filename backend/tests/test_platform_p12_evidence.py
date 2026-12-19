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
            assert not portable["satisfaction"].get("relation_id")
        choice["satisfaction"]["requested_food"] = "Garlic"
        payload["operation_id"] = "bad"
        assert client.post("/api/recipes", headers=alice, json=payload).status_code == 422
        choice["satisfaction"]["requested_food"] = "Onion"
        private = client.post("/api/catalog/foods", headers=bob, json={"operation_id": "private", "name": "Private herb"}).json()
        choice["selection_evidence"]["alternatives"] = [private["id"]]
        payload["operation_id"] = "foreign"
        assert client.post("/api/recipes", headers=alice, json=payload).status_code == 404
    app.state.engine.dispose()
