"""What one conversion review's local jobs show, and how they stop.

Imports `owned_jobs` only, so `conversion` and `history` can use it without a cycle. The request
and the handler are in `conversion_generate`.
"""
import json
import time

from platform_app import owned_jobs
from platform_app.database import one
from platform_app.persistence import execute

OWNER = "conversion"
TASK = "graph-conversion"
RUNNING = ("queued", "sending", "submitted")
# A job in one of these can still be stopped. The others have ended.
STOPPABLE = (*RUNNING, "uncertain", "needs_attention")


def latest(connection, household, conversion_id):
    return one(connection, """SELECT * FROM owned_jobs WHERE household_id = :h AND owner_kind = :kind
        AND owner_id = :id ORDER BY input_version DESC, attempt DESC LIMIT 1""",
        h=household, kind=OWNER, id=conversion_id)


def retries_left(connection, household, conversion_id):
    used = owned_jobs.budget(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id,
                             task=TASK)["retries"]
    return max(owned_jobs.RETRY_LIMIT - used, 0)


def view(connection, household, conversion_id):
    """The latest request and what became of it, or None before the first one."""
    job = latest(connection, household, conversion_id)
    if not job:
        return None
    frozen = json.loads(job["frozen_input"])
    result = json.loads(job["result"]) if job["result"] else None
    outcome = None
    if job["state"] == "complete" and result:
        outcome = "abstained" if result["decision"] == "unknown" else "applied"
    return {"job_id": job["id"], "state": job["state"], "attempt": job["attempt"],
            "input_version": job["input_version"], "source_digest": frozen["source_digest"],
            "versions": frozen["versions"], "outcome": outcome, "problem": job["problem"], "reason": job["detail"],
            "provider_status": job["provider_status"],
            "cancelling": bool(job["cancel_requested"]) and job["state"] in RUNNING,
            "requested": json.loads(job["requested"]) if job["requested"] else None,
            "execution": json.loads(job["execution"]) if job["execution"] else None,
            "retries_left": retries_left(connection, household, conversion_id)}


def stop(connection, household, conversion_id):
    """Ask every unfinished request of this review to stop, in the caller's transaction."""
    rows = execute(connection, """SELECT id, state FROM owned_jobs WHERE household_id = :h AND owner_kind = :kind
        AND owner_id = :id""", h=household, kind=OWNER, id=conversion_id).mappings().all()
    for row in rows:
        if row["state"] in STOPPABLE:
            owned_jobs.cancel(connection, household_id=household, job_id=row["id"], now=time.time())


def forget_recipe(connection, household, recipe_id):
    """Permanent removal deletes the wording the jobs of this recipe's reviews carry."""
    ids = execute(connection, "SELECT id FROM conversions WHERE recipe_id = :id", id=recipe_id).scalars().all()
    for conversion_id in ids:
        owned_jobs.forget(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id,
                          now=time.time())
