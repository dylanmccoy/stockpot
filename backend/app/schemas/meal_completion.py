"""Contracts for reviewing and recording a cooking session."""
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class CompletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_key: UUID
    revision: int = Field(gt=0)
    deduct: bool = True
