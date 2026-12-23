"""One module opens a cooking plan, so every action on it refuses the same case the same way."""
import json

import pytest
from sqlalchemy import text

from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform as platform

FLOUR = {"food": "Wheat flour", "food_id": "food:flour", "amount": {"value": "800", "unit": "g"}}
DOCUMENT = {"title": "Bread", "steps": [{"text": "Bake"}], "ingredients": [
    {"text": "800 g flour", "interpretation": {"requirements": [{"choices": [FLOUR]}]}}]}


class Kitchen:
    """A recipe with its first revision, and every action that starts from its cooking plan."""

    def __init__(self, platform):
        self.platform = platform
        self.client = platform.register()
        self.recipe = fixtures.recipe(self.client, document=DOCUMENT)
        self.url = "/api/recipes/" + self.recipe["id"]
        self.sent = 0

    def send(self, method, path, body):
        self.sent += 1
        return self.client.request(method, self.url + path, json={"operation_id": f"key-{self.sent}", **body})

    def done(self, method, path, body):
        response = self.send(method, path, body)
        assert response.is_success, response.text
        return response.json()

    def body(self, **changes):
        plan = self.client.get(self.url + "/cooking-plan").json()
        return {"base_revision": plan["revision_id"], "version": plan["version"], "scale": "1", "checked": [],
                "component_choices": [], "selections": plan["selections"], **changes}

    def preview(self, **changes):
        return self.client.post(self.url + "/cooking-plan/preview", json=self.body(**changes))

    def save(self, **changes):
        return self.send("PUT", "/cooking-plan", self.body(**changes))

    def groceries(self, **changes):
        return self.send("POST", "/cooking-plan/groceries", {"version": self.body(**changes)["version"]})

    def review(self, **changes):
        rows = self.client.get(self.url + "/cooking-plan").json()["stock_check"]["rows"]
        body = self.body(**changes)
        return self.send("POST", "/cook-reviews", {
            "version": body["version"], "base_revision": body["base_revision"],
            "choices": {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in rows}})

    def edit(self):
        head = self.client.get(self.url).json()
        return self.done("PUT", "", {"document": {**head["document"], "title": "Rye bread"},
                                     "base_revision": head["revision_id"]})

    def archive(self):
        head = self.client.get(self.url).json()
        return self.done("POST", "/archive", {"base_revision": head["revision_id"]})


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


def refusal(response):
    assert response.status_code == 409, response.text
    return response.json()["detail"]


def refused_alike(kitchen, **changes):
    """What preview and save both answer."""
    before = kitchen.client.get(kitchen.url + "/cooking-plan").json()
    previewed, saved = refusal(kitchen.preview(**changes)), refusal(kitchen.save(**changes))
    assert previewed == saved
    assert kitchen.client.get(kitchen.url + "/cooking-plan").json() == before
    return saved


@pytest.mark.parametrize("planned", [False, True])
def test_archived_recipe_is_refused_by_name(kitchen, planned):
    if planned:
        assert kitchen.save().is_success
    kitchen.archive()

    assert refused_alike(kitchen)["code"] == "recipe_archived"
    # Archived comes first, since reloading a stale plan would not help.
    assert refused_alike(kitchen, version=7)["code"] == "recipe_archived"
    for action in (kitchen.groceries, kitchen.review):
        assert refusal(action(version=7))["code"] == "recipe_archived"
    # Reading and discarding the plan still work.
    plan = kitchen.client.get(kitchen.url + "/cooking-plan").json()
    if planned:
        kitchen.done("DELETE", "/cooking-plan", {"version": plan["version"]})


@pytest.mark.parametrize("planned", [False, True])
def test_another_plan_version_returns_the_current_one(kitchen, planned):
    version = kitchen.save().json()["version"] if planned else 0

    detail = refused_alike(kitchen, version=version + 1)

    assert detail["code"] == "cooking_plan_changed" and detail["version"] == version
    for action in (kitchen.groceries, kitchen.review):
        assert refusal(action(version=version + 1)) == detail


def test_without_a_plan_only_the_latest_revision_can_be_planned(kitchen):
    first = kitchen.recipe["revision_id"]
    head = kitchen.edit()["revision_id"]

    for revision in (first, "0" * 64):
        detail = refused_alike(kitchen, base_revision=revision)
        assert detail["code"] == "recipe_changed" and detail["current_revision"] == head
    assert refusal(kitchen.review(base_revision=first))["code"] == "recipe_changed"


