"""Recipe view format preferences and side-effect-free engineering reads (E02A1)."""
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from platform_app import view_preferences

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
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        alice = register(client, "alice")
        bob = register(client, "bob")
        url = "/api/preferences/recipe-view"
        recipe = create_recipe(client, alice)
        before = effects(path)
        assert client.put(url, headers=alice, json={"operation_id": "bad", "version": 0, "format": "grid"}).status_code == 422
        assert client.put(url, headers=alice, json={"operation_id": "none", "version": 0}).status_code == 422
        assert client.put(url, headers=alice, json={"operation_id": "orphan", "version": 0,
                                                    "recipe_format": "engineering"}).status_code == 422
        assert client.get(url, params={"recipe_id": recipe["id"]}, headers=bob).status_code == 404
        assert client.put(url, headers=bob, json={"operation_id": "foreign", "version": 0, "recipe_id": recipe["id"],
                                                  "recipe_format": "engineering"}).status_code == 404
        assert client.get(url, params={"recipe_id": "missing"}, headers=alice).status_code == 404
        assert effects(path) == before


def test_a_fresh_install_reopens_saved_view_records(tmp_path):
    path = tmp_path / "platform.sqlite"
    url = "/api/preferences/recipe-view"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        saved = client.put(url, headers=headers, json={"operation_id": "o", "version": 0, "format": "engineering",
                                                        "recipe_id": recipe["id"], "recipe_format": "traditional"})
        assert saved.status_code == 200, saved.text
        before = saved.json()
    def view_records():
        with sqlite3.connect(path) as conn:
            assert conn.execute("SELECT version FROM platform_version").fetchall() == [(17,)]
            return (
                conn.execute("SELECT user_id, version, format FROM recipe_view_preferences").fetchall(),
                conn.execute("SELECT user_id, recipe_id, format FROM recipe_view_overrides").fetchall(),
            )

    records = view_records()
    assert len(records[0]) == len(records[1]) == 1
    assert records[0][0][0] == records[1][0][0]
    assert records[1][0][1] == recipe["id"]
    with TestClient(create_app(path, "fixture")) as client:
        read = client.get(url, headers=headers, params={"recipe_id": recipe["id"]}).json()
        assert read == before
        assert (read["format"], read["recipe_override"]) == ("engineering", "traditional")
        assert client.get("/api/recipes/" + recipe["id"], headers=headers).json() == recipe
    assert view_records() == records


