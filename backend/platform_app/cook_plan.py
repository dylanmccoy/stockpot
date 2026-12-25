"""Personal, revision-pinned cooking choices. Planning never changes stock or recipes."""
from dataclasses import dataclass
from datetime import datetime, timezone
from fractions import Fraction
import json
import re
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy.engine import Connection

from platform_app import component_batches, food_redirects, operations, preferences, prepared_stock, stock_check
from platform_app.database import one
from platform_app.engineering import normalize_quantity
from platform_app.food_uses import EDITABLE, Use, reading, repicked, selected
from platform_app.ingredient_models import requirements
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, new_version
from platform_app.plan_lines import Selection, factor, resolve_plan
from platform_app.preference_subjects import subject_key
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse
from platform_app.stale import recipe_changed, stale_edit


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


Identity = Annotated[str, Field(min_length=1, max_length=128)]


class ComponentChoice(Strict):
    """One linked use's reviewed pin and batch choices, named by its path of use IDs."""

    path: list[Identity] = Field(min_length=1, max_length=component_batches.MAX_DEPTH)
    revision_id: Identity
    output_id: Identity
    separate: bool = False
    selections: dict[str, Selection] = Field(default_factory=dict, max_length=15000)
    measurement_context: str = Field(default="", max_length=300)
    # Where the portion comes from. See prepared_stock.
    sourcing: Literal["make", "buy", "make_all"] = "make"
    stock_amount: str | None = Field(default=None, max_length=32)
    extra_amount: str | None = Field(default=None, max_length=32)
    retained_food_id: Identity | None = None

    @field_validator("stock_amount", "extra_amount")
    @classmethod
    def quantity(cls, value):
        return normalize_quantity(value)

    @model_validator(mode="after")
    def coherent_source(self):
        if self.extra_amount is not None and not Fraction(self.extra_amount):
            raise ValueError("Plan an extra amount above zero")
        if self.stock_amount is not None and self.sourcing == "make_all":
            raise ValueError("Make all takes nothing from stock")
        if self.retained_food_id and self.extra_amount is None:
            raise ValueError("Plan extra yield before naming a food to keep it as")
        return self

    def data(self):
        """The choice as stored and returned. Default sourcing fields are left out,
        so plans and saved replies from before them keep their shape."""
        fields = type(self).model_fields
        return self.model_dump(exclude={name for name in prepared_stock.CHOICE_FIELDS
                                        if getattr(self, name) == fields[name].default})


class PlanPreview(Strict):
    base_revision: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    scale: str = Field(max_length=20)
    selections: dict[str, Selection] = Field(max_length=15000)
    checked: list[str] = Field(max_length=15000)
    component_choices: list[ComponentChoice] = Field(max_length=component_batches.MAX_PATHS)


class PlanSave(PlanPreview):
    operation_id: str = Field(min_length=1, max_length=128)


class PlanDelete(Strict):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)


def resolve_linked(connection, actor, recipe_id, document, scale="1", selections=None, choices=(), *,
                   pinned=None):
    """The whole plan. Linked uses take their stock first and the recipe's own lines get what is left."""
    linked, reserved, purchases = component_batches.expand(
        connection, actor, recipe_id, document, factor(scale), choices)
    plan = {**resolve_checked(connection, actor, document, scale, selections, recipe_id=recipe_id, pinned=pinned,
                              reserved=reserved, purchases=purchases), **linked}
    # The stock check covers the recipe's own lines and bought portions, never a batch's ingredients.
    if not plan["expansion"]["complete"] or any(b["inputs"] or b["unresolved"] for b in plan["batches"]):
        plan["stock_check"]["linked_unchecked"] = True
        if plan["stock_check"]["required"] == "ready":
            plan["stock_check"]["required"], plan["stock"] = "uncertain", "unknown"
    return plan


def resolve_checked(connection, actor, document, scale="1", selections=None, *, recipe_id=None, pinned=None,
                    reserved=None, purchases=()):
    """Resolve source choices, then jointly allocate the current household stock."""
    initial, explanations = plan_lines_for(preferences.read(connection, actor, "cook.optional"), document, scale,
                                           selections, recipe_id=recipe_id, pinned=pinned)
    choices, checked = stock_check.check(connection, actor, document, initial, reserved, purchases)
    result = with_stock(initial, choices, checked["rows"], explanations,
                        lambda chosen: resolve_plan(document, scale, chosen, allow_inherited=True))
    result["stock_check"] = checked
    result["stock"] = {"ready": "sufficient", "short": "short", "uncertain": "unknown"}[checked["required"]]
    return result


def optional_lines(document):
    """The requirements a cook can leave out, by ID."""
    return {req["id"]: req for line, req in requirements(document) if req.get("optional") or line.get("optional")}


