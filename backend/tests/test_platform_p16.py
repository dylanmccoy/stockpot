"""Stock tracking, ownership, concurrency and physical-count boundaries."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import sqlite3

from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app.main import create_app
from tests.platform_fixtures import installation, restore_backup, stock, unkeyed


def register(client, name):
    response = client.post("/api/register", headers={"X-Registration-Code": "fixture"},
                           json={"username": name, "password": "password123"})
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


def change(client, auth, op, action, version, **kwargs):
    return client.post("/api/stock/change", headers=auth, json={
        "operation_id": op, "food_id": "food:butter", "action": action,
        "version": version, "reason": "Physical kitchen record", **kwargs})


def setting(client, auth, op, scope, target, mode):
    data = dict(operation_id=op, scope=scope, target=target, mode=mode)
    preview = client.post("/api/stock/settings/preview", headers=auth, json=unkeyed(data))
    assert preview.status_code == 200, preview.text
    return client.post("/api/stock/settings", headers=auth,
                       json={**data, "preview_digest": preview.json()["preview_digest"]})


def test_count_reversal_privacy_and_backup(tmp_path):
    path = tmp_path / "stock.sqlite"
    with installation(path) as instance:
        client = instance.client()
        alice, bob = instance.register("alice"), instance.register("bob")
        a, b = alice.headers, bob.headers
        assert client.get("/api/stock").status_code == 401
        first = stock(alice, amount="1", unit="kg")
        deduction = change(client, a, "deduct", "remove", 1, amount="300", unit="g").json()
        count = change(client, a, "count", "recalibrate", 2, amount="600", unit="g", estimated=True)
        assert count.status_code == 200
        assert first["value"] == "1000" and deduction["value"] == "700"
        assert change(client, a, "count", "recalibrate", 2, amount="600", unit="g", estimated=True).json() == count.json()
        assert change(client, a, "count", "recalibrate", 3, amount="500").status_code == 409
        denied = change(client, a, "reverse", "reverse", 3, reverse_id=deduction["id"])
        assert denied.status_code == 409 and "present-day" in denied.text
        assert change(client, b, "foreign", "reverse", 0, reverse_id=deduction["id"]).status_code == 404
        assert client.get("/api/stock/history/food:butter", headers=b).json()["changes"] == []
        history = client.get("/api/stock/history/food:butter", headers=a).json()["changes"]
        assert len(history) == 3 and history[0]["after_value"] == "600" and history[0]["estimated"]
        assert client.get("/api/stock", headers=b).json()["foods"] == []
    restored = tmp_path / "restored.sqlite"
    manifest, result = restore_backup(path, restored)
    assert result["platform_db_version"] == manifest["platform_db_version"]
    with closing(sqlite3.connect(restored)) as c:
        assert c.execute("SELECT value FROM stock_balances").fetchone()[0] == "600"
        assert c.execute("SELECT COUNT(*) FROM stock_changes").fetchone()[0] == 3


def test_presence_modes_bulk_override_and_stale_counts(tmp_path):
    app = create_app(tmp_path / "stock.sqlite", "fixture")
    with TestClient(app) as client:
        a, b = register(client, "alice"), register(client, "bob")
        for i, state in enumerate(("out", "low", "half", "available", "full", "unknown")):
            result = change(client, a, "presence" + str(i), "recalibrate", i,
                            food_id="food:cumin", presence=state)
            assert result.status_code == 200, result.text
            assert result.json()["value"] == state
        assert change(client, a, "butter", "add", 0, amount="100").status_code == 200
        assert setting(client, a, "override", "food", "food:butter", "quantity").status_code == 200
        assert setting(client, a, "category", "category", "category:dairy", "untracked").status_code == 200
        foods = client.get("/api/stock?view=all", headers=a).json()["foods"]
        assert next(f for f in foods if f["id"] == "food:butter")["mode"] == "quantity"
        assert next(f for f in foods if f["id"] == "food:milk")["mode"] == "untracked"
        assert next(f for f in client.get("/api/stock?view=all", headers=b).json()["foods"]
                    if f["id"] == "food:milk")["mode"] == "quantity"
        assert setting(client, a, "off", "food", "food:butter", "always").status_code == 200
        assert setting(client, a, "back", "food", "food:butter", "quantity").status_code == 200
        mode_history = client.get("/api/stock/history/food:butter", headers=a).json()["changes"]
        assert [(e["before_value"], e["after_value"]) for e in mode_history if e["action"] == "mode"] == [
            ("always", "quantity"), ("quantity", "always")]
        food = client.get("/api/stock?q=Butter&view=all", headers=a).json()["foods"][0]
        version = food["balances"][0]["version"]
        assert food["balances"][0]["stale"]
        assert change(client, a, "stale", "add", version, amount="10").status_code == 409
        assert change(client, a, "fresh", "recalibrate", version, amount="80").status_code == 200
        assert client.get("/api/stock/history/food:butter", headers=a).json()["changes"][0]["after_value"] == "80"
    app.state.engine.dispose()


def test_concurrent_add_and_failed_history_rollback(tmp_path):
    app = create_app(tmp_path / "stock.sqlite", "fixture")
    with TestClient(app) as client:
        a = register(client, "alice")
        def add(i):
            return change(client, a, "race" + str(i), "add", 0, amount="100").status_code
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(add, range(2))) == [200, 409]
        assert change(client, a, "retry", "add", 1, amount="100").json()["value"] == "200"
        with app.state.engine.begin() as c:
            c.execute(text("""CREATE TRIGGER fail_stock_history BEFORE INSERT ON stock_changes
                BEGIN SELECT RAISE(ABORT,'test history failure'); END"""))
        import pytest
        from sqlalchemy.exc import IntegrityError
        with pytest.raises(IntegrityError):
            change(client, a, "fail", "add", 2, amount="50")
        with app.state.engine.begin() as c:
            c.execute(text("DROP TRIGGER fail_stock_history"))
        assert change(client, a, "fail", "add", 2, amount="50").json()["value"] == "250"
        history = client.get("/api/stock/history/food:butter", headers=a).json()["changes"]
        assert len(history) == 3
        with app.state.engine.begin() as c:
            assert c.execute(text("SELECT count(*) FROM observations WHERE json_extract(envelope,'$.action')='stock.add'")).scalar_one() == 3
    app.state.engine.dispose()


def test_compatible_buckets_reversal_and_preview_conflict(tmp_path):
    app = create_app(tmp_path / "stock.sqlite", "fixture")
    with TestClient(app) as client:
        a = register(client, "alice")
        added = change(client, a, "add", "add", 0, amount="2", unit="lb").json()
        assert added["value"] == "45359237/50000"
        assert change(client, a, "volume", "add", 0, amount="1", unit="l").json()["value"] == "1000"
        assert change(client, a, "more", "add", 1, amount="10").status_code == 200
        reversed_change = change(client, a, "reverse", "reverse", 2, reverse_id=added["id"])
        assert reversed_change.status_code == 200 and reversed_change.json()["value"] == "10"
        assert change(client, a, "twice", "reverse", 3, reverse_id=added["id"]).status_code == 409
        payload = dict(operation_id="preview", scope="food", target="food:butter", mode="presence")
        preview = client.post("/api/stock/settings/preview", headers=a, json=unkeyed(payload)).json()
        assert change(client, a, "intervene", "add", 3, amount="5").status_code == 200
        assert client.post("/api/stock/settings", headers=a,
                           json={**payload, "preview_digest": preview["preview_digest"]}).status_code == 409
    app.state.engine.dispose()


def test_preview_race_filters_units_and_observations(tmp_path):
    import json
    app = create_app(tmp_path / "stock.sqlite", "fixture")
    with TestClient(app) as client:
        a = register(client, "alice")
        def inventory(view):
            return {f["id"]: f for f in client.get("/api/stock", params={"view": view}, headers=a).json()["foods"]}
        assert "food:cumin" in inventory("unknown")
        assert "food:cumin" not in inventory("available")
        assert inventory("all")["food:tap-water"]["mode"] == "always"
        assert "food:tap-water" not in inventory("unknown")
        assert change(client, a, "low", "recalibrate", 0, food_id="food:cumin", presence="low").status_code == 200
        assert "food:cumin" in inventory("low") and "food:cumin" in inventory("available")
        assert change(client, a, "out", "recalibrate", 1, food_id="food:cumin", presence="out").status_code == 200
        assert "food:cumin" in inventory("out") and "food:cumin" not in inventory("available")
        for unit in ("tablespoons", "tbs", "cup.", "cups."):
            assert change(client, a, "bad-" + unit, "add", 0, amount="1", unit=unit).status_code == 422
        assert change(client, a, "explicit", "add", 0, amount="1", unit="us cup").status_code == 200
        assert setting(client, a, "override", "food", "food:butter", "quantity").status_code == 200
        payload = dict(operation_id="clear", scope="food", target="food:butter", mode=None)
        preview = client.post("/api/stock/settings/preview", headers=a, json=unkeyed(payload)).json()
        assert setting(client, a, "category", "category", "category:dairy", "presence").status_code == 200
        assert client.post("/api/stock/settings", headers=a,
                           json={**payload, "preview_digest": preview["preview_digest"]}).status_code == 409
        with app.state.engine.begin() as c:
            events = [json.loads(e) for e in c.execute(text("SELECT envelope FROM observations")).scalars()]
        assert any(e["action"] == "stock.recalibrate" and e["alternatives"] ==
                   ["out", "low", "half", "available", "full", "unknown"] for e in events)
        assert any(e["action"] == "stock.setting" and "quantity" in e["alternatives"] for e in events)
    app.state.engine.dispose()
