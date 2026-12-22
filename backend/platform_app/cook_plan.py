"""Personal, revision-pinned cooking choices. Planning never changes stock or recipes."""
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import re
import secrets
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from platform_app import component_batches, prepared_stock
from platform_app.database import one, write_transaction
from platform_app.engineering import normalize_quantity, resolved_inputs
from platform_app.measurements import convert_amount, scale_factor
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.recipes import lookup_operation, read_recipe


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Selection(Strict):
    choice_id: str = Field(min_length=1, max_length=128)
    included: bool = True
    inclusion_explicit: bool = False
    explicit: bool = False
    stock_food_id: str | None = Field(default=None, min_length=1, max_length=128)
    substitute: str | None = Field(default=None, min_length=1, max_length=100)
    substitution_factor: str = Field(default="1", max_length=20)
    scale_mode: Literal["normal", "fixed", "custom"] = "normal"
    custom_factor: str = Field(default="1", max_length=20)
    measurement_context: str = Field(default="", max_length=300)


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
        so plans and receipts from before them keep their shape."""
        fields = type(self).model_fields
        return self.model_dump(exclude={name for name in prepared_stock.CHOICE_FIELDS
                                        if getattr(self, name) == fields[name].default})


class PlanPreview(Strict):
    revision_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    scale: str = Field(default="1", max_length=20)
    selections: dict[str, Selection] = Field(default_factory=dict, max_length=15000)
    checked: list[str] | None = Field(default=None, max_length=15000)
    component_choices: list[ComponentChoice] | None = Field(default=None, max_length=component_batches.MAX_PATHS)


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


def scale_choice(choice, multiplier):
    """Scale total quantities and equivalents while retaining per-package facts."""
    result = {**choice, "amount": scale_amount(choice["amount"], multiplier)}
    for key in ("equivalents", "additional"):
        result[key] = [{**item, **({"amount": scale_amount(item["amount"], multiplier)}
            if key == "equivalents" else scale_amount(item, multiplier))} for item in choice.get(key) or []]
    if choice.get("yield"):
        result["yield"] = {**choice["yield"], "amount": scale_amount(choice["yield"]["amount"], multiplier)}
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


def choice_label(choice):
    food = choice["food"]
    state = (choice.get("state") or "").strip()
    if state and not food.casefold().startswith(state.casefold() + " "):
        return state + " " + food
    return food


def amount_label(amount, convention, certainty=None):
    result = convert_amount(amount, convention, "original")
    return ("Approximately " if result["estimated"] or certainty == "estimated" else "") + result["text"]


def package_details(package, convention):
    parts = []
    while package:
        parts.append(amount_label(package, convention))
        package = package.get("package")
    return " × ".join(parts)


def resolve_plan(document, scale="1", selections=None, *, allow_inherited=False, recipe_factors=None):
    multiplier = factor(scale)
    batch = recipe_factors is not None  # A batch applies its recipe's fixed lines to the selections first.
    recipe_factors = recipe_factors or {}

    def scaling(identity, selection):
        if identity in recipe_factors:
            return recipe_factors[identity]
        return (multiplier if selection.scale_mode == "normal" else Fraction(1)
                if selection.scale_mode == "fixed" else factor(selection.custom_factor))
    selections = selections or {}
    graph = document.get("engineering")
    source_factors = {}
    omitted_sources, held_lines = set(), set()
    drawn = {} if batch else component_batches.recipe_inputs(document)
    for line in document.get("ingredients", []):
        reqs, selected = (line.get("interpretation") or {}).get("requirements") or [], None
        if len(reqs) == 1:
            selected = selections.get(reqs[0].get("id"))
            if selected:
                selected = Selection.model_validate(selected) if isinstance(selected, dict) else selected
                if not selected.included:
                    omitted_sources.add(line["id"])
                source_factors[line["id"]] = scaling(reqs[0]["id"], selected)
        if component_batches.held_scale(drawn.get(line.get("id"), [])) == "fixed":
            # The steps and the total must agree, so this comes before either is worked out.
            held_lines.add(line["id"])
            if len(reqs) != 1 or not selected or selected.scale_mode == "normal":
                source_factors[line["id"]] = Fraction(1)
    try:
        graph_inputs = resolved_inputs(graph, scale, source_factors, omitted_sources) if graph else []
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    action_labels = {a["id"]: a["label"] for a in (graph or {}).get("actions", [])}
    source_labels = {l["id"]: l["text"] for l in document.get("ingredients", [])}
    source_labels.update({o["id"]: o["label"] for a in (graph or {}).get("actions", []) for o in a["outputs"]})
    graph_inputs = [{**i, "omitted": i["source"] == "ingredient" and i["source_id"] in omitted_sources, "action_label": action_labels.get(i["action_id"], "Action"),
                     "source_label": source_labels.get(i["source_id"], "Missing source")} for i in graph_inputs]
    resolved, normalized, adjustments, known = [], {}, [], set()
    convention = document.get("convention") or "us_customary"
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
        if selection.stock_food_id and not selection.explicit:
            raise HTTPException(422, "A selected stock food must be explicit")
        optional = bool(requirement.get("optional") or line.get("optional"))
        if not selection.included and not optional:
            raise HTTPException(422, "Only optional requirements can be omitted")
        if not selection.explicit and (choice != choices[0] or selection.substitute):
            raise HTTPException(422, "Changed food choices must be explicit")
        if not selection.included and not selection.inclusion_explicit and not allow_inherited:
            raise HTTPException(422, "Omitting an optional requirement must be explicit")
        if selection.substitute is not None and not selection.substitute.strip():
            raise HTTPException(422, "Substitute cannot be blank")
        subfactor = factor(selection.substitution_factor)
        if not selection.substitute and subfactor != 1:
            raise HTTPException(422, "A substitution factor requires a substitute")
        effective = scaling(identity, selection)
        held = line["id"] in held_lines and selection.scale_mode == "normal"
        if held:
            effective = Fraction(1)
        normalized[identity] = selection.model_dump()
        food = selection.substitute or choice_label(choice)
        if graph and graph["complete"]:
            total = next((t for t in graph["totals"] if t["ingredient_id"] == line["id"]), None)
            parts = [i for i in graph_inputs if i["source"] == "ingredient" and i["source_id"] == line["id"]]
            if total and parts and all(i["resolved_quantity"] is not None for i in parts):
                original = Fraction(total["quantity"])
                if original:
                    effective = sum((Fraction(i["resolved_quantity"]) for i in parts), Fraction()) / original
        amount = scale_amount(choice["amount"], effective * subfactor)
        display = convert_amount(amount, convention, "original")
        details = ["The recipe keeps this amount at every cooking scale"] if held and multiplier != 1 else []
        if not selection.substitute:
            for field in ("size", "form_constraint", "basis"):
                value = choice.get(field)
                if value and (field != "basis" or value != "consumption"):
                    details.append(field.replace("_", " ") + ": " + value)
            if choice.get("package"):
                details.append("Package contents: " + package_details(choice["package"], convention))
            if choice.get("per_item"):
                details.append("Per item: " + amount_label(choice["per_item"], convention))
            for equivalent in choice.get("equivalents") or []:
                details.append("Equivalent: " + amount_label(scale_amount(equivalent["amount"], effective), convention,
                    equivalent.get("certainty")) + " · " + (equivalent.get("source") or "author"))
            if choice.get("yield"):
                y = choice["yield"]
                details.append("Usable " + y["state"] + ": " + amount_label(scale_amount(y["amount"], effective), convention,
                    y.get("certainty")) + " · " + (y.get("source") or "author"))
            for additional in choice.get("additional") or []:
                details.append("Additional " + amount_label(scale_amount(additional, effective), convention) + " for " + additional["purpose"])
        else:
            details.append("Personal substitution. Verify package, yield and conversion evidence for this food.")
            for additional in choice.get("additional") or []:
                details.append("Original additional use, verify: " +
                    amount_label(scale_amount(additional, effective), convention) + " for " + additional["purpose"])
        practical = None
        if re.fullmatch(r"(?:whole )?eggs?", food.strip(), re.I) and amount.get("value") and (
            not amount.get("unit") or amount.get("unit") in ("unit", "egg", "eggs", "count")
        ):
            n = Fraction(amount["value"])
            if n.denominator != 1:
                practical = f"Buy {(-(-n.numerator // n.denominator))} whole eggs"
        structured = ({"id": choice["id"], "food": food, "amount": amount} if selection.substitute
                      else scale_choice(choice, effective))
        resolved.append({"id": identity, "line_id": line["id"], "original": line["text"],
                         "food": food, "choices": [{"id": c["id"], "food": choice_label(c)} for c in choices],
                         "optional": optional, "included": selection.included,
                         "explicit": selection.explicit, "stock": "unknown", "amount": amount,
                         "display": display["text"], "estimated": display["estimated"], "practical": practical,
                         "scale_factor": str(effective * subfactor),
                         "details": details, "choice": structured, "source_choice": choice,
                         "selection": selection.model_dump()})
        if (not selection.included or choice != choices[0] or selection.substitute
                or effective != 1):
            original = choice_label(choices[0])
            description = ("Omit " + original if not selection.included else
                           "Use " + food + " · " + ("approximately " if display["estimated"] else "") + display["text"])
            names = {original, choices[0]["food"], choice_label(choice), choice["food"]}
            adjustments.append({"requirement_id": identity, "description": description, "names": names})
    if set(selections) - known:
        raise HTTPException(422, "Unknown requirement in plan")
    steps = []
    # Keep source instructions intact. Literal mentions are hints, never links.
    for step in document.get("steps", []):
        notes = []
        for adjustment in adjustments:
            if any(re.search(r"(?<!\w)" + re.escape(name) + r"(?!\w)", step["text"], re.I)
                   for name in adjustment["names"] if name):
                notes.append(adjustment["description"])
        steps.append({**step, "planned_text": step["text"], "adjustments": notes})
    unresolved = [{"line_id": line.get("id"), "text": line["text"],
                   "optional": bool(line.get("optional") or ((line.get("interpretation") or {}).get("requirements") and
                       all(r.get("optional") for r in line["interpretation"]["requirements"]))),
                   "fragments": (line.get("interpretation") or {}).get("unresolved") or []}
                  for line in document.get("ingredients", [])
                  if line.get("unresolved") or not line.get("interpretation")
                  or (line.get("interpretation") or {}).get("needs_review")
                  or (line.get("interpretation") or {}).get("unresolved")
                  or not (line.get("interpretation") or {}).get("requirements")
                  or ((line.get("interpretation") or {}).get("source_text") and
                      line["interpretation"]["source_text"] != line["text"])]
    return {**({"engineering_inputs": graph_inputs} if graph else {}),
            "scale": scale, "selections": normalized, "requirements": resolved, "steps": steps,
            "adjustments": [a["description"] for a in adjustments], "unresolved": unresolved, "stock": "unknown"}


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
    from platform_app import stock_check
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
    from platform_app.learning import effective_preferences, subject_key
    optional = {req["id"]: req for line, req in requirements(document) if req.get("optional") or line.get("optional")}
    preferences = effective_preferences(connection, actor, "cook.optional") if optional and recipe_id else {}
    explanations = {}
    for identity, req in optional.items():
        preference = preferences.get(subject_key("optional", recipe_id, identity)) if recipe_id else None
        preference = preference or {"value": "include", "origin": "curated", "reason": "Optional ingredients start selected"}
        selection = supplied.get(identity) or Selection(choice_id=req["choices"][0]["id"])
        explanations[identity] = ({"origin": "explicit", "reason": "Explicit inclusion choice"} if selection.inclusion_explicit
            else {"origin": "pinned", "reason": "Saved cooking plan"} if identity in (pinned or {}) else preference)
        if not selection.inclusion_explicit:
            inherited = (pinned or {}).get(identity)
            include = inherited["included"] if inherited else preference["value"] == "include"
            if not selection.included and include and identity in supplied:
                raise HTTPException(422, "Omitting an optional requirement must be explicit")
            supplied[identity] = selection.model_copy(update={"included": include})
    initial = resolve_plan(document, scale, supplied, allow_inherited=True)
    choices, checked = stock_check.check(connection, actor, document, initial, reserved, purchases)
    temporary = {identity: {**value, "choice_id": choices.get(identity, value["choice_id"]),
                            "explicit": True if choices.get(identity) != value["choice_id"] else value["explicit"]}
                 for identity, value in initial["selections"].items()}
    result = resolve_plan(document, scale, temporary, allow_inherited=True)
    stock_rows = {r["requirement_id"]: r for r in checked["rows"]}
    for req in result["requirements"]:
        if req["id"] in explanations:
            req["optional_preference"] = explanations[req["id"]]
        original = initial["selections"][req["id"]]
        req["explicit"] = original["explicit"]
        req["selection"]["explicit"] = original["explicit"]
        result["selections"][req["id"]]["explicit"] = original["explicit"]
        row = stock_rows[req["id"]]
        req["stock"] = row["status"]
        if row["food_id"] and row["food_id"] != req["choice"].get("food_id"):
            req["food"] = row["food"]
            req["choice"] = {**req["choice"], "food_id": row["food_id"], "food": row["food"]}
            description = "Use " + row["food"] + " · " + req["display"]
            result["adjustments"].append(description)
            import re
            for step in result["steps"]:
                if re.search(r"(?<!\w)" + re.escape(req["source_choice"]["food"]) + r"(?!\w)", step["text"], re.I):
                    step["adjustments"].append(description)
    result["stock_check"] = checked
    result["stock"] = {"ready": "sufficient", "short": "short", "uncertain": "unknown"}[checked["required"]]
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


def read_plan(connection, actor, recipe_id):
    current = read_recipe(connection, actor, recipe_id)
    row = one(connection, "SELECT * FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
              actor=actor["id"], recipe=recipe_id)
    if not row:
        return {"version": 0, "revision_id": current["revision_id"], "current_revision": current["revision_id"], "checked": [], "checklist": progress_lines(current["document"]),
                **resolve_linked(connection, actor, recipe_id, current["document"])}
    rev = one(connection, "SELECT document FROM revisions WHERE id=:revision AND recipe_id=:recipe",
              revision=row["revision_id"], recipe=recipe_id)
    data = json.loads(row["data"])
    document = json.loads(rev["document"])
    return {"version": row["version"], "revision_id": row["revision_id"],
            "current_revision": current["revision_id"], "checked": data.get("checked", []),
            "checklist": progress_lines(document),
            **resolve_linked(connection, actor, recipe_id, document, data["scale"], data["selections"],
                             data.get("component_choices", []), pinned=data["selections"])}


def preview_plan(connection, actor, recipe_id, payload):
    current = read_recipe(connection, actor, recipe_id)
    row = one(connection, "SELECT revision_id, version, data FROM cook_plans WHERE actor_id=:actor AND recipe_id=:recipe",
              actor=actor["id"], recipe=recipe_id)
    if (row["version"] if row else 0) != payload.version:
        raise HTTPException(409, "Plan changed. Reload before previewing.")
    if (row["revision_id"] if row else current["revision_id"]) != payload.revision_id:
        raise HTTPException(409, "Recipe changed. Reload before planning.")
    revision = one(connection, "SELECT document FROM revisions WHERE id=:revision AND recipe_id=:recipe",
                   revision=payload.revision_id, recipe=recipe_id)
    if not revision:
        raise HTTPException(404, "Revision not found")
    document = json.loads(revision["document"])
    previous = json.loads(row["data"]).get("checked", []) if row else []
    checked = progress_checks(document, payload.checked if payload.checked is not None else previous)
    pinned = json.loads(row["data"])["selections"] if row else None
    if payload.component_choices is None:
        choices = json.loads(row["data"]).get("component_choices", []) if row else []
    else:
        choices = [choice.data() for choice in payload.component_choices]
        component_batches.check_choices(connection, actor, document, choices)
    return {"version": payload.version, "revision_id": payload.revision_id, "checked": checked, "checklist": progress_lines(document),
            "current_revision": current["revision_id"],
            **resolve_linked(connection, actor, recipe_id, document, payload.scale, payload.selections, choices,
                             pinned=pinned)}


def save_plan(engine, actor, recipe_id, payload):
    data_for_hash = payload.model_dump()
    if payload.component_choices is not None:
        data_for_hash["component_choices"] = [choice.data() for choice in payload.component_choices]
    # Saves from before a field existed must keep their fingerprint.
    for name in ("checked", "component_choices"):
        if data_for_hash[name] is None:
            data_for_hash.pop(name)
    fingerprint = hashlib.sha256(encode(["cook_plan.save", recipe_id, data_for_hash]).encode()).hexdigest()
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
        pinned = json.loads(row["data"])["selections"] if row else None
        version = secrets.randbelow(2**53 - 1) + 1
        document = json.loads(revision["document"])
        stored = json.loads(row["data"]) if row else {}
        saved_choices = stored.get("component_choices", [])
        choices = saved_choices
        if payload.component_choices is not None:
            choices = sorted((choice.data() for choice in payload.component_choices), key=lambda c: c["path"])
            component_batches.check_choices(connection, actor, document, choices, confirmed=saved_choices)
        result = resolve_linked(connection, actor, recipe_id, document, payload.scale, payload.selections, choices,
                                pinned=pinned)
        checked = progress_checks(document, payload.checked if payload.checked is not None else stored.get("checked", []))
        data = encode({"scale": payload.scale, "selections": result["selections"], "checked": checked,
                       **({"component_choices": choices} if choices else {})})
        execute(connection, """INSERT INTO cook_plans (actor_id, recipe_id, revision_id, version, data)
            VALUES (:actor, :recipe, :revision, :version, :data)
            ON CONFLICT(actor_id, recipe_id) DO UPDATE SET version=excluded.version, data=excluded.data""",
            actor=actor["id"], recipe=recipe_id, revision=payload.revision_id, version=version, data=data)
        record_component_choices(connection, actor, recipe_id, payload, document, saved_choices, choices)
        previous = stored.get("selections", {})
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
                    action="cook.optional", source=recipe_id, revision=payload.revision_id,
                    suggestion="include", alternatives=["include", "omit"],
                    result="include" if selection["included"] else "omit", choice="deliberate"))
            food_fields = ("choice_id", "explicit", "substitute", "substitution_factor", "stock_food_id")
            if not selection["explicit"] or (prior_selection and all(
                prior_selection.get(k) == selection.get(k) for k in food_fields
            )):
                continue
            stock_row = stock_rows[req["id"]]
            available_choices = list(dict.fromkeys(o["choice_id"] for o in stock_row["options"] if o["available"]))
            available_foods = list(dict.fromkeys(o["food_id"] for o in stock_row["options"]
                                                  if o["available"] and o["food_id"]))
            availability_known = any(o["food_id"] and o["status"] in
                ("sufficient", "short", "out", "low", "available", "always") for o in stock_row["options"])
            record(connection, payload.operation_id, "cook.choice." + req["id"], Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="cook.choice", source=recipe_id, revision=payload.revision_id,
                suggestion=req["choices"][0]["id"], alternatives=available_choices if availability_known else None, result=encode({
                    "choice": selection["choice_id"], "included": selection["included"],
                    "substitute": selection["substitute"], "substitution_factor": selection["substitution_factor"],
                    "stock": req["stock"], "stock_food_id": selection["stock_food_id"],
                    "available_foods": available_foods}), choice="deliberate"))
        response = {"id": recipe_id, "version": version, "revision_id": payload.revision_id, "checked": checked, "checklist": progress_lines(document),
                    "current_revision": current["revision_id"], **result}
        remember(connection, actor, payload.operation_id, fingerprint, recipe_id, response)
        return response


def record_component_choices(connection, actor, recipe_id, payload, document, before, after):
    """One deliberate event for each path whose confirmed choice changed."""
    earlier = component_batches.deliberate_choices(connection, actor, document, before)
    later = component_batches.deliberate_choices(connection, actor, document, after)
    for path in sorted({**earlier, **later}):
        if earlier.get(path) != later.get(path):
            record(connection, payload.operation_id, "cook.component." + encode(list(path)), Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="cook.component", source=recipe_id, revision=payload.revision_id,
                result=encode(later[path]) if path in later else "default",
                context={"path": encode(list(path))}, choice="deliberate"))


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
        result = {"id": recipe_id, "deleted": True}
        remember(connection, actor, payload.operation_id, fingerprint, recipe_id, result)
        return result

