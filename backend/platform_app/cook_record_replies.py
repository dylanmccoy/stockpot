"""What finishing a cook, taking it back and the past cooks reply. It only documents, as in cook_replies.py.

The finish page and the pages of past cooks read these. A key is `NotRequired` where a record from before it was saved lacks it.
"""
from typing import Any, Literal, NotRequired, TypedDict

from platform_app.cook_replies import CookPin, CookScope, Face, SavedAnswers, SavedCook, SavedLeftovers, UndoneCook

Tracking = Literal["untracked", "always", "presence", "quantity"]


class _Counted(TypedDict):
    unit: str
    state: str
    basis: str
    value: str
    estimated: bool


class CountedStock(_Counted):
    measure_estimated: NotRequired[Literal[True]]  # How much of the line it is goes by what a cup weighs.


class UnusedStock(_Counted):
    """`stale` waits for a count."""
    stale: bool


class PlannedTaking(TypedDict):
    food_id: str
    unit: str
    state: str
    basis: str
    before: str
    after: str
    amount: str
    estimated: bool
    before_estimated: NotRequired[Literal[True]]  # `estimated` says it of what was left.
    measure_estimated: NotRequired[Literal[True]]  # As in `CountedStock`.


class RecordedTaking(PlannedTaking):
    id: str


class _StockLine(TypedDict):
    line_id: str
    kind: Literal["prepared", "raw"]
    original: str
    food: str
    unit: str | None
    requested: str | None
    optional: bool
    estimated: bool
    amount_estimated: NotRequired[Literal[True]]  # What the line asks for is an estimate, and not only what stock has.
    actual: str
    unused: list[UnusedStock]
    reason: str


class CookReviewLine(_StockLine):
    """`taken` is what Done takes if nobody changes a line. `available` is null when nothing can be taken for it.

    `food_id` is the food in use, or null when it is left out, made here or nobody knows.
    """
    food_id: NotRequired[str | None]
    available: str | None
    on_hand: list[CountedStock]
    needs_approval: bool
    taken: str
    changes: list[PlannedTaking]


class CookRecordLine(_StockLine):
    changes: list[RecordedTaking]
    note: str
    estimate_accepted: bool


class BatchPortion(TypedDict):
    """What a part uses straight from a batch of the same cook."""
    batch_id: str
    label: str
    amount: str
    unit: str


class KeepableFood(TypedDict):
    id: str
    name: str
    mode: Tracking
    needs_count: bool
    linked: bool
    planned: bool
    counted_in: list[str]


class PlannedOutput(TypedDict):
    """`stock_unit` is null when stock cannot count this unit."""
    unit: str
    stock_unit: str | None
    planned_amount: str | None
    needed_amount: str | None
    foods: list[KeepableFood]


class KeptCredit(TypedDict):
    food_id: str
    food: str
    new_food: bool
    unit: str
    amount: str
    before: str
    after: str
    stock_change_id: str


class MadeOutput(TypedDict):
    unit: str
    planned_amount: str | None
    needed_amount: str | None
    actual_amount: str
    used_amount: str
    retained_amount: str
    discarded_amount: str
    credit: KeptCredit | None


class _CookedPart(CookScope):
    dish_title: str
    dish_number: int
    scale: str | None
    fresh: list[BatchPortion]


class CookReviewPart(_CookedPart):
    """`output` is null for a dish."""
    lines: list[CookReviewLine]
    output: PlannedOutput | None


class CookRecordPart(_CookedPart):
    """`output` is null for a dish, and for a batch whose output nobody told."""
    lines: list[CookRecordLine]
    output: MadeOutput | None
    rating: NotRequired[Face | None]
    note: NotRequired[str | None]


class CookExpansion(TypedDict):
    complete: bool
    problem: Literal["too_many_paths"] | None


class _CookedMeal(TypedDict):
    id: str
    cook_session_id: str
    meal_name: str | None
    pins: list[CookPin]
    warnings: list[dict[str, Any]]
    expansion: CookExpansion


class TrackedStock(UnusedStock):
    version: int


class CookReviewFood(TypedDict):
    """A food that can have run out, with its stock now."""
    id: str
    name: str
    mode: Tracking
    stock: list[TrackedStock]


class MealCookReview(_CookedMeal):
    reviewed_by: str
    reviewed_at: str
    scopes: list[CookReviewPart]
    foods: list[CookReviewFood]


