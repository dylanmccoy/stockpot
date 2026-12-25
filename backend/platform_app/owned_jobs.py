"""Durable owner-scoped jobs: enqueue, claim, acknowledge, renew, cancel and guarded completion.

Every function takes a connection from `write_transaction` (mutations) or
`read_transaction` (reads) and never opens a transaction or calls a provider.
A claim is committed before dispatch. Tokens are checked against lease expiry,
owner version and cancellation before any result is published.

Calls and measured active time are capped per owner, retries per task. Counters
live on each job row. A continuation raises one exhausted limit for one owner and
task, and never touches another.
"""

import hashlib
import json
import math

from sqlalchemy import text

from platform_app.persistence import encode, storable, uid

LEASE_SECONDS = 120
CALL_LIMIT = 100
RETRY_LIMIT = 3
ACTIVE_LIMIT_SECONDS = 3600.0
RAW_LIMIT = 20_000  # characters kept of any answer, here, by an import check and by an evaluation run
SWEEP_PROBLEM = "lost_acknowledgement"
LOSS_LIMIT = 3  # claims of one local job that may run out
RUNNING = ("queued", "sending", "submitted")  # states that move on without anyone acting
STOPPABLE = (*RUNNING, "uncertain", "needs_attention")  # the others have ended
ENDED = ("completed", "failed", "cancelled")  # what the queue calls a finished job

# Local jobs run in the app itself and never reach the queue, so the worker leaves them alone. See "Local jobs" below.
_FOR_THE_QUEUE = "owner_kind <> 'import_link'"
# A job that the app queued by itself says so beside its frozen policy. It waits until nothing else needs the queue.
_BY_ITSELF = "json_extract(requested, '$.automatic') IS NOT NULL"
_QUEUE_NEEDED = f"""(EXISTS (SELECT 1 FROM owned_jobs WHERE {_FOR_THE_QUEUE} AND (state IN ('sending', 'submitted')
        OR (state = 'queued' AND NOT {_BY_ITSELF})))
    OR EXISTS (SELECT 1 FROM import_stages WHERE state IN ('queued', 'sending', 'submitted')))"""
# An acknowledged job whose task has no handler here waits, unless only its cancellation is left.
_CLAIMABLE = f"""SELECT * FROM owned_jobs
    WHERE {_FOR_THE_QUEUE} AND next_due <= :now AND (claim_expires IS NULL OR claim_expires <= :now)
    AND ((state = 'queued' AND NOT ({_BY_ITSELF} AND {_QUEUE_NEEDED})) OR (state = 'submitted' AND (cancel_requested = 1 OR :registered IS NULL
        OR EXISTS (SELECT 1 FROM json_each(:registered) WHERE json_extract(value, '$[0]') = owner_kind
                   AND json_extract(value, '$[1]') = task))))
    ORDER BY next_due, rowid LIMIT 1"""
_ABANDONED = f"SELECT 1 FROM owned_jobs WHERE {_FOR_THE_QUEUE} AND state = 'sending' AND claim_expires <= :now LIMIT 1"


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


def _allowance(conn, limit, default, *, household_id, owner_kind, owner_id, task):
    row = _one(conn, """SELECT MAX(allowance) AS allowance FROM owned_job_grants WHERE household_id = :h
        AND owner_kind = :k AND owner_id = :o AND task = :t AND extends = :limit""",
               h=household_id, k=owner_kind, o=owner_id, t=task, limit=limit)
    return max(default, row["allowance"] or 0)


