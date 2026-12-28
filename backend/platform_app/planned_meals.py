"""Planned meals: a recipe, a saved meal or leftovers that the household puts on a day.

Planning starts no cook and changes no stock or list. A plan names the recipe, not a revision, so it shows
the current one. A cook links the cook that fulfilled it. Whether it is cooked is worked out from that cook
on each read and never stored. A day is a plain date that the client sends, never one from this clock.
"""
from datetime import date, datetime, timezone
import re
from typing import Annotated, Literal, TypedDict

from fastapi import Depends, HTTPException
from pydantic import AfterValidator, Field, model_validator

from platform_app import cook_sessions, meals, operations
from platform_app.contracts import StrictModel, Whole
from platform_app.database import one, read_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.plan_lines import factor
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

DAY_LIMIT = 20
RANGE_LIMIT = 62
FIRST_YEAR, LAST_YEAR = 2000, 2999
# What an observation keeps of a plan: its own fields and no title.
FIELDS = ("planned_on", "slot", "position", "kind", "recipe_id", "meal_id", "scale", "portions", "leftover_of_id",
          "cook_record_id", "cook_session_id")
ORDER = """ORDER BY p.planned_on, CASE p.slot WHEN 'breakfast' THEN 0 WHEN 'lunch' THEN 1 WHEN 'dinner' THEN 2 ELSE 3 END,
    p.position, p.id"""


def _day(value):
    try:
        # `fromisoformat` alone would also take 20261224 and week dates.
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value) and (
                FIRST_YEAR <= date.fromisoformat(value).year <= LAST_YEAR):
            return value
    except ValueError:
        pass
    raise ValueError(f"Use a real day from {FIRST_YEAR} to {LAST_YEAR}, such as 2026-12-24")


Day = Annotated[str, AfterValidator(_day)]
Slot = Literal["breakfast", "lunch", "dinner", "snack"]
Position = Annotated[int, Field(strict=True, ge=0)]
Portions = Annotated[int, Field(strict=True, ge=1, le=1000)]
Scale = Annotated[str, Field(max_length=20)]


class Add(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    planned_on: Day
    slot: Slot
    kind: Literal["cook", "leftovers"]
    recipe_id: meals.Identity | None = None
    meal_id: meals.Identity | None = None
    scale: Scale | None = None
    portions: Portions | None = None
    leftover_of_id: meals.Identity | None = None
    position: Position | None = None


class Change(StrictModel):
    """Only the fields sent change. What is planned, and whether it is cooked or left over, never does."""

    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)
    planned_on: Day | None = None
    slot: Slot | None = None
    position: Position | None = None
    scale: Scale | None = None
    portions: Portions | None = None
    leftover_of_id: meals.Identity | None = None

    @model_validator(mode="after")
    def changes_something(self):
        sent = self.model_dump(exclude={"operation_id", "version"}, exclude_unset=True)
        if not sent:
            raise ValueError("Send at least one field to change")
        if any(value is None for name, value in sent.items() if name != "leftover_of_id"):
            raise ValueError("Only leftover_of_id can be empty")
        return self


class Cook(Whole):
    """The cook that fulfilled a plan. Both null clears it."""

    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)
    cook_record_id: meals.Identity | None
    cook_session_id: meals.Identity | None


class Remove(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)


class PlannedMeal(TypedDict):
    id: str
    version: int
    planned_on: str
    slot: Slot
    kind: Literal["cook", "leftovers"]
    recipe_id: str | None
    meal_id: str | None
    title: str
    archived: bool
    scale: Annotated[str | None, Field(description="Only of a plan to cook. It multiplies the multiplier of a saved meal.")]
    portions: Annotated[int | None, Field(description="Only of leftovers.")]
    leftover_of_id: str | None
    cook_record_id: str | None
    cook_session_id: str | None
    status: Literal["planned", "cooking", "cooked"]


class PlannedMeals(TypedDict):
    planned_meals: list[PlannedMeal]


class RemovedPlan(TypedDict):
    id: str
    deleted: bool


