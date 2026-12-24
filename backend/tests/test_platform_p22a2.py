"""P22A2: choose a valid food for one ambiguous occurrence, or keep it unresolved.

Behavior is driven over HTTP and through `Worker.tick` with the fake loopback queue and a fake clock.
SQL is used only to read what was stored and to remove a catalog food, which no route can do.
"""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from threading import Event, Thread
import time

import pytest
from sqlalchemy import text

from platform_app import food_resolution, food_resolution_benchmark, owned_jobs
from platform_app.database import read_transaction, write_transaction
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, purge_preview, queue, unread_lines
from tests.test_platform_p20 import PAGE as IMPORT_PAGE

ONION, RED_ONION, YELLOW_ONION, GREEN_ONION = "food:onion", "food:red-onion", "food:yellow-onion", "food:green-onion"
WHITE_ONION = "food:white-onion"
STALE_WORDING = "1 red onion, sliced"
LINES = {
    "onion": "1 onion", "red": "1 red onion", "cream": "1 cup cream", "alt": "1 onion or 2 shallots",
    "shallot": "1 shallot onion", "dragon": "1 dragon fruit", "unread": "zest of the big one (see note)",
}


def reading(food, **changes):
    choice = {"food": food, "amount": {"value": "2"}, **changes}
    return {"requirements": [{"choices": [choice]}]}


class Bench:
    """One household, its recipes and proposals, and a worker over the fake queue."""

    def __init__(self, platform, queue, clock):
        self.platform, self.queue, self.clock = platform, queue, clock
        self.engine = platform.app.state.engine
        self.alice = platform.register("alice")
        self.keys = 0

    def key(self):
        self.keys += 1
        return f"key-{self.keys}"

    def rows(self, sql, **params):
        with read_transaction(self.engine) as connection:
            return [dict(row) for row in connection.execute(text(sql), params).mappings()]

    def count(self, table):
        return self.rows(f"SELECT count(*) AS n FROM {table}")[0]["n"]

    def sql(self, statement, **params):
        with write_transaction(self.engine) as connection:
            connection.execute(text(statement), params)

    def recipe(self, *lines, client=None):
        """A saved recipe. A line is its text, or (text, saved reading)."""
        ingredients = [{"text": line} if isinstance(line, str) else {"text": line[0], "interpretation": line[1]}
                       for line in lines or ("1 onion",)]
        return fixtures.recipe(client or self.alice, self.key(), {"title": "Soup", "ingredients": ingredients})

    def read(self, recipe):
        return self.alice.get(f"/api/recipes/{recipe['id']}").json()

    def line(self, recipe, index=0):
        return self.read(recipe)["document"]["ingredients"][index]

    def post(self, recipe, index=0, client=None, **body):
        payload = {"operation_id": self.key(), "base_revision": recipe["revision_id"],
                   "ingredient_id": recipe["document"]["ingredients"][index]["id"], **body}
        return (client or self.alice).post(f"/api/recipes/{recipe['id']}/food-proposals", json=payload)

    def propose(self, *lines, rank=True, choice=None):
        recipe = self.recipe(*lines)
        response = self.post(recipe, rank=rank, choice=choice)
        assert response.status_code == 201, response.text
        return recipe, response.json()

    def view(self, proposal):
        response = self.alice.get(f"/api/food-proposals/{proposal['id']}")
        assert response.status_code == 200, response.text
        return response.json()

    def send(self, proposal, action, **body):
        return self.alice.post(f"/api/food-proposals/{proposal['id']}/{action}",
                               json={"operation_id": self.key(), **body})

    def approve(self, proposal, food_id, **body):
        return self.send(proposal, "approve", **{"base_revision": proposal["revision_id"], "food_id": food_id, **body})

    def rank(self, proposal, after):
        return self.send(proposal, "rank", job_id=self.job_id(proposal, after))

    def job_id(self, proposal, attempt):
        """The job of one attempt, or None for the time before the first."""
        found = self.rows(f"SELECT id FROM owned_jobs WHERE owner_id = '{proposal['id']}' AND attempt = {attempt}")
        return found[0]["id"] if found else "missing" if attempt else None

    def cancel(self, proposal):
        return self.send(proposal, "cancel")

    def worker(self):
        return Worker(self.engine, Provider(self.queue.url), clock=self.clock)

    def tick(self, worker=None):
        self.clock.advance(120)
        return (worker or self.worker()).tick()

    def submit(self, worker=None):
        self.tick(worker)
        assert self.queue.requests[-1][0] == "POST"

    def answer(self, content, worker=None):
        """Complete the last submitted job at the queue and let the worker read it."""
        self.queue.complete(content)
        self.tick(worker)

    def ranked(self, proposal, *food_ids):
        worker = self.worker()
        self.submit(worker)
        self.answer({"decision": "ranked", "food_ids": list(food_ids)}, worker)
        return self.view(proposal)

    def jobs(self, proposal):
        return self.rows("SELECT * FROM owned_jobs WHERE owner_id = :id ORDER BY attempt", id=proposal["id"])

    def job(self, proposal):
        job = self.jobs(proposal)[-1]
        return job["state"], job["problem"]

    def sent(self):
        """The user message of the last submission."""
        return json.loads(self.queue.submissions[-1]["payload"]["messages"][1]["content"])

    def food(self, name, form="", client=None):
        response = (client or self.alice).post("/api/catalog/foods", json={
            "operation_id": self.key(), "name": name, "form": form})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    def relate(self, source, target, kind="satisfies", **extra):
        response = self.alice.post(f"/api/catalog/foods/{source}/relations", json={
            "operation_id": self.key(), "target_id": target, "kind": kind, "note": "Kitchen note", **extra})
        assert response.status_code == 201, response.text

    def remove_food(self, identity):
        self.sql("DELETE FROM food_relations WHERE source_id = :id OR target_id = :id", id=identity)
        self.sql("DELETE FROM foods WHERE id = :id", id=identity)


@pytest.fixture
def bench(tmp_path, queue, clock, unread_lines):
    clock.value = time.time()  # Routes queue work with the real time.
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        yield Bench(platform, queue, clock)


def offered(view):
    return {food["food_id"]: food["match"] for food in view["frozen"]["candidates"]}


def refused(view):
    return {food["food_id"]: food["reason"] for food in view["frozen"]["excluded"]}


# --- Request -----------------------------------------------------------------

def test_request_freezes_comparison(bench):
    recipe, view = bench.propose()
    assert view["state"] == "open" and view["revision_id"] == view["current_revision"] == recipe["revision_id"]
    assert view["stale"] is False and view["choice"] == {"requirement": 0, "choice": 0}
    frozen = view["frozen"]
    assert (frozen["text"], frozen["wanted"], frozen["required_form"], frozen["alternatives"]) == (
        "1 onion", "onion", None, [])
    assert offered(view) == {ONION: "exact", RED_ONION: "satisfies", WHITE_ONION: "satisfies", YELLOW_ONION: "satisfies"}
    assert refused(view) == {GREEN_ONION: "different", "food:onion-powder": "different"}
    assert view["versions"] == {"workflow": "food-rank/1", "prompt": "1", "schema": "1", "validator": "1",
                                "shortlist": "2", "parser": "ingredient-rules-9"}
    assert view["ranking"]["state"] == "queued" and view["ranking"]["attempt"] == 1

    added = bench.food("Onion flakes")
    again = bench.view(view)
    assert again["frozen"] == frozen and again["input_digest"] == view["input_digest"]
    assert added not in offered(again)


def test_request_without_ranking(bench):
    _, view = bench.propose(rank=False)
    assert offered(view)[YELLOW_ONION] == "satisfies"
    assert view["ranking"] is None and view["ranking_blocked"] is None
    assert bench.count("owned_jobs") == 0
    assert not bench.tick()
    assert bench.queue.requests == []


def test_empty_shortlist(bench):
    _, view = bench.propose(LINES["dragon"])
    assert view["frozen"]["candidates"] == [] and view["ranking"] is None
    assert view["ranking_blocked"] == "No catalog food matches this wording."
    assert view["can_rank"] is False
    assert bench.count("owned_jobs") == 0
    job = {"frozen_input": bench.rows("SELECT frozen FROM food_proposals")[0]["frozen"]}
    for decision in ("none", "unknown"):
        assert food_resolution.validate(job, json.dumps({"decision": decision})) == {"decision": decision}


