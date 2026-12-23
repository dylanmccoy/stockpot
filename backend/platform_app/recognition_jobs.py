"""What one image's local readings show, why another cannot start, and how they stop.

`image_source` uses this without a cycle. The request, acceptance and handler are in `recognition`.
"""
import json
import time

from platform_app import owned_jobs, queue_client
from platform_app.database import one
from platform_app.persistence import execute

OWNER = "image_source"
TASK = "image-recognition"
# The stored copy, before it is encoded. Shrinking a page would need proof that small print stays readable.
MAX_SENT_BYTES = 10 * 1024 * 1024

APPROVED = "This image is already approved."
TOO_LARGE = f"This page is larger than {MAX_SENT_BYTES // 1024 ** 2} MiB ({MAX_SENT_BYTES:,} bytes), the most one request sends."
ALREADY = "A request is already running."
STOPPING = "The last request is still stopping."
SPENT = f"This image has used its {owned_jobs.RETRY_LIMIT} retries."


def _owner(row):
    return {"household_id": row["household_id"], "owner_kind": OWNER, "owner_id": row["id"]}


def latest(connection, row):
    return owned_jobs.latest(connection, **_owner(row))


def unconfigured(provider):
    """Why the settings allow no page to be sent, or None."""
    return queue_client.turned_off(provider) or (None if provider.images else queue_client.TEXT_ONLY)


def refusal(connection, row, provider):
    """Why this image cannot be read now, or None. `row` is the image with its text version and byte size."""
    if row["state"] != "review":
        return APPROVED
    reason = unconfigured(provider)
    if reason:
        return reason
    if row["byte_size"] > MAX_SENT_BYTES:
        return TOO_LARGE
    job = latest(connection, row)
    if not job or job["input_version"] != row["version"]:
        return None
    if job["state"] in owned_jobs.RUNNING:
        return STOPPING if job["cancel_requested"] else ALREADY
    if job["state"] == "needs_attention":
        return job["detail"] or "The last request cannot continue."
    if job["state"] != "uncertain" and not owned_jobs.retries_left(connection, **_owner(row), task=TASK):
        return SPENT
    return None


def accepted(connection, job_id):
    return one(connection, "SELECT * FROM image_reading_decisions WHERE job_id = :job", job=job_id)


def _reading(connection, job, result):
    if not result or result["decision"] != "read":
        return None
    decided = accepted(connection, job["id"])
    return {"spans": result["spans"], "decisions": json.loads(decided["decisions"]) if decided else None,
            "accepted_version": decided["accepted_version"] if decided else None}


def view(connection, row):
    """The latest request and what it read, or None before the first one."""
    job = latest(connection, row)
    if not job:
        return None
    frozen = json.loads(job["frozen_input"])
    result = json.loads(job["result"]) if job["result"] else None
    return {**owned_jobs.describe(job), "attempt": job["attempt"], "input_version": job["input_version"],
            "image_digest": frozen["image_digest"], "versions": (result or frozen)["versions"],
            "outcome": ("read" if result["decision"] == "read" else "abstained") if result else None,
            "provider_status": job["provider_status"],
            "requested": json.loads(job["requested"]) if job["requested"] else None,
            "execution": json.loads(job["execution"]) if job["execution"] else None,
            "retries_left": owned_jobs.retries_left(connection, **_owner(row), task=TASK),
            "reading": _reading(connection, job, result)}


def local(connection, row, provider):
    """What the request button needs, from the settings and saved rows only. Nothing is contacted."""
    reason = refusal(connection, row, provider)
    return {"configured": queue_client.turned_off(provider) is None,
            "images": bool(provider and provider.images), "destination": provider.url if provider else None,
            "reason": reason, "can_recognize": reason is None}


def stop(connection, row):
    owned_jobs.stop(connection, **_owner(row), now=time.time())


def forget(connection, row):
    """Delete every reading of an image that is being removed, and stop its request."""
    execute(connection, "DELETE FROM image_reading_decisions WHERE source_id = :id", id=row["id"])
    owned_jobs.forget(connection, **_owner(row), now=time.time())
