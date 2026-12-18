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
    oil_id = recipe["ingredients"][0]["alternatives"][0]["id"]
    choices = {str(butter): oil_id, str(parsley): None}
    for item, quantity, unit in [("butter", 100, "g"), ("olive oil", 10, "ml"), ("parsley", 50, "g")]:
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
    assert [(line["item"], line["quantity"], line["unit"]) for line in groceries.json()["items"]] == [("olive oil", 20, "ml")]
    assert client.post("/api/inventory", json={"item": "olive oil", "quantity": 90, "unit": "ml"}).status_code == 201
    direct = client.post("/api/grocery", json={"recipe_ids": [recipe["id"]], "multipliers": {str(recipe["id"]): 2}, "selections": {str(recipe["id"]): choices}})
    assert direct.status_code == 201, direct.text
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
    oil_id = recipe["ingredients"][0]["alternatives"][0]["id"]
    url = f"/api/recipes/{recipe['id']}/resolve"
    for choices in [{str(butter): None}, {str(butter): 1}, {"999999": 0}, {str(parsley): 0}]:
        assert client.post(url, json={"selections": choices}).status_code == 422
    assert [row["item"] for row in client.post(url, json={}).json()["ingredients"]] == ["butter"]
    assert [row["item"] for row in client.post(url, json={"selections": {str(parsley): -1}}).json()["ingredients"]] == ["butter", "parsley"]
    meal = client.post("/api/meals", json={"name": "Soup night", "dishes": [{
        "recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
        "selections": {str(butter): oil_id}, "included": True,
    }]})
    assert meal.status_code == 201, meal.text
    assert client.get(f"/api/meals/{meal.json()['id']}").json()["dishes"][0]["selections"] == {str(butter): oil_id}
    assert client.get(f"/api/recipes/{recipe['id']}").json()["ingredients"] == recipe["ingredients"]


def test_explicitly_saving_defaults_keeps_original_and_rejects_stale_edits(auth_client):
    client = auth_client
    recipe = client.post("/api/recipes", json={"title": "Toast", "ingredients": [
        {"item": "butter", "quantity": 20, "unit": "g",
         "alternatives": [{"item": "oil", "quantity": 10, "unit": "ml"}]},
        {"item": "parsley", "quantity": 2, "unit": "g", "optional": True},
    ]}).json()
    butter, parsley = [row["id"] for row in recipe["ingredients"]]
    oil_id = recipe["ingredients"][0]["alternatives"][0]["id"]
    url = f"/api/recipes/{recipe['id']}/ingredient-defaults"
    payload = {"updated_at": recipe["updated_at"], "selections": {str(butter): oil_id, str(parsley): None}}
    saved = client.patch(url, json=payload)
    assert saved.status_code == 200, saved.text
    assert saved.json()["ingredients"][0]["item"] == "butter"
    assert saved.json()["ingredients"][0]["quantity"] == 20
    preview = client.post(f"/api/recipes/{recipe['id']}/resolve", json={}).json()
    assert [(row["item"], row["quantity"]) for row in preview["ingredients"]] == [("oil", 10)]
    assert client.patch(url, json=payload).status_code == 409


def test_instruction_occurrences_amounts_and_plain_garnish(auth_client):
    client = auth_client
    response = client.post("/api/recipes", json={"title": "Two pans", "ingredients": [
        {"item": "butter", "quantity": 20, "unit": "g", "alternatives": [{"item": "olive oil", "quantity": 15, "unit": "ml"}]},
        {"item": "butter", "quantity": 10, "unit": "g"},
        {"item": "parsley", "optional": True},
    ], "steps": [
        {"text": "Add 20 g butter.", "action": {"label": "Add butter", "ingredient_positions": [0]}},
        {"text": "Add 10 g butter.", "action": {"label": "Add butter", "ingredient_positions": [1]}},
        "Garnish with parsley.", "Mix potatoes with parsley.",
    ]})
    recipe = response.json()
    butter, _, parsley = recipe["ingredients"]
    result = client.post(f"/api/recipes/{recipe['id']}/resolve", json={"selections": {
        str(butter["id"]): butter["alternatives"][0]["id"], str(parsley["id"]): None,
    }})
    assert result.status_code == 200, result.text
    assert result.json()["steps"] == ["Add 15 ml olive oil.", "Add 10 g butter.", "Mix potatoes."]


