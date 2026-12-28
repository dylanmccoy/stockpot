"""P13A1b: the signed-in merge preview, with every record that names the retired food and one digest over all."""
from contextlib import closing
import itertools
import json
import shutil
import sqlite3

import pytest

from platform_app import food_redirects, merge_preview
from platform_app.persistence import encode
from platform_app.preference_subjects import subject_key
from tests.food_references import FOOD_ID
from tests.platform_fixtures import (cook_session, dish_of, installation, meal, measurement, platform, previewed,
                                     purge_preview, recipe)
from tests.test_platform_e07a import member
from tests.test_platform_e09b import split
from tests.test_platform_p07 import URL as PAGE, Remote
from tests.test_platform_p13a1a import HERBS, PRODUCE, Kitchen as Foods, only
from tests.test_platform_persistence_contract import dump

URL = "/api/foods/merges/preview"
# The table each kind of row is read from. A learned choice has none.
TABLES = {
    "food": "foods", "category": "food_categories", "alias": "food_aliases", "relationship": "food_relations",
    "setting": "stock_settings", "balance": "stock_balances", "default": "purchase_defaults",
    "accounting_unit": "measurement_preferences", "evidence": "measurement_evidence", "manual_preference": "learning_overrides",
    "learning_reset": "learning_resets", "grocery_list": "grocery_lists", "grocery_meal": "grocery_meals", "shopping_item": "shopping_items",
    "cooking_plan": "cook_plans", "meal": "meal_dishes", "recipe_revision": "revisions", "import_draft": "import_drafts",
    "engineering_conversion": "conversions", "prompt_exchange": "prompt_exchanges", "food_proposal": "food_proposals",
    "cook_review": "cook_reviews", "cook_session": "cook_sessions", "meal_cook_review": "meal_cook_reviews",
    "cook_record": "cook_records", "meal_cook_record": "meal_cook_records", "leftover_credit": "meal_cook_scopes",
    "stock_change": "stock_changes"}
COPIES = {"operations", "observations", "learning_runs", "owned_jobs", "revision_foods"}
# Which food stands for which, and how that came about, is not a record of either. The preview follows it.
IDENTITY = {"food_redirects", "food_merges", "food_merge_undos", "food_split_routes"}


class Kitchen(Foods):
    """The foods of P13A1a, with recipes, plans and cooks that name them."""

    def __init__(self, platform, name="alice", client=None):
        if client is None:
            super().__init__(platform, name)
        else:
            self.client, self.engine, self.path = client, platform.app.state.engine, platform.path
            me = self.query("SELECT id,household_id FROM users WHERE username=?", name)[0]
            self.actor, self.keys = {"id": me[0], "household_id": me[1]}, (f"{name}-{n}" for n in range(10_000))

    def ask(self, source, survivor, **decisions):
        return self.client.post(URL, json={"source_id": source, "survivor_id": survivor, "decisions": decisions})

    def preview(self, source, survivor, **decisions):
        response = self.ask(source, survivor, **decisions)
        assert response.status_code == 200, response.text
        return response.json()

    def put(self, url, body):
        response = self.client.put("/api" + url, json={"operation_id": next(self.keys), **body})
        assert response.is_success, response.text
        return response.json()

    def recipe(self, title, *foods, **changes):
        """A recipe with 100 g of each food. Give a dict for a whole choice."""
        choices = [food if isinstance(food, dict) else {
            "food": self.query("SELECT name FROM foods WHERE id=?", food)[0][0], "food_id": food,
            "amount": {"value": "100", "unit": "g"}} for food in foods]
        lines = [{"text": f"100 g {choice['food']}", "interpretation": {"requirements": [{"choices": [choice]}]}}
                 for choice in choices]
        return recipe(self.client, next(self.keys), {"title": title, "ingredients": lines, "steps": [{"text": "Mix."}], **changes})

    def selections(self, made, food):
        """The recipe's lines, each taken from this food by an explicit choice."""
        shown = self.client.get(f"/api/recipes/{made['id']}/cooking-plan").json()["selections"]
        return {line: {**chosen, "explicit": True, "stock_food_id": food} for line, chosen in shown.items()}

    def plan(self, made, food, version=0, scale="1"):
        return self.put(f"/recipes/{made['id']}/cooking-plan", {
            "base_revision": made["revision_id"], "version": version, "scale": scale, "checked": [], "component_choices": [],
            "selections": self.selections(made, food)})

    def shop(self, made, plan):
        return self.send(f"/recipes/{made['id']}/cooking-plan/groceries", {"version": plan["version"]})

    def review(self, made, plan):
        rows = self.client.get(f"/api/recipes/{made['id']}/cooking-plan").json()["stock_check"]["rows"]
        return self.send(f"/recipes/{made['id']}/cook-reviews", {
            "version": plan["version"], "base_revision": made["revision_id"],
            "choices": {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in rows}})

    def prefer(self, capability, subject, value):
        return self.send("/learning/override", {"capability": capability, "subject": subject, "value": value})

    def pack(self, food, size):
        return self.prefer("purchase.size", subject_key("purchase", food, "g", "", ""), size)

    def units(self, food, unit, activity="cooking"):
        return self.prefer("display.personal_units", subject_key("display", activity, "food", food), unit)

    def forget(self, capability, subject):
        return self.send("/learning/reset", {"capability": capability, "subject": subject})


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


def category(result, kind):
    return next((each for each in result["categories"] if each["kind"] == kind), {"rows": [], "marks": [], "row_count": 0})


def rows(result, kind):
    return category(result, kind)["rows"]


def kinds(result):
    return [each["kind"] for each in result["categories"]]


def marks(result):
    return {(each["kind"], mark["ref"]): mark["mark"] for each in result["categories"] for mark in each["marks"]}


def changed(before, after):
    """The rows a refresh would name: new, gone or with another mark."""
    old, new = marks(before), marks(after)
    return sorted(place for place in old.keys() | new.keys() if old.get(place) != new.get(place))


def conflicts(result, kind):
    return [conflict for conflict in result["conflicts"] if conflict["kind"] == kind]


def secret(result):
    """Everything the reply says about other members."""
    return [row for each in result["categories"] for row in each["rows"] if row.get("private")]


