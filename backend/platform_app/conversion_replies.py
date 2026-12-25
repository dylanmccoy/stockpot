"""What the routes of a conversion review reply. It only documents, as in measurement_evidence.py.

Recipe documents are `Any` here, as in every other reply. The browser knows them as `Document`.
"""
from typing import Any, Literal, NotRequired, TypedDict

State = Literal["review", "approved", "rejected", "cancelled"]


class ReviewOrigin(TypedDict):
    """Where a draft came from. The later parts depend on how it was opened and on the source of its recipe."""
    method: Literal["manual", "automatic", "manual_exchange", "transfer"]
    source_revision_id: str
    revision_number: int
    automatic: NotRequired[bool]
    origin_engineering_conversion_id: NotRequired[str]
    source_import_id: NotRequired[str]
    import_method: NotRequired[str]
    origin: NotRequired[str | None]
    captured_at: NotRequired[str]
    source_image_id: NotRequired[str]
    attribution: NotRequired[str | None]
    image_digest: NotRequired[str]
    transcript_id: NotRequired[str]
    transcript_version: NotRequired[int | None]
    approved_revision: NotRequired[str | None]
    exchange_id: NotRequired[str]
    prompt_version: NotRequired[str]
    prompt_sha256: NotRequired[str]
    response_digest: NotRequired[str]


class ListedReview(TypedDict):
    id: str
    recipe_id: str
    state: State
    version: int
    base_revision: str
    origin_engineering_conversion_id: str | None
    stale: bool
    provenance: ReviewOrigin
    answer_ready: bool
    doubt_count: int | None


class WorkerSeen(TypedDict):
    alive: bool


class DiagramMaker(TypedDict):
    """Whether a new draft of the recipe could be sent to the model, and why not."""
    configured: bool
    reason: str | None
    worker: WorkerSeen


class ReviewList(TypedDict):
    engineering_conversions: list[ListedReview]
    local: DiagramMaker


class MarkedPassage(TypedDict):
    ingredient_id: str
    line_id: str
    text: str


class ReviewWarning(TypedDict):
    """`field` says where, such as `actions.<id>.inputs.0`."""
    kind: Literal["reading", "allocation", "dependency", "duration", "yield"]
    field: str
    subject: str
    message: str


class ReviewShare(TypedDict):
    action_id: str
    source: Literal["ingredient", "output"]
    source_id: str
    remainder: bool
    quantity: str | None


class ReviewConflict(TypedDict):
    """What a transfer or a later answer could not settle. `id` starts with `kind`, or with `generated:`."""
    id: str
    kind: Literal["action", "allocation", "passage"]
    label: str
    reason: str
    previous: Any
    current: Any
    resolution: Literal["repaired", "discarded"] | None
    beside: NotRequired[bool]


class UnlinkedUse(TypedDict):
    id: str
    label: str


class AskedOf(TypedDict):
    """`automatic` marks a request that the app made by itself."""
    model_policy: str
    priority: int
    automatic: NotRequired[bool]


class QueueReport(TypedDict):
    executed_model: None
    reported_model: str | None
    fingerprint: str | None
    model_revision: str | None
    sha256: str | None
    runtime_build: str | None
    queue_seconds: float | None
    compute_seconds: float | None


class DiagramRequest(TypedDict):
    job_id: str
    state: Literal["queued", "sending", "submitted", "uncertain", "needs_attention", "complete", "failed", "cancelled", "superseded"]
    done: bool
    cancelling: bool
    problem: str | None
    reason: str | None
    attempt: int
    input_version: int
    source_digest: str
    versions: dict[str, str]
    outcome: Literal["applied", "abstained"] | None
    provider_status: str | None
    requested: AskedOf | None
    execution: QueueReport | None
    retries_left: int


class AppliedAnswer(TypedDict):
    graph: dict[str, Any]
    job_id: str
    attempt: int
    input_version: int
    source_digest: str
    versions: dict[str, str]
    requested: AskedOf


class ReviewQueue(TypedDict):
    """Whether this draft could be sent now, and why not."""
    configured: bool
    destination: str | None
    reason: str | None
    can_generate: bool
    worker: WorkerSeen


class ReadReview(TypedDict):
    id: str
    recipe_id: str
    state: State
    version: int
    base_revision: str
    current_revision: str
    stale: bool
    source: dict[str, Any]
    provenance: ReviewOrigin
    document: dict[str, Any]
    passages: list[MarkedPassage]
    warnings: list[ReviewWarning]
    blockers: list[str]
    answer_ready: bool
    doubt_count: int | None
    allocations: list[ReviewShare]
    applied_revision: str | None
    exchange_id: str | None
    origin_engineering_conversion_id: str | None
    conflicts: list[ReviewConflict]
    unlinked_components: list[UnlinkedUse]
    generated: AppliedAnswer | None
    generation: DiagramRequest | None
    local: ReviewQueue


class CarriedPart(TypedDict):
    kind: Literal["action", "allocation", "passage"]
    id: str
    label: str


class TransferComparison(TypedDict):
    source: dict[str, Any]
    corrected: dict[str, Any]
    latest: dict[str, Any]
    matches: list[CarriedPart]
    conflicts: list[ReviewConflict]
    preview_digest: str
