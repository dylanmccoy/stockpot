from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from app.routers import cooking_sessions


def create_recipe(client):
    response = client.post("/api/recipes", json={
        "title": "Dough", "servings": 2, "ingredients": ["200 g flour", "100 ml water"],
        "steps": ["Mix", "Rest"],
    })
    assert response.status_code == 201, response.text
    return response.json()


def change(client, session, action, **kwargs):
    return client.patch(f"/api/cooking-sessions/{session['id']}", json={
        "revision": session["revision"], "action": action, **kwargs,
    })


def test_snapshot_progress_and_timers_survive_another_device(auth_client, built_app, monkeypatch):
    clock = datetime(2026, 12, 17, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: clock)
    recipe = create_recipe(auth_client)
    response = auth_client.post("/api/cooking-sessions", json={
        "recipe_id": recipe["id"], "multiplier": 2,
    })
    assert response.status_code == 201, response.text
    session = response.json()
    dish = session["snapshot"]["dishes"][0]
    assert dish["ingredients"][0]["quantity"] == 400
    assert dish["source"]["updated_at"] == recipe["updated_at"]
    assert [step["text"] for step in dish["steps"]] == ["Mix", "Rest"]

    session = change(auth_client, session, "guidance", enabled=True).json()
    session = change(auth_client, session, "check", item="0:step:0").json()
    session = change(auth_client, session, "timer_start", label="Rest", seconds=120).json()
    timer = session["progress"]["timers"][0]
    assert datetime.fromisoformat(timer["deadline"]) == clock + timedelta(seconds=120)
    session = change(auth_client, session, "pause").json()

    # A second login represents a different signed-in device.
    second = TestClient(built_app)
    login = second.post("/api/auth/login", json={"username": "tester", "password": "correct horse battery"})
    headers = {"Authorization": "Bearer " + login.json()["token"]}
    edit = auth_client.put(f"/api/recipes/{recipe['id']}", json={
        "title": "Edited dough", "ingredients": ["300 g flour"], "steps": ["Bake"],
    })
    assert edit.status_code == 200, edit.text
    clock += timedelta(seconds=180)
    loaded = second.get(f"/api/cooking-sessions/{session['id']}", headers=headers).json()
    assert loaded["snapshot"]["dishes"][0]["title"] == "Dough"
    assert loaded["progress"]["checks"] == ["0:step:0"]
    assert loaded["progress"]["timers"][0]["deadline"] == timer["deadline"]
    assert datetime.fromisoformat(timer["deadline"]) < clock
    resumed = second.patch(f"/api/cooking-sessions/{session['id']}", headers=headers, json={
        "revision": loaded["revision"], "action": "resume",
    }).json()
    assert resumed["progress"]["status"] == "active"
    stale = change(auth_client, session, "uncheck", item="0:step:0")
    assert stale.status_code == 409
    assert stale.json()["current"]["revision"] == resumed["revision"]
    assert stale.json()["current"]["progress"] == resumed["progress"]
    second.close()
    assert auth_client.get(f"/api/cooking-sessions/{session['id']}").json()["progress"]["checks"] == ["0:step:0"]


def test_explicit_timer_pause_resume_and_abandon_has_no_effects(auth_client, monkeypatch):
    clock = datetime(2026, 12, 17, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: clock)
    recipe = create_recipe(auth_client)
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"]}).json()
    session = change(auth_client, session, "timer_start", label="Mix", seconds=120).json()
    timer_id = session["progress"]["timers"][0]["id"]
    clock += timedelta(seconds=30)
    session = change(auth_client, session, "pause").json()
    session = change(auth_client, session, "timer_pause", timer_id=timer_id).json()
    assert session["progress"]["timers"][0]["remaining_seconds"] == 90
    clock += timedelta(hours=1)
    session = change(auth_client, session, "timer_resume", timer_id=timer_id).json()
    assert datetime.fromisoformat(session["progress"]["timers"][0]["deadline"]) == clock + timedelta(seconds=90)
    session = change(auth_client, session, "abandon").json()
    assert session["progress"]["status"] == "abandoned"
    assert change(auth_client, session, "resume").status_code == 409
    assert auth_client.get("/api/cooking-sessions").json() == []
    assert auth_client.get("/api/cook-logs").json()["total"] == 0
    assert auth_client.get("/api/inventory").json() == []


