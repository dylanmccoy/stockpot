"""Every retryable write route follows one contract, checked from the app's own route list.

A route that takes `operation_id` needs a sample below. From it the test requires that a
retry returns the first response and writes nothing, that reusing the key with any other
input is refused, that a key reserved for the server is refused,
that the stored reply lists each recipe it names, and that signed-out and other-household callers change nothing.
While another connection writes, it answers that it is busy and saves nothing, and sent again it commits once. Any other
write route is listed in `UNKEYED` with the reason it needs no key.

A field that says what the edit started from needs a code in `STALE`. The test then requires
that an out-of-date value is refused with that code and what the server has now.
"""
from contextlib import closing, contextmanager
from copy import deepcopy
import io
import json
from pathlib import Path
import shutil
import sqlite3
import time

from fastapi.testclient import TestClient
from PIL import Image
import pytest
from sqlalchemy import event, text

from platform_app import evaluation_queue
from platform_app.database import write_transaction
from platform_app.main import create_app
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures
from tests.fake_queue import FakeQueue
from tests.test_platform_p07 import URL, Remote, page
from tests.platform_fixtures import purge_preview, unkeyed

BUSY = {"detail": {"code": "busy", "message": "The database is busy. This attempt saved nothing, "
                                              "and trying again is safe."}}
UNKEYED = {
    "POST /api/register": "creates the account that would own the key",
    "POST /api/login": "each sign-in is a new session",
    "POST /api/logout": "revoking a session twice is the same",
    "POST /api/ingredients/interpret": "read only",
    "POST /api/measurements/temperature": "read only",
    "POST /api/measurements/sum": "read only",
    "POST /api/recipes/{recipe_id}/measurements": "read only",
    "POST /api/recipes/{recipe_id}/cooking-plan/preview": "read only",
    "POST /api/components/review": "read only",
    "POST /api/meals/review": "read only",
    "POST /api/meals/preview": "read only",
    "POST /api/recipes/{recipe_id}/promote-group/preview": "read only",
    "POST /api/interchange/preview": "read only",
    "POST /api/evaluation-runs/compare": "read only",
    "POST /api/imports/{import_id}/regenerate/preview": "read only",
    "POST /api/imports/{import_id}/reasons": "read only",
    "POST /api/imports/{import_id}/chat-answer/preview": "read only",
    "POST /api/chat-answers/preview": "read only",
    "POST /api/recipes/{recipe_id}/prompt-exchanges/preview": "read only",
    "POST /api/engineering-conversions/{engineering_conversion_id}/transfer/preview": "read only",
    "POST /api/engineering-conversions/{engineering_conversion_id}/availability": "read only, one question to the local queue",
    "POST /api/image-sources/{source_id}/reasons": "read only",
    "POST /api/image-sources/{source_id}/availability": "read only, one question to the local queue",
    "POST /api/stock/settings/preview": "read only",
    "POST /api/foods/merges/preview": "read only",
    "POST /api/foods/merges/{merge_id}/undo/preview": "read only",
    "POST /api/cook-records/meals/{record_id}/undo/preview": "read only",
    "POST /api/foods/merges/{merge_id}/split/preview": "read only",
    "POST /api/recipes/{recipe_id}/purge/preview": "read only",
    "POST /api/evaluation-bundles/preview": "read only",
    "POST /api/training-exports/preview": "read only",
    "POST /api/challenges/export/preview": "read only",
    "POST /api/challenges/export": "read only, the reply is a file",
    "POST /api/evaluation-bundles/export": "read only, the reply is a file",
    "POST /api/evaluation-bundles/import/preview": "read only",
    "POST /api/prompt-exchanges/{exchange_id}/validate": "replaces the pending answer with the one sent",
    "POST /api/imports/{import_id}/check/cancel": "names the stage, which stops once",
    "DELETE /api/cook-reviews/{review_id}": "names the review, which is cancelled once",
    "DELETE /api/cook-sessions/{cook_session_id}/cook-reviews/{review_id}": "names the review, which is cancelled once",
    "POST /api/imports": "the key is the X-Operation-Key header, covered by P02",
    "POST /api/image-sources": "the key is the X-Operation-Key header, covered by E03B1",
    "PUT /api/recipes/{recipe_id}/picture/photo": "the key is the X-Operation-Key header, covered by H05",
    "POST /api/evaluation-bundles/import": "the key is the X-Operation-Key header, covered by P23B1b",
}
# An offline evaluation reserves its run, which a busy finish leaves to its deadline. A cooking plan is saved
# whole, and then its reply gets a summary, which a busy finish leaves out.
COMMITS_TWICE = ("POST /api/evaluation-runs", "PUT /api/recipes/{recipe_id}/cooking-plan")
# Their replies name a recipe by id only, and still replay after it is removed.
ID_ONLY = ("/api/imports", "/api/meals", "/api/meals/{meal_id}")
SAMPLES = {}
# Other bodies of a route that takes more than one kind, as {(route, kind): sample}.
MORE_SAMPLES = {}
# Fields that say what an edit started from.
STARTING_POINTS = {"base_revision", "default_version", "draft_id", "into_version", "job_id", "preview_digest",
                   "response_digest", "revision_id", "target_revision", "version"}
# The code each one is refused with, as {route: {field: code}}.
STALE = {
    "PUT /api/recipes/{recipe_id}": {"base_revision": "recipe_changed"},
    "POST /api/recipes/{recipe_id}/archive": {"base_revision": "recipe_changed"},
    "POST /api/recipes/{recipe_id}/unarchive": {"base_revision": "recipe_changed"},
    "POST /api/recipes/{recipe_id}/variants": {"base_revision": "recipe_changed"},
    "POST /api/recipes/{recipe_id}/restore": {"base_revision": "recipe_changed"},
    "POST /api/recipes/{recipe_id}/purge": {"base_revision": "recipe_changed", "preview_digest": "preview_changed"},
    "PUT /api/recipes/{recipe_id}/interchange": {"base_revision": "recipe_changed"},
    "POST /api/recipes/{recipe_id}/promote-group": {
        "base_revision": "recipe_changed", "preview_digest": "preview_changed"},
    "PUT /api/imports/{import_id}": {"draft_id": "import_changed"},
    "POST /api/imports/{import_id}/approve": {"draft_id": "import_changed"},
    "POST /api/imports/{import_id}/reject": {"draft_id": "import_changed"},
    "POST /api/imports/{import_id}/candidate": {"draft_id": "import_changed"},
    "POST /api/imports/{import_id}/merge": {"draft_id": "import_changed", "base_revision": "recipe_changed"},
    **{f"POST /api/imports/links/{{link_id}}/{action}": {"job_id": "import_link_changed"}
       for action in ("answer", "retry", "cancel", "dismiss")},
    "POST /api/imports/{import_id}/check": {"job_id": "import_task_changed"},
    "POST /api/imports/{import_id}/regenerate": {
        "draft_id": "import_changed", "preview_digest": "preview_changed"},
    "PATCH /api/image-sources/{source_id}/transcript": {"version": "transcript_changed"},
    "POST /api/image-sources/{source_id}/approve": {"version": "transcript_changed"},
    "DELETE /api/image-sources/{source_id}": {"version": "transcript_changed"},
    "POST /api/image-sources/{source_id}/recognize": {"version": "transcript_changed"},
    "POST /api/image-sources/{source_id}/recognize/accept": {"version": "transcript_changed"},
    "PUT /api/recipes/{recipe_id}/picture/drawing": {"version": "picture_changed"},
    "DELETE /api/recipes/{recipe_id}/picture": {"version": "picture_changed"},
    "PATCH /api/tags/{tag_id}": {"version": "tag_changed"},
    "POST /api/tags/{tag_id}/join": {"version": "tag_changed", "into_version": "tag_changed"},
    "DELETE /api/tags/{tag_id}": {"version": "tag_changed"},
    "PUT /api/meals/{meal_id}": {"version": "meal_changed"},
    "DELETE /api/meals/{meal_id}": {"version": "meal_changed"},
    "PATCH /api/planned-meals/{planned_meal_id}": {"version": "planned_meal_changed"},
    "PUT /api/planned-meals/{planned_meal_id}/cook": {"version": "planned_meal_changed"},
    "DELETE /api/planned-meals/{planned_meal_id}": {"version": "planned_meal_changed"},
    "POST /api/meals/groceries": {"version": "meal_changed", "preview_digest": "preview_changed"},
    "POST /api/cook-sessions": {"version": "meal_changed", "preview_digest": "preview_changed"},
    "PATCH /api/cook-sessions/{cook_session_id}": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/abandon": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/pause": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/move": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/resume": {"version": "cook_session_changed"},
    "PUT /api/cook-sessions/{cook_session_id}/schedule": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/start": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/complete": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/delay": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/undo": {"version": "cook_session_changed"},
    "POST /api/cook-sessions/{cook_session_id}/cook-reviews": {"version": "cook_session_changed"},
    "PUT /api/recipes/{recipe_id}/cooking-plan": {"version": "cooking_plan_changed", "base_revision": "recipe_changed"},
    "DELETE /api/recipes/{recipe_id}/cooking-plan": {"version": "cooking_plan_changed"},
    "POST /api/recipes/{recipe_id}/cooking-plan/groceries": {"version": "cooking_plan_changed"},
    "POST /api/recipes/{recipe_id}/cook-reviews": {
        "version": "cooking_plan_changed", "base_revision": "cooking_plan_changed"},
    "PUT /api/groceries/{identity}": {"version": "grocery_list_changed"},
    "DELETE /api/groceries/{identity}": {"version": "grocery_list_changed"},
    "POST /api/groceries/{identity}/receive": {"version": "grocery_list_changed"},
    "POST /api/groceries/purchase-defaults": {"version": "package_size_changed"},
    "PATCH /api/shopping-list/items/{item_id}": {"version": "shopping_item_changed"},
    "POST /api/shopping-list/items/{item_id}/tick": {"version": "shopping_item_changed"},
    "POST /api/shopping-list/items/{item_id}/untick": {"version": "shopping_item_changed"},
    "DELETE /api/shopping-list/items/{item_id}": {"version": "shopping_item_changed"},
    "POST /api/recipes/{recipe_id}/engineering-conversions": {"base_revision": "recipe_changed"},
    "PATCH /api/engineering-conversions/{engineering_conversion_id}": {"version": "engineering_conversion_changed"},
    "POST /api/engineering-conversions/{engineering_conversion_id}/approve": {"version": "engineering_conversion_changed"},
    "POST /api/engineering-conversions/{engineering_conversion_id}/reject": {"version": "engineering_conversion_changed"},
    "POST /api/engineering-conversions/{engineering_conversion_id}/cancel": {"version": "engineering_conversion_changed"},
    "POST /api/engineering-conversions/{engineering_conversion_id}/generate": {"version": "engineering_conversion_changed"},
    "POST /api/engineering-conversions/{engineering_conversion_id}/transfer": {
        "version": "engineering_conversion_changed", "preview_digest": "preview_changed"},
    "POST /api/stock/change": {"version": "stock_changed"},
    "POST /api/training-consents/allow": {"version": "training_consent_changed"},
    "POST /api/training-consents/revoke": {"version": "training_consent_changed"},
    "POST /api/training-exports/download": {"preview_digest": "preview_changed"},
    "POST /api/challenges/{challenge_id}/verify": {"version": "challenge_changed"},
    "POST /api/challenges/{challenge_id}/reject": {"version": "challenge_changed"},
    "POST /api/challenges/{challenge_id}/assign-family": {"version": "challenge_changed"},
    "POST /api/stock/recalibrate-package": {"version": "stock_changed"},
    "POST /api/stock/settings": {"preview_digest": "preview_changed"},
    "POST /api/foods/merges": {"preview_digest": "preview_changed"},
    "POST /api/foods/merges/{merge_id}/undo": {"preview_digest": "preview_changed"},
    "POST /api/foods/merges/{merge_id}/split": {"preview_digest": "preview_changed"},
    "POST /api/recipes/{recipe_id}/line-food": {"base_revision": "recipe_changed"},
    "POST /api/food-proposals/{proposal_id}/rank": {"job_id": "proposal_changed"},
    "POST /api/food-proposals/{proposal_id}/approve": {"base_revision": "recipe_changed"},
    "POST /api/food-proposals/{proposal_id}/retry-term": {"job_id": "proposal_changed"},
    "POST /api/food-proposals/{proposal_id}/approve-terms": {"base_revision": "recipe_changed"},
    "PATCH /api/preferences/recipe-view": {"version": "view_preferences_changed"},
    "PUT /api/preferences/kitchen-view": {"version": "kitchen_settings_changed"},
    "PUT /api/preferences/interface": {"version": "interface_preferences_changed"},
    "PUT /api/preferences/household": {"version": "household_settings_changed"},
    "PUT /api/preferences/diagram-layout": {"version": "layout_changed", "base_revision": "recipe_changed"},
}
# Fields with one of those names that the stale edit test does not send, and why.
NOT_STALE = {
    ("POST /api/recipes", "base_revision"): "a new recipe has no earlier revision",
    ("POST /api/recipes/{recipe_id}/variants", "revision_id"): "names the revision to copy",
    ("POST /api/recipes/{recipe_id}/restore", "revision_id"): "names the revision to restore",
    ("POST /api/learning/replay", "version"): "names the rule to replay",
    ("POST /api/engineering-conversions/{engineering_conversion_id}/generate/cancel", "job_id"): "names the job to stop",
    ("POST /api/image-sources/{source_id}/recognize/cancel", "job_id"): "names the job to stop",
    ("POST /api/image-sources/{source_id}/recognize/accept", "job_id"): "404 unless it was a request, covered by E03B2",
    ("POST /api/recipes/{recipe_id}/engineering-conversions", "response_digest"): "sent with an exchange, covered by E03A2",
    ("POST /api/recipes/{recipe_id}/prompt-exchanges", "base_revision"): "sent with a preview, covered by E03A2",
    ("POST /api/recipes/{recipe_id}/prompt-exchanges", "preview_digest"): "sent with a preview, covered by E03A2",
    ("POST /api/recipes/{recipe_id}/food-proposals", "base_revision"): "404 unless it was a revision, covered by P22A2",
    ("POST /api/engineering-conversions/{engineering_conversion_id}/transfer", "target_revision"): "404 unless it was a revision, "
                                                                          "covered by E03A2",
    ("POST /api/stock/recalibrate-package", "default_version"): "optional, covered by P29",
    ("POST /api/cook-sessions/{cook_session_id}/complete", "version"): "its cook review decides, covered by B10A",
    **{(f"POST /api/cook-sessions/{{cook_session_id}}/timers{path}", "version"): "the timer's own state decides, covered by B07"
       for path in ("", *(f"/{{timer_id}}/{action}" for action in ("pause", "resume", "cancel", "acknowledge")))},
}
OFFER = "0f" * 16  # The update that waits.
# Imports queue a check only with a provider. The worker calls it, so nothing listens here.
PROVIDER = Provider("http://127.0.0.1:9", images=True)


