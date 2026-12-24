"""Cook sessions: one occasion of cooking a reviewed dinner, frozen when it starts.

The snapshot is copied from the preview worked out inside the Start transaction and never changes.
A scope is one dish or one of its batches. Checks name the scope they belong to, so the same line
in two dishes is checked apart. Nothing here changes stock, a cooking plan or a cook record. `meal_completion`
reviews and records it, in one go or part by part, and closes it with `close` once no part is left.

Every write raises the one `version`, apart from opening a cook review, which changes no progress. `checks_version` is the version that last changed a check, so a
client can tell a changed check from a changed timer. `schedule_version` does the same for the schedule,
which only the writes that save it and `read` return. The server's clock decides when a timer is overdue.
That is worked out on each read and never stored, and pausing guidance leaves every timer alone.

A schedule follows what the cook reports about its tasks and nothing else. No check or timer starts or finishes one.
Each task action, and resuming, works the schedule out again from the server's time. `guidance` only says whether
the cook wants to be led through it.
"""
from datetime import datetime, timedelta, timezone
from fractions import Fraction
import json
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import Field, StringConstraints, field_validator, model_validator

from platform_app import equipment, meal_deductions, meal_plan, meals, operations, session_schedule, task_reports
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
CLOSED = {"abandoned": "This cook session was abandoned.", "completed": "This cook session was already recorded."}
# What the cook asked of a schedule. A plan that only follows progress keeps it.
REQUEST = ("mode", "ready_by_at", "time_zone", "plating_minutes", "equipment_answers")
# The columns of a schedule that hold JSON.
ENCODED = ("equipment_answers", "solution", "baseline")
# What each timer action needs the timer to be.
ALLOWED = {"pause": {"running"}, "resume": {"paused"}, "cancel": {"running", "paused"}, "acknowledge": {"overdue"}}


class Start(meal_plan.Preview):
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


class StartTimer(Change):
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    duration_seconds: int = Field(strict=True, ge=1, le=WEEK)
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


def _parts(snapshot):
    """The frozen recipe text of each scope."""
    return {identity: part["document"] for dish in snapshot["dishes"]
            for identity, part in ((dish["dish_id"], dish), *((batch["batch_id"], batch) for batch in dish["batches"]))}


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