# Stock and the pair


def test_the_preview_adds_balances(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    result = kitchen.preview(a, b)
    bucket = only(result["buckets"])
    assert {(each["food_id"], each["value"]) for each in bucket["amounts"]} == {(a, "100"), (b, "150")}
    assert (bucket["active"], bucket["unit"]) == ("250", "g")
    assert (result["source"]["id"], result["survivor"]["id"], result["confirmable"]) == (a, b, True)
    assert {(row["key"]["food_id"], row["version"], row["treatment"]) for row in rows(result, "balance")} == {
        (a, 1, "move"), (b, 1, "keep")}
    with kitchen.engine.connect() as connection:
        stored = connection.exec_driver_sql("SELECT food_id,value FROM stock_balances").all()
    assert set(stored) == {(a, "100"), (b, "150")}


def test_the_bunch_stays_separate(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    kitchen.stock(a, "1", "bunch")
    assert {each["unit"]: each["active"] for each in kitchen.preview(a, b)["buckets"]} == {"g": "250", "bunch": "1"}


def test_both_evidence_sources_are_listed(kitchen):
    a, b = kitchen.pair()
    for food, name, source in ((a, "Scallions A", "kitchen scale"), (b, "Scallions B", "shop label")):
        measurement(kitchen.client, {"id": food, "name": name}, source, source=source)
    found = rows(kitchen.preview(a, b), "evidence")
    assert [(row["record"]["source"], row["group"], row["treatment"]) for row in found] == [
        ("kitchen scale", "immutable", "resolve"), ("shop label", "immutable", "keep")]


def test_pack_sizes_need_a_decision(kitchen):
    a, b = kitchen.pair()
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    result = kitchen.preview(a, b)
    conflict = only(result["conflicts"])
    assert (conflict["kind"], conflict["allowed"], conflict["decision"], result["confirmable"]) == (
        "default", ["keep", "redirect"], None, False)
    assert {row["ref"] for row in conflict["rows"]} == {row["ref"] for row in rows(result, "default")}
    decided = kitchen.preview(a, b, **{conflict["id"]: "redirect"})
    assert decided["confirmable"]
    assert {row["record"]["size"]: row["treatment"] for row in rows(decided, "default")} == {"50": "move", "75": "retire"}


def test_a_new_self_link_is_flagged(kitchen):
    a, b = kitchen.pair()
    relation = kitchen.relate(a, b)
    conflict = only(kitchen.preview(a, b)["conflicts"])
    assert (conflict["kind"], conflict["allowed"], conflict["rows"]) == (
        "self_link", ["retire"], [{"kind": "relationship", "ref": relation}])


def test_a_count_is_asked_only_where_tracked(kitchen):
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B")
    kitchen.present(a, "low")
    kitchen.stock(b, "150")
    kitchen.track(b, "untracked")
    kitchen.track(b, "quantity")
    found = {each["unit"]: each for each in kitchen.preview(a, b, category="keep")["buckets"]}
    assert (found["g"]["needs_count"], found["g"]["in_use"], found["g"]["stale"]) == (True, True, "150")
    assert (found["presence"]["in_use"], found["presence"]["stale"]) == (False, "low")


def test_no_offered_decision_drops_a_balance(kitchen):
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B")
    kitchen.track(a, "quantity")
    for food, amount in ((a, "100"), (b, "150")):
        kitchen.stock(food, amount)
        kitchen.default(food, amount)
        kitchen.pack(food, amount)
    kitchen.relate(a, b)
    offered = kitchen.preview(a, b)["conflicts"]
    assert len(offered) == 5
    for place in range(2):
        chosen = {conflict["id"]: conflict["allowed"][min(place, len(conflict["allowed"]) - 1)] for conflict in offered}
        result = kitchen.preview(a, b, **chosen)
        assert result["confirmable"]
        assert {row["treatment"] for row in rows(result, "balance")} == {"move", "keep"}
        assert sorted(each["value"] for each in only(result["buckets"])["amounts"]) == ["100", "150"]


def test_both_kinds_of_relationship_are_shown(kitchen):
    a, b = kitchen.pair()
    leek = kitchen.food("Wild leek")
    ratio = {"quantity_factor": "1", "requested_unit": "g", "substitute_unit": "g"}
    satisfies, replaces = kitchen.relate(a, leek), kitchen.relate(b, leek, "substitute", **ratio)
    result = kitchen.preview(a, b)
    assert {row["id"]: (row["name"], row["treatment"]) for row in rows(result, "relationship")} == {
        satisfies: ("Scallions A satisfies Wild leek", "move"), replaces: ("Scallions B can replace Wild leek", "keep")}
    assert result["conflicts"] == []


def test_the_route_follows_redirects(kitchen, monkeypatch):
    a, b, c, d = (kitchen.food("Scallions " + letter) for letter in "ABCD")
    kitchen.stock(c, "100")
    kitchen.stock(d, "150")
    monkeypatch.setattr(food_redirects, "saved", lambda connection, household: {a: b, b: c})
    result = kitchen.preview(a, d)
    assert (result["source"]["requested"]["id"], result["source"]["id"], result["survivor"]["id"]) == (a, c, d)
    assert only(result["buckets"])["active"] == "250"


def test_equal_foods_are_refused(kitchen, monkeypatch):
    a, b = kitchen.pair()
    answer = {"code": "invalid_request", "message": "Choose two different foods. These are already the same one."}
    refused = kitchen.ask(a, a)
    assert (refused.status_code, refused.json()["detail"]) == (422, answer)
    monkeypatch.setattr(food_redirects, "saved", lambda connection, household: {a: b})
    refused = kitchen.ask(a, b)
    assert (refused.status_code, refused.json()["detail"]) == (422, answer)


def test_a_redirect_loop_is_refused_by_the_route(kitchen, monkeypatch):
    a, b, c = (kitchen.food("Scallions " + letter) for letter in "ABC")
    monkeypatch.setattr(food_redirects, "saved", lambda connection, household: {a: b, b: a})
    for pair in ((a, c), (c, a)):
        refused = kitchen.ask(*pair)
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "blocked")


def test_a_foreign_food_shows_nothing(platform, monkeypatch):
    alice, bob = Kitchen(platform), Kitchen(platform, "bob")
    a, b = alice.pair()
    foreign = bob.food("Secret truffle")
    bob.stock(foreign, "999")
    bob.recipe("Hidden", foreign)
    unknown = alice.ask(a, "food:missing")
    for pair in ((foreign, b), (a, foreign)):
        refused = alice.ask(*pair)
        assert (refused.status_code, refused.json()) == (404, unknown.json()), "It must look like one that does not exist"
    monkeypatch.setattr(food_redirects, "saved", lambda connection, household: {a: foreign})
    assert alice.ask(a, b).json() == unknown.json()
    monkeypatch.undo()
    curated = "food:green-onion"
    bob.stock(curated, "998")
    bob.recipe("Hidden stew", curated)
    bob.pack(curated, "997")
    bob.plan(bob.recipe("Hidden pie", curated), curated)
    before = alice.preview(curated, a)
    assert not [word for word in ("Hidden", '"998"', '"997"', "private") if word in json.dumps(before)]
    bob.recipe("Hidden cake", curated)
    assert alice.preview(curated, a) == before


def test_a_signed_out_preview_is_refused(platform):
    assert platform.client().post(URL, json={"source_id": "a", "survivor_id": "b"}).status_code == 401


def test_an_invalid_request_is_refused(kitchen):
    a, b = kitchen.pair()
    pair = {"source_id": a, "survivor_id": b}
    for body in ({"source_id": a}, {"survivor_id": b}, {**pair, "source_id": ""}, {**pair, "extra": 1},
                 {**pair, "operation_id": "key"}, {**pair, "decisions": {"form": "merge"}}, {**pair, "decisions": {"form": "keep"}},
                 {**pair, "decisions": None}):
        assert kitchen.client.post(URL, json=body).status_code == 422, body
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    asked = only(kitchen.preview(a, b)["conflicts"])["id"]
    assert kitchen.ask(a, b, **{asked: "retire"}).status_code == 422
    assert kitchen.client.post(URL, json=pair).status_code == 200


# Every record


@pytest.fixture(scope="module")
def everything(tmp_path_factory):
    """One household with one record of every kind that names the retired food."""
    path = tmp_path_factory.mktemp("everything") / "platform.sqlite"
    remote = Remote()
    with pytest.MonkeyPatch.context() as patch, installation(path) as instance:
        patch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
        k = Kitchen(instance)
        a, b = k.food("Scallions A"), k.food("Scallions B", HERBS)
        leek = k.food("Wild leek")
        k.send(f"/catalog/foods/{a}/aliases", {"name": "Salad onion"})
        relation = k.relate(a, leek)
        k.track(a, "quantity")
        k.stock(a, "5000")
        k.default(a, "50")
        k.count_in(a, "Scallions A", "g")
        measurement(k.client, {"id": a, "name": "Scallions A"}, "measured")
        k.pack(a, "60")
        k.prefer("food.choice", leek, a)
        k.forget("food.choice", a)
        lines = {"food": "Scallions A", "food_id": a, "amount": {"value": "100", "unit": "g"},
                 "satisfaction": {"requested_food": "Wild leek", "relation_id": relation}}
        soup = k.recipe("Soup", lines)
        plan = k.plan(soup, a, scale="100")
        k.shop(soup, plan)
        reviewed = k.review(soup, plan)
        k.send("/cook-records", {"review_id": reviewed["id"], "deduct": False})
        k.review(soup, plan)
        dish = dish_of(soup, id="soup", selections=k.selections(soup, a), factor="100")
        meal(k.client, [{**dish, "id": None}], "dinner")
        shown = previewed(k.client, [dish])
        k.send("/meals/groceries", shown)
        k.send("/shopping-list/items", {"items": [{"name": "For the salad", "food_id": a}]})
        # A dish and its linked batch. The batch is recorded alone, and what was kept goes to the retired food.
        child = k.recipe("Sauce", a, outputs=[{"label": "Sauce", "yield": {"amount": "400", "unit": "g"}}])
        output = child["document"]["outputs"][0]
        parent = k.recipe("Pasta", a, components=[{"label": "Sauce", "recipe_id": child["id"], "revision_id": child["revision_id"],
                                                   "output_id": output["id"], "amount": "100", "unit": "g"}])
        started = cook_session(k.client, [dish_of(parent, id="pasta")], "cook")
        url = f"/cook-sessions/{started['id']}"
        scopes = k.client.get("/api" + url).json()["snapshot"]["scopes"]
        batch = next(scope["scope_id"] for scope in scopes if scope["batch_id"])
        part = k.send(url + "/cook-reviews", {"version": 1, "scope_ids": [batch]})
        k.send(url + "/complete", {"version": 1, "review_id": part["id"], "deduct": True, "edits": [], "outputs": [
            split(batch, made="400", used="100", kept="300", credit={"food_id": a})]})
        k.send(url + "/cook-reviews", {"version": 2})
        # An open import, conversion, exchange and proposal.
        draft = k.send("/imports/url", {"url": PAGE})
        document = {**draft["document"], "ingredients": [{"text": "100 g scallions", "interpretation": {
            "requirements": [{"choices": [{"food": "Scallions A", "food_id": a}]}]}}]}
        k.put(f"/imports/{draft['id']}", {"draft_id": draft["draft_id"], "document": document})
        k.send(f"/recipes/{soup['id']}/engineering-conversions", {"base_revision": soup["revision_id"], "document": soup["document"]})
        exchange = k.send(f"/recipes/{soup['id']}/prompt-exchanges", {})
        exported = json.loads(k.client.get(f"/api/recipes/{soup['id']}/export?format=json").json()["content"])
        answered = k.client.post(f"/api/prompt-exchanges/{exchange['id']}/validate", json={
            "format": "json", "response": json.dumps({**exported, "title": "Stew"})})
        assert answered.is_success, answered.text
        plain = recipe(k.client, "plain", {"title": "Salad", "ingredients": [{"text": "1 scallions a"}]})
        k.send(f"/recipes/{plain['id']}/food-proposals", {
            "base_revision": plain["revision_id"], "ingredient_id": plain["document"]["ingredients"][0]["id"],
            "choice": None, "rank": False})
        # The same deliberate choice teaches a preference.
        for _ in range(4):
            k.count_in(a, "Scallions A", "kg", state="chopped")
        yield k, a, b


def test_every_reference_is_listed_and_covered(everything, tmp_path):
    """One record of each kind has an ID or key, a version or hash and a treatment. Changing any one changes the digest."""
    k, a, b = everything
    result = k.preview(a, b)
    assert kinds(result) == list(merge_preview.KINDS)
    assert set(TABLES) | {"learned_preference"} == set(merge_preview.KINDS)
    # Every table that the persistence contract knows to hold a food ID is one of them.
    assert FOOD_ID.keys() - COPIES - IDENTITY == set(TABLES.values()) - {"food_categories", "meal_cook_scopes"}
    for each in result["categories"]:
        for row in each["rows"]:
            assert ("id" in row) != ("key" in row) and ("version" in row) != ("hash" in row), row
            assert row["ref"] and row["mark"] and row["treatment"] and row["name"], row
            assert row["group"] in ("editable", "pinned", "immutable")
    # Change one row of each kind behind the application's back, and look at the preview again.
    columns = {
        "food": "category_id='category:pantry'", "category": "name='Greens'", "alias": "name='Bulb'", "relationship": "note='Changed'",
        "setting": "version=version+1", "balance": "version=version+1", "default": "version=version+1", "accounting_unit": "unit='kg'",
        "evidence": "payload=json_set(payload,'$.source','other')", "manual_preference": "value='61'",
        "learning_reset": "cutoff=cutoff+1", "grocery_list": "version=version+1", "shopping_item": "version=version+1", "cooking_plan": "version=version+1",
        "engineering_conversion": "version=version+1", "prompt_exchange": "state='approved'", "cook_session": "version=version+1"}
    texts = {"recipe_revision": "document", "import_draft": "document", "food_proposal": "frozen", "cook_review": "snapshot",
             "meal_cook_review": "review", "cook_record": "result", "meal_cook_record": "result"}
    # What stands for a record that has no version of its own.
    others = {"meal": "UPDATE meals SET version=version+1", "grocery_meal": "UPDATE grocery_lists SET version=version+1",
              "leftover_credit": "UPDATE meal_cook_scopes SET scope_id='other' WHERE credit_change_id IS NOT NULL",
              "stock_change": "UPDATE stock_changes SET reason='other'",
              "learned_preference": "UPDATE observations SET envelope=json_set(envelope,'$.result','oz') WHERE envelope LIKE '%chopped%'"}
    for kind in merge_preview.KINDS:
        path = tmp_path / f"{kind}.sqlite"
        shutil.copy(k.path, path)
        with closing(sqlite3.connect(path)) as db:
            for trigger, in db.execute("SELECT name FROM sqlite_schema WHERE type='trigger'").fetchall():
                db.execute(f'DROP TRIGGER "{trigger}"')
            if kind in others:
                assert db.execute(others[kind]).rowcount, kind
            else:
                table = TABLES[kind]
                assignment = columns.get(kind) or f"{texts[kind]}=json_set({texts[kind]},'$.changed','yes')"
                where = {"food": f" WHERE id='{a}'", "category": f" WHERE id='{PRODUCE}'",
                         "alias": f" WHERE food_id='{a}'", "relationship": f" WHERE source_id='{a}'",
                         "manual_preference": " WHERE capability='purchase.size'"}.get(kind, "")
                assert db.execute(f"UPDATE {table} SET {assignment}{where}").rowcount, kind
            db.commit()
        after = _read(path, k, a, b)
        assert after["preview_digest"] != result["preview_digest"], kind
        assert kind in {found for found, _ in changed(result, after)}, kind


def _read(path, k, *pair):
    """The preview from a file whose rows were changed by hand, so its schema no longer matches."""
    from sqlalchemy import create_engine
    engine = create_engine(f"sqlite:///{path}")
    try:
        with engine.connect() as connection:
            return merge_preview.preview(connection, k.actor, merge_preview.Preview(source_id=pair[0], survivor_id=pair[1]))
    finally:
        engine.dispose()


def test_kept_copies_are_named(everything):
    k, a, b = everything
    assert k.preview(a, b)["not_listed"] == ["saved_replies", "observations", "learning_runs", "background_jobs"]


def test_open_lists_and_plans_show_their_foods(everything):
    k, a, b = everything
    result = k.preview(a, b)
    for kind in ("grocery_list", "cooking_plan", "meal"):
        for row in rows(result, kind):
            assert (row["group"], row["treatment"]) == ("editable", "resolve") and row["version"]
            assert a in {use["id"] for use in row["uses"]}
    assert {row["name"] for row in rows(result, "grocery_list")} == {"Soup", "Meal"}
    assert {(use["field"], use["wording"]) for row in rows(result, "grocery_list") for use in row["uses"]} >= {("food_id", "Scallions A")}
    plan = only(rows(result, "cooking_plan"))
    assert plan["name"] == "Soup" and {use["field"] for use in plan["uses"]} == {"stock_food_id"}


def test_revisions_and_cook_sessions_are_pinned(everything):
    k, a, b = everything
    result = k.preview(a, b)
    for kind in ("recipe_revision", "cook_session", "grocery_meal", "meal_cook_review", "food_proposal"):
        assert {(row["group"], row["treatment"]) for row in rows(result, kind)} == {("pinned", "resolve")}, kind
    assert {row["name"] for row in rows(result, "recipe_revision")} == {
        f"{title} · revision 1 · current" for title in ("Soup", "Sauce", "Pasta")}


def test_history_and_closed_records_are_immutable(platform, monkeypatch):
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    k = Kitchen(platform)
    a, b = k.pair()
    k.stock(a, "1000")
    soup = k.recipe("Soup", a)
    url = f"/recipes/{soup['id']}"
    started = cook_session(k.client, [dish_of(soup, id="soup")])
    converted = k.send(url + "/engineering-conversions", {"base_revision": soup["revision_id"], "document": soup["document"]})
    plain = recipe(k.client, "plain", {"title": "Salad", "ingredients": [{"text": "1 scallions a"}]})
    proposed = k.send(f"/recipes/{plain['id']}/food-proposals", {
        "base_revision": plain["revision_id"], "ingredient_id": plain["document"]["ingredients"][0]["id"], "choice": None, "rank": False})
    exchange = k.send(url + "/prompt-exchanges", {})
    exported = json.loads(k.client.get(f"/api{url}/export?format=json").json()["content"])
    k.client.post(f"/api/prompt-exchanges/{exchange['id']}/validate", json={"format": "json", "response": json.dumps(exported)})
    draft = k.send("/imports/url", {"url": PAGE})
    edited = k.put(f"/imports/{draft['id']}", {"draft_id": draft["draft_id"], "document": {**draft["document"], "ingredients": [
        {"text": "scallions", "interpretation": {"requirements": [{"choices": [{"food": "Scallions A", "food_id": a}]}]}}]}})
    open_ones = {"cook_session": "pinned", "engineering_conversion": "editable", "food_proposal": "pinned",
                 "prompt_exchange": "editable", "import_draft": "editable"}
    before = k.preview(a, b)
    assert {kind: only(rows(before, kind))["group"] for kind in open_ones} == open_ones
    # The pasted answer names foods by its own fields, so rejecting must not lose the reference.
    k.send(f"/cook-sessions/{started['id']}/abandon", {"version": 1})
    k.send(f"/engineering-conversions/{converted['id']}/reject", {"version": converted["version"]})
    k.send(f"/food-proposals/{proposed['id']}/cancel", {})
    k.send(f"/prompt-exchanges/{exchange['id']}/approve", {})
    k.send(f"/imports/{draft['id']}/reject", {"draft_id": edited["draft_id"]})
    after = k.preview(a, b)
    for kind in open_ones:
        assert {(row["group"], row["treatment"]) for row in rows(after, kind)} == {("immutable", "unchanged")}, kind
    assert open_ones.keys() <= {kind for kind, _ in changed(before, after)}


def test_partial_records_and_credits_are_immutable(everything):
    k, a, b = everything
    result = k.preview(a, b)
    for kind in ("cook_record", "meal_cook_record", "leftover_credit", "stock_change"):
        assert {(row["group"], row["treatment"]) for row in rows(result, kind)} == {("immutable", "unchanged")}, kind
    assert only(rows(result, "leftover_credit"))["key"].keys() == {"cook_session_id", "scope_id"}
    assert {row["group"] for row in rows(result, "cook_review")} == {"pinned", "immutable"}


def test_a_purchase_changes_the_digest(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "100")
    before = kitchen.preview(a, b)
    kitchen.send("/stock/change", {"food_id": a, "action": "add", "version": 1, "amount": "50", "unit": "g", "reason": "Bought"})
    after = kitchen.preview(a, b)
    assert before["preview_digest"] != after["preview_digest"]
    assert ("balance", encode({"food_id": a, "unit": "g", "state": "", "basis": ""})) in changed(before, after)
    assert {kind for kind, _ in changed(before, after)} == {"balance", "stock_change"}


def test_a_partial_cook_changes_the_digest(kitchen):
    k = kitchen
    a, b = k.pair()
    k.stock(a, "1000")
    soup, stew = k.recipe("Soup", a), k.recipe("Stew", a)
    started = cook_session(k.client, [dish_of(soup, id="soup"), dish_of(stew, id="stew")])
    url = f"/cook-sessions/{started['id']}"
    review = k.send(url + "/cook-reviews", {"version": 1, "scope_ids": ["soup"]})
    before = k.preview(a, b)
    done = k.send(url + "/complete", {"version": 1, "review_id": review["id"], "deduct": True, "edits": []})
    after = k.preview(a, b)
    assert done["state"] == "active" and before["preview_digest"] != after["preview_digest"]
    named = changed(before, after)
    assert ("meal_cook_record", done["cook_record"]["id"]) in named and ("cook_session", started["id"]) in named
    assert only(rows(after, "meal_cook_record"))["group"] == "immutable"


def test_a_decision_changes_the_digest(kitchen):
    a, b = kitchen.pair()
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    asked = only(kitchen.preview(a, b)["conflicts"])["id"]
    digests = [kitchen.preview(a, b, **chosen)["preview_digest"] for chosen in ({}, {asked: "keep"}, {asked: "redirect"})]
    assert len(set(digests)) == 3


def test_equal_inputs_give_an_equal_digest(everything):
    k, a, b = everything
    first = k.preview(a, b)
    assert k.preview(a, b) == first
    assert k.preview(b, a)["preview_digest"] != first["preview_digest"]
    assert (first["source"]["id"], first["survivor"]["id"]) == (a, b)
    with installation(k.path) as again:
        client = again.login()
        body = {"source_id": a, "survivor_id": b}
        assert client.post(URL, json=body).json()["preview_digest"] == first["preview_digest"]


def test_a_preview_writes_nothing(everything):
    k, a, b = everything
    k.preview(a, b)  # The first use on a new UTC day renews the sign-in, which is a write of its own.
    before = dump(k.path)
    offered = k.preview(a, b)["conflicts"]
    assert offered
    k.preview(a, b, **{conflict["id"]: conflict["allowed"][-1] for conflict in offered if conflict["allowed"]})
    k.ask(a, a)
    after = dump(k.path)
    assert {table for table in before if before[table] != after[table]} == set()
    assert before["operations"] and before["observations"] and before["stock_balances"]


def test_records_of_the_survivor_alone_are_left_out(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(b, "10")
    soup = kitchen.recipe("Soup", b)
    kitchen.shop(soup, kitchen.plan(soup, b))
    meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, b))])
    cook_session(kitchen.client, [dish_of(soup, id="soup")])
    assert set(kinds(kitchen.preview(a, b))) == {"food", "category", "balance"}
    assert {"grocery_list", "cooking_plan", "meal", "recipe_revision", "cook_session"} <= set(kinds(kitchen.preview(b, a)))


