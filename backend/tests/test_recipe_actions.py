"""Structured actions through the authenticated recipe API."""

import pytest


def test_actions_round_trip_with_plain_steps_and_stable_ingredients(auth_client):
    response = auth_client.post("/api/recipes", json={
        "title": "Bread",
        "ingredients": ["2 cups flour", "1 cup water"],
        "steps": [
            {"text": "Heat the oven to 180 C.", "action": {
                "label": "Preheat", "ingredient_positions": [],
                "equipment": ["oven"], "temperature": "180 C",
                "active_minutes": 0, "passive_minutes": None,
            }},
            {"text": "Mix flour and water until smooth.", "action": {
                "label": "Mix", "ingredient_positions": [0, 1],
                "active_minutes": 5, "passive_minutes": 10,
            }},
            "Serve warm.",
        ],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    flour, water = recipe["ingredients"]
    preheat, mix, plain = recipe["step_actions"]
    assert preheat["label"] == "Preheat"
    assert preheat["active_minutes"] == 0
    assert preheat["passive_minutes"] is None
    assert preheat["ingredient_ids"] == []
    assert mix["ingredient_ids"] == [flour["id"], water["id"]]
    assert plain is None
    assert recipe["steps"][1] == "Mix flour and water until smooth."
    assert auth_client.get(f"/api/recipes/{recipe['id']}").json()["step_actions"] == recipe["step_actions"]

    saved = auth_client.put(f"/api/recipes/{recipe['id']}", json={
        "title": "Bread", "identity_mode": "explicit",
        "ingredients": [{"id": water["id"], "item": "water"}, {"id": flour["id"], "item": "flour"}],
        "steps": [
            {"id": recipe["step_ids"][1], "text": "Mix gently until smooth.", "action": {
                "label": "Gentle mix", "ingredient_ids": [flour["id"], water["id"]],
                "active_minutes": 5, "passive_minutes": 10,
            }},
            {"id": recipe["step_ids"][0], "text": "Heat the oven to 180 C.", "action": {
                "label": "Preheat", "equipment": ["oven"], "temperature": "180 C",
                "active_minutes": 0,
            }},
            {"id": recipe["step_ids"][2], "text": "Serve warm."},
        ],
    })
    assert saved.status_code == 200, saved.text
    result = saved.json()
    assert result["step_ids"] == [recipe["step_ids"][1], recipe["step_ids"][0], recipe["step_ids"][2]]
    assert result["step_actions"][0]["ingredient_ids"] == [flour["id"], water["id"]]
    assert result["steps"][0] == "Mix gently until smooth."
    assert result["step_actions"][1]["passive_minutes"] is None


@pytest.mark.parametrize("action", [
    {"label": "Mix", "active_minutes": -1},
    {"label": "Mix", "passive_minutes": 1.5},
    {"label": "Mix", "active_minutes": 9007199254740992},
    {"label": "Mix", "ingredient_positions": [9]},
    {"label": "Mix", "ingredient_ids": [999999]},
    {"label": "Mix", "ingredient_positions": [0, 0]},
    {"label": " "},
])
def test_invalid_action_rejected_without_changing_recipe(auth_client, action):
    recipe = auth_client.post("/api/recipes", json={"title": "Before", "ingredients": ["1 egg"], "steps": ["Cook"]}).json()
    response = auth_client.put(f"/api/recipes/{recipe['id']}", json={
        "title": "After", "ingredients": [{"id": recipe["ingredients"][0]["id"], "item": "egg"}],
        "steps": [{"id": recipe["step_ids"][0], "text": "Cook", "action": action}],
    })
    assert response.status_code == 422
    assert auth_client.get(f"/api/recipes/{recipe['id']}").json()["title"] == "Before"


def test_foreign_or_removed_ingredient_cannot_be_linked(auth_client):
    first = auth_client.post("/api/recipes", json={"title": "A", "ingredients": ["1 egg"], "steps": ["Cook"]}).json()
    other = auth_client.post("/api/recipes", json={"title": "B", "ingredients": ["1 onion"]}).json()
    for ingredient_id in [other["ingredients"][0]["id"], first["ingredients"][0]["id"]]:
        response = auth_client.put(f"/api/recipes/{first['id']}", json={
            "title": "A", "ingredients": [],
            "steps": [{"id": first["step_ids"][0], "text": "Cook", "action": {
                "label": "Cook", "ingredient_ids": [ingredient_id],
            }}],
        })
        assert response.status_code == 422

def test_structured_action_requires_instruction(auth_client):
    response = auth_client.post("/api/recipes", json={
        "title": "Empty instruction",
        "steps": [{"text": "  ", "action": {"label": "Preheat"}}],
    })
    assert response.status_code == 422

def test_legacy_update_preserves_actions_and_rejects_removed_inputs(auth_client):
    recipe = auth_client.post("/api/recipes", json={
        "title": "Mix", "ingredients": ["1 egg"],
        "steps": [{"text": "Beat egg.", "action": {
            "label": "Beat", "ingredient_positions": [0], "equipment": ["pan, large"],
        }}],
    }).json()
    egg_id = recipe["ingredients"][0]["id"]
    step_id = recipe["step_ids"][0]
    url = f"/api/recipes/{recipe['id']}"
    update = {"title": "Beat", "identity_mode": "explicit",
              "ingredients": [{"id": egg_id, "item": "egg"}],
              "steps": [{"id": step_id, "text": "Beat gently."}]}
    response = auth_client.put(url, json=update)
    assert response.status_code == 200
    assert response.json()["step_actions"][0]["equipment"] == ["pan, large"]
    update["steps"][0]["text"] = "  "
    assert auth_client.put(url, json=update).status_code == 422
    update["steps"][0]["text"] = "Beat gently."
    update["ingredients"] = []
    assert auth_client.put(url, json=update).status_code == 422
    update["steps"][0]["action"] = None
    assert auth_client.put(url, json=update).json()["step_actions"] == [None]
