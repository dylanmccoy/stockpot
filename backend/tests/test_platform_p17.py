"""Stock-aware planning and editable grocery drafts through the signed-in API."""
from fastapi.testclient import TestClient

from platform_app.main import create_app


def register(client, name):
    response = client.post("/api/register", json={"username": name, "password": "password123"},
                           headers={"X-Registration-Code": "fixture"})
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


def quantity(client, auth, food, value, unit="g", **extra):
    payload = {"operation_id": "stock-" + food + "-" + unit, "food_id": food, "action": "recalibrate",
               "expected_version": 0, "amount": value, "unit": unit, "reason": "Count", **extra}
    response = client.post("/api/stock/change", headers=auth, json=payload)
    assert response.status_code == 200, response.text


def quantity_mode(client, auth, food):
    body = {"operation_id": "mode-" + food, "scope": "food", "target": food, "mode": "quantity"}
    preview = client.post("/api/stock/settings/preview", headers=auth, json=body)
    assert preview.status_code == 200, preview.text
    response = client.post("/api/stock/settings", headers=auth,
                           json={**body, "preview_token": preview.json()["token"]})
    assert response.status_code == 200, response.text


def choice(food, food_id, value="100", unit="g", **extra):
    return {"food": food, "food_id": "food:" + food_id, "amount": {"value": value, "unit": unit}, **extra}


def recipe(client, auth, lines):
    response = client.post("/api/recipes", headers=auth, json={"operation_id": "create",
        "document": {"title": "Stock check", "ingredients": [
            {"text": text, "interpretation": {"requirements": [{"choices": choices, "optional": optional}]}}
            for text, choices, optional in lines], "steps": [{"text": "Cook."}]}})
    assert response.status_code == 201, response.text
    return response.json()