@pytest.mark.parametrize("line,classes,excluded", [
    (LINES["red"], {RED_ONION: "exact"}, {ONION: "broader", GREEN_ONION: "different", YELLOW_ONION: "different"}),
    (LINES["cream"], {"food:cream": "exact", "food:heavy-cream": "satisfies",
                      "food:double-cream": "satisfies", "food:whipping-cream": "satisfies"}, {}),
    (LINES["shallot"], {
        "food:shallot": "similar", ONION: "similar", RED_ONION: "similar", WHITE_ONION: "similar", YELLOW_ONION: "similar"}, {GREEN_ONION: "different"}),
    (("2 cloves garlic", reading("garlic", form_constraint="fresh")), {"food:garlic": "exact"},
     {"food:garlic-powder": "form"}),
])
def test_eligibility(bench, line, classes, excluded):
    _, view = bench.propose(line, rank=False)
    found, rejected = offered(view), refused(view)
    assert {identity: found.get(identity) for identity in classes} == classes
    assert set(found) == set(classes)
    assert {identity: rejected.get(identity) for identity in excluded} == excluded


@pytest.mark.parametrize("line", ["2 onions", "2 fresh test cherries"])
def test_a_plural_names_the_same_food(bench, line):
    """"2 onions" has to find Onion, and with it the more specific onions."""
    general, specific = ONION, YELLOW_ONION
    if "cherries" in line:
        general, specific = bench.food("Fresh test cherry"), bench.food("Sour cherry")
        bench.relate(specific, general)
    recipe, view = bench.propose(line, rank=False)
    assert (offered(view)[general], offered(view)[specific]) == ("exact", "satisfies")
    assert bench.approve(view, specific).status_code == 200
    choice = choice_of(bench.line(recipe))
    assert (choice["food_id"], choice["amount"]["value"]) == (specific, "2")
    assert choice["satisfaction"]["relation_id"]


def test_a_food_with_the_exact_plural_name_comes_first(bench):
    onions = bench.food("Onions")
    _, view = bench.propose("2 onions", rank=False)
    assert offered(view) == {onions: "exact"}


def test_similar_names_do_not_cut_off_a_more_specific_food(bench):
    for number in range(20):
        bench.food(f"Onion test {number:02}")
    for query in ("onion", "onions"):
        found = bench.alice.get("/api/catalog/search", params={"q": query}).json()
        assert [food["id"] for food in found["foods"][:4]] == [ONION, RED_ONION, WHITE_ONION, YELLOW_ONION]
        assert found["foods_truncated"] is True and len(found["foods"]) == 20
    _, view = bench.propose(rank=False)
    assert offered(view)[YELLOW_ONION] == "satisfies"


def test_generic_never_satisfies_specific(bench):
    recipe, view = bench.propose(LINES["red"])
    assert refused(view)[ONION] == "broader" and ONION not in offered(view)
    reason = "Onion is broader than the food this line names."
    assert bench.ranked(view, ONION)["ranking"]["reason"] == reason
    response = bench.approve(view, ONION)
    assert response.status_code == 422 and response.json()["detail"]["message"] == reason
    assert bench.read(recipe)["revision_id"] == recipe["revision_id"]


def test_comparison_groups(bench):
    _, view = bench.propose(LINES["alt"], rank=False, choice={"requirement": 0, "choice": 0})
    frozen = view["frozen"]
    assert [other["food"] for other in frozen["alternatives"]] == ["shallots"]
    assert {food["name"] for food in frozen["candidates"] if food["match"] == "satisfies"} == {
        "Red onion", "White onion", "Yellow onion"}
    assert not {food["name"].lower() for food in frozen["candidates"]} & {"shallot", "shallots"}


def test_request_picks_one_choice(bench):
    recipe = bench.recipe(LINES["alt"])
    response = bench.post(recipe)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["open_choices"] == [
        {"requirement": 0, "choice": 0, "food": "onion"}, {"requirement": 0, "choice": 1, "food": "shallots"}]
    assert bench.count("food_proposals") == 0
    second = bench.post(recipe, choice={"requirement": 0, "choice": 1})
    assert second.status_code == 201, second.text
    assert second.json()["frozen"]["alternatives"] == [{"food": "onion", "food_id": None}]


def unusable(bench, recipe):
    response = bench.post(recipe)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["message"] == "Review this ingredient’s wording first."
    assert bench.count("food_proposals") == 0


@pytest.mark.parametrize("line", [LINES["unread"], ("1 red onion", {**reading("onion"), "source_text": "1 onion"})])
def test_unusable_reading(bench, line):
    unusable(bench, bench.recipe(line))


def test_edited_wording_needs_review(bench):
    recipe = bench.recipe(("1 onion", reading("onion")))
    document = recipe["document"]
    document["ingredients"][0]["text"] = STALE_WORDING
    saved = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "document": document, "base_revision": recipe["revision_id"]}).json()
    assert saved["document"]["ingredients"][0]["interpretation"]["needs_review"] is True
    unusable(bench, saved)


def test_request_refusals(bench):
    chosen = bench.recipe(("2 onions", reading("Onion", food_id=ONION)))
    response = bench.post(chosen)
    assert response.status_code == 409 and response.json()["detail"]["message"] == "This choice already has a food."
    assert bench.post(chosen, choice={"requirement": 0, "choice": 0}).status_code == 409
    recipe = bench.recipe()
    assert bench.post(recipe, ingredient_id="missing").status_code == 404
    assert bench.post(recipe, base_revision=chosen["revision_id"]).status_code == 404
    for body in ({"choice": {"requirement": -1, "choice": 0}}, {"choice": {"requirement": 0, "choice": 4}},
                 {"operation_id": "internal:1"}, {"operation_id": ""}, {"extra": 1}):
        assert bench.post(recipe, **body).status_code == 422, body
    keyless = {"base_revision": recipe["revision_id"], "ingredient_id": recipe["document"]["ingredients"][0]["id"]}
    assert bench.alice.post(f"/api/recipes/{recipe['id']}/food-proposals", json=keyless).status_code == 422
    assert bench.count("food_proposals") == 0


def test_one_open_proposal(bench):
    recipe, first = bench.propose()
    repeat = bench.post(recipe)
    assert repeat.status_code == 409 and repeat.json()["detail"]["proposal_id"] == first["id"]

    document = {**recipe["document"], "title": "Stew"}
    saved = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "document": document, "base_revision": recipe["revision_id"]}).json()
    second = bench.post(saved)
    assert second.status_code == 201, second.text
    assert bench.view(first)["state"] == "superseded" and bench.job(first) == ("cancelled", None)
    listed = bench.alice.get(f"/api/recipes/{recipe['id']}/food-proposals").json()
    assert [view["id"] for view in listed["proposals"]] == [second.json()["id"], first["id"]] and listed["line"] is None


def readiness(bench, recipe, client=None):
    url = f"/api/recipes/{recipe['id']}/food-proposals?ingredient_id={recipe['document']['ingredients'][0]['id']}"
    response = (client or bench.alice).get(url)
    assert response.status_code == 200, response.text
    return response.json()["line"]


def test_opening_a_line_says_what_can_be_compared(bench):
    def choice(position, food, blocked=None):
        return {"requirement": 0, "choice": position, "food": food, "ranking_blocked": blocked}

    assert readiness(bench, bench.recipe()) == {"choices": [choice(0, "onion")], "problem": None}
    assert readiness(bench, bench.recipe(LINES["alt"]))["choices"] == [choice(0, "onion"), choice(1, "shallots")]
    assert readiness(bench, bench.recipe(LINES["dragon"]))["choices"] == [
        choice(0, "dragon fruit", "No catalog food matches this wording.")]
    assert readiness(bench, bench.recipe(LINES["unread"])) == {
        "choices": [], "problem": "Review this ingredient’s wording first."}
    stated = reading("Onion", satisfaction={"relation_id": None, "requested_food": "Onion"})
    assert readiness(bench, bench.recipe(("2 onions", stated))) == {
        "choices": [], "problem": "Review this ingredient’s wording first."}
    recipe = bench.recipe()
    assert bench.alice.get(f"/api/recipes/{recipe['id']}/food-proposals?ingredient_id=missing").status_code == 404
    assert bench.count("food_proposals") == 0 and bench.count("owned_jobs") == 0


