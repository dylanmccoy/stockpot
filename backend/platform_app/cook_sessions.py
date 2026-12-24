"""Cook sessions: one occasion of cooking a reviewed dinner, frozen when it starts.

The snapshot is copied from the preview worked out inside the Start transaction and never changes.
A scope is one dish or one of its batches. Checks name the scope they belong to, so the same line
in two dishes is checked apart. Nothing here changes stock, a cooking plan or a cook record. `meal_completion`
reviews and records it, in one go or part by part, and closes it with `close` once no part is left.

`cook_start` starts one, or goes on with one, and `cook_steps` says where the cook is.

Every write raises the one `version`, apart from opening a cook review, which changes no progress. A timer write takes any
version, because the timer's own state decides. So does recording, because its cook review decides. `checks_version` is the version that last changed a check, so a
client can tell a changed check from a changed timer. `schedule_version` does the same for the schedule,
which only the writes that save it and `read` return. The server's clock decides when a timer is overdue.
That is worked out on each read and never stored, and pausing guidance leaves every timer alone.

A schedule follows what the cook reports about its tasks and nothing else. No check or timer starts or finishes one.
Each task action, and resuming, works the schedule out again from the server's time. `guidance` only says whether
the cook wants to be led through it.
"""
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from fractions import Fraction
import json
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import Field, StringConstraints, field_validator, model_validator

from platform_app import (component_batches, cook_steps, equipment, meal_deductions, meal_plan, meals, operations,
                          session_schedule, task_reports)
from platform_app.database import one
from platform_app.engineering import normalize_quantity
from platform_app.food_uses import IMMUTABLE, PINNED, Use, reading
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import StrictModel
from platform_app.refusals import refuse
from platform_app.schedule import ScheduleError, scope_of
from platform_app.stale import stale_edit
from platform_app.task_reports import AMOUNTS

LINES = {"ingredient": "ingredients", "step": "steps"}
WEEK = 7 * 24 * 60 * 60
FORGOTTEN_AFTER = timedelta(hours=12)
CLOSED = {"abandoned": "This cook session was abandoned.", "completed": "This cook session was already recorded."}
# What the cook asked of a schedule. A plan that only follows progress keeps it.
REQUEST = ("mode", "ready_by_at", "time_zone", "plating_minutes", "equipment_answers")
# The columns of a schedule that hold JSON.
ENCODED = ("equipment_answers", "solution", "baseline")
# What each timer action needs the timer to be.
ALLOWED = {"pause": {"running"}, "resume": {"paused"}, "cancel": {"running", "paused"}, "acknowledge": {"overdue"}}


class ReviewedStart(meal_plan.Preview):
    """The body `/meals/preview` took, with the digest it returned."""

    operation_id: str = Field(min_length=1, max_length=128)
    preview_digest: str = Field(min_length=1, max_length=128)


class Check(StrictModel):
    scope_id: meals.Identity
    kind: Literal["ingredient", "step"]
    line_id: meals.Identity
    checked: bool = Field(strict=True)

    @property
    def line(self):
        return self.scope_id, self.kind, self.line_id


class Checks(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)
    checks: list[Check] | None = Field(default=None, min_length=1, max_length=1000)
    guidance: Literal["self_paced", "guided"] | None = None

    @model_validator(mode="after")
    def one_answer_per_line(self):
        # A null is no answer, and never "not sent".
        sent = {"checks", "guidance"} & self.model_fields_set
        if not sent or any(getattr(self, name) is None for name in sent):
            raise ValueError("Send checks, guidance or both")
        if self.checks and len({check.line for check in self.checks}) != len(self.checks):
            raise ValueError("Send each line once")
        return self


class Change(StrictModel):
    """A write that only names the version it started from."""

    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)


class ScopedAction(StrictModel):
    scope_id: meals.Identity
    action_id: meals.Identity


class ScopedStep(StrictModel):
    scope_id: meals.Identity
    step_id: meals.Identity


Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Seconds = Annotated[int, Field(strict=True, ge=1, le=WEEK)]


class Move(Change):
    step: ScopedStep


class StillCooking(StrictModel):
    """It names no version, so two people who answer at once are both right."""

    operation_id: str = Field(min_length=1, max_length=128)


class StartTimer(Change):
    label: Label
    duration_seconds: Seconds
    # What it times, if anything. `start_timer` refuses both, so a reused key is still named as one.
    step: ScopedStep | None = None
    action: ScopedAction | None = None


class Delay(Change):
    """How much later a task starts, and how much longer it takes, than planned. Zero is no change."""

    delay_minutes: str = Field(max_length=32)
    added_active_minutes: str = Field(max_length=32)
    added_passive_minutes: str = Field(max_length=32)

    @field_validator("delay_minutes", "added_active_minutes", "added_passive_minutes", mode="after")
    @classmethod
    def some_minutes(cls, value):
        try:
            found = normalize_quantity(value)
        except ValueError as exc:
            raise ValueError("Use nonnegative minutes, such as 5 or 1/2") from exc
        if found is None or Fraction(found) > WEEK // 60:
            raise ValueError("Use at most a week of minutes")
        return found

    @model_validator(mode="after")
    def changes_something(self):
        if {self.delay_minutes, self.added_active_minutes, self.added_passive_minutes} == {"0"}:
            raise ValueError("Give at least one of the minutes")
        return self


class Undo(Change):
    action: Literal["start", "complete", "delay"]


