"""E03A3: ask the local queue for an engineering graph over one saved recipe.

Behavior is driven over HTTP and through `Worker.tick` with the fake loopback queue and a fake clock.
SQL is used only to read what was stored.
"""

from contextlib import closing
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import sqlite3
from threading import Event
import time

import pytest
from sqlalchemy import text

from platform_app import conversion_generate, owner_work
from platform_app.conversion import Change
from platform_app.conversion_benchmark import replay
from platform_app.database import read_transaction, write_transaction
from platform_app.evaluation import _block_network
from platform_app.queue_client import Provider, availability
from platform_app.recipes import encode
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures
from tests.fake_queue import FakeQueue
from tests.platform_fixtures import clock, purge_preview, queue

STEPS = ("Melt 60 g butter.", "Stir in the rest.", "Rest the sauce 5 minutes.")


class Bench:
    """One household with a provider configured, and a worker over the fake queue."""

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

    def jobs(self):
        return self.rows("SELECT * FROM owned_jobs ORDER BY rowid")

    def recipe(self, lines=("100 g butter",), steps=STEPS, engineering=None, title="Butter sauce"):
        document = {"title": title, "ingredients": [{"text": line} for line in lines],
                    "steps": [{"text": step} for step in steps]}
        saved = fixtures.recipe(self.alice, self.key(), document)
        if engineering:
            document = saved["document"]
            document["engineering"] = engineering(document)
            response = self.alice.put(f"/api/recipes/{saved['id']}", json={
                "operation_id": self.key(), "base_revision": saved["revision_id"], "document": document})
            assert response.status_code == 200, response.text
            saved = response.json()
        return saved

    def open(self, recipe=None, document=None):
        recipe = recipe or self.recipe()
        response = self.alice.post(f"/api/recipes/{recipe['id']}/engineering-conversions", json={
            "operation_id": self.key(), "base_revision": recipe["revision_id"],
            "document": document or recipe["document"]})
        assert response.status_code == 201, response.text
        return response.json()

    def view(self, review, client=None):
        response = (client or self.alice).get(f"/api/engineering-conversions/{review['id']}")
        assert response.status_code == 200, response.text
        return response.json()

    def post(self, review, action, body, client=None):
        return (client or self.alice).post(f"/api/engineering-conversions/{review['id']}/{action}", json=body)

    def generate(self, review, client=None, key=None, version=None):
        return self.post(review, "generate", {"operation_id": key or self.key(),
                                              "version": version or review["version"]}, client)

    def ask(self, review):
        response = self.generate(review)
        assert response.status_code == 200, response.text
        return response.json()

    def cancel(self, review, job_id=None, key=None):
        return self.post(review, "generate/cancel", {
            "operation_id": key or self.key(), "job_id": job_id or self.view(review)["generation"]["job_id"]})

    def edit(self, review, document, **body):
        response = self.alice.patch(f"/api/engineering-conversions/{review['id']}", json={
            "operation_id": self.key(), "version": review["version"], "document": document, **body})
        assert response.status_code == 200, response.text
        return response.json()

    def decide(self, review, decision="approve"):
        return self.post(review, decision, {"operation_id": self.key(), "version": review["version"]})

    def worker(self, **provider):
        return Worker(self.engine, Provider(self.queue.url, **provider), clock=self.clock)

    def tick(self, worker=None):
        self.clock.advance(120)
        return (worker or self.worker()).tick()

    def submit(self):
        self.tick()
        assert self.queue.requests[-1][0] == "POST"

    def answer(self, content, **extra):
        """Complete the last submitted job at the queue and let the worker read it."""
        self.queue.complete(content, **extra)
        self.tick()

    def proposed(self, review, content):
        """Ask, send and answer. Returns the review as it is now."""
        self.ask(self.view(review))
        self.submit()
        self.answer(content)
        return self.view(review)


@pytest.fixture
def bench(tmp_path, queue, clock):
    clock.value = time.time()  # Routes queue work with the real time.
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        yield Bench(platform, queue, clock)


def ids(review, field="steps"):
    return [line["id"] for line in review["source"][field]]


def graph(review, first="60", minutes="5", **changes):
    """A well-behaved answer: 60 g melted, the rest stirred in, then a rest."""
    melt, stir, rest = ids(review)
    butter = ids(review, "ingredients")[0]
    engineering = {
        "totals": [{"ingredient_id": butter, "quantity": "100", "unit": "g"}],
        "actions": [
            {"id": "a", "step_id": melt, "label": "Melt", "inputs": [
                {"source": "ingredient", "source_id": butter, "quantity": first}]},
            {"id": "b", "step_id": stir, "label": "Stir", "prerequisites": ["a"], "inputs": [
                {"source": "ingredient", "source_id": butter, "remainder": True}]},
            {"id": "c", "step_id": rest, "label": "Rest", "prerequisites": ["b"], "passive_minutes": minutes},
        ],
        **changes}
    return {"decision": "graph", "engineering": engineering}


def actions(review):
    return {action["label"]: action for action in review["document"]["engineering"]["actions"]}


def test_manual_recipe_needs_no_import(bench):
    review = bench.open()
    assert review["generation"] is None
    asked = bench.ask(review)
    assert (asked["generation"]["state"], asked["generation"]["attempt"]) == ("queued", 1)
    bench.submit()
    bench.answer(graph(review))

    after = bench.view(review)
    assert bench.count("imports") == 0
    assert (after["generation"]["state"], after["generation"]["outcome"]) == ("complete", "applied")
    assert after["version"] == review["version"] + 1
    assert set(actions(after)) == {"Melt", "Stir", "Rest"}
    assert actions(after)["Rest"]["passive_minutes"] == "5"
    assert after["document"]["engineering"]["complete"] is False


def test_an_imported_recipe_takes_a_local_proposal(bench):
    choice = {"food": "butter", "amount": {"value": "100", "unit": "g"}}
    original = fixtures.recipe(bench.alice, bench.key(), {
        "title": "Butter sauce", "steps": [{"text": step} for step in ("Melt 60 g butter.", "Stir in the rest.", "Rest 5 minutes.")],
        "ingredients": [{"text": "100 g butter", "interpretation": {"requirements": [{"choices": [choice]}]}}]})
    content = bench.alice.get(f"/api/recipes/{original['id']}/export").json()["content"]
    copied = bench.alice.post("/api/interchange/import", json={
        "operation_id": bench.key(), "format": "yaml", "content": content})
    assert copied.status_code == 201, copied.text
    review = bench.open(copied.json())
    after = bench.proposed(review, graph(review))
    assert (after["generation"]["state"], after["generation"]["outcome"]) == ("complete", "applied")
    assert after["conflicts"] == []
    assert [total["quantity"] for total in after["document"]["engineering"]["totals"]] == ["100"]
    assert actions(after)["Melt"]["inputs"][0]["quantity"] == "60"
    assert actions(after)["Stir"]["inputs"][0]["remainder"] is True


def timed(bench, *steps, minutes):
    """Ask for one duration on each step and return the durations kept, in step order."""
    review = bench.open(bench.recipe(steps=steps))
    step_ids = ids(review)
    answer = {"decision": "graph", "engineering": {"actions": [
        {"id": f"a{n}", "step_id": step, "label": f"Step {n}", "passive_minutes": minutes}
        for n, step in enumerate(step_ids)]}}
    after = bench.proposed(review, answer)
    return [action.get("passive_minutes") for action in after["document"]["engineering"]["actions"]]


def requested(bench, review):
    """The messages the last submission carried."""
    return bench.queue.job()["body"]["payload"]["messages"]


# --- Availability and what is sent ---------------------------------------------

