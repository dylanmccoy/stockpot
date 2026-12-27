"""Scale one recipe's lines and apply the cook's choices to them.

Works from a document alone: no database, stock or preferences. `cook_plan` uses it for the
planned recipe, `component_batches` for each linked batch and `meals` to check a dish's choices.
"""
from fractions import Fraction
import re
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app.engineering import allocated, resolved_inputs, share_factor
from platform_app.ingredient_models import requirements
from platform_app.measurements import convert_amount, scale_factor
from platform_app.stocked_food import in_words, state_of
from platform_app.units import unit_info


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


def states_shares(graph, inputs):
    """Whether a graph says how much each input of a line takes. A complete one then keeps those amounts."""
    return bool(graph.get("complete")) and all(
        item.get("remainder") or allocated(item, Fraction(1)) is not None for item in inputs)


def states_line(total, line, convention):
    """Whether a graph's total is still the amount that the line's foods add up to."""
    def measured(value, unit):
        known = unit_info(unit or "unit", convention)
        return (known[1], Fraction(value) * known[2]) if known else (unit.strip().casefold(), Fraction(value))
    amounts = [req["choices"][0]["amount"] for req in (line.get("interpretation") or {}).get("requirements") or []]
    if any(not amount.get("value") or amount.get("sum") for amount in amounts):
        return False
    parts = [measured(amount["value"], amount.get("unit")) for amount in amounts]
    kind, whole = measured(total["quantity"], total["unit"])
    return {part[0] for part in parts} == {kind} and sum(part[1] for part in parts) == whole


def recipe_factor(line, inputs, total, multiplier, convention):
    """How the recipe itself scales a whole line: one factor its steps share, or what their shares add up to.

    What the shares leave over, or do not say, follows the cooking scale, `multiplier`.
    """
    held = held_scale(inputs)
    if held is not None:
        return Fraction(1) if held == "fixed" else held
    whole = Fraction(total["quantity"]) if total else Fraction()
    shares = [(amount, item) for item in inputs if (amount := allocated(item, whole)) is not None]
    if (not whole or len(shares) != len(inputs) or sum(amount for amount, _ in shares) != whole
            or not states_line(total, line, convention)):
        return multiplier
    return sum((amount * share_factor(item, multiplier) for amount, item in shares), Fraction()) / whole


def scales_itself(line, inputs, total, convention):
    """Whether the recipe gives a line another factor than the cooking scale, at any size.

    A factor grows evenly with the scale, so one that equals it at two sizes always does.
    """
    return any(recipe_factor(line, inputs, total, size, convention) != size for size in (Fraction(2), Fraction(3)))


def held_by_steps(document, line, inputs):
    """Whether a line's steps give it the same amount in a batch of any size, unless the cook scales it."""
    if not inputs or any(item.get("scale_mode") not in ("fixed", "custom") for item in inputs):
        return False
    graph = document["engineering"]
    if held_scale(inputs) == "fixed":
        return states_shares(graph, inputs)
    total = next((each for each in graph["totals"] if each["ingredient_id"] == line["id"]), None)
    return recipe_factor(line, inputs, total, None, document.get("convention") or "us_customary") is not None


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
    amount = choice["amount"]["sum"][0] if choice["amount"].get("sum") else choice["amount"]
    state = in_words(state_of(choice, amount.get("unit"), food)).strip()
    if state and state.casefold() not in food.casefold().split() and not food.casefold().startswith(state.casefold() + " "):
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


def _changed_lines(document, lines, multiplier):
    """The ingredient lines a plan does more to than scale with the recipe. A line nobody read
    counts too, except at the recipe's own size."""
    changed = {line["ingredient_id"] for line in lines
               if not line["included"] or line["selection"]["substitute"]
               or line["selection"]["choice_id"] != line["choices"][0]["id"]
               or Fraction(line["scale_factor"]) != multiplier}
    if multiplier != 1:
        read = {line["ingredient_id"] for line in lines}
        changed |= {line.get("id") for line in document.get("ingredients", [])
                    if line.get("id") not in read or (line.get("interpretation") or {}).get("unresolved")}
    return changed


def _changed_results(graph, inputs, lines, held, multiplier):
    """The action results whose amounts nobody can tell, given the lines a plan changes and the
    shares with a factor of their own.

    A change reaches every result made from it. In a draft, for a line no action takes, or for an
    action that names no inputs, nobody knows what the change reaches. A result too small for its
    shares counts as changed.
    """
    actions = graph["actions"]
    made = [output for action in actions for output in action["outputs"]]
    outputs = [output["id"] for output in made]
    taken = {item["source_id"] for action in actions for item in action["inputs"] if item["source"] == "ingredient"}
    if lines - taken or (not graph["complete"] and (lines or held)):
        return outputs
    # What the shares of a source leave for its other shares moves too, though the source itself is known.
    uneven = {("ingredient", line) for line in lines} | {(item["source"], item["source_id"]) for item in held}
    changed, size = set(), None
    for output in made:
        key = ("output", output["id"])
        shares = [Fraction(item["resolved_quantity"]) for item in inputs
                  if (item["source"], item["source_id"]) == key and item["resolved_quantity"] is not None]
        if key in uneven and output.get("quantity") and sum(shares) > Fraction(output["quantity"]) * multiplier:
            changed.add(key)
    while size != len(changed):
        size = len(changed)
        for action in actions:
            keys = {(item["source"], item["source_id"]) for item in action["inputs"]}
            if keys & (uneven | changed) or (uneven and not keys):
                changed |= {("output", output["id"]) for output in action["outputs"]}
    return [output for output in outputs if ("output", output) in changed]