def test_invalid_session_and_unauthenticated_requests(client, auth_client):
    assert client.get("/api/cooking-sessions", headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert auth_client.post("/api/cooking-sessions", json={}).status_code == 422
    recipe = create_recipe(auth_client)
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"]}).json()
    assert change(auth_client, session, "check", item="0:step:999").status_code == 422
    assert change(auth_client, session, "timer_start", label="Bad", seconds=0).status_code == 422

def test_meal_snapshot_uses_current_or_explicit_serving_basis(auth_client):
    recipe = create_recipe(auth_client)
    dish = {
        "recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
        "portions": 4, "base_servings": 2, "included": True,
    }
    edit = auth_client.put(f"/api/recipes/{recipe['id']}", json={
        "title": "Dough", "servings": 4, "ingredients": ["200 g flour"], "steps": ["Mix"],
    })
    assert edit.status_code == 200
    automatic = auth_client.post("/api/cooking-sessions", json={"dishes": [dish]})
    manual = auth_client.post("/api/cooking-sessions", json={
        "dishes": [{**dish, "base_servings_manual": True}],
    })
    assert automatic.status_code == manual.status_code == 201
    assert automatic.json()["snapshot"]["dishes"][0]["ingredients"][0]["quantity"] == 200
    assert manual.json()["snapshot"]["dishes"][0]["ingredients"][0]["quantity"] == 400


def test_scaled_structured_actions_keep_identities_and_amounts(auth_client):
    created = auth_client.post("/api/recipes", json={
        "title": "Sauce", "ingredients": [{"item": "water", "quantity": 100, "unit": "ml"}],
        "steps": [{
            "text": "Heat the water",
            "action": {
                "label": "Heat", "ingredient_positions": [0], "output_name": "Hot water",
                "output_quantity": 90, "output_unit": "ml",
                "allocations": [{"source": "ingredient", "source_position": 0, "mode": "amount",
                                 "amount": 100, "unit": "ml"}],
            },
        }],
    })
    assert created.status_code == 201, created.text
    recipe = created.json()
    response = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"], "multiplier": 2})
    assert response.status_code == 201, response.text
    step = response.json()["snapshot"]["dishes"][0]["steps"][0]
    assert step["id"] == recipe["step_ids"][0]
    assert step["action"]["output_quantity"] == 180
    assert step["action"]["allocations"][0]["amount"] == 200

def test_optional_and_substituted_allocations_match_resolved_ingredients(auth_client):
    response = auth_client.post("/api/recipes", json={
        "title": "Mix",
        "ingredients": [
            {"item": "water", "quantity": 100, "unit": "ml"},
            {"item": "butter", "quantity": 20, "unit": "g", "optional": True,
             "alternatives": [{"item": "oil", "quantity": 15, "unit": "ml"}]},
        ],
        "steps": [{"text": "Mix water and butter", "action": {
            "label": "Mix", "ingredient_positions": [0, 1],
            "allocations": [
                {"source": "ingredient", "source_position": 0, "mode": "amount", "amount": 100, "unit": "ml"},
                {"source": "ingredient", "source_position": 1, "mode": "amount", "amount": 10, "unit": "g"},
            ],
        }}],
    })
    assert response.status_code == 201, response.text
    recipe = response.json()
    butter = recipe["ingredients"][1]
    omitted = auth_client.post("/api/cooking-sessions", json={
        "recipe_id": recipe["id"], "selections": {str(butter["id"]): None},
    }).json()["snapshot"]["dishes"][0]["steps"][0]["action"]
    assert omitted["ingredient_ids"] == [recipe["ingredients"][0]["id"]]
    assert len(omitted["allocations"]) == 1
    selected = auth_client.post("/api/cooking-sessions", json={
        "recipe_id": recipe["id"], "multiplier": 2,
        "selections": {str(butter["id"]): butter["alternatives"][0]["id"]},
    }).json()["snapshot"]["dishes"][0]["steps"][0]["action"]
    assert selected["allocations"][1]["amount"] == 15
    assert selected["allocations"][1]["unit"] == "ml"
