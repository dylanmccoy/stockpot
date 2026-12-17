"""Personal recipe format preferences through the authenticated API."""

from fastapi.testclient import TestClient


def test_format_preferences_are_personal_and_override_can_be_removed(
    auth_client: TestClient,
) -> None:
    recipe = auth_client.post("/api/recipes", json={"title": "Pancakes"}).json()
    path = f"/api/preferences/formats/recipes/{recipe['id']}"
    assert auth_client.get("/api/preferences/formats").json() == {
        "default_format": "traditional", "recipe_overrides": {}
    }
    assert auth_client.put("/api/preferences/formats", json={
        "default_format": "engineering"
    }).status_code == 200
    assert auth_client.put(path, json={"format": "traditional"}).status_code == 200
    assert auth_client.get("/api/preferences/formats").json() == {
        "default_format": "engineering",
        "recipe_overrides": {str(recipe["id"]): "traditional"},
    }
    other = auth_client.post("/api/auth/register", json={
        "username": "another", "password": "correct horse battery",
        "code": "phase2-test-registration-code",
    })
    assert other.status_code == 201
    headers = {"Authorization": f"Bearer {other.json()['token']}"}
    assert auth_client.get("/api/preferences/formats", headers=headers).json() == {
        "default_format": "traditional", "recipe_overrides": {},
    }
    assert auth_client.put(path, json={"format": "engineering"}, headers=headers).status_code == 200
    assert auth_client.delete(path).status_code == 200
    assert auth_client.get("/api/preferences/formats").json() == {
        "default_format": "engineering", "recipe_overrides": {},
    }
    assert auth_client.get("/api/preferences/formats", headers=headers).json()["recipe_overrides"] == {
        str(recipe["id"]): "engineering"
    }
    assert auth_client.get(f"/api/recipes/{recipe['id']}").json() == recipe


def test_format_preferences_validate_auth_format_and_recipe(
    auth_client: TestClient,
) -> None:
    assert auth_client.put("/api/preferences/formats", json={
        "default_format": "unknown"
    }).status_code == 422
    assert auth_client.put("/api/preferences/formats/recipes/99999", json={
        "format": "engineering"
    }).status_code == 404



def test_format_preferences_require_authentication(client: TestClient) -> None:
    assert client.get("/api/preferences/formats").status_code == 401
    assert client.put("/api/preferences/formats", json={"default_format": "engineering"}).status_code == 401
