"""Linked recipes resolve at their current yield without changing the parent."""

def create(client, title, **fields):
    response = client.post("/api/recipes", json={"title": title, **fields})
    assert response.status_code == 201, response.text
    return response.json()


def link(recipe, amount, unit="g", batch="Sauce"):
    return {"recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
            "amount": amount, "unit": unit, "batch": batch}


def requirements(client, recipe):
    response = client.post(f"/api/recipes/{recipe['id']}/availability", json={})
    assert response.status_code == 200, response.text
    return response.json()["lines"]


def update(client, recipe, **changes):
    body = {key: recipe[key] for key in (
        "title", "ingredients", "steps", "yield_quantity", "yield_unit", "components"
    )}
    # Read models contain additional fields that are not writable.
    body["ingredients"] = [
        {key: row[key] for key in ("id", "item", "quantity", "unit")}
        for row in body["ingredients"]
    ]
    body.update(changes)
    response = client.put(f"/api/recipes/{recipe['id']}", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_shared_batch_yield_changes_and_nested_requirements(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=400, yield_unit="g",
                   ingredients=[{"item": "Tomato", "quantity": 200, "unit": "g"}],
                   steps=["Simmer"])
    parent = create(auth_client, "Lasagna", components=[
        link(sauce, 0.2, "kg"), link(sauce, 200),
    ])
    assert [line["need"] for line in requirements(auth_client, parent)] == [200]
    plan = auth_client.get(f"/api/recipes/{parent['id']}/components").json()
    assert len(plan["batches"]) == 1
    assert plan["batches"][0]["steps"] == ["Simmer"]
    update(auth_client, sauce, yield_quantity=800)
    assert [line["need"] for line in requirements(auth_client, parent)] == [100]
    nested = create(auth_client, "Dinner", components=[
        link(parent, 2, "unit", "Lasagna"),
    ], yield_quantity=1, yield_unit="unit")
    # A missing yield on the linked parent is surfaced for repair.
    response = auth_client.get(f"/api/recipes/{nested['id']}/components")
    assert "needs a yield" in response.json()["issues"][0]
    parent = update(auth_client, parent, yield_quantity=1, yield_unit="unit")
    assert [line["need"] for line in requirements(auth_client, nested)] == [200]


def test_separate_batches_cycles_and_unavailable_references(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=400, yield_unit="g")
    parent = create(auth_client, "Parent", yield_quantity=1, yield_unit="unit",
                    components=[link(sauce, 400, batch="First"), link(sauce, 400, batch="Second")])
    plan = auth_client.get(f"/api/recipes/{parent['id']}/components").json()
    assert [batch["path"] for batch in plan["batches"]] == ["First", "Second"]
    response = auth_client.put(f"/api/recipes/{sauce['id']}", json={
        "title": "Sauce", "components": [link(parent, 1, "unit")],
    })
    assert response.status_code == 422
    assert "Recursive" in response.text
    parent = update(auth_client, parent, components=[link(sauce, 1, "ml")])
    assert "incompatible" in auth_client.get(f"/api/recipes/{parent['id']}/components").json()["issues"][0]
    assert auth_client.post(f"/api/recipes/{parent['id']}/availability", json={}).status_code == 409
    assert auth_client.delete(f"/api/recipes/{sauce['id']}").status_code == 204
    assert "unavailable" in auth_client.get(f"/api/recipes/{parent['id']}/components").json()["issues"][0]

def test_grocery_and_cooking_include_linked_preparation(auth_client):
    sauce = create(auth_client, "Sauce", yield_quantity=400, yield_unit="g",
                   ingredients=[{"item": "Tomato", "quantity": 200, "unit": "g"}],
                   steps=["Simmer"])
    parent = create(auth_client, "Pasta", ingredients=[
        {"item": "Pasta", "quantity": 100, "unit": "g"}
    ], components=[link(sauce, 200), link(sauce, 200)])
    grocery = auth_client.post("/api/grocery", json={"recipe_ids": [parent["id"]]})
    assert grocery.status_code == 201, grocery.text
    assert {row["item"]: row["quantity"] for row in grocery.json()["items"]} == {
        "Pasta": 100, "Tomato": 200
    }
    session = auth_client.post("/api/cooking-sessions", json={
        "recipe_id": parent["id"], "multiplier": 2
    })
    assert session.status_code == 201, session.text
    dishes = session.json()["snapshot"]["dishes"]
    assert [dish["title"] for dish in dishes] == ["Pasta", "Sauce"]
    assert dishes[1]["ingredients"][0]["quantity"] == 400
    assert dishes[1]["steps"][0]["text"] == "Simmer"
    update(auth_client, sauce, yield_quantity=None)
    assert auth_client.post("/api/cooking-sessions", json={"recipe_id": parent["id"]}).status_code == 409
    assert auth_client.post("/api/grocery", json={"recipe_ids": [parent["id"]]}).status_code == 409


def test_component_view_identifies_nested_handoffs(auth_client):
    sauce = create(auth_client, "Ragù", yield_quantity=400, yield_unit="g")
    filling = create(auth_client, "Lasagna filling", yield_quantity=2, yield_unit="unit",
                     components=[link(sauce, 200)])
    parent = create(auth_client, "Lasagna", components=[link(filling, 1, "unit", "Filling")])
    response = auth_client.get(f"/api/recipes/{parent['id']}/components")
    assert response.status_code == 200
    batches = response.json()["batches"]
    assert [(batch["title"], batch["parent_batch_index"]) for batch in batches] == [
        ("Lasagna filling", None), ("Ragù", 0)
    ]
    assert batches[1]["required_amount"] == 100


def test_nested_repairs_point_to_the_owning_recipe(auth_client):
    sauce = create(auth_client, "Sauce")
    filling = create(auth_client, "Filling", yield_quantity=1, yield_unit="unit",
                     components=[link(sauce, 10)])
    parent = create(auth_client, "Dinner", components=[link(filling, 1, "unit", "Filling")])
    plan = auth_client.get(f"/api/recipes/{parent['id']}/components").json()
    assert plan["repairs"][0]["recipe_id"] == sauce["id"]

def test_deep_plans_stop_with_a_repair_issue():
    from datetime import datetime, timezone
    from types import SimpleNamespace
    from app.services.recipe_components import component_plan

    created = datetime.now(timezone.utc)
    recipes = {}
    for identity in range(1, 70):
        links = [] if identity == 69 else [{
            "recipe_id": identity + 1, "recipe_created_at": created.isoformat(),
            "amount": 1, "unit": "unit", "batch": "Next",
        }]
        recipes[identity] = SimpleNamespace(
            id=identity, title=str(identity), created_at=created, ingredients=[],
            components=links, yield_quantity=1, yield_unit="unit", steps=[],
        )
    db = SimpleNamespace(get=lambda model, identity: recipes.get(identity))
    _, _, issues, repairs = component_plan(db, recipes[1])
    assert any("too large" in issue for issue in issues)
    assert repairs
