"""Personal, revision-pinned cooking choices. Planning never changes stock or recipes."""
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import re
import secrets
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app.database import one, write_transaction
from platform_app.measurements import convert_amount, scale_factor
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.recipes import lookup_operation, read_recipe, uid


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Selection(Strict):
    choice_id: str = Field(min_length=1, max_length=128)
    included: bool = True
    explicit: bool = False
    substitute: str | None = Field(default=None, min_length=1, max_length=100)
    substitution_factor: str = Field(default="1", max_length=20)
    scale_mode: Literal["normal", "fixed", "custom"] = "normal"
    custom_factor: str = Field(default="1", max_length=20)


class PlanPreview(Strict):
    revision_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    scale: str = Field(default="1", max_length=20)
    selections: dict[str, Selection] = Field(default_factory=dict, max_length=15000)


class PlanSave(PlanPreview):
    operation_id: str = Field(min_length=1, max_length=128)


class PlanDelete(Strict):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)


def factor(raw):
    try:
        return scale_factor(raw)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def scale_amount(amount, multiplier):
    """Scale a total, leaving package contents, equivalent factors and temperatures alone."""
    if amount.get("sum"):
        return {**amount, "sum": [scale_amount(term, multiplier) for term in amount["sum"]]}
    result = dict(amount)
    for key in ("value", "min", "max"):
        if result.get(key) is not None:
            result[key] = str(Fraction(result[key]) * multiplier)
    return result


def requirements(document):
    for line in document.get("ingredients", []):
        interpretation = line.get("interpretation") or {}
        if line.get("unresolved") or interpretation.get("needs_review") or (
            interpretation.get("source_text") and interpretation["source_text"] != line["text"]
        ):
            continue
        for requirement in interpretation.get("requirements", []):
            yield line, requirement


def resolve_plan(document, scale="1", selections=None):
    multiplier = factor(scale)
    selections = selections or {}
    resolved, normalized, replacements, known = [], {}, {}, set()
    for line, requirement in requirements(document):
        choices = requirement["choices"]
        identity = requirement["id"]
        known.add(identity)
        selection = selections.get(identity)
        if selection is None:
            selection = Selection(choice_id=choices[0]["id"])
        elif isinstance(selection, dict):
            selection = Selection.model_validate(selection)
        choice = next((c for c in choices if c["id"] == selection.choice_id), None)
        if choice is None:
            raise HTTPException(422, "Choice does not belong to this requirement")
        if not selection.included and not requirement.get("optional"):
            raise HTTPException(422, "Only optional requirements can be omitted")
        if not selection.explicit and (choice != choices[0] or not selection.included or selection.substitute or selection.scale_mode != "normal"):
            raise HTTPException(422, "Changed choices must be explicit")
        if selection.substitute is not None and not selection.substitute.strip():
            raise HTTPException(422, "Substitute cannot be blank")
        subfactor = factor(selection.substitution_factor)
        if not selection.substitute and subfactor != 1:
            raise HTTPException(422, "A substitution factor requires a substitute")
        effective = (multiplier if selection.scale_mode == "normal" else Fraction(1)
                     if selection.scale_mode == "fixed" else factor(selection.custom_factor))
        normalized[identity] = selection.model_dump()
        food = selection.substitute or choice["food"]
        amount = scale_amount(choice["amount"], effective * subfactor)
        convention = document.get("convention") or "us_customary"
        display = convert_amount(amount, convention, "original")
        practical = None
        if re.fullmatch(r"(?:whole )?eggs?", food.strip(), re.I) and amount.get("value") and (
            not amount.get("unit") or amount.get("unit") in ("unit", "egg", "eggs", "count")
        ):
            n = Fraction(amount["value"])
            if n.denominator != 1:
                practical = f"Buy {(-(-n.numerator // n.denominator))} whole eggs"
        resolved.append({"id": identity, "line_id": line["id"], "original": line["text"],
                         "food": food, "choices": [{"id": c["id"], "food": c["food"]} for c in choices],
                         "optional": requirement.get("optional", False), "included": selection.included,
                         "explicit": selection.explicit, "stock": "unknown", "amount": amount,
                         "display": display["text"], "estimated": display["estimated"], "practical": practical,
                         "selection": selection.model_dump()})
        original = choices[0]["food"]
        names = [original]
        state = choices[0].get("state")
        if state and not original.casefold().startswith(state.casefold() + " "):
            names.append(state + " " + original)
        for name in names:
            replacements.setdefault(name.casefold(), []).append(
                (name, food if selection.included else None))
    if set(selections) - known:
        raise HTTPException(422, "Unknown requirement in plan")
    steps = []
    # Replace only literal food mentions. Ambiguous mentions remain visible for manual review.
    for step in document.get("steps", []):
        text = step["text"]
        names = [matches[0][0] for matches in replacements.values()
                 if len({target for _, target in matches}) == 1]
        targets = {name.casefold(): replacements[name.casefold()][0][1] for name in names}
        if names:
            pattern = r"(?<!\w)(?:" + "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True)) + r")(?!\w)"
            def replace(match):
                target = targets[match.group().casefold()]
                if target is not None and target.casefold() == match.group().casefold():
                    return match.group()
                return target if target is not None else "[omit " + match.group() + "]"
            text = re.sub(pattern, replace, text, flags=re.I)
        steps.append({**step, "planned_text": text})
    unresolved = [{"line_id": line.get("id"), "text": line["text"]} for line in document.get("ingredients", [])
                  if line.get("unresolved") or not line.get("interpretation")
                  or (line.get("interpretation") or {}).get("needs_review")
                  or (line.get("interpretation") or {}).get("unresolved")
                  or ((line.get("interpretation") or {}).get("source_text") and
                      line["interpretation"]["source_text"] != line["text"])]
    return {"scale": scale, "selections": normalized, "requirements": resolved, "steps": steps,
            "unresolved": unresolved, "stock": "unknown"}


