"""Revision-owned engineering actions and allocation validation."""
from fractions import Fraction
from functools import cache
import re
from typing import Literal
from unicodedata import category

from pydantic import BaseModel, ConfigDict, Field, field_validator

from platform_app.amount_evidence import has_number
from platform_app.ingredient_models import every_requirement, needs_in
from platform_app.ingredient_parser import (INFORMAL, LINE_COUNTED, LINE_UNITS, SAYS_AMOUNT, SHORT_COUNTED, interpret, unreadable,
                                            without_notes)
from platform_app.units import unit_info


class GraphModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def normalize_quantity(value):
    if value is None:
        return value
    if not isinstance(value, str) or len(value) > 32 or not re.fullmatch(r"[0-9]+(?:\.[0-9]+|/[0-9]+)?", value):
        raise ValueError("Use a nonnegative number or fraction")
    try:
        number = Fraction(value)
    except (ValueError, ZeroDivisionError) as exc:
        raise ValueError("Use a finite nonnegative fraction") from exc
    if number < 0 or number > 10**9 or number.denominator > 10**9:
        raise ValueError("Quantity is outside the supported range")
    return str(number)


Identity = str


class Total(GraphModel):
    ingredient_id: str = Field(min_length=1, max_length=128)
    quantity: str = Field(max_length=32)
    unit: str = Field(min_length=1, max_length=40)
    _quantity = field_validator("quantity")(normalize_quantity)


class Input(GraphModel):
    source: Literal["ingredient", "output"]
    source_id: str = Field(min_length=1, max_length=128)
    quantity: str | None = Field(default=None, max_length=32)
    fraction: str | None = Field(default=None, max_length=32)
    remainder: bool = False
    scale_mode: Literal["proportional", "fixed", "custom"] = "proportional"
    custom_factor: str | None = Field(default=None, max_length=32)
    reference: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,12}$")
    _quantity = field_validator("quantity", "custom_factor", "fraction")(normalize_quantity)


class Output(GraphModel):
    id: str = Field(min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=300)
    quantity: str | None = Field(default=None, max_length=32)
    unit: str | None = Field(default=None, max_length=40)
    reference: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,12}$")
    _quantity = field_validator("quantity")(normalize_quantity)


class Action(GraphModel):
    id: str = Field(min_length=1, max_length=128)
    step_id: str = Field(min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=100)
    prerequisites: list[str] = Field(default_factory=list, max_length=500)
    inputs: list[Input] = Field(default_factory=list, max_length=500)
    outputs: list[Output] = Field(default_factory=list, max_length=500)
    equipment: str | None = Field(default=None, max_length=300)
    temperature: str | None = Field(default=None, max_length=100)
    active_minutes: str | None = Field(default=None, max_length=32)
    passive_minutes: str | None = Field(default=None, max_length=32)
    cue: str | None = Field(default=None, max_length=400)
    optional: bool = False
    _duration = field_validator("active_minutes", "passive_minutes")(normalize_quantity)


class Engineering(GraphModel):
    complete: bool = False
    totals: list[Total] = Field(default_factory=list, max_length=500)
    actions: list[Action] = Field(default_factory=list, max_length=500)


def normalize_graph(graph, ingredient_map, step_map, document=None):
    if graph is None:
        return None
    data = graph.model_dump(exclude_none=True)
    for total in data["totals"]:
        total["ingredient_id"] = ingredient_map.get(total["ingredient_id"], total["ingredient_id"])
    for action in data["actions"]:
        action["step_id"] = step_map.get(action["step_id"], action["step_id"])
        for item in action["inputs"]:
            if item["source"] == "ingredient":
                item["source_id"] = ingredient_map.get(item["source_id"], item["source_id"])
    validate_graph(data, set(ingredient_map.values()), set(step_map.values()), document)
    return data


def fits_unfinished(graph, ingredient_map, step_map, document):
    """Whether a graph that `normalize_graph` refused could be saved once it is marked unfinished."""
    try:
        normalize_graph(graph.model_copy(update={"complete": False}), ingredient_map, step_map, document)
    except ValueError:
        return False
    return True


def stated_requirements(text):
    """What a line that nobody read asks for, or nothing when any of its wording is unread.

    Notes after a dash or a star, and examples, are left out unless they may add to the amount. Rules from before took them
    for a part of the name, so a diagram could be finished with them.
    """
    reading = interpret(text)
    if reading.unresolved and len(reading.requirements) == 1:
        reading = interpret(without_notes(text))
    return [] if reading.unresolved else needs_in(reading.model_dump())


