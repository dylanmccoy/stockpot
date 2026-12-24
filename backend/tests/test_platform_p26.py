"""P26 preferences applied to authenticated household workflows."""
from fastapi.testclient import TestClient

from platform_app.main import create_app
from tests.test_platform_p18 import choice, draft, op, purchase_size, recipe, register
from tests.platform_fixtures import as_saved, recipe_of, unkeyed


def choose_size(client, auth, current, size):
    line = current["lines"][0]
    response = client.put("/api/groceries/" + current["id"], headers=auth, json={
        "operation_id": op(), "version": current["version"], "lines": [{
            "id": line["id"], "selected": True,
                "purchase_amount": None, "unit": "g", "package_size": size, "packages": 1,
        }]})
    assert response.status_code == 200, response.text
    return response.json()


def flour_recipe(client, auth):
    return recipe(client, auth, [("200 g flour", [choice("Wheat flour", "flour", "200")], False)])


def test_learned_purchase_sizes(tmp_path):
    with TestClient(create_app(tmp_path / "p26.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        for _ in range(2):
            choose_size(client, auth, draft(client, auth, flour_recipe(client, auth)), "500")
        current = draft(client, auth, flour_recipe(client, auth))["lines"][0]
        assert current["shortfall"] == "200"
        assert current["package_size"] == "500"
        assert current["packages"] == 1
        assert current["package_origin"] == "learned"
        assert "comparable" in current["package_reason"].lower()
        response = client.post("/api/learning/control", headers=auth, json={
            "operation_id": op(), "capability": "purchase.size", "enabled": False})
        assert response.status_code == 200, response.text
        assert draft(client, auth, flour_recipe(client, auth))["lines"][0]["package_size"] is None
        purchase_size(client, auth, "food:flour", "g", "750")
        saved = draft(client, auth, flour_recipe(client, auth))["lines"][0]
        assert saved["package_size"] == "750"
        assert saved["package_origin"] == "household"

def set_tracking(client, auth, scope, target, mode):
    data = {"operation_id": op(), "scope": scope, "target": target, "mode": mode}
    preview = client.post("/api/stock/settings/preview", headers=auth, json=unkeyed(data))
    assert preview.status_code == 200, preview.text
    response = client.post("/api/stock/settings", headers=auth, json={**data, "preview_digest": preview.json()["preview_digest"]})
    assert response.status_code == 200, response.text
    return preview.json()


def tracking(client, auth, food):
    rows = client.get("/api/stock?view=all", headers=auth).json()["foods"]
    return next(row for row in rows if row["id"] == food)


def test_learned_tracking_precedence(tmp_path):
    with TestClient(create_app(tmp_path / "tracking.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        for _ in range(2):
            set_tracking(client, auth, "category", "category:herbs", "quantity")
        set_tracking(client, auth, "category", "category:herbs", None)
        herb = tracking(client, auth, "food:cumin")
        assert (herb["mode"], herb["origin"]) == ("quantity", "learned_category")
        set_tracking(client, auth, "food", "food:cumin", "presence")
        assert tracking(client, auth, "food:cumin")["mode"] == "presence"
        result = client.post("/api/learning/control", headers=auth, json={
            "operation_id": op(), "capability": "stock.tracking", "enabled": False})
        assert result.status_code == 200
        set_tracking(client, auth, "food", "food:cumin", None)
        assert tracking(client, auth, "food:cumin")["mode"] == "presence"

def test_optional_preferences_and_pinned_cooks(tmp_path):
    with TestClient(create_app(tmp_path / "optional.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        r = recipe(client, auth, [("100 g butter (optional)", [choice("Butter", "butter")], True)])
        url = "/api/recipes/" + r["id"] + "/cooking-plan"
        plan = client.get(url, headers=auth).json()
        key = next(iter(plan["selections"]))
        assert plan["selections"][key]["included"] is True
        for included in (False, True, False):
            selections = plan["selections"]
            selections[key].update(included=included, inclusion_explicit=True)
            response = client.put(url, headers=auth, json={"operation_id": op(), "base_revision": r["revision_id"],
                "version": plan["version"], "scale": "1", "selections": selections, "checked": [],
                "component_choices": []})
            assert response.status_code == 200, response.text
            plan = response.json()
        response = client.request("DELETE", url, headers=auth, json={"operation_id": op(), "version": plan["version"]})
        assert response.status_code == 200
        plan = client.get(url, headers=auth).json()
        assert plan["selections"][key]["included"] is False
        assert plan["requirements"][0]["optional_preference"]["origin"] == "learned"
        response = client.put(url, headers=auth, json={"operation_id": op(), "base_revision": r["revision_id"],
            "version": 0, "scale": "1", "selections": plan["selections"], "checked": [], "component_choices": []})
        assert response.status_code == 200, response.text
        pinned = response.json()
        assert client.post("/api/learning/control", headers=auth, json={
            "operation_id": op(), "capability": "cook.optional", "enabled": False}).status_code == 200
        assert client.get(url, headers=auth).json()["selections"][key]["included"] is False
        assert client.request("DELETE", url, headers=auth, json={"operation_id": op(), "version": pinned["version"]}).status_code == 200
        assert client.get(url, headers=auth).json()["selections"][key]["included"] is True

def measure_recipe(client, auth):
    document = {"title": "Bread", "convention": "metric", "ingredients": [
        {"text": "1 cup flour", "interpretation": {"requirements": [{"choices": [
            {"food": "Flour", "amount": {"value": "1", "unit": "cup"}}]}]}},
        {"text": "2 eggs", "interpretation": {"requirements": [{"choices": [
            {"food": "Eggs", "amount": {"value": "2", "unit": "unit"}}]}]}},
    ], "steps": [{"text": "Mix."}]}
    response = client.post("/api/recipes", headers=auth, json={"operation_id": op(), "document": document})
    assert response.status_code == 201, response.text
    return response.json()


def evidence(client, auth, **changes):
    data = {"operation_id": op(), "food": "Flour", "convention": "metric", "context": "level",
            "source": "Kitchen scale", "from_amount": {"value": "1", "unit": "cup"},
            "to_amount": {"value": "120", "unit": "g"}, "certainty": "exact", "provenance": "measured",
            **changes}
    response = client.post("/api/measurements/evidence", headers=auth, json=data)
    assert response.status_code == 200, response.text
    return response.json()


def test_weight_first_and_named_counts(tmp_path):
    with TestClient(create_app(tmp_path / "weight.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        r = measure_recipe(client, auth)
        evidence(client, auth)
        response = client.post("/api/preferences/display", headers=auth, json={"operation_id": op(), "mode": "weight_first"})
        assert response.status_code == 200, response.text
        result = client.post("/api/recipes/" + r["id"] + "/measurements", headers=auth,
                             json={"mode": "personal", "context": "level"}).json()
        lines = list(result["lines"].values())
        assert lines[0][0]["text"] == "120 g"
        assert lines[1][0]["text"] == "2 unit"
        assert as_saved(client.get("/api/recipes/" + r["id"], headers=auth).json()) == recipe_of(r)


def test_personal_display_is_scoped(tmp_path):
    import sqlite3
    db = tmp_path / "personal.sqlite"
    with TestClient(create_app(db, "fixture")) as client:
        auth, other = register(client, "alice"), register(client, "bob")
        with sqlite3.connect(db) as c:
            c.execute("UPDATE users SET household_id=(SELECT household_id FROM users WHERE username='alice') WHERE username='bob'")
        r = flour_recipe(client, auth)
        from tests.test_platform_p19 import review
        pinned = review(client, auth, r, op())
        subject = 'display:["cooking","food","food:flour"]'
        response = client.post("/api/learning/override", headers=auth, json={
            "operation_id": op(), "capability": "display.personal_units", "subject": subject, "value": "kg"})
        assert response.status_code == 200, response.text
        url = "/api/recipes/" + r["id"] + "/measurements"
        alice = client.post(url, headers=auth, json={"mode": "personal"}).json()
        bob = client.post(url, headers=other, json={"mode": "personal"}).json()
        assert next(iter(alice["lines"].values()))[0]["text"] == "1/5 kg"
        assert next(iter(bob["lines"].values()))[0]["text"] == "200 g"
        assert client.get("/api/recipes/" + r["id"] + "/cook-reviews", headers=auth).json()["cook_reviews"] == [pinned]
        assert as_saved(client.get("/api/recipes/" + r["id"], headers=other).json()) == recipe_of(r)


def test_trusted_estimates_require_explicit_setting(tmp_path):
    from tests.test_platform_p19 import review, finish, stock
    with TestClient(create_app(tmp_path / "trust.sqlite", "fixture")) as client:
        auth, other = register(client, "alice"), register(client, "bob")
        stock(client, auth, "flour", "1000")
        r = recipe(client, auth, [("About 100 g flour", [
            {"food": "Wheat flour", "food_id": "food:flour",
             "amount": {"value": "100", "unit": "g", "approximate": True}}], False)])
        first = finish(client, auth, review(client, auth, r, op()), op())
        assert first.status_code == 201
        assert first.json()["effects"][0]["reason"] == "Estimate not approved"
        url = "/api/preferences/trusted-estimates"
        assert client.get(url, headers=auth).json() == {"enabled": False}
        data = {"operation_id": op(), "enabled": True}
        assert client.post(url, headers=auth, json=data).json() == {"enabled": True}
        assert client.post(url, headers=auth, json=data).json() == {"enabled": True}
        assert client.get(url, headers=other).json() == {"enabled": False}
        second = finish(client, auth, review(client, auth, r, op()), op())
        assert second.status_code == 201
        assert second.json()["effects"][0]["actual"] == "100"
        assert second.json()["effects"][0]["changes"][0]["estimated"] is True
        assert client.post(url, headers=auth, json={"operation_id": op(), "enabled": False}).status_code == 200
        third = finish(client, auth, review(client, auth, r, op()), op())
        assert third.json()["effects"][0]["reason"] == "Estimate not approved"
        assert first.json()["effects"][0]["actual"] == "0"

def test_syndicated_candidates_and_comparable_measurements(tmp_path):
    from tests.test_platform_p25 import replay
    with TestClient(create_app(tmp_path / "evidence.sqlite", "fixture")) as client:
        auth, other = register(client, "alice"), register(client, "bob")
        document = {"title": "Bread", "convention": "metric", "ingredients": [{
            "text": "1 cup flour", "interpretation": {"requirements": [{"choices": [{
                "food": "Flour", "amount": {"value": "1", "unit": "cup"},
                "equivalents": [{"value": "120", "unit": "g", "source_family": "Publisher A"}]
            }]}]}}], "steps": []}
        for _ in range(2):
            response = client.post("/api/recipes", headers=auth, json={"operation_id": op(), "document": document})
            assert response.status_code == 201
        candidates = client.get("/api/measurements/candidates", headers=auth).json()["candidates"]
        assert len(candidates) == 1 and len(candidates[0]["sources"]) == 2
        assert candidates[0]["provenance"] == "candidate"
        assert client.get("/api/measurements/candidates", headers=other).json()["candidates"] == []
        evidence(client, auth)
        evidence(client, auth)
        evidence(client, auth, provenance="accepted_estimate", certainty="estimated")
        evidence(client, auth, state="packed", to_amount={"value": "150", "unit": "g"})
        run = replay(client, auth, "measurement.estimate")
        assert sorted(p["counts"]["deliberate"] for p in run["preferences"] if p["value"]) == [2]
        assert run["score"]["unknown"] == 1

def test_tracking_learning_transitions_require_a_new_count(tmp_path):
    with TestClient(create_app(tmp_path / "stale.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        for _ in range(2):
            set_tracking(client, auth, "category", "category:herbs", "quantity")
        set_tracking(client, auth, "category", "category:herbs", None)
        response = client.post("/api/stock/change", headers=auth, json={"operation_id": op(),
            "food_id": "food:cumin", "action": "recalibrate", "version": 0,
            "amount": "100", "unit": "g", "reason": "Count"})
        assert response.status_code == 200
        for enabled in (False, True):
            response = client.post("/api/learning/control", headers=auth, json={
                "operation_id": op(), "capability": "stock.tracking", "enabled": enabled})
            assert response.status_code == 200
        food = tracking(client, auth, "food:cumin")
        assert food["mode"] == "quantity"
        assert all(row["stale"] for row in food["balances"])
        assert any(row["action"] == "mode" for row in client.get(
            "/api/stock/history/food:cumin", headers=auth).json()["changes"])

def test_preferences_apply_with_explanations(tmp_path):
    from tests.test_platform_p18 import quantity
    with TestClient(create_app(tmp_path / "choices.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:yellow-onion", "100")
        quantity(client, auth, "food:red-onion", "100")
        response = client.post("/api/learning/override", headers=auth, json={
            "operation_id": op(), "capability": "food.choice", "subject": "food:onion",
            "value": "food:yellow-onion"})
        assert response.status_code == 200
        r = recipe(client, auth, [("100 g onion", [choice("Onion", "onion")], False)])
        plan = client.get("/api/recipes/" + r["id"] + "/cooking-plan", headers=auth).json()
        assert plan["stock_check"]["rows"][0]["food_id"] == "food:yellow-onion"
        assert plan["stock_check"]["rows"][0]["food_preference"]["origin"] == "manual"
        assert plan["stock_check"]["rows"][0]["food_preference"]["reason"]

def test_trust_and_display_survive_backup(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore
    db = tmp_path / "backup-source.sqlite"
    app = create_app(db, "fixture")
    with TestClient(app) as client:
        auth = register(client, "alice")
        assert client.post("/api/preferences/trusted-estimates", headers=auth, json={
            "operation_id": op(), "enabled": True}).status_code == 200
        assert client.post("/api/learning/override", headers=auth, json={
            "operation_id": op(), "capability": "display.personal_units",
            "subject": 'display:["cooking","food","food:flour"]', "value": "kg"}).status_code == 200
    app.state.engine.dispose()
    backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    assert stage_restore(backup["manifest_path"], restored)["platform_db_version"] == backup["manifest"]["platform_db_version"]
    with TestClient(create_app(restored, "fixture")) as client:
        login = client.post("/api/login", json={"username": "alice", "password": "password123"})
        auth = {"Authorization": "Bearer " + login.json()["token"]}
        assert client.get("/api/preferences/trusted-estimates", headers=auth).json()["enabled"]
        r = flour_recipe(client, auth)
        shown = client.post("/api/recipes/" + r["id"] + "/measurements", headers=auth, json={"mode": "personal"}).json()
        assert next(iter(shown["lines"].values()))[0]["text"] == "1/5 kg"
