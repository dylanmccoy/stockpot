"""Expand a cooking plan's linked recipes into one batch per compatible group of uses.

Every path through the links is one use. Uses that reach the same revision and
output with the same choices share a batch, so its fixed inputs count once.
Reads only: cook_plan owns the request, the stored choices and every write.
"""
from dataclasses import dataclass, field
from fractions import Fraction
import hashlib
import json

from fastapi import HTTPException

from platform_app import components
from platform_app.catalog import visible
from platform_app.database import one
from platform_app.measurement_evidence import choice_conversion, list_evidence
from platform_app.measurements import unit_info
from platform_app.persistence import encode

MAX_PATHS = 1000
MAX_DEPTH = 20
MAX_SCALE = 1000
# Python refuses to write an integer past 4300 digits. This keeps a summed fraction well inside that.
MAX_BITS = 4000
BASE_UNITS = {"mass": "g", "volume": "ml", "count": "unit"}


class _TooManyPaths(Exception):
    pass


@dataclass(eq=False)
class _Use:
    """One path from the plan's recipe to a linked child."""

    path: tuple
    entry: dict
    revision_id: str | None
    output_id: str | None
    choice: dict
    flags: list = field(default_factory=list)
    reviewed: dict | None = None
    current: dict | None = None
    document: dict | None = None
    output: dict | None = None
    # Demand on the child, in its yield unit, for one whole parent batch.
    need: Fraction | None = None
    selections: dict = field(default_factory=dict)
    factors: dict = field(default_factory=dict)
    pending: set = field(default_factory=set)
    children: list = field(default_factory=list)
    key: str = ""
    height: int = 0
    # Set once the parent batch is known to expand.
    share: Fraction | None = None
    demand: Fraction | None = None
    batch_id: str | None = None

    @property
    def blocked(self):
        return bool(set(self.flags) - {"incompatible"})


class _Household:
    """Cached, household-scoped reads for one expansion."""

    def __init__(self, connection, actor):
        self.connection, self.actor = connection, actor
        self._documents, self._states, self._records = {}, {}, None

    def document(self, recipe_id, revision_id):
        if (recipe_id, revision_id) not in self._documents:
            row = one(self.connection, """SELECT v.document FROM revisions v JOIN recipes r ON r.id = v.recipe_id
                WHERE v.id = :revision AND r.id = :recipe AND r.household_id = :household""",
                revision=revision_id, recipe=recipe_id, household=self.actor["household_id"])
            self._documents[(recipe_id, revision_id)] = json.loads(row["document"]) if row else None
        return self._documents[(recipe_id, revision_id)]

    def head(self, recipe_id):
        return one(self.connection, "SELECT head_id FROM recipes WHERE id = :id AND household_id = :household",
                   id=recipe_id, household=self.actor["household_id"])["head_id"]

    def state(self, recipe_id, revision_id, output_id):
        """E04A1's flags and snapshots for one reviewed pin."""
        key = (recipe_id, revision_id, output_id)
        if key not in self._states:
            question = components.LinkQuestion(recipe_id=recipe_id, revision_id=revision_id, output_id=output_id)
            state = components.review(self.connection, self.actor["household_id"], [question])[0]
            for side in ("reviewed", "current"):
                if state[side]:
                    state[side] = {name: state[side][name] for name in ("revision_id", "number", "title", "output")}
            self._states[key] = state
        return self._states[key]

    def demand(self, parent, entry, child, output, context):
        """The use's amount in the output's yield unit, or None without exact evidence."""
        amount = Fraction(entry["amount"])
        convention = child.get("convention") or "us_customary"
        unit = output["yield"]["unit"]
        source = unit_info(entry["unit"], parent.get("convention") or "us_customary")
        target = unit_info(unit, convention)
        if source and target and source[1] == target[1]:
            return amount * source[2] / target[2]
        if not source and not target and components._kind(entry["unit"]) == components._kind(unit):
            return amount
        # Only the output's linked food carries evidence. A label never does.
        if not output.get("food_id"):
            return None
        food = visible(self.connection, "foods", output["food_id"], self.actor["household_id"])
        if self._records is None:
            self._records = list_evidence(self.connection, self.actor)
        measured = ({"value": str(amount * source[2]), "unit": BASE_UNITS[source[1]]} if source
                    else {"value": str(amount), "unit": entry["unit"]})
        result = choice_conversion({"food": food["name"], "food_id": food["id"], "form_constraint": food["form"],
                                    "amount": measured}, unit, convention, self._records, context=context)
        if result["status"] != "exact" or not result["amount"].get("value"):
            return None
        return Fraction(result["amount"]["value"])


