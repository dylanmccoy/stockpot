"""Requests and responses for conversion review drafts."""

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class DraftStart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    recipe_id: int | None = Field(default=None, gt=0)
    source_text: str | None = Field(default=None, max_length=100000)
    source_url: str | None = Field(default=None, max_length=500)
    attribution: str | None = Field(default=None, max_length=500)
    proposal: dict[str, Any] | None = None


class WebsiteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=1, max_length=500)


class DraftRevision(BaseModel):
    revision: int = Field(ge=1)


class DraftEdit(DraftRevision):
    source_text: str | None = Field(default=None, min_length=1, max_length=100000)
    proposal: dict[str, Any]
    reviewed_flags: list[Annotated[int, Field(ge=0)]] | None = None


class DraftImport(DraftRevision):
    response: dict[str, Any]


class LocalDraftRequest(DraftRevision):
    provider: str = Field(min_length=1, max_length=200)
    preview_token: str = Field(pattern=r"^[0-9a-f]{64}$")


class HostedDraftRequest(LocalDraftRequest):
    consent: Literal[True]

    @field_validator("consent", mode="before")
    @classmethod
    def require_boolean_consent(cls, value):
        if value is not True:
            raise ValueError("Explicit consent is required")
        return value


class ManualPromptSource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source: str = Field(max_length=100000)


class DraftFlag(BaseModel):
    kind: str
    line: int
    text: str
    question: str


class DraftValidationError(BaseModel):
    path: str
    message: str


class DraftRead(BaseModel):
    id: int
    revision: int
    status: Literal["review", "cancelled", "approved"]
    source_recipe_id: int | None
    source_updated_at: datetime | None
    source_text: str
    source_url: str | None
    attribution: str | None
    source_snapshot: dict[str, Any] | None
    conversion_metadata: dict[str, Any]
    proposal: dict[str, Any]
    flags: list[DraftFlag]
    reviewed_flags: list[int]
    recipe_id: int | None
    validation_errors: list[DraftValidationError]
