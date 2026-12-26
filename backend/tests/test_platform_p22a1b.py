"""P22A1b: the one worker advances registered owner jobs beside imports.

Behavior is driven through `Worker.tick` with the fake loopback queue, a fake clock and a synthetic
owner. The owner's table and handler exist only here. Production's only handler is P22A2's food ranking.
"""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from threading import Barrier, Event

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app import database, owned_jobs as jobs, queue_client, stages
from platform_app.database import read_transaction, write_transaction
from platform_app.owner_work import Handler, Invalid, Refused, Superseded
from platform_app.persistence import encode
from platform_app.queue_client import Provider
from platform_app.schema import Feature
from platform_app.worker import ALREADY_RUNNING, INCOMPATIBLE, supervise
from platform_app.worker_ticks import HANDLERS, Worker
from tests import platform_fixtures as fixtures, test_platform_p18 as p18
from tests.platform_fixtures import clock, queue
from tests.test_platform_p20 import ANSWER, PAGE, check

KIND = "synthetic"
TASK, OTHER_TASK = "pick", "sort"
GOOD = {"pick": "b"}
SYNTHETIC = Feature(ddl=("""CREATE TABLE synthetic_owners (
    id TEXT PRIMARY KEY NOT NULL,
    household_id TEXT NOT NULL REFERENCES households(id),
    actor_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    note TEXT NOT NULL,
    result TEXT
)""",))


# --- The synthetic owner -----------------------------------------------------

def _authorized(connection, job):
    frozen = json.loads(job["frozen_input"])
    owner = connection.execute(text("""SELECT * FROM synthetic_owners WHERE id = :id AND household_id = :household
        AND actor_id = :actor"""), {"id": job["owner_id"], "household": job["household_id"],
                                    "actor": frozen["actor"]}).mappings().first()
    if owner is None:
        raise Refused("This owner is not available.")
    if owner["version"] != job["input_version"]:
        raise Superseded("This owner changed.")
    return frozen


def load(connection, job):
    frozen = _authorized(connection, job)
    if hashlib.sha256(job["frozen_input"].encode()).hexdigest() != job["input_digest"]:
        raise Refused("The frozen input does not match its digest.")
    messages = [{"role": "user", "content": "Pick one of " + ", ".join(frozen["choices"])}]
    feedback = jobs.feedback(connection, job)
    return messages + [{"role": "user", "content": feedback}] if feedback else messages


def validate(job, answer):
    try:
        pick = json.loads(answer)["pick"]
    except (ValueError, KeyError, TypeError):
        raise Invalid("The answer is not a pick.") from None
    if pick not in json.loads(job["frozen_input"])["choices"]:
        raise Invalid(f"{pick} is not one of the choices.")
    return {"pick": pick}


def apply(connection, job, result):
    _authorized(connection, job)
    connection.execute(text("UPDATE synthetic_owners SET result = :result WHERE id = :id"),
                       {"result": result["pick"], "id": job["owner_id"]})


SYNTHETIC_HANDLER = Handler(tasks=frozenset({TASK, OTHER_TASK}), load=load, validate=validate, apply=apply)


class Bench:
    """One installation with a worker, a queue and helpers to create and read synthetic owners."""

    def __init__(self, platform, queue, clock):
        self.platform, self.queue, self.clock = platform, queue, clock
        self.engine = platform.app.state.engine
        self.alice = platform.register("alice")
        self.household, self.actor = self.one("SELECT household_id, id FROM users WHERE username = 'alice'").values()

    def one(self, sql, **params):
        with read_transaction(self.engine) as connection:
            return dict(connection.execute(text(sql), params).mappings().one())

    def count(self, table):
        return self.one(f"SELECT count(*) AS n FROM {table}")["n"]

    def write(self, function, **kwargs):
        with write_transaction(self.engine) as connection:
            return function(connection, **kwargs)

    def sql(self, statement, **params):
        with write_transaction(self.engine) as connection:
            connection.execute(text(statement), params)

    def worker(self, provider=None, **changes):
        handler = Handler(**{**vars(SYNTHETIC_HANDLER), **changes})
        return Worker(self.engine, provider or Provider(self.queue.url), clock=self.clock, handlers={KIND: handler})

    def down(self):
        """A worker whose queue cannot be reached. Some hosts drop the connection instead of refusing it."""
        return self.worker(Provider("http://127.0.0.1:1", timeout=0.2))

    def owner(self, name="o1", household=None, actor=None):
        self.sql("INSERT INTO synthetic_owners VALUES (:id, :household, :actor, 1, 'by hand', NULL)",
                 id=name, household=household or self.household, actor=actor or self.actor)
        return name

    def frozen(self, actor=None):
        return encode({"actor": actor or self.actor, "choices": ["a", "b"], "private": "never sent"})

    def enqueue(self, owner="o1", *, kind=KIND, task=TASK, version=1, attempt=1, digest=None, **changes):
        frozen = self.frozen(**changes)
        return self.write(jobs.enqueue, household_id=self.household, owner_kind=kind, owner_id=owner,
                          input_version=version, input_digest=digest or hashlib.sha256(frozen.encode()).hexdigest(),
                          task=task, frozen_input=frozen, attempt=attempt, now=self.clock())["id"]

    def start(self, owner="o1", **kwargs):
        return self.enqueue(self.owner(owner), **kwargs)

    def edit(self, owner="o1", version=2):
        self.sql("UPDATE synthetic_owners SET version = :v, note = 'edited' WHERE id = :id", v=version, id=owner)

    def job(self, job_id):
        return self.one("SELECT * FROM owned_jobs WHERE id = :id", id=job_id)

    def state(self, job_id):
        job = self.job(job_id)
        return job["state"], job["problem"]

    def result(self, owner="o1"):
        return self.one("SELECT result FROM synthetic_owners WHERE id = :id", id=owner)["result"]

    def cancel(self, job_id):
        return self.write(jobs.cancel, household_id=self.household, job_id=job_id, now=self.clock())

    def retry(self, job_id):
        return self.write(jobs.retry_uncertain, household_id=self.household, job_id=job_id, now=self.clock())

    def extend(self, limit, key, owner="o1", task=TASK):
        return self.write(jobs.continue_budget, household_id=self.household, owner_kind=KIND, owner_id=owner,
                          task=task, limit=limit, operation_id=key, now=self.clock())

    def budget(self, owner="o1", task=TASK):
        with read_transaction(self.engine) as connection:
            return jobs.budget(connection, household_id=self.household, owner_kind=KIND, owner_id=owner, task=task)

    def drain(self, worker, ticks=1, step=120):
        for _ in range(ticks):
            self.clock.advance(step)
            worker.tick()

    def capture(self, key="capture"):
        response = self.alice.post("/api/imports", content=PAGE,
                                   headers={"Content-Type": "text/html", "X-Operation-Key": key})
        assert response.status_code == 201, response.text
        return response.json()

    def import_state(self, draft):
        return self.alice.get(f"/api/imports/{draft['id']}/check").json()["check"]["state"]


