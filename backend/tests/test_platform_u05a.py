"""U05A: what the recipe page reads. The words that nobody could read, and models for its replies."""
import pytest

from tests.platform_fixtures import dish_of, platform, recipe
from tests.test_platform_b09 import summary, written
from tests.test_platform_b10a import cooked, said
from tests.test_platform_e04b import dinner, use
from tests.test_platform_e04c import count, prepared_food, presence, sauce_of
from tests.test_platform_e05a import archive
from tests.test_platform_e05b import BUTTER, butter, cook
from tests.test_platform_t01 import model_of

BROTH = "1 lb chicken breast, plus 2 cups chicken broth"


def remarks(shown):
    return {each["text"]: each["remarks"] for each in shown["unsure"]}


def test_a_remark_is_named_in_the_summary(platform):
    alice = platform.register()
    made = written(alice, "Chicken", BROTH, "a handful of something", "2 eggs")
    assert remarks(summary(alice, made)) == {BROTH: ["plus 2 cups chicken broth"], "a handful of something": []}
    # In a list of all recipes as well, and at another scale.
    [listed] = alice.get("/api/recipe-summaries").json()["recipes"]
    assert remarks(listed) == remarks(summary(alice, made)) == remarks(summary(alice, made, "3/2"))


def test_a_doubt_about_stock_has_no_remark(platform):
    alice = platform.register()
    made = cook(alice, "Toast", butter("100"))
    presence(alice, BUTTER, "available")
    assert summary(alice, made)["unsure"] == []
    dashi = written(alice, "Soup", "1 cup dashi")
    assert remarks(summary(alice, dashi)) == {"1 cup dashi": []}


def test_a_remark_in_a_linked_recipe_is_named(platform):
    alice = platform.register()
    child = recipe(alice, "Red sauce", {"title": "Red sauce", "ingredients": [{"id": "temp:line", "text": BROTH}],
                                        "outputs": [{"id": "temp:out", "label": "Sauce", "yield": {"amount": "200", "unit": "g"}}]})
    made = recipe(alice, "Pasta", {"title": "Pasta", "components": [use(child, "100")]})
    [entry] = summary(alice, made)["unsure"]
    assert entry["remarks"] == ["plus 2 cups chicken broth"] and entry["lines"][0]["path"] == [made["document"]["components"][0]["id"]]


def test_only_the_household_reads_a_remark(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    made = written(alice, "Chicken", BROTH)
    url = f"/api/recipe-summaries/{made['id']}"
    assert alice.get(url).status_code == 200
    refused = bob.get(url)
    assert refused.status_code == 404 and "broth" not in refused.text
    assert platform.client().get(url).status_code == 401


@pytest.mark.parametrize("scale", ["0", "1001", "x"])
def test_an_invalid_scale_is_still_refused(platform, scale):
    alice = platform.register()
    made = written(alice, "Chicken", BROTH)
    before = summary(alice, made)
    for path in ("recipe-summaries", "recipes"):
        assert alice.get(f"/api/{path}/{made['id']}", params={"scale": scale}).status_code == 422
    assert summary(alice, made) == before


VIEW = "/api/preferences/recipe-view"
ADD, UNDO = "/api/shopping-list/recipes", "/api/shopping-list/recipes/undo"
VARIED = ("1 1/2 cups (180 g) flour", "1 (14 oz) can beans", "2-3 eggs", "salt, to taste", "1 cup plus 2 tbsp milk", "2 glugs oil", BROTH)


def test_replies_of_the_page_fit_their_models(platform):
    alice = platform.register()
    food = prepared_food(alice, "Red sauce")
    stocked = recipe(alice, "Sauce in stock", sauce_of(food))
    presence(alice, food, "available")
    count(alice, BUTTER, "150")
    plain = written(alice, "Soup", *VARIED, steps=[{"text": "Beat 2 eggs for 25-30 minutes. Add 2 glugs oil."}], servings=4)
    linked = recipe(alice, "Pasta", {"title": "Pasta", "components": [use(stocked, "100")]})
    gone = cook(alice, "Pie", butter("100"))
    archive(alice, gone)
    cooked(alice, plain, dishes=[said(rating=3, note="More salt")])
    replies = []

    def fits(method, path, shape, **sent):
        reply = alice.request(method, path, **sent)
        assert reply.status_code == 200, reply.text
        model_of(platform.app, method, shape).validate_python(reply.json(), strict=True, extra="forbid")
        replies.append(reply.json())
        return reply.json()

    for made in (*dinner(alice), plain, linked, gone):
        own = f"/{made['id']}"
        for scale in ("1", "3/4"):
            fits("GET", "/api/recipes" + own, "/api/recipes/{recipe_id}", params={"scale": scale})
            fits("GET", "/api/recipe-summaries" + own, "/api/recipe-summaries/{recipe_id}", params={"scale": scale})
            fits("POST", "/api/meals/preview", "/api/meals/preview", json={"dishes": [dish_of(made, id="d", factor=scale)]})
        fits("GET", f"/api/recipes{own}/cooking-plan", "/api/recipes/{recipe_id}/cooking-plan")
        fits("GET", f"/api/recipes{own}/dependencies", "/api/recipes/{recipe_id}/dependencies")
        fits("GET", VIEW, VIEW, params={"recipe_id": made["id"]})
    fits("GET", VIEW, VIEW)
    fits("PATCH", VIEW, VIEW, json={"operation_id": "view", "version": 0, "recipe_id": plain["id"], "recipe_format": "engineering"})
    assert replies[-6]["plan"] is None  # An archived recipe has no preview.
    assert {reply["last_note"] for reply in replies if "last_note" in reply} == {None, "More salt"}
    for key, scale in (("one", "1"), ("two", "1"), ("three", "2")):
        fits("POST", ADD, ADD, json={"operation_id": key, "recipes": [{"recipe_id": plain["id"], "scale": scale}]})
    assert {item["result"] for reply in replies[-3:] for item in reply["items"]} == {"added", "kept", "changed"}
    fits("POST", UNDO, UNDO, json={"operation_id": "undo", "add_operation_id": "three"})


def test_adding_says_how_each_item_stands(platform):
    """What the message after adding is made of."""
    alice = platform.register()
    made = written(alice, "Chicken", BROTH, "a handful of something", "50 g butter (optional)")
    reply = alice.post(ADD, json={"operation_id": "add", "recipes": [{"recipe_id": made["id"], "scale": "1"}]}).json()
    assert [(each["name"], each["status"], each["optional"]) for each in reply["items"]] == [
        ("Chicken breast", "missing", False), ("Butter", "missing", True), ("a handful of something", "unsure", False)]
