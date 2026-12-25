"""Household evaluation runs: the registered offline replay, and queued runs from `evaluation_queue`.

The evaluator patches sockets for its whole process, so it only ever runs in a child
process. No write transaction is open while that child runs.

A run is measured on a registered dataset or on one namespace of imported cases. Imported cases
replay offline only, so no text from a file reaches a model.
"""
from datetime import datetime, timezone
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import re
import resource
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

from fastapi import Depends, HTTPException, Query
from typing import Any, Literal, NotRequired, TypedDict

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import OperationalError

from platform_app import evaluation, evaluation_queue, evaluation_workflows as workflows, operations, owned_jobs
from platform_app import evaluation_namespaces as namespaces
from platform_app.database import is_busy, one, read_transaction, write_transaction
from platform_app.lists import capped
from platform_app.persistence import encode, execute, uid

BACKEND = Path(__file__).resolve().parents[1]
# The registered datasets. All of them are synthetic fixtures. Imported cases are in `evaluation_namespaces`.
MANIFESTS = {"p09": BACKEND / "tests/fixtures/p09/manifest.json"}
TIME_LIMIT, GRACE, MAX_REPORT = 60.0, 15.0, 5_000_000
# A child seen holding more memory than this is stopped. A case within every import limit can need far more.
MEMORY_LIMIT = 1024 ** 3
WATCH_EVERY = 0.05
# The most address space a child can reserve, whether or not anyone watches it.
ADDRESS_LIMIT = 4 * MEMORY_LIMIT
LIST_LIMIT = 50
ACTION = "evaluation.run"
# The child gets no database path, registration code or queue setting.
CHILD_ENVIRONMENT = ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR")
ERRORS = {
    "launch_failed": "The evaluator could not start.",
    "evaluator_exited": "The evaluator stopped before it produced a report.",
    "timed_out": "The evaluator passed its time limit and was stopped.",
    "invalid_report": "The evaluator’s report did not match this run.",
    "interrupted": "The server stopped before this run finished.",
}
# Each score ratio and the denominator it was divided by.
METRICS = {
    "ingredient_precision": "actual_ingredients", "ingredient_recall": "expected_ingredients",
    "step_precision": "actual_steps", "step_recall": "expected_steps", "group_retention": "expected_groups",
}


class RunRequest(BaseModel):
    """Names are checked after the saved reply, so a reused key with another name conflicts."""
    model_config = ConfigDict(extra="forbid", strict=True)
    operation_id: str = Field(min_length=1, max_length=128)
    manifest_id: str = Field(min_length=1, max_length=128)
    baseline: str = Field(min_length=1, max_length=128)


class LiveRequest(BaseModel):
    """One explicit live run. Names are checked after the saved reply, as for an offline one."""
    model_config = ConfigDict(extra="forbid", strict=True)
    operation_id: str = Field(min_length=1, max_length=128)
    manifest_id: str = Field(min_length=1, max_length=128)
    workflow: str = Field(min_length=1, max_length=128)
    repetitions: int = Field(ge=1, le=10)
    uncached: bool = True
    model_policy: Literal["default", "auto", "exact"] = "default"
    model: str | None = Field(default=None, min_length=1, max_length=128)


class DecisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    operation_id: str = Field(min_length=1, max_length=128)


# What the routes reply. These only document: a reply is sent as it was made or saved, and nothing checks it
# against them but tests/test_platform_u17a.py. A part that no screen reads is `dict[str, Any]`.
class StartedRun(TypedDict):
    run_id: str


class ListedRun(TypedDict):
    run_id: str
    kind: Literal["offline", "queued"]
    manifest_id: str
    baseline: str
    state: Literal["pending", "running", "complete", "failed", "cancelled"]
    started_at: str
    finished_at: str | None
    model: str | None


class LiveWorkflow(TypedDict):
    id: str
    label: str
    available: bool
    reason: str | None


class ModelPolicy(TypedDict):
    id: Literal["default", "auto", "exact"]
    available: bool
    reasons: list[evaluation_queue.CodedMessage]


class WorkerStatus(TypedDict):
    alive: bool


class EvaluationRunList(TypedDict):
    manifest_ids: list[str]
    baselines: list[str]
    runs: list[ListedRun]
    runs_truncated: bool
    workflows: list[LiveWorkflow]
    model_policies: list[ModelPolicy]
    eligible_cases: dict[str, int | None]
    configured: bool
    worker: WorkerStatus


