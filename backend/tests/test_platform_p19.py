"""Cook review, stock effects, concurrency and revision feedback."""
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from platform_app.main import create_app
from tests.platform_fixtures import purge_preview, unkeyed


def setup(client):
    response = client.post("/api/register", json={"username": "alice", "password": "password123"},
                           headers={"X-Registration-Code": "fixture"})
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


def stock(client, auth, food, amount):
    if food == "olive-oil":
        mode = {"operation_id": "oil-mode", "scope": "food", "target": "food:olive-oil", "mode": "quantity"}
        preview = client.post("/api/stock/settings/preview", headers=auth, json=unkeyed(mode))
        assert preview.status_code == 200, preview.text
        setting = client.post("/api/stock/settings", headers=auth, json={**mode, "preview_digest": preview.json()["preview_digest"]})
        assert setting.status_code == 200, setting.text
    r = client.post("/api/stock/change", headers=auth, json={"operation_id": "count-" + food,
        "food_id": "food:" + food, "action": "recalibrate", "version": 0,
        "amount": amount, "unit": "g", "reason": "Count"})
    assert r.status_code == 200, r.text


def recipe(client, auth, requirements):
    lines = []
    for foods, amount in requirements:
        foods = [foods] if isinstance(foods, str) else foods
        choices = [{"food": {"flour": "Wheat flour", "olive-oil": "Olive oil"}.get(food, food),
                    "food_id": "food:" + food, "amount": {"value": amount, "unit": "g"}} for food in foods]
        lines.append({"text": amount + " g " + " or ".join(foods),
                      "interpretation": {"requirements": [{"choices": choices}]}})
    r = client.post("/api/recipes", headers=auth, json={"operation_id": "recipe",
        "document": {"title": "Cook fixture", "ingredients": lines, "steps": [{"text": "Cook."}]}})
    assert r.status_code == 201, r.text
    return r.json()


def review(client, auth, r, key):
    plan = client.get("/api/recipes/" + r["id"] + "/cooking-plan", headers=auth).json()
    response = client.post("/api/recipes/" + r["id"] + "/cook-reviews", headers=auth,
        json={"operation_id": key, "version": plan["version"], "base_revision": plan["revision_id"],
              "choices": {r["requirement_id"]: [r["choice_id"], r["food_id"]] for r in plan["stock_check"]["rows"]}})
    assert response.status_code == 201, response.text
    return response.json()


def finish(client, auth, reviewed, key, **kwargs):
    return client.post("/api/cook-records", headers=auth,
        json={"operation_id": key, "review_id": reviewed["id"], **kwargs})


def test_cook_clamps_and_retries_and_proposes_without_editing(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "1000")
        r = recipe(client, auth, [("flour", "800")])
        first = review(client, auth, r, "review1")
        second = review(client, auth, r, "review2")
        edit = {"requirement_id": first["rows"][0]["requirement_id"], "proposed_text": "750 g flour"}
        response = finish(client, auth, first, "complete1", rating=4, feedback="Less flour", edits=[edit])
        assert response.status_code == 201, response.text
        assert response.json()["effects"][0]["actual"] == "800"
        assert finish(client, auth, first, "complete1", rating=4, feedback="Less flour", edits=[edit]).json() == response.json()
        assert finish(client, auth, first, "different").status_code == 409
        later = finish(client, auth, second, "complete2")
        assert later.status_code == 201, later.text
        assert later.json()["effects"][0]["actual"] == "200"
        assert client.get("/api/stock/history/food:flour", headers=auth).json()["changes"][0]["after_value"] == "0"
        proposal = client.get("/api/cook-records/" + response.json()["id"] + "/proposal", headers=auth)
        assert proposal.status_code == 200
        assert proposal.json()["document"]["ingredients"][0]["text"] == "750 g flour"
        assert client.get("/api/recipes/" + r["id"], headers=auth).json()["revision_id"] == r["revision_id"]


def test_concurrent_completion_and_no_deduction(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "butter", "100")
        stock(client, auth, "olive-oil", "100")
        r = recipe(client, auth, [("butter", "100"), (("butter", "olive-oil"), "100")])
        first = review(client, auth, r, "review1")
        second = review(client, auth, r, "review2")
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda item: finish(client, auth, *item), [(first, "one"), (second, "two")]))
        assert all(result.status_code == 201 for result in results)
        for food in ("butter", "olive-oil"):
            rows = [e for result in results for e in result.json()["effects"] if e["food_id"] == "food:" + food]
            assert sorted(e["actual"] for e in rows) == ["0", "100"]
        third = review(client, auth, r, "review3")
        no_deduct = finish(client, auth, third, "none", deduct=False)
        assert no_deduct.status_code == 201
        assert all(e["reason"] == "Recorded without deduction" for e in no_deduct.json()["effects"])



