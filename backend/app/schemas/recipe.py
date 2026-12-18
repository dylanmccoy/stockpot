"""Recipe schemas (spec.md §5.2)."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.auth import UserMini
from app.schemas.common import AlternativeId, IngredientSelections, ORMModel

# Constrained leaf types. Declared as `Annotated[...] | None` rather than
# `X | None = Field(...)` so the constraint lands on the value, not on the
# nullable union.
PositiveQuantity = Annotated[float, Field(gt=0, allow_inf_nan=False)]
NonNegativeMinutes = Annotated[int, Field(ge=0)]
Tag = Annotated[str, Field(max_length=50)]
Step = Annotated[str, Field(max_length=2000)]


class ScalingRule(BaseModel):
    """How a quantity changes relative to the authored batch."""
    model_config = ConfigDict(extra="forbid")
    mode: Literal["linear", "fixed", "adjusted", "batch"] = "linear"
    exponent: Annotated[float, Field(ge=0, le=2, allow_inf_nan=False)] = 1
    capacity: PositiveQuantity = 1


class ScalingChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    from_multiplier: PositiveQuantity
    temperature: Annotated[str, Field(max_length=120)] | None = None
    equipment: list[Annotated[str, Field(min_length=1, max_length=120)]] | None = None


class ActionScaling(BaseModel):
    model_config = ConfigDict(extra="forbid")
    output: ScalingRule | None = None
    batch_capacity: PositiveQuantity | None = None
    active: ScalingRule | None = None
    passive: ScalingRule | None = None
    changes: list[ScalingChange] = []


class AllocationIn(BaseModel):
    """One use of a measured ingredient or named result."""
    model_config = ConfigDict(extra="forbid")

    source: Literal["ingredient", "result"]
    source_id: Annotated[int, Field(gt=0, strict=True)] | None = None
    source_position: Annotated[int, Field(ge=0, strict=True)] | None = None
    mode: Literal["amount", "proportion", "remainder", "to_taste"]
    amount: PositiveQuantity | None = None
    unit: Annotated[str, Field(max_length=30)] | None = None


class AllocationRead(BaseModel):
    source: Literal["ingredient", "result"]
    source_id: int
    mode: Literal["amount", "proportion", "remainder", "to_taste"]
    amount: float | None = None
    unit: str | None = None


class MentionIn(BaseModel):
    """A text span linked to an action input, in UTF-16 code units."""
    model_config = ConfigDict(extra="forbid")
    source: Literal["ingredient", "result"]
    source_id: Annotated[int, Field(gt=0, strict=True)] | None = None
    source_position: Annotated[int, Field(ge=0, strict=True)] | None = None
    start: Annotated[int, Field(ge=0, strict=True)]
    end: Annotated[int, Field(gt=0, strict=True)]


class MentionRead(BaseModel):
    source: Literal["ingredient", "result"]
    source_id: int
    start: int
    end: int


class RecipeActionIn(BaseModel):
    # Computed read value accepted on round trips and ignored on writes.
    batch_count: Annotated[int, Field(ge=1)] | None = None
    """Optional action details. Positions can reference newly inserted ingredients."""

    model_config = ConfigDict(extra="forbid")

    mentions: list[MentionIn] = []
    scaling: ActionScaling | None = None
    allocations: list[AllocationIn] = []
    output_quantity: PositiveQuantity | None = None
    output_unit: Annotated[str, Field(max_length=30)] | None = None
    label: Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]
    ingredient_ids: list[Annotated[int, Field(gt=0, strict=True)]] = []
    ingredient_positions: list[Annotated[int, Field(ge=0, strict=True)]] = []
    output_name: Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")] | None = None
    input_step_ids: list[Annotated[int, Field(gt=0, strict=True)]] = []
    input_step_positions: list[Annotated[int, Field(ge=0, strict=True)]] = []
    prerequisite_step_ids: list[Annotated[int, Field(gt=0, strict=True)]] = []
    prerequisite_step_positions: list[Annotated[int, Field(ge=0, strict=True)]] = []
    repair_needs: list[Annotated[str, Field(min_length=1, max_length=300, pattern=r"\S")]] = []
    equipment: list[Annotated[str, Field(min_length=1, max_length=120)]] = []
    temperature: Annotated[str, Field(max_length=120)] | None = None
    active_minutes: Annotated[int, Field(ge=0, le=9007199254740991, strict=True)] | None = None
    passive_minutes: Annotated[int, Field(ge=0, le=9007199254740991, strict=True)] | None = None


class RecipeActionRead(ORMModel):
    mentions: list[MentionRead] = []
    scaling: ActionScaling | None = None
    batch_count: int = 1
    allocations: list[AllocationRead] = []
    output_quantity: float | None = None
    output_unit: str | None = None
    label: str
    ingredient_ids: list[int]
    output_name: str | None = None
    input_step_ids: list[int] = []
    prerequisite_step_ids: list[int] = []
    repair_needs: list[str] = []
    equipment: list[str]
    temperature: str | None
    active_minutes: int | None
    passive_minutes: int | None


class RecipeStepIn(BaseModel):
    """An instruction in a full replacement that retains an existing identity."""

    model_config = ConfigDict(extra="forbid")

    id: Annotated[int, Field(gt=0)] | None = None
    text: Step
    action: RecipeActionIn | None = None

    @field_validator("action")
    @classmethod
    def require_instruction_for_action(cls, action, info):
        if action is not None and not info.data.get("text", "").strip():
            raise ValueError("A structured action requires a full instruction")
        return action


class IngredientAlternative(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: AlternativeId | None = None
    item: Annotated[str, Field(min_length=1, max_length=200, pattern=r"\S")]
    quantity: PositiveQuantity | None = None
    unit: Annotated[str, Field(max_length=30)] | None = None


class RecipeIngredientIn(BaseModel):
    """One requested ingredient, in structured (object) form.

    `extra="forbid"` lives here and nowhere else in the API: this is the one
    schema where a mistyped key yields a *successful wrong write* rather than an
    error. `{"item": "flour", "qty": 500}` would otherwise return 201 and
    store a to-taste row, because `quantity=None` is itself legitimate
    (spec.md §5.2).
    """

    model_config = ConfigDict(extra="forbid")

    id: Annotated[int, Field(gt=0)] | None = None
    raw_text: Annotated[str, Field(max_length=300)] | None = None
    quantity: PositiveQuantity | None = None
    unit: Annotated[str, Field(max_length=30)] | None = None
    # Optional at the schema level so the router can answer a blank/whitespace
    # `item` with the named 422 from §5.2 rather than a generic missing-field
    # one.
    item: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    note: Annotated[str, Field(max_length=200)] | None = None
    scaling: ScalingRule | None = None
    optional: bool = False
    default_included: bool = True
    default_alternative: AlternativeId | None = None
    alternatives: Annotated[list[IngredientAlternative], Field(max_length=20, validate_default=True)] = []

    @field_validator("default_included")
    @classmethod
    def validate_inclusion(cls, value, info):
        if not info.data.get("optional", False) and not value:
            raise ValueError("Only optional ingredients can be omitted by default")
        return value

    @field_validator("alternatives")
    @classmethod
    def validate_alternatives(cls, alternatives, info):
        ids = [alt.id for alt in alternatives if alt.id is not None]
        if len(ids) != len(set(ids)):
            raise ValueError("Alternative identities must be unique")
        default = info.data.get("default_alternative")
        if default is not None and default not in ids:
            raise ValueError("Default alternative must refer to an existing alternative")
        return alternatives


class RecipeIngredientRead(ORMModel):
    id: int
    position: int
    quantity: float | None
    unit: str | None
    item: str
    note: str | None
    normalized_name: str
    raw_text: str | None
    scaling: ScalingRule | None = None
    optional: bool = False
    default_included: bool = True
    default_alternative: str | None = None
    alternatives: list[IngredientAlternative] = []


class RecipeSelectionRequest(BaseModel):
    # Missing keys use the author default. -1 selects the original, null omits,
    # and an alternative ID selects that alternative.
    multiplier: PositiveQuantity = 1
    selections: IngredientSelections = {}


class RecipeDefaultsRequest(BaseModel):
    updated_at: datetime
    selections: IngredientSelections


class ResolvedRecipe(BaseModel):
    ingredients: list[RecipeIngredientRead]
    steps: list[str]
    step_actions: list[RecipeActionRead | None]
    step_ids: list[int]


class RecipeComponent(BaseModel):
    """One use of a saved recipe. Equal batch names share a preparation."""
    model_config = ConfigDict(extra="forbid")
    recipe_id: Annotated[int, Field(gt=0)]
    recipe_created_at: datetime
    amount: PositiveQuantity
    unit: Annotated[str, Field(max_length=30)] | None = None
    batch: Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]


class PlannedRecipeComponent(BaseModel):
    parent_batch_index: int | None = None
    path: str
    recipe_id: int
    title: str
    steps: list[str]
    yield_quantity: float
    yield_unit: str
    required_amount: float
    multiplier: float


class ComponentRepair(BaseModel):
    recipe_id: int
    message: str


class RecipeComponentPlan(BaseModel):
    batches: list[PlannedRecipeComponent]
    issues: list[str]
    repairs: list[ComponentRepair]


class RecipeBase(BaseModel):
    yield_quantity: PositiveQuantity | None = None
    yield_unit: Annotated[str, Field(max_length=30)] | None = None
    components: Annotated[list[RecipeComponent], Field(max_length=100)] = []
    title: Annotated[str, Field(min_length=1, max_length=200)]
    notes: str = ""
    prep_time: NonNegativeMinutes | None = None
    cook_time: NonNegativeMinutes | None = None
    servings: PositiveQuantity | None = None
    cuisine: Annotated[str, Field(max_length=100)] | None = None
    # Free string, deliberately not URL-validated (spec.md mechanical defaults).
    source_url: Annotated[str, Field(max_length=500)] | None = None
    tags: Annotated[list[Tag], Field(max_length=100)] = []
    steps: Annotated[list[Step | RecipeStepIn], Field(max_length=100)] = []


class RecipeCreate(RecipeBase):
    # A `str` element is a pasted line, parsed server-side; an object element is
    # already structured. Only `title` is required; a title-only recipe is
    # legal.
    ingredients: list[RecipeIngredientIn | str] = []


class RecipeUpdate(RecipeCreate):
    """PUT fully replaces the recipe, ingredient children included."""

    # The current editor sets this so an ID-less repeated value is a new row.
    # Omitted means a legacy client that can only round-trip values by position.
    identity_mode: Literal["explicit"] | None = None
    expected_updated_at: datetime | None = None


class RecipeRead(RecipeBase, ORMModel):
    steps: Annotated[list[Step], Field(max_length=100)]
    step_ids: list[int]
    step_actions: list[RecipeActionRead | None]
    allocation_issues: list[str] = []
    allocation_balances: list[dict] = []
    structure_complete: bool = False

    @model_validator(mode="before")
    @classmethod
    def derive_steps_with_identities(cls, value):
        """Read prose and IDs from the same ordered rows, with legacy fallback."""
        if isinstance(value, dict) or not hasattr(value, "step_records"):
            return value
        records = list(value.step_records)
        data = {
            name: getattr(value, name)
            for name in cls.model_fields
            if name not in {"steps", "step_ids", "step_actions", "allocation_issues", "allocation_balances", "structure_complete"}
        }
        if records:
            data["steps"] = [step.text for step in records]
            data["step_ids"] = [step.id for step in records]
        else:
            data["steps"] = value.steps
            data["step_ids"] = []
        data["step_actions"] = [
            step.action.data if step.action else None for step in records
        ]
        from app.services.allocations import allocation_balances, allocation_issues
        data["allocation_balances"] = allocation_balances(value.ingredients, records)
        data["allocation_issues"] = allocation_issues(value.ingredients, records)
        data["structure_complete"] = bool(records) and all(
            step.action is not None and not step.action.data.get("repair_needs")
            for step in records
        )
        return data
    id: int
    created_at: datetime
    updated_at: datetime
    photo_path: str | None  # reserved for v2; always null in v1
    created_by: UserMini | None
    ingredients: list[RecipeIngredientRead]


class AvailabilityLine(ORMModel):
    """JSON shape of one `AvailabilityLineDTO` (spec.md §4 / §5.3), field for
    field. `from_attributes` reads it straight off the frozen dataclass."""

    ingredient_id: int
    item: str
    need: float | None
    need_unit: str
    group_key: str
    group_unit: str
    group_need: float | None
    group_have: float | None
    group_short: float | None
    status: str  # ok | short | missing | to_taste | have_uncertain
    nettable: bool


class AvailabilityReport(BaseModel):
    """`GET /api/recipes/{id}/availability` response (spec.md §5.3)."""

    recipe_id: int
    multiplier: float
    lines: list[AvailabilityLine]
    all_available: bool
    components: list[dict] = []