def test_recipe_view_defaults_are_per_user(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        alice = register(client, "alice")
        bob = register(client, "bob")
        client.put("/api/preferences/recipe-view", headers=alice,
                   json={"operation_id": "a", "version": 0, "format": "engineering"})
        assert client.get("/api/preferences/recipe-view", headers=alice).json()["format"] == "engineering"
        assert client.get("/api/preferences/recipe-view", headers=bob).json()["format"] == "traditional"


def view_events(path):
    with sqlite3.connect(path) as conn:
        rows = [json.loads(row[0]) for row in conn.execute("SELECT envelope FROM observations ORDER BY rowid")]
    return [row for row in rows if row["action"] == "display.recipe_view"]


def effects(path):
    with sqlite3.connect(path) as conn:
        return {table: conn.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
                for table in ("recipe_view_preferences", "recipe_view_overrides", "observations",
                              "operations", "revisions")}


def test_retried_default_change_records_one_deliberate_observation(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        body = {"operation_id": "d", "version": 0, "format": "engineering"}
        for _ in range(2):
            assert client.put("/api/preferences/recipe-view", headers=headers, json=body).status_code == 200
        [event] = view_events(path)
        assert event["choice"] == "deliberate"
        assert event["result"] == "engineering" and event["suggestion"] == "traditional"


def test_applying_a_saved_default_records_no_observation(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        client.put("/api/preferences/recipe-view", headers=headers,
                   json={"operation_id": "d", "version": 0, "format": "engineering"})
        before = effects(path)
        for _ in range(2):
            assert client.get("/api/preferences/recipe-view", headers=headers,
                              params={"recipe_id": recipe["id"]}).json()["effective"] == "engineering"
        assert effects(path) == before


def test_override_save_and_clear_record_events_without_a_revision(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        revisions = effects(path)["revisions"]
        url = "/api/preferences/recipe-view"
        for operation, version, choice in (("o1", 0, "engineering"), ("o2", 1, None)):
            body = {"operation_id": operation, "version": version, "recipe_id": recipe["id"],
                    "recipe_format": choice}
            for _ in range(2):
                assert client.put(url, headers=headers, json=body).status_code == 200
        assert [(e["source"], e["result"]) for e in view_events(path)] == [
            (recipe["id"], "engineering"), (recipe["id"], "default")]
        assert view_events(path)[0]["alternatives"] == ["traditional", "engineering"]
        assert view_events(path)[1]["alternatives"] == ["traditional", "engineering", "default"]
        assert effects(path)["revisions"] == revisions


def test_two_readers_in_one_household_keep_opposite_formats(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        alice = register(client, "alice")
        bob = register(client, "bob")
        with sqlite3.connect(path) as conn:
            conn.execute("""UPDATE users SET household_id =
                (SELECT household_id FROM users WHERE username = 'alice') WHERE username = 'bob'""")
        recipe = create_recipe(client, alice)
        url = "/api/preferences/recipe-view"
        client.put(url, headers=alice, json={"operation_id": "a", "version": 0, "format": "engineering"})
        client.put(url, headers=bob, json={"operation_id": "b", "version": 0, "format": "traditional"})
        read = lambda who: client.get(url, params={"recipe_id": recipe["id"]}, headers=who).json()
        assert (read(alice)["effective"], read(bob)["effective"]) == ("engineering", "traditional")
        client.put(url, headers=bob, json={"operation_id": "b2", "version": 1, "recipe_id": recipe["id"],
                                           "recipe_format": "engineering"})
        assert read(alice)["recipe_override"] is None and read(alice)["version"] == 1
        assert read(bob)["effective"] == "engineering"


def test_two_devices_with_one_operation_commit_one_effect(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        login = client.post("/api/login", json={"username": "alice", "password": "password123"})
        assert login.status_code == 200
        second_device = {"Authorization": "Bearer " + login.json()["token"]}
        assert second_device != headers
        body = {"operation_id": "same", "version": 0, "format": "engineering"}
        with ThreadPoolExecutor(2) as pool:
            replies = list(pool.map(
                lambda device: client.put("/api/preferences/recipe-view", headers=device, json=body),
                (headers, second_device)))
        assert [r.status_code for r in replies] == [200, 200]
        assert replies[0].json() == replies[1].json()
        assert len(view_events(path)) == 1


def test_failure_after_the_first_write_rolls_back_every_effect(tmp_path, monkeypatch):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture"), raise_server_exceptions=False) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        before = effects(path)

        def fail(*args, **kwargs):
            raise RuntimeError("observation store unavailable")

        monkeypatch.setattr(view_preferences, "record", fail)
        response = client.put("/api/preferences/recipe-view", headers=headers, json={
            "operation_id": "f", "version": 0, "format": "engineering",
            "recipe_id": recipe["id"], "recipe_format": "engineering"})
        assert response.status_code == 500
        assert effects(path) == before


def test_migration_17_preserves_rows_and_creates_view_tables(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE recipe_view_overrides")
        conn.execute("DROP TABLE recipe_view_preferences")
        conn.execute("UPDATE platform_version SET version = 16")
    engine = open_database(path)
    engine.dispose()
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT version FROM platform_version").fetchone()[0] == 17
        assert conn.execute("SELECT count(*) FROM users").fetchone()[0] == 1
        assert conn.execute("SELECT id FROM recipes").fetchall() == [(recipe["id"],)]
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


def test_backup_inspection_requires_view_tables_only_from_version_17(tmp_path):
    from platform_app.backup import RestoreError, _inspect_sqlite

    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        register(client, "alice")
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE recipe_view_overrides")
        conn.execute("DROP TABLE recipe_view_preferences")
        conn.execute("UPDATE platform_version SET version = 16")
    assert _inspect_sqlite(path)["platform_db_version"] == 16
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE platform_version SET version = 17")
    try:
        _inspect_sqlite(path)
    except RestoreError as exc:
        assert "recipe_view" in str(exc)
    else:
        raise AssertionError("a version 17 backup without view tables must be rejected")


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
    assert stage_restore(backup["manifest_path"], restored)["platform_db_version"] == 17
    with sqlite3.connect(restored) as conn:
        assert conn.execute("SELECT version, format FROM recipe_view_preferences").fetchall() == [(2, "engineering")]
        assert conn.execute("SELECT recipe_id, format FROM recipe_view_overrides").fetchall() == [(recipe["id"], "traditional")]
        assert conn.execute("SELECT p.user_id FROM recipe_view_preferences p JOIN recipe_view_overrides o ON p.user_id = o.user_id JOIN users u ON p.user_id = u.id").fetchall() == conn.execute("SELECT id FROM users").fetchall()


def test_foreign_recipe_is_hidden_even_with_a_stale_version(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        alice = register(client, "alice")
        bob = register(client, "bob")
        recipe = create_recipe(client, alice)
        response = client.put("/api/preferences/recipe-view", headers=bob, json={
            "operation_id": "f", "version": 7, "recipe_id": recipe["id"], "recipe_format": "engineering"})
        assert response.status_code == 404


def test_a_default_change_that_names_a_recipe_keeps_its_override(tmp_path):
    with TestClient(create_app(tmp_path / "platform.sqlite", "fixture")) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        url = "/api/preferences/recipe-view"
        client.put(url, headers=headers, json={"operation_id": "o", "version": 0,
                                               "recipe_id": recipe["id"], "recipe_format": "traditional"})
        saved = client.put(url, headers=headers, json={"operation_id": "d", "version": 1,
                                                       "recipe_id": recipe["id"], "format": "engineering"})
        assert saved.status_code == 200, saved.text
        assert saved.json()["recipe_override"] == "traditional"
        assert client.put(url, headers=headers, json={
            "operation_id": "bare", "version": 2, "recipe_id": recipe["id"]}).status_code == 422


def test_archiving_preserves_view_and_purge_removes_only_its_override(tmp_path):
    path = tmp_path / "platform.sqlite"
    with TestClient(create_app(path, "fixture")) as client:
        headers = register(client, "alice")
        recipe = create_recipe(client, headers)
        other = create_recipe(client, headers, operation="other")
        url = "/api/preferences/recipe-view"
        default = {"operation_id": "default", "version": 0, "format": "engineering"}
        override = {"operation_id": "override", "version": 1, "recipe_id": recipe["id"],
                    "recipe_format": "traditional"}
        other_override = {"operation_id": "other-override", "version": 2, "recipe_id": other["id"],
                          "recipe_format": "traditional"}
        for write in (default, override, other_override):
            assert client.put(url, headers=headers, json=write).status_code == 200
        recipe_url = "/api/recipes/" + recipe["id"]
        archived = client.post(recipe_url + "/archive", headers=headers, json={
            "operation_id": "archive", "base_revision": recipe["revision_id"]})
        assert archived.status_code == 200, archived.text
        assert client.get(url, headers=headers, params={"recipe_id": recipe["id"]}).json()["recipe_override"] == "traditional"
        preview = client.get(recipe_url + "/dependencies", headers=headers).json()
        purged = client.post(recipe_url + "/purge", headers=headers, json={
            "operation_id": "purge", "base_revision": archived.json()["revision_id"],
            "confirmation": preview["confirmation"]})
        assert purged.status_code == 200, purged.text
        assert client.get(url, headers=headers, params={"recipe_id": recipe["id"]}).status_code == 404
        assert client.put(url, headers=headers, json=override).status_code == 410
        assert client.get(url, headers=headers).json() == {"version": 3, "format": "engineering"}
        assert client.get(url, headers=headers, params={"recipe_id": other["id"]}).json()["recipe_override"] == "traditional"
        with sqlite3.connect(path) as conn:
            assert conn.execute("SELECT recipe_id FROM recipe_view_overrides").fetchall() == [(other["id"],)]