def optional_default(inclusion, recipe_id, identity):
    """Whether this cook usually includes an optional requirement, and why."""
    subject = subject_key("optional", recipe_id, identity)
    return inclusion.choose(subject) if recipe_id else inclusion.default(subject)


def plan_lines_for(inclusion, document, scale, selections=None, *, recipe_id=None, pinned=None):
    """The lines before stock decides anything: explicit choices, then what this cook usually includes.

    `inclusion` holds the cook's `cook.optional` preferences. Returns the plan and why each
    optional requirement is in or out.
    """
    supplied = {}
    by_id = {r["id"]: r for _, r in requirements(document)}
    for identity, raw in (selections or {}).items():
        selection = Selection.model_validate(raw) if isinstance(raw, dict) else raw
        if identity in by_id and not selection.explicit:
            # A previous provisional choice can change when stock changes.
            if selection.substitute:
                raise HTTPException(422, "A personal substitution must be explicit")
            selection = selection.model_copy(update={"choice_id": by_id[identity]["choices"][0]["id"]})
        supplied[identity] = selection
    explanations = {}
    for identity, req in optional_lines(document).items():
        preference = optional_default(inclusion, recipe_id, identity)
        selection = supplied.get(identity) or Selection(choice_id=req["choices"][0]["id"])
        explanations[identity] = ({"origin": "explicit", "reason": "Explicit inclusion choice"} if selection.inclusion_explicit
            else {"origin": "pinned", "reason": "Saved cooking plan"} if identity in (pinned or {}) else preference)
        if not selection.inclusion_explicit:
            inherited = (pinned or {}).get(identity)
            include = inherited["included"] if inherited else preference["value"] == "include"
            if not selection.included and include and identity in supplied:
                raise HTTPException(422, "Omitting an optional requirement must be explicit")
            supplied[identity] = selection.model_copy(update={"included": include})
    return resolve_plan(document, scale, supplied, allow_inherited=True), explanations


def copied(plan):
    """A plan whose lines `with_stock` can change. Resolving the same selections again gives the same."""
    return {**plan, "selections": {identity: {**value} for identity, value in plan["selections"].items()},
            "requirements": [{**line, "selection": {**line["selection"]}} for line in plan["requirements"]],
            "steps": [{**step, "adjustments": [*step["adjustments"]]} for step in plan["steps"]],
            "adjustments": [*plan["adjustments"]]}


def with_stock(initial, choices, rows, explanations, plan_again):
    """The plan again with the alternatives and foods the stock check chose.

    `rows` are this plan's own stock rows. `plan_again` resolves the same lines with other selections.
    A choice made by stock is never shown as the cook's own.
    """
    temporary = {identity: {**value, "choice_id": choices.get(identity, value["choice_id"]),
                            "explicit": True if choices.get(identity) != value["choice_id"] else value["explicit"]}
                 for identity, value in initial["selections"].items()}
    result = plan_again(temporary)
    stock_rows = {r["requirement_id"]: r for r in rows}
    for req in result["requirements"]:
        if req["id"] in explanations:
            req["optional_preference"] = explanations[req["id"]]
        original = initial["selections"][req["id"]]
        req["explicit"] = original["explicit"]
        req["selection"]["explicit"] = original["explicit"]
        result["selections"][req["id"]]["explicit"] = original["explicit"]
        row = stock_rows.get(req["id"])
        if not row:
            continue
        req["stock"] = row["status"]
        if row["food_id"] and row["food_id"] != req["choice"].get("food_id"):
            req["food"] = row["food"]
            req["choice"] = {**req["choice"], "food_id": row["food_id"], "food": row["food"]}
            description = "Use " + row["food"] + " · " + req["display"]
            result["adjustments"].append(description)
            for step in result["steps"]:
                if re.search(r"(?<!\w)" + re.escape(req["source_choice"]["food"]) + r"(?!\w)", step["text"], re.I):
                    step["adjustments"].append(description)
    return result


def progress_lines(document):
    return {field: [{"id": line["id"], "text": line["text"]} for line in document.get(field, [])]
            for field in ("ingredients", "steps")}


def progress_checks(document, checked):
    """Validate checklist entries against the immutable plan revision."""
    allowed = {f"{kind}:{line['id']}" for kind, field in (("ingredient", "ingredients"), ("step", "steps"))
               for line in document.get(field, [])}
    if any(not isinstance(item, str) or item not in allowed for item in checked) or len(set(checked)) != len(checked):
        raise HTTPException(422, "Checklist entries must identify unique lines in this revision")
    return sorted(checked)