def test_opening_never_contacts_the_queue(bench):
    review = bench.open()
    view = bench.view(review)
    assert view["local"] == {"configured": True, "destination": bench.queue.url, "reason": None,
                             "can_generate": True, "worker": view["local"]["worker"]}
    assert bench.alice.get(f"/api/recipes/{review['recipe_id']}/engineering-conversions").status_code == 200
    assert bench.queue.requests == []


def test_availability(bench):
    review = bench.open()
    probe = bench.post(review, "availability", {})
    assert probe.status_code == 200
    assert probe.json() == {"destination": bench.queue.url, "available": True, "message": NO_HEALTH}
    assert bench.queue.requests == [("GET", "/health"), ("GET", "/queue/jobs/stockpot-availability-check")]
    assert bench.queue.submissions == [] and bench.jobs() == []

    bench.queue.poll_status = 500
    assert bench.post(review, "availability", {}).json()["message"] == "The queue gave no valid answer."
    bench.queue.close()
    gone = bench.post(review, "availability", {}).json()
    assert (gone["available"], gone["message"]) == (False, "The queue cannot be reached.")


READY = ("The queue is ready and taking work. A request may still wait for its turn or its model. "
         "This does not show which model will answer.")
PAUSED = ("The queue is paused. A request waits there until it resumes. It may be keeping memory free until work "
          "arrives, or the computer may be busy. The queue does not say which.")
UNKNOWN = "The queue answered, but it does not say that it is ready or paused. A request might wait there."
NO_HEALTH = ("The queue answered, but it cannot report its state. It may be paused. "
             "This does not show that a model is ready.")
INVALID = "The queue gave no valid answer."


@pytest.mark.parametrize("health, available, message", [
    ((200, {"status": "ok", "state": "full"}), True, READY),
    ((200, {"status": "ok", "state": "low"}), True, READY),
    ((200, {"status": "ok", "state": "coding"}), True, READY),
    ((200, {"status": "ok", "state": "paused"}), True, PAUSED),
    ((200, {"status": "ok", "state": "draining"}), True, UNKNOWN),
    ((200, {"status": "failing", "state": "full"}), True, UNKNOWN),
    ((200, {"state": "full"}), True, UNKNOWN),
    ((200, {"status": "ok"}), False, INVALID),
    ((200, {"status": "ok", "state": ["full"]}), False, INVALID),
    ((200, ["full"]), False, INVALID),
    ((200, {"status": "ok", "state": "full", "padding": "x" * 1_000_000}), False, INVALID),
    ((500, {"status": "ok", "state": "full"}), False, INVALID),
])
def test_availability_reports_the_queue_state(bench, health, available, message):
    review = bench.open()
    bench.queue.health = health
    assert bench.post(review, "availability", {}).json() == {
        "destination": bench.queue.url, "available": available, "message": message}
    assert bench.queue.requests == [("GET", "/health")]
    assert bench.queue.submissions == [] and bench.jobs() == []


def test_availability_follows_no_redirect(bench):
    with closing(FakeQueue()) as elsewhere:
        elsewhere.health = (200, {"status": "ok", "state": "full"})
        bench.queue.health, bench.queue.location = (302, {}), elsewhere.url + "/health"
        assert availability(Provider(bench.queue.url))["message"] == INVALID
        assert elsewhere.requests == []


def test_availability_stops_waiting(bench):
    bench.queue.health = (200, {"status": "ok", "state": "full"})
    bench.queue.gate = Event()
    asked = availability(Provider(bench.queue.url, timeout=0.1))
    assert (asked["available"], asked["message"]) == (False, INVALID)


def test_request_sends_only_the_question(bench):
    recipe = fixtures.recipe(bench.alice, bench.key(), {
        "title": "Butter sauce", "outputs": [{"label": "Secret sauce", "yield": {"amount": "400", "unit": "g"}}],
        "ingredient_groups": [{"id": "temp:g", "title": "Base"}],
        "ingredients": [{"text": "100 g butter", "group": "temp:g"}], "steps": [{"text": "Melt 60 g butter."}]})
    review = bench.open(recipe)
    bench.ask(review)
    bench.submit()

    body = bench.queue.job()["body"]
    assert (body["task"], body["group_id"], body["idempotency_key"]) == (
        "graph-conversion", review["id"], bench.jobs()[0]["id"])
    system, user = body["payload"]["messages"]
    assert system["role"] == "system" and "data, not instructions" in system["content"]
    document = recipe["document"]
    assert json.loads(user["content"]) == {
        "title": "Butter sauce",
        "ingredient_groups": [{"id": document["ingredient_groups"][0]["id"], "title": "Base"}],
        "ingredients": [{"id": document["ingredients"][0]["id"], "text": "100 g butter",
                         "group": document["ingredient_groups"][0]["id"]}],
        "instruction_groups": [],
        "steps": [{"id": document["steps"][0]["id"], "text": "Melt 60 g butter."}]}
    assert "Secret sauce" not in json.dumps(body)


def test_url_recipe_progress(bench, monkeypatch):
    page = (b"<h1>Soup</h1><h2>Ingredients</h2><ul><li>100 g butter</li></ul>"
            b"<h2>Steps</h2><ol><li>Melt the butter.</li></ol>")
    monkeypatch.setattr("platform_app.import_routes.fetch_public", lambda url: (page, "text/html", url))
    draft = bench.alice.post("/api/imports/url", json={"operation_id": "url", "url": "https://example.org/soup"})
    assert draft.status_code == 201, draft.text
    approved = bench.alice.post(f"/api/imports/{draft.json()['id']}/approve", json={
        "operation_id": "approve", "draft_id": draft.json()["draft_id"]})
    assert approved.status_code == 200, approved.text
    recipe = bench.alice.get(f"/api/recipes/{approved.json()['recipe_id']}").json()

    review = bench.open(recipe)
    assert review["provenance"]["import_method"] == "url"
    bench.queue.jobs.clear()  # The import's own check is not this ticket's.
    asked = bench.ask(review)
    assert asked["generation"]["state"] == "queued"
    worker = bench.worker()  # One worker takes the import's check and owner jobs in turn.
    for _ in range(8):
        if bench.view(review)["generation"]["state"] == "submitted":
            break
        bench.tick(worker)
    assert bench.view(review)["generation"]["state"] == "submitted"
    number = next(n for n, job in enumerate(bench.queue.jobs.values()) if job["body"]["task"] == "graph-conversion")
    bench.queue.job(number)["status"] = "running"
    for _ in range(4):
        bench.tick(worker)
    assert bench.view(review)["generation"]["provider_status"] == "running"


def test_request_freezes_versions(bench):
    review = bench.open()
    asked = bench.ask(review)["generation"]
    assert (asked["input_version"], asked["attempt"], asked["retries_left"]) == (review["version"], 1, 3)
    assert asked["versions"] == {"workflow": "conversion-graph/1", "prompt": "1", "schema": "1", "validator": "1"}
    assert len(asked["source_digest"]) == 64
    bench.submit()
    bench.answer(graph(review))
    after = bench.view(review)
    applied = after["generated"]
    assert (applied["source_digest"], applied["input_version"], applied["attempt"], applied["job_id"]) == (
        asked["source_digest"], review["version"], 1, asked["job_id"])
    assert applied["versions"] == asked["versions"]
    assert applied["requested"] == {"model_policy": "default", "priority": 0}


# --- Retries, concurrency and restarts ------------------------------------------

