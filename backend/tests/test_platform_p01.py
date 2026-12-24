"""P01 boundary tests use isolated file-backed installations."""

import json
import sqlite3

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app.database import open_database, write_transaction
from platform_app.main import create_app
from tests.platform_fixtures import as_saved, installation, race_writes, recipe_of, whole


@pytest.fixture
def app(tmp_path):
    with installation(tmp_path / "platform.sqlite") as instance:
        yield instance.app


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield client


def register(client, name="alice"):
    response = client.post("/api/register", json={"username": name, "password": "password123"},
                           headers={"X-Registration-Code": "fixture-code"})
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


def save(client, auth, operation="create", document=None, recipe=None, base=None):
    body = {"operation_id": operation, "base_revision": base,
            "document": document or {"title": "Soup", "ingredients": [{"text": "Salt"}, {"text": "Salt"}],
                                     "steps": [{"text": "Simmer"}, {"text": "Serve"}]}}
    if recipe:
        body["document"] = whole(body["document"])
        return client.put("/api/recipes/" + recipe, json=body, headers=auth)
    return client.post("/api/recipes", json=body, headers=auth)


def test_auth_isolation_and_login(client):
    assert client.get("/api/recipes").status_code == 401
    assert client.post("/api/register", json={"username": "alice", "password": "password123"}).status_code == 403
    alice = register(client)
    bob = register(client, "bob")
    recipe = save(client, alice).json()
    assert client.get("/api/recipes", headers=bob).json()["recipes"] == []
    assert client.get("/api/recipes/" + recipe["id"], headers=bob).status_code == 404
    assert save(client, bob, "foreign", recipe["document"], recipe["id"], recipe["revision_id"]).status_code == 404
    assert client.post("/api/login", json={"username": "alice", "password": "wrongpass"}).status_code == 401
    assert client.post("/api/login", json={"username": "ALICE", "password": "password123"}).status_code == 200


def test_identity_reorder_edit_conflict_and_retry(client, app):
    auth = register(client)
    first = save(client, auth).json()
    assert save(client, auth).json() == first
    assert save(client, auth, document={"title": "Different"}).status_code == 409
    document = first["document"]
    ids = [line["id"] for line in document["ingredients"]]
    assert len(set(ids)) == 2
    document["ingredients"].reverse()
    document["ingredients"][0]["text"] = "Pepper"
    response = save(client, auth, "edit", document, first["id"], first["revision_id"])
    assert response.status_code == 200
    second = response.json()
    assert [line["id"] for line in second["document"]["ingredients"]] == ids[::-1]
    assert save(client, auth, "edit", document, first["id"], first["revision_id"]).json() == second
    assert save(client, auth, "stale", document, first["id"], first["revision_id"]).status_code == 409
    unchanged = save(client, auth, "noop", second["document"], first["id"], second["revision_id"]).json()
    assert unchanged["revision_id"] == second["revision_id"]
    with app.state.engine.connect() as connection:
        revisions = connection.execute(text("SELECT document FROM revisions ORDER BY number")).scalars().all()
        observations = connection.execute(text("SELECT envelope FROM observations")).scalars().all()
    assert json.loads(revisions[0])["ingredients"][0]["text"] == "Salt"
    assert len(revisions) == len(observations) == 2
    assert json.loads(observations[0])["alternatives"] is None


def test_foreign_and_duplicate_line_ids_rejected(client):
    auth = register(client)
    first = save(client, auth).json()
    other = save(client, auth, "other").json()
    assert save(client, auth, "foreign", other["document"], first["id"], first["revision_id"]).status_code == 422
    doc = first["document"]
    doc["steps"].append(doc["steps"][0])
    assert save(client, auth, "duplicate", doc, first["id"], first["revision_id"]).status_code == 422


def test_rollback_observation_failure(client, app):
    auth = register(client)
    with write_transaction(app.state.engine) as connection:
        connection.exec_driver_sql("CREATE TRIGGER fail_observation BEFORE INSERT ON observations BEGIN SELECT RAISE(ABORT, 'fixture failure'); END")
    with pytest.raises(IntegrityError):
        save(client, auth)
    with app.state.engine.connect() as connection:
        for table in ("recipes", "revisions", "observations", "operations"):
            assert connection.execute(text(f"SELECT count(*) FROM {table}")).scalar_one() == 0


def test_two_connections_race(client, app):
    auth = register(client)
    first = save(client, auth).json()
    def update(index):
        with TestClient(app, raise_server_exceptions=False) as another:
            return save(another, auth, f"edit-{index}", {"title": f"Soup {index}"},
                        first["id"], first["revision_id"]).status_code
    results = race_writes(app.state.engine, lambda: update(0), lambda: update(1))
    assert sorted(results) == [200, 409]
    with app.state.engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM revisions")).scalar_one() == 2


def test_installation_restart_and_legacy_refusal(tmp_path):
    legacy = tmp_path / "legacy.sqlite"
    with sqlite3.connect(legacy) as connection:
        connection.execute("CREATE TABLE recipes (id INTEGER PRIMARY KEY)")
    original = legacy.read_bytes()
    with pytest.raises(RuntimeError, match="unrecognized"):
        open_database(legacy)
    assert legacy.read_bytes() == original
    path = tmp_path / "new.sqlite"
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        recipe = save(client, auth, document={"title": "Title only"}).json()
    app.state.engine.dispose()
    restarted = create_app(path)
    with TestClient(restarted) as client:
        assert as_saved(client.get("/api/recipes/" + recipe["id"], headers=auth).json()) == recipe_of(recipe)
    restarted.state.engine.dispose()

def test_logout_revokes_token(client):
    auth = register(client)
    assert client.post("/api/logout", headers=auth).status_code == 200
    assert client.get("/api/recipes", headers=auth).status_code == 401


def test_failed_edit_keeps_head_and_observation_scope(client, app):
    auth = register(client)
    first = save(client, auth).json()
    with write_transaction(app.state.engine) as connection:
        envelope = json.loads(connection.execute(text("SELECT envelope FROM observations")).scalar_one())
        assert envelope["actor_id"] and envelope["household_id"]
        assert envelope["source"] == first["id"]
        assert envelope["revision"] == first["revision_id"]
        assert envelope["version"] == 1
        connection.exec_driver_sql("CREATE TRIGGER fail_edit BEFORE INSERT ON observations BEGIN SELECT RAISE(ABORT, 'fixture'); END")
    with pytest.raises(IntegrityError):
        save(client, auth, "edit", {"title": "Changed"}, first["id"], first["revision_id"])
    assert as_saved(client.get("/api/recipes/" + first["id"], headers=auth).json()) == recipe_of(first)
    with app.state.engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM revisions")).scalar_one() == 1
        assert connection.execute(text("SELECT count(*) FROM operations")).scalar_one() == 1


@pytest.mark.parametrize("field", sorted(whole({"title": "Soup"})))
def test_a_replacement_names_every_field(client, field):
    auth = register(client)
    first = save(client, auth).json()
    document = {name: value for name, value in first["document"].items() if name != field}
    url = "/api/recipes/" + first["id"]
    refused = client.put(url, headers=auth, json={"operation_id": "partial", "base_revision": first["revision_id"],
                                                  "document": document})
    assert refused.status_code == 422 and field in refused.text
    assert as_saved(client.get(url, headers=auth).json()) == recipe_of(first)
