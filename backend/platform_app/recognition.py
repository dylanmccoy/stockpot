"""Ask the local queue to read one stored page, and turn a reading into transcript text once a person decided it.

The request freezes the picture's digest and the transcript version. Its answer is only kept beside the
transcript while both still hold. Accepting it is an ordinary versioned change of that transcript.
"""
import base64
from datetime import datetime, timezone
import hashlib
import json
import time
from typing import Literal

from fastapi import HTTPException
from pydantic import Field, model_validator

from platform_app import image_source, operations, owned_jobs, owner_work, page_reading, queue_client, recognition_jobs
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.persistence import encode, execute
from platform_app.recognition_jobs import OWNER, SPENT, TASK
from platform_app.source_blobs import stored_bytes
from platform_app.stale import stale_edit

NOTHING = "There is no running request to cancel."
NO_READING = "This request has no reading to accept."
ACCEPTED = "This reading was already accepted."
GONE = "This image is not available."


class Write(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class Recognize(Write):
    version: int = Field(ge=1)


class Cancel(Write):
    job_id: str = Field(min_length=1, max_length=128)


class Decision(StrictModel):
    span_id: str = Field(min_length=1, max_length=16)
    action: Literal["keep", "correct", "unreadable", "leave_out"]
    text: str | None = None

    @model_validator(mode="after")
    def one_line(self):
        if self.action != "correct":
            if self.text is not None:
                raise ValueError("Only a correction carries text.")
            return self
        self.text = page_reading.clean(self.text or "")
        if self.text is None:
            raise ValueError(f"A correction is one line of up to {page_reading.MAX_READING:,} characters.")
        return self


class Accept(Write):
    version: int = Field(ge=1)
    job_id: str = Field(min_length=1, max_length=128)
    decisions: list[Decision] = Field(max_length=page_reading.MAX_SPANS)


class Probe(StrictModel):
    pass


def _digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def _reply(source_id, version, job_id):
    """IDs and versions only, because a saved reply outlives a rejected image."""
    return {"id": source_id, "version": version, "job_id": job_id}


# --- Requests -----------------------------------------------------------------

def request(engine, actor, source_id, payload, provider):
    def action(connection):
        row = image_source.current(connection, actor, source_id, payload.version)
        refusal = recognition_jobs.refusal(connection, row, provider)
        if refusal:
            raise HTTPException(409, refusal)
        job_id = _enqueue(connection, actor, row)
        image_source.observe(connection, actor, payload.operation_id, "recognition_requested", source_id, job_id)
        return _reply(source_id, row["version"], job_id)
    return operations.run(engine, actor, payload.operation_id, "image.recognize",
                          operations.sent(payload, source_id=source_id), action, about=[])


def _enqueue(connection, actor, row):
    """A first attempt for a new text version, else the same job resent or one attempt more."""
    job = recognition_jobs.latest(connection, row)
    if job and job["input_version"] == row["version"]:
        if job["state"] == "uncertain":
            owned_jobs.retry_uncertain(connection, household_id=row["household_id"], job_id=job["id"], now=time.time())
            return job["id"]
        # The same frozen input: another member or a newer prompt would change the digest.
        attempt, frozen = job["attempt"] + 1, job["frozen_input"]
    else:
        attempt, frozen = 1, encode({"source_id": row["id"], "image_digest": row["digest"], "version": row["version"],
                                     "actor": actor["id"], "versions": page_reading.VERSIONS})
    try:
        return owned_jobs.enqueue(connection, household_id=row["household_id"], owner_kind=OWNER, owner_id=row["id"],
                                  input_version=row["version"], input_digest=_digest(frozen), task=TASK,
                                  frozen_input=frozen, attempt=attempt, now=time.time())["id"]
    except owned_jobs.RetryLimitReached:
        raise HTTPException(409, SPENT) from None


def _job(connection, row, job_id):
    job = one(connection, """SELECT * FROM owned_jobs WHERE id = :job AND household_id = :household
        AND owner_kind = :kind AND owner_id = :id""", job=job_id, household=row["household_id"], kind=OWNER,
        id=row["id"])
    if not job:
        raise HTTPException(404, "Request not found")
    return job


def cancel(engine, actor, source_id, payload):
    def action(connection):
        row = image_source.owned(connection, actor, source_id)
        job = _job(connection, row, payload.job_id)
        if job["state"] not in owned_jobs.STOPPABLE or job["cancel_requested"]:
            raise HTTPException(409, NOTHING)
        owned_jobs.cancel(connection, household_id=row["household_id"], job_id=job["id"], now=time.time())
        image_source.observe(connection, actor, payload.operation_id, "recognition_cancelled", source_id, job["id"])
        return _reply(source_id, row["version"], job["id"])
    return operations.run(engine, actor, payload.operation_id, "image.recognize.cancel",
                          operations.sent(payload, source_id=source_id), action, about=[])


def availability(engine, actor, source_id, provider):
    """One deliberate question to the queue. It sends no picture, and no transaction is held while it waits."""
    with read_transaction(engine) as connection:
        image_source.owned(connection, actor, source_id)
    refusal = recognition_jobs.unconfigured(provider)
    if refusal:
        return {"destination": provider.url if provider else None, "available": False, "message": refusal}
    return queue_client.availability(provider)


# --- Acceptance ---------------------------------------------------------------

def _decided(spans, decisions):
    """The decisions by span, once each names one span and every span that needs one has it."""
    found, known = {}, {span["id"]: span for span in spans}
    for item in decisions:
        if item.span_id not in known:
            raise HTTPException(422, f"This reading has no span {item.span_id}.")
        if item.span_id in found:
            raise HTTPException(422, f"Span {item.span_id} has two decisions.")
        if item.action == "keep" and known[item.span_id]["reading"] is None:
            raise HTTPException(422, f"Span {item.span_id} has no reading to keep.")
        found[item.span_id] = (item.action, item.text)
    missing = [span["id"] for span in spans if span["needs_decision"] and span["id"] not in found]
    if missing:
        raise HTTPException(422, "Decide each of these first: " + ", ".join(missing))
    return found


def accept(engine, actor, source_id, payload):
    """Write the decided page as the transcript. Approving it stays a separate step."""
    def action(connection):
        row = image_source.current(connection, actor, source_id, payload.version)
        if row["state"] != "review":
            raise HTTPException(409, recognition_jobs.APPROVED)
        job = _job(connection, row, payload.job_id)
        newest = recognition_jobs.latest(connection, row)["id"]
        if job["id"] != newest:
            raise stale_edit("recognition_changed", "This page was read again. Check the newer reading.",
                             current_job_id=newest)
        result = json.loads(job["result"]) if job["state"] == "complete" else {"decision": "unknown"}
        if result["decision"] != "read":
            raise HTTPException(409, NO_READING)
        if recognition_jobs.accepted(connection, job["id"]):
            raise HTTPException(409, ACCEPTED)
        text = page_reading.assemble(result["spans"], _decided(result["spans"], payload.decisions))
        if not text:
            raise HTTPException(422, "These decisions leave no text.")
        version = image_source.replace_text(connection, actor, row, text)
        execute(connection, """INSERT INTO image_reading_decisions
            (job_id, source_id, decisions, accepted_version, actor_id, accepted_at)
            VALUES (:job, :source, :decisions, :version, :actor, :now)""",
            job=job["id"], source=source_id, version=version, actor=actor["id"],
            decisions=encode([item.model_dump() for item in payload.decisions]),
            now=datetime.now(timezone.utc).isoformat())
        image_source.observe(connection, actor, payload.operation_id, "recognition_accepted", source_id, job["id"])
        return _reply(source_id, version, job["id"])
    return operations.run(engine, actor, payload.operation_id, "image.recognize.accept",
                          operations.sent(payload, source_id=source_id), action, about=[])


# --- The worker's side --------------------------------------------------------

def _owned(connection, job):
    """The image this job was asked for, while its picture and text are still the ones frozen."""
    if _digest(job["frozen_input"]) != job["input_digest"]:
        raise owner_work.Refused(GONE)
    frozen = json.loads(job["frozen_input"])
    actor = one(connection, "SELECT id, household_id FROM users WHERE id = :id AND household_id = :household",
                id=frozen["actor"], household=job["household_id"])
    if not actor:
        raise owner_work.Refused(GONE)
    try:
        row = image_source.owned(connection, actor, job["owner_id"])
    except HTTPException:
        raise owner_work.Refused(GONE) from None
    if row["digest"] != frozen["image_digest"]:
        raise owner_work.Superseded("The picture changed.")
    if row["state"] != "review":
        raise owner_work.Superseded("This image was approved.")
    if row["version"] != job["input_version"]:
        raise owner_work.Superseded("The text changed.")
    return row


def load(connection, job):
    row = _owned(connection, job)
    picture = base64.b64encode(stored_bytes(connection, row["household_id"], row["digest"])).decode()
    messages = [{"role": "system", "content": page_reading.PROMPT},
                {"role": "user", "content": [
                    {"type": "image_url", "image_url": {"url": f"data:{row['media_type']};base64,{picture}"}}]}]
    feedback = owned_jobs.feedback(connection, job)
    if feedback:
        messages.append({"role": "user", "content": "The last answer was rejected: " + feedback})
    return messages


def validate(job, answer):
    # The versions that read it. A retry repeats the frozen request, but with the rules of its own time.
    return {**page_reading.read(answer), "versions": page_reading.VERSIONS}


def apply(connection, job, result):
    """The job keeps the reading. Only a person's acceptance changes the text."""
    _owned(connection, job)


owner_work.HANDLERS[OWNER] = owner_work.Handler(
    tasks=frozenset({TASK}), load=load, validate=validate, apply=apply, needs_images=True)