def _recipe_inputs(document):
    """The graph inputs that draw on each ingredient line."""
    found = {}
    for action in (document.get("engineering") or {}).get("actions", []):
        for item in action.get("inputs", []):
            if item["source"] == "ingredient":
                found.setdefault(item["source_id"], []).append(item)
    return found


def _fixed_without_amount(inputs):
    return bool(inputs) and all(
        item.get("scale_mode") == "fixed" and item.get("quantity") is None and item.get("fraction") is None
        and not item.get("remainder") for item in inputs)


def _held(inputs):
    """The scaling every graph input of a line shares: "fixed", the recipe's own factor, or None."""
    modes = {(item.get("scale_mode"), item.get("custom_factor") if item.get("scale_mode") == "custom" else None)
             for item in inputs}
    mode, value = modes.pop() if len(modes) == 1 else (None, None)
    return Fraction(value) if mode == "custom" else "fixed" if mode == "fixed" else None


def _digest(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


def _selections(document, chosen):
    """The selections to plan a batch with, the factors its recipe sets, the lines awaiting review and a key."""
    from platform_app.cook_plan import Selection, factor, requirements
    inputs = _recipe_inputs(document)
    planned, factors, pending, key = dict(chosen), {}, set(), []
    for line, requirement in requirements(document):
        identity, used = requirement["id"], inputs.get(line["id"], [])
        held, named = _held(used), identity in chosen
        selection = (Selection.model_validate(chosen[identity]) if named
                     else Selection(choice_id=requirement["choices"][0]["id"]))
        if isinstance(held, Fraction):
            factors[identity] = held
            selection = selection.model_copy(update={"scale_mode": "normal", "custom_factor": "1"})
        elif held == "fixed" and not named:
            selection = selection.model_copy(update={"scale_mode": "fixed"})
        if held is not None:
            planned[identity] = selection.model_dump()
        if not named and any(item.get("scale_mode") == "custom" for item in used):
            pending.add(identity)
        key.append([identity, selection.choice_id, selection.included, selection.stock_food_id,
                    selection.substitute, str(factor(selection.substitution_factor)), selection.scale_mode,
                    str(factor(selection.custom_factor)) if selection.scale_mode == "custom" else None,
                    selection.measurement_context, identity in pending])
    return planned, factors, pending, sorted(key)


def _walk(household, ancestors, document, prefix, choices, found):
    """Every use under this revision. A blocked use is listed and not followed."""
    uses = []
    for entry in document.get("components", []):
        path = (*prefix, entry["id"])
        found.append(path)
        if len(found) > MAX_PATHS or len(path) > MAX_DEPTH:
            raise _TooManyPaths
        choice = choices.get(path, {})
        use = _Use(path=path, entry=entry, choice=choice,
                   revision_id=choice.get("revision_id") or entry.get("revision_id"),
                   output_id=choice.get("output_id") or entry.get("output_id"))
        uses.append(use)
        child = entry.get("recipe_id")
        if not child:
            use.flags = ["unlinked"]
        else:
            _inspect(household, use, document, ancestors)
        separate = bool(choice.get("separate"))
        if use.blocked:
            use.key = _digest([path[-1], child, use.revision_id, use.output_id, separate])
            continue
        use.children = _walk(household, [*ancestors, child], use.document, path, choices, found)
        use.selections, use.factors, use.pending, selected = _selections(use.document, choice.get("selections") or {})
        use.height = 1 + max((below.height for below in use.children), default=0)
        # Each child key is a digest, so the text does not double at every level.
        use.key = _digest([child, use.revision_id, use.output_id, selected,
                           sorted([below.path[-1], bool(below.choice.get("separate")), below.key]
                                  for below in use.children)])
    return uses


def _inspect(household, use, parent, ancestors):
    """Flag one linked use and work out what it asks of the child."""
    child = use.entry["recipe_id"]
    state = household.state(child, use.revision_id, use.output_id)
    use.reviewed, use.current = state["reviewed"], state["current"]
    # E04A1 compares units only. Evidence can still convert them, so decide that here.
    use.flags = [flag for flag in state["flags"] if flag != "incompatible"]
    if child in ancestors:
        use.flags.append("cycle")
    if "missing" in use.flags:
        return
    latest = use.current["output"]
    context = use.choice.get("measurement_context") or ""
    if latest and latest.get("yield") and not Fraction(latest["yield"]["amount"]):
        # A save refuses a zero yield. Never divide by one that got in another way.
        use.flags.append("unknown_yield")
    elif latest and latest.get("yield"):
        head = household.document(child, use.current["revision_id"])
        need = household.demand(parent, use.entry, head, latest, context)
        if need is None:
            use.flags.append("incompatible")
    if not use.blocked:
        use.document = household.document(child, use.revision_id)
        use.output, use.need = latest, need


def _flatten(uses):
    for use in uses:
        yield use
        yield from _flatten(use.children)


def _batch(recipe_id, members):
    """One batch of one child, for every live use that shares it, in the recipe's own order."""
    from platform_app.cook_plan import resolve_plan
    first = members[0]
    batch_id = _digest(["batch-1", recipe_id, first.key, sorted(list(use.path) for use in members)])
    measure = first.output["yield"]
    amount = Fraction(measure["amount"])
    for use in members:
        use.batch_id = batch_id
        use.demand = None if use.need is None else use.need * use.share
    total = scale = problem = None
    inputs, unresolved = [], []
    if any(use.demand is None for use in members):
        problem = "incompatible"
    else:
        total = sum((use.demand for use in members), Fraction())
        scale = total / amount
        # Size first: a batch over the limit is still written out, so it must be writable.
        if any(part.bit_length() > MAX_BITS for exact in (total, scale)
               for part in (exact.numerator, exact.denominator)):
            problem, total, scale = "scale_limit", None, None
        elif scale > MAX_SCALE:
            problem = "scale_limit"
        else:
            try:
                planned = resolve_plan(first.document, str(scale), first.selections,
                                       recipe_factors=first.factors)
            except HTTPException:
                problem = "scale_conflict"
    if not problem:
        unresolved = planned["unresolved"]
        lines = _recipe_inputs(first.document)
        graph = first.document.get("engineering") or {}
        for requirement in planned["requirements"]:
            used = lines.get(requirement["line_id"], [])
            pending = requirement["id"] in first.pending
            shown = {name: requirement[name] for name in ("amount", "display", "estimated", "scale_factor")}
            inputs.append({
                "requirement_id": requirement["id"], "line_id": requirement["line_id"],
                "original": requirement["original"], "food": requirement["food"],
                "food_id": requirement["choice"].get("food_id"), "included": requirement["included"],
                "optional": requirement["optional"], "selection": requirement["selection"],
                # A custom factor of the whole line always applies. Otherwise an incomplete graph only
                # changes the amount through a fixed line without one.
                "set_by_recipe": requirement["id"] in first.factors or (
                    bool(used) and all(i.get("scale_mode") in ("fixed", "custom") for i in used)
                    and bool(graph.get("complete") or _fixed_without_amount(used))),
                "pending": "custom_scale" if pending else None,
                "proposed": shown if pending else None,
                **({name: None for name in shown} if pending else shown)})
        for use in members:
            for below in use.children:
                below.share = use.demand / amount
    return {"batch_id": batch_id, "recipe_id": first.entry["recipe_id"], "revision_id": first.revision_id,
            "output_id": first.output_id, "title": first.reviewed["title"], "output_label": first.output["label"],
            "paths": [list(use.path) for use in members], "use_ids": [use.path[-1] for use in members],
            "total": None if total is None else str(total), "unit": measure["unit"], "yield": measure,
            "scale": None if scale is None else str(scale), "problem": problem,
            "inputs": inputs, "unresolved": unresolved}


def _view(use):
    known = use.demand is not None
    return {"path": list(use.path), "label": use.entry["label"], "recipe_id": use.entry.get("recipe_id"),
            "title": use.reviewed["title"] if use.reviewed else None,
            "pinned_revision_id": use.entry.get("revision_id"), "revision_id": use.revision_id,
            "output_id": use.output_id, "amount": use.entry["amount"], "unit": use.entry["unit"],
            "demand": str(use.demand) if known else None,
            "demand_unit": use.output["yield"]["unit"] if known else None,
            "separate": bool(use.choice.get("separate")), "flags": use.flags,
            "reviewed": use.reviewed, "current": use.current, "batch_id": use.batch_id}


def expand(connection, actor, recipe_id, document, scale, choices):
    """The plan's linked uses and batches for `choices`, as a response fragment.

    `choices` are stored or checked component choices. `scale` is the plan's scale.
    """
    ordered = sorted(choices, key=lambda choice: choice["path"])
    result = {"component_choices": ordered, "uses": [], "batches": [],
              "expansion": {"complete": True, "problem": None}}
    household = _Household(connection, actor)
    try:
        roots = _walk(household, [recipe_id], document, (), {tuple(c["path"]): c for c in ordered}, [])
    except _TooManyPaths:
        result["expansion"] = {"complete": False, "problem": "too_many_paths"}
        return result
    everything = list(_flatten(roots))
    groups = {}
    for use in everything:
        if not use.blocked:
            alone = list(use.path) if use.choice.get("separate") else None
            groups.setdefault(encode([use.key, alone]), []).append(use)
    for use in roots:
        use.share = Fraction(scale)
    batches = []
    # A parent is always taller than what it links, so its batches settle first.
    for group in sorted(groups.values(), key=lambda g: -g[0].height):
        members = [use for use in group if use.share is not None]
        if members:
            batches.append(_batch(recipe_id, members))
    order = {use.path: index for index, use in enumerate(everything)}
    result["batches"] = sorted(batches, key=lambda b: min(order[tuple(path)] for path in b["paths"]))
    result["uses"] = [_view(use) for use in everything if use.share is not None]
    result["expansion"]["complete"] = not (
        any(use["flags"] for use in result["uses"])
        or any(b["problem"] or b["unresolved"] or any(i["pending"] for i in b["inputs"]) for b in batches))
    return result


def _target(household, document, path, choices):
    """The authored use at the end of a path, following the chosen revisions."""
    from_document = document
    for depth, identity in enumerate(path, 1):
        entry = next((e for e in from_document.get("components", []) if e["id"] == identity), None)
        if entry is None:
            raise HTTPException(422, "Unknown component path")
        if not entry.get("recipe_id"):
            raise HTTPException(422, "That use has no linked recipe")
        choice = choices.get(path[:depth])
        revision = choice["revision_id"] if choice else entry["revision_id"]
        from_document = household.document(entry["recipe_id"], revision)
        if from_document is None:
            raise HTTPException(404, "Linked revision not found")
    return entry, from_document


def check_choices(connection, actor, document, choices, confirmed=None):
    """Refuse choices that do not fit the recipe's links.

    Pass the stored choices as `confirmed` when saving. A revision that is
    neither already pinned nor the child's current one then returns 409.
    """
    from platform_app.cook_plan import resolve_plan
    household = _Household(connection, actor)
    by_path = {tuple(choice["path"]): choice for choice in choices}
    if len(by_path) != len(choices):
        raise HTTPException(422, "Choose each component path once")
    stored = {tuple(choice["path"]): choice["revision_id"] for choice in confirmed or []}
    moved = []
    for path, choice in sorted(by_path.items()):
        entry, child = _target(household, document, path, by_path)
        if not any(o["id"] == choice["output_id"] for o in child.get("outputs", [])):
            raise HTTPException(422, "The chosen output is not part of that revision")
        # The graph only moves amounts. Selections are valid or not without it.
        resolve_plan({**child, "engineering": None}, "1", choice["selections"])
        for selection in choice["selections"].values():
            if selection["stock_food_id"]:
                visible(connection, "foods", selection["stock_food_id"], actor["household_id"])
        if confirmed is not None and choice["revision_id"] not in (
                stored.get(path), entry["revision_id"], household.head(entry["recipe_id"])):
            moved.append(list(path))
    if moved:
        raise HTTPException(409, {"message": "A linked recipe changed again. Preview and review it.",
                                  "paths": moved})


def deliberate_choices(connection, actor, document, choices):
    """The choices that differ from the recipe's own links, by path."""
    household = _Household(connection, actor)
    by_path = {tuple(choice["path"]): choice for choice in choices}
    changed = {}
    for path, choice in by_path.items():
        entry, _ = _target(household, document, path, by_path)
        if (choice["revision_id"], choice["output_id"]) != (entry["revision_id"], entry["output_id"]) or (
                choice["separate"] or choice["selections"] or choice["measurement_context"]):
            changed[path] = choice
    return changed