@dataclass(frozen=True)
class OpenPlan:
    """One cook's plan for a recipe, read and checked in the caller's transaction. Get it from `open_plan`."""

    connection: Connection
    actor: dict
    recipe: dict
    # The saved plan's version and pinned revision. Before the first save these are 0 and the latest one.
    version: int
    revision_id: str
    # With the foods that its own foods stand for now. The saved choices keep their IDs.
    document: dict
    saved: dict
    redirects: dict

    def show(self, asked: PlanPreview | None = None, *, confirming=False):
        """The whole plan as the client sees it, worked out against current stock.

        Shows the saved choices, or `asked` in their place. Pass `confirming` when those are about
        to be saved, which also refuses a linked recipe that moved since the cook reviewed it.
        """
        scale, selections = self.saved.get("scale", "1"), self.saved.get("selections")
        choices, checked = self.saved.get("component_choices", []), self.saved.get("checked", [])
        if asked:
            stored, scale, selections = choices, asked.scale, asked.selections
            choices = food_redirects.picks_as_saved(self.redirects, sorted(
                (choice.data() for choice in asked.component_choices), key=lambda c: c["path"]), stored)
            component_batches.check_choices(self.connection, self.actor, self.document, choices,
                                            confirmed=stored if confirming else None)
            checked = progress_checks(self.document, asked.checked)
        shown = {"version": self.version, "revision_id": self.revision_id,
                "current_revision": self.recipe["revision_id"], "checked": checked,
                "checklist": progress_lines(self.document),
                **resolve_linked(self.connection, self.actor, self.recipe["id"], self.document, scale, selections,
                                 choices, pinned=self.saved.get("selections"))}
        return food_redirects.live_picks(self.redirects, shown)


def open_plan(connection, actor, recipe_id, *, before=None, version=None, base_revision=None):
    """Load a cook's plan for a recipe, or refuse.

    Name the action in `before`, such as "changing its plan", unless it is allowed on an archived
    recipe. Pass the `version` and `base_revision` the client started from. Every action on a plan
    goes through here, so all of them refuse the same case with the same code.
    """
    recipe = read_recipe(connection, actor, recipe_id)
    if before and recipe.get("archived"):
        raise refuse(409, "recipe_archived", f"Unarchive the recipe before {before}")
    row = one(connection, "SELECT * FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
              actor=actor["id"], recipe=recipe_id)
    current = row["version"] if row else 0
    revision_id = row["revision_id"] if row else recipe["revision_id"]
    if version is not None and version != current:
        raise stale_edit("cooking_plan_changed", "The cooking plan changed. Reload it and try again.", version=current)
    if base_revision is not None and base_revision != revision_id:
        if not row:
            raise recipe_changed(recipe, "This recipe changed. Reload it and try again.")
        raise stale_edit("cooking_plan_changed", "The saved cooking plan uses another revision of this recipe. "
                         "Reload the plan, or discard it to plan the latest revision.",
                         version=current, revision_id=revision_id)
    document = recipe["document"]
    if row:
        document = json.loads(one(connection, "SELECT document FROM revisions WHERE id=:revision AND recipe_id=:recipe",
                                  revision=revision_id, recipe=recipe_id)["document"])
    redirects = food_redirects.saved(connection, actor["household_id"])
    return OpenPlan(connection, actor, recipe, current, revision_id, food_redirects.live_document(redirects, document),
                    json.loads(row["data"]) if row else {}, redirects)


def read_plan(connection, actor, recipe_id):
    return open_plan(connection, actor, recipe_id).show()


def preview_plan(connection, actor, recipe_id, payload):
    return _open_to_change(connection, actor, recipe_id, payload).show(payload)


def _open_to_change(connection, actor, recipe_id, payload):
    return open_plan(connection, actor, recipe_id, before="changing its plan",
                     version=payload.version, base_revision=payload.base_revision)


def recipes_in(recipe_id, plan):
    """Every recipe a plan shows: its own and those of its linked batches."""
    shown = [*plan.get("uses", []), *plan.get("batches", [])]
    # A use from an import can have no linked recipe yet.
    return sorted({recipe_id, *(item["recipe_id"] for item in shown if item["recipe_id"])})


def assign(connection, owner, recipe_id, foods):
    """Pick another food in some places of a cook's plan. `foods` maps the `at` of a pick to its food."""
    where = {"actor": owner, "recipe": recipe_id}
    data = json.loads(one(connection, "SELECT data FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe", **where)["data"])
    data["selections"], choices = repicked(data["selections"], data.get("component_choices", ()), foods)
    execute(connection, "UPDATE cook_plans SET data=:data,version=:version WHERE actor_id=:actor AND recipe_id=:recipe",
            data=encode({**data, **({"component_choices": choices} if choices else {})}), version=new_version(), **where)


