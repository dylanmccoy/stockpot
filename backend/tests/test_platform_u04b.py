"""U04B: what the recipe list reads of open imports, and that its replies are described."""
from pydantic import TypeAdapter

from platform_app.public_url import FetchError
from tests import platform_fixtures as fixtures
from tests.test_platform_b03b import CLEAR, card, opened
from tests.test_platform_b04 import DOUBTED, act, clock, kitchen, pages, paste, work
from tests.test_platform_h05 import send as send_photo

IMPORTS = "/api/imports"


def imports(client):
    response = client.get(IMPORTS)
    assert response.status_code == 200, response.text
    return response.json()["imports"]


def test_open_imports_have_titles_and_name_their_recipe(kitchen, pages):
    alice, bob = kitchen.register("alice"), kitchen.register("bob")
    saved = opened(alice, card(["1 cup rice"], ["Boil the rice."], title="Rice"), "rice", save=True)
    waiting = opened(alice, DOUBTED, "stew")
    edited = {**waiting["document"], "title": "Beef stew"}
    assert alice.put(f"{IMPORTS}/{waiting['id']}", json={
        "operation_id": "name", "draft_id": waiting["draft_id"], "document": edited}).status_code == 200
    url = "https://example.org/pie"
    pages.pages[url] = card(["2 apples"], ["Bake the apples."], title="Pie")
    link = paste(alice, url)
    work(kitchen)
    made = next(each for each in alice.get(IMPORTS + "/links").json()["links"] if each["link_id"] == link["link_id"])
    pages.pages[url] = card(["3 apples"], ["Bake the apples."], title="Pie")
    reply = alice.post(f"/api/recipes/{made['recipe_id']}/refresh", json={"operation_id": "refresh"})
    refreshed = reply.json()["import"]["id"]
    assert [(each["title"], each["state"], each["refresh_of"]) for each in imports(alice)] == [
        ("Pie", "review", made["recipe_id"]), ("Pie", "approved", None), ("Beef stew", "review", None), ("Rice", "approved", None)]
    assert [each["id"] for each in imports(alice)] == [refreshed, made["import_id"], waiting["id"], saved["id"]]
    assert all(each.keys() == {"id", "state", "source_id", "title", "refresh_of"} for each in imports(alice))
    assert imports(bob) == []


def test_the_list_of_imports_needs_a_sign_in(kitchen):
    assert kitchen.client().get(IMPORTS).status_code == 401


def described(app, method, path, status=200):
    route = next(route for route in app.routes if route.path == path and method in route.methods)
    return TypeAdapter(route.responses[status]["model"])


def test_the_replies_are_described(kitchen, pages):
    """Every kind of answer that Recipes reads fits what its route says."""
    alice = kitchen.register("alice")
    app = kitchen.app

    def fits(reply, method, path, status=200):
        assert reply.status_code == status, reply.text
        described(app, method, path, status).validate_python(reply.json(), strict=True, extra="forbid")
        return reply.json()

    def listed():
        return fits(alice.get(IMPORTS + "/links"), "GET", IMPORTS + "/links")["links"]

    def acted(link, action, **fields):
        path, status = IMPORTS + "/links/{link_id}/" + action, 202 if action in ("answer", "retry") else 200
        return fits(act(alice, link, action, **fields), "POST", path, status)

    # Recipes: with a drawing made up, a picked one and a photo, linked, archived and lacking foods.
    child, parent = fixtures.linked_recipes(alice)
    plain = fixtures.recipe(alice, "plain", {"title": "Nothing in it", "ingredients": []})
    send_photo(alice, parent)
    fits(alice.get("/api/recipes?include_archived=true"), "GET", "/api/recipes")
    shown = fits(alice.get("/api/recipe-summaries"), "GET", "/api/recipe-summaries")["recipes"]
    assert {each["id"] for each in shown} == {child["id"], parent["id"], plain["id"]}
    assert any(each["missing"] or each["unsure"] for each in shown) and any(each["picture"]["photo"] for each in shown)

    # Links at each stage.
    blocked, doubted, clear = (f"https://example.org/{name}" for name in ("blocked", "doubted", "clear"))
    pages.pages |= {blocked: FetchError("The page is blocked."), doubted: DOUBTED, clear: CLEAR}
    for url in (blocked, doubted, clear):
        reply = alice.post(IMPORTS + "/links", json={"operation_id": url, "url": url})
        assert fits(reply, "POST", IMPORTS + "/links", 202)["stage"] == "waiting"
    work(kitchen)
    again = paste(alice, clear, "again")
    stages = {each["stage"]: each for each in listed()}
    assert stages.keys() == {"failed", "ready_to_check", "saved", "question"}
    acted(stages["failed"], "retry")
    acted(again, "answer", decision="copy")
    acted(stages["ready_to_check"], "dismiss")
    undone = alice.post(f"{IMPORTS}/{stages['saved']['import_id']}/undo", json={"operation_id": "undo"})
    fits(undone, "POST", IMPORTS + "/{import_id}/undo")
    for link in listed():
        acted(link, "cancel")

    # A pasted text that saves itself, and one that waits.
    for name, body in (("saves", card(["3 eggs"], ["Boil the eggs."], title="Eggs")), ("waits", DOUBTED)):
        fits(alice.post(IMPORTS, content=body, headers={"Content-Type": "text/html", "X-Operation-Key": name,
                                                        "X-Save-When-Clear": "true"}), "POST", IMPORTS, 201)
    fits(alice.get(IMPORTS), "GET", IMPORTS)
