"""Rules from docs/platform/api-conventions.md that every platform route follows."""
from fastapi.routing import APIRoute

from tests.platform_fixtures import food, measurement, platform, recipe, stock  # noqa: F401

# Still answer with a bare list. Take a route out when its reply names the list. Add none.
BARE = {
    "/api/recipes", "/api/meals", "/api/imports", "/api/image-sources",
    "/api/recipes/{recipe_id}/cooks", "/api/recipes/{recipe_id}/cook-reviews",
    "/api/recipes/{recipe_id}/conversions", "/api/recipes/{recipe_id}/prompt-exchanges",
}


def test_every_list_is_named(platform):  # noqa: F811
    alice = platform.register("alice")
    saved = recipe(alice)
    stock(alice)
    measurement(alice, food(alice))
    values = {"recipe_id": saved["id"], "food_id": "food:butter"}
    query = {"q": "butter", "recipe_id": saved["id"], "capability": "food.choice", "subject": "food:onion"}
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
    assert bare == BARE
    assert {"/api/stock", "/api/stock/history/{food_id}", "/api/groceries", "/api/catalog/search"} <= answered