@pytest.mark.parametrize("verification,reason", [
    (None, "Local AI is not configured"), ("disabled", "Local AI checks are disabled")])
def test_opening_a_line_without_a_provider_says_why(tmp_path, queue, clock, unread_lines, verification, reason):
    provider = Provider(queue.url, verification=verification) if verification else None
    with fixtures.installation(tmp_path / "platform.sqlite", inference=provider) as platform:
        bench = Bench(platform, queue, clock)
        assert [choice["ranking_blocked"] for choice in readiness(bench, bench.recipe())["choices"]] == [reason]


# --- Ranking -----------------------------------------------------------------

def test_ranking_keeps_order(bench, tmp_path):
    _, view = bench.propose(LINES["cream"])
    ranked = bench.ranked(view, "food:heavy-cream", "food:cream")
    assert ranked["ranking"]["state"] == "complete"
    assert ranked["ranking"]["result"] == {"decision": "ranked", "food_ids": ["food:heavy-cream", "food:cream"]}
    assert ranked["ranking"]["requested"] == {"model_policy": "default", "priority": 0}
    assert ranked["can_rank"] is False and ranked["state"] == "open"
    with fixtures.installation(bench.platform.path, inference=Provider(bench.queue.url)) as reopened:
        again = reopened.login().get(f"/api/food-proposals/{view['id']}").json()
    assert again["ranking"]["result"] == ranked["ranking"]["result"]


def test_request_sends_only_the_question(bench):
    _, view = bench.propose(LINES["alt"], choice={"requirement": 0, "choice": 0})
    bench.submit()
    body = bench.queue.submissions[-1]
    assert body["task"] == "food-rank" and body["group_id"] == view["id"]
    assert set(body) == {"payload", "priority", "client", "task", "group_id", "idempotency_key", "model_policy"}
    assert len(body["payload"]["messages"]) == 2
    assert bench.sent() == {
        "line": "1 onion or 2 shallots", "wanted": "onion", "form": None, "alternatives": ["shallots"],
        "candidates": [{"id": ONION, "name": "Onion", "form": "fresh"},
                       {"id": RED_ONION, "name": "Red onion", "form": "fresh"},
                       {"id": WHITE_ONION, "name": "White onion", "form": ""},
                       {"id": YELLOW_ONION, "name": "Yellow onion", "form": "fresh"}]}


def offer_substitute(bench):
    bench.relate("food:garlic-powder", "food:garlic", "substitute", quantity_factor="1/8",
                 requested_unit="clove", substitute_unit="tsp")


def test_substitute_stays_separate(bench):
    offer_substitute(bench)
    _, view = bench.propose("2 cloves garlic")
    assert [food["food_id"] for food in view["frozen"]["substitutes"]] == ["food:garlic-powder"]
    assert view["frozen"]["substitutes"][0]["quantity_factor"] == "1/8"
    assert "food:garlic-powder" not in offered(view)
    bench.submit()
    assert [food["id"] for food in bench.sent()["candidates"]] == ["food:garlic"]


GARLIC_FRESH = ("2 cloves garlic", reading("garlic", form_constraint="fresh"))
SHAPE = "The answer is not the expected shape."


def ids(*food_ids):
    return {"decision": "ranked", "food_ids": list(food_ids)}


@pytest.mark.parametrize("line,answer,reason", [
    (LINES["cream"], ids("food:cream", "food:cream"), "The answer named the same food twice."),
    (LINES["red"], ids("food:purple-onion"), "The answer named a food that was not offered."),
    (LINES["red"], ids(ONION), "Onion is broader than the food this line names."),
    (GARLIC_FRESH, ids("food:garlic-powder"), "Garlic powder is dried ground. This line needs fresh."),
    (LINES["onion"], ids(GREEN_ONION), "Green onion is a different food from the one this line names."),
    (LINES["onion"], ids(), "The answer ranked no food. Answer none or unknown instead."),
    (LINES["onion"], ids(ONION, RED_ONION, YELLOW_ONION, ONION), "The answer named the same food twice."),
    (LINES["onion"], ids(ONION, RED_ONION, YELLOW_ONION, "food:salt"),
     "The answer named a food that was not offered."),
    (LINES["onion"], "not json", SHAPE),
    (LINES["onion"], "[" * 100_000, SHAPE),
    (LINES["onion"], {"decision": "ranked", "food_ids": [ONION], "note": "x"}, SHAPE),
    (LINES["onion"], {"decision": "ranked", "food_ids": [1]}, SHAPE),
    (LINES["onion"], ids(*[f"food:{n}" for n in range(101)]), SHAPE),
    (LINES["onion"], {"decision": "none", "food_ids": []}, SHAPE),
    (LINES["onion"], {"food_ids": [ONION]}, SHAPE),
])
def test_invalid_answers(bench, line, answer, reason):
    _, view = bench.propose(line)
    worker = bench.worker()
    bench.submit(worker)
    bench.answer(answer, worker)
    after = bench.view(view)
    ranking = after["ranking"]
    assert (ranking["state"], ranking["problem"], ranking["reason"]) == ("failed", "invalid_result", reason)
    assert ranking["result"] is None and after["can_rank"] is True


def test_answer_naming_a_substitute(bench):
    offer_substitute(bench)
    _, view = bench.propose("2 cloves garlic")
    assert bench.ranked(view, "food:garlic-powder")["ranking"]["reason"] == "Garlic powder is a substitute, not a match."


def test_answer_from_another_household(bench):
    bob = bench.platform.register("bob")
    hidden = bench.food("Crimson onion", client=bob)
    _, view = bench.propose(LINES["red"])
    ranking = bench.ranked(view, hidden)["ranking"]
    assert ranking["reason"] == "The answer named a food that was not offered."


@pytest.mark.parametrize("decision", ["unknown", "none"])
def test_unknown_keeps_line(bench, decision):
    recipe, view = bench.propose()
    worker = bench.worker()
    bench.submit(worker)
    bench.answer({"decision": decision}, worker)
    after = bench.view(view)
    assert after["state"] == "open" and after["ranking"]["state"] == "complete"
    assert after["ranking"]["result"] == {"decision": decision}
    assert bench.read(recipe)["revision_id"] == recipe["revision_id"]
    assert bench.line(recipe) == recipe["document"]["ingredients"][0]


# --- Retry and limits --------------------------------------------------------

def test_retry_feedback(bench):
    _, view = bench.propose(LINES["cream"])
    worker = bench.worker()
    bench.submit(worker)
    first = bench.queue.submissions[-1]["payload"]["messages"]
    bench.answer(ids("food:cream", "food:cream"), worker)
    for _ in range(3):
        bench.tick(worker)
    assert len(bench.queue.submissions) == 1, "A rejected answer queues nothing by itself"

    assert bench.rank(view, 1).status_code == 200
    bench.submit(worker)
    second = bench.queue.submissions[-1]["payload"]["messages"]
    assert second[:2] == first and len(second) == 3
    assert "The answer named the same food twice." in second[2]["content"]

    bench.queue.job().update(status="failed", error="out of memory")
    bench.tick(worker)
    assert bench.view(view)["ranking"]["state"] == "failed"
    assert bench.rank(view, 2).status_code == 200
    bench.submit(worker)
    assert bench.queue.submissions[-1]["payload"]["messages"] == first, "A provider failure adds no feedback"
    assert [job["frozen_input"] for job in bench.jobs(view)] == [bench.jobs(view)[0]["frozen_input"]] * 3


def test_retry_limit(bench):
    _, view = bench.propose()
    worker = bench.worker()
    for attempt in range(1, 5):
        bench.submit(worker)
        bench.answer("not json", worker)
        if attempt < 4:
            assert bench.rank(view, attempt).status_code == 200
    after = bench.view(view)
    ranking = after["ranking"]
    assert (ranking["attempt"], after["retries_left"], after["can_rank"]) == (4, 0, False)
    refusal = bench.rank(view, 4)
    assert refusal.status_code == 409 and refusal.json()["detail"]["message"] == "This ranking has used its 3 retries."
    assert bench.approve(view, ONION).status_code == 200