def budget(conn, *, household_id, owner_kind, owner_id, task):
    """Usage and limits that apply to the next submission of one task.

    Calls and active time add up over every task of the owner. Retries count for this task.
    `active_seconds` is None while any part of it is unknown. `measured_seconds` is the known part.
    """
    owner = dict(household_id=household_id, owner_kind=owner_kind, owner_id=owner_id)
    totals = _one(conn, """SELECT COALESCE(SUM(calls), 0) AS calls, COALESCE(SUM(active_seconds), 0.0) AS active,
        COALESCE(MAX(active_unknown), 0) AS unknown,
        COALESCE(SUM(CASE WHEN attempt > 1 AND task = :t THEN 1 ELSE 0 END), 0) AS retries FROM owned_jobs
        WHERE household_id = :h AND owner_kind = :k AND owner_id = :o""",
                  h=household_id, k=owner_kind, o=owner_id, t=task)
    grants = _one(conn, """SELECT count(*) AS n FROM owned_job_grants WHERE household_id = :h AND owner_kind = :k
        AND owner_id = :o AND task = :t""", h=household_id, k=owner_kind, o=owner_id, t=task)["n"]
    call_limit = int(_allowance(conn, "calls", CALL_LIMIT, **owner, task=task))
    active_limit = _allowance(conn, "active_time", ACTIVE_LIMIT_SECONDS, **owner, task=task)
    reached = [limit for limit, stop in (("calls", totals["calls"] >= call_limit),
                                         ("active_time", totals["active"] >= active_limit)) if stop]
    return {"calls": totals["calls"], "call_limit": call_limit, "retries": totals["retries"],
            "active_seconds": None if totals["unknown"] else totals["active"],
            "measured_seconds": totals["active"], "active_limit_seconds": active_limit,
            "grants": grants, "reached": reached, "exhausted": bool(reached)}


def latest(conn, *, household_id, owner_kind, owner_id):
    """The newest attempt at the newest version, in any state, or None."""
    return _one(conn, """SELECT * FROM owned_jobs WHERE household_id = :h AND owner_kind = :k AND owner_id = :o
        ORDER BY input_version DESC, attempt DESC LIMIT 1""", h=household_id, k=owner_kind, o=owner_id)


def retries_left(conn, *, household_id, owner_kind, owner_id, task):
    used = budget(conn, household_id=household_id, owner_kind=owner_kind, owner_id=owner_id, task=task)["retries"]
    return max(RETRY_LIMIT - used, 0)


def describe(job):
    """A job as every reply shows it, from the API conventions. The caller adds its own fields."""
    running = job["state"] in RUNNING
    return {"job_id": job["id"], "state": job["state"], "done": not running,
            "cancelling": running and bool(job["cancel_requested"]),
            "problem": job["problem"], "reason": job["detail"]}


def enqueue(conn, *, household_id, owner_kind, owner_id, input_version, input_digest, task, frozen_input,
            now, attempt=1, requested=None):
    """One row per key. Repeating the key returns that row. A newer version supersedes older live rows.

    `requested` freezes the model policy and priority now, in place of the worker's at the first submission. With
    `automatic` in it too, the job is sent only while no person's job and no import check needs the queue.
    """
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
        conn.execute(text("""UPDATE owned_jobs SET cancel_requested = 1, next_due = :now, backoff = 0,
            updated_at = :now WHERE household_id = :h AND owner_kind = :k AND owner_id = :o AND input_version < :v
            AND state IN ('sending', 'submitted')"""), params)

    job_id = uid()
    conn.execute(text("""INSERT INTO owned_jobs (id, household_id, owner_kind, owner_id, input_version,
        input_digest, task, attempt, frozen_input, requested, state, next_due, cancel_requested, calls,
        active_seconds, created_at, updated_at) VALUES (:id, :h, :k, :o, :v, :d, :t, :a, :f, :r, 'queued', :now,
        0, 0, 0, :now, :now)"""), {**key, "id": job_id, "f": frozen_input, "now": now,
                                   "r": None if requested is None else encode(requested)})
    return dict(_row(conn, job_id))


def _limit_detail(usage):
    used = {"calls": f"{usage['call_limit']} queue calls",
            "active_time": f"{usage['active_limit_seconds'] / 60:g} minutes of measured active time"}
    return "Limit reached: " + " and ".join(used[limit] for limit in usage["reached"]) + "."


def due(conn, *, now, registered=None):
    """Whether `claim` has anything to do. A read, so an idle worker takes no write lock."""
    return bool(_one(conn, _ABANDONED, now=now)
                or _one(conn, _CLAIMABLE, now=now, registered=_encoded(registered)))


