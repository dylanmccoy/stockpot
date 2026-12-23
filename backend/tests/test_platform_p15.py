"""Cooking plans select and scale without editing recipes or inventory."""
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
import json
import sqlite3

from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.plan_lines import resolve_plan
from platform_app.main import create_app
from tests.platform_fixtures import purge_preview


def fixture_document():
    return {"title": "Omelette", "ingredients": [
        {"text": "1 egg", "interpretation": {"requirements": [{"choices": [
            {"food": "egg", "amount": {"value": "1", "unit": "unit"}}]}]}},
        {"text": "1 tsp fresh oregano or dried oregano", "interpretation": {"requirements": [{"choices": [
            {"food": "fresh oregano", "amount": {"value": "1", "unit": "tsp"}},
            {"food": "dried oregano", "amount": {"value": "1/2", "unit": "tsp"}}]}]}},
        {"text": "parsley garnish", "interpretation": {"requirements": [{"optional": True, "choices": [
            {"food": "parsley", "amount": {"kind": "to_taste"}}]}]}},
        {"text": "salt and something unclear", "unresolved": True}],
        "steps": [{"text": "Add fresh oregano and parsley to the egg."}]}


def setup(client):
    def register(name):
        r = client.post("/api/register", json={"username": name, "password": "password123"},
                        headers={"X-Registration-Code": "fixture"})
        assert r.status_code == 201
        return {"Authorization": "Bearer " + r.json()["token"]}
    auth, other = register("alice"), register("bob")
    r = client.post("/api/recipes", headers=auth,
                    json={"operation_id": "create", "document": fixture_document()})
    assert r.status_code == 201, r.text
    return auth, other, r.json()


def test_choices_scale_instructions_persistence_and_isolation(tmp_path):
    app = create_app(tmp_path / "platform.sqlite", "fixture")
    with TestClient(app) as client:
        auth, other, recipe = setup(client)
        url = "/api/recipes/" + recipe["id"] + "/cooking-plan"
        assert client.get(url).status_code == 401
        assert client.get(url, headers=other).status_code == 404
        plan = client.get(url, headers=auth).json()
        egg, herb, garnish = plan["requirements"]
        assert garnish["included"] and not garnish["explicit"]
        assert plan["stock"] == "unknown" and len(plan["unresolved"]) == 1
        selections = plan["selections"]
        selections[herb["id"]].update(choice_id=herb["choices"][1]["id"], explicit=True)
        selections[garnish["id"]].update(included=False, inclusion_explicit=True)
        body = {"base_revision": plan["revision_id"], "version": 0, "scale": "3/2",
            "checked": [], "component_choices": [], "selections": selections}
        preview = client.post(url + "/preview", headers=auth, json=body)
        assert preview.status_code == 200, preview.text
        preview = preview.json()
        assert preview["requirements"][0]["amount"]["value"] == "3/2"
        assert preview["requirements"][0]["practical"] == "Buy 2 whole eggs"
        assert Fraction(preview["requirements"][1]["amount"]["value"]) == Fraction(3, 4)
        assert len([r for r in preview["requirements"] if r["id"] == herb["id"] and r["included"]]) == 1
        assert preview["steps"][0]["planned_text"] == "Add fresh oregano and parsley to the egg."
        assert "Omit parsley" in preview["steps"][0]["adjustments"]
        assert any("Use dried oregano" in x for x in preview["steps"][0]["adjustments"])
        assert client.get(url, headers=auth).json()["version"] == 0
        saved = client.put(url, headers=auth, json={**body, "operation_id": "save"})
        assert saved.status_code == 200, saved.text
        assert client.put(url, headers=auth, json={**body, "operation_id": "save"}).json() == saved.json()
        assert client.put(url, headers=auth, json={**body, "operation_id": "stale"}).status_code == 409
        assert client.get(url, headers=auth).json()["selections"] == saved.json()["selections"]
        original = client.get("/api/recipes/" + recipe["id"], headers=auth).json()
        assert original["revision_id"] == recipe["revision_id"]
        assert original["document"] == recipe["document"]
        with app.state.engine.connect() as c:
            events = c.execute(text("SELECT envelope FROM observations")).scalars().all()
            choices = [json.loads(e) for e in events if json.loads(e)["action"] == "cook.choice"]
            assert len(choices) == 1
            assert len([e for e in events if json.loads(e)["action"] == "cook.optional"]) == 1
            assert all(e["choice"] == "deliberate" and e["alternatives"] is None for e in choices)
            assert c.execute(text("SELECT count(*) FROM stock_balances")).scalar_one() == 0
            assert c.execute(text("SELECT count(*) FROM stock_changes")).scalar_one() == 0
        assert client.get(url, headers=other).status_code == 404


