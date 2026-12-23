"""Versioned checklist progress stays private and survives retries and restore."""
from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.main import create_app
from tests.test_platform_p15 import setup
from tests.test_platform_p18 import balance, latest_version, op, purchase_size, quantity, register


def test_package_check_rejects_changed_default_and_replays_confirmed_operations(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        auth = register(client, "alice")
        food = "food:flour"
        purchase_size(client, auth, food, "g", "500")
        quantity(client, auth, food, "400")
        body = {"operation_id": op(), "food_id": food, "unit": "g", "fraction": "1/2",
                "expected_version": latest_version(client, auth, food), "expected_default_version": 1}
        purchase_size(client, auth, food, "g", "1000", version=1)
        rejected = client.post("/api/stock/recalibrate-package", headers=auth, json=body)
        assert rejected.status_code == 409
        assert (rejected.json()["detail"]["code"], rejected.json()["detail"]["version"]) == ("package_size_changed", 2)
        assert balance(client, auth, food) == "400"
        updated = {**body, "expected_default_version": 2}
        saved = client.post("/api/stock/recalibrate-package", headers=auth, json=updated)
        assert saved.status_code == 200, saved.text
        assert balance(client, auth, food) == "500"
        purchase_size(client, auth, food, "g", "1500", version=2)
        assert client.post("/api/stock/recalibrate-package", headers=auth, json=updated).json() == saved.json()
        assert client.post("/api/stock/recalibrate-package", headers=auth,
                           json={**updated, "expected_default_version": 3}).status_code == 409
        assert balance(client, auth, food) == "500"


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
        body = {"base_revision": recipe["revision_id"], "version": 0, "scale": "1", "component_choices": [],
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
        # A save that leaves a field out is refused, so nobody's progress is reset or kept by accident.
        for name in ("scale", "selections", "checked", "component_choices"):
            partial = {k: v for k, v in body.items() if k != name}
            update = client.put(url, headers=auth, json={**partial, "version": loaded["version"], "operation_id": name})
            assert update.status_code == 422, name
        assert client.get(url, headers=auth).json()["checked"] == loaded["checked"]
        backup = create_platform_backup(database, tmp_path / "backups")
        restored = tmp_path / "restored.sqlite"
        stage_restore(backup["manifest_path"], restored)
    with TestClient(create_app(restored, "fixture")) as client:
        login = client.post("/api/login", json={"username": "alice", "password": "password123"})
        auth = {"Authorization": "Bearer " + login.json()["token"]}
        assert client.get(url, headers=auth).json()["checked"] == sorted(body["checked"])
