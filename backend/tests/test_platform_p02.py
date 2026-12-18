"""P02 uses only disposable file-backed installations and synthetic source bytes."""

from concurrent.futures import ThreadPoolExecutor
import sqlite3

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app.database import BASELINE, open_database, write_transaction
from platform_app.main import create_app
from tests.test_platform_p01 import register

HTML = b"""<html><nav>Menu</nav><script>window.evil=1</script>
<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li><li>Salt</li>
<li>1 &frac12; cups water</li></ul><h2>Directions</h2><ol><li>Simmer</li><li>Serve</li></ol>
<iframe src='https://example.invalid'>bad</iframe></html>"""


@pytest.fixture
def app(tmp_path):
    application = create_app(tmp_path / "platform.sqlite", "fixture-code")
    yield application
    application.state.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield client


def capture(client, auth, key="capture", body=HTML, media="text/html", **headers):
    return client.post("/api/imports", content=body, headers={
        **auth, "Content-Type": media, "X-Import-Key": key, **headers})


def decision(client, auth, draft, kind, key):
    return client.post(f"/api/imports/{draft['id']}/{kind}", headers=auth,
                       json={"operation_id": key, "revision": draft["revision"]})


def test_capture_review_approve_and_replay(client, app):
    auth = register(client)
    response = capture(client, auth, **{"X-Source-Origin": "https://example.org/recipe?token=private#section"})
    assert response.status_code == 201
    draft = response.json()
    assert draft["source"]["origin"] == "https://example.org/recipe"
    assert capture(client, auth, **{"X-Source-Origin": "https://example.org/recipe?token=private#section"}).json() == draft
    assert capture(client, auth, body=b"different").status_code == 409
    assert [l["text"] for l in draft["document"]["ingredients"]] == ["Salt", "Salt", "1 ½ cups water"]
    assert [l["text"] for l in draft["document"]["steps"]] == ["Simmer", "Serve"]
    spans = str(draft["evidence"]["spans"])
    assert "window.evil" not in spans and "Menu" not in spans and "bad" not in spans
    assert client.get("/api/recipes", headers=auth).json() == []
    assert client.get(f"/api/imports/{draft['id']}/source", headers=auth).content == HTML
    doc = draft["document"]
    doc["ingredients"][0]["text"] = "Sea salt"
    body = {"operation_id": "correct", "revision": draft["revision"], "document": doc}
    corrected = client.put(f"/api/imports/{draft['id']}", json=body, headers=auth).json()
    assert corrected["original_document"]["ingredients"][0]["text"] == "Salt"
    assert corrected["document"]["ingredients"][0]["text"] == "Sea salt"
    assert client.put(f"/api/imports/{draft['id']}", json=body, headers=auth).json() == corrected
    assert decision(client, auth, draft, "approve", "stale").status_code == 409
    approved = decision(client, auth, corrected, "approve", "approve").json()
    assert approved["state"] == "approved"
    assert decision(client, auth, corrected, "approve", "approve").json() == approved
    assert decision(client, auth, corrected, "approve", "double-click").json() == approved
    assert len(client.get("/api/recipes", headers=auth).json()) == 1
    with app.state.engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM source_blobs")).scalar_one() == 1
        assert c.execute(text("SELECT count(*) FROM import_drafts")).scalar_one() == 2
        assert c.execute(text("SELECT count(*) FROM observations WHERE event_key='import.corrected'")).scalar_one() == 1


def test_reject_privacy_and_restart(tmp_path):
    path = tmp_path / "restart.sqlite"
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        alice, bob = register(client), register(client, "bob")
        draft = capture(client, alice, body="Cake\nIngredients\n½ cup flour\nSteps".encode(),
                        media="text/plain").json()
        assert draft["evidence"]["warnings"] == ["Steps are missing"]
        assert client.get(f"/api/imports/{draft['id']}", headers=bob).status_code == 404
        assert client.get(f"/api/imports/{draft['id']}/source", headers=bob).status_code == 404
        assert decision(client, bob, draft, "approve", "foreign").status_code == 404
        rejected = decision(client, alice, draft, "reject", "reject").json()
        assert rejected["state"] == "rejected"
    app.state.engine.dispose()
    reopened = create_app(path)
    with TestClient(reopened) as client:
        assert client.get(f"/api/imports/{draft['id']}", headers=alice).json() == rejected
        assert client.get(f"/api/imports/{draft['id']}/source", headers=alice).status_code == 200
        assert client.get("/api/recipes", headers=alice).json() == []
    reopened.state.engine.dispose()


def test_invalid_and_deduplicated_sources(client, app):
    auth = register(client)
    assert capture(client, {}, key="no-auth").status_code == 401
    assert capture(client, auth, body=b"\xff").status_code == 422
    assert capture(client, auth, body=b"").status_code == 422
    assert capture(client, auth, media="application/octet-stream").status_code == 415
    assert capture(client, auth, **{"X-Source-Origin": "https://user:secret@example.org"}).status_code == 422
    first = capture(client, auth, key="one").json()
    second = capture(client, auth, key="two").json()
    assert first["id"] != second["id"] and first["source"]["digest"] == second["source"]["digest"]
    with app.state.engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM source_blobs")).scalar_one() == 1
        assert c.execute(text("SELECT count(*) FROM import_sources")).scalar_one() == 2


def test_approval_rollback_and_concurrent_requests(client, app):
    auth = register(client)
    draft = capture(client, auth).json()
    with write_transaction(app.state.engine) as c:
        c.exec_driver_sql("""CREATE TRIGGER fail_approval BEFORE INSERT ON observations
            WHEN NEW.event_key = 'import.approved' BEGIN SELECT RAISE(ABORT, 'fixture'); END""")
    with pytest.raises(IntegrityError):
        decision(client, auth, draft, "approve", "failed")
    assert client.get("/api/recipes", headers=auth).json() == []
    assert client.get(f"/api/imports/{draft['id']}", headers=auth).json()["state"] == "review"
    with write_transaction(app.state.engine) as c:
        c.exec_driver_sql("DROP TRIGGER fail_approval")
    def approve(i):
        with TestClient(app) as other:
            return decision(other, auth, draft, "approve", f"approve-{i}").json()["recipe_id"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        ids = list(pool.map(approve, range(2)))
    assert ids[0] == ids[1]
    assert len(client.get("/api/recipes", headers=auth).json()) == 1


def test_v1_forward_migration_preserves_rows(tmp_path):
    path = tmp_path / "v1.sqlite"
    with sqlite3.connect(path) as c:
        for statement in BASELINE:
            c.execute(statement)
        c.execute("INSERT INTO households VALUES ('house')")
    engine = open_database(path)
    with engine.connect() as c:
        assert c.execute(text("SELECT version FROM platform_version")).scalar_one() == 2
        assert c.execute(text("SELECT id FROM households")).scalar_one() == "house"
    engine.dispose()