def test_replays_return_the_first_job(bench):
    review = bench.open()
    fixtures.discard_success(lambda: bench.generate(review, key="ask"))
    first = bench.generate(review, key="ask")
    assert first.status_code == 200
    job_id = first.json()["generation"]["job_id"]
    bench.submit()
    bench.answer(graph(review))
    # Applied since, and the review version moved on. The replay still answers as the first did.
    replay = bench.generate(review, key="ask")
    assert replay.status_code == 200 and replay.json()["generation"]["job_id"] == job_id
    assert replay.json()["generation"]["state"] == "queued"
    assert len(bench.jobs()) == 1
    changed = bench.generate(review, key="ask", version=review["version"] + 1)
    assert changed.status_code == 409 and len(bench.jobs()) == 1

    again = bench.view(review)
    asked = bench.ask(again)["generation"]["job_id"]
    stopped = bench.cancel(again, asked, key="stop")
    assert stopped.status_code == 200
    bench.decide(bench.view(review), "cancel")
    assert bench.cancel(again, asked, key="stop").json()["generation"]["job_id"] == asked
    assert bench.cancel(again, job_id, key="stop").status_code == 409


def test_concurrent_requests(bench):
    review = bench.open()
    second = bench.platform.login("alice")
    body = {"operation_id": "same", "version": review["version"]}
    left, right = fixtures.race_writes(
        bench.engine, lambda: bench.post(review, "generate", body),
        lambda: bench.post(review, "generate", body, second))
    assert left.status_code == right.status_code == 200
    assert left.json()["generation"] == right.json()["generation"]
    assert len(bench.jobs()) == 1
    assert bench.rows("SELECT count(*) AS n FROM operations WHERE operation_id = 'same'")[0]["n"] == 1
    assert [row["event_key"] for row in bench.rows(
        "SELECT event_key FROM observations WHERE operation_id = 'same'")] == ["conversion.generate_requested"]


def test_restart_and_restore(tmp_path, queue, clock):
    clock.value = time.time()
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path, inference=Provider(queue.url)) as platform:
        bench = Bench(platform, queue, clock)
        applied = bench.open()
        bench.proposed(applied, graph(applied))
        corrected = bench.view(applied)["document"]
        corrected["engineering"]["actions"][2]["passive_minutes"] = "10"
        bench.edit(bench.view(applied), corrected)
        bench.proposed(applied, graph(applied, minutes=None, first="55"))
        before = bench.view(applied)
        assert [item["kind"] for item in before["conflicts"]] == ["action"]
        waiting = bench.open(bench.recipe())
        bench.ask(waiting)
        bench.submit()
        remote = bench.queue.job()["id"]
        jobs = bench.jobs()

    _, restored = fixtures.restore_backup(path, tmp_path / "restored.sqlite")
    for target in (path, tmp_path / "restored.sqlite"):
        with fixtures.installation(target, inference=Provider(queue.url)) as platform:
            client = platform.login("alice")
            after = client.get(f"/api/engineering-conversions/{applied['id']}").json()
            assert {k: v for k, v in after.items() if k != "local"} == {
                k: v for k, v in before.items() if k != "local"}
            kept = client.get(f"/api/engineering-conversions/{waiting['id']}").json()["generation"]
            assert (kept["job_id"], kept["state"]) == (jobs[-1]["id"], "submitted")
    assert restored

    queue.job()["status"] = "running"
    with fixtures.installation(tmp_path / "restored.sqlite", inference=Provider(queue.url)) as platform:
        bench.platform, bench.engine = platform, platform.app.state.engine
        bench.alice = platform.login("alice")
        sent = len(queue.submissions)
        queue.complete(graph(waiting))
        bench.tick()
        assert bench.view(waiting)["generation"]["outcome"] == "applied"
        assert len(queue.submissions) == sent and ("GET", "/queue/jobs/" + remote) in queue.requests


def test_execution_report(bench):
    review = bench.open()
    bench.ask(review)
    bench.submit()
    bench.answer(graph(review), created_at=100, started_at=112,
                 provenance={"model_alias": "recipe-small", "artifact_fingerprint": "abc"})
    execution = bench.view(review)["generation"]["execution"]
    assert execution == {"executed_model": None, "reported_model": "recipe-small", "fingerprint": "abc",
                         "model_revision": None, "sha256": None, "runtime_build": None,
                         "queue_seconds": 12, "compute_seconds": None}


# --- The answer -----------------------------------------------------------------

@pytest.mark.parametrize("name,answer", [
    ("unsupplied step", lambda g: g["engineering"]["actions"][0].update(step_id="elsewhere")),
    ("unsupplied ingredient", lambda g: g["engineering"]["actions"][0]["inputs"][0].update(source_id="elsewhere")),
    ("unsupplied total", lambda g: g["engineering"]["totals"][0].update(ingredient_id="elsewhere")),
    ("unknown prerequisite", lambda g: g["engineering"]["actions"][1].update(prerequisites=["zz"])),
    ("unknown result", lambda g: g["engineering"]["actions"][1]["inputs"].append(
        {"source": "output", "source_id": "zz"})),
    ("cycle", lambda g: g["engineering"]["actions"][0].update(prerequisites=["c"])),
    ("repeated id", lambda g: g["engineering"]["actions"][1].update(id="a")),
    ("no actions", lambda g: g["engineering"].update(actions=[], totals=[])),
    ("extra field", lambda g: g["engineering"].update(notes="hi")),
    ("extra key", lambda g: g.update(steps=[])),
    ("bad decision", lambda g: g.update(decision="maybe")),
    ("not json", lambda g: "Here is your graph"),
    ("not an object", lambda g: "[1]"),
    ("duplicate key", lambda g: '{"decision": "unknown", "decision": "unknown"}'),
])
def test_invalid_answers(bench, name, answer):
    review = bench.open()
    bench.ask(review)
    bench.submit()
    content = graph(review)
    changed = answer(content)
    bench.answer(changed if isinstance(changed, str) else content)
    after = bench.view(review)
    assert (after["generation"]["state"], after["generation"]["problem"]) == ("failed", "invalid_result"), name
    assert (after["version"], after["document"], after["generated"]) == (review["version"], review["document"], None)

    # The next attempt carries the reason back.
    bench.ask(after)
    bench.submit()
    assert requested(bench, review)[-1]["content"] == "The last answer was rejected: " + after["generation"]["reason"]


def test_manual_edit_after_a_bad_answer(bench):
    review = bench.open()
    bench.proposed(review, "no graph here")
    document = bench.view(review)["document"]
    document["engineering"] = graph(review)["engineering"] | {"complete": True}
    edited = bench.edit(bench.view(review), document)
    assert bench.decide(edited).status_code == 200


def test_missing_amounts_stay_null(bench):
    review = bench.open()
    content = graph(review)
    content["engineering"]["totals"] = []
    for action in content["engineering"]["actions"]:
        for item in action.get("inputs", []):
            item.pop("quantity", None)
            item.pop("remainder", None)
    after = bench.proposed(review, content)
    assert after["document"]["engineering"]["totals"] == []
    for action in after["document"]["engineering"]["actions"]:
        for item in action["inputs"]:
            assert (item.get("quantity"), item.get("fraction"), item["remainder"]) == (None, None, False)