class EmptiedStock(TypedDict):
    id: str
    unit: str
    state: str
    basis: str
    before: str
    after: str
    stale: NotRequired[bool]


class RanOut(TypedDict):
    """`shopping_item_id` is null when the list already had it."""
    food_id: str
    food: str
    mode: Tracking
    shopping_item_id: str | None
    stock_changes: list[EmptiedStock]


class PlannedLeftovers(SavedLeftovers):
    """`problem` and `reason` say why there is no plan."""
    planned_meal_id: str | None
    leftover_of_id: str | None
    problem: Literal["meal_deleted", "recipe_archived", "day_full"] | None
    reason: str | None


class MealCookRecord(_CookedMeal):
    """`undone` is there once it was taken back."""
    recorded_by: str
    created_at: str
    deducted: bool
    scopes: list[CookRecordPart]
    ran_out: NotRequired[list[RanOut]]
    leftovers: NotRequired[list[PlannedLeftovers]]
    answers: NotRequired[SavedAnswers]
    undone: NotRequired[UndoneCook]


class FinishedCook(SavedCook):
    cook_record: MealCookRecord


class CookedDish(TypedDict):
    scope_id: str
    recipe_id: str
    title: str
    rating: Face | None
    note: str | None


class ListedCookRecord(TypedDict):
    id: str
    cook_session_id: str
    created_at: str
    recorded_by: str
    meal_name: str | None
    deducted: bool
    dish_titles: list[str]
    batch_titles: list[str]
    dishes: list[CookedDish]
    partial: bool


class CookRecordList(TypedDict):
    cook_records: list[ListedCookRecord]


class NamedFood(TypedDict):
    id: str
    name: str


class KeptAfterUndo(TypedDict):
    """Something that Done added and that stays, because someone changed it since."""
    kind: Literal["planned_meal", "shopping_item"]
    id: str
    name: str
    problem: Literal["changed", "ticked", "bought", "ran_out"]
    reason: str


class TakenBackCook(SavedCook):
    """The copy that goes on. `answers` is null for a record from before they were kept."""
    undone_record_id: str
    answers: SavedAnswers | None
    kept: list[KeptAfterUndo]


class UndoCheck(TypedDict):
    """What an undo would do now. `problem` is null when it works."""
    problem: (Literal["several_records", "partly_recorded", "merged", "tracking_changed", "reversed", "counted", "changed", "used"]
              | None)
    reason: str | None
    food: NamedFood | None
    kept: list[KeptAfterUndo]


class SingleTaking(TypedDict):
    id: str
    unit: str
    before: str
    after: str
    amount: str
    estimated: bool
    conversion: Any
    factor: str


class SingleEffect(TypedDict):
    """One line of a cook that was recorded without a cook session. The last three are only of a prepared portion."""
    requirement_id: str
    food_id: str | None
    food: str
    unit: str | None
    requested: str | None
    actual: str
    changes: list[SingleTaking]
    reason: str
    note: str
    proposed_text: str
    choice_id: str | None
    estimate_accepted: bool
    estimated: bool
    options: list[dict[str, Any]]
    prepared: NotRequired[bool]
    recipe: NotRequired[str]
    original: NotRequired[str]


class SingleCookRecord(TypedDict):
    id: str
    review_id: str
    recipe_id: str
    revision_id: str
    created_at: str
    recorded_by: str
    effects: list[SingleEffect]
    discrepancies: str
    retained: str
    rating: int | None
    feedback: str
    plan: dict[str, Any]


class SingleCookRecords(TypedDict):
    cook_records: list[SingleCookRecord]


class SingleCookReview(TypedDict):
    """A review of one recipe that was begun and never recorded."""
    id: str
    recipe_id: str
    revision_id: str
    plan_version: int
    trusted_estimates: NotRequired[bool]
    rows: list[dict[str, Any]]
    not_taken: NotRequired[list[dict[str, Any]]]
    expansion: NotRequired[CookExpansion]
    unresolved: list[dict[str, Any]]


class SingleCookReviews(TypedDict):
    cook_reviews: list[SingleCookReview]


class RecipeProposal(TypedDict):
    """The recipe with what a record of it suggests, for the editor. Nothing is saved."""
    document: dict[str, Any]
    reason: str
    base_revision: str