def test_review_is_pinned_and_cancellation_is_scoped(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        other = client.post("/api/register", json={"username": "bob", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()
        other_auth = {"Authorization": "Bearer " + other["token"]}
        stock(client, auth, "butter", "100")
        r = recipe(client, auth, [("butter", "100")])
        plan = client.get("/api/recipes/" + r["id"] + "/cooking-plan", headers=auth).json()
        url = "/api/recipes/" + r["id"] + "/cook-reviews"
        wrong = {row["requirement_id"]: [row["choice_id"], "food:flour"] for row in plan["stock_check"]["rows"]}
        assert client.post(url, headers=auth, json={"operation_id": "wrong", "version": 0,
            "base_revision": r["revision_id"], "choices": wrong}).status_code == 409
        current = review(client, auth, r, "review")
        assert finish(client, other_auth, current, "other").status_code == 404
        cancel_url = "/api/cook-reviews/" + current["id"]
        assert client.delete(cancel_url, headers=other_auth).status_code == 200
        assert client.delete(cancel_url, headers=auth).json()["cancelled"]
        assert finish(client, auth, current, "after-cancel").status_code == 404
        assert client.get("/api/recipes/" + r["id"] + "/cook-records", headers=other_auth).status_code == 404


def test_failed_second_write_rolls_back_stock_and_completion(tmp_path):
    import sqlite3

    db = tmp_path / "cook.sqlite"
    with TestClient(create_app(db, "fixture"), raise_server_exceptions=False) as client:
        auth = setup(client)
        stock(client, auth, "butter", "100")
        stock(client, auth, "flour", "100")
        r = recipe(client, auth, [("butter", "100"), ("flour", "100")])
        current = review(client, auth, r, "review")
        with sqlite3.connect(db) as c:
            c.execute("""CREATE TRIGGER fail_cook BEFORE INSERT ON cook_records
                BEGIN SELECT RAISE(ABORT,'fixture failure'); END""")
        assert finish(client, auth, current, "complete").status_code == 500
        for food in ("butter", "flour"):
            assert client.get("/api/stock/history/food:" + food, headers=auth).json()["changes"][0]["after_value"] == "100"
        assert client.get("/api/recipes/" + r["id"] + "/cook-records", headers=auth).json()["cook_records"] == []
        with sqlite3.connect(db) as c:
            c.execute("DROP TRIGGER fail_cook")
        result = finish(client, auth, current, "complete")
        assert result.status_code == 201, result.text
        assert finish(client, auth, current, "complete").json() == result.json()
        with sqlite3.connect(db) as c:
            assert c.execute("SELECT COUNT(*) FROM observations WHERE operation_id='complete'").fetchone()[0] == 3


def test_pinned_measurement_evidence_survives_correction_and_backup(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore

    db = tmp_path / "cook.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "1000")
        evidence = {"operation_id": "measure", "food": "Wheat flour", "food_id": "food:flour",
            "convention": "metric", "context": "level", "source": "scale",
            "from_amount": {"value": "1", "unit": "cup"}, "to_amount": {"value": "120", "unit": "g"},
            "certainty": "exact", "provenance": "measured"}
        saved = client.post("/api/measurements/evidence", headers=auth, json=evidence)
        assert saved.status_code == 200, saved.text
        response = client.post("/api/recipes", headers=auth, json={"operation_id": "cup-recipe",
            "document": {"title": "Cup fixture", "convention": "metric", "ingredients": [
                {"text": "1 cup wheat flour", "interpretation": {"requirements": [{"choices": [
                    {"food": "Wheat flour", "food_id": "food:flour", "amount": {"value": "1", "unit": "cup"}}]}]}}],
                "steps": [{"text": "Mix."}]}})
        assert response.status_code == 201, response.text
        r = response.json()
        plan_url = "/api/recipes/" + r["id"] + "/cooking-plan"
        plan = client.get(plan_url, headers=auth).json()
        for selection in plan["selections"].values():
            selection["measurement_context"] = "level"
        saved_plan = client.put(plan_url, headers=auth, json={"operation_id": "plan",
            "version": 0, "base_revision": plan["revision_id"], "scale": "1", "checked": [], "component_choices": [],
            "selections": plan["selections"]})
        assert saved_plan.status_code == 200, saved_plan.text
        current = review(client, auth, r, "review")
        correction = client.post("/api/measurements/evidence", headers=auth, json={**evidence,
            "operation_id": "correct", "supersedes": saved.json()["id"],
            "to_amount": {"value": "150", "unit": "g"}})
        assert correction.status_code == 200, correction.text
        result = finish(client, auth, current, "complete", feedback="Measured before correction")
        assert result.status_code == 201, result.text
        assert result.json()["effects"][0]["actual"] == "120"
        change = result.json()["effects"][0]["changes"][0]
        assert saved.json()["id"] in str(change["conversion"]["evidence"])
        backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    with TestClient(create_app(restored, "fixture")) as client:
        auth = {"Authorization": "Bearer " + client.post("/api/login", json={
            "username": "alice", "password": "password123"}).json()["token"]}
        history = client.get("/api/recipes/" + r["id"] + "/cook-records", headers=auth).json()["cook_records"]
        assert history[0]["feedback"] == "Measured before correction"
        assert history[0]["plan"]["revision_id"] == r["revision_id"]
        assert history[0]["effects"][0]["changes"][0]["conversion"]["evidence"]



def test_optional_does_not_consume_mandatory_stock(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "100")
        lines = [{"text": "100 g wheat flour", "optional": optional, "interpretation": {"requirements": [
            {"choices": [{"food": "Wheat flour", "food_id": "food:flour",
                          "amount": {"value": "100", "unit": "g"}}]}]}} for optional in (True, False)]
        response = client.post("/api/recipes", headers=auth, json={"operation_id": "recipe",
            "document": {"title": "Priority", "ingredients": lines, "steps": [{"text": "Mix."}]}})
        assert response.status_code == 201, response.text
        current = review(client, auth, response.json(), "review")
        result = finish(client, auth, current, "complete")
        assert result.status_code == 201, result.text
        amounts = {e["requirement_id"]: e["actual"] for e in result.json()["effects"]}
        assert amounts[current["rows"][0]["requirement_id"]] == "0"
        assert amounts[current["rows"][1]["requirement_id"]] == "100"


def test_estimate_requires_approval_and_marks_stock_uncertain(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "1000")
        response = client.post("/api/recipes", headers=auth, json={"operation_id": "recipe",
            "document": {"title": "Estimate", "ingredients": [{"text": "About 100 g wheat flour",
                "interpretation": {"requirements": [{"choices": [{"food": "Wheat flour", "food_id": "food:flour",
                    "amount": {"value": "100", "unit": "g", "approximate": True}}]}]}}],
                "steps": [{"text": "Mix."}]}})
        assert response.status_code == 201, response.text
        first = review(client, auth, response.json(), "review1")
        skipped = finish(client, auth, first, "skip")
        assert skipped.json()["effects"][0]["reason"] == "Estimate not approved"
        second = review(client, auth, response.json(), "review2")
        approved = finish(client, auth, second, "approve", edits=[{
            "requirement_id": second["rows"][0]["requirement_id"], "accept_estimate": True}])
        assert approved.status_code == 201, approved.text
        change = client.get("/api/stock/history/food:flour", headers=auth).json()["changes"][0]
        assert change["after_value"] == "900" and change["estimated"]



def test_stock_becoming_estimated_requires_approval_and_records_certainty(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "1000")
        r = recipe(client, auth, [("flour", "100")])
        first = review(client, auth, r, "review1")
        second = review(client, auth, r, "review2")
        changed = client.post("/api/stock/change", headers=auth, json={"operation_id": "estimate",
            "food_id": "food:flour", "action": "recalibrate", "version": 1,
            "unit": "g", "amount": "900", "estimated": True, "reason": "Approximate count"})
        assert changed.status_code == 200
        skipped = finish(client, auth, first, "skip")
        assert skipped.json()["effects"][0]["reason"] == "Current stock is estimated; approval required"
        accepted = finish(client, auth, second, "accept", edits=[{
            "requirement_id": second["rows"][0]["requirement_id"], "accept_estimate": True}])
        assert accepted.status_code == 201, accepted.text
        assert accepted.json()["effects"][0]["changes"][0]["estimated"]
        assert client.get("/api/stock/history/food:flour", headers=auth).json()["changes"][0]["estimated"]


def test_pending_reviews_resume_only_for_owner_and_disappear_after_completion(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        other = client.post("/api/register", json={"username": "bob", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()
        other_auth = {"Authorization": "Bearer " + other["token"]}
        stock(client, auth, "flour", "100")
        r = recipe(client, auth, [("flour", "100")])
        current = review(client, auth, r, "review")
        path = "/api/recipes/" + r["id"] + "/cook-reviews"
        assert client.get(path, headers=auth).json()["cook_reviews"] == [current]
        assert client.get(path, headers=other_auth).status_code == 404
        assert finish(client, auth, current, "complete").status_code == 201
        assert client.get(path, headers=auth).json()["cook_reviews"] == []


def test_cancelled_review_replay_returns_review_specific_410(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "100")
        r = recipe(client, auth, [("flour", "100")])
        current = review(client, auth, r, "review-key")
        assert client.delete("/api/cook-reviews/" + current["id"], headers=auth).json()["cancelled"]
        plan = client.get("/api/recipes/" + r["id"] + "/cooking-plan", headers=auth).json()
        replay = client.post("/api/recipes/" + r["id"] + "/cook-reviews", headers=auth,
            json={"operation_id": "review-key", "version": plan["version"], "base_revision": plan["revision_id"],
                  "choices": {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in plan["stock_check"]["rows"]}})
        assert replay.status_code == 410
        assert replay.json()["detail"]["message"] == "This cook review was cancelled"


def test_pending_review_and_completed_cook_block_purge(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "100")
        r = recipe(client, auth, [("flour", "100")])
        current = review(client, auth, r, "review")
        archived = client.post("/api/recipes/" + r["id"] + "/archive", headers=auth,
            json={"operation_id": "arch", "base_revision": r["revision_id"]})
        assert archived.status_code == 200
        deps = purge_preview(client, "/api/recipes/" + r["id"], headers=auth)
        assert deps["dependent_cook_review_count"] == 1
        blocked = client.post("/api/recipes/" + r["id"] + "/purge", headers=auth,
            json={"operation_id": "purge1", "base_revision": r["revision_id"], "preview_digest": deps["preview_digest"]})
        assert blocked.status_code == 409
        assert "cook reviews" in blocked.json()["detail"]["message"]
        completed = finish(client, auth, current, "complete")
        assert completed.status_code == 201
        deps_after = purge_preview(client, "/api/recipes/" + r["id"], headers=auth)
        assert "dependent_cook_review_count" not in deps_after
        assert deps_after["dependent_cook_record_count"] == 1
        blocked_after = client.post("/api/recipes/" + r["id"] + "/purge", headers=auth,
            json={"operation_id": "purge2", "base_revision": r["revision_id"], "preview_digest": deps_after["preview_digest"]})
        assert blocked_after.status_code == 409


def test_empty_amount_rejected_and_edits_and_observation_fidelity(tmp_path):
    import json
    import sqlite3

    db = tmp_path / "cook.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = setup(client)
        other = client.post("/api/register", json={"username": "bob", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()
        other_auth = {"Authorization": "Bearer " + other["token"]}
        stock(client, auth, "olive-oil", "100")
        r = recipe(client, auth, [(("butter", "olive-oil"), "100")])
        current = review(client, auth, r, "review1")
        req_id = current["rows"][0]["requirement_id"]
        assert finish(client, auth, current, "blank", edits=[{"requirement_id": req_id, "amount": ""}]).status_code == 422
        done = finish(client, auth, current, "override", discrepancies="Used oil", retained="Saved 20 g",
                      edits=[{"requirement_id": req_id, "amount": "80", "note": "Less oil"}])
        assert done.status_code == 201, done.text
        effect = done.json()["effects"][0]
        assert effect["actual"] == "80" and effect["note"] == "Less oil"
        assert effect["changes"][0]["before"] == "100" and effect["changes"][0]["after"] == "20"
        assert done.json()["discrepancies"] == "Used oil" and done.json()["retained"] == "Saved 20 g"
        assert client.get("/api/cook-records/" + done.json()["id"] + "/proposal", headers=other_auth).status_code == 404
        with sqlite3.connect(db) as c:
            envelopes = [json.loads(row[0]) for row in c.execute(
                "SELECT envelope FROM observations WHERE operation_id='override' AND event_key LIKE 'cook.consume.%'"
            ).fetchall()]
        assert len(envelopes) == 1
        assert envelopes[0]["suggestion"] == "food:butter"
        assert envelopes[0]["alternatives"] == ["food:olive-oil"]
        assert envelopes[0]["choice"] == "deliberate"
        second = review(client, auth, r, "review2")
        assert finish(client, auth, second, "nod", deduct=False).status_code == 201
        with sqlite3.connect(db) as c:
            nod_env = json.loads(c.execute(
                "SELECT envelope FROM observations WHERE operation_id='nod' AND event_key LIKE 'cook.consume.%'"
            ).fetchone()[0])
        assert nod_env["choice"] == "deliberate"