def _standing(plan, cooking):
    """What a cook session came to for this plan. A recipe needs its own dishes recorded, a saved meal all of it."""
    done = cooking["dishes"][plan["recipe_id"]] if plan["recipe_id"] else cooking["state"] == "completed" and not cooking["undone"]
    return "cooked" if done else "cooking" if cooking["state"] == "active" else "planned"


def _shown(connection, actor, where, **values):
    """Plans as every route returns them, in the order of the week."""
    rows = execute(connection, f"""SELECT p.*, COALESCE(m.name, json_extract(v.document, '$.title')) AS title,
            COALESCE(r.archived, EXISTS (SELECT 1 FROM meal_dishes d JOIN recipes x ON x.id = d.recipe_id
                WHERE d.meal_id = p.meal_id AND d.included = 1 AND x.archived = 1)) AS archived
        FROM planned_meals p LEFT JOIN recipes r ON r.id = p.recipe_id LEFT JOIN revisions v ON v.id = r.head_id
        LEFT JOIN meals m ON m.id = p.meal_id WHERE p.household_id = :household AND {where} {ORDER}""",
        household=actor["household_id"], **values).mappings().all()
    cooking = cook_sessions.progress_of(connection, actor, {row["cook_session_id"] for row in rows} - {None})
    return [{**{name: row[name] for name in ("id", "version", "planned_on", "slot", "kind", "recipe_id", "meal_id", "title")},
             "archived": bool(row["archived"]),
             **{name: row[name] for name in ("scale", "portions", "leftover_of_id", "cook_record_id", "cook_session_id")},
             "status": "cooked" if row["cook_record_id"] else "planned" if not row["cook_session_id"] else
                       _standing(row, cooking[row["cook_session_id"]])} for row in rows]


def between(connection, actor, start_on, end_on):
    days = (date.fromisoformat(end_on) - date.fromisoformat(start_on)).days + 1
    if not 1 <= days <= RANGE_LIMIT:
        raise HTTPException(422, f"Ask for 1 to {RANGE_LIMIT} days, with the first day first")
    return _shown(connection, actor, "p.planned_on BETWEEN :start AND :end", start=start_on, end=end_on)


def days_with_plans(connection, household_id):
    """Each day that has a planned meal, the first one first."""
    found = execute(connection, "SELECT DISTINCT planned_on FROM planned_meals WHERE household_id = :household ORDER BY 1",
                    household=household_id).scalars()
    return [date.fromisoformat(day) for day in found]


def read(connection, actor, identity):
    found = _shown(connection, actor, "p.id = :id", id=identity)
    if not found:
        raise HTTPException(404, "Planned meal not found")
    return found[0]


def _stored(connection, actor, identity, missing="Planned meal not found"):
    row = one(connection, "SELECT * FROM planned_meals WHERE id = :id AND household_id = :household",
              id=identity, household=actor["household_id"])
    if not row:
        raise HTTPException(404, missing)
    return dict(row)


def _opened(connection, actor, identity, version):
    row = _stored(connection, actor, identity)
    if row["version"] != version:
        raise stale_edit("planned_meal_changed", "This planned meal changed. Reload it before you change it.",
                         version=row["version"])
    return row


def of_recipe(connection, recipe_id):
    """The plans that a permanent removal takes along, past days and leftovers too."""
    return execute(connection, "SELECT id FROM planned_meals WHERE recipe_id = :id ORDER BY id", id=recipe_id).scalars().all()


def forget_recipe(connection, recipe_id):
    """Delete a recipe's plans. Every saved reply about one names the recipe, so the removal erases those."""
    execute(connection, "DELETE FROM planned_meals WHERE recipe_id = :id", id=recipe_id)


def _check_scale(connection, actor, plan):
    """`scale` multiplies the meal's own multiplier, so together they keep to the limit of a dish."""
    scale = factor(plan["scale"])
    if plan["meal_id"]:
        meal = meals.stored(connection, actor, plan["meal_id"])
        if any(scale * factor(meal["multiplier"]) * factor(dish["factor"]) > 1000 for dish in meal["dishes"]):
            raise HTTPException(422, "This scale takes a dish of the meal above 1000 times its recipe")


