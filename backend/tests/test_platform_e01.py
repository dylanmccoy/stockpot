"""Engineering actions remain revision-owned and validate their connections."""
from fastapi.testclient import TestClient

from platform_app.main import create_app


def document():
    return {
        "title": "Pancakes",
        "ingredients": [{"id": "temp:flour", "text": "100 g flour"}],
        "steps": [{"id": "temp:mix", "text": "Mix flour."}, {"id": "temp:cook", "text": "Cook batter."}],
        "engineering": {
            "complete": True,
            "totals": [{"ingredient_id": "temp:flour", "quantity": "100", "unit": "g"}],
            "actions": [
                {"id": "a", "step_id": "temp:mix", "label": "Mix", "inputs": [
                    {"source": "ingredient", "source_id": "temp:flour", "quantity": "60"},
                    {"source": "ingredient", "source_id": "temp:flour", "remainder": True}
                ], "outputs": [{"id": "batter", "label": "Batter"}], "active_minutes": "0"},
                {"id": "b", "step_id": "temp:cook", "label": "Cook", "inputs": [
                    {"source": "output", "source_id": "batter"}], "prerequisites": ["a"]}
            ]
        }
    }


def test_engineering_revision_validation_and_noop(tmp_path):
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        result = client.post("/api/recipes", headers=headers, json={"operation_id": "create", "document": document()})
        assert result.status_code == 201, result.text
        recipe = result.json()
        graph = recipe["document"]["engineering"]
        assert graph["actions"][0]["step_id"] == recipe["document"]["steps"][0]["id"]
        assert graph["totals"][0]["ingredient_id"] == recipe["document"]["ingredients"][0]["id"]
        url = "/api/recipes/" + recipe["id"]
        body = {"operation_id": "noop", "base_revision": recipe["revision_id"], "document": recipe["document"]}
        assert client.put(url, headers=headers, json=body).json()["revision_id"] == recipe["revision_id"]
        graph["actions"][0]["prerequisites"] = ["b"]
        body["operation_id"] = "cycle"
        assert client.put(url, headers=headers, json=body).status_code == 422
        assert client.get(url, headers=headers).json()["revision_id"] == recipe["revision_id"]


def test_overallocation_and_dangling_links_rejected_but_incomplete_drafts_allowed(tmp_path):
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        doc = document()
        doc["engineering"]["actions"][0]["inputs"][0]["quantity"] = "101"
        assert client.post("/api/recipes", headers=headers, json={"operation_id": "bad", "document": doc}).status_code == 422
        doc["engineering"]["complete"] = False
        doc["engineering"]["actions"][0]["inputs"] = [{"source": "output", "source_id": "missing"}]
        assert client.post("/api/recipes", headers=headers, json={"operation_id": "draft", "document": doc}).status_code == 201

def test_carbonara_round_trip_and_scaled_reservation_is_not_a_purchase(tmp_path):
    from platform_app.cook_plan import resolve_plan

    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        doc = {
            "title": "Carbonara",
            "ingredients": [{"id": "temp:water", "text": "150 ml pasta water", "interpretation": {
                "requirements": [{"choices": [{"food": "pasta water", "amount": {"value": "150", "unit": "ml"}}]}]}}],
            "steps": [{"id": "temp:reserve", "text": "Reserve pasta water [A]."},
                      {"id": "temp:finish", "text": "Emulsify with [A]."}],
            "engineering": {"complete": True, "totals": [
                {"ingredient_id": "temp:water", "quantity": "150", "unit": "ml"}],
                "actions": [
                    {"id": "reserve", "step_id": "temp:reserve", "label": "Reserve",
                     "inputs": [{"source": "ingredient", "source_id": "temp:water", "remainder": True}],
                     "outputs": [{"id": "reserved", "label": "Reserved water", "quantity": "150",
                                  "unit": "ml", "reference": "A"}]},
                    {"id": "finish", "step_id": "temp:finish", "label": "Emulsify",
                     "inputs": [{"source": "output", "source_id": "reserved", "remainder": True}]}]}}
        response = client.post("/api/recipes", headers=headers, json={"operation_id": "create", "document": doc})
        assert response.status_code == 201, response.text
        recipe = response.json()
        plan = resolve_plan(recipe["document"], "2")
        assert [i["resolved_quantity"] for i in plan["engineering_inputs"]] == ["300", "300"]
        assert len(plan["requirements"]) == 1
        assert plan["requirements"][0]["amount"]["value"] == "300"
        for fmt in ("yaml", "json"):
            content = client.get(f"/api/recipes/{recipe['id']}/export?format={fmt}", headers=headers).json()["content"]
            preview = client.post("/api/interchange/preview", headers=headers, json={
                "format": fmt, "content": content, "mode": "edit", "recipe_id": recipe["id"]})
            assert preview.status_code == 200, preview.text
            assert preview.json()["summary"]["unchanged"]
            imported = client.post("/api/interchange/import", headers=headers, json={
                "operation_id": "import-" + fmt, "format": fmt, "content": content})
            assert imported.status_code == 201, imported.text
            graph = imported.json()["document"]["engineering"]
            assert graph["totals"][0]["ingredient_id"] != recipe["document"]["ingredients"][0]["id"]
            assert graph["actions"][1]["inputs"][0]["source_id"] == "reserved"
            assert graph["actions"][0]["step_id"] == imported.json()["document"]["steps"][0]["id"]


def test_unknown_split_and_invalid_references_require_draft():
    from platform_app.engineering import validate_graph
    graph = {"complete": True, "totals": [{"ingredient_id": "flour", "quantity": "100"}],
             "actions": [{"id": "a", "step_id": "step", "prerequisites": [], "outputs": [],
                          "inputs": [{"source": "ingredient", "source_id": "flour"},
                                     {"source": "ingredient", "source_id": "flour"}]}]}
    import pytest
    with pytest.raises(ValueError, match="Shared allocations"):
        validate_graph(graph, {"flour"}, {"step"})
    graph["complete"] = False
    validate_graph(graph, {"flour"}, {"step"})
    graph["complete"] = True
    graph["actions"][0]["inputs"] = [{"source": "output", "source_id": "missing"}]
    with pytest.raises(ValueError, match="Unknown input"):
        validate_graph(graph, {"flour"}, {"step"})
