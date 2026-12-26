"""One tick of the worker: claim a due stage, ask the queue, apply the answer.

Each tick claims one due stage in a short transaction, calls the queue with no
transaction open, then applies the answer only if the claim still holds. Ticks
alternate between import stages here and owner jobs in `owner_work`.
"""

from dataclasses import replace
import json
import time

from platform_app import (conversion_generate, conversion_suggestions, evaluation_queue, food_resolution, import_decisions, import_limits,
                          owned_jobs, owner_work, queue_client, recognition, selection, stages)
from platform_app.database import one, read_transaction, write_transaction
from platform_app.persistence import encode, execute, uid
from platform_app.worker_log import log_failure

LEASE_SECONDS = 120

# Owner kind to handler. A job whose owner is not listed here is never sent.
HANDLERS: dict[str, owner_work.Handler] = {
    # `conversion_suggestions` imports `conversion_generate`, so the two only meet here.
    conversion_generate.OWNER: replace(conversion_generate.HANDLER, advance=conversion_suggestions.advance),
    evaluation_queue.OWNER: evaluation_queue.HANDLER,
    food_resolution.OWNER: food_resolution.HANDLER,
    recognition.OWNER: recognition.HANDLER,
}

DUE = """SELECT * FROM import_stages
    WHERE next_at <= :now AND (lease_until IS NULL OR lease_until <= :now)
    AND (state IN ('queued', 'submitted') OR (remote_cancel = 'requested' AND external_id IS NOT NULL))
    ORDER BY next_at, rowid LIMIT 1"""
ABANDONED = """SELECT * FROM import_stages
    WHERE lease_until <= :now AND (state = 'sending' OR (state = 'cancelled' AND external_id IS NULL
    AND remote_cancel = 'requested'))"""


class Worker:
    def __init__(self, engine, provider, clock=time.time, handlers=None):
        self.engine = engine
        self.provider = provider
        self.clock = clock
        self._paths = [self._tick_import, owner_work.OwnerWork(
            engine, provider, clock, HANDLERS if handlers is None else handlers).tick]

    def tick(self) -> bool:
        """Make at most one queue call, for import stages and owner jobs in turn. False when nothing is due."""
        for path in tuple(self._paths):
            self._paths.append(self._paths.pop(0))  # Before the work, so a path that fails still yields.
            if path():
                return True
        return False

    def _tick_import(self) -> bool:
        self._recover()
        claim = self._claim()
        if not claim:
            return False
        kind, stage, work = claim
        {"submit": self._submit, "poll": self._poll, "cancel": self._cancel}[kind](stage, work)
        return True

    def _delay(self, backoff):
        return self.clock() + queue_client.retry_delay(backoff)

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
                if stage["state"] == "sending":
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
                reason = stages.limit_reason(connection, stage)
                if reason:
                    self._finish(connection, stage, "needs_attention", problem="limit_reached",
                                 detail=stages.limit_message(reason))
                    return None
                try:
                    work = self._request(connection, stage)
                except selection.NotSendable as error:
                    self._finish(connection, stage, "failed", problem="not_sendable", detail=str(error))
                    return None
                except Exception:
                    # Left queued, this stage would stay first in line and block every other one.
                    log_failure("Cannot prepare stage %s", stage["id"])
                    self._finish(connection, stage, "failed", problem="internal_error",
                                 detail="The check could not be prepared.")
                    return None
                if work is None:
                    self._finish(connection, stage, "failed", problem="unknown_task",
                                 detail="This version has no workflow for the check.")
                    return None
                # The intent is committed before anything leaves this process.
                values.update(state="sending", problem=None, detail=None,
                              prompt_sha256=owned_jobs.prompt_hash(work["payload"]["messages"]))
            self._update(connection, stage["id"], **values)
        return kind, stage, work

    def _evidence(self, connection, stage):
        row = one(connection, "SELECT evidence FROM import_runs WHERE import_id = :import",
                  **{"import": stage["import_id"]})
        return json.loads(row["evidence"]) if row else {"spans": []}

    def _request(self, connection, stage):
        task = stage["task"]
        if task not in (selection.TASK, selection.NOTES_TASK):
            return None
        messages = import_decisions.prompt(task, self._evidence(connection, stage)["spans"],
                                           json.loads(stage["scope"]), feedback=self._feedback(connection, stage))
        return queue_client.submission(messages, json.loads(stage["requested"]), task=task,
                                       group_id=stage["import_id"], idempotency_key=stage["client_key"])

    def _feedback(self, connection, stage):
        """A retry, or the wider pass after an invalid narrow answer, carries the validation message back.

        It looks back past requests for the same scope that judged no answer, such as one that
        was cancelled or may not have arrived: a queue refuses one key with other content.
        A regeneration starts clean.
        """
        scope = stage["scope"]
        while stage["request_after"] and not stage["request_key"].startswith("internal:regenerate:"):
            stage = one(connection, """SELECT state, problem, detail, scope, request_after, request_key
                FROM import_stages WHERE id = :id""", id=stage["request_after"])
            if not stage:
                return None
            if stage["problem"] in ("invalid_result", "expanded"):
                return stage["detail"]
            if stage["state"] == "complete" or stage["scope"] != scope:
                return None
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
            if isinstance(failure, queue_client.NotSent):
                # A row that reached the queue is never sent again, so there is no earlier hash to put back.
                self._update(connection, current["id"], prompt_sha256=None)
            if current["state"] == "cancelled":
                if job_id:
                    self._release(connection, current, external_id=job_id, next_at=0)
                elif isinstance(failure, queue_client.Rejected):
                    # The queue holds no job, and the submission still costs its call.
                    self._release(connection, current, remote_cancel="confirmed", problem="rejected")
                else:
                    unsent = isinstance(failure, queue_client.NotSent)
                    self._release(connection, current, remote_cancel=None if unsent else "unconfirmed")
            elif job_id:
                self._release(connection, current, state="submitted", external_id=job_id,
                              backoff=0, next_at=self._delay(0))
            elif isinstance(failure, queue_client.NotSent):
                self._retry_later(connection, current, state="queued", problem="queue_unreachable",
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
                try:
                    self._apply(connection, current, view)
                except Exception:
                    log_failure("Could not save what became of stage %s", stage["id"])
                    raise

    def _apply(self, connection, stage, view):
        status = view["status"]
        execution = encode(queue_client.execution(view))
        self._update(connection, stage["id"], **import_limits.timing(stage, view))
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
        try:
            content, missing = queue_client.answer(view), None
        except ValueError as error:
            content, missing = None, str(error)
        if content is not None:
            values["raw_output"], values["raw_output_cut"] = owned_jobs.bounded(content)
        if queue_client.substituted(view, json.loads(stage["requested"])):
            return self._finish(connection, stage, "failed", problem="model_substituted",
                                detail="The queue ran a different model than the one selected.", **values)
        if content is None:
            return self._finish(connection, stage, "failed", problem="invalid_result", detail=missing, **values)
        outcome = import_decisions.evaluate(stage["task"], content, self._evidence(connection, stage),
                                            json.loads(stage["scope"]))
        if outcome.decisions:
            values["decisions"] = encode(outcome.decisions)
        if outcome.widened:
            # The narrow pass is superseded. Its validation message, if any, carries into the wider request.
            self._finish(connection, stage, "superseded", problem="expanded", detail=outcome.feedback, **values)
            return stages.expand(connection, stage, outcome.widened)
        if outcome.error:
            return self._finish(connection, stage, "failed", problem="invalid_result", detail=outcome.error, **values)
        self._finish(connection, stage, "complete", result=encode(outcome.result), **values)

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