def resolve_plan(document, scale="1", selections=None, *, allow_inherited=False, batch=False):
    multiplier = factor(scale)
    selections = selections or {}
    convention = document.get("convention") or "us_customary"

    def cook_choice(identity):
        """The cook's selection for one food, or None."""
        if not (selected := selections.get(identity)):
            return None
        return Selection.model_validate(selected) if isinstance(selected, dict) else selected

    def cook_factor(selection):
        """The factor the cook gave one food, or None where the recipe's own scaling applies."""
        if not selection or selection.scale_mode == "normal":
            return None
        return Fraction(1) if selection.scale_mode == "fixed" else factor(selection.custom_factor)
    graph = document.get("engineering")
    drawn = recipe_inputs(document)
    totals = {total["ingredient_id"]: total for total in (graph or {}).get("totals", [])}
    # What the recipe gives each line, then the factors the steps use where that is not the cooking scale.
    line_factors, source_factors = {}, {}
    # Lines that "normal" gives the recipe's scaling and not simply the cooking scale.
    self_scaled = set()
    # Lines the cook scales, and those whose steps are unknown because their foods are scaled or left out apart.
    cook_scaled, split_lines = set(), set()
    omitted_sources, held_lines = set(), set()
    for line in document.get("ingredients", []):
        identity, inputs = line.get("id"), drawn.get(line.get("id"), [])
        chosen = [cook_choice(req.get("id")) for req in (line.get("interpretation") or {}).get("requirements") or []]
        left_out = [bool(choice and not choice.included) for choice in chosen]
        if any(left_out):
            (omitted_sources if all(left_out) else split_lines).add(identity)
        held, own = held_scale(inputs), [cook_factor(choice) for choice in chosen]
        usual = recipe_factor(line, inputs, totals.get(identity), multiplier, convention)
        if (scales_itself(line, inputs, totals.get(identity), convention)
                and not (batch and held == "fixed" and not states_shares(graph, inputs))):
            self_scaled.add(identity)
        if held == "fixed" and batch:
            # The recipe's own fixed lines reach a batch as "fixed" selections, so "normal" is the cook's.
            if not states_shares(graph, inputs):
                usual = multiplier
                own = [usual if value is None else value for value in own]
        elif held == "fixed":
            held_lines.add(identity)
        line_factors[identity] = usual
        if any(value is not None for value in own):
            factors = {usual if value is None else value for value in own}
            if len(factors) == 1:
                cook_scaled.add(identity)
                source_factors[identity] = factors.pop()
            else:
                split_lines.add(identity)
        elif held is not None:
            # The steps and the total must agree, so this comes before either is worked out.
            source_factors[identity] = usual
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
        own = cook_factor(selection)
        effective = line_factors[line["id"]] if own is None else own
        held = line["id"] in held_lines and own is None
        normalized[identity] = selection.model_dump()
        food = selection.substitute or choice_label(choice)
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
                details.append("Usable " + in_words(y["state"]) + ": " + amount_label(scale_amount(y["amount"], effective), convention,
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
                         "scale_factor": str(effective * subfactor), "recipe_scaling": line["id"] in self_scaled,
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
    # Nobody knows how much a changed recipe makes, so its results and yields have no planned amount.
    changed_lines = _changed_lines(document, resolved, multiplier)
    # The cook's own factor for a line replaces the one of every share.
    held = [i for i in graph_inputs if share_factor(i, multiplier) != multiplier
            and not (i["source"] == "ingredient" and i["source_id"] in cook_scaled)]
    changed_results = _changed_results(graph, graph_inputs, changed_lines, held, multiplier) if graph else []
    graph_inputs = [{**i, "resolved_quantity": None} if i["source"] == "output" and i["source_id"] in changed_results
                    else i for i in graph_inputs]
    return {**({"engineering_inputs": graph_inputs, "changed_results": changed_results} if graph else {}),
            "scale": scale, "yield_scale": None if changed_lines or held else scale,
            "selections": normalized, "requirements": resolved, "steps": steps,
            "adjustments": [a["description"] for a in adjustments], "unresolved": unresolved, "stock": "unknown"}
