"""Inline mentions share the action's stable input identities."""
import pytest


def test_mentions_round_trip_with_reordered_and_renamed_inputs(auth_client):
    response = auth_client.post("/api/recipes", json={
        "title": "Mix",
        "ingredients": [{"item": "flour"}, {"item": "flour"}],
        "steps": [
            {"text": "Mix flour.", "action": {"label": "Mix", "ingredient_positions": [0], "output_name": "batter",
                "mentions": [{"source": "ingredient", "source_position": 0, "start": 4, "end": 9}]}},
            {"text": "Fold batter into flour.", "action": {"label": "Fold", "input_step_positions": [0],
                "ingredient_positions": [1], "mentions": [
                    {"source": "result", "source_position": 0, "start": 5, "end": 11},
                    {"source": "ingredient", "source_position": 1, "start": 17, "end": 22},
                ]}},
        ],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    first, second = recipe["ingredients"]
    a, b = recipe["step_ids"]
    assert recipe["step_actions"][1]["mentions"][1]["source_id"] == second["id"]
    saved = auth_client.put(f"/api/recipes/{recipe['id']}", json={
        "title": "Mix", "identity_mode": "explicit",
        "ingredients": [{"id": second["id"], "item": "rye"}, {"id": first["id"], "item": "flour"}],
        "steps": [
            {"id": a, "text": "Mix flour.", "action": {"label": "Mix", "ingredient_ids": [first["id"]],
                "output_name": "dough", "mentions": [{"source": "ingredient", "source_id": first["id"], "start": 4, "end": 9}]}},
            {"id": b, "text": "Fold dough into rye.", "action": {"label": "Fold", "input_step_ids": [a],
                "ingredient_ids": [second["id"]], "mentions": [
                    {"source": "result", "source_id": a, "start": 5, "end": 10},
                    {"source": "ingredient", "source_id": second["id"], "start": 16, "end": 19},
                ]}},
        ],
    })
    assert saved.status_code == 200, saved.text
    reread = auth_client.get(f"/api/recipes/{recipe['id']}").json()
    assert reread["steps"][1] == "Fold dough into rye."
    assert [m["source_id"] for m in reread["step_actions"][1]["mentions"]] == [a, second["id"]]
    assert reread["step_actions"][1]["ingredient_ids"] == [second["id"]]


@pytest.mark.parametrize("mentions", [
    [{"source": "ingredient", "source_position": 1, "start": 0, "end": 1}],
    [{"source": "ingredient", "source_position": 0, "start": 0, "end": 99}],
    [{"source": "ingredient", "source_position": 0, "start": 0, "end": 2},
     {"source": "ingredient", "source_position": 0, "start": 1, "end": 3}],
    [{"source": "result", "source_position": 0, "start": 0, "end": 1}],
])
def test_invalid_mentions_are_rejected(auth_client, mentions):
    response = auth_client.post("/api/recipes", json={
        "title": "Mix", "ingredients": ["flour"],
        "steps": [{"text": "Mix flour.", "action": {
            "label": "Mix", "ingredient_positions": [0], "mentions": mentions,
        }}],
    })
    assert response.status_code == 422