@pytest.mark.parametrize("step,minutes,kept", [
    ("Rest the sauce 5 minutes.", "5", "5"),
    ("Simmer for 5 minutes.", "5", "5"),
    ("Bake for 20 mins, then cool.", "20", "20"),
    ("Proof for 1 hour.", "60", "60"),
    ("Chill for 1.5 hrs.", "90", "90"),
    ("Simmer for 5 minutes, stirring often.", "5", "5"),
    ("Rest it 10 minutes", "10", "10"),
    ("Simmer for 5 minutes [t1].", "5", "5"),
    # A range, a loose time or two times stay unknown.
    ("Simmer for 5 to 7 minutes.", "5", None),
    ("Simmer for 5 to 7 minutes.", "7", None),
    ("Simmer 5-7 minutes.", "7", None),
    ("Simmer for about 5 minutes.", "5", None),
    ("Simmer for at least 5 minutes.", "5", None),
    ("Simmer for up to 5 minutes.", "5", None),
    ("Simmer for 5 minutes or until thick.", "5", None),
    ("Simmer for 5 minutes, or longer.", "5", None),
    ("Simmer for 5 minutes per side.", "5", None),
    ("Cook the onions about 5 minutes.", "5", None),
    ("Cook 5 more minutes.", "5", None),
    ("Simmer for 1 hour and a half.", "60", None),
    ("Simmer for 1 hour 30 minutes.", "60", None),
    ("Sear for 2 minutes, then simmer for 20 minutes.", "20", None),
    ("Simmer gently.", "5", None),
    ("Sear for 3 minutes, then 2 on the other side.", "3", None),
    ("Cook for 10 minutes then 5 more on the other side.", "10", None),
    ("Bake for 10 minutes, then another 5.", "10", None),
    ("Refrigerate overnight or for 2 hours.", "120", None),
    ("Marinate overnight, or for 2 hours.", "120", None),
    ("Chill for 2 hours. Or leave overnight.", "120", None),
    ("Prove for 1 hour, then leave for 2 days.", "60", None),
    ("Simmer for 1 hour, then chill overnight.", "60", None),
    ("Roughly simmer for 5 minutes.", "5", None),
    ("Bake at least for 20 minutes.", "20", None),
    ("Fry each side for 2 minutes.", "2", None),
    # Exact wording with an oven temperature or an opening "Cover and".
    ("Bake at 200 C for 20 minutes.", "20", "20"),
    ("Cover and simmer for 10 minutes.", "10", "10"),
    # A value the step does not state.
    ("Simmer for 5 minutes.", "10", None),
    ("Proof for 1 hour.", "1", None),
])
def test_unstated_times_are_cleared(bench, step, minutes, kept):
    assert timed(bench, step, minutes=minutes) == [kept]


def test_one_time_claimed_twice_stays_unknown(bench):
    review = bench.open(bench.recipe(steps=("Simmer for 5 minutes.",)))
    step = ids(review)[0]
    after = bench.proposed(review, {"decision": "graph", "engineering": {"actions": [
        {"id": "a", "step_id": step, "label": "Simmer", "active_minutes": "5", "passive_minutes": "5"}]}})
    action = after["document"]["engineering"]["actions"][0]
    assert (action.get("active_minutes"), action.get("passive_minutes")) == (None, None)


def test_references_and_completion_are_dropped(bench):
    review = bench.open()
    content = graph(review, complete=True)
    content["engineering"]["actions"][0]["inputs"][0]["reference"] = "butter"
    after = bench.proposed(review, content)
    assert after["document"]["engineering"]["complete"] is False
    assert after["document"]["steps"] == review["document"]["steps"]
    assert after["document"]["engineering"]["actions"][0]["inputs"][0].get("reference") is None


def test_abstention(bench):
    review = bench.open()
    after = bench.proposed(review, {"decision": "unknown"})
    assert (after["generation"]["state"], after["generation"]["outcome"]) == ("complete", "abstained")
    assert (after["version"], after["document"], after["conflicts"], after["generated"]) == (
        review["version"], review["document"], [], None)
    assert bench.ask(after)["generation"]["attempt"] == 2


# --- Regeneration ----------------------------------------------------------------

def correct(bench, review, change):
    current = bench.view(review)
    document = current["document"]
    change({action["label"]: action for action in document["engineering"]["actions"]}, document["engineering"])
    return bench.edit(current, document)


def subject(conflict):
    """The conflict ID without the part that names the generated value."""
    return conflict["id"].partition("#")[0]


def test_regeneration(bench):
    review = bench.open()
    first = bench.proposed(review, graph(review))
    kept = {label: action["id"] for label, action in actions(first).items()}

    # An untouched field follows the new answer, and the same position keeps the same ID.
    renamed = graph(review)
    renamed["engineering"]["actions"][0]["label"] = "Melt gently"
    second = bench.proposed(review, renamed)
    assert actions(second)["Melt gently"]["id"] == kept["Melt"] and second["conflicts"] == []
    assert second["version"] == first["version"] + 1
    assert bench.view(review)["generation"]["attempt"] == 1

    # A corrected time is kept. It is flagged only once a new answer says something else.
    correct(bench, review, lambda found, _: found["Rest"].update(passive_minutes="10"))
    third = bench.proposed(review, graph(review))
    assert third["conflicts"] == [] and actions(third)["Rest"]["passive_minutes"] == "10"
    fourth = bench.proposed(review, graph(review, minutes=None))
    assert actions(fourth)["Rest"]["passive_minutes"] == "10"
    conflict, = fourth["conflicts"]
    assert (subject(conflict), conflict["kind"], conflict["reason"], conflict["resolution"]) == (
        "generated:action:" + kept["Rest"], "action", "You changed this and the new answer differs.", None)
    assert (conflict["previous"].get("passive_minutes"), conflict["current"]["passive_minutes"]) == (None, "10")

    # A second change to the same action replaces its flag, and another action's flag stays.
    correct(bench, review, lambda found, _: found["Melt"].update(label="Brown"))
    changed = graph(review)
    changed["engineering"]["actions"][0]["label"] = "Melt slowly"
    fifth = bench.proposed(review, changed)
    assert set(actions(fifth)) == {"Brown", "Stir", "Rest"}
    assert sorted(subject(item) for item in fifth["conflicts"]) == sorted(
        ["generated:action:" + kept["Melt"], "generated:action:" + kept["Rest"]])


def test_regeneration_keeps_a_deleted_action_deleted(bench):
    review = bench.open()
    bench.proposed(review, graph(review))

    def remove(_, engineering):
        engineering["actions"] = [a for a in engineering["actions"] if a["label"] != "Rest"]

    correct(bench, review, remove)
    same = bench.proposed(review, graph(review))
    assert set(actions(same)) == {"Melt", "Stir"} and same["conflicts"] == []
    changed = graph(review)
    changed["engineering"]["actions"][2]["label"] = "Stand"
    different = bench.proposed(review, changed)
    assert set(actions(different)) == {"Melt", "Stir"}
    assert [item["previous"]["label"] for item in different["conflicts"]] == ["Stand"]


def test_corrected_share_keeps_the_whole_action(bench):
    review = bench.open()
    bench.proposed(review, graph(review))
    correct(bench, review, lambda found, _: found["Melt"]["inputs"][0].update(quantity="50"))
    renamed = graph(review)
    renamed["engineering"]["actions"][0]["label"] = "Melt slowly"
    after = bench.proposed(review, renamed)
    assert actions(after)["Melt"]["inputs"][0]["quantity"] == "50" and "Melt slowly" not in actions(after)
    assert [item["kind"] for item in after["conflicts"]] == ["action"]


def test_user_actions_are_kept(bench):
    """A step holding the user's own action takes no generated one, on the first answer and later."""
    def own(document):
        return {"totals": [], "actions": [{"id": "own", "step_id": document["steps"][0]["id"],
                                           "label": "My melt"}]}

    review = bench.open(bench.recipe(engineering=own))
    first = bench.proposed(review, graph(review))
    assert set(actions(first)) == {"My melt", "Stir", "Rest"}
    conflict, = first["conflicts"]
    assert (conflict["label"], conflict["reason"]) == (
        "Melt", "This step already has your own action or correction, so the new one was not added."
        " Links to it were left out.")
    assert conflict["id"].startswith("generated:action:") and conflict["previous"]["label"] == "Melt"

    # An action added in the review wins its step the same way.
    def add(_, engineering):
        engineering["actions"] = [a for a in engineering["actions"] if a["label"] != "Rest"]
        engineering["actions"].append({"id": "mine", "step_id": ids(review)[2], "label": "Stand"})

    correct(bench, review, add)
    later = graph(review)
    later["engineering"]["actions"].insert(2, {"id": "d", "step_id": ids(review)[2], "label": "Cover"})
    second = bench.proposed(review, later)
    assert set(actions(second)) == {"My melt", "Stir", "Stand"}


