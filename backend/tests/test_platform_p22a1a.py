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
    run(engine, jobs.acknowledge, household_id="h1", token=token, remote_id=remote, now=now)
    return job["id"]


def exhaust(engine, owner, task="draft.check"):
    """Spend the owner-task call budget with one job, one dispatch per call."""
    job = run(engine, enqueue, owner=owner, task=task)
    now = NOW
    for _ in range(jobs.CALL_LIMIT):
        token = run(engine, jobs.claim, now=now)["claim_token"]
        run(engine, jobs.uncertain, household_id="h1", token=token, now=now)
        run(engine, jobs.retry_uncertain, household_id="h1", job_id=job["id"], now=now)
        now += 1
    assert run(engine, jobs.claim, now=now) is None  # the next dispatch is refused
    return job["id"]


# --- Schema ------------------------------------------------------------------

def test_fresh_install_and_upgrade_reach_v17(engine):
    with read_transaction(engine) as conn:
        assert conn.execute(text("SELECT version FROM platform_version")).scalar_one() == 17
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
    assert row(engine, run_job_id(engine))["calls"] == 1


def run_job_id(engine):
    with read_transaction(engine) as conn:
        return conn.execute(text("SELECT id FROM owned_jobs LIMIT 1")).scalar_one()


def test_lost_acknowledgement_is_uncertain_until_retried(engine):
    job = run(engine, enqueue)
    first = claim(engine)
    later = NOW + LEASE + 1
    assert claim(engine, now=later) is None
    stored = row(engine, job["id"])
    assert (stored["state"], stored["problem"], stored["calls"]) == ("uncertain", "lost_acknowledgement", 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.acknowledge, household_id="h1", token=first["claim_token"], remote_id="late", now=later)
    assert claim(engine, now=later) is None  # never resubmitted automatically

    run(engine, jobs.retry_uncertain, household_id="h1", job_id=job["id"], now=later)
    retried = claim(engine, now=later)
    assert (retried["id"], retried["attempt"], retried["kind"]) == (job["id"], 1, "submit")
    assert row(engine, job["id"])["calls"] == 2


def test_acknowledged_attempt_recovered_by_remote_id(engine):
    job = run(engine, enqueue)
    token = claim(engine)["claim_token"]
    run(engine, jobs.acknowledge, household_id="h1", token=token, remote_id="remote-7", now=NOW)
    stored = row(engine, job["id"])
    assert (stored["state"], stored["remote_id"], stored["claim_token"], stored["calls"]) == (
        "submitted", "remote-7", None, 1)

    poll = claim(engine, now=NOW + 1)
    assert (poll["kind"], poll["remote_id"]) == ("poll", "remote-7")
    run(engine, jobs.release, household_id="h1", token=poll["claim_token"], now=NOW + 1, next_due=NOW + 30)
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
    run(engine, jobs.renew, household_id="h1", token=token, now=NOW + 60)
    assert row(engine, job["id"])["claim_expires"] == NOW + 60 + LEASE
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.renew, household_id="h1", token=token, now=NOW + 60 + LEASE + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.renew, household_id="h1", token="not-a-token", now=NOW)


# --- Completion and stale tokens ---------------------------------------------

