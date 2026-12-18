"""Partial recording preserves frozen inputs, yields and retry identities."""
from uuid import uuid4

from fastapi import HTTPException

from tests.test_meal_completion import endpoint, request, start, stock
from tests.test_prepared_stock import create, link


def partial_endpoint(session):
    return f"/api/cooking-sessions/{session['id']}/partial"


def body(session, component, **values):
    return {"request_key": str(uuid4()), "revision": session["revision"], "deduct": True,
            "components": [{"key": component["key"],
                "quantities": {str(line["ingredient_id"]): line["quantity"] for line in component["lines"]},
                **values}]}


def test_partial_yield_then_finish_without_charging_raw_twice(auth_client):
    dough = create(auth_client, "Dough", yield_quantity=1000, yield_unit="g",
                   ingredients=[{"item": "Flour", "quantity": 600, "unit": "g"}])
    pizza = create(auth_client, "Pizza", ingredients=[{"item": "Cheese", "quantity": 100, "unit": "g"}],
                   components=[link(dough, 400, batch="Base")])
    stock(auth_client, "Flour", 1000)
    stock(auth_client, "Cheese", 200)
    session = start(auth_client, [pizza])
    review = auth_client.get(endpoint(session)).json()
    parent, child = review["components"]
    assert child["parent_key"] == parent["key"]
    assert child["expected_yield"] == 400
    # A parent cannot be recorded while its freshly made preparation is unrecorded.
    assert auth_client.post(partial_endpoint(session), json=body(session, parent)).status_code == 422
    payload = body(session, child, actual=1000, used_now=400, retained=600)
    payload["components"][0]["quantities"][str(child["lines"][0]["ingredient_id"])] = 550
    result = auth_client.post(partial_endpoint(session), json=payload)
    assert result.status_code == 201, result.text
    assert result.json()["partial"]
    assert result.json()["yields"][0]["retained"] == 600
    assert auth_client.post(partial_endpoint(session), json=payload).json() == result.json()
    assert auth_client.post(partial_endpoint(session), json={**payload, "deduct": False}).status_code == 409
    assert auth_client.post(partial_endpoint(session), json=body(session, child)).status_code == 409
    url = f"/api/cooking-sessions/{session['id']}"
    state = auth_client.get(url).json()
    assert state["progress"]["recorded_components"] == [child["key"]]
    for action in ("pause", "resume"):
        response = auth_client.patch(url, json={"action": action, "revision": state["revision"]})
        assert response.status_code == 200, response.text
        state = response.json()
    # Frozen inputs remain valid after a source edit.
    assert auth_client.put(f"/api/recipes/{dough['id']}", json={"title": "Edited"}).status_code == 200
    finish = auth_client.post(endpoint(session), json=request(state))
    assert finish.status_code == 201, finish.text
    inventory = {row["item"]: row["quantity_base"] for row in auth_client.get("/api/inventory").json()}
    assert inventory["Flour"] == 450
    assert inventory["Cheese"] == 100
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity_base"] == 600
    assert len(auth_client.get("/api/cooking-sessions/history").json()) == 2


def test_abandon_keeps_only_recorded_components(auth_client):
    a = create(auth_client, "Soup", ingredients=["100 g carrots"])
    b = create(auth_client, "Bread", ingredients=["100 g flour"])
    stock(auth_client, "carrots", 200)
    stock(auth_client, "flour", 200)
    session = start(auth_client, [a, b])
    component = auth_client.get(endpoint(session)).json()["components"][0]
    result = auth_client.post(partial_endpoint(session), json=body(session, component))
    assert result.status_code == 201, result.text
    url = f"/api/cooking-sessions/{session['id']}"
    state = auth_client.get(url).json()
    response = auth_client.patch(url, json={"action": "abandon", "revision": state["revision"]})
    assert response.status_code == 200
    assert auth_client.post(endpoint(session), json=request(response.json())).status_code == 409
    inventory = {row["item"]: row["quantity_base"] for row in auth_client.get("/api/inventory").json()}
    assert inventory == {"carrots": 100, "flour": 200}
    assert len(auth_client.get("/api/cooking-sessions/history").json()) == 1