def test_rank_refusals(bench):
    _, view = bench.propose(rank=False)
    stale = bench.rank(view, 1).json()["detail"]
    assert (stale["code"], stale["current_job_id"]) == ("proposal_changed", None)
    assert bench.rank(view, 0).status_code == 200
    worker = bench.worker()

    def refused_while(state):
        assert bench.job(view)[0] == state
        refusal = bench.rank(view, 1)
        assert refusal.status_code == 409 and refusal.json()["detail"]["message"] == "A ranking is already running."

    refused_while("queued")
    held_call(bench, worker, lambda _: refused_while("sending"))
    refused_while("submitted")
    assert len(bench.jobs(view)) == 1
    bench.answer({"decision": "none"}, worker)
    assert bench.rank(view, 1).json()["detail"]["message"] == "This comparison already has a ranking."
    stale = bench.rank(view, 0).json()["detail"]
    assert (stale["code"], stale["current_job_id"]) == ("proposal_changed", bench.job_id(view, 1))

    _, empty = bench.propose(LINES["dragon"])
    assert bench.rank(empty, 0).json()["detail"]["message"] == "No catalog food matches this wording."


def test_uncertain_ranking(bench):
    _, view = bench.propose()
    bench.queue.lose_acknowledgement = True
    bench.tick()
    after = bench.view(view)
    ranking = after["ranking"]
    assert (ranking["state"], ranking["problem"], after["can_rank"]) == ("uncertain", "uncertain_submission", True)
    bench.queue.lose_acknowledgement = False
    assert bench.rank(view, 1).status_code == 200
    bench.tick()
    assert len(bench.jobs(view)) == 1
    keys = [body["idempotency_key"] for body in bench.queue.submissions]
    assert len(keys) == 2 and len(set(keys)) == 1


# --- Approval ----------------------------------------------------------------

def choice_of(line):
    return line["interpretation"]["requirements"][0]["choices"][0]


def events(bench, *actions):
    found = [json.loads(row["envelope"]) for row in bench.rows("SELECT envelope FROM observations ORDER BY rowid")]
    return [event for event in found if not actions or event["action"] in actions]


def test_approve_specific_food(bench):
    recipe, view = bench.propose()
    ranked = bench.ranked(view, YELLOW_ONION, ONION)
    response = bench.approve(ranked, YELLOW_ONION)
    assert response.status_code == 200, response.text
    approved = response.json()
    saved = bench.read(recipe)
    assert saved["number"] == 2 and approved["applied_revision"] == saved["revision_id"]
    choice = choice_of(saved["document"]["ingredients"][0])
    assert (choice["food_id"], choice["food"]) == (YELLOW_ONION, "Yellow onion")
    assert choice["satisfaction"] == {"relation_id": "relation:yellow-onion", "requested_food": "Onion",
                                      "requested_form": "fresh"}
    assert approved["decision"] == {"food_id": YELLOW_ONION, "name": "Yellow onion", "match": "satisfies",
                                    "relation_id": "relation:yellow-onion", "origin": "ranked", "rank": 1}
    assert approved["state"] == "approved"
    reasons = [row["reason"] for row in bench.rows("SELECT reason FROM revisions ORDER BY number")]
    assert reasons == [None, "Food chosen from ranking: Yellow onion"]


def test_approval_keeps_line_facts(bench):
    recipe = fixtures.recipe(bench.alice, bench.key(), {
        "title": "Soup", "ingredient_groups": [{"id": "temp:base", "title": "Base"}],
        "ingredients": [{"text": "1 onion, chopped", "optional": True, "unresolved": True, "group": "temp:base"}]})
    view = bench.post(recipe).json()
    assert bench.approve(view, ONION).status_code == 200
    before, after = recipe["document"]["ingredients"][0], bench.line(recipe)
    assert {name: after[name] for name in before} == before
    choice = choice_of(after)
    assert (choice["food"], choice["food_id"], choice["form_constraint"]) == ("onion", ONION, "fresh")
    assert choice["amount"]["value"] == "1" and choice["preparation"] == ["chop"]
    assert "satisfaction" not in choice and "substitution" not in choice


def test_only_chosen_occurrence_changes(bench):
    recipe = bench.recipe("1 onion", "1 onion")
    view = bench.post(recipe).json()
    assert bench.approve(view, ONION).status_code == 200
    assert choice_of(bench.line(recipe, 0))["food_id"] == ONION
    assert bench.line(recipe, 1) == recipe["document"]["ingredients"][1]


def test_first_reading_is_shown(bench):
    recipe, view = bench.propose(rank=False)
    shown = view["frozen"]["reading"]
    assert view["frozen"]["saves_reading"] is True and "interpretation" not in bench.line(recipe)
    assert bench.approve(view, ONION).status_code == 200
    saved = bench.line(recipe)["interpretation"]
    want, got = shown["requirements"][0], saved["requirements"][0]
    chosen = {"food_id", "form_constraint", "selection_evidence", "id"}

    def facts(choice):
        return {k: v for k, v in choice.items() if k not in chosen and v is not None}

    assert facts(got["choices"][0]) == facts(want["choices"][0])
    assert (got["optional"], got["divided"], saved["parser_version"], saved["unresolved"]) == (
        want["optional"], want["divided"], shown["parser_version"], shown["unresolved"])


def test_manual_choice_without_provider(tmp_path, queue, clock, unread_lines):
    clock.value = time.time()
    for number, (provider, reason) in enumerate((
            (None, "Local AI is not configured"),
            (Provider(queue.url, verification="disabled"), "Local AI checks are disabled"),
            (Provider("http://127.0.0.1:1", timeout=0.2), None))):
        with fixtures.installation(tmp_path / f"{number}.sqlite", inference=provider) as platform:
            bench = Bench(platform, queue, clock)
            recipe, view = bench.propose()
            assert view["ranking_blocked"] == reason
            assert view["configured"] is (reason is None)
            assert bench.alice.get("/api/catalog/search?q=yellow onion").json()["foods"][0]["id"] == YELLOW_ONION
            approved = bench.approve(view, YELLOW_ONION).json()
            assert approved["decision"]["origin"] == "manual" and approved["decision"]["rank"] is None
            assert bench.read(recipe)["number"] == 2
            assert [row["reason"] for row in bench.rows(
                "SELECT reason FROM revisions WHERE number = 2")] == ["Food chosen by hand: Yellow onion"]
    assert queue.requests == []


@pytest.mark.parametrize("line,food,left", [
    ("1 string garlic", "food:garlic", "1 string"),
    ("2 glugs milk", "food:milk", "2 glugs"),
    ("1-2 dabs butter", "food:butter", "1–2 dabs"),
    ("1 clump green onions", GREEN_ONION, "1 clump"),
    ("2 rings onion", YELLOW_ONION, "2 rings"),
    ("1 garlic head", "food:garlic", "1 head"),
    ("2 splashes", "food:milk", "2 splashes"),
    ("1 cup milk per person", "food:milk", "1 cup per person"),
    ("1 cup milk and cream", "food:milk", "1 cup milk and cream"),
    ("6 slices 1 oz butter", "food:butter", "6 slices 1 oz"),
    ("1 cup plus 2 tbsp milk and cream", "food:milk", "1 cup + 2 tbsp milk and cream"),
    ("1 cup milk and jelly", "food:milk", "1 cup milk and jelly"),
    ("2 cups onions and cut okra", ONION, "2 cups onions and cut okra"),
    ("2 cups onions and reserved juice", ONION, "2 cups onions and reserved juice"),
])
def test_approval_never_counts_an_unread_unit(bench, line, food, left):
    """The parser leaves an unknown unit in the food name, so the bare number counts something else."""
    recipe, view = bench.propose(line, rank=False)
    assert view["unread_amount"] == left
    assert bench.approve(view, food).status_code == 200
    saved = bench.line(recipe)
    choice = choice_of(saved)
    assert (saved["text"], choice["food_id"], choice["amount"]["kind"]) == (line, food, "unspecified")
    assert saved["interpretation"]["unresolved"] == [left]
    plan = bench.alice.get(f"/api/recipes/{recipe['id']}/cooking-plan").json()
    assert plan["stock_check"]["required"] == "uncertain"
    assert all(s["shortfall"] is None for s in plan["stock_check"]["suggestions"])


