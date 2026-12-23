"""Submit, poll and cancel against the local nonstreaming queue. Loopback only."""

import ipaddress
import json
import math
import os
import re
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlsplit

MAX_RESPONSE_BYTES = 1_000_000
JOB_ID = re.compile(r"[A-Za-z0-9._-]{1,128}")
SHA256 = re.compile(r"[0-9a-f]{64}")
# What an installation can choose. Only one evaluation run can ask for `exact`, because it names its model.
# Substitution of another model is permitted only by choosing "auto".
MODEL_POLICIES = ("default", "auto")
# always: check every import. uncertain: check only drafts that need a second opinion. disabled: no checks.
VERIFICATIONS = ("always", "uncertain", "disabled")
# An older queue has no health route. It answers 404 for this job, which is never issued.
PROBE_JOB = "stockpot-availability-check"
# The states of a queue that runs jobs. Each names its mode, never the model a request gets.
RUNNING = ("full", "low", "coding")
READY = ("The queue is ready and taking work. A request may still wait for its turn or its model. "
         "This does not show which model will answer.")
# An idle queue with no model loaded reports the same state as one that makes way for other work.
PAUSED = ("The queue is paused. A request waits there until it resumes. It may be keeping memory free until work "
          "arrives, or the computer may be busy. The queue does not say which.")
UNKNOWN_STATE = "The queue answered, but it does not say that it is ready or paused. A request might wait there."
NO_HEALTH = ("The queue answered, but it cannot report its state. It may be paused. "
             "This does not show that a model is ready.")
NOT_CONFIGURED = "Local AI is not configured"
DISABLED = "Local AI checks are turned off"
TEXT_ONLY = "The local queue is set up for text only"


class QueueError(Exception):
    """A safe message about the local queue."""


class NotSent(QueueError):
    """Nothing reached the queue, so sending again cannot duplicate work."""


class Uncertain(QueueError):
    """The queue may or may not hold the job."""


class Oversized(Uncertain):
    pass


class Rejected(QueueError):
    """The queue refused the request and holds no job."""


class UnknownJob(QueueError):
    pass


@dataclass(frozen=True)
class Provider:
    url: str
    model_policy: str = "default"
    priority: int = 0
    timeout: float = 10
    verification: str = "always"
    images: bool = False  # The operator says the model reads pictures. Nothing here can check it.

    def __post_init__(self):
        parsed = urlsplit(self.url)
        try:
            loopback = ipaddress.ip_address(parsed.hostname or "").is_loopback
        except ValueError:
            loopback = parsed.hostname == "localhost"
        if parsed.scheme != "http" or not loopback or parsed.username or parsed.password or parsed.path not in ("", "/"):
            raise ValueError("The inference queue must be a loopback http:// address")
        if self.model_policy not in MODEL_POLICIES:
            raise ValueError("Model policy must be default or auto. Exact selection belongs to one evaluation run.")
        if self.verification not in VERIFICATIONS:
            raise ValueError("Verification must be always, uncertain or disabled.")


def from_environment():
    """None when no queue is configured. Nothing is then sent anywhere."""
    url = os.environ.get("STOCKPOT_PLATFORM_INFERENCE_URL")
    if not url:
        return None
    images = os.environ.get("STOCKPOT_PLATFORM_INFERENCE_IMAGES") or "off"
    if images not in ("on", "off"):
        raise ValueError("STOCKPOT_PLATFORM_INFERENCE_IMAGES must be on or off.")
    return Provider(url, os.environ.get("STOCKPOT_PLATFORM_INFERENCE_MODEL_POLICY") or "default",
                    verification=os.environ.get("STOCKPOT_PLATFORM_INFERENCE_VERIFICATION") or "always",
                    images=images == "on")


def turned_off(provider):
    """Why the settings send nothing to the queue, or None."""
    if provider is None:
        return NOT_CONFIGURED
    return DISABLED if provider.verification == "disabled" else None


def retry_delay(backoff):
    """Seconds until the next poll or attempt to reach the queue: 2, doubling to 60."""
    return min(2 * 2 ** min(backoff, 16), 60)


def submission(messages, requested, *, task, group_id, idempotency_key):
    """One nonstreaming submission. `requested` holds the frozen model policy, its model if exact, and priority."""
    policy = {"mode": requested["model_policy"]}
    if requested["model_policy"] == "exact":
        policy["model"] = requested["model"]
    return {
        "payload": {"stream": False, "temperature": 0, "response_format": {"type": "json_object"},
                    "messages": messages},
        "priority": requested["priority"], "client": "recipe", "task": task,
        "group_id": group_id, "idempotency_key": idempotency_key,
        "model_policy": policy,
    }


