"""Start cooking: a reviewed plan, or a recipe or saved meal as it is, with a first timer and the planned meal it cooks.

A recipe or saved meal starts whatever its stock and foods are, and needs no preview. Someone may be cooking it already.
Then Start goes on with that cook and its snapshot, so two people who press Cook get one. That is looked up inside the
write, so it holds when they press at the same time. Nothing here changes stock.
"""

from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError
from pydantic import Field, ValidationError, model_validator

from platform_app import component_batches, cook_plan, cook_sessions, cook_steps, meal_plan, meals, planned_meals, saved_choices
from platform_app.contracts import StrictModel
from platform_app.cook_sessions import Label, ScopedStep, Seconds
from platform_app.database import one
from platform_app.persistence import uid
from platform_app.plan_lines import factor, resolve_plan
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse
from platform_app.stale import recipe_changed, stale_edit


class RecipeStep(StrictModel):
    step_id: meals.Identity


class RecipeTimer(StrictModel):
    label: Label
    duration_seconds: Seconds
    step: RecipeStep


class MealTimer(StrictModel):
    label: Label
    duration_seconds: Seconds
    # The dish as the saved meal names it, or a part of the cook that goes on.
    step: ScopedStep


class PlanShown(StrictModel):
    """The cooking plan that the page shows, 0 for none, and the revision it shows. Null means that it could not read the plan."""

    version: int | None = Field(strict=True, ge=0)
    base_revision: meals.Identity | None = None

    @model_validator(mode="after")
    def coherent(self):
        if (self.version is None) != (self.base_revision is None):
            raise ValueError("Send base_revision with a version, and only then")
        return self


class RecipeStart(StrictModel):
    """Cook one recipe at a scale, which is "1" or that of the planned meal. Without a `plan` it is cooked as written."""

    operation_id: str = Field(min_length=1, max_length=128)
    recipe_id: meals.Identity
    scale: str = Field(default="1", max_length=20)
    planned_meal_id: meals.Identity | None = None
    timer: RecipeTimer | None = None
    plan: PlanShown | None = None


class MealStart(StrictModel):
    """Cook a saved meal. `multiplier` replaces its own."""

    operation_id: str = Field(min_length=1, max_length=128)
    meal_id: meals.Identity
    multiplier: str = Field(default="1", max_length=20)
    planned_meal_id: meals.Identity | None = None
    timer: MealTimer | None = None


class FirstStep(StrictModel):
    scope_id: meals.Identity | None = None
    step_id: meals.Identity


class FirstTimer(StrictModel):
    label: Label
    duration_seconds: Seconds
    step: FirstStep


class Start(StrictModel):
    """Every field of the three ways to start. `_kind` checks that they belong together, after the key was looked up."""

    operation_id: str = Field(min_length=1, max_length=128)
    preview_digest: str | None = None
    recipe_id: str | None = None
    meal_id: str | None = None
    version: int | None = Field(default=None, strict=True)
    scale: str | None = None
    multiplier: str | None = None
    dishes: list[meals.Dish] | None = None
    planned_meal_id: str | None = None
    timer: FirstTimer | None = None
    plan: PlanShown | None = None


def _kind(payload):
    """The body as the one kind of start that it is."""
    sent = payload.model_fields_set
    if "preview_digest" in sent or not sent & {"recipe_id", "meal_id"}:
        kind = cook_sessions.ReviewedStart
    else:
        kind = RecipeStart if "recipe_id" in sent else MealStart
    try:
        return kind.model_validate(payload.model_dump(exclude_unset=True))
    except ValidationError as exc:
        raise RequestValidationError([{**error, "loc": ("body", *error["loc"])} for error in exc.errors()]) from exc


def start(engine, actor, payload, clock):
    def change(connection):
        asked, now = _kind(payload), cook_sessions.moment(clock)
        if isinstance(asked, cook_sessions.ReviewedStart):
            return cook_sessions.start_reviewed(connection, actor, asked, now), {}
        return _start_as_it_is(connection, actor, asked, now)
    return cook_sessions.write(engine, actor, payload, "cook_session.start", change)