def test_a_longer_id_is_another_food(kitchen):
    powder = "food:garlic-powder"
    made = kitchen.recipe("Rub", powder)
    kitchen.plan(made, powder)
    mine = kitchen.food("My garlic")
    assert "recipe_revision" not in kinds(kitchen.preview("food:garlic", mine))
    assert "cooking_plan" not in kinds(kitchen.preview("food:garlic", mine))
    assert "recipe_revision" in kinds(kitchen.preview(powder, mine))


def test_wording_is_never_an_id(kitchen):
    a, b = kitchen.pair()
    recipe(kitchen.client, "odd", {"title": a, "ingredients": [{"text": a}], "steps": [{"text": a}]})
    assert "recipe_revision" not in kinds(kitchen.preview(a, b))


def test_a_recipe_naming_only_a_relationship_is_listed(kitchen):
    a, b = kitchen.pair()
    leek = kitchen.food("Wild leek")
    relation = kitchen.relate(leek, a)
    made = kitchen.recipe("Soup", {"food": "Wild leek", "food_id": leek, "amount": {"value": "100", "unit": "g"},
                                   "satisfaction": {"requested_food": "Scallions A", "relation_id": relation}})
    row = only(rows(kitchen.preview(a, b), "recipe_revision"))
    assert row["id"] == made["revision_id"]
    assert [(use["field"], use["id"]) for use in row["uses"]] == [("relation_id", relation)]