def dishes_recorded(connection, actor, identity):
    """What a planned meal asks of a cook session: its state, its saved meal and, for the recipe of each dish,
    whether every dish of it is recorded. A batch of a linked recipe is no dish."""
    row = one(connection, """SELECT state, json_extract(snapshot, '$.meal.id') AS meal_id,
            json_extract(snapshot, '$.scopes') AS scopes
        FROM cook_sessions WHERE id=:id AND household_id=:household""", id=identity, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Cook session not found")
    recorded = {scope_id for made in cook_records(connection, identity) for scope_id in made["scope_ids"]}
    dishes = {}
    for scope in json.loads(row["scopes"]):
        if not scope["batch_id"]:
            dishes[scope["recipe_id"]] = dishes.get(scope["recipe_id"], True) and scope["scope_id"] in recorded
    return {"state": row["state"], "meal_id": row["meal_id"], "dishes": dishes}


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


def advance(connection, identity, now):
    """Raise the version, and keep when the cook was last touched."""
    execute(connection, "UPDATE cook_sessions SET version = version + 1, touched_at = :now WHERE id=:id",
            id=identity, now=now.isoformat())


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


def start(engine, actor, payload, clock):
    def change(connection):
        plan = _reviewed_plan(connection, actor, payload)
        meal = meals.stored(connection, actor, payload.meal_id) if payload.meal_id else None
        snapshot = {"schema_version": 1, "preview_digest": payload.preview_digest, "multiplier": payload.multiplier,
                    "meal": {name: meal[name] for name in ("id", "version", "name")} if meal else None,
                    "scopes": _scopes(plan),
                    **{name: plan[name] for name in ("dishes", "rows", "warnings", "expansion")}}
        identity = uid()
        execute(connection, """INSERT INTO cook_sessions (id, household_id, actor_id, started_at, touched_at, state,
            version, checks_version, guidance, snapshot)
            VALUES (:id, :household, :actor, :now, :now, 'active', 1, 1, 'self_paced', :snapshot)""",
                id=identity, household=actor["household_id"], actor=actor["id"],
                now=moment(clock).isoformat(), snapshot=encode(snapshot))
        for recipe_id, revision_id in _pins(plan):
            execute(connection, "INSERT INTO cook_session_pins VALUES (:id, :recipe, :revision)",
                    id=identity, recipe=recipe_id, revision=revision_id)
        return identity, {}
    return write(engine, actor, payload, "cook_session.start", change)


def check(engine, actor, identity, payload, clock):
    """Save checks, the guidance mode or both. Neither changes the schedule."""
    def change(connection):
        row = opened(connection, actor, identity, payload.version)
        parts = _parts(json.loads(row["snapshot"]))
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
        execute(connection, """UPDATE cook_sessions SET guidance = COALESCE(:guidance, guidance), version = version + 1,
            checks_version = CASE WHEN :checked THEN version + 1 ELSE checks_version END, touched_at = :now WHERE id=:id""",
                id=identity, guidance=payload.guidance, checked=bool(checks), now=moment(clock).isoformat())
        return identity, {}
    return write(engine, actor, payload, "cook_session.check", change, cook_session_id=identity)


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


def start_timer(engine, actor, identity, payload, clock):
    def change(connection):
        row = opened(connection, actor, identity, payload.version)
        step, action = payload.step, payload.action
        if step and action:
            raise HTTPException(422, "Link a timer to a step or to an action, not to both")
        linked = step or action
        if linked:
            document = _parts(json.loads(row["snapshot"])).get(linked.scope_id, {})
            if step and step.step_id not in {each["id"] for each in document.get("steps", [])}:
                raise HTTPException(422, "Link a timer only to a step of this cook session")
            if action and action.action_id not in {
                    each["id"] for each in (document.get("engineering") or {}).get("actions", [])}:
                raise HTTPException(422, "Link a timer only to an action of this cook session")
        timer_id, now = uid(), moment(clock)
        execute(connection, """INSERT INTO cook_session_timers (id, cook_session_id, label, scope_id, step_id,
            action_id, duration_seconds, started_at, state, deadline_at)
            VALUES (:id, :session, :label, :scope, :step, :action, :seconds, :now, 'running', :deadline)""",
                id=timer_id, session=identity, label=payload.label, scope=linked and linked.scope_id,
                step=step and step.step_id, action=action and action.action_id, seconds=payload.duration_seconds, now=now.isoformat(),
                deadline=(now + timedelta(seconds=payload.duration_seconds)).isoformat())
        advance(connection, identity, now)
        return identity, {"timer_id": timer_id}
    return write(engine, actor, payload, "cook_timer.start", change, cook_session_id=identity)


def change_timer(engine, actor, identity, timer_id, payload, action, clock):
    """Pause, resume, cancel or acknowledge one timer."""
    def change(connection):
        opened(connection, actor, identity, payload.version)
        timer = one(connection, "SELECT * FROM cook_session_timers WHERE id=:id AND cook_session_id=:session",
                    id=timer_id, session=identity)
        if not timer:
            raise HTTPException(404, "Timer not found")
        now = moment(clock)
        status = _status(timer, now)
        if status not in ALLOWED[action]:
            raise refuse(409, "wrong_state", f"This timer is {status}, so it cannot do that.",
                         timer_id=timer_id, status=status)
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
        advance(connection, identity, now)
        return identity, {}
    return write(engine, actor, payload, "cook_timer." + action, change, cook_session_id=identity, timer_id=timer_id)


def list_active(connection, actor):
    """What a cook can resume, latest first."""
    rows = execute(connection, """SELECT s.id, s.version, s.started_at, u.username AS started_by,
            json_extract(s.snapshot, '$.meal.name') AS meal_name, json_extract(s.snapshot, '$.scopes') AS scopes
        FROM cook_sessions s JOIN users u ON u.id = s.actor_id
        WHERE s.household_id=:household AND s.state='active' ORDER BY s.started_at DESC, s.id""",
        household=actor["household_id"]).mappings()
    return [{**{name: row[name] for name in ("id", "version", "started_at", "started_by", "meal_name")},
             "dish_titles": [scope["title"] for scope in json.loads(row["scopes"]) if not scope["batch_id"]]}
            for row in rows]


def read(connection, actor, identity, clock):
    """The only reply that tells the server's time, and so what each timer has come to."""
    row = stored(connection, actor, identity)
    progress, now, snapshot = _progress(connection, row), moment(clock), json.loads(row["snapshot"])
    # The record that closed it. One that only has some of its parts is among `cook_records`.
    record_id = progress["cook_records"][-1]["id"] if row["state"] == "completed" else None
    return {**{name: row[name] for name in ("id", "state", "started_at", "started_by")}, **progress,
            "cook_record_id": record_id, "schedule": _schedule(connection, identity, snapshot),
            "timers": [{**timer, "status": _status(timer, now)} for timer in progress["timers"]],
            "read_at": now.isoformat(), "snapshot": snapshot}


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
