"""What the reads and writes of a cook session reply. It only documents, as in measurement_evidence.py.

The recipe page, the bar, the cook's own page and its finish page read these. The schedule is `Any` until a screen that
reads it describes it.
"""
from typing import Any, Literal, NotRequired, TypedDict

from platform_app.plan_replies import PreviewedDish
from platform_app.step_details import StepDetails

State = Literal["active", "completed", "abandoned"]
Face = Literal[5, 3, 1]


class CookedStep(TypedDict):
    scope_id: str
    step_id: str


class CookedAction(TypedDict):
    scope_id: str
    action_id: str


class CookTimer(TypedDict):
    """`deadline_at` is null while it is paused, and `remaining_seconds` while it runs."""
    id: str
    label: str
    duration_seconds: int
    state: Literal["running", "paused"]
    deadline_at: str | None
    remaining_seconds: int | None
    step: CookedStep | None
    action: CookedAction | None


class ReadTimer(CookTimer):
    status: Literal["running", "paused", "overdue"]


class CurrentStep(StepDetails):
    step_number: int
    step_count: int
    text: str


class CookScope(TypedDict):
    """One dish, or one linked batch of it."""
    scope_id: str
    dish_id: str
    batch_id: str | None
    recipe_id: str
    revision_id: str
    title: str


class CookPin(TypedDict):
    recipe_id: str
    revision_id: str


class CookPart(CookScope):
    """`scale` is null for a batch that could not be scaled. `current_step` is null once every step is done."""
    scale: str | None
    recorded: bool
    done_step_ids: list[str]
    current_step: CurrentStep | None


class _Followed(TypedDict):
    timers: list[ReadTimer]
    forgotten: bool
    remaining_minutes: int | None
    parts: list[CookPart]


class ListedCook(_Followed):
    id: str
    version: int
    started_at: str
    started_by: str
    meal_name: str | None
    dish_titles: list[str]


class CookList(TypedDict):
    """`read_at` is the server's time, which every deadline goes by."""
    cook_sessions: list[ListedCook]
    read_at: str


class CookCheck(TypedDict):
    scope_id: str
    kind: Literal["ingredient", "step"]
    line_id: str


class CookRecordParts(TypedDict):
    id: str
    scope_ids: list[str]


class TaskProgress(TypedDict):
    task_id: str
    started_at: str | None
    completed_at: str | None
    delay_minutes: str
    added_active_minutes: str
    added_passive_minutes: str


class _Progress(TypedDict):
    version: int
    checks: list[CookCheck]
    checks_version: int
    paused_at: str | None
    guidance: Literal["self_paced", "guided"]
    task_progress: list[TaskProgress]
    cook_records: list[CookRecordParts]
    schedule_version: int | None


class SavedCook(_Progress):
    """What a write replies. It says no place and no time, because a repeated write gets the same reply again."""
    id: str
    state: State
    timers: list[CookTimer]


class ResumedCook(SavedCook):
    """With the schedule planned again, if there is one."""
    schedule: NotRequired[dict[str, Any]]


class StartedTimer(SavedCook):
    timer_id: str


class StartedCook(SavedCook):
    """`reused` says that a cook goes on that someone had started."""
    reused: NotRequired[bool]
    timer_id: NotRequired[str | None]


class CookedMeal(TypedDict):
    id: str
    version: int
    name: str


class CookSnapshot(TypedDict):
    """The plan that was cooked. It never changes."""
    schema_version: int
    preview_digest: str
    multiplier: str
    meal: CookedMeal | None
    scopes: list[CookScope]
    dishes: list[PreviewedDish]
    rows: list[dict[str, Any]]
    warnings: list[dict[str, Any]]
    expansion: dict[str, Any]
    undone_record_id: NotRequired[str]


class UndoneCook(TypedDict):
    undone_by: str
    undone_at: str
    cook_session_id: str | None


class SavedLeftovers(TypedDict):
    """`scope_id` is null for the whole meal."""
    scope_id: str | None
    portions: int
    planned_on: str
    slot: Literal["breakfast", "lunch", "dinner", "snack"]


class SavedLineAnswer(TypedDict):
    """Only what the cook sent."""
    scope_id: str
    line_id: str
    amount: NotRequired[str | None]
    accept_estimate: NotRequired[bool]
    skip: NotRequired[bool]
    note: NotRequired[str]


class NewKeptFood(TypedDict):
    name: str
    mode: Literal["quantity"]


class KeptAs(TypedDict):
    food_id: NotRequired[str | None]
    new_food: NotRequired[NewKeptFood | None]


class SavedOutputAnswer(TypedDict):
    scope_id: str
    actual_amount: str
    used_amount: str
    retained_amount: str
    discarded_amount: str
    credit: NotRequired[KeptAs | None]


class SavedDishAnswer(TypedDict):
    scope_id: str
    rating: NotRequired[Face | None]
    note: NotRequired[str | None]


class SavedAnswers(TypedDict):
    """What the cook answered, as Done takes it."""
    deduct: bool
    edits: list[SavedLineAnswer]
    outputs: list[SavedOutputAnswer]
    dishes: list[SavedDishAnswer]
    ran_out: list[str]
    leftovers: list[SavedLeftovers]


class ReadCook(_Progress, _Followed):
    """One cook session with all it holds."""
    id: str
    state: State
    started_at: str
    started_by: str
    cook_record_id: str | None
    schedule: dict[str, Any] | None
    read_at: str
    snapshot: CookSnapshot
    answers: SavedAnswers | None
    undone: UndoneCook | None