def test_validation_scaling_and_unlinked_instructions():
    document = {"ingredients": [{"id": "line", "text": "2 cans beans", "interpretation": {"requirements": [
        {"id": "req", "choices": [{"id": "c", "food": "beans", "amount": {
            "value": "2", "unit": "can"}, "package": {"value": "400", "unit": "g"}}]}]}}],
        "steps": [{"id": "s", "text": "Simmer beans for 10 minutes."}]}
    plan = resolve_plan(document, "3/2", {"req": {"choice_id": "c", "scale_mode": "fixed", "explicit": True}})
    assert plan["requirements"][0]["amount"]["value"] == "2"
    plan = resolve_plan(document, "3/2", {"req": {"choice_id": "c", "scale_mode": "custom", "custom_factor": "2",
        "substitute": "lentils", "substitution_factor": "1/2", "explicit": True}})
    assert plan["requirements"][0]["amount"]["value"] == "2"
    assert plan["steps"][0]["planned_text"] == "Simmer beans for 10 minutes."
    assert any("Use lentils" in x for x in plan["steps"][0]["adjustments"])
    from fastapi import HTTPException
    import pytest
    for selection in ({"choice_id": "foreign"}, {"choice_id": "c", "included": False, "explicit": True},
                      {"choice_id": "c", "substitute": "rice"}, {"choice_id": "c", "explicit": True, "custom_factor": "0", "scale_mode": "custom"}):
        with pytest.raises(HTTPException) as exc:
            resolve_plan(document, "1", {"req": selection})
        assert exc.value.status_code == 422


def test_concurrent_save_backup_and_discard(tmp_path):
    app = create_app(tmp_path / "platform.sqlite", "fixture")
    with TestClient(app) as client:
        auth, _, recipe = setup(client)
        url = "/api/recipes/" + recipe["id"] + "/cooking-plan"
        body = {"base_revision": recipe["revision_id"], "version": 0, "scale": "2",
            "checked": [], "component_choices": [], "selections": {}}
        def save(i):
            with TestClient(app) as other:
                return other.put(url, headers=auth, json={**body, "operation_id": "save" + str(i)})
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(save, range(2)))
        assert sorted(r.status_code for r in results) == [200, 409]
        plan = client.get(url, headers=auth).json()
        backup = create_platform_backup(tmp_path / "platform.sqlite", tmp_path / "backups")
        restored = tmp_path / "restored.sqlite"
        stage_restore(backup["manifest_path"], restored)
        reopened = create_app(restored, "fixture")
        with TestClient(reopened) as after:
            login = after.post("/api/login", json={"username": "alice", "password": "password123"})
            restored_auth = {"Authorization": "Bearer " + login.json()["token"]}
            assert after.get(url, headers=restored_auth).json()["scale"] == "2"
        retry = client.request("DELETE", url, headers=auth, json={"operation_id": "discard", "version": plan["version"]})
        assert retry.status_code == 200 and retry.json() == {"id": recipe["id"], "deleted": True}
        assert client.get(url, headers=auth).json()["version"] == 0
        assert client.request("DELETE", url, headers=auth, json={"operation_id": "discard", "version": plan["version"]}).status_code == 200



def test_structured_forms_packages_partial_needs_and_unicode():
    document = {"ingredients": [
        {"id": "herb", "text": "oregano", "interpretation": {"requirements": [
            {"id": "r", "choices": [
                {"id": "fresh", "food": "oregano", "state": "fresh", "amount": {"value": "1", "unit": "tsp"}},
                {"id": "dried", "food": "oregano", "state": "dried", "amount": {"value": "1/3", "unit": "tsp"}}]}]}},
        {"id": "can", "text": "2 cans oil plus extra", "interpretation": {"unresolved": ["extra unknown"], "requirements": [
            {"id": "c", "choices": [{"id": "oil", "food": "oil", "amount": {"value": "2", "unit": "can"},
                "package": {"value": "400", "unit": "g"}, "additional": [{"kind": "as_needed", "purpose": "greasing"}]}]}]}},
        {"id": "unknown", "text": "mystery", "interpretation": {"requirements": [], "unresolved": []}},
        {"id": "spinach", "text": "spinach", "interpretation": {"requirements": [
            {"id": "s", "choices": [{"id": "sp", "food": "spinach", "amount": {"value": "1", "unit": "cup"}}]}]}}],
        "steps": [{"id": "step", "text": "Add fresh oregano and spİnach."}]}
    plan = resolve_plan(document, "3/2", {"r": {"choice_id": "dried", "explicit": True}})
    assert [c["food"] for c in plan["requirements"][0]["choices"]] == ["fresh oregano", "dried oregano"]
    assert plan["requirements"][0]["food"] == "dried oregano"
    assert plan["requirements"][0]["amount"]["value"] == "1/2"
    assert "Package contents: 400 g" in plan["requirements"][1]["details"]
    assert "Additional as needed for greasing" in plan["requirements"][1]["details"]
    assert {r["ingredient_id"] for r in plan["unresolved"]} == {"can", "unknown"}
    assert plan["steps"][0]["text"] == "Add fresh oregano and spİnach."
    assert any("Use dried oregano" in n for n in plan["steps"][0]["adjustments"])


