"""Rules from docs/platform/api-conventions.md that every platform route follows."""
from fastapi.routing import APIRoute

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