class EquipmentAnswer(StrictModel):
    """What the cook said about one tool that these actions need: one at a time, or room for all at once."""

    task_ids: list[Annotated[str, StringConstraints(min_length=1, max_length=4000)]] = Field(min_length=2, max_length=100)
    tool: str = Field(min_length=1, max_length=300)
    use: Literal["exclusive", "shared"]
    # An oven's, for the actions whose own is unclear.
    temperature: str | None = Field(max_length=100)

    @model_validator(mode="after")
    def answers_one_question(self):
        if len(set(self.task_ids)) != len(self.task_ids):
            raise ValueError("Name each action once")
        if not self.tool.strip():
            raise ValueError("Name the tool")
        if self.temperature is not None and (self.use != "shared" or not equipment.heat(self.temperature)):
            raise ValueError("Give one temperature with its unit, such as 180 °C, and only for a shared oven")
        return self


class Schedule(Change):
    """When to cook. It replaces any earlier schedule, so every field is required."""

    mode: Literal["start_now", "ready_by"]
    ready_by_at: str | None = Field(max_length=64)
    time_zone: str = Field(max_length=64)
    plating_minutes: str = Field(max_length=32)
    equipment_answers: list[EquipmentAnswer] = Field(max_length=500)

    @field_validator("equipment_answers", mode="after")
    @classmethod
    def one_answer_per_question(cls, value):
        if len({frozenset(answer.task_ids) for answer in value}) != len(value):
            raise ValueError("Answer once for the same actions")
        return value

    @field_validator("ready_by_at", mode="after")
    @classmethod
    def in_utc(cls, value):
        try:
            found = value if value is None else datetime.fromisoformat(value)
            if found and not found.tzinfo:
                raise ValueError("No offset")
            return found and found.astimezone(timezone.utc).isoformat()
        except (ValueError, OverflowError) as exc:
            raise ValueError("Use a date and time with its offset, such as 2027-01-01T18:30:00-05:00") from exc

    @field_validator("time_zone", mode="after")
    @classmethod
    def known_zone(cls, value):
        if value not in session_schedule.zone_names():
            raise ValueError("Use a time zone name such as America/New_York")
        return value

    @field_validator("plating_minutes", mode="after")
    @classmethod
    def nonnegative_minutes(cls, value):
        try:
            normalize_quantity(value)
        except ValueError as exc:
            raise ValueError("Use nonnegative plating minutes, such as 5 or 1/2") from exc
        return value


def _reviewed_plan(connection, actor, payload):
    """The plan as it is now, or the reason it is not the one the cook reviewed."""
    shown = meal_plan.preview(connection, actor, payload)
    included = [dish for dish in shown["dishes"] if dish["included"]]
    if any("missing" in dish["flags"] for dish in included):
        raise HTTPException(404, "Recipe or revision not found")
    for dish in included:
        if "changed" in dish["flags"]:
            raise stale_edit("recipe_changed", "A recipe in this plan changed. Review it before cooking.",
                             dish_id=dish["id"], current_revision=dish["current"]["revision_id"])
    plan = shown["plan"]
    for dish in included if plan else ():
        # Stock never supplies a linked recipe in one of these states, so its method is still missing.
        paths = [warning["path"] for warning in plan["warnings"]
                 if warning["code"] == "not_expanded" and warning["dish_id"] == dish["id"]
                 and {"changed", "archived", "missing"} & set(warning["flags"])]
        if paths:
            raise stale_edit("linked_recipe_changed", "A linked recipe needs review before cooking.",
                             dish_id=dish["id"], paths=paths)
    if not plan or shown["preview_digest"] != payload.preview_digest:
        raise stale_edit("preview_changed", "The plan or its stock changed. Review it again before cooking.")
    return plan


def _scopes(plan):
    """One scope per dish and one per batch, or a refusal when two of them share an ID."""
    found = []
    for dish in plan["dishes"]:
        for part, scope_id, batch_id in ((dish, dish["dish_id"], None),
                                         *((batch, batch["batch_id"], batch["batch_id"]) for batch in dish["batches"])):
            found.append({"scope_id": scope_id, "dish_id": dish["dish_id"], "batch_id": batch_id,
                          "recipe_id": part["recipe_id"], "revision_id": part["revision_id"], "title": part["title"]})
    if len({scope["scope_id"] for scope in found}) != len(found):
        raise HTTPException(422, "Two parts of this plan share an ID. Remove one dish and add it again.")
    return found


def _pins(plan):
    """Every recipe revision the snapshot names: its dishes, its batches and the uses stock covers."""
    parts = [part for dish in plan["dishes"] for part in (dish, *dish["batches"],
                                                          *(use for use in dish["uses"] if use["reviewed"]))]
    return sorted({(part["recipe_id"], part["revision_id"]) for part in parts})


def _checked(connection, identity):
    return [dict(row) for row in execute(connection, """SELECT scope_id, kind, line_id FROM cook_session_checks
        WHERE cook_session_id=:id ORDER BY scope_id, kind, line_id""", id=identity).mappings()]


def _timers(connection, identity):
    """The timers that have not ended, oldest first."""
    found = execute(connection, """SELECT * FROM cook_session_timers WHERE cook_session_id=:id
        AND state IN ('running','paused') ORDER BY started_at, rowid""", id=identity).mappings()
    return [{**{link: {"scope_id": row["scope_id"], name: row[name]} if row[name] else None
                for link, name in (("step", "step_id"), ("action", "action_id"))},
             **{name: row[name] for name in ("id", "label", "duration_seconds", "state", "deadline_at",
                                             "remaining_seconds")}} for row in found]


def _status(timer, now):
    """The timer's state, or `overdue` from its deadline on until someone acknowledges it."""
    due = timer["state"] == "running" and now >= datetime.fromisoformat(timer["deadline_at"])
    return "overdue" if due else timer["state"]