def sample(route, kind=None):
    """Register `kitchen -> (path values, body, other values)` for one route, or for another kind of its body.

    The test invents another value for each plain field. Give one in the third item where
    it cannot.
    """
    def register(build):
        found, name = (MORE_SAMPLES, (route, kind)) if kind else (SAMPLES, route)
        assert name not in found, name
        found[name] = build
        return build
    return register


# First, because a cook of another sample would have to be named.
@sample("POST /api/updates")
def _(k):
    return {}, {"offer": OFFER, "cooks_digest": None}, {}


class Kitchen:
    """One signed-in household and the records that samples start from."""

    def __init__(self, client, remote):
        self.client, self.remote, self.keys = client, remote, 0

    def send(self, method, url, body, keyed=True):
        self.keys += 1
        key = {"operation_id": f"setup-{self.keys}"} if keyed else {}
        response = self.client.request(method, url, json={**key, **body})
        assert response.is_success, (method, url, response.text)
        return response.json()

    def track(self, food, mode):
        body = {"scope": "food", "target": food, "mode": mode}
        seen = self.send("POST", "/api/stock/settings/preview", body, keyed=False)
        return self.send("POST", "/api/stock/settings", {**body, "preview_digest": seen["preview_digest"]})

    def recipe(self, title="Soup"):
        choice = {"food": "Wheat flour", "food_id": "food:flour", "amount": {"value": "800", "unit": "g"}}
        document = {"title": title, "steps": [{"text": "Simmer"}], "ingredients": [
            {"text": "800 g flour", "interpretation": {"requirements": [{"choices": [choice]}]}}]}
        return self.send("POST", "/api/recipes", {"document": document})

    def tagged(self, *names):
        """A recipe with these tags, and each of them by its name."""
        recipe = self.recipe()
        for name in names:
            self.send("POST", f"/api/recipes/{recipe['id']}/tags", {"name": name})
        return recipe, {tag["name"]: tag for tag in self.client.get("/api/tags").json()["tags"]}

    def planned(self):
        return self.send("POST", "/api/planned-meals", {
            "planned_on": "2026-12-24", "slot": "dinner", "kind": "cook", "recipe_id": self.recipe()["id"]})

    def edited(self):
        first = self.recipe()
        document = {**first["document"], "title": "Stew"}
        head = self.send("PUT", f"/api/recipes/{first['id']}",
                         {"document": document, "base_revision": first["revision_id"]})
        return first, head

    def plan(self):
        recipe = self.recipe()
        url = f"/api/recipes/{recipe['id']}/cooking-plan"
        view = self.client.get(url).json()
        return recipe, self.send("PUT", url, {"base_revision": view["revision_id"], "version": 0, "scale": "1",
                                              "checked": [], "component_choices": [], "selections": view["selections"]})

    def reviewable(self):
        recipe, plan = self.plan()
        view = self.client.get(f"/api/recipes/{recipe['id']}/cooking-plan").json()
        rows = {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in view["stock_check"]["rows"]}
        return recipe, {"version": plan["version"], "base_revision": plan["revision_id"], "choices": rows}

    def draft(self):
        fixtures.stock(self.client, "food:flour", "1", operation="stock-flour")
        self.send("POST", "/api/groceries/purchase-defaults",
                  {"food_id": "food:flour", "unit": "g", "size": "500", "version": 0})
        recipe, plan = self.plan()
        draft = self.send("POST", f"/api/recipes/{recipe['id']}/cooking-plan/groceries", {"version": plan["version"]})
        line = {"id": draft["lines"][0]["id"], "package_size": "500", "packages": 2, "selected": True,
            "unit": None, "purchase_amount": None}
        return self.send("PUT", f"/api/groceries/{draft['id']}", {"version": draft["version"], "lines": [line]})

    def shopping(self):
        return self.send("POST", "/api/shopping-list/items", {"items": [{"name": "Flour", "food_id": "food:flour"}]})["items"][0]

    def review(self):
        recipe, body = self.reviewable()
        return self.send("POST", f"/api/recipes/{recipe['id']}/cook-reviews", body)

    def capture(self):
        return self.send("POST", "/api/imports/url", {"url": URL})

    def read_links(self):
        """Read the pages of pasted links. The app does it by itself only outside these tests."""
        while self.client.app.state.import_links.run_one():
            pass

    def sourced(self):
        draft = self.capture()
        saved = self.send("POST", f"/api/imports/{draft['id']}/approve", {"draft_id": draft["draft_id"]})
        return self.client.get(f"/api/recipes/{saved['recipe_id']}").json()

    def conversion(self, *actions):
        recipe = self.recipe()
        return self.send("POST", f"/api/recipes/{recipe['id']}/engineering-conversions",
                         {"base_revision": recipe["revision_id"], "document": graph(recipe, *actions)})

    def upload(self, method, url, **headers):
        self.keys += 1
        picture = io.BytesIO()
        Image.new("RGB", (2, 2), "white").save(picture, "PNG")
        response = self.client.request(method, url, content=picture.getvalue(), headers={
            "Content-Type": "image/png", "X-Operation-Key": f"setup-{self.keys}", **headers})
        assert response.is_success, response.text
        return response.json()

    def image(self):
        return self.upload("POST", "/api/image-sources")

    def photo(self, recipe):
        return self.upload("PUT", f"/api/recipes/{recipe['id']}/picture/photo", **{"X-Picture-Version": "0"})

    def drawing(self):
        recipe = self.recipe()
        return recipe, self.send("PUT", f"/api/recipes/{recipe['id']}/picture/drawing", {
            "version": 0, "dish_type": "soup", "color": "orange", "ingredients": ["squash"]})

    def exchange(self, answered=False):
        recipe = self.recipe()
        started = self.send("POST", f"/api/recipes/{recipe['id']}/prompt-exchanges", {})
        if answered:
            exported = json.loads(self.client.get(f"/api/recipes/{recipe['id']}/export?format=json").json()["content"])
            self.send("POST", f"/api/prompt-exchanges/{started['id']}/validate",
                      {"format": "json", "response": json.dumps({**exported, "title": "Stew"})}, keyed=False)
        return started

    def replayed(self):
        return self.send("POST", "/api/learning/replay", {"capability": "food.choice", "version": 1})