def save_plan(engine, actor, recipe_id, payload, *, finish):
    """`finish` adds to the reply, in the same transaction, so that the same save sent again gets the same reply."""
    def change(connection):
        plan = _open_to_change(connection, actor, recipe_id, payload)
        before = food_redirects.live_picks(plan.redirects, plan.saved)
        result = plan.show(payload, confirming=True)
        choices = result["component_choices"]
        version = new_version()
        # A pick that stays keeps its ID as saved, and so do the batches hashed from it.
        data = encode(food_redirects.picks_as_saved(plan.redirects, {
            "scale": payload.scale, "selections": result["selections"], "checked": result["checked"],
            **({"component_choices": choices} if choices else {})}, plan.saved))
        execute(connection, """INSERT INTO cook_plans (actor_id, recipe_id, revision_id, version, data)
            VALUES (:actor, :recipe, :revision, :version, :data)
            ON CONFLICT(actor_id, recipe_id) DO UPDATE SET version=excluded.version, data=excluded.data""",
            actor=actor["id"], recipe=recipe_id, revision=plan.revision_id, version=version, data=data)
        record_component_choices(connection, actor, recipe_id, payload, plan.document,
                                 before.get("component_choices", []), choices)
        previous = before.get("selections", {})
        stock_rows = {r["requirement_id"]: r for r in result["stock_check"]["rows"]}
        for req in result["requirements"]:
            selection = req["selection"]
            prior_selection = previous.get(req["id"]) or {}
            if req["optional"] and selection["inclusion_explicit"] and (
                prior_selection.get("included", True) != selection["included"]
                or not prior_selection.get("inclusion_explicit")
            ):
                record(connection, payload.operation_id, "cook.optional." + req["id"], Observation(
                    actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                    action="cook.optional", source=recipe_id, revision=payload.base_revision,
                    suggestion="include", alternatives=["include", "omit"],
                    result="include" if selection["included"] else "omit", choice="deliberate"))
            food_fields = ("choice_id", "explicit", "substitute", "substitution_factor", "stock_food_id")
            if not selection["explicit"] or (prior_selection and all(
                prior_selection.get(k) == selection.get(k) for k in food_fields
            )):
                continue
            stock_row = stock_rows[req["id"]]
            alternatives = (stock_check.available(stock_row, "choice_id") if stock_check.availability_known(stock_row)
                            else None)
            record(connection, payload.operation_id, "cook.choice." + req["id"], Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="cook.choice", source=recipe_id, revision=payload.base_revision,
                suggestion=req["choices"][0]["id"], alternatives=alternatives, result=encode({
                    "choice": selection["choice_id"], "included": selection["included"],
                    "substitute": selection["substitute"], "substitution_factor": selection["substitution_factor"],
                    "stock": req["stock"], "stock_food_id": selection["stock_food_id"],
                    "available_foods": stock_check.available(stock_row, "food_id")}), choice="deliberate"))
        return finish(connection, actor, recipe_id, {**result, "id": recipe_id, "version": version})

    return operations.run(engine, actor, payload.operation_id, "cook_plan.save",
                          operations.sent(payload, recipe_id=recipe_id), change, about=lambda reply: recipes_in(recipe_id, reply))


def record_component_choices(connection, actor, recipe_id, payload, document, before, after):
    """One deliberate event for each path whose confirmed choice changed."""
    earlier = component_batches.deliberate_choices(connection, actor, document, before)
    later = component_batches.deliberate_choices(connection, actor, document, after)
    for path in sorted({**earlier, **later}):
        if earlier.get(path) != later.get(path):
            record(connection, payload.operation_id, "cook.component." + encode(list(path)), Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="cook.component", source=recipe_id, revision=payload.base_revision,
                result=encode(later[path]) if path in later else "default",
                context={"path": encode(list(path))}, choice="deliberate"))


def delete_plan(engine, actor, recipe_id, payload):
    def change(connection):
        open_plan(connection, actor, recipe_id, version=payload.version)
        execute(connection, "DELETE FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
                actor=actor["id"], recipe=recipe_id)
        return {"id": recipe_id, "deleted": True}

    return operations.run(engine, actor, payload.operation_id, "cook_plan.delete",
                          operations.sent(payload, recipe_id=recipe_id), change, about=[recipe_id])


def naming(connection, household, wanted):
    """Every saved plan that names a wanted food. Each belongs to one cook."""
    rows = execute(connection, """SELECT p.*, json_extract(v.document, '$.title') AS title FROM cook_plans p
        JOIN recipes r ON r.id = p.recipe_id JOIN revisions v ON v.id = p.revision_id
        WHERE r.household_id = :household ORDER BY title, p.recipe_id, p.actor_id""", household=household).mappings()
    for row, uses in reading(rows, wanted, "data"):
        data = json.loads(row["data"])
        yield Use("cooking_plan", EDITABLE, {"recipe_id": row["recipe_id"]}, row["title"], version=row["version"],
                  uses=uses, owner=row["actor_id"],
                  picks=selected(row["revision_id"], data["selections"], data.get("component_choices", ())))
