"""Durable owner-scoped jobs: enqueue, claim, acknowledge, renew, cancel and guarded completion.

Every function takes a connection from `write_transaction` (mutations) or
`read_transaction` (reads) and never opens a transaction or calls a provider.
A claim is committed before dispatch. Tokens are checked against lease expiry,
owner version and cancellation before any result is published.

Budgets are per owner and task. Counters live on each job row. Continuation is
an explicit grant for one owner-task pair and never touches another.
"""

import math

from sqlalchemy import text

from platform_app.persistence import encode, uid

LEASE_SECONDS = 120
CALL_LIMIT = 100
RETRY_LIMIT = 3
ACTIVE_LIMIT_SECONDS = 3600.0
SWEEP_PROBLEM = "lost_acknowledgement"

_CLAIMABLE = """SELECT * FROM owned_jobs
    WHERE next_due <= :now AND (claim_expires IS NULL OR claim_expires <= :now)
    AND (state = 'queued' OR state = 'submitted')
    ORDER BY next_due, rowid LIMIT 1"""


class OwnedJobError(Exception):
    """A safe message about an owned job."""


class Conflict(OwnedJobError):
    """The key already exists with different input, or the owner version is stale."""


class StaleClaim(Conflict):
    """The token is unknown, expired, superseded, cancelled, or the owner version changed."""


class NotFound(OwnedJobError):
    pass


class RetryLimitReached(OwnedJobError):
    pass


def _one(conn, sql, **params):
    return conn.execute(text(sql), params).mappings().first()


def _row(conn, job_id):
    return _one(conn, "SELECT * FROM owned_jobs WHERE id = :id", id=job_id)


def _current_version(conn, household_id, owner_kind, owner_id):
    return _one(conn, """SELECT MAX(input_version) AS version FROM owned_jobs
        WHERE household_id = :h AND owner_kind = :k AND owner_id = :o""",
                h=household_id, k=owner_kind, o=owner_id)["version"]


def _grants(conn, household_id, owner_kind, owner_id, task):
    row = _one(conn, """SELECT grants FROM owned_job_grants WHERE household_id = :h AND owner_kind = :k
        AND owner_id = :o AND task = :t""", h=household_id, k=owner_kind, o=owner_id, t=task)
    return row["grants"] if row else 0


def budget(conn, *, household_id, owner_kind, owner_id, task):
    """Persisted counters for one owner and task, with the allowance their grants give."""
    totals = _one(conn, """SELECT COALESCE(SUM(calls), 0) AS calls, COALESCE(SUM(active_seconds), 0.0) AS active,
        COALESCE(SUM(CASE WHEN attempt > 1 THEN 1 ELSE 0 END), 0) AS retries FROM owned_jobs
        WHERE household_id = :h AND owner_kind = :k AND owner_id = :o AND task = :t""",
                  h=household_id, k=owner_kind, o=owner_id, t=task)
    grants = _grants(conn, household_id, owner_kind, owner_id, task)
    factor = 1 + grants
    exhausted = totals["calls"] >= CALL_LIMIT * factor or totals["active"] >= ACTIVE_LIMIT_SECONDS * factor
    return {"calls": totals["calls"], "retries": totals["retries"], "active_seconds": totals["active"],
            "grants": grants, "exhausted": exhausted}


