"""File-backed meal recording races and retry contracts."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from fastapi.testclient import TestClient

from tests.test_concurrency import _build_file_app, _register
from tests.test_meal_completion import endpoint, request, start, stock
from tests.test_partial_completion import body, partial_endpoint
from tests.test_prepared_stock import create


def test_partial_and_full_race_refreshes_loser(tmp_path):
    path = tmp_path / "race.db"
    app, engine = _build_file_app(path)
    other, other_engine = _build_file_app(path)
    try:
        with TestClient(app) as client, TestClient(other):
            _register(client)
            recipe = create(client, "Bread", ingredients=["100 g flour"])
            stock(client, "Flour", 300)
            session = start(client, [recipe])
            component = client.get(endpoint(session)).json()["components"][0]
            full = request(session)
            partial = body(session, component)
            barrier = Barrier(2)

            def submit(args):
                target, url, payload = args
                with TestClient(target) as worker:
                    barrier.wait(timeout=10)
                    return worker.post(url, json=payload, headers=client.headers)

            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = list(pool.map(submit, [(app, endpoint(session), full),
                                                    (other, partial_endpoint(session), partial)]))
            assert sorted(r.status_code for r in responses) == [201, 409]
            loser = next(r for r in responses if r.status_code == 409).json()
            current = client.get(f"/api/cooking-sessions/{session['id']}").json()
            assert loser["current"]["revision"] == current["revision"]
            winner = next(r for r in responses if r.status_code == 201).json()
            url, payload = (partial_endpoint(session), partial) if winner["partial"] else (endpoint(session), full)
            assert client.post(url, json=payload).json() == winner
            assert len(client.get("/api/cooking-sessions/history").json()) == 1
            assert client.get("/api/inventory").json()[0]["quantity_base"] == 200
            if winner["partial"]:
                assert client.post(endpoint(session), json=request(current)).status_code == 201
                assert client.get("/api/inventory").json()[0]["quantity_base"] == 200
    finally:
        engine.dispose()
        other_engine.dispose()


def test_independent_meals_share_last_stock_with_honest_audits(tmp_path):
    path = tmp_path / "stock.db"
    app, engine = _build_file_app(path)
    other, other_engine = _build_file_app(path)
    try:
        with TestClient(app) as client, TestClient(other):
            _register(client)
            recipe = create(client, "Bread", ingredients=["100 g flour"])
            stock(client, "Flour", 150)
            sessions = [start(client, [recipe]), start(client, [recipe])]
            barrier = Barrier(2)

            def submit(args):
                target, session = args
                with TestClient(target) as worker:
                    barrier.wait(timeout=10)
                    return worker.post(endpoint(session), json=request(session), headers=client.headers)

            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = list(pool.map(submit, zip([app, other], sessions, strict=True)))
            assert [r.status_code for r in responses] == [201, 201]
            entries = [r.json()["deductions"][0] for r in responses]
            assert sorted((e["before"], e["deducted"], e["after"]) for e in entries) == [
                (50, 50, 0), (150, 100, 50)]
            assert client.get("/api/inventory").json()[0]["quantity_base"] == 0
            assert len(client.get("/api/cooking-sessions/history").json()) == 2
    finally:
        engine.dispose()
        other_engine.dispose()


def test_retry_identity_cannot_cross_recording_types_or_sessions(auth_client):
    recipe = create(auth_client, "Bread", ingredients=["100 g flour"])
    stock(auth_client, "Flour", 300)
    first, second = start(auth_client, [recipe]), start(auth_client, [recipe])
    component = auth_client.get(endpoint(first)).json()["components"][0]
    payload = body(first, component)
    assert auth_client.post(partial_endpoint(first), json=payload).status_code == 201
    collision = {**request(second), "request_key": payload["request_key"]}
    conflict = auth_client.post(endpoint(second), json=collision)
    assert conflict.status_code == 409
    assert conflict.json()["current"]["id"] == second["id"]
    assert auth_client.get("/api/inventory").json()[0]["quantity_base"] == 200

def test_full_identity_cannot_be_reused_for_partial(auth_client):
    recipe = create(auth_client, "Bread", ingredients=["100 g flour"])
    stock(auth_client, "Flour", 300)
    first, second = start(auth_client, [recipe]), start(auth_client, [recipe])
    component = auth_client.get(endpoint(second)).json()["components"][0]
    full = request(first)
    assert auth_client.post(endpoint(first), json=full).status_code == 201
    collision = {**body(second, component), "request_key": full["request_key"]}
    response = auth_client.post(partial_endpoint(second), json=collision)
    assert response.status_code == 409
    assert response.json()["current"]["id"] == second["id"]
    assert auth_client.get("/api/inventory").json()[0]["quantity_base"] == 200


def test_failed_partial_rolls_back_on_file_database(tmp_path, monkeypatch):
    from fastapi import HTTPException
    from app.services import partial_completion

    app, engine = _build_file_app(tmp_path / "rollback.db")
    try:
        with TestClient(app) as client:
            _register(client)
            recipe = create(client, "Dough", yield_quantity=1000, yield_unit="g",
                            ingredients=["100 g flour"])
            stock(client, "Flour", 300)
            session = start(client, [recipe])
            component = client.get(endpoint(session)).json()["components"][0]
            payload = body(session, component, actual=1000, used_now=400, retained=600)
            credit = partial_completion._credit

            def fail(*args):
                credit(*args)
                raise HTTPException(409, "Forced rollback")

            monkeypatch.setattr(partial_completion, "_credit", fail)
            assert client.post(partial_endpoint(session), json=payload).status_code == 409
            assert client.get("/api/inventory").json()[0]["quantity_base"] == 300
            assert client.get("/api/prepared-stock").json() == []
            assert client.get("/api/cooking-sessions/history").json() == []
            current = client.get(f"/api/cooking-sessions/{session['id']}").json()
            assert current["revision"] == session["revision"]
            monkeypatch.setattr(partial_completion, "_credit", credit)
            assert client.post(partial_endpoint(session), json=payload).status_code == 201
            assert client.get("/api/inventory").json()[0]["quantity_base"] == 200
    finally:
        engine.dispose()