@pytest.fixture
def synthetic(monkeypatch):
    monkeypatch.setattr(database, "FEATURES", (*database.FEATURES, SYNTHETIC))


@pytest.fixture
def bench(synthetic, tmp_path, queue, clock):
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        yield Bench(platform, queue, clock)


# --- Dispatch ----------------------------------------------------------------

def test_ticks_alternate_between_queues(bench, queue):
    draft, job, worker = bench.capture(), bench.start(), bench.worker()
    seen = []
    for _ in range(2):
        bench.drain(worker)
        seen.append(len(queue.requests))
    assert seen == [1, 2]
    assert {body["task"] for body in queue.submissions} == {"source-selection", TASK}
    assert bench.import_state(draft) == "submitted"
    assert bench.state(job) == ("submitted", None)


def test_each_tick_makes_at_most_one_call(bench, queue):
    bench.capture()
    ids = [bench.start(f"o{number}") for number in range(3)]
    worker = bench.worker()
    for tick in range(12):
        if tick == 5:
            bench.cancel(ids[0])
        before = len(queue.requests)
        bench.drain(worker)
        assert len(queue.requests) - before == 1
    assert {method for method, _ in queue.requests} == {"POST", "GET", "DELETE"}


def test_an_answer_is_validated_and_applied_once(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD)
    bench.drain(worker, 3)
    stored = bench.job(job)
    assert (stored["state"], json.loads(stored["result"]), stored["calls"]) == ("complete", GOOD, 1)
    assert bench.result() == "b"
    assert queue.requests == [("POST", "/queue/submit"), ("GET", "/queue/jobs/job-1")]


def test_backoff_or_idle_side_never_blocks_the_other(bench, queue):
    waiting, worker = bench.start(), bench.worker()
    bench.drain(worker, 4)  # acknowledged, then polled into an 8 second wait
    draft = bench.capture()
    assert bench.job(waiting)["next_due"] > bench.clock() + 1
    bench.drain(worker, step=1)
    assert bench.import_state(draft) == "submitted"


def test_one_busy_side_advances_every_tick(bench, queue):
    worker = bench.worker()
    bench.start("o1"), bench.start("o2")
    bench.clock.advance(1)
    assert [worker.tick(), worker.tick(), len(queue.submissions)] == [True, True, 2]

    bench.queue.jobs.clear()
    bench.sql("UPDATE owned_jobs SET state = 'failed'")
    bench.capture("first"), bench.capture("second")
    assert [worker.tick(), worker.tick(), len(queue.submissions)] == [True, True, 4]
    assert worker.tick() is False


def test_failing_tick_yields_to_the_other_queue(bench, queue, monkeypatch):
    bench.capture()
    job, worker = bench.start(), bench.worker()
    monkeypatch.setattr(stages, "limit_reason", broken)
    bench.clock.advance(1)
    with pytest.raises(RuntimeError):
        worker.tick()
    worker.tick()
    assert bench.state(job) == ("submitted", None)


def test_unregistered_task_reaches_no_provider(bench, queue):
    bench.owner()
    ids = [bench.enqueue(task="unheard"), bench.enqueue(kind="stranger")]
    worker = bench.worker()
    bench.drain(worker, 3)
    assert [bench.state(job) for job in ids] == [("needs_attention", "unknown_task")] * 2
    assert [bench.job(job)["calls"] for job in ids] == [0, 0]
    assert queue.requests == []


def test_acknowledged_job_waits_for_its_handler(bench, queue):
    job = bench.start()
    bench.drain(bench.worker())
    queue.complete(GOOD)
    without = Worker(bench.engine, Provider(queue.url), clock=bench.clock)
    bench.drain(without, 3)
    assert (bench.state(job), bench.job(job)["remote_id"]) == (("submitted", None), "job-1")
    assert len(queue.requests) == 1
    bench.drain(bench.worker())
    assert bench.state(job) == ("complete", None)
    assert len(queue.submissions) == 1


def test_no_module_changes_the_handlers():
    """Without one of these functions the jobs of an owner wait, or lack what the function does, and no error says so."""
    code = """
from importlib import import_module
import pkgutil
import platform_app
from platform_app import worker_ticks

def listed():
    for kind, handler in worker_ticks.HANDLERS.items():
        for step in ("load", "validate", "apply", "advance", "group"):
            if function := getattr(handler, step):
                yield f"{kind} {step} {function.__module__.removeprefix('platform_app.')}.{function.__qualname__}"
        yield f"{kind} needs_images {handler.needs_images}"

before = list(listed())
for module in pkgutil.iter_modules(platform_app.__path__, "platform_app."):
    import_module(module.name)
assert list(listed()) == before, list(listed())
print(*before, sep="\\n")
"""
    run = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=Path(__file__).parents[1])
    assert run.stdout.splitlines() == [
        "conversion load conversion_generate.load", "conversion validate conversion_generate.validate",
        "conversion apply conversion_generate.apply", "conversion advance conversion_suggestions.advance",
        "conversion needs_images False",
        "evaluation_run load evaluation_queue.load", "evaluation_run validate evaluation_queue.validate",
        "evaluation_run apply evaluation_queue.apply", "evaluation_run advance evaluation_queue.advance",
        "evaluation_run group evaluation_queue._group", "evaluation_run needs_images False",
        "food_proposal load food_resolution.load", "food_proposal validate food_resolution.validate",
        "food_proposal apply food_resolution.apply", "food_proposal needs_images False",
        "image_source load recognition.load", "image_source validate recognition.validate",
        "image_source apply recognition.apply", "image_source needs_images True"], run.stderr


def test_no_production_route_or_handler(bench, queue):
    assert set(HANDLERS) == {"conversion", "evaluation_run", "food_proposal", "image_source"}
    job = bench.start()
    bench.drain(Worker(bench.engine, Provider(queue.url), clock=bench.clock))
    assert (bench.state(job), queue.requests) == (("needs_attention", "unknown_task"), [])
    routes = [route.path for route in bench.platform.app.routes]
    assert routes and not [path for path in routes if "job" in path or "owned" in path or "queue" in path]


def test_synthetic_job_creates_no_import(bench, queue):
    bench.start()
    worker = bench.worker()
    bench.drain(worker)
    queue.complete(GOOD)
    bench.drain(worker)
    assert bench.result() == "b"
    assert [bench.count(table) for table in ("imports", "import_runs", "import_stages")] == [0, 0, 0]
    assert bench.count("observations") == 0


def test_import_tasks_complete_beside_owner_jobs(bench, queue):
    draft, worker = bench.capture(), bench.worker()
    queue.on_submit = lambda job: queue.complete(
        ANSWER if job["body"]["task"] == "source-selection"
        else GOOD if job["body"]["task"] == TASK else {"notes": []})
    first = bench.start()
    bench.drain(worker, 4)
    view = check(bench.alice, {}, draft)
    assert (view["check"]["state"], view["notes"]) == ("complete", None)
    assert view["check"]["result"]["recipes"][0]["title"]["text"] == "Soup"
    asked = bench.alice.post(f"/api/imports/{draft['id']}/check",
                             json={"operation_id": "notes", "job_id": None, "task": "supplemental-notes"})
    assert asked.status_code == 200, asked.text
    second = bench.start("o2")
    bench.drain(worker, 4)
    after = check(bench.alice, {}, draft)
    assert after["notes"]["state"] == "complete" and after["notes"]["task"] == "supplemental-notes"
    assert after["check"] == view["check"]
    assert [bench.state(job)[0] for job in (first, second)] == ["complete", "complete"]


