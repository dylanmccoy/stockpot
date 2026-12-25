"""What the routes of an image and its reading reply. It only documents, as in measurement_evidence.py."""
from typing import Annotated, Any, Literal, TypedDict

from pydantic import Field

from platform_app.imports import DrawingWords, ShownDoubt
from platform_app.stages import CheckAttempt, QueueWorker

State = Literal["review", "approved"]


class ListedImage(TypedDict):
    id: str
    state: State
    version: int
    attribution: str | None
    captured_at: str
    recipe_id: str | None
    recipe_removed: bool


class ImageList(TypedDict):
    image_sources: list[ListedImage]


class UploadedImage(TypedDict):
    id: str
    transcript_id: str
    version: int
    state: State


class PageRegion(TypedDict):
    """A box on the image, as shares of its width and height."""
    left: float
    top: float
    right: float
    bottom: float


class PagePart(TypedDict):
    id: str
    line: int
    region: PageRegion
    kind: Literal["text", "amount", "time", "allocation"]
    reading: str | None
    uncertain: bool
    needs_decision: bool


class PageDecision(TypedDict):
    span_id: str
    action: Literal["keep", "correct", "unreadable", "leave_out"]
    text: str | None


class PageReading(TypedDict):
    spans: list[PagePart]
    decisions: Annotated[list[PageDecision] | None, Field(description="Null until the reading is accepted.")]
    accepted_version: int | None


class ImageRequested(TypedDict):
    model_policy: str
    priority: int


class ImageExecution(TypedDict):
    reported_model: str | None
    executed_model: str | None
    model_revision: str | None
    fingerprint: str | None
    runtime_build: str | None
    sha256: str | None
    queue_seconds: float | None
    compute_seconds: float | None


class ImageRecognition(CheckAttempt):
    input_version: int
    image_digest: str
    versions: dict[str, str]
    outcome: Literal["read", "abstained"] | None
    provider_status: str | None
    requested: ImageRequested | None
    execution: ImageExecution | None
    retries_left: int
    reading: PageReading | None


class ImageLocal(TypedDict):
    configured: bool
    images: bool
    destination: str | None
    reason: str | None
    can_recognize: bool
    worker: QueueWorker


class StoredImage(ListedImage):
    transcript_id: str
    digest: str
    media_type: str
    width: int
    height: int
    byte_size: int
    origin: str | None
    approved_revision: str | None
    approved_version: int | None
    reading_rules: str | None
    recognition: ImageRecognition | None
    local: ImageLocal


class TextLine(TypedDict):
    locator: int
    text: str
    unused: Annotated[bool, Field(description="No part of the recipe was read from it.")]


class TextReading(TypedDict):
    rules: str
    document: dict[str, Any]
    lines: list[TextLine]
    unassigned: list[str]
    warnings: list[str]


class ImageTranscript(TypedDict):
    id: str
    source_id: str
    version: int
    text: str
    reading: TextReading
    drawing: DrawingWords | None
    doubts: list[ShownDoubt]
    split_lines: Annotated[dict[str, list[str] | None], Field(description="By the ID of a doubt about several foods.")]
    review_reasons: list[str]
    reason_lines: Annotated[dict[str, list[str]], Field(description="The IDs of the lines that a reason is about.")]


class SavedText(TypedDict):
    id: str
    source_id: str
    version: int


class ApprovedImage(TypedDict):
    id: str
    state: State
    version: int
    recipe_id: str
    revision_id: str
    unmatched_food_count: int


class RemovedImage(TypedDict):
    id: str
    removed: bool
    bytes_deleted: bool


class AskedReading(TypedDict):
    id: str
    version: int
    job_id: str


class QueueAvailability(TypedDict):
    destination: str | None
    available: bool
    message: str
