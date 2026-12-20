"""Food details expose only the current household's supporting knowledge."""
from fastapi.testclient import TestClient

from platform_app.main import create_app
from tests.test_platform_p15 import setup


def test_food_details_scope_evidence_defaults_and_history(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        auth, other, _ = setup(client)
        food = "food:butter"
        evidence = {"operation_id": "measure", "food": "Butter", "food_id": food, "convention": "metric",
                    "context": "level", "source": "scale", "from_amount": {"value": "1", "unit": "cup"},
                    "to_amount": {"value": "227", "unit": "g"}, "certainty": "exact", "provenance": "measured"}
        assert client.post("/api/measurements/evidence", headers=auth, json=evidence).status_code == 200
        assert client.post("/api/measurements/accounting", headers=auth, json={"operation_id": "account",
            "food": "Butter", "food_id": food, "basis": "consumption", "unit": "g"}).status_code == 200
        assert client.post("/api/groceries/purchase-defaults", headers=auth, json={"operation_id": "size",
            "food_id": food, "unit": "g", "size": "250", "version": 0}).status_code == 200
        assert client.post("/api/stock/change", headers=auth, json={"operation_id": "count", "food_id": food,
            "action": "recalibrate", "expected_version": 0, "unit": "g", "amount": "100", "reason": "Count"}).status_code == 200
        own = client.get("/api/catalog/foods/" + food, headers=auth).json()["knowledge"]
        assert len(own["evidence"]) == len(own["accounting"]) == len(own["purchase_defaults"]) == 1
        assert len(own["stock"]) == len(own["history"]) == 1
        foreign = client.get("/api/catalog/foods/" + food, headers=other).json()["knowledge"]
        assert all(not rows for rows in foreign.values())