def cook_records(connection, identity):
    """What was recorded of a cook session so far, oldest first, as each record's ID and its scopes."""
    found = {}
    for record_id, scope_id in execute(connection, """SELECT s.record_id, s.scope_id FROM meal_cook_scopes s
            JOIN meal_cook_records r ON r.id = s.record_id WHERE s.cook_session_id=:id
            ORDER BY r.rowid, s.rowid""", id=identity):
        found.setdefault(record_id, []).append(scope_id)
    return [{"id": record_id, "scope_ids": scopes} for record_id, scopes in found.items()]


def recorded(connection, identity):
    """The scopes of a cook session that are recorded."""
    return {scope_id for made in cook_records(connection, identity) for scope_id in made["scope_ids"]}


def snapshot(connection, actor, identity):
    return json.loads(stored(connection, actor, identity)["snapshot"])


def dishes_recorded(connection, actor, identity):
    """What a planned meal asks of one cook session, as `progress_of` says it, or a refusal."""
    found = progress_of(connection, actor, [identity]).get(identity)
    if not found:
        raise HTTPException(404, "Cook session not found")
    return found


def progress_of(connection, actor, identities):
    """What a planned meal asks of these cook sessions, by ID, in one query.

    Each has its state, its saved meal, its `scopes` and, in `dishes`, for the recipe of each dish whether every dish
    of it is recorded. A batch of a linked recipe is no dish.
    """
    found = {}
    for row in execute(connection, """SELECT s.id, s.state, json_extract(s.snapshot, '$.meal.id') AS meal_id,
            json_extract(s.snapshot, '$.scopes') AS scopes,
            (SELECT json_group_array(p.scope_id) FROM meal_cook_scopes p WHERE p.cook_session_id = s.id) AS recorded
        FROM cook_sessions s WHERE s.household_id=:household AND s.id IN (SELECT value FROM json_each(:ids))""",
            household=actor["household_id"], ids=encode(sorted(identities))).mappings():
        scopes, made, dishes = json.loads(row["scopes"]), set(json.loads(row["recorded"])), {}
        for scope in scopes:
            if not scope["batch_id"]:
                dishes[scope["recipe_id"]] = dishes.get(scope["recipe_id"], True) and scope["scope_id"] in made
        found[row["id"]] = {"state": row["state"], "meal_id": row["meal_id"], "dishes": dishes, "scopes": scopes}
    return found


@dataclass
class Left:
    """A link that a cook has still to make, though the dish or batch that uses it is recorded."""

    id: str
    use: dict
    # As planned: how much was not to come from stock or a shop, and what was to be made on top of it.
    amount: Fraction
    unit: str
    extra: str | None
    # What was chosen for the link and for those below it, by path from the link.
    choices: dict


@dataclass
class Recorded:
    """What a cook has recorded already of the dishes it makes."""

    # The IDs of its dishes and batches.
    scopes: frozenset = frozenset()
    # By dish: its linked recipes that were made, and the portions of them still to come from stock or a shop.
    # A portion is a food, a unit and an amount. Whoever records the part that uses it takes it.
    made: dict = field(default_factory=dict)
    waiting: dict = field(default_factory=dict)
    # By dish, what is `Left` to make of parts that were recorded.
    left: dict = field(default_factory=dict)


def recorded_parts(connection, actor, identities):
    """What each of these cook sessions has recorded, by ID, in one query."""
    found = {}
    for row in execute(connection, """SELECT s.id, json_extract(dish.value, '$.dish_id') AS dish_id, json_extract(dish.value, '$.uses') AS uses,
            json_extract(dish.value, '$.component_choices') AS choices,
            (SELECT json_group_array(p.scope_id) FROM meal_cook_scopes p WHERE p.cook_session_id = s.id) AS recorded
            FROM cook_sessions s, json_each(s.snapshot, '$.dishes') dish
            WHERE s.household_id = :household AND s.id IN (SELECT value FROM json_each(:ids))""",
            household=actor["household_id"], ids=encode(sorted(identities))).mappings():
        session, dish_id = found.setdefault(row["id"], Recorded(frozenset(json.loads(row["recorded"])))), row["dish_id"]
        uses = {tuple(use["path"]): use for use in json.loads(row["uses"])}
        choices = {tuple(choice["path"]): choice for choice in json.loads(row["choices"])}
        scopes = {(): dish_id, **{path: use["batch_id"] for path, use in uses.items()}}
        # Each link as it was planned. One that is left to make is a link of the dish itself from now on.
        links = {**uses}
        portions, left = session.waiting.setdefault(dish_id, {}), session.left.setdefault(dish_id, [])
        for path, use in uses.items():
            made, taken = use["batch_id"] in session.scopes, scopes[path[:-1]] in session.scopes
            if made and not taken:
                for place, amount in _portions(use["supply"]):
                    portions[place] = portions.get(place, Fraction()) + amount
            elif taken and not made and (part := _left(f"{dish_id} {len(left)}", path, use, choices)):
                left.append(part)
                links |= {(part.id, *below[len(path):]): each for below, each in uses.items() if below[:len(path)] == path}
        started = {(path, use["recipe_id"]): use["batch_id"] in session.scopes for path, use in links.items()}
        session.made[dish_id] = component_batches.Made(frozenset(link for link, made in started.items() if made), frozenset(started))
    return found


def _portions(supply):
    """What a linked use was planned to take from stock and to buy, by food and unit."""
    if supply["food"]:
        for unit, amount in [*((share["unit"], share["amount"]) for share in supply["shares"]), (supply["unit"], supply["bought"])]:
            if Fraction(amount):
                yield (supply["food"]["id"], unit), Fraction(amount)