def test_scaling_does_not_pin_or_record_food_choice(tmp_path):
    app = create_app(tmp_path / "platform.sqlite", "fixture")
    with TestClient(app) as client:
        auth, _, recipe = setup(client)
        url = "/api/recipes/" + recipe["id"] + "/cooking-plan"
        plan = client.get(url, headers=auth).json()
        selections = plan["selections"]
        herb = plan["requirements"][1]
        selections[herb["id"]]["scale_mode"] = "fixed"
        saved = client.put(url, headers=auth, json={"operation_id": "scale", "base_revision": plan["revision_id"],
            "version": 0, "scale": "2", "checked": [], "component_choices": [], "selections": selections})
        assert saved.status_code == 200, saved.text
        assert not saved.json()["selections"][herb["id"]]["explicit"]
        with app.state.engine.connect() as c:
            events = c.execute(text("SELECT envelope FROM observations")).scalars().all()
            assert not any(json.loads(e)["action"] == "cook.choice" for e in events)


def test_pinned_revision_archive_and_purge_dependency(tmp_path):
    app = create_app(tmp_path / "platform.sqlite", "fixture")
    with TestClient(app) as client:
        auth, _, recipe = setup(client)
        base = "/api/recipes/" + recipe["id"]
        plan = client.get(base + "/cooking-plan", headers=auth).json()
        saved = client.put(base + "/cooking-plan", headers=auth, json={"operation_id": "plan",
            "base_revision": plan["revision_id"], "version": 0, "scale": "2", "checked": [], "component_choices": [],
            "selections": {}}).json()
        updated = client.put(base, headers=auth, json={"operation_id": "edit", "base_revision": recipe["revision_id"],
            "document": {**recipe["document"], "title": "Updated omelette"}})
        assert updated.status_code == 200, updated.text
        latest = updated.json()
        pinned = client.get(base + "/cooking-plan", headers=auth).json()
        assert pinned["revision_id"] == recipe["revision_id"] and pinned["current_revision"] == latest["revision_id"]
        assert pinned["scale"] == "2"
        archived = client.post(base + "/archive", headers=auth, json={"operation_id": "archive",
            "base_revision": latest["revision_id"]}).json()
        assert client.put(base + "/cooking-plan", headers=auth, json={"operation_id": "archived",
            "base_revision": pinned["revision_id"], "version": saved["version"], "scale": "3",
            "selections": {}, "checked": [], "component_choices": []}).status_code == 409
        assert client.post(base + "/cooking-plan/preview", headers=auth, json={
            "base_revision": pinned["revision_id"], "version": saved["version"], "scale": "3",
            "selections": {}, "checked": [], "component_choices": []}).status_code == 409
        deps = purge_preview(client, base, headers=auth)
        assert deps["dependent_cooking_plan_count"] == 1
        purge = {"operation_id": "purge", "base_revision": archived["revision_id"], "preview_digest": deps["preview_digest"]}
        assert client.post(base + "/purge", headers=auth, json=purge).status_code == 409
        assert client.request("DELETE", base + "/cooking-plan", headers=auth,
            json={"operation_id": "discard", "version": saved["version"]}).status_code == 200
        deps = purge_preview(client, base, headers=auth)
        assert client.post(base + "/purge", headers=auth, json={**purge, "preview_digest": deps["preview_digest"]}).status_code == 200


def test_optional_inclusion_keeps_food_provisional_and_estimates_visible():
    doc = {"ingredients": [{"id": "i", "text": "oil", "interpretation": {"requirements": [
        {"id": "r", "optional": True, "choices": [
            {"id": "a", "food": "oil", "amount": {"value": "1", "unit": "cup"},
             "package": {"value": "400", "unit": "g", "approximate": True},
             "per_item": None, "equivalents": [{"amount": {"value": "120", "unit": "g"},
                                               "certainty": "estimated", "source": "reference"}],
             "additional": [{"kind": "as_needed", "purpose": "greasing"}]},
            {"id": "b", "food": "butter", "amount": {"value": "1", "unit": "cup"}}]}]}}], "steps": []}
    plan = resolve_plan(doc, "3/2", {"r": {"choice_id": "a", "included": False, "inclusion_explicit": True}})
    assert not plan["selections"]["r"]["explicit"]
    assert plan["selections"]["r"]["inclusion_explicit"]
    details = plan["requirements"][0]["details"]
    assert "Package contents: Approximately 400 g" in details
    assert "Equivalent: Approximately 180 g · reference" in details
    assert plan["requirements"][0]["choice"]["equivalents"][0]["amount"]["value"] == "180"
    substituted = resolve_plan(doc, "1", {"r": {"choice_id": "a", "explicit": True, "substitute": "olive oil"}})
    assert "Original additional use, verify: as needed for greasing" in substituted["requirements"][0]["details"]
    assert "equivalents" not in substituted["requirements"][0]["choice"]
