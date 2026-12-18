"""Prepared stock is allocated once and actual yield credits are idempotent."""

from concurrent.futures import ThreadPoolExecutor

def create(client, title, **fields):
    response = client.post("/api/recipes", json={"title": title, **fields})
    assert response.status_code == 201, response.text
    return response.json()


def link(recipe, amount, unit="g", batch="Sauce"):
    return {"recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
            "amount": amount, "unit": unit, "batch": batch}



def credit(client, recipe, key="yield-1", **fields):
    return client.post("/api/prepared-stock/yield", json={
        "request_key": key, "recipe_id": recipe["id"],
        "recipe_created_at": recipe["created_at"], "actual": 200,
        "used_now": 50, "retained": 150, "unit": "g", **fields,
    })


def dish(recipe):
    return {"recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"]}


def test_shared_stock_sourcing_and_grocery(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=200, yield_unit="g",
                   ingredients=[{"item": "Tomato", "quantity": 100, "unit": "g"}])
    parent = create(auth_client, "Pasta", components=[link(sauce, 200)])
    assert credit(auth_client, sauce).status_code == 201
    body = {"dishes": [dish(parent), dish(parent)]}
    response = auth_client.post("/api/meals/requirements", json=body)
    assert response.status_code == 200, response.text
    result = response.json()
    first, second = result["components"]
    assert (first["used"], first["make"], second["used"], second["make"]) == (150, 50, 0, 200)
    assert result["requirements"][0]["need"] == 125
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity"] == 150

    body["component_sources"] = {first["key"]: {"mode": "buy_balance"}}
    response = auth_client.post("/api/meals/grocery", json=body)
    assert response.status_code == 201, response.text
    assert {r["item"]: r["quantity"] for r in response.json()["items"]} == {
        "Sauce": 50, "Tomato": 100,
    }
    body["component_sources"] = {first["key"]: {"mode": "make_all"}}
    result = auth_client.post("/api/meals/requirements", json=body).json()
    assert [r["used"] for r in result["components"]] == [0, 150]
    assert result["requirements"][0]["need"] == 125
    session = auth_client.post("/api/cooking-sessions", json=body)
    assert session.status_code == 201, session.text
    assert [r["used"] for r in session.json()["snapshot"]["components"]] == [0, 150]


def test_yield_credit_and_use_retries_are_separate_and_atomic(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=1, yield_unit="kg")
    first = credit(auth_client, sauce)
    assert first.status_code == 201, first.text
    assert credit(auth_client, sauce).json() == first.json()
    assert credit(auth_client, sauce, retained=100).status_code == 409
    stock_id = first.json()["stock_id"]
    payload = {"request_key": "use-1", "stock_id": stock_id, "amount": 0.05, "unit": "kg"}
    used = auth_client.post("/api/prepared-stock/use", json=payload)
    assert used.status_code == 201
    assert auth_client.post("/api/prepared-stock/use", json=payload).json() == used.json()
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity"] == 100
    assert auth_client.post("/api/prepared-stock/use", json={**payload, "request_key": "use-2", "amount": 1}).status_code == 409
    assert credit(auth_client, sauce, key="bad", unit="ml").status_code == 422
    assert credit(auth_client, sauce, key="bad2", retained=200).status_code == 422


def test_incompatible_stored_yield_is_visible_and_not_allocated(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=200, yield_unit="g",
                   ingredients=[{"item": "Tomato", "quantity": 100, "unit": "g"}])
    assert credit(auth_client, sauce).status_code == 201
    response = auth_client.put(f"/api/recipes/{sauce['id']}", json={
        "title": "Sauce", "yield_quantity": 200, "yield_unit": "ml",
        "ingredients": [{"item": "Tomato", "quantity": 100, "unit": "g"}],
    })
    assert response.status_code == 200
    parent = create(auth_client, "Pasta", components=[link(sauce, 200, "ml")])
    result = auth_client.post("/api/meals/requirements", json={"dishes": [dish(parent)]}).json()
    assert result["components"][0]["incompatible_stock"]
    assert result["components"][0]["used"] == 0
    assert result["components"][0]["make"] == 200