def test_a_removed_recipe_never_appears(platform, monkeypatch):
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    k = Kitchen(platform)
    a, b = k.pair()

    def with_food(draft):
        return k.put(f"/imports/{draft['id']}", {"draft_id": draft["draft_id"], "document": {
            **draft["document"], "title": "Secret cake", "ingredients": [{"text": "Hush scallions", "interpretation": {
                "requirements": [{"choices": [{"food": "Scallions A", "food_id": a}]}]}}]}})

    first = with_food(k.send("/imports/url", {"url": PAGE}))
    saved = k.send(f"/imports/{first['id']}/approve", {"draft_id": first["draft_id"]})
    made = k.client.get(f"/api/recipes/{saved['recipe_id']}").json()
    # A refresh that nobody approved keeps the same wording.
    remote.body = remote.body.replace(b"30", b"45")
    with_food(k.client.get("/api/imports/" + k.send(f"/recipes/{made['id']}/refresh", {})["import"]["id"]).json())
    assert "Secret cake" in {row["name"] for row in rows(k.preview(a, b), "import_draft")}
    k.send(f"/recipes/{made['id']}/archive", {"base_revision": made["revision_id"]})
    seen = purge_preview(k.client, f"/api/recipes/{made['id']}")
    k.send(f"/recipes/{made['id']}/purge", {"base_revision": made["revision_id"], "preview_digest": seen["preview_digest"]})
    result = k.preview(a, b)
    found = rows(result, "import_draft")
    assert len(found) == 2 and all(row["id"] and row["hash"] and row["name"] is None for row in found)
    assert "recipe_revision" not in kinds(result)
    assert not [word for word in ("Secret", "Hush", "Bake") if word in json.dumps(result)]


