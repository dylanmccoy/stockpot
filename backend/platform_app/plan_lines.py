"""Scale one recipe's lines and apply the cook's choices to them.

Works from a document alone: no database, stock or preferences. `cook_plan` uses it for the
planned recipe, `component_batches` for each linked batch and `meals` to check a dish's choices.
"""
from fractions import Fraction
import re
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app.engineering import resolved_inputs
from platform_app.ingredient_models import requirements
from platform_app.measurements import convert_amount, scale_factor


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")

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


def recipe_inputs(document):
    """The graph inputs that draw on each ingredient line."""
    found = {}
    for action in (document.get("engineering") or {}).get("actions", []):
        for item in action.get("inputs", []):
            if item["source"] == "ingredient":
                found.setdefault(item["source_id"], []).append(item)
    return found


def held_scale(inputs):
    """The scaling every graph input of a line shares: "fixed", the recipe's own factor, or None."""
    modes = {(item.get("scale_mode"), item.get("custom_factor") if item.get("scale_mode") == "custom" else None)
             for item in inputs}
    if len(modes) != 1:
        return None
    mode, value = modes.pop()
    if mode == "custom" and value is not None:
        return Fraction(value)
    return "fixed" if mode == "fixed" else None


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

    def cook_choice(identity):
        """The cook's selection for one food, or None."""
        if not (selected := selections.get(identity)):
            return None
        return Selection.model_validate(selected) if isinstance(selected, dict) else selected

    def cook_factor(identity, any_mode):
        """The factor the cook gave one food, or None where the recipe's own scaling applies."""
        if not (selected := cook_choice(identity)):
            return None
        return scaling(identity, selected) if any_mode or selected.scale_mode != "normal" else None
    graph = document.get("engineering")
    source_factors = {}
    omitted_sources, held_lines = set(), set()
    # Lines of a draft graph the cook scales apart from the recipe, and those whose foods then differ.
    cook_scaled, split_lines = set(), set()
    draft = bool(graph) and not graph.get("complete")
    drawn = recipe_inputs(document)
    for line in document.get("ingredients", []):
        reqs, selected = (line.get("interpretation") or {}).get("requirements") or [], None
        chosen = [cook_choice(req.get("id")) for req in reqs]
        if chosen and all(choice and not choice.included for choice in chosen):
            omitted_sources.add(line["id"])
        if len(reqs) == 1 and (selected := chosen[0]):
            source_factors[line["id"]] = scaling(reqs[0]["id"], selected)
        held = held_scale(drawn.get(line.get("id"), [])) == "fixed"
        if held and not batch:
            # The steps and the total must agree, so this comes before either is worked out.
            held_lines.add(line["id"])
            if len(reqs) != 1 or not selected or selected.scale_mode == "normal":
                source_factors[line["id"]] = Fraction(1)
        if draft:
            # The recipe's own fixed lines reach a batch as "fixed" selections, so another mode is the cook's.
            own = [cook_factor(req.get("id"), batch and held) for req in reqs]
            if any(value is not None for value in own):
                usual = Fraction(1) if held else multiplier
                factors = {usual if value is None else value for value in own}
                if len(factors) == 1:
                    cook_scaled.add(line["id"])
                    source_factors[line["id"]] = factors.pop()
                else:
                    split_lines.add(line["id"])
    try:
        graph_inputs = resolved_inputs(graph, scale, source_factors, omitted_sources, cook_scaled) if graph else []
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    action_labels = {a["id"]: a["label"] for a in (graph or {}).get("actions", [])}
    source_labels = {l["id"]: l["text"] for l in document.get("ingredients", [])}
    source_labels.update({o["id"]: o["label"] for a in (graph or {}).get("actions", []) for o in a["outputs"]})
    graph_inputs = [{**i, **({"resolved_quantity": None} if i["source"] == "ingredient" and i["source_id"] in split_lines else {}),
                     "omitted": i["source"] == "ingredient" and i["source_id"] in omitted_sources, "action_label": action_labels.get(i["action_id"], "Action"),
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
            details.append("Personal substitution. Verify package, yield and unit conversion evidence for this food.")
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
        resolved.append({"id": identity, "ingredient_id": line["id"], "original": line["text"],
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
    unresolved = [{"ingredient_id": line.get("id"), "text": line["text"],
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