def read_plan(connection, actor, recipe_id):
    current = read_recipe(connection, actor, recipe_id)
    row = one(connection, "SELECT * FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
              actor=actor["id"], recipe=recipe_id)
    if not row:
        return {"version": 0, "revision_id": current["revision_id"], "current_revision": current["revision_id"],
                **resolve_plan(current["document"])}
    rev = one(connection, "SELECT document FROM revisions WHERE id=:revision AND recipe_id=:recipe",
              revision=row["revision_id"], recipe=recipe_id)
    data = json.loads(row["data"])
    return {"version": row["version"], "revision_id": row["revision_id"],
            "current_revision": current["revision_id"],
            **resolve_plan(json.loads(rev["document"]), data["scale"], data["selections"])}


def preview_plan(connection, actor, recipe_id, payload):
    current = read_recipe(connection, actor, recipe_id)
    row = one(connection, "SELECT revision_id, version FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
              actor=actor["id"], recipe=recipe_id)
    if (row["version"] if row else 0) != payload.version:
        raise HTTPException(409, "Plan changed. Reload before previewing.")
    if (row["revision_id"] if row else current["revision_id"]) != payload.revision_id:
        raise HTTPException(409, "Recipe changed. Reload before planning.")
    revision = one(connection, "SELECT document FROM revisions WHERE id=:revision AND recipe_id=:recipe",
                   revision=payload.revision_id, recipe=recipe_id)
    if not revision:
        raise HTTPException(404, "Revision not found")
    return {"version": payload.version, "revision_id": payload.revision_id,
            "current_revision": current["revision_id"],
            **resolve_plan(json.loads(revision["document"]), payload.scale, payload.selections)}


def save_plan(engine, actor, recipe_id, payload):
    fingerprint = hashlib.sha256(encode(["cook_plan.save", recipe_id, payload.model_dump()]).encode()).hexdigest()
    with write_transaction(engine) as connection:
        prior = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if prior is not None:
            return prior
        current = read_recipe(connection, actor, recipe_id)
        if current.get("archived"):
            raise HTTPException(409, "Restore the recipe before changing its plan")
        row = one(connection, "SELECT * FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
                  actor=actor["id"], recipe=recipe_id)
        if (row["version"] if row else 0) != payload.version:
            raise HTTPException(409, "Plan changed. Reload before saving.")
        revision = one(connection, "SELECT document FROM revisions WHERE id=:revision AND recipe_id=:recipe",
                       revision=payload.revision_id, recipe=recipe_id)
        if not revision or (not row and payload.revision_id != current["revision_id"]):
            raise HTTPException(409, "Recipe changed. Reload before planning.")
        if row and payload.revision_id != row["revision_id"]:
            raise HTTPException(409, "Discard the old plan before planning a new revision")
        result = resolve_plan(json.loads(revision["document"]), payload.scale, payload.selections)
        version = secrets.randbelow(2**53 - 1) + 1
        data = encode({"scale": payload.scale, "selections": result["selections"]})
        execute(connection, """INSERT INTO cook_plans (actor_id, recipe_id, revision_id, version, data)
            VALUES (:actor, :recipe, :revision, :version, :data)
            ON CONFLICT(actor_id, recipe_id) DO UPDATE SET version=excluded.version, data=excluded.data""",
            actor=actor["id"], recipe=recipe_id, revision=payload.revision_id, version=version, data=data)
        previous = json.loads(row["data"])["selections"] if row else {}
        for req in result["requirements"]:
            selection = req["selection"]
            if not selection["explicit"] or previous.get(req["id"]) == selection:
                continue
            record(connection, payload.operation_id, "cook.choice." + req["id"], Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="cook.choice", source=recipe_id, revision=payload.revision_id,
                alternatives=[c["id"] for c in req["choices"]] + (["omit"] if req["optional"] else []), result=encode({
                    "choice": selection["choice_id"], "included": selection["included"],
                    "substitute": selection["substitute"], "stock": "unknown"}), choice="deliberate"))
        response = {"id": recipe_id, "version": version, "revision_id": payload.revision_id,
                    "current_revision": current["revision_id"], **result}
        remember(connection, actor, payload.operation_id, fingerprint, recipe_id, response)
        return response


def remember(connection, actor, operation, fingerprint, recipe_id, response):
    execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
        VALUES (:actor, :operation, :hash, :response)""", actor=actor["id"], operation=operation,
        hash=fingerprint, response=encode({"id": recipe_id, **response}))


def delete_plan(engine, actor, recipe_id, payload):
    fingerprint = hashlib.sha256(encode(["cook_plan.delete", recipe_id, payload.model_dump()]).encode()).hexdigest()
    with write_transaction(engine) as connection:
        prior = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if prior is not None:
            return prior
        read_recipe(connection, actor, recipe_id)
        row = one(connection, "SELECT version FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
                  actor=actor["id"], recipe=recipe_id)
        if not row or row["version"] != payload.version:
            raise HTTPException(409, "Plan changed. Reload before discarding.")
        execute(connection, "DELETE FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
                actor=actor["id"], recipe=recipe_id)
        result = {"deleted": True}
        remember(connection, actor, payload.operation_id, fingerprint, recipe_id, result)
        return result

