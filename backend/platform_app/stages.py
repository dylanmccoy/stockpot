"""Household-scoped stage records: queue, inspect, cancel. The worker owns execution."""

import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Literal, TypedDict

from fastapi import HTTPException
from pydantic import Field

from platform_app import import_decisions, import_limits, operations, owned_jobs, selection
from platform_app.contracts import StrictModel
from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

# A stage in one of these states still has work owed to it.
TASKS = {
    selection.TASK: {"output": selection.OUTPUT_KIND, "versions": selection.VERSIONS},
    selection.NOTES_TASK: {"output": selection.NOTES_OUTPUT_KIND, "versions": selection.NOTES_VERSIONS},
}
# Outlier guards from import.md. Only a confirmed extension raises one. No row is deleted.
MAX_CALLS = 100
MAX_ATTEMPTS = 4  # one attempt and three retries per task
MAX_ACTIVE_SECONDS = 3600


class Request(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    job_id: str | None = Field(default=None, max_length=128)
    task: Literal["source-selection", "supplemental-notes"] = selection.TASK
    continue_: bool = Field(default=False, alias="continue")
    budget: Literal["calls", "active_seconds"] | None = None


class Cancel(StrictModel):
    job_id: str = Field(min_length=1, max_length=128)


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


def latest(connection, actor, import_id, task):
    return one(connection, """SELECT * FROM import_stages WHERE import_id = :import AND household_id = :household
        AND task = :task ORDER BY rowid DESC LIMIT 1""", **{"import": import_id}, household=actor["household_id"],
               task=task)


def finished(connection, actor, import_id):
    """The answer of the latest local AI check of the page that finished, or None."""
    row = one(connection, """SELECT result FROM import_stages WHERE import_id = :import AND household_id = :household
        AND task = :task AND state = 'complete' AND result IS NOT NULL ORDER BY rowid DESC LIMIT 1""",
              **{"import": import_id}, household=actor["household_id"], task=selection.TASK)
    return json.loads(row["result"]) if row else None


def _evidence(connection, import_id):
    run = one(connection, "SELECT evidence FROM import_runs WHERE import_id = :import", **{"import": import_id})
    return json.loads(run["evidence"]) if run else {}


def budget_of(evidence, import_id):
    """A regeneration proposal shares the calls and time of the import it came from."""
    return (evidence.get("regeneration") or {}).get("budget_import_id") or import_id


def versions_of(evidence, task):
    return {**TASKS[task]["versions"], "preprocessing": evidence.get("version")}


def digest_of(source_digest, evidence, task):
    return import_decisions.input_digest(source_digest, evidence, task, versions_of(evidence, task))


def defaults():
    """Read at call time, so an installation or a test can change a limit."""
    return {"calls": MAX_CALLS, "active_seconds": MAX_ACTIVE_SECONDS}


def _insert(connection, stage, choice):
    execute(connection, """INSERT INTO import_stages (id, household_id, actor_id, import_id, task, attempt,
        request_key, request_after, client_key, input_digest, input_revision, output_kind, versions, requested, state,
        next_at, created_at, updated_at, budget_import_id, lineage_id, stage_digest, scope)
        VALUES (:id, :household_id, :actor_id, :import_id, :task, :attempt, :request_key, :request_after, :client_key,
        :input_digest, :input_revision, :output_kind, :versions, :requested, 'queued', 0,
        :created_at, :created_at, :budget_import_id, :lineage_id, :stage_digest, :scope)""", **stage)
    observe(connection, stage, "inference.requested", stage["task"], choice)


def plan(connection, actor, import_id, task, previous, *, regenerate=False):
    """What the next request for one task would be: its attempt, client key, retry lineage and scope.

    Nothing is written. A request that never reached the queue, or may have, is sent again
    under the same attempt and key. An invalid answer is retried for its invalid fields only.
    """
    source = _import(connection, actor, import_id)
    evidence = _evidence(connection, import_id)
    stage_digest = digest_of(source["digest"], evidence, task)
    # The last row, when it was asked about exactly these inputs.
    same = previous if previous and previous["stage_digest"] == stage_digest else None
    open_ = same if same and same["state"] != "complete" else None
    attempt = previous["attempt"] + 1 if previous else 1
    revision, client_key, scope = source["head_id"], None, None
    lineage = open_["lineage_id"] if open_ else None
    if regenerate:
        scope = import_decisions.card_scope(evidence, task)
    elif same and same["problem"] in ("uncertain_submission", "limit_reached"):
        # The same key lets a queue that supports it return the job it already holds.
        attempt, revision, client_key = same["attempt"], same["input_revision"], same["client_key"]
        scope = json.loads(same["scope"])
    elif open_ and open_["problem"] == "invalid_result":
        scope = import_decisions.retry_scope(
            evidence, task, json.loads(open_["scope"]), raw_output=open_["raw_output"],
            decisions=json.loads(open_["decisions"]) if open_["decisions"] else None)
    elif open_:
        scope = json.loads(open_["scope"])
    elif same and json.loads(same["scope"])["card"] is not None:
        # More work after a finished card check asks about that card again, never the whole page.
        scope = import_decisions.card_scope(evidence, task)
    return {
        "attempt": attempt, "input_revision": revision, "lineage_id": lineage,
        "client_key": client_key or f"{import_id}:{revision}:{task}:{attempt}",
        "scope": scope or import_decisions.page_scope(), "stage_digest": stage_digest,
        "input_digest": source["digest"], "versions": versions_of(evidence, task),
        "budget_import_id": budget_of(evidence, import_id),
    }


def queue_check(connection, actor, import_id, provider, *, request_key, choice, previous=None,
                task=selection.TASK, continued=False, planned=None):
    """Persist the intent to check an import. Nothing is sent here."""
    planned = planned or plan(connection, actor, import_id, task, previous)
    requested = {"model_policy": provider.model_policy, "priority": provider.priority}
    if planned["scope"]["level"] and task == selection.TASK:
        # A retry of a widened check stays widened. The continuation flag never carries over.
        requested["context_level"] = 1
    if continued:
        requested["continued"] = True
    identity = uid()
    stage = {
        **planned, "id": identity, "household_id": actor["household_id"], "actor_id": actor["id"],
        "import_id": import_id, "task": task, "request_key": request_key,
        "request_after": previous["id"] if previous else None, "output_kind": TASKS[task]["output"],
        "lineage_id": planned["lineage_id"] or identity, "versions": encode(planned["versions"]),
        "scope": encode(planned["scope"]), "requested": encode(requested), "created_at": timestamp(),
    }
    _insert(connection, stage, choice)
    return identity


def expand(connection, stage, scope):
    """Queue the same attempt again with a wider scope. It names the narrow pass it widens, for feedback.

    The expansion never carries a continuation flag.
    """
    requested = json.loads(stage["requested"])
    _insert(connection, {
        "id": uid(), "request_key": "internal:expand:" + stage["id"], "request_after": stage["id"],
        "client_key": f"{stage['client_key']}:1", "scope": encode(scope),
        "requested": encode({"model_policy": requested["model_policy"], "priority": requested["priority"],
                             "context_level": 1}),
        "created_at": timestamp(),
        **{key: stage[key] for key in ("household_id", "actor_id", "import_id", "task", "attempt", "input_digest",
                                       "input_revision", "output_kind", "versions", "budget_import_id",
                                       "lineage_id", "stage_digest")},
    }, "automatic")


def needs_second_opinion(evidence):
    """The chosen deterministic draft is incomplete or conflicts with its metadata."""
    chosen = import_decisions.chosen(evidence)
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


def compare_with_baseline(evidence, result, card=None):
    """The answer against the deterministic extraction, by source locator. Both sides come from one import.

    The baseline spans every candidate on the page, because a page answer may select lines from any recipe.
    A card answer is compared with its own card only.
    """
    chosen = import_decisions.chosen(evidence) or {"conflicts": []}
    candidates = evidence.get("candidates") or []
    if card is not None:
        candidates = [chosen]
    fields = ("ingredients", "steps")
    baseline = {f: {x["locator"] for c in candidates for x in c.get("locators", [])
                    if x["field"] == f and x.get("role") == "line"} for f in fields}
    answer = {f: {span["locator"] for recipe in result["recipes"] for span in recipe[f]} for f in fields}
    report = {f: {"agreed": sorted(answer[f] & baseline[f]), "model_only": sorted(answer[f] - baseline[f]),
                  "baseline_only": sorted(baseline[f] - answer[f])} for f in fields}
    return {**report, "conflicts": len(chosen.get("conflicts") or [])}


def _window(connection, household, budget_import_id, task, lineage_id):
    return (import_limits.usage(connection, household, budget_import_id, lineage_id),
            import_limits.limits(connection, household, budget_import_id, task, defaults()))


def _refusal(window, allowed, attempt):
    """Why a submission of this attempt must stop, or None. Attempts are never extended."""
    spent = import_limits.exhausted(window, allowed)
    if "calls" in spent:
        return import_limits.describe("calls", allowed)
    if len(window["attempts"] | {attempt}) > MAX_ATTEMPTS:
        return f"{MAX_ATTEMPTS} attempts used for this check"
    return import_limits.describe(spent[0], allowed) if spent else None


def limit_message(reason):
    advice = "Retries cannot be extended" if "attempts" in reason else "Continue to allow more"
    return f"Inference limit reached: {reason}. {advice}."


def limit_reason(connection, stage):
    """Why a queued or planned request must stop, or None."""
    window, allowed = _window(connection, stage["household_id"], stage["budget_import_id"], stage["task"],
                              stage["lineage_id"])
    return _refusal(window, allowed, stage["attempt"])


def _extend(connection, actor, import_id, payload, planned, fingerprint):
    """Store one confirmed extension of one exhausted budget. Returns why work must still stop, or None."""
    stage = {**planned, "household_id": actor["household_id"], "task": payload.task}
    window, allowed = _window(connection, actor["household_id"], planned["budget_import_id"], payload.task,
                              planned["lineage_id"])
    spent = import_limits.exhausted(window, allowed)
    budget = payload.budget or (spent[0] if len(spent) == 1 else None)
    if not spent or (budget and budget not in spent):
        reason = _refusal(window, allowed, planned["attempt"])
        if reason and not spent:
            raise HTTPException(409, f"Inference limit reached: {reason}. Retries cannot be extended.")
        raise HTTPException(409, "Nothing to continue: that inference limit has not been reached.")
    if not budget:
        reasons = " and ".join(import_limits.describe(item, allowed) for item in spent)
        raise HTTPException(409, f"Inference limit reached: {reasons}. Choose which budget to extend.")
    used = window["calls"] if budget == "calls" else window["measured_seconds"]
    import_limits.grant(
        connection, id=uid(), household_id=actor["household_id"], budget_import_id=planned["budget_import_id"],
        import_id=import_id, task=payload.task, budget=budget, allowance=used + defaults()[budget],
        actor_id=actor["id"], operation_id=payload.operation_id, after=payload.job_id, payload_hash=fingerprint,
        created_at=timestamp())
    record(connection, payload.operation_id, "inference.extended", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
        action="inference.extended",
        source=import_id, revision=planned["input_revision"], result=budget, choice="deliberate"))
    return limit_reason(connection, stage)