class FrozenInput(TypedDict):
    id: str
    split: str
    source_family: str
    media_type: str
    input_sha256: str


class FrozenManifest(TypedDict):
    manifest_id: str
    synthetic: bool
    schema_version: int
    dataset_version: str
    frozen_at: str | None
    manifest_sha256: str
    inputs: list[FrozenInput]
    exclusions: list[evaluation.ExcludedCase]
    versions: dict[str, str]


class PooledMetric(TypedDict):
    hits: int
    total: int
    value: float | None


class PooledMetrics(TypedDict):
    ingredient_precision: PooledMetric
    ingredient_recall: PooledMetric
    step_precision: PooledMetric
    step_recall: PooledMetric
    group_retention: PooledMetric


class ComparedCaseSide(PooledMetrics):
    passed: bool | None
    error: str | None
    elapsed_ms: float | None
    checks: evaluation.ScoreChecks


class CaseChange(TypedDict):
    id: str
    split: str
    changed: bool
    repetition: int
    prior: ComparedCaseSide | None
    current: ComparedCaseSide | None


class SplitChange(TypedDict):
    prior: PooledMetrics
    current: PooledMetrics


class ReplayChange(TypedDict):
    before_baseline: str
    after_baseline: str
    dataset_version: str
    deterministic: bool
    changed_cases: list[str]
    details: list[dict[str, Any]]


class RunProvenance(TypedDict):
    kind: Literal["offline", "queued"]
    workflow: str
    versions: dict[str, str]
    identity: evaluation_queue.ModelIdentity | None


class ComparedProvenance(TypedDict):
    prior: RunProvenance
    current: RunProvenance


class RunComparison(TypedDict):
    prior_run_id: str
    status: Literal["compared", "manifest_mismatch", "unavailable"]
    reason: str | None
    result: ReplayChange | None
    cases: list[CaseChange]
    splits: dict[str, SplitChange]
    passes_compared: NotRequired[int]
    provenance: NotRequired[ComparedProvenance]


class EvaluationRun(ListedRun):
    manifest: FrozenManifest
    report: evaluation.ReplayReport | None
    error: evaluation_queue.CodedMessage | None
    queued: NotRequired[evaluation_queue.QueuedRun]
    comparison: NotRequired[RunComparison]


def now():
    return time.time()


def _timestamp():
    return datetime.fromtimestamp(now(), timezone.utc).isoformat()


def _freeze(manifest_id, path, versions, *, synthetic=True):
    """What a run is measured against, and its eligible cases. Held-out recipes, paths and hashes stay out."""
    manifest = evaluation.load_manifest(path)
    inputs, exclusions, cases = [], [], []
    for case in manifest["cases"]:
        reason = evaluation.exclusion_reason(case)
        if reason:
            exclusions.append({"id": case["id"], "split": case["split"], "reason": reason})
        else:
            cases.append(case)
            inputs.append({"id": case["id"], "split": case["split"], "source_family": case["source_family"],
                           "media_type": case.get("media_type", "text/html"),
                           "input_sha256": case["input_sha256"]})
    return {
        "manifest_id": manifest_id, "synthetic": synthetic, "schema_version": manifest["schema_version"],
        "dataset_version": manifest["dataset_version"], "frozen_at": manifest.get("frozen_at"),
        "manifest_sha256": manifest["manifest_sha256"], "inputs": inputs, "exclusions": exclusions,
        "versions": versions,
    }, cases


def command(manifest, baseline, run_id, output):
    return [sys.executable, "-m", "platform_app.evaluation", "replay", "--manifest", str(manifest),
            "--baseline", baseline, "--run-id", run_id, "--output", str(output)]


def _matches(report, run_id, baseline, frozen):
    try:
        return (report["run_id"] == run_id and report["baseline"] == baseline
                and report["baseline_version"] == frozen["versions"]["baseline"]
                and report["manifest_sha256"] == frozen["manifest_sha256"]
                and report["offline"] is True and report["sealed_mode"] is False
                # Comparison reads these, and a stored report can never be repaired.
                and set(report["splits"]) == set(evaluation.ALLOWED_SPLITS)
                and all({"split", "score", "checks", "error", "elapsed_ms"} <= case.keys() for case in report["cases"])
                and [(case["id"], case["input_sha256"]) for case in report["cases"]]
                == [(case["id"], case["input_sha256"]) for case in frozen["inputs"]]
                and report["excluded"] == frozen["exclusions"])
    except (AttributeError, KeyError, TypeError):
        return False


