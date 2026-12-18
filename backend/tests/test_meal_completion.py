"""Authenticated completion, snapshot, inventory and retry contracts."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from fastapi import HTTPException
from fastapi.testclient import TestClient

from tests.test_concurrency import _build_file_app, _register
from tests.test_prepared_stock import create, credit, dish, link


def start(client, recipes):
    response = client.post("/api/cooking-sessions", json={"title": "Dinner", "dishes": [dish(r) for r in recipes]})
    assert response.status_code == 201, response.text
    return response.json()


def request(session, deduct=True):
    return {"revision": session["revision"], "request_key": str(uuid4()), "deduct": deduct}


def endpoint(session):
    return f"/api/cooking-sessions/{session['id']}/completion"


def stock(client, item, amount, unit="g"):
    response = client.post("/api/inventory", json={"item": item, "quantity": amount, "unit": unit})
    assert response.status_code == 201, response.text
    return response.json()


def test_review_rechecks_and_attributes_frozen_dishes(auth_client):
    a = create(auth_client, "Pasta", ingredients=["100 g flour"])
    b = create(auth_client, "Bread", ingredients=["200 g flour"])
    stock(auth_client, "Flour", 250)
    session = start(auth_client, [a, b])
    edit = auth_client.put(f"/api/recipes/{a['id']}", json={"title": "Changed", "ingredients": ["900 g flour"]})
    assert edit.status_code == 200
    review = auth_client.get(endpoint(session))
    assert review.status_code == 200, review.text
    assert review.json()["availability"][0]["group_need"] == 300
    assert review.json()["availability"][0]["group_have"] == 250
    # Stock changes after review are accounted for in the write transaction.
    stock(auth_client, "Flour", 25)
    body = request(session)
    result = auth_client.post(endpoint(session), json=body)
    assert result.status_code == 201, result.text
    record = result.json()
    assert [d["title"] for d in record["dishes"]] == ["Pasta", "Bread"]
    assert [d["lines"][0]["deducted_base"] for d in record["dishes"]] == [100, 175]
    assert record["deductions"][0]["requested"] == 300
    assert record["deductions"][0]["deducted"] == 275
    assert record["deductions"][0]["before"] == 275
    assert record["deductions"][0]["after"] == 0
    assert record["deductions"][0]["reason"] == "clamped to 0"
    assert auth_client.post(endpoint(session), json=body).json() == record
    assert auth_client.post(endpoint(session), json=request(session)).status_code == 409
    assert auth_client.get("/api/cooking-sessions/history").json() == [record]
    assert auth_client.get("/api/inventory").json()[0]["quantity_base"] == 0
    closed = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    assert closed["progress"]["status"] == "completed"
    assert auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
        "revision": closed["revision"], "action": "resume"
    }).status_code == 409


def test_record_without_deduction_and_stale_revision(auth_client):
    recipe = create(auth_client, "Bread", ingredients=["100 g flour"])
    stock(auth_client, "Flour", 100)
    session = start(auth_client, [recipe])
    body = request(session, False)
    changed = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
        "revision": session["revision"], "action": "pause"
    })
    assert changed.status_code == 200
    conflict = auth_client.post(endpoint(session), json=body)
    assert conflict.status_code == 409
    assert conflict.json()["current"]["revision"] == changed.json()["revision"]
    assert isinstance(conflict.json()["detail"], str)
    body["revision"] = changed.json()["revision"]
    result = auth_client.post(endpoint(session), json=body)
    assert result.status_code == 201, result.text
    assert result.json()["deductions"] == []
    assert auth_client.get("/api/inventory").json()[0]["quantity_base"] == 100


def test_prepared_and_raw_are_distinct_and_failure_rolls_back(auth_client, monkeypatch):
    sauce = create(auth_client, "Sauce", yield_quantity=200, yield_unit="g",
                   ingredients=["100 g tomato"])
    parent = create(auth_client, "Pasta", components=[link(sauce, 200)], ingredients=["100 g pasta"])
    assert credit(auth_client, sauce).status_code == 201
    stock(auth_client, "Tomato", 100)
    stock(auth_client, "Pasta", 100)
    session = start(auth_client, [parent])
    from app.services import prepared_stock

    original = prepared_stock.consume_prepared

    def fail(*args):
        raise HTTPException(409, "Stock changed")

    monkeypatch.setattr(prepared_stock, "consume_prepared", fail)
    body = request(session)
    assert auth_client.post(endpoint(session), json=body).status_code == 409
    assert auth_client.get("/api/cooking-sessions/history").json() == []
    assert sorted(row["quantity_base"] for row in auth_client.get("/api/inventory").json()) == [100, 100]
    monkeypatch.setattr(prepared_stock, "consume_prepared", original)
    result = auth_client.post(endpoint(session), json=body)
    assert result.status_code == 201, result.text
    record = result.json()
    assert sum(row["requested"] or 0 for row in record["deductions"]) == 125
    assert record["prepared"][0]["requested"] == 150
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity_base"] == 0


def test_concurrent_completion_is_once_on_file_database(tmp_path):
    app, engine = _build_file_app(tmp_path / "completion.db")
    try:
        with TestClient(app) as client:
            _register(client)
            recipe = create(client, "Bread", ingredients=["100 g flour"])
            stock(client, "Flour", 200)
            session = start(client, [recipe])
            body = request(session)
            token = client.headers["Authorization"]

            def submit(_):
                with TestClient(app) as other:
                    return other.post(endpoint(session), json=body, headers={"Authorization": token})

            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = list(pool.map(submit, range(2)))
            assert [r.status_code for r in responses] == [201, 201]
            assert responses[0].json() == responses[1].json()
            assert len(client.get("/api/cooking-sessions/history").json()) == 1
            assert client.get("/api/inventory").json()[0]["quantity_base"] == 100
    finally:
        engine.dispose()


def test_completion_requires_authentication(client):
    assert client.get("/api/cooking-sessions/history").status_code == 401
    assert client.post("/api/cooking-sessions/1/completion", json={}).status_code == 401


def test_prepared_shortfall_in_converted_units_and_recorded_use(auth_client):
    from app.services.prepared_stock import base_amount

    sauce = create(auth_client, "Sauce", yield_quantity=9, yield_unit="tsp")
    parent = create(auth_client, "Pasta", components=[link(sauce, 9, "tsp")])
    credit_response = auth_client.post("/api/prepared-stock/yield", json={
        "request_key": "sauce-yield", "recipe_id": sauce["id"],
        "recipe_created_at": sauce["created_at"], "actual": 9, "used_now": 0,
        "retained": 9, "unit": "tsp",
    })
    assert credit_response.status_code == 201, credit_response.text
    stock_id = credit_response.json()["stock_id"]
    session = start(auth_client, [parent])
    used = auth_client.post("/api/prepared-stock/use", json={
        "request_key": "other-use", "stock_id": stock_id,
        "amount": base_amount(9, "tsp") - 7, "unit": "ml",
    })
    assert used.status_code == 201, used.text
    review = auth_client.get(endpoint(session)).json()
    assert review["prepared"][0]["have_base"] == 7
    assert review["prepared"][0]["dish_title"] == "Pasta"
    result = auth_client.post(endpoint(session), json=request(session))
    assert result.status_code == 201, result.text
    record = result.json()["prepared"][0]
    assert record["deducted"] == 7
    assert record["before"] == 7
    assert record["after"] == 0
    assert record["reason"] == "clamped to 0"
    assert record["dish_title"] == "Pasta"


def test_already_recorded_prepared_use_is_not_deducted_twice(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=200, yield_unit="g")
    parent = create(auth_client, "Pasta", components=[link(sauce, 100)])
    assert credit(auth_client, sauce).status_code == 201
    session = start(auth_client, [parent])
    key = session["snapshot"]["components"][0]["key"]
    used = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
        "revision": session["revision"], "action": "prepared_use", "item": key,
    })
    assert used.status_code == 200, used.text
    session = used.json()
    result = auth_client.post(endpoint(session), json=request(session, True))
    assert result.status_code == 201, result.text
    assert result.json()["prepared"][0]["reason"] == "recorded earlier"
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity_base"] == 50


def test_legacy_snapshot_does_not_guess_prepared_parent():
    from app.services.meal_completion import _parent_title

    assert _parent_title("[1,\"Sauce\"]", [{"title": "Pasta"}, {"title": "Linked sauce"}]) is None
    assert _parent_title("[3,\"Sauce\"]", [{"title": "Pasta", "position": 3}]) == "Pasta"