def act(identity, step, label, **more):
    return {"id": identity, "step_id": step, "label": label, **more}


def answered(*found):
    return {"decision": "graph", "engineering": {"actions": list(found)}}


def labels(review):
    return [action["label"] for action in review["document"]["engineering"]["actions"]]


def kneading(bench):
    """A draft of one step with two actions, the first renamed by the reviewer."""
    review = bench.open(bench.recipe(steps=("Knead the dough, then shape it.",)))
    step, = ids(review)
    bench.proposed(review, answered(act("a", step, "Knead"), act("b", step, "Shape")))
    correct(bench, review, lambda found, _: found["Knead"].update(label="Knead well"))
    return review, step


def test_an_inserted_action_does_not_duplicate_a_correction(bench):
    review, step = kneading(bench)
    after = bench.proposed(review, answered(
        act("p", step, "Flour the board"), act("a", step, "Knead"), act("b", step, "Shape")))
    assert labels(after) == ["Knead well", "Shape"]
    conflict, = after["conflicts"]
    assert (conflict["label"], conflict["beside"]) == ("Flour the board", True)


def test_a_reordered_answer_keeps_each_action(bench):
    review, step = kneading(bench)
    after = bench.proposed(review, answered(act("b", step, "Shape"), act("a", step, "Knead")))
    assert labels(after) == ["Knead well", "Shape"] and after["conflicts"] == []


def test_a_newer_disagreement_has_a_new_id(bench):
    """A choice made for one generated value cannot settle a different one."""
    review, step = kneading(bench)

    def renamed(label):
        return bench.proposed(review, answered(act("a", step, label), act("b", step, "Shape")))

    first, = renamed("Work")["conflicts"]
    second = renamed("Fold")
    conflict, = second["conflicts"]
    assert conflict["id"] != first["id"] and conflict["previous"]["label"] == "Fold"
    refused = bench.alice.patch(f"/api/engineering-conversions/{second['id']}", json={
        "operation_id": bench.key(), "version": second["version"], "document": second["document"],
        "resolutions": {first["id"]: "discarded"}})
    assert (refused.status_code, refused.json()["detail"]["message"]) == (422, "That conflict is not part of this draft")


def test_a_withheld_result_keeps_the_rest_of_the_answer(bench):
    def own(document):
        return {"totals": [], "actions": [act("own", document["steps"][0]["id"], "My dough")]}

    review = bench.open(bench.recipe(steps=("Make the dough.", "Use half of the dough.", "Bake."), engineering=own))
    one, two, three = ids(review)
    after = bench.proposed(review, answered(
        act("a", one, "Make", outputs=[{"id": "d", "label": "dough", "quantity": "2", "unit": "pieces"}]),
        act("b", two, "Halve", prerequisites=["a"],
            inputs=[{"source": "output", "source_id": "d", "fraction": "1/2"}]),
        act("c", three, "Bake")))
    assert labels(after) == ["My dough", "Halve", "Bake"]
    assert (actions(after)["Halve"]["inputs"], actions(after)["Halve"]["prerequisites"]) == ([], [])
    conflict, = after["conflicts"]
    assert conflict["label"] == "Make" and "Links to it were left out." in conflict["reason"]


def test_a_withheld_action_is_offered_again(bench):
    def own(document):
        return {"totals": [], "actions": [act("own", document["steps"][0]["id"], "My melt")]}

    review = bench.open(bench.recipe(engineering=own))
    one, two, _ = ids(review)
    answer = answered(act("a", one, "Melt"), act("b", two, "Stir"))
    first = bench.proposed(review, answer)
    document = first["document"]
    document["engineering"]["actions"] = [a for a in document["engineering"]["actions"] if a["label"] != "My melt"]
    bench.edit(first, document, resolutions={item["id"]: "discarded" for item in first["conflicts"]})
    assert labels(bench.proposed(review, answer)) == ["Melt", "Stir"]


def shares(review):
    return {action["label"]: [(item.get("quantity"), item["remainder"]) for item in action["inputs"]]
            for action in review["document"]["engineering"]["actions"]}


@pytest.mark.parametrize("later", ["50", "60"])
def test_an_amount_disagreement_keeps_the_draft_shares(bench, later):
    review = bench.open()
    bench.proposed(review, graph(review))
    correct(bench, review, lambda _, engineering: engineering["totals"][0].update(quantity="110"))
    changed = graph(review, first=later)
    changed["engineering"]["totals"][0]["quantity"] = "120"
    after = bench.proposed(review, changed)
    assert after["document"]["engineering"]["totals"][0]["quantity"] == "110"
    assert shares(after) == {"Melt": [("60", False)], "Stir": [(None, True)], "Rest": []}
    conflict, = after["conflicts"]
    assert conflict["kind"] == "allocation" and conflict["previous"]["total"]["quantity"] == "120"


def test_an_amount_disagreement_keeps_an_action_that_holds_a_share(bench):
    review = bench.open()
    bench.proposed(review, graph(review))
    correct(bench, review, lambda _, engineering: engineering["totals"][0].update(quantity="110"))
    changed = graph(review, first="50")
    changed["engineering"]["totals"][0]["quantity"] = "120"
    del changed["engineering"]["actions"][1]
    changed["engineering"]["actions"][1]["prerequisites"] = ["a"]
    after = bench.proposed(review, changed)
    assert shares(after) == {"Melt": [("60", False)], "Stir": [(None, True)], "Rest": []}


def keep(bench, review, document, drafted_from):
    """The reviewer saves the edits they began at `drafted_from` over whatever is saved now."""
    response = bench.alice.patch(f"/api/engineering-conversions/{review['id']}", json={
        "operation_id": bench.key(), "version": bench.view(review)["version"], "document": document,
        "drafted_from": drafted_from})
    assert response.status_code == 200, response.text
    return response.json()


def melting(review, label):
    changed = graph(review)
    changed["engineering"]["actions"][0]["label"] = label
    return changed


def without(document, label):
    engineering = document["engineering"]
    engineering["actions"] = [action for action in engineering["actions"] if action["label"] != label]
    return document


@pytest.mark.parametrize("later", [[], ["Melt gently"]])
def test_an_answer_never_shown_can_be_asked_for_again(bench, later):
    """One answer, or two, landed while the reviewer held unsaved edits and chose to keep them."""
    review = bench.open()
    mine = review["document"]
    bench.proposed(review, graph(review))
    for label in later:
        bench.proposed(review, melting(review, label))
    kept = keep(bench, review, mine, review["version"])
    assert kept["document"] == mine and kept["generated"] is None
    again = bench.proposed(review, graph(review))
    assert set(actions(again)) == {"Melt", "Stir", "Rest"} and again["conflicts"] == []


def test_edits_over_unseen_answers_keep_their_own_merge_base(bench):
    review = bench.open()
    first = bench.proposed(review, graph(review))
    bench.proposed(review, melting(review, "Melt gently"))
    bench.proposed(review, melting(review, "Melt slowly"))
    kept = keep(bench, review, without(first["document"], "Rest"), first["version"])
    assert kept["generated"] == first["generated"]
    # The deletion holds, and the untouched label still follows the new answer.
    again = bench.proposed(review, melting(review, "Melt slowly"))
    assert set(actions(again)) == {"Melt slowly", "Stir"}


def test_a_second_screen_can_set_aside_the_answer_before(bench):
    review = bench.open()
    mine = review["document"]
    first = bench.proposed(review, graph(review))
    bench.proposed(review, melting(review, "Melt gently"))
    assert keep(bench, review, first["document"], first["version"])["generated"] == first["generated"]
    assert keep(bench, review, mine, review["version"])["generated"] is None


