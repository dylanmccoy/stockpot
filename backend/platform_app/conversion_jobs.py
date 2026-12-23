"""What one conversion review's local jobs show, and how they stop.

Imports `owned_jobs` only, so `conversion` and `history` can use it without a cycle. The request
and the handler are in `conversion_generate`.
"""
import json
import time

from platform_app import owned_jobs
from platform_app.persistence import execute

OWNER = "conversion"
TASK = "graph-conversion"


def latest(connection, household, conversion_id):
    return owned_jobs.latest(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id)


def retries_left(connection, household, conversion_id):
    return owned_jobs.retries_left(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id,
                                   task=TASK)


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
    return {**owned_jobs.describe(job), "attempt": job["attempt"],
            "input_version": job["input_version"], "source_digest": frozen["source_digest"],
            "versions": frozen["versions"], "outcome": outcome,
            "provider_status": job["provider_status"],
            "requested": json.loads(job["requested"]) if job["requested"] else None,
            "execution": json.loads(job["execution"]) if job["execution"] else None,
            "retries_left": retries_left(connection, household, conversion_id)}


def stop(connection, household, conversion_id):
    """Ask every unfinished request of this review to stop, in the caller's transaction."""
    owned_jobs.stop(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id, now=time.time())


def forget_recipe(connection, household, recipe_id):
    """Permanent removal deletes the wording the jobs of this recipe's reviews carry."""
    ids = execute(connection, "SELECT id FROM conversions WHERE recipe_id = :id", id=recipe_id).scalars().all()
    for conversion_id in ids:
        owned_jobs.forget(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id,
                          now=time.time())
