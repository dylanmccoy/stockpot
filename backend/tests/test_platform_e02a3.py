"""Saved kitchen display settings (E02A3)."""
import json
import sqlite3

from fastapi.testclient import TestClient
import pytest

from platform_app import view_preferences
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.main import create_app
from tests.platform_fixtures import race_writes
from tests.test_platform_e02a1 import create_recipe, register

URL = "/api/preferences/kitchen-view"
DEFAULTS = {"version": 0, "density": "comfortable", "text_size": 100, "theme": "device", "monochrome": False}


def body(operation="k1", version=0, **changes):
    return {"operation_id": operation, "version": version, "density": "comfortable", "text_size": 100,
            "theme": "device", "monochrome": False, **changes}


@pytest.fixture
def path(tmp_path):
    return tmp_path / "platform.sqlite"


@pytest.fixture
def client(path):
    with TestClient(create_app(path, "fixture"), raise_server_exceptions=False) as client:
        yield client


@pytest.fixture
def alice(client):
    return register(client, "alice")


def events(path):
    with sqlite3.connect(path) as database:
        return [json.loads(row[0]) for row in database.execute("SELECT envelope FROM observations")
                if json.loads(row[0])["action"] == "display.kitchen_view"]


def snapshot(path, excluded=()):
    with sqlite3.connect(path) as database:
        tables = [r[0] for r in database.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
        return {t: sorted(map(repr, database.execute(f'SELECT * FROM "{t}"')))
                for t in tables if t not in excluded}


def test_signed_out_reads_and_saves_are_rejected(client):
    assert client.get(URL).status_code == 401
    assert client.put(URL, json=body()).status_code == 401


def test_kitchen_view_defaults(client, alice):
    assert client.get(URL, headers=alice).json() == DEFAULTS


def test_two_readers_in_one_household_keep_their_own_settings(client, alice, path):
    bob = register(client, "bob")
    with sqlite3.connect(path) as database:
        database.execute("""UPDATE users SET household_id =
            (SELECT household_id FROM users WHERE username = 'alice') WHERE username = 'bob'""")
    saved = client.put(URL, headers=alice, json=body(text_size=150, density="compact"))
    assert saved.status_code == 200, saved.text
    expected = {**DEFAULTS, "version": 1, "text_size": 150, "density": "compact"}
    assert saved.json() == expected
    assert client.get(URL, headers=alice).json() == expected
    assert client.get(URL, headers=bob).json() == DEFAULTS


@pytest.mark.parametrize("payload", [
    body(density="wide"), body(text_size=110), body(text_size="150"), body(theme="sepia"),
    body(monochrome="yes"), body(monochrome=1), body(extra=True),
    {key: value for key, value in body().items() if key != "theme"},
])
def test_invalid_settings_change_nothing(client, alice, path, payload):
    before = snapshot(path)
    assert client.put(URL, headers=alice, json=payload).status_code == 422
    assert snapshot(path) == before


def test_a_stale_save_keeps_newer_settings(client, alice):
    assert client.put(URL, headers=alice, json=body(theme="dark")).status_code == 200
    stale = client.put(URL, headers=alice, json=body("k2", text_size=200))
    assert stale.status_code == 409
    assert client.get(URL, headers=alice).json() == {**DEFAULTS, "version": 1, "theme": "dark"}


def test_replay_returns_the_first_result_and_changed_input_conflicts(client, alice, path):
    first = client.put(URL, headers=alice, json=body(text_size=150)).json()
    assert client.put(URL, headers=alice, json=body("k2", 1, text_size=200)).status_code == 200
    assert client.put(URL, headers=alice, json=body(text_size=150)).json() == first
    assert client.put(URL, headers=alice, json=body(text_size=125)).status_code == 409
    assert len(events(path)) == 2


def test_two_devices_commit_one_save(path):
    app = create_app(path, "fixture")
    with TestClient(app) as client:
        first = register(client, "alice")
        token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        payload = body(text_size=150, theme="dark")
        responses = race_writes(app.state.engine, *(
            lambda headers=headers: client.put(URL, headers=headers, json=payload)
            for headers in (first, {"Authorization": "Bearer " + token})))
    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json() == responses[1].json()
    assert responses[0].json()["version"] == 1
    assert len(events(path)) == 2


def test_a_failed_save_rolls_back(client, alice, path, monkeypatch):
    before = snapshot(path)
    real, calls = view_preferences.record, []

    def fail_second(*args):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("injected")
        real(*args)

    monkeypatch.setattr(view_preferences, "record", fail_second)
    assert client.put(URL, headers=alice, json=body(text_size=150, theme="dark")).status_code == 500
    assert snapshot(path) == before


def test_changed_settings_record_one_observation_each(client, alice, path):
    client.put(URL, headers=alice, json=body(text_size=150))
    client.put(URL, headers=alice, json=body(text_size=150))
    client.put(URL, headers=alice, json=body("k2", 1, text_size=150))
    [event] = events(path)
    assert event["choice"] == "deliberate"
    assert event["source"] == "kitchen.text_size"
    assert (event["suggestion"], event["result"], event["revision"]) == ("100", "150", None)
    assert event["alternatives"] == ["100", "125", "150", "200"]


def test_reading_settings_records_nothing(client, alice, path):
    client.put(URL, headers=alice, json=body(monochrome=True))
    before = snapshot(path)
    client.get(URL, headers=alice)
    assert snapshot(path) == before


def test_display_changes_create_no_other_effects(client, alice, path):
    create_recipe(client, alice)
    # Observations and their order are the only record of a change besides the settings and saved reply.
    excluded = ("kitchen_view_preferences", "observations", "learning_observation_order", "sqlite_sequence",
                "operations")
    before = snapshot(path, excluded)
    client.put(URL, headers=alice, json=body(density="compact", text_size=200, theme="dark", monochrome=True))
    client.get(URL, headers=alice)
    assert snapshot(path, excluded) == before


def test_kitchen_settings_and_recipe_format_keep_separate_versions(client, alice):
    view = "/api/preferences/recipe-view"
    client.patch(view, headers=alice, json={"operation_id": "v", "version": 0, "format": "engineering"})
    assert client.put(URL, headers=alice, json=body(theme="dark")).json()["version"] == 1
    assert client.get(view, headers=alice).json() == {"version": 1, "format": "engineering"}


def test_kitchen_settings_survive_restart_and_restore(tmp_path, path):
    with TestClient(create_app(path, "fixture")) as client:
        alice, bob = register(client, "alice"), register(client, "bob")
        client.put(URL, headers=alice, json=body(text_size=200))
        client.put(URL, headers=bob, json=body(theme="dark"))
        expected = [client.get(URL, headers=h).json() for h in (alice, bob)]
    before = snapshot(path)
    with TestClient(create_app(path, "fixture")) as client:
        assert [client.get(URL, headers=h).json() for h in (alice, bob)] == expected
    assert snapshot(path)["kitchen_view_preferences"] == before["kitchen_view_preferences"]
    backup = create_platform_backup(path, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    with TestClient(create_app(restored, "fixture")) as client:
        # A restore ends every sign-in, so both readers sign in again.
        readers = [{"Authorization": "Bearer " + client.post(
            "/api/login", json={"username": name, "password": "password123"}).json()["token"]}
            for name in ("alice", "bob")]
        assert [client.get(URL, headers=h).json() for h in readers] == expected
