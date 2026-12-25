"""Queued evaluation runs on the local queue: create, advance, publish, cancel, resubmit, fail and view.

One case and repetition of a household's run is at the queue at a time. `owned_jobs` owns each job's
state. This module owns the run, its frozen cases and its attempts, and writes nothing else: no import
stage, recipe, observation or learning table.

Every function takes a connection, except `advance`, which the worker calls between queue calls.
"""

from datetime import datetime, timezone
import hashlib
import json
import math
import statistics
import time
from typing import Any, Literal, NotRequired, TypedDict

from fastapi import HTTPException

from platform_app import evaluation, evaluation_workflows as workflows, owned_jobs, owner_work
from platform_app.database import read_transaction, write_transaction
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import one
from platform_app.worker_log import log_failure

OWNER = "evaluation_run"
# A job in one of these still has its own way to finish.
OPEN = ("queued", "sending", "submitted", "uncertain")
FINAL = ("complete", "failed", "cancelled")
UNCERTAIN = "The queue may already hold this request."
ATTEMPT_ERRORS = {
    "uncertain_submission": UNCERTAIN + " It was marked as failed.",
    "remote_failed": "The queue reported that this job failed.",
}
# What the queue must report beside the model name before a model counts as verified.
IDENTITY = {"model_revision": "model revision", "sha256": "file hash"}
RUN_ERRORS = {
    "no_results": "No attempt produced a result.",
    "limit_reached": "The run reached a queue limit.",
    "unknown_task": "This version cannot run this workflow.",
    "internal_error": "The run could not be continued.",
}
_EARLIEST_PENDING = """SELECT p.id FROM evaluation_runs p WHERE p.household_id = r.household_id
    AND p.kind = 'queued' AND p.state = 'pending' ORDER BY p.started_at, p.rowid LIMIT 1"""
# A running run with nothing at the queue or an ended job there, and the next run in an idle household.
_STEPPING = f"""SELECT r.* FROM evaluation_runs r WHERE r.kind = 'queued' AND (
    (r.state = 'running' AND NOT EXISTS (SELECT 1 FROM evaluation_attempts a JOIN owned_jobs j ON j.id = a.job_id
        WHERE a.run_id = r.id AND a.state = 'active' AND j.state IN ('queued', 'sending', 'submitted', 'uncertain')))
    OR (r.state = 'pending' AND r.id = ({_EARLIEST_PENDING})
        AND NOT EXISTS (SELECT 1 FROM evaluation_runs o WHERE o.household_id = r.household_id
            AND o.kind = 'queued' AND o.state = 'running')))
    ORDER BY r.started_at, r.rowid"""


def now():
    return time.time()