def _check_source(connection, actor, plan):
    """Leftovers come from a plan to cook the same thing, so no two plans can come from each other."""
    if plan["leftover_of_id"] is None:
        return
    source = _stored(connection, actor, plan["leftover_of_id"], "The planned meal that these leftovers come from was not found")
    if source["kind"] != "cook" or any(source[name] != plan[name] for name in ("recipe_id", "meal_id")):
        raise HTTPException(422, "Leftovers come from a planned meal that cooks the same recipe or meal")


def _check_kind(plan, sent):
    """A plan to cook has a scale. Leftovers have portions and can name the plan they come from."""
    other = ("portions", "leftover_of_id") if plan["kind"] == "cook" else ("scale",)
    if any(sent.get(name) is not None for name in other):
        raise HTTPException(422, "Send scale for a planned meal to cook, and portions for leftovers")


def _full(connection, plan):
    others = one(connection, """SELECT COUNT(*) AS count FROM planned_meals
        WHERE household_id = :household AND planned_on = :day AND id != :id""",
        household=plan["household_id"], day=plan["planned_on"], id=plan["id"])["count"]
    return others >= DAY_LIMIT


def _check_room(connection, plan):
    if _full(connection, plan):
        raise HTTPException(409, f"A day holds at most {DAY_LIMIT} planned meals. Remove one or pick another day.")


def _in_slot(connection, plan):
    return execute(connection, f"""SELECT p.id FROM planned_meals p WHERE p.household_id = :household
        AND p.planned_on = :day AND p.slot = :slot {ORDER}""",
        household=plan["household_id"], day=plan["planned_on"], slot=plan["slot"]).scalars().all()


def _placed(order, identity, position):
    """The order of a slot with this plan at `position`, or last."""
    others = [each for each in order if each != identity]
    index = len(others) if position is None else position
    return [*others[:index], identity, *others[index:]]


def _number(connection, order):
    """Number a slot. The other plans in it only make room, so they keep their versions."""
    for position, identity in enumerate(order):
        execute(connection, "UPDATE planned_meals SET position = :position WHERE id = :id AND position != :position",
                position=position, id=identity)


def _observe(connection, actor, operation_id, action, row, result, *, key=None):
    """One event. A write that can make several plans gives each its own `key`."""
    record(connection, operation_id, key or action, Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc), action=action,
        source=row["id"], revision=None, result=result, choice="deliberate",
        context={name: str(row[name]) for name in FIELDS if row[name] is not None}))


def _run(engine, actor, payload, action, change, **target):
    """Save a write and its reply, which removing the plan, its recipe or its meal erases."""
    return operations.run(engine, actor, payload.operation_id, action, operations.sent(payload, **target), change,
                          about=lambda reply: [reply["id"], reply["recipe_id"] or reply["meal_id"]])


def add(engine, actor, payload):
    def change(connection):
        sent = payload.model_dump(exclude={"operation_id", "position"})
        plan = {**sent, "id": uid(), "household_id": actor["household_id"]}
        if (plan["recipe_id"] is None) == (plan["meal_id"] is None):
            raise HTTPException(422, "Plan one recipe or one saved meal")
        archived = plan["recipe_id"] and read_recipe(connection, actor, plan["recipe_id"]).get("archived")
        if plan["meal_id"]:
            meals.stored(connection, actor, plan["meal_id"])
        _check_kind(plan, sent)
        if plan["kind"] == "leftovers":
            if plan["portions"] is None:
                raise HTTPException(422, "Send the portions of leftovers")
        elif "scale" not in payload.model_fields_set:
            plan["scale"] = "1"
        elif plan["scale"] is None:
            raise HTTPException(422, "Send a scale, or leave it out for the recipe as written")
        if plan["scale"] is not None:
            _check_scale(connection, actor, plan)
        _check_source(connection, actor, plan)
        if archived:
            raise refuse(409, "recipe_archived", "Unarchive the recipe before planning it")
        _check_room(connection, plan)
        _insert(connection, actor, plan, payload.position)
        _observe(connection, actor, payload.operation_id, "planned_meal.saved",
                 _stored(connection, actor, plan["id"]), "created")
        return read(connection, actor, plan["id"])
    return _run(engine, actor, payload, "planned_meal.add", change)