# Preferences


def test_manual_and_learned_choices_are_apart(everything):
    k, a, b = everything
    result = k.preview(a, b)
    manual, learned = rows(result, "manual_preference"), rows(result, "learned_preference")
    assert {(row["record"]["capability"], row["record"]["value"]) for row in manual} == {("purchase.size", "60"), ("food.choice", a)}
    assert all(row["group"] == "editable" for row in manual)
    found = only([row for row in learned if row["record"]["subject"] == subject_key("accounting", "id:" + a, "chopped", "purchase")])
    assert (found["record"]["value"], found["treatment"]) == ("kg", "recompute")


def test_differing_manual_choices_need_a_decision(kitchen):
    a, b = kitchen.pair()
    leek = kitchen.food("Wild leek")
    kitchen.pack(a, "50")
    kitchen.pack(b, "75")
    for food, unit in ((a, "g"), (b, "kg")):
        kitchen.units(food, unit)
        kitchen.prefer("measurement.accounting", subject_key("accounting", "id:" + food, "", "purchase"), unit)
    kitchen.relate(leek, a)
    kitchen.prefer("food.choice", a, leek)
    kitchen.prefer("food.choice", b, b)
    # Equal choices, one of them written differently, need no answer.
    kitchen.units(a, "ml", "shopping")
    kitchen.units(b, "ml", "shopping")
    result = kitchen.preview(a, b)
    found = conflicts(result, "manual_preference")
    assert {json.loads(each["id"].split(":", 1)[1])[1] for each in found} == {
        "purchase.size", "display.personal_units", "measurement.accounting", "food.choice"} and len(found) == 4
    assert all(each["allowed"] == ["keep", "redirect"] for each in found) and not result["confirmable"]
    decided = kitchen.preview(a, b, **{each["id"]: "redirect" for each in found})
    assert decided["confirmable"]
    sizes = {row["record"]["value"]: row["treatment"] for row in rows(decided, "manual_preference")
             if row["record"]["capability"] == "purchase.size"}
    assert sizes == {"50": "move", "75": "retire"}