def test_stale_tokens_cannot_publish(engine):
    job = submitted_job(engine, owner="a")
    poll = claim(engine, now=NOW + 1)
    run(engine, jobs.complete, household_id="h1", token=poll["claim_token"], owner_version=1, result={"ok": 1}, now=NOW + 1)
    stored = row(engine, job)
    assert (stored["state"], stored["result"]) == ("complete", '{"ok":1}')
    with pytest.raises(jobs.StaleClaim):  # second publish with the same token
        run(engine, jobs.complete, household_id="h1", token=poll["claim_token"], owner_version=1, result={}, now=NOW + 1)

    wrong_version = submitted_job(engine, owner="b")
    poll_b = claim(engine, now=NOW + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.complete, household_id="h1", token=poll_b["claim_token"], owner_version=0, result={}, now=NOW + 1)
    assert row(engine, wrong_version)["state"] == "submitted"

    cancelled = submitted_job(engine, owner="c")
    poll_c = claim(engine, now=NOW + 1)
    run(engine, jobs.cancel, household_id="h1", job_id=cancelled, now=NOW + 1)
    assert run(engine, jobs.complete, household_id="h1", token=poll_c["claim_token"], owner_version=1, result={},
               now=NOW + 1) == "cancelled"
    assert (row(engine, cancelled)["state"], row(engine, cancelled)["result"]) == ("cancelled", None)  # A10

    expired = submitted_job(engine, owner="d")
    poll_d = claim(engine, now=NOW + 2)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.complete, household_id="h1", token=poll_d["claim_token"], owner_version=1, result={},
            now=NOW + 2 + LEASE + 1)
    assert row(engine, expired)["state"] == "submitted"


# --- Cancel and edit ---------------------------------------------------------

def test_cancel_is_household_scoped(engine):
    queued = run(engine, enqueue)["id"]
    with pytest.raises(jobs.NotFound):
        run(engine, jobs.cancel, household_id="h2", job_id=queued, now=NOW)
    assert row(engine, queued)["state"] == "queued"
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
    run(engine, jobs.acknowledge, household_id="h1", token=token, remote_id="late", now=NOW)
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
    assert (poll["id"], poll["kind"], poll["remote_id"]) == (job, "cancel", "remote-5")
    # S4: a superseded result is a conflict and changes no row, even when the remote job finished.
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.complete, household_id="h1", token=poll["claim_token"], owner_version=1, result={},
            now=NOW + 1)
    assert (row(engine, job)["state"], row(engine, job)["result"]) == ("submitted", None)
    # The remote cancellation finalizes the superseded attempt.
    run(engine, jobs.record_cancelled, household_id="h1", token=poll["claim_token"], now=NOW + 1)
    assert row(engine, job)["state"] == "cancelled"


def test_replaced_token_cannot_publish(engine):
    job = submitted_job(engine, owner="replaced", remote="remote-r")
    first = claim(engine, now=NOW + 1)
    second = claim(engine, now=NOW + 1 + LEASE + 1)  # the first lease expired and was reclaimed
    assert second["claim_token"] != first["claim_token"]
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.complete, household_id="h1", token=first["claim_token"], owner_version=1, result={},
            now=NOW + 1 + LEASE + 2)
    assert (row(engine, job)["state"], row(engine, job)["result"]) == ("submitted", None)


def test_superseded_remote_failure_is_refused(engine):
    job = submitted_job(engine, owner="remote-fail", remote="remote-sf")
    run(engine, enqueue, owner="remote-fail", version=2, digest="d2")
    poll = claim(engine, now=NOW + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.record_failed, household_id="h1", token=poll["claim_token"], now=NOW + 1, detail="x")
    assert row(engine, job)["state"] == "submitted"


def test_uncertain_on_cancelled_send_finishes_it(engine):
    job = run(engine, enqueue, owner="cancel-uncertain")["id"]
    token = claim(engine, now=NOW)["claim_token"]
    run(engine, jobs.cancel, household_id="h1", job_id=job, now=NOW)
    run(engine, jobs.uncertain, household_id="h1", token=token, now=NOW)
    stored = row(engine, job)
    assert (stored["state"], stored["problem"]) == ("cancelled", "remote_unconfirmed")
    assert claim(engine, now=NOW + 10 * LEASE) is None


def test_uncertain_only_from_sending(engine):
    job = submitted_job(engine, owner="poll-error", remote="remote-6")
    poll = claim(engine, now=NOW + 1)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.uncertain, household_id="h1", token=poll["claim_token"], now=NOW + 1)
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
    run(engine, jobs.record_active, household_id="h1", token=token, now=NOW, seconds=12.5)
    stored = row(engine, job)
    assert (stored["calls"], stored["active_seconds"]) == (1, 12.5)
    with pytest.raises(jobs.StaleClaim):
        run(engine, jobs.record_active, household_id="h1", token=token, now=NOW + LEASE + 1, seconds=999.0)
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