def _insert(connection, actor, plan, position):
    order = _placed(_in_slot(connection, plan), plan["id"], position)
    execute(connection, """INSERT INTO planned_meals (id, household_id, version, created_by, created_at, planned_on,
            slot, position, kind, recipe_id, meal_id, scale, portions, leftover_of_id)
        VALUES (:id, :household_id, 1, :actor, :now, :planned_on, :slot, :position, :kind, :recipe_id, :meal_id,
            :scale, :portions, :leftover_of_id)""", **plan, actor=actor["id"],
        now=datetime.now(timezone.utc).isoformat(), position=order.index(plan["id"]))
    _number(connection, order)


def add_leftovers(connection, actor, operation_id, *, cook_session_id, recipe_id, meal_id, **asked):
    """Plan leftovers of what a cook made, inside the write that records it, from the plan that this cook fulfils.

    Returns the ID of the plan and of that one, or what keeps it from being planned.
    """
    household = actor["household_id"]
    source = one(connection, """SELECT id FROM planned_meals WHERE household_id = :household AND cook_session_id = :session
        AND recipe_id IS :recipe AND meal_id IS :meal""", household=household, session=cook_session_id, recipe=recipe_id, meal=meal_id)
    plan = {**asked, "id": uid(), "household_id": household, "kind": "leftovers", "recipe_id": recipe_id, "meal_id": meal_id,
            "scale": None, "leftover_of_id": source and source["id"]}
    problem = _unplannable(connection, actor, plan)
    if problem:
        return {"planned_meal_id": None, "leftover_of_id": None, "problem": problem[0], "reason": problem[1]}
    _insert(connection, actor, plan, None)
    _observe(connection, actor, operation_id, "planned_meal.saved", _stored(connection, actor, plan["id"]), "created",
             key="planned_meal.saved:" + plan["id"])
    return {"planned_meal_id": plan["id"], "leftover_of_id": plan["leftover_of_id"], "problem": None, "reason": None}


def _unplannable(connection, actor, plan):
    """A fixed code and the words for what keeps leftovers from being planned, or None."""
    if plan["meal_id"] and not one(connection, "SELECT id FROM meals WHERE id = :id AND household_id = :household",
                                   id=plan["meal_id"], household=plan["household_id"]):
        return "meal_deleted", "This saved meal was deleted, so its leftovers were not planned"
    if plan["recipe_id"] and read_recipe(connection, actor, plan["recipe_id"]).get("archived"):
        return "recipe_archived", "This recipe is archived, so its leftovers were not planned"
    if _full(connection, plan):
        return "day_full", f"That day already holds {DAY_LIMIT} planned meals, so the leftovers were not planned"
    return None


def edit(engine, actor, identity, payload):
    def change(connection):
        before = _opened(connection, actor, identity, payload.version)
        sent = payload.model_dump(exclude={"operation_id", "version", "position"}, exclude_unset=True)
        plan = {**before, **sent}
        _check_kind(plan, sent)
        # What was saved earlier stays allowed, so a plan can move even if its meal has grown since.
        if plan["scale"] != before["scale"]:
            _check_scale(connection, actor, plan)
        if plan["leftover_of_id"] != before["leftover_of_id"]:
            _check_source(connection, actor, plan)
        if plan["planned_on"] != before["planned_on"]:
            _check_room(connection, plan)
        moved = any(plan[name] != before[name] for name in ("planned_on", "slot"))
        old = _in_slot(connection, plan)
        order = _placed(old, identity, payload.position) if moved or payload.position is not None else old
        if plan != before or order != old:
            execute(connection, """UPDATE planned_meals SET version = version + 1, planned_on = :planned_on, slot = :slot,
                scale = :scale, portions = :portions, leftover_of_id = :leftover_of_id WHERE id = :id""",
                **{name: plan[name] for name in ("id", "planned_on", "slot", "scale", "portions", "leftover_of_id")})
            _number(connection, order)
            _observe(connection, actor, payload.operation_id, "planned_meal.saved",
                     _stored(connection, actor, identity), "edited")
        return read(connection, actor, identity)
    return _run(engine, actor, payload, "planned_meal.edit", change, planned_meal_id=identity)


