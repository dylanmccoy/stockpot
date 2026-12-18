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
    prepared_used: list[str]
