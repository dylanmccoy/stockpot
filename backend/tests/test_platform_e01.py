"""Engineering actions remain revision-owned and validate their connections."""
from fastapi.testclient import TestClient
import pytest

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
    from platform_app.plan_lines import resolve_plan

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
            assert graph["actions"][1]["inputs"][0]["source_id"] == graph["actions"][0]["outputs"][0]["id"]
            assert graph["actions"][0]["outputs"][0]["id"] != "reserved"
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

def test_graph_fork_history_scaling_and_validation(tmp_path):
    from platform_app.plan_lines import resolve_plan
    from platform_app.history import compare
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        doc = document()
        doc["ingredients"][0]["interpretation"] = {"requirements": [{"choices": [
            {"food": "flour", "amount": {"value": "100", "unit": "g"}}]}]}
        doc["engineering"]["actions"][0]["inputs"][0]["scale_mode"] = "fixed"
        created = client.post("/api/recipes", headers=headers, json={"operation_id": "create", "document": doc}).json()
        plan = resolve_plan(created["document"], "2")
        assert [i["resolved_quantity"] for i in plan["engineering_inputs"]][:2] == ["60", "140"]
        assert plan["requirements"][0]["amount"]["value"] == "200"
        changed = {**created["document"], "engineering": {**created["document"]["engineering"], "complete": False}}
        assert any(c.get("field") == "engineering" for c in compare(created["document"], changed))
        url = "/api/recipes/" + created["id"]
        fork = client.post(url + "/variants", headers=headers, json={"operation_id": "fork",
            "base_revision": created["revision_id"], "revision_id": created["revision_id"], "title": "Variant"})
        assert fork.status_code == 201, fork.text
        target = fork.json()["document"]
        assert target["engineering"]["totals"][0]["ingredient_id"] == target["ingredients"][0]["id"]
        assert target["engineering"]["actions"][0]["step_id"] == target["steps"][0]["id"]
        bad = document()
        bad["engineering"]["totals"][0]["quantity"] = "1e1000000000"
        assert client.post("/api/recipes", headers=headers, json={"operation_id": "bad", "document": bad}).status_code == 422
        bad = document()
        bad["ingredients"][0]["interpretation"] = {"requirements": [{"choices": [
            {"food": "flour", "amount": {"value": "100", "unit": "g"}}]}]}
        bad["engineering"]["totals"][0]["unit"] = "ml"
        assert client.post("/api/recipes", headers=headers, json={"operation_id": "bad2", "document": bad}).status_code == 422

def test_pancake_parallel_steps_reorder_stale_and_format_only_edit(tmp_path):
    import json
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        doc = {
            "title": "Pancakes",
            "ingredients": [{"id": "temp:flour", "text": "100 g flour"}, {"id": "temp:milk", "text": "200 ml milk"}],
            "steps": [{"id": "temp:heat", "text": "Preheat pan."}, {"id": "temp:dry", "text": "Mix dry ingredients."},
                      {"id": "temp:wet", "text": "Mix wet ingredients."}, {"id": "temp:combine", "text": "Combine mixtures."}],
            "engineering": {"complete": True, "totals": [
                {"ingredient_id": "temp:flour", "quantity": "100", "unit": "g"},
                {"ingredient_id": "temp:milk", "quantity": "200", "unit": "ml"}], "actions": [
                {"id": "heat", "step_id": "temp:heat", "label": "Preheat", "passive_minutes": "5"},
                {"id": "dry", "step_id": "temp:dry", "label": "Dry", "inputs": [
                    {"source": "ingredient", "source_id": "temp:flour", "remainder": True}],
                 "outputs": [{"id": "dry-out", "label": "Dry mix"}]},
                {"id": "wet", "step_id": "temp:wet", "label": "Wet", "inputs": [
                    {"source": "ingredient", "source_id": "temp:milk", "remainder": True}],
                 "outputs": [{"id": "wet-out", "label": "Wet mix"}]},
                {"id": "combine", "step_id": "temp:combine", "label": "Combine", "inputs": [
                    {"source": "output", "source_id": "dry-out"}, {"source": "output", "source_id": "wet-out"}]}]}}
        response = client.post("/api/recipes", headers=headers, json={"operation_id": "create", "document": doc})
        assert response.status_code == 201, response.text
        recipe = response.json()
        url = "/api/recipes/" + recipe["id"]
        export = client.get(url + "/export?format=json", headers=headers).json()["content"]
        formatted = json.dumps(json.loads(export), indent=4)
        noop = client.put(url + "/interchange", headers=headers, json={"operation_id": "format", "format": "json",
            "content": formatted, "base_revision": recipe["revision_id"]})
        assert noop.status_code == 200 and noop.json()["revision_id"] == recipe["revision_id"]
        changed = recipe["document"]
        changed["ingredients"].reverse()
        saved = client.put(url, headers=headers, json={"operation_id": "reorder", "base_revision": recipe["revision_id"], "document": changed})
        assert saved.status_code == 200
        assert client.put(url, headers=headers, json={"operation_id": "stale", "base_revision": recipe["revision_id"], "document": changed}).status_code == 409
        changed["steps"] = list(reversed(changed["steps"]))
        assert client.put(url, headers=headers, json={"operation_id": "bad-order", "base_revision": saved.json()["revision_id"], "document": changed}).status_code == 422