def _left(identity, path, use, choices):
    """What a cook planned to make for one linked use, or None for a use that stock and a shop supply."""
    supply, extra = use["supply"], choices.get(path, {}).get("extra_amount")
    amount, unit = Fraction(supply["made"]) + Fraction(supply["unresolved"]), supply["unit"]
    if not amount:
        if not extra or not Fraction(supply["needed"]):
            return None
        amount, unit, extra = Fraction(extra), use["demand_unit"], None
    return Left(identity, use, amount, unit, extra, {below[len(path):]: choice for below, choice in choices.items() if below[:len(path)] == path})


def _planned(connection, identity):
    """The stored schedule in force, or None before the first."""
    row = one(connection, "SELECT * FROM cook_session_schedules WHERE cook_session_id=:id", id=identity)
    return row and {**row, **{name: json.loads(row[name]) for name in ENCODED}}


def _schedule(connection, identity, snapshot):
    """The schedule in force on the clock, or None before the first."""
    row = _planned(connection, identity)
    return row and session_schedule.dated(row, snapshot)


def _reports(connection, identity):
    """What the cook reported about the tasks, oldest first."""
    return [dict(row) for row in execute(connection, """SELECT version, at, kind, task_id, undone, delay_minutes,
        added_active_minutes, added_passive_minutes, held_from_at, held_minutes FROM cook_session_reports
        WHERE cook_session_id=:id ORDER BY version""", id=identity).mappings()]


def _progress(connection, row):
    """What a write returns and a stale one is shown. It holds no time, because replies are replayed."""
    return {"version": row["version"], "checks": _checked(connection, row["id"]),
            "checks_version": row["checks_version"], "paused_at": row["paused_at"], "guidance": row["guidance"],
            "task_progress": [{"task_id": name, **{part: said[part] for part in ("started_at", "completed_at", *AMOUNTS)}}
                              for name, said in task_reports.told(_reports(connection, row["id"])).items()],
            "timers": _timers(connection, row["id"]), "cook_records": cook_records(connection, row["id"]),
            "schedule_version": execute(connection, """SELECT version FROM cook_session_schedules
                WHERE cook_session_id=:id""", id=row["id"]).scalar()}


def moment(clock):
    return datetime.fromtimestamp(clock(), timezone.utc)


def pinned(connection, identity):
    """Every recipe revision a cook session names."""
    return [dict(row) for row in execute(connection, """SELECT recipe_id, revision_id FROM cook_session_pins
        WHERE cook_session_id=:id ORDER BY recipe_id, revision_id""", id=identity).mappings()]