def test_populated_current_schema_restart_keeps_rows_and_jobs(tmp_path):
    db_path = tmp_path / "live" / "platform.sqlite"
    app = create_app(db_path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        capture(client, auth, key="cap-1", body=PAGE)
    app.state.engine.dispose()

    engine = open_database(db_path)
    with read_transaction(engine) as conn:
        household = conn.execute(text("SELECT household_id FROM users")).scalar_one()
        stages = [tuple(r) for r in conn.execute(text("SELECT id, state FROM import_stages ORDER BY id"))]
        imports = conn.execute(text("SELECT count(*) FROM imports")).scalar_one()
        users = conn.execute(text("SELECT count(*) FROM users")).scalar_one()
    uncertain = run(engine, enqueue, household=household, owner="O1")["id"]
    token = run(engine, jobs.claim, now=NOW)["claim_token"]
    run(engine, jobs.uncertain, household_id=household, token=token, now=NOW)
    acknowledged = run(engine, enqueue, household=household, owner="O2")["id"]
    token = run(engine, jobs.claim, now=NOW + 1)["claim_token"]
    run(engine, jobs.acknowledge, household_id=household, token=token, remote_id="remote-9", now=NOW + 1)
    engine.dispose()

    reopened = open_database(db_path)
    try:
        assert row(reopened, uncertain)["state"] == "uncertain"
        assert row(reopened, acknowledged)["remote_id"] == "remote-9"
        with read_transaction(reopened) as conn:
            assert [tuple(r) for r in conn.execute(text(
                "SELECT id, state FROM import_stages ORDER BY id"))] == stages
            assert conn.execute(text("SELECT count(*) FROM imports")).scalar_one() == imports
            assert conn.execute(text("SELECT count(*) FROM users")).scalar_one() == users
            assert conn.execute(text("SELECT count(*) FROM owned_jobs")).scalar_one() == 2
    finally:
        reopened.dispose()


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
        raw.execute("DROP TABLE recipe_view_overrides")
        raw.execute("DROP TABLE recipe_view_preferences")
        raw.execute("DROP TABLE conversions")
        raw.execute("DROP TABLE owned_job_grants")
        raw.execute("DROP TABLE owned_jobs")
        raw.execute("UPDATE platform_version SET version = 14")
    assert (imports, users) == (1, 1)

    engine = open_database(db_path)
    try:
        with read_transaction(engine) as conn:
            assert conn.execute(text("SELECT version FROM platform_version")).scalar_one() == 17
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
    run(engine, jobs.uncertain, household_id=household, token=token, now=NOW)
    acknowledged = run(engine, enqueue, household=household, owner="O2")["id"]
    token = run(engine, jobs.claim, now=NOW + 1)["claim_token"]
    run(engine, jobs.acknowledge, household_id=household, token=token, remote_id="remote-9", now=NOW + 1)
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


# --- Cancelled and superseded attempts are never resent (A3-A6) -------------

def _expired_in_flight(engine, action):
    job = run(engine, enqueue)["id"]
    claim_one = claim(engine)  # sending, calls 1
    assert claim_one["id"] == job
    if action == "cancel":
        run(engine, jobs.cancel, household_id="h1", job_id=job, now=NOW)
    else:
        run(engine, enqueue, version=2, digest="d2")
    later = NOW + LEASE + 1
    first = claim(engine, now=later)  # the expired attempt is not resubmitted
    assert first is None or first["id"] != job
    return job, later


@pytest.mark.parametrize("action", ["cancel", "supersede"])
def test_refused_attempt_is_never_resent(engine, action):
    job, later = _expired_in_flight(engine, action)
    stored = row(engine, job)
    assert (stored["state"], stored["cancel_requested"], stored["calls"]) == ("cancelled", 1, 1)  # A3/A4/A6
    with pytest.raises(jobs.Conflict):
        run(engine, jobs.retry_uncertain, household_id="h1", job_id=job, now=later)
    for offset in range(3):  # A5: no later claim returns the old attempt
        result = claim(engine, now=later + 1000 * (offset + 1))
        assert result is None or result["id"] != job
    assert row(engine, job)["calls"] == 1


# --- Final states (A7-A15) --------------------------------------------------

def test_confirmed_remote_cancellation_is_final(engine):
    job = submitted_job(engine, owner="cancel", remote="remote-c")
    run(engine, jobs.cancel, household_id="h1", job_id=job, now=NOW)
    poll = claim(engine, now=NOW + 1)
    assert (poll["kind"], poll["remote_id"]) == ("cancel", "remote-c")
    run(engine, jobs.record_cancelled, household_id="h1", token=poll["claim_token"], now=NOW + 1)
    assert row(engine, job)["state"] == "cancelled"
    assert claim(engine, now=NOW + 10 * LEASE) is None  # A11


def test_remote_failure_is_final(engine):
    job = submitted_job(engine, owner="fail", remote="remote-f")
    poll = claim(engine, now=NOW + 1)
    run(engine, jobs.record_failed, household_id="h1", token=poll["claim_token"], now=NOW + 1,
        detail="provider rejected the input")
    stored = row(engine, job)
    assert (stored["state"], stored["detail"], stored["result"]) == ("failed", "provider rejected the input", None)
    assert claim(engine, now=NOW + 10 * LEASE) is None  # A11


def test_expired_or_foreign_token_cannot_record_final_state(engine):
    job = submitted_job(engine, owner="guard", remote="remote-g")
    run(engine, jobs.cancel, household_id="h1", job_id=job, now=NOW)
    poll = claim(engine, now=NOW + 1)
    with pytest.raises(jobs.StaleClaim):  # A12
        run(engine, jobs.record_cancelled, household_id="h1", token=poll["claim_token"],
            now=NOW + 1 + LEASE + 1)
    with pytest.raises(jobs.NotFound):  # A13
        run(engine, jobs.record_cancelled, household_id="h2", token=poll["claim_token"], now=NOW + 1)
    assert row(engine, job)["state"] == "submitted"


def test_final_states_survive_reopen_and_restore(tmp_path):
    engine = open_database(tmp_path / "platform.sqlite")
    with write_transaction(engine) as conn:
        conn.execute(text("INSERT INTO households (id) VALUES ('h1')"))
    cancelled = submitted_job(engine, owner="kept-c", remote="remote-k1")
    run(engine, jobs.cancel, household_id="h1", job_id=cancelled, now=NOW)
    poll = claim(engine, now=NOW + 1)
    run(engine, jobs.record_cancelled, household_id="h1", token=poll["claim_token"], now=NOW + 1)
    failed = submitted_job(engine, owner="kept-f", remote="remote-k2")
    poll = claim(engine, now=NOW + 1)
    run(engine, jobs.record_failed, household_id="h1", token=poll["claim_token"], now=NOW + 1, detail="bad")
    engine.dispose()

    reopened = open_database(tmp_path / "platform.sqlite")
    assert (row(reopened, cancelled)["state"], row(reopened, failed)["state"]) == ("cancelled", "failed")  # A14
    created = create_platform_backup(tmp_path / "platform.sqlite", tmp_path / "backups")
    reopened.dispose()
    staged = stage_restore(created["manifest_path"], tmp_path / "restored" / "platform.sqlite")
    restored = open_database(Path(staged["target_path"]))
    try:
        assert (row(restored, cancelled)["state"], row(restored, failed)["state"]) == ("cancelled", "failed")  # A15
        kept = [row(restored, cancelled), row(restored, failed)]
        assert [(r["remote_id"], r["calls"]) for r in kept] == [("remote-k1", 1), ("remote-k2", 1)]  # S20
    finally:
        restored.dispose()


# --- Shared criteria S7 and S8 -------------------------------------------------

def test_racing_enqueues_commit_one_row(engine):
    barrier = Barrier(2)

    def race(_):
        barrier.wait()
        return run(engine, enqueue, owner="race")["id"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        ids = list(pool.map(race, range(2)))
    assert ids[0] == ids[1]
    with read_transaction(engine) as conn:
        assert conn.execute(text("SELECT count(*) FROM owned_jobs WHERE owner_id = 'race'")).scalar_one() == 1


def test_failure_after_enqueue_rolls_back_every_effect(engine):
    with pytest.raises(RuntimeError, match="injected"):
        with write_transaction(engine) as conn:
            enqueue(conn, household="h1", owner="rollback", version=1,
                    digest="d1", frozen="{}")
            raise RuntimeError("injected")
    with read_transaction(engine) as conn:
        assert conn.execute(text("SELECT count(*) FROM owned_jobs WHERE owner_id = 'rollback'")).scalar_one() == 0


# --- Shared criteria S2, S5, S6, S8, S11, S18, S20 ---------------------------

def test_foreign_household_cannot_touch_a_token(engine):
    job = run(engine, enqueue)["id"]
    token = claim(engine)["claim_token"]
    before = dict(row(engine, job))
    for call in (
        lambda c: jobs.renew(c, household_id="h2", token=token, now=NOW),
        lambda c: jobs.acknowledge(c, household_id="h2", token=token, remote_id="x", now=NOW),
        lambda c: jobs.uncertain(c, household_id="h2", token=token, now=NOW),
        lambda c: jobs.record_active(c, household_id="h2", token=token, now=NOW, seconds=1.0),
        lambda c: jobs.complete(c, household_id="h2", token=token, owner_version=1, result={}, now=NOW),
    ):
        with pytest.raises(jobs.NotFound):  # S2: another household's token is not found
            with write_transaction(engine) as conn:
                call(conn)
    assert dict(row(engine, job)) == before


def test_same_input_version_with_another_digest_conflicts(engine):
    run(engine, enqueue, version=1, digest="d1")
    with pytest.raises(jobs.Conflict):
        run(engine, enqueue, version=1, digest="d-other")


def test_replay_after_newer_version_adds_no_row(engine):
    old = run(engine, enqueue, version=1)
    run(engine, enqueue, version=2, digest="d2")
    assert run(engine, enqueue, version=1)["id"] == old["id"]
    with read_transaction(engine) as conn:
        assert conn.execute(text("SELECT count(*) FROM owned_jobs")).scalar_one() == 2


def test_failure_after_claim_or_final_write_rolls_back(engine):
    job = run(engine, enqueue)["id"]
    with pytest.raises(RuntimeError, match="injected"):
        with write_transaction(engine) as conn:
            jobs.claim(conn, now=NOW)
            raise RuntimeError("injected")
    stored = row(engine, job)
    assert (stored["state"], stored["claim_token"], stored["calls"]) == ("queued", None, 0)

    token = claim(engine)["claim_token"]
    run(engine, jobs.acknowledge, household_id="h1", token=token, remote_id="r-s8", now=NOW)
    poll = claim(engine, now=NOW + 1)
    with pytest.raises(RuntimeError, match="injected"):
        with write_transaction(engine) as conn:
            jobs.complete(conn, household_id="h1", token=poll["claim_token"], owner_version=1,
                          result={"x": 1}, now=NOW + 1)
            raise RuntimeError("injected")
    stored = row(engine, job)
    assert (stored["state"], stored["result"], stored["claim_token"]) == ("submitted", None, poll["claim_token"])

    with pytest.raises(RuntimeError, match="injected"):
        with write_transaction(engine) as conn:
            jobs.cancel(conn, household_id="h1", job_id=job, now=NOW + 1)
            raise RuntimeError("injected")
    assert row(engine, job)["cancel_requested"] == 0


def test_failure_after_continuation_rolls_back_grant(engine):
    with pytest.raises(RuntimeError, match="injected"):
        with write_transaction(engine) as conn:
            jobs.continue_budget(conn, household_id="h1", owner_kind=OWNER_KIND, owner_id="G", task="draft.check",
                                 now=NOW)
            raise RuntimeError("injected")
    with read_transaction(engine) as conn:
        assert jobs.budget(conn, household_id="h1", owner_kind=OWNER_KIND, owner_id="G",
                           task="draft.check")["grants"] == 0


def test_completed_job_keeps_identifiers_and_frozen_input(engine):
    job = submitted_job(engine, owner="frozen", remote="remote-z")
    poll = claim(engine, now=NOW + 1)
    run(engine, jobs.complete, household_id="h1", token=poll["claim_token"], owner_version=1,
        result={"ok": True}, now=NOW + 1)
    stored = row(engine, job)
    assert (stored["household_id"], stored["owner_kind"], stored["owner_id"], stored["input_version"],
            stored["input_digest"], stored["task"], stored["attempt"], stored["frozen_input"]) == (
        "h1", OWNER_KIND, "frozen", 1, "d1", "draft.check", 1, '{"spans":[1]}')


def test_queued_jobs_and_grants_survive_reopen_and_restore(tmp_path):
    engine = open_database(tmp_path / "platform.sqlite")
    with write_transaction(engine) as conn:
        conn.execute(text("INSERT INTO households (id) VALUES ('h1')"))
    queued = run(engine, enqueue, owner="queued-kept")["id"]
    run(engine, jobs.continue_budget, household_id="h1", owner_kind=OWNER_KIND, owner_id="queued-kept",
        task="draft.check", now=NOW)
    engine.dispose()
    reopened = open_database(tmp_path / "platform.sqlite")
    assert row(reopened, queued)["state"] == "queued"
    created = create_platform_backup(tmp_path / "platform.sqlite", tmp_path / "backups")
    reopened.dispose()
    staged = stage_restore(created["manifest_path"], tmp_path / "restored" / "platform.sqlite")
    restored = open_database(Path(staged["target_path"]))
    try:
        assert row(restored, queued)["state"] == "queued"
        with read_transaction(restored) as conn:
            assert jobs.budget(conn, household_id="h1", owner_kind=OWNER_KIND, owner_id="queued-kept",
                               task="draft.check")["grants"] == 1
    finally:
        restored.dispose()


def test_v14_backup_restores_and_upgrades_to_v17(tmp_path):
    path = tmp_path / "platform.sqlite"
    engine = open_database(path)
    with write_transaction(engine) as conn:
        conn.execute(text("INSERT INTO households (id) VALUES ('h1')"))
    engine.dispose()
    with sqlite3.connect(path) as raw:
        raw.execute("DROP TABLE recipe_view_overrides")
        raw.execute("DROP TABLE recipe_view_preferences")
        raw.execute("DROP TABLE conversions")
        raw.execute("DROP TABLE owned_job_grants")
        raw.execute("DROP TABLE owned_jobs")
        raw.execute("UPDATE platform_version SET version = 14")
    created = create_platform_backup(path, tmp_path / "backups")
    assert created["manifest"]["platform_db_version"] == 14
    staged = stage_restore(created["manifest_path"], tmp_path / "restored" / "platform.sqlite")
    restored = open_database(Path(staged["target_path"]))
    try:
        with read_transaction(restored) as conn:
            assert conn.execute(text("SELECT version FROM platform_version")).scalar_one() == 17
            assert conn.execute(text("SELECT count(*) FROM owned_jobs")).scalar_one() == 0
            assert conn.execute(text("SELECT count(*) FROM households")).scalar_one() == 1
    finally:
        restored.dispose()