def test_a_saved_value_replaces_a_manual_one(kitchen):
    a, b = kitchen.pair()
    kitchen.default(a, "50")
    kitchen.pack(b, "75")
    kitchen.count_in(a, "Scallions A", "g")
    kitchen.prefer("measurement.accounting", subject_key("accounting", "id:" + b, "", "purchase"), "kg")
    result = kitchen.preview(a, b)
    assert result["conflicts"] == []
    assert {row["record"]["value"]: row["treatment"] for row in rows(result, "manual_preference")} == {
        "75": "outranked", "kg": "outranked"}
    assert only(rows(result, "default"))["treatment"] == "move"


def test_a_category_setting_can_be_unused(kitchen):
    a, b = kitchen.pair()
    kitchen.track(PRODUCE, "always", "category")
    assert only(rows(kitchen.preview(a, b), "setting"))["treatment"] == "keep"
    kitchen.track(b, "quantity")
    found = {row["key"]["scope"]: row for row in rows(kitchen.preview(a, b), "setting")}
    assert found["category"]["treatment"] == "outranked"
    assert found["food"]["treatment"] == "keep"


# Other members


@pytest.fixture
def pair(platform):
    """Alice asks. Mia is another member of the household."""
    alice = Kitchen(platform)
    return alice, Kitchen(platform, "mia", member(platform))