def test_two_workers_submit_once(bench, queue):
    job, workers, barrier = bench.start(), (bench.worker(), bench.worker()), Barrier(2)
    bench.clock.advance(1)

    def race(worker):
        barrier.wait()
        return worker.tick()

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(race, workers)) == [False, True]
    assert len(queue.submissions) == 1
    assert (bench.state(job), bench.job(job)["calls"]) == (("submitted", None), 1)


def blocked_tick(bench, worker, during, step=120):
    """Hold one queue call open, run `during`, then let the answer through."""
    bench.queue.gate, bench.queue.entered = Event(), Event()
    with ThreadPoolExecutor(1) as pool:
        bench.clock.advance(step)
        slow = pool.submit(worker.tick)
        assert bench.queue.entered.wait(5)
        gate, bench.queue.gate = bench.queue.gate, None
        try:
            during()
            assert not slow.done()
        finally:
            gate.set()
        slow.result(5)


def test_purchase_commits_during_provider_wait(bench, queue):
    bench.start()
    worker = bench.worker()
    alice = bench.alice
    recipe = p18.recipe(alice, {}, [("100 g butter", [p18.choice("butter", "butter")], False)])
    grocery = p18.mark(alice, {}, p18.draft(alice, {}, recipe))
    line = p18.line_for(grocery, "food:butter")

    def buy():
        bought = p18.receive(alice, {}, grocery, [{"id": line["id"], "amount": "100"}])
        assert bought.status_code == 200, bought.text
        assert p18.balance(alice, {}, "food:butter") == "100"

    blocked_tick(bench, worker, buy)
    assert p18.balance(alice, {}, "food:butter") == "100"


def test_two_workers_returning_one_answer_apply_it_once(bench, queue):
    job, applied = bench.start(), []

    def counted(connection, current, result):
        applied.append(current["claim_token"])
        apply(connection, current, result)

    slow, fast = bench.worker(apply=counted), bench.worker(apply=counted)
    bench.drain(slow)
    queue.complete(GOOD)

    def overtake():
        bench.clock.advance(jobs.LEASE_SECONDS + 1)
        fast.tick()
        assert bench.state(job) == ("complete", None)

    blocked_tick(bench, slow, overtake)
    assert (bench.state(job), bench.result(), len(applied)) == (("complete", None), "b", 1)


# --- Submission, polling and cancellation --------------------------------------

def test_claim_is_committed_before_the_call(bench, queue):
    job, seen = bench.start(), []
    queue.on_submit = lambda _: seen.append((bench.state(job)[0], bench.job(job)["remote_id"], bench.job(job)["calls"]))
    bench.drain(bench.worker())
    assert seen == [("sending", None, 1)]


def test_restart_resumes_remote_job(synthetic, tmp_path, queue, clock):
    path = tmp_path / "restart.sqlite"
    with fixtures.installation(path) as platform:
        bench = Bench(platform, queue, clock)
        job = bench.start()
        bench.drain(bench.worker(), 3)  # submitted, then polled twice
        assert bench.job(job)["backoff"] == 2
    with fixtures.installation(path) as platform:
        bench.engine = platform.app.state.engine
        assert bench.job(job)["remote_id"] == "job-1"
        bench.drain(bench.worker())
        assert bench.job(job)["next_due"] == clock() + 8  # the wait continues from the stored backoff
        queue.complete(GOOD)
        bench.drain(bench.worker())
        assert (bench.state(job), bench.result()) == (("complete", None), "b")
    assert len(queue.submissions) == 1
    assert {path for method, path in queue.requests if method == "GET"} == {"/queue/jobs/job-1"}


def test_poll_backoff_schedule(bench, queue):
    job, worker = bench.start(), bench.worker()
    worker.tick()
    acknowledged = bench.clock()
    assert bench.job(job)["next_due"] == acknowledged + 2
    polls = []
    while len(polls) < 8:
        bench.clock.advance(1)
        if worker.tick():
            polls.append(bench.clock())
    assert polls[0] == acknowledged + 2
    assert [b - a for a, b in zip(polls, polls[1:])] == [2, 4, 8, 16, 32, 60, 60]
    assert bench.job(job)["calls"] == 1