def _exchange(provider, method, path, body=None):
    """One request. HTTPConnection ignores environment proxies and never follows redirects."""
    parsed = urlsplit(provider.url)
    connection = HTTPConnection(parsed.hostname, parsed.port or 80, timeout=provider.timeout)
    try:
        try:
            connection.connect()
        except OSError as error:
            raise NotSent("The local queue is unreachable.") from error
        try:
            data = json.dumps(body).encode() if body is not None else None
            connection.request(method, path, body=data,
                               headers={"Content-Type": "application/json"} if data else {})
            response = connection.getresponse()
            raw = response.read(MAX_RESPONSE_BYTES + 1)
        except (OSError, HTTPException) as error:
            raise Uncertain("The local queue did not answer.") from error
    finally:
        connection.close()
    if len(raw) > MAX_RESPONSE_BYTES:
        raise Oversized("The local queue response is too large.")
    try:
        value = json.loads(raw)
        # A lone surrogate is valid JSON but cannot be stored.
        value = json.loads(json.dumps(value, ensure_ascii=False).encode("utf-8", "replace"))
    except (ValueError, UnicodeError, RecursionError):
        value = None
    return response.status, value if isinstance(value, dict) else {}


def submit(provider, request):
    """Send once. Returns the external job id."""
    status, value = _exchange(provider, "POST", "/queue/submit", request)
    if 400 <= status < 500:
        raise Rejected("The local queue refused the request.")
    job_id = value.get("job_id")
    if status not in (200, 202) or not isinstance(job_id, str) or not JOB_ID.fullmatch(job_id):
        raise Uncertain("The local queue did not acknowledge a job.")
    return job_id


def poll(provider, job_id):
    status, value = _exchange(provider, "GET", "/queue/jobs/" + job_id)
    if status == 404:
        raise UnknownJob("The local queue has no record of this job.")
    if status != 200 or not isinstance(value.get("status"), str):
        raise Uncertain("The local queue returned no job status.")
    return value


def _state(provider):
    """What the queue says about itself. Its capabilities say no more about readiness, or about pictures."""
    status, value = _exchange(provider, "GET", "/health")
    if status == 404:
        try:
            poll(provider, PROBE_JOB)
        except UnknownJob:
            pass
        return NO_HEALTH
    state = value.get("state")
    if status != 200 or not isinstance(state, str):
        raise Uncertain("The local queue returned no state.")
    if state == "paused":
        return PAUSED
    return READY if state in RUNNING and value.get("status") == "ok" else UNKNOWN_STATE


def availability(provider):
    """Whether the queue answers, and its state. Hold no transaction while it waits."""
    try:
        message = _state(provider)
    except NotSent:
        return {"destination": provider.url, "available": False, "message": "The queue cannot be reached."}
    except QueueError:
        return {"destination": provider.url, "available": False, "message": "The queue gave no valid answer."}
    return {"destination": provider.url, "available": True, "message": message}


def cancel(provider, job_id):
    """True when the queue confirms nothing more will run. Older brokers cancel queued jobs only."""
    status, value = _exchange(provider, "DELETE", "/queue/jobs/" + job_id)
    if status not in (200, 404):
        raise Uncertain("The local queue did not answer the cancellation.")
    return value.get("cancelled") is True or value.get("status") in ("completed", "failed", "cancelled")


def answer(view):
    """The text of a completed job, or ValueError."""
    try:
        content = view["result"]["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        content = None
    if not isinstance(content, str):
        raise ValueError("The queue result has no answer text.")
    return content


def _reported(view):
    value = view.get("provenance")
    return value if isinstance(value, dict) else {}


def substituted(view, requested):
    """Whether the queue reports another model than it selected, or than the one an exact request named.

    Only `auto` permits it. A model that is not reported is unknown, not substituted.
    """
    policy, reported = requested["model_policy"], _reported(view).get("model_alias")
    selected = requested["model"] if policy == "exact" else view.get("resolved_model")
    return bool(policy != "auto" and selected and reported and selected != reported)


def execution(view):
    """What the queue reports. Nothing here can verify it, so the executed model stays unknown."""
    reported = _reported(view)

    def elapsed(start, end):
        a, b = view.get(start), view.get(end)
        try:
            seconds = round(float(b) - float(a), 3) if all(isinstance(v, (int, float)) for v in (a, b)) else None
        except OverflowError:
            return None
        return seconds if seconds is not None and math.isfinite(seconds) else None

    def words(name):
        return reported[name] if isinstance(reported.get(name), str) else None

    # The broker describes the model file as an object. Its hash is null until the file has been read.
    artifact = reported.get("artifact_fingerprint")
    sha256 = artifact.get("sha256") if isinstance(artifact, dict) else None
    return {
        "executed_model": None,
        "reported_model": words("model_alias"),
        "fingerprint": words("artifact_fingerprint"),
        "model_revision": words("model_revision"),
        "sha256": sha256 if isinstance(sha256, str) and SHA256.fullmatch(sha256) else None,
        "runtime_build": words("runtime_build"),
        "queue_seconds": elapsed("created_at", "started_at"),
        "compute_seconds": elapsed("started_at", "finished_at"),
    }
