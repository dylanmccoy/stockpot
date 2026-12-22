"""Household runs of the registered offline replay.

The evaluator patches sockets for its whole process, so it only ever runs in a child
process. No write transaction is open while that child runs.
"""
from datetime import datetime, timezone
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from platform_app import evaluation
from platform_app.database import read_transaction, write_transaction
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import one, run_operation

BACKEND = Path(__file__).resolve().parents[1]
# The only replayable datasets. All of them are synthetic fixtures.
MANIFESTS = {"p09": BACKEND / "tests/fixtures/p09/manifest.json"}
TIME_LIMIT, GRACE, MAX_REPORT = 60.0, 15.0, 5_000_000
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
    """Names are checked after the receipt, so a reused key with another name conflicts."""
    model_config = ConfigDict(extra="forbid", strict=True)
    operation_id: str = Field(min_length=1, max_length=128)
    manifest_id: str = Field(min_length=1, max_length=128)
    baseline: str = Field(min_length=1, max_length=128)


def now():
    return time.time()


def _timestamp():
    return datetime.fromtimestamp(now(), timezone.utc).isoformat()


def _freeze(manifest_id, baseline):
    """What a run is measured against. Held-out recipes, paths and hashes stay out."""
    manifest = evaluation.load_manifest(MANIFESTS[manifest_id])
    inputs, exclusions = [], []
    for case in manifest["cases"]:
        reason = evaluation.exclusion_reason(case)
        if reason:
            exclusions.append({"id": case["id"], "split": case["split"], "reason": reason})
        else:
            inputs.append({"id": case["id"], "split": case["split"], "source_family": case["source_family"],
                           "media_type": case.get("media_type", "text/html"),
                           "input_sha256": case["input_sha256"]})
    return {
        "manifest_id": manifest_id, "synthetic": True, "schema_version": manifest["schema_version"],
        "dataset_version": manifest["dataset_version"], "frozen_at": manifest.get("frozen_at"),
        "manifest_sha256": manifest["manifest_sha256"], "inputs": inputs, "exclusions": exclusions,
        "versions": {"baseline": evaluation.BASELINES[baseline][0], "python": platform.python_version(),
                     "recipe_scrapers": importlib.metadata.version("recipe-scrapers")},
    }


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


def _replay(run_id, baseline, frozen):
    """Run the evaluator once within the time limit. Return a report or an error code."""
    try:
        workspace = TemporaryDirectory(prefix="stockpot-evaluation-")
    except OSError:
        return {"error": "launch_failed"}
    with workspace as directory:
        output = Path(directory) / "report.json"
        try:
            child = subprocess.Popen(
                command(MANIFESTS[frozen["manifest_id"]], baseline, run_id, output), cwd=BACKEND,
                env={name: os.environ[name] for name in CHILD_ENVIRONMENT if name in os.environ},
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, start_new_session=True)
        except OSError:
            return {"error": "launch_failed"}
        try:
            code = child.wait(timeout=TIME_LIMIT)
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
    """Reserve the run with its receipt, then replay it in this request only."""
    selection = {"manifest_id": payload.manifest_id, "baseline": payload.baseline}
    registered = payload.manifest_id in MANIFESTS and payload.baseline in evaluation.BASELINES
    frozen = None
    if registered:
        try:
            frozen = _freeze(payload.manifest_id, payload.baseline)
        except (OSError, ValueError):
            pass  # Reported only for a new run. A retry still gets its saved answer.
    reserved = []

    def mutate(connection):
        if not registered:
            raise HTTPException(422, "Choose a registered manifest and baseline")
        if frozen is None:
            raise HTTPException(503, "The registered manifest cannot be read")
        _expire(connection, actor["household_id"])
        if one(connection, "SELECT id FROM evaluation_runs WHERE household_id = :household AND state = 'running'",
               household=actor["household_id"]):
            raise HTTPException(409, "An evaluation is already running")
        run_id = uid()
        execute(connection, """INSERT INTO evaluation_runs (id, household_id, actor_id, manifest_id, baseline,
            manifest, started_at, deadline_at, state) VALUES (:id, :household, :actor, :manifest_id, :baseline,
            :manifest, :started, :deadline, 'running')""", id=run_id, household=actor["household_id"],
            actor=actor["id"], manifest=encode(frozen), started=_timestamp(),
            deadline=now() + TIME_LIMIT + GRACE, **selection)
        reserved.append(run_id)
        return {"run_id": run_id}

    result = run_operation(engine, actor, payload.operation_id, "evaluation.run", selection, mutate)
    if reserved:  # The reservation committed, and no other request launches it.
        finish(engine, result["run_id"], **_replay(result["run_id"], payload.baseline, frozen))
    return result


