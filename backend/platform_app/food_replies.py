"""What the comparisons of `food_resolution` reply. It only documents, as in measurement_evidence.py."""
from typing import Any, Literal, NotRequired, TypedDict


class SourceConflict(TypedDict):
    visible: str
    structured: list[str]


class OfferedFood(TypedDict):
    food_id: str
    name: str
    form: str | None
    state: str
    match: Literal["exact", "satisfies", "similar"]
    relation_id: str | None


class UnsuitableFood(TypedDict):
    food_id: str
    name: str
    form: str | None
    reason: Literal["form", "broader", "different"]
    message: str


class SubstituteFood(TypedDict):
    food_id: str
    name: str
    form: str | None
    relation_id: str
    quantity_factor: str | None
    requested_unit: str | None
    substitute_unit: str | None


class AiWorker(TypedDict):
    alive: bool


class FoodPlace(TypedDict):
    """Where in a line a food is: the requirement and its choice, from 0."""
    requirement: int
    choice: int


class AlternativeFood(TypedDict):
    food: str
    food_id: str | None


class ComparedFoods(TypedDict):
    """What was asked, as it was then."""
    text: str
    wanted: str
    required_form: str | None
    reading: dict[str, Any]
    saves_reading: bool
    alternatives: list[AlternativeFood]
    candidates: list[OfferedFood]
    excluded: list[UnsuitableFood]
    substitutes: list[SubstituteFood]
    conflict: SourceConflict | None


class RankedFoods(TypedDict):
    decision: Literal["ranked", "none", "unknown"]
    food_ids: NotRequired[list[str]]


class AiAttempt(TypedDict):
    """The latest time that the local AI was asked."""
    job_id: str
    state: Literal["queued", "sending", "submitted", "uncertain", "needs_attention", "complete", "failed", "cancelled", "superseded"]
    done: bool
    cancelling: bool
    problem: str | None
    reason: str | None
    attempt: int
    requested: dict[str, Any] | None
    result: RankedFoods | None


class DecidedFood(TypedDict):
    food_id: str
    name: str
    match: Literal["exact", "satisfies", "similar"]
    relation_id: str | None
    origin: Literal["ranked", "manual"]
    rank: int | None


ProposalState = Literal["open", "approved", "cancelled", "superseded"]


class _Asked(TypedDict):
    id: str
    recipe_id: str
    revision_id: str
    ingredient_id: str
    state: ProposalState
    current_revision: str
    stale: bool
    input_digest: str
    versions: dict[str, str]
    ranking: AiAttempt | None
    can_rank: bool
    ranking_blocked: str | None
    retries_left: int
    applied_revision: str | None
    configured: bool
    worker: AiWorker


class FoodComparison(_Asked):
    task: Literal["food-rank"]
    choice: FoodPlace
    frozen: ComparedFoods
    unavailable: dict[str, str]
    unread_amount: str | None
    decision: DecidedFood | None


class ReviewedWording(TypedDict):
    text: str
    conflict: SourceConflict | None


class MeasuredTerm(TypedDict):
    """A part of the line that the local AI marked, and what became of it. `start` and `end` count characters."""
    id: int
    field: Literal["quantity", "unit", "size", "food", "preparation", "equivalent", "yield", "other"]
    start: int
    end: int
    kind: str
    value: str | None
    reason: str | None
    state: Literal["accepted", "unresolved", "rejected"]
    code: str | None
    message: str | None
    text: str | None
    opaque: bool
    can_retry: bool


class MeasuredTerms(TypedDict):
    terms: list[MeasuredTerm]


class PlainAmount(TypedDict):
    kind: Literal["measured"]
    value: str
    min: None
    max: None
    unit: str
    approximate: bool


class SuggestedEstimate(TypedDict):
    food: str
    food_id: str | None
    form: str
    state: str
    basis: Literal["consumption"]
    convention: Literal["us_customary", "metric", "uk"] | None
    context: str
    source: str
    from_amount: PlainAmount
    to_amount: PlainAmount


class SuggestedTracking(TypedDict):
    food_id: str
    name: str
    mode: Literal["presence"]


class LineSuggestions(TypedDict):
    knowledge: SuggestedEstimate | None
    tracking: SuggestedTracking | None


class KeptExample(TypedDict):
    id: str
    version: int
    proposal_id: str
    ingredient_id: str
    job_id: str
    input_digest: str
    source_family: str
    reason: str
    parser_version: str
    state: str


class ApprovedTerm(TypedDict):
    id: int
    field: str
    start: int
    end: int
    text: str
    value: str | None


class ApprovedTerms(TypedDict):
    terms: list[ApprovedTerm]
    unresolved: list[str]
    changed: bool


class WordingReview(_Asked):
    task: Literal["measurement-spans"]
    choice: None
    frozen: ReviewedWording
    unavailable: dict[str, str]
    unread_amount: None
    decision: ApprovedTerms | None
    review: MeasuredTerms | None
    suggestions: LineSuggestions
    challenge: KeptExample | None


class ListedProposal(TypedDict):
    id: str
    recipe_id: str
    revision_id: str
    ingredient_id: str
    choice: FoodPlace | None
    task: Literal["food-rank", "measurement-spans"]
    state: ProposalState
    stale: bool


class OpenFood(FoodPlace):
    food: str
    ranking_blocked: str | None


class OpenFoods(TypedDict):
    choices: list[OpenFood]
    problem: str | None


class ReviewableLine(TypedDict):
    blocked: str | None
    problem: str | None


class ProposalList(TypedDict):
    proposals: list[ListedProposal]
    proposals_truncated: bool
    line: OpenFoods | ReviewableLine | None