def request_check(engine, actor, import_id, payload, provider):
    operations.client_key(payload.operation_id)
    fingerprint = hashlib.sha256(encode([import_id, payload.job_id, payload.task, payload.continue_,
                                         payload.budget]).encode()).hexdigest()
    with write_transaction(engine) as connection:
        source = _import(connection, actor, import_id)
        recorded = import_limits.granted(connection, actor["id"], payload.operation_id)
        if recorded:
            if recorded != fingerprint:
                raise refuse(409, "key_reused", "Idempotency key was used for different input")
            return
        prior = one(connection, """SELECT import_id, request_after, task, requested FROM import_stages
            WHERE actor_id = :actor AND request_key = :key""", actor=actor["id"], key=payload.operation_id)
        if prior:
            same = (prior["import_id"], prior["request_after"], prior["task"],
                    bool(json.loads(prior["requested"]).get("continued"))) == (
                import_id, payload.job_id, payload.task, payload.continue_)
            # An extension records its own fingerprint, so a request without one never named a budget.
            if not same or payload.budget:
                raise refuse(409, "key_reused", "Idempotency key was used for different input")
            return
        if provider is None:
            raise HTTPException(409, "Local AI is not configured")
        if provider.verification == "disabled":
            raise HTTPException(409, "Local AI checks are disabled")
        if source["state"] == "rejected":
            raise refuse(409, "already_closed", "This import was rejected")
        previous = latest(connection, actor, import_id, payload.task)
        current = previous["id"] if previous else None
        if current != payload.job_id:
            raise stale_edit("import_task_changed", "The local AI check changed. Reload it.", current_job_id=current)
        if previous and previous["state"] in owned_jobs.RUNNING:
            raise HTTPException(409, "A local AI check is already running")
        planned = plan(connection, actor, import_id, payload.task, previous)
        if payload.continue_:
            if _extend(connection, actor, import_id, payload, planned, fingerprint):
                return
        else:
            if payload.budget:
                raise HTTPException(422, "A budget is named only with a continuation")
            reason = limit_reason(connection, {**planned, "household_id": actor["household_id"],
                                               "task": payload.task})
            if reason:
                raise HTTPException(409, limit_message(reason))
        queue_check(connection, actor, import_id, provider, request_key=payload.operation_id,
                    # The extension above is the one deliberate event of a continuation.
                    choice="automatic" if payload.continue_ else "deliberate", previous=previous,
                    task=payload.task, continued=payload.continue_, planned=planned)


