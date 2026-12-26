"""P23A2: queued evaluation runs. Synthetic fixtures, a temporary database and the fake queue."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app import evaluation_queue, evaluation_runs, owner_work, queue_client
from platform_app.database import read_transaction, write_transaction
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, queue
from tests.test_platform_p20 import PAGE as IMPORT_PAGE

BACKEND = Path(__file__).resolve().parents[1]


def test_recorded_answers_replay():
    def replay():
        return subprocess.run(
            [sys.executable, "-m", "platform_app.evaluation_workflows", "tests/fixtures/workflows_p23a2.json"],
            cwd=BACKEND, capture_output=True, text=True, check=True, timeout=60).stdout

    first = replay()
    assert replay() == first
    report = json.loads(first)
    assert report["totals"] == {
        "cases": 9, "answered": 6, "abstained": 1, "unnecessary_abstentions": 1, "rejected": 2, "passed": 4,
        "wrong_numbers": 1, "disputed_lines": 1}
    rows = report["results"]
    assert [row["outcome"] for row in rows] == [
        "answered", "answered", "abstained", "rejected", "answered", "answered", "rejected", "answered", "answered"]
    assert rows[0]["passed"] is True
    assert rows[1]["ingredient_recall"] == 0.6667
    assert rows[2]["ingredient_recall"] == 0.0 and rows[2]["ingredient_precision"] is None
    assert rows[3]["reason"] == "The answer referred to text that is not in the source."
    assert rows[4]["passed"] is True and rows[4]["group_retention"] == 1.0
    assert rows[5]["wrong_numbers"] == 1 and rows[5]["step_recall"] == 0.5
    assert rows[6]["reason"] == "The answer is not the expected shape."
    assert rows[7]["passed"] is True and rows[7]["disputed_lines"] == 0
    assert rows[8]["passed"] is True and rows[8]["disputed_lines"] == 1


# --- A household, a controlled manifest, the worker and the fake queue ------------

RUNS = "/api/evaluation-runs"
P09 = BACKEND / "tests/fixtures/p09"
CASES = ["rep_jsonld_soup", "chal_temp_conflict", "chal_plain_unstructured"]
# Ingredient and step span ids of each page, by its title.
LINES = {"Simple Lentil Soup": ([2, 3, 4], [6, 7, 8]), "Roast Squash": ([2, 3], [5, 6]),
         "Skillet Toast": ([2, 3], [5, 6])}
CONSTRAINED, GENERATION, HYBRID = "constrained-selection", "structured-generation", "hybrid-verification"
UNKNOWN_ID = "The answer referred to text that is not in the source."


def manifest(folder, monkeypatch, name, case_ids, copies=1):
    """Register a manifest of some P09 cases, so no test depends on the whole set."""
    source = json.loads((P09 / "manifest.json").read_text())
    by_id = {case["id"]: case for case in source["cases"]}
    folder = folder / name
    folder.mkdir()
    cases = []
    for copy in range(copies):
        for case_id in case_ids:
            case = dict(by_id[case_id])
            shutil.copy(P09 / case["input_path"], folder)
            if copies > 1:
                case["id"] = f"{case_id}_{copy}"
            cases.append(case)
    (folder / "manifest.json").write_text(json.dumps({**source, "cases": cases}))
    monkeypatch.setitem(evaluation_runs.MANIFESTS, name, folder / "manifest.json")


def answer_to(body, *, without=(), steps=None):
    """The right answer for a submitted request, by the page it carries."""
    spans = json.loads(body["payload"]["messages"][1]["content"])
    text = {span["id"]: span["text"] for span in spans}
    ingredients, method = LINES[text[0]]
    ingredients = [i for i in ingredients if i not in without]
    method = method if steps is None else steps
    if body["task"] == GENERATION:
        return {"title": text[0], "ingredients": [{"text": text[i], "group": None} for i in ingredients],
                "steps": [{"text": text[i], "group": None} for i in method]}
    return {"recipes": [{"title": 0, "ingredients": ingredients, "steps": method}]}


class Bench:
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

    def dump(self, *skip):
        """Every row of every other table."""
        names = [row["name"] for row in self.rows(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")]
        return {name: sorted(map(repr, self.rows(f'SELECT * FROM "{name}"'))) for name in names if name not in skip}

    def submit(self, client=None, **changes):
        body = {"operation_id": self.key(), "manifest_id": "three", "workflow": CONSTRAINED, "repetitions": 2,
                **changes}
        return (client or self.alice).post(RUNS + "/live", json=body)

    def start(self, **changes):
        response = self.submit(**changes)
        assert response.status_code == 201, response.text
        return response.json()["run_id"]

    def read(self, run_id, client=None, **params):
        response = (client or self.alice).get(f"{RUNS}/{run_id}", params=params)
        assert response.status_code == 200, response.text
        return response.json()

    def queued(self, run_id):
        return self.read(run_id)["queued"]

    def attempts(self, run_id):
        return self.queued(run_id)["attempts"]

    def cancel(self, run_id, client=None, key=None):
        return (client or self.alice).post(f"{RUNS}/{run_id}/cancel", json={"operation_id": key or self.key()})

    def resolve(self, run_id, attempt_id, action, client=None, key=None):
        return (client or self.alice).post(f"{RUNS}/{run_id}/attempts/{attempt_id}/{action}",
                                           json={"operation_id": key or self.key()})

    def worker(self):
        return Worker(self.engine, Provider(self.queue.url), clock=self.clock)

    def tick(self, worker=None, seconds=120):
        self.clock.advance(seconds)
        return (worker or self.worker()).tick()

    def answer(self, number=-1, content=None, **extra):
        job = self.queue.job(number)
        self.queue.complete(answer_to(job["body"]) if content is None else content, number, **extra)

    def waiting(self):
        return [index for index, job in enumerate(self.queue.jobs.values()) if job["status"] == "queued"]

    def drive(self, run_id, answer=None, ticks=80):
        """Tick the worker, answering each request, until the run ends. Never two active attempts."""
        worker = self.worker()
        for _ in range(ticks):
            self.tick(worker)
            view = self.read(run_id)
            assert view["queued"]["progress"]["active"] <= 1
            if view["state"] not in ("pending", "running"):
                return view
            for number in self.waiting():
                (answer or self.answer)(number)
        raise AssertionError("The run did not end: " + json.dumps(view["queued"]["progress"]))


@pytest.fixture
def bench(tmp_path, queue, clock, monkeypatch):
    monkeypatch.setattr(evaluation_queue, "now", clock)
    manifest(tmp_path, monkeypatch, "three", CASES)
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        yield Bench(platform, queue, clock)


def test_two_passes_make_six_independent_attempts(bench):
    run_id = bench.start()
    pending = bench.read(run_id)
    assert (pending["state"], pending["kind"], pending["report"]) == ("pending", "queued", None)
    assert pending["queued"]["progress"] == {
        "total": 6, "pending": 6, "active": 0, "complete": 0, "failed": 0, "cancelled": 0}
    assert bench.queue.requests == []

    view = bench.drive(run_id)

    queued = view["queued"]
    assert view["state"] == "complete" and view["error"] is None
    assert queued["progress"]["complete"] == 6
    # One case and repetition at a time: pass one of every case, then pass two.
    assert [(a["case_id"], a["repetition"]) for a in queued["attempts"]] == [
        (case, repetition) for repetition in (1, 2) for case in CASES]
    assert len({a["id"] for a in queued["attempts"]}) == 6
    assert len({a["job"]["remote_id"] for a in queued["attempts"]}) == 6
    assert len({body["idempotency_key"] for body in bench.queue.submissions}) == 6 == len(bench.queue.submissions)
    assert [a["score"]["passed"] for a in queued["attempts"]] == [True] * 6
    assert queued["measurements"]["independent"] == 6 == queued["measurements"]["calls"]
    for case in queued["cases"]:
        assert case["versions"] == {
            "workflow": "constrained-selection/1", "prompt": "1", "schema": "1", "validator": "1",
            "preprocessing": "recipe-cards/6", "scorer": "recipe-lines/1", "request": "evaluation-request/1"}
        sent = next(body for body in bench.queue.submissions
                    if body["payload"]["messages"][1]["content"] == case["messages"][1]["content"])
        assert sent["payload"]["messages"] == case["messages"] and sent["task"] == CONSTRAINED
        assert case["candidates"][0]["locator"] == 0
    assert view["manifest"]["versions"] == queued["cases"][0]["versions"]
    assert view["manifest"]["inputs"][0]["input_sha256"] == queued["cases"][0]["input_sha256"]


def test_each_workflow_scores_its_own_output(bench):
    selected, written, checked = (bench.drive(bench.start(workflow=workflow, repetitions=1))["queued"]
                                  for workflow in (CONSTRAINED, GENERATION, HYBRID))
    for queued in (selected, written, checked):
        assert [a["outcome"] for a in queued["attempts"]] == ["answered"] * 3
        assert [a["score"]["passed"] for a in queued["attempts"]] == [True] * 3
    assert [a["review"] for a in selected["attempts"] + written["attempts"]] == [None] * 6
    assert checked["attempts"][0]["review"]["ingredients"] == {
        "agreed": [2, 3, 4], "model_only": [], "baseline_only": []}


def test_only_a_live_submission_reaches_the_queue(bench):
    offline = bench.alice.post(RUNS, json={"operation_id": "offline", "manifest_id": "three",
                                           "baseline": "platform_cards"}).json()["run_id"]
    listing = bench.alice.get(RUNS).json()
    bench.read(offline)
    assert listing["configured"] is True and listing["eligible_cases"]["three"] == 3
    assert [workflow["available"] for workflow in listing["workflows"]] == [True] * 3
    assert bench.tick() is False
    assert bench.queue.requests == []

    run_id = bench.start(repetitions=1)
    bench.read(run_id)
    bench.alice.get(RUNS)
    assert bench.queue.requests == []
    bench.tick()
    assert [method for method, _ in bench.queue.requests] == ["POST"]


# --- Refusals before anything is sent ---------------------------------------------

def test_live_run_limits(bench, tmp_path, monkeypatch):
    for passes in (1, 10):
        assert bench.submit(repetitions=passes).status_code == 201
    manifest(tmp_path, monkeypatch, "eleven", ["rep_jsonld_soup"], copies=11)
    before = bench.dump()

    def refused(expected=422, **changes):
        response = bench.submit(**changes)
        assert response.status_code == expected, (changes, response.text)
        return response.json()["detail"]["message"]

    for changes in ({"repetitions": 0}, {"repetitions": 11}, {"repetitions": 1.5}, {"repetitions": "2"},
                    {"manifest_id": "unknown"}, {"workflow": "unknown"}, {"model_policy": "fastest"},
                    {"extra": True}, {"operation_id": ""}):
        refused(**changes)
    assert refused(manifest_id="eleven", repetitions=10) == (
        "A live run can send at most 100 requests. Choose fewer passes.")
    assert bench.dump() == before and bench.queue.requests == []


@pytest.mark.parametrize("policy", [
    {"model_policy": "exact"}, {"model_policy": "exact", "model": None}, {"model_policy": "exact", "model": ""},
    {"model_policy": "exact", "model": "  "}, {"model_policy": "exact", "model": " model-a"},
    {"model_policy": "exact", "model": "model-a "}, {"model_policy": "exact", "model": "m" * 129},
    {"model_policy": "exact", "model": 7}, {"model": "model-a"}, {"model_policy": "default", "model": "model-a"},
    {"model_policy": "auto", "model": "model-a"},
])
def test_exact_mode_is_refused(bench, policy):
    """An exact run needs a model name, and no other run takes one."""
    before = bench.dump()

    response = bench.submit(**policy)

    assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_request")
    [exact] = [policy for policy in bench.alice.get(RUNS).json()["model_policies"] if policy["id"] == "exact"]
    assert exact == {"id": "exact", "available": True, "reasons": []}
    assert bench.dump() == before and bench.tick() is False and bench.queue.requests == []


@pytest.mark.parametrize("verification, reason", [
    (None, "Local AI is not configured"), ("disabled", "Local AI checks are disabled")])
def test_workflows_and_reasons(tmp_path, queue, monkeypatch, verification, reason):
    manifest(tmp_path, monkeypatch, "three", CASES)
    provider = None if verification is None else Provider(queue.url, verification=verification)
    with fixtures.installation(tmp_path / "platform.sqlite", inference=provider) as platform:
        alice = platform.register("alice")
        listing = alice.get(RUNS).json()
        assert listing["configured"] is False
        assert [(w["id"], w["available"], w["reason"]) for w in listing["workflows"]] == [
            (name, False, reason) for name in (CONSTRAINED, GENERATION, HYBRID)]
        for name in (CONSTRAINED, GENERATION, HYBRID):
            response = alice.post(RUNS + "/live", json={
                "operation_id": name, "manifest_id": "three", "workflow": name, "repetitions": 1})
            assert (response.status_code, response.json()["detail"]["message"]) == (409, reason)
        offline = alice.post(RUNS, json={"operation_id": "offline", "manifest_id": "three",
                                         "baseline": "platform_cards"})
        assert alice.get(f"{RUNS}/{offline.json()['run_id']}").json()["state"] == "complete"
        assert alice.get(RUNS).json()["runs"][0]["kind"] == "offline"
    assert queue.requests == []


# --- Cases that fail, caching and order --------------------------------------------

def test_failed_cases_do_not_stop_the_run(bench, tmp_path, monkeypatch):
    # `reg_nested_howto` has metadata only, so it has no text to send.
    manifest(tmp_path, monkeypatch, "mixed", ["reg_nested_howto", *CASES])
    run_id = bench.start(manifest_id="mixed", repetitions=1)

    def answer(number):
        if number == 0:
            bench.answer(number, {"recipes": [{"title": None, "ingredients": [99], "steps": []}]})
        elif number == 1:
            bench.queue.job(number).update(status="failed", error="out of memory")
        else:
            bench.answer(number)

    view = bench.drive(run_id, answer)

    assert view["state"] == "complete"
    blocked, rejected, failed, passed = view["queued"]["attempts"]
    assert blocked["error"] == {"code": "not_sendable", "message": "Source has no text to check."}
    assert blocked["job"] is None and view["queued"]["cases"][0]["blocked"] == "Source has no text to check."
    assert (rejected["state"], rejected["outcome"], rejected["error"]) == (
        "failed", "rejected", {"code": "invalid_result", "message": UNKNOWN_ID})
    assert rejected["raw"] == json.dumps({"recipes": [{"title": None, "ingredients": [99], "steps": []}]})
    assert rejected["score"]["passed"] is False and rejected["score"]["ingredient_recall"] == 0.0
    assert failed["error"] == {"code": "remote_failed", "message": "out of memory"}
    assert failed["score"] is None and passed["state"] == "complete"
    # Three requests: the blocked case sent nothing and nothing was retried.
    assert len(bench.queue.submissions) == 3 == view["queued"]["measurements"]["calls"]
    assert view["queued"]["measurements"]["failures"] == 3
    splits = view["queued"]["splits"][0]
    assert sum(split["scorable_cases"] for split in splits.values()) == 2
    assert sum(split["unscorable_cases"] for split in splits.values()) == 2

    none = bench.drive(bench.start(repetitions=1),
                       lambda number: bench.queue.job(number).update(status="failed"))
    assert (none["state"], none["error"]) == ("failed", {"code": "no_results",
                                                         "message": "No attempt produced a result."})


def test_cached_answers_name_their_source(bench):
    first = bench.drive(bench.start(uncached=False))
    attempts = first["queued"]["attempts"]
    assert len(bench.queue.submissions) == 3
    assert [a["cached_from"] for a in attempts[:3]] == [None] * 3
    assert [a["cached_from"] for a in attempts[3:]] == [
        {"run_id": first["run_id"], "attempt_id": a["id"]} for a in attempts[:3]]
    assert all(a["job"] is None and a["score"]["passed"] for a in attempts[3:])
    assert [case["independent"] for case in first["queued"]["cases"]] == [1] * 3
    assert [case["consistency"] for case in first["queued"]["cases"]] == ["not_measured"] * 3
    measurements = first["queued"]["measurements"]
    assert (measurements["independent"], measurements["calls"], measurements["active"]["known"]
            + measurements["active"]["unknown"]) == (3, 3, 3)

    second = bench.drive(bench.start(uncached=False))
    assert len(bench.queue.submissions) == 3 and second["state"] == "complete"
    # Every saved answer points to the original, never to another saved one.
    assert [a["cached_from"] for a in second["queued"]["attempts"]] == [
        {"run_id": first["run_id"], "attempt_id": a["id"]} for a in attempts[:3]] * 2
    assert second["queued"]["measurements"]["independent"] == 0

    # Another workflow, another household or an uncached run does not reuse them.
    bench.drive(bench.start(uncached=False, workflow=HYBRID, repetitions=1))
    bench.drive(bench.start(repetitions=1))
    assert len(bench.queue.submissions) == 9
    carol = bench.platform.register("carol")
    other = bench.start(uncached=False, repetitions=1, client=carol)
    worker = bench.worker()
    for _ in range(12):
        bench.tick(worker)
        for number in bench.waiting():
            bench.answer(number)
    assert bench.read(other, client=carol)["state"] == "complete" and len(bench.queue.submissions) == 12


def test_queued_runs_wait_in_line(bench):
    first = bench.start(repetitions=1)
    bench.clock.advance(1)
    second = bench.start(repetitions=1)
    bench.tick()
    assert (bench.read(first)["state"], bench.read(second)["state"]) == ("running", "pending")

    offline = bench.alice.post(RUNS, json={"operation_id": "offline", "manifest_id": "three",
                                           "baseline": "platform_cards"})
    assert bench.read(offline.json()["run_id"])["state"] == "complete"

    bench.drive(first)
    assert bench.read(second)["state"] != "complete"
    assert bench.drive(second)["state"] == "complete"
    assert len(bench.queue.submissions) == 6


def test_limit_ends_the_run_with_its_results(bench):
    run_id = bench.start()

    def answer(number):
        # One job that ran for the whole hour the owner is allowed.
        bench.answer(number, created_at=0, started_at=0, finished_at=3600)

    view = bench.drive(run_id, answer)

    assert (view["state"], view["error"]) == (
        "failed", {"code": "limit_reached", "message": "Limit reached: 60 minutes of measured active time."})
    assert view["queued"]["progress"] == {
        "total": 6, "pending": 0, "active": 0, "complete": 1, "failed": 1, "cancelled": 4}
    assert view["queued"]["attempts"][0]["score"]["passed"] is True
    assert len(bench.queue.submissions) == 1


def test_imports_and_runs_take_turns(bench):
    response = bench.alice.post("/api/imports", content=IMPORT_PAGE,
                                headers={"Content-Type": "text/html", "X-Operation-Key": "import-1"})
    assert response.status_code == 201, response.text
    run_id = bench.start(repetitions=1)

    worker = bench.worker()
    bench.tick(worker, seconds=0)
    bench.tick(worker, seconds=0)

    assert sorted(body["task"] for body in bench.queue.submissions) == [CONSTRAINED, "source-selection"]
    assert bench.queued(run_id)["progress"]["active"] == 1


# --- Recovery -------------------------------------------------------------------

def test_each_state_reopens(bench, queue):
    pending = bench.start(repetitions=1)
    assert bench.read(pending)["state"] == "pending"
    assert bench.alice.get(RUNS).json()["worker"] == {"alive": False}
    bench.tick()
    assert bench.read(pending)["state"] == "running"
    bench.cancel(pending)
    cancelled = pending
    complete = bench.drive(bench.start(repetitions=1))["run_id"]
    failed = bench.drive(bench.start(repetitions=1),
                         lambda number: bench.queue.job(number).update(status="failed"))["run_id"]
    waiting = bench.start(repetitions=1)
    second = bench.platform.login("alice")
    assert [bench.read(run_id, client=second)["state"] for run_id in (waiting, cancelled, complete, failed)] == [
        "pending", "cancelled", "complete", "failed"]


def test_restart_polls_the_stored_job(bench):
    run_id = bench.start(repetitions=1)
    bench.tick()
    [first] = [a for a in bench.attempts(run_id) if a["state"] == "active"]
    assert first["job"]["remote_id"] == "job-1"
    bench.queue.requests.clear()
    bench.answer(0)

    # A new worker process: it only has the file.
    bench.tick(bench.worker())

    assert bench.queue.requests == [("GET", "/queue/jobs/job-1")]
    assert bench.attempts(run_id)[0]["state"] == "complete" and len(bench.queue.submissions) == 1


def test_missing_remote_job_fails_the_case(bench):
    run_id = bench.start(repetitions=1)
    bench.tick()
    bench.queue.jobs.clear()

    view = bench.drive(run_id)

    assert view["state"] == "complete"
    lost = view["queued"]["attempts"][0]
    assert lost["error"] == {"code": "unknown_job", "message": "The local queue has no record of this job."}
    assert [a["state"] for a in view["queued"]["attempts"]] == ["failed", "complete", "complete"]


def test_lost_acknowledgement_waits_for_a_decision(bench):
    run_id = bench.start(repetitions=1)
    bench.queue.lose_acknowledgement = True
    bench.tick()
    bench.queue.lose_acknowledgement = False
    for _ in range(3):
        bench.tick()

    queued = bench.queued(run_id)
    attention = queued["attention"]
    assert attention["message"] == "The queue may already hold this request."
    assert (attention["case_id"], attention["repetition"]) == (CASES[0], 1)
    assert bench.read(run_id)["state"] == "running"
    # Nothing else is queued while the first is undecided.
    assert len(bench.queue.submissions) == 1 == bench.count("owned_jobs")

    response = bench.resolve(run_id, attention["attempt_id"], "resubmit")
    assert response.status_code == 200
    assert response.json() == {"run_id": run_id, "attempt_id": attention["attempt_id"], "state": "active"}
    bench.tick()
    keys = [body["idempotency_key"] for body in bench.queue.submissions]
    assert len(keys) == 2 and keys[0] == keys[1]
    attempt = bench.attempts(run_id)[0]
    assert (attempt["id"], attempt["job"]["calls"]) == (attention["attempt_id"], 2)
    bench.answer(1)
    bench.tick()
    assert bench.attempts(run_id)[0]["state"] == "complete"
    before = bench.dump("operations")
    assert bench.resolve(run_id, attention["attempt_id"], "fail").status_code == 409
    assert bench.dump("operations") == before

    bench.queue.lose_acknowledgement = True
    bench.tick()
    bench.queue.lose_acknowledgement = False
    lost = bench.queued(run_id)["attention"]
    sent = len(bench.queue.submissions)
    assert bench.resolve(run_id, lost["attempt_id"], "fail").status_code == 200
    assert bench.attempts(run_id)[1]["error"] == {
        "code": "uncertain_submission",
        "message": "The queue may already hold this request. It was marked as failed."}
    bench.tick()
    assert len(bench.queue.submissions) == sent + 1  # The next case only.
    assert bench.queue.submissions[-1]["idempotency_key"] != bench.queue.submissions[-2]["idempotency_key"]


def test_worker_that_dies_while_sending_leaves_it_uncertain(bench, monkeypatch):
    run_id = bench.start(repetitions=1)
    monkeypatch.setattr("platform_app.queue_client.submit", lambda *_: (_ for _ in ()).throw(SystemExit()))
    with pytest.raises(SystemExit):
        bench.tick()
    monkeypatch.undo()
    monkeypatch.setattr(evaluation_queue, "now", bench.clock)

    bench.tick(seconds=200)

    assert bench.queued(run_id)["attention"]["message"] == "The queue may already hold this request."
    assert bench.queue.submissions == []


# --- Cancel ---------------------------------------------------------------------

def states(bench, run_id):
    queued = bench.queued(run_id)
    return [a["state"] for a in queued["attempts"]]


def remote(bench):
    return [method for method, _ in bench.queue.requests]


def settle(bench, ticks=4):
    for _ in range(ticks):
        bench.tick()


def test_cancel_before_anything_is_sent(bench):
    run_id = bench.start(repetitions=1)
    response = bench.cancel(run_id)
    assert (response.status_code, response.json()) == (200, {"run_id": run_id, "state": "cancelled"})
    assert states(bench, run_id) == ["cancelled"] * 3
    settle(bench)
    assert bench.queue.requests == [] and bench.count("owned_jobs") == 0

    # Queued locally: the job exists but was never claimed.
    queued = bench.start(repetitions=1)
    evaluation_queue.advance(bench.engine, bench.clock())
    assert bench.attempts(queued)[0]["job"]["state"] == "queued"
    assert bench.cancel(queued).status_code == 200
    settle(bench)
    assert bench.queue.requests == [] and bench.attempts(queued)[0]["job"]["state"] == "cancelled"


def test_cancel_while_submitting(bench):
    run_id = bench.start(repetitions=1)
    bench.queue.on_submit = lambda job: bench.cancel(run_id)
    bench.tick()
    bench.queue.on_submit = None
    attempt = bench.attempts(run_id)[0]
    assert attempt["job"]["remote_id"] == "job-1" and attempt["state"] == "cancelled"

    settle(bench)

    assert remote(bench) == ["POST", "DELETE"]
    attempt = bench.attempts(run_id)[0]
    assert (attempt["job"]["state"], attempt["job"]["problem"], attempt["outcome"]) == (
        "cancelled", "remote_cancelled", None)


def test_cancel_after_acknowledgement_survives_a_restart(bench):
    run_id = bench.start()
    bench.tick()
    bench.answer(0)
    bench.tick()
    bench.tick()
    assert states(bench, run_id)[:2] == ["complete", "active"]

    assert bench.cancel(run_id).status_code == 200
    bench.queue.requests.clear()
    bench.tick(bench.worker())
    settle(bench)

    assert bench.queue.requests == [("DELETE", "/queue/jobs/job-2")]
    assert states(bench, run_id) == ["complete"] + ["cancelled"] * 5
    kept = bench.attempts(run_id)[0]
    assert kept["score"]["passed"] is True and len(bench.queue.submissions) == 2
    assert bench.read(run_id)["state"] == "cancelled"


def test_cancel_while_a_poll_returns_the_answer(bench, monkeypatch):
    run_id = bench.start(repetitions=1)
    bench.tick()
    bench.answer(0)
    poll = queue_client.poll

    def poll_then_cancel(*args):
        view = poll(*args)
        assert bench.cancel(run_id).status_code == 200
        return view

    monkeypatch.setattr(queue_client, "poll", poll_then_cancel)
    bench.tick()

    attempt = bench.attempts(run_id)[0]
    assert (attempt["state"], attempt["outcome"], attempt["job"]["problem"]) == (
        "cancelled", None, "finished_after_cancel")


def test_cancel_after_results_are_saved(bench):
    run_id = bench.start(repetitions=1)
    worker = bench.worker()
    for number in range(2):
        bench.tick(worker)
        bench.answer(number)
        bench.tick(worker)
    bench.tick(worker)
    bench.answer(2)
    bench.tick(worker)
    # The last answer is saved, but the run has not been ended yet.
    assert bench.read(run_id)["state"] == "running" and states(bench, run_id) == ["complete"] * 3
    assert bench.cancel(run_id).status_code == 200
    assert states(bench, run_id) == ["complete"] * 3 and bench.read(run_id)["state"] == "cancelled"

    finished = bench.drive(bench.start(repetitions=1))["run_id"]
    before = bench.read(finished)
    response = bench.cancel(finished)
    assert (response.status_code, response.json()["detail"]["state"]) == (409, "complete")
    assert bench.read(finished) == before


def test_cancel_an_uncertain_request_says_it_may_still_run(bench):
    run_id = bench.start(repetitions=1)
    bench.queue.lose_acknowledgement = True
    bench.tick()
    bench.queue.lose_acknowledgement = False

    assert bench.cancel(run_id).status_code == 200
    settle(bench)

    job = bench.attempts(run_id)[0]["job"]
    assert (job["state"], job["problem"]) == ("cancelled", "remote_unconfirmed")
    assert len(bench.queue.submissions) == 1


def test_offline_run_cannot_be_cancelled(bench):
    offline = bench.alice.post(RUNS, json={"operation_id": "offline", "manifest_id": "three",
                                           "baseline": "platform_cards"}).json()["run_id"]
    response = bench.cancel(offline)
    assert (response.status_code, response.json()["detail"]) == (
        409, {"code": "blocked", "message": "Only a live run can be cancelled", "state": "complete"})


# --- Households, retries and isolation --------------------------------------------

def test_runs_stay_in_their_household(bench):
    run_id = bench.start(repetitions=1)
    other_run = bench.drive(bench.start(repetitions=1))["run_id"]
    bob = bench.platform.register("bob")
    attempt = bench.attempts(run_id)[0]["id"]
    before = bench.dump()

    guest = bench.platform.client()
    for response in (guest.get(RUNS), guest.get(f"{RUNS}/{run_id}"), bench.submit(client=guest),
                     guest.get(f"{RUNS}/{run_id}", params={"compare_to": other_run}),
                     bench.cancel(run_id, client=guest), bench.resolve(run_id, attempt, "fail", client=guest)):
        assert response.status_code == 401
    for response in (bob.get(f"{RUNS}/{run_id}"), bench.cancel(run_id, client=bob),
                     bench.resolve(run_id, attempt, "fail", client=bob),
                     bob.get(f"{RUNS}/{run_id}", params={"compare_to": other_run}),
                     bench.resolve(other_run, attempt, "fail")):
        assert response.status_code == 404
    assert bob.get(RUNS).json()["runs"] == []
    assert bench.dump("sessions") == {name: rows for name, rows in before.items() if name != "sessions"}


def test_retries_add_no_results(bench):
    body = {"operation_id": "start", "manifest_id": "three", "workflow": CONSTRAINED, "repetitions": 1}
    first = bench.alice.post(RUNS + "/live", json=body)
    run_id = first.json()["run_id"]
    bench.queue.lose_acknowledgement = True
    bench.tick()
    bench.queue.lose_acknowledgement = False
    attempt = bench.queued(run_id)["attention"]["attempt_id"]
    resolved = bench.resolve(run_id, attempt, "resubmit", key="resolve")
    bench.tick()
    bench.answer(1)
    bench.drive(run_id)
    cancelled_run = bench.start(repetitions=1)
    cancelled = bench.cancel(cancelled_run, key="cancel")
    before = bench.dump()

    # A lost reply, repeated after the run has moved on.
    for response, again in ((first, bench.alice.post(RUNS + "/live", json=body)),
                            (resolved, bench.resolve(run_id, attempt, "resubmit", key="resolve")),
                            (cancelled, bench.cancel(cancelled_run, key="cancel"))):
        assert (again.status_code, again.json()) == (response.status_code, response.json())
    for changed in (bench.alice.post(RUNS + "/live", json={**body, "repetitions": 2}),
                    bench.resolve(run_id, attempt, "fail", key="resolve"),
                    bench.cancel(run_id, key="cancel")):
        assert changed.status_code == 409
    assert bench.dump() == before
    assert len(bench.attempts(run_id)) == 3


def test_refused_decisions_change_nothing(bench):
    run_id = bench.start(repetitions=1)
    bench.queue.lose_acknowledgement = True
    bench.tick()
    attempt = bench.attempts(run_id)[0]["id"]
    before = bench.dump("sessions")

    for path in (f"attempts/{attempt}/resubmit", f"attempts/{attempt}/fail", "cancel"):
        for body in ({"operation_id": ""}, {"operation_id": "stop", "extra": 1}):
            assert bench.alice.post(f"{RUNS}/{run_id}/{path}", json=body).status_code == 422, (path, body)
    assert bench.dump("sessions") == before


def test_a_cancel_key_cannot_cancel_another_run(bench):
    first, second = bench.start(repetitions=1), bench.start(repetitions=1)
    bench.cancel(first, key="stop")

    response = bench.cancel(second, key="stop")

    assert (response.status_code, response.json()["detail"]["message"]) == (409, "Idempotency key was used for different input")
    assert bench.read(second)["state"] == "pending"


def test_same_key_race_creates_one_run(bench):
    second = bench.platform.login("alice")

    def send(client):
        return lambda: client.post(RUNS + "/live", json={
            "operation_id": "race", "manifest_id": "three", "workflow": CONSTRAINED, "repetitions": 2})

    left, right = fixtures.race_writes(bench.engine, send(bench.alice), send(second))

    assert (left.status_code, left.json()) == (right.status_code, right.json()) and left.status_code == 201
    assert (bench.count("evaluation_runs"), bench.count("evaluation_attempts")) == (1, 6)


def test_failure_saving_the_reply_changes_nothing(bench):
    # An insert the trigger aborts raises out of the test client, after rolling back.
    before = bench.dump()
    with fixtures.fail_after_write(bench.engine), pytest.raises(IntegrityError):
        bench.submit()
    assert bench.dump() == before

    run_id = bench.start(repetitions=1)
    bench.queue.lose_acknowledgement = True
    bench.tick()
    attempt = bench.queued(run_id)["attention"]["attempt_id"]
    before = bench.dump()
    for send in (lambda: bench.cancel(run_id), lambda: bench.resolve(run_id, attempt, "fail"),
                 lambda: bench.resolve(run_id, attempt, "resubmit")):
        with fixtures.fail_after_write(bench.engine), pytest.raises(IntegrityError):
            send()
        assert bench.dump() == before


def test_runs_leave_imports_and_learning_unchanged(bench):
    bench.alice.post("/api/imports", content=IMPORT_PAGE,
                     headers={"Content-Type": "text/html", "X-Operation-Key": "import-1"})
    fixtures.recipe(bench.alice)
    mine = ("operations", "evaluation_runs", "evaluation_cases", "evaluation_attempts", "owned_jobs",
            "import_stages")
    stages = bench.rows("SELECT * FROM import_stages ORDER BY rowid")
    before = bench.dump(*mine)
    assert before["observations"]
    # Only the owner work runs, so the import's own check stays where it is.
    worker = owner_work.OwnerWork(bench.engine, Provider(bench.queue.url), bench.clock, owner_work.HANDLERS)

    def run(run_id, answer):
        for _ in range(20):
            bench.clock.advance(120)
            worker.tick()
            for number in bench.waiting():
                answer(number)
        return bench.read(run_id)["state"]

    assert run(bench.start(repetitions=1), bench.answer) == "complete"
    assert run(bench.start(repetitions=1), lambda n: bench.queue.job(n).update(status="failed")) == "failed"
    cancelled = bench.start(repetitions=1)
    worker.tick()
    bench.cancel(cancelled)
    assert run(cancelled, bench.answer) == "cancelled"
    assert bench.dump(*mine) == before
    assert bench.rows("SELECT * FROM import_stages ORDER BY rowid") == stages


def test_requests_hold_only_page_text(bench, tmp_path, monkeypatch):
    monkeypatch.setitem(evaluation_runs.MANIFESTS, "p09", P09 / "manifest.json")
    run_id = bench.drive(bench.start(manifest_id="p09", repetitions=1),
                         lambda number: bench.queue.job(number).update(status="failed"))["run_id"]
    sealed = next(case for case in json.loads((P09 / "manifest.json").read_text())["cases"]
                  if case["id"] == "sealed_pasta")
    for body in bench.queue.submissions:
        sent = json.dumps(body)
        spans = json.loads(body["payload"]["messages"][1]["content"])
        assert [set(span) for span in spans] == [{"id", "text"}] * len(spans)
        household = bench.rows("SELECT household_id FROM users")[0]["household_id"]
        for private in (run_id, household, "representative", "challenge", "rep_", "chal_", "expected"):
            assert private not in sent
    assert len(bench.queue.submissions) == 4  # Five eligible cases, one with no visible text.
    stored = json.dumps([bench.read(run_id), bench.rows("SELECT frozen FROM evaluation_cases")])
    for private in (sealed["input_sha256"], sealed["input_path"], "Sealed Garlic Pasta", "Boil pasta"):
        assert private not in stored
    assert '"expected"' not in bench.alice.get(f"{RUNS}/{run_id}").text


# --- Identity, timing and comparison ----------------------------------------------

def reported(alias="Qwen", **times):
    return {"resolved_model": alias, "provenance": {"model_alias": alias, "artifact_fingerprint": "sha256:abc"},
            **times}


def test_reported_identity_is_not_execution(bench):
    run_id = bench.start(repetitions=1)
    view = bench.drive(run_id, lambda number: bench.answer(number, **reported()))

    identity = view["queued"]["identity"]
    assert identity["requested"] == {"model_policy": "default", "priority": 0}
    assert identity["reported_models"] == ["Qwen"] and identity["fingerprints"] == ["sha256:abc"]
    assert identity["executed_model"] is None and identity["exact"]["supported"] is False
    assert [r["code"] for r in identity["exact"]["reasons"]] == ["not_exact", "identity_missing"]
    assert identity["exact"]["reasons"][1]["message"] == "At least one request reported no model revision or file hash."
    assert view["queued"]["attempts"][0]["identity"] == {
        "requested": {"model_policy": "default", "priority": 0}, "reported_model": "Qwen",
        "fingerprint": "sha256:abc", "model_revision": None, "sha256": None, "executed_model": None}

    def substituted(number):
        bench.answer(number, **{**reported(), "resolved_model": "Llama"})

    swapped = bench.drive(bench.start(repetitions=1), substituted)
    assert swapped["state"] == "failed"
    assert {a["error"]["code"] for a in swapped["queued"]["attempts"]} == {"model_substituted"}
    assert all(a["outcome"] is None for a in swapped["queued"]["attempts"])
    assert "model_substituted" in [r["code"] for r in swapped["queued"]["identity"]["exact"]["reasons"]]

    # `auto` permits another model, and two reported ones are called out.
    names = iter(["Qwen", "Llama", "Llama"])
    mixed = bench.drive(bench.start(repetitions=1, model_policy="auto"),
                        lambda number: bench.answer(number, **reported(next(names))))
    assert mixed["state"] == "complete"
    assert "mixed_models" in [r["code"] for r in mixed["queued"]["identity"]["exact"]["reasons"]]
    assert bench.queue.submissions[-1]["model_policy"] == {"mode": "auto"}


def timed_run(bench, wait_factor):
    """Six jobs that wait 1,000 to 6,000 seconds (times a factor) and compute 10 to 60 seconds."""
    run_id = bench.start()
    count = iter(range(1, 7))

    def answer(number):
        step = next(count)
        start = step * 1000 * wait_factor
        bench.answer(number, created_at=0, started_at=start, finished_at=start + step * 10)

    return bench.drive(run_id, answer)["queued"]["measurements"]


def test_timing_calls_and_failures_are_separate(bench):
    first, slower = timed_run(bench, 1), timed_run(bench, 10)
    assert first["active"] == slower["active"] == {"known": 6, "unknown": 0, "median": 35.0, "p95": 60.0}
    assert first["queue"] == {"known": 6, "unknown": 0, "median": 3500.0, "p95": 6000.0}
    assert slower["queue"]["median"] == 35000.0
    assert (first["calls"], first["failures"]) == (6, 0)

    run_id = bench.start(repetitions=1)
    bench.queue.lose_acknowledgement = True
    bench.tick()
    bench.queue.lose_acknowledgement = False
    bench.resolve(run_id, bench.queued(run_id)["attention"]["attempt_id"], "resubmit")
    failing = iter([False, True, False])

    def answer(number):
        if next(failing):
            bench.queue.job(number).update(status="failed")
        else:
            bench.answer(number)

    worker = bench.worker()
    bench.tick(worker)
    bench.queue.job(-2)["status"] = "lost"  # The first, unacknowledged copy never answers.
    for _ in range(10):
        for number in bench.waiting():
            answer(number)
        bench.tick(worker)
    measurements = bench.queued(run_id)["measurements"]
    assert (measurements["calls"], measurements["failures"], measurements["independent"]) == (4, 1, 2)
    # No times were reported, so none is known.
    assert measurements["active"] == {"known": 0, "unknown": 2, "median": None, "p95": None}


@pytest.mark.parametrize("extra, seconds", [
    ({"attempts": 2, "started_at": 0, "finished_at": 1020, "attempt_history": [
        {"started_at": 0, "ended_at": 300}, {"started_at": 900, "ended_at": 1020}]}, 420.0),
    ({"attempts": 2, "started_at": 0, "finished_at": 1020}, None),
    ({"attempts": 1, "started_at": 0, "finished_at": 1020}, 1020.0),
    ({"started_at": 0, "finished_at": 1020, "attempt_history": [{"started_at": 0, "ended_at": None}]}, None),
    ({"started_at": 0, "finished_at": 1020, "attempt_history": [{"started_at": 300, "ended_at": 0}]}, None),
    ({"started_at": 0, "finished_at": 1020, "attempt_history": ["bad"]}, None),
])
def test_active_time_uses_intervals(bench, extra, seconds):
    run_id = bench.start(repetitions=1)
    bench.tick()
    bench.answer(0, created_at=0, **extra)
    bench.tick()

    queued = bench.queued(run_id)
    attempt = queued["attempts"][0]
    assert (attempt["state"], attempt["active_seconds"]) == ("complete", seconds)
    assert attempt["queue_seconds"] == 0.0


def test_preempted_job_seen_returning_to_the_queue_is_unknown(bench):
    run_id = bench.start(repetitions=1)
    bench.tick()
    bench.queue.job(0)["status"] = "running"
    bench.tick()
    bench.queue.job(0)["status"] = "queued"
    bench.tick()
    bench.answer(0, created_at=0, started_at=0, finished_at=900)
    bench.tick()

    assert bench.attempts(run_id)[0]["active_seconds"] is None


def test_changed_pass_marks_one_case(bench):
    number_of = iter(range(6))

    def answer(number):
        # The first case loses an ingredient on the second pass only.
        content = answer_to(bench.queue.job(number)["body"], without=(4,) if next(number_of) == 3 else ())
        bench.answer(number, content)

    view = bench.drive(bench.start(), answer)

    assert [case["consistency"] for case in view["queued"]["cases"]] == ["changed", "same", "same"]
    assert [case["independent"] for case in view["queued"]["cases"]] == [2, 2, 2]


def test_compares_runs_pass_by_pass(bench):
    first = bench.drive(bench.start())["run_id"]
    bench.clock.advance(1)
    number_of = iter(range(6))

    def answer(number):
        content = answer_to(bench.queue.job(number)["body"], without=(4,) if next(number_of) == 3 else ())
        bench.answer(number, content, **reported())

    second = bench.drive(bench.start(), answer)["run_id"]

    comparison = bench.read(second, compare_to=first)["comparison"]

    assert (comparison["status"], comparison["passes_compared"]) == ("compared", 2)
    assert comparison["result"]["changed_cases"] == ["rep_jsonld_soup"]
    soup, squash, toast = comparison["cases"]
    assert (soup["id"], soup["changed"], soup["repetition"]) == ("rep_jsonld_soup", True, 2)
    assert soup["current"]["ingredient_recall"] == {"hits": 2, "total": 3, "value": 0.6667}
    assert [(case["changed"], case["repetition"]) for case in (squash, toast)] == [(False, 1)] * 2
    prior, current = (comparison["provenance"][side] for side in ("prior", "current"))
    assert prior["workflow"] == current["workflow"] == CONSTRAINED
    assert prior["versions"] == current["versions"] and prior["kind"] == "queued"
    assert prior["identity"]["requested"] == current["identity"]["requested"]
    assert (prior["identity"]["reported_models"], current["identity"]["reported_models"]) == ([], ["Qwen"])

    # An offline run is one pass, and an unfinished run has nothing to compare.
    offline = bench.alice.post(RUNS, json={"operation_id": "offline", "manifest_id": "three",
                                           "baseline": "platform_cards"}).json()["run_id"]
    mixed = bench.read(offline, compare_to=second)["comparison"]
    assert (mixed["status"], mixed["passes_compared"]) == ("compared", 1)
    assert mixed["provenance"]["current"] == {
        "kind": "offline", "workflow": "platform_cards", "identity": None,
        "versions": bench.read(offline)["manifest"]["versions"]}
    waiting = bench.start()
    assert bench.read(waiting, compare_to=second)["comparison"]["reason"] == "current_not_complete"

    failed_one = iter([True] + [False] * 5)
    partial = bench.drive(waiting, lambda number: (
        bench.queue.job(number).update(status="failed") if next(failed_one) else bench.answer(number)))["run_id"]
    unanswered = bench.read(partial, compare_to=first)["comparison"]["cases"][0]
    assert (unanswered["current"]["passed"], unanswered["current"]["ingredient_recall"]) == (
        None, {"hits": 0, "total": 0, "value": None})


def test_compares_what_the_model_said(bench):
    first = bench.drive(bench.start(workflow=HYBRID, repetitions=1))["run_id"]
    bench.clock.advance(1)
    empty = iter([True, False, False])

    def answer(number):
        bench.answer(number, {"recipes": []} if next(empty) else None)

    second = bench.drive(bench.start(workflow=HYBRID, repetitions=1), answer)["run_id"]

    # A hybrid score is the draft's, so only the answer itself shows the difference.
    assert bench.read(second, compare_to=first)["comparison"]["result"]["changed_cases"] == ["rep_jsonld_soup"]

    # Another workflow words its answer differently, so there only the scores are compared.
    selected = bench.drive(bench.start(repetitions=1))["run_id"]
    assert bench.read(selected, compare_to=first)["comparison"]["result"]["changed_cases"] == []


# --- Restart and restore ----------------------------------------------------------

def test_restart_and_restore_keep_runs(tmp_path, queue, clock, monkeypatch):
    monkeypatch.setattr(evaluation_queue, "now", clock)
    manifest(tmp_path, monkeypatch, "three", CASES)
    path = tmp_path / "platform.sqlite"
    tables = ("evaluation_runs", "evaluation_cases", "evaluation_attempts", "owned_jobs")
    with fixtures.installation(path, inference=Provider(queue.url)) as platform:
        bench = Bench(platform, queue, clock)
        complete = bench.drive(bench.start(repetitions=1))["run_id"]
        failed = bench.drive(bench.start(repetitions=1),
                             lambda number: bench.queue.job(number).update(status="failed"))["run_id"]
        cancelled = bench.start(repetitions=1)
        bench.cancel(cancelled)
        running = bench.start(repetitions=1)
        bench.tick()
        pending = bench.start(repetitions=1)
        kept = [bench.rows(f"SELECT * FROM {table} ORDER BY rowid") for table in tables]
        views = {run_id: bench.read(run_id) for run_id in (complete, failed, cancelled, running, pending)}
    assert [view["state"] for view in views.values()] == ["complete", "failed", "cancelled", "running", "pending"]

    def reopened(where):
        with fixtures.installation(where, inference=Provider(queue.url)) as platform:
            alice = platform.login("alice")
            engine = platform.app.state.engine
            with read_transaction(engine) as connection:
                assert kept == [[dict(row) for row in connection.execute(
                    text(f"SELECT * FROM {table} ORDER BY rowid")).mappings()] for table in tables]
            for run_id, view in views.items():
                assert alice.get(f"{RUNS}/{run_id}").json() == view

    reopened(path)
    _, restored = fixtures.restore_backup(path, tmp_path / "restored.sqlite")
    reopened(tmp_path / "restored.sqlite")

    queue.requests.clear()
    with fixtures.installation(tmp_path / "restored.sqlite", inference=Provider(queue.url)) as platform:
        worker = Worker(platform.app.state.engine, Provider(queue.url), clock=clock)
        clock.advance(120)
        worker.tick()
    assert queue.requests == [("GET", "/queue/jobs/job-7")]