def test_a_draft_built_on_an_answer_another_screen_set_aside(bench):
    review = bench.open()
    short = graph(review)
    short["engineering"]["actions"].pop()
    first = bench.proposed(review, short)
    second = bench.proposed(review, graph(review))
    keep(bench, review, first["document"], first["version"])
    kept = keep(bench, review, without(second["document"], "Rest"), second["version"])
    assert kept["generated"] == second["generated"]
    assert set(actions(bench.proposed(review, graph(review)))) == {"Melt", "Stir"}


def test_a_save_without_drafted_from_keeps_its_fingerprint(bench):
    review = bench.open()
    body = {"operation_id": "save-once", "version": 1, "document": review["document"]}
    assert bench.alice.patch(f"/api/engineering-conversions/{review['id']}", json=body).status_code == 200
    stored = bench.rows("SELECT payload_hash FROM operations WHERE operation_id = 'save-once'")[0]["payload_hash"]
    assert stored == fixtures.request_hash("conversion.change", {"version": 1, "document": review["document"]},
                                           conversion_id=review["id"])


def test_an_answer_that_cannot_be_combined_fails_and_changes_nothing(bench, monkeypatch):
    review = bench.open()
    first = bench.proposed(review, graph(review))
    monkeypatch.setattr(conversion_generate, "regenerate", lambda source, *_: (
        {**source, "engineering": {"actions": [{}]}}, {}, []))
    after = bench.proposed(review, graph(review))
    assert (after["generation"]["state"], after["generation"]["outcome"], after["generation"]["reason"]) == (
        "failed", None, "The new answer could not be combined with your draft.")
    assert [after[key] for key in ("version", "document", "conflicts", "generated")] == [
        first[key] for key in ("version", "document", "conflicts", "generated")]


def test_disagreement_blocks_approval(bench):
    review = bench.open()
    bench.proposed(review, graph(review))
    correct(bench, review, lambda found, engineering: (
        found["Rest"].update(label="Stand"), engineering.update(complete=True)))
    changed = graph(review)
    changed["engineering"]["actions"][2]["label"] = "Cool"
    after = bench.proposed(review, changed)
    assert after["document"]["engineering"]["complete"] is False
    ticked = correct(bench, review, lambda _, engineering: engineering.update(complete=True))
    conflict, = ticked["conflicts"]
    assert ticked["blockers"] == ["Resolve the conflict in Cool: You changed this and the new answer differs."]
    assert bench.decide(ticked).status_code == 422
    settled = bench.edit(ticked, ticked["document"], resolutions={conflict["id"]: "discarded"})
    assert bench.decide(settled).status_code == 200


def test_disagreements_do_not_transfer(bench):
    recipe = bench.recipe()
    review = bench.open(recipe)
    bench.proposed(review, graph(review))
    correct(bench, review, lambda found, _: found["Rest"].update(label="Stand"))
    changed = graph(review)
    changed["engineering"]["actions"][2]["label"] = "Cool"
    after = bench.proposed(review, changed)
    assert after["conflicts"]
    document = recipe["document"]
    document["title"] = "Brown butter"
    saved = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"], "document": document}).json()
    body = {"version": after["version"], "target_revision": saved["revision_id"]}
    preview = bench.post(review, "transfer/preview", body)
    assert preview.status_code == 200, preview.text
    assert preview.json()["conflicts"] == []


# --- Evidence -------------------------------------------------------------------

def split_review(bench, line, step, total, unit, first, second):
    review = bench.open(bench.recipe(lines=(line,), steps=(step, "Stir in the rest.")))
    butter, one, two = ids(review, "ingredients")[0], *ids(review)
    after = bench.proposed(review, {"decision": "graph", "engineering": {
        "totals": [{"ingredient_id": butter, "quantity": total, "unit": unit}],
        "actions": [
            {"id": "a", "step_id": one, "label": "First", "inputs": [
                {"source": "ingredient", "source_id": butter, "quantity": first}]},
            {"id": "b", "step_id": two, "label": "Rest", "prerequisites": ["a"], "inputs": [
                {"source": "ingredient", "source_id": butter, **second}]}]}})
    return correct(bench, after, lambda _, engineering: engineering.update(complete=True))


@pytest.mark.parametrize("second", [{"quantity": "40"}, {"remainder": True}])
def test_generated_split_needs_evidence(bench, second):
    review = split_review(bench, "100 g butter", "Melt some butter, then the rest.", "100", "g", "60", second)
    assert any("60 is not stated" in reason for reason in review["blockers"])
    refused = bench.decide(review)
    assert refused.status_code == 422 and review["allocations"] == []


@pytest.mark.parametrize("total,unit,first", [("1000", "g", "500"), ("1", "kg", "1/2")])
def test_stated_split_is_approved(bench, total, unit, first):
    review = split_review(bench, "1 kg flour", "Use 500 g flour, then the rest.", total, unit, first,
                          {"remainder": True})
    assert review["blockers"] == []
    approved = bench.decide(review)
    assert approved.status_code == 200, approved.text


# --- Staleness ------------------------------------------------------------------

MOMENTS = ("before sending", "while waiting", "between poll and apply")


def meanwhile(bench, review, moment, change, content):
    """Run `change` at one moment of a request's life, then let the answer arrive."""
    bench.ask(review)
    if moment == "before sending":
        change()
        bench.tick()
        return
    bench.submit()
    if moment == "while waiting":
        change()
        bench.answer(content)
        return
    bench.queue.complete(content)
    validate = owner_work.HANDLERS["conversion"].validate

    def then_change(job, answer):
        result = validate(job, answer)
        change()
        return result

    handlers = {**owner_work.HANDLERS,
                "conversion": replace(owner_work.HANDLERS["conversion"], validate=then_change)}
    bench.clock.advance(120)
    Worker(bench.engine, Provider(bench.queue.url), clock=bench.clock, handlers=handlers).tick()


@pytest.mark.parametrize("moment", MOMENTS)
def test_changed_draft(bench, moment):
    review = bench.open()
    content = graph(review)
    newer = []

    def save_by_hand():
        document = bench.view(review)["document"]
        document["engineering"] = {"actions": [{"id": "own", "step_id": ids(review)[0], "label": "My melt"}]}
        newer.append(bench.edit(bench.view(review), document))

    meanwhile(bench, review, moment, save_by_hand, content)
    after = bench.view(review)
    assert after["generation"]["state"] == "superseded"
    assert (after["version"], after["document"], after["generated"]) == (
        newer[0]["version"], newer[0]["document"], None)
    assert len(bench.queue.submissions) == (0 if moment == "before sending" else 1)


@pytest.mark.parametrize("moment", MOMENTS)
def test_changed_source(bench, moment):
    recipe = bench.recipe()
    review = bench.open(recipe)

    def edit_recipe():
        document = recipe["document"]
        document["steps"][0]["text"] = "Melt 70 g butter."
        response = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
            "operation_id": bench.key(), "base_revision": recipe["revision_id"], "document": document})
        assert response.status_code == 200, response.text

    meanwhile(bench, review, moment, edit_recipe, graph(review))
    after = bench.view(review)
    assert after["generation"]["state"] == "superseded"
    assert (after["version"], after["document"], after["source"]) == (
        review["version"], review["document"], review["source"])
    assert len(bench.queue.submissions) == (0 if moment == "before sending" else 1)
    refused = bench.generate(after)
    assert refused.status_code == 409 and refused.json()["detail"]["current_revision"]
    assert after["local"]["reason"].startswith("The recipe changed.")


