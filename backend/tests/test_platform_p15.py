"""Cooking plans select and scale without editing recipes or inventory."""
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
import json
import sqlite3

from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.cook_plan import resolve_plan
from platform_app.main import create_app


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
        url = "/api/recipes/" + recipe["id"] + "/cook-plan"
        assert client.get(url).status_code == 401
        assert client.get(url, headers=other).status_code == 404
        plan = client.get(url, headers=auth).json()
        egg, herb, garnish = plan["requirements"]
        assert garnish["included"] and not garnish["explicit"]
        assert plan["stock"] == "unknown" and len(plan["unresolved"]) == 1
        selections = plan["selections"]
        selections[herb["id"]].update(choice_id=herb["choices"][1]["id"], explicit=True)
        selections[garnish["id"]].update(included=False, explicit=True)
        body = {"revision_id": plan["revision_id"], "version": 0, "scale": "3/2", "selections": selections}
        preview = client.post(url + "/preview", headers=auth, json=body)
        assert preview.status_code == 200, preview.text
        preview = preview.json()
        assert preview["requirements"][0]["amount"]["value"] == "3/2"
        assert preview["requirements"][0]["practical"] == "Buy 2 whole eggs"
        assert Fraction(preview["requirements"][1]["amount"]["value"]) == Fraction(3, 4)
        assert len([r for r in preview["requirements"] if r["id"] == herb["id"] and r["included"]]) == 1
        assert preview["steps"][0]["planned_text"] == "Add dried oregano and [omit parsley] to the egg."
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
            assert len(choices) == 2
            assert all(e["choice"] == "deliberate" and e["alternatives"] for e in choices)
            assert not c.execute(text("SELECT name FROM sqlite_master WHERE name LIKE '%stock%'")).all()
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
    assert plan["steps"][0]["planned_text"] == "Simmer lentils for 10 minutes."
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
        url = "/api/recipes/" + recipe["id"] + "/cook-plan"
        body = {"revision_id": recipe["revision_id"], "version": 0, "scale": "2", "selections": {}}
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
        assert client.request("DELETE", url, headers=auth, json={"operation_id": "discard", "version": plan["version"]}).status_code == 200
        assert client.get(url, headers=auth).json()["version"] == 0
        assert client.request("DELETE", url, headers=auth, json={"operation_id": "discard", "version": plan["version"]}).status_code == 200