def _limit_addresses(pid):
    """A backstop for a server that dies during a replay, and so no longer watches it."""
    try:
        resource.prlimit(pid, resource.RLIMIT_AS, (ADDRESS_LIMIT, ADDRESS_LIMIT))
    except ProcessLookupError:
        pass  # It has already ended.


def _most_memory(pid):
    """The most memory that this process has held at once, in bytes. 0 once it has ended."""
    try:
        status = Path(f"/proc/{pid}/status").read_text()
    except OSError:
        return 0
    found = re.search(r"^VmHWM:\s*([0-9]+) kB", status, re.M)
    return int(found[1]) * 1024 if found else 0


def _watch(child):
    """Wait for the child. Return its exit code, or None as soon as it has used too much memory.

    A limit that makes its allocations fail would not do. The HTML readers swallow such a failure and
    carry on, so the run would score a page as empty that they had only read in part. A child that ends
    between two looks keeps its report, because nothing was refused to it.
    """
    deadline = time.monotonic() + TIME_LIMIT
    while True:
        try:
            return child.wait(timeout=WATCH_EVERY)
        except subprocess.TimeoutExpired:
            if time.monotonic() >= deadline:
                raise
        if _most_memory(child.pid) > MEMORY_LIMIT:
            return None


def _replay(run_id, baseline, frozen, manifest):
    """Run the evaluator once within the time limit. Return a report or an error code."""
    try:
        workspace = TemporaryDirectory(prefix="stockpot-evaluation-")
    except OSError:
        return {"error": "launch_failed"}
    with workspace as directory:
        output = Path(directory) / "report.json"
        try:
            child = subprocess.Popen(
                command(manifest, baseline, run_id, output), cwd=BACKEND,
                env={name: os.environ[name] for name in CHILD_ENVIRONMENT if name in os.environ},
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, start_new_session=True)
        except OSError:
            return {"error": "launch_failed"}
        try:
            _limit_addresses(child.pid)
            code = _watch(child)
        except subprocess.TimeoutExpired:
            return {"error": "timed_out"}
        finally:
            # A stalled child goes with its group: the evaluator starts processes of its own.
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait(timeout=5)
        if code != 0 or not output.is_file():
            return {"error": "evaluator_exited"}
        if output.stat().st_size > MAX_REPORT:
            return {"error": "invalid_report"}
        try:
            report = json.loads(output.read_bytes())
        except ValueError:
            return {"error": "invalid_report"}
        return {"report": report} if _matches(report, run_id, baseline, frozen) else {"error": "invalid_report"}


def finish(engine, run_id, *, report=None, error=None):
    """End a running run. A finished run keeps its first result."""
    with write_transaction(engine) as connection:
        return execute(connection, """UPDATE evaluation_runs SET state = :state, report = :report,
            error_code = :error, finished_at = :at WHERE id = :id AND state = 'running'""",
            state="failed" if error else "complete", report=None if report is None else encode(report),
            error=error, at=_timestamp(), id=run_id).rowcount == 1


def _expire(connection, household_id):
    execute(connection, """UPDATE evaluation_runs SET state = 'failed', error_code = 'interrupted',
        finished_at = :at WHERE household_id = :household AND state = 'running' AND deadline_at < :now""",
        at=_timestamp(), household=household_id, now=now())


def reconcile(engine, household_id):
    """Fail runs whose request can no longer finish them, such as after a crash."""
    with read_transaction(engine) as connection:
        expired = one(connection, """SELECT id FROM evaluation_runs
            WHERE household_id = :household AND state = 'running' AND deadline_at < :now""",
            household=household_id, now=now())
    if expired:
        with write_transaction(engine) as connection:
            _expire(connection, household_id)


def start(engine, actor, payload):
    """Reserve the run with its saved reply, then replay it in this request only."""
    if payload.manifest_id in MANIFESTS or not namespaces.is_id(payload.manifest_id):
        return _start(engine, actor, payload, MANIFESTS.get(payload.manifest_id), synthetic=True)
    # A retry needs no folder, so it has its answer even when none can be made.
    with read_transaction(engine) as connection:
        saved = operations.prior(connection, actor, payload.operation_id, ACTION, operations.sent(payload))
    if saved is not None:
        return saved
    with namespaces.manifest_file(engine, actor, payload.manifest_id) as path:
        return _start(engine, actor, payload, path, synthetic=False)


