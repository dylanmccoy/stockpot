"""Cook review, stock effects, concurrency and revision feedback."""
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from platform_app.main import create_app


def setup(client):
    response = client.post("/api/register", json={"username": "alice", "password": "password123"},
                           headers={"X-Registration-Code": "fixture"})
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


def stock(client, auth, food, amount):
    r = client.post("/api/stock/change", headers=auth, json={"operation_id": "count-" + food,
        "food_id": "food:" + food, "action": "recalibrate", "expected_version": 0,
        "amount": amount, "unit": "g", "reason": "Count"})
    assert r.status_code == 200, r.text


def recipe(client, auth, requirements):
    lines = [{"text": food + " " + amount + " g", "interpretation": {"requirements": [
        {"choices": [{"food": food, "food_id": "food:" + food,
                      "amount": {"value": amount, "unit": "g"}}]}]}} for food, amount in requirements]
    r = client.post("/api/recipes", headers=auth, json={"operation_id": "recipe",
        "document": {"title": "Cook fixture", "ingredients": lines, "steps": [{"text": "Cook."}]}})
    assert r.status_code == 201, r.text
    return r.json()


def review(client, auth, r, key):
    plan = client.get("/api/recipes/" + r["id"] + "/cook-plan", headers=auth).json()
    response = client.post("/api/recipes/" + r["id"] + "/cook-reviews", headers=auth,
        json={"operation_id": key, "version": plan["version"], "revision_id": plan["revision_id"]})
    assert response.status_code == 201, response.text
    return response.json()


def finish(client, auth, reviewed, key, **kwargs):
    return client.post("/api/cooks", headers=auth,
        json={"operation_id": key, "review_id": reviewed["id"], **kwargs})


def test_cook_clamps_and_retries_and_proposes_without_editing(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "flour", "1000")
        r = recipe(client, auth, [("flour", "800")])
        first = review(client, auth, r, "review1")
        second = review(client, auth, r, "review2")
        edit = {"requirement_id": first["rows"][0]["requirement_id"], "proposed_text": "750 g flour"}
        response = finish(client, auth, first, "complete1", rating=4, feedback="Less flour", edits=[edit])
        assert response.status_code == 201, response.text
        assert response.json()["effects"][0]["actual"] == "800"
        assert finish(client, auth, first, "complete1", rating=4, feedback="Less flour", edits=[edit]).json() == response.json()
        assert finish(client, auth, first, "different").status_code == 409
        later = finish(client, auth, second, "complete2")
        assert later.status_code == 201, later.text
        assert later.json()["effects"][0]["actual"] == "200"
        assert client.get("/api/stock/history/food:flour", headers=auth).json()[0]["after_value"] == "0"
        proposal = client.get("/api/cooks/" + response.json()["id"] + "/proposal", headers=auth)
        assert proposal.status_code == 200
        assert proposal.json()["document"]["ingredients"][0]["text"] == "750 g flour"
        assert client.get("/api/recipes/" + r["id"], headers=auth).json()["revision_id"] == r["revision_id"]


def test_concurrent_completion_and_no_deduction(tmp_path):
    with TestClient(create_app(tmp_path / "cook.sqlite", "fixture")) as client:
        auth = setup(client)
        stock(client, auth, "butter", "100")
        stock(client, auth, "olive-oil", "100")
        r = recipe(client, auth, [("butter", "100"), ("olive-oil", "100")])
        first = review(client, auth, r, "review1")
        second = review(client, auth, r, "review2")
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda item: finish(client, auth, *item), [(first, "one"), (second, "two")]))
        assert all(result.status_code == 201 for result in results)
        for food in ("butter", "olive-oil"):
            rows = [e for result in results for e in result.json()["effects"] if e["food_id"] == "food:" + food]
            assert sorted(e["actual"] for e in rows) == ["0", "100"]
        third = review(client, auth, r, "review3")
        no_deduct = finish(client, auth, third, "none", deduct=False)
        assert no_deduct.status_code == 201
        assert all(e["reason"] == "Recorded without deduction" for e in no_deduct.json()["effects"])

