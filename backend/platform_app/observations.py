"""Versioned observations written in the transaction that owns the action."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import text

from uuid import uuid4


Choice = Literal["automatic", "passive", "deliberate"]


class Observation(BaseModel):
    version: Literal[1] = 1
    actor_id: str
    household_id: str
    time: datetime
    action: str
    source: str | None
    revision: str | None
    suggestion: str | None = None
    alternatives: list[str] | None = None
    result: str
    context: dict[str, str] | None = None
    choice: Choice


def record(connection, operation_id: str, event_key: str, event: Observation):
    connection.execute(text("""INSERT INTO observations
        (id, household_id, actor_id, operation_id, event_key, envelope)
        VALUES (:id, :household, :actor, :operation, :event_key, :envelope)"""), {
        "id": str(uuid4()), "household": event.household_id, "actor": event.actor_id,
        "operation": operation_id, "event_key": event_key,
        "envelope": event.model_dump_json(),
    })
