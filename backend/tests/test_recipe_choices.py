"""Working ingredient choices across recipe, meal, shopping and cooking APIs."""


def test_working_choices_flow_through_cooking_without_changing_recipe(auth_client):
    client = auth_client
    created = client.post("/api/recipes", json={
        "title": "Herb potatoes",
        "servings": 2,
        "ingredients": [
            {"item": "butter", "quantity": 20, "unit": "g",
             "alternatives": [{"item": "olive oil", "quantity": 15, "unit": "ml"}]},
            {"item": "parsley", "quantity": 5, "unit": "g", "optional": True},
        ],
        "steps": [
            {"text": "Mix in the butter.", "action": {"label": "Add butter", "ingredient_positions": [0]}},
            {"text": "Garnish with parsley.", "action": {"label": "Garnish", "ingredient_positions": [1]}},
        ],
    })
    assert created.status_code == 201, created.text
    recipe = created.json()
    butter, parsley = [row["id"] for row in recipe["ingredients"]]
    choices = {str(butter): 0, str(parsley): None}
    for item, quantity, unit in [("butter", 100, "g"), ("olive oil", 100, "ml"), ("parsley", 50, "g")]:
        response = client.post("/api/inventory", json={"item": item, "quantity": quantity, "unit": unit})
        assert response.status_code == 201, response.text
    preview = client.post(f"/api/recipes/{recipe['id']}/resolve", json={"multiplier": 2, "selections": choices})
    assert preview.status_code == 200, preview.text
    assert [(row["item"], row["quantity"], row["unit"]) for row in preview.json()["ingredients"]] == [("olive oil", 30, "ml")]
    assert preview.json()["steps"] == ["Mix in the olive oil."]
    report = client.post(f"/api/recipes/{recipe['id']}/availability", json={"multiplier": 2, "selections": choices})
    assert report.status_code == 200, report.text
    assert [(line["item"], line["need"]) for line in report.json()["lines"]] == [("olive oil", 30)]
    meal = {"dishes": [{"recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
                         "portions": 4, "included": True, "selections": choices}]}
    requirements = client.post("/api/meals/requirements", json=meal)
    assert requirements.status_code == 200, requirements.text
    assert [(line["item"], line["need"]) for line in requirements.json()["requirements"]] == [("olive oil", 30)]
    groceries = client.post("/api/meals/grocery", json=meal)
    assert groceries.status_code == 201, groceries.text
    assert groceries.json()["items"] == []
    cooked = client.post(f"/api/recipes/{recipe['id']}/cook", json={"multiplier": 2, "deduct": True, "selections": choices})
    assert cooked.status_code == 201, cooked.text
    assert [(line["item"], line["deducted"]) for line in cooked.json()["deductions"]] == [("olive oil", 30)]
    stock = {row["item"]: row["quantity_base"] for row in client.get("/api/inventory").json()}
    assert stock == {"butter": 100, "olive oil": 70, "parsley": 50}
    saved = client.get(f"/api/recipes/{recipe['id']}").json()
    assert saved["ingredients"] == recipe["ingredients"]
    assert saved["steps"] == recipe["steps"]


def test_choices_are_validated_and_saved_meal_defaults_are_explicit(auth_client):
    client = auth_client
    recipe = client.post("/api/recipes", json={"title": "Soup", "ingredients": [
        {"item": "butter", "quantity": 10, "unit": "g", "alternatives": [{"item": "oil", "quantity": 8, "unit": "ml"}]},
        {"item": "parsley", "optional": True, "default_included": False},
    ]}).json()
    butter, parsley = [row["id"] for row in recipe["ingredients"]]
    url = f"/api/recipes/{recipe['id']}/resolve"
    for choices in [{str(butter): None}, {str(butter): 1}, {"999999": 0}, {str(parsley): 0}]:
        assert client.post(url, json={"selections": choices}).status_code == 422
    assert [row["item"] for row in client.post(url, json={}).json()["ingredients"]] == ["butter"]
    assert [row["item"] for row in client.post(url, json={"selections": {str(parsley): -1}}).json()["ingredients"]] == ["butter", "parsley"]
    meal = client.post("/api/meals", json={"name": "Soup night", "dishes": [{
        "recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
        "selections": {str(butter): 0}, "included": True,
    }]})
    assert meal.status_code == 201, meal.text
    assert client.get(f"/api/meals/{meal.json()['id']}").json()["dishes"][0]["selections"] == {str(butter): 0}
    assert client.get(f"/api/recipes/{recipe['id']}").json()["ingredients"] == recipe["ingredients"]


def test_explicitly_saving_defaults_keeps_original_and_rejects_stale_edits(auth_client):
    client = auth_client
    recipe = client.post("/api/recipes", json={"title": "Toast", "ingredients": [
        {"item": "butter", "quantity": 20, "unit": "g",
         "alternatives": [{"item": "oil", "quantity": 10, "unit": "ml"}]},
        {"item": "parsley", "quantity": 2, "unit": "g", "optional": True},
    ]}).json()
    butter, parsley = [row["id"] for row in recipe["ingredients"]]
    url = f"/api/recipes/{recipe['id']}/ingredient-defaults"
    payload = {"updated_at": recipe["updated_at"], "selections": {str(butter): 0, str(parsley): None}}
    saved = client.patch(url, json=payload)
    assert saved.status_code == 200, saved.text
    assert saved.json()["ingredients"][0]["item"] == "butter"
    assert saved.json()["ingredients"][0]["quantity"] == 20
    preview = client.post(f"/api/recipes/{recipe['id']}/resolve", json={}).json()
    assert [(row["item"], row["quantity"]) for row in preview["ingredients"]] == [("oil", 10)]
    assert client.patch(url, json=payload).status_code == 409
