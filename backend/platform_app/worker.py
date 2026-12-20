"""The one supervised worker: `python -m platform_app.worker`.

Each tick claims one due stage in a short transaction, calls the queue with no
transaction open, then applies the answer only if the claim still holds.
"""

import fcntl
import json
import logging
import math
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from threading import Event

from platform_app import queue_client, selection, stages
from platform_app.database import one, open_database, read_transaction, write_transaction
from platform_app.persistence import encode, execute, uid

log = logging.getLogger("stockpot.worker")

BACKOFF_BASE, BACKOFF_CAP = 2, 60
LEASE_SECONDS = 120
HEARTBEAT_STALE_SECONDS = 60
ALREADY_RUNNING = 3
RAW_LIMIT = 20_000

DUE = """SELECT * FROM import_stages
    WHERE next_at <= :now AND (lease_until IS NULL OR lease_until <= :now)
    AND (state IN ('pending', 'waiting', 'submitted') OR (remote_cancel = 'requested' AND external_id IS NOT NULL))
    ORDER BY next_at, rowid LIMIT 1"""
ABANDONED = """SELECT * FROM import_stages
    WHERE lease_until <= :now AND (state = 'running' OR (state = 'cancelled' AND external_id IS NULL
    AND remote_cancel = 'requested'))"""