def _encoded(registered):
    return None if registered is None else encode(sorted(registered))


def claim(conn, *, now, lease_seconds=LEASE_SECONDS, registered=None):
    """Claim the next due job for dispatch, or poll an acknowledged one. Commit before sending.

    `registered` holds the (owner kind, task) pairs with a handler. None accepts every task.
    An expired `sending` lease is never resubmitted. It becomes `uncertain` until an explicit retry.
    """
    conn.execute(text(f"""UPDATE owned_jobs SET state = CASE WHEN cancel_requested = 1 THEN 'cancelled'
        ELSE 'uncertain' END, problem = CASE WHEN cancel_requested = 1 THEN 'remote_unconfirmed' ELSE :problem END,
        active_unknown = 1, claim_token = NULL, claim_expires = NULL, updated_at = :now
        WHERE {_FOR_THE_QUEUE} AND state = 'sending' AND claim_expires <= :now"""),
                 {"problem": SWEEP_PROBLEM, "now": now})
    while True:
        row = _one(conn, _CLAIMABLE, now=now, registered=_encoded(registered))
        if row is None:
            return None
        if row["state"] == "submitted":
            kind, state, calls = ("cancel" if row["cancel_requested"] else "poll"), "submitted", row["calls"]
        else:
            kind, state, calls = "submit", "sending", row["calls"] + 1
            stop = None
            if registered is not None and (row["owner_kind"], row["task"]) not in registered:
                stop = ("unknown_task", "This version has no handler for the task.")
            else:
                usage = budget(conn, household_id=row["household_id"], owner_kind=row["owner_kind"],
                               owner_id=row["owner_id"], task=row["task"])
                if usage["exhausted"]:
                    stop = ("budget_exhausted", _limit_detail(usage))
            if stop:
                conn.execute(text("""UPDATE owned_jobs SET state = 'needs_attention', problem = :problem,
                    detail = :detail, updated_at = :now WHERE id = :id"""),
                             {"problem": stop[0], "detail": stop[1], "now": now, "id": row["id"]})
                continue
        conn.execute(text("""UPDATE owned_jobs SET state = :state, claim_token = :token, claim_expires = :expires,
            calls = :calls, updated_at = :now WHERE id = :id"""),
                     {"state": state, "token": uid(), "expires": now + lease_seconds, "calls": calls,
                      "now": now, "id": row["id"]})
        return {**_row(conn, row["id"]), "kind": kind}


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


def held(conn, *, household_id, token, now):
    """The job as it is now, if this claim still owns it. Otherwise StaleClaim or NotFound."""
    return dict(_live(conn, token, now, household_id))


def renew(conn, *, household_id, token, now, lease_seconds=LEASE_SECONDS):
    row = _live(conn, token, now, household_id)
    conn.execute(text("UPDATE owned_jobs SET claim_expires = :expires, updated_at = :now WHERE id = :id"),
                 {"expires": now + lease_seconds, "now": now, "id": row["id"]})


def request(conn, *, household_id, token, now, requested):
    """Freeze the model policy and priority with the first submission. A resubmission repeats them."""
    row = _live(conn, token, now, household_id)
    if row["state"] != "sending":
        raise StaleClaim("Only a submission in flight carries a request.")
    if row["requested"] is None:
        conn.execute(text("UPDATE owned_jobs SET requested = :r, updated_at = :now WHERE id = :id"),
                     {"r": encode(requested), "now": now, "id": row["id"]})
        return requested
    return json.loads(row["requested"])