def graph(recipe, *actions):
    """The recipe with one action for each label, each using the first ingredient in the first step."""
    document = recipe["document"]
    used = {"source": "ingredient", "source_id": document["ingredients"][0]["id"]}
    return {**document, "engineering": {"complete": bool(actions), "totals": [], "actions": [
        {"id": label, "step_id": document["steps"][0]["id"], "label": label, "inputs": [used]} for label in actions]}}


def passage(document):
    return [{"ingredient_id": document["ingredients"][0]["id"], "line_id": document["steps"][0]["id"], "text": "Simmer"}]


def titled(document, title="Changed"):
    return {**deepcopy(document), "title": title}


# Recipes and their history


@sample("POST /api/recipes")
def _(k):
    return {}, {"document": {"title": "Soup"}}, {"document": {"title": "Stew"}}


@sample("PUT /api/recipes/{recipe_id}")
def _(k):
    recipe = k.recipe()
    return ({"recipe_id": recipe["id"]},
            {"document": titled(recipe["document"]), "base_revision": recipe["revision_id"]},
            {"document": titled(recipe["document"], "Other")})


@sample("POST /api/recipes/{recipe_id}/archive")
def _(k):
    recipe = k.recipe()
    return {"recipe_id": recipe["id"]}, {"base_revision": recipe["revision_id"]}, {}


@sample("POST /api/recipes/{recipe_id}/unarchive")
def _(k):
    recipe = k.recipe()
    k.send("POST", f"/api/recipes/{recipe['id']}/archive", {"base_revision": recipe["revision_id"]})
    return {"recipe_id": recipe["id"]}, {"base_revision": recipe["revision_id"]}, {}


@sample("POST /api/recipes/{recipe_id}/restore")
@sample("POST /api/recipes/{recipe_id}/variants")
def _(k):
    first, head = k.edited()
    return {"recipe_id": first["id"]}, {"base_revision": head["revision_id"], "revision_id": first["revision_id"]}, {}


@sample("POST /api/recipes/{recipe_id}/purge")
def _(k):
    recipe = k.recipe()
    k.send("POST", f"/api/recipes/{recipe['id']}/archive", {"base_revision": recipe["revision_id"]})
    seen = purge_preview(k.client, f"/api/recipes/{recipe['id']}")
    return ({"recipe_id": recipe["id"]},
            {"base_revision": recipe["revision_id"], "preview_digest": seen["preview_digest"]}, {})


@sample("POST /api/recipes/{recipe_id}/refresh")
def _(k):
    recipe = k.sourced()
    k.remote.body = page(minutes="45 minutes")
    return {"recipe_id": recipe["id"]}, {}, {}


@sample("PUT /api/recipes/{recipe_id}/interchange")
def _(k):
    recipe = k.recipe()
    content = json.loads(k.client.get(f"/api/recipes/{recipe['id']}/export?format=json").json()["content"])
    return ({"recipe_id": recipe["id"]},
            {"format": "json", "content": json.dumps(titled(content)), "base_revision": recipe["revision_id"]},
            {"content": json.dumps(titled(content, "Other"))})


@sample("POST /api/interchange/import")
def _(k):
    return {}, {"format": "json", "content": json.dumps({"version": 1, "title": "Soup"})}, {
        "content": json.dumps({"version": 1, "title": "Stew"})}


# Imports


@sample("POST /api/imports/url")
def _(k):
    return {}, {"url": URL}, {"url": URL + "-other"}


@sample("POST /api/imports/links")
def _(k):
    return {}, {"url": URL}, {"url": URL + "-other"}


@sample("POST /api/imports/links/{link_id}/answer")
def _(k):
    k.capture()
    link = k.send("POST", "/api/imports/links", {"url": URL})
    return {"link_id": link["link_id"]}, {"job_id": link["job_id"], "decision": "copy"}, {}


@sample("POST /api/imports/links/{link_id}/retry")
def _(k):
    k.send("POST", "/api/imports/links", {"url": URL})
    k.remote.error = "The page is blocked. Paste it instead."
    k.read_links()
    [link] = k.client.get("/api/imports/links").json()["links"]
    return {"link_id": link["link_id"]}, {"job_id": link["job_id"]}, {}


@sample("POST /api/imports/links/{link_id}/cancel")
def _(k):
    link = k.send("POST", "/api/imports/links", {"url": URL})
    return {"link_id": link["link_id"]}, {"job_id": link["job_id"]}, {}


@sample("POST /api/imports/links/{link_id}/dismiss")
def _(k):
    k.send("POST", "/api/imports/links", {"url": URL})
    k.read_links()
    [link] = k.client.get("/api/imports/links").json()["links"]
    return {"link_id": link["link_id"]}, {"job_id": link["job_id"]}, {}


@sample("PUT /api/imports/{import_id}")
def _(k):
    draft = k.capture()
    return ({"import_id": draft["id"]}, {"draft_id": draft["draft_id"], "document": titled(draft["document"])},
            {"document": titled(draft["document"], "Other")})


@sample("POST /api/imports/{import_id}/approve")
def _(k):
    draft = k.capture()
    return ({"import_id": draft["id"]}, {"draft_id": draft["draft_id"], "document": draft["document"],
             "doubts": [{"id": doubt["id"], "answer": None} for doubt in draft["doubts"]]},
            {"document": titled(draft["document"]), "doubts": []})


@sample("POST /api/imports/{import_id}/reject")
def _(k):
    draft = k.capture()
    return {"import_id": draft["id"]}, {"draft_id": draft["draft_id"], "reason": "wrong_recipe"}, {"reason": "other"}


@sample("DELETE /api/imports/{import_id}")
def _(k):
    return {"import_id": k.capture()["id"]}, {}, {}


@sample("POST /api/imports/{import_id}/undo")
def _(k):
    return {"import_id": k.sourced()["source_import_id"]}, {}, {}


@sample("POST /api/imports/{import_id}/candidate")
def _(k):
    draft = k.capture()
    return {"import_id": draft["id"]}, {"draft_id": draft["draft_id"], "index": 0}, {}


@sample("POST /api/imports/{import_id}/merge")
def _(k):
    recipe = k.sourced()
    k.remote.body = page(minutes="45 minutes")
    found = k.send("POST", f"/api/recipes/{recipe['id']}/refresh", {})
    return ({"import_id": found["import"]["id"]},
            {"draft_id": found["import"]["draft_id"], "base_revision": found["preview"]["base_revision"]},
            {"choices": {"steps": "household"}})


@sample("POST /api/imports/{import_id}/check")
def _(k):
    draft = k.capture()
    stage = k.client.get(f"/api/imports/{draft['id']}/check").json()["check"]
    k.send("POST", f"/api/imports/{draft['id']}/check/cancel", {"job_id": stage["job_id"]}, keyed=False)
    return {"import_id": draft["id"]}, {"job_id": stage["job_id"]}, {}


@sample("POST /api/imports/{import_id}/regenerate")
def _(k):
    identity = k.sourced()["source_import_id"]
    draft_id = k.client.get(f"/api/imports/{identity}").json()["draft_id"]
    view = k.client.post(f"/api/imports/{identity}/regenerate/preview",
                         json={"draft_id": draft_id, "task": "extraction"}).json()
    return {"import_id": identity}, {"draft_id": draft_id, "task": "extraction",
                                      "preview_digest": view["preview_digest"]}, {}


# Images


@sample("PUT /api/recipes/{recipe_id}/picture/drawing")
def choose_a_drawing(k):
    recipe, picture = k.drawing()
    return ({"recipe_id": recipe["id"]}, {"version": picture["version"], "dish_type": "stew", "color": "red",
                                          "ingredients": ["tomato", "beans"]}, {"ingredients": ["beans", "tomato"]})


@sample("DELETE /api/recipes/{recipe_id}/picture")
def clear_a_picture(k):
    recipe, picture = k.drawing()
    return {"recipe_id": recipe["id"]}, {"version": picture["version"]}, {}


@sample("POST /api/recipes/{recipe_id}/tags")
def add_a_tag(k):
    return {"recipe_id": k.recipe()["id"]}, {"name": "Weeknight"}, {}


@sample("DELETE /api/recipes/{recipe_id}/tags/{tag_id}")
def take_a_tag_off(k):
    recipe, tags = k.tagged("Weeknight", "Christmas")
    return {"recipe_id": recipe["id"], "tag_id": tags["Weeknight"]["id"]}, {}, {}


@sample("PATCH /api/tags/{tag_id}")
def rename_a_tag(k):
    _, tags = k.tagged("Weeknight")
    return {"tag_id": tags["Weeknight"]["id"]}, {"version": tags["Weeknight"]["version"], "name": "Quick"}, {}


@sample("POST /api/tags/{tag_id}/join")
def join_two_tags(k):
    _, tags = k.tagged("Weeknight", "Weeknights")
    joined, into = tags["Weeknights"], tags["Weeknight"]
    return {"tag_id": joined["id"]}, {"version": joined["version"], "into_id": into["id"], "into_version": into["version"]}, {}


@sample("DELETE /api/tags/{tag_id}")
def delete_a_tag(k):
    _, tags = k.tagged("Weeknight", "Christmas")
    return {"tag_id": tags["Christmas"]["id"]}, {"version": tags["Christmas"]["version"], "recipe_count": 1}, {}


@sample("PATCH /api/image-sources/{source_id}/transcript")
def _(k):
    return {"source_id": k.image()["id"]}, {"version": 1, "text": "Soup"}, {}