@pytest.mark.parametrize("line,food,value,unit", [
    ("1 onion", ONION, "1", None),
    ("2 onions", ONION, "2", None),
    ("2 onions", YELLOW_ONION, "2", None),
    ("3 large ripe onions", ONION, "3", None),
    ("1 peeled purple onion", ONION, "1", None),
    ("3 cloves garlic", "food:garlic", "3", "clove"),
    ("2 cups cold milk", "food:milk", "2", "cup"),
    ("1 cup peeled and finely diced onion", ONION, "1", "cup"),
    ("1 lb onions trimmed and torn into pieces", ONION, "1", "lb"),
    ("1 lb onions trimmed and in cubes", ONION, "1", "lb"),
    ("1 cup onion chopped and toasted until golden", ONION, "1", "cup"),
    ("1 cup onion cooked and cooled overnight", ONION, "1", "cup"),
    ("1 cup milk hot and simmering", "food:milk", "1", "cup"),
    ("1 cup green onion leaves and tender stalks", GREEN_ONION, "1", "cup"),
    ("1 cup half and half", "food:half-and-half", "1", "cup"),
])
def test_approval_keeps_an_amount_it_can_read(bench, line, food, value, unit):
    recipe, view = bench.propose(line, rank=False)
    assert view["unread_amount"] is None
    assert bench.approve(view, food).status_code == 200
    saved = bench.line(recipe)
    amount = choice_of(saved)["amount"]
    assert (amount["value"], amount["unit"], saved["interpretation"]["unresolved"]) == (value, unit, [])


@pytest.mark.parametrize("line,name", [("4 cherries", "Test cherry"), ("2 bay leaves", "Test bay leaf")])
def test_irregular_plurals_keep_their_count(bench, line, name):
    food = bench.food(name)
    line = line.replace(" ", " test ", 1)
    recipe, view = bench.propose(line, rank=False)
    assert view["unread_amount"] is None
    assert bench.approve(view, food).status_code == 200
    assert choice_of(bench.line(recipe))["amount"]["value"] == line.split()[0]


def test_an_alternative_keeps_its_own_unread_amount(bench):
    """"1 cup cream or a splash of milk" must never save a cup of milk."""
    recipe, view = bench.propose("1 cup cream or a splash of milk", rank=False, choice={"requirement": 0, "choice": 1})
    assert view["unread_amount"] == "a splash of"
    assert bench.approve(view, "food:milk").status_code == 200
    reading = bench.line(recipe)["interpretation"]
    first, second = reading["requirements"][0]["choices"]
    assert (first["amount"]["value"], first["amount"]["unit"]) == ("1", "cup")
    assert (second["food_id"], second["amount"]["kind"]) == ("food:milk", "unspecified")
    assert reading["unresolved"] == ["a splash of"]


def test_an_unknown_word_split_from_its_food_is_not_counted(bench):
    recipe, view = bench.propose("1 head, garlic", rank=False)
    assert bench.approve(view, "food:garlic").status_code == 200
    saved = bench.line(recipe)
    assert choice_of(saved)["amount"]["kind"] == "unspecified"
    assert saved["interpretation"]["unresolved"] == ["1 head", "garlic"]


def test_naming_the_food_in_the_catalog_restores_its_count(bench):
    recipe, view = bench.propose("3 dragon fruits", rank=False)
    assert view["unread_amount"] == "3 dragon fruits"
    dragon = bench.food("Dragon fruit")
    assert bench.view(view)["unread_amount"] is None
    assert bench.approve(view, dragon).status_code == 200
    assert choice_of(bench.line(recipe))["amount"]["value"] == "3"


def test_approval_rechecks_catalog(bench):
    recipe, view = bench.propose(LINES["shallot"], rank=False)
    bench.food("Shallot onion")
    response = bench.approve(view, ONION)
    assert response.status_code == 409
    assert response.json()["detail"]["message"] == "Onion is a different food from the one this line names."
    assert bench.view(view)["unavailable"][ONION] == response.json()["detail"]["message"]
    assert bench.read(recipe)["revision_id"] == recipe["revision_id"]


def test_approval_refusals(bench):
    offer_substitute(bench)
    bob = bench.platform.register("bob")
    hidden = bench.food("Crimson onion", client=bob)
    recipe, view = bench.propose("2 cloves garlic", rank=False)
    for identity in ("food:invented", hidden):
        response = bench.approve(view, identity)
        assert response.status_code == 404 and response.json()["detail"]["message"] == "Catalog item not found"
    response = bench.approve(view, "food:garlic-powder")
    assert response.status_code == 422
    assert response.json()["detail"]["message"] == "Garlic powder is a substitute, not a match."
    valid = {"operation_id": "x", "base_revision": view["revision_id"], "food_id": "food:garlic"}
    for body in ({"operation_id": "internal:1"}, {"food_id": ""}, {"extra": 1}, {"operation_id": None}):
        response = bench.alice.post(f"/api/food-proposals/{view['id']}/approve", json={**valid, **body})
        assert response.status_code == 422, body
    _, red = bench.propose(LINES["red"], rank=False)
    response = bench.approve(red, ONION)
    assert response.status_code == 422
    assert response.json()["detail"]["message"] == "Onion is broader than the food this line names."
    assert bench.count("revisions") == 2 and bench.read(recipe)["revision_id"] == recipe["revision_id"]


def test_approval_replays(bench):
    recipe, view = bench.propose(rank=False)
    body = {"operation_id": "same", "base_revision": view["revision_id"], "food_id": ONION}
    url = f"/api/food-proposals/{view['id']}/approve"
    first = bench.alice.post(url, json=body).json()
    later = bench.read(recipe)
    bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "base_revision": later["revision_id"],
        "document": {**later["document"], "title": "Stew"}})
    again = bench.alice.post(url, json=body)
    assert again.status_code == 200 and again.json() == first
    assert again.json()["applied_revision"] == later["revision_id"] and later["number"] == 2
    assert bench.count("revisions") == 3
    assert bench.approve(view, ONION).status_code == 409


def test_writes_replay_after_the_recipe_moved_on(bench):
    recipe = bench.recipe()
    create = {"operation_id": "create", "base_revision": recipe["revision_id"], "rank": False,
              "ingredient_id": recipe["document"]["ingredients"][0]["id"]}
    made = bench.alice.post(f"/api/recipes/{recipe['id']}/food-proposals", json=create)
    base = f"/api/food-proposals/{made.json()['id']}"
    writes = [(f"/api/recipes/{recipe['id']}/food-proposals", create, made)]
    for action, body in (("rank", {"operation_id": "rank"}), ("cancel", {"operation_id": "cancel"})):
        writes.append((f"{base}/{action}", body, bench.alice.post(f"{base}/{action}", json=body)))
    edit(bench, recipe, title="Stew")
    for url, body, first in writes:
        again = bench.alice.post(url, json=body)
        assert (again.status_code, again.json()) == (first.status_code, first.json()), url
    assert bench.count("food_proposals") == 1 and bench.count("owned_jobs") == 1


def test_reused_cancel_key_conflicts(bench):
    _, first = bench.propose(rank=False)
    _, other = bench.propose(rank=False)
    body = {"operation_id": "cancel"}
    assert bench.alice.post(f"/api/food-proposals/{first['id']}/cancel", json=body).status_code == 200
    assert bench.alice.post(f"/api/food-proposals/{other['id']}/cancel", json=body).status_code == 409
    assert bench.view(other)["state"] == "open"



def test_approval_leaves_out_a_form_too_long_for_a_line(bench):
    food = bench.food("Dragon fruit", "very " * 17 + "ripe")
    recipe, view = bench.propose(LINES["dragon"], rank=False)
    response = bench.approve(view, food)
    assert response.status_code == 200, response.text
    choice = choice_of(bench.line(recipe))
    assert choice["food_id"] == food and choice.get("form_constraint") is None

def test_closed_proposals_refuse(bench):
    _, view = bench.propose(rank=False)
    assert bench.cancel(view).json()["state"] == "cancelled"
    assert bench.approve(view, ONION).status_code == 409
    assert bench.rank(view, 0).status_code == 409
    assert bench.cancel(view).status_code == 409
    _, other = bench.propose(rank=False)
    assert bench.approve(other, ONION).status_code == 200
    assert bench.cancel(other).status_code == 409


