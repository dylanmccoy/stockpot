"""P22A1a owned jobs: durable owner-scoped state machine, exercised without a running worker.

Each test calls the public `platform_app.owned_jobs` functions on connections from
`write_transaction`/`read_transaction`, the same seam the worker will use.
"""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import text

from platform_app import owned_jobs as jobs
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.database import open_database, read_transaction, write_transaction
from platform_app.main import create_app
from tests.test_platform_p01 import register
from tests.test_platform_p20 import PAGE, capture

NOW = 1_000_000.0
LEASE = jobs.LEASE_SECONDS
OWNER_KIND = "synthetic-owner"


@pytest.fixture
def engine(tmp_path):
    engine = open_database(tmp_path / "platform.sqlite")
    with write_transaction(engine) as conn:
        conn.execute(text("INSERT INTO households (id) VALUES ('h1'), ('h2')"))
    yield engine
    engine.dispose()


def enqueue(conn, *, household="h1", owner="recipe-1", version=1, digest="d1", task="draft.check",
            frozen='{"spans":[1]}', attempt=1, now=NOW):
    return jobs.enqueue(conn, household_id=household, owner_kind=OWNER_KIND, owner_id=owner,
                        input_version=version, input_digest=digest, task=task, frozen_input=frozen,
                        attempt=attempt, now=now)


def run(engine, fn, **kwargs):
    with write_transaction(engine) as conn:
        return fn(conn, **kwargs)


def row(engine, job_id):
    with read_transaction(engine) as conn:
        return conn.execute(text("SELECT * FROM owned_jobs WHERE id = :id"), {"id": job_id}).mappings().one()


def claim(engine, now=NOW):
    return run(engine, jobs.claim, now=now)


def submitted_job(engine, *, owner="recipe-1", remote="remote-1", now=NOW):
    """A job acknowledged by the queue, with no live claim."""
    job = run(engine, enqueue, owner=owner, now=now)
    token = claim(engine, now)["claim_token"]
    run(engine, jobs.acknowledge, token=token, remote_id=remote, now=now)
    return job["id"]


def exhaust(engine, owner, task="draft.check"):
    """Spend the owner-task call budget with one job, one dispatch per call."""
    job = run(engine, enqueue, owner=owner, task=task)
    now = NOW
    for _ in range(jobs.CALL_LIMIT):
        token = run(engine, jobs.claim, now=now)["claim_token"]
        run(engine, jobs.uncertain, token=token, now=now)
        run(engine, jobs.retry_uncertain, household_id="h1", job_id=job["id"], now=now)
        now += 1
    assert run(engine, jobs.claim, now=now) is None  # the next dispatch is refused
    return job["id"]


# --- Schema ------------------------------------------------------------------

def test_fresh_install_and_upgrade_reach_v15(engine):
    with read_transaction(engine) as conn:
        assert conn.execute(text("SELECT version FROM platform_version")).scalar_one() == 15
        names = {r[0] for r in conn.execute(text("SELECT name FROM sqlite_master WHERE type = 'table'"))}
    assert {"owned_jobs", "owned_job_grants"} <= names


# --- Enqueue -----------------------------------------------------------------

def test_enqueue_once_per_key(engine):
    first = run(engine, enqueue)
    again = run(engine, enqueue)
    assert again["id"] == first["id"]
    assert first["frozen_input"] == '{"spans":[1]}'
    with read_transaction(engine) as conn:
        assert conn.execute(text("SELECT count(*) FROM owned_jobs")).scalar_one() == 1
    with pytest.raises(jobs.Conflict):
        run(engine, enqueue, frozen='{"spans":[2]}')


def test_new_version_supersedes_older_rows(engine):
    old = run(engine, enqueue, version=1)
    new = run(engine, enqueue, version=2, digest="d2")
    assert row(engine, old["id"])["state"] == "superseded"
    assert row(engine, old["id"])["cancel_requested"] == 1
    assert row(engine, new["id"])["state"] == "queued"
    with pytest.raises(jobs.Conflict):  # a new key cannot publish against an older version
        run(engine, enqueue, version=1, digest="d3")
    assert run(engine, enqueue, version=1)["id"] == old["id"]  # the original key still returns its row


# --- Claims ------------------------------------------------------------------

def test_claim_is_committed_before_dispatch(engine):
    job = run(engine, enqueue)
    claimed = claim(engine)
    assert (claimed["id"], claimed["kind"]) == (job["id"], "submit")
    stored = row(engine, job["id"])
    assert (stored["state"], stored["claim_token"], stored["claim_expires"], stored["calls"]) == (
        "sending", claimed["claim_token"], NOW + LEASE, 1)
    assert claim(engine) is None


