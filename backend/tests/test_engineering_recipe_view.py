"""Resolved engineering views retain identities and substituted portions."""


def test_resolved_view_preserves_selected_steps_and_portions(auth_client):
    client = auth_client
    created = client.post("/api/recipes", json={
        "title": "Divided butter",
        "ingredients": [
            {"item": "butter", "quantity": 20, "unit": "g",
             "alternatives": [{"item": "oil", "quantity": 15, "unit": "ml"}]},
            {"item": "parsley", "optional": True},
        ],
        "steps": [
            {"text": "Add 10 g butter.", "action": {
                "label": "Add butter", "ingredient_positions": [0],
                "allocations": [{"source": "ingredient", "source_position": 0,
                                 "mode": "amount", "amount": 10, "unit": "g"}]}},
            {"text": "Add the remaining butter.", "action": {
                "label": "Add remainder", "ingredient_positions": [0],
                "allocations": [{"source": "ingredient", "source_position": 0,
                                 "mode": "remainder"}]}},
            {"text": "Garnish with parsley.", "action": {
                "label": "Garnish", "ingredient_positions": [1]}},
        ],
    })
    assert created.status_code == 201, created.text
    recipe = created.json()
    butter, parsley = recipe["ingredients"]
    preview = client.post(f"/api/recipes/{recipe['id']}/resolve", json={
        "selections": {str(butter["id"]): butter["alternatives"][0]["id"], str(parsley["id"]): None},
    })
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["step_ids"] == recipe["step_ids"][:2]
    assert len(result["steps"]) == len(result["step_actions"]) == 2
    assert result["step_actions"][0]["allocations"][0]["amount"] == 7.5
    assert result["step_actions"][0]["allocations"][0]["unit"] == "ml"
    assert result["step_actions"][1]["allocations"][0]["mode"] == "remainder"
    doubled = client.post(f"/api/recipes/{recipe['id']}/resolve", json={
        "multiplier": 2,
        "selections": {str(butter["id"]): butter["alternatives"][0]["id"], str(parsley["id"]): None},
    }).json()
    assert doubled["step_actions"][0]["allocations"][0]["amount"] == 15
    assert doubled["ingredients"][0]["quantity"] == 30
    assert client.get(f"/api/recipes/{recipe['id']}").json()["step_actions"] == recipe["step_actions"]

def test_unmeasured_substitution_does_not_retain_original_amount(auth_client):
    client = auth_client
    response = client.post("/api/recipes", json={
        "title": "Seasoning",
        "ingredients": [{"item": "butter", "quantity": 10, "unit": "g",
                         "alternatives": [{"item": "oil"}]}],
        "steps": [{"text": "Add 10 g butter.", "action": {
            "label": "Add butter", "ingredient_positions": [0],
            "allocations": [{"source": "ingredient", "source_position": 0,
                             "mode": "amount", "amount": 10, "unit": "g"}],
        }}],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    butter = recipe["ingredients"][0]
    preview = client.post(f"/api/recipes/{recipe['id']}/resolve", json={
        "selections": {str(butter["id"]): butter["alternatives"][0]["id"]},
    })
    assert preview.status_code == 200, preview.text
    allocation = preview.json()["step_actions"][0]["allocations"][0]
    assert allocation["amount"] is None
    assert allocation["unit"] is None
