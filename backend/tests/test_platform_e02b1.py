"""Moved diagram connections save through the ordinary recipe route (E02B1)."""
import copy

import pytest
from fastapi.testclient import TestClient

from platform_app.main import create_app


def document():
    return {
        "title": "Carbonara",
        "ingredients": [{"id": "temp:spaghetti", "text": "200 g spaghetti"}],
        "steps": [{"id": "temp:boil", "text": "Boil. Reserve pasta water [A]."},
                  {"id": "temp:loosen", "text": "Loosen with [A]."},
                  {"id": "temp:finish", "text": "Finish over low heat."}],
        "engineering": {
            "complete": True,
            "totals": [{"ingredient_id": "temp:spaghetti", "quantity": "200", "unit": "g"}],
            "actions": [
                {"id": "boil", "step_id": "temp:boil", "label": "Boil spaghetti",
                 "inputs": [{"source": "ingredient", "source_id": "temp:spaghetti", "quantity": "200"}],
                 "outputs": [{"id": "water", "label": "Pasta water", "quantity": "150", "unit": "ml",
                              "reference": "A"}]},
                {"id": "loosen", "step_id": "temp:loosen", "label": "Loosen",
                 "inputs": [{"source": "output", "source_id": "water", "quantity": "150", "reference": "A"}],
                 "outputs": [{"id": "sauce", "label": "Sauce"}]},
                {"id": "finish", "step_id": "temp:finish", "label": "Finish pasta", "inputs": []},
            ],
        },
    }


@pytest.fixture
def saved(tmp_path):
    with TestClient(create_app(tmp_path / "test.sqlite", "fixture")) as client:
        token = client.post("/api/register", json={"username": "alice", "password": "password123"},
                            headers={"X-Registration-Code": "fixture"}).json()["token"]
        client.headers["Authorization"] = "Bearer " + token
        created = client.post("/api/recipes", json={"operation_id": "create", "document": document()})
        assert created.status_code == 201, created.text
        yield client, created.json()


def moved(doc):
    """The browser's move: the reserve leaves Loosen and loses its marker."""
    doc = copy.deepcopy(doc)
    actions = doc["engineering"]["actions"]
    link = actions[1]["inputs"].pop()
    del link["reference"]
    actions[2]["inputs"].append(link)
    return doc


def put(client, recipe, operation, doc):
    return client.put("/api/recipes/" + recipe["id"], json={
        "operation_id": operation, "base_revision": recipe["revision_id"], "document": doc})


def history(client, recipe):
    return client.get("/api/recipes/" + recipe["id"] + "/history").json()["revisions"]


def test_a_replayed_move_returns_the_first_revision_with_one_edge(saved):
    client, recipe = saved
    first = put(client, recipe, "move", moved(recipe["document"]))
    assert first.status_code == 200, first.text
    again = put(client, recipe, "move", moved(recipe["document"]))
    assert again.json() == first.json()
    actions = client.get("/api/recipes/" + recipe["id"]).json()["document"]["engineering"]["actions"]
    edges = [(a["id"], i) for a in actions for i in a["inputs"] if i["source_id"] == "water"]
    assert edges == [("finish", {"source": "output", "source_id": "water", "quantity": "150",
                                 "remainder": False, "scale_mode": "proportional"})]
    assert len(history(client, recipe)) == 2


def test_a_stale_move_is_a_conflict(saved):
    client, recipe = saved
    assert put(client, recipe, "title", {**recipe["document"], "title": "Tonight"}).status_code == 200
    stale = put(client, recipe, "move", moved(recipe["document"]))
    assert stale.status_code == 409
    assert stale.json()["detail"]["message"] == "Recipe changed"


def foreign(doc):
    doc["engineering"]["actions"][2]["inputs"].append({"source": "output", "source_id": "someone-elses"})


def cycle(doc):
    # On a complete graph the written order is checked before the cycle.
    doc["engineering"]["actions"][0]["inputs"].append({"source": "output", "source_id": "sauce"})


def excess(doc):
    doc["engineering"]["actions"][2]["inputs"].append(
        {"source": "output", "source_id": "water", "quantity": "10"})


@pytest.mark.parametrize("edit, detail", [
    (foreign, "Unknown input source"),
    (cycle, "Prose order violates an action dependency"),
    (excess, "Invalid allocation or excess quantity"),
])
def test_an_invalid_complete_graph_never_becomes_a_revision(saved, edit, detail):
    client, recipe = saved
    doc = copy.deepcopy(recipe["document"])
    edit(doc)
    result = put(client, recipe, "bad", doc)
    assert (result.status_code, result.json()) == (422, {"detail": detail})
    assert client.get("/api/recipes/" + recipe["id"]).json()["revision_id"] == recipe["revision_id"]
    assert len(history(client, recipe)) == 1