def stored(connection, actor, identity):
    row = one(connection, """SELECT s.*, u.username AS started_by FROM cook_sessions s JOIN users u ON u.id = s.actor_id
        WHERE s.id=:id AND s.household_id=:household""", id=identity, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Cook session not found")
    return row


def open_now(connection, actor, identity):
    """The cook session, unless it is closed. A closed one says how it ended."""
    row = stored(connection, actor, identity)
    if row["state"] != "active":
        raise refuse(409, "already_closed", CLOSED[row["state"]], state=row["state"])
    return row


def opened(connection, actor, identity, version):
    """The cook session to change. A closed one says so, whatever version the client has."""
    row = open_now(connection, actor, identity)
    if row["version"] != version:
        raise stale_edit("cook_session_changed", "This cook session changed on another device. Review its progress.",
                         **_progress(connection, row))
    return row


def advance(connection, identity, now, *, checked=False):
    """Raise the version, and keep when the cook was last touched. `checked` says that a check changed."""
    execute(connection, """UPDATE cook_sessions SET version = version + 1, touched_at = :now,
        checks_version = CASE WHEN :checked THEN version + 1 ELSE checks_version END WHERE id=:id""",
            id=identity, now=now.isoformat(), checked=checked)


def write(engine, actor, payload, action, change, **target):
    """Commit `change(connection)`, which returns the cook session's ID and what to add to its progress.

    The snapshot is left out of the reply, so saved replies stay small.
    """
    recipes = []

    def changed(connection):
        identity, made = change(connection)
        recipes.extend(execute(connection, """SELECT DISTINCT recipe_id FROM cook_session_pins
            WHERE cook_session_id=:id ORDER BY recipe_id""", id=identity).scalars())
        row = stored(connection, actor, identity)
        return {"id": identity, "state": row["state"], **_progress(connection, row), **made}
    return operations.run(engine, actor, payload.operation_id, action, operations.sent(payload, **target), changed,
                          about=lambda _: recipes)


def start_reviewed(connection, actor, payload, now):
    """Start the plan that the cook reviewed, always as a new cook."""
    plan = _reviewed_plan(connection, actor, payload)
    meal = meals.stored(connection, actor, payload.meal_id) if payload.meal_id else None
    return begin(connection, actor, plan, payload.preview_digest, payload.multiplier, meal, now)


def begin(connection, actor, plan, digest, multiplier, meal, now):
    """Freeze a plan as a new cook session and return its ID."""
    snapshot = {"schema_version": 1, "preview_digest": digest, "multiplier": multiplier,
                "meal": {name: meal[name] for name in ("id", "version", "name")} if meal else None,
                "scopes": _scopes(plan),
                **{name: plan[name] for name in ("dishes", "rows", "warnings", "expansion")}}
    identity = uid()
    execute(connection, """INSERT INTO cook_sessions (id, household_id, actor_id, started_at, touched_at, state,
        version, checks_version, guidance, snapshot)
        VALUES (:id, :household, :actor, :now, :now, 'active', 1, 1, 'self_paced', :snapshot)""",
            id=identity, household=actor["household_id"], actor=actor["id"], now=now.isoformat(), snapshot=encode(snapshot))
    for recipe_id, revision_id in _pins(plan):
        execute(connection, "INSERT INTO cook_session_pins VALUES (:id, :recipe, :revision)",
                id=identity, recipe=recipe_id, revision=revision_id)
    return identity


def check(engine, actor, identity, payload, clock):
    """Save checks, the guidance mode or both. Neither changes the schedule."""
    def change(connection):
        row = opened(connection, actor, identity, payload.version)
        parts = cook_steps.documents(json.loads(row["snapshot"]))
        known = {(scope_id, kind, line["id"]) for scope_id, document in parts.items()
                 for kind, field in LINES.items() for line in document.get(field, [])}
        checks = payload.checks or []
        if not {asked.line for asked in checks} <= known:
            raise HTTPException(422, "Check only lines of this cook session")
        for asked in checks:
            execute(connection, """INSERT OR IGNORE INTO cook_session_checks VALUES (:id, :scope, :kind, :line)"""
                    if asked.checked else """DELETE FROM cook_session_checks WHERE cook_session_id=:id
                    AND scope_id=:scope AND kind=:kind AND line_id=:line""",
                    id=identity, scope=asked.scope_id, kind=asked.kind, line=asked.line_id)
        execute(connection, "UPDATE cook_sessions SET guidance = COALESCE(:guidance, guidance) WHERE id=:id",
                id=identity, guidance=payload.guidance)
        advance(connection, identity, moment(clock), checked=bool(checks))
        return identity, {}
    return write(engine, actor, payload, "cook_session.check", change, cook_session_id=identity)


def _set_steps(connection, identity, scope_id, checked, unchecked):
    """Check some steps of a part and uncheck others. Says whether that changed anything."""
    changed = 0
    for steps, statement in (
            (checked, "INSERT OR IGNORE INTO cook_session_checks VALUES (:id, :scope, 'step', :step)"),
            (unchecked, """DELETE FROM cook_session_checks WHERE cook_session_id=:id AND scope_id=:scope
                AND kind='step' AND line_id=:step""")):
        for step_id in steps:
            changed += execute(connection, statement, id=identity, scope=scope_id, step=step_id).rowcount
    return bool(changed)


def _open_timers(connection, identity, step, now):
    """The open timers of one step, and whether each is overdue."""
    return {timer["id"]: _status(timer, now) == "overdue" for timer in _timers(connection, identity) if timer["step"] == step}


def _acknowledge(connection, timer_id):
    execute(connection, "UPDATE cook_session_timers SET state='acknowledged' WHERE id=:id", id=timer_id)


def move(engine, actor, identity, payload, clock):
    """Make a step the current one of its part. What comes before it is done, and what comes after it is not."""
    def change(connection):
        row, now = opened(connection, actor, identity, payload.version), moment(clock)
        scope_id, step_id = payload.step.scope_id, payload.step.step_id
        steps = cook_steps.step_ids(json.loads(row["snapshot"]), scope_id)
        if step_id not in steps:
            raise HTTPException(422, "Move only to a step of this cook session")
        if scope_id in recorded(connection, identity):
            raise refuse(409, "wrong_state", "This part is already recorded.", scope_id=scope_id)
        for timer_id, overdue in _open_timers(connection, identity, payload.step.model_dump(), now).items():
            if overdue:
                _acknowledge(connection, timer_id)
        at = steps.index(step_id)
        advance(connection, identity, now, checked=_set_steps(connection, identity, scope_id, steps[:at], steps[at:]))
        return identity, {}
    return write(engine, actor, payload, "cook_session.move", change, cook_session_id=identity)


def still_cooking(engine, actor, identity, payload, clock):
    """Say that a cook session is not forgotten."""
    def change(connection):
        open_now(connection, actor, identity)
        advance(connection, identity, moment(clock))
        return identity, {}
    return write(engine, actor, payload, "cook_session.still_cooking", change, cook_session_id=identity)


def close(connection, identity, state, now):
    """End a cook session for good, with its open timers and the cook reviews nobody confirmed."""
    execute(connection, "UPDATE cook_sessions SET state = :state WHERE id=:id", id=identity, state=state)
    execute(connection, """UPDATE cook_session_timers SET state = 'cancelled'
        WHERE cook_session_id=:id AND state IN ('running','paused')""", id=identity)
    for review_id in execute(connection, "SELECT id FROM meal_cook_reviews WHERE cook_session_id=:id",
                             id=identity).scalars().all():
        discard_review(connection, review_id, CLOSED[state])
    advance(connection, identity, now)


def discard_review(connection, review_id, reason):
    """Drop a pending cook review and its saved reply, so it blocks no removal."""
    operations.forget(connection, review_id, reason)
    execute(connection, "DELETE FROM meal_cook_reviews WHERE id=:id", id=review_id)


def abandon(engine, actor, identity, payload, clock):
    def change(connection):
        opened(connection, actor, identity, payload.version)
        close(connection, identity, "abandoned", moment(clock))
        return identity, {}
    return write(engine, actor, payload, "cook_session.abandon", change, cook_session_id=identity)


def pause(engine, actor, identity, payload, clock):
    """Pause guidance. Checks and timers go on."""
    def change(connection):
        row = opened(connection, actor, identity, payload.version)
        if row["paused_at"]:
            raise refuse(409, "wrong_state", "Cooking is already paused.", paused_at=row["paused_at"])
        now = moment(clock)
        execute(connection, "UPDATE cook_sessions SET paused_at = :now WHERE id=:id", id=identity, now=now.isoformat())
        advance(connection, identity, now)
        return identity, {}
    return write(engine, actor, payload, "cook_session.pause", change, cook_session_id=identity)


def resume(engine, actor, identity, payload, clock):
    """Go on with guidance. What is left of the schedule is planned again from now."""
    def change(connection):
        row = opened(connection, actor, identity, payload.version)
        if not row["paused_at"]:
            raise refuse(409, "wrong_state", "Cooking is not paused.", paused_at=None)
        now = moment(clock)
        execute(connection, "UPDATE cook_sessions SET paused_at = NULL WHERE id=:id", id=identity)
        planned = _planned(connection, identity)
        advance(connection, identity, now)
        if not planned:
            return identity, {}
        again = task_reports.report(row["version"] + 1, now, "again")
        found = task_reports.follow(_planner(connection, row, planned), [*_reports(connection, identity), again],
                                    session_schedule.starts(planned))
        _report(connection, identity, again)
        return identity, _save_plan(connection, row, found)
    return write(engine, actor, payload, "cook_session.resume", change, cook_session_id=identity)


def _planner(connection, row, planned=None, *, asked=None):
    """Works out the schedule of what was not recorded by a time, around what the cook reported until then.

    It is for the request of the schedule in force, `planned`, or for a new one.
    """
    snapshot = json.loads(row["snapshot"])
    asked = {name: planned[name] for name in REQUEST} if planned else asked
    recorded = [(scope, datetime.fromisoformat(at)) for scope, at in execute(connection, """SELECT s.scope_id, r.created_at
        FROM meal_cook_scopes s JOIN meal_cook_records r ON r.id = s.record_id WHERE s.cook_session_id=:id""", id=row["id"])]

    def plan(now, progress, keep=None):
        try:
            return session_schedule.work_out(snapshot, {scope for scope, at in recorded if at <= now}, asked, now,
                                             progress, planned and planned["baseline"], keep)
        except ScheduleError as exc:
            raise HTTPException(422, f"This cook session cannot be scheduled. {exc}.") from exc
        except OverflowError as exc:
            raise HTTPException(422, "This cook session cannot be scheduled. "
                                     "Its recorded minutes run past the last date there is.") from exc
    return plan


def _save_plan(connection, row, found):
    """Put a schedule in force, saved by the write that raises the version of `row` by one."""
    execute(connection, """INSERT OR REPLACE INTO cook_session_schedules (cook_session_id, version, saved_at, from_at,
        mode, ready_by_at, time_zone, plating_minutes, equipment_answers, outcome, solution, baseline) VALUES (:id, :version,
        :saved_at, :from_at, :mode, :ready_by_at, :time_zone, :plating_minutes, :equipment_answers, :outcome, :solution,
        :baseline)""", **{**found, **{name: encode(found[name]) for name in ENCODED}}, id=row["id"], version=row["version"] + 1)
    return {"schedule": _schedule(connection, row["id"], json.loads(row["snapshot"]))}


def schedule(engine, actor, identity, payload, clock):
    """Plan what is not recorded yet, around what the cook started or did. Checks, timers and the pause change nothing in it."""
    def change(connection):
        row = opened(connection, actor, identity, payload.version)
        # Checked here, so a key used again with only the mode changed is refused as reused.
        if (payload.mode == "ready_by") != (payload.ready_by_at is not None):
            raise HTTPException(422, "Send ready_by_at for ready_by, and null for start_now")
        asked = payload.model_dump(include=set(REQUEST))
        try:
            equipment.check(asked["equipment_answers"], equipment.uses(json.loads(row["snapshot"])))
        except ValueError as exc:
            raise HTTPException(422, f"{exc}.") from exc
        now = moment(clock)
        found = _planner(connection, row, asked=asked)(now, task_reports.told(_reports(connection, identity)))
        found["baseline"]["version"] = row["version"] + 1
        advance(connection, identity, now)
        return identity, _save_plan(connection, row, found)
    return write(engine, actor, payload, "cook_session.schedule", change, cook_session_id=identity)


def _report(connection, identity, made):
    execute(connection, """INSERT INTO cook_session_reports (cook_session_id, version, at, kind, task_id, undone,
        delay_minutes, added_active_minutes, added_passive_minutes, held_from_at, held_minutes)
        VALUES (:id, :version, :at, :kind, :task_id, :undone, :delay_minutes, :added_active_minutes,
        :added_passive_minutes, :held_from_at, :held_minutes)""", id=identity, **made)


def _take_back(connection, identity, plan, reports, undo, baseline):
    """The plan without one action of a task. What was reported since the last saved schedule goes, and the rest is
    planned again without it. What that schedule was planned around is taken back from now on."""
    gone = [each for each in reports if each["version"] > baseline["version"]
            and (each["task_id"], each["kind"]) == (undo["task_id"], undo["undone"])]
    left = [each for each in reports if each not in gone]
    if not task_reports.says(task_reports.told(left).get(undo["task_id"], task_reports.UNSAID), undo["undone"]):
        undo |= {"kind": "again", "task_id": None, "undone": None}
    elif undo["undone"] == "complete":
        # The saved schedule has when it was done, which was never planned. So nothing can be later than that.
        baseline["tasks"].pop(undo["task_id"], None)
        baseline["dishes"].pop(scope_of(undo["task_id"]), None)
    found = task_reports.replay(plan, [*left, undo], baseline)
    for each in gone:
        execute(connection, "DELETE FROM cook_session_reports WHERE cook_session_id=:id AND version=:version",
                id=identity, version=each["version"])
    for each in left:
        if each["held_from_at"]:
            execute(connection, """UPDATE cook_session_reports SET held_from_at=:held_from_at, held_minutes=:held_minutes
                WHERE cook_session_id=:id AND version=:version""",
                    id=identity, **{name: each[name] for name in ("version", "held_from_at", "held_minutes")})
    return found


def change_task(engine, actor, identity, task_id, payload, action, clock):
    """Start, complete or delay one task of the schedule, or take that back, and plan the rest again."""
    def change(connection):
        row, now = opened(connection, actor, identity, payload.version), moment(clock)

        def wrong(message):
            return refuse(409, "wrong_state", message, task_id=task_id)
        planned = _planned(connection, identity)
        if not planned:
            raise wrong("Save a schedule first. Tasks are marked on it.")
        if any(scope_of(task_id) in record["scope_ids"] for record in cook_records(connection, identity)):
            raise wrong("This part is already recorded.")
        task = next((each for each in planned["solution"]["tasks"] if each["id"] == task_id), None)
        if not task:
            raise HTTPException(404, "Task not found")
        reports, plan, keep = _reports(connection, identity), _planner(connection, row, planned), session_schedule.starts(planned)
        said = task_reports.told(reports).get(task_id, task_reports.UNSAID)
        undone = payload.action if action == "undo" else None
        problem = task_reports.problem(said, action, undone)
        if problem:
            raise wrong(problem)
        made = task_reports.report(row["version"] + 1, now, action, task_id, undone,
                                   payload.model_dump(include=set(AMOUNTS)) if action == "delay" else None)
        if undone:
            found = _take_back(connection, identity, plan, reports, made, planned["baseline"])
        else:
            if action == "delay":
                _check_delay(made, said, task, wrong)
                if not task_reports.hold(made, plan(now, task_reports.told(reports), keep)):
                    raise wrong("This task has no planned start, so it cannot be delayed.")
            found = task_reports.follow(plan, [*reports, made], keep)
        _report(connection, identity, made)
        advance(connection, identity, now)
        return identity, _save_plan(connection, row, found)
    return write(engine, actor, payload, "cook_task." + action, change, cook_session_id=identity, task_id=task_id)


def _check_delay(delay, said, task, wrong):
    for name in ("active_minutes", "passive_minutes"):
        if delay["added_" + name] != "0" and task[name] is None:
            raise HTTPException(422, "Add minutes only to a part of a task that has recorded minutes.")
    if delay["delay_minutes"] != "0" and said["started_at"]:
        raise wrong("This task has started, so its start cannot move. Add minutes to it instead.")


def add_timer(connection, identity, frozen, asked, now, *, step=None, action=None):
    """Run a timer from now. The step it names becomes the current one of its part.

    Returns its ID and whether a check changed. The caller raises the version. A part keeps any later step that was checked.
    """
    timer_id, linked, changed = uid(), step or action, False
    execute(connection, """INSERT INTO cook_session_timers (id, cook_session_id, label, scope_id, step_id,
        action_id, duration_seconds, started_at, state, deadline_at)
        VALUES (:id, :session, :label, :scope, :step, :action, :seconds, :now, 'running', :deadline)""",
            id=timer_id, session=identity, label=asked.label, scope=linked and linked.scope_id,
            step=step and step.step_id, action=action and action.action_id, seconds=asked.duration_seconds,
            now=now.isoformat(), deadline=(now + timedelta(seconds=asked.duration_seconds)).isoformat())
    if step:
        steps = cook_steps.step_ids(frozen, step.scope_id)
        changed = _set_steps(connection, identity, step.scope_id, steps[:steps.index(step.step_id)], [step.step_id])
    return timer_id, changed


def start_timer(engine, actor, identity, payload, clock):
    def change(connection):
        frozen = json.loads(open_now(connection, actor, identity)["snapshot"])
        step, action = payload.step, payload.action
        if step and action:
            raise HTTPException(422, "Link a timer to a step or to an action, not to both")
        linked = step or action
        if linked:
            document = cook_steps.documents(frozen).get(linked.scope_id, {})
            if step and step.step_id not in {each["id"] for each in document.get("steps", [])}:
                raise HTTPException(422, "Link a timer only to a step of this cook session")
            if action and action.action_id not in {
                    each["id"] for each in (document.get("engineering") or {}).get("actions", [])}:
                raise HTTPException(422, "Link a timer only to an action of this cook session")
        now = moment(clock)
        timer_id, checked = add_timer(connection, identity, frozen, payload, now, step=step, action=action)
        advance(connection, identity, now, checked=checked)
        return identity, {"timer_id": timer_id}
    return write(engine, actor, payload, "cook_timer.start", change, cook_session_id=identity)


def change_timer(engine, actor, identity, timer_id, payload, action, clock):
    """Pause, resume, cancel or acknowledge one timer. Its state decides, not the version."""
    def change(connection):
        open_now(connection, actor, identity)
        timer = one(connection, "SELECT * FROM cook_session_timers WHERE id=:id AND cook_session_id=:session",
                    id=timer_id, session=identity)
        if not timer:
            raise HTTPException(404, "Timer not found")
        now = moment(clock)
        status = _status(timer, now)
        if status not in ALLOWED[action]:
            raise refuse(409, "wrong_state", f"This timer is {status}, so it cannot do that.",
                         timer_id=timer_id, status=status)
        checked = False
        if action == "acknowledge" and timer["step_id"]:
            step = {"scope_id": timer["scope_id"], "step_id": timer["step_id"]}
            if not _open_timers(connection, identity, step, now).keys() - {timer_id}:
                checked = _set_steps(connection, identity, timer["scope_id"], [timer["step_id"]], [])
        state, deadline, remaining = timer["state"], timer["deadline_at"], timer["remaining_seconds"]
        if action == "pause":
            left = datetime.fromisoformat(deadline) - now
            # Rounded up, so a pause never shortens the time.
            state, deadline, remaining = "paused", None, -(-left // timedelta(seconds=1))
        elif action == "resume":
            state, deadline, remaining = "running", (now + timedelta(seconds=remaining)).isoformat(), None
        else:
            state = {"cancel": "cancelled", "acknowledge": "acknowledged"}[action]
        execute(connection, """UPDATE cook_session_timers SET state=:state, deadline_at=:deadline,
            remaining_seconds=:remaining WHERE id=:id""", id=timer_id, state=state, deadline=deadline, remaining=remaining)
        advance(connection, identity, now, checked=checked)
        return identity, {}
    return write(engine, actor, payload, "cook_timer." + action, change, cook_session_id=identity, timer_id=timer_id)


def active(connection, actor):
    """The cook sessions that nobody finished or abandoned, latest first."""
    return [dict(row) for row in execute(connection, """SELECT s.*, u.username AS started_by
        FROM cook_sessions s JOIN users u ON u.id = s.actor_id
        WHERE s.household_id=:household AND s.state='active' ORDER BY s.started_at DESC, s.id""",
        household=actor["household_id"]).mappings()]


def forgotten(row, now):
    return row["state"] == "active" and now - datetime.fromisoformat(row["touched_at"]) >= FORGOTTEN_AFTER


def _followed(connection, row, frozen, now):
    """Where a cook session is at this time: what both reads say and no write does."""
    identity = row["id"]
    timers = [{**timer, "status": _status(timer, now)} for timer in _timers(connection, identity)]
    planned = _planned(connection, identity)
    checked = {(check["scope_id"], check["line_id"]) for check in _checked(connection, identity) if check["kind"] == "step"}
    return {"timers": timers, "forgotten": forgotten(row, now), **cook_steps.follow(
        frozen, row["state"] == "active", checked, timers, recorded(connection, identity), task_reports.told(_reports(connection, identity)),
        # Nobody follows a schedule while cooking is paused. Resume plans it again.
        planned and not row["paused_at"] and session_schedule.finish_at(planned) or None, now)}


def list_active(connection, actor, clock):
    """What the household is cooking, latest first, and the server's time."""
    now, found = moment(clock), []
    for row in active(connection, actor):
        snapshot = json.loads(row["snapshot"])
        found.append({**{name: row[name] for name in ("id", "version", "started_at", "started_by")},
                      "meal_name": snapshot["meal"] and snapshot["meal"]["name"],
                      "dish_titles": [scope["title"] for scope in snapshot["scopes"] if not scope["batch_id"]],
                      **_followed(connection, row, snapshot, now)})
    return {"cook_sessions": found, "read_at": now.isoformat()}


def read(connection, actor, identity, clock):
    """One cook session with all it holds. Like the list, it tells the server's time and what each timer has come to."""
    row = stored(connection, actor, identity)
    progress, now, snapshot = _progress(connection, row), moment(clock), json.loads(row["snapshot"])
    # The record that closed it. One that only has some of its parts is among `cook_records`.
    record_id = progress["cook_records"][-1]["id"] if row["state"] == "completed" else None
    return {**{name: row[name] for name in ("id", "state", "started_at", "started_by")}, **progress,
            "cook_record_id": record_id, "schedule": _schedule(connection, identity, snapshot),
            **_followed(connection, row, snapshot, now), "read_at": now.isoformat(), "snapshot": snapshot}


def uses(connection, recipe_id):
    """How many cook sessions that pin a recipe are active, and how many a removal would delete."""
    counts = dict(execute(connection, """SELECT state, COUNT(*) FROM cook_sessions WHERE id IN (
        SELECT cook_session_id FROM cook_session_pins WHERE recipe_id=:recipe)
        AND (state='active' OR id NOT IN (SELECT cook_session_id FROM meal_cook_records)) GROUP BY state""",
        recipe=recipe_id).tuples().all())
    return counts.get("active", 0), counts.get("abandoned", 0)


def forget_recipe(connection, recipe_id):
    """Delete the abandoned cook sessions that hold the text of a recipe being removed for good.

    One with a cook record keeps it, and blocked the removal.
    """
    execute(connection, """DELETE FROM cook_sessions WHERE state='abandoned' AND id IN (
        SELECT cook_session_id FROM cook_session_pins WHERE recipe_id=:recipe)""", recipe=recipe_id)


def naming(connection, household, wanted):
    """Every cook session whose snapshot names a wanted food. An active one still deducts from it."""
    rows = execute(connection, """SELECT id, state, version, snapshot FROM cook_sessions WHERE household_id=:household
        ORDER BY state != 'active', started_at DESC, id""", household=household).mappings()
    for row, uses in reading(rows, wanted, "snapshot"):
        snapshot = json.loads(row["snapshot"])
        name = snapshot["meal"]["name"] if snapshot["meal"] else ", ".join(dish["title"] for dish in snapshot["dishes"])
        active = row["state"] == "active"
        yield Use("cook_session", PINNED if active else IMMUTABLE, row["id"], name, version=row["version"], uses=uses,
                  picks=meal_deductions.picks(meal_deductions.as_assigned(connection, household, row["id"], snapshot), {
                      scope for made in cook_records(connection, row["id"]) for scope in made["scope_ids"]}) if active else [])