def _check_cook(connection, actor, plan, cook_record_id, cook_session_id):
    """Refuse a cook of something else, one that ended without this food and one that fulfilled another such plan."""
    if cook_record_id and cook_session_id:
        raise HTTPException(422, "Link one cook")
    if plan["kind"] != "cook":
        raise HTTPException(422, "Leftovers are not cooked. Link the planned meal they come from")
    if cook_record_id:
        made = one(connection, "SELECT recipe_id FROM cook_records WHERE id = :id AND household_id = :household",
                   id=cook_record_id, household=actor["household_id"])
        if not made:
            raise HTTPException(404, "Cook record not found")
        fits = made["recipe_id"] == plan["recipe_id"]
    else:
        cooking = cook_sessions.dishes_recorded(connection, actor, cook_session_id)
        fits = plan["recipe_id"] in cooking["dishes"] if plan["recipe_id"] else cooking["meal_id"] == plan["meal_id"]
        if fits and _standing(plan, cooking) == "planned":
            raise refuse(409, "already_closed", "This cook was taken back" if cooking["undone"] else
                         "This cook session was abandoned before this was recorded", state=cooking["state"])
    if not fits:
        raise HTTPException(422, "This cook made something else than this planned meal")
    other = taken(connection, plan, cook_session_id, cook_record_id)
    if other:
        raise refuse(409, "already_exists", "This cook already fulfils another planned meal of the same recipe or meal",
                     planned_meal_id=other)


def taken(connection, plan, cook_session_id, cook_record_id=None):
    """The other plan of the same recipe or meal that a cook already fulfils, or None."""
    other = one(connection, """SELECT id FROM planned_meals WHERE id != :id AND (cook_record_id = :record
        OR (cook_session_id = :session AND COALESCE(recipe_id, meal_id) = :subject))""",
        id=plan["id"], record=cook_record_id, session=cook_session_id, subject=plan["recipe_id"] or plan["meal_id"])
    return other and other["id"]


def to_cook(connection, actor, identity, recipe_id, meal_id):
    """The plan that a cook of this recipe or meal is for, and the cook session it already has, if that is still on."""
    plan = _stored(connection, actor, identity)
    if plan["kind"] != "cook" or (plan["recipe_id"], plan["meal_id"]) != (recipe_id, meal_id):
        raise HTTPException(422, "Name a planned meal that cooks this recipe or meal")
    status = read(connection, actor, identity)["status"]
    if status == "cooked":
        raise refuse(409, "wrong_state", "This planned meal is already cooked.", planned_meal_id=identity, status=status)
    return plan, plan["cook_session_id"] if status == "cooking" else None


def cooked_by(connection, actor, operation_id, plan, cook_session_id):
    """Link the cook session that `Start` found or made for a plan from `to_cook`, inside that write."""
    _set_cook(connection, actor, operation_id, plan, {"cook_record_id": None, "cook_session_id": cook_session_id})


def moved_cook(connection, actor, operation_id, cook_session_id, copy_id):
    """Link every plan that a cook session fulfils to the copy of it."""
    for plan in execute(connection, """SELECT * FROM planned_meals WHERE household_id = :household AND cook_session_id = :session
            ORDER BY id""", household=actor["household_id"], session=cook_session_id).mappings().all():
        _set_cook(connection, actor, operation_id, plan, {"cook_record_id": None, "cook_session_id": copy_id},
                  key="planned_meal.cook:" + plan["id"])