def test_another_members_rows_stay_private(pair):
    alice, mia = pair
    a, b = alice.pair()
    alice.stock(a, "5000")
    soup = mia.recipe("Soup", a)
    plan = mia.plan(soup, a, scale="100")
    listed = mia.shop(soup, plan)
    reviewed = mia.review(soup, plan)
    mia.units(a, "kg")
    mia.forget("food.choice", a)
    result = alice.preview(a, b)
    hidden = secret(result)
    assert {row["kind"]: (row["group"], row["treatment"]) for row in hidden} == {
        "grocery_list": ("editable", "resolve"), "cooking_plan": ("editable", "resolve"), "cook_review": ("pinned", "resolve"),
        "manual_preference": ("editable", "move"), "learning_reset": ("editable", "resolve")}
    assert all(row.keys() == {"kind", "group", "treatment", "private", "ref", "mark"} for row in hidden)
    assert all(mark["name"] is None for kind in ("grocery_list", "cooking_plan", "cook_review")
               for mark in category(result, kind)["marks"])
    text = json.dumps([each for each in result["categories"] if any(row.get("private") for row in each["rows"])])
    for word in (soup["id"], "Soup", "Scallions", a, "mia", mia.actor["id"], listed["id"], reviewed["id"], str(plan["version"])):
        assert word not in text, word
    # Mia reads her own in full.
    mine = mia.preview(a, b)
    assert secret(mine) == [] and only(rows(mine, "cooking_plan"))["name"] == "Soup"
    # Recorded, the review belongs to the household. A meal's list always did.
    mia.send("/cook-records", {"review_id": reviewed["id"], "deduct": False})
    mia.send("/meals/groceries", previewed(mia.client, [dish_of(soup, id="soup", factor="100")]))
    shared = alice.preview(a, b)
    assert only(rows(shared, "cook_review"))["id"] == reviewed["id"]
    assert [row["name"] for row in rows(shared, "grocery_list") if not row.get("private")] == ["Meal"]


def test_another_member_keeps_their_choice(pair):
    alice, mia = pair
    a, b = alice.pair()
    mia.units(a, "g")
    only_retired = alice.preview(a, b)
    assert only(rows(only_retired, "manual_preference"))["treatment"] == "move"
    mia.units(b, "kg")
    both = alice.preview(a, b)
    assert only(rows(both, "manual_preference"))["treatment"] == "retire", "The one for the surviving food stays"
    assert both["conflicts"] == [] and both["confirmable"]
    assert conflicts(mia.preview(a, b), "manual_preference"), "Only Mia is asked"


def without_marks(result):
    text = json.loads(json.dumps(result))
    for each in text["categories"]:
        for row in [*each["rows"], *each["marks"]]:
            row.pop("mark")
    return {**text, "preview_digest": None}


def test_a_private_value_changes_only_its_mark(pair):
    alice, mia = pair
    a, b = alice.pair()
    leek = alice.food("Wild leek")
    alice.relate(a, leek)
    for food, first, second in ((a, "g", "kg"), (b, "kg", "g")):
        mia.units(food, first)
        before = alice.preview(a, b)
        mia.units(food, second)
        after = alice.preview(a, b)
        assert without_marks(before) == without_marks(after)
        assert (before["preview_digest"] != after["preview_digest"]) == (food == a)
    # Equal and different choices look alike, and so does a choice for a third food that picks the retired one.
    mia.units(a, "g")
    equal = without_marks(alice.preview(a, b))
    mia.units(a, "oz")
    assert without_marks(alice.preview(a, b)) == equal
    mia.prefer("food.choice", leek, a)
    kept = [row for row in rows(alice.preview(a, b), "manual_preference") if row["treatment"] == "move"]
    assert only(kept).keys() == {"kind", "group", "treatment", "private", "ref", "mark"}


def test_a_private_mark_cannot_be_guessed(platform, pair):
    alice, mia = pair
    zoe = Kitchen(platform, "zoe", member(platform, "zoe"))
    a, b = alice.pair()
    for cook in (mia, zoe):
        cook.units(a, "g")
    found = rows(alice.preview(a, b), "manual_preference")
    assert len(found) == 2
    assert len({row["ref"] for row in found}) == len({row["mark"] for row in found}) == 2


def test_private_rows_cannot_be_joined_across_pairs(pair):
    alice, mia = pair
    a, b = alice.pair()
    c = alice.food("Wild leek")
    soup = mia.recipe("Soup", a, c)
    shown = mia.client.get(f"/api/recipes/{soup['id']}/cooking-plan").json()["selections"]
    chosen = {line: {**each, "explicit": True, "stock_food_id": food} for (line, each), food in zip(shown.items(), (a, c))}
    mia.put(f"/recipes/{soup['id']}/cooking-plan", {"base_revision": soup["revision_id"], "version": 0, "scale": "1",
                                                   "checked": [], "component_choices": [], "selections": chosen})
    found = [only(rows(alice.preview(*foods), "cooking_plan")) for foods in ((a, b), (c, b), (a, c))]
    assert len({row["ref"] for row in found}) == len({row["mark"] for row in found}) == 3
    # A choice for the surviving food alone is not listed, so a count cannot link the two.
    mia.units(b, "g")
    assert "manual_preference" not in kinds(alice.preview(a, b))
    # Alice's own come first and the hidden ones are in the order of their reference.
    alice.units(a, "g")
    for activity in ("cooking", "shopping", "inventory"):
        mia.units(a, "g", activity)
    listed = rows(alice.preview(a, b), "manual_preference")
    assert [bool(row.get("private")) for row in listed] == [False, True, True, True]
    assert [row["ref"] for row in listed[1:]] == sorted(row["ref"] for row in listed[1:])


# Long lists