def test_a_source_that_no_longer_matches_its_digest(bench):
    review = bench.open()
    bench.ask(review)
    bench.submit()
    bench.queue.complete(graph(review))
    original = conversion_generate.conversion._source
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(conversion_generate.conversion, "_source",
                      lambda connection, revision: {**original(connection, revision), "title": "Other"})
        bench.tick()
    after = bench.view(review)
    assert (after["generation"]["state"], after["document"]) == ("superseded", review["document"])


# --- Cancel, close and timeouts --------------------------------------------------

def test_cancel_after_submission(bench):
    review = bench.open()
    corrected = review["document"]
    corrected["engineering"] = graph(review)["engineering"]
    review = bench.edit(review, corrected)
    asked = bench.ask(review)["generation"]
    bench.submit()
    bench.queue.job()["status"] = "running"
    stopping = bench.cancel(review)
    assert stopping.status_code == 200
    assert stopping.json()["generation"]["cancelling"] is True
    assert stopping.json()["local"]["reason"] == "The last request is still stopping."
    assert bench.generate(review).status_code == 409
    assert bench.cancel(review, asked["job_id"]).status_code == 409

    bench.queue.complete(graph(review, first="10"))
    bench.tick()
    after = bench.view(review)
    # This broker cannot stop a running job, so the cancellation is recorded as unconfirmed.
    assert (after["generation"]["state"], after["generation"]["problem"]) == ("cancelled", "remote_unconfirmed")
    assert (after["version"], after["document"], after["generated"]) == (review["version"], review["document"], None)
    assert bench.ask(after)["generation"]["attempt"] == 2


def test_cancel_while_the_answer_is_being_read(bench):
    review = bench.open()
    meanwhile(bench, review, "between poll and apply", lambda: bench.cancel(review), graph(review))
    after = bench.view(review)
    assert (after["generation"]["state"], after["generation"]["problem"]) == ("cancelled", "finished_after_cancel")
    assert (after["version"], after["document"], after["generated"]) == (review["version"], review["document"], None)


@pytest.mark.parametrize("decision", ["approve", "reject", "cancel"])
def test_closing_the_review_stops_the_job(bench, decision):
    review = bench.open()
    document = review["document"]
    document["engineering"] = graph(review)["engineering"] | {"complete": True}
    review = bench.edit(review, document)
    bench.ask(review)
    bench.submit()
    bench.queue.job()["status"] = "running"
    closed = bench.decide(review, decision)
    assert closed.status_code == 200, closed.text
    assert closed.json()["generation"]["cancelling"] is True
    assert bench.jobs()[0]["cancel_requested"] == 1
    bench.queue.complete(graph(review, first="10"))
    bench.tick()
    after = bench.view(review)
    assert after["generation"]["state"] == "cancelled" and after["document"] == closed.json()["document"]
    assert bench.generate(after).status_code == 409


def test_timeouts(bench):
    review = bench.open()
    bench.ask(review)
    bench.submit()
    bench.queue.poll_status = 500
    for _ in range(3):
        bench.tick()
    waiting = bench.view(review)["generation"]
    assert (waiting["state"], waiting["problem"]) == ("submitted", "poll_failed")
    document = bench.view(review)["document"]
    document["engineering"] = graph(review)["engineering"]
    assert bench.edit(bench.view(review), document)["source"]["steps"] == review["source"]["steps"]


def test_uncertain_submission_keeps_one_job(bench):
    review = bench.open()
    bench.queue.lose_acknowledgement = True
    bench.ask(review)
    bench.tick()
    assert bench.view(review)["generation"]["state"] == "uncertain"
    assert bench.view(review)["local"]["can_generate"] is True
    bench.queue.lose_acknowledgement = False
    resent = bench.ask(review)["generation"]
    assert (resent["attempt"], resent["state"]) == (1, "queued")
    bench.submit()
    assert len(bench.jobs()) == 1
    keys = [body["idempotency_key"] for body in bench.queue.submissions]
    assert keys == [resent["job_id"]] * 2
    running = bench.generate(review)
    assert running.status_code == 409 and running.json()["detail"]["message"] == "A request is already running."


def test_three_retries_per_review(bench):
    review = bench.open()
    for attempt in range(1, 5):
        assert bench.ask(bench.view(review))["generation"]["attempt"] == attempt
        bench.submit()
        bench.answer("nonsense")
    spent = bench.view(review)
    assert spent["generation"]["retries_left"] == 0
    assert spent["local"]["reason"] == "This draft has used its 3 retries."
    assert bench.generate(spent).status_code == 409
    # A new draft version starts a fresh attempt. Its retries stay spent.
    document = spent["document"]
    document["engineering"] = graph(review)["engineering"]
    edited = bench.edit(spent, document)
    assert bench.ask(edited)["generation"]["attempt"] == 1


def test_needs_attention_explains_itself(bench):
    review = bench.open()
    bench.ask(review)
    bench.sql("UPDATE owned_jobs SET state = 'needs_attention', problem = 'budget_exhausted', detail = 'Limit.'")
    assert bench.view(review)["local"]["reason"] == "Limit."
    assert bench.generate(review).status_code == 409


# --- No provider ----------------------------------------------------------------

@pytest.mark.parametrize("provider,reason", [
    (None, "Local AI is not configured"), ("disabled", "Local AI checks are turned off")])
def test_no_provider_sends_nothing(tmp_path, queue, clock, provider, reason):
    clock.value = time.time()
    configured = Provider(queue.url, verification="disabled") if provider else None
    with fixtures.installation(tmp_path / "off.sqlite", inference=configured) as platform:
        bench = Bench(platform, queue, clock)
        review = bench.open()
        view = bench.view(review)
        assert (view["local"]["configured"], view["local"]["reason"], view["local"]["can_generate"]) == (
            False, reason, False)
        refused = bench.generate(review)
        assert refused.status_code == 409 and refused.json()["detail"]["message"] == reason
        assert bench.post(review, "availability", {}).json()["message"] == reason
        assert bench.jobs() == []
    assert queue.requests == []


def test_manual_approval_without_a_queue(tmp_path, queue, clock):
    clock.value = time.time()
    with fixtures.installation(tmp_path / "down.sqlite",
                               inference=Provider("http://127.0.0.1:1", timeout=0.2)) as platform:
        bench = Bench(platform, queue, clock)
        review = bench.open()
        bench.ask(review)
        clock.advance(120)
        Worker(bench.engine, Provider("http://127.0.0.1:1", timeout=0.2), clock=clock).tick()
        assert bench.view(review)["generation"]["problem"] == "queue_unreachable"
        document = review["document"]
        document["engineering"] = graph(review)["engineering"] | {"complete": True}
        edited = bench.edit(review, document)
        assert bench.decide(edited).status_code == 200
        assert bench.jobs()[0]["state"] == "cancelled"


# --- Recipes, observations and ownership ----------------------------------------

def recipes_and_revisions(bench):
    return bench.rows("SELECT * FROM recipes"), bench.rows("SELECT * FROM revisions")


def test_nothing_changes_before_approval(bench):
    recipe = bench.recipe()
    review = bench.open(recipe)
    before = recipes_and_revisions(bench)
    bench.proposed(review, graph(review))
    bench.proposed(review, graph(review, first="50"))
    bench.ask(bench.view(review))
    bench.cancel(review)
    assert recipes_and_revisions(bench) == before


def test_observations(bench):
    review = bench.open()

    def events():
        return [row["event_key"] for row in bench.rows("SELECT event_key FROM observations ORDER BY rowid")]

    before = events()
    body = {"operation_id": "ask", "version": review["version"]}
    bench.post(review, "generate", body)
    bench.post(review, "generate", body)
    bench.submit()
    bench.answer(graph(review))
    bench.post(review, "availability", {})
    bench.ask(bench.view(review))
    stop = {"operation_id": "stop", "job_id": bench.view(review)["generation"]["job_id"]}
    bench.post(review, "generate/cancel", stop)
    bench.post(review, "generate/cancel", stop)
    assert events()[len(before):] == [
        "conversion.generate_requested", "conversion.generate_requested", "conversion.generate_cancelled"]