def _start_as_it_is(connection, actor, asked, now):
    subject = _Recipe(connection, actor, asked) if isinstance(asked, RecipeStart) else _Meal(connection, actor, asked)
    plan = identity = None
    if asked.planned_meal_id:
        plan, identity = planned_meals.to_cook(connection, actor, asked.planned_meal_id, subject.recipe_id, subject.meal_id)
    identity = identity or _going_on(connection, actor, subject, plan, now)
    reused = identity is not None
    if not identity:
        dishes = subject.dishes(plan)
        found, digest = meal_plan.as_it_is(connection, actor, dishes)
        identity = cook_sessions.begin(connection, actor, found, digest, dishes.multiplier, subject.saved, now)
    if plan:
        planned_meals.cooked_by(connection, actor, asked.operation_id, plan, identity)
    timer_id, checked = None, False
    if asked.timer:
        snapshot = cook_sessions.snapshot(connection, actor, identity)
        step = subject.step(connection, snapshot, cook_sessions.recorded(connection, identity), asked.timer.step)
        timer_id, checked = cook_sessions.add_timer(connection, identity, snapshot, asked.timer, now, step=step)
    if reused:
        cook_sessions.advance(connection, identity, now, checked=checked)
    return identity, {"reused": reused, "timer_id": timer_id}


def _going_on(connection, actor, subject, plan, now):
    """The newest cook of this that is still on, or None. One that already fulfils another planned meal of it is not."""
    for row in cook_sessions.active(connection, actor):
        if not cook_sessions.forgotten(row, now) and subject.made_by(cook_sessions.dishes_recorded(connection, actor, row["id"])):
            return None if plan and planned_meals.taken(connection, plan, row["id"]) else row["id"]
    return None


def _once_had(connection, recipe_id, step_id):
    """Whether any revision of a recipe has this step."""
    return one(connection, """SELECT 1 FROM revisions v, json_each(v.document, '$.steps') s
        WHERE v.recipe_id = :recipe AND json_extract(s.value, '$.id') = :step LIMIT 1""",
               recipe=recipe_id, step=step_id) is not None


def _unlinked(connection, recipe_id, step_id):
    """No step, for a step that this cook lacks because it has another revision. The time still counts right."""
    if not recipe_id or not _once_had(connection, recipe_id, step_id):
        raise HTTPException(422, "Link a timer only to a step of what you cook")


class _Recipe:
    """One recipe, asked for by itself."""

    meal_id = saved = None

    def __init__(self, connection, actor, asked):
        self.connection, self.actor, self.asked, self.recipe_id = connection, actor, asked, asked.recipe_id
        self.recipe = read_recipe(connection, actor, asked.recipe_id)
        factor(asked.scale)

    def made_by(self, cooking):
        """A recorded dish cannot be recorded again, so another pot of it is another cook."""
        return cooking["dishes"].get(self.recipe_id) is False

    def dishes(self, plan):
        if self.recipe.get("archived"):
            raise refuse(409, "recipe_archived", "Unarchive the recipe before cooking it")
        scale = plan["scale"] if plan and "scale" not in self.asked.model_fields_set else self.asked.scale
        return meal_plan.Preview(dishes=[self._chosen(uid(), scale) or meals.Dish(
            id=uid(), recipe_id=self.recipe_id, revision_id=self.recipe["revision_id"], factor=scale)])

    def _chosen(self, identity, scale):
        """The dish as this cook planned it, or None. It has to be the plan and the recipe that the page shows.

        A plan for an earlier revision never counts, and what stock lacks never matters.
        """
        shown = self.asked.plan
        if not shown:
            return None
        plan = cook_plan.open_plan(self.connection, self.actor, self.recipe_id, version=shown.version)
        now = self.recipe["revision_id"]
        # The page shows an earlier recipe, and choices for that one or for the one as it is now.
        if plan.version and shown.base_revision not in (None, now) and plan.revision_id in (shown.base_revision, now):
            raise recipe_changed(self.recipe, "This recipe changed since the page showed it with your saved choices.")
        if not plan.version or plan.revision_id != now:
            return None
        return saved_choices.dish(component_batches.Household(self.connection, self.actor), identity, self.recipe_id, plan.revision_id,
                                  plan.document, scale, plan.saved)

    def step(self, connection, snapshot, recorded, asked):
        for scope in snapshot["scopes"]:
            if (scope["recipe_id"] == self.recipe_id and not scope["batch_id"] and scope["scope_id"] not in recorded
                    and asked.step_id in cook_steps.step_ids(snapshot, scope["scope_id"])):
                return ScopedStep(scope_id=scope["scope_id"], step_id=asked.step_id)
        return _unlinked(connection, self.recipe_id, asked.step_id)