def test_long_categories_are_cut_but_covered(kitchen):
    a, b = kitchen.pair()
    kitchen.stock(a, "1")
    for version in range(1, 51):
        kitchen.send("/stock/change", {"food_id": a, "action": "add", "version": version, "amount": "1", "unit": "g", "reason": "More"})
    before = kitchen.preview(a, b)
    found = category(before, "stock_change")
    assert (len(found["rows"]), found["row_count"], found["rows_truncated"], len(found["marks"])) == (50, 51, True, 51)
    cut = {mark["ref"] for mark in found["marks"]} - {row["ref"] for row in found["rows"]}
    with closing(sqlite3.connect(kitchen.path)) as db:
        db.execute("DROP TRIGGER immutable_stock_update")
        db.execute("UPDATE stock_changes SET reason='Another' WHERE id=?", (only(list(cut)),))
        db.commit()
    after = kitchen.preview(a, b)
    assert after["preview_digest"] != before["preview_digest"]
    assert changed(before, after) == [("stock_change", only(list(cut)))]
    assert next(mark["name"] for mark in category(after, "stock_change")["marks"] if mark["ref"] in cut)


def test_rows_in_a_conflict_are_never_cut(kitchen):
    a, b = kitchen.pair()
    for number in range(55):
        kitchen.default(a, "50", state=f"kind {number:02}")
    kitchen.default(b, "75", state="kind 54")
    result = kitchen.preview(a, b)
    found = category(result, "default")
    asked = {row["ref"] for conflict in result["conflicts"] for row in conflict["rows"]}
    assert len(asked) == 2 and asked <= {row["ref"] for row in found["rows"]}
    assert found["row_count"] == 56 and found["rows_truncated"] and len(found["rows"]) > 50


# Found by the attack pass


def test_a_replaced_measurement_is_listed(kitchen):
    a, b = kitchen.pair()
    food = {"id": a, "name": "Scallions A"}
    before = measurement(kitchen.client, food, "old", source="old scale")
    listed = kitchen.preview(a, b)
    measurement(kitchen.client, food, "new", source="new scale", supersedes=before["id"])
    after = kitchen.preview(a, b)
    assert [(row["record"]["source"], row["treatment"]) for row in rows(after, "evidence")] == [
        ("old scale", "unchanged"), ("new scale", "resolve")]
    assert ("evidence", before["id"]) in changed(listed, after)


def test_keeping_a_mode_names_the_one_it_gives(kitchen):
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B", PRODUCE)
    kitchen.track(a, "quantity")
    tracking = "tracking:" + a
    for category_choice in ("keep", "redirect"):
        named = kitchen.preview(a, b, category=category_choice)["tracking"]["kept"]
        kept = kitchen.preview(a, b, category=category_choice, **{tracking: "keep"})
        assert kept["tracking"]["proposed"] == named


def test_a_category_setting_behind_a_mode_is_part_of_the_conflict(kitchen):
    a, b = kitchen.pair()
    kitchen.track(a, "presence")
    before = only(conflicts(kitchen.preview(a, b), "tracking"))
    kitchen.track(PRODUCE, "always", "category")
    after = only(conflicts(kitchen.preview(a, b), "tracking"))
    assert before["rows"] != after["rows"], "The browser asks again when these differ"


def test_an_unknown_decision_never_fails(kitchen):
    a, b = kitchen.pair()
    body = json.dumps({"source_id": a, "survivor_id": b, "decisions": {"\ud800": "keep"}})
    refused = kitchen.client.post(URL, content=body, headers={"Content-Type": "application/json"})
    assert refused.status_code == 422, refused.text


# Found in review


def test_a_surviving_row_that_changes_says_so(kitchen):
    """Its food stays the same, but its category or pick would not. The buckets say what its stock comes to."""
    a, b = kitchen.food("Scallions A", HERBS), kitchen.food("Scallions B")
    leek = kitchen.food("Wild leek")
    kitchen.stock(b, "150")
    for food in (b, leek):
        kitchen.relate(a, food)
        kitchen.prefer("food.choice", food, a)

    def treatments(**decisions):
        result = kitchen.preview(a, b, **decisions)
        assert {row["treatment"] for row in rows(result, "manual_preference")} == {"change"}
        assert len(rows(result, "manual_preference")) == 2
        return {kind: next(row["treatment"] for row in rows(result, kind) if row["binding"] == b)
                for kind in ("food", "balance")}

    assert treatments(category="keep") == {"food": "keep", "balance": "keep"}
    assert treatments(category="redirect") == {"food": "change", "balance": "keep"}


@pytest.mark.parametrize("mode", ["quantity", "presence", "always", "untracked"])
def test_an_amount_says_only_where_it_goes(kitchen, mode):
    """Whether it counts, needs a count or is not read is said once, by its bucket."""
    a, b = kitchen.pair()
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    kitchen.track(a, mode)
    offered = kitchen.preview(a, b)["conflicts"]
    for decisions in ({}, {conflict["id"]: "redirect" for conflict in offered}):
        result = kitchen.preview(a, b, **decisions)
        assert {row["binding"]: row["treatment"] for row in rows(result, "balance")} == {a: "move", b: "keep"}
        assert only(result["buckets"])["in_use"] == (result["tracking"]["proposed"] == "quantity")


@pytest.mark.parametrize("source_mode", ["quantity", "presence", None])
@pytest.mark.parametrize("survivor_mode", ["quantity", None])
@pytest.mark.parametrize("categories", [(HERBS, PRODUCE), (PRODUCE, HERBS), (PRODUCE, PRODUCE)])
def test_the_tracking_is_open_only_while_an_answer_can_change_it(kitchen, source_mode, survivor_mode, categories):
    """The stock section says that a decision can change it, so try every answer there is."""
    a, b = (kitchen.food("Scallions " + letter, category) for letter, category in zip("AB", categories))
    for food, amount, mode in ((a, "100", source_mode), (b, "150", survivor_mode)):
        kitchen.default(food, amount)  # A conflict that never changes any stock.
        if mode:
            kitchen.track(food, mode)
    offered = kitchen.preview(a, b)["conflicts"]
    answers = [[None, *conflict["allowed"]] for conflict in offered]

    def look(answer):
        result = kitchen.preview(a, b, **{conflict["id"]: each for conflict, each in zip(offered, answer) if each})
        return result["tracking"]

    seen = {answer: look(answer) for answer in itertools.product(*answers)}
    for answer, tracking in seen.items():
        complete = {other["proposed"] for final, other in seen.items() if None not in final
                    and all(each in (None, last) for each, last in zip(answer, final))}
        assert tracking["open"] == (complete != {tracking["proposed"]}), answer