def test_joint_choices_and_explicit_overrides_in_either_order(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity_mode(client, auth, "food:olive-oil")
        quantity(client, auth, "food:butter", "100")
        quantity(client, auth, "food:olive-oil", "100")
        fixed = ("100 g butter", [choice("Butter", "butter")], False)
        either = ("100 g butter or olive oil", [choice("Butter", "butter"), choice("Olive oil", "olive-oil")], False)
        for lines in ([fixed, either], [either, fixed]):
            # Each recipe create has a distinct operation identity.
            response = client.post("/api/recipes", headers=auth, json={"operation_id": "create-" + lines[0][0],
                "document": {"title": "Stock check", "ingredients": [
                    {"text": text, "interpretation": {"requirements": [{"choices": choices, "optional": optional}]}}
                    for text, choices, optional in lines], "steps": [{"text": "Cook."}]}})
            assert response.status_code == 201, response.text
            url = "/api/recipes/" + response.json()["id"] + "/cook-plan"
            plan = client.get(url, headers=auth).json()
            assert plan["stock_check"]["required"] == "ready"
            assert sorted(r["food_id"] for r in plan["stock_check"]["rows"]) == ["food:butter", "food:olive-oil"]
            selections = plan["selections"]
            for req in plan["requirements"]:
                selections[req["id"]].update(choice_id=req["choices"][0]["id"], explicit=True)
            preview = client.post(url + "/preview", headers=auth, json={"revision_id": plan["revision_id"],
                "version": 0, "scale": "1", "selections": selections})
            assert preview.status_code == 200, preview.text
            checked = preview.json()["stock_check"]
            assert checked["required"] == "short"
            assert checked["suggestions"][0]["shortfall"] == "100"
            assert checked["suggestions"][0]["food_id"] == "food:butter"


def test_shortfall_rounds_packages_and_edits_persist_without_stock_mutation(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        other = register(client, "bob")
        quantity(client, auth, "food:flour", "0")
        default = client.post("/api/groceries/purchase-defaults", headers=auth, json={
            "operation_id": "size", "food_id": "food:flour", "unit": "g", "size": "500", "version": 0})
        assert default.status_code == 200, default.text
        r = recipe(client, auth, [("800 g wheat flour", [choice("Wheat flour", "flour", "800", "g")], False)])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        suggestion = plan["stock_check"]["suggestions"][0]
        assert (suggestion["shortfall"], suggestion["package_size"], suggestion["packages"],
                suggestion["purchase_amount"]) == ("800", "500", 2, "1000")
        saved = client.put(url, headers=auth, json={"operation_id": "plan", "revision_id": plan["revision_id"],
            "version": 0, "scale": "1", "selections": plan["selections"]})
        assert saved.status_code == 200, saved.text
        body = {"operation_id": "groceries", "version": saved.json()["version"]}
        created = client.post(url + "/groceries", headers=auth, json=body)
        assert created.status_code == 201, created.text
        draft = created.json()
        assert client.post(url + "/groceries", headers=auth, json=body).json() == draft
        draft_url = "/api/groceries/" + draft["id"]
        assert client.get(draft_url, headers=other).status_code == 404
        line = draft["lines"][0]
        edit = {"operation_id": "edit", "version": draft["version"],
                "lines": [{"id": line["id"], "package_size": "1000", "packages": 1, "selected": True}]}
        edited = client.put(draft_url, headers=auth, json=edit)
        assert edited.status_code == 200, edited.text
        assert edited.json()["lines"][0]["shortfall"] == "800"
        assert edited.json()["lines"][0]["purchase_amount"] == "1000"
        assert client.get(draft_url, headers=auth).json() == edited.json()
        assert client.put(draft_url, headers=auth, json={**edit, "operation_id": "stale"}).status_code == 409
        assert client.get("/api/stock/history/food:flour", headers=auth).json()[0]["after_value"] == "0"


def test_specific_food_presence_unresolved_and_distinct_units(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:yellow-onion", "2", "unit")
        quantity(client, auth, "food:red-onion", "1", "unit")
        quantity(client, auth, "food:garlic", "2", "clove")
        response = client.post("/api/stock/change", headers=auth, json={"operation_id": "salt",
            "food_id": "food:salt", "action": "recalibrate", "expected_version": 0,
            "presence": "low", "reason": "Shelf check"})
        assert response.status_code == 200, response.text
        r = recipe(client, auth, [
            ("1 red onion", [choice("Red onion", "red-onion", "1", "unit")], False),
            ("2 onions", [choice("Onion", "onion", "2", "unit")], False),
            ("3 garlic cloves", [choice("Garlic", "garlic", "3", "clove")], False),
            ("Salt to taste", [{"food": "Salt", "food_id": "food:salt", "amount": {"kind": "to_taste"}}], False),
            ("Garnish", [choice("Butter", "butter", "10")], True),
        ])
        plan = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()
        check = plan["stock_check"]
        assert check["required"] == "short"
        assert check["optional"] == "short"
        rows = {r["food_id"]: r for r in check["rows"]}
        assert rows["food:red-onion"]["status"] == "sufficient"
        assert rows["food:yellow-onion"]["status"] == "sufficient"
        assert rows["food:garlic"]["shortfall"] == "1"
        assert rows["food:salt"]["status"] == "low"
        assert any(s["food_id"] == "food:salt" and s["optional"] for s in check["suggestions"])
def test_repeated_needs_ranges_and_incompatible_units_remain_visible(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "600")
        quantity(client, auth, "food:butter", "100")
        quantity(client, auth, "food:garlic", "2", "clove")
        quantity(client, auth, "food:garlic", "1", "bulb")
        r = recipe(client, auth, [
            ("400 g flour", [choice("Wheat flour", "flour", "400")], False),
            ("400 g flour again", [choice("Wheat flour", "flour", "400")], False),
            ("Butter range", [{"food": "Butter", "food_id": "food:butter",
                "amount": {"min": "80", "max": "120", "unit": "g"}}], False),
            ("3 cloves garlic", [choice("Garlic", "garlic", "3", "cloves")], False),
        ])
        plan = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()
        rows = plan["stock_check"]["rows"]
        assert [r["allocated"] for r in rows[:2]] == ["400", "200"]
        flour = next(s for s in plan["stock_check"]["suggestions"] if s["food_id"] == "food:flour")
        assert flour["shortfall"] == "200"
        assert rows[2]["status"] == "unknown"
        assert (rows[2]["shortfall_min"], rows[2]["shortfall"]) == ("0", "20")
        assert rows[3]["status"] == "unknown" and rows[3]["shortfall"] == "1"
        assert {b["unit"] for b in rows[3]["stock_detail"]} == {"clove", "bulb"}


def test_direct_qualifying_choice_is_pinned_and_observation_records_real_options(tmp_path):
    import json
    from sqlalchemy import text
    app = create_app(tmp_path / "p17.sqlite", "fixture")
    with TestClient(app) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:yellow-onion", "2", "unit")
        quantity(client, auth, "food:red-onion", "2", "unit")
        r = recipe(client, auth, [("2 fresh onions", [choice("Onion", "onion", "2", "unit", state="fresh")], False)])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        options = plan["stock_check"]["rows"][0]["options"]
        assert {"food:yellow-onion", "food:red-onion"} <= {o["food_id"] for o in options if o["available"]}
        selection = next(iter(plan["selections"].values()))
        selection.update(explicit=True, stock_food_id="food:red-onion")
        body = {"operation_id": "pin", "revision_id": plan["revision_id"], "version": 0,
                "scale": "1", "selections": plan["selections"]}
        saved = client.put(url, headers=auth, json=body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["stock_check"]["rows"][0]["food_id"] == "food:red-onion"
        bad = {**body, "operation_id": "bad", "version": saved.json()["version"]}
        selection["stock_food_id"] = "food:garlic"
        assert client.put(url, headers=auth, json=bad).status_code == 422
        with app.state.engine.connect() as c:
            events = [json.loads(r) for r in c.execute(text("SELECT envelope FROM observations")).scalars()]
        choice_event = next(e for e in events if e["action"] == "cook.choice")
        assert {"food:yellow-onion", "food:red-onion"} <= set(json.loads(choice_event["result"])["available_foods"])


def test_recipe_packages_and_remembered_size_and_draft_dependencies(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        r = recipe(client, auth, [("2 bags flour", [choice("Wheat flour", "flour", "2", "bag",
            package={"value": "500", "unit": "g"})], False)])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        suggestion = plan["stock_check"]["suggestions"][0]
        assert (suggestion["shortfall"], suggestion["unit"], suggestion["package_size"],
                suggestion["packages"], suggestion["purchase_amount"]) == ("1000", "g", "500", 2, "1000")
        saved = client.put(url, headers=auth, json={"operation_id": "plan", "revision_id": plan["revision_id"],
            "version": 0, "scale": "1", "selections": plan["selections"]}).json()
        draft = client.post(url + "/groceries", headers=auth, json={"operation_id": "draft", "version": saved["version"]}).json()
        line = draft["lines"][0]
        edit = client.put("/api/groceries/" + draft["id"], headers=auth, json={"operation_id": "remember",
            "version": draft["version"], "lines": [{"id": line["id"], "selected": True,
                "package_size": "1000", "packages": 1, "remember_size": True, "expected_default_version": 0}]})
        assert edit.status_code == 200, edit.text
        assert client.get(url, headers=auth).json()["stock_check"]["suggestions"][0]["package_size"] == "1000"
        deps = client.get("/api/recipes/" + r["id"] + "/dependencies", headers=auth).json()
        assert deps["dependent_grocery_drafts"] == 1
        delete = client.request("DELETE", "/api/groceries/" + draft["id"], headers=auth,
            json={"operation_id": "remove", "version": edit.json()["version"]})
        assert delete.status_code == 200
        assert client.post(url + "/groceries", headers=auth, json={"operation_id": "draft", "version": saved["version"]}).status_code == 410
        assert "dependent_grocery_drafts" not in client.get("/api/recipes/" + r["id"] + "/dependencies", headers=auth).json()
def test_v9_migration_and_grocery_backup_restore(tmp_path):
    import sqlite3
    from platform_app.backup import create_platform_backup, stage_restore
    from platform_app.database import open_database

    db = tmp_path / "platform.sqlite"
    engine = open_database(db)
    engine.dispose()
    # Recreate the preceding schema without modifying any household installation.
    with sqlite3.connect(db) as c:
        from platform_app.learning_schema import LEARNING_TABLES
        c.execute("DROP TRIGGER order_learning_observation")
        for table in LEARNING_TABLES:
            c.execute("DROP TABLE " + table)
        for table in ("import_stages", "cook_records", "cook_reviews", "grocery_operations", "grocery_lists", "purchase_defaults"):
            c.execute("DROP TABLE " + table)
        c.execute("DROP TABLE conversions")
        c.execute("DROP TABLE household_measurement_settings")
        c.execute("DROP TABLE IF EXISTS recipe_view_overrides")
        c.execute("DROP TABLE IF EXISTS recipe_view_preferences")
        c.execute("DROP TABLE owned_job_grants")
        c.execute("DROP TABLE owned_jobs")
        c.execute("UPDATE platform_version SET version=9")
    old_backup = create_platform_backup(db, tmp_path / "old-backups")
    assert old_backup["manifest"]["platform_db_version"] == 9
    staged = tmp_path / "staged.sqlite"
    stage_restore(old_backup["manifest_path"], staged)
    with TestClient(create_app(staged, "fixture")) as client:
        auth = register(client, "alice")
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        saved = client.put(url, headers=auth, json={"operation_id": "plan", "revision_id": plan["revision_id"],
            "version": 0, "scale": "1", "selections": plan["selections"]}).json()
        draft = client.post(url + "/groceries", headers=auth,
            json={"operation_id": "draft", "version": saved["version"]}).json()
        backup = create_platform_backup(staged, tmp_path / "new-backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    with TestClient(create_app(restored, "fixture")) as client:
        login = client.post("/api/login", json={"username": "alice", "password": "password123"})
        auth = {"Authorization": "Bearer " + login.json()["token"]}
        assert client.get("/api/groceries/" + draft["id"], headers=auth).json() == draft
def test_usable_basis_without_state_and_optional_unresolved_do_not_claim_readiness(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:butter", "100")
        response = client.post("/api/recipes", headers=auth, json={"operation_id": "create", "document": {
            "title": "Uncertain", "ingredients": [
                {"text": "100 g usable butter", "interpretation": {"requirements": [{"choices": [
                    choice("Butter", "butter", "100", "g", basis="usable")]}]}},
                {"text": "garnish to taste", "optional": True, "unresolved": True}
            ], "steps": [{"text": "Mix."}]}})
        assert response.status_code == 201, response.text
        plan = client.get("/api/recipes/" + response.json()["id"] + "/cook-plan", headers=auth).json()
        assert plan["stock_check"]["required"] == "uncertain"
        assert plan["stock_check"]["optional"] == "uncertain"
        assert plan["stock_check"]["rows"][0]["status"] == "unknown"
        assert plan["stock_check"]["suggestions"][-1]["optional"]
def test_scaled_equivalents_unitless_parser_counts_and_package_bases(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "120")
        quantity(client, auth, "food:red-onion", "2", "unit")
        quantity(client, auth, "food:cream", "1", "can", basis="500 g can")
        r = recipe(client, auth, [
            ("1 cup flour", [choice("Wheat flour", "flour", "1", "cup",
                equivalents=[{"amount": {"value": "120", "unit": "g"}}])], False),
            ("1 red onion", [{"food": "Red onion", "food_id": "food:red-onion", "amount": {"value": "1"}}], False),
            ("2 cans cream", [choice("Cream", "cream", "2", "can", package={"value": "400", "unit": "g"})], False),
        ])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        scaled = client.post(url + "/preview", headers=auth, json={"revision_id": plan["revision_id"],
            "version": 0, "scale": "2", "selections": plan["selections"]}).json()["stock_check"]["rows"]
        assert (scaled[0]["unit"], scaled[0]["needed"], scaled[0]["shortfall"]) == ("g", ["240", "240"], "120")
        assert scaled[1]["status"] == "sufficient" and scaled[1]["unit"] == "unit"
        assert (scaled[2]["unit"], scaled[2]["needed"], scaled[2]["shortfall"]) == ("g", ["1600", "1600"], "1100")


def test_unknown_package_size_cannot_satisfy_weight_and_compatible_balances_combine(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:cream", "2", "can")
        quantity(client, auth, "food:flour", "300", "g", operation_id="flour-a")
        quantity(client, auth, "food:flour", "400", "g", basis="500 g bag", operation_id="flour-b")
        r = recipe(client, auth, [
            ("2 cans cream", [choice("Cream", "cream", "2", "can", package={"value": "400", "unit": "g"})], False),
            ("650 g flour", [choice("Wheat flour", "flour", "650", "g")], False),
        ])
        rows = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()["stock_check"]["rows"]
        assert rows[0]["status"] == "unknown" and rows[0]["shortfall"] == "800"
        assert rows[1]["status"] == "sufficient" and rows[1]["allocated"] == "650"


def test_required_and_optional_shortages_round_together(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        response = client.post("/api/groceries/purchase-defaults", headers=auth, json={
            "operation_id": "size", "food_id": "food:flour", "unit": "g", "size": "500", "version": 0})
        assert response.status_code == 200 and response.json()["basis"] == ""
        r = recipe(client, auth, [
            ("300 g flour", [choice("Wheat flour", "flour", "300")], False),
            ("100 g flour garnish", [choice("Wheat flour", "flour", "100")], True),
        ])
        suggestions = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()["stock_check"]["suggestions"]
        assert len(suggestions) == 1
        assert (suggestions[0]["shortfall"], suggestions[0]["packages"], suggestions[0]["purchase_amount"]) == ("400", 1, "500")
        assert (suggestions[0]["required_shortfall"], suggestions[0]["optional_shortfall"]) == ("300", "100")


def test_grocery_unit_conversion_default_conflict_and_concurrent_edits(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    app = create_app(tmp_path / "p17.sqlite", "fixture")
    with TestClient(app) as client:
        auth = register(client, "alice")
        default = {"operation_id": "size", "food_id": "food:flour", "unit": "g", "size": "500", "version": 0}
        assert client.post("/api/groceries/purchase-defaults", headers=auth, json=default).status_code == 200
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False),
                                  ("unknown ingredient", [{"food": "Unknown", "amount": {"kind": "unspecified"}}], False)])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        saved = client.put(url, headers=auth, json={"operation_id": "plan", "revision_id": plan["revision_id"],
            "version": 0, "scale": "1", "selections": plan["selections"]}).json()
        draft = client.post(url + "/groceries", headers=auth,
            json={"operation_id": "draft", "version": saved["version"]}).json()
        draft_url = "/api/groceries/" + draft["id"]
        flour = next(l for l in draft["lines"] if l["food_id"] == "food:flour")
        unknown = next(l for l in draft["lines"] if l["food_id"] is None)
        changed = client.post("/api/groceries/purchase-defaults", headers=auth,
            json={**default, "operation_id": "size2", "size": "750", "version": 1})
        assert changed.status_code == 200
        edit = {"operation_id": "edit", "version": draft["version"], "lines": [
            {"id": flour["id"], "selected": True, "package_size": "1000", "packages": 1,
             "remember_size": True, "expected_default_version": 1},
            {"id": unknown["id"], "selected": True, "unit": "kg", "purchase_amount": "2"}]}
        assert client.put(draft_url, headers=auth, json=edit).status_code == 409
        current = client.get(draft_url, headers=auth).json()
        assert next(l for l in current["lines"] if l["id"] == flour["id"])["default_version"] == 2
        edit["lines"][0]["expected_default_version"] = 2
        response = client.put(draft_url, headers=auth, json=edit)
        assert response.status_code == 200, response.text
        unit = next(l for l in response.json()["lines"] if l["id"] == unknown["id"])
        assert (unit["unit"], unit["purchase_amount"]) == ("g", "2000")
        assert client.put(draft_url, headers=auth, json=edit).json() == response.json()
        version = response.json()["version"]
        def save(i):
            with TestClient(app) as other:
                return other.put(draft_url, headers=auth, json={"operation_id": "race-" + str(i),
                    "version": version, "lines": [{"id": flour["id"], "selected": bool(i)}]}).status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(save, range(2))) == [200, 409]

def test_500g_stock_and_purchase_package_for_800g_need(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        default = {"operation_id": "size", "food_id": "food:flour", "unit": "g", "size": "500", "version": 0}
        first = client.post("/api/groceries/purchase-defaults", headers=auth, json=default)
        second = client.post("/api/groceries/purchase-defaults", headers=auth,
                             json={**default, "operation_id": "size-again", "version": 1})
        assert first.status_code == second.status_code == 200
        assert first.json() == second.json()
        r = recipe(client, auth, [("800 g flour", [choice("Wheat flour", "flour", "800")], False)])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        check = client.get(url, headers=auth).json()["stock_check"]
        suggestion = check["suggestions"][0]
        assert (suggestion["shortfall"], suggestion["packages"], suggestion["purchase_amount"]) == ("800", 2, "1000")
        quantity(client, auth, "food:flour", "500")
        check = client.get(url, headers=auth).json()["stock_check"]
        assert (check["rows"][0]["allocated"], check["rows"][0]["shortfall"]) == ("500", "300")
        suggestion = check["suggestions"][0]
        assert (suggestion["packages"], suggestion["purchase_amount"]) == (1, "500")


def test_recorded_package_contents_match_and_do_not_assume_size(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:cream", "1", "can", basis="400 g can")
        r = recipe(client, auth, [("2 cans cream", [choice("Cream", "cream", "2", "can",
            package={"value": "400", "unit": "g"})], False)])
        row = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()["stock_check"]["rows"][0]
        assert (row["unit"], row["allocated"], row["shortfall"]) == ("g", "400", "400")

def test_competing_compatible_resources_and_distinct_state_keys(tmp_path):
    for reverse in (False, True):
        with TestClient(create_app(tmp_path / (str(reverse) + ".sqlite"), "fixture")) as client:
            auth = register(client, "alice")
            quantity(client, auth, "food:flour", "100", "g")
            quantity(client, auth, "food:flour", "100", "ml", operation_id="stock-ml")
            flexible = ("100 g or 100 ml flour", [choice("Wheat flour", "flour", "100", "g",
                equivalents=[{"amount": {"value": "100", "unit": "ml"}}])], False)
            fixed = ("100 g flour", [choice("Wheat flour", "flour", "100", "g")], False)
            r = recipe(client, auth, [fixed, flexible] if reverse else [flexible, fixed])
            check = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()["stock_check"]
            assert check["required"] == "ready", check
            assert not check["suggestions"]
    with TestClient(create_app(tmp_path / "states.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity(client, auth, "food:flour", "50", state="Fresh", operation_id="upper")
        quantity(client, auth, "food:flour", "50", state="fresh", operation_id="lower")
        r = recipe(client, auth, [("100 g fresh flour", [choice("Wheat flour", "flour", "100", state="fresh")], False),
                                  ("50 g fresh flour", [choice("Wheat flour", "flour", "50", state="fresh")], False)])
        rows = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()["stock_check"]["rows"]
        assert sum(int(row["allocated"]) for row in rows) == 100
        assert sum(int(row["shortfall"]) for row in rows) == 50


def test_unresolved_unit_can_recover_existing_purchase_default(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        default = {"operation_id": "size", "food_id": "food:flour", "unit": "g", "size": "500", "version": 0}
        assert client.post("/api/groceries/purchase-defaults", headers=auth, json=default).status_code == 200
        r = recipe(client, auth, [("flour to taste", [{"food": "Wheat flour", "food_id": "food:flour",
            "amount": {"kind": "unspecified"}}], False)])
        url = "/api/recipes/" + r["id"] + "/cook-plan"
        plan = client.get(url, headers=auth).json()
        saved = client.put(url, headers=auth, json={"operation_id": "plan", "revision_id": plan["revision_id"],
            "version": 0, "scale": "1", "selections": plan["selections"]}).json()
        draft = client.post(url + "/groceries", headers=auth,
            json={"operation_id": "draft", "version": saved["version"]}).json()
        line = draft["lines"][0]
        assert line["unit"] is None
        assert {"unit": "g", "size": "500", "version": 1} in line["available_defaults"]
        response = client.put("/api/groceries/" + draft["id"], headers=auth, json={"operation_id": "edit",
            "version": draft["version"], "lines": [{"id": line["id"], "selected": True, "unit": "g",
            "package_size": "750", "packages": 1, "remember_size": True, "expected_default_version": 1}]})
        assert response.status_code == 200, response.text

def test_required_shortfall_is_prioritized_over_optional_coverage(tmp_path):
    with TestClient(create_app(tmp_path / "p17.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        quantity_mode(client, auth, "food:olive-oil")
        quantity(client, auth, "food:olive-oil", "90")
        r = recipe(client, auth, [
            ("100 g butter or oil", [choice("Butter", "butter"), choice("Olive oil", "olive-oil")], False),
            ("90 g oil garnish", [choice("Olive oil", "olive-oil", "90")], True),
        ])
        row = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()["stock_check"]["rows"][0]
        assert (row["food_id"], row["shortfall"]) == ("food:olive-oil", "10")


def test_fractional_resource_competition_is_flagged_when_search_cannot_resolve_it():
    from fractions import Fraction as F
    from platform_app.stock_check import allocate

    def item(need, resources):
        return {"optional": False, "options": [{"status": "quantity", "need": (F(need), F(need)),
            "uncertain_stock": False, "resources": [{"key": k, "capacity": F(n), "factor": F(1)}
                for k, n in resources]}]}
    items = [item(6, [("x", 10), ("y", 10)]), item(9, [("x", 10), ("z", 2)]),
             item(9, [("y", 10), ("w", 2)])]
    _, incomplete = allocate(items)
    assert incomplete == {0, 1, 2}