def test_failed_poll_is_retried_without_resubmitting(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.poll_status = 503
    bench.drain(worker, 4)
    stored = bench.job(job)
    assert (stored["state"], stored["problem"], stored["calls"]) == ("submitted", "poll_failed", 1)
    assert stored["next_due"] > bench.clock()
    queue.poll_status = None
    queue.complete(GOOD)
    bench.drain(worker)
    assert bench.state(job) == ("complete", None)
    assert len(queue.submissions) == 1


@pytest.mark.parametrize("lost", ["dropped", "error"])
def test_uncertain_needs_explicit_retry(bench, queue, lost):
    job, worker = bench.start(), bench.worker()
    if lost == "dropped":
        queue.lose_acknowledgement = True
    else:
        queue.submit_status = 503
    bench.drain(worker)
    queue.lose_acknowledgement, queue.submit_status = False, None
    bench.drain(worker, 5, step=3600)
    assert bench.state(job) == ("uncertain", "uncertain_submission")
    assert [method for method, _ in queue.requests] == ["POST"]
    before = bench.budget()

    bench.retry(job)
    bench.drain(worker)
    assert (bench.state(job), bench.job(job)["attempt"]) == (("submitted", None), 1)
    after = bench.budget()
    assert (after["calls"], after["retries"]) == (before["calls"] + 1, before["retries"]) == (2, 0)


def test_client_key_is_stable_per_attempt(bench, queue):
    first, worker = bench.start(), bench.worker()
    queue.lose_acknowledgement = True
    bench.drain(worker)
    bench.retry(first)
    queue.lose_acknowledgement = False
    bench.drain(worker)
    queue.job().update(status="failed", error="boom")
    bench.drain(worker)
    bench.enqueue(attempt=2)
    bench.drain(worker)
    keys = [body["idempotency_key"] for body in queue.submissions]
    assert keys[0] == keys[1] != keys[2]


def test_crash_while_sending_is_uncertain(bench, queue, monkeypatch):
    class Died(BaseException):
        pass

    def die(*_):
        raise Died()

    job = bench.start()
    with monkeypatch.context() as patch:
        patch.setattr(queue_client, "submit", die)
        with pytest.raises(Died):
            bench.drain(bench.worker())
    assert bench.state(job) == ("sending", None)
    bench.drain(bench.worker(), 2)
    assert bench.state(job) == ("uncertain", "lost_acknowledgement")
    assert queue.requests == []


def test_unreachable_queue_spends_no_call(bench, queue):
    job, down = bench.start(), bench.down()
    bench.drain(down, 3)
    stored = bench.job(job)
    assert (stored["state"], stored["problem"], stored["calls"]) == ("queued", "queue_unreachable", 0)
    assert stored["next_due"] == bench.clock() + 8
    worker = bench.worker()
    bench.drain(worker, step=7)
    assert queue.submissions == []
    bench.drain(worker, step=1)
    assert (bench.state(job), bench.job(job)["calls"]) == (("submitted", None), 1)


def test_unreachable_queue_keeps_an_earlier_call(bench, queue):
    job, worker = bench.start(), bench.worker()
    queue.lose_acknowledgement = True
    bench.drain(worker)
    bench.retry(job)
    bench.drain(bench.down())
    assert (bench.state(job), bench.job(job)["calls"]) == (("queued", "queue_unreachable"), 1)


def test_queue_refusal_is_final(bench, queue):
    job, worker = bench.start(), bench.worker()
    queue.submit_status = 400
    bench.drain(worker)
    queue.submit_status = None
    bench.drain(worker, 5, step=3600)
    assert (bench.state(job), bench.job(job)["calls"]) == (("failed", "rejected"), 1)
    assert [method for method, _ in queue.requests] == ["POST"]


def cancel_during(bench, job, worker, failure):
    """Cancel while a submission that will end in `failure` is still out."""
    def submit(*_):
        bench.cancel(job)
        raise failure

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(queue_client, "submit", submit)
        bench.drain(worker)


@pytest.mark.parametrize("failure, problem, calls", [
    (queue_client.NotSent("down"), None, 0), (queue_client.Rejected("no"), None, 1),
    (queue_client.Uncertain("lost"), "remote_unconfirmed", 1)])
def test_cancelled_send_ends_cancelled(bench, queue, failure, problem, calls):
    job, worker = bench.start(), bench.worker()
    cancel_during(bench, job, worker, failure)
    assert (bench.state(job), bench.job(job)["calls"]) == (("cancelled", problem), calls)
    bench.drain(worker, 3)
    assert queue.requests == []


def test_cancel_before_submit_sends_nothing(bench, queue):
    job = bench.start()
    bench.cancel(job)
    bench.drain(bench.worker(), 3)
    assert (bench.state(job)[0], queue.requests) == ("cancelled", [])


def test_cancel_after_a_retry_keeps_the_doubt_visible(bench, queue):
    job, worker = bench.start(), bench.worker()
    queue.lose_acknowledgement = True
    bench.drain(worker)
    bench.retry(job)
    bench.cancel(job)  # nothing new was sent, but the first submission may still run
    assert bench.state(job) == ("cancelled", "uncertain_submission")


@pytest.mark.parametrize("failure, calls", [(queue_client.NotSent("down"), 1), (queue_client.Rejected("no"), 2)])
def test_cancel_during_a_retry_keeps_the_doubt_visible(bench, queue, failure, calls):
    job, worker = bench.start(), bench.worker()
    queue.lose_acknowledgement = True
    bench.drain(worker)
    bench.retry(job)
    cancel_during(bench, job, worker, failure)
    assert (bench.state(job), bench.job(job)["calls"]) == (("cancelled", "uncertain_submission"), calls)
    bench.drain(worker, 3)
    assert len(queue.requests) == 1


def test_cancel_during_submit_uses_the_returned_id(bench, queue):
    job, worker = bench.start(), bench.worker()
    queue.on_submit = lambda _: bench.cancel(job)
    bench.drain(worker)
    stored = bench.job(job)
    assert (stored["state"], stored["remote_id"], stored["cancel_requested"]) == ("submitted", "job-1", 1)
    assert stored["next_due"] <= bench.clock()
    worker.tick()
    assert queue.requests[-1] == ("DELETE", "/queue/jobs/job-1")
    assert bench.state(job) == ("cancelled", "remote_cancelled")


def test_confirmed_cancel_ends_polling(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker, 4)
    bench.cancel(job)
    bench.drain(worker, step=0)  # due at once, whatever the poll backoff was
    assert bench.state(job) == ("cancelled", "remote_cancelled")
    seen = len(queue.requests)
    bench.drain(bench.worker(), 5, step=3600)
    assert len(queue.requests) == seen


@pytest.mark.parametrize("remote", ["running", "completed"])
def test_unconfirmed_cancel_is_final_and_visible(bench, queue, remote):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD) if remote == "completed" else queue.job().update(status="running")
    bench.cancel(job)
    bench.drain(worker)
    assert bench.state(job) == ("cancelled", "remote_unconfirmed")
    with pytest.raises(jobs.Conflict):
        bench.retry(job)
    seen = len(queue.requests)
    bench.drain(worker, 5, step=3600)
    assert (len(queue.requests), len(queue.submissions), bench.result()) == (seen, 1, None)