def test_racing_claimants_one_winner(engine):
    run(engine, enqueue)
    barrier = Barrier(2)

    def race(_):
        barrier.wait()
        return claim(engine)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(race, range(2)))
    assert len([r for r in results if r]) == 1


def test_lost_acknowledgement_is_uncertain_until_retried(engine):
    job = run(engine, enqueue)
    first = claim(engine)
    later = NOW + LEASE + 1
    assert claim(engine, now=later) is None
    stored = row(engine, job["id"])
    assert (stored["state"], stored["problem"], stored["calls"]) == ("uncertain", "lost_acknowledgement", 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.acknowledge, token=first["claim_token"], remote_id="late", now=later)
    assert claim(engine, now=later) is None  # never resubmitted automatically

    run(engine, jobs.retry_uncertain, household_id="h1", job_id=job["id"], now=later)
    retried = claim(engine, now=later)
    assert (retried["id"], retried["attempt"], retried["kind"]) == (job["id"], 1, "submit")
    assert row(engine, job["id"])["calls"] == 2


def test_acknowledged_attempt_recovered_by_remote_id(engine):
    job = run(engine, enqueue)
    token = claim(engine)["claim_token"]
    run(engine, jobs.acknowledge, token=token, remote_id="remote-7", now=NOW)
    stored = row(engine, job["id"])
    assert (stored["state"], stored["remote_id"], stored["claim_token"], stored["calls"]) == (
        "submitted", "remote-7", None, 1)

    poll = claim(engine, now=NOW + 1)
    assert (poll["kind"], poll["remote_id"]) == ("poll", "remote-7")
    run(engine, jobs.release, token=poll["claim_token"], now=NOW + 1, next_due=NOW + 30)
    stored = row(engine, job["id"])
    assert (stored["state"], stored["claim_token"], stored["calls"]) == ("submitted", None, 1)
    assert claim(engine, now=NOW + 29) is None  # released poll waits for its next due time
    poll_again = claim(engine, now=NOW + 30)
    assert (poll_again["kind"], poll_again["remote_id"]) == ("poll", "remote-7")

    recovered = claim(engine, now=NOW + 30 + LEASE + 1)
    assert (recovered["kind"], recovered["remote_id"]) == ("poll", "remote-7")
    assert recovered["claim_token"] not in (poll["claim_token"], poll_again["claim_token"])
    assert row(engine, job["id"])["calls"] == 1  # polling never resubmits


def test_renew_requires_live_token(engine):
    job = run(engine, enqueue)
    token = claim(engine)["claim_token"]
    run(engine, jobs.renew, token=token, now=NOW + 60)
    assert row(engine, job["id"])["claim_expires"] == NOW + 60 + LEASE
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.renew, token=token, now=NOW + 60 + LEASE + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.renew, token="not-a-token", now=NOW)


# --- Completion and stale tokens ---------------------------------------------

def test_stale_tokens_cannot_publish(engine):
    job = submitted_job(engine, owner="a")
    poll = claim(engine, now=NOW + 1)
    run(engine, jobs.complete, token=poll["claim_token"], owner_version=1, result={"ok": 1}, now=NOW + 1)
    stored = row(engine, job)
    assert (stored["state"], stored["result"]) == ("complete", '{"ok":1}')
    with pytest.raises(jobs.StaleClaim):  # second publish with the same token
        run(engine, jobs.complete, token=poll["claim_token"], owner_version=1, result={}, now=NOW + 1)

    wrong_version = submitted_job(engine, owner="b")
    poll_b = claim(engine, now=NOW + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.complete, token=poll_b["claim_token"], owner_version=0, result={}, now=NOW + 1)
    assert row(engine, wrong_version)["state"] == "submitted"

    cancelled = submitted_job(engine, owner="c")
    poll_c = claim(engine, now=NOW + 1)
    run(engine, jobs.cancel, household_id="h1", job_id=cancelled, now=NOW + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.complete, token=poll_c["claim_token"], owner_version=1, result={}, now=NOW + 1)

    expired = submitted_job(engine, owner="d")
    poll_d = claim(engine, now=NOW + 2)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.complete, token=poll_d["claim_token"], owner_version=1, result={},
            now=NOW + 2 + LEASE + 1)
    assert row(engine, expired)["state"] == "submitted"


# --- Cancel and edit ---------------------------------------------------------

def test_cancel_is_household_scoped(engine):
    queued = run(engine, enqueue)["id"]
    with pytest.raises(jobs.NotFound):
        run(engine, jobs.cancel, household_id="h2", job_id=queued, now=NOW)
    assert run(engine, jobs.cancel, household_id="h1", job_id=queued, now=NOW)["state"] == "cancelled"

    in_flight = submitted_job(engine, owner="flight")
    result = run(engine, jobs.cancel, household_id="h1", job_id=in_flight, now=NOW)
    assert (result["state"], result["cancel_requested"]) == ("submitted", 1)