def test_fraction_draft_and_reference_integrity(tmp_path):
    from platform_app.plan_lines import resolve_plan
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        doc = document()
        first = doc["engineering"]["actions"][0]["inputs"]
        first[0].pop("quantity")
        first[0]["fraction"] = "3/5"
        first[0]["reference"] = "A"
        doc["steps"][0]["text"] += " [A]"
        response = client.post("/api/recipes", headers=headers, json={"operation_id": "fraction", "document": doc})
        assert response.status_code == 201, response.text
        assert [i["resolved_quantity"] for i in resolve_plan(response.json()["document"], "2")["engineering_inputs"]][:2] == ["120", "80"]
        first[0]["reference"] = "B"
        assert client.post("/api/recipes", headers=headers, json={"operation_id": "bad-ref", "document": doc}).status_code == 422
        draft = document()
        draft["engineering"]["complete"] = False
        draft["engineering"]["actions"][0]["inputs"][0]["quantity"] = "120"
        response = client.post("/api/recipes", headers=headers, json={"operation_id": "draft", "document": draft})
        assert response.status_code == 201
        assert resolve_plan(response.json()["document"])["engineering_inputs"][1]["resolved_quantity"] is None

def test_engineering_backup_restores_revision_and_fixed_plan(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore
    from platform_app.plan_lines import resolve_plan
    db = tmp_path / "platform.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        doc = document()
        doc["ingredients"][0]["interpretation"] = {"requirements": [{"choices": [
            {"food": "flour", "amount": {"value": "100", "unit": "g"}}]}]}
        doc["engineering"]["actions"][0]["inputs"] = [
            {"source": "ingredient", "source_id": "temp:flour", "quantity": "100", "scale_mode": "fixed"}]
        response = client.post("/api/recipes", headers=headers, json={"operation_id": "create", "document": doc})
        assert response.status_code == 201, response.text
        recipe = response.json()
        plan = resolve_plan(recipe["document"], "2")
        assert plan["requirements"][0]["amount"]["value"] == "100"
        assert plan["engineering_inputs"][0]["resolved_quantity"] == "100"
        backup = create_platform_backup(db, tmp_path / "backups")
        restored = tmp_path / "restored.sqlite"
        stage_restore(backup["manifest_path"], restored)
        with TestClient(create_app(restored, "fixture")) as after:
            login = after.post("/api/login", json={"username": "alice", "password": "password123"})
            auth = {"Authorization": "Bearer " + login.json()["token"]}
            assert after.get("/api/recipes/" + recipe["id"], headers=auth).json()["document"] == recipe["document"]

def test_stale_measurement_and_omitted_optional_allocation(tmp_path):
    from platform_app.plan_lines import resolve_plan
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        doc = document()
        doc["ingredients"][0]["interpretation"] = {"requirements": [{"optional": True, "choices": [
            {"food": "flour", "amount": {"value": "100", "unit": "g"}}]}]}
        doc["engineering"]["actions"][0]["inputs"][0]["scale_mode"] = "fixed"
        response = client.post("/api/recipes", headers=headers, json={"operation_id": "create", "document": doc})
        assert response.status_code == 201
        recipe = response.json()
        current = recipe["document"]
        req = current["ingredients"][0]["interpretation"]["requirements"][0]
        selection = {"choice_id": req["choices"][0]["id"], "included": False, "inclusion_explicit": True}
        plan = resolve_plan(current, "1/2", {req["id"]: selection})
        assert not plan["requirements"][0]["included"]
        assert plan["engineering_inputs"][0]["omitted"]
        current["ingredients"][0]["text"] = "200 g flour"
        updated = client.put("/api/recipes/" + recipe["id"], headers=headers, json={
            "operation_id": "stale", "base_revision": recipe["revision_id"], "document": current})
        assert updated.status_code == 422


@pytest.mark.parametrize("share", [{"quantity": "60"}, {"fraction": "3/5"}])
@pytest.mark.parametrize("factor, saves", [("3/2", True), ("2", False)])
def test_a_saved_complete_recipe_opens_its_plan(tmp_path, share, factor, saves):
    """E04B-G3. A custom share that outgrows the total is refused at save, not when the plan opens."""
    doc = document()
    inputs = doc["engineering"]["actions"][0]["inputs"]
    inputs[0] = {"source": "ingredient", "source_id": "temp:flour", **share,
                 "scale_mode": "custom", "custom_factor": factor}
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        headers = {"Authorization": "Bearer " + token}
        saved = client.post("/api/recipes", headers=headers, json={"operation_id": "save", "document": doc})
        if not saves:
            assert saved.status_code == 422 and "nothing is left for the remainder" in saved.text
            doc["engineering"]["complete"] = False
            saved = client.post("/api/recipes", headers=headers, json={"operation_id": "draft", "document": doc})
        assert saved.status_code == 201, saved.text
        plan = client.get(f"/api/recipes/{saved.json()['id']}/cooking-plan", headers=headers)
        assert plan.status_code == 200, plan.text