def test_cancel_waits_for_an_unreachable_queue(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    bench.cancel(job)
    bench.drain(bench.down(), 2)
    stored = bench.job(job)
    assert (stored["state"], stored["cancel_requested"], stored["next_due"]) == ("submitted", 1, bench.clock() + 4)
    bench.drain(worker)
    assert bench.state(job) == ("cancelled", "remote_cancelled")


def finish_remotely(queue, outcome):
    if outcome == "completed":
        queue.complete(GOOD, started_at=0, finished_at=5)
    else:
        queue.job().update(status=outcome, error="boom")


@pytest.mark.parametrize("stop", ["cancel", "supersede"])
@pytest.mark.parametrize("outcome", ["completed", "failed", "cancelled"])
def test_stopped_attempt_whose_poll_returns_an_outcome(bench, queue, stop, outcome):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    finish_remotely(queue, outcome)

    def halt():
        if stop == "cancel":
            bench.cancel(job)
        else:
            bench.edit()
            bench.enqueue(version=2, digest="d2")

    blocked_tick(bench, worker, halt)
    assert bench.state(job) == ("cancelled", "remote_cancelled" if outcome == "cancelled" else "finished_after_cancel")
    assert (bench.job(job)["result"], bench.result()) == (None, None)
    asked = [r for r in queue.requests if r[1].endswith("job-1")]
    bench.drain(bench.worker(), 4)
    assert [r for r in queue.requests if r[1].endswith("job-1")] == asked


@pytest.mark.parametrize("confirmed_by", ["cancel", "poll"])
def test_cancelled_outcome_needs_no_polling_after_restart(synthetic, tmp_path, queue, clock, confirmed_by):
    path = tmp_path / "cancelled.sqlite"
    with fixtures.installation(path) as platform:
        bench = Bench(platform, queue, clock)
        job, worker = bench.start(), bench.worker()
        bench.drain(worker)
        if confirmed_by == "poll":
            queue.complete(GOOD)
            blocked_tick(bench, worker, lambda: bench.cancel(job))
        else:
            bench.cancel(job)
            bench.drain(worker)
    seen = len(queue.requests)
    with fixtures.installation(path) as platform:
        bench.engine = platform.app.state.engine
        bench.drain(bench.worker(), 5, step=3600)
        assert (bench.state(job)[0], bench.job(job)["result"], bench.result()) == ("cancelled", None, None)
    assert len(queue.requests) == seen


def test_cancel_during_an_unfinished_poll_is_due_at_once(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    blocked_tick(bench, worker, lambda: bench.cancel(job))
    assert bench.job(job)["next_due"] <= bench.clock()
    worker.tick()
    assert bench.state(job) == ("cancelled", "remote_cancelled")


@pytest.mark.parametrize("stop", ["cancel", "supersede"])
def test_expired_send_is_never_resent(synthetic, tmp_path, queue, clock, stop):
    path = tmp_path / "expired.sqlite"
    with fixtures.installation(path) as platform:
        bench = Bench(platform, queue, clock)
        job = bench.start()

        def halt():
            bench.cancel(job) if stop == "cancel" else bench.enqueue(version=2, digest="d2")
            clock.advance(jobs.LEASE_SECONDS + 1)
            other = bench.worker()
            other.tick()
            with pytest.raises(jobs.Conflict):
                bench.retry(job)

        blocked_tick(bench, bench.worker(), halt)
        assert bench.state(job) == ("cancelled", "remote_unconfirmed")
    with fixtures.installation(path) as platform:
        bench.engine = platform.app.state.engine
        with pytest.raises(jobs.Conflict):
            bench.retry(job)
        bench.drain(bench.worker(), 5)
        assert (bench.state(job)[0], bench.job(job)["calls"]) == ("cancelled", 1)
    assert [body["idempotency_key"] for body in queue.submissions].count(job) == 1


def test_superseding_a_queued_input_blocks_its_dispatch(bench, queue):
    old = bench.start()
    bench.edit()
    new = bench.enqueue(version=2)
    bench.drain(bench.worker(), 3)
    assert bench.state(old) == ("superseded", None)
    assert [body["idempotency_key"] for body in queue.submissions] == [new]


# --- Outcomes and the handler contract -------------------------------------------

@pytest.mark.parametrize("status", ["failed", "cancelled"])
def test_provider_failure_is_final(synthetic, tmp_path, queue, clock, status):
    path = tmp_path / "failed.sqlite"
    with fixtures.installation(path) as platform:
        bench = Bench(platform, queue, clock)
        job = bench.start()
        bench.drain(bench.worker())
        queue.job().update(status=status, error="out of memory")
        bench.drain(bench.worker())
    with fixtures.installation(path) as platform:
        bench.engine = platform.app.state.engine
        seen = len(queue.requests)
        bench.drain(bench.worker(), 4, step=3600)
        assert (bench.state(job), bench.job(job)["detail"]) == (("failed", "remote_failed"), "out of memory")
        assert (len(queue.requests), len(queue.submissions)) == (seen, 1)


def test_unknown_remote_id_is_a_visible_failure(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.jobs.clear()
    bench.drain(worker, 4)
    assert (bench.state(job), bench.job(job)["remote_id"]) == (("failed", "unknown_job"), "job-1")
    assert [method for method, _ in queue.requests] == ["POST", "GET"]


def test_oversized_answer_is_a_failure(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete("x" * 1_000_001)
    bench.drain(worker, 2)
    assert bench.state(job) == ("failed", "response_too_large")
    assert [method for method, _ in queue.requests] == ["POST", "GET"]


def broken(*_, **__):
    raise RuntimeError("private detail")


@pytest.mark.parametrize("case, state, problem", [
    ("actor", "failed", "refused"), ("digest", "failed", "refused"), ("household", "failed", "refused"),
    ("moved", "superseded", "owner_changed"), ("broken", "failed", "internal_error"),
    ("unsendable", "failed", "internal_error")])
def test_load_refusals(bench, queue, case, state, problem):
    worker = bench.worker()
    if case == "actor":
        job = bench.start(actor="someone-else")
    elif case == "digest":
        job = bench.start(digest="0" * 64)
    elif case == "household":
        bob = bench.platform.register("bob")
        assert bob.get("/api/recipes").status_code == 200
        theirs = bench.one("SELECT household_id, id FROM users WHERE username = 'bob'")
        job = bench.enqueue(bench.owner("theirs", household=theirs["household_id"]))
    elif case == "moved":
        job = bench.start()
        bench.edit()
    else:
        job = bench.start()
        worker = bench.worker(load=broken if case == "broken" else lambda *_: [object()])
    owners = snapshot(bench.engine)["synthetic_owners"]
    bench.drain(worker)
    draft = bench.capture()
    assert (bench.state(job), bench.job(job)["calls"], queue.requests) == ((state, problem), 0, [])
    assert "private detail" not in (bench.job(job)["detail"] or "")
    bench.drain(worker)
    assert bench.import_state(draft) == "submitted"
    assert snapshot(bench.engine)["synthetic_owners"] == owners
    bench.drain(worker, 3)
    assert {body["task"] for body in queue.submissions} == {"source-selection"}


@pytest.mark.parametrize("error, state", [(Refused, "failed"), (Superseded, "superseded")])
def test_unstorable_refusal_blocks_nobody(bench, queue, error, state):
    def refuse(connection, job):
        if job["owner_id"] == "o1":
            raise error("\ud800" + "x" * 1000)
        return load(connection, job)

    first, second, worker = bench.start("o1"), bench.start("o2"), bench.worker(load=refuse)
    bench.drain(worker, 2)
    assert (bench.state(first)[0], bench.job(first)["detail"]) == (state, "?" + "x" * 499)
    assert bench.state(second) == ("submitted", None)


@pytest.mark.parametrize("answer, detail", [
    ({"pick": "z"}, "z is not one of the choices."), ('{"pick": "\\ud800"}', "? is not one of the choices."),
    ("not json", "The answer is not a pick."),
    (None, "The queue result has no answer text.")])
def test_invalid_answers(bench, queue, answer, detail):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(answer) if answer is not None else queue.job().update(status="completed", result={"choices": []})
    bench.drain(worker, 3)
    stored = bench.job(job)
    assert (stored["state"], stored["problem"], stored["detail"], stored["result"]) == (
        "failed", "invalid_result", detail, None)
    assert (bench.result(), len(queue.requests)) == (None, 2)


@pytest.mark.parametrize("validate_", [broken, lambda *_: {"pick": object()}, lambda *_: {"pick": "\ud800"}])
def test_validate_error_ends_the_job(bench, queue, validate_):
    job, worker = bench.start(), bench.worker(validate=validate_)
    bench.drain(worker)
    queue.complete(GOOD)
    bench.drain(worker, 3)
    assert (bench.state(job), bench.job(job)["result"]) == (("failed", "internal_error"), None)
    assert len(queue.requests) == 2


def test_apply_failure_rolls_back(bench, queue):
    def half(connection, job, result):
        apply(connection, job, result)
        raise RuntimeError("after the first write")

    job, worker = bench.start(), bench.worker(apply=half)
    bench.drain(worker)
    queue.complete(GOOD, started_at=0, finished_at=9)
    bench.drain(worker, 3)
    assert (bench.state(job), bench.job(job)["result"], bench.result()) == (("failed", "internal_error"), None, None)
    assert bench.job(job)["active_seconds"] == 9  # the queue did run it
    assert len(queue.requests) == 2


def test_late_result_checks_owner_again(bench, queue):
    moved, lost, worker = bench.start("moved"), bench.start("lost"), bench.worker()
    bench.drain(worker, 2)
    for number in range(2):
        queue.complete(GOOD, number)
    bench.edit("moved")
    bench.sql("UPDATE synthetic_owners SET actor_id = 'someone-else' WHERE id = 'lost'")
    bench.drain(worker, 2)
    assert bench.state(moved) == ("superseded", "owner_changed")
    assert bench.state(lost) == ("failed", "refused")
    assert [bench.job(job)["result"] for job in (moved, lost)] == [None, None]
    assert [bench.result(owner) for owner in ("moved", "lost")] == [None, None]
    assert bench.one("SELECT note, version FROM synthetic_owners WHERE id = 'moved'") == {
        "note": "edited", "version": 2}


def test_newer_job_is_untouched_by_a_late_answer(bench, queue):
    old, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD)
    new = []

    def edit():
        bench.edit()
        new.append(bench.job(bench.enqueue(version=2)))

    blocked_tick(bench, worker, edit)
    assert bench.state(old)[0] == "cancelled"
    assert (bench.job(new[0]["id"]), bench.result()) == (new[0], None)
    with pytest.raises(jobs.Conflict):  # nor can the old version be asked for again
        bench.enqueue(version=1, attempt=2)
    assert bench.job(new[0]["id"]) == new[0]


def test_expired_claim_cannot_publish(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD)
    blocked_tick(bench, worker, lambda: bench.clock.advance(jobs.LEASE_SECONDS + 1))
    assert (bench.state(job), bench.job(job)["result"], bench.result()) == (("submitted", None), None, None)
    bench.drain(worker)
    assert (bench.state(job), bench.result()) == (("complete", None), "b")


def test_foreign_owner_cannot_receive_a_result(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD)
    bench.platform.register("bob")
    bench.sql("UPDATE synthetic_owners SET household_id = (SELECT household_id FROM users WHERE username = 'bob')")
    bench.drain(worker)
    assert (bench.state(job), bench.result()) == (("failed", "refused"), None)


def test_retry_carries_the_validation_message(bench, queue):
    bench.start()
    worker = bench.worker()
    bench.drain(worker)
    queue.complete({"pick": "z"})
    bench.drain(worker)
    bench.enqueue(attempt=2)
    bench.drain(worker)
    contents = [[m["content"] for m in body["payload"]["messages"]] for body in queue.submissions]
    assert contents == [["Pick one of a, b"], ["Pick one of a, b", "z is not one of the choices."]]


def test_request_holds_only_loaded_messages(bench, queue):
    job = bench.start()
    bench.drain(bench.worker())
    body = queue.submissions[0]
    assert body == {
        "payload": {"stream": False, "temperature": 0, "response_format": {"type": "json_object"},
                    "messages": [{"role": "user", "content": "Pick one of a, b"}]},
        "priority": 0, "client": "recipe", "task": TASK, "group_id": "o1", "idempotency_key": job,
        "model_policy": {"mode": "default"}}
    sent = json.dumps(body)
    assert not [secret for secret in (bench.household, bench.actor, "never sent") if secret in sent]


# --- Budgets ---------------------------------------------------------------------

def spend(bench, worker, job, calls):
    """Send one attempt `calls` times, each with a lost acknowledgement and an explicit retry."""
    bench.queue.lose_acknowledgement = True
    for _ in range(calls):
        bench.clock.advance(1)
        worker.tick()
        assert bench.state(job)[0] == "uncertain"
        bench.retry(job)
    bench.queue.lose_acknowledgement = False


def sent_when_due(bench, worker, job):
    """Whether one more tick submits this job."""
    before = len(bench.queue.submissions)
    bench.clock.advance(1)
    worker.tick()
    return len(bench.queue.submissions) > before and bench.queue.submissions[-1]["idempotency_key"] == job


STOPPED = ("needs_attention", "budget_exhausted")


def test_owner_call_cap(bench, queue):
    job, worker = bench.start(), bench.worker()
    spend(bench, worker, job, 99)
    assert not bench.budget()["exhausted"]
    spend(bench, worker, job, 1)
    assert (bench.budget()["calls"], bench.budget()["reached"]) == (100, ["calls"])
    fresh = bench.enqueue(attempt=2)
    for waiting in (job, fresh):
        assert not sent_when_due(bench, worker, waiting)
    assert [bench.state(x) for x in (job, fresh)] == [STOPPED, STOPPED]
    assert bench.job(job)["detail"] == "Limit reached: 100 queue calls."
    other = bench.start("o2")
    assert sent_when_due(bench, worker, other)


def test_call_cap_adds_up_over_tasks(bench, queue):
    first, worker = bench.start(), bench.worker()
    spend(bench, worker, first, 60)
    bench.cancel(first)
    second = bench.enqueue(task=OTHER_TASK)
    spend(bench, worker, second, 40)
    third = bench.enqueue(attempt=2)
    assert not sent_when_due(bench, worker, second) and not sent_when_due(bench, worker, third)
    assert [bench.state(job) for job in (second, third)] == [STOPPED, STOPPED]
    assert bench.budget(task=OTHER_TASK)["calls"] == 100


def run_for(bench, worker, job, seconds):
    """Submit and complete one job that computed for `seconds`."""
    bench.drain(worker)
    assert bench.state(job)[0] == "submitted"
    bench.queue.complete(GOOD, started_at=50, finished_at=50 + seconds)
    bench.drain(worker)
    assert bench.state(job)[0] == "complete"


def test_owner_time_cap(bench, queue):
    worker = bench.worker()
    run_for(bench, worker, bench.start(), 3599)
    run_for(bench, worker, bench.enqueue(attempt=2), 1)
    waiting = bench.enqueue(attempt=3)
    bench.drain(worker, 3, step=7200)
    assert (bench.state(waiting), bench.job(waiting)["calls"]) == (STOPPED, 0)
    assert bench.job(waiting)["detail"] == "Limit reached: 60 minutes of measured active time."
    bench.extend("active_time", "more-time")
    assert sent_when_due(bench, worker, waiting)


def test_time_cap_adds_up_over_tasks(bench, queue):
    worker = bench.worker()
    run_for(bench, worker, bench.start(), 1800)
    run_for(bench, worker, bench.enqueue(task=OTHER_TASK), 1800)
    waiting = [bench.enqueue(attempt=2), bench.enqueue(task=OTHER_TASK, attempt=2)]
    bench.drain(worker, 3)
    assert [bench.state(job) for job in waiting] == [STOPPED, STOPPED]
    assert len(queue.submissions) == 2


def test_acknowledged_job_still_polls_at_the_cap(bench, queue, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 1)
    monkeypatch.setattr(jobs, "ACTIVE_LIMIT_SECONDS", 1)
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    bench.sql("UPDATE owned_jobs SET active_seconds = 5")
    assert bench.budget()["reached"] == ["calls", "active_time"]
    bench.drain(worker)
    queue.complete(GOOD)
    bench.drain(worker)
    assert (bench.state(job), bench.result()) == (("complete", None), "b")


def fail_every_attempt(bench, worker):
    """Use the first attempt and all three retries of one task."""
    bench.owner()
    for attempt in (1, 2, 3, 4):
        job = bench.enqueue(attempt=attempt)
        bench.drain(worker)
        bench.queue.job().update(status="failed", error="boom")
        bench.drain(worker, 2)
        assert bench.state(job) == ("failed", "remote_failed")


def test_retry_cap(bench, queue):
    worker = bench.worker()
    fail_every_attempt(bench, worker)
    assert bench.budget()["retries"] == 3
    with pytest.raises(jobs.RetryLimitReached):
        bench.enqueue(attempt=5)
    bench.drain(worker, 3, step=3600)
    assert len(queue.submissions) == 4
    assert bench.enqueue(task=OTHER_TASK)  # another task has its own retries


def test_continuation_preserves_spent_retries(bench, queue, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 4)
    fail_every_attempt(bench, bench.worker())
    bench.extend("calls", "more")
    assert bench.budget()["retries"] == 3
    with pytest.raises(jobs.RetryLimitReached):
        bench.enqueue(attempt=5)


def test_continuation_extends_one_limit(bench, queue):
    job, worker = bench.start(), bench.worker()
    spend(bench, worker, job, 100)
    bench.extend("calls", "first")
    assert (bench.budget()["call_limit"], bench.budget()["active_limit_seconds"]) == (200, 3600)
    spend(bench, worker, job, 99)
    second = bench.enqueue(task=OTHER_TASK)
    queue.lose_acknowledgement = True
    assert sent_when_due(bench, worker, job)  # submission 200
    queue.lose_acknowledgement = False
    assert not sent_when_due(bench, worker, second) and bench.state(second) == STOPPED  # never authorized
    bench.retry(job)
    assert not sent_when_due(bench, worker, job)
    assert (bench.state(job), bench.budget()["calls"]) == (STOPPED, 200)
    assert bench.job(job)["detail"] == "Limit reached: 200 queue calls."
    bench.extend("calls", "second", task=OTHER_TASK)
    assert sent_when_due(bench, worker, second)
    assert bench.state(job) == STOPPED


def test_continuation_authorizes_only_its_task(bench, queue, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 2)
    job, worker = bench.start(), bench.worker()
    spend(bench, worker, job, 2)
    bench.extend("calls", "pick-only")
    bench.cancel(job)
    other = bench.enqueue(task=OTHER_TASK)
    assert not sent_when_due(bench, worker, other)  # two calls of headroom, but for the other task
    assert (bench.state(other), bench.budget()["exhausted"]) == (STOPPED, False)


def test_continuation_leaves_other_limits_and_owners(bench, queue, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 1)
    worker = bench.worker()
    for owner in ("o1", "o2"):
        run_for(bench, worker, bench.start(owner), 3600)
    waiting = [bench.enqueue(owner, attempt=2) for owner in ("o1", "o2")]
    bench.drain(worker, 2)
    other = bench.budget("o2")

    bench.extend("calls", "calls-only")
    assert (bench.budget()["measured_seconds"], bench.budget()["active_limit_seconds"]) == (3600, 3600)
    bench.drain(worker, 2)
    assert (bench.state(waiting[0]), len(queue.submissions)) == (STOPPED, 2)

    bench.extend("active_time", "time-too")
    assert (bench.budget()["call_limit"], bench.budget()["active_limit_seconds"]) == (2, 7200)
    assert sent_when_due(bench, worker, waiting[0])
    assert (bench.budget("o2"), bench.state(waiting[1])) == (other, STOPPED)


def test_continuation_needs_an_exhausted_limit(bench, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 1)
    bench.start()
    bench.drain(bench.worker())
    with pytest.raises(jobs.Conflict):
        bench.extend("active_time", "early")
    assert (bench.budget()["grants"], bench.budget()["active_limit_seconds"]) == (0, 3600)


def test_continuation_replays_once(bench, queue, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 2)
    job, worker = bench.start(), bench.worker()
    spend(bench, worker, job, 2)
    barrier = Barrier(2)

    def same(_):
        barrier.wait()
        return bench.extend("calls", "once")

    with ThreadPoolExecutor(2) as pool:
        first, second = pool.map(same, range(2))
    assert first == second and first["allowance"] == 4
    spend(bench, worker, job, 2)
    assert bench.extend("calls", "once") == first  # S5: a replay after more calls were spent
    assert (bench.budget()["grants"], bench.budget()["call_limit"], bench.budget()["exhausted"]) == (1, 4, True)
    assert not sent_when_due(bench, worker, job)
    for changed in ({"owner": "o2"}, {"task": OTHER_TASK}, {"limit": "active_time"}):
        with pytest.raises(jobs.Conflict):
            bench.extend(**{"limit": "calls", "key": "once", **changed})
    assert bench.count("owned_job_grants") == 1


def test_continuation_rolls_back_with_its_resumed_jobs(bench, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 1)
    job, worker = bench.start(), bench.worker()
    spend(bench, worker, job, 1)
    bench.drain(worker)
    assert bench.state(job) == STOPPED
    bench.sql("""CREATE TRIGGER stop_resume BEFORE UPDATE ON owned_jobs WHEN NEW.state = 'queued'
                 BEGIN SELECT RAISE(ABORT, 'injected'); END""")
    with pytest.raises(IntegrityError, match="injected"):
        bench.extend("calls", "undone")
    bench.sql("DROP TRIGGER stop_resume")
    assert (bench.count("owned_job_grants"), bench.state(job)) == (0, STOPPED)


def test_unknown_time_keeps_other_caps(bench, queue, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 5)
    worker = bench.worker()
    bench.owner()
    for attempt in (1, 2, 3, 4):
        job = bench.enqueue(attempt=attempt)
        bench.drain(worker)
        queue.complete(GOOD)  # no start or finish time
        bench.drain(worker)
        assert bench.state(job)[0] == "complete"  # unknown time alone stops nothing
        assert bench.budget()["active_seconds"] is None
    with pytest.raises(jobs.RetryLimitReached):
        bench.enqueue(attempt=5)
    last = [bench.enqueue(task=OTHER_TASK), bench.enqueue(task=OTHER_TASK, attempt=2)]
    bench.drain(worker, 2)
    assert [bench.state(job) for job in last] == [("submitted", None), STOPPED]


# --- Measured time and the provider's report ---------------------------------------

@pytest.mark.parametrize("status", ["completed", "failed"])
def test_measured_time(bench, queue, status):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker, 30, step=900)
    queue.complete(GOOD)
    queue.job().update(status=status, created_at=0, started_at=5000, finished_at=5100)
    bench.drain(worker)
    assert (bench.job(job)["active_seconds"], bench.budget()["active_seconds"]) == (100, 100)
    assert json.loads(bench.job(job)["execution"])["queue_seconds"] == 5000


@pytest.mark.parametrize("times", [{}, {"started_at": 5}, {"started_at": 9, "finished_at": 5},
                                   {"started_at": 0, "finished_at": 10 ** 400}, {"started_at": "0", "finished_at": 5}])
def test_unusable_times_are_unknown(bench, queue, times):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD, **times)
    bench.drain(worker)
    assert bench.state(job) == ("complete", None)
    assert (bench.budget()["active_seconds"], bench.budget()["measured_seconds"]) == (None, 0)


@pytest.mark.parametrize("end", ["unknown_job", "cancelled", "uncertain"])
def test_job_that_ends_without_a_report_has_unknown_time(bench, queue, end):
    job, worker = bench.start(), bench.worker()
    queue.lose_acknowledgement = end == "uncertain"
    bench.drain(worker, 2)
    assert (bench.budget()["active_seconds"] is None) == (end == "uncertain")
    if end == "unknown_job":
        queue.jobs.clear()
    elif end == "cancelled":
        bench.cancel(job)
    bench.drain(worker)
    assert bench.budget()["active_seconds"] is None


def test_preempted_time_is_unknown(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.job()["status"] = "running"
    bench.drain(worker)
    queue.job()["status"] = "queued"
    bench.drain(worker)
    assert (bench.state(job), bench.job(job)["active_seconds"]) == (("submitted", None), 0)
    queue.complete(GOOD, started_at=0, finished_at=3000)
    bench.drain(worker)
    assert (bench.state(job), bench.job(job)["active_seconds"]) == (("complete", None), 0)
    assert bench.budget()["active_seconds"] is None
    assert json.loads(bench.job(job)["execution"])["compute_seconds"] is None
    assert len(queue.submissions) == 1


def test_provider_report_is_kept(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD, resolved_model="local-a", provenance={"model_alias": "local-a", "artifact_fingerprint": "f1"})
    bench.drain(worker)
    stored = bench.job(job)
    assert json.loads(stored["requested"]) == {"model_policy": "default", "priority": 0}
    report = json.loads(stored["execution"])
    assert (report["reported_model"], report["fingerprint"], report["executed_model"]) == ("local-a", "f1", None)
    assert (stored["household_id"], stored["owner_id"], stored["input_version"], stored["task"], stored["attempt"],
            stored["frozen_input"]) == (bench.household, "o1", 1, TASK, 1, bench.frozen())
    assert stored["input_digest"] == hashlib.sha256(bench.frozen().encode()).hexdigest()


def test_substituted_model_is_refused(bench, queue):
    job, worker = bench.start(), bench.worker()
    bench.drain(worker)
    queue.complete(GOOD, resolved_model="local-a", provenance={"model_alias": "local-b"})
    bench.drain(worker)
    assert (bench.state(job), bench.job(job)["result"], bench.result()) == (("failed", "model_substituted"), None, None)


# --- Outage, restart and restore -----------------------------------------------------

def test_queue_outage_leaves_owner_usable(bench, queue):
    job, down = bench.start(), bench.down()
    bench.drain(down, 2)
    bench.edit()
    assert bench.cancel(job)["state"] == "cancelled"
    bench.drain(down, 2)
    assert bench.one("SELECT note, version FROM synthetic_owners") == {"note": "edited", "version": 2}


def snapshot(engine):
    with read_transaction(engine) as connection:
        return {table: [tuple(row) for row in connection.execute(text(f"SELECT * FROM {table} ORDER BY 1, 2"))]
                for table in ("owned_jobs", "owned_job_grants", "import_stages", "synthetic_owners")}


def test_restart_and_restore_keep_jobs(synthetic, tmp_path, queue, clock, monkeypatch):
    monkeypatch.setattr(jobs, "CALL_LIMIT", 2)
    path = tmp_path / "live" / "platform.sqlite"
    with fixtures.installation(path, inference=Provider(queue.url)) as platform:
        bench = Bench(platform, queue, clock)
        worker = bench.worker()
        done = bench.start("done")
        bench.drain(worker)
        queue.complete(GOOD, provenance={"model_alias": "local-a"})
        bench.drain(worker)
        job = bench.start()
        spend(bench, worker, job, 2)
        granted = bench.extend("calls", "kept")
        bench.drain(worker, 3)  # sent, then polled twice
        bench.capture()
        stored = bench.job(job)
        assert (stored["state"], stored["backoff"], stored["active_unknown"], stored["calls"]) == ("submitted", 2, 1, 3)
        assert bench.job(done)["execution"] and granted["allowance"] == 4
        before = snapshot(bench.engine)
    with fixtures.installation(path) as platform:
        assert snapshot(platform.app.state.engine) == before
    target = tmp_path / "restored" / "platform.sqlite"
    fixtures.restore_backup(path, target)
    sent = len(queue.submissions)
    with fixtures.installation(target) as platform:
        bench.engine = platform.app.state.engine
        assert snapshot(bench.engine) == before
        assert bench.extend("calls", "kept") == granted
        usage = bench.budget()
        assert (usage["calls"], usage["call_limit"], usage["grants"]) == (3, 4, 1)
        queue.complete(GOOD)
        worker = bench.worker()
        bench.drain(worker, 2)
        assert (bench.state(job), bench.result()) == (("complete", None), "b")
        assert [body["idempotency_key"] for body in queue.submissions[sent:]].count(job) == 0
        # One call is left, and only one.
        last = [bench.enqueue(attempt=2), bench.enqueue(attempt=3)]
        bench.drain(worker, 6)
        assert [bench.job(x)["calls"] for x in last] == [1, 0]
        assert bench.state(last[1]) == STOPPED


# --- Supervision ---------------------------------------------------------------------

def test_incompatible_database_stops_supervisor(tmp_path, queue):
    path = tmp_path / "older.sqlite"
    database.open_database(path).dispose()
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("CREATE TABLE leftover (id TEXT)")
    before = path.read_bytes()
    result = subprocess.run([sys.executable, "-m", "platform_app.worker"], cwd=Path(__file__).parent.parent,
                            capture_output=True, text=True, timeout=30, check=False, env={
                                **os.environ, "STOCKPOT_PLATFORM_DB": str(path),
                                "STOCKPOT_PLATFORM_INFERENCE_URL": queue.url})
    assert result.returncode == INCOMPATIBLE != 0
    assert result.stderr.count("Refusing an unrecognized or incompatible database") == 1
    assert "Traceback" not in result.stderr and "Restarting" not in result.stderr
    assert path.read_bytes() == before


def test_supervisor_stops_only_for_an_incompatible_database():
    for final in (INCOMPATIBLE, ALREADY_RUNNING):
        exits, waits = iter([1, 1, final]), []

        class Stop:
            def is_set(self):
                return False

            def wait(self, seconds):
                waits.append(seconds)

        assert supervise(lambda: next(exits), Stop(), clock=lambda: 0.0) == final
        assert waits == [2, 4]