def as_added(connection, actor, identities):
    """These plans as stored, each with its title and whether nobody changed it since, in the order given. A gone one is left out.

    Making room for another plan, or losing the plan that leftovers come from, raises no version.
    """
    found = {row["id"]: row for row in _shown(connection, actor, "p.id IN (SELECT value FROM json_each(:ids))", ids=encode(identities))}
    return [{**_stored(connection, actor, identity), "title": found[identity]["title"], "untouched": found[identity]["version"] == 1}
            for identity in identities if identity in found]


def _set_cook(connection, actor, operation_id, plan, linked, *, key=None):
    if {name: plan[name] for name in linked} != linked:
        execute(connection, """UPDATE planned_meals SET version = version + 1, cook_record_id = :cook_record_id,
            cook_session_id = :cook_session_id WHERE id = :id""", id=plan["id"], **linked)
        _observe(connection, actor, operation_id, "planned_meal.cook",
                 _stored(connection, actor, plan["id"]), "linked" if any(linked.values()) else "cleared",
                 key=key)


def link(engine, actor, identity, payload):
    """Set or clear the cook that fulfilled a plan. Neither changes the cook."""
    def change(connection):
        plan = _opened(connection, actor, identity, payload.version)
        linked = {"cook_record_id": payload.cook_record_id, "cook_session_id": payload.cook_session_id}
        if any(linked.values()):
            _check_cook(connection, actor, plan, **linked)
        _set_cook(connection, actor, payload.operation_id, plan, linked)
        return read(connection, actor, identity)
    return _run(engine, actor, payload, "planned_meal.cook", change, planned_meal_id=identity)


def take_off(connection, actor, operation_id, plan, *, key=None):
    """Remove one stored plan, with every saved reply about it."""
    execute(connection, "DELETE FROM planned_meals WHERE id = :id", id=plan["id"])
    operations.forget(connection, plan["id"], "This planned meal was removed")
    _observe(connection, actor, operation_id, "planned_meal.deleted", plan, "deleted", key=key)


def remove(engine, actor, identity, payload):
    """Take a plan off its day. Leftovers planned from it stay, without the link."""
    def change(connection):
        take_off(connection, actor, payload.operation_id, _opened(connection, actor, identity, payload.version))
        return {"id": identity, "deleted": True}
    return operations.run(engine, actor, payload.operation_id, "planned_meal.delete",
                          operations.sent(payload, planned_meal_id=identity), change, about=[])


def install(app, authenticate, engine):
    @app.get("/api/planned-meals", responses={200: {"model": PlannedMeals}})
    def list_planned_meals(start_on: Day, end_on: Day, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"planned_meals": between(connection, actor, start_on, end_on)}

    @app.post("/api/planned-meals", status_code=201, responses={201: {"model": PlannedMeal}})
    def add_planned_meal(payload: Add, actor=Depends(authenticate)):
        return add(engine, actor, payload)

    @app.get("/api/planned-meals/{planned_meal_id}", responses={200: {"model": PlannedMeal}})
    def get_planned_meal(planned_meal_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read(connection, actor, planned_meal_id)

    @app.patch("/api/planned-meals/{planned_meal_id}", responses={200: {"model": PlannedMeal}})
    def change_planned_meal(planned_meal_id: str, payload: Change, actor=Depends(authenticate)):
        return edit(engine, actor, planned_meal_id, payload)

    @app.put("/api/planned-meals/{planned_meal_id}/cook", responses={200: {"model": PlannedMeal}})
    def link_cook(planned_meal_id: str, payload: Cook, actor=Depends(authenticate)):
        return link(engine, actor, planned_meal_id, payload)

    @app.delete("/api/planned-meals/{planned_meal_id}", responses={200: {"model": RemovedPlan}})
    def remove_planned_meal(planned_meal_id: str, payload: Remove, actor=Depends(authenticate)):
        return remove(engine, actor, planned_meal_id, payload)
