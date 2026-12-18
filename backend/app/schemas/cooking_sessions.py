"""Public contracts for persistent self-paced cooking."""

from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.schemas.common import IngredientSelections
from app.schemas.meals import MealDishIn
from app.schemas.prepared_stock import ComponentSource, PreparedLine
from app.schemas.recipe import (
    PositiveQuantity, RecipeActionRead, RecipeIngredientRead, RecipeRead,
)


class InitialSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["start_now", "ready_by"]
    ready_by: AwareDatetime | None = None


class SessionStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    recipe_id: int | None = Field(default=None, gt=0)
    meal_id: int | None = Field(default=None, gt=0)
    dishes: list[MealDishIn] | None = Field(default=None, min_length=1, max_length=100)
    title: str | None = Field(default=None, max_length=200)
    multiplier: PositiveQuantity = 1
    selections: IngredientSelections = {}
    component_sources: dict[str, ComponentSource] = {}
    initial_schedule: InitialSchedule | None = None


class SessionChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(gt=0)
    action: Literal[
        "check", "uncheck", "pause", "resume", "abandon", "guidance", "prepared_use",
        "timer_start", "timer_pause", "timer_resume", "timer_cancel", "schedule",
        "task_start", "task_finish", "schedule_refresh",
    ]
    item: str | None = None
    enabled: bool | None = None
    timer_id: str | None = None
    label: str | None = Field(default=None, min_length=1, max_length=120)
    seconds: int | None = Field(default=None, gt=0, le=604800)
    schedule_mode: Literal["off", "start_now", "ready_by"] | None = None
    ready_by: AwareDatetime | None = None
    component_consumers: dict[int, list[int]] | None = None
    dish_index: int | None = Field(default=None, ge=0)
    step_id: int | None = None


class CookingStepRead(BaseModel):
    id: int
    text: str
    action: RecipeActionRead | None


class CookingDishRead(BaseModel):
    recipe_id: int
    title: str
    recipe_created_at: datetime
    recipe_updated_at: datetime
    multiplier: float
    source: RecipeRead
    ingredients: list[RecipeIngredientRead]
    steps: list[CookingStepRead]
    component_parent_index: int | None = None
    component_path: str | None = None


class RecordedComponentInfo(BaseModel):
    key: str
    stock_keys: list[str]


class CookingSnapshot(BaseModel):
    title: str
    meal_id: int | None
    dishes: list[CookingDishRead]
    components: list[PreparedLine] = []
    recordable: list[RecordedComponentInfo] = []


class CookingTimer(BaseModel):
    id: str
    label: str
    status: Literal["running", "paused"]
    deadline: datetime | None
    remaining_seconds: int | None


class ScheduleRequest(BaseModel):
    mode: Literal["start_now", "ready_by"]
    anchor: datetime
    target: datetime | None = None
    component_consumers: dict[str, list[int]] = Field(default_factory=dict)


class ScheduledTask(BaseModel):
    dish_index: int
    step_id: int
    dish: str
    label: str
    active_minutes: int | None
    passive_minutes: int | None
    start: datetime | None
    active_end: datetime | None
    end: datetime | None


class TaskTiming(BaseModel):
    started_at: datetime
    finished_at: datetime | None = None


class EquipmentWarning(BaseModel):
    equipment: str
    reason: str
    tasks: list[str]


class DishServing(BaseModel):
    dish_index: int
    dish: str
    ready_at: datetime | None
    hold_minutes: int | None


class CookingSchedule(BaseModel):
    mode: Literal["start_now", "ready_by"]
    target: datetime | None
    start: datetime | None
    finish: datetime | None
    earliest_finish: datetime | None
    incomplete: bool
    optimal: bool
    delay_minutes: int
    tasks: list[ScheduledTask]
    original_finish: datetime | None = None
    warnings: list[EquipmentWarning] = []
    serve_at: datetime | None = None
    serving: list[DishServing] = []


class CookingProgress(BaseModel):
    status: Literal["active", "paused", "abandoned", "completed"]
    completion_id: int | None = None
    guidance: bool
    checks: list[str]
    timers: list[CookingTimer]
    prepared_used: list[str] = []
    recorded_components: list[str] = []
    schedule_request: ScheduleRequest | None = None
    task_timings: dict[str, TaskTiming] = {}


class SessionRead(BaseModel):
    id: int
    revision: int
    created_at: datetime
    updated_at: datetime
    snapshot: CookingSnapshot
    progress: CookingProgress
    schedule: CookingSchedule | None = None