class Worker:
    def __init__(self, engine, provider, clock=time.time):
        self.engine = engine
        self.provider = provider
        self.clock = clock

    def tick(self) -> bool:
        """Advance at most one stage. False when nothing is due."""
        self._recover()
        claim = self._claim()
        if not claim:
            return False
        kind, stage, work = claim
        {"submit": self._submit, "poll": self._poll, "cancel": self._cancel}[kind](stage, work)
        return True

    def _delay(self, backoff):
        return self.clock() + min(BACKOFF_BASE * 2 ** min(backoff, 16), BACKOFF_CAP)

    def _update(self, connection, stage_id, **values):
        columns = ", ".join(f"{name} = :{name}" for name in values)
        execute(connection, f"UPDATE import_stages SET {columns}, updated_at = :updated WHERE id = :stage",
                **values, updated=stages.timestamp(), stage=stage_id)

    def _finish(self, connection, stage, state, *, problem=None, detail=None, **values):
        self._update(connection, stage["id"], state=state, problem=problem, detail=detail, backoff=0,
                     lease_token=None, lease_until=None, **values)
        stages.observe(connection, stage, "inference.outcome", problem or state, "automatic")

    def _recover(self):
        """A submission claimed by a worker that died may or may not have reached the queue."""
        with read_transaction(self.engine) as connection:
            if not one(connection, ABANDONED, now=self.clock()):
                return
        with write_transaction(self.engine) as connection:
            rows = execute(connection, ABANDONED, now=self.clock()).mappings().all()
            for stage in rows:
                if stage["state"] == "running":
                    self._finish(connection, stage, "needs_attention", problem="uncertain_submission",
                                 detail="The worker stopped while sending this check.")
                else:
                    self._update(connection, stage["id"], remote_cancel="unconfirmed",
                                 lease_token=None, lease_until=None)

    def _claim(self):
        with read_transaction(self.engine) as connection:
            if not one(connection, DUE, now=self.clock()):
                return None
        with write_transaction(self.engine) as connection:
            row = one(connection, DUE, now=self.clock())
            if not row:
                return None
            stage = {**row, "lease_token": uid()}
            values = {"lease_token": stage["lease_token"], "lease_until": self.clock() + LEASE_SECONDS}
            if stage["state"] == "submitted":
                kind, work = "poll", None
            elif stage["state"] == "cancelled":
                kind, work = "cancel", None
            else:
                kind = "submit"
                reason = stages.limit_reason(connection, stage["household_id"], stage["import_id"], stage["task"],
                                             new_attempt=False)
                if reason:
                    self._finish(connection, stage, "needs_attention", problem="limit_reached",
                                 detail=f"Inference limit reached: {reason}. Continue to allow more.")
                    return None
                try:
                    work = self._request(connection, stage)
                except selection.NotSendable as error:
                    self._finish(connection, stage, "skipped", problem="not_sendable", detail=str(error))
                    return None
                except Exception:
                    # Left pending, this stage would stay first in line and block every other one.
                    log.exception("Cannot prepare stage %s", stage["id"])
                    self._finish(connection, stage, "failed", problem="internal_error",
                                 detail="The check could not be prepared.")
                    return None
                if work is None:
                    self._finish(connection, stage, "skipped", problem="unknown_task",
                                 detail="This version has no workflow for the check.")
                    return None
                # The intent is committed before anything leaves this process.
                values.update(state="running", problem=None, detail=None)
            self._update(connection, stage["id"], **values)
        return kind, stage, work

    def _spans(self, connection, stage):
        row = one(connection, "SELECT evidence FROM import_runs WHERE import_id = :import",
                  **{"import": stage["import_id"]})
        return json.loads(row["evidence"])["spans"] if row else []

    def _request(self, connection, stage):
        task = stage["task"]
        if task not in (selection.TASK, selection.NOTES_TASK):
            return None
        requested = json.loads(stage["requested"])
        spans = self._spans(connection, stage)
        if task == selection.NOTES_TASK:
            build = selection.notes_messages
        else:
            build = selection.messages
            selection.require_sendable(spans)
            if requested.get("context_level", 0) == 0:
                spans = selection.narrow(spans)
        return {
            "payload": {"stream": False, "temperature": 0, "response_format": {"type": "json_object"},
                        "messages": build(spans, feedback=self._feedback(connection, stage))},
            "priority": requested["priority"], "client": "recipe", "task": stage["task"],
            "group_id": stage["import_id"], "idempotency_key": stage["client_key"],
            "model_policy": {"mode": requested["model_policy"]},
        }

    def _feedback(self, connection, stage):
        """A retry, or the wider pass after an invalid narrow answer, carries the validation message back."""
        if not stage["request_after"]:
            return None
        previous = one(connection, "SELECT problem, detail FROM import_stages WHERE id = :id",
                       id=stage["request_after"])
        if previous and previous["problem"] in ("invalid_result", "expanded"):
            return previous["detail"]
        return None

    def _held(self, connection, stage):
        """The stage as it is now, or None when another claim has replaced this one."""
        return one(connection, "SELECT * FROM import_stages WHERE id = :id AND lease_token = :token",
                   id=stage["id"], token=stage["lease_token"])

    def _release(self, connection, stage, **values):
        self._update(connection, stage["id"], lease_token=None, lease_until=None, **values)

    def _retry_later(self, connection, stage, **values):
        self._release(connection, stage, backoff=stage["backoff"] + 1,
                      next_at=self._delay(stage["backoff"]), **values)

    def _submit(self, stage, request):
        try:
            job_id, failure = queue_client.submit(self.provider, request), None
        except queue_client.QueueError as error:
            job_id, failure = None, error
        with write_transaction(self.engine) as connection:
            current = self._held(connection, stage)
            if not current:
                return
            if current["state"] == "cancelled":
                if job_id:
                    self._release(connection, current, external_id=job_id, next_at=0)
                else:
                    unsent = isinstance(failure, (queue_client.NotSent, queue_client.Rejected))
                    self._release(connection, current, remote_cancel=None if unsent else "unconfirmed")
            elif job_id:
                self._release(connection, current, state="submitted", external_id=job_id,
                              backoff=0, next_at=self._delay(0))
            elif isinstance(failure, queue_client.NotSent):
                self._retry_later(connection, current, state="waiting", problem="queue_unreachable",
                                  detail=str(failure))
            elif isinstance(failure, queue_client.Rejected):
                self._finish(connection, current, "failed", problem="rejected", detail=str(failure))
            else:
                self._finish(connection, current, "needs_attention", problem="uncertain_submission",
                             detail=str(failure))

    def _poll(self, stage, _):
        try:
            view, failure = queue_client.poll(self.provider, stage["external_id"]), None
        except queue_client.QueueError as error:
            view, failure = None, error
        with write_transaction(self.engine) as connection:
            current = self._held(connection, stage)
            if not current or current["state"] != "submitted":
                return
            if isinstance(failure, queue_client.UnknownJob):
                self._finish(connection, current, "needs_attention", problem="unknown_job", detail=str(failure))
            elif isinstance(failure, queue_client.Oversized):
                self._finish(connection, current, "failed", problem="response_too_large", detail=str(failure))
            elif failure:
                self._retry_later(connection, current, problem="poll_failed", detail=str(failure))
            else:
                self._apply(connection, current, view)

    def _apply(self, connection, stage, view):
        status = view["status"]
        execution = encode(_execution(view))
        if status == "completed":
            self._complete(connection, stage, view, execution)
        elif status in ("failed", "cancelled"):
            error = view.get("error")
            self._finish(connection, stage, "failed",
                         problem="provider_failed" if status == "failed" else "provider_cancelled",
                         detail=error[:500] if isinstance(error, str) else None,
                         provider_status=status, execution=execution)
        else:
            # Queued, running or back to queued after preemption. None of these is a failure.
            self._retry_later(connection, stage, provider_status=status[:40], execution=execution,
                              problem=None, detail=None)

    def _complete(self, connection, stage, view, execution):
        values = {"provider_status": "completed", "execution": execution}
        resolved, reported = view.get("resolved_model"), _reported(view).get("model_alias")
        if json.loads(stage["requested"])["model_policy"] == "default" and resolved and reported and resolved != reported:
            return self._finish(connection, stage, "failed", problem="model_substituted",
                                detail="The queue ran a different model than it selected.", **values)
        try:
            content = view["result"]["choices"][0]["message"]["content"]
            if not isinstance(content, str):
                raise TypeError("content")
            values["raw_output"] = content[:RAW_LIMIT]
        except (KeyError, IndexError, TypeError):
            return self._finish(connection, stage, "failed", problem="invalid_result",
                                detail="The queue result has no answer text.", **values)
        spans = self._spans(connection, stage)
        # An answer may cite only the spans the request carried, so a narrow answer is checked against the narrow set.
        sent = selection.narrow(spans) if self._narrow(stage) else spans
        parse = selection.parse_notes if stage["task"] == selection.NOTES_TASK else selection.parse
        try:
            result = parse(content, sent)
        except selection.Invalid as error:
            if self._expands(stage, spans):
                # An id outside the narrow pass may be valid at level 1, so it is not fed back.
                feedback = None if str(error) == selection.UNKNOWN_ID_ERROR else str(error)
                return self._expand(connection, stage, values, feedback)
            return self._finish(connection, stage, "failed", problem="invalid_result", detail=str(error), **values)
        if result.get("abstained") and self._expands(stage, spans):
            return self._expand(connection, stage, values, None)
        self._finish(connection, stage, "complete", result=encode(result), **values)

    def _narrow(self, stage):
        """Level 0 of the source-selection ladder: the request carried headings and items only."""
        return stage["task"] == selection.TASK and json.loads(stage["requested"]).get("context_level", 0) == 0

    def _expands(self, stage, spans):
        """A narrow source-selection answer that abstains or fails widens to every span, once."""
        return self._narrow(stage) and len(selection.narrow(spans)) < len(spans)

    def _expand(self, connection, stage, values, detail):
        """The narrow pass is superseded. Its validation message, if any, carries into the wider request."""
        self._finish(connection, stage, "skipped", problem="expanded", detail=detail, **values)
        stages.expand(connection, stage)

    def _cancel(self, stage, _):
        try:
            confirmed = queue_client.cancel(self.provider, stage["external_id"])
        except queue_client.QueueError:
            confirmed = None
        with write_transaction(self.engine) as connection:
            current = self._held(connection, stage)
            if not current:
                return
            if confirmed is None:
                self._retry_later(connection, current)
            else:
                self._release(connection, current, remote_cancel="confirmed" if confirmed else "unconfirmed")