def check_total(total, line, convention):
    """Refuse a declared total that the line's reading, or its wording when nobody read it, does not say."""
    convention = convention or "us_customary"
    interpretation = line.get("interpretation") or {}
    if interpretation.get("automatic"):
        interpretation = {}  # Matching foods must never decide whether a graph can be saved.
    if line.get("unresolved") or interpretation.get("needs_review") or (
        interpretation.get("source_text") and interpretation["source_text"] != line.get("text")
    ):
        raise ValueError("Review the changed ingredient before completing its allocation")
    requirements = needs_in(interpretation)
    if not requirements and line.get("text"):
        requirements = stated_requirements(line["text"])
    if len(requirements) > 1:
        raise ValueError("A total cannot represent multiple ingredient requirements")
    if not requirements:
        raise ValueError("Review the ingredient amount before declaring a total")
    for choice in requirements[0]["choices"]:
        amount = choice["amount"]
        if not amount.get("value") or amount.get("sum"):
            raise ValueError("Engineering total needs an exact ingredient amount")
        a, b = unit_info(amount.get("unit"), convention), unit_info(total["unit"], convention)
        if not a or not b or a[1] != b[1] or Fraction(amount["value"]) * a[2] != Fraction(total["quantity"]) * b[2]:
            raise ValueError("Engineering total disagrees with ingredient amount or unit")


def states_no_amount(line):
    """Whether a line proves that the recipe gives no amount of it, as in "salt" or "olive oil, to taste".

    Steps can share such a food without saying how much each takes. The parser reads many counted lines as
    unspecified, such as "dozen eggs", so the words themselves must hold no number and no measure either.
    """
    text = line.get("text") or ""
    reading = line.get("interpretation") or {}
    if reading.get("automatic"):
        reading = {}  # As in `check_total`.
    if line.get("unresolved") or reading.get("needs_review") or reading.get("source_text") not in (None, text):
        return False
    # `has_number` does not know every sign for one, such as "Ⅳ".
    if any(category(sign).startswith("N") for sign in text):
        return False
    if unreadable(text) or has_number(text) or SAYS_AMOUNT.search(text.casefold()) or _measures().search(text):
        return False
    if not needs_in(reading):
        reading = interpret(text).model_dump()
    needs = needs_in(reading)
    return bool(needs) and not reading.get("needs_review") and not any(
        choice["amount"].get("kind", "measured") == "measured" or choice.get("package") or choice.get("additional")
        or choice.get("equivalents") for need in needs for choice in need["choices"])


# Measures and counts that the parser does not read.
_OTHER_MEASURES = frozenset("""both bowlful capful cc centiliter centilitre cl cube cupful deciliter decilitre
                               dessertspoonful dl fillet fistful glassful grm inch kilo ladle lt ltr mugful pack
                               pair part pat pkt pouch single spoon spoonful t tablespoonful tbl tbls tblsp tbspn
                               teasp teaspoonful thumb tin trio tube wedge""".split())


def measure_words():
    """Every word that measures or counts a food, and the "of" that may follow one, as in "pat of butter"."""
    # "Bay leaves" is the food itself.
    return {*LINE_UNITS, *LINE_COUNTED, *LINE_COUNTED.values(), *SHORT_COUNTED, *INFORMAL, *_OTHER_MEASURES,
            "of"} - {"leaf", "leaves"}


@cache
def _measures():
    words = "|".join(sorted(map(re.escape, measure_words()), key=len, reverse=True))
    # A "T-bone steak" has no tablespoon in it.
    return re.compile(rf"(?<![\w'’])(?!t-)(?:{words})(?:e?s)?(?!\w)", re.I)


