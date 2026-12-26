"""What the cooking plan, a saved meal and the preview of a meal reply. It only documents, as in measurement_evidence.py.

The recipe page reads the parts with a model of their own. The rest is `Any` until a screen that reads it describes it.
"""
from typing import Any, Literal, NotRequired, TypedDict

from platform_app.recipe_summaries import JudgedPlan


class PlannedSelection(TypedDict):
    choice_id: str
    included: bool
    inclusion_explicit: bool
    explicit: bool
    stock_food_id: str | None
    substitute: str | None
    substitution_factor: str
    scale_mode: Literal["normal", "fixed", "custom"]
    custom_factor: str
    measurement_context: str


class PlannedChoice(TypedDict):
    id: str
    food: str


class PlannedLine(TypedDict):
    id: str
    ingredient_id: str
    original: str
    food: str
    choices: list[PlannedChoice]
    optional: bool
    included: bool
    explicit: bool
    stock: str
    amount: dict[str, Any]
    display: str
    estimated: bool
    practical: str | None
    scale_factor: str
    recipe_scaling: bool
    details: list[str]
    choice: dict[str, Any]
    source_choice: dict[str, Any]
    selection: PlannedSelection


class PlannedInput(TypedDict):
    """What one action of the diagram takes. `resolved_quantity` is None when nobody can tell."""
    action_id: str
    source: Literal["ingredient", "output"]
    source_id: str
    remainder: bool
    scale_mode: str
    quantity: NotRequired[str]
    fraction: NotRequired[str]
    custom_factor: NotRequired[str | None]
    resolved_quantity: str | None
    omitted: bool
    action_label: str
    source_label: str


class PlannedComponent(TypedDict):
    path: list[str]
    revision_id: str
    output_id: str
    separate: bool
    selections: dict[str, dict[str, Any]]
    measurement_context: str
    sourcing: NotRequired[Literal["buy", "make_all"]]
    stock_amount: NotRequired[str]
    extra_amount: NotRequired[str]
    retained_food_id: NotRequired[str]


class SupplyFood(TypedDict):
    id: str
    name: str


class PlannedSupply(TypedDict):
    unit: str
    needed: str
    stored: str
    bought: str
    made: str
    unresolved: str
    held: str
    sourcing: Literal["make", "stock", "buy"]
    stock_amount: str | None
    coverage: str
    review: list[str]
    food: SupplyFood | None
    shares: list[dict[str, Any]]
    set_aside: list[dict[str, Any]]
    measured_in: dict[str, Any]
    recorded: list[dict[str, Any]]


class PlannedUse(TypedDict):
    """One linked recipe, by its path of links from the planned recipe down."""
    path: list[str]
    label: str
    recipe_id: str | None
    title: str | None
    pinned_revision_id: str | None
    revision_id: str | None
    output_id: str | None
    amount: str
    unit: str
    demand: str | None
    demand_unit: str | None
    separate: bool
    flags: list[str]
    reviewed: dict[str, Any] | None
    current: dict[str, Any] | None
    batch_id: str | None
    supply: PlannedSupply


class PlanExpansion(TypedDict):
    """Whether every linked recipe is worked out, and why none of them is."""
    complete: bool
    problem: Literal["too_many_paths"] | None


class BatchAmount(TypedDict):
    """What a line of a batch comes to. In the line itself nothing is known while it is pending."""
    amount: dict[str, Any]
    display: str
    estimated: bool
    scale_factor: str


class BatchInput(TypedDict):
    """An ingredient line of a linked recipe, as the cook reviews it."""
    requirement_id: str
    ingredient_id: str
    original: str
    food: str
    food_id: str | None
    included: bool
    optional: bool
    selection: PlannedSelection
    recipe_scaling: bool
    set_by_recipe: bool
    pending: Literal["custom_scale"] | None
    proposed: BatchAmount | None
    amount: dict[str, Any] | None
    display: str | None
    estimated: bool | None
    scale_factor: str | None


class PlannedBatch(TypedDict):
    batch_id: str
    recipe_id: str
    revision_id: str
    output_id: str
    title: str
    output_label: str
    paths: list[list[str]]
    use_ids: list[str]
    needed: str | None
    extra: str | None
    total: str | None
    unit: str
    # `yield` is a word of Python, so this field cannot stand in the class.
    retained: list[dict[str, Any]]
    scale: str | None
    problem: Literal["incompatible", "scale_conflict", "scale_limit"] | None
    inputs: list[BatchInput]
    unresolved: list[dict[str, Any]]