def _cancel(connection, stage, choice, actor_id):
    # An in-flight submission keeps its lease so the returned job id can still be cancelled.
    sending = stage["state"] == "sending"
    remote = "requested" if stage["external_id"] or sending else None
    execute(connection, """UPDATE import_stages SET state = 'cancelled', problem = NULL, detail = NULL,
        remote_cancel = :remote, backoff = 0, next_at = 0, updated_at = :now,
        active_complete = CASE WHEN :remote IS NULL THEN active_complete ELSE 0 END,
        lease_token = CASE WHEN :sending THEN lease_token END,
        lease_until = CASE WHEN :sending THEN lease_until END
        WHERE id = :id""", remote=remote, sending=sending, now=timestamp(), id=stage["id"])
    observe(connection, stage, "inference.cancelled", "cancelled", choice, actor_id)


def cancel_check(engine, actor, import_id, payload):
    with write_transaction(engine) as connection:
        _import(connection, actor, import_id)
        stage = one(connection, """SELECT * FROM import_stages WHERE id = :id AND import_id = :import
            AND household_id = :household""", id=payload.job_id, **{"import": import_id},
                    household=actor["household_id"])
        if not stage:
            raise HTTPException(404, "Check not found")
        if stage["state"] == "cancelled":
            return
        if stage["state"] not in owned_jobs.RUNNING:
            raise HTTPException(409, "There is nothing to cancel")
        _cancel(connection, stage, "deliberate", actor["id"])