@sample("POST /api/image-sources/{source_id}/approve")
def _(k):
    source = k.image()
    k.send("PATCH", f"/api/image-sources/{source['id']}/transcript", {"version": 1, "text": "Soup"})
    soup = fixtures.whole({"title": "Soup"})
    return ({"source_id": source["id"]}, {"version": 2, "document": soup, "doubts": []},
            {"document": titled(soup), "doubts": [{"id": "other", "answer": None}]})


@sample("POST /api/image-sources/{source_id}/recognize")
def _(k):
    return {"source_id": k.image()["id"]}, {"version": 1}, {}


@sample("POST /api/image-sources/{source_id}/recognize/cancel")
def _(k):
    source = k.image()
    asked = k.send("POST", f"/api/image-sources/{source['id']}/recognize", {"version": 1})
    return {"source_id": source["id"]}, {"job_id": asked["job_id"]}, {}


@sample("POST /api/image-sources/{source_id}/recognize/accept")
def _(k):
    source = k.image()
    asked = k.send("POST", f"/api/image-sources/{source['id']}/recognize", {"version": 1})
    line = {"line": 1, "region": {"left": 0, "top": 0, "right": 1, "bottom": 1}, "kind": "text", "reading": "Soup",
            "uncertain": False}
    answered(k, {"decision": "read", "spans": [line]},
             lambda: k.client.get(f"/api/image-sources/{source['id']}").json()["recognition"]["reading"])
    keep = [{"span_id": "s1", "action": "keep"}]
    return {"source_id": source["id"]}, {"version": 1, "job_id": asked["job_id"], "decisions": keep}, {
        "decisions": [{"span_id": "s1", "action": "correct", "text": "Stew"}]}


@sample("DELETE /api/image-sources/{source_id}")
def _(k):
    return {"source_id": k.image()["id"]}, {"version": 1}, {}


# Meals


def linked_dish(k):
    """A dish with a choice for its linked recipe."""
    child, parent = fixtures.linked_recipes(k.client)
    choice = {"path": [parent["document"]["components"][0]["id"]], "revision_id": child["revision_id"],
              "output_id": child["document"]["outputs"][0]["id"], "extra_amount": "50"}
    return fixtures.dish_of(parent, component_choices=[choice])


@sample("POST /api/meals")
def _(k):
    dish = linked_dish(k)
    return {}, {"name": "Dinner", "multiplier": "1", "dishes": [dish]}, {
        "multiplier": "2", "dishes": [{**dish, "component_choices": []}]}


@sample("PUT /api/meals/{meal_id}")
def _(k):
    saved = fixtures.meal(k.client, [linked_dish(k)], "setup-meal")
    dish, = saved["dishes"]
    return ({"meal_id": saved["id"]},
            {"version": 1, "name": "Dinner", "multiplier": "1", "dishes": [dish]},
            {"multiplier": "2", "dishes": [{**dish, "component_choices": []}]})


@sample("DELETE /api/meals/{meal_id}")
def _(k):
    saved = fixtures.meal(k.client, [linked_dish(k)], "setup-meal")
    return {"meal_id": saved["id"]}, {"version": 1}, {}


@sample("POST /api/meals/groceries")
def _(k):
    """The meal's sauce is a linked recipe, which the list names too."""
    saved = fixtures.meal(k.client, [linked_dish(k), fixtures.dish_of(k.recipe())], "setup-meal")
    plan = {"multiplier": "1", "dishes": saved["dishes"], "meal_id": saved["id"], "version": 1}
    shown = k.send("POST", "/api/meals/preview", plan, keyed=False)
    return {}, {**plan, "name": "Dinner", "preview_digest": shown["preview_digest"]}, {
        "multiplier": "2", "dishes": saved["dishes"][:1], "name": None}


@sample("POST /api/planned-meals")
def _(k):
    """Leftovers of a planned recipe, so that every kind of link but a cook is filled."""
    recipe = k.recipe()
    dinner = {"planned_on": "2026-12-24", "slot": "dinner", "recipe_id": recipe["id"]}
    source = k.send("POST", "/api/planned-meals", {**dinner, "kind": "cook"})
    return {}, {**dinner, "kind": "leftovers", "portions": 2, "leftover_of_id": source["id"]}, {
        "planned_on": "2026-12-25"}


@sample("PATCH /api/planned-meals/{planned_meal_id}")
def _(k):
    plan = k.planned()
    return {"planned_meal_id": plan["id"]}, {"version": 1, "planned_on": "2026-12-25"}, {"planned_on": "2026-12-26"}


@sample("DELETE /api/planned-meals/{planned_meal_id}")
def _(k):
    return {"planned_meal_id": k.planned()["id"]}, {"version": 1}, {}


@sample("PUT /api/planned-meals/{planned_meal_id}/cook")
def _(k):
    plan = k.planned()
    recipe = k.client.get(f"/api/recipes/{plan['recipe_id']}").json()
    session = fixtures.cook_session(k.client, [fixtures.dish_of(recipe, id="dish")], "setup-cook")
    return {"planned_meal_id": plan["id"]}, {
        "version": 1, "cook_record_id": None, "cook_session_id": session["id"]}, {}


@sample("POST /api/cook-sessions")
def _(k):
    saved = fixtures.meal(k.client, [linked_dish(k)], "setup-meal")
    body = fixtures.previewed(k.client, saved["dishes"], saved["multiplier"], meal_id=saved["id"], version=1)
    return {}, body, {"multiplier": "3", "dishes": [{**saved["dishes"][0], "component_choices": []}], "meal_id": "other",
                      "timer": {"label": "Boil", "duration_seconds": 600, "step": {"step_id": "step"}}, "plan": {"version": None}}


@sample("POST /api/cook-sessions", "recipe")
def _(k):
    plan = k.planned()
    recipe = k.client.get(f"/api/recipes/{plan['recipe_id']}").json()
    timer = {"label": "Simmer", "duration_seconds": 600, "step": {"step_id": recipe["document"]["steps"][0]["id"]}}
    chosen = {"version": 0, "base_revision": recipe["revision_id"]}
    return {}, {"recipe_id": recipe["id"], "scale": "2", "planned_meal_id": plan["id"], "timer": timer, "plan": chosen}, {
        "scale": "3", "timer": {**timer, "duration_seconds": 601}, "dishes": [], "plan": {**chosen, "version": 1}}


@sample("POST /api/cook-sessions", "meal")
def _(k):
    recipe = k.recipe()
    saved = fixtures.meal(k.client, [fixtures.dish_of(recipe)], "setup-meal")
    timer = {"label": "Simmer", "duration_seconds": 600, "step": {
        "scope_id": saved["dishes"][0]["id"], "step_id": recipe["document"]["steps"][0]["id"]}}
    return {}, {"meal_id": saved["id"], "multiplier": "2", "timer": timer}, {
        "multiplier": "3", "timer": {**timer, "label": "Boil"}, "dishes": [], "plan": {"version": None}}


@sample("POST /api/cook-sessions/{cook_session_id}/move")
def _(k):
    recipe = k.recipe()
    started = fixtures.cook_session(k.client, [fixtures.dish_of(recipe, id="dish")])
    step = {"scope_id": "dish", "step_id": recipe["document"]["steps"][0]["id"]}
    return {"cook_session_id": started["id"]}, {"version": 1, "step": step}, {"step": {**step, "step_id": "other"}}


@sample("POST /api/cook-sessions/{cook_session_id}/still-cooking")
def _(k):
    return {"cook_session_id": fixtures.cook_session(k.client, [fixtures.dish_of(k.recipe(), id="dish")])["id"]}, {}, {}


@sample("PATCH /api/cook-sessions/{cook_session_id}")
def _(k):
    recipe = k.recipe()
    started = fixtures.cook_session(k.client, [fixtures.dish_of(recipe, id="dish")])
    check = {"scope_id": "dish", "kind": "step", "line_id": recipe["document"]["steps"][0]["id"], "checked": True}
    return {"cook_session_id": started["id"]}, {"version": 1, "checks": [check]}, {"checks": [{**check, "checked": False}]}


@sample("POST /api/cook-sessions/{cook_session_id}/abandon")
def _(k):
    started = fixtures.cook_session(k.client, [fixtures.dish_of(k.recipe(), id="dish")])
    return {"cook_session_id": started["id"]}, {"version": 1}, {}


@sample("POST /api/cook-sessions/{cook_session_id}/pause")
def _(k):
    started = fixtures.cook_session(k.client, [fixtures.dish_of(k.recipe(), id="dish")])
    return {"cook_session_id": started["id"]}, {"version": 1}, {}


@sample("POST /api/cook-sessions/{cook_session_id}/resume")
def _(k):
    started = fixtures.cook_session(k.client, [fixtures.dish_of(k.recipe(), id="dish")])
    k.send("POST", f"/api/cook-sessions/{started['id']}/pause", {"version": 1})
    return {"cook_session_id": started["id"]}, {"version": 2}, {}


@sample("PUT /api/cook-sessions/{cook_session_id}/schedule")
def _(k):
    started = fixtures.cook_session(k.client, [fixtures.dish_of(k.recipe(), id="dish")])
    return ({"cook_session_id": started["id"]},
            {"version": 1, "mode": "ready_by", "ready_by_at": "2099-01-01T18:30:00+00:00", "time_zone": "America/New_York",
             "plating_minutes": "5", "equipment_answers": []},
            {"mode": "start_now", "ready_by_at": "2099-01-01T18:31:00+00:00", "time_zone": "Europe/Paris",
             "plating_minutes": "6", "equipment_answers": [
                 {"task_ids": ["dish:action:bake", "dish:action:roast"], "tool": "Oven", "use": "exclusive", "temperature": None}]})


@sample("POST /api/cook-sessions/{cook_session_id}/cook-reviews")
def _(k):
    started = fixtures.cook_session(k.client, [fixtures.dish_of(k.recipe(), id="dish")])
    return {"cook_session_id": started["id"]}, {"version": 1, "scope_ids": ["dish"]}, {"scope_ids": ["other"]}