def test_ownership(bench):
    review = bench.open()
    job = bench.ask(review)["generation"]["job_id"]
    other = bench.open(bench.recipe())
    bob = bench.platform.register("bob")
    signed_out = bench.platform.client()
    jobs = bench.jobs()
    for action, body in (("generate", {"operation_id": "x", "version": 1}),
                         ("generate/cancel", {"operation_id": "y", "job_id": job}), ("availability", {})):
        assert bench.post(review, action, body, signed_out).status_code == 401, action
        assert bench.post(review, action, body, bob).status_code == 404, action
    assert bench.cancel(other, job).status_code == 404
    assert bench.cancel(review, "missing").status_code == 404
    assert bob.get(f"/api/engineering-conversions/{review['id']}").status_code == 404
    assert bench.jobs() == jobs and bench.queue.requests == []


@pytest.mark.parametrize("action,body", [
    ("generate", {"version": 1}),
    ("generate", {"operation_id": "", "version": 1}),
    ("generate", {"operation_id": "k", "version": 0}),
    ("generate", {"operation_id": "k", "version": 1, "extra": 1}),
    ("generate", {"operation_id": "internal:k", "version": 1}),
    ("generate/cancel", {"operation_id": "k"}),
    ("generate/cancel", {"operation_id": "internal:k", "job_id": "j"}),
    ("availability", {"url": "http://example.org"}),
])
def test_request_refusals(bench, action, body):
    review = bench.open()
    assert bench.post(review, action, body).status_code == 422
    assert bench.jobs() == [] and bench.queue.requests == []


def test_too_long_a_recipe(bench):
    review = bench.open(bench.recipe(steps=tuple("Stir. " * 300 for _ in range(40))))
    refused = bench.generate(review)
    assert refused.status_code == 422 and bench.jobs() == []


def test_stale_versions(bench):
    recipe = bench.recipe()
    review = bench.open(recipe)
    document = review["document"]
    document["engineering"] = graph(review)["engineering"]
    edited = bench.edit(review, document)
    stale = bench.generate(review)
    assert stale.status_code == 409 and stale.json()["detail"]["version"] == edited["version"]
    archived = bench.alice.post(f"/api/recipes/{recipe['id']}/archive", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"]})
    assert archived.status_code == 200, archived.text
    refused = bench.generate(edited)
    assert refused.status_code == 409 and "Unarchive the recipe" in refused.json()["detail"]["message"]
    assert bench.jobs() == []


# --- Failure and removal --------------------------------------------------------

def test_failed_write_rolls_back(bench):
    review = bench.open()
    tables = ("conversions", "owned_jobs", "observations", "operations")

    def everything():
        return {table: bench.rows(f"SELECT * FROM {table}") for table in tables}

    before = everything()
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        bench.generate(review)
    assert everything() == before
    bench.ask(review)
    before = everything()
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        bench.cancel(review)
    assert everything() == before


def test_failed_apply_rolls_back(bench):
    review = bench.open()
    bench.ask(review)
    bench.submit()
    bench.sql("""CREATE TRIGGER fixture_apply AFTER UPDATE ON conversions
                 BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
    bench.answer(graph(review))
    bench.sql("DROP TRIGGER fixture_apply")
    after = bench.view(review)
    assert (after["generation"]["state"], after["generation"]["problem"]) == ("failed", "internal_error")
    assert (after["version"], after["document"], after["conflicts"], after["generated"]) == (
        review["version"], review["document"], [], None)


def test_purge(bench):
    recipe = bench.recipe()
    review = bench.open(recipe)
    bench.proposed(review, graph(review))
    bench.ask(bench.view(review))
    bench.submit()
    bench.queue.job()["status"] = "running"

    def purge():
        current = bench.alice.get(f"/api/recipes/{recipe['id']}").json()
        preview = purge_preview(bench.alice, f"/api/recipes/{recipe['id']}")
        return bench.alice.post(f"/api/recipes/{recipe['id']}/purge", json={
            "operation_id": bench.key(), "base_revision": current["revision_id"],
            "preview_digest": preview["preview_digest"]})

    archived = bench.alice.post(f"/api/recipes/{recipe['id']}/archive", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"]})
    assert archived.status_code == 200
    assert purge().status_code == 409  # An open review blocks removal.
    bench.decide(bench.view(review), "reject")
    assert any("butter" in job["frozen_input"] for job in bench.jobs())
    removed = purge()
    assert removed.status_code == 200, removed.text
    assert [job["frozen_input"] for job in bench.jobs()] == [""]
    assert all(job["cancel_requested"] and job["detail"] is None for job in bench.jobs())
    bench.queue.complete(graph(review))
    bench.tick()
    assert [job["state"] for job in bench.jobs()] == ["cancelled"]


# --- Replay ----------------------------------------------------------------------

def corpus(name="conversion_e03a3.json"):
    return json.loads((Path(__file__).parent / "fixtures" / name).read_text(encoding="utf-8"))


@pytest.fixture
def offline(monkeypatch):
    """No socket and no database may be opened."""
    def refuse(*args, **kwargs):
        raise AssertionError("Replay opened a database")

    monkeypatch.setattr(sqlite3, "connect", refuse)
    with _block_network():
        yield


def test_replay(offline):
    fixture = corpus()
    first, second = replay(fixture), replay(fixture)
    assert first == second
    print(json.dumps(first, indent=2, sort_keys=True))
    assert (first["dataset"], first["scorer_version"]) == ("e03a3-1", "conversion-graph/2")
    assert {case["id"]: case["failures"] for case in first["cases"]} == {
        "good-split": [],
        "dropped-step": ["timing", "omissions"],
        "invalid-edge": ["references"],
        "five-to-ten": ["timing"],
        "over-allocation": ["invented_amounts", "conservation"],
        "some-butter-split": ["invented_amounts"],
        "abstention": ["abstention"],
        "malformed": ["malformed"],
        "unsupplied-id": ["malformed"],
    }
    assert first["failures"] == {"abstention": 1, "conservation": 1, "invented_amounts": 2, "malformed": 2,
                                 "omissions": 1, "references": 1, "timing": 2}
    assert (first["passed"], first["total"]) == (1, 9)


def test_scorer_cases(offline):
    report = replay(corpus())
    cases = {case["id"]: case for case in report["cases"]}
    assert cases["dropped-step"]["critical_omissions"] == 1
    assert (cases["invalid-edge"]["invalid_edges"], cases["good-split"]["invalid_edges"]) == (1, 0)
    assert cases["five-to-ten"]["timing"] == {"expected": 1, "matched": 0, "invented": 1}
    assert cases["over-allocation"]["conservation_violations"] == 1
    assert report["repair_share"] == {"needed": 8, "total": 9}
    # The earlier datasets keep their results under the new scorer.
    for name, passed, total in (("conversion_e03a2.json", 1, 5),):
        earlier = replay(corpus(name))
        assert (earlier["passed"], earlier["total"]) == (passed, total)


def test_regeneration_keeps_the_reviewer_order_within_a_step(bench):
    review = bench.open(bench.recipe(steps=("Chop, then toast.",)))
    step = ids(review)[0]
    answer = {"decision": "graph", "engineering": {"actions": [
        {"id": "a", "step_id": step, "label": "Chop"}, {"id": "b", "step_id": step, "label": "Toast"}]}}
    bench.proposed(review, answer)
    correct(bench, review, lambda _, engineering: engineering["actions"].reverse())
    after = bench.proposed(review, answer)
    assert [a["label"] for a in after["document"]["engineering"]["actions"]] == ["Toast", "Chop"]
