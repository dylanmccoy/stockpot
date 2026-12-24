"""H03: the household deployment, driven as an operator drives it. Linux only."""
import sqlite3

import pytest
from fastapi.testclient import TestClient

from platform_app.main import create_app


def test_health_tells_only_three_things(tmp_path, monkeypatch):
    monkeypatch.setattr("platform_app.build.current", lambda: "abc123")
    app = create_app(tmp_path / "platform.sqlite", "a-code")
    with TestClient(app) as client:
        answer = client.get("/api/health")
        assert (answer.status_code, answer.json()) == (200, {
            "status": "ok", "build": "abc123", "registration_open": True})
        assert answer.headers["Cache-Control"] == "no-store"
        app.state.engine.dispose()
        (tmp_path / "platform.sqlite").write_bytes(b"not a database, for a long while" * 200)
        broken = client.get("/api/health")
        assert broken.status_code == 503
        assert set(broken.json()["detail"]) == {"code", "message"}


@pytest.mark.parametrize("code", [None, ""])
def test_closed_registration_still_takes_a_join_code(tmp_path, code):
    path = tmp_path / "platform.sqlite"
    person = {"password": "password123"}
    with TestClient(create_app(path, "a-code")) as open_app:
        alice = open_app.post("/api/register", json={"username": "alice", **person},
                              headers={"X-Registration-Code": "a-code"}).json()["token"]
        headers = {"Authorization": f"Bearer {alice}"}
        open_app.post("/api/join-codes", json={"operation_id": "one", "code": "7K3MQ9ZT4XWN2HRB"},
                      headers=headers).raise_for_status()
    with TestClient(create_app(path, code)) as closed:
        assert closed.get("/api/health").json()["registration_open"] is False
        for headers in ({}, {"X-Registration-Code": ""}, {"X-Registration-Code": "a-code"}):
            assert closed.post("/api/register", json={"username": "eve", **person}, headers=headers).status_code == 403
        joined = closed.post("/api/register", json={"username": "bob", **person, "join_code": "7K3M-Q9ZT-4XWN-2HRB"})
        assert joined.status_code == 201
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT count(*) FROM households").fetchone() == (1,)
        assert db.execute("SELECT username FROM users ORDER BY username").fetchall() == [("alice",), ("bob",)]
