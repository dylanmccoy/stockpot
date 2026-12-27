"""P20 uses disposable file-backed installations, a fake loopback queue and a fake clock."""

import json
import os
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Thread

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from platform_app import queue_client
from platform_app import worker as worker_process
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.database import write_transaction
from platform_app.main import create_app
from platform_app.queue_client import Provider
from platform_app.selection_benchmark import replay
from platform_app.worker import ALREADY_RUNNING, claim_single_instance, run, supervise
from platform_app.worker_ticks import Worker
from tests.platform_fixtures import Clock, clock, queue  # Re-export for P21A and P21B.
from tests.test_platform_p01 import register
from tests.test_platform_p03 import page
from tests.test_platform_p17 import quantity

PAGE = b"<h1>Soup</h1><h2>Ingredients</h2><ul><li>1 cup water</li><li>Salt</li></ul><h2>Steps</h2><ol><li>Simmer</li></ol>"
# Block locators of PAGE: 0 Soup, 1 Ingredients, 2 water, 3 Salt, 4 Steps, 5 Simmer
ANSWER = {"recipes": [{"title": 0, "ingredients": [2, 3], "steps": [5]}]}


@pytest.fixture
def app(tmp_path, queue):
    application = create_app(tmp_path / "platform.sqlite", "fixture-code",
                             inference=Provider(queue.url))
    yield application
    application.state.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield client


@pytest.fixture
def auth(client):
    return register(client)


@pytest.fixture
def worker(app, queue, clock):
    return Worker(app.state.engine, Provider(queue.url), clock=clock)


def capture(client, auth, key="capture", body=PAGE):
    response = client.post("/api/imports", content=body, headers={
        **auth, "Content-Type": "text/html", "X-Operation-Key": key})
    assert response.status_code == 201, response.text
    return response.json()


def check(client, auth, draft):
    response = client.get(f"/api/imports/{draft['id']}/check", headers=auth)
    assert response.status_code == 200, response.text
    return response.json()


def drain(worker, clock, ticks=1, step=120):
    """Run the worker, moving the clock past every backoff between ticks."""
    for _ in range(ticks):
        clock.advance(step)
        worker.tick()