_Yield = TypedDict("_Yield", {"yield": dict[str, Any]})


class CookingPlanBatch(PlannedBatch, _Yield):
    pass


class PreviewedBatch(PlannedBatch, _Yield):
    """A batch with its own recipe. The planned lines are left out of one that could not be worked out."""
    document: dict[str, Any]
    requirements: NotRequired[list[PlannedLine]]
    selections: NotRequired[dict[str, PlannedSelection]]
    steps: NotRequired[list[dict[str, Any]]]
    adjustments: NotRequired[list[str]]
    engineering_inputs: NotRequired[list[PlannedInput]]
    changed_results: NotRequired[list[str]]
    yield_scale: NotRequired[str | None]


class PlannedRecipe(TypedDict):
    """What a recipe comes to at a scale. A recipe without a diagram has none of its two fields."""
    revision_id: str
    scale: str
    yield_scale: str | None
    engineering_inputs: NotRequired[list[PlannedInput]]
    changed_results: NotRequired[list[str]]
    selections: dict[str, PlannedSelection]
    requirements: list[PlannedLine]
    steps: list[dict[str, Any]]
    adjustments: list[str]
    unresolved: list[dict[str, Any]]
    component_choices: list[PlannedComponent]
    uses: list[PlannedUse]
    expansion: PlanExpansion


class _CookingPlan(PlannedRecipe):
    id: NotRequired[str]
    version: int
    current_revision: str
    checked: list[str]
    checklist: dict[str, Any]
    stock: str
    stock_check: dict[str, Any]
    batches: list[CookingPlanBatch]
    prepared_stock: list[dict[str, Any]]


class CookingPlan(_CookingPlan):
    summary: JudgedPlan


class SavedCookingPlan(_CookingPlan):
    """The plan is saved, whether or not the rest could be worked out after that."""
    summary: NotRequired[JudgedPlan]


class PreviewedDish(PlannedRecipe):
    dish_id: str
    recipe_id: str
    title: str
    document: dict[str, Any]
    batches: list[PreviewedBatch]


class PreviewedPlan(TypedDict):
    required: Literal["ready", "short", "uncertain"]
    optional: Literal["ready", "short", "uncertain"]
    search_limited: bool
    expansion: PlanExpansion
    dishes: list[PreviewedDish]
    rows: list[dict[str, Any]]
    needs: list[dict[str, Any]]
    suggestions: list[dict[str, Any]]
    prepared_stock: list[dict[str, Any]]
    warnings: list[dict[str, Any]]


class ChosenDish(TypedDict):
    recipe_id: str
    revision_id: str
    included: bool
    factor: str
    selections: dict[str, PlannedSelection]
    component_choices: list[PlannedComponent]


class MealDish(ChosenDish):
    """A dish as the meal keeps it."""
    id: str


class NamedRevision(TypedDict):
    revision_id: str
    number: int
    title: str


class ReviewedRequirement(TypedDict):
    id: str
    original: str
    optional: bool
    included: bool
    choices: list[PlannedChoice]


class ReviewedDish(ChosenDish):
    """A dish beside the recipe as it is now."""
    id: str | None
    effective_factor: str
    flags: list[Literal["missing", "changed", "archived"]]
    reviewed: NamedRevision | None
    current: NamedRevision | None
    requirements: list[ReviewedRequirement]
    incompatible: list[str]
    incompatible_components: list[list[str]]


class MealReview(TypedDict):
    multiplier: str
    dishes: list[ReviewedDish]
    ready: bool


class OpenedMeal(MealReview):
    id: str
    version: int
    name: str


class SavedMeal(TypedDict):
    id: str
    version: int
    name: str
    multiplier: str
    dishes: list[MealDish]


class ListedMeal(TypedDict):
    id: str
    version: int
    name: str
    dish_count: int


class MealList(TypedDict):
    meals: list[ListedMeal]


class DeletedMeal(TypedDict):
    id: str
    deleted: bool
    planned_meal_count: int


class MealPreview(TypedDict):
    """`plan` is None while a dish needs an answer, such as one of an archived recipe."""
    multiplier: str
    dishes: list[ReviewedDish]
    ready: bool
    plan: PreviewedPlan | None
    preview_digest: str | None