def stop_import(connection, actor, import_id, *, erase=False):
    """A rejected or deleted import gets no more work. Deletion also removes generated text."""
    rows = execute(connection, "SELECT * FROM import_stages WHERE import_id = :import AND household_id = :household",
                   **{"import": import_id}, household=actor["household_id"]).mappings().all()
    for stage in rows:
        if stage["state"] in owned_jobs.RUNNING:
            _cancel(connection, stage, "automatic", actor["id"])
    if erase:
        execute(connection, """UPDATE import_stages SET result = NULL, raw_output = NULL, raw_output_cut = 0,
            prompt_sha256 = NULL, detail = NULL, scope = NULL, decisions = NULL WHERE import_id = :import AND household_id = :household""",
                **{"import": import_id}, household=actor["household_id"])


def describe(stage):
    """A check in the shape every background job shares. A cancelled check waits for the queue to answer."""
    cancelling = stage["remote_cancel"] == "requested"
    job = owned_jobs.describe({**stage, "cancel_requested": cancelling})
    ended = {"confirmed": "remote_cancelled", "unconfirmed": "remote_unconfirmed"}.get(stage["remote_cancel"])
    return {**job, "done": job["done"] and not cancelling, "cancelling": cancelling,
            "problem": job["problem"] or ended}


def present(stage, source, evidence):
    result = json.loads(stage["result"]) if stage["result"] else None
    scope = json.loads(stage["scope"]) if stage["scope"] else import_decisions.page_scope()
    decisions = json.loads(stage["decisions"]) if stage["decisions"] else None
    spans = evidence.get("spans") or []
    if result is None and stage["task"] == selection.TASK and scope["card"] is not None:
        # A stopped or failed card check still shows the fields that were validated.
        held = {**scope["kept"], **{field: state["locators"] for field, state in (decisions or {}).items()
                                    if state["state"] == "selected"}}
        result = import_decisions.recipe_result(spans, held) if held else None
    comparison = (compare_with_baseline(evidence, result, scope["card"])
                  if result and stage["task"] == selection.TASK else None)
    named = {locator for field in ("ingredients", "steps") for side in (comparison or {}).get(field, {}).values()
             for locator in side}
    return {
        **describe(stage),
        **{key: stage[key] for key in ("task", "attempt", "provider_status", "input_digest", "output_kind",
                                       "external_id", "created_at")},
        "input_draft_id": stage["input_revision"], "task_digest": stage["stage_digest"],
        "card": scope["card"],
        "versions": json.loads(stage["versions"]),
        "requested": json.loads(stage["requested"]),
        "execution": json.loads(stage["execution"]) if stage["execution"] else {
            "executed_model": None, "reported_model": None, "queue_seconds": None, "compute_seconds": None},
        "result": result,
        "decisions": decisions,
        "comparison": comparison,
        "comparison_spans": [{"locator": s["locator"], "text": s["text"]} for s in spans if s["locator"] in named],
        "stale": stage["input_revision"] != source["head_id"] or source["state"] != "review",
        "input_changed": stage["stage_digest"] != digest_of(source["digest"], evidence, stage["task"])
        if stage["task"] in TASKS else False,
    }