def test_saved_meal_flags_removed_alternative_and_keeps_reordered_identity(auth_client):
    client = auth_client
    recipe = client.post("/api/recipes", json={"title": "Toast", "ingredients": [
        {"item": "butter", "quantity": 10, "unit": "g", "alternatives": [
            {"item": "oil", "quantity": 8, "unit": "ml"}, {"item": "ghee", "quantity": 10, "unit": "g"},
        ]},
    ]}).json()
    row = recipe["ingredients"][0]
    oil, ghee = row["alternatives"]
    meal = client.post("/api/meals", json={"name": "Toast", "dishes": [{
        "recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
        "selections": {str(row["id"]): oil["id"]},
    }]}).json()
    url = f"/api/recipes/{recipe['id']}"
    def update(alternatives):
        result = client.put(url, json={"title": "Toast", "identity_mode": "explicit", "ingredients": [{
            "id": row["id"], "item": "butter", "quantity": 10, "unit": "g", "alternatives": alternatives,
        }]})
        assert result.status_code == 200, result.text
    update([ghee, oil])
    reopened = client.get(f"/api/meals/{meal['id']}").json()["dishes"][0]
    assert reopened["status"] == "ready"
    assert reopened["selections"][str(row["id"])] == oil["id"]
    update([ghee])
    reopened = client.get(f"/api/meals/{meal['id']}").json()["dishes"][0]
    assert reopened["status"] == "incompatible"
    assert reopened["choices_incompatible"] is True


def test_resolved_recipe_prunes_references_to_omitted_steps_and_ingredients(auth_client):
    client = auth_client
    created = client.post("/api/recipes", json={
        "title": "Herb bread",
        "ingredients": [
            {"item": "flour", "quantity": 100, "unit": "g"},
            {"item": "parsley", "quantity": 5, "unit": "g", "optional": True},
        ],
        "steps": [
            {
                "text": "Chop parsley.",
                "action": {
                    "label": "Chop",
                    "ingredient_positions": [1],
                    "output_name": "Chopped parsley",
                },
            },
            {
                "text": "Mix flour and chopped parsley with parsley.",
                "action": {
                    "label": "Mix",
                    "ingredient_positions": [0, 1],
                    "input_step_positions": [0],
                    "prerequisite_step_positions": [0],
                    "allocations": [{"source": "result", "source_position": 0, "mode": "to_taste"}],
                    "mentions": [
                        {"source": "ingredient", "source_position": 0, "start": 4, "end": 9},
                        {"source": "result", "source_position": 0, "start": 14, "end": 29},
                        {"source": "ingredient", "source_position": 1, "start": 35, "end": 42},
                    ],
                },
            },
        ],
    })
    assert created.status_code == 201, created.text
    recipe = created.json()
    flour_id, parsley_id = [row["id"] for row in recipe["ingredients"]]
    resolved = client.post(
        f"/api/recipes/{recipe['id']}/resolve",
        json={"selections": {str(parsley_id): None}},
    )
    assert resolved.status_code == 200, resolved.text
    data = resolved.json()
    assert len(data["step_ids"]) == 1
    action = data["step_actions"][0]
    assert action["ingredient_ids"] == [flour_id]
    assert action["input_step_ids"] == []
    assert action["prerequisite_step_ids"] == []
    assert action["allocations"] == []
    assert action["mentions"] == [
        {"source": "ingredient", "source_id": flour_id, "start": 4, "end": 9}
    ]