def test_edited_owner_and_households_are_isolated(engine):
    sending = run(engine, enqueue, owner="edit", version=1)["id"]
    token = claim(engine)["claim_token"]
    run(engine, enqueue, household="h2", owner="recipe-1", version=1)
    run(engine, enqueue, owner="edit", version=2, digest="d2")
    # The send was already in flight: the edit must not lose its remote ID.
    assert row(engine, sending)["cancel_requested"] == 1
    run(engine, jobs.acknowledge, token=token, remote_id="late", now=NOW)
    stored = row(engine, sending)
    assert (stored["state"], stored["remote_id"], stored["cancel_requested"]) == ("submitted", "late", 1)

    other = row_for_household(engine, "h2", "recipe-1")
    assert other["state"] == "queued"
    with read_transaction(engine) as conn:
        assert jobs.get(conn, household_id="h1", job_id=other["id"]) is None
        assert jobs.get(conn, household_id="h2", job_id=other["id"])["id"] == other["id"]


def test_superseded_remote_work_stays_cancellable(engine):
    job = submitted_job(engine, owner="remote-edit", remote="remote-5")
    run(engine, enqueue, owner="remote-edit", version=2, digest="d2")
    assert row(engine, job)["cancel_requested"] == 1
    poll = claim(engine, now=NOW + 1)
    assert (poll["id"], poll["kind"], poll["remote_id"]) == (job, "poll", "remote-5")
    with pytest.raises(jobs.StaleClaim):  # a poll cannot publish a result for the old version
        run(engine, jobs.complete, token=poll["claim_token"], owner_version=1, result={}, now=NOW + 1)


def test_uncertain_only_from_sending(engine):
    job = submitted_job(engine, owner="poll-error", remote="remote-6")
    poll = claim(engine, now=NOW + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.uncertain, token=poll["claim_token"], now=NOW + 1)
    stored = row(engine, job)
    assert (stored["state"], stored["remote_id"]) == ("submitted", "remote-6")


def row_for_household(engine, household, owner):
    with read_transaction(engine) as conn:
        return conn.execute(text("SELECT * FROM owned_jobs WHERE household_id = :h AND owner_id = :o"),
                            {"h": household, "o": owner}).mappings().one()


# --- Counters and budgets ----------------------------------------------------

def test_counters_persist_and_active_time_is_measured(engine):
    job = run(engine, enqueue)["id"]
    token = claim(engine)["claim_token"]
    run(engine, jobs.record_active, token=token, now=NOW, seconds=12.5)
    stored = row(engine, job)
    assert (stored["calls"], stored["active_seconds"]) == (1, 12.5)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.record_active, token=token, now=NOW + LEASE + 1, seconds=999.0)
    assert row(engine, job)["active_seconds"] == 12.5  # expired wall-clock time is never charged


def test_continuation_is_scoped_to_owner_and_task(engine):
    job_a = exhaust(engine, "A")
    job_b = exhaust(engine, "B")
    assert row(engine, job_a)["state"] == "needs_attention"
    assert row(engine, job_a)["problem"] == "budget_exhausted"
    run(engine, enqueue, owner="A", task="other.task")

    with read_transaction(engine) as conn:
        assert jobs.budget(conn, household_id="h1", owner_kind=OWNER_KIND, owner_id="A",
                           task="draft.check")["exhausted"] is True
    run(engine, jobs.continue_budget, household_id="h1", owner_kind=OWNER_KIND, owner_id="A",
        task="other.task", now=NOW)
    assert row(engine, job_a)["state"] == "needs_attention"  # a different task cannot authorize this one

    run(engine, jobs.continue_budget, household_id="h1", owner_kind=OWNER_KIND, owner_id="A",
        task="draft.check", now=NOW)
    assert row(engine, job_a)["state"] == "queued"
    assert row(engine, job_b)["state"] == "needs_attention"  # another owner's budget untouched

    claimed = set()
    for _ in range(4):
        result = claim(engine, now=NOW + 1000)
        if result:
            claimed.add(result["id"])
    assert job_a in claimed
    assert job_b not in claimed

    with read_transaction(engine) as conn:
        grants_a = jobs.budget(conn, household_id="h1", owner_kind=OWNER_KIND, owner_id="A",
                               task="draft.check")
        grants_b = jobs.budget(conn, household_id="h1", owner_kind=OWNER_KIND, owner_id="B",
                               task="draft.check")
    assert (grants_a["grants"], grants_a["exhausted"]) == (1, False)
    assert (grants_b["grants"], grants_b["exhausted"]) == (0, True)