class _Meal:
    """A saved meal."""

    recipe_id = None

    def __init__(self, connection, actor, asked):
        self.connection, self.actor, self.asked, self.meal_id = connection, actor, asked, asked.meal_id
        self.saved = meals.stored(connection, actor, asked.meal_id)
        if "multiplier" in asked.model_fields_set:
            meals.check_shape(self._plan(asked.multiplier))

    def _plan(self, multiplier):
        found = meal_plan.Preview.model_validate({**{name: self.saved[name] for name in ("version", "dishes")},
                                                  "meal_id": self.meal_id})
        # The product of two multipliers can be longer than what a client may send.
        return found.model_copy(update={"multiplier": multiplier})

    def made_by(self, cooking):
        return cooking["meal_id"] == self.meal_id

    def dishes(self, plan):
        multiplier = self.saved["multiplier"]
        if "multiplier" in self.asked.model_fields_set:
            multiplier = self.asked.multiplier
        elif plan:
            multiplier = str(factor(plan["scale"]) * factor(multiplier))
        found = self._plan(multiplier)
        meals.check_shape(found)
        household = component_batches.Household(self.connection, self.actor)
        return found.model_copy(update={"dishes": [
            as_it_is(household, dish) if dish.included else dish for dish in found.dishes]})

    def step(self, connection, snapshot, recorded, asked):
        # What is recorded is over. The time then counts for something else, such as a second pot.
        if asked.scope_id not in recorded and asked.step_id in cook_steps.step_ids(snapshot, asked.scope_id):
            return asked
        # The meal can have a dish that this cook started without.
        return _unlinked(connection, next((part["recipe_id"] for part in (*snapshot["scopes"], *(
            {**dish, "scope_id": dish["id"]} for dish in self.saved["dishes"])) if part["scope_id"] == asked.scope_id), None),
            asked.step_id)


def as_it_is(household, dish):
    """A dish of a saved meal at the current revision of its recipe, or a refusal when its choices no longer fit."""
    recipe, document = household.recipe(dish.recipe_id), household.document(dish.recipe_id, dish.revision_id)
    if not recipe or not document:
        raise HTTPException(404, "Recipe or revision not found")
    if recipe["archived"]:
        raise refuse(409, "recipe_archived", "Unarchive the recipe before cooking this meal", dish_id=dish.id)

    def misfits(document, choices):
        return component_batches.misfits(household, document, [choice.data() for choice in choices])
    # What a linked recipe did to a choice for it never stops a cook. The plan's warnings name that recipe.
    lost = misfits(document, dish.component_choices)
    choices = [choice for choice in dish.component_choices if choice.path not in lost]
    if recipe["head_id"] != dish.revision_id:
        document = household.document(dish.recipe_id, recipe["head_id"])
        if misfits(document, choices) or not _resolves(document, dish.selections):
            raise stale_edit("recipe_changed", "A recipe in this meal changed, and your choices for it no longer fit. "
                             "Review the meal before cooking.", dish_id=dish.id, current_revision=recipe["head_id"])
    return dish.model_copy(update={"revision_id": recipe["head_id"], "component_choices": choices})


def _resolves(document, selections):
    # The graph only moves amounts. Selections are valid or not without it.
    try:
        resolve_plan({**document, "engineering": None}, "1", selections)
    except HTTPException:
        return False
    return True
