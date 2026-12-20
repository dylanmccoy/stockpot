"""Submit, poll and cancel against the local nonstreaming queue. Loopback only."""

import ipaddress
import json
import os
import re
from dataclasses import dataclass
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlsplit

MAX_RESPONSE_BYTES = 1_000_000
JOB_ID = re.compile(r"[A-Za-z0-9._-]{1,128}")
# Substitution of another model is permitted only by choosing "auto".
MODEL_POLICIES = ("default", "auto")
# always: check every import. uncertain: check only drafts that need a second opinion. disabled: no checks.
VERIFICATIONS = ("always", "uncertain", "disabled")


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

    def __post_init__(self):
        parsed = urlsplit(self.url)
        try:
            loopback = ipaddress.ip_address(parsed.hostname or "").is_loopback
        except ValueError:
            loopback = parsed.hostname == "localhost"
        if parsed.scheme != "http" or not loopback or parsed.username or parsed.password or parsed.path not in ("", "/"):
            raise ValueError("The inference queue must be a loopback http:// address")
        if self.model_policy not in MODEL_POLICIES:
            raise ValueError("Model policy must be default or auto. Exact selection cannot be enforced or verified.")
        if self.verification not in VERIFICATIONS:
            raise ValueError("Verification must be always, uncertain or disabled.")


def from_environment():
    """None when no queue is configured. Nothing is then sent anywhere."""
    url = os.environ.get("STOCKPOT_PLATFORM_INFERENCE_URL")
    if not url:
        return None
    return Provider(url, os.environ.get("STOCKPOT_PLATFORM_INFERENCE_MODEL_POLICY") or "default",
                    verification=os.environ.get("STOCKPOT_PLATFORM_INFERENCE_VERIFICATION") or "always")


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


def cancel(provider, job_id):
    """True when the queue confirms nothing more will run. Older brokers cancel queued jobs only."""
    status, value = _exchange(provider, "DELETE", "/queue/jobs/" + job_id)
    if status not in (200, 404):
        raise Uncertain("The local queue did not answer the cancellation.")
    return value.get("cancelled") is True or value.get("status") in ("completed", "failed", "cancelled")