def _start(engine, actor, payload, path, *, synthetic):
    """`path` is the manifest to replay, or None if this household can use none with that name."""
    selection = {"manifest_id": payload.manifest_id, "baseline": payload.baseline}
    runnable = path is not None and payload.baseline in evaluation.BASELINES
    frozen = None
    if runnable:
        try:
            frozen, _ = _freeze(payload.manifest_id, path, {
                "baseline": evaluation.BASELINES[payload.baseline][0], "python": platform.python_version(),
                "recipe_scrapers": importlib.metadata.version("recipe-scrapers")}, synthetic=synthetic)
        except (OSError, ValueError):
            pass  # Reported only for a new run. A retry still gets its saved answer.
    reserved = []

    def mutate(connection):
        if path is None and not synthetic:
            raise namespaces.not_found()
        if not runnable:
            raise HTTPException(422, "Choose a registered manifest and baseline")
        if frozen is None:
            raise HTTPException(503, "The registered manifest cannot be read" if synthetic
                                else "The imported cases cannot be read")
        _expire(connection, actor["household_id"])
        if one(connection, """SELECT id FROM evaluation_runs WHERE household_id = :household AND kind = 'offline'
               AND state = 'running'""", household=actor["household_id"]):
            raise HTTPException(409, "An evaluation is already running")
        run_id = uid()
        execute(connection, """INSERT INTO evaluation_runs (id, household_id, actor_id, kind, manifest_id, baseline,
            manifest, started_at, deadline_at, state) VALUES (:id, :household, :actor, 'offline', :manifest_id,
            :baseline, :manifest, :started, :deadline, 'running')""", id=run_id, household=actor["household_id"],
            actor=actor["id"], manifest=encode(frozen), started=_timestamp(),
            deadline=now() + TIME_LIMIT + GRACE, **selection)
        reserved.append(run_id)
        return {"run_id": run_id}

    result = operations.run(engine, actor, payload.operation_id, ACTION, operations.sent(payload), mutate,
                            about=[])
    if reserved:  # The reservation committed, and no other request launches it.
        found = _replay(result["run_id"], payload.baseline, frozen, path)
        try:
            finish(engine, result["run_id"], **found)
        except OperationalError as exc:
            # The run is saved, so say so. It shows as interrupted once its deadline passes.
            if not is_busy(exc):
                raise
    return result


def unavailable_reason(provider):
    """Why no live workflow can start on this installation, or None."""
    if provider is None:
        return "Local AI is not configured"
    if provider.verification == "disabled":
        return "Local AI checks are disabled"
    return None


def start_live(engine, actor, payload, provider):
    """Store a pending run with every case and attempt. The worker sends them one at a time."""
    selection = payload.model_dump(exclude={"operation_id"})
    registered = payload.manifest_id in MANIFESTS and payload.workflow in workflows.WORKFLOWS
    prepared = None
    if registered:
        try:
            path = MANIFESTS[payload.manifest_id]
            manifest, eligible = _freeze(payload.manifest_id, path, {})
            cases = [(case, workflows.prepare(payload.workflow, case, evaluation.case_input(path, case)))
                     for case in eligible]
            if cases:
                manifest["versions"] = cases[0][1]["versions"]
                prepared = manifest, cases
        except (OSError, ValueError):
            pass  # Reported only for a new run. A retry still gets its saved answer.

    def mutate(connection):
        if not registered:
            raise HTTPException(422, "Choose a registered manifest and workflow")
        if payload.model_policy != "exact" and payload.model is not None:
            raise HTTPException(422, "Only an exact run names a model")
        if payload.model_policy == "exact" and (payload.model is None or payload.model != payload.model.strip()):
            raise HTTPException(422, "Name the model as the queue lists it")
        if prepared is None:
            raise HTTPException(503, "The registered manifest cannot be read")
        reason = unavailable_reason(provider)
        if reason:
            raise HTTPException(409, reason)
        manifest, cases = prepared
        if len(cases) * payload.repetitions > owned_jobs.CALL_LIMIT:
            raise HTTPException(422, f"A live run can send at most {owned_jobs.CALL_LIMIT} requests. "
                                     "Choose fewer passes.")
        settings = {name: selection[name] for name in ("workflow", "repetitions", "uncached", "model_policy")}
        if payload.model is not None:
            settings["model"] = payload.model
        return {"run_id": evaluation_queue.create(
            connection, actor, manifest=manifest, cases=cases,
            settings={**settings, "priority": provider.priority})}

    return operations.run(engine, actor, payload.operation_id, "evaluation.live", operations.sent(payload), mutate,
                          about=[])


