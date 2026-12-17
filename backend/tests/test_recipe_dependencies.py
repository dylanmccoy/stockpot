"""Recipe dependency contracts through authenticated requests."""


def test_named_outputs_merge_and_reuse(auth_client):
    payload = {
        "title": "Pancakes",
        "steps": [
            {"text": "Combine flour and salt", "action": {"label": "Mix dry", "output_name": "Dry"}},
            {"text": "Whisk milk and egg", "action": {"label": "Whisk wet", "output_name": "Wet"}},
            {"text": "Fold together", "action": {"label": "Fold", "output_name": "Batter",
                                                  "input_step_positions": [0, 1]}},
            {"text": "Cook first batch", "action": {"label": "Cook", "input_step_positions": [2]}},
            {"text": "Cook second batch", "action": {"label": "Cook", "input_step_positions": [2],
                                                      "prerequisite_step_positions": [3]}},
        ],
    }
    response = auth_client.post("/api/recipes", json=payload)
    assert response.status_code == 201, response.text
    recipe = response.json()
    ids = recipe["step_ids"]
    assert recipe["step_actions"][2]["input_step_ids"] == ids[:2]
    assert recipe["step_actions"][3]["input_step_ids"] == [ids[2]]
    assert recipe["step_actions"][4]["input_step_ids"] == [ids[2]]
    assert recipe["step_actions"][4]["prerequisite_step_ids"] == [ids[3]]

    def step(index):
        return {"id": ids[index], "text": recipe["steps"][index],
                "action": recipe["step_actions"][index]}

    update = {"title": "Pancakes", "identity_mode": "explicit",
              "steps": [step(i) for i in range(5)]}
    # A cycle must leave the previous revision intact.
    update["steps"][0]["action"] = {
        "label": "Mix dry", "output_name": "Dry", "input_step_ids": [ids[2]],
    }
    failed = auth_client.put(f"/api/recipes/{recipe['id']}", json=update)
    assert failed.status_code == 422
    assert "cycle" in failed.text.lower()
    saved = auth_client.get(f"/api/recipes/{recipe['id']}").json()
    assert saved["step_ids"] == ids
    assert saved["step_actions"][0]["input_step_ids"] == []


def test_missing_and_out_of_order_dependencies_are_rejected(auth_client):
    response = auth_client.post("/api/recipes", json={
        "title": "Heat pan",
        "steps": [
            {"text": "Heat pan", "action": {"label": "Heat", "prerequisite_step_positions": [1]}},
            "Mix",
        ],
    })
    assert response.status_code == 422
    assert "must follow" in response.text
    missing = auth_client.post("/api/recipes", json={
        "title": "Missing",
        "steps": [{"text": "Fold", "action": {"label": "Fold", "input_step_ids": [999999]}}],
    })
    assert missing.status_code == 422
