"""Learning replay, controls and isolation through the authenticated platform API."""
import json
import sqlite3
import uuid

from fastapi.testclient import TestClient

from platform_app.main import create_app


def op():
    return uuid.uuid4().hex


def register(client, name="alice"):
    response = client.post("/api/register", json={"username": name, "password": "password123"},
                           headers={"X-Registration-Code": "fixture"})
    assert response.status_code == 201, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def onion_recipe(client, auth, food="onion"):
    response = client.post("/api/recipes", headers=auth, json={
        "operation_id": op(), "document": {"title": "Onion soup",
        "ingredients": [{"text": food, "interpretation": {"requirements": [{"choices": [{
            "food": food.replace("-", " ").title(), "food_id": "food:" + food,
            "amount": {"value": "1", "unit": "unit"}}]}]}}],
        "steps": [{"text": "Cook."}]}})
    assert response.status_code == 201, response.text
    return response.json()


def historical_choice(db, username, recipe, selected, available, *, choice="deliberate", version=1, time="2026-01-01T00:00:00+00:00"):
    """Insert an earlier ticket's observation as a historical fixture."""
    requirement = recipe["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    choice_id = requirement["choices"][0]["id"]
    with sqlite3.connect(db) as c:
        actor, household = c.execute("SELECT id, household_id FROM users WHERE username=?", (username,)).fetchone()
        event = {"version": version, "actor_id": actor, "household_id": household,
                 "time": time, "action": "cook.choice",
                 "source": recipe["id"], "revision": recipe["revision_id"],
                 "suggestion": choice_id, "alternatives": None if available is None else [choice_id],
                 "result": json.dumps({"choice": choice_id, "stock_food_id": selected,
                                       "available_foods": available}), "choice": choice}
        c.execute("INSERT INTO observations VALUES (?, ?, ?, ?, ?, ?)",
                  (op(), household, actor, op(), "cook.choice." + requirement["id"], json.dumps(event)))


def replay(client, auth, capability="food.choice", version=1):
    response = client.post("/api/learning/replay", headers=auth, json={
        "operation_id": op(), "capability": capability, "version": version})
    assert response.status_code == 200, response.text
    return response.json()


def test_historical_evidence_uses_captured_availability(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        historical_choice(db, "alice", recipe, "food:yellow-onion", ["food:yellow-onion"])
        historical_choice(db, "alice", recipe, "food:red-onion", None)
        historical_choice(db, "alice", recipe, "food:red-onion", [])
        # Current stock and defaults cannot fill in missing historical alternatives.
        response = client.post("/api/stock/change", headers=auth, json={
            "operation_id": op(), "food_id": "food:red-onion", "action": "recalibrate",
            "expected_version": 0, "amount": "10", "unit": "unit", "reason": "Count"})
        assert response.status_code == 200, response.text
        run = replay(client, auth)
        assert run["score"]["constrained"] == 1
        assert run["score"]["unknown"] == 2
        assert run["preferences"] == []
def test_onion_replay_is_chronological_and_stock_constrained(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        for selected in ["food:yellow-onion", "food:yellow-onion",
                         "food:red-onion", "food:yellow-onion"]:
            historical_choice(db, "alice", recipe, selected, available)
        result = replay(client, auth)
        assert result["score"]["scored"] == 4
        assert result["score"]["abstained"] == 2
        assert result["score"]["correct"] == 1
        assert result["score"]["overrides"] == 1
        assert result["score"]["baseline_scored"] == 0
        assert result["score"]["baseline_abstained"] == 4
        assert result["preferences"][0]["subject"] == "food:onion"
        assert result["preferences"][0]["value"] == "food:yellow-onion"
def test_evidence_weights_and_unknown_versions(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        for kind in ["automatic", "passive", "deliberate"]:
            historical_choice(db, "alice", recipe, "food:yellow-onion", available, choice=kind)
        historical_choice(db, "alice", recipe, "food:red-onion", available, version=2)
        result = replay(client, auth)
        assert result["score"]["automatic"] == 1
        assert result["score"]["invalid"] == 1
        assert result["preferences"][0]["counts"] == {"deliberate": 1, "passive": 1}
        assert result["preferences"][0]["value"] is None
def test_rule_versions_thresholds_and_decay(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        historical_choice(db, "alice", recipe, "food:red-onion", available,
                          time="2026-07-20T00:00:00+00:00")
        response = client.post("/api/learning/rules", headers=auth, json={
            "operation_id": op(), "capability": "food.choice",
            "rule": {"minimum_deliberate": 4, "half_life_days": 30}})
        assert response.status_code == 200, response.text
        assert response.json()["version"] == 2
        result = replay(client, auth, version=2)
        assert result["preferences"][0]["value"] is None
        assert result["preferences"][0]["confidence"] > 0.95
        assert client.post("/api/learning/rules", headers=auth, json={
            "operation_id": op(), "capability": "food.choice",
            "rule": {"passive_weight": 1}}).status_code == 422
def post(client, auth, path, **data):
    return client.post("/api/learning/" + path, headers=auth, json={"operation_id": op(), **data})


def test_candidate_replay_activation_and_rollback(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        version = post(client, auth, "rules", capability="food.choice",
                       rule={"minimum_deliberate": 1}).json()["version"]
        candidate = replay(client, auth, version=version)
        assert candidate["comparison"]["active_version"] == 1
        assert candidate["preferences"][0]["value"] == "food:yellow-onion"
        assert post(client, auth, "activate", run_id=candidate["id"]).status_code == 200
        assert client.get("/api/learning", headers=auth).json()["food.choice"]["active_version"] == 2
        stale = replay(client, auth, version=1)
        historical_choice(db, "alice", recipe, "food:red-onion", available)
        assert post(client, auth, "activate", run_id=stale["id"]).status_code == 409
        rollback = replay(client, auth, version=1)
        assert post(client, auth, "activate", run_id=rollback["id"]).status_code == 200
        assert client.get("/api/learning", headers=auth).json()["food.choice"]["active_version"] == 1
def test_reset_survives_rule_changes(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        onion = onion_recipe(client, auth)
        butter = onion_recipe(client, auth, "butter")
        onions = ["food:yellow-onion", "food:red-onion"]
        butter_options = ["food:butter", "food:unsalted-butter"]
        for _ in range(2):
            historical_choice(db, "alice", onion, "food:yellow-onion", onions)
            historical_choice(db, "alice", butter, "food:unsalted-butter", butter_options)
        previous = replay(client, auth)
        assert len(previous["preferences"]) == 2
        assert post(client, auth, "reset", capability="food.choice", subject="food:onion").status_code == 200
        version = post(client, auth, "rules", capability="food.choice",
                       rule={"minimum_deliberate": 1}).json()["version"]
        rebuilt = replay(client, auth, version=version)
        assert [p["subject"] for p in rebuilt["preferences"]] == ["food:butter"]
        assert rebuilt["score"]["reset_excluded"] == 2
        assert post(client, auth, "activate", run_id=previous["id"]).status_code == 409
        historical_choice(db, "alice", onion, "food:red-onion", onions)
        after = replay(client, auth, version=version)
        assert next(p for p in after["preferences"] if p["subject"] == "food:onion")["value"] == "food:red-onion"
def test_disable_excludes_events_during_disabled_period(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        assert post(client, auth, "control", capability="food.choice", enabled=False).status_code == 200
        assert client.get("/api/learning", headers=auth).json()["food.choice"]["enabled"] is False
        assert post(client, auth, "replay", capability="food.choice", version=1).status_code == 409
        historical_choice(db, "alice", recipe, "food:red-onion", available)
        assert post(client, auth, "control", capability="food.choice", enabled=True).status_code == 200
        rebuilt = replay(client, auth)
        assert rebuilt["score"]["disabled_excluded"] == 1
        assert rebuilt["preferences"][0]["counts"]["deliberate"] == 2
        assert rebuilt["preferences"][0]["value"] == "food:yellow-onion"
def explain(client, auth, capability, subject, available=None, explicit=None):
    params = [("capability", capability), ("subject", subject)]
    params += [("available", item) for item in available or []]
    if explicit is not None:
        params.append(("explicit", explicit))
    response = client.get("/api/learning/explain", headers=auth, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_explicit_choices_and_category_overrides_win(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        chosen = explain(client, auth, "food.choice", "food:onion", available, explicit="food:red-onion")
        assert (chosen["value"], chosen["origin"]) == ("food:red-onion", "explicit")
        named = explain(client, auth, "food.choice", "food:red-onion", available)
        assert named["value"] != "food:yellow-onion"
        for scope, target, mode in [("category", "category:produce", "presence"),
                                    ("food", "food:onion", "quantity")]:
            body = {"operation_id": op(), "scope": scope, "target": target, "mode": mode}
            preview = client.post("/api/stock/settings/preview", headers=auth, json=body).json()
            response = client.post("/api/stock/settings", headers=auth,
                                   json={**body, "preview_token": preview["token"]})
            assert response.status_code == 200, response.text
        tracking = explain(client, auth, "stock.tracking", "food:onion")
        assert (tracking["value"], tracking["origin"]) == ("quantity", "explicit_food")
        tracking = explain(client, auth, "stock.tracking", "food:red-onion")
        assert (tracking["value"], tracking["origin"]) == ("presence", "explicit_category")


def test_personal_learning_is_isolated_between_household_members(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        alice = register(client)
        bob = register(client, "bob")
        with sqlite3.connect(db) as c:
            c.execute("UPDATE users SET household_id=(SELECT household_id FROM users WHERE username='alice') "
                      "WHERE username='bob'")
        recipe = onion_recipe(client, alice)
        available = ["food:yellow-onion", "food:red-onion"]
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        assert explain(client, alice, "food.choice", "food:onion", available)["value"] == "food:yellow-onion"
        assert explain(client, bob, "food.choice", "food:onion", available)["value"] is None
        assert post(client, bob, "reset", capability="food.choice", subject="food:onion").status_code == 200
        assert explain(client, alice, "food.choice", "food:onion", available)["value"] == "food:yellow-onion"
def test_explanation_and_manual_override(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        learned = explain(client, auth, "food.choice", "food:onion", available)
        assert learned["origin"] == "learned"
        assert learned["counts"]["deliberate"] == 2 and learned["reason"]
        response = post(client, auth, "override", capability="food.choice",
                        subject="food:onion", value="food:red-onion")
        assert response.status_code == 200, response.text
        assert explain(client, auth, "food.choice", "food:onion", available)["origin"] == "manual"
        assert explain(client, auth, "food.choice", "food:onion", available,
                       explicit="food:yellow-onion")["origin"] == "explicit"
        assert post(client, auth, "control", capability="food.choice", enabled=False).status_code == 200
        assert explain(client, auth, "food.choice", "food:onion", available)["value"] == "food:red-onion"
        assert post(client, auth, "override", capability="food.choice",
                    subject="food:onion", value=None).status_code == 200
        assert explain(client, auth, "food.choice", "food:onion", available)["origin"] != "learned"
        assert post(client, auth, "override", capability="food.choice",
                    subject="food:red-onion", value="food:yellow-onion").status_code == 422
def test_export_delete_and_retry_are_scoped(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        alice = register(client)
        bob = register(client, "bob")
        with sqlite3.connect(db) as c:
            c.execute("UPDATE users SET household_id=(SELECT household_id FROM users WHERE username='alice') "
                      "WHERE username='bob'")
        recipe = onion_recipe(client, alice)
        available = ["food:yellow-onion", "food:red-onion"]
        historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        historical_choice(db, "bob", recipe, "food:red-onion", available)
        exported = client.get("/api/learning/export", headers=alice,
                              params={"capability": "food.choice"}).json()
        assert len(exported["observations"]) == 1
        assert exported["observations"][0]["result"].find("food:yellow-onion") >= 0
        payload = {"operation_id": op(), "capability": "food.choice", "subject": "food:onion"}
        first = client.post("/api/learning/delete", headers=alice, json=payload)
        assert first.status_code == 200, first.text
        assert first.json()["deleted"] == 1
        assert client.post("/api/learning/delete", headers=alice, json=payload).json() == first.json()
        assert client.post("/api/learning/delete", headers=alice,
                           json={**payload, "subject": "food:butter"}).status_code == 409
        assert client.get("/api/learning/export", headers=alice,
                          params={"capability": "food.choice"}).json()["observations"] == []
        assert len(client.get("/api/learning/export", headers=bob,
                              params={"capability": "food.choice"}).json()["observations"]) == 1
        assert client.get("/api/recipes/" + recipe["id"], headers=alice).status_code == 200
def test_replay_does_not_change_household_records(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        for version, size in enumerate(["500", "1000", "500"]):
            response = client.post("/api/groceries/purchase-defaults", headers=auth, json={
                "operation_id": op(), "food_id": "food:flour", "unit": "g",
                "size": size, "version": version})
            assert response.status_code == 200, response.text
        for mode in ["metric", "us", "metric"]:
            response = client.post("/api/preferences/display", headers=auth, json={
                "operation_id": op(), "mode": mode})
            assert response.status_code == 200, response.text
        before = client.get("/api/stock?view=all", headers=auth).json()
        purchase = replay(client, auth, "purchase.size")
        assert purchase["preferences"][0]["value"] == "500"
        assert purchase["preferences"][0]["counts"]["deliberate"] == 3
        display = replay(client, auth, "display.personal_units")
        assert display["preferences"][0]["value"] == "metric"
        assert client.get("/api/preferences/display", headers=auth).json()["mode"] == "metric"
        assert client.get("/api/stock?view=all", headers=auth).json() == before
        assert client.get("/api/recipes/" + recipe["id"], headers=auth).json()["revision_id"] == recipe["revision_id"]
def test_optional_and_accounting_scopes_are_separate(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        response = client.post("/api/recipes", headers=auth, json={"operation_id": op(),
            "document": {"title": "Optional onion", "ingredients": [{"text": "Onion, optional",
            "interpretation": {"requirements": [{"optional": True, "choices": [{"food": "Onion",
            "food_id": "food:onion", "amount": {"value": "1", "unit": "unit"}}]}]}}],
            "steps": [{"text": "Cook."}]}})
        assert response.status_code == 201, response.text
        recipe = response.json()
        url = "/api/recipes/" + recipe["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        req = next(iter(plan["selections"]))
        for included in [False, True, False]:
            selections = plan["selections"]
            selections[req].update(included=included, inclusion_explicit=True)
            response = client.put(url, headers=auth, json={"operation_id": op(),
                "revision_id": recipe["revision_id"], "version": plan["version"], "scale": "1",
                "selections": selections})
            assert response.status_code == 200, response.text
            plan = response.json()
        optional = replay(client, auth, "cook.optional")
        assert optional["preferences"][0]["value"] == "omit"
        for state, unit in [("sifted", "g"), ("packed", "cup"), ("sifted", "g")]:
            response = client.post("/api/measurements/accounting", headers=auth, json={
                "operation_id": op(), "food": "Wheat flour", "food_id": "food:flour",
                "state": state, "basis": "consumption", "unit": unit})
            assert response.status_code == 200, response.text
        accounting = replay(client, auth, "measurement.accounting")
        assert len(accounting["preferences"]) == 2
        sifted = next(p for p in accounting["preferences"] if "sifted" in p["subject"])
        assert sifted["value"] == "g" and sifted["counts"]["deliberate"] == 2
def test_learning_requires_auth_and_isolates_households(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        alice = register(client)
        bob = register(client, "bob")
        recipe = onion_recipe(client, alice)
        historical_choice(db, "alice", recipe, "food:yellow-onion",
                          ["food:yellow-onion", "food:red-onion"])
        run = replay(client, alice)
        assert client.get("/api/learning").status_code == 401
        assert client.get("/api/learning/export", params={"capability": "food.choice"}).status_code == 401
        assert post(client, bob, "activate", run_id=run["id"]).status_code == 404
        assert client.get("/api/learning/export", headers=bob,
                          params={"capability": "food.choice"}).json()["observations"] == []
        assert post(client, bob, "reset", capability="cook.optional",
                    subject='optional:["' + recipe["id"] + '","missing"]').status_code == 404


def test_failed_activation_rolls_back(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture"), raise_server_exceptions=False) as client:
        auth = register(client)
        version = post(client, auth, "rules", capability="food.choice",
                       rule={"minimum_deliberate": 1}).json()["version"]
        run = replay(client, auth, version=version)
        with sqlite3.connect(db) as c:
            c.execute("""CREATE TRIGGER fail_activation BEFORE INSERT ON learning_state
                BEGIN SELECT RAISE(ABORT,'fixture failure'); END""")
        payload = {"operation_id": op(), "run_id": run["id"]}
        assert client.post("/api/learning/activate", headers=auth, json=payload).status_code == 500
        assert client.get("/api/learning", headers=auth).json()["food.choice"]["active_version"] == 1
        with sqlite3.connect(db) as c:
            c.execute("DROP TRIGGER fail_activation")
        assert client.post("/api/learning/activate", headers=auth, json=payload).status_code == 200
def test_learning_survives_staged_restore(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore

    db = tmp_path / "learning.sqlite"
    app = create_app(db, "fixture")
    with TestClient(app) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        historical_choice(db, "alice", recipe, "food:yellow-onion", available)
    app.state.engine.dispose()
    # Recreate the pre-P25 schema around retained historical observations.
    with sqlite3.connect(db) as c:
        c.execute("DROP TRIGGER order_learning_observation")
        for table in ["learning_operations", "learning_invalidations", "learning_overrides", "learning_disabled", "learning_resets",
                      "learning_runs", "learning_state", "learning_rules", "learning_observation_order"]:
            c.execute("DROP TABLE " + table)
        c.execute("DROP TABLE conversions")
        c.execute("DROP TABLE household_measurement_settings")
        c.execute("DROP TABLE IF EXISTS recipe_view_overrides")
        c.execute("DROP TABLE IF EXISTS recipe_view_preferences")
        c.execute("DROP TABLE owned_job_grants")
        c.execute("DROP TABLE owned_jobs")
        c.execute("UPDATE platform_version SET version=12")
    app = create_app(db, "fixture")
    with TestClient(app) as client:
        auth = {"Authorization": "Bearer " + client.post("/api/login", json={
            "username": "alice", "password": "password123"}).json()["token"]}
        assert replay(client, auth)["score"]["constrained"] == 0
        assert post(client, auth, "reset", capability="food.choice", subject="food:onion").status_code == 200
        assert replay(client, auth)["score"]["reset_excluded"] == 1
        version = post(client, auth, "rules", capability="food.choice",
                       rule={"minimum_deliberate": 1}).json()["version"]
        candidate = replay(client, auth, version=version)
        assert post(client, auth, "activate", run_id=candidate["id"]).status_code == 200
        assert post(client, auth, "control", capability="food.choice", enabled=False).status_code == 200
    app.state.engine.dispose()
    backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    info = stage_restore(backup["manifest_path"], restored)
    assert info["platform_db_version"] == 17
    with TestClient(create_app(restored, "fixture")) as client:
        auth = {"Authorization": "Bearer " + client.post("/api/login", json={
            "username": "alice", "password": "password123"}).json()["token"]}
        state = client.get("/api/learning", headers=auth).json()["food.choice"]
        assert state["active_version"] == 2 and state["enabled"] is False
        assert post(client, auth, "control", capability="food.choice", enabled=True).status_code == 200
        assert replay(client, auth, version=2)["score"]["reset_excluded"] == 1

def test_explanations_respect_saved_defaults_and_disabled_learning(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        client.post("/api/preferences/display", headers=auth, json={"operation_id": op(), "mode": "metric"})
        personal = explain(client, auth, "display.personal_units", "personal.units")
        assert (personal["value"], personal["origin"]) == ("metric", "explicit_personal")
        client.post("/api/groceries/purchase-defaults", headers=auth, json={
            "operation_id": op(), "food_id": "food:flour", "unit": "g", "size": "500", "version": 0})
        purchase = explain(client, auth, "purchase.size", 'purchase:["food:flour","g","",""]')
        assert (purchase["value"], purchase["origin"]) == ("500", "explicit_household")
        client.post("/api/measurements/accounting", headers=auth, json={"operation_id": op(),
            "food": "Wheat flour", "food_id": "food:flour", "state": "sifted",
            "basis": "consumption", "unit": "g"})
        accounting = explain(client, auth, "measurement.accounting",
                             'accounting:["id:food:flour","sifted","consumption"]')
        assert (accounting["value"], accounting["origin"]) == ("g", "explicit_household")
        assert post(client, auth, "control", capability="display.personal_units", enabled=False).status_code == 200
        assert explain(client, auth, "display.personal_units", "personal.units")["value"] == "metric"
def test_preferences_list_includes_versions_and_reset_scopes(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        available = ["food:yellow-onion", "food:red-onion"]
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:yellow-onion", available)
        result = client.get("/api/learning/preferences", headers=auth,
                            params={"capability": "food.choice"})
        assert result.status_code == 200, result.text
        data = result.json()
        assert data["versions"][0]["version"] == 1
        assert data["preferences"][0]["candidate"] == "food:yellow-onion"
        post(client, auth, "reset", capability="food.choice", subject="food:onion")
        data = client.get("/api/learning/preferences", headers=auth,
                          params={"capability": "food.choice"}).json()
        assert data["preferences"][0]["subject"] == "food:onion"
        assert data["preferences"][0]["candidate"] is None
def test_category_learning_remains_visible_after_inheriting(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        for mode in ("presence", "presence", None):
            body = {"operation_id": op(), "scope": "category", "target": "category:produce", "mode": mode}
            preview = client.post("/api/stock/settings/preview", headers=auth, json=body).json()
            response = client.post("/api/stock/settings", headers=auth, json={**body, "preview_token": preview["token"]})
            assert response.status_code == 200, response.text
        tracking = explain(client, auth, "stock.tracking", "food:red-onion")
        assert (tracking["value"], tracking["origin"]) == ("presence", "learned_category")
        preferences = client.get("/api/learning/preferences", headers=auth,
                                 params={"capability": "stock.tracking"}).json()["preferences"]
        assert any(p["subject"] == "category:produce" and p["value"] == "presence" for p in preferences)


def test_unavailable_manual_choice_remains_explicit(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        options = ["food:yellow-onion", "food:red-onion"]
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:yellow-onion", options)
        assert post(client, auth, "override", capability="food.choice",
                    subject="food:onion", value="food:red-onion").status_code == 200
        result = explain(client, auth, "food.choice", "food:onion", ["food:yellow-onion"])
        assert (result["value"], result["origin"], result["available"]) == ("food:red-onion", "manual", False)


def test_author_alternatives_do_not_become_generic_food_preferences(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        response = client.post("/api/recipes", headers=auth, json={
            "operation_id": op(), "document": {"title": "Fat",
            "ingredients": [{"text": "butter or olive oil", "interpretation": {"requirements": [{"choices": [
                {"food": "Butter", "food_id": "food:butter", "amount": {"value": "1", "unit": "unit"}},
                {"food": "Olive oil", "food_id": "food:olive-oil", "amount": {"value": "1", "unit": "unit"}}
            ]}]}}], "steps": [{"text": "Cook."}]}})
        assert response.status_code == 201, response.text
        recipe = response.json()
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:olive-oil", ["food:butter", "food:olive-oil"])
        assert replay(client, auth)["preferences"] == []


def test_passive_weight_cannot_exceed_deliberate_weight(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        response = post(client, auth, "rules", capability="food.choice",
                        rule={"deliberate_weight": 0.1, "passive_weight": 0.5})
        assert response.status_code == 422
def test_approved_alias_learning_is_contextual(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        alias = client.post("/api/catalog/foods/food:garlic/aliases", headers=auth,
                            json={"operation_id": op(), "name": "Plot garlic"})
        assert alias.status_code == 201, alias.text
        for _ in range(2):
            response = client.post("/api/recipes", headers=auth, json={
                "operation_id": op(), "document": {"title": "Garlic",
                "ingredients": [{"text": "Plot garlic", "interpretation": {"requirements": [{"choices": [{
                    "food": "Plot garlic", "food_id": "food:garlic", "amount": {"value": "1", "unit": "unit"},
                    "selection_evidence": {"suggestion": "food:jarred-garlic",
                                           "alternatives": ["food:garlic", "food:jarred-garlic"]}}]}]}}]}})
            assert response.status_code == 201, response.text
        run = replay(client, auth, "food.identity")
        assert len(run["preferences"]) == 1
        pref = run["preferences"][0]
        assert json.loads(pref["subject"].removeprefix("identity:")) == ["plot garlic", "fresh"]
        assert pref["value"] == "food:garlic"
        assert explain(client, auth, "food.identity", pref["subject"])["origin"] == "suggested"
        assert post(client, auth, "reset", capability="food.identity", subject=pref["subject"]).status_code == 200
        assert replay(client, auth, "food.identity")["preferences"] == []


def test_substitution_learning_suggests_without_creating_equivalence(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        relation = client.post("/api/catalog/foods/food:garlic-powder/relations", headers=auth, json={
            "operation_id": op(), "target_id": "food:garlic", "kind": "substitute", "note": "Ratio",
            "quantity_factor": "1/8", "requested_unit": "clove", "substitute_unit": "tsp"})
        assert relation.status_code == 201, relation.text
        for _ in range(2):
            interpretation = client.post("/api/ingredients/interpret", headers=auth, json={"text": "2 cloves garlic"}).json()
            choice = interpretation["requirements"][0]["choices"][0]
            choice.update(food="Garlic powder", food_id="food:garlic-powder",
                          substitution={"relation_id": relation.json()["id"], "requested_food": "Garlic",
                                        "quantity_factor": "1/8", "requested_amount": {
                                            "kind": "measured", "value": "2", "unit": "clove"}},
                          selection_evidence={"suggestion": "food:garlic",
                                              "alternatives": ["food:garlic", "food:garlic-powder"]})
            choice["amount"] = {"kind": "measured", "value": "1/4", "unit": "tsp"}
            response = client.post("/api/recipes", headers=auth, json={"operation_id": op(), "document": {
                "title": "Soup", "ingredients": [{"text": "2 cloves garlic", "interpretation": interpretation}]}})
            assert response.status_code == 201, response.text
        pref = replay(client, auth, "food.substitution")["preferences"][0]
        assert (pref["subject"], pref["value"]) == ("food:garlic", "food:garlic-powder")
        result = explain(client, auth, "food.substitution", "food:garlic")
        assert result["origin"] == "suggested" and result["requires_confirmation"] is True
        assert explain(client, auth, "food.choice", "food:garlic")["value"] == "food:garlic"
def test_only_comparable_actual_measurements_inform_estimates(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        data = {"food": "Wheat flour", "food_id": "food:flour", "state": "sifted", "form": "",
                "convention": "metric", "basis": "consumption", "context": "level", "source": "scale",
                "from_amount": {"value": "1", "unit": "cup"}, "to_amount": {"value": "125", "unit": "g"},
                "certainty": "exact", "provenance": "measured"}
        def measure(**changes):
            response = client.post("/api/measurements/evidence", headers=auth, json={
                **data, **changes, "operation_id": op()})
            assert response.status_code == 200, response.text
            return response.json()["id"]
        first = measure()
        measure(from_amount={"value": "250", "unit": "ml"})
        measure(state="packed")
        measure(provenance="accepted_estimate", certainty="estimated")
        measure(provenance="reviewed_reference")
        result = replay(client, auth, "measurement.estimate")
        pref = next(p for p in result["preferences"] if '"sifted"' in p["subject"])
        assert pref["value"] == "1/2" and pref["counts"]["deliberate"] == 2
        explanation = explain(client, auth, "measurement.estimate", pref["subject"])
        assert explanation["origin"] == "suggested" and explanation["estimated"] is True
        measure(supersedes=first, to_amount={"value": "130", "unit": "g"})
        result = replay(client, auth, "measurement.estimate")
        pref = next(p for p in result["preferences"] if '"sifted"' in p["subject"])
        assert pref["counts"]["deliberate"] == 2 and pref["value"] is None
        assert result["score"]["superseded"] == 1
def test_manual_household_preferences_are_validated_and_below_saved_settings(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        assert post(client, auth, "override", capability="stock.tracking",
                    subject="category:produce", value="presence").status_code == 200
        assert explain(client, auth, "stock.tracking", "food:red-onion")["origin"] == "manual_category"
        assert post(client, auth, "override", capability="stock.tracking",
                    subject="category:produce", value="invalid").status_code == 422
        subject = 'purchase:["food:flour","g","",""]'
        assert post(client, auth, "override", capability="purchase.size", subject=subject, value="0").status_code == 422
        assert post(client, auth, "override", capability="purchase.size", subject=subject, value="750").status_code == 200
        assert explain(client, auth, "purchase.size", subject)["value"] == "750"
        saved = client.post("/api/groceries/purchase-defaults", headers=auth, json={
            "operation_id": op(), "food_id": "food:flour", "unit": "g", "size": "500", "version": 0})
        assert saved.status_code == 200, saved.text
        assert explain(client, auth, "purchase.size", subject)["value"] == "500"
        assert post(client, auth, "override", capability="purchase.size", subject=subject, value=None).status_code == 200
def test_replay_uses_event_time_before_insertion_order(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        options = ["food:yellow-onion", "food:red-onion"]
        historical_choice(db, "alice", recipe, "food:red-onion", options, time="2026-01-03T00:00:00+00:00")
        historical_choice(db, "alice", recipe, "food:yellow-onion", options, time="2026-01-01T00:00:00+00:00")
        historical_choice(db, "alice", recipe, "food:yellow-onion", options, time="2026-01-02T00:00:00+00:00")
        score = replay(client, auth)["score"]
        assert (score["abstained"], score["correct"], score["overrides"]) == (2, 0, 1)
def test_concurrent_rule_retries_share_one_version(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    app = create_app(tmp_path / "learning.sqlite", "fixture")
    with TestClient(app) as client:
        auth = register(client)
        barrier = Barrier(2)
        payload = {"operation_id": op(), "capability": "food.choice", "rule": {"minimum_deliberate": 1}}
        def submit():
            other = TestClient(app)
            try:
                barrier.wait(timeout=10)
                response = other.post("/api/learning/rules", headers=auth, json=payload)
                assert response.status_code == 200, response.text
                return response.json()
            finally:
                other.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = [future.result() for future in [pool.submit(submit), pool.submit(submit)]]
        assert first == second and first["version"] == 2
        versions = client.get("/api/learning/preferences", headers=auth,
                              params={"capability": "food.choice"}).json()["versions"]
        assert [item["version"] for item in versions] == [1, 2]
    app.state.engine.dispose()
def test_deleted_evidence_cannot_be_restored_by_retries(tmp_path):
    db = tmp_path / "learning.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        options = ["food:yellow-onion", "food:red-onion"]
        for _ in range(2):
            historical_choice(db, "alice", recipe, "food:yellow-onion", options)
        rule = {"operation_id": op(), "capability": "food.choice", "rule": {"minimum_deliberate": 1}}
        saved_rule = client.post("/api/learning/rules", headers=auth, json=rule).json()
        override = {"operation_id": op(), "capability": "food.choice", "subject": "food:onion",
                    "value": "food:red-onion"}
        assert client.post("/api/learning/override", headers=auth, json=override).status_code == 200
        run_request = {"operation_id": op(), "capability": "food.choice", "version": 1}
        assert client.post("/api/learning/replay", headers=auth, json=run_request).status_code == 200
        deletion = {"operation_id": op(), "capability": "food.choice", "subject": "food:onion"}
        deleted = client.post("/api/learning/delete", headers=auth, json=deletion).json()
        assert deleted["deleted"] == 2
        assert client.post("/api/learning/rules", headers=auth, json=rule).json() == saved_rule
        assert client.post("/api/learning/override", headers=auth, json=override).status_code == 410
        assert client.post("/api/learning/replay", headers=auth, json=run_request).status_code == 410
        assert client.post("/api/learning/override", headers=auth, json={**override, "value": None}).status_code == 409
        historical_choice(db, "alice", recipe, "food:red-onion", options)
        assert client.post("/api/learning/delete", headers=auth, json=deletion).json() == deleted
        assert len(client.get("/api/learning/export", headers=auth,
                              params={"capability": "food.choice"}).json()["observations"]) == 1


def test_scope_keys_reject_noncanonical_and_foreign_requirements(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        recipe = onion_recipe(client, auth)
        requirement = recipe["document"]["ingredients"][0]["interpretation"]["requirements"][0]["id"]
        spaced = 'purchase:["food:flour", "g", "", ""]'
        assert post(client, auth, "reset", capability="purchase.size", subject=spaced).status_code == 422
        invalid = 'optional:["' + recipe["id"] + '","foreign"]'
        assert post(client, auth, "reset", capability="cook.optional", subject=invalid).status_code == 404
        required = 'optional:["' + recipe["id"] + '","' + requirement + '"]'
        assert post(client, auth, "override", capability="cook.optional", subject=required, value="omit").status_code == 422


def test_partial_receipts_do_not_train_package_size(tmp_path):
    from tests.test_platform_p18 import choice, draft, line_for, mark, purchase_size, quantity, receive, recipe

    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        purchase_size(client, auth, "food:flour", "g", "500")
        for _ in range(2):
            quantity(client, auth, "food:flour", "0")
            r = recipe(client, auth, [("1500 g flour", [choice("Wheat flour", "flour", "1500")], False)])
            current = mark(client, auth, draft(client, auth, r))
            line = line_for(current, "food:flour")
            assert receive(client, auth, current, [{"id": line["id"], "packages": 1}]).status_code == 200
        pref = replay(client, auth, "purchase.size")["preferences"][0]
        assert pref["counts"]["deliberate"] == 1 and pref["value"] is None


def test_disabled_measurement_correction_invalidates_old_evidence(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        data = {"food": "Wheat flour", "food_id": "food:flour", "state": "sifted", "convention": "metric",
                "basis": "consumption", "context": "level", "source": "scale",
                "from_amount": {"value": "1", "unit": "cup"}, "to_amount": {"value": "125", "unit": "g"},
                "certainty": "exact", "provenance": "measured"}
        def measure(**changes):
            response = client.post("/api/measurements/evidence", headers=auth,
                                   json={**data, **changes, "operation_id": op()})
            assert response.status_code == 200, response.text
            return response.json()["id"]
        first = measure()
        measure()
        assert replay(client, auth, "measurement.estimate")["preferences"][0]["value"] == "1/2"
        assert post(client, auth, "control", capability="measurement.estimate", enabled=False).status_code == 200
        measure(supersedes=first, to_amount={"value": "130", "unit": "g"})
        assert post(client, auth, "control", capability="measurement.estimate", enabled=True).status_code == 200
        run = replay(client, auth, "measurement.estimate")
        assert run["preferences"][0]["counts"]["deliberate"] == 1
        assert run["preferences"][0]["value"] is None
        assert run["score"]["disabled_excluded"] == 1
def test_explicit_package_edits_train_without_remembering(tmp_path):
    from tests.test_platform_p18 import choice, draft, line_for, purchase_size, recipe

    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        purchase_size(client, auth, "food:flour", "g", "500")
        for _ in range(2):
            r = recipe(client, auth, [("1500 g flour", [choice("Wheat flour", "flour", "1500")], False)])
            current = draft(client, auth, r)
            line = line_for(current, "food:flour")
            response = client.put("/api/groceries/" + current["id"], headers=auth, json={
                "operation_id": op(), "version": current["version"], "lines": [{
                    "id": line["id"], "selected": True, "unit": "g", "package_size": "750", "packages": 2}]})
            assert response.status_code == 200, response.text
        pref = replay(client, auth, "purchase.size")["preferences"][0]
        assert pref["value"] == "750" and pref["counts"]["deliberate"] == 3
def test_optional_scope_survives_required_to_optional_revision(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        original = onion_recipe(client, auth)
        document = original["document"]
        document["ingredients"][0]["interpretation"]["requirements"][0]["optional"] = True
        response = client.put("/api/recipes/" + original["id"], headers=auth, json={
            "operation_id": op(), "base_revision": original["revision_id"], "document": document})
        assert response.status_code == 200, response.text
        updated = response.json()
        url = "/api/recipes/" + updated["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        req = next(iter(plan["selections"]))
        plan["selections"][req].update(included=False, inclusion_explicit=True)
        response = client.put(url, headers=auth, json={"operation_id": op(), "revision_id": updated["revision_id"],
            "version": plan["version"], "scale": "1", "selections": plan["selections"]})
        assert response.status_code == 200, response.text
        preferences = client.get("/api/learning/preferences", headers=auth, params={"capability": "cook.optional"})
        assert preferences.status_code == 200, preferences.text
        subject = preferences.json()["preferences"][0]["subject"]
        assert post(client, auth, "reset", capability="cook.optional", subject=subject).status_code == 200


def test_deleting_corrected_measurement_cannot_revive_predecessor(tmp_path):
    with TestClient(create_app(tmp_path / "learning.sqlite", "fixture")) as client:
        auth = register(client)
        data = {"food": "Wheat flour", "food_id": "food:flour", "state": "sifted", "convention": "metric",
                "basis": "consumption", "context": "level", "source": "scale",
                "from_amount": {"value": "1", "unit": "cup"}, "to_amount": {"value": "125", "unit": "g"},
                "certainty": "exact", "provenance": "measured"}
        def measure(**changes):
            response = client.post("/api/measurements/evidence", headers=auth,
                                   json={**data, **changes, "operation_id": op()})
            assert response.status_code == 200, response.text
            return response.json()["id"]
        first = measure()
        measure()
        measure(supersedes=first, state="packed")
        preferences = replay(client, auth, "measurement.estimate")["preferences"]
        packed = next(p["subject"] for p in preferences if '"packed"' in p["subject"])
        assert post(client, auth, "delete", capability="measurement.estimate", subject=packed).status_code == 200
        sifted = next(p for p in replay(client, auth, "measurement.estimate")["preferences"] if '"sifted"' in p["subject"])
        assert sifted["counts"]["deliberate"] == 1 and sifted["value"] is None