"""Recipe view format preferences and side-effect-free engineering reads (E02A1)."""
import sqlite3

from fastapi.testclient import TestClient

from platform_app.database import open_database
from platform_app.main import create_app


def register(client, name):
    response = client.post("/api/register", json={"username": name, "password": "password123"},
                           headers={"X-Registration-Code": "fixture"})
    assert response.status_code == 201, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def pancakes():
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
                    {"source": "ingredient", "source_id": "temp:flour", "remainder": True}],
                 "outputs": [{"id": "batter", "label": "Batter"}], "active_minutes": "0"},
                {"id": "b", "step_id": "temp:cook", "label": "Cook", "inputs": [
                    {"source": "output", "source_id": "batter"}], "prerequisites": ["a"]},
            ],
        },
    }


def create_recipe(client, headers, operation="create"):
    response = client.post("/api/recipes", headers=headers, json={"operation_id": operation, "document": pancakes()})
    assert response.status_code == 201, response.text
    return response.json()


def test_recipe_view_signed_out_is_rejected(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        assert client.get("/api/preferences/recipe-view").status_code == 401
        assert client.put("/api/preferences/recipe-view", json={"operation_id": "x", "version": 0,
                                                              "format": "engineering"}).status_code == 401


def test_recipe_view_default_persists_and_defaults_traditional(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        headers = register(client, "alice")
        assert client.get("/api/preferences/recipe-view", headers=headers).json() == {
            "version": 0, "format": "traditional"}
        saved = client.put("/api/preferences/recipe-view", headers=headers,
                           json={"operation_id": "default-1", "version": 0, "format": "engineering"})
        assert saved.status_code == 200, saved.text
        assert saved.json() == {"version": 1, "format": "engineering"}
        assert client.get("/api/preferences/recipe-view", headers=headers).json() == {
            "version": 1, "format": "engineering"}


def test_recipe_view_override_is_scoped_to_one_recipe(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        headers = register(client, "alice")
        first = create_recipe(client, headers, "first")
        second = create_recipe(client, headers, "second")
        url = "/api/preferences/recipe-view"
        client.put(url, headers=headers, json={"operation_id": "d", "version": 0, "format": "engineering"})
        overridden = client.put(url, headers=headers, json={
            "operation_id": "o1", "version": 1, "recipe_id": first["id"], "recipe_format": "traditional"})
        assert overridden.status_code == 200, overridden.text
        assert overridden.json()["effective"] == "traditional"
        assert client.get(url, params={"recipe_id": second["id"]}, headers=headers).json()["effective"] == "engineering"
        cleared = client.put(url, headers=headers, json={
            "operation_id": "o2", "version": 2, "recipe_id": first["id"], "recipe_format": None})
        assert cleared.status_code == 200, cleared.text
        restored = client.get(url, params={"recipe_id": first["id"]}, headers=headers).json()
        assert restored["recipe_override"] is None and restored["effective"] == "engineering"


def test_recipe_view_stale_and_retry_writes(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        headers = register(client, "alice")
        url = "/api/preferences/recipe-view"
        body = {"operation_id": "k", "version": 0, "format": "engineering"}
        first = client.put(url, headers=headers, json=body)
        assert client.put(url, headers=headers, json=body).json() == first.json()
        assert client.get(url, headers=headers).json()["version"] == 1
        stale = client.put(url, headers=headers, json={"operation_id": "new", "version": 0, "format": "traditional"})
        assert stale.status_code == 409
        changed = client.put(url, headers=headers, json={"operation_id": "k", "version": 0, "format": "traditional"})
        assert changed.status_code == 409
        assert client.get(url, headers=headers).json() == {"version": 1, "format": "engineering"}


def test_recipe_view_rejects_invalid_and_foreign_input(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        alice = register(client, "alice")
        bob = register(client, "bob")
        url = "/api/preferences/recipe-view"
        recipe = create_recipe(client, alice)
        assert client.put(url, headers=alice, json={"operation_id": "bad", "version": 0, "format": "grid"}).status_code == 422
        assert client.put(url, headers=alice, json={"operation_id": "none", "version": 0}).status_code == 422
        assert client.put(url, headers=alice, json={"operation_id": "orphan", "version": 0,
                                                    "recipe_format": "engineering"}).status_code == 422
        assert client.get(url, params={"recipe_id": recipe["id"]}, headers=bob).status_code == 404
        assert client.put(url, headers=bob, json={"operation_id": "foreign", "version": 0, "recipe_id": recipe["id"],
                                                  "recipe_format": "engineering"}).status_code == 404
        assert client.get(url, params={"recipe_id": "missing"}, headers=alice).status_code == 404


def test_recipe_view_defaults_are_per_user(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        alice = register(client, "alice")
        bob = register(client, "bob")
        client.put("/api/preferences/recipe-view", headers=alice,
                   json={"operation_id": "a", "version": 0, "format": "engineering"})
        assert client.get("/api/preferences/recipe-view", headers=alice).json()["format"] == "engineering"
        assert client.get("/api/preferences/recipe-view", headers=bob).json()["format"] == "traditional"


def test_migration_15_preserves_rows_and_creates_view_tables(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        register(client, "alice")
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE recipe_view_overrides")
        conn.execute("DROP TABLE recipe_view_preferences")
        conn.execute("UPDATE platform_version SET version = 14")
    engine = open_database(path)
    engine.dispose()
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT version FROM platform_version").fetchone()[0] == 15
        assert conn.execute("SELECT count(*) FROM users").fetchone()[0] == 1
        assert conn.execute("SELECT count(*) FROM recipe_view_preferences").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM recipe_view_overrides").fetchone()[0] == 0


def test_reading_views_creates_no_effects(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        client.put("/api/recipes/" + recipe["id"] + "/cook-plan", headers=headers, json={
            "operation_id": "plan", "revision_id": recipe["revision_id"], "version": 0, "scale": "2"})
        def snapshot():
            with sqlite3.connect(path) as conn:
                tables = [row[0] for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")]
                return {name: conn.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0] for name in tables}
        before = snapshot()
        for url in ["/api/recipes/" + recipe["id"], "/api/recipes/" + recipe["id"] + "/cook-plan",
                    "/api/recipes/" + recipe["id"] + "/cooks", "/api/preferences/recipe-view"]:
            assert client.get(url, headers=headers).status_code == 200
        assert client.get("/api/preferences/recipe-view", params={"recipe_id": recipe["id"]}, headers=headers).status_code == 200
        assert snapshot() == before


def test_backup_inspection_requires_view_tables_only_from_version_15(tmp_path):
    from platform_app.backup import RestoreError, _inspect_sqlite

    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        register(client, "alice")
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE recipe_view_overrides")
        conn.execute("DROP TABLE recipe_view_preferences")
        conn.execute("UPDATE platform_version SET version = 14")
    assert _inspect_sqlite(path)["platform_db_version"] == 14
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE platform_version SET version = 15")
    try:
        _inspect_sqlite(path)
    except RestoreError as exc:
        assert "recipe_view" in str(exc)
    else:
        raise AssertionError("a version 15 backup without view tables must be rejected")


def test_view_preferences_survive_backup_and_staged_restore(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore

    db = tmp_path / "platform.sqlite"
    app = create_app(db, "fixture")
    with TestClient(app) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        url = "/api/preferences/recipe-view"
        client.put(url, headers=headers, json={"operation_id": "d", "version": 0, "format": "engineering"})
        client.put(url, headers=headers, json={"operation_id": "o", "version": 1,
                                               "recipe_id": recipe["id"], "recipe_format": "traditional"})
    app.state.engine.dispose()
    backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    with sqlite3.connect(restored) as conn:
        assert conn.execute("SELECT version, format FROM recipe_view_preferences").fetchall() == [(2, "engineering")]
        assert conn.execute("SELECT format FROM recipe_view_overrides").fetchall() == [("traditional",)]
