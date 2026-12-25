"""Dispatch owned jobs through registered owner handlers. `Worker.tick` drives it.

An owner feature registers one `Handler` under its owner kind. Nothing else reaches the queue: a job
without a handler is stopped before it is sent. The storage rules live in `owned_jobs`.
"""

from collections.abc import Callable
from dataclasses import dataclass
import json
import math

from platform_app import owned_jobs, queue_client
from platform_app.database import read_transaction, write_transaction
from platform_app.persistence import encode, storable
from platform_app.worker_log import log_failure

DETAIL_LIMIT = 500


class Refused(Exception):
    """The actor may not use this owner, or the frozen input does not match its digest. A safe message."""


class Superseded(Exception):
    """The owner record moved on from the job's input version."""


class Invalid(Exception):
    """The answer breaks the owner's contract. The safe message can feed the next attempt."""


@dataclass(frozen=True)
class Handler:
    """What one owner kind supplies. `job` is the owned job as a dict, including its frozen input.

    load(connection, job)            In the claim transaction. Check the actor's access, the owner version and
                                     the input digest, then return the chat messages to send. Writes nothing.
    validate(job, answer)            No transaction. Return a JSON result, or raise Invalid. Finish well within
                                     the 120 second lease, or the answer is dropped and polled again.
    apply(connection, job, result)   In the publishing transaction. Check access and version again, then write.

    advance(engine, now, provider)   Optional. Called before each claim, so an owner can queue its next job, such as
                                     after one ended without an answer. Makes no queue call.
    group(job)                       Optional. The queue's group for a job, when the owner ID must not be sent.
    needs_images                     Its messages hold a picture. Refused before load when the provider takes none.

    load and apply raise Refused or Superseded. Any other error ends the job as an internal error, and
    whatever apply wrote is rolled back.
    """

    tasks: frozenset[str]
    load: Callable
    validate: Callable
    apply: Callable
    advance: Callable | None = None
    group: Callable | None = None
    needs_images: bool = False


# Owner kind to handler. `conversion_generate`, `evaluation_queue`, `food_resolution` and `recognition` add their own.
HANDLERS: dict[str, Handler] = {}