def test_missing_yield_and_stale_allocation_are_reported(auth_client):
    sauce = create(auth_client, "Sauce")
    parent = create(auth_client, "Pasta", components=[link(sauce, 200)])
    body = {"dishes": [dish(parent)]}
    missing = auth_client.post("/api/meals/requirements", json=body)
    assert missing.status_code == 409 and "needs a yield" in missing.text
    response = auth_client.put(f"/api/recipes/{sauce['id']}", json={
        "title": "Sauce", "yield_quantity": 200, "yield_unit": "g",
    })
    assert response.status_code == 200
    body["component_sources"] = {'[0,"Sauce"]': {"mode": "stock_first", "use_amount": 10}}
    assert auth_client.post("/api/meals/requirements", json=body).status_code == 409


def test_concurrent_credit_is_applied_once(tmp_path, test_settings):
    from fastapi.testclient import TestClient
    from app.database import make_engine
    from app.main import create_app

    engine = make_engine(f"sqlite:///{tmp_path / 'prepared.db'}")
    try:
        with TestClient(create_app(test_settings, engine)) as client:
            client.post("/api/auth/register", json={"username": "tester", "password": "correct horse battery", "code": test_settings.registration_code})
            token = client.post("/api/auth/login", json={"username": "tester", "password": "correct horse battery"}).json()["token"]
            client.headers["Authorization"] = f"Bearer {token}"
            sauce = create(client, "Sauce", yield_quantity=200, yield_unit="g")
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(lambda _: credit(client, sauce), range(2)))
            assert all(r.status_code == 201 for r in results)
            assert results[0].json() == results[1].json()
            assert client.get("/api/prepared-stock").json()[0]["quantity"] == 150
    finally:
        engine.dispose()


def test_session_records_stock_use_once_and_standalone_cook_consumes(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=200, yield_unit="g",
                   ingredients=[{"item": "Tomato", "quantity": 100, "unit": "g"}])
    parent = create(auth_client, "Pasta", components=[link(sauce, 200)])
    assert credit(auth_client, sauce).status_code == 201
    availability = auth_client.post(f"/api/recipes/{parent['id']}/availability", json={}).json()
    assert availability["components"][0]["used"] == 150
    assert availability["lines"][0]["need"] == 25
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": parent["id"]}).json()
    line = session["snapshot"]["components"][0]
    action = {"revision": session["revision"], "action": "prepared_use", "item": line["key"]}
    path = f"/api/cooking-sessions/{session['id']}"
    first = auth_client.patch(path, json=action)
    assert first.status_code == 200, first.text
    assert auth_client.patch(path, json=action).json() == first.json()
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity"] == 0
    assert credit(auth_client, sauce, key="yield-2").status_code == 201
    cooked = auth_client.post(f"/api/recipes/{parent['id']}/cook", json={"deduct": True})
    assert cooked.status_code == 201, cooked.text
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity"] == 0


def test_purchase_is_not_netted_against_unrelated_raw_stock(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=200, yield_unit="g")
    parent = create(auth_client, "Pasta", components=[link(sauce, 200)])
    assert auth_client.post("/api/inventory", json={"item": "Sauce", "quantity": 500, "unit": "g"}).status_code == 201
    body = {"dishes": [dish(parent)], "component_sources": {
        '[0,"Sauce"]': {"mode": "buy_balance", "use_amount": 0},
    }}
    response = auth_client.post("/api/meals/grocery", json=body)
    assert response.status_code == 201, response.text
    assert response.json()["items"][0]["quantity"] == 200


def test_full_prepared_stock_survives_unit_roundtrip_precision(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=40, yield_unit="tbsp")
    parent = create(auth_client, "Pasta", components=[link(sauce, 40, "tbsp")])
    first_credit = credit(
        auth_client,
        sauce,
        key="yield-roundtrip-1",
        actual=0.5,
        used_now=0,
        retained=0.5,
        unit="l",
    )
    assert first_credit.status_code == 201

    session = auth_client.post(
        "/api/cooking-sessions", json={"recipe_id": parent["id"]}
    ).json()
    line = session["snapshot"]["components"][0]
    used = auth_client.patch(
        f"/api/cooking-sessions/{session['id']}",
        json={
            "revision": session["revision"],
            "action": "prepared_use",
            "item": line["key"],
        },
    )
    assert used.status_code == 200, used.text
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity"] == 0

    second_credit = credit(
        auth_client,
        sauce,
        key="yield-roundtrip-2",
        actual=0.5,
        used_now=0,
        retained=0.5,
        unit="l",
    )
    assert second_credit.status_code == 201
    cooked = auth_client.post(
        f"/api/recipes/{parent['id']}/cook", json={"deduct": True}
    )
    assert cooked.status_code == 201, cooked.text
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity"] == 0
