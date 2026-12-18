"""Contracts for reviewing and recording a cooking session."""
from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.cook_logs import CookDeductionRead
from app.schemas.recipe import AvailabilityLine


class CompletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_key: UUID
    revision: int = Field(gt=0)
    deduct: bool = True


class RequirementRead(BaseModel):
    ingredient_id: int
    item: str
    normalized_name: str
    quantity: float | None
    unit: str | None
    requested_base: float | None = None
    deducted_base: float | None = None
    base_unit: str | None = None
    base_factor: float = 1


class DishRequirements(BaseModel):
    position: int | None = None
    recipe_id: int
    title: str
    lines: list[RequirementRead]


class PreparedReview(BaseModel):
    dish_title: str | None = None
    key: str
    title: str
    unit: str
    requested: float
    need_base: float
    have_base: float
    base_unit: str
    compatible: bool
    stock_id: int | None


class PreparedRecord(BaseModel):
    dish_title: str | None = None
    key: str
    title: str
    unit: str
    requested: float
    deducted: float
    before: float | None
    after: float | None
    event_id: int | None
    reason: str


class CompletionReview(BaseModel):
    session_id: int
    revision: int
    title: str
    dishes: list[DishRequirements]
    availability: list[AvailabilityLine]
    prepared: list[PreparedReview]
    components: list["RecordableComponent"] = []


class CompletionRead(BaseModel):
    id: int
    session_id: int
    title: str
    meal_id: int | None
    deducted: bool
    created_at: datetime
    dishes: list[DishRequirements]
    deductions: list[CookDeductionRead]
    prepared: list[PreparedRecord]
    partial: bool = False
    yields: list["YieldAudit"] = []
    prepared_used: list[str]


class PartialComponentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str
    quantities: dict[int, float | None]
    actual: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    used_now: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    retained: float | None = Field(default=None, ge=0, allow_inf_nan=False)


class PartialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_key: UUID
    revision: int = Field(gt=0)
    deduct: bool = True
    components: list[PartialComponentInput] = Field(min_length=1, max_length=1000)


class RecordableComponent(BaseModel):
    key: str
    label: str
    stock_keys: list[str] = []
    parent_key: str | None
    title: str
    recipe_id: int
    recipe_created_at: str
    yield_unit: str | None
    expected_yield: float | None
    lines: list[RequirementRead]


class YieldAudit(BaseModel):
    key: str
    title: str
    unit: str
    actual: float
    used_now: float
    retained: float
    stock_id: int | None
