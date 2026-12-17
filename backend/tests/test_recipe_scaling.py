from math import isclose

def test_scaled_quantities_are_shared_and_reversible(auth_client):
    c = auth_client
    r = c.post("/api/recipes", json={
        "title": "Carbonara", "servings": 2,
        "ingredients": [
            {"item": "pasta water", "quantity": 250, "unit": "ml"},
            {"item": "salt", "quantity": 2, "unit": "g", "scaling": {"mode": "fixed"}},
            {"item": "pepper"},
            {"item": "oil", "quantity": 10, "unit": "ml", "scaling": {"mode": "adjusted", "exponent": 0.5}},
            {"item": "frying oil", "quantity": 100, "unit": "ml", "scaling": {"mode": "batch", "capacity": 2}},
        ],
        "steps": [
            {"text": "Reserve water.", "action": {"label": "Reserve", "ingredient_positions": [0],
             "output_name": "Reserved water", "output_quantity": 150, "output_unit": "ml",
             "allocations": [{"source": "ingredient", "source_position": 0, "mode": "amount", "amount": 150, "unit": "ml"}]}},
            {"text": "Emulsify.", "action": {"label": "Emulsify", "input_step_positions": [0],
             "allocations": [{"source": "result", "source_position": 0, "mode": "amount", "amount": 150, "unit": "ml"}],
             "temperature": "80 C", "active_minutes": 5, "passive_minutes": 10, "equipment": ["pan"],
             "scaling": {"batch_capacity": 1.5, "active": {"mode": "batch", "capacity": 1.5},
                         "changes": [{"from_multiplier": 2, "temperature": "75 C", "equipment": ["two pans"]}]}}},
        ],
    })
    assert r.status_code == 201, r.text
    recipe = r.json()
    url = f"/api/recipes/{recipe['id']}"
    doubled = c.post(url + "/resolve", json={"multiplier": 2}).json()
    assert [i["quantity"] for i in doubled["ingredients"]] == [500, 2, None, 10 * 2**0.5, 100]
    a, b = doubled["step_actions"]
    assert a["allocations"][0]["amount"] == b["allocations"][0]["amount"] == 300
    assert a["output_quantity"] == 300
    assert (b["temperature"], b["active_minutes"], b["passive_minutes"], b["equipment"], b["batch_count"]) == ("75 C", 10, 10, ["two pans"], 2)
    assert doubled["step_ids"] == recipe["step_ids"]
    original = c.post(url + "/resolve", json={"multiplier": 1}).json()
    assert original["step_actions"][0]["allocations"][0]["amount"] == 150
    assert original["step_actions"][1]["temperature"] == "80 C"
    frac = c.post(url + "/resolve", json={"multiplier": 0.5}).json()
    assert frac["ingredients"][0]["quantity"] == 125
    assert frac["ingredients"][1]["quantity"] == 2
    for multiplier in [0.5, 2]:
        resolved = c.post(url + "/resolve", json={"multiplier": multiplier}).json()
        availability = c.post(url + "/availability", json={"multiplier": multiplier}).json()
        needs = {line["item"]: line["need"] for line in availability["lines"]}
        for ing in resolved["ingredients"]:
            if ing["quantity"] is not None:
                assert isclose(needs[ing["item"]], ing["quantity"])
        grocery = c.post("/api/grocery", json={"recipe_ids": [recipe["id"]], "multipliers": {str(recipe["id"]): multiplier}})
        assert grocery.status_code == 201, grocery.text
        lines = {line["item"]: line["quantity"] for line in grocery.json()["items"]}
        assert lines == needs
    assert c.get(url).json()["ingredients"] == recipe["ingredients"]

