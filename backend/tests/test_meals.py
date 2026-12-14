"""Household-scoped named meal persistence and live recipe references."""


def _recipe(client, title, servings=4):
    response = client.post("/api/recipes", json={"title": title, "servings": servings})
    assert response.status_code == 201
    return response.json()


def _dish(recipe, **values):
    return {
        "recipe_id": recipe["id"],
        "recipe_created_at": recipe["created_at"],
        **values,
    }


def test_named_meal_round_trips_live_references_and_defaults(auth_client):
    steak = _recipe(auth_client, "Steak", 4)
    potatoes = _recipe(auth_client, "Potatoes", 4)
    response = auth_client.post(
        "/api/meals",
        json={
            "name": "Steak dinner",
            "dishes": [
                _dish(steak, portions=4, included=True),
                _dish(potatoes, portions=6, included=True),
            ],
        },
    )
    assert response.status_code == 201, response.text
    saved = response.json()
    assert [dish["recipe"]["title"] for dish in saved["dishes"]] == ["Steak", "Potatoes"]
    assert [dish["portions"] for dish in saved["dishes"]] == [4, 6]
    assert [dish["status"] for dish in saved["dishes"]] == ["ready", "ready"]

    reopened = auth_client.get(f"/api/meals/{saved['id']}").json()
    assert reopened == saved
    listed = auth_client.get("/api/meals").json()
    assert [meal["name"] for meal in listed] == ["Steak dinner"]


def test_missing_and_incompatible_recipe_revisions_are_flagged(auth_client):
    steak = _recipe(auth_client, "Steak", 4)
    no_yield = _recipe(auth_client, "Sauce", 4)
    saved = auth_client.post(
        "/api/meals",
        json={
            "name": "Dinner",
            "dishes": [
                _dish(steak, portions=4),
                _dish(no_yield, portions=2),
            ],
        },
    ).json()
    assert auth_client.delete(f"/api/recipes/{steak['id']}").status_code == 204
    assert auth_client.put(
        f"/api/recipes/{no_yield['id']}",
        json={"title": "Sauce", "servings": None, "ingredients": []},
    ).status_code == 200

    reopened = auth_client.get(f"/api/meals/{saved['id']}").json()
    assert reopened["dishes"][0]["status"] == "missing"
    assert reopened["dishes"][0]["recipe"] is None
    assert reopened["dishes"][1]["status"] == "incompatible"


