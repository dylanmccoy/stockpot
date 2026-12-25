"""U09A: the replies that the diagram's screens read fit the models that describe them."""
import pytest

from tests.platform_fixtures import dish_of, platform, recipe
from tests.test_platform_e02b2 import INGREDIENTS, ROWS, URL, WIDTHS, body, pancakes
from tests.test_platform_e04b import choice, custom_dinner, dinner, plan_url, use
from tests.test_platform_t01 import fits, model_of

PLAN = "/api/recipes/{recipe_id}/cooking-plan"
MEAL = "/api/meals/preview"


@pytest.fixture
def alice(platform):
    return platform.register()


@pytest.fixture
def described(platform, alice):
    """One request, checked against what its route says that it replies."""
    def ask(method, path, route=None, **sent):
        reply = alice.request(method, path, **sent)
        assert reply.status_code == 200, reply.text
        model_of(platform.app, method, route or path).validate_python(reply.json(), strict=True, extra="forbid")
        return reply.json()
    return ask


def test_diagram_replies_match_their_models(alice, described):
    made = recipe(alice, "pancakes", pancakes())
    made["lines"] = dict(zip(INGREDIENTS, [line["id"] for line in made["document"]["ingredients"]]))
    own = {"params": {"recipe_id": made["id"]}}
    assert described("GET", URL, **own)["source_revision"] is None
    kept = described("PUT", URL, json=body(made))
    assert kept == described("GET", URL, **own)
    assert (len(kept["rows"]), kept["widths"], kept["version"]) == (len(ROWS), WIDTHS, 1)
    assert kept["labels"]["wet"] == "Whisk wet"
    assert described("PUT", URL, json=body(made, "k2", 1, [], {}))["labels"] == {}

    # A linked recipe whose bay leaf waits for the cook, and then does not.
    red, meal, both = custom_dinner(alice, "3", "1", True)
    waiting = described("GET", plan_url(meal), PLAN)
    lines = [line for batch in waiting["batches"] for line in batch["inputs"]]
    assert {line["pending"] for line in lines} == {None, "custom_scale"}
    assert waiting["expansion"] == {"complete": False, "problem": None}
    leaf = next(line for line in lines if line["pending"])
    answers = [choice(path, red, selections={leaf["requirement_id"]: leaf["selection"]}) for path in both]
    dish = dish_of(meal, id="d")
    assert described("POST", MEAL, json={"dishes": [dish]})["plan"]["expansion"] == waiting["expansion"]
    answered = described("POST", MEAL, json={"dishes": [{**dish, "component_choices": answers}]})["plan"]
    assert answered["expansion"] == {"complete": True, "problem": None}
    assert all(line["amount"] for batch in answered["dishes"][0]["batches"] for line in batch["inputs"])


def test_a_plan_with_too_many_linked_recipes_fits_too(alice, described):
    leaf = recipe(alice, "leaf", {"title": "Leaf", "outputs": [{"label": "Leaf", "yield": {"amount": "1", "unit": "unit"}}]})
    middle = recipe(alice, "middle", {
        "title": "Middle", "outputs": [{"label": "Middle", "yield": {"amount": "1", "unit": "unit"}}],
        "components": [use(leaf, "1", "unit", identity=f"temp:{n}") for n in range(10)]})
    much = recipe(alice, "much", {
        "title": "Much", "components": [use(middle, "1", "unit", identity=f"temp:{n}") for n in range(100)]})
    assert described("GET", plan_url(much), PLAN)["expansion"] == {"complete": False, "problem": "too_many_paths"}


@pytest.mark.parametrize("changed", [
    lambda plan: plan["expansion"].pop("problem"),
    lambda plan: plan["expansion"].update(problem="lost"),
    lambda plan: plan["batches"][0]["inputs"][0].pop("set_by_recipe"),
    lambda plan: plan["batches"][0]["inputs"][0].update(display=3),
    lambda plan: plan["batches"][0]["inputs"][0].update(extra=True),
])
def test_a_changed_plan_does_not_fit(platform, alice, described, changed):
    *_, meal = dinner(alice)
    plan = described("GET", plan_url(meal), PLAN)
    changed(plan)
    assert not fits(model_of(platform.app, "GET", PLAN), plan)
