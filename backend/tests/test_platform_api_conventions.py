"""Rules from docs/platform/api-conventions.md that every platform route follows."""
import pytest
from fastapi.routing import APIRoute

from platform_app import catalog, evaluation_runs, food_resolution, imports
from tests.platform_fixtures import food, measurement, platform, recipe, stock, unread_lines

RECIPE = "/api/recipes/{recipe_id}"


def test_every_list_is_named(platform):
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
            "/api/meals", "/api/imports", RECIPE + "/cook-records", RECIPE + "/engineering-conversions", RECIPE + "/compare"} <= answered


@pytest.mark.parametrize("limit, truncated", [(1, True), (2, False)])
def test_a_capped_list_says_so(platform, monkeypatch, unread_lines, limit, truncated):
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
        food(alice, f"Xyzzy {n}", operation=f"food-{n}")
        for path, body in (
                ("/api/evaluation-runs", {"manifest_id": "p09", "baseline": "platform_cards"}),
                (f"/api/recipes/{soup['id']}/food-proposals",
                 {"base_revision": soup["revision_id"], "ingredient_id": line["id"], "rank": False}),
                ("/api/imports/url", {**url, "decision": "copy"})):
            saved = alice.post(path, json={"operation_id": f"{path[-9:]}-{n}", **body})
            assert saved.status_code == 201, saved.text

    assert alice.post("/api/stock/change", json={
        "operation_id": "recount", "food_id": "food:butter", "action": "recalibrate", "version": 1,
        "amount": "500", "unit": "g", "reason": "Counted again"}).status_code == 200

    replies = (("foods", alice.get("/api/catalog/search", params={"q": "xyzzy"}).json()),
               ("history", alice.get("/api/catalog/foods/food:butter").json()["knowledge"]),
               ("runs", alice.get("/api/evaluation-runs").json()),
               ("proposals", alice.get(f"/api/recipes/{soup['id']}/food-proposals").json()),
               ("matches", alice.post("/api/imports/url", json={"operation_id": "again", **url}).json()["detail"]))
    for name, reply in replies:
        assert (len(reply[name]), reply[f"{name}_truncated"]) == (limit, truncated), name


def test_a_list_summarises_records_the_get_route_returns_whole(platform, unread_lines):
    alice = platform.register("alice")
    soup = recipe(alice, document={"title": "Soup", "ingredients": [{"text": "1 onion"}],
                                   "outputs": [{"label": "Soup", "yield": {"amount": "400", "unit": "g"}}]})
    base = f"/api/recipes/{soup['id']}"
    pinned = {"operation_id": "one", "base_revision": soup["revision_id"], "purpose": "engineering"}
    shown = alice.post(base + "/prompt-exchanges/preview", json={"purpose": "engineering"}).json()
    line = soup["document"]["ingredients"][0]["id"]
    records = {
        "engineering-conversions": ("engineering_conversions", {
            "operation_id": "two", "base_revision": soup["revision_id"], "document": soup["document"]}),
        "prompt-exchanges": ("prompt_exchanges", {**pinned, "preview_digest": shown["preview_digest"]}),
        "food-proposals": ("proposals", {"operation_id": "three", "base_revision": soup["revision_id"],
                                         "ingredient_id": line, "rank": False}),
    }
    for path, (name, body) in records.items():
        saved = alice.post(f"{base}/{path}", json=body)
        assert saved.status_code == 201, saved.text
        [listed] = alice.get(f"{base}/{path}").json()[name]
        whole = alice.get(f"/api/{path}/{listed['id']}").json()
        assert listed.items() <= whole.items() and len(listed) <= 10 < len(whole), name

    fork = alice.post(base + "/variants", json={"operation_id": "fork", "base_revision": soup["revision_id"],
                                            "revision_id": soup["revision_id"]}).json()
    listed = {entry["id"]: entry for entry in alice.get("/api/recipes").json()["recipes"]}
    assert listed[fork["id"]] == {
        "id": fork["id"], "revision_id": fork["revision_id"], "number": 1, "title": "Soup (variant)", "archived": False,
        "outputs": fork["document"]["outputs"], "source_revision_id": soup["revision_id"], "family_id": soup["id"],
        "family_title": "Soup",
        "picture": {"kind": None, "version": 0, "updated_at": None, "photo": None, "drawing": None}, "tags": []}


# What a `PUT` may leave out, because it is not part of the record.
NOT_IN_THE_RECORD = {("/api/recipes/{recipe_id}", "reason")}  # A note about this edit, kept with the revision.


def bodies(app, method):
    """The schema of each JSON body the app takes for `method`, by path."""
    spec = app.openapi()
    found = {}
    for path, methods in spec["paths"].items():
        if method in methods and (body := methods[method].get("requestBody")):
            schema = body["content"].get("application/json", {}).get("schema", {})
            if "$ref" in schema:
                schema = spec["components"]["schemas"][schema["$ref"].rpartition("/")[2]]
            found[path] = schema
    return found


def test_a_replacement_requires_every_field(platform):
    replacements = bodies(platform.app, "put")
    assert "/api/meals/{meal_id}" in replacements and all("properties" in schema for schema in replacements.values())
    optional = {(path, field) for path, schema in replacements.items()
                for field in schema["properties"].keys() - set(schema.get("required", ()))}
    assert optional == NOT_IN_THE_RECORD


def test_a_preview_takes_no_retry_key(platform):
    previews = {path: schema for path, schema in bodies(platform.app, "post").items() if path.endswith("/preview")}
    assert len(previews) > 5
    assert [path for path, schema in previews.items() if "operation_id" in schema.get("properties", {})] == []
