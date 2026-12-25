"""What one conversion review's local jobs show, how they stop, and which reviews the app opened by itself.

Imports only storage, so `conversion`, `history` and `recipes` can use it without a cycle. The request
and the handler are in `conversion_generate`.
"""
from datetime import datetime, timezone
import json
import time

from platform_app import owned_jobs
from platform_app.observations import Observation, record
from platform_app.persistence import execute

OWNER = "conversion"
TASK = "graph-conversion"

# A draft that the app opened after an import, and that no person has changed, asked for or decided.
UNTOUCHED = "json_extract(provenance, '$.automatic') IS NOT NULL"
# Such a draft is seen only while it holds an answer to look at.
SEEN = f"NOT ({UNTOUCHED} AND (state <> 'review' OR generated IS NULL))"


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


def adopt(connection, household, conversion_id):
    """What waits for this review was asked for by a person from now on."""
    owned_jobs.adopt(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id, now=time.time())


def close_suggestion(connection, actor, operation_id, recipe_id):
    """Close the review that the app opened by itself for this recipe, unless a person has touched it."""
    now = datetime.now(timezone.utc)
    rows = execute(connection, f"""SELECT id, base_revision FROM conversions WHERE recipe_id = :id
        AND household_id = :household AND state = 'review' AND {UNTOUCHED}""",
        id=recipe_id, household=actor["household_id"]).mappings().all()
    for row in rows:
        execute(connection, "UPDATE conversions SET state = 'cancelled', updated_at = :now WHERE id = :id",
                now=now.isoformat(), id=row["id"])
        stop(connection, actor["household_id"], row["id"])
        record(connection, operation_id, "conversion.cancelled:" + row["id"], Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=now, action="conversion.cancelled",
            source=row["id"], revision=row["base_revision"], result="cancelled", choice="automatic"))


def forget_recipe(connection, household, recipe_id):
    """Permanent removal deletes the wording the jobs of this recipe's reviews carry."""
    ids = execute(connection, "SELECT id FROM conversions WHERE recipe_id = :id", id=recipe_id).scalars().all()
    for conversion_id in ids:
        owned_jobs.forget(connection, household_id=household, owner_kind=OWNER, owner_id=conversion_id,
                          now=time.time())