def _reported(view):
    value = view.get("provenance")
    return value if isinstance(value, dict) else {}


def _execution(view):
    """What the queue reports. Nothing here can verify it, so the executed model stays unknown."""
    reported = _reported(view)

    def elapsed(start, end):
        a, b = view.get(start), view.get(end)
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (a, b)):
            return None
        return round(b - a, 3)

    alias = reported.get("model_alias") if isinstance(reported.get("model_alias"), str) else None
    fingerprint = reported.get("artifact_fingerprint")
    return {
        "executed_model": None,
        "reported_model": alias,
        "fingerprint": fingerprint if isinstance(fingerprint, str) else None,
        "queue_seconds": elapsed("created_at", "started_at"),
        "compute_seconds": elapsed("started_at", "finished_at"),
    }


def _heartbeat(database: Path):
    return database.with_name(database.name + ".worker")


def worker_status(database: Path, now=None):
    try:
        seen = _heartbeat(database).stat().st_mtime
    except OSError:
        return {"alive": False}
    return {"alive": (now or time.time()) - seen < HEARTBEAT_STALE_SECONDS}


def claim_single_instance(database: Path):
    """An exclusive lock held for the life of the returned file."""
    handle = database.with_name(database.name + ".worker.lock").open("a")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        handle.close()
        raise RuntimeError("Another worker is already running for this database") from error
    return handle


def run(worker, database: Path, stop: Event, interval=1.0):
    """Tick until stopped. One failing stage must not end the loop."""
    with claim_single_instance(database):
        while not stop.is_set():
            _heartbeat(database).touch()
            try:
                busy = worker.tick()
            except Exception:
                log.exception("Worker tick failed")
                busy = False
            if not busy:
                stop.wait(interval)


def supervise(run_child, stop: Event, clock=time.monotonic):
    """Restart the worker when it exits, doubling the delay while it keeps failing."""
    delay = 1
    while not stop.is_set():
        started = clock()
        code = run_child()
        if code == ALREADY_RUNNING or stop.is_set():
            return code
        delay = 1 if clock() - started >= BACKOFF_CAP else min(delay * 2, BACKOFF_CAP)
        log.warning("Worker exited with %s. Restarting in %ss.", code, delay)
        stop.wait(delay)
    return 0


def main(argv=None):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    argv = sys.argv[1:] if argv is None else argv
    path, url = os.environ.get("STOCKPOT_PLATFORM_DB"), os.environ.get("STOCKPOT_PLATFORM_INFERENCE_URL")
    if not path or not url:
        raise SystemExit("Set STOCKPOT_PLATFORM_DB and STOCKPOT_PLATFORM_INFERENCE_URL")
    stop = Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    if "--child" in argv:
        database = Path(path).resolve()
        engine = open_database(database)
        try:
            run(Worker(engine, queue_client.from_environment()), database, stop)
        except RuntimeError as error:
            log.error("%s", error)
            return ALREADY_RUNNING
        finally:
            engine.dispose()
        return 0

    def run_child():
        child = subprocess.Popen([sys.executable, "-m", "platform_app.worker", "--child"])
        while child.poll() is None:
            if stop.wait(0.5):
                child.terminate()
                child.wait(timeout=30)
        return child.returncode

    return supervise(run_child, stop)


if __name__ == "__main__":
    raise SystemExit(main())