def test_stale_recipe_conflicts(bench):
    recipe, view = bench.propose()
    saved = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"],
        "document": {**recipe["document"], "title": "Stew"}}).json()
    for response in (bench.approve(view, ONION), bench.approve(view, ONION, base_revision=saved["revision_id"]),
                     bench.rank(view, 1), bench.post(recipe)):
        assert response.status_code == 409, response.text
        detail = response.json()["detail"]
        assert (detail["code"], detail["current_revision"]) == ("recipe_changed", saved["revision_id"])
    after = bench.view(view)
    assert after["state"] == "open" and after["stale"] is True and after["can_rank"] is False


def test_archived_recipe(bench):
    recipe, view = bench.propose(rank=False)
    archived = bench.alice.post(f"/api/recipes/{recipe['id']}/archive",
                                json={"operation_id": bench.key(), "base_revision": recipe["revision_id"]})
    assert archived.status_code == 200
    assert bench.post(recipe).status_code == 409
    assert bench.approve(view, ONION).status_code == 409
    assert bench.rank(view, 0).status_code == 409
    assert bench.view(view)["can_rank"] is False
    assert bench.cancel(view).status_code == 200


def test_approval_side_effects(bench):
    fixtures.stock(bench.alice, ONION, "600")
    stock = [row["name"] for row in bench.rows(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'stock%'")]
    before = {table: bench.rows(f"SELECT * FROM {table}") for table in ("food_aliases", *stock)}
    for line, food_id in (("1 onion", YELLOW_ONION), ("2 scallions", GREEN_ONION)):
        _, view = bench.propose(line, rank=False)
        assert bench.approve(view, food_id).status_code == 200
    assert {table: bench.rows(f"SELECT * FROM {table}") for table in before} == before


def test_unapproved_work_changes_nothing(bench):
    recipe = bench.recipe()
    tables = ("recipes", "revisions", "food_categories", "foods", "food_aliases", "food_relations")
    before = {table: bench.rows(f"SELECT * FROM {table}") for table in tables}
    view = bench.post(recipe).json()
    bench.ranked(view, ONION)
    assert bench.cancel(view).status_code == 200
    assert {table: bench.rows(f"SELECT * FROM {table}") for table in tables} == before


def test_observations(bench):
    def twice(url, **body):
        first, again = bench.alice.post(url, json=body), bench.alice.post(url, json=body)
        assert first.is_success and again.json() == first.json(), first.text
        return first.json()

    recipe = bench.recipe()
    view = twice(f"/api/recipes/{recipe['id']}/food-proposals", operation_id="request", rank=False,
                 base_revision=recipe["revision_id"], ingredient_id=recipe["document"]["ingredients"][0]["id"])
    twice(f"/api/food-proposals/{view['id']}/rank", operation_id="rank")
    ranked = bench.ranked(view, YELLOW_ONION, ONION)
    body = {"operation_id": "approve", "base_revision": view["revision_id"], "food_id": ONION}
    twice(f"/api/food-proposals/{view['id']}/approve", **body)
    _, other = bench.propose()
    twice(f"/api/food-proposals/{other['id']}/cancel", operation_id="cancel")
    names = [event["action"] for event in events(bench)]
    assert names == ["recipe.saved", "food_proposal.requested", "food_proposal.rank_requested", "recipe.saved",
                     "food.selected", "recipe.saved", "food_proposal.requested", "food_proposal.cancelled"]
    assert all(event["choice"] == "deliberate" for event in events(bench))
    selected, = events(bench, "food.selected")
    assert (selected["result"], selected["suggestion"], selected["alternatives"]) == (
        ONION, YELLOW_ONION, [RED_ONION, WHITE_ONION, YELLOW_ONION])
    requested = events(bench, "food_proposal.requested")[0]
    assert (requested["source"], requested["revision"]) == (ranked["recipe_id"], ranked["revision_id"])


def test_satisfied_event_without_ranking(bench):
    _, view = bench.propose(rank=False)
    assert bench.approve(view, RED_ONION).status_code == 200
    satisfied, = events(bench, "food.satisfied")
    assert (satisfied["suggestion"], satisfied["alternatives"]) == (None, [ONION, WHITE_ONION, YELLOW_ONION])


# --- Source conflict ---------------------------------------------------------

PAGE = b"""<html><head><script type="application/ld+json">
{"@type": "Recipe", "name": "Soup", "recipeIngredient": ["1 red onion"], "recipeInstructions": ["Simmer it."]}
</script></head><body><article><h1>Soup</h1><h2>Ingredients</h2><ul><li>1 onion</li></ul>
<h2>Instructions</h2><ol><li>Simmer it.</li></ol></article></body></html>"""


def imported(bench):
    response = bench.alice.post("/api/imports", content=PAGE,
                                headers={"Content-Type": "text/html", "X-Operation-Key": bench.key()})
    assert response.status_code == 201, response.text
    draft = response.json()
    response = bench.alice.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": bench.key(), "draft_id": draft["draft_id"], "reviewed_conflicts": True})
    assert response.status_code == 200, response.text
    return bench.alice.get(f"/api/recipes/{response.json()['recipe_id']}").json()


def test_conflict_stays_open(bench):
    recipe = imported(bench)
    index = [line["text"] for line in recipe["document"]["ingredients"]].index("1 onion")
    view = bench.post(recipe, index).json()
    conflict = {"visible": "1 onion", "structured": ["1 red onion"]}
    assert view["frozen"]["conflict"] == conflict
    assert bench.ranked(view, ONION)["frozen"]["conflict"] == conflict
    assert bench.line(recipe, index)["text"] == "1 onion"
    refusal = bench.approve(view, ONION)
    assert refusal.status_code == 422
    assert refusal.json()["detail"]["message"] == "Review the conflicting source evidence before approval"
    assert bench.read(recipe)["revision_id"] == recipe["revision_id"]
    assert bench.approve(view, ONION, reviewed_conflict=True).status_code == 200
    assert bench.line(recipe, index)["text"] == "1 onion"


# --- Candidates that go away -------------------------------------------------

def test_candidate_disappears(bench):
    mine = bench.food("Pearl onion", "fresh")
    bench.relate(mine, ONION)
    _, view = bench.propose()
    assert offered(view)[mine] == "satisfies"
    worker = bench.worker()
    bench.submit(worker)
    bench.remove_food(mine)
    bench.answer(ids(mine, ONION), worker)
    after = bench.view(view)
    assert after["ranking"]["result"]["food_ids"] == [mine, ONION]
    assert after["unavailable"] == {mine: "This food is no longer available."}
    response = bench.approve(view, mine)
    assert response.status_code == 409 and response.json()["detail"]["message"] == "This food is no longer available."
    assert bench.count("revisions") == 1
    assert bench.approve(view, ONION).status_code == 200
    assert mine not in choice_of(bench.line({"id": view["recipe_id"]}))["selection_evidence"]["alternatives"]

    late = bench.food("Cocktail onion", "fresh")
    bench.relate(late, ONION)
    _, view = bench.propose()
    assert bench.ranked(view, late)["unavailable"] == {}
    bench.remove_food(late)
    response = bench.approve(view, late)
    assert response.status_code == 409 and response.json()["detail"]["message"] == "This food is no longer available."


# --- Races -------------------------------------------------------------------

def held_call(bench, worker, during):
    """Run `during` while the worker waits on the queue, then let the call finish."""
    bench.queue.entered.clear()
    bench.queue.gate = Event()
    bench.clock.advance(120)
    thread = Thread(target=worker.tick)
    thread.start()
    try:
        assert bench.queue.entered.wait(5)
        result = during(thread)
    finally:
        bench.queue.gate.set()
        thread.join(10)
        bench.queue.gate = None
    return result


def outcome(bench, view):
    """The job, the stored result and the chosen food on the saved line."""
    job = bench.jobs(view)[-1]
    head = bench.read({"id": view["recipe_id"]})
    line = head["document"]["ingredients"][0]
    chosen = choice_of(line).get("food_id") if "interpretation" in line else None
    return job["state"], job["problem"], job["result"], head["number"], chosen


def methods(bench):
    return [method for method, _ in bench.queue.requests]


def drain(bench, worker, ticks=3):
    for _ in range(ticks):
        bench.tick(worker)


def approve_red(bench, view):
    response = bench.approve(view, RED_ONION)
    assert response.status_code == 200, response.text


def test_approval_races(bench):
    worker = bench.worker()

    # Before the claim.
    _, view = bench.propose()
    approve_red(bench, view)
    drain(bench, worker)
    assert outcome(bench, view) == ("cancelled", None, None, 2, RED_ONION)
    assert bench.jobs(view)[0]["calls"] == 0 and bench.queue.requests == []

    # While the submission is in flight.
    _, view = bench.propose()
    held_call(bench, worker, lambda _: approve_red(bench, view))
    assert bench.jobs(view)[0]["remote_id"] == "job-1"
    drain(bench, worker)
    assert outcome(bench, view) == ("cancelled", "remote_cancelled", None, 2, RED_ONION)
    assert methods(bench) == ["POST", "DELETE"]

    # While the job waits at the queue, which would answer with another food.
    _, view = bench.propose()
    bench.submit(worker)
    approve_red(bench, view)
    bench.queue.complete(ids(YELLOW_ONION))
    bench.queue.requests.clear()
    drain(bench, worker)
    assert methods(bench) == ["DELETE"]
    assert outcome(bench, view) == ("cancelled", "remote_unconfirmed", None, 2, RED_ONION)

    # While a poll is returning a completed answer.
    _, view = bench.propose()
    bench.submit(worker)
    bench.queue.complete(ids(YELLOW_ONION))
    held_call(bench, worker, lambda _: approve_red(bench, view))
    assert outcome(bench, view) == ("cancelled", "finished_after_cancel", None, 2, RED_ONION)

    # After the answer is published.
    _, view = bench.propose()
    bench.ranked(view, YELLOW_ONION)
    approve_red(bench, view)
    after = bench.view(view)
    assert bench.job(view) == ("complete", None)
    assert after["ranking"]["result"]["food_ids"] == [YELLOW_ONION] and after["decision"]["food_id"] == RED_ONION
    assert (after["decision"]["origin"], after["decision"]["rank"]) == ("manual", None)
    assert outcome(bench, view)[3:] == (2, RED_ONION)

    # The worker dies while sending: the claim is committed and nothing comes back.
    _, view = bench.propose()
    with write_transaction(bench.engine) as connection:
        owned_jobs.claim(connection, now=bench.clock())
    approve_red(bench, view)
    bench.queue.requests.clear()
    drain(bench, worker)
    assert bench.job(view) == ("cancelled", "remote_unconfirmed") and bench.queue.requests == []


@pytest.mark.parametrize("attempt", range(4))
def test_approval_and_publication_race(bench, attempt):
    _, view = bench.propose()
    worker = bench.worker()
    bench.submit(worker)
    bench.queue.complete(ids(YELLOW_ONION))

    def race(thread):
        def publish():
            bench.queue.gate.set()
            thread.join(10)

        response, _ = fixtures.race_writes(bench.engine, lambda: bench.approve(view, RED_ONION), publish)
        assert response.status_code == 200, response.text

    held_call(bench, worker, race)
    state, problem, _, number, chosen = outcome(bench, view)
    assert (state, problem) in (("complete", None), ("cancelled", "finished_after_cancel"))
    assert (number, chosen) == (2, RED_ONION)


def test_cancel_races(bench):
    worker = bench.worker()

    def cancel(view):
        assert bench.cancel(view).status_code == 200

    def unchanged(view, state, problem):
        after = bench.view(view)
        assert after["state"] == "cancelled" and after["ranking"]["result"] is None
        assert outcome(bench, view) == (state, problem, None, 1, None)

    _, view = bench.propose()
    cancel(view)
    drain(bench, worker)
    unchanged(view, "cancelled", None)
    assert bench.queue.requests == []

    _, view = bench.propose()
    held_call(bench, worker, lambda _: cancel(view))
    bench.queue.complete(ids(YELLOW_ONION))
    drain(bench, worker)
    unchanged(view, "cancelled", "remote_unconfirmed")

    _, view = bench.propose()
    bench.submit(worker)
    cancel(view)
    bench.queue.complete(ids(YELLOW_ONION))
    drain(bench, worker)
    unchanged(view, "cancelled", "remote_unconfirmed")

    _, view = bench.propose()
    bench.submit(worker)
    bench.queue.complete(ids(YELLOW_ONION))
    held_call(bench, worker, lambda _: cancel(view))
    unchanged(view, "cancelled", "finished_after_cancel")

    _, view = bench.propose()
    bench.ranked(view, YELLOW_ONION)
    cancel(view)
    after = bench.view(view)
    assert after["state"] == "cancelled" and after["ranking"]["result"]["food_ids"] == [YELLOW_ONION]
    assert outcome(bench, view)[3:] == (1, None)


def edit(bench, recipe, **document):
    head = bench.read(recipe)
    response = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "base_revision": head["revision_id"],
        "document": {**head["document"], **document}})
    assert response.status_code == 200, response.text
    return response.json()