def prompt_hash(messages):
    """The name of these exact messages. Equal messages have equal hashes, whatever job sends them."""
    return hashlib.sha256(json.dumps(messages, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def bounded(answer):
    """The part of an answer to store, and 1 if more came, else 0."""
    return storable(answer[:RAW_LIMIT]), int(len(answer) > RAW_LIMIT)


def record_prompt(conn, *, household_id, token, now, messages):
    """Name the exact messages about to be sent.

    It commits with the claim: written after the call, it could come back to a job forgotten meanwhile.
    """
    row = _live(conn, token, now, household_id)
    if row["state"] != "sending":
        raise StaleClaim("Only a submission in flight carries a prompt.")
    conn.execute(text("UPDATE owned_jobs SET prompt_sha256 = :sha256, updated_at = :now WHERE id = :id"),
                 {"sha256": prompt_hash(messages), "now": now, "id": row["id"]})


def acknowledge(conn, *, household_id, token, remote_id, now, next_due=None):
    """The queue accepted the submission. Store its ID so a restart polls it instead of resubmitting.

    A cancellation requested meanwhile is due at once.
    """
    row = _live(conn, token, now, household_id)
    if row["state"] != "sending":
        raise StaleClaim("Only a submission in flight can be acknowledged.")
    later = now if next_due is None or row["cancel_requested"] else next_due
    conn.execute(text("""UPDATE owned_jobs SET state = 'submitted', remote_id = :remote, claim_token = NULL,
        claim_expires = NULL, problem = NULL, detail = NULL, backoff = 0, next_due = :due, updated_at = :now
        WHERE id = :id"""), {"remote": remote_id, "due": later, "now": now, "id": row["id"]})


def _earlier_doubt(calls):
    """The problem of a cancelled attempt that holds nothing new at the queue, given its earlier calls.

    Only a lost acknowledgement leaves a counted call behind, and that submission may still be running.
    """
    return "uncertain_submission" if calls else None


def not_sent(conn, *, household_id, token, now, next_due, earlier_prompt):
    """Nothing reached the queue. Give the call back and try again later, or finish a cancelled send.

    `earlier_prompt` is the hash the job had before this claim. A forgotten job has none to get back.
    """
    row = _live(conn, token, now, household_id)
    if row["state"] != "sending":
        raise StaleClaim("Only a submission in flight can be returned.")
    conn.execute(text("""UPDATE owned_jobs SET prompt_sha256 = :earlier
        WHERE id = :id AND prompt_sha256 IS NOT NULL"""), {"earlier": earlier_prompt, "id": row["id"]})
    if row["cancel_requested"]:
        _finish(conn, row, "cancelled", _earlier_doubt(row["calls"] - 1), now, unsent=True)
        return
    conn.execute(text("""UPDATE owned_jobs SET state = 'queued', problem = 'queue_unreachable', calls = calls - 1,
        backoff = backoff + 1, next_due = :due, claim_token = NULL, claim_expires = NULL, updated_at = :now
        WHERE id = :id"""), {"due": next_due, "now": now, "id": row["id"]})


def _finish(conn, row, state, problem, now, *, detail=None, result=None, unsent=False, unknown=False):
    """Drop the claim and store an outcome. `unsent` gives back the call its claim counted.

    A remote job that ends here without a final report may have run for any length of time.
    """
    unknown = unknown or (row["state"] == "submitted" and row["provider_status"] not in ENDED)
    conn.execute(text("""UPDATE owned_jobs SET state = :state, problem = :problem, detail = :detail,
        result = :result, calls = calls - :unsent, active_unknown = MAX(active_unknown, :unknown),
        claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                 {"state": state, "problem": problem, "detail": detail, "result": result, "unsent": int(unsent),
                  "unknown": int(unknown), "now": now, "id": row["id"]})


def uncertain(conn, *, household_id, token, now):
    """The submission may or may not have reached the queue. It waits for an explicit decision."""
    row = _live(conn, token, now, household_id)
    if row["state"] != "sending":
        raise StaleClaim("Only a submission in flight can become uncertain.")
    if row["cancel_requested"]:
        # A cancelled send has no retry path: it finishes here rather than waiting unclaimed.
        _finish(conn, row, "cancelled", "remote_unconfirmed", now, unknown=True)
    else:
        _finish(conn, row, "uncertain", "uncertain_submission", now, unknown=True)


def release(conn, *, household_id, token, now, next_due, problem=None, detail=None):
    """Return an acknowledged job's claim until its next poll or cancel. Never applies to a submission."""
    row = _live(conn, token, now, household_id)
    if row["state"] != "submitted":
        raise StaleClaim("Only a poll or a cancel can be released.")
    conn.execute(text("""UPDATE owned_jobs SET claim_token = NULL, claim_expires = NULL, next_due = :due,
        backoff = backoff + 1, problem = :problem, detail = :detail, updated_at = :now WHERE id = :id"""),
                 {"due": next_due, "problem": problem, "detail": detail, "now": now, "id": row["id"]})


def record_active(conn, *, household_id, token, now, seconds):
    """Add measured active compute. The caller measures it. Lease time is never charged."""
    if not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or seconds < 0:
        raise ValueError("Active seconds must be a finite, non-negative measurement.")
    row = _live(conn, token, now, household_id)
    conn.execute(text("UPDATE owned_jobs SET active_seconds = active_seconds + :s, updated_at = :now WHERE id = :id"),
                 {"s": seconds, "now": now, "id": row["id"]})


def record_report(conn, *, household_id, token, now, status, execution):
    """Keep what the queue says about the job and charge its measured time once, when it has ended.

    A job seen running and then queued again was preempted. Its start and finish then span an
    interruption, so its active time is unknown. So is the time of a job that ended without both.
    """
    row = _live(conn, token, now, household_id)
    if row["state"] != "submitted":
        raise StaleClaim("Only an acknowledged job has a report.")
    ended = status in ENDED
    interrupted = bool(row["interrupted"]) or (row["provider_status"] == "running" and status == "queued")
    seconds = execution["compute_seconds"]
    if interrupted or (seconds is not None and seconds < 0):
        seconds = None
    conn.execute(text("""UPDATE owned_jobs SET provider_status = :status, interrupted = :interrupted,
        execution = :execution, active_unknown = MAX(active_unknown, :unknown), updated_at = :now
        WHERE id = :id"""),
                 {"status": status, "interrupted": int(interrupted), "now": now, "id": row["id"],
                  "execution": encode({**execution, "compute_seconds": seconds}),
                  "unknown": int(ended and seconds is None)})
    if ended and seconds is not None:
        record_active(conn, household_id=household_id, token=token, now=now, seconds=seconds)


def keep_answer(conn, *, household_id, token, now, answer):
    """Keep what the model said, for scoring later. A cancelled, replaced or forgotten job keeps nothing.

    It can hold household wording, so no reply, export or log may include it.
    """
    row = _live(conn, token, now, household_id)
    if row["state"] != "submitted" or row["cancel_requested"]:
        raise StaleClaim("Only a job that still waits for its answer keeps it.")
    stored, cut = bounded(answer)
    conn.execute(text("""UPDATE owned_jobs SET answer = :answer, answer_cut = :cut, updated_at = :now
        WHERE id = :id"""), {"answer": stored, "cut": cut, "now": now, "id": row["id"]})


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
        _finish(conn, row, "cancelled", "finished_after_cancel", now)
        return "cancelled"
    _finish(conn, row, "complete", None, now, result=encode(result))
    return "published"


def record_cancelled(conn, *, household_id, token, now, problem="remote_cancelled"):
    """End an attempt whose cancellation was requested. A final state, also for a superseded attempt.

    `problem` says how it ended: `remote_cancelled` when the queue confirmed it, `remote_unconfirmed`
    when the queue would not, `finished_after_cancel` when the remote job ended first. None means the
    queue refused this submission, which leaves only the doubt about an earlier one.
    """
    row = _live(conn, token, now, household_id)
    if row["state"] not in ("sending", "submitted") or not row["cancel_requested"]:
        raise StaleClaim("Only a requested cancellation can be recorded.")
    _finish(conn, row, "cancelled", problem or _earlier_doubt(row["calls"] - 1), now)


def record_failed(conn, *, household_id, token, now, detail, problem="remote_failed", unsent=False):
    """End the current attempt without a result. A final state. `unsent` when nothing left this process."""
    row = _live(conn, token, now, household_id)
    current = _current_version(conn, row["household_id"], row["owner_kind"], row["owner_id"])
    if row["cancel_requested"] or row["input_version"] != current:
        raise StaleClaim("A cancelled or superseded attempt cannot fail. Record its cancellation.")
    _finish(conn, row, "failed", problem, now, detail=detail, unsent=unsent)


def record_superseded(conn, *, household_id, token, now, detail, unsent=False):
    """End an attempt whose owner record moved on without a newer job. It publishes nothing."""
    row = _live(conn, token, now, household_id)
    _finish(conn, row, "superseded", "owner_changed", now, detail=detail, unsent=unsent)


def feedback(conn, job):
    """Why the previous attempt's answer was rejected, for the next request, or None."""
    row = _one(conn, """SELECT detail FROM owned_jobs WHERE household_id = :h AND owner_kind = :k AND owner_id = :o
        AND input_version = :v AND input_digest = :d AND task = :t AND attempt = :a
        AND problem = 'invalid_result'""", h=job["household_id"], k=job["owner_kind"], o=job["owner_id"],
               v=job["input_version"], d=job["input_digest"], t=job["task"], a=job["attempt"] - 1)
    return row["detail"] if row else None


def retry_uncertain(conn, *, household_id, job_id, now):
    """Explicit same-attempt retry. The next dispatch counts toward calls."""
    row = _one(conn, "SELECT * FROM owned_jobs WHERE id = :id AND household_id = :h",
               id=job_id, h=household_id)
    if row is None:
        raise NotFound("No such job.")
    if row["state"] != "uncertain" or row["remote_id"] is not None or row["cancel_requested"]:
        raise Conflict("Only an uncertain submission without a remote ID can be retried.")
    conn.execute(text("""UPDATE owned_jobs SET state = 'queued', problem = NULL, backoff = 0, next_due = :now,
        updated_at = :now WHERE id = :id"""), {"now": now, "id": job_id})


def waits_by_itself(job):
    """Whether this job was queued by the app itself and nothing has been sent for it yet."""
    return job["state"] == "queued" and "automatic" in json.loads(job["requested"] or "{}")


def adopt(conn, *, household_id, owner_kind, owner_id, now):
    """A person asked for this owner's work now, so its unsent job waits behind nothing more."""
    conn.execute(text(f"""UPDATE owned_jobs SET requested = json_remove(requested, '$.automatic'), updated_at = :now
        WHERE household_id = :h AND owner_kind = :k AND owner_id = :o AND {_BY_ITSELF}
        AND state IN ('queued', 'uncertain', 'needs_attention')"""),
                 {"h": household_id, "k": owner_kind, "o": owner_id, "now": now})


def cancel(conn, *, household_id, job_id, now):
    """Stop queued work now. Work already at the queue keeps `cancel_requested` for remote cancellation."""
    row = _one(conn, "SELECT * FROM owned_jobs WHERE id = :id AND household_id = :h", id=job_id, h=household_id)
    if row is None:
        raise NotFound("No such job.")
    if row["state"] in ("queued", "uncertain", "needs_attention"):
        conn.execute(text("""UPDATE owned_jobs SET state = 'cancelled', cancel_requested = 1,
            problem = CASE WHEN state = 'uncertain' THEN 'remote_unconfirmed' ELSE COALESCE(:doubt, problem) END,
            claim_token = NULL, claim_expires = NULL, updated_at = :now WHERE id = :id"""),
                     {"doubt": _earlier_doubt(row["calls"]), "now": now, "id": job_id})
    elif row["state"] in ("sending", "submitted"):
        conn.execute(text("""UPDATE owned_jobs SET cancel_requested = 1, next_due = :now, backoff = 0,
            updated_at = :now WHERE id = :id"""), {"now": now, "id": job_id})
    return get(conn, household_id=household_id, job_id=job_id)


def stop(conn, *, household_id, owner_kind, owner_id, now):
    """Cancel every unfinished job of one owner."""
    rows = conn.execute(text("""SELECT id, state FROM owned_jobs WHERE household_id = :h AND owner_kind = :k
        AND owner_id = :o"""), {"h": household_id, "k": owner_kind, "o": owner_id}).mappings().all()
    for row in rows:
        if row["state"] in STOPPABLE:
            cancel(conn, household_id=household_id, job_id=row["id"], now=now)


def continue_budget(conn, *, household_id, owner_kind, owner_id, task, limit, operation_id, now):
    """Raise one exhausted limit for this owner and task, and resume its budget-stopped jobs only.

    `limit` is `calls` or `active_time`. The new allowance is counted from the owner's total now.
    Repeating an operation ID returns the first result and raises nothing. Spent retries stay spent.
    """
    if limit not in ("calls", "active_time"):
        raise ValueError("A continuation extends calls or active_time.")
    if not operation_id:
        raise ValueError("A continuation needs an operation ID.")
    asked = {"owner_kind": owner_kind, "owner_id": owner_id, "task": task, "extends": limit}
    saved = _one(conn, "SELECT * FROM owned_job_grants WHERE household_id = :h AND operation_id = :op",
                 h=household_id, op=operation_id)
    if saved:
        if any(saved[name] != value for name, value in asked.items()):
            raise Conflict("This operation ID was already used for a different continuation.")
        return dict(saved)
    usage = budget(conn, household_id=household_id, owner_kind=owner_kind, owner_id=owner_id, task=task)
    if limit not in usage["reached"]:
        raise Conflict("Nothing to continue: this limit has not been reached.")
    allowance = float(usage["calls"] + CALL_LIMIT if limit == "calls"
                      else usage["measured_seconds"] + ACTIVE_LIMIT_SECONDS)
    grant = {"household_id": household_id, "operation_id": operation_id, **asked, "allowance": allowance,
             "created_at": now}
    conn.execute(text("""INSERT INTO owned_job_grants (household_id, operation_id, owner_kind, owner_id, task,
        extends, allowance, created_at) VALUES (:household_id, :operation_id, :owner_kind, :owner_id, :task,
        :extends, :allowance, :created_at)"""), grant)
    conn.execute(text("""UPDATE owned_jobs SET state = 'queued', problem = NULL, detail = NULL, next_due = :now,
        updated_at = :now WHERE household_id = :h AND owner_kind = :k AND owner_id = :o AND task = :t
        AND state = 'needs_attention' AND problem = 'budget_exhausted'"""),
                 {"now": now, "h": household_id, "k": owner_kind, "o": owner_id, "t": task})
    return grant


def forget(conn, *, household_id, owner_kind, owner_id, now):
    """Remove the wording an owner's jobs carry, when the owner record is removed for good.

    A job at the queue keeps its row, blank and asked to cancel, so the worker can still end it. The
    cancellation also keeps its late answer out.
    """
    owner = {"h": household_id, "k": owner_kind, "o": owner_id, "now": now}
    matches = "household_id = :h AND owner_kind = :k AND owner_id = :o"
    conn.execute(text(f"""UPDATE owned_jobs SET cancel_requested = 1, frozen_input = '', detail = NULL,
        prompt_sha256 = NULL, answer = NULL, answer_cut = 0, next_due = :now, backoff = 0, updated_at = :now
        WHERE {matches} AND state IN ('sending', 'submitted')"""),
                 owner)
    conn.execute(text(f"DELETE FROM owned_jobs WHERE {matches} AND state NOT IN ('sending', 'submitted')"), owner)


def get(conn, *, household_id, job_id):
    row = _one(conn, "SELECT * FROM owned_jobs WHERE id = :id AND household_id = :h", id=job_id, h=household_id)
    return dict(row) if row else None


# --- Local jobs ----------------------------------------------------------------
#
# Work that the app does itself, so nothing is submitted, acknowledged or polled. `queued` waits, `sending` runs
# under a claim, and `calls` counts the claims. A claim that ran out is given again, because a local job may run
# twice as long as only one result is kept. A new local kind goes in `_FOR_THE_QUEUE` too.


def next_local(conn, *, owner_kind):
    """When the next unfinished job can be claimed, 0 for now, or None without one. A read, so waiting takes no write
    lock. A waiting job is due whatever its times say, because the clock can be set back."""
    return _one(conn, """SELECT MIN(CASE state WHEN 'queued' THEN 0 ELSE claim_expires END) AS at FROM owned_jobs
        WHERE owner_kind = :k AND state IN ('queued', 'sending')""", k=owner_kind)["at"]


def release_lost(conn, *, owner_kind, now, detail):
    """Give back the jobs whose claim ran out. Returns those that failed, because it was their last."""
    lost = {"k": owner_kind, "now": now, "limit": LOSS_LIMIT}
    where = "owner_kind = :k AND state = 'sending' AND claim_expires <= :now"
    conn.execute(text(f"""UPDATE owned_jobs SET state = 'queued', claim_token = NULL, claim_expires = NULL,
        updated_at = :now WHERE {where} AND calls < :limit"""), lost)
    failed = [dict(row) for row in conn.execute(text(f"SELECT * FROM owned_jobs WHERE {where}"), lost).mappings()]
    for row in failed:
        _finish(conn, row, "failed", "interrupted", now, detail=detail)
    return failed


def claim_local(conn, *, owner_kind, now, lease_seconds=LEASE_SECONDS):
    """Claim the job that has waited longest, or None. Commit before starting it."""
    row = _one(conn, """SELECT id FROM owned_jobs WHERE owner_kind = :k AND state = 'queued'
        ORDER BY next_due, rowid LIMIT 1""", k=owner_kind)
    if row is None:
        return None
    conn.execute(text("""UPDATE owned_jobs SET state = 'sending', claim_token = :token, claim_expires = :expires,
        calls = calls + 1, updated_at = :now WHERE id = :id"""),
                 {"token": uid(), "expires": now + lease_seconds, "now": now, "id": row["id"]})
    return dict(_row(conn, row["id"]))


def finish_local(conn, *, household_id, token, now, state, problem=None, detail=None, result=None):
    """Store how a claimed local job ended. Raises StaleClaim once the claim ran out or the job was removed."""
    _finish(conn, _live(conn, token, now, household_id), state, problem, now, detail=detail,
            result=None if result is None else encode(result))


def wait_for_answer(conn, *, job_id, now, problem, result):
    """Hold a job that nobody has claimed until a person answers what `result` asks."""
    _finish(conn, _row(conn, job_id), "needs_attention", problem, now, result=encode(result))


def blank_input(conn, *, household_id, owner_kind, owner_id):
    """Erase what every job of one owner was given."""
    conn.execute(text("""UPDATE owned_jobs SET frozen_input = '' WHERE household_id = :h AND owner_kind = :k
        AND owner_id = :o"""), {"h": household_id, "k": owner_kind, "o": owner_id})


def remove_local(conn, *, household_id, owner_kind, owner_id):
    """Delete the jobs of one owner. One that is running loses its claim and so can store nothing."""
    conn.execute(text("DELETE FROM owned_jobs WHERE household_id = :h AND owner_kind = :k AND owner_id = :o"),
                 {"h": household_id, "k": owner_kind, "o": owner_id})


def local_owners(conn, *, household_id, owner_kind):
    """Every owner with a job, the newest first, with when its first job was queued."""
    return [dict(row) for row in conn.execute(text("""SELECT owner_id, MIN(created_at) AS started FROM owned_jobs
        WHERE household_id = :h AND owner_kind = :k GROUP BY owner_id ORDER BY MIN(rowid) DESC"""),
                                              {"h": household_id, "k": owner_kind}).mappings()]


def started(conn, *, household_id, owner_kind, owner_id):
    """When the first job of one owner was queued."""
    return _one(conn, """SELECT MIN(created_at) AS at FROM owned_jobs WHERE household_id = :h AND owner_kind = :k
        AND owner_id = :o""", h=household_id, k=owner_kind, o=owner_id)["at"]


def forget_finished(conn, *, household_id, owner_kind, before):
    """Delete the jobs of each owner whose work was done by then."""
    conn.execute(text("""DELETE FROM owned_jobs WHERE household_id = :h AND owner_kind = :k AND owner_id IN (
        SELECT owner_id FROM owned_jobs WHERE household_id = :h AND owner_kind = :k AND state = 'complete'
        AND updated_at <= :before)"""), {"h": household_id, "k": owner_kind, "before": before})
