"""Revision-owned engineering actions and allocation validation."""
from fractions import Fraction
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class GraphModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def normalize_quantity(value):
    if value is None:
        return value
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
    remainder: bool = False
    scale_mode: Literal["proportional", "fixed", "custom"] = "proportional"
    custom_factor: str | None = Field(default=None, max_length=32)
    _quantity = field_validator("quantity", "custom_factor")(normalize_quantity)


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


def normalize_graph(graph, ingredient_map, step_map):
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
    validate_graph(data, set(ingredient_map.values()), set(step_map.values()))
    return data


def validate_graph(graph, ingredients, steps):
    actions = graph["actions"]
    complete = graph["complete"]
    ids = [a["id"] for a in actions]
    outputs = [(o["id"], a["id"], o) for a in actions for o in a["outputs"]]
    output_map = {key: (owner, obj) for key, owner, obj in outputs}
    if len(set(ids)) != len(ids) or len(output_map) != len(outputs):
        raise ValueError("Duplicate action or output identity")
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
    edges = {identity: set() for identity in ids}
    allocations = {}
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
            known = key[1] in (ingredients if key[0] == "ingredient" else output_map)
            if complete and not known:
                raise ValueError("Unknown input source")
            if key[0] == "output" and key[1] in output_map:
                edges[identity].add(output_map[key[1]][0])
            if item.get("remainder") and item.get("quantity") is not None:
                raise ValueError("A remainder cannot also have a quantity")
            if item.get("scale_mode") == "custom" and not item.get("custom_factor"):
                raise ValueError("Custom scaling requires a factor")
            allocations.setdefault(key, []).append(item)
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
    for key, items in allocations.items():
        remainders = sum(bool(item.get("remainder")) for item in items)
        amounts = sum((Fraction(item["quantity"]) for item in items if item.get("quantity") is not None), Fraction())
        if remainders > 1 or (key in totals and amounts > totals[key]):
            raise ValueError("Invalid allocation or excess quantity")
        if complete and key in totals and not remainders and all(i.get("quantity") is not None for i in items) and amounts != totals[key]:
            raise ValueError("Complete allocation must match its total or include a remainder")
        if complete and len(items) > 1 and any(not i.get("remainder") and i.get("quantity") is None for i in items):
            raise ValueError("Shared allocations require quantities or an explicit remainder")
        if complete and remainders and key not in totals:
            raise ValueError("A remainder requires a known total")
        if complete and key in totals and remainders and amounts == totals[key]:
            raise ValueError("Remainder must be positive")


def resolved_inputs(graph, multiplier="1"):
    """Resolve remainders and scaling without adding internal outputs to shopping."""
    factor = Fraction(multiplier)
    totals = {("ingredient", t["ingredient_id"]): Fraction(t["quantity"]) for t in graph["totals"]}
    totals.update({("output", o["id"]): Fraction(o["quantity"]) for a in graph["actions"] for o in a["outputs"] if o.get("quantity") is not None})
    used = {}
    result = []
    for action in graph["actions"]:
        for item in action["inputs"]:
            key = (item["source"], item["source_id"])
            if item.get("remainder"):
                explicit = sum((Fraction(i["quantity"]) for a in graph["actions"] for i in a["inputs"] if (i["source"], i["source_id"]) == key and i.get("quantity") is not None), Fraction())
                amount = totals[key] - explicit if key in totals else None
            else:
                amount = Fraction(item["quantity"]) if item.get("quantity") is not None else None
            mode = item.get("scale_mode", "proportional")
            scale = 1 if mode == "fixed" else Fraction(item["custom_factor"]) if mode == "custom" else factor
            used[key] = True
            result.append({"action_id": action["id"], **item, "resolved_quantity": str(amount * scale) if amount is not None else None})
    return result