def _summary(row):
    return {"run_id": row["id"], **{name: row[name] for name in
            ("kind", "manifest_id", "baseline", "state", "started_at", "finished_at")},
            "model": json.loads(row["settings"]).get("model") if row["settings"] else None}


def _run(connection, row):
    code = row["error_code"]
    queued = row["kind"] == "queued"
    run = {**_summary(row), "manifest": json.loads(row["manifest"]),
           "report": None if row["report"] is None else json.loads(row["report"]),
           "error": evaluation_queue.run_error(connection, row) if queued
           else None if code is None else {"code": code, "message": ERRORS[code]}}
    return {**run, "queued": evaluation_queue.view(connection, row)} if queued else run


def read_run(connection, actor, run_id):
    row = one(connection, "SELECT * FROM evaluation_runs WHERE id = :id AND household_id = :household",
              id=run_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Evaluation run not found")
    return _run(connection, row)


def _metric(value, total, hits=None):
    if hits is None:
        hits = 0 if value is None else round(value * total)
    return {"hits": hits, "total": total, "value": value}


def _case_side(case):
    if case is None:
        return None
    score = case["score"]
    return {"passed": score and score["passed"], "error": case["error"], "elapsed_ms": case["elapsed_ms"],
            "checks": case["checks"],
            **{name: _metric(score[name], score["denominators"][total]) if score else _metric(None, 0)
               for name, total in METRICS.items()}}


def split_side(report, split):
    """Counts are pooled over the split's cases. The value is the scorer's mean per case."""
    sides = [_case_side(case) for case in report["cases"] if case["split"] == split]
    return {name: _metric(report["splits"][split][name], sum(side[name]["total"] for side in sides),
                          sum(side[name]["hits"] for side in sides))
            for name in METRICS}


def _passes(connection, run):
    """One report for each pass. An offline run is one pass, and is its own report."""
    if run["kind"] == "offline":
        return [run["report"]]
    versions = run["manifest"]["versions"]
    shared = {"baseline": run["baseline"], "baseline_version": versions["workflow"],
              "dataset_version": run["manifest"]["dataset_version"],
              "manifest_sha256": run["manifest"]["manifest_sha256"], "sealed_mode": False,
              "excluded": run["manifest"]["exclusions"]}
    return [{**shared, "cases": cases,
             "splits": {split: evaluation.aggregate_split([c for c in cases if c["split"] == split])
                        for split in evaluation.ALLOWED_SPLITS}}
            for cases in evaluation_queue.passes(connection, run["run_id"], run["queued"]["settings"]["repetitions"])]


def _provenance(run):
    queued = run.get("queued")
    return {"kind": run["kind"], "workflow": run["baseline"], "versions": run["manifest"]["versions"],
            "identity": queued and queued["identity"]}


def compare(connection, prior, current):
    """Per-case changes from the prior run, pass by pass. Changed manifests are never interpreted."""
    outcome = {"prior_run_id": prior["run_id"], "status": "compared", "reason": None,
               "result": None, "cases": [], "splits": {}}
    if prior["manifest"]["manifest_sha256"] != current["manifest"]["manifest_sha256"]:
        return {**outcome, "status": "manifest_mismatch", "reason": "manifest_changed"}
    for side, run in (("prior", prior), ("current", current)):
        if run["state"] != "complete":
            return {**outcome, "status": "unavailable", "reason": f"{side}_not_complete"}
    before_passes, after_passes = _passes(connection, prior), _passes(connection, current)
    pairs = list(zip(before_passes, after_passes))
    results = [evaluation.compare_runs(before, after) for before, after in pairs]
    changed = sorted({case_id for result in results for case_id in result["changed_cases"]})

    def case_change(case_id):
        # The first pass that differs, or the first pass of a case that never did.
        index = next((i for i, result in enumerate(results) if case_id in result["changed_cases"]), 0)
        before, after = ({case["id"]: case for case in report["cases"]} for report in pairs[index])
        return {"id": case_id, "split": (after.get(case_id) or before[case_id])["split"],
                "changed": case_id in changed, "repetition": index + 1,
                "prior": _case_side(before.get(case_id)), "current": _case_side(after.get(case_id))}

    details = {}
    for result in results:
        for detail in result["details"]:
            details.setdefault(detail["id"], detail)
    return {
        **outcome,
        "result": {**results[0], "changed_cases": changed, "details": [details[case_id] for case_id in changed],
                   "deterministic": all(result["deterministic"] for result in results)},
        "cases": [case_change(case_id) for case_id in
                  dict.fromkeys(case["id"] for report in (pairs[0][1], pairs[0][0]) for case in report["cases"])],
        "splits": {split: {"prior": split_side(pairs[0][0], split), "current": split_side(pairs[0][1], split)}
                   for split in evaluation.ALLOWED_SPLITS},
        "passes_compared": len(pairs),
        "provenance": {"prior": _provenance(prior), "current": _provenance(current)},
    }


def _eligible_cases():
    """How many requests one pass of each manifest can send."""
    counts = {}
    for manifest_id in sorted(MANIFESTS):
        try:
            counts[manifest_id] = len(_freeze(manifest_id, MANIFESTS[manifest_id], {})[1])
        except (OSError, ValueError):
            counts[manifest_id] = None
    return counts


def install(app, authenticate, engine, provider, worker_status):
    """`worker_status()` is passed in because the worker imports the queued runs to register their handler."""

    # Plain functions run in the thread pool, so a waiting replay never blocks the event loop.
    @app.get("/api/evaluation-runs", responses={200: {"model": EvaluationRunList}})
    def evaluation_runs(actor=Depends(authenticate)):
        reconcile(engine, actor["household_id"])
        with read_transaction(engine) as connection:
            rows = execute(connection, """SELECT * FROM evaluation_runs WHERE household_id = :household
                ORDER BY started_at DESC, id DESC LIMIT :limit""", household=actor["household_id"],
                limit=LIST_LIMIT + 1).mappings()
            runs = [_summary(row) for row in rows]
        reason = unavailable_reason(provider)
        return {"manifest_ids": sorted(MANIFESTS), "baselines": sorted(evaluation.BASELINES),
                **capped("runs", runs, LIST_LIMIT),
                "workflows": [{"id": name, "label": label, "available": reason is None, "reason": reason}
                              for name, label in workflows.WORKFLOWS.items()],
                "model_policies": [{"id": name, "available": True, "reasons": []}
                                   for name in ("default", "auto", "exact")],
                "eligible_cases": _eligible_cases(), "configured": reason is None, "worker": worker_status()}

    @app.post("/api/evaluation-runs", status_code=201, responses={201: {"model": StartedRun}})
    def start_evaluation_run(payload: RunRequest, actor=Depends(authenticate)):
        return start(engine, actor, payload)

    @app.post("/api/evaluation-runs/live", status_code=201, responses={201: {"model": StartedRun}})
    def start_live_evaluation_run(payload: LiveRequest, actor=Depends(authenticate)):
        return start_live(engine, actor, payload, provider)

    @app.post("/api/evaluation-runs/{run_id}/cancel")
    def cancel_evaluation_run(run_id: str, payload: DecisionRequest, actor=Depends(authenticate)):
        return operations.run(engine, actor, payload.operation_id, "evaluation.cancel",
                              operations.sent(payload, run_id=run_id),
                              lambda connection: evaluation_queue.cancel(connection, actor, run_id), about=[])

    @app.post("/api/evaluation-runs/{run_id}/attempts/{attempt_id}/resubmit")
    def resubmit_evaluation_attempt(run_id: str, attempt_id: str, payload: DecisionRequest,
                                    actor=Depends(authenticate)):
        return operations.run(engine, actor, payload.operation_id, "evaluation.resubmit",
                              operations.sent(payload, run_id=run_id, attempt_id=attempt_id),
                              lambda connection: evaluation_queue.resubmit(connection, actor, run_id, attempt_id),
                              about=[])

    @app.post("/api/evaluation-runs/{run_id}/attempts/{attempt_id}/fail")
    def fail_evaluation_attempt(run_id: str, attempt_id: str, payload: DecisionRequest,
                                actor=Depends(authenticate)):
        return operations.run(engine, actor, payload.operation_id, "evaluation.fail",
                              operations.sent(payload, run_id=run_id, attempt_id=attempt_id),
                              lambda connection: evaluation_queue.fail(connection, actor, run_id, attempt_id),
                              about=[])

    @app.get("/api/evaluation-runs/{run_id}", responses={200: {"model": EvaluationRun}})
    def evaluation_run(run_id: str, compare_to: str | None = Query(default=None, max_length=128),
                       actor=Depends(authenticate)):
        reconcile(engine, actor["household_id"])
        with read_transaction(engine) as connection:
            run = read_run(connection, actor, run_id)
            if compare_to is None:
                return run
            return {**run, "comparison": compare(connection, read_run(connection, actor, compare_to), run)}