def validate_graph(graph, ingredients, steps, document=None):
    actions = graph["actions"]
    complete = graph["complete"]
    if sum(1 + len(a["inputs"]) + len(a["outputs"]) + len(a["prerequisites"]) for a in actions) > 5000:
        raise ValueError("Engineering graph exceeds 5000 actions and links")
    ids = [a["id"] for a in actions]
    outputs = [(o["id"], a["id"], o) for a in actions for o in a["outputs"]]
    output_map = {key: (owner, obj) for key, owner, obj in outputs}
    graph_ids = ids + [key for key, _, _ in outputs]
    other_ids = set(ingredients) | set(steps)
    if document:
        for field in ("ingredient_groups", "instruction_groups"):
            other_ids.update(g["id"] for g in document.get(field, []))
        for _, req in every_requirement(document):
            if req.get("id"):
                other_ids.add(req["id"])
            other_ids.update(c["id"] for c in req["choices"] if c.get("id"))
    if len(set(graph_ids)) != len(graph_ids) or set(graph_ids) & other_ids:
        raise ValueError("Duplicate document identity")
    references = [o["reference"] for _, _, o in outputs if o.get("reference")]
    if len(set(references)) != len(references):
        raise ValueError("Duplicate inline reference")
    totals = {}
    for total in graph["totals"]:
        key = ("ingredient", total["ingredient_id"])
        if key in totals:
            raise ValueError("Duplicate ingredient total")
        if complete and key[1] not in ingredients:
            raise ValueError("Unknown ingredient total")
        totals[key] = Fraction(total["quantity"])
    for key, (_, output) in output_map.items():
        if output.get("quantity") is not None:
            totals[("output", key)] = Fraction(output["quantity"])
    if complete and document:
        convention = document.get("convention") or "us_customary"
        lines = {l["id"]: l for l in document.get("ingredients", [])}
        for total in graph["totals"]:
            check_total(total, lines.get(total["ingredient_id"], {}), convention)
    order = {line["id"]: n for n, line in enumerate((document or {}).get("steps", []))}
    action_order = {a["id"]: n for n, a in enumerate(actions)}
    step_for = {a["id"]: a["step_id"] for a in actions}
    edges = {identity: set() for identity in ids}
    allocations = {}
    reference_sources = {}
    source_references = {}
    step_text = {line["id"]: line["text"] for line in (document or {}).get("steps", [])}

    def register_reference(key, ref, step):
        if not ref:
            return
        if complete and document and "[" + ref + "]" not in step_text.get(step, ""):
            raise ValueError("Inline reference is missing from its prose step")
        if ref in reference_sources and reference_sources[ref] != key:
            raise ValueError("Inline reference belongs to another source")
        if key in source_references and source_references[key] != ref:
            raise ValueError("A source must use one inline reference")
        reference_sources[ref], source_references[key] = key, ref

    for action in actions:
        for output in action["outputs"]:
            register_reference(("output", output["id"]), output.get("reference"), action["step_id"])
    for action in actions:
        identity = action["id"]
        if complete and action["step_id"] not in steps:
            raise ValueError("Unknown prose step")
        for prior in action["prerequisites"]:
            if prior not in edges:
                if complete:
                    raise ValueError("Unknown prerequisite")
            else:
                edges[identity].add(prior)
        for item in action["inputs"]:
            key = (item["source"], item["source_id"])
            register_reference(key, item.get("reference"), action["step_id"])
            known = key[1] in (ingredients if key[0] == "ingredient" else output_map)
            if complete and not known:
                raise ValueError("Unknown input source")
            if complete and key[0] == "ingredient" and key not in totals and (
                item.get("quantity") is not None or item.get("fraction") is not None or item.get("remainder")
            ):
                raise ValueError("Measured ingredient allocation requires a declared total")
            if key[0] == "output" and key[1] in output_map:
                edges[identity].add(output_map[key[1]][0])
            if sum((bool(item.get("remainder")), item.get("quantity") is not None, item.get("fraction") is not None)) > 1:
                raise ValueError("Choose a quantity, fraction or remainder")
            if item.get("fraction") is not None and (Fraction(item["fraction"]) > 1 or key not in totals):
                raise ValueError("A fraction requires a known total and must be at most one")
            if item.get("scale_mode") == "custom" and not item.get("custom_factor"):
                raise ValueError("Custom scaling requires a factor")
            allocations.setdefault(key, []).append(item)
    if complete and order:
        for action, priors in edges.items():
            for prior in priors:
                a, b = order.get(step_for[prior]), order.get(step_for[action])
                if a is not None and b is not None and (a > b or (a == b and action_order[prior] > action_order[action])):
                    raise ValueError("Prose order violates an action dependency")
    visiting, visited = set(), set()

    def visit(identity):
        if identity in visiting:
            raise ValueError("Action dependency cycle")
        if identity in visited:
            return
        visiting.add(identity)
        for prior in edges[identity]:
            visit(prior)
        visiting.remove(identity)
        visited.add(identity)

    for identity in ids:
        visit(identity)
    own_lines = {line["id"]: line for line in (document or {}).get("ingredients", [])}
    for key, items in allocations.items():
        remainders = sum(bool(item.get("remainder")) for item in items)
        amounts = sum((Fraction(item["quantity"]) if item.get("quantity") is not None else
                       Fraction(item["fraction"]) * totals.get(key, Fraction()) if item.get("fraction") is not None else
                       Fraction() for item in items), Fraction())
        if complete and (remainders > 1 or (key in totals and amounts > totals[key])):
            raise ValueError("Invalid allocation or excess quantity")
        if complete and key in totals and not remainders and all(i.get("quantity") is not None or i.get("fraction") is not None for i in items) and amounts != totals[key]:
            raise ValueError("Complete allocation must match its total or include a remainder")
        if complete and len(items) > 1 and any(not i.get("remainder") and i.get("quantity") is None and i.get("fraction") is None for i in items) and not (
                key[0] == "ingredient" and key not in totals and states_no_amount(own_lines.get(key[1], {}))):
            raise ValueError("Shared allocations require quantities or an explicit remainder")
        if complete and remainders and key not in totals:
            raise ValueError("A remainder requires a known total")
        if complete and key in totals and remainders and amounts == totals[key]:
            raise ValueError("Remainder must be positive")
        if complete and key in totals and remainders:
            # A custom share ignores the recipe's scale, so it can outgrow the total before anyone scales.
            planned = sum((amount * Fraction(item["custom_factor"] if item.get("scale_mode") == "custom" else 1)
                           for item in items if (amount := allocated(item, totals[key])) is not None), Fraction())
            if planned > totals[key]:
                raise ValueError("Custom scaling uses more than the total, so nothing is left for the remainder")