def test_meal_mutations_are_shared_within_authenticated_household(auth_client, client, test_engine):
    recipe = _recipe(auth_client, "Rice", 2)
    meal = auth_client.post(
        "/api/meals", json={"name": "Rice", "dishes": [_dish(recipe)]}
    ).json()
    # A second account is a household member in this single household deployment.
    from sqlalchemy.orm import Session
    from app.models import User
    from app.security import hash_password

    with Session(test_engine) as db:
        db.add(User(username="second", password_hash=hash_password("another correct password")))
        db.commit()
    token = client.post(
        "/api/auth/login",
        json={"username": "second", "password": "another correct password"},
    ).json()["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    assert client.get(f"/api/meals/{meal['id']}").status_code == 200
    assert client.get("/api/meals").json()[0]["name"] == "Rice"


def test_meals_require_a_dish_and_at_least_one_included_dish(auth_client):
    empty = auth_client.post("/api/meals", json={"name": "Empty", "dishes": []})
    assert empty.status_code == 422
    recipe = _recipe(auth_client, "Only omitted")
    omitted = auth_client.post(
        "/api/meals",
        json={"name": "Omitted", "dishes": [_dish(recipe, included=False)]},
    )
    assert omitted.status_code == 422


def test_meals_require_an_authenticated_household_member(client):
    assert client.get("/api/meals").status_code == 401


def test_deleted_recipe_id_reuse_does_not_revive_a_saved_dish(auth_client, monkeypatch):
    from datetime import datetime, timezone
    import app.routers.recipes as recipes_router

    moments = iter(
        [
            datetime(2026, 5, 1, 12, 0, 0, 123456, tzinfo=timezone.utc),
            datetime(2026, 5, 1, 12, 0, 0, 654321, tzinfo=timezone.utc),
        ]
    )
    monkeypatch.setattr(recipes_router, "_utcnow", lambda: next(moments))
    original = _recipe(auth_client, "Original sauce", 4)
    saved = auth_client.post(
        "/api/meals",
        json={
            "name": "Sauce dinner",
            "dishes": [_dish(original, portions=4)],
        },
    ).json()
    assert auth_client.delete(f"/api/recipes/{original['id']}").status_code == 204
    replacement = _recipe(auth_client, "Different sauce", 3)
    assert replacement["id"] == original["id"]
    assert replacement["created_at"][:19] == original["created_at"][:19]
    assert replacement["created_at"] != original["created_at"]

    reopened = auth_client.get(f"/api/meals/{saved['id']}").json()
    assert reopened["dishes"][0]["status"] == "missing"
    assert reopened["dishes"][0]["reference_title"] == "Original sauce"
    assert reopened["dishes"][0]["recipe"] is None


def test_incompatible_yield_can_be_repaired_with_an_explicit_basis(auth_client):
    sauce = _recipe(auth_client, "Sauce", 4)
    saved = auth_client.post(
        "/api/meals",
        json={
            "name": "Sauce dinner",
            "dishes": [_dish(sauce, portions=6)],
        },
    ).json()
    assert auth_client.put(
        f"/api/recipes/{sauce['id']}",
        json={"title": "Sauce", "servings": None, "ingredients": []},
    ).status_code == 200
    before_repair = auth_client.get(f"/api/meals/{saved['id']}").json()
    assert before_repair["dishes"][0]["status"] == "incompatible"

    repaired = auth_client.put(
        f"/api/meals/{saved['id']}",
        json={
            "name": "Sauce dinner",
            "dishes": [
                {
                    **_dish(
                        sauce,
                        portions=6,
                        base_servings=4,
                        base_servings_manual=True,
                    ),
                    "included": True,
                }
            ],
        },
    )
    assert repaired.status_code == 200, repaired.text
    assert repaired.json()["dishes"][0]["status"] == "ready"
    assert repaired.json()["dishes"][0]["base_servings_manual"] is True


def test_meal_write_rejects_recipe_id_reused_after_client_loaded_it(auth_client, monkeypatch):
    from datetime import datetime, timezone
    import app.routers.recipes as recipes_router

    moments = iter(
        [
            datetime(2026, 5, 1, 12, 0, 0, 123456, tzinfo=timezone.utc),
            datetime(2026, 5, 1, 12, 0, 0, 654321, tzinfo=timezone.utc),
        ]
    )
    monkeypatch.setattr(recipes_router, "_utcnow", lambda: next(moments))
    original = _recipe(auth_client, "Original", 4)
    assert auth_client.delete(f"/api/recipes/{original['id']}").status_code == 204
    replacement = _recipe(auth_client, "Replacement", 4)
    assert replacement["id"] == original["id"]
    stale = auth_client.post(
        "/api/meals",
        json={
            "name": "Stale reference",
            "dishes": [_dish(original, portions=4)],
        },
    )
    assert stale.status_code == 409


def test_meal_write_canonicalizes_equivalent_recipe_timestamp(auth_client):
    recipe = _recipe(auth_client, "Timestamped recipe", 2)
    equivalent_timestamp = recipe["created_at"].replace("+00:00", "Z")
    response = auth_client.post(
        "/api/meals",
        json={
            "name": "Canonical timestamp",
            "dishes": [
                _dish(
                    recipe,
                    recipe_created_at=equivalent_timestamp,
                    portions=2,
                )
            ],
        },
    )
    assert response.status_code == 201, response.text
    dish = response.json()["dishes"][0]
    assert dish["status"] == "ready"
    assert dish["recipe_created_at"] == recipe["created_at"]
