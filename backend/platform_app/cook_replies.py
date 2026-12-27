"""What the reads and writes of a cook session reply. It only documents, as in measurement_evidence.py.

The recipe page, the bar, the cook's own page and its finish page read these.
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


class SavedToolAnswer(TypedDict):
    """What the cook said about one tool that these tasks need: one at a time, or room for all at once."""
    task_ids: list[str]
    tool: str
    use: Literal["exclusive", "shared"]
    temperature: str | None


class ToolOverlap(TypedDict):
    """Tasks that need one tool at one moment, which no answer covers. The times are when all of them do."""
    cause: Literal["temperature", "unclear_temperature", "capacity", "same_tool"]
    task_ids: list[str]
    dish_ids: list[str]
    start_at: str | None
    finish_at: str | None


class TakesTurns(TypedDict):
    """Tasks that the plan keeps apart, because the cook said so or because one oven cannot have both temperatures."""
    task_ids: list[str]
    because: Literal["answer", "temperature"]


class ScheduledDish(TypedDict):
    dish_id: str
    ready_at: str | None
    hold_minutes: str | None
    behind_minutes: str | None


class ScheduledTask(TypedDict):
    """Hands-on minutes come first. They are exact, such as "5/2", or null when the recipe has none. Without a `reason`
    its times are sure. With one they are only the earliest."""
    id: str
    scope_id: str | None
    kind: Literal["action", "step", "component", "recipe", "plating"]
    line_id: str | None
    label: str
    cue: str | None
    optional: bool
    depends_on: list[str]
    active_minutes: str | None
    passive_minutes: str | None
    reason: Literal["not_worked_out", "no_time", "incomplete_graph", "no_consuming_action", "waits", "after_untimed_step"] | None
    equipment: str | None
    temperature: str | None
    started_at: str | None
    completed_at: str | None
    behind_minutes: str | None
    start_at: str | None
    finish_at: str | None


class SavedSchedule(TypedDict):
    """Null is not known. A finish is there only when every task has a time."""
    version: int
    saved_at: str
    from_at: str
    mode: Literal["start_now", "ready_by"]
    ready_by_at: str | None
    time_zone: str
    plating_minutes: str
    equipment_answers: list[SavedToolAnswer]
    outcome: Literal["met", "impossible", "unproven"] | None
    preview_digest: str
    estimate: bool
    start_at: str | None
    finish_at: str | None
    earliest_finish_at: str | None
    latest_start_at: str | None
    late_minutes: str | None
    slack_minutes: str | None
    dishes: list[ScheduledDish]
    unclear_task_ids: list[str]
    takes_turns: list[TakesTurns]
    conflicts: list[ToolOverlap]
    tasks: list[ScheduledTask]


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


class ScheduledCook(SavedCook):
    """With the schedule that this write saved."""
    schedule: SavedSchedule


class ResumedCook(SavedCook):
    """With the schedule planned again, if there is one."""
    schedule: NotRequired[SavedSchedule]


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


class AskedAmount(TypedDict):
    """What the recipe asks of a line whose amount someone typed, in the unit they typed it in."""
    scope_id: str
    line_id: str
    unit: str
    amount: str


class ReadCook(_Progress, _Followed):
    """One cook session with all it holds."""
    id: str
    state: State
    started_at: str
    started_by: str
    cook_record_id: str | None
    schedule: SavedSchedule | None
    read_at: str
    snapshot: CookSnapshot
    answers: SavedAnswers | None
    asked: list[AskedAmount]
    undone: UndoneCook | None