def _summary(row):
    return {"run_id": row["id"], **{name: row[name] for name in
            ("manifest_id", "baseline", "state", "started_at", "finished_at")}}


def _run(row):
    code = row["error_code"]
    return {**_summary(row), "manifest": json.loads(row["manifest"]),
            "report": None if row["report"] is None else json.loads(row["report"]),
            "error": None if code is None else {"code": code, "message": ERRORS[code]}}


def read_run(connection, actor, run_id):
    row = one(connection, "SELECT * FROM evaluation_runs WHERE id = :id AND household_id = :household",
              id=run_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Evaluation run not found")
    return _run(row)


def _metric(value, total, hits=None):
    if hits is None:
        hits = 0 if value is None else round(value * total)
    return {"hits": hits, "total": total, "value": value}


def _case_side(case):
    if case is None:
        return None
    score = case["score"]
    return {"passed": score["passed"], "error": case["error"], "elapsed_ms": case["elapsed_ms"],
            "checks": case["checks"],
            **{name: _metric(score[name], score["denominators"][total]) for name, total in METRICS.items()}}


def _split_side(report, split):
    """Counts are pooled over the split's cases. The value is the scorer's mean per case."""
    sides = [_case_side(case) for case in report["cases"] if case["split"] == split]
    return {name: _metric(report["splits"][split][name], sum(side[name]["total"] for side in sides),
                          sum(side[name]["hits"] for side in sides))
            for name in METRICS}


def compare(prior, current):
    """Per-case changes from the prior run. Changed manifests are never interpreted."""
    outcome = {"prior_run_id": prior["run_id"], "status": "compared", "reason": None,
               "result": None, "cases": [], "splits": {}}
    if prior["manifest"]["manifest_sha256"] != current["manifest"]["manifest_sha256"]:
        return {**outcome, "status": "manifest_mismatch", "reason": "manifest_changed"}
    for side, run in (("prior", prior), ("current", current)):
        if run["report"] is None:
            return {**outcome, "status": "unavailable", "reason": f"{side}_not_complete"}
    before, after = ({case["id"]: case for case in run["report"]["cases"]} for run in (prior, current))
    result = evaluation.compare_runs(prior["report"], current["report"])
    return {
        **outcome, "result": result,
        "cases": [{"id": case_id, "split": (after.get(case_id) or before[case_id])["split"],
                   "changed": case_id in result["changed_cases"],
                   "prior": _case_side(before.get(case_id)), "current": _case_side(after.get(case_id))}
                  for case_id in {**after, **before}],
        "splits": {split: {"prior": _split_side(prior["report"], split),
                           "current": _split_side(current["report"], split)}
                   for split in evaluation.ALLOWED_SPLITS},
    }


def install(app, authenticate, engine):
    # Plain functions run in the thread pool, so a waiting replay never blocks the event loop.
    @app.get("/api/evaluation-runs")
    def evaluation_runs(actor=Depends(authenticate)):
        reconcile(engine, actor["household_id"])
        with read_transaction(engine) as connection:
            rows = execute(connection, """SELECT * FROM evaluation_runs WHERE household_id = :household
                ORDER BY started_at DESC, id DESC LIMIT 50""", household=actor["household_id"]).mappings()
            return {"manifest_ids": sorted(MANIFESTS), "baselines": sorted(evaluation.BASELINES),
                    "runs": [_summary(row) for row in rows]}

    @app.post("/api/evaluation-runs", status_code=201)
    def start_evaluation_run(payload: RunRequest, actor=Depends(authenticate)):
        return start(engine, actor, payload)

    @app.get("/api/evaluation-runs/{run_id}")
    def evaluation_run(run_id: str, compare_to: str | None = Query(default=None, max_length=128),
                       actor=Depends(authenticate)):
        reconcile(engine, actor["household_id"])
        with read_transaction(engine) as connection:
            run = read_run(connection, actor, run_id)
            prior = None if compare_to is None else read_run(connection, actor, compare_to)
        return run if prior is None else {**run, "comparison": compare(prior, run)}