def enqueue(conn, *, household_id, owner_kind, owner_id, input_version, input_digest, task, frozen_input,
            now, attempt=1):
    """One row per key. Repeating the key returns that row. A newer version supersedes older live rows."""
    if input_version < 1 or attempt < 1:
        raise ValueError("Versions and attempts start at 1.")
    key = dict(h=household_id, k=owner_kind, o=owner_id, v=input_version, d=input_digest, t=task, a=attempt)
    existing = _one(conn, """SELECT * FROM owned_jobs WHERE household_id = :h AND owner_kind = :k
        AND owner_id = :o AND input_version = :v AND input_digest = :d AND task = :t AND attempt = :a""", **key)
    if existing:
        if existing["frozen_input"] != frozen_input:
            raise Conflict("This key was already used with different input.")
        return dict(existing)

    other_digest = _one(conn, """SELECT 1 AS found FROM owned_jobs WHERE household_id = :h AND owner_kind = :k
        AND owner_id = :o AND input_version = :v AND input_digest <> :d LIMIT 1""", **key)
    if other_digest:
        raise Conflict("This input version already has a different digest.")
    current = _current_version(conn, household_id, owner_kind, owner_id)
    if current is not None and input_version < current:
        raise Conflict("The owner has a newer input version.")
    if attempt > 1:
        retries = budget(conn, household_id=household_id, owner_kind=owner_kind, owner_id=owner_id,
                         task=task)["retries"]
        # Fixed at three. Continuation extends calls and active time only.
        if retries >= RETRY_LIMIT:
            raise RetryLimitReached("This task has used its retry allowance.")

    if current is not None and input_version > current:
        params = {"now": now, "h": household_id, "k": owner_kind, "o": owner_id, "v": input_version}
        # Work with no remote job is superseded outright.
        conn.execute(text("""UPDATE owned_jobs SET state = 'superseded', cancel_requested = 1,
            claim_token = NULL, claim_expires = NULL, updated_at = :now
            WHERE household_id = :h AND owner_kind = :k AND owner_id = :o AND input_version < :v
            AND state IN ('queued', 'uncertain', 'needs_attention')"""), params)
        # Work at the queue keeps its state, token and remote ID so it can still be polled and cancelled.
        conn.execute(text("""UPDATE owned_jobs SET cancel_requested = 1, updated_at = :now
            WHERE household_id = :h AND owner_kind = :k AND owner_id = :o AND input_version < :v
            AND state IN ('sending', 'submitted')"""), params)

    job_id = uid()
    conn.execute(text("""INSERT INTO owned_jobs (id, household_id, owner_kind, owner_id, input_version,
        input_digest, task, attempt, frozen_input, state, next_due, cancel_requested, calls, active_seconds,
        created_at, updated_at) VALUES (:id, :h, :k, :o, :v, :d, :t, :a, :f, 'queued', :now, 0, 0, 0,
        :now, :now)"""), {**key, "id": job_id, "f": frozen_input, "now": now})
    return dict(_row(conn, job_id))


def _budget_exhausted(conn, row):
    return budget(conn, household_id=row["household_id"], owner_kind=row["owner_kind"],
                  owner_id=row["owner_id"], task=row["task"])["exhausted"]


def claim(conn, *, now, lease_seconds=LEASE_SECONDS):
    """Claim the next due job for dispatch, or poll an acknowledged one. Commit before sending.

    An expired `sending` lease is never resubmitted. It becomes `uncertain` until an explicit retry.
    """
    conn.execute(text("""UPDATE owned_jobs SET state = CASE WHEN cancel_requested = 1 THEN 'cancelled'
        ELSE 'uncertain' END, problem = CASE WHEN cancel_requested = 1 THEN 'remote_unconfirmed' ELSE :problem END,
        claim_token = NULL, claim_expires = NULL, updated_at = :now
        WHERE state = 'sending' AND claim_expires <= :now"""),
                 {"problem": SWEEP_PROBLEM, "now": now})
    while True:
        row = _one(conn, _CLAIMABLE, now=now)
        if row is None:
            return None
        token = uid()
        if row["state"] == "submitted":
            kind, values = ("cancel" if row["cancel_requested"] else "poll"), {}
        else:
            if _budget_exhausted(conn, row):
                conn.execute(text("""UPDATE owned_jobs SET state = 'needs_attention', problem = 'budget_exhausted',
                    updated_at = :now WHERE id = :id"""), {"now": now, "id": row["id"]})
                continue
            kind = "submit"
            values = {"calls": row["calls"] + 1}
        conn.execute(text("""UPDATE owned_jobs SET state = CASE WHEN state = 'submitted' THEN 'submitted'
            ELSE 'sending' END, claim_token = :token, claim_expires = :expires, calls = :calls,
            updated_at = :now WHERE id = :id"""),
                     {"token": token, "expires": now + lease_seconds, "calls": values.get("calls", row["calls"]),
                      "now": now, "id": row["id"]})
        claimed = dict(_row(conn, row["id"]))
        return {**claimed, "claim_token": token, "kind": kind}