@sample("POST /api/cook-sessions/{cook_session_id}/complete")
def _(k):
    """Records the meal with an answer of each kind and keeps what was left. The reply names every recipe of the meal."""
    toast = fixtures.recipe(k.client, "setup-toast", {"title": "Toast", "ingredients": [{"text": "10 g butter"}]})
    saved = fixtures.meal(k.client, [linked_dish(k), fixtures.dish_of(toast)], "setup-meal")
    started = fixtures.cook_session(k.client, saved["dishes"], meal_id=saved["id"], version=1, multiplier=saved["multiplier"])
    shown = k.client.get(f"/api/cook-sessions/{started['id']}").json()
    batch, = [scope["scope_id"] for scope in shown["snapshot"]["scopes"] if scope["batch_id"]]
    review = k.send("POST", f"/api/cook-sessions/{started['id']}/cook-reviews", {"version": 1})
    dish = saved["dishes"][0]["id"]
    rated, rest = {"scope_id": dish, "rating": 5, "note": "More lime"}, {
        "scope_id": dish, "portions": 3, "planned_on": "2026-12-25", "slot": "lunch"}
    output = {"scope_id": batch, "actual_amount": "150", "used_amount": "100", "retained_amount": "50", "discarded_amount": "0",
              "credit": {"new_food": {"name": "Leftover sauce", "mode": "quantity"}}}
    return ({"cook_session_id": started["id"]},
            {"version": 1, "review_id": review["id"], "deduct": True, "edits": [], "outputs": [output],
             "dishes": [rated], "ran_out": [review["foods"][0]["id"]], "leftovers": [rest]},
            {"deduct": False, "review_id": "other",
             "edits": [{"scope_id": "dish", "line_id": "line", "amount": "1"}],
             "outputs": [{**output, "credit": None}], "dishes": [{**rated, "rating": 3}], "ran_out": [],
             "leftovers": [{**rest, "planned_on": "2026-12-26"}]})


@sample("POST /api/cook-records/meals/{record_id}/undo")
def _(k):
    """Takes back a cook whose copy starts with a check. No field but the key can change."""
    recipe = k.recipe()
    started = fixtures.cook_session(k.client, [fixtures.dish_of(recipe, id="dish")])
    k.send("PATCH", f"/api/cook-sessions/{started['id']}", {"version": 1, "checks": [
        {"scope_id": "dish", "kind": "step", "line_id": recipe["document"]["steps"][0]["id"], "checked": True}]})
    review = k.send("POST", f"/api/cook-sessions/{started['id']}/cook-reviews", {"version": 2})
    done = k.send("POST", f"/api/cook-sessions/{started['id']}/complete", {"version": 2, "review_id": review["id"], "deduct": True, "edits": []})
    return {"record_id": done["cook_record"]["id"]}, {}, {}


@sample("POST /api/cook-sessions/{cook_session_id}/timers")
def _(k):
    recipe = k.recipe()
    document = graph(recipe, "boil", "rest")
    document["engineering"]["actions"][1]["inputs"] = []
    recipe = k.send("PUT", f"/api/recipes/{recipe['id']}",
                    {"document": document, "base_revision": recipe["revision_id"]})
    started = fixtures.cook_session(k.client, [fixtures.dish_of(recipe, id="dish")])
    action = {"scope_id": "dish", "action_id": "boil"}
    return ({"cook_session_id": started["id"]},
            {"version": 1, "label": "Boil", "duration_seconds": 600, "action": action},
            {"action": {**action, "action_id": "rest"},
             "step": {"scope_id": "dish", "step_id": recipe["document"]["steps"][0]["id"]}})


def scheduled(k):
    """A cook session at version 2 with a schedule, and the ID of its plating."""
    recipe = k.recipe()
    document = graph(recipe, "boil", "rest")
    document["engineering"]["actions"] = [{**a, "inputs": [], "active_minutes": "5", "passive_minutes": "0"}
                                          for a in document["engineering"]["actions"]]
    recipe = k.send("PUT", f"/api/recipes/{recipe['id']}", {"document": document, "base_revision": recipe["revision_id"]})
    started = fixtures.cook_session(k.client, [fixtures.dish_of(recipe, id="dish")])
    k.send("PUT", f"/api/cook-sessions/{started['id']}/schedule", {
        "version": 1, "mode": "start_now", "ready_by_at": None, "time_zone": "America/New_York", "plating_minutes": "5",
        "equipment_answers": []})
    return {"cook_session_id": started["id"], "task_id": "dish:action:boil"}


@sample("POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/start")
@sample("POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/complete")
def _(k):
    return scheduled(k), {"version": 2}, {}


@sample("POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/delay")
def _(k):
    return (scheduled(k), {"version": 2, "delay_minutes": "10", "added_active_minutes": "0", "added_passive_minutes": "0"},
            dict.fromkeys(("delay_minutes", "added_active_minutes", "added_passive_minutes"), "3"))


@sample("POST /api/cook-sessions/{cook_session_id}/tasks/{task_id}/undo")
def _(k):
    values = scheduled(k)
    k.send("POST", "/api/cook-sessions/{cook_session_id}/tasks/{task_id}/start".format(**values), {"version": 2})
    return values, {"version": 3, "action": "start"}, {}


def timed(k):
    """A cook session at version 2 with one timer."""
    started = fixtures.cook_session(k.client, [fixtures.dish_of(k.recipe(), id="dish")])
    timer = k.send("POST", f"/api/cook-sessions/{started['id']}/timers",
                   {"version": 1, "label": "Boil", "duration_seconds": 600})
    return {"cook_session_id": started["id"], "timer_id": timer["timer_id"]}


@sample("POST /api/cook-sessions/{cook_session_id}/timers/{timer_id}/cancel")
@sample("POST /api/cook-sessions/{cook_session_id}/timers/{timer_id}/pause")
def _(k):
    return timed(k), {"version": 2}, {}


@sample("POST /api/cook-sessions/{cook_session_id}/timers/{timer_id}/resume")
def _(k):
    values = timed(k)
    k.send("POST", "/api/cook-sessions/{cook_session_id}/timers/{timer_id}/pause".format(**values), {"version": 2})
    return values, {"version": 3}, {}


@sample("POST /api/cook-sessions/{cook_session_id}/timers/{timer_id}/acknowledge")
def _(k):
    """Only an overdue timer can be acknowledged. Nobody waits here, so its deadline is moved."""
    values = timed(k)
    with write_transaction(k.client.app.state.engine) as connection:
        connection.execute(text("UPDATE cook_session_timers SET deadline_at = started_at WHERE id = :id"),
                           {"id": values["timer_id"]})
    return values, {"version": 2}, {}


# Plans, shopping and cooking


