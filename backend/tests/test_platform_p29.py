"""Versioned checklist progress stays private and survives retries and restore."""
from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.main import create_app
from tests.test_platform_p15 import setup


def test_checklist_is_revision_scoped_idempotent_and_restorable(tmp_path):
    database = tmp_path / "platform.sqlite"
    app = create_app(database, "fixture")
    with TestClient(app) as client:
        auth, other, recipe = setup(client)
        url = "/api/recipes/" + recipe["id"] + "/cook-plan"
        initial = client.get(url, headers=auth).json()
        assert initial["checked"] == []
        with app.state.engine.connect() as c:
            observations = c.execute(text("SELECT count(*) FROM observations")).scalar_one()
        ingredient = "ingredient:" + recipe["document"]["ingredients"][0]["id"]
        step = "step:" + recipe["document"]["steps"][0]["id"]
        body = {"revision_id": recipe["revision_id"], "version": 0, "scale": "1",
                "selections": initial["selections"], "checked": [ingredient, step]}
        assert client.post(url + "/preview", headers=auth, json={**body, "checked": ["step:foreign"]}).status_code == 422
        assert client.put(url, headers=auth, json={**body, "operation_id": "bad",
            "checked": [ingredient, ingredient]}).status_code == 422
        preview = client.post(url + "/preview", headers=auth, json=body)
        assert preview.status_code == 200 and sorted(preview.json()["checked"]) == sorted(body["checked"])
        saved = client.put(url, headers=auth, json={**body, "operation_id": "save"})
        assert saved.status_code == 200, saved.text
        assert client.put(url, headers=auth, json={**body, "operation_id": "save"}).json() == saved.json()
        with app.state.engine.connect() as c:
            assert c.execute(text("SELECT count(*) FROM observations")).scalar_one() == observations
        assert client.put(url, headers=auth, json={**body, "operation_id": "stale"}).status_code == 409
        assert client.get(url, headers=other).status_code == 404
        loaded = client.get(url, headers=auth).json()
        assert loaded["checked"] == sorted(body["checked"])
        assert loaded["checklist"]["steps"][0]["text"] == recipe["document"]["steps"][0]["text"]
        # Clients that omit the checklist leave saved progress untouched.
        legacy = {k: v for k, v in body.items() if k != "checked"}
        update = client.put(url, headers=auth, json={**legacy, "version": loaded["version"], "operation_id": "legacy"})
        assert update.status_code == 200 and update.json()["checked"] == loaded["checked"]
        backup = create_platform_backup(database, tmp_path / "backups")
        restored = tmp_path / "restored.sqlite"
        stage_restore(backup["manifest_path"], restored)
    with TestClient(create_app(restored, "fixture")) as client:
        login = client.post("/api/login", json={"username": "alice", "password": "password123"})
        auth = {"Authorization": "Bearer " + login.json()["token"]}
        assert client.get(url, headers=auth).json()["checked"] == sorted(body["checked"])