def _guards(connection, household, budget_import_id, task, row):
    window, allowed = _window(connection, household, budget_import_id, task, row["lineage_id"] if row else None)
    return {
        "calls": {"used": window["calls"], "limit": int(allowed["calls"])},
        "attempts": {"used": len(window["attempts"]), "limit": MAX_ATTEMPTS},
        "active_seconds": window["active_seconds"],
        "active_limit_seconds": int(allowed["active_seconds"]),
        "measured_seconds": window["measured_seconds"],
        "exhausted": import_limits.exhausted(window, allowed),
        "extension": {budget: defaults()[budget] for budget in import_limits.BUDGETS},
    }


def _skip_reason(evidence, provider):
    """Why an import has no core check, when the application chose not to queue one."""
    if evidence.get("regeneration"):
        return "regenerated"
    if provider is not None and provider.verification == "uncertain" and not needs_second_opinion(evidence):
        return "confident_draft"
    return None


# What the check routes reply. These only document, as in measurement_evidence.py.
class CheckAttempt(TypedDict):
    job_id: str
    state: Literal["queued", "sending", "submitted", "uncertain", "needs_attention", "complete", "failed", "cancelled", "superseded"]
    done: bool
    cancelling: bool
    problem: str | None
    reason: str | None
    attempt: int


class ImportStage(CheckAttempt):
    task: str
    provider_status: str | None
    input_digest: str
    output_kind: str | None
    external_id: str | None
    created_at: str
    input_draft_id: str
    task_digest: str
    card: int | None
    versions: dict[str, Any]
    requested: dict[str, Any]
    execution: dict[str, Any]
    result: dict[str, Any] | None
    decisions: dict[str, Any] | None
    comparison: dict[str, Any] | None
    comparison_spans: list[dict[str, Any]]
    stale: bool
    input_changed: bool


class StageUse(TypedDict):
    used: int
    limit: int


class StageGuards(TypedDict):
    calls: StageUse
    attempts: StageUse
    active_seconds: float | None
    active_limit_seconds: int
    measured_seconds: float
    exhausted: list[str]
    extension: dict[str, float]


class QueueWorker(TypedDict):
    alive: bool


class ImportCheck(TypedDict):
    check: ImportStage | None
    attempts: list[CheckAttempt]
    notes: ImportStage | None
    guards: StageGuards
    notes_guards: StageGuards
    skip_reason: Literal["regenerated", "confident_draft"] | None
    configured: bool
    verification: str | None
    worker: QueueWorker


def read_check(connection, actor, import_id, provider=None):
    source = _import(connection, actor, import_id)
    evidence = _evidence(connection, import_id)
    rows = execute(connection, """SELECT * FROM import_stages WHERE import_id = :import AND household_id = :household
        ORDER BY rowid DESC""", **{"import": import_id}, household=actor["household_id"]).mappings().all()
    # Everything that is not supplemental is the core check, so a retired task name still shows its state.
    core = [row for row in rows if row["task"] != selection.NOTES_TASK]
    notes = [row for row in rows if row["task"] == selection.NOTES_TASK]
    household, budget = actor["household_id"], budget_of(evidence, import_id)
    return {
        "check": present(core[0], source, evidence) if core else None,
        "attempts": [{**describe(row), "attempt": row["attempt"]} for row in core],
        "notes": present(notes[0], source, evidence) if notes else None,
        "guards": _guards(connection, household, budget, selection.TASK, core[0] if core else None),
        "notes_guards": _guards(connection, household, budget, selection.NOTES_TASK, notes[0] if notes else None),
        "skip_reason": None if core else _skip_reason(evidence, provider),
    }
