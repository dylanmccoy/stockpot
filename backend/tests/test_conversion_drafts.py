

def test_existing_recipe_approval_preserves_links_and_provenance(auth_client):
    recipe = auth_client.post("/api/recipes", json={
        "title": "Bread", "ingredients": ["1 egg"],
        "steps": [{"text": "Beat egg.", "action": {"label": "Beat", "ingredient_positions": [0]}}],
    }).json()
    draft = auth_client.post("/api/conversion-drafts", json={"recipe_id": recipe["id"]}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    assert draft["source_snapshot"]["id"] == recipe["id"]
    proposal = draft["proposal"]
    proposal["title"] = "Beaten egg"
    edited = auth_client.patch(path, json={
        "revision": draft["revision"], "proposal": proposal,
        "reviewed_flags": list(range(len(draft["flags"]))),
    }).json()
    assert auth_client.get(f"/api/recipes/{recipe['id']}").json()["title"] == "Bread"
    approved = auth_client.post(path + "/approve", json={"revision": edited["revision"]})
    assert approved.status_code == 200, approved.text
    saved = auth_client.get(f"/api/recipes/{recipe['id']}").json()
    assert saved["title"] == "Beaten egg"
    assert saved["step_actions"][0]["ingredient_ids"] == [recipe["ingredients"][0]["id"]]
    provenance = auth_client.get(f"/api/conversion-drafts/provenance/{recipe['id']}").json()
    assert "Beat egg." in provenance["source_text"]
    assert provenance["conversion_metadata"]["method"] == "manual"


def test_drafts_are_private_and_revision_checked(client, auth_client):
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    assert client.get(path, headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert auth_client.patch(path, json={"revision": draft["revision"], "proposal": {"title": "Stew"}}).status_code == 200
    assert auth_client.post(path + "/approve", json={"revision": draft["revision"]}).status_code == 409


def test_conversion_correction_retry_and_approval(auth_client):
    source = "Butter sauce\n2 tbsp butter\nAdd remaining butter and cook until done."
    draft = auth_client.post("/api/conversion-drafts", json={
        "source_text": source, "source_url": "https://example.org/sauce", "attribution": "A cook",
    }).json()
    assert draft["source_text"] == source
    assert draft["flags"]
    assert auth_client.get("/api/recipes").json() == []
    path = f"/api/conversion-drafts/{draft['id']}"
    proposal = {"title": "Corrected sauce", "ingredients": ["2 tbsp butter"], "steps": ["Add 1 tbsp butter."]}
    edited = auth_client.patch(path, json={
        "revision": draft["revision"], "proposal": proposal,
        "reviewed_flags": list(range(len(draft["flags"]))),
    }).json()
    retry = auth_client.post(path + "/import", json={
        "revision": edited["revision"], "response": {"title": "Imported", "ingredients": ["1 onion"]},
    }).json()
    assert retry["proposal"]["title"] == "Corrected sauce"
    assert retry["proposal"]["ingredients"] == ["2 tbsp butter"]
    approved = auth_client.post(path + "/approve", json={"revision": retry["revision"]})
    assert approved.status_code == 200, approved.text
    again = auth_client.post(path + "/approve", json={"revision": retry["revision"]})
    assert again.json()["recipe_id"] == approved.json()["recipe_id"]
    assert len(auth_client.get("/api/recipes").json()) == 1
    assert approved.json()["source_url"] == "https://example.org/sauce"
    assert approved.json()["attribution"] == "A cook"


def test_conversion_cancel_invalid_and_stale_source(auth_client):
    recipe = auth_client.post("/api/recipes", json={"title": "Original", "ingredients": ["1 egg"]}).json()
    draft = auth_client.post("/api/conversion-drafts", json={"recipe_id": recipe["id"]}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    invalid = auth_client.post(path + "/import", json={"revision": draft["revision"], "response": {"title": ""}})
    assert invalid.status_code == 200
    assert invalid.json()["validation_errors"]
    assert auth_client.post(path + "/approve", json={"revision": invalid.json()["revision"]}).status_code == 422
    edited = auth_client.patch(path, json={"revision": invalid.json()["revision"], "proposal": {"title": "New"}}).json()
    assert auth_client.put(f"/api/recipes/{recipe['id']}", json={"title": "Changed"}).status_code == 200
    assert auth_client.post(path + "/approve", json={"revision": edited["revision"]}).status_code == 409
    assert auth_client.post(path + "/cancel", json={"revision": edited["revision"]}).status_code == 200
    assert auth_client.get(f"/api/recipes/{recipe['id']}").json()["title"] == "Changed"
    assert auth_client.post(path + "/approve", json={"revision": edited["revision"]}).status_code == 409


def test_graph_validation_is_applied_on_approval(auth_client):
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    edited = auth_client.patch(path, json={"revision": draft["revision"], "proposal": {
        "title": "Soup", "steps": [{"text": "Mix.", "action": {"label": "Mix", "ingredient_positions": [8]}}],
    }}).json()
    assert auth_client.post(path + "/approve", json={"revision": edited["revision"]}).status_code == 422
    assert auth_client.get("/api/recipes").json() == []


def test_retries_preserve_manual_intent_even_when_import_matches(auth_client):
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    edited = auth_client.patch(path, json={
        "revision": draft["revision"], "proposal": {"title": "My soup"},
    }).json()
    matching = auth_client.post(path + "/import", json={
        "revision": edited["revision"], "response": {"title": "My soup"},
    }).json()
    retry = auth_client.post(path + "/import", json={
        "revision": matching["revision"], "response": {"title": "Other soup", "ingredients": ["1 egg"]},
    }).json()
    assert retry["proposal"] == {"title": "My soup", "ingredients": ["1 egg"]}


def test_reconversion_preserves_original_provenance(auth_client):
    draft = auth_client.post("/api/conversion-drafts", json={
        "source_text": "Soup from a notebook", "source_url": "https://example.org",
        "attribution": "Grandma", "proposal": {"title": "Soup"},
    }).json()
    approved = auth_client.post(f"/api/conversion-drafts/{draft['id']}/approve",
                                json={"revision": draft["revision"]}).json()
    again = auth_client.post("/api/conversion-drafts", json={"recipe_id": approved["recipe_id"]}).json()
    assert again["source_text"] == "Soup from a notebook"
    assert again["attribution"] == "Grandma"
    assert again["source_url"] == "https://example.org"
    assert again["source_snapshot"]["title"] == "Soup"


def test_unknown_fields_cannot_silently_approve(auth_client):
    draft = auth_client.post("/api/conversion-drafts", json={
        "source_text": "Soup", "proposal": {"title": "Soup", "ingredientz": ["1 egg"]},
    }).json()
    assert draft["validation_errors"][0]["path"] == "ingredientz"
    response = auth_client.post(f"/api/conversion-drafts/{draft['id']}/approve",
                                json={"revision": draft["revision"]})
    assert response.status_code == 422
    assert auth_client.get("/api/recipes").json() == []


def test_starting_review_does_not_materialize_legacy_steps(auth_client, test_engine):
    from sqlalchemy import func, select
    from sqlalchemy.orm import Session

    from app.models import Recipe, RecipeStep

    with Session(test_engine) as db:
        recipe = Recipe(title="Legacy", steps=["Stir."], notes="")
        db.add(recipe)
        db.commit()
        recipe_id = recipe.id

    draft = auth_client.post("/api/conversion-drafts", json={"recipe_id": recipe_id}).json()
    assert draft["proposal"]["steps"] == ["Stir."]
    with Session(test_engine) as db:
        assert db.scalar(select(func.count()).select_from(RecipeStep)) == 0


def test_ambiguities_are_reported_separately(auth_client):
    draft = auth_client.post("/api/conversion-drafts", json={
        "source_text": "Add remaining butter and rest of the milk. Bake until done. Serves four.",
    }).json()
    quantities = [flag["text"] for flag in draft["flags"] if flag["kind"] == "quantity"]
    assert quantities == ["remaining butter", "rest of the milk"]
    assert {"quantity", "timing", "yield"} <= {flag["kind"] for flag in draft["flags"]}
    assert auth_client.post(f"/api/conversion-drafts/{draft['id']}/approve",
                            json={"revision": draft["revision"]}).status_code == 422


def test_conversion_preserves_ingredient_and_action_scaling(auth_client):
    response = auth_client.post("/api/recipes", json={
        "title": "Salt mix",
        "ingredients": [{"item": "salt", "quantity": 2, "unit": "g", "scaling": {"mode": "fixed"}}],
        "steps": [{"text": "Reserve salt.", "action": {
            "label": "Reserve", "ingredient_positions": [0],
            "output_name": "Salt mix", "output_quantity": 2, "output_unit": "g",
            "scaling": {"output": {"mode": "fixed"}, "active": {"mode": "batch", "capacity": 2}},
            "active_minutes": 5,
        }}],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    draft = auth_client.post("/api/conversion-drafts", json={"recipe_id": recipe["id"]}).json()
    assert draft["proposal"]["ingredients"][0]["scaling"]["mode"] == "fixed"
    assert draft["proposal"]["steps"][0]["action"]["scaling"]["output"]["mode"] == "fixed"
    path = f"/api/conversion-drafts/{draft['id']}"
    edited = auth_client.patch(path, json={
        "revision": draft["revision"], "proposal": draft["proposal"],
        "reviewed_flags": list(range(len(draft["flags"]))),
    }).json()
    approved = auth_client.post(path + "/approve", json={"revision": edited["revision"]})
    assert approved.status_code == 200, approved.text
    resolved = auth_client.post(f"/api/recipes/{recipe['id']}/resolve", json={"multiplier": 3}).json()
    assert resolved["ingredients"][0]["quantity"] == 2
    action = resolved["step_actions"][0]
    assert action["output_quantity"] == 2
    assert action["active_minutes"] == 10

def test_portable_response_preserves_saved_recipe_structure(auth_client):
    created = auth_client.post("/api/recipes", json={
        "title": "Egg bread", "prep_time": 12, "tags": ["breakfast"],
        "ingredients": [{"item": "egg", "quantity": 1, "optional": True}],
        "steps": [{"text": "Beat egg.", "action": {
            "label": "Beat", "ingredient_positions": [0], "active_minutes": 3,
        }}],
    })
    assert created.status_code == 201, created.text
    original = created.json()
    draft = auth_client.post("/api/conversion-drafts", json={"recipe_id": original["id"]}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    imported = auth_client.post(path + "/import", json={
        "revision": draft["revision"],
        "response": {"title": "Egg toast", "ingredients": [{"item": "egg", "quantity": None}], "steps": ["Beat egg."], "tags": [], "servings": None},
    })
    assert imported.status_code == 200, imported.text
    proposal = imported.json()
    assert proposal["proposal"]["ingredients"][0]["quantity"] == 1
    assert proposal["proposal"]["ingredients"][0]["id"] == original["ingredients"][0]["id"]
    assert proposal["proposal"]["steps"][0]["action"]["active_minutes"] == 3
    assert proposal["proposal"]["prep_time"] == 12
    edited = auth_client.patch(path, json={
        "revision": proposal["revision"], "proposal": proposal["proposal"],
        "reviewed_flags": list(range(len(proposal["flags"]))),
    }).json()
    approved = auth_client.post(path + "/approve", json={"revision": edited["revision"]})
    assert approved.status_code == 200, approved.text
    saved = auth_client.get(f"/api/recipes/{original['id']}").json()
    assert saved["prep_time"] == 12
    assert saved["tags"] == ["breakfast"]
    assert saved["ingredients"][0]["optional"] is True
    assert saved["step_actions"][0]["ingredient_ids"] == [original["ingredients"][0]["id"]]


def test_ambiguous_portable_response_cannot_erase_saved_links(auth_client):
    original = auth_client.post("/api/recipes", json={
        "title": "Egg", "ingredients": ["1 egg"],
        "steps": [{"text": "Beat egg.", "action": {"label": "Beat", "ingredient_positions": [0]}}],
    }).json()
    draft = auth_client.post("/api/conversion-drafts", json={"recipe_id": original["id"]}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    response = auth_client.post(path + "/import", json={
        "revision": draft["revision"], "response": {"steps": ["Mix everything."]},
    })
    assert response.status_code == 422
    assert "Keep their IDs" in response.json()["detail"]
    assert auth_client.get(path).json()["revision"] == draft["revision"]
    assert auth_client.get(f"/api/recipes/{original['id']}").json()["step_actions"] == original["step_actions"]

def test_saved_recipe_invalid_import_can_be_retried_with_ids(auth_client):
    recipe = auth_client.post("/api/recipes", json={
        "title": "Egg", "ingredients": ["1 egg"],
        "steps": [{"text": "Beat egg.", "action": {"label": "Beat", "ingredient_positions": [0]}}],
    }).json()
    draft = auth_client.post("/api/conversion-drafts", json={
        "recipe_id": recipe["id"], "proposal": {"title": "Egg", "ingredients": None, "steps": [{"id": []}]},
    }).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    invalid = auth_client.post(path + "/import", json={
        "revision": draft["revision"], "response": {"steps": None},
    })
    assert invalid.status_code == 422
    retry = auth_client.post(path + "/import", json={
        "revision": draft["revision"], "response": {
            "ingredients": [{"id": recipe["ingredients"][0]["id"], "item": "egg"}],
            "steps": [{"id": recipe["step_ids"][0], "text": "Whisk egg."}],
        },
    })
    assert retry.status_code == 200, retry.text
    assert retry.json()["proposal"]["steps"][0]["action"]["label"] == "Beat"
    assert retry.json()["proposal"]["ingredients"][0]["id"] == recipe["ingredients"][0]["id"]

def test_saved_step_rewording_clears_inherited_mentions_and_restores_details(auth_client):
    response = auth_client.post("/api/recipes", json={
        "title": "Egg", "prep_time": 7,
        "ingredients": [{"item": "egg", "quantity": 1, "optional": True}],
        "steps": [{"text": "Beat egg.", "action": {
            "label": "Beat", "ingredient_positions": [0],
            "mentions": [{"source": "ingredient", "source_position": 0, "start": 5, "end": 8}],
        }}],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    draft = auth_client.post("/api/conversion-drafts", json={
        "recipe_id": recipe["id"], "proposal": {
            "title": "Egg", "ingredients": [{"id": recipe["ingredients"][0]["id"], "item": "egg"}],
            "steps": [{"id": recipe["step_ids"][0], "text": "Beat egg."}],
        },
    }).json()
    imported = auth_client.post(f"/api/conversion-drafts/{draft['id']}/import", json={
        "revision": draft["revision"],
        "response": {"steps": [{"id": recipe["step_ids"][0], "text": "Whisk egg."}]},
    })
    assert imported.status_code == 200, imported.text
    proposal = imported.json()["proposal"]
    assert proposal["prep_time"] == 7
    assert proposal["ingredients"][0]["optional"] is True
    assert proposal["steps"][0]["action"]["ingredient_ids"] == [recipe["ingredients"][0]["id"]]
    assert proposal["steps"][0]["action"]["mentions"] == []
