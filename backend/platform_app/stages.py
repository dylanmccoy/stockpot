"""Household-scoped stage records: queue, inspect, cancel. The worker owns execution."""

import json
from datetime import datetime, timezone
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from platform_app import selection
from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import StrictModel

# A stage in one of these states still has work owed to it.
ACTIVE = ("pending", "running", "waiting", "submitted")
TASKS = {
    selection.TASK: {"output": selection.OUTPUT_KIND, "versions": selection.VERSIONS},
    selection.NOTES_TASK: {"output": selection.NOTES_OUTPUT_KIND, "versions": selection.NOTES_VERSIONS},
}
# Outlier guards from import.md. A window restarts at each explicit continuation. No row is deleted.
MAX_CALLS = 100
MAX_ATTEMPTS = 4  # one attempt and three retries per task
MAX_ACTIVE_SECONDS = 3600


class Request(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    after: str | None = Field(default=None, max_length=128)
    task: Literal["source-selection", "supplemental-notes"] = selection.TASK
    continue_: bool = Field(default=False, alias="continue")


class Cancel(StrictModel):
    stage_id: str = Field(min_length=1, max_length=128)


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def observe(connection, stage, action, result, choice, actor_id=None):
    """Call on a state transition only: a second record for the same stage and action is refused."""
    record(connection, "internal:stage:" + stage["id"], action, Observation(
        actor_id=actor_id or stage["actor_id"], household_id=stage["household_id"], time=timestamp(),
        action=action, source=stage["import_id"], revision=stage["input_revision"],
        result=result, choice=choice))


def _import(connection, actor, import_id):
    row = one(connection, """SELECT i.id, i.state, i.head_id, s.digest FROM imports i
        JOIN import_sources s ON s.id = i.source_id
        WHERE i.id = :id AND i.household_id = :household""", id=import_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Import not found")
    return row


def _latest(connection, actor, import_id, task):
    return one(connection, """SELECT * FROM import_stages WHERE import_id = :import AND household_id = :household
        AND task = :task ORDER BY rowid DESC LIMIT 1""", **{"import": import_id}, household=actor["household_id"],
               task=task)


def _insert(connection, stage, choice):
    execute(connection, """INSERT INTO import_stages (id, household_id, actor_id, import_id, task, attempt,
        request_key, request_after, client_key, input_digest, input_revision, output_kind, versions, requested, state,
        next_at, created_at, updated_at)
        VALUES (:id, :household_id, :actor_id, :import_id, :task, :attempt, :request_key, :request_after, :client_key,
        :input_digest, :input_revision, :output_kind, :versions, :requested, 'pending', 0,
        :created_at, :created_at)""", **stage)
    observe(connection, stage, "inference.requested", stage["task"], choice)


def queue_check(connection, actor, import_id, provider, *, request_key, choice, previous=None,
                task=selection.TASK, continued=False):
    """Persist the intent to check an import. Nothing is sent here."""
    source = _import(connection, actor, import_id)
    attempt, revision, client_key = 1, source["head_id"], None
    if previous:
        attempt = previous["attempt"] + 1
        if previous["problem"] == "uncertain_submission":
            # The same key lets a queue that supports it return the job it already holds.
            attempt, revision, client_key = previous["attempt"], previous["input_revision"], previous["client_key"]
    evidence = one(connection, "SELECT version FROM import_runs WHERE import_id = :import", **{"import": import_id})
    requested = {"model_policy": provider.model_policy, "priority": provider.priority}
    if previous and task == selection.TASK and json.loads(previous["requested"]).get("context_level") == 1:
        # A retry of a widened check stays widened. The continuation flag never carries over.
        requested["context_level"] = 1
    if continued:
        requested["continued"] = True
    stage = {
        "id": uid(), "household_id": actor["household_id"], "actor_id": actor["id"], "import_id": import_id,
        "task": task, "attempt": attempt, "request_key": request_key,
        "request_after": previous["id"] if previous else None,
        "client_key": client_key or f"{import_id}:{revision}:{task}:{attempt}",
        "input_digest": source["digest"], "input_revision": revision, "output_kind": TASKS[task]["output"],
        "versions": encode({**TASKS[task]["versions"], "preprocessing": evidence["version"]}),
        "requested": encode(requested),
        "created_at": timestamp(),
    }
    _insert(connection, stage, choice)


def expand(connection, stage):
    """Queue the same attempt again with every span. It names the narrow pass it widens, for feedback.

    The expansion never carries a continuation flag.
    """
    requested = json.loads(stage["requested"])
    _insert(connection, {
        "id": uid(), "household_id": stage["household_id"], "actor_id": stage["actor_id"],
        "import_id": stage["import_id"], "task": stage["task"], "attempt": stage["attempt"],
        "request_key": "internal:expand:" + stage["id"], "request_after": stage["id"],
        "client_key": f"{stage['client_key']}:1", "input_digest": stage["input_digest"],
        "input_revision": stage["input_revision"], "output_kind": stage["output_kind"],
        "versions": stage["versions"],
        "requested": encode({"model_policy": requested["model_policy"], "priority": requested["priority"],
                             "context_level": 1}),
        "created_at": timestamp(),
    }, "automatic")


def _chosen(evidence):
    """The candidate the draft was built from, or None when extraction found none."""
    candidates = evidence.get("candidates") or []
    return candidates[evidence.get("selected", 0)] if candidates else None


def _evidence(connection, import_id):
    run = one(connection, "SELECT evidence FROM import_runs WHERE import_id = :import", **{"import": import_id})
    return json.loads(run["evidence"]) if run else {}


def needs_second_opinion(evidence):
    """The chosen deterministic draft is incomplete or conflicts with its metadata."""
    chosen = _chosen(evidence)
    if chosen is None:
        return True
    document = chosen["document"]
    return bool(not document["ingredients"] or not document["steps"] or chosen.get("conflicts"))


def queue_new_import(connection, actor, import_id, provider):
    """Queue the automatic check in the transaction that creates the import, as the policy requires."""
    if provider is None or provider.verification == "disabled":
        return
    if provider.verification == "uncertain":
        if not needs_second_opinion(_evidence(connection, import_id)):
            return
    queue_check(connection, actor, import_id, provider,
                request_key="internal:capture:" + import_id, choice="automatic")


def compare_with_baseline(evidence, result):
    """The answer against the deterministic extraction, by source locator. Both sides come from one import.

    The baseline spans every candidate on the page, because the answer may select lines from any recipe.
    """
    chosen = _chosen(evidence) or {"conflicts": []}
    candidates = evidence.get("candidates") or []
    fields = ("ingredients", "steps")
    baseline = {f: {x["locator"] for c in candidates for x in c.get("locators", [])
                    if x["field"] == f and x.get("role") == "line"} for f in fields}
    answer = {f: {span["locator"] for recipe in result["recipes"] for span in recipe[f]} for f in fields}
    report = {f: {"agreed": sorted(answer[f] & baseline[f]), "model_only": sorted(answer[f] - baseline[f]),
                  "baseline_only": sorted(baseline[f] - answer[f])} for f in fields}
    return {**report, "conflicts": len(chosen.get("conflicts") or [])}


def _sent(row):
    """Whether a submission reached the queue, so that it counts as a call."""
    state = row["state"]
    if state in ("running", "submitted", "complete", "failed"):
        return True
    if state == "skipped":
        return row["problem"] == "expanded"
    if state == "needs_attention":
        return row["problem"] != "limit_reached"
    if state == "cancelled":
        return row["external_id"] is not None
    return False


def usage(connection, household, import_id, task):
    """Guard counts for the current window. An explicit continuation starts a new window."""
    start = one(connection, """SELECT COALESCE(MAX(rowid), 0) AS start FROM import_stages
        WHERE import_id = :import AND household_id = :household AND json_extract(requested, '$.continued') = 1""",
                **{"import": import_id}, household=household)["start"]
    rows = execute(connection, """SELECT * FROM import_stages WHERE import_id = :import
        AND household_id = :household AND rowid >= :start""", **{"import": import_id}, household=household,
                   start=start).mappings().all()
    sent = [row for row in rows if _sent(row)]
    finished = [row for row in sent if row["state"] not in ("running", "submitted")]
    # Queue wait is never counted. An unknown compute time makes the total unknown but does not block.
    measured = [json.loads(row["execution"]).get("compute_seconds") if row["execution"] else None
                for row in finished]
    known = sum(value for value in measured if value is not None)
    return {
        "calls": len(sent),
        "attempts": len({row["attempt"] for row in rows if row["task"] == task}),
        "active_seconds": None if any(value is None for value in measured) else round(known, 3),
        "measured_seconds": known,
    }


def limit_reason(connection, household, import_id, task, *, new_attempt):
    """Why a further submission for this task must stop, or None."""
    window = usage(connection, household, import_id, task)
    if window["calls"] >= MAX_CALLS:
        return f"{MAX_CALLS} queue calls used for this import"
    if window["attempts"] + (1 if new_attempt else 0) > MAX_ATTEMPTS:
        return f"{MAX_ATTEMPTS} attempts used for this check"
    if window["measured_seconds"] >= MAX_ACTIVE_SECONDS:
        return f"{MAX_ACTIVE_SECONDS // 60} minutes of active inference used"
    return None


def request_check(engine, actor, import_id, payload, provider):
    if payload.operation_id.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")
    with write_transaction(engine) as connection:
        source = _import(connection, actor, import_id)
        prior = one(connection, """SELECT import_id, request_after, task, requested FROM import_stages
            WHERE actor_id = :actor AND request_key = :key""", actor=actor["id"], key=payload.operation_id)
        if prior:
            same = (prior["import_id"], prior["request_after"], prior["task"],
                    bool(json.loads(prior["requested"]).get("continued"))) == (
                import_id, payload.after, payload.task, payload.continue_)
            if not same:
                raise HTTPException(409, "Operation key was used for different input")
            return
        if provider is None:
            raise HTTPException(409, "Local AI is not configured")
        if provider.verification == "disabled":
            raise HTTPException(409, "Local AI checks are disabled")
        if source["state"] == "rejected":
            raise HTTPException(409, "This import was rejected")
        previous = _latest(connection, actor, import_id, payload.task)
        if (previous["id"] if previous else None) != payload.after:
            raise HTTPException(409, "The local AI check changed. Reload it.")
        if previous and previous["state"] in ACTIVE:
            raise HTTPException(409, "A local AI check is already running")
        reason = limit_reason(connection, actor["household_id"], import_id, payload.task, new_attempt=True)
        if payload.continue_ and not reason:
            raise HTTPException(409, "Nothing to continue: no inference limit has been reached.")
        if reason and not payload.continue_:
            raise HTTPException(409, f"Inference limit reached: {reason}. Continue to allow more.")
        queue_check(connection, actor, import_id, provider, request_key=payload.operation_id,
                    choice="deliberate", previous=previous, task=payload.task, continued=payload.continue_)


def _cancel(connection, stage, choice, actor_id):
    # An in-flight submission keeps its lease so the returned job id can still be cancelled.
    running = stage["state"] == "running"
    remote = "requested" if stage["external_id"] or running else None
    execute(connection, """UPDATE import_stages SET state = 'cancelled', problem = NULL, detail = NULL,
        remote_cancel = :remote, backoff = 0, next_at = 0, updated_at = :now,
        lease_token = CASE WHEN :running THEN lease_token END,
        lease_until = CASE WHEN :running THEN lease_until END
        WHERE id = :id""", remote=remote, running=running, now=timestamp(), id=stage["id"])
    observe(connection, stage, "inference.cancelled", "cancelled", choice, actor_id)


def cancel_check(engine, actor, import_id, payload):
    with write_transaction(engine) as connection:
        _import(connection, actor, import_id)
        stage = one(connection, """SELECT * FROM import_stages WHERE id = :id AND import_id = :import
            AND household_id = :household""", id=payload.stage_id, **{"import": import_id},
                    household=actor["household_id"])
        if not stage:
            raise HTTPException(404, "Check not found")
        if stage["state"] == "cancelled":
            return
        if stage["state"] not in ACTIVE:
            raise HTTPException(409, "There is nothing to cancel")
        _cancel(connection, stage, "deliberate", actor["id"])


def stop_import(connection, actor, import_id, *, erase=False):
    """A rejected or deleted import gets no more work. Deletion also removes generated text."""
    rows = execute(connection, "SELECT * FROM import_stages WHERE import_id = :import AND household_id = :household",
                   **{"import": import_id}, household=actor["household_id"]).mappings().all()
    for stage in rows:
        if stage["state"] in ACTIVE:
            _cancel(connection, stage, "automatic", actor["id"])
    if erase:
        execute(connection, """UPDATE import_stages SET result = NULL, raw_output = NULL, detail = NULL
            WHERE import_id = :import AND household_id = :household""",
                **{"import": import_id}, household=actor["household_id"])


def _present(stage, source, evidence):
    result = json.loads(stage["result"]) if stage["result"] else None
    return {
        **{key: stage[key] for key in ("id", "task", "attempt", "state", "problem", "detail", "provider_status",
                                       "remote_cancel", "input_digest", "input_revision", "output_kind",
                                       "external_id", "created_at")},
        "versions": json.loads(stage["versions"]),
        "requested": json.loads(stage["requested"]),
        "execution": json.loads(stage["execution"]) if stage["execution"] else {
            "executed_model": None, "reported_model": None, "queue_seconds": None, "compute_seconds": None},
        "result": result,
        "comparison": (compare_with_baseline(evidence, result)
                       if result and stage["task"] == selection.TASK else None),
        "stale": stage["input_revision"] != source["head_id"] or source["state"] != "review",
    }


def read_check(connection, actor, import_id):
    source = _import(connection, actor, import_id)
    evidence = _evidence(connection, import_id)
    rows = execute(connection, """SELECT * FROM import_stages WHERE import_id = :import AND household_id = :household
        ORDER BY rowid DESC""", **{"import": import_id}, household=actor["household_id"]).mappings().all()
    # Everything that is not supplemental is the core check, so a retired task name still shows its state.
    core = [row for row in rows if row["task"] != selection.NOTES_TASK]
    notes = [row for row in rows if row["task"] == selection.NOTES_TASK]
    window = usage(connection, actor["household_id"], import_id, selection.TASK)
    return {
        "stage": _present(core[0], source, evidence) if core else None,
        "attempts": [{key: row[key] for key in ("id", "attempt", "state", "problem")} for row in core],
        "notes": _present(notes[0], source, evidence) if notes else None,
        "guards": {
            "calls": {"used": window["calls"], "limit": MAX_CALLS},
            "attempts": {"used": window["attempts"], "limit": MAX_ATTEMPTS},
            "active_seconds": window["active_seconds"],
            "active_limit_seconds": MAX_ACTIVE_SECONDS,
        },
    }