def allocated(item, total):
    """The amount a share names before scaling, or None for a remainder or an unmeasured share."""
    if item.get("quantity") is not None:
        return Fraction(item["quantity"])
    return Fraction(item["fraction"]) * total if item.get("fraction") is not None else None


def share_factor(item, usual):
    """The factor of one share. `usual` applies where the share has none of its own."""
    mode = item.get("scale_mode", "proportional")
    return usual if mode == "proportional" else Fraction(1 if mode == "fixed" else item["custom_factor"])


def resolved_inputs(graph, multiplier="1", source_factors=None, omitted_sources=None, cook_scaled=()):
    """Resolve allocations against scaled totals, preserving fixed and custom portions.

    The factor of a `cook_scaled` line is the cook's own, so it replaces the scaling of every share.
    """
    factor = Fraction(multiplier)
    source_factors = source_factors or {}
    omitted_sources = omitted_sources or set()

    def applied(item):
        if item["source"] != "ingredient":
            return share_factor(item, factor)
        usual = source_factors.get(item["source_id"], factor)
        return usual if item["source_id"] in cook_scaled else share_factor(item, usual)

    totals = {("ingredient", t["ingredient_id"]): Fraction(t["quantity"]) * source_factors.get(t["ingredient_id"], factor) for t in graph["totals"]}
    totals.update({("output", o["id"]): Fraction(o["quantity"]) * factor
                   for a in graph["actions"] for o in a["outputs"] if o.get("quantity") is not None})
    original_totals = {("ingredient", t["ingredient_id"]): Fraction(t["quantity"]) for t in graph["totals"]}
    original_totals.update({("output", o["id"]): Fraction(o["quantity"]) for a in graph["actions"]
                            for o in a["outputs"] if o.get("quantity") is not None})
    explicit = {}
    remainder_counts = {}
    for action in graph["actions"]:
        for item in action["inputs"]:
            if item.get("remainder"):
                key = (item["source"], item["source_id"])
                remainder_counts[key] = remainder_counts.get(key, 0) + 1
    result = []
    for action in graph["actions"]:
        for item in action["inputs"]:
            key = (item["source"], item["source_id"])
            if item.get("remainder"):
                continue
            amount = (Fraction(item["quantity"]) if item.get("quantity") is not None else
                      Fraction(item["fraction"]) * original_totals[key] if item.get("fraction") is not None and key in original_totals else None)
            if amount is not None:
                explicit[key] = explicit.get(key, Fraction()) + amount * applied(item)
    for action in graph["actions"]:
        for item in action["inputs"]:
            key = (item["source"], item["source_id"])
            if key[0] == "ingredient" and key[1] in omitted_sources:
                result.append({"action_id": action["id"], **item, "resolved_quantity": None})
                continue
            if item.get("remainder"):
                amount = totals[key] - explicit.get(key, Fraction()) if key in totals else None
                if amount is not None and amount < 0:
                    if graph["complete"]:
                        raise ValueError("Scaled allocations exceed the total")
                    amount = None
                if not graph["complete"] and remainder_counts.get(key, 0) > 1:
                    amount = None
            else:
                amount = (Fraction(item["quantity"]) if item.get("quantity") is not None else
                          Fraction(item["fraction"]) * original_totals[key] if item.get("fraction") is not None and key in original_totals else None)
                amount = amount * applied(item) if amount is not None else None
            result.append({"action_id": action["id"], **item, "resolved_quantity": str(amount) if amount is not None else None})
    return result