def _timestamp(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat()


def _digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def _policy(settings):
    """The model policy as asked for. Only `exact` names a model."""
    return {name: settings[name] for name in ("model_policy", "model") if name in settings}


# --- Creating -----------------------------------------------------------------

def create(connection, actor, *, manifest, cases, settings):
    """A pending run with every case and attempt. `cases` pairs a manifest case with its prepared input."""
    run_id = uid()
    at = now()
    execute(connection, """INSERT INTO evaluation_runs (id, household_id, actor_id, kind, manifest_id, baseline,
        manifest, settings, started_at, state) VALUES (:id, :household, :actor, 'queued', :manifest_id, :workflow,
        :manifest, :settings, :started, 'pending')""", id=run_id, household=actor["household_id"],
        actor=actor["id"], manifest_id=manifest["manifest_id"], workflow=settings["workflow"],
        manifest=encode(manifest), settings=encode(settings), started=_timestamp(at))
    for case, prepared in cases:
        input_sha = case["input_sha256"]
        frozen = encode({
            "run_id": run_id, "actor": actor["id"], "case_id": case["id"], "split": case["split"],
            "source_family": case["source_family"], "input_sha256": input_sha,
            **{name: value for name, value in prepared.items() if name != "blocked"}})
        request = encode({
            "input_sha256": input_sha, **_policy(settings),
            **{name: prepared.get(name) for name in ("messages", "expected", "draft", "versions")}})
        execute(connection, """INSERT INTO evaluation_cases (run_id, case_id, frozen, digest, request_digest, blocked)
            VALUES (:run, :case, :frozen, :digest, :request, :blocked)""", run=run_id, case=case["id"],
            frozen=frozen, digest=_digest(frozen), request=_digest(request), blocked=prepared["blocked"])
    position = 0
    for repetition in range(1, settings["repetitions"] + 1):
        for case, _ in cases:
            position += 1
            execute(connection, """INSERT INTO evaluation_attempts (id, run_id, case_id, repetition, position, state)
                VALUES (:id, :run, :case, :repetition, :position, 'pending')""", id=uid(), run=run_id,
                case=case["id"], repetition=repetition, position=position)
    return run_id


# --- Moving a run on ------------------------------------------------------------

def advance(engine, at, _provider=None):
    """Settle ended jobs and queue the next attempt. Makes no queue call. A run froze its own provider settings."""
    with read_transaction(engine) as connection:
        if not one(connection, _STEPPING):
            return
    with write_transaction(engine) as connection:
        for run in execute(connection, _STEPPING).mappings().all():
            try:
                with connection.begin_nested():
                    _step(connection, run, at)
            except Exception:
                log_failure("Evaluation run %s could not continue", run["id"])
                _close_attempts(connection, run["household_id"], run["id"], at)
                _end(connection, run["id"], "failed", "internal_error", at)


def _end(connection, run_id, state, error, at):
    execute(connection, """UPDATE evaluation_runs SET state = :state, error_code = :error, finished_at = :at
        WHERE id = :id AND state IN ('pending', 'running')""",
        state=state, error=error, at=_timestamp(at), id=run_id)


def _settle(connection, attempt_id, state, at, *, result=None, source=None, code=None, detail=None):
    execute(connection, """UPDATE evaluation_attempts SET state = :state, result = :result, source_id = :source,
        error_code = :code, error_detail = :detail, finished_at = :at WHERE id = :id""",
        state=state, result=result, source=source, code=code, detail=detail, at=_timestamp(at), id=attempt_id)


def _close_attempts(connection, household_id, run_id, at):
    """Cancel what has not finished. A job already at the queue is asked to stop."""
    for attempt in execute(connection, """SELECT id, job_id FROM evaluation_attempts
            WHERE run_id = :run AND state IN ('pending', 'active')""", run=run_id).mappings().all():
        _settle(connection, attempt["id"], "cancelled", at)
        if attempt["job_id"]:
            owned_jobs.cancel(connection, household_id=household_id, job_id=attempt["job_id"], now=at)


def _step(connection, run, at):
    run_id, household = run["id"], run["household_id"]
    if run["state"] == "pending":
        execute(connection, "UPDATE evaluation_runs SET state = 'running' WHERE id = :id", id=run_id)
    active = one(connection, "SELECT id, job_id FROM evaluation_attempts WHERE run_id = :run AND state = 'active'",
                 run=run_id)
    if active:
        job = owned_jobs.get(connection, household_id=household, job_id=active["job_id"])
        if job is None:
            raise LookupError("The job of an active attempt is gone.")
        if job["state"] in OPEN:
            return
        # A published job settles its attempt in the same transaction, so `complete` here is a fault.
        code = job["problem"] or {"superseded": "owner_changed", "complete": "internal_error"}.get(
            job["state"], "remote_failed")
        _settle(connection, active["id"], "failed", at, code=code, detail=job["detail"])
        if job["state"] == "needs_attention":
            _close_attempts(connection, household, run_id, at)
            _end(connection, run_id, "failed",
                 "limit_reached" if code == "budget_exhausted" else "unknown_task", at)
            return
    settings = json.loads(run["settings"])
    pending = execute(connection, """SELECT a.id, a.position, c.frozen, c.digest, c.request_digest, c.blocked
        FROM evaluation_attempts a JOIN evaluation_cases c ON c.run_id = a.run_id AND c.case_id = a.case_id
        WHERE a.run_id = :run AND a.state = 'pending' ORDER BY a.position""", run=run_id).mappings().all()
    for attempt in pending:
        if attempt["blocked"]:
            _settle(connection, attempt["id"], "failed", at, code="not_sendable", detail=attempt["blocked"])
            continue
        source = None if settings["uncached"] else _saved_answer(connection, household, attempt["request_digest"])
        if source:
            _settle(connection, attempt["id"], "complete", at, source=source)
            continue
        job = owned_jobs.enqueue(
            connection, household_id=household, owner_kind=OWNER, owner_id=run_id,
            input_version=attempt["position"], input_digest=attempt["digest"], task=settings["workflow"],
            frozen_input=attempt["frozen"], now=at,
            requested={**_policy(settings), "priority": settings["priority"]})
        execute(connection, "UPDATE evaluation_attempts SET state = 'active', job_id = :job WHERE id = :id",
                job=job["id"], id=attempt["id"])
        return
    done = one(connection, "SELECT 1 FROM evaluation_attempts WHERE run_id = :run AND state = 'complete'",
               run=run_id)
    _end(connection, run_id, "complete" if done else "failed", None if done else "no_results", at)


def _saved_answer(connection, household_id, request_digest):
    """The household's earliest original answer to the same request under the same rules."""
    found = one(connection, """SELECT a.id FROM evaluation_cases c
        JOIN evaluation_attempts a ON a.run_id = c.run_id AND a.case_id = c.case_id
        JOIN evaluation_runs r ON r.id = c.run_id
        WHERE c.request_digest = :digest AND r.household_id = :household AND a.state = 'complete'
        AND a.source_id IS NULL ORDER BY a.finished_at, a.rowid LIMIT 1""",
        digest=request_digest, household=household_id)
    return found["id"] if found else None


# --- The owner handler ----------------------------------------------------------

def _owned(connection, job):
    """Refuse a job whose run or input is not what was frozen. Superseded once the attempt has ended."""
    attempt = one(connection, """SELECT a.id, a.state, r.state AS run_state, r.household_id, c.digest
        FROM evaluation_attempts a JOIN evaluation_runs r ON r.id = a.run_id
        JOIN evaluation_cases c ON c.run_id = a.run_id AND c.case_id = a.case_id
        WHERE a.job_id = :job AND r.id = :run AND r.household_id = :household""",
        job=job["id"], run=job["owner_id"], household=job["household_id"])
    if not attempt or not _digest(job["frozen_input"]) == job["input_digest"] == attempt["digest"]:
        raise owner_work.Refused("This request does not belong to the evaluation run.")
    if not one(connection, "SELECT 1 FROM users WHERE id = :actor AND household_id = :household",
               actor=json.loads(job["frozen_input"])["actor"], household=job["household_id"]):
        raise owner_work.Refused("The person who started this run is no longer in the household.")
    if attempt["run_state"] != "running" or attempt["state"] != "active":
        raise owner_work.Superseded("The run no longer waits for this answer.")
    return attempt["id"]


def load(connection, job):
    _owned(connection, job)
    return json.loads(job["frozen_input"])["messages"]


def validate(job, answer):
    """The frozen input decides alone. A rejected answer is a result, so this never raises `Invalid`."""
    return workflows.judge(json.loads(job["frozen_input"]), answer)


def apply(connection, job, result):
    attempt_id = _owned(connection, job)
    rejected = result["outcome"] == "rejected"
    _settle(connection, attempt_id, "failed" if rejected else "complete", now(), result=encode(result),
            code="invalid_result" if rejected else None, detail=result["reason"])


def _group(job):
    """The queue groups the jobs of one run without learning its ID."""
    return _digest(f"{OWNER}/{job['owner_id']}")[:32]


owner_work.HANDLERS[OWNER] = owner_work.Handler(
    tasks=frozenset(workflows.WORKFLOWS), load=load, validate=validate, apply=apply, advance=advance, group=_group)


# --- Decisions ------------------------------------------------------------------

def run_row(connection, actor, run_id):
    row = one(connection, "SELECT * FROM evaluation_runs WHERE id = :id AND household_id = :household",
              id=run_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Evaluation run not found")
    return row


def cancel(connection, actor, run_id):
    row = run_row(connection, actor, run_id)
    if row["kind"] != "queued" or row["state"] not in ("pending", "running"):
        raise HTTPException(409, {"message": "This run has already ended" if row["kind"] == "queued"
                                  else "Only a live run can be cancelled", "state": row["state"]})
    at = now()
    _close_attempts(connection, actor["household_id"], run_id, at)
    _end(connection, run_id, "cancelled", None, at)
    return {"run_id": run_id, "state": "cancelled"}


def _uncertain_job(connection, actor, run_id, attempt_id):
    """The job of an attempt that waits for someone to say whether its request arrived."""
    run = run_row(connection, actor, run_id)
    attempt = one(connection, "SELECT * FROM evaluation_attempts WHERE id = :id AND run_id = :run",
                  id=attempt_id, run=run_id)
    if not attempt:
        raise HTTPException(404, "Attempt not found in this run")
    job = attempt["job_id"] and owned_jobs.get(connection, household_id=actor["household_id"], job_id=attempt["job_id"])
    if run["state"] != "running" or attempt["state"] != "active" or not job or job["state"] != "uncertain":
        raise HTTPException(409, "This attempt is not waiting for a decision")
    return job["id"]


def resubmit(connection, actor, run_id, attempt_id):
    job_id = _uncertain_job(connection, actor, run_id, attempt_id)
    owned_jobs.retry_uncertain(connection, household_id=actor["household_id"], job_id=job_id, now=now())
    return {"run_id": run_id, "attempt_id": attempt_id, "state": "active"}


def fail(connection, actor, run_id, attempt_id):
    job_id, at = _uncertain_job(connection, actor, run_id, attempt_id), now()
    owned_jobs.cancel(connection, household_id=actor["household_id"], job_id=job_id, now=at)
    _settle(connection, attempt_id, "failed", at, code="uncertain_submission")
    return {"run_id": run_id, "attempt_id": attempt_id, "state": "failed"}


# --- Reading --------------------------------------------------------------------

# What `view` replies. These only document: a reply is sent as it was made, and nothing checks it against them
# but tests/test_platform_u17a.py. A part that no screen reads is `dict[str, Any]`.
class CodedMessage(TypedDict):
    code: str
    message: str


class LiveSettings(TypedDict):
    workflow: str
    repetitions: int
    uncached: bool
    model_policy: Literal["default", "auto", "exact"]


class AttemptCounts(TypedDict):
    total: int
    pending: int
    active: int
    complete: int
    failed: int
    cancelled: int


class UncertainAttempt(TypedDict):
    attempt_id: str
    case_id: str
    repetition: int
    message: str


class RequestMessage(TypedDict):
    role: str
    content: str


class FrozenCase(TypedDict):
    id: str
    blocked: str | None
    independent: int
    consistency: Literal["same", "changed", "not_measured"]
    split: str
    input_sha256: str
    versions: dict[str, str]
    messages: list[RequestMessage]
    candidates: list[dict[str, Any]]


class LocatorSides(TypedDict):
    agreed: list[int]
    model_only: list[int]
    baseline_only: list[int]


class DraftReview(TypedDict):
    ingredients: LocatorSides
    steps: LocatorSides
    conflicts: int


class AnswerSource(TypedDict):
    run_id: str
    attempt_id: str


class AttemptJob(TypedDict):
    job_id: str
    state: Literal["queued", "sending", "submitted", "uncertain", "needs_attention", "complete", "failed", "cancelled",
                   "superseded"]
    done: bool
    cancelling: bool
    problem: str | None
    reason: str | None
    remote_id: str | None
    calls: int


class RunAttempt(TypedDict):
    id: str
    case_id: str
    repetition: int
    state: Literal["pending", "active", "complete", "failed", "cancelled"]
    outcome: Literal["answered", "abstained", "rejected"] | None
    raw: str | None
    output: dict[str, Any] | None
    review: DraftReview | None
    score: evaluation.RecipeScore | None
    error: CodedMessage | None
    cached_from: AnswerSource | None
    job: AttemptJob | None
    identity: dict[str, Any] | None
    active_seconds: float | None
    queue_seconds: float | None


class TimeSpread(TypedDict):
    known: int
    unknown: int
    median: float | None
    p95: float | None


class RunMeasurements(TypedDict):
    independent: int
    calls: int
    failures: int
    active: TimeSpread
    queue: TimeSpread


class RequestedModel(TypedDict):
    model_policy: Literal["default", "auto", "exact"]
    model: NotRequired[str]
    priority: int


class ExactVerdict(TypedDict):
    supported: bool
    reasons: list[CodedMessage]


class ModelIdentity(TypedDict):
    requested: RequestedModel
    reported_models: list[str]
    fingerprints: list[str]
    executed_model: str | None
    model_revision: str | None
    sha256: str | None
    exact: ExactVerdict


class QueuedRun(TypedDict):
    settings: LiveSettings
    progress: AttemptCounts
    attention: UncertainAttempt | None
    cases: list[FrozenCase]
    attempts: list[RunAttempt]
    measurements: RunMeasurements
    identity: ModelIdentity
    splits: list[dict[str, dict[str, Any]]]



def _attempts(connection, run_id):
    """Each attempt with its frozen case, its job and, for a saved answer, the original."""
    return execute(connection, """SELECT a.*, j.state AS job_state, j.problem AS job_problem,
        j.detail AS job_detail, j.cancel_requested, j.remote_id, j.calls, j.requested, j.execution,
        c.frozen, s.result AS source_result, s.run_id AS source_run
        FROM evaluation_attempts a
        JOIN evaluation_cases c ON c.run_id = a.run_id AND c.case_id = a.case_id
        LEFT JOIN owned_jobs j ON j.id = a.job_id
        LEFT JOIN evaluation_attempts s ON s.id = a.source_id
        WHERE a.run_id = :run ORDER BY a.position""", run=run_id).mappings().all()


def _result(row):
    stored = row["result"] or row["source_result"]
    return json.loads(stored) if stored else None


def _error(row):
    code = row["error_code"]
    if code is None:
        return None
    return {"code": code, "message": row["error_detail"] or ATTEMPT_ERRORS.get(code, "This attempt failed.")}


def _execution(row):
    return json.loads(row["execution"]) if row["execution"] else {}


def _attempt_view(row):
    result, execution = _result(row), _execution(row)
    job = claimed = None
    if row["job_id"]:
        job = {**owned_jobs.describe({"id": row["job_id"], "state": row["job_state"], "problem": row["job_problem"],
                                      "detail": row["job_detail"], "cancel_requested": row["cancel_requested"]}),
               "remote_id": row["remote_id"], "calls": row["calls"]}
        claimed = {"requested": json.loads(row["requested"]) if row["requested"] else None,
                    **{name: execution.get(name) for name in
                       ("reported_model", "fingerprint", "model_revision", "sha256", "executed_model")}}
    return {
        "id": row["id"], "case_id": row["case_id"], "repetition": row["repetition"], "state": row["state"],
        **{name: result and result[name] for name in ("outcome", "raw", "output", "review", "score")},
        "error": _error(row),
        "cached_from": row["source_id"] and {"run_id": row["source_run"], "attempt_id": row["source_id"]},
        "job": job, "identity": claimed,
        "active_seconds": execution.get("compute_seconds") if row["job_state"] == "complete" else None,
        "queue_seconds": execution.get("queue_seconds") if row["job_state"] == "complete" else None,
    }


def consistency(results):
    if len(results) < 2:
        return "not_measured"
    said = {encode({name: result[name] for name in ("outcome", "output", "review")}) for result in results}
    return "same" if len(said) == 1 else "changed"


def spread(values):
    """Median and nearest-rank p95 of the known values, with how many are missing."""
    known = sorted(value for value in values if value is not None)
    return {"known": len(known), "unknown": len(values) - len(known),
            "median": round(statistics.median(known), 3) if known else None,
            "p95": known[math.ceil(0.95 * len(known)) - 1] if known else None}


def _measurements(attempts):
    independent = [row for row in attempts if row["result"]]
    timed = [_execution(row) for row in independent if row["job_state"] == "complete"]
    return {
        "independent": len(independent),
        "calls": sum(row["calls"] or 0 for row in attempts),
        "failures": sum(row["state"] == "failed" for row in attempts),
        "active": spread([execution.get("compute_seconds") for execution in timed]),
        "queue": spread([execution.get("queue_seconds") for execution in timed]),
    }


def identity(settings, attempts):
    """What was asked for beside what the queue reports.

    The model is verified when an exact run names it and every request reports that name, one revision
    and one file hash. This is the queue's own report. A saved answer and a page without text sent nothing.
    """
    sent = [_execution(row) for row in attempts if row["job_id"]]
    reported = {name: sorted({execution[name] for execution in sent if execution.get(name)})
                for name in ("reported_model", "fingerprint", *IDENTITY)}
    asked, aliases = settings.get("model"), reported["reported_model"]
    missing = [words for name, words in (("reported_model", "model name"), *IDENTITY.items())
               if not all(execution.get(name) for execution in sent)]
    reasons = []

    def refuse(code, message):
        reasons.append({"code": code, "message": message})

    if settings["model_policy"] != "exact":
        refuse("not_exact", "This run did not ask for one exact model.")
    if (any(row["job_problem"] == "model_substituted" for row in attempts)
            or asked and any(alias != asked for alias in aliases)):
        refuse("model_substituted", "The queue ran a different model than the one selected.")
    if not sent:
        refuse("identity_missing", "This run sent no request that could report a model.")
    elif missing:
        refuse("identity_missing", f"At least one request reported no {_either(missing)}.")
    for name, code, words in (("reported_model", "mixed_models", "model"),
                              ("model_revision", "revision_changed", "model revision"),
                              ("sha256", "fingerprint_changed", "model file")):
        if len(reported[name]) > 1:
            refuse(code, f"The queue reported more than one {words}.")
    verified = not reasons
    return {"requested": {**_policy(settings), "priority": settings["priority"]},
            "reported_models": aliases, "fingerprints": reported["fingerprint"],
            "executed_model": asked if verified else None,
            **{name: reported[name][0] if verified else None for name in IDENTITY},
            "exact": {"supported": verified, "reasons": reasons}}


def _either(words):
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " or " + words[-1]


def passes(connection, run_id, repetitions):
    """One scorable case list for each pass, in the shape the offline replay reports."""
    attempts = _attempts(connection, run_id)
    ordered = []
    for repetition in range(1, repetitions + 1):
        cases = []
        for row in attempts:
            if row["repetition"] != repetition:
                continue
            frozen, result, error = json.loads(row["frozen"]), _result(row), _error(row)
            cases.append({
                "id": row["case_id"], "split": frozen["split"], "source_family": frozen["source_family"],
                "input_sha256": frozen["input_sha256"], "elapsed_ms": None,
                "error": error["message"] if error else None, "score": result and result["score"],
                "checks": evaluation.CHECKS,
                "answer": result and {"workflow": frozen["workflow"],
                                      **{name: result[name] for name in ("outcome", "output", "review")}},
            })
        ordered.append(cases)
    return ordered


def evidence(connection, row):
    """What a finished run can prove about its model. Holds the expected recipes, so no reply may return it whole."""
    settings, attempts = json.loads(row["settings"]), _attempts(connection, row["id"])
    executions = {attempt["id"]: _execution(attempt) for attempt in attempts}
    cases = []
    for case in execute(connection, "SELECT * FROM evaluation_cases WHERE run_id = :run ORDER BY rowid",
                        run=row["id"]).mappings():
        frozen = json.loads(case["frozen"])
        cases.append({"id": case["case_id"], "blocked": case["blocked"],
                      **{name: frozen[name] for name in ("split", "source_family", "expected")}})
    return {
        "requested_model": settings.get("model"), "identity": identity(settings, attempts), "cases": cases,
        "attempts": [{
            **{name: attempt[name] for name in ("id", "case_id", "repetition", "state", "error_code")},
            "sent": attempt["job_id"] is not None, "saved": attempt["source_id"] is not None,
            "calls": attempt["calls"] or 0, "completed": attempt["job_state"] == "complete",
            "result": json.loads(attempt["result"]) if attempt["result"] else None,
            "runtime_build": executions[attempt["id"]].get("runtime_build"),
            "active_seconds": executions[attempt["id"]].get("compute_seconds"),
            "queue_seconds": executions[attempt["id"]].get("queue_seconds"),
        } for attempt in attempts],
    }


def view(connection, row):
    """The queued part of a run, computed from rows that no longer change once they have ended."""
    settings = json.loads(row["settings"])
    attempts = _attempts(connection, row["id"])
    cases = []
    for case in execute(connection, "SELECT * FROM evaluation_cases WHERE run_id = :run ORDER BY rowid",
                        run=row["id"]).mappings().all():
        frozen = json.loads(case["frozen"])
        answers = [json.loads(a["result"]) for a in attempts
                   if a["case_id"] == case["case_id"] and a["result"]]
        cases.append({
            "id": case["case_id"], "blocked": case["blocked"], "independent": len(answers),
            "consistency": consistency(answers),
            **{name: frozen[name] for name in
               ("split", "input_sha256", "versions", "messages", "candidates")},
        })
    attention = next(({"attempt_id": a["id"], "case_id": a["case_id"], "repetition": a["repetition"],
                       "message": UNCERTAIN} for a in attempts
                      if a["state"] == "active" and a["job_state"] == "uncertain"), None)
    splits = [{split: evaluation.aggregate_split([case for case in scored if case["split"] == split])
               for split in evaluation.ALLOWED_SPLITS}
              for scored in passes(connection, row["id"], settings["repetitions"])]
    return {
        "settings": {name: settings[name] for name in ("workflow", "repetitions", "uncached", "model_policy")},
        "progress": {"total": len(attempts), **{state: sum(a["state"] == state for a in attempts)
                                                for state in ("pending", "active", *FINAL)}},
        "attention": attention,
        "cases": cases,
        "attempts": [_attempt_view(a) for a in attempts],
        "measurements": _measurements(attempts),
        "identity": identity(settings, attempts),
        "splits": splits,
    }


def run_error(connection, row):
    code = row["error_code"]
    if code is None:
        return None
    message = RUN_ERRORS[code]
    if code == "limit_reached":
        # The stopped job says which limit it was.
        stopped = one(connection, """SELECT error_detail FROM evaluation_attempts
            WHERE run_id = :run AND error_code = 'budget_exhausted'""", run=row["id"])
        message = (stopped and stopped["error_detail"]) or message
    return {"code": code, "message": message}
