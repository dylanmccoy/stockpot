"""Meal requirements through the authenticated HTTP boundary."""


def recipe(client, title, servings, ingredients):
    response = client.post(
        "/api/recipes",
        json={"title": title, "servings": servings, "ingredients": ingredients},
    )
    assert response.status_code == 201, response.text
    return response.json()


def dish(recipe, portions, included=True):
    return {
        "recipe_id": recipe["id"],
        "recipe_created_at": recipe["created_at"],
        "portions": portions,
        "included": included,
    }


def test_steak_dinner_combines_before_netting_and_generates_one_shortfall(auth_client):
    steak = recipe(auth_client, "Steak", 4, [
        {"item": "Steak", "quantity": 4, "unit": "unit"},
        {"item": "Butter", "quantity": 20, "unit": "g"},
    ])
    potatoes = recipe(auth_client, "Garlic mashed potatoes", 4, [
        {"item": "Potatoes", "quantity": 900, "unit": "g"},
        {"item": "Butter", "quantity": 60, "unit": "g"},
    ])
    asparagus = recipe(auth_client, "Asparagus", 4, [
        {"item": "Asparagus", "quantity": 400, "unit": "g"},
    ])
    sauce = recipe(auth_client, "Peppercorn sauce", 4, [
        {"item": "Butter", "quantity": 20, "unit": "g"},
    ])
    response = auth_client.post("/api/inventory", json={
        "item": "Butter", "quantity": 100, "unit": "g",
    })
    assert response.status_code == 201
    before = auth_client.get("/api/inventory").json()
    plan = {"dishes": [dish(steak, 4), dish(potatoes, 6), dish(asparagus, 4, False), dish(sauce, 4)]}
    response = auth_client.post("/api/meals/requirements", json=plan)
    assert response.status_code == 200, response.text
    lines = {line["normalized_name"]: line for line in response.json()["requirements"]}
    assert lines["potato"]["need"] == 1350
    assert lines["butter"]["need"] == 130
    assert lines["butter"]["have"] == 100
    assert lines["butter"]["short"] == 30
    assert [source["dish_title"] for source in lines["butter"]["sources"]] == [
        "Steak", "Garlic mashed potatoes", "Peppercorn sauce",
    ]
    assert "asparagus" not in lines
    grocery = auth_client.post("/api/meals/grocery", json={**plan, "name": "Dinner"})
    assert grocery.status_code == 201, grocery.text
    butter = [line for line in grocery.json()["items"] if line["normalized_name"] == "butter"]
    assert len(butter) == 1
    assert (butter[0]["quantity"], butter[0]["unit"]) == (30, "g")
    assert auth_client.get("/api/inventory").json() == before



def test_units_uncertainty_and_author_display_are_preserved(auth_client):
    first = recipe(auth_client, "Sauce", 2, [
        {"item": "Butter", "quantity": 1, "unit": "kg"},
        {"item": "Garlic", "quantity": 2, "unit": "cloves"},
        {"item": "Salt", "quantity": None, "unit": None},
        {"item": "Tomato", "quantity": 2, "unit": "cans"},
    ])
    second = recipe(auth_client, "Mash", 2, [
        {"item": "Butter", "quantity": 500, "unit": "g"},
        {"item": "Garlic", "quantity": 1, "unit": "clove"},
        {"item": "Garlic", "quantity": 1, "unit": "bulb"},
    ])
    for item, quantity, unit in [
        ("Butter", 1, "kg"), ("Garlic", 1, "clove"), ("Tomato", 200, "g"),
        ("Salt", 5, "g"),
    ]:
        assert auth_client.post("/api/inventory", json={
            "item": item, "quantity": quantity, "unit": unit,
        }).status_code == 201
    before = auth_client.get("/api/inventory").json()
    response = auth_client.post("/api/meals/requirements", json={
        "dishes": [dish(first, 2), dish(second, 4)],
    })
    assert response.status_code == 200, response.text
    lines = {(r["normalized_name"], r["unit"]): r for r in response.json()["requirements"]}
    butter = lines["butter", "g"]
    assert (butter["need"], butter["have"], butter["short"]) == (2000, 1000, 1000)
    assert (butter["display_unit"], butter["display_need"], butter["display_have"]) == ("kg", 2, 1)
    assert [s["unit"] for s in butter["sources"]] == ["kg", "g"]
    assert [s["quantity"] for s in butter["sources"]] == [1, 1000]
    assert lines["garlic", "clove"]["need"] == 4
    assert lines["garlic", "clove"]["short"] == 3
    assert lines["garlic", "bulb"]["status"] == "have_uncertain"
    assert lines["tomato", "can"]["status"] == "have_uncertain"
    assert lines["tomato", "can"]["nettable"] is False
    assert any(r["normalized_name"] == "salt" and r["status"] == "to_taste"
               and r["need"] is None for r in response.json()["requirements"])
    assert auth_client.get("/api/inventory").json() == before


def test_recalculate_after_omission_and_keep_duplicate_dish_provenance(auth_client):
    rice = recipe(auth_client, "Rice", 2, [{"item": "Rice", "quantity": 100, "unit": "g"}])
    plan = {"dishes": [dish(rice, 2, False), dish(rice, 4), dish(rice, 2)]}
    response = auth_client.post("/api/meals/requirements", json=plan)
    line = response.json()["requirements"][0]
    assert line["need"] == 300
    assert [s["dish_position"] for s in line["sources"]] == [1, 2]
    plan["dishes"][1]["included"] = False
    response = auth_client.post("/api/meals/requirements", json=plan)
    assert response.json()["requirements"][0]["need"] == 100
    assert auth_client.get("/api/inventory").json() == []


def test_requirements_reject_stale_and_empty_plans_and_require_auth(auth_client, client):
    rice = recipe(auth_client, "Rice", 2, [{"item": "Rice", "quantity": 100, "unit": "g"}])
    assert auth_client.post("/api/meals/requirements", json={
        "dishes": [dish(rice, 2, False)],
    }).status_code == 422
    stale = dish(rice, 2)
    stale["recipe_created_at"] = "2000-01-01T00:00:00Z"
    assert auth_client.post("/api/meals/grocery", json={"dishes": [stale]}).status_code == 409
    client.headers.pop("Authorization", None)
    assert client.post("/api/meals/requirements", json={"dishes": [dish(rice, 2)]}).status_code == 401


def test_opaque_unit_with_separator_and_zero_stock_display_preference(auth_client):
    recipe_row = recipe(auth_client, "Pantry", 1, [
        {"item": "Tomato", "quantity": 3, "unit": "Pack|Tin"},
        {"item": "Butter", "quantity": 500, "unit": "g"},
    ])
    for item, quantity, unit in [("Tomato", 1, "Pack|Tin"), ("Butter", 0, "kg")]:
        assert auth_client.post("/api/inventory", json={
            "item": item, "quantity": quantity, "unit": unit,
        }).status_code == 201
    response = auth_client.post("/api/meals/requirements", json={
        "dishes": [dish(recipe_row, 1)],
    })
    assert response.status_code == 200, response.text
    lines = {r["normalized_name"]: r for r in response.json()["requirements"]}
    assert (lines["tomato"]["unit"], lines["tomato"]["short"]) == ("pack|tin", 2)
    assert lines["tomato"]["display_unit"] == "Pack|Tin"
    assert (lines["butter"]["need"], lines["butter"]["display_unit"]) == (500, "kg")
    assert lines["butter"]["display_need"] == 0.5