def test_failed_credit_rolls_back_all_partial_writes(auth_client, monkeypatch):
    import app.services.partial_completion as partial
    recipe = create(auth_client, "Dough", yield_quantity=1000, yield_unit="g", ingredients=["100 g flour"])
    stock(auth_client, "flour", 200)
    session = start(auth_client, [recipe])
    component = auth_client.get(endpoint(session)).json()["components"][0]
    payload = body(session, component, actual=1000, used_now=400, retained=600)
    original = partial._credit

    def fail(*args):
        original(*args)
        raise HTTPException(409, "Credit failed")

    monkeypatch.setattr(partial, "_credit", fail)
    assert auth_client.post(partial_endpoint(session), json=payload).status_code == 409
    assert auth_client.get("/api/inventory").json()[0]["quantity_base"] == 200
    assert auth_client.get("/api/prepared-stock").json() == []
    assert auth_client.get("/api/cooking-sessions/history").json() == []
    assert auth_client.get(f"/api/cooking-sessions/{session['id']}").json()["revision"] == session["revision"]

def test_retained_output_is_used_when_parent_finishes(auth_client):
    dough = create(auth_client, "Dough", yield_quantity=1000, yield_unit="g", ingredients=["600 g flour"])
    pizza = create(auth_client, "Pizza", components=[link(dough, 400, batch="Base")])
    stock(auth_client, "flour", 1000)
    session = start(auth_client, [pizza])
    child = auth_client.get(endpoint(session)).json()["components"][1]
    response = auth_client.post(partial_endpoint(session), json=body(
        session, child, actual=1000, used_now=0, retained=1000))
    assert response.status_code == 201, response.text
    state = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    review = auth_client.get(endpoint(session)).json()
    assert review["prepared"][0]["requested"] == 400
    finish = auth_client.post(endpoint(session), json=request(state))
    assert finish.status_code == 201, finish.text
    assert finish.json()["prepared"][0]["deducted"] == 400
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity_base"] == 600
    assert auth_client.get("/api/inventory").json()[0]["quantity_base"] == 760


def test_legacy_nested_dishes_credit_the_correct_recipe(auth_client, built_app):
    from app.models import CookingSession
    dough = create(auth_client, "Dough", yield_quantity=1000, yield_unit="g")
    pizza = create(auth_client, "Pizza", components=[link(dough, 400, batch="Base")])
    salad = create(auth_client, "Salad", yield_quantity=2, yield_unit="servings")
    session = start(auth_client, [pizza, salad])
    with built_app.state.session_factory() as db:
        row = db.get(CookingSession, session["id"])
        snapshot = {key: value for key, value in row.snapshot.items() if key != "recordable"}
        snapshot["dishes"] = [{key: value for key, value in dish.items()
                               if key not in ("component_parent_index", "component_path")}
                              for dish in snapshot["dishes"]]
        row.snapshot = snapshot
        db.commit()
    component = auth_client.get(endpoint(session)).json()["components"][1]
    assert component["recipe_id"] == salad["id"]
    assert component["yield_unit"] == "servings"
    response = auth_client.post(partial_endpoint(session), json=body(
        session, component, actual=2, used_now=0, retained=2))
    assert response.status_code == 201, response.text
    assert auth_client.get("/api/prepared-stock").json()[0]["recipe_id"] == salad["id"]

def test_concurrent_partial_retry_is_once(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from fastapi.testclient import TestClient
    from tests.test_concurrency import _build_file_app, _register
    app, engine = _build_file_app(tmp_path / "partial.db")
    try:
        with TestClient(app) as client:
            _register(client)
            recipe = create(client, "Dough", yield_quantity=1000, yield_unit="g", ingredients=["100 g flour"])
            stock(client, "flour", 200)
            session = start(client, [recipe])
            component = client.get(endpoint(session)).json()["components"][0]
            payload = body(session, component, actual=1000, used_now=400, retained=600)
            token = client.headers["Authorization"]

            def submit(_):
                with TestClient(app) as other:
                    return other.post(partial_endpoint(session), json=payload, headers={"Authorization": token})

            with ThreadPoolExecutor(max_workers=2) as pool:
                responses = list(pool.map(submit, range(2)))
            assert [response.status_code for response in responses] == [201, 201]
            assert responses[0].json() == responses[1].json()
            assert client.get("/api/inventory").json()[0]["quantity_base"] == 100
            assert client.get("/api/prepared-stock").json()[0]["quantity_base"] == 600
            assert len(client.get("/api/cooking-sessions/history").json()) == 1
    finally:
        engine.dispose()