def test_recipe_edit_races(bench):
    worker = bench.worker()
    recipe, view = bench.propose()
    edit(bench, recipe, title="Stew")
    drain(bench, worker)
    assert bench.job(view) == ("superseded", "owner_changed") and bench.jobs(view)[0]["calls"] == 0
    assert bench.queue.requests == []
    after = bench.view(view)
    assert after["state"] == "open" and after["stale"] is True

    recipe, view = bench.propose()
    bench.submit(worker)
    line = recipe["document"]["ingredients"][0]
    red = {**line, "text": "1 red onion", "interpretation": reading("Red onion", food_id=RED_ONION)}
    saved = edit(bench, recipe, ingredients=[red])
    bench.answer(ids(YELLOW_ONION), worker)
    after = bench.view(view)
    assert after["state"] == "open" and after["stale"] is True
    assert after["ranking"]["result"]["food_ids"] == [YELLOW_ONION]
    assert after["frozen"]["text"] == "1 onion"
    assert bench.approve(view, YELLOW_ONION).status_code == 409
    assert bench.read(recipe)["revision_id"] == saved["revision_id"]

    edit(bench, recipe, ingredients=[])
    assert bench.view(view)["frozen"]["text"] == "1 onion"


def test_two_approvals(bench):
    recipe, view = bench.propose(rank=False)
    first, second = fixtures.race_writes(bench.engine, lambda: bench.approve(view, RED_ONION),
                                         lambda: bench.approve(view, YELLOW_ONION))
    won, lost = sorted((first, second), key=lambda response: response.status_code)
    assert (won.status_code, lost.status_code) == (200, 409)
    assert lost.json()["detail"]["applied_revision"] == won.json()["applied_revision"]
    assert bench.read(recipe)["number"] == 2


def test_concurrent_writes(bench):
    recipe = bench.recipe()
    line = recipe["document"]["ingredients"][0]["id"]

    def request():
        return bench.alice.post(f"/api/recipes/{recipe['id']}/food-proposals", json={
            "operation_id": "request", "base_revision": recipe["revision_id"], "ingredient_id": line})

    first, second = fixtures.race_writes(bench.engine, request, request)
    assert first.status_code == second.status_code == 201 and first.json() == second.json()
    assert bench.count("food_proposals") == 1 and bench.count("owned_jobs") == 1

    def approve():
        return bench.alice.post(f"/api/food-proposals/{first.json()['id']}/approve", json={
            "operation_id": "approve", "base_revision": recipe["revision_id"], "food_id": ONION})

    one, two = fixtures.race_writes(bench.engine, approve, approve)
    assert one.status_code == two.status_code == 200 and one.json() == two.json()
    assert bench.read(recipe)["number"] == 2
    assert len(events(bench, "food.selected")) == 1
    assert bench.rows("SELECT count(*) AS n FROM operations WHERE operation_id = 'approve'") == [{"n": 1}]


def test_failed_write_rolls_back(bench):
    recipe = bench.recipe()
    tables = ("food_proposals", "owned_jobs", "revisions", "observations", "operations")

    def everything():
        return {table: bench.rows(f"SELECT * FROM {table}") for table in tables}

    before = everything()
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        bench.post(recipe)
    assert everything() == before

    view = bench.post(recipe).json()
    before = everything()
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        bench.approve(view, ONION)
    assert everything() == before


# --- Ownership and the worker ------------------------------------------------

