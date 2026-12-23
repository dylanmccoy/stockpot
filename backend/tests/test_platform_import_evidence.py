"""What an import check keeps for scoring: its prompt hash and what the model said, cut or not."""
import hashlib
import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError

from platform_app import queue_client
from platform_app.database import write_transaction
from platform_app.main import create_app
from platform_app.persistence import execute
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures, test_platform_p07 as p07, test_platform_p07b as p07b
from tests.platform_fixtures import clock, queue
from tests.test_platform_p20 import (ANSWER, app, ask, auth, cancel, capture, client, drain, finish, rows, stage_of,
                                     worker)

SUBSTITUTED = {"resolved_model": "Qwen", "provenance": {"model_alias": "Tiny"}}
# Its ingredients are right and its step names no line, so a retry of it asks for the steps alone.
PARTLY_VALID = {"recipes": [{"title": 0, "ingredients": [2, 3], "steps": [99]}]}
KEPT = "SELECT raw_output, raw_output_cut, prompt_sha256 FROM import_stages ORDER BY rowid"
NOTHING = {"raw_output": None, "raw_output_cut": 0, "prompt_sha256": None}


def sent_hash(queue, number=-1):
    """Worked out from what reached the queue."""
    messages = queue.submissions[number]["payload"]["messages"]
    return hashlib.sha256(json.dumps(messages, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def unreachable(app, clock):
    return Worker(app.state.engine, Provider("http://127.0.0.1:1", timeout=0.2), clock=clock)


def during(monkeypatch, call, action):
    """Run `action` once the queue has answered the next `call`, before the worker can save the answer."""
    real = getattr(queue_client, call)

    def slow(*args):
        monkeypatch.setattr(queue_client, call, real)
        try:
            return real(*args)
        finally:
            action()

    monkeypatch.setattr(queue_client, call, slow)


def delete(client, auth, draft):
    response = client.request("DELETE", f"/api/imports/{draft['id']}", headers=auth, json={"operation_id": "delete"})
    assert response.status_code == 200, response.text


# --- The answer ---------------------------------------------------------------

@pytest.mark.parametrize("length, cut", [(20_000, 0), (20_001, 1)])
def test_a_long_answer_is_cut_and_marked(app, client, auth, queue, clock, worker, length, cut):
    capture(client, auth)
    drain(worker, clock)
    queue.complete("é" * length)
    drain(worker, clock)
    assert rows(app, KEPT) == [{"raw_output": "é" * 20_000, "raw_output_cut": cut, "prompt_sha256": sent_hash(queue)}]


def test_a_lone_surrogate_reads_as_a_question_mark(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete("soup \ud800!")
    drain(worker, clock)
    assert stage_of(client, auth, draft)["problem"] == "invalid_result"
    assert rows(app, KEPT)[0]["raw_output"] == "soup ?!"


@pytest.mark.parametrize("answer", [ANSWER, "not json", "é" * 20_001])
def test_a_substituted_model_keeps_its_answer_and_fails(app, client, auth, queue, clock, worker, answer):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete(answer, **SUBSTITUTED)
    drain(worker, clock)
    stage = stage_of(client, auth, draft)
    assert (stage["state"], stage["problem"], stage["result"], stage["decisions"], stage["comparison"]) == (
        "failed", "model_substituted", None, None, None)
    said = answer if isinstance(answer, str) else json.dumps(answer)
    assert rows(app, KEPT) == [{"raw_output": said[:20_000], "raw_output_cut": int(len(said) > 20_000),
                                "prompt_sha256": sent_hash(queue)}]


def test_a_substituted_model_without_an_answer_keeps_none(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.job().update(status="completed", result={"choices": []}, **SUBSTITUTED)
    drain(worker, clock)
    assert stage_of(client, auth, draft)["problem"] == "model_substituted"
    assert rows(app, KEPT) == [{**NOTHING, "prompt_sha256": sent_hash(queue)}]


def test_a_retry_uses_nothing_from_a_substituted_answer(app, client, auth, queue, clock, worker):
    draft = capture(client, auth)
    scopes = "SELECT scope FROM import_stages ORDER BY rowid"

    def answered(**extra):
        drain(worker, clock)
        queue.complete(PARTLY_VALID, **extra)
        drain(worker, clock)
        stage = stage_of(client, auth, draft)
        assert ask(client, auth, draft, stage["job_id"], key=stage["job_id"]).status_code == 200
        return stage["problem"]

    assert answered(**SUBSTITUTED) == "model_substituted"
    assert answered() == "invalid_result"
    assert answered(**SUBSTITUTED) == "model_substituted"
    drain(worker, clock)
    first, second, narrowed, last = (json.loads(row["scope"]) for row in rows(app, scopes))
    # The same words narrow a retry only when the selected model said them.
    assert first == second and first["card"] is None
    assert narrowed["fields"] == ["steps"] and narrowed == last
    hashes = [row["prompt_sha256"] for row in rows(app, KEPT)]
    assert hashes == [sent_hash(queue, number) for number in range(4)]
    assert hashes[0] == hashes[1] != hashes[2] == hashes[3]


# --- The prompt hash ----------------------------------------------------------

def test_the_hash_names_the_messages_that_were_sent(app, client, auth, queue, clock, worker):
    capture(client, auth)
    assert rows(app, KEPT) == [NOTHING]
    drain(unreachable(app, clock), clock, 2)
    assert rows(app, KEPT) == [NOTHING]  # Nothing left.
    seen = []
    queue.on_submit = lambda job: seen.append(rows(app, KEPT)[0]["prompt_sha256"])
    queue.lose_acknowledgement = True
    drain(worker, clock)
    assert seen == [sent_hash(queue)] == [rows(app, KEPT)[0]["prompt_sha256"]]  # It may have arrived.


@pytest.mark.parametrize("arrives", [True, False])
def test_a_check_cancelled_while_it_is_sent(app, client, auth, queue, clock, worker, monkeypatch, arrives):
    draft = capture(client, auth)
    job = stage_of(client, auth, draft)["job_id"]
    during(monkeypatch, "submit", lambda: cancel(client, auth, draft, job))
    drain(worker if arrives else unreachable(app, clock), clock)
    assert stage_of(client, auth, draft)["state"] == "cancelled"
    assert rows(app, KEPT) == [{**NOTHING, "prompt_sha256": sent_hash(queue) if arrives else None}]


# --- Late answers and removal -------------------------------------------------

@pytest.mark.parametrize("removed", [True, False])
@pytest.mark.parametrize("when", ["before the poll", "while polling", "while sending"])
def test_a_late_answer_is_not_kept(app, client, auth, queue, clock, worker, monkeypatch, when, removed):
    draft = capture(client, auth)
    job = stage_of(client, auth, draft)["job_id"]

    def stop():
        if removed:
            delete(client, auth, draft)
            assert rows(app, KEPT) == [NOTHING]
        else:
            assert cancel(client, auth, draft, job).status_code == 200

    if when == "while sending":
        during(monkeypatch, "submit", stop)
        drain(worker, clock)
        queue.complete(ANSWER)
    else:
        drain(worker, clock)
        queue.complete(ANSWER)
        if when == "while polling":
            during(monkeypatch, "poll", stop)
        else:
            stop()
    drain(worker, clock, 3)
    assert rows(app, "SELECT state FROM import_stages") == [{"state": "cancelled"}]
    assert rows(app, KEPT) == [{**NOTHING, "prompt_sha256": None if removed else sent_hash(queue)}]


@pytest.mark.parametrize("newer", ["refresh", "regeneration"])
def test_a_superseded_proposal_keeps_no_late_answer(app, client, auth, queue, clock, worker, monkeypatch, newer):
    remote = p07.Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    if newer == "refresh":
        recipe = p07.approved_recipe(client, auth, remote)
    else:
        glaze = p07b.approve(client, auth, p07b.card(client, auth))
        p07b.newer_extractor(monkeypatch)
    drain(worker, clock, 2)  # The checks of what was imported first.

    def propose(key):
        if newer == "refresh":
            remote.body = p07.page(minutes=key)
            return {"id": p07.refresh(client, auth, recipe, key=key).json()["import"]["id"]}
        return {"id": p07b.regenerate(client, auth, glaze, key=key)["proposal_import_id"]}

    first = propose("40 minutes")
    if newer == "regeneration":
        assert ask(client, auth, first, None).status_code == 200  # It gets no check of its own.
    while stage_of(client, auth, first)["state"] != "submitted":
        drain(worker, clock)
    queue.complete(ANSWER)
    during(monkeypatch, "poll", lambda: propose("45 minutes"))
    while rows(app, "SELECT state FROM imports WHERE id = :id", id=first["id"])[0]["state"] != "rejected":
        drain(worker, clock)
    drain(worker, clock, 4)
    assert rows(app, "SELECT state, raw_output, raw_output_cut FROM import_stages WHERE import_id = :id",
                id=first["id"]) == [{"state": "cancelled", "raw_output": None, "raw_output_cut": 0}]


def test_an_import_deleted_while_a_send_fails_gets_no_hash_back(app, client, auth, clock, monkeypatch):
    draft = capture(client, auth)
    during(monkeypatch, "submit", lambda: delete(client, auth, draft))
    drain(unreachable(app, clock), clock, 2)
    assert rows(app, KEPT) == [NOTHING]


@pytest.mark.parametrize("extra", [{}, SUBSTITUTED])
def test_deleting_an_import_erases_what_was_kept(app, client, auth, queue, clock, worker, extra):
    draft = capture(client, auth)
    drain(worker, clock)
    queue.complete("é" * 20_001, **extra)
    drain(worker, clock)
    assert rows(app, KEPT)[0]["raw_output_cut"] == 1
    delete(client, auth, draft)
    assert rows(app, KEPT) == [NOTHING]


# --- Storage ------------------------------------------------------------------

@pytest.mark.parametrize("change", ["prompt_sha256 = 'abc'", "raw_output_cut = 2", "raw_output_cut = NULL",
                                    "raw_output_cut = 1"])
def test_the_schema_refuses_a_malformed_record(app, client, auth, change):
    capture(client, auth)
    with pytest.raises(IntegrityError), write_transaction(app.state.engine) as connection:
        execute(connection, f"UPDATE import_stages SET {change}")


def test_restart_and_restore_keep_them(tmp_path, app, client, auth, queue, clock, worker):
    capture(client, auth)
    drain(worker, clock)
    queue.complete("é" * 20_001)
    drain(worker, clock)
    kept = rows(app, KEPT)
    path = tmp_path / "platform.sqlite"
    fixtures.restore_backup(path, tmp_path / "restored.sqlite")
    for file in (path, tmp_path / "restored.sqlite"):
        again = create_app(file, "fixture-code")
        with TestClient(again):
            assert rows(again, KEPT) == kept and kept[0]["raw_output_cut"] == 1
        again.state.engine.dispose()