def _live(conn, token, now, household_id):
    row = _one(conn, "SELECT * FROM owned_jobs WHERE claim_token = :token AND household_id = :h",
               token=token, h=household_id)
    if row is None:
        # A token that belongs to another household is not found; an unknown or replaced token is stale.
        if _one(conn, "SELECT 1 AS found FROM owned_jobs WHERE claim_token = :token", token=token):
            raise NotFound("No such job.")
        raise StaleClaim("The claim is unknown or replaced.")
    if row["claim_expires"] is None or row["claim_expires"] <= now:
        raise StaleClaim("The claim is expired.")
    return row


def renew(conn, *, household_id, token, now, lease_seconds=LEASE_SECONDS):
    row = _live(conn, token, now, household_id)
    conn.execute(text("UPDATE owned_jobs SET claim_expires = :expires, updated_at = :now WHERE id = :id"),
                 {"expires": now + lease_seconds, "now": now, "id": row["id"]})


def acknowledge(conn, *, household_id, token, remote_id, now):
    """The queue accepted the submission. Store its ID so a restart polls it instead of resubmitting."""
    row = _live(conn, token, now, household_id)
    if row["state"] != "sending":
        raise StaleClaim("Only a submission in flight can be acknowledged.")
    conn.execute(text("""UPDATE owned_jobs SET state = 'submitted', remote_id = :remote, claim_token = NULL,
        claim_expires = NULL, next_due = :now, updated_at = :now WHERE id = :id"""),
                 {"remote": remote_id, "now": now, "id": row["id"]})