def test_a_plan_on_an_earlier_revision_names_that_revision(kitchen):
    first = kitchen.recipe["revision_id"]
    version = kitchen.save().json()["version"]
    head = kitchen.edit()["revision_id"]

    for revision in (head, "0" * 64):
        detail = refused_alike(kitchen, base_revision=revision)
        # The plan is what differs. Naming only the newest revision would send the cook in a circle.
        assert detail["code"] == "cooking_plan_changed"
        assert (detail["version"], detail["revision_id"]) == (version, first)
        assert refusal(kitchen.review(base_revision=revision)) == detail
    assert kitchen.preview().is_success and kitchen.save().is_success


def test_a_plan_on_an_earlier_revision_still_shops_and_cooks(kitchen):
    first = kitchen.recipe["revision_id"]
    assert kitchen.save().is_success
    kitchen.edit()

    for action in (kitchen.groceries, kitchen.review):
        made = action()
        assert made.is_success, made.text
        assert made.json()["revision_id"] == first


def cook(kitchen, review):
    done = kitchen.client.post("/api/cook-records", json={"operation_id": "cook", "review_id": review["id"]})
    assert done.status_code == 201, done.text
    return done.json()["effects"][0]


def test_the_stored_shape_of_a_review_is_fixed(kitchen):
    """Reviews outlive a release, so each source keeps its key order: food, unit, state, basis."""
    fixtures.stock(kitchen.client, "food:flour", "500", operation="count")
    review = kitchen.review().json()
    with kitchen.platform.app.state.engine.begin() as connection:
        snapshot = json.loads(connection.execute(text("SELECT snapshot FROM cook_reviews")).scalar_one())
        row = snapshot["review"]["rows"][0]
        assert row["deduction_priority"] == 0
        assert row["deduction_resources"] == [{
            "key": ["food:flour", "g", "", ""], "factor": "1", "estimated": False,
            "conversion": {"basis": "consumption", "evidence": [], "path": [], "state": "",
                           "version": "food-evidence-1"}}]
        # A row without an order, a conversion or a certainty has always been accepted.
        del row["deduction_priority"], row["deduction_resources"][0]["estimated"]
        del row["deduction_resources"][0]["conversion"]
        connection.execute(text("UPDATE cook_reviews SET snapshot=:s"), {"s": json.dumps(snapshot)})

    effect = cook(kitchen, review)

    assert (effect["requested"], effect["actual"]) == ("800", "500")
    assert [(c["before"], c["after"]) for c in effect["changes"]] == [("500", "0")]
    assert effect["reason"] == "Current stock limited deduction"


@pytest.mark.parametrize("left, actual, jar_after, reason", [
    ("440", "800", "280", "Deducted"),
    ("20", "520", "0", "Current stock limited deduction"),
])
def test_a_line_draws_on_its_balances_in_turn(kitchen, left, actual, jar_after, reason):
    """800 g, or 1600 ml, from a bag weighed in g and then a jar measured in ml. The bag shrinks after the review."""
    head = kitchen.client.get(kitchen.url).json()
    document = head["document"]
    choice = document["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]
    choice["equivalents"] = [{"amount": {"value": "1600", "unit": "ml"}}]
    kitchen.done("PUT", "", {"document": document, "base_revision": head["revision_id"]})
    fixtures.stock(kitchen.client, "food:flour", "500", operation="bag")
    fixtures.stock(kitchen.client, "food:flour", "1000", unit="ml", operation="jar")
    review = kitchen.review().json()
    recount = kitchen.client.post("/api/stock/change", json={
        "operation_id": "recount", "food_id": "food:flour", "action": "recalibrate", "version": 1,
        "amount": left, "unit": "g", "reason": "Baked something else"})
    assert recount.status_code == 200, recount.text

    effect = cook(kitchen, review)

    assert effect["actual"] == actual and effect["reason"] == reason
    assert [(c["unit"], c["before"], c["after"], c["factor"]) for c in effect["changes"]] == [
        ("g", left, "0", "1"), ("ml", "1000", jar_after, "1/2")]