class OwnerWork:
    def __init__(self, engine, provider, clock, handlers):
        self.engine = engine
        self.provider = provider
        self.clock = clock
        self.handlers = handlers
        self.registered = {(kind, task) for kind, handler in handlers.items() for task in handler.tasks}

    def tick(self) -> bool:
        """Advance at most one job by one submit, poll or cancel. False when nothing is due."""
        for kind, handler in self.handlers.items():
            if handler.advance:
                try:
                    handler.advance(self.engine, self.clock(), self.provider)
                except Exception:
                    log_failure("The %s handler could not queue its next job", kind)
        with read_transaction(self.engine) as connection:
            if not owned_jobs.due(connection, now=self.clock(), registered=self.registered):
                return False
        with write_transaction(self.engine) as connection:
            job = owned_jobs.claim(connection, now=self.clock(), registered=self.registered)
            if job is None:
                return False
            request = self._load(connection, job) if job["kind"] == "submit" else None
        if job["kind"] == "submit":
            if request:
                self._submit(job, request)
        elif job["kind"] == "poll":
            self._poll(job)
        else:
            self._cancel(job)
        return True

    def _claim_of(self, job):
        return {"household_id": job["household_id"], "token": job["claim_token"], "now": self.clock()}

    def _retry_at(self, job):
        return self.clock() + queue_client.retry_delay(job["backoff"])

    def _record(self, job, write):
        """Run `write(connection, current job, claim)` if the claim still holds. A late answer changes nothing."""
        try:
            with write_transaction(self.engine) as connection:
                claim = self._claim_of(job)  # One reading of the clock, so the lease cannot expire halfway.
                try:
                    current = owned_jobs.held(connection, **claim)
                except owned_jobs.StaleClaim:
                    return
                write(connection, current, claim)
        except Exception:
            log_failure("Could not save what became of job %s", job["id"])
            raise

    def _guarded(self, connection, job, claim, step, *, unsent):
        """Run an owner callback. Undo its writes and close the job if it raises. True when it succeeded."""
        claim = {**claim, "unsent": unsent}
        try:
            with connection.begin_nested():
                step()
            return True
        except Superseded as error:
            owned_jobs.record_superseded(connection, **claim, detail=_short(error))
        except Refused as error:
            owned_jobs.record_failed(connection, **claim, problem="refused", detail=_short(error))
        except Exception:
            log_failure("The %s handler failed for job %s", job["owner_kind"], job["id"])
            owned_jobs.record_failed(connection, **claim, problem="internal_error",
                                     detail="The job could not be processed.")
        return False

    def _load(self, connection, job):
        """The request to send, or None when the owner refused. The claim commits either way."""
        built, claim = [], self._claim_of(job)
        handler = self.handlers[job["owner_kind"]]

        def step():
            if handler.needs_images and not self.provider.images:
                raise Refused(queue_client.TEXT_ONLY)
            messages = handler.load(connection, job)
            requested = owned_jobs.request(connection, **claim, requested={
                "model_policy": self.provider.model_policy, "priority": self.provider.priority})
            built.append(queue_client.submission(messages, requested, task=job["task"],
                                                 group_id=handler.group(job) if handler.group else job["owner_id"],
                                                 idempotency_key=job["id"]))
            owned_jobs.record_prompt(connection, **claim, messages=messages)
            encode(built[0])  # Unsendable messages are the handler's error, not the queue's.

        return built[0] if self._guarded(connection, job, claim, step, unsent=True) else None

    def _submit(self, job, request):
        try:
            remote_id, failure = queue_client.submit(self.provider, request), None
        except queue_client.QueueError as error:
            remote_id, failure = None, error

        def write(connection, current, claim):
            if remote_id:
                owned_jobs.acknowledge(connection, **claim, remote_id=remote_id,
                                       next_due=self.clock() + queue_client.retry_delay(0))
            elif isinstance(failure, queue_client.NotSent):
                owned_jobs.not_sent(connection, **claim, next_due=self._retry_at(current),
                                    earlier_prompt=job["prompt_sha256"])
            elif not isinstance(failure, queue_client.Rejected):
                owned_jobs.uncertain(connection, **claim)
            elif current["cancel_requested"]:
                owned_jobs.record_cancelled(connection, **claim, problem=None)
            else:
                owned_jobs.record_failed(connection, **claim, problem="rejected", detail=str(failure))

        self._record(job, write)

    def _poll(self, job):
        try:
            view, failure = queue_client.poll(self.provider, job["remote_id"]), None
        except queue_client.QueueError as error:
            view, failure = None, error
        # The owner's check may be slow, so it runs before the transaction.
        judged = self._judge(job, view) if view and view["status"] == "completed" else (None, None, None)

        def write(connection, current, claim):
            if failure:
                if current["cancel_requested"]:
                    owned_jobs.release(connection, **claim, next_due=self.clock())
                elif isinstance(failure, (queue_client.UnknownJob, queue_client.Oversized)):
                    problem = "unknown_job" if isinstance(failure, queue_client.UnknownJob) else "response_too_large"
                    owned_jobs.record_failed(connection, **claim, problem=problem, detail=str(failure))
                else:
                    owned_jobs.release(connection, **claim, next_due=self._retry_at(current), problem="poll_failed",
                                       detail=str(failure))
                return
            status = view["status"]
            execution = queue_client.execution(view)
            owned_jobs.record_report(connection, **claim, status=status[:40],
                                     execution={**execution, "compute_seconds": _active_seconds(view, execution)})
            if status not in owned_jobs.ENDED:
                # Queued, running or back to queued after preemption. None of these is a failure.
                owned_jobs.release(connection, **claim, next_due=(
                    self.clock() if current["cancel_requested"] else self._retry_at(current)))
            elif current["cancel_requested"]:
                owned_jobs.record_cancelled(connection, **claim, problem=(
                    "remote_cancelled" if status == "cancelled" else "finished_after_cancel"))
            elif status != "completed":
                error = view.get("error")
                owned_jobs.record_failed(connection, **claim,
                                         detail=error[:DETAIL_LIMIT] if isinstance(error, str) else None)
            else:
                answer, result, refused = judged
                if answer is not None:  # Before the result, whose own writes may be undone.
                    owned_jobs.keep_answer(connection, **claim, answer=answer)
                if refused:
                    owned_jobs.record_failed(connection, **claim, problem=refused[0], detail=refused[1])
                else:
                    self._publish(connection, current, claim, result)

        self._record(job, write)

    def _judge(self, job, view):
        """What a completed job answered: its text, its validated result, and else the problem and detail that end it."""
        try:
            text, missing = queue_client.answer(view), None
        except ValueError as error:
            text, missing = None, ("invalid_result", str(error))
        if queue_client.substituted(view, json.loads(job["requested"])):
            return text, None, ("model_substituted", "The queue ran a different model than the one selected.")
        if missing:
            return None, None, missing
        try:
            return text, self.handlers[job["owner_kind"]].validate(job, text), None
        except Invalid as error:
            return text, None, ("invalid_result", _short(error))
        except Exception:
            log_failure("The %s handler could not check job %s", job["owner_kind"], job["id"])
            return text, None, ("internal_error", "The answer could not be checked.")

    def _publish(self, connection, job, claim, result):
        def step():
            owned_jobs.complete(connection, **claim, owner_version=job["input_version"], result=result)
            self.handlers[job["owner_kind"]].apply(connection, job, result)

        self._guarded(connection, job, claim, step, unsent=False)

    def _cancel(self, job):
        try:
            confirmed = queue_client.cancel(self.provider, job["remote_id"])
        except queue_client.QueueError:
            confirmed = None

        def write(connection, current, claim):
            if confirmed is None:
                owned_jobs.release(connection, **claim, next_due=self._retry_at(current))
            else:
                owned_jobs.record_cancelled(connection, **claim, problem=(
                    "remote_cancelled" if confirmed else "remote_unconfirmed"))

        self._record(job, write)


def _active_seconds(view, execution):
    """Time the queue says it computed. None when that cannot be told from an interrupted job's times.

    The broker keeps the first start time across a preemption, so its intervals are summed when it lists
    them. Without them, more than one attempt leaves the time unknown.
    """
    history = view.get("attempt_history")
    if isinstance(history, list) and history:
        total = 0.0
        for entry in history:
            if not isinstance(entry, dict):
                return None
            try:
                seconds = float(entry["ended_at"]) - float(entry["started_at"])
            except (KeyError, TypeError, ValueError, OverflowError):
                return None
            if not math.isfinite(seconds) or seconds < 0:
                return None
            total += seconds
        return round(total, 3) if math.isfinite(total) else None
    attempts = view.get("attempts")
    if isinstance(attempts, int) and attempts > 1:
        return None
    return execution["compute_seconds"]


def _short(error):
    """A bounded message that can be stored. A handler may echo a lone surrogate from the answer."""
    return storable(str(error))[:DETAIL_LIMIT]