def test_retry_limit_refuses_fourth_retry(engine):
    for attempt in (1, 2, 3, 4):
        run(engine, enqueue, attempt=attempt)
    with pytest.raises(jobs.RetryLimitReached):
        run(engine, enqueue, attempt=5)
    # Continuation extends calls and active time only; the retry limit stays at three.
    run(engine, jobs.continue_budget, household_id="h1", owner_kind=OWNER_KIND, owner_id="recipe-1",
        task="draft.check", now=NOW)
    with pytest.raises(jobs.RetryLimitReached):
        run(engine, enqueue, attempt=5)


# --- Migration and restore ---------------------------------------------------

def test_populated_v14_upgrade_preserves_rows(tmp_path):
    db_path = tmp_path / "live" / "platform.sqlite"
    app = create_app(db_path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        capture(client, auth, key="cap-1", body=PAGE)
    app.state.engine.dispose()

    with sqlite3.connect(db_path) as raw:
        before = raw.execute("SELECT id, state FROM import_stages ORDER BY id").fetchall()
        imports = raw.execute("SELECT count(*) FROM imports").fetchone()[0]
        users = raw.execute("SELECT count(*) FROM users").fetchone()[0]
        raw.execute("DROP TABLE owned_job_grants")
        raw.execute("DROP TABLE owned_jobs")
        raw.execute("UPDATE platform_version SET version = 14")
    assert (imports, users) == (1, 1)

    engine = open_database(db_path)
    try:
        with read_transaction(engine) as conn:
            assert conn.execute(text("SELECT version FROM platform_version")).scalar_one() == 15
            assert conn.execute(text("SELECT count(*) FROM owned_jobs")).scalar_one() == 0
            assert [tuple(r) for r in conn.execute(text(
                "SELECT id, state FROM import_stages ORDER BY id"))] == before
            assert conn.execute(text("SELECT count(*) FROM imports")).scalar_one() == imports
            assert conn.execute(text("SELECT count(*) FROM users")).scalar_one() == users
    finally:
        engine.dispose()


def test_staged_restore_keeps_attempts_and_budgets(tmp_path):
    db_path = tmp_path / "live" / "platform.sqlite"
    app = create_app(db_path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        capture(client, auth, key="cap-1", body=PAGE)
    app.state.engine.dispose()

    engine = open_database(db_path)
    with read_transaction(engine) as conn:
        household = conn.execute(text("SELECT household_id FROM users")).scalar_one()
        imports_before = conn.execute(text("SELECT count(*) FROM imports")).scalar_one()
        stages_before = conn.execute(text("SELECT count(*) FROM import_stages")).scalar_one()

    uncertain = run(engine, enqueue, household=household, owner="O1")["id"]
    token = run(engine, jobs.claim, now=NOW)["claim_token"]
    run(engine, jobs.uncertain, token=token, now=NOW)
    acknowledged = run(engine, enqueue, household=household, owner="O2")["id"]
    token = run(engine, jobs.claim, now=NOW + 1)["claim_token"]
    run(engine, jobs.acknowledge, token=token, remote_id="remote-9", now=NOW + 1)
    run(engine, jobs.continue_budget, household_id=household, owner_kind=OWNER_KIND, owner_id="O2",
        task="draft.check", now=NOW + 2)
    engine.dispose()

    created = create_platform_backup(db_path, tmp_path / "backups")
    staged = stage_restore(created["manifest_path"], tmp_path / "restored" / "platform.sqlite")
    restored = open_database(Path(staged["target_path"]))
    try:
        assert row(restored, uncertain)["state"] == "uncertain"
        assert row(restored, acknowledged)["remote_id"] == "remote-9"
        again = run(restored, enqueue, household=household, owner="O1")
        assert again["id"] == uncertain
        with read_transaction(restored) as conn:
            assert conn.execute(text("SELECT count(*) FROM owned_jobs")).scalar_one() == 2
            assert jobs.budget(conn, household_id=household, owner_kind=OWNER_KIND, owner_id="O1",
                               task="draft.check")["calls"] == 1
            o2 = jobs.budget(conn, household_id=household, owner_kind=OWNER_KIND, owner_id="O2",
                             task="draft.check")
            assert (o2["calls"], o2["grants"]) == (1, 1)
            assert conn.execute(text("SELECT count(*) FROM imports")).scalar_one() == imports_before
            assert conn.execute(text("SELECT count(*) FROM import_stages")).scalar_one() == stages_before
        poll = run(restored, jobs.claim, now=NOW + 10)
        assert (poll["id"], poll["kind"], poll["remote_id"]) == (acknowledged, "poll", "remote-9")
    finally:
        restored.dispose()