def uncertain(conn, *, household_id, token, now):
    """The submission may or may not have reached the queue. It waits for an explicit decision."""
    row = _live(conn, token, now, household_id)
    if row["state"] != "sending":
        raise StaleClaim("Only a submission in flight can become uncertain.")
    if row["cancel_requested"]:
        # A cancelled send has no retry path: it finishes here rather than waiting unclaimed.
        conn.execute(text("""UPDATE owned_jobs SET state = 'cancelled', problem = 'remote_unconfirmed',
            claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                     {"now": now, "id": row["id"]})
        return
    conn.execute(text("""UPDATE owned_jobs SET state = 'uncertain', problem = 'uncertain_submission',
        claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                 {"now": now, "id": row["id"]})


def release(conn, *, household_id, token, now, next_due):
    """Return an acknowledged job's poll claim after a poll failure. Never applies to a submission."""
    row = _live(conn, token, now, household_id)
    if row["state"] != "submitted":
        raise StaleClaim("Only a poll can be released.")
    conn.execute(text("""UPDATE owned_jobs SET claim_token = NULL, claim_expires = NULL, next_due = :due,
        updated_at = :now WHERE id = :id"""), {"due": next_due, "now": now, "id": row["id"]})


def record_active(conn, *, household_id, token, now, seconds):
    """Add measured active compute. The caller measures it. Lease time is never charged."""
    if not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or seconds < 0:
        raise ValueError("Active seconds must be a finite, non-negative measurement.")
    row = _live(conn, token, now, household_id)
    conn.execute(text("UPDATE owned_jobs SET active_seconds = active_seconds + :s, updated_at = :now WHERE id = :id"),
                 {"s": seconds, "now": now, "id": row["id"]})


def complete(conn, *, household_id, token, owner_version, result, now):
    """Publish a result for the current owner version. A cancelled attempt publishes nothing and finishes.

    Returns "published" or "cancelled". The cancelled outcome is a return value, not an error, so the
    final state is committed with the transaction.
    """
    row = _live(conn, token, now, household_id)
    if row["state"] != "submitted":
        raise StaleClaim("Only an acknowledged submission can publish a result.")
    current = _current_version(conn, row["household_id"], row["owner_kind"], row["owner_id"])
    if row["input_version"] != owner_version or current != owner_version:
        # A superseded attempt or a replaced owner version: a conflict, and no row changes.
        raise StaleClaim("This result no longer applies to the current job.")
    if row["cancel_requested"]:
        conn.execute(text("""UPDATE owned_jobs SET state = 'cancelled', problem = 'finished_after_cancel',
            claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                     {"now": now, "id": row["id"]})
        return "cancelled"
    conn.execute(text("""UPDATE owned_jobs SET state = 'complete', result = :result, claim_token = NULL,
        claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                 {"result": encode(result), "now": now, "id": row["id"]})
    return "published"


def record_cancelled(conn, *, household_id, token, now):
    """The queue confirmed a cancellation that was requested. A final state."""
    row = _live(conn, token, now, household_id)
    if row["state"] != "submitted" or not row["cancel_requested"]:
        raise StaleClaim("Only a requested cancellation of an acknowledged job can be confirmed.")
    conn.execute(text("""UPDATE owned_jobs SET state = 'cancelled', problem = 'remote_cancelled',
        claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                 {"now": now, "id": row["id"]})


def record_failed(conn, *, household_id, token, now, detail):
    """The queue reported that the remote job failed. A final state with no result."""
    row = _live(conn, token, now, household_id)
    current = _current_version(conn, row["household_id"], row["owner_kind"], row["owner_id"])
    if row["state"] != "submitted" or row["input_version"] != current:
        raise StaleClaim("Only a current, acknowledged job can record a remote failure.")
    conn.execute(text("""UPDATE owned_jobs SET state = 'failed', problem = 'remote_failed', detail = :detail,
        claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                 {"detail": detail, "now": now, "id": row["id"]})


def retry_uncertain(conn, *, household_id, job_id, now):
    """Explicit same-attempt retry. The next dispatch counts toward calls."""
    row = _one(conn, "SELECT * FROM owned_jobs WHERE id = :id AND household_id = :h",
               id=job_id, h=household_id)
    if row is None:
        raise NotFound("No such job.")
    if row["state"] != "uncertain" or row["remote_id"] is not None or row["cancel_requested"]:
        raise Conflict("Only an uncertain submission without a remote ID can be retried.")
    conn.execute(text("""UPDATE owned_jobs SET state = 'queued', problem = NULL, next_due = :now, updated_at = :now
        WHERE id = :id"""), {"now": now, "id": job_id})


def cancel(conn, *, household_id, job_id, now):
    """Stop queued work now. Work already at the queue keeps `cancel_requested` for remote cancellation."""
    row = _one(conn, "SELECT * FROM owned_jobs WHERE id = :id AND household_id = :h", id=job_id, h=household_id)
    if row is None:
        raise NotFound("No such job.")
    if row["state"] in ("queued", "uncertain", "needs_attention"):
        conn.execute(text("""UPDATE owned_jobs SET state = 'cancelled', cancel_requested = 1,
            problem = CASE WHEN state = 'uncertain' THEN 'remote_unconfirmed' ELSE problem END,
            claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                     {"now": now, "id": job_id})
    elif row["state"] in ("sending", "submitted"):
        conn.execute(text("UPDATE owned_jobs SET cancel_requested = 1, updated_at = :now WHERE id = :id"),
                     {"now": now, "id": job_id})
    return get(conn, household_id=household_id, job_id=job_id)


def continue_budget(conn, *, household_id, owner_kind, owner_id, task, now):
    """Grant one more allowance to this owner and task, and resume their budget-stopped jobs only."""
    conn.execute(text("""INSERT INTO owned_job_grants (household_id, owner_kind, owner_id, task, grants)
        VALUES (:h, :k, :o, :t, 1) ON CONFLICT(household_id, owner_kind, owner_id, task)
        DO UPDATE SET grants = grants + 1"""), {"h": household_id, "k": owner_kind, "o": owner_id, "t": task})
    conn.execute(text("""UPDATE owned_jobs SET state = 'queued', problem = NULL, next_due = :now, updated_at = :now
        WHERE household_id = :h AND owner_kind = :k AND owner_id = :o AND task = :t
        AND state = 'needs_attention' AND problem = 'budget_exhausted'"""),
                 {"now": now, "h": household_id, "k": owner_kind, "o": owner_id, "t": task})


def get(conn, *, household_id, job_id):
    row = _one(conn, "SELECT * FROM owned_jobs WHERE id = :id AND household_id = :h", id=job_id, h=household_id)
    return dict(row) if row else None