def test_completes_against_original_broker_contract(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    assert check(client, auth, draft)["check"]["state"] == "queued"
    assert queue.requests == []

    drain(worker, clock)
    assert check(client, auth, draft)["check"]["state"] == "submitted"
    body = queue.submissions[0]
    assert body["priority"] == 0
    assert body["payload"]["stream"] is False
    assert [m["role"] for m in body["payload"]["messages"]] == ["system", "user"]

    queue.complete(ANSWER)
    drain(worker, clock)
    stage = check(client, auth, draft)["check"]
    assert stage["state"] == "complete"
    assert stage["result"]["recipes"] == [{
        "title": {"locator": 0, "text": "Soup"},
        "ingredients": [{"locator": 2, "text": "1 cup water"}, {"locator": 3, "text": "Salt"}],
        "steps": [{"locator": 5, "text": "Simmer"}],
    }]
    assert queue.requests == [("POST", "/queue/submit"), ("GET", "/queue/jobs/job-1")]


def stage_of(client, auth, draft):
    return check(client, auth, draft)["check"]


def rows(app, sql, **params):
    """Stored evidence that has no public reader yet."""
    with app.state.engine.connect() as connection:
        return [dict(r) for r in connection.execute(text(sql), params).mappings()]


def ask(client, auth, draft, after, key="again"):
    return client.post(f"/api/imports/{draft['id']}/check", headers=auth, json={"operation_id": key, "job_id": after})


def cancel(client, auth, draft, job_id):
    return client.post(f"/api/imports/{draft['id']}/check/cancel", headers=auth, json={"job_id": job_id})


def test_intent_is_committed_before_submit_and_job_id_after(app, client, auth, queue, clock, worker):
    capture(client, auth)
    seen = []
    queue.on_submit = lambda job: seen.append(rows(app, "SELECT state, external_id, client_key FROM import_stages")[0])
    drain(worker, clock)
    assert seen == [{"state": "sending", "external_id": None, "client_key": queue.submissions[0]["idempotency_key"]}]
    assert rows(app, "SELECT state, external_id FROM import_stages") == [{"state": "submitted", "external_id": "job-1"}]


def test_stage_declares_inputs_versions_and_policy(client, auth):
    draft = capture(client, auth)
    stage = stage_of(client, auth, draft)
    assert stage["task"] == "source-selection" and stage["attempt"] == 1
    assert stage["input_digest"] == draft["source"]["digest"]
    assert stage["input_draft_id"] == draft["draft_id"]
    assert stage["output_kind"] == "comparison"
    assert stage["versions"] == {"workflow": "source-selection/1", "prompt": "1", "schema": "1",
                                 "validator": "1", "preprocessing": draft["evidence"]["version"]}
    assert stage["requested"] == {"model_policy": "default", "priority": 0}


def test_unknown_task_is_skipped(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    with write_transaction(app.state.engine) as connection:
        connection.execute(text("UPDATE import_stages SET task = 'retired-task'"))
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("failed", "unknown_task")
    assert queue.requests == []


def test_lost_acknowledgement_is_uncertain_and_not_resubmitted(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    queue.lose_acknowledgement = True
    drain(worker, clock, 5, step=3600)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("needs_attention", "uncertain_submission")
    assert len(queue.submissions) == 1


def test_retry_after_uncertain_reuses_client_key(client, auth, queue, clock, worker):
    queue.dedup = True
    draft = capture(client, auth)
    queue.lose_acknowledgement = True
    drain(worker, clock)
    queue.lose_acknowledgement = False
    first = stage_of(client, auth, draft)
    assert ask(client, auth, draft, first["job_id"]).status_code == 200
    drain(worker, clock)
    retried = stage_of(client, auth, draft)
    assert (retried["attempt"], retried["state"], retried["external_id"]) == (1, "submitted", "job-1")
    assert len(queue.jobs) == 1


def test_retry_keeps_earlier_attempts(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.job().update(status="failed", error="boom")
    drain(worker, clock)
    first = stage_of(client, auth, draft)
    assert ask(client, auth, draft, first["job_id"]).status_code == 200
    drain(worker, clock)
    view = check(client, auth, draft)
    assert [(a["attempt"], a["state"]) for a in view["attempts"]] == [(2, "submitted"), (1, "failed")]
    assert queue.submissions[0]["idempotency_key"] != queue.submissions[1]["idempotency_key"]


def test_unreachable_queue_waits_then_submits(client, auth, queue, clock, app):
    draft = capture(client, auth)
    down = Worker(app.state.engine, Provider("http://127.0.0.1:1", timeout=0.2), clock=clock)
    drain(down, clock, 3)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("queued", "queue_unreachable")
    drain(Worker(app.state.engine, Provider(queue.url), clock=clock), clock)
    assert stage_of(client, auth, draft)["state"] == "submitted"
    assert len(queue.submissions) == 1


def test_paused_for_hours_then_completes(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock, 30, step=900)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["provider_status"]) == ("submitted", "queued")
    assert len(queue.submissions) == 1
    queue.complete(ANSWER)
    drain(worker, clock)
    assert stage_of(client, auth, draft)["state"] == "complete"


def test_preemption_is_not_a_failure(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.job()["status"] = "running"
    drain(worker, clock)
    queue.job().update(status="queued", attempts=1)
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["provider_status"], stage["problem"], stage["attempt"]) == ("submitted", "queued", None, 1)
    queue.complete(ANSWER)
    drain(worker, clock)
    assert stage_of(client, auth, draft)["state"] == "complete"
    assert len(queue.submissions) == 1


def test_poll_failure_never_resubmits(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.poll_status = 503
    drain(worker, clock, 8, step=600)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("submitted", "poll_failed")
    assert len(queue.submissions) == 1
    queue.poll_status = None
    queue.complete(ANSWER)
    drain(worker, clock)
    assert stage_of(client, auth, draft)["state"] == "complete"


def test_backoff_is_bounded_and_stops_when_terminal(client, auth, queue, clock, worker):
    capture(client, auth)
    drain(worker, clock)
    polls = []
    for second in range(600):
        clock.advance(1)
        if worker.tick():
            polls.append(second)
    gaps = [b - a for a, b in zip(polls, polls[1:])]
    assert gaps[:5] == [2, 4, 8, 16, 32] and set(gaps[5:]) == {60}
    queue.complete(ANSWER)
    drain(worker, clock)
    seen = len(queue.requests)
    drain(worker, clock, 5, step=3600)
    assert len(queue.requests) == seen


def test_unknown_job_needs_attention(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.jobs.clear()
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"], stage["external_id"]) == ("needs_attention", "unknown_job", "job-1")


def test_provider_failure_is_visible(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.job().update(status="failed", error="out of memory")
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"], stage["reason"]) == ("failed", "provider_failed", "out of memory")


def test_restart_between_each_step(tmp_path, queue, clock):
    path = tmp_path / "restart.sqlite"

    def boot():
        app = create_app(path, "fixture-code", inference=Provider(queue.url))
        return app, TestClient(app), Worker(app.state.engine, Provider(queue.url), clock=clock)

    app, client, _ = boot()
    auth = register(client)
    draft = capture(client, auth)
    app.state.engine.dispose()

    for _ in range(2):  # restart before sending, then after the acknowledgement
        app, client, worker = boot()
        drain(worker, clock)
        app.state.engine.dispose()
    assert len(queue.submissions) == 1
    queue.complete(ANSWER)

    app, client, worker = boot()
    drain(worker, clock)
    app.state.engine.dispose()

    app, client, _ = boot()
    assert stage_of(client, auth, draft)["state"] == "complete"
    app.state.engine.dispose()


class Died(BaseException):
    pass


def test_crash_while_sending_is_uncertain(client, auth, app, queue, clock, worker, monkeypatch):
    draft = capture(client, auth)

    def die(*_):
        raise Died()

    with monkeypatch.context() as patch:
        patch.setattr(queue_client, "submit", die)
        with pytest.raises(Died):
            drain(worker, clock)
    assert stage_of(client, auth, draft)["state"] == "sending"
    drain(Worker(app.state.engine, Provider(queue.url), clock=clock), clock, step=600)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("needs_attention", "uncertain_submission")
    assert queue.submissions == []


def test_late_submit_answer_after_recovery_is_ignored(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    queue.gate = Event()
    other = Worker(app.state.engine, Provider(queue.url), clock=clock)
    with ThreadPoolExecutor(1) as pool:
        clock.advance(120)
        slow = pool.submit(worker.tick)
        assert queue.entered.wait(5)
        clock.advance(600)  # the lease expires while the call is still out
        other.tick()
        queue.gate.set()
        slow.result(5)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"], stage["external_id"]) == ("needs_attention", "uncertain_submission", None)


def test_two_workers_apply_one_result(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete(ANSWER)
    queue.gate, queue.entered = Event(), Event()
    other = Worker(app.state.engine, Provider(queue.url), clock=clock)
    with ThreadPoolExecutor(1) as pool:
        clock.advance(120)
        slow = pool.submit(worker.tick)
        assert queue.entered.wait(5)
        clock.advance(600)  # both now hold the same completed job
        gate, queue.gate = queue.gate, None
        other.tick()
        first = stage_of(client, auth, draft)
        gate.set()
        slow.result(5)
    assert stage_of(client, auth, draft) == first and first["state"] == "complete"
    assert outcomes(app) == ["complete"]


def outcomes(app, action="inference.outcome"):
    return [json.loads(r["envelope"])["result"] for r in rows(
        app, "SELECT envelope FROM observations WHERE event_key = :key ORDER BY rowid", key=action)]


@pytest.mark.alone
def test_edits_stay_responsive_while_queue_call_blocks(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    recipe = client.post("/api/recipes", headers=auth, json={
        "operation_id": "new", "document": {"version": 1, "title": "Toast", "ingredients": [], "steps": []}}).json()
    for step in ("submit", "poll"):
        queue.gate, queue.entered = Event(), Event()
        with ThreadPoolExecutor(1) as pool:
            clock.advance(120)
            blocked = pool.submit(worker.tick)
            assert queue.entered.wait(5)
            started = time.monotonic()
            saved = client.put(f"/api/recipes/{recipe['id']}", headers=auth, json={
                "operation_id": step, "base_revision": recipe["revision_id"],
                "document": {**recipe["document"], "title": "Toast " + step}})
            assert saved.status_code == 200, saved.text
            recipe = saved.json()
            quantity(client, auth, "food:butter" if step == "submit" else "food:flour", "100")
            plan = client.get(f"/api/recipes/{recipe['id']}/cooking-plan", headers=auth).json()
            reviewed = client.post(f"/api/recipes/{recipe['id']}/cook-reviews", headers=auth, json={
                "operation_id": "review-" + step, "version": plan["version"],
                "base_revision": plan["revision_id"], "choices": {}})
            assert reviewed.status_code == 201, reviewed.text
            cooked = client.post("/api/cook-records", headers=auth,
                                 json={"operation_id": "cook-" + step, "review_id": reviewed.json()["id"]})
            assert cooked.status_code == 201, cooked.text
            assert time.monotonic() - started < 2 and not blocked.done()
            assert stage_of(client, auth, draft)["job_id"]
            queue.gate.set()
            blocked.result(5)


def correct(client, auth, draft, text_, key="edit"):
    document = draft["document"]
    document["ingredients"][1]["text"] = text_
    response = client.put(f"/api/imports/{draft['id']}", headers=auth,
                          json={"operation_id": key, "draft_id": draft["draft_id"], "document": document})
    assert response.status_code == 200, response.text
    return response.json()


def test_late_result_after_edit_is_comparison_only(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    assert stage_of(client, auth, draft)["stale"] is False
    edited = correct(client, auth, draft, "Half the salt")
    queue.complete(ANSWER)
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["stale"]) == ("complete", True)
    assert client.get(f"/api/imports/{draft['id']}", headers=auth).json() == edited


def test_approve_while_waiting(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    approved = client.post(f"/api/imports/{draft['id']}/approve", headers=auth,
                           json={"operation_id": "approve", "draft_id": draft["draft_id"]})
    assert approved.status_code == 200 and approved.json()["state"] == "approved"
    queue.complete(ANSWER)
    drain(worker, clock)
    assert (stage_of(client, auth, draft)["state"], stage_of(client, auth, draft)["stale"]) == ("complete", True)
    assert len(client.get("/api/recipes", headers=auth).json()["recipes"]) == 1


def test_cancel_before_submit(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    job_id = stage_of(client, auth, draft)["job_id"]
    assert cancel(client, auth, draft, job_id).json()["check"]["state"] == "cancelled"
    assert cancel(client, auth, draft, job_id).status_code == 200
    drain(worker, clock, 3)
    assert queue.requests == []


def test_cancel_queued_job(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    cancel(client, auth, draft, stage_of(client, auth, draft)["job_id"])
    assert stage_of(client, auth, draft)["cancelling"] is True
    drain(worker, clock, 3)
    assert stage_of(client, auth, draft)["problem"] == "remote_cancelled"
    assert queue.requests[-1] == ("DELETE", "/queue/jobs/job-1")
    assert [m for m, _ in queue.requests].count("DELETE") == 1


def test_cancel_running_job_is_unconfirmed(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.job()["status"] = "running"
    cancel(client, auth, draft, stage_of(client, auth, draft)["job_id"])
    drain(worker, clock)
    queue.complete(ANSWER)
    drain(worker, clock, 3)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"], stage["result"]) == ("cancelled", "remote_unconfirmed", None)


def test_cancel_retries_until_queue_reachable(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    cancel(client, auth, draft, stage_of(client, auth, draft)["job_id"])
    drain(Worker(app.state.engine, Provider("http://127.0.0.1:1", timeout=0.2), clock=clock), clock, 3)
    assert stage_of(client, auth, draft)["cancelling"] is True
    drain(worker, clock)
    assert stage_of(client, auth, draft)["problem"] == "remote_cancelled"


def test_cancel_while_submit_in_flight(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    queue.gate = Event()
    with ThreadPoolExecutor(1) as pool:
        clock.advance(120)
        sending = pool.submit(worker.tick)
        assert queue.entered.wait(5)
        cancel(client, auth, draft, stage_of(client, auth, draft)["job_id"])
        queue.gate.set()
        sending.result(5)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["external_id"], stage["cancelling"]) == ("cancelled", "job-1", True)
    drain(worker, clock)
    assert queue.job()["status"] == "cancelled"


def test_reject_cancels(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    rejected = client.post(f"/api/imports/{draft['id']}/reject", headers=auth,
                           json={"operation_id": "no", "draft_id": draft["draft_id"]})
    assert rejected.status_code == 200
    assert stage_of(client, auth, draft)["state"] == "cancelled"
    assert ask(client, auth, draft, stage_of(client, auth, draft)["job_id"]).status_code == 409
    drain(worker, clock, 3)
    assert queue.job()["status"] == "cancelled"


def test_delete_import_erases_results_and_cancels(app, client, auth, queue, clock, worker):
    done = capture(client, auth)
    drain(worker, clock)
    queue.complete(ANSWER)
    drain(worker, clock)
    open_ = capture(client, auth, key="second", body=PAGE + b"<p>x</p>")
    drain(worker, clock)
    for draft, key in ((done, "d1"), (open_, "d2")):
        assert client.request("DELETE", f"/api/imports/{draft['id']}", headers=auth,
                              json={"operation_id": key}).status_code == 200
        assert client.get(f"/api/imports/{draft['id']}/check", headers=auth).status_code == 404
    assert rows(app, "SELECT result, raw_output, detail FROM import_stages") == [
        {"result": None, "raw_output": None, "detail": None}] * 2
    drain(worker, clock, 3)
    assert queue.job()["status"] == "cancelled"


def test_without_provider_draft_is_ready_and_nothing_is_sent(tmp_path, queue):
    app = create_app(tmp_path / "off.sqlite", "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        draft = capture(client, auth)
        assert [l["text"] for l in draft["document"]["ingredients"]] == ["1 cup water", "Salt"]
        view = check(client, auth, draft)
        assert (view["configured"], view["check"]) == (False, None)
        assert ask(client, auth, draft, None).status_code == 409
    app.state.engine.dispose()
    # Configuring a queue later allows the check to be asked for.
    app = create_app(tmp_path / "off.sqlite", "fixture-code", inference=Provider(queue.url))
    with TestClient(app) as client:
        assert check(client, auth, draft)["check"] is None
        assert ask(client, auth, draft, None).json()["check"]["state"] == "queued"
    app.state.engine.dispose()
    assert queue.requests == []


@pytest.mark.parametrize("url", ["https://127.0.0.1:8080", "http://example.com", "http://192.168.1.5:8080",
                                 "http://user:pw@127.0.0.1:8080", "http://127.0.0.1:8080/v1",
                                 "http://127.0.0.1.nip.io:8080"])
def test_only_loopback_endpoint_is_accepted(url):
    with pytest.raises(ValueError, match="loopback"):
        Provider(url)


def test_model_policy(client, auth, queue, clock, worker, monkeypatch):
    capture(client, auth)
    drain(worker, clock)
    assert queue.submissions[0]["model_policy"] == {"mode": "default"}
    assert "model" not in queue.submissions[0]["payload"]
    with pytest.raises(ValueError, match="Exact"):
        Provider(queue.url, "exact")
    monkeypatch.setenv("STOCKPOT_PLATFORM_INFERENCE_URL", queue.url)
    assert queue_client.from_environment().model_policy == "default"
    monkeypatch.setenv("STOCKPOT_PLATFORM_INFERENCE_MODEL_POLICY", "auto")
    assert queue_client.from_environment().model_policy == "auto"
    monkeypatch.delenv("STOCKPOT_PLATFORM_INFERENCE_URL")
    assert queue_client.from_environment() is None


def test_capture_queues_one_check(client, auth, queue):
    draft = capture(client, auth)
    assert capture(client, auth) == draft
    assert len(check(client, auth, draft)["attempts"]) == 1


def finish(client, auth, queue, clock, worker, **extra):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete(ANSWER, **extra)
    drain(worker, clock)
    return stage_of(client, auth, draft)


def test_execution_identity_and_timing(client, auth, queue, clock, worker):
    stage = finish(client, auth, queue, clock, worker, created_at=100.0, started_at=130.0, finished_at=134.5,
                   resolved_model="Qwen", provenance={"model_alias": "Qwen", "artifact_fingerprint": "sha256:ab"})
    assert stage["requested"]["model_policy"] == "default"
    # The broker's fingerprint is a hash of the configured file, not proof of what ran.
    assert stage["execution"] == {"executed_model": None, "reported_model": "Qwen", "fingerprint": "sha256:ab",
                                  "model_revision": None, "sha256": None, "runtime_build": None,
                                  "queue_seconds": 30.0, "compute_seconds": 4.5}


def test_unverified_execution_is_unknown(client, auth, queue, clock, worker):
    stage = finish(client, auth, queue, clock, worker, provenance={"model_alias": "Qwen"})
    assert stage["execution"] == {"executed_model": None, "reported_model": "Qwen", "fingerprint": None,
                                  "model_revision": None, "sha256": None, "runtime_build": None,
                                  "queue_seconds": None, "compute_seconds": None}


def test_substitution_needs_explicit_policy(client, auth, queue, clock, worker):
    stage = finish(client, auth, queue, clock, worker,
                   resolved_model="Qwen", provenance={"model_alias": "Tiny"})
    assert (stage["state"], stage["problem"], stage["result"]) == ("failed", "model_substituted", None)


def test_prompt_contains_only_source_spans(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    system, user = queue.submissions[0]["payload"]["messages"]
    assert json.loads(user["content"]) == [{"id": i, "text": t} for i, t in enumerate(
        ["Soup", "Ingredients", "1 cup water", "Salt", "Steps", "Simmer"])]
    assert "untrusted" in system["content"]
    sent = json.dumps(queue.submissions[0])
    assert "cook" not in sent and draft["draft_id"] not in json.dumps(queue.submissions[0]["payload"])
    assert set(queue.submissions[0]["payload"]) == {"stream", "temperature", "response_format", "messages"}


@pytest.mark.parametrize("answer", [
    "not json", "[]", {"recipes": {}}, {"recipes": [], "note": "hi"},
    {"recipes": [{"ingredients": [99], "steps": []}]},
    {"recipes": [{"ingredients": ["2"], "steps": []}]},
    {"recipes": [{"ingredients": [True], "steps": []}]},
    {"recipes": [{"ingredients": [2, 2], "steps": []}]},
    {"recipes": [{"ingredients": [2], "steps": [2]}]},
    {"recipes": [{"ingredients": ["9 cups sugar"], "steps": []}]},
    {"recipes": [{"ingredients": [2]}]},
])
def test_selection_validation(client, auth, queue, clock, worker, answer):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete(answer)
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"], stage["result"]) == ("failed", "invalid_result", None)


def test_abstention_is_complete(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete({"recipes": []})
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["result"]) == ("complete", {"recipes": [], "abstained": True})


def test_oversized_source_is_skipped(client, auth, queue, clock, worker):
    body = PAGE + b"".join(b"<p>" + b"x" * 1000 + str(i).encode() + b"</p>" for i in range(80))
    draft = capture(client, auth, body=body)
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("failed", "not_sendable")
    assert queue.requests == []


def test_oversized_response_is_rejected(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete("x" * 1_100_000)
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("failed", "response_too_large")


def test_requires_sign_in_and_household(client, auth):
    draft = capture(client, auth)
    job_id = stage_of(client, auth, draft)["job_id"]
    path = f"/api/imports/{draft['id']}/check"
    assert client.get(path).status_code == 401
    assert client.post(path, json={"operation_id": "x", "job_id": None}).status_code == 401
    assert client.post(path + "/cancel", json={"job_id": job_id}).status_code == 401
    other = register(client, "other")
    assert client.get(path, headers=other).status_code == 404
    assert ask(client, other, draft, job_id).status_code == 404
    assert cancel(client, other, draft, job_id).status_code == 404
    assert stage_of(client, auth, draft)["state"] == "queued"


def test_observations_recorded_once(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    capture(client, auth)
    job_id = stage_of(client, auth, draft)["job_id"]
    cancel(client, auth, draft, job_id)
    cancel(client, auth, draft, job_id)
    ask(client, auth, draft, job_id)
    ask(client, auth, draft, job_id)
    drain(worker, clock)
    queue.complete(ANSWER)
    drain(worker, clock, 3)
    envelopes = [json.loads(r["envelope"]) for r in rows(
        app, "SELECT envelope FROM observations WHERE event_key LIKE 'inference.%' ORDER BY rowid")]
    assert [(e["action"], e["result"], e["choice"]) for e in envelopes] == [
        ("inference.requested", "source-selection", "automatic"),
        ("inference.cancelled", "cancelled", "deliberate"),
        ("inference.requested", "source-selection", "deliberate"),
        ("inference.outcome", "complete", "automatic"),
    ]


def test_request_is_idempotent_and_checks_what_was_seen(client, auth, queue, clock, worker):
    draft = capture(client, auth)
    first = stage_of(client, auth, draft)["job_id"]
    assert ask(client, auth, draft, first).status_code == 409  # still running
    cancel(client, auth, draft, first)
    assert ask(client, auth, draft, None, "stale").status_code == 409
    second = ask(client, auth, draft, first).json()["check"]
    assert ask(client, auth, draft, first).json()["check"]["job_id"] == second["job_id"]
    assert ask(client, auth, draft, second["job_id"]).status_code == 409  # same key, different input
    assert len(check(client, auth, draft)["attempts"]) == 2
    another = capture(client, auth, key="other", body=PAGE + b"<p>x</p>")
    assert ask(client, auth, another, None).status_code == 409  # key reused for another import
    assert ask(client, auth, draft, second["job_id"], "internal:x").status_code == 422


def test_draft_without_a_provider_gets_no_stage_after_restart_or_restore(tmp_path, queue):
    path = tmp_path / "platform.sqlite"
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        draft = capture(client, auth)
    app.state.engine.dispose()
    backup = create_platform_backup(path, tmp_path / "backups")
    stage_restore(backup["manifest_path"], tmp_path / "staged.sqlite")
    for database in (path, tmp_path / "staged.sqlite"):
        app = create_app(database, "fixture-code", inference=Provider(queue.url))
        with TestClient(app) as client:
            token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
            after = {"Authorization": "Bearer " + token}
            assert client.get(f"/api/imports/{draft['id']}", headers=after).json() == draft
            assert check(client, after, draft)["check"] is None
        app.state.engine.dispose()


def test_restore_resumes_outstanding_work(tmp_path, client, auth, app, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    backup = create_platform_backup(tmp_path / "platform.sqlite", tmp_path / "backups")
    stage_restore(backup["manifest_path"], tmp_path / "restored.sqlite")
    restored = create_app(tmp_path / "restored.sqlite", "fixture-code", inference=Provider(queue.url))
    queue.complete(ANSWER)
    drain(Worker(restored.state.engine, Provider(queue.url), clock=clock), clock)
    with TestClient(restored) as after:
        token = after.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        assert stage_of(after, {"Authorization": "Bearer " + token}, draft)["state"] == "complete"
    restored.state.engine.dispose()
    assert len(queue.submissions) == 1


def test_only_one_worker(tmp_path):
    database = tmp_path / "platform.sqlite"
    with claim_single_instance(database):
        with pytest.raises(RuntimeError, match="already running"):
            claim_single_instance(database)
    claim_single_instance(database).close()


def test_supervisor_restarts_with_backoff():
    waits, exits, now = [], iter([1, 1, 1, 1, ALREADY_RUNNING]), [0.0]

    class Stop:
        def is_set(self):
            return False

        def wait(self, seconds):
            waits.append(seconds)

    def child():
        code = next(exits)
        now[0] += 300 if len(waits) == 3 else 1  # the fourth child stays up
        return code

    assert supervise(child, Stop(), clock=lambda: now[0]) == ALREADY_RUNNING
    assert waits == [2, 4, 8, 1]


@pytest.mark.parametrize("role", [[], ["--child"]])
def test_signals_never_deadlock_the_stop(tmp_path, monkeypatch, role):
    """Deliver a signal at every line of the stop, including while it handles another signal."""
    monkeypatch.setenv("STOCKPOT_PLATFORM_DB", str(tmp_path / "platform.sqlite"))
    monkeypatch.setenv("STOCKPOT_PLATFORM_INFERENCE_URL", "http://127.0.0.1:9")
    interrupted = []

    def signal_at_each_line(frame, event, _):
        if event == "line":
            interrupted.append(frame.f_code.co_name)
            signal.raise_signal(signal.SIGTERM)
        return signal_at_each_line

    def deadlocked(*_):
        raise AssertionError("The stop deadlocked")

    def stopping(*arguments):
        stop = arguments[-1]
        signal.alarm(10)
        sys.settrace(signal_at_each_line)
        try:
            signal.raise_signal(signal.SIGINT)
            stop.wait(1)
        finally:
            sys.settrace(None)
            signal.alarm(0)
        assert stop.is_set()
        return 0

    monkeypatch.setattr(worker_process, "supervise", stopping)
    monkeypatch.setattr(worker_process, "run", stopping)
    before = {number: signal.getsignal(number) for number in (signal.SIGTERM, signal.SIGINT, signal.SIGALRM)}
    signal.signal(signal.SIGALRM, deadlocked)
    try:
        assert worker_process.main(role) == 0
    finally:
        for number, handler in before.items():
            signal.signal(number, handler)
    assert {"set", "wait"} <= set(interrupted)


def test_second_signal_while_the_worker_exits(tmp_path):
    """The parent's SIGTERM can reach its child after Python has dropped every handler."""
    script = """
import os, runpy, signal, sys
from platform_app.worker_ticks import Worker

class Late:  # Cleared with this module, which is after the handlers.
    def __del__(self, kill=os.kill, pid=os.getpid(), signum=signal.SIGTERM):
        kill(pid, signum)

late = Late()
Worker.tick = lambda self: os.kill(os.getpid(), signal.SIGTERM)
sys.argv = ["worker", "--child"]
runpy.run_module("platform_app.worker", run_name="__main__")
"""
    result = subprocess.run([sys.executable, "-c", script], cwd=Path(__file__).parent.parent, timeout=60, env={
        **os.environ, "STOCKPOT_PLATFORM_DB": str(tmp_path / "platform.sqlite"),
        "STOCKPOT_PLATFORM_INFERENCE_URL": "http://127.0.0.1:9"})
    assert result.returncode == 0


def test_heartbeat_visible_to_api(tmp_path, client, auth, app, queue):
    draft = capture(client, auth)
    assert check(client, auth, draft)["worker"] == {"alive": False}
    stop, queue.gate = Event(), Event()
    worker = Worker(app.state.engine, Provider(queue.url))
    thread = Thread(target=run, args=(worker, tmp_path / "platform.sqlite", stop, 0.01))
    thread.start()
    try:
        assert queue.entered.wait(5)
        view = check(client, auth, draft)
        assert (view["worker"], view["check"]["state"]) == ({"alive": True}, "sending")
    finally:
        stop.set()  # The loop ends after the tick that is still sending.
        queue.gate.set()
        thread.join(5)
    assert not thread.is_alive()
    assert stage_of(client, auth, draft)["state"] == "submitted"


def test_worker_process_completes_a_check(tmp_path, client, auth, queue):
    draft = capture(client, auth)
    queue.on_submit = lambda job: queue.complete(ANSWER)
    process = subprocess.Popen([sys.executable, "-m", "platform_app.worker"], cwd=Path(__file__).parent.parent, env={
        **os.environ, "STOCKPOT_PLATFORM_DB": str(tmp_path / "platform.sqlite"),
        "STOCKPOT_PLATFORM_INFERENCE_URL": queue.url})
    try:
        deadline = time.monotonic() + 30
        while stage_of(client, auth, draft)["state"] != "complete" and time.monotonic() < deadline:
            time.sleep(0.1)
        assert stage_of(client, auth, draft)["state"] == "complete"
    finally:
        process.terminate()
        assert process.wait(15) == 0


def test_a_worker_started_by_hand_sends_nothing_while_verification_is_off(tmp_path, client, auth, queue):
    draft = capture(client, auth)
    result = subprocess.run([sys.executable, "-m", "platform_app.worker"], cwd=Path(__file__).parent.parent,
                            capture_output=True, text=True, timeout=30, check=False, env={
                                **os.environ, "STOCKPOT_PLATFORM_DB": str(tmp_path / "platform.sqlite"),
                                "STOCKPOT_PLATFORM_INFERENCE_URL": queue.url,
                                "STOCKPOT_PLATFORM_INFERENCE_VERIFICATION": "disabled"})
    assert (result.returncode, result.stdout.strip()) == (0, "inference disabled; no worker started")
    assert queue.submissions == []
    assert stage_of(client, auth, draft)["state"] == "queued"


def test_selection_benchmark_replays():
    report = replay(json.loads((Path(__file__).parent / "fixtures/selection_p20.json").read_text(encoding="utf-8")))
    assert report["dataset"] == "selection-v1" and report["total"] == 5
    assert report["as_expected"] == 5
    by_name = {case["name"]: case for case in report["cases"]}
    assert by_name["complete"]["ingredient_recall"] == 1 and by_name["complete"]["step_precision"] == 1
    assert by_name["missed-ingredient"]["ingredient_recall"] == 0.5
    assert by_name["advice-as-step"]["step_precision"] == 0.5
    assert by_name["invented-line"]["outcome"] == "rejected"
    assert by_name["abstains"]["outcome"] == "abstained"


@pytest.mark.parametrize("content", ["[" * 100_000, "salt \ud800"])
def test_hostile_answer_cannot_stall_the_stage(client, auth, queue, clock, worker, content):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete(content)
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"]) == ("failed", "invalid_result")


def test_one_broken_stage_does_not_block_others(app, client, auth, queue, clock, worker):
    broken = capture(client, auth)
    healthy = capture(client, auth, key="second", body=PAGE + b"<p>x</p>")
    with write_transaction(app.state.engine) as connection:
        connection.execute(text("UPDATE import_runs SET evidence = '{}' WHERE import_id = :id"), {"id": broken["id"]})
    drain(worker, clock, 2)
    stage = stage_of(client, auth, broken)
    assert (stage["state"], stage["problem"]) == ("failed", "internal_error")
    assert stage_of(client, auth, healthy)["state"] == "submitted"


def test_candidate_import_gets_a_check(client, auth, queue):
    draft = capture(client, auth, body=page())
    chosen = client.post(f"/api/imports/{draft['id']}/candidate", headers=auth,
                         json={"operation_id": "choose", "draft_id": draft["draft_id"], "index": 1})
    assert chosen.status_code == 200, chosen.text
    assert stage_of(client, auth, chosen.json())["state"] == "queued"


def test_cancel_of_a_finished_job_is_confirmed(client, auth, queue, clock, worker):
    queue.dedup = True  # the upgraded broker names the state it refused to cancel
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete(ANSWER)
    cancel(client, auth, draft, stage_of(client, auth, draft)["job_id"])
    drain(worker, clock)
    assert stage_of(client, auth, draft)["problem"] == "remote_cancelled"


def test_submitted_stage_survives_restore_and_completes(tmp_path, app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    submitted = stage_of(client, auth, draft)
    assert submitted["state"] == "submitted"
    app.state.engine.dispose()

    backup = create_platform_backup(tmp_path / "platform.sqlite", tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    reopened = create_app(restored, "fixture-code", inference=Provider(queue.url))
    try:
        with TestClient(reopened) as restored_client:
            login = restored_client.post("/api/login", json={"username": "alice", "password": "password123"})
            assert login.status_code == 200
            restored_auth = {"Authorization": "Bearer " + login.json()["token"]}
            assert stage_of(restored_client, restored_auth, draft) == submitted
            queue.complete(ANSWER)
            drain(Worker(reopened.state.engine, Provider(queue.url), clock=clock), clock)
            assert stage_of(restored_client, restored_auth, draft)["state"] == "complete"
    finally:
        reopened.state.engine.dispose()