def test_ownership(bench):
    recipe, view = bench.propose()
    bob = bench.platform.register("bob")
    stranger = bench.platform.client()
    base = {"operation_id": "x"}
    calls = [
        ("post", f"/api/recipes/{recipe['id']}/food-proposals",
         {**base, "base_revision": recipe["revision_id"], "ingredient_id": view["ingredient_id"]}),
        ("get", f"/api/recipes/{recipe['id']}/food-proposals", None),
        ("get", f"/api/food-proposals/{view['id']}", None),
        ("post", f"/api/food-proposals/{view['id']}/rank", {**base, "job_id": view["ranking"] and view["ranking"]["job_id"]}),
        ("post", f"/api/food-proposals/{view['id']}/approve",
         {**base, "base_revision": recipe["revision_id"], "food_id": ONION}),
        ("post", f"/api/food-proposals/{view['id']}/cancel", base),
    ]
    before = {table: bench.rows(f"SELECT * FROM {table}") for table in ("food_proposals", "owned_jobs", "revisions")}
    for method, url, body in calls:
        for client, status in ((stranger, 401), (bob, 404)):
            response = client.request(method, url, json=body)
            assert response.status_code == status, (url, response.text)
    assert {table: bench.rows(f"SELECT * FROM {table}") for table in before} == before


def test_registration(bench):
    code = ("from platform_app import owner_work, worker_ticks; "
            "print({kind: sorted(h.tasks) for kind, h in owner_work.HANDLERS.items()})")
    run = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True,
                         cwd=Path(__file__).parents[1])
    assert run.stdout.strip() == ("{'conversion': ['graph-conversion'], "
                                  "'evaluation_run': ['constrained-selection', 'hybrid-verification', "
                                  "'structured-generation'], 'food_proposal': ['food-rank', 'measurement-spans'], "
                                  "'image_source': ['image-recognition']}")

    response = bench.alice.post("/api/imports", content=IMPORT_PAGE,
                                headers={"Content-Type": "text/html", "X-Operation-Key": "capture"})
    assert response.status_code == 201, response.text
    bench.propose()
    worker = bench.worker()
    bench.tick(worker)
    bench.tick(worker)
    assert {body["task"] for body in bench.queue.submissions} == {"source-selection", "food-rank"}


@pytest.mark.parametrize("damage", [
    "UPDATE owned_jobs SET frozen_input = replace(frozen_input, '1 onion', '2 onion')",
    "UPDATE owned_jobs SET input_digest = 'changed'",
    "UPDATE users SET household_id = (SELECT household_id FROM users WHERE username = 'bob')",
])
def test_load_refusals(bench, damage):
    _, view = bench.propose()
    bench.platform.register("bob")
    bench.sql(damage)
    bench.tick()
    assert bench.job(view) == ("failed", "refused") and bench.jobs(view)[0]["calls"] == 0
    assert bench.queue.requests == []


def test_worker_stopped(bench):
    _, view = bench.propose()
    assert view["worker"] == {"alive": False} and view["ranking"]["state"] == "queued"
    assert bench.approve(view, ONION).status_code == 200
    drain(bench, bench.worker())
    assert bench.queue.requests == [] and bench.job(view) == ("cancelled", None)


# --- Storage -----------------------------------------------------------------

def test_restart_and_restore(bench, tmp_path):
    worker = bench.worker()
    states = {}
    _, states["approved"] = bench.propose(rank=False)
    bench.approve(states["approved"], ONION)
    _, states["cancelled"] = bench.propose(rank=False)
    bench.cancel(states["cancelled"])
    recipe, states["superseded"] = bench.propose(rank=False)
    assert bench.post(edit(bench, recipe, title="Stew"), rank=False).status_code == 201
    _, states["open"] = bench.propose()
    bench.submit(worker)
    _, last = bench.propose(rank=False)
    body = {"operation_id": "replayed", "base_revision": last["revision_id"], "food_id": ONION}
    url = f"/api/food-proposals/{last['id']}/approve"
    first = bench.alice.post(url, json=body).json()
    views = {name: bench.view(view) for name, view in states.items()}
    assert {name: view["state"] for name, view in views.items()} == {name: name for name in states}

    provider = Provider(bench.queue.url)
    with fixtures.installation(bench.platform.path, inference=provider) as reopened:
        client = reopened.login()
        for view in views.values():
            assert client.get(f"/api/food-proposals/{view['id']}").json() == view

    target = tmp_path / "restored.sqlite"
    fixtures.restore_backup(bench.platform.path, target)
    with fixtures.installation(target, inference=provider) as restored:
        client = restored.login()
        assert client.post(url, json=body).json() == first
        bench.queue.complete(ids(YELLOW_ONION))
        bench.clock.advance(120)
        Worker(restored.app.state.engine, provider, clock=bench.clock).tick()
        answered = client.get(f"/api/food-proposals/{states['open']['id']}").json()
        assert answered["ranking"]["result"]["food_ids"] == [YELLOW_ONION]
    assert len(bench.queue.submissions) == 1


def test_purge(bench):
    recipe = bench.recipe("1 onion", "1 red onion")
    request = {"operation_id": "purged", "base_revision": recipe["revision_id"],
               "ingredient_id": recipe["document"]["ingredients"][0]["id"]}
    url = f"/api/recipes/{recipe['id']}"
    view = bench.alice.post(url + "/food-proposals", json=request).json()
    worker = bench.worker()
    bench.submit(worker)
    head = {"base_revision": recipe["revision_id"]}
    assert bench.alice.post(url + "/archive", json={"operation_id": "archive", **head}).status_code == 200
    seen = purge_preview(bench.alice, url)
    assert seen["food_proposal_count"] == 1

    assert bench.alice.post(url + "/unarchive", json={"operation_id": "unarchive", **head}).status_code == 200
    queued = bench.post(recipe, 1).json()
    assert bench.alice.post(url + "/archive", json={"operation_id": "archive-again", **head}).status_code == 200
    stale = bench.alice.post(url + "/purge", json={
        "operation_id": "purge", "preview_digest": seen["preview_digest"], **head})
    assert stale.status_code == 409
    seen = purge_preview(bench.alice, url)
    purged = bench.alice.post(url + "/purge", json={
        "operation_id": "purge", "preview_digest": seen["preview_digest"], **head})
    assert purged.status_code == 200, purged.text

    assert bench.count("food_proposals") == 0
    assert bench.jobs(queued) == []
    assert [(job["state"], job["frozen_input"]) for job in bench.jobs(view)] == [("submitted", "")]
    assert bench.alice.get(f"/api/food-proposals/{view['id']}").status_code == 404
    assert bench.alice.post(url + "/food-proposals", json=request).status_code == 410
    drain(bench, worker)
    assert bench.job(view)[0] == "cancelled"
    with closing(sqlite3.connect(bench.platform.path)) as database:
        stored = "\n".join(database.iterdump())
    assert "1 red onion" not in stored and "1 onion" not in stored


# --- Replay ------------------------------------------------------------------

def test_replay(monkeypatch, capsys):
    def refuse(*args, **kwargs):
        raise AssertionError("Replay must not open a database")

    monkeypatch.setattr(sqlite3, "connect", refuse)
    monkeypatch.setattr(sqlite3.dbapi2, "connect", refuse)
    path = Path(__file__).parent / "fixtures" / "food_rank_p22a2.json"
    corpus = json.loads(path.read_text(encoding="utf-8"))
    first = food_resolution_benchmark.replay(corpus)
    assert food_resolution_benchmark.replay(corpus) == first
    cases = {case["id"]: case for case in first["cases"]}
    assert cases["flour"]["top_choice"] == {"correct": 1, "total": 1}
    assert cases["cream"]["recall"] == {"found": 2, "plausible": 2}
    assert cases["onion"]["recall"] == {"found": 1, "plausible": 2}
    assert cases["powder"]["abstention"] == "correct"
    assert cases["cumin"]["abstention"] == "unnecessary"
    assert cases["fabricated"]["rejected"] == "The answer named a food that was not offered."
    assert cases["fabricated"]["false_merge"] is False
    assert first["groups"] == {
        "known": {"top_choice": {"correct": 2, "total": 5}, "correct_abstention": "unavailable"},
        "ambiguous": {"top_choice": {"correct": 2, "total": 2}, "correct_abstention": "unavailable"},
        "unseen": {"top_choice": "unavailable", "correct_abstention": {"correct": 1, "total": 2}}}
    assert first["totals"] == {"unnecessary_abstentions": 1, "rejected": 2, "false_merges": 1}
    assert [case["id"] for case in first["cases"] if case["failures"]] == ["salt"]
    assert first["live_seconds"] == "unavailable"
    print(json.dumps(first, sort_keys=True))