def test_incompatible_allocations_and_fractional_scaling(auth_client):
    c = auth_client
    r = c.post("/api/recipes", json={"title": "Split", "ingredients": [
        {"item": "stock", "quantity": 0.3, "unit": "l"},
        {"item": "salt", "quantity": 1, "unit": "g", "scaling": {"mode": "fixed"}},
    ], "steps": [
        {"text": "Use some", "action": {"label": "Use", "ingredient_positions": [0],
         "allocations": [{"source": "ingredient", "source_position": 0, "mode": "amount", "amount": 100, "unit": "ml"}]}},
        {"text": "Use rest", "action": {"label": "Rest", "ingredient_positions": [0],
         "allocations": [{"source": "ingredient", "source_position": 0, "mode": "remainder"}]}},
    ]}).json()
    resolved = c.post(f"/api/recipes/{r['id']}/resolve", json={"multiplier": 1.5}).json()
    assert isclose(resolved["step_actions"][0]["allocations"][0]["amount"], 150)
    assert resolved["ingredients"][1]["quantity"] == 1
    bad = c.post("/api/recipes", json={"title": "Bad", "ingredients": [
        {"item": "salt", "quantity": 1, "unit": "g", "scaling": {"mode": "batch", "capacity": 0}}
    ]})
    assert bad.status_code == 422

def test_fixed_outputs_and_choices_survive_default_and_scaling_edits(auth_client):
    c = auth_client
    response = c.post("/api/recipes", json={"title": "Stock", "ingredients": [
        {"item": "salt", "quantity": 2, "unit": "g", "scaling": {"mode": "fixed"},
         "optional": True, "alternatives": [{"item": "sea salt", "quantity": 3, "unit": "g"}]},
    ], "steps": [
        {"text": "Reserve salt", "action": {"label": "Reserve", "ingredient_positions": [0],
         "output_name": "Salt mix", "output_quantity": 2, "output_unit": "g",
         "scaling": {"output": {"mode": "fixed"}}}},
        {"text": "Use mix", "action": {"label": "Use", "input_step_positions": [0],
         "allocations": [{"source": "result", "source_position": 0, "mode": "amount", "amount": 2, "unit": "g"}]}},
    ]})
    assert response.status_code == 201
    r = response.json()
    row = r["ingredients"][0]
    url = f"/api/recipes/{r['id']}"
    saved = c.patch(url + "/ingredient-defaults", json={"updated_at": r["updated_at"], "selections": {str(row["id"]): row["alternatives"][0]["id"]}})
    assert saved.status_code == 200
    assert saved.json()["ingredients"][0]["scaling"]["mode"] == "fixed"
    updated = c.put(url, json={"title": "Stock", "identity_mode": "explicit",
        "ingredients": [{"id": row["id"], "item": "salt", "quantity": 2, "unit": "g", "scaling": {"mode": "fixed"}}],
        "steps": [{"id": i, "text": text} for i, text in zip(r["step_ids"], r["steps"])]})
    assert updated.status_code == 200, updated.text
    assert updated.json()["ingredients"][0]["alternatives"] == row["alternatives"]
    resolved = c.post(url + "/resolve", json={"multiplier": 2}).json()
    assert resolved["ingredients"][0]["quantity"] == 3
    assert resolved["step_actions"][0]["output_quantity"] == 2
    assert resolved["step_actions"][1]["allocations"][0]["amount"] == 2

def test_scaled_requirements_keep_incompatible_stock_uncertain(auth_client):
    c = auth_client
    recipe = c.post("/api/recipes", json={"title": "Seasoning", "ingredients": [
        {"item": "salt", "quantity": 2, "unit": "g", "scaling": {"mode": "fixed"}},
    ]}).json()
    assert c.post("/api/inventory", json={"item": "salt", "quantity": 1, "unit": "cup"}).status_code == 201
    report = c.post(f"/api/recipes/{recipe['id']}/availability", json={"multiplier": 2}).json()
    assert report["lines"][0]["status"] == "have_uncertain"
    assert report["lines"][0]["need"] == 2
    grocery = c.post("/api/grocery", json={"recipe_ids": [recipe["id"]], "multipliers": {str(recipe["id"]): 2}})
    assert grocery.status_code == 201
    assert grocery.json()["items"][0]["quantity"] == 2
    assert not grocery.json()["items"][0]["nettable"]