@sample("PUT /api/recipes/{recipe_id}/cooking-plan")
def _(k):
    recipe = k.recipe()
    view = k.client.get(f"/api/recipes/{recipe['id']}/cooking-plan").json()
    chosen = deepcopy(view["selections"])
    next(iter(chosen.values()))["explicit"] = True
    return ({"recipe_id": recipe["id"]},
            {"base_revision": view["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [],
                "selections": view["selections"]},
            {"scale": "2", "selections": chosen, "checked": ["line"],
             "component_choices": [{"path": ["use"], "revision_id": "v", "output_id": "o"}]})


@sample("DELETE /api/recipes/{recipe_id}/cooking-plan")
@sample("POST /api/recipes/{recipe_id}/cooking-plan/groceries")
def _(k):
    recipe, plan = k.plan()
    return {"recipe_id": recipe["id"]}, {"version": plan["version"]}, {}


@sample("POST /api/recipes/{recipe_id}/cook-reviews")
def _(k):
    recipe, body = k.reviewable()
    return {"recipe_id": recipe["id"]}, body, {"choices": {}}


@sample("POST /api/cook-records")
def _(k):
    return {}, {"review_id": k.review()["id"]}, {"edits": [{"requirement_id": "line", "amount": "1"}]}


@sample("PUT /api/groceries/{identity}")
def _(k):
    draft = k.draft()
    line = {"id": draft["lines"][0]["id"], "package_size": "1000", "packages": 1, "selected": True,
        "unit": None, "purchase_amount": None}
    return ({"identity": draft["id"]}, {"version": draft["version"], "lines": [line]},
            {"lines": [{**line, "packages": 2}]})


@sample("DELETE /api/groceries/{identity}")
def _(k):
    draft = k.draft()
    return {"identity": draft["id"]}, {"version": draft["version"]}, {}


@sample("POST /api/groceries/{identity}/receive")
def _(k):
    draft = k.draft()
    line = {"id": draft["lines"][0]["id"], "packages": 1}
    return ({"identity": draft["id"]}, {"version": draft["version"], "lines": [line]},
            {"lines": [{**line, "packages": 2}]})


@sample("POST /api/groceries/purchase-defaults")
def _(k):
    return {}, {"food_id": "food:flour", "unit": "g", "size": "500", "version": 0}, {"size": "600"}


# The shopping list


@sample("POST /api/shopping-list/items")
def _(k):
    return {}, {"items": [{"name": "Flour", "food_id": "food:flour", "amount": "2", "unit": "kg", "added_from": "usual"}]}, {"items": [{"name": "Milk"}]}


@sample("PATCH /api/shopping-list/items/{item_id}")
def _(k):
    item = k.shopping()
    return ({"item_id": item["id"]}, {"version": item["version"], "name": "Rye flour", "amount": "3"},
            {"food_id": "food:butter", "amount": "4", "package_size": "500"})


@sample("POST /api/shopping-list/items/{item_id}/tick")
@sample("DELETE /api/shopping-list/items/{item_id}")
def _(k):
    item = k.shopping()
    return {"item_id": item["id"]}, {"version": item["version"]}, {}


@sample("POST /api/shopping-list/items/{item_id}/untick")
def _(k):
    item = k.shopping()
    ticked = k.send("POST", f"/api/shopping-list/items/{item['id']}/tick", {"version": item["version"]})
    return {"item_id": item["id"]}, {"version": ticked["version"]}, {}


@sample("POST /api/shopping-list/tick")
def _(k):
    item = k.shopping()
    return {}, {"items": [{"id": item["id"], "version": item["version"]}]}, {"items": [{"id": item["id"], "version": 7}]}


@sample("POST /api/shopping-list/untick")
def _(k):
    item = k.shopping()
    ticked = k.send("POST", "/api/shopping-list/tick", {"items": [{"id": item["id"], "version": item["version"]}]})["items"][0]
    return {}, {"items": [{"id": item["id"], "version": ticked["version"]}]}, {"items": [{"id": item["id"], "version": 7}]}


@sample("POST /api/shopping-list/recipes")
def _(k):
    recipe = k.plan()[0]
    choice = {"path": ["use"], "revision_id": "revision", "output_id": "output"}
    return {}, {"recipes": [{"recipe_id": recipe["id"], "scale": "2"}]}, {"recipes": [{"recipe_id": recipe["id"], "scale": "3", "component_choices": [choice]}]}


@sample("POST /api/shopping-list/recipes/undo")
def _(k):
    recipe = k.plan()[0]
    k.client.post("/api/shopping-list/recipes", json={
        "operation_id": "added", "recipes": [{"recipe_id": recipe["id"], "scale": "1"}]}).raise_for_status()
    return {}, {"add_operation_id": "added"}, {"add_operation_id": "another"}


@sample("POST /api/shopping-list/receive")
def _(k):
    item = {"id": k.shopping()["id"], "version": 1, "amount": "500", "unit": "g"}
    return {}, {"items": [item]}, {"items": [{**item, "amount": "600"}]}


@sample("POST /api/shopping-list/received-purchases/{received_purchase_id}/undo")
def _(k):
    item = {"id": k.shopping()["id"], "version": 1, "amount": "500", "unit": "g"}
    bought = k.send("POST", "/api/shopping-list/receive", {"items": [item]})
    return {"received_purchase_id": bought["received_purchase_id"]}, {}, {}


# Conversions and prompts


@sample("POST /api/recipes/{recipe_id}/engineering-conversions")
def _(k):
    recipe = k.recipe()
    return ({"recipe_id": recipe["id"]}, {"base_revision": recipe["revision_id"], "document": graph(recipe)},
            {"document": titled(graph(recipe)), "passages": passage(recipe["document"])})


@sample("PATCH /api/engineering-conversions/{engineering_conversion_id}")
def _(k):
    opened = k.conversion()
    return ({"engineering_conversion_id": opened["id"]}, {"version": opened["version"], "document": opened["document"]},
            {"document": titled(opened["document"]), "passages": passage(opened["document"]),
             "resolutions": {"action:none": "discarded"}})


@sample("POST /api/engineering-conversions/{engineering_conversion_id}/approve")
def _(k):
    opened = k.conversion("Simmer")
    return {"engineering_conversion_id": opened["id"]}, {"version": opened["version"]}, {}


@sample("POST /api/engineering-conversions/{engineering_conversion_id}/reject")
def _(k):
    opened = k.conversion()
    return ({"engineering_conversion_id": opened["id"]}, {"version": opened["version"], "reason": "wrong_content"},
            {"reason": "missing_content"})


@sample("POST /api/engineering-conversions/{engineering_conversion_id}/cancel")
def _(k):
    opened = k.conversion()
    return {"engineering_conversion_id": opened["id"]}, {"version": opened["version"]}, {}


@sample("POST /api/engineering-conversions/{engineering_conversion_id}/transfer")
def _(k):
    opened = k.conversion()
    recipe = k.client.get("/api/recipes/" + opened["recipe_id"]).json()
    head = k.send("PUT", "/api/recipes/" + recipe["id"],
                  {"document": {**recipe["document"], "title": "Stew"}, "base_revision": recipe["revision_id"]})
    body = {"version": opened["version"], "target_revision": head["revision_id"]}
    preview = k.send("POST", f"/api/engineering-conversions/{opened['id']}/transfer/preview", body, keyed=False)
    return {"engineering_conversion_id": opened["id"]}, {**body, "preview_digest": preview["preview_digest"]}, {}


@sample("POST /api/engineering-conversions/{engineering_conversion_id}/generate")
def _(k):
    opened = k.conversion()
    return {"engineering_conversion_id": opened["id"]}, {"version": opened["version"]}, {}


@sample("POST /api/engineering-conversions/{engineering_conversion_id}/generate/cancel")
def _(k):
    opened = k.conversion()
    asked = k.send("POST", f"/api/engineering-conversions/{opened['id']}/generate", {"version": opened["version"]})
    return {"engineering_conversion_id": opened["id"]}, {"job_id": asked["generation"]["job_id"]}, {}


@sample("POST /api/recipes/{recipe_id}/prompt-exchanges")
def _(k):
    return {"recipe_id": k.recipe()["id"]}, {}, {"purpose": "engineering"}


@sample("POST /api/prompt-exchanges/{exchange_id}/approve")
def _(k):
    return {"exchange_id": k.exchange(answered=True)["id"]}, {}, {}


@sample("POST /api/prompt-exchanges/{exchange_id}/reject")
@sample("POST /api/prompt-exchanges/{exchange_id}/cancel")
def _(k):
    return {"exchange_id": k.exchange()["id"]}, {}, {}


# Foods, stock and measurements


@sample("POST /api/catalog/categories")
@sample("POST /api/catalog/foods")
def _(k):
    return {}, {"name": "Garden"}, {}


@sample("POST /api/catalog/foods/{identity}/approve")
def _(k):
    return {"identity": fixtures.food(k.client)["id"]}, {}, {}


@sample("POST /api/catalog/foods/{identity}/aliases")
def _(k):
    return {"identity": fixtures.food(k.client)["id"]}, {"name": "My flour"}, {}


@sample("POST /api/catalog/foods/{identity}/relations")
def _(k):
    return ({"identity": fixtures.food(k.client)["id"]},
            {"target_id": "food:flour", "kind": "satisfies", "note": "Same use"}, {})


@sample("POST /api/stock/change")
def _(k):
    return {}, {"food_id": "food:butter", "action": "recalibrate", "version": 0, "amount": "600",
                "unit": "g", "reason": "Counted"}, {}


@sample("POST /api/stock/recalibrate-package")
def _(k):
    k.send("POST", "/api/groceries/purchase-defaults",
           {"food_id": "food:flour", "unit": "g", "size": "500", "version": 0})
    return {}, {"food_id": "food:flour", "unit": "g", "fraction": "1/2", "version": 0}, {"fraction": "1/4"}


@sample("POST /api/stock/settings")
def _(k):
    body = {"operation_id": "key", "scope": "food", "target": "food:butter", "mode": "quantity"}
    preview = k.client.post("/api/stock/settings/preview", json=unkeyed(body)).json()
    return {}, {**body, "preview_digest": preview["preview_digest"]}, {}


@sample("POST /api/foods/merges")
def _(k):
    source, survivor, other = (fixtures.food(k.client, name, name)["id"] for name in ("Garden scallions", "Market scallions", "Leeks"))
    for number, food in enumerate((source, survivor)):
        k.track(food, "quantity")
        fixtures.stock(k.client, food, "100", operation=f"stock-{number}")
    relation = k.send("POST", f"/api/catalog/foods/{source}/relations",
                      {"target_id": survivor, "kind": "satisfies", "note": "The same plant"})
    body = {"source_id": source, "survivor_id": survivor, "decisions": {f"self_link:{relation['id']}": "retire"}}
    preview = k.client.post("/api/foods/merges/preview", json=body).json()
    return {}, {**body, "preview_digest": preview["preview_digest"]}, {"survivor_id": other, "decisions": {}}


def merged_foods(k):
    source, survivor = (fixtures.food(k.client, name, name)["id"] for name in ("Garden scallions", "Market scallions"))
    for key, food in (("stock-source", source), ("stock-survivor", survivor)):
        k.track(food, "quantity")
        fixtures.stock(k.client, food, "100", operation=key)
    body = {"source_id": source, "survivor_id": survivor, "decisions": {}}
    preview = k.client.post("/api/foods/merges/preview", json=body).json()
    merged = k.send("POST", "/api/foods/merges", {**body, "preview_digest": preview["preview_digest"]})
    return source, survivor, merged["id"]


@sample("POST /api/foods/merges/{merge_id}/undo")
def _(k):
    _, _, merge = merged_foods(k)
    shown = k.client.post(f"/api/foods/merges/{merge}/undo/preview", json={}).json()
    return {"merge_id": merge}, {"preview_digest": shown["preview_digest"]}, {}


@sample("POST /api/foods/merges/{merge_id}/split")
def _(k):
    source, survivor, merge = merged_foods(k)
    fixtures.stock(k.client, survivor, "50", operation="stock-later", action="add", version=4)
    fixtures.measurement(k.client, {"id": survivor, "name": "Market scallions"})
    asked = k.client.post(f"/api/foods/merges/{merge}/split/preview", json={"assignments": []}).json()["questions"]
    answers = [{"id": each["id"], "shares": {source: "100", survivor: "150"}} if each["kind"] == "balance"
               else {"id": each["id"], "food_id": source} for each in asked]
    shown = k.client.post(f"/api/foods/merges/{merge}/split/preview", json={"assignments": answers}).json()
    return {"merge_id": merge}, {"preview_digest": shown["preview_digest"], "assignments": answers}, {
        "assignments": answers[:1]}


@sample("POST /api/measurements/evidence")
def _(k):
    amount = {"value": "1", "unit": "cup"}
    return {}, {"food": "Flour", "convention": "metric", "context": "level", "source": "scale", "certainty": "exact",
                "provenance": "reviewed_reference", "from_amount": amount, "to_amount": {"value": "120", "unit": "g"}}, {
        "from_amount": {"value": "2", "unit": "cup"}, "to_amount": {"value": "130", "unit": "g"},
        "package_size": {"value": "500", "unit": "g"}}


@sample("POST /api/measurements/accounting")
def _(k):
    return {}, {"food": "Flour", "basis": "consumption", "unit": "g"}, {}


@sample("POST /api/recipes/{recipe_id}/promote-group")
def _(k):
    parent = k.send("POST", "/api/recipes", {"document": {
        "title": "Pasta", "ingredient_groups": [{"id": "temp:i", "title": "Sauce"}],
        "ingredients": [{"text": "400 g tomatoes", "group": "temp:i"}],
        "instruction_groups": [{"id": "temp:s", "title": "Make"}],
        "steps": [{"text": "Simmer", "group": "temp:s"}]}})
    ingredients, steps = ([group["id"] for group in parent["document"][field]]
                          for field in ("ingredient_groups", "instruction_groups"))
    handoff = {"source_output_id": None, "action_id": None, "amount": "1", "unit": "g"}
    body = {"base_revision": parent["revision_id"], "ingredient_group_ids": ingredients,
            "instruction_group_ids": steps, "child_title": "Sauce", "output": {"label": "Sauce"},
            "handoffs": [handoff]}
    url = f"/api/recipes/{parent['id']}/promote-group/preview"
    digest = k.client.post(url, json=body).json()["preview_digest"]
    return {"recipe_id": parent["id"]}, {**body, "preview_digest": digest}, {
        "ingredient_group_ids": [], "instruction_group_ids": [*steps, "other"], "output": {"label": "Gravy"},
        "handoffs": [{**handoff, "amount": "2"}], "preview_digest": "0" * 64}


# Food comparisons


@sample("POST /api/recipes/{recipe_id}/food-proposals")
def _(k):
    recipe = k.send("POST", "/api/recipes", {"document": {"title": "Soup", "ingredients": [{"text": "1 cooking onion"}]}})
    body = {"base_revision": recipe["revision_id"], "ingredient_id": recipe["document"]["ingredients"][0]["id"],
            "choice": None, "rank": True}
    return {"recipe_id": recipe["id"]}, body, {"choice": {"requirement": 0, "choice": 0}, "rank": False}


@sample("POST /api/recipes/{recipe_id}/line-food")
def _(k):
    recipe = k.send("POST", "/api/recipes", {"document": {"title": "Soup", "ingredients": [{"text": "200 g cooking onion"}]}})
    body = {"base_revision": recipe["revision_id"], "ingredient_id": recipe["document"]["ingredients"][0]["id"],
            "requirement": 0, "choice": 0, "food_id": "food:yellow-onion", "reviewed_line": False, "reviewed_amount": False}
    return {"recipe_id": recipe["id"]}, body, {"food_id": "food:onion"}


def comparison(k, rank):
    values, body, _ = SAMPLES["POST /api/recipes/{recipe_id}/food-proposals"](k)
    view = k.send("POST", f"/api/recipes/{values['recipe_id']}/food-proposals", {**body, "rank": rank})
    return {"proposal_id": view["id"]}, view


@sample("POST /api/food-proposals/{proposal_id}/rank")
def _(k):
    values, _ = comparison(k, False)
    return values, {"job_id": None}, {}


@sample("POST /api/food-proposals/{proposal_id}/approve")
def _(k):
    values, view = comparison(k, True)
    body = {"base_revision": view["revision_id"], "food_id": "food:onion", "reviewed_conflict": False}
    return values, body, {"food_id": "food:yellow-onion"}


@sample("POST /api/food-proposals/{proposal_id}/cancel")
def _(k):
    return comparison(k, True)[0], {}, {}


def answered(k, answer, done):
    """Let a worker give this answer to every request until `done()`."""
    ahead = fixtures.Clock()
    with closing(FakeQueue()) as queue:
        worker = Worker(k.client.app.state.engine, Provider(queue.url, images=True), clock=lambda: time.time() + ahead())
        for _ in range(40):
            if done():
                return
            ahead.advance(120)
            worker.tick()
            for number, job in enumerate(queue.jobs.values()):
                if job["status"] == "queued":
                    queue.complete(answer, number)
    raise AssertionError("The request was never answered")


def measured(k):
    """One measurement review, answered by the worker. It leaves a rejected part and an unfamiliar one."""
    recipe = k.send("POST", "/api/recipes", {"document": {"title": "Porridge",
                                                        "ingredients": [{"text": "2 glugs milk"}]}})
    url = f"/api/recipes/{recipe['id']}/food-proposals"
    view = k.send("POST", url, {"base_revision": recipe["revision_id"], "task": "measurement-spans",
                                "ingredient_id": recipe["document"]["ingredients"][0]["id"], "choice": None,
                                "rank": True})
    terms = [{"field": "quantity", "start": 0, "end": 1, "kind": "number", "value": "3", "reason": None},
             {"field": "unit", "start": 2, "end": 7, "kind": "unknown", "value": None, "reason": "unfamiliar"},
             {"field": "food", "start": 8, "end": 12, "kind": "words", "value": None, "reason": None}]
    answered(k, {"terms": terms}, lambda: k.client.get(f"/api/food-proposals/{view['id']}").json()["review"])
    return {"proposal_id": view["id"]}, recipe


@sample("POST /api/food-proposals/{proposal_id}/retry-term")
def _(k):
    values, _ = measured(k)
    view = k.client.get("/api/food-proposals/" + values["proposal_id"]).json()
    return values, {"job_id": view["ranking"]["job_id"], "term": 0}, {}


@sample("POST /api/food-proposals/{proposal_id}/approve-terms")
def _(k):
    values, recipe = measured(k)
    body = {"base_revision": recipe["revision_id"], "terms": [2], "reviewed_conflict": False}
    return values, body, {"terms": [0]}


# Preferences and learning


@sample("PATCH /api/preferences/recipe-view")
def _(k):
    first, second = k.recipe(), k.recipe("Stew")
    return ({}, {"version": 0, "format": "engineering", "recipe_id": first["id"], "recipe_format": "engineering"},
            {"recipe_id": second["id"]})


@sample("PUT /api/preferences/kitchen-view")
def _(k):
    return ({}, {"version": 0, "density": "compact", "text_size": 150, "theme": "dark", "monochrome": True},
            {"density": "comfortable", "theme": "device", "text_size": 200})


@sample("PUT /api/preferences/interface")
def _(k):
    return {}, {"version": 0, "mode": "dev"}, {}


@sample("PUT /api/preferences/household")
def _(k):
    return {}, {"version": 0, "dinner_at": "19:15"}, {"dinner_at": "20:00"}


@sample("PUT /api/preferences/diagram-layout")
def _(k):
    first, second = k.recipe(), k.recipe("Stew")
    lines = [line["id"] for line in first["document"]["ingredients"]]
    body = {"recipe_id": first["id"], "version": 0, "base_revision": first["revision_id"], "rows": lines,
            "widths": {}}
    return {}, body, {"recipe_id": second["id"], "base_revision": second["revision_id"], "rows": [], "widths": {"a": 14}}


@sample("POST /api/preferences/display")
def _(k):
    return {}, {"mode": "metric"}, {}


@sample("POST /api/preferences/trusted-estimates")
def _(k):
    return {}, {"enabled": True}, {}


@sample("POST /api/learning/rules")
def _(k):
    return {}, {"capability": "food.choice", "rule": {"minimum_deliberate": 1}}, {"rule": {"minimum_deliberate": 2}}


@sample("POST /api/learning/replay")
def _(k):
    return {}, {"capability": "food.choice", "version": 1}, {}


@sample("POST /api/learning/activate")
def _(k):
    return {}, {"run_id": k.replayed()["id"]}, {}


@sample("POST /api/learning/control")
def _(k):
    return {}, {"capability": "food.choice", "enabled": False}, {}


@sample("POST /api/learning/override")
def _(k):
    return {}, {"capability": "food.choice", "subject": "food:onion", "value": "food:yellow-onion"}, {}


@sample("POST /api/learning/reset")
@sample("POST /api/learning/delete")
def _(k):
    return {}, {"capability": "food.choice", "subject": "food:onion"}, {}


# The contract


@sample("POST /api/evaluation-runs")
def _(k):
    """On imported cases, so that the persistence contract covers their tables."""
    data = (Path(__file__).parent / "fixtures/bundle_v1.json").read_bytes()
    imported = k.client.post("/api/evaluation-bundles/import", content=data, headers={"X-Operation-Key": "setup-bundle"})
    assert imported.is_success, imported.text
    return {}, {"manifest_id": imported.json()["namespace_id"], "baseline": "platform_cards"}, {}


LIVE = {"manifest_id": "p09", "workflow": "constrained-selection", "repetitions": 1}


@sample("POST /api/evaluation-runs/live")
def _(k):
    return {}, LIVE, {}


@sample("POST /api/evaluation-runs/{run_id}/cancel")
def _(k):
    return {"run_id": k.send("POST", "/api/evaluation-runs/live", LIVE)["run_id"]}, {}, {}


@sample("POST /api/evaluation-runs/{run_id}/attempts/{attempt_id}/resubmit")
@sample("POST /api/evaluation-runs/{run_id}/attempts/{attempt_id}/fail")
def _(k):
    """Only an uncertain request can be sent again or failed. Nothing listens here, so the job is made uncertain."""
    run_id = k.send("POST", "/api/evaluation-runs/live", LIVE)["run_id"]
    engine = k.client.app.state.engine
    evaluation_queue.advance(engine, time.time())
    with write_transaction(engine) as connection:
        connection.execute(text("UPDATE owned_jobs SET state = 'uncertain' WHERE owner_id = :run"), {"run": run_id})
    attempt = k.client.get(f"/api/evaluation-runs/{run_id}").json()["queued"]["attention"]["attempt_id"]
    return {"run_id": run_id, "attempt_id": attempt}, {}, {}


@sample("POST /api/evaluation-qualifications")
def _(k):
    """Only an ended run can be judged. No worker runs here, so both are cancelled."""
    runs = [k.send("POST", "/api/evaluation-runs/live", LIVE)["run_id"] for _ in range(2)]
    for run_id in runs:
        k.send("POST", f"/api/evaluation-runs/{run_id}/cancel", {})
    return {}, {"variable": "model", "baseline_run_ids": runs[:1], "candidate_run_ids": runs[1:]}, {
        "baseline_run_ids": runs[1:], "candidate_run_ids": runs[:1],
        "findings": [{"kind": "unsafe_merge", "reason": "Two salts became one."}]}


BREAD = {"manifest_id": "p09", "case_id": "rep_grouped_bread"}


@sample("POST /api/training-consents/allow")
def _(k):
    return {}, {**BREAD, "version": 0, "reason": "Synthetic"}, {}


@sample("POST /api/training-consents/revoke")
def _(k):
    k.send("POST", "/api/training-consents/allow", {**BREAD, "version": 0, "reason": "Synthetic"})
    return {}, {**BREAD, "version": 1}, {}


@sample("POST /api/training-exports/download")
def _(k):
    """One example is one line, which also reads as JSON."""
    k.send("POST", "/api/training-consents/allow", {**BREAD, "version": 0, "reason": "Synthetic"})
    chosen = {"manifest_id": "p09", "case_ids": ["rep_grouped_bread"]}
    shown = k.send("POST", "/api/training-exports/preview", chosen, keyed=False)
    return {}, {**chosen, "preview_digest": shown["preview_digest"], "reviewed_case_ids": ["rep_grouped_bread"]}, {
        "case_ids": ["rep_grouped_bread", "rep_jsonld_soup"], "reviewed_case_ids": []}


def challenged(k):
    """The case of one unfamiliar measurement."""
    measured(k)
    [case] = k.client.get("/api/challenges").json()["challenges"]
    return {"challenge_id": case["challenge_id"]}, {"version": case["version"]}


@sample("POST /api/challenges/{challenge_id}/verify")
def _(k):
    values, body = challenged(k)
    food = {"field": "food", "start": 8, "end": 12, "value": None}
    return values, {**body, "reason": "Checked.", "expected": {"terms": [food], "abstain": ["unit"]}}, {
        "expected": {"terms": [food], "abstain": []}}


@sample("POST /api/challenges/{challenge_id}/reject")
def _(k):
    values, body = challenged(k)
    return values, {**body, "reason": "We cook it so.", "correction_origin": None}, {
        "correction_origin": "household_preference"}


@sample("POST /api/challenges/{challenge_id}/assign-family")
def _(k):
    values, body = challenged(k)
    return values, {**body, "source_family": "Family/Porridge"}, {"source_family": None}


@sample("POST /api/account/password")
def _(k):
    return {}, {"current_password": "password123", "new_password": "password456"}, {}


@sample("POST /api/join-codes")
def _(k):
    return {}, {"code": "CREATE0000000001"}, {"code": "CREATE0000000002"}


@sample("POST /api/join-codes/{join_code_id}/cancel")
def _(k):
    made = k.send("POST", "/api/join-codes", {"code": "CANCE10000000001"})
    return {"join_code_id": made["id"]}, {}, {}


@pytest.fixture(scope="module")
def signed_up(tmp_path_factory):
    """One file with two households, copied per test so accounts are hashed once."""
    path = tmp_path_factory.mktemp("contract") / "platform.sqlite"
    with fixtures.installation(path) as instance:
        return path, *(dict(instance.register(name).headers) for name in ("alice", "bob"))


class Installed:
    def __init__(self, app, alice, bob, guest):
        self.app, self.alice, self.bob, self.guest = app, alice, bob, guest
        self.path = app.state.engine.url.database

    def dump(self):
        """Every row of every table, so an unexpected write cannot hide."""
        with self.app.state.engine.connect() as db:
            names = db.exec_driver_sql("SELECT name FROM sqlite_schema WHERE type='table' "
                                       "AND name NOT GLOB 'sqlite_*'").scalars().all()
            return {name: sorted(map(repr, db.exec_driver_sql(f'SELECT * FROM "{name}"').all())) for name in names}


    def unlisted_recipes(self, key):
        """Recipes a stored reply names without being erased when they are removed."""
        with self.app.state.engine.connect() as db:
            recipes = db.exec_driver_sql("SELECT id FROM recipes").scalars().all()
            stored = db.exec_driver_sql("SELECT response, about FROM operations WHERE operation_id = ?", (key,)).all()
        return [identity for response, about in stored for identity in recipes
                if identity in response and identity not in json.loads(about)]


@contextmanager
def locked(instance):
    """Another connection holds the write lock, as a long save or a backup would."""
    with closing(sqlite3.connect(instance.path, isolation_level=None)) as other:
        other.execute("BEGIN IMMEDIATE")
        yield
        other.execute("ROLLBACK")


@contextmanager
def impatient(engine):
    """Wait for a lock for 50 ms instead of 5 s."""
    def hurry(connection, record, proxy):
        connection.execute("PRAGMA busy_timeout=50")
    event.listen(engine, "checkout", hurry)
    try:
        yield
    finally:
        event.remove(engine, "checkout", hurry)


@contextmanager
def commits(engine):
    counted = []

    def count(connection):
        counted.append(connection)
    event.listen(engine, "commit", count)
    try:
        yield counted
    finally:
        event.remove(engine, "commit", count)


def waiting_update(base):
    """What an installation tells the app while an update waits."""
    folder = base / "updates"
    folder.mkdir()
    (folder / "shown.json").write_text(json.dumps({
        **dict.fromkeys(("updated_at", "looked_at", "running", "problem", "whats_new")), "holds_writes": False, "looks": True,
        "update": {"offer": OFFER, "changes_database": True, "can_install": True}}))
    return folder


@pytest.fixture
def installed(tmp_path, signed_up, monkeypatch):
    template, alice, bob = signed_up
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    path = tmp_path / "platform.sqlite"
    shutil.copy(template, path)
    app = create_app(path, "fixture-code", inference=PROVIDER, updates_folder=waiting_update(tmp_path))
    app.state.import_links.threads.size = 0  # A page read meanwhile would look like an effect of a retry.
    with TestClient(app) as first, TestClient(app) as second, TestClient(app) as guest:
        first.headers["Authorization"], second.headers["Authorization"] = alice["authorization"], bob["authorization"]
        for member in (first, second):
            member.get("/api/account")  # The first use on a new UTC day renews the sign-in, which is a write of its own.
        result = Installed(app, first, second, guest)
        result.remote = remote
        yield result
    app.state.engine.dispose()


@pytest.fixture(scope="module")
def spec(tmp_path_factory):
    """The app's own description, built once because every test reads it."""
    app = create_app(tmp_path_factory.mktemp("spec") / "platform.sqlite", "fixture-code")
    yield app.openapi()
    app.state.engine.dispose()


def fields_of(spec, route):
    """The JSON body of a write route as its properties, with shared definitions resolved."""
    method, path = route.split(" ")
    body = spec["paths"][path][method.lower()].get("requestBody", {}).get("content", {}).get("application/json")
    if not body:
        return {}
    return {name: resolve(spec, field) for name, field in resolve(spec, body["schema"]).get("properties", {}).items()}


def resolve(spec, schema):
    if "$ref" in schema:
        return spec["components"]["schemas"][schema["$ref"].split("/")[-1]]
    options = [option for option in schema.get("anyOf", []) if option.get("type") != "null"]
    return {**resolve(spec, options[0]), "default": schema.get("default")} if options else schema


def writes(spec):
    return {f"{method.upper()} {path}" for path, methods in spec["paths"].items()
            for method in methods if method != "get"}


def another(schema, value):
    """Some other valid value for a plain field."""
    if "enum" in schema:
        return next(option for option in schema["enum"] if option != value)
    kind = schema.get("type")
    if kind == "boolean":
        return not value
    if kind == "integer":
        return (value or 0) + 1
    if kind == "string" and "pattern" not in schema:
        return (value or "") + "x"
    raise AssertionError(f"Give another value for this field in the sample: {schema}")


def test_every_write_route_has_a_sample_or_a_reason(spec):
    routes = writes(spec)
    keyed = {route for route in routes if "operation_id" in fields_of(spec, route)}
    assert keyed - UNKEYED.keys() == SAMPLES.keys()
    assert routes - SAMPLES.keys() == UNKEYED.keys()


@pytest.mark.parametrize("route, kind", [*((route, None) for route in SAMPLES), *MORE_SAMPLES])
def test_retryable_write_contract(installed, spec, route, kind):
    build = MORE_SAMPLES[route, kind] if kind else SAMPLES[route]
    values, body, others = build(Kitchen(installed.alice, installed.remote))
    method, path = route.split(" ")
    url, body = path.format(**values), {"operation_id": "key", **body}
    start = installed.dump()

    assert installed.guest.request(method, url, json=body).status_code == 401
    if values:
        assert installed.bob.request(method, url, json=body).status_code == 404
    assert installed.dump() == start

    reserved = installed.alice.request(method, url, json={**body, "operation_id": "internal:key"})
    assert (reserved.status_code, reserved.json()["detail"]["message"]) == (422, "Reserved idempotency key")
    assert installed.dump() == start

    engine = installed.app.state.engine
    with impatient(engine), locked(installed):
        busy = installed.alice.request(method, url, json=body)
        assert (busy.status_code, busy.json()) == (503, BUSY)
    assert installed.dump() == start

    with commits(engine) as counted:
        first = installed.alice.request(method, url, json=body)
    assert first.is_success, first.text
    # More than one commit could save only a part.
    assert len(counted) == (2 if route in COMMITS_TWICE else 1)
    saved = installed.dump()
    assert saved != start
    unlisted = installed.unlisted_recipes("key")
    assert not unlisted or path in ID_ONLY or path.startswith("/api/imports/"), "List every recipe the reply names in `about`"

    retry = installed.alice.request(method, url, json=body)
    assert (retry.status_code, retry.json()) == (first.status_code, first.json())
    assert installed.dump() == saved

    accepted = {}
    for name, schema in fields_of(spec, route).items():
        if name == "operation_id":
            continue
        other = others[name] if name in others else another(schema, body.get(name, schema.get("default")))
        changed = installed.alice.request(method, url, json={**body, name: other})
        if changed.status_code != 409:
            accepted[name] = (changed.status_code, changed.text[:200])
    assert not accepted, "The key was reused with other input"
    assert installed.dump() == saved


def test_every_starting_point_has_a_code_or_a_reason(spec):
    found = {(route, name) for route in SAMPLES for name in fields_of(spec, route) if name in STARTING_POINTS}
    coded = {(route, name) for route, codes in STALE.items() for name in codes}
    assert found - NOT_STALE.keys() == coded
    assert found - coded == NOT_STALE.keys()


@pytest.mark.parametrize("route, name", [(route, name) for route, codes in STALE.items() for name in codes])
def test_a_stale_edit_is_refused_with_its_code(installed, route, name):
    values, body, _ = SAMPLES[route](Kitchen(installed.alice, installed.remote))
    method, path = route.split(" ")
    outdated = body[name] + 1 if isinstance(body[name], int) else "0" * 64
    start = installed.dump()

    refused = installed.alice.request(method, path.format(**values), json={
        "operation_id": "key", **body, name: outdated})

    assert refused.status_code == 409, refused.text
    detail = refused.json()["detail"]
    code = STALE[route][name]
    assert detail["code"] == code and detail["message"]
    if code == "recipe_changed":
        assert detail["current_revision"] == body[name]
    elif code == "import_changed":
        assert detail["current_draft_id"] == body[name]
    elif code == "import_link_changed":
        assert detail["current_job_id"] == body[name]
    elif code not in ("preview_changed", "import_task_changed", "proposal_changed"):
        assert detail["version"] == body.get("version")
    assert installed.dump() == start
