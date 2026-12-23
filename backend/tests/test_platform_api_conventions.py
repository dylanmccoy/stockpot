"""Rules from docs/platform/api-conventions.md that every platform route follows."""
import pytest
from fastapi.routing import APIRoute

from platform_app import catalog, evaluation_runs, food_resolution, imports
from tests.platform_fixtures import food, measurement, platform, recipe, stock  # noqa: F401

RECIPE = "/api/recipes/{recipe_id}"


def test_every_list_is_named(platform):  # noqa: F811
    alice = platform.register("alice")
    saved = recipe(alice)
    stock(alice)
    measurement(alice, food(alice))
    values = {"recipe_id": saved["id"], "food_id": "food:butter"}
    query = {"before": saved["revision_id"], "after": saved["revision_id"], "q": "butter", "recipe_id": saved["id"], "capability": "food.choice", "subject": "food:onion"}
    bare, answered = set(), set()
    for route in platform.app.routes:
        # A route about one record of another kind answers with that record.
        if not isinstance(route, APIRoute) or "GET" not in route.methods or not route.param_convertors.keys() <= values.keys():
            continue
        response = alice.get(route.path.format(**values), params=query)
        if response.status_code != 200:
            continue
        answered.add(route.path)
        if isinstance(response.json(), list):
            bare.add(route.path)
    assert not bare
    assert {"/api/stock", "/api/stock/history/{food_id}", "/api/groceries", "/api/catalog/search", "/api/recipes",
            "/api/meals", "/api/imports", RECIPE + "/cooks", RECIPE + "/conversions", RECIPE + "/compare"} <= answered


@pytest.mark.parametrize("limit, truncated", [(1, True), (2, False)])
def test_a_capped_list_says_so(platform, monkeypatch, limit, truncated):  # noqa: F811
    monkeypatch.setattr(catalog, "SEARCH_LIMIT", limit)
    monkeypatch.setattr(catalog, "HISTORY_LIMIT", limit)
    monkeypatch.setattr(evaluation_runs, "LIST_LIMIT", limit)
    monkeypatch.setattr(food_resolution, "LIST_LIMIT", limit)
    monkeypatch.setattr(imports, "MATCH_LIMIT", limit)
    monkeypatch.setattr("platform_app.import_routes.fetch_public", lambda url: (
        b"<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Steps</h2><p>Simmer</p>", "text/html", url))
    alice = platform.register("alice")
    soup = recipe(alice, document={"title": "Soup", "ingredients": [{"text": "1 onion"}, {"text": "1 leek"}]})
    url = {"url": "https://example.org/soup"}
    stock(alice)
    for n, line in zip(("one", "two"), soup["document"]["ingredients"]):
        food(alice, f"Zebra {n}", operation=f"food-{n}")
        for path, body in (
                ("/api/evaluation-runs", {"manifest_id": "p09", "baseline": "platform_cards"}),
                (f"/api/recipes/{soup['id']}/food-proposals",
                 {"revision_id": soup["revision_id"], "occurrence_id": line["id"], "rank": False}),
                ("/api/imports/url", {**url, "decision": "copy"})):
            saved = alice.post(path, json={"operation_id": f"{path[-9:]}-{n}", **body})
            assert saved.status_code == 201, saved.text

    assert alice.post("/api/stock/change", json={
        "operation_id": "recount", "food_id": "food:butter", "action": "recalibrate", "expected_version": 1,
        "amount": "500", "unit": "g", "reason": "Counted again"}).status_code == 200

    replies = (("foods", alice.get("/api/catalog/search", params={"q": "zebra"}).json()),
               ("history", alice.get("/api/catalog/foods/food:butter").json()["knowledge"]),
               ("runs", alice.get("/api/evaluation-runs").json()),
               ("proposals", alice.get(f"/api/recipes/{soup['id']}/food-proposals").json()),
               ("matches", alice.post("/api/imports/url", json={"operation_id": "again", **url}).json()["detail"]))
    for name, reply in replies:
        assert (len(reply[name]), reply[f"{name}_truncated"]) == (limit, truncated), name
