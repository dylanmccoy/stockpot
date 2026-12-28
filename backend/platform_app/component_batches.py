"""Expand the linked recipes of a cooking plan, or of every dish in a meal, into batches.

Every path through the links is one use. Uses of one recipe that reach the same revision and
output with the same choices share a batch, so its fixed inputs count once. Dishes of a meal
keep their batches apart and share one shelf of prepared stock.
Reads only: cook_plan and meals own the requests, the stored choices and every write.
"""
from copy import copy
from dataclasses import dataclass, field
from fractions import Fraction
from functools import cached_property
import hashlib
import json
from typing import Any

from fastapi import HTTPException

from platform_app import components, food_redirects, preferences, prepared_stock, stock_check
from platform_app.catalog import visible
from platform_app.catalog_values import key as catalog_key
from platform_app.ingredient_models import requirements
from platform_app.measurement_evidence import choice_conversion, food_of_scope, food_scope, usable_evidence
from platform_app.measurements import unit_info
from platform_app.persistence import encode, execute
from platform_app.questions import Asked
from platform_app.plan_lines import Selection, factor, held_by_steps, held_scale, recipe_inputs, resolve_plan
from platform_app.stale import stale_edit

MAX_PATHS = 1000
MAX_DEPTH = 20
MAX_SCALE = 1000
# Python refuses to write an integer past 4300 digits. This keeps a summed fraction well inside that.
MAX_BITS = 4000
BASE_UNITS = {"mass": "g", "volume": "ml", "count": "unit"}


class _TooManyPaths(Exception):
    pass


@dataclass(frozen=True)
class Root:
    """A recipe to expand at one scale: a cooking plan's own, or one dish of a meal."""

    recipe_id: str
    document: dict
    scale: Fraction
    choices: list
    # The dish this is. It joins every batch ID, so two dishes of one recipe never share one.
    dish_id: str | None = None


@dataclass(eq=False)
class Batch:
    """One batch as a response shows it, with what its ingredients were planned from."""

    document: dict
    selections: dict
    pending: set
    # The planned lines, or None when the batch has a problem.
    planned: dict | None
    view: dict = field(default_factory=dict)

    def plan_again(self, selections):
        """The same batch with other alternatives. Its scale stays."""
        return resolve_plan(self.document, self.view["scale"], selections, allow_inherited=True, batch=True)


@dataclass(eq=False)
class Expansion:
    """One root's linked uses and batches, and the shopping rows for what they buy."""

    result: dict
    batches: list = field(default_factory=list)
    purchases: list = field(default_factory=list)


@dataclass(eq=False)
class _Use:
    """One path from a root recipe to a linked child."""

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
    pending: set = field(default_factory=set)
    children: list = field(default_factory=list)
    key: str = ""
    height: int = 0
    # Set once the parent batch is known to expand.
    share: Fraction | None = None
    demand: Fraction | None = None
    batch_id: str | None = None
    # The document holding this use, the labels down to it and where its portion comes from.
    parent: dict = field(default_factory=dict)
    name: str = ""
    supply: prepared_stock.Supply | None = None
    # Which root it belongs to, by position.
    root: int = 0

    @property
    def blocked(self):
        return bool(set(self.flags) - {"incompatible"})


# What a household knows of a food that it never heard of: nothing in stock, no redirect and no unit to count it in.
_UNKNOWN_FOOD = stock_check.KnownFood(), None, None


class Household:
    """Cached, household-scoped reads for one or many plans. Recipes come with the foods they stand for now.

    A batch's ID is hashed from the cook's picks, so those keep the food IDs they were sent with. After `read_all`
    no plan queries for a link, a food or stock.
    """

    def __init__(self, connection, actor):
        self.connection, self.actor = connection, actor
        self.redirects = food_redirects.saved(connection, actor["household_id"])
        self._documents, self._states = {}, {}
        # Every recipe and the revisions that a link can reach, once `read_all` has loaded them.
        self._recipes: Any = None
        self._revisions: Any = {}

    @cached_property
    def stocked(self):
        return stock_check.load(self.connection, self.actor)

    @cached_property
    def counted_in(self):
        """The unit this household counts each food in, by the food and its state."""
        return {(entry["food_key"], catalog_key(entry["state"])): entry["unit"]
                for entry in preferences.accounting_units(self.connection, self.actor) if entry["basis"] == "consumption"}

    @cached_property
    def records(self):
        return usable_evidence(self.connection, self.actor)

    def without(self, taken):
        """The same household with what is left once these amounts are gone, by balance. This one keeps its stock."""
        other = copy(self)
        other.stocked = self.stocked.less(taken)
        return other

    def read_all(self, chosen=()):
        """Load every recipe, its current revision and each revision that a current one links. Always the same queries.

        `chosen` names other revisions, such as those of a saved meal. They come with every revision below them.
        """
        owner = {"household": self.actor["household_id"], "chosen": encode([*chosen])}
        self._recipes = {row["id"]: row for row in execute(
            self.connection, "SELECT id, head_id, archived FROM recipes WHERE household_id = :household",
            household=self.actor["household_id"]).mappings()}
        self._revisions = {(row["recipe_id"], row["id"]): row for row in execute(self.connection, """
            WITH RECURSIVE below(id) AS (SELECT value FROM json_each(:chosen) UNION
                SELECT json_extract(use.value, '$.revision_id') FROM below b JOIN revisions v ON v.id = b.id,
                    json_each(v.document, '$.components') use)
            SELECT v.id, v.recipe_id, v.number, v.document FROM revisions v JOIN recipes r ON r.id = v.recipe_id
            WHERE r.household_id = :household AND (v.id = r.head_id OR v.id IN (SELECT id FROM below) OR v.id IN (
                SELECT json_extract(use.value, '$.revision_id') FROM recipes p JOIN revisions h ON h.id = p.head_id,
                    json_each(h.document, '$.components') use WHERE p.household_id = :household))""", **owner).mappings()}
        self.records = self.stocked.evidence
        self.counted_in  # Read before the first plan, like the rest.
        for food in self.stocked.foods.values():
            self.stocked.mode(food["id"])

    def current(self):
        """Each recipe that is not archived with its current revision, in the order of the recipe list. After `read_all`."""
        for identity in sorted(self._recipes):
            recipe = self._recipes[identity]
            if not recipe["archived"]:
                yield {"id": identity, "revision_id": recipe["head_id"],
                       "document": self._revisions[identity, recipe["head_id"]]["document"]}

    def answers(self):
        """What this household says to each kind of question that `asking` leads to, or None. After `read_all`."""
        counted = {}
        for (food, state), unit in self.counted_in.items():
            counted.setdefault(food, {})[state] = unit

        def food(food_id):
            found = self.stocked.about(food_id), self.redirects.get(food_id), counted.get(food_scope({"food_id": food_id}))
            return None if found == _UNKNOWN_FOOD else found

        def recipe(identity):
            found = self._recipes.get(identity)
            return found and (found["head_id"], found["archived"])
        return {"food": food, "recipe": recipe, "counted": counted.get, "measured": self.stocked.evidence.of_name,
                # A revision never changes, so all there is to know is whether it is there.
                "revision": lambda place: True if place in self._revisions else None}

    def asking(self, ask):
        """This household for who judges one recipe. It gets every answer from `ask` and has no database."""
        def about(food_id):
            return ask("food", food_id) or _UNKNOWN_FOOD

        def counted_in(place):
            # Everything about one food is one question, or each recipe would keep several times as many.
            scope, state = place
            food_id = food_of_scope(scope)
            units = about(food_id)[2] if food_id else ask("counted", scope)
            return units and units.get(state)
        other, redirects = copy(self), Asked(lambda food_id: about(food_id)[1])
        stocked = self.stocked.asking(lambda food_id: about(food_id)[0], lambda name: ask("measured", name), redirects)
        vars(other).update(
            connection=None, _documents={}, _states={}, stocked=stocked, records=stocked.evidence, redirects=redirects,
            counted_in=Asked(counted_in), _recipes=Asked(lambda identity: ask("recipe", identity) and self._recipes[identity]),
            _revisions=Asked(lambda place: ask("revision", place) and self._revisions[place]))
        return other

    def recipe(self, recipe_id):
        """The current revision of a recipe and whether it is archived, or None."""
        if self._recipes is not None:
            return self._recipes.get(recipe_id)
        return components.find_recipe(self.connection, self.actor["household_id"], recipe_id)

    def _revision(self, recipe_id, revision_id):
        if self._recipes is not None:
            return self._revisions.get((recipe_id, revision_id))
        return components.find_revision(self.connection, self.actor["household_id"], recipe_id, revision_id)

    def document(self, recipe_id, revision_id):
        if (recipe_id, revision_id) not in self._documents:
            row = self._revision(recipe_id, revision_id)
            self._documents[(recipe_id, revision_id)] = food_redirects.live_document(
                self.redirects, json.loads(row["document"])) if row else None
        return self._documents[(recipe_id, revision_id)]

    def head(self, recipe_id):
        recipe = self.recipe(recipe_id)
        assert recipe, "A linked revision was found, so its recipe exists"
        return recipe["head_id"]

    def state(self, recipe_id, revision_id, output_id):
        """E04A1's flags and snapshots for one reviewed pin."""
        key = (recipe_id, revision_id, output_id)
        if key not in self._states:
            question = components.LinkQuestion(recipe_id=recipe_id, revision_id=revision_id, output_id=output_id)
            state = components.link_state(self.redirects, question, self.recipe, self._revision)
            for side in ("reviewed", "current"):
                if state[side]:
                    state[side] = {name: state[side][name] for name in ("revision_id", "number", "title", "output")}
            self._states[key] = state
        return self._states[key]

    def demand(self, parent, entry, child, output, context):
        """The use's amount in the output's yield unit, or None without exact evidence."""
        return self.convert(Fraction(entry["amount"]), entry["unit"], parent.get("convention") or "us_customary",
                            output["yield"]["unit"], child.get("convention") or "us_customary",
                            output.get("food_id"), context)

    def _food(self, food_id):
        if self._recipes is not None:
            if food_id not in self.stocked.foods:
                raise HTTPException(404, "Catalog item not found")
            return self.stocked.foods[food_id]
        return visible(self.connection, "foods", food_id, self.actor["household_id"])

    def convert(self, amount, unit, convention, target_unit, target_convention, food_id, context):
        """`amount` of `unit` in `target_unit`, or None without exact evidence."""
        source = unit_info(unit, convention)
        target = unit_info(target_unit, target_convention)
        if source and target and source[1] == target[1]:
            return amount * source[2] / target[2]
        if not source and not target and components.unit_kind(unit) == components.unit_kind(target_unit):
            return amount
        # Only the output's linked food carries evidence. A label never does.
        if not food_id:
            return None
        # The measurements are listed for the food that stands for each now.
        food = self._food(food_redirects.resolve(self.redirects, food_id))
        measured = ({"value": str(amount * source[2]), "unit": BASE_UNITS[source[1]]} if source
                    else {"value": str(amount), "unit": unit})
        result = choice_conversion({"food": food["name"], "food_id": food["id"], "form_constraint": food["form"],
                                    "amount": measured}, target_unit, target_convention, self.records,
                                   context=context)
        if result["status"] != "exact" or not result["amount"].get("value"):
            return None
        return Fraction(result["amount"]["value"])


def converter(connection, household):
    """How a food converts between units by exact evidence, as every plan does it."""
    return Household(connection, {"household_id": household}).convert


def _digest(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


def _selections(document, chosen):
    """The selections to plan a batch with, the lines awaiting review and a key."""
    inputs = recipe_inputs(document)
    planned, pending, key = dict(chosen), set(), []
    for line, requirement in requirements(document):
        identity, used = requirement["id"], inputs.get(line["id"], [])
        held, named = held_scale(used), identity in chosen
        selection = (Selection.model_validate(chosen[identity]) if named
                     else Selection(choice_id=requirement["choices"][0]["id"]))
        if held == "fixed" and not named:
            selection = selection.model_copy(update={"scale_mode": "fixed"})
            planned[identity] = selection.model_dump()
        if not named and any(item.get("scale_mode") == "custom" for item in used):
            pending.add(identity)
        key.append([identity, selection.choice_id, selection.included, selection.stock_food_id,
                    selection.substitute, str(factor(selection.substitution_factor)), selection.scale_mode,
                    str(factor(selection.custom_factor)) if selection.scale_mode == "custom" else None,
                    selection.measurement_context, identity in pending])
    return planned, pending, sorted(key)


def _walk(household, ancestors, document, prefix, choices, found, above=()):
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
                   output_id=choice.get("output_id") or entry.get("output_id"),
                   parent=document, name=" › ".join((*above, entry["label"])))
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
        use.children = _walk(household, [*ancestors, child], use.document, path, choices, found,
                             (*above, entry["label"]))
        use.selections, use.pending, selected = _selections(use.document, choice.get("selections") or {})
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


def _rank(use):
    """Who is supplied first within a level: the shorter path, the earlier dish, then the use IDs."""
    return len(use.path), use.root, use.path


def _writable(*values):
    return all(part.bit_length() <= MAX_BITS for value in values
               for part in (value.numerator, value.denominator))


def batch_inputs(batch, planned):
    """The batch's ingredients as the cook reviews them, from its planned lines."""
    lines = recipe_inputs(batch.document)
    held = {requirement["id"]: held_by_steps(batch.document, line, lines.get(line["id"], []))
            for line, requirement in requirements(batch.document)}
    result = []
    for requirement in planned["requirements"]:
        pending = requirement["id"] in batch.pending
        # Under "normal" the steps set the amount if they hold the line. A line they fix arrives as "fixed".
        mode = requirement["selection"]["scale_mode"]
        fixed = held_scale(lines.get(requirement["ingredient_id"], [])) == "fixed"
        shown = {name: requirement[name] for name in ("amount", "display", "estimated", "scale_factor")}
        result.append({
            "requirement_id": requirement["id"], "ingredient_id": requirement["ingredient_id"],
            "original": requirement["original"], "food": requirement["food"],
            "food_id": requirement["choice"].get("food_id"), "included": requirement["included"],
            "optional": requirement["optional"], "selection": requirement["selection"],
            "recipe_scaling": requirement["recipe_scaling"],
            "set_by_recipe": held[requirement["id"]] if mode == "normal" else fixed and mode == "fixed",
            "pending": "custom_scale" if pending else None,
            "proposed": shown if pending else None,
            **({name: None for name in shown} if pending else shown)})
    return result


def _batch(root, members, shelf):
    """One batch of one child, for every live use that shares it, in the recipe's own order.

    Returns None when stock and purchases leave nothing to make.
    """
    first = members[0]
    batch_id = _digest(["batch-1", *([root.dish_id] if root.dish_id else []), root.recipe_id, first.key,
                        sorted(list(use.path) for use in members)])
    measure = first.output["yield"]
    amount = Fraction(measure["amount"])
    needed = extra = total = scale = problem = planned = None
    retained = []
    # Each use's own part of the batch: what it still needs made, and its planned extra, in the yield unit.
    fresh, extras = {}, {}
    for use in members:
        supply = use.supply
        if not supply.fresh:
            fresh[use.path] = Fraction()
        elif use.demand is not None:
            fresh[use.path] = use.demand * supply.fresh / supply.needed
        extras[use.path] = Fraction(use.choice.get("extra_amount") or 0) if supply.needed else Fraction()
    if len(fresh) < len(members):
        problem = "incompatible"
    else:
        needed = sum(fresh.values(), Fraction())
        extra = sum(extras.values(), Fraction())
        total = needed + extra
        if not total:
            # A batch nobody makes adds no ingredients, not even fixed ones.
            for use in members:
                for below in use.children:
                    below.share = Fraction()
            return None
        scale = total / amount
        # Size first: a batch over the limit is still written out, so it must be writable.
        if not _writable(needed, extra, total, scale):
            problem, needed, extra, total, scale = "scale_limit", None, None, None, None
        elif scale > MAX_SCALE:
            problem = "scale_limit"
        else:
            try:
                planned = resolve_plan(first.document, str(scale), first.selections, batch=True)
            except HTTPException:
                problem = "scale_conflict"
    if not problem:
        for use in members:
            use.supply.make()
            for below in use.children:
                below.share = (fresh[use.path] + extras[use.path]) / amount
            food_id = use.choice.get("retained_food_id")
            if food_id and extras[use.path]:
                food = shelf.foods[food_id]
                retained.append({"path": list(use.path), "amount": str(extras[use.path]), "food_id": food["id"],
                                 "food": food["name"]})
    for use in members:
        use.batch_id = batch_id
        if problem:
            # Nothing below is reached, so nothing stays set aside for it.
            for below in _flatten(use.children):
                shelf.release(below.supply)
    batch = Batch(first.document, first.selections, first.pending, planned)
    batch.view = {
        "batch_id": batch_id, "recipe_id": first.entry["recipe_id"], "revision_id": first.revision_id,
        "output_id": first.output_id, "title": first.reviewed["title"], "output_label": first.output["label"],
        "paths": [list(use.path) for use in members], "use_ids": [use.path[-1] for use in members],
        "needed": None if needed is None else str(needed), "extra": None if extra is None else str(extra),
        "total": None if total is None else str(total), "unit": measure["unit"], "yield": measure,
        "retained": retained,
        "scale": None if scale is None else str(scale), "problem": problem,
        "inputs": batch_inputs(batch, planned) if planned else [],
        "unresolved": planned["unresolved"] if planned else []}
    return batch


def _view(use):
    known = use.demand is not None
    return {"path": list(use.path), "label": use.entry["label"], "recipe_id": use.entry.get("recipe_id"),
            "title": use.reviewed["title"] if use.reviewed else None,
            "pinned_revision_id": use.entry.get("revision_id"), "revision_id": use.revision_id,
            "output_id": use.output_id, "amount": use.entry["amount"], "unit": use.entry["unit"],
            "demand": str(use.demand) if known else None,
            "demand_unit": use.output["yield"]["unit"] if known else None,
            "separate": bool(use.choice.get("separate")), "flags": use.flags,
            "reviewed": use.reviewed, "current": use.current, "batch_id": use.batch_id,
            "supply": use.supply.view()}


def expand(connection, actor, recipe_id, document, scale, choices):
    """One plan's linked uses and batches for `choices`, with what they draw and buy.

    `choices` are stored or checked component choices. `scale` is the plan's scale.
    Returns a response fragment, the balance amounts the uses take and their shopping rows.
    """
    (only,), shelf = expand_together(Household(connection, actor), [Root(recipe_id, document, scale, choices)])
    return ({**only.result, "prepared_stock": shelf.balances() if shelf else []},
            shelf.reserved() if shelf else {}, only.purchases)


def expand_together(household, roots):
    """Every root's linked uses and batches, all supplied from one shelf.

    Returns one expansion per root and the shelf, or None for the shelf when nothing is linked.
    The path limit covers the roots together, so over it none of them is expanded.
    """
    ordered = [sorted(root.choices, key=lambda choice: choice["path"]) for root in roots]
    results = [Expansion({"component_choices": choices, "uses": [], "batches": [],
                          "expansion": {"complete": True, "problem": None}}) for choices in ordered]
    found = []
    try:
        linked = [_walk(household, [root.recipe_id], root.document, (), {tuple(c["path"]): c for c in choices}, found)
                  for root, choices in zip(roots, ordered)]
    except _TooManyPaths:
        for expansion in results:
            expansion.result["expansion"] = {"complete": False, "problem": "too_many_paths"}
        return results, None
    everything = []
    for position, uses in enumerate(linked):
        for use in _flatten(uses):
            use.root = position
            everything.append(use)
    if not everything:
        return results, None
    shelf = prepared_stock.Shelf(household.stocked, household.convert, _writable)
    groups = {}
    for use in everything:
        output = use.reviewed["output"] if use.reviewed else None
        use.supply = shelf.offer(use.entry, use.parent.get("convention") or "us_customary", output,
                                 use.choice, use.flags)
        if not use.blocked:
            alone = list(use.path) if use.choice.get("separate") else None
            groups.setdefault(encode([use.root, use.key, alone]), []).append(use)
    for use in sorted(everything, key=_rank):
        shelf.hold(use.supply)
    for root, uses in zip(roots, linked):
        for use in uses:
            use.share = Fraction(root.scale)
    # A parent is always taller than what it links, so each level is supplied before its parts.
    for height in sorted({use.height for use in everything}, reverse=True):
        for use in sorted((u for u in everything if u.height == height and u.share is not None), key=_rank):
            use.demand = None if use.need is None else use.need * use.share
            shelf.supply(use.supply, use.share)
        for group in groups.values():
            members = [use for use in group if use.height == height and use.share is not None]
            position = group[0].root
            batch = _batch(roots[position], members, shelf) if members else None
            if batch:
                results[position].batches.append(batch)
    for position, expansion in enumerate(results):
        _finish(expansion, [use for use in everything if use.root == position])
    return results, shelf


def _finish(expansion, uses):
    """Put one root's uses and batches in its recipe's order."""
    order = {use.path: index for index, use in enumerate(uses)}
    expansion.batches.sort(key=lambda batch: min(order[tuple(path)] for path in batch.view["paths"]))
    listed = [use for use in uses if use.share is not None]
    views = [batch.view for batch in expansion.batches]
    expansion.result["batches"] = views
    expansion.result["uses"] = [_view(use) for use in listed]
    expansion.result["expansion"]["complete"] = not (
        any(use.supply.unresolved for use in listed)
        or any(b["problem"] or b["unresolved"] or any(i["pending"] for i in b["inputs"]) for b in views))
    expansion.purchases = _purchases(listed)


def _purchases(uses):
    """One shopping row per use that buys. A sum too precise to write is left uncounted."""
    rows, sums = [], {}
    for use in uses:
        if not use.supply.bought:
            continue
        row = use.supply.purchase(use.path, use.name)
        if row["unit"]:
            key = (row["food_id"], row["unit"])
            total = sums.get(key, Fraction()) + use.supply.bought
            if _writable(total):
                sums[key] = total
            else:
                row.update(unit=None, shortfall=None)
        rows.append(row)
    return rows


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


def check_foods(connection, actor, choices):
    """Refuse a food this household cannot see."""
    for choice in choices:
        kept = [selection["stock_food_id"] for selection in choice["selections"].values()]
        for food_id in filter(None, [*kept, choice.get("retained_food_id")]):
            visible(connection, "foods", food_id, actor["household_id"])


def _check_choice(household, document, path, by_path):
    """The use and output one choice names, or a refusal when it does not fit its recipe."""
    choice = by_path[path]
    entry, child = _target(household, document, path, by_path)
    output = next((o for o in child.get("outputs", []) if o["id"] == choice["output_id"]), None)
    if not output:
        raise HTTPException(422, "The chosen output is not part of that revision")
    if choice.get("extra_amount") is not None and not output.get("yield"):
        raise HTTPException(422, "Extra yield needs an output with a yield")
    # The graph only moves amounts. Selections are valid or not without it.
    resolve_plan({**child, "engineering": None}, "1", choice["selections"])
    return entry, output


def misfits(household, document, choices):
    """The paths whose choice no longer fits the recipe, including those below one that fails."""
    by_path = {tuple(choice["path"]): choice for choice in choices}
    failed = []

    def fits(path):
        if any(path[:len(above)] == above for above in failed):
            return False
        try:
            _, output = _check_choice(household, document, path, by_path)
        except HTTPException:
            return False
        return by_path[path].get("sourcing") != "buy" or bool(output.get("food_id"))

    for path in sorted(by_path):
        if not fits(path):
            failed.append(path)
    return [list(path) for path in failed]


def check_choices(connection, actor, document, choices, confirmed=None):
    """Refuse choices that do not fit the recipe's links.

    Pass the stored choices as `confirmed` when saving. A revision that is
    neither already pinned nor the child's current one then returns 409.
    """
    household = Household(connection, actor)
    by_path = {tuple(choice["path"]): choice for choice in choices}
    if len(by_path) != len(choices):
        raise HTTPException(422, "Choose each component path once")
    check_foods(connection, actor, choices)
    stored = {tuple(choice["path"]): choice["revision_id"] for choice in confirmed or []}
    moved, unbuyable = [], []
    for path, choice in sorted(by_path.items()):
        entry, output = _check_choice(household, document, path, by_path)
        if choice.get("sourcing") == "buy" and not output.get("food_id"):
            unbuyable.append(list(path))
        if confirmed is not None and choice["revision_id"] not in (
                stored.get(path), entry["revision_id"], household.head(entry["recipe_id"])):
            moved.append(list(path))
    if unbuyable:
        raise HTTPException(422, {"message": "Link a food to this output before buying it", "paths": unbuyable})
    if moved:
        raise stale_edit("linked_recipe_changed", "A linked recipe changed again. Preview and review it.", paths=moved)


def deliberate_choices(connection, actor, document, choices):
    """The choices that differ from the recipe's own links, by path."""
    household = Household(connection, actor)
    by_path = {tuple(choice["path"]): choice for choice in choices}
    changed = {}
    for path, choice in by_path.items():
        entry, _ = _target(household, document, path, by_path)
        if (choice["revision_id"], choice["output_id"]) != (entry["revision_id"], entry["output_id"]) or (
                choice["separate"] or choice["selections"] or choice["measurement_context"]
                or any(name in choice for name in prepared_stock.CHOICE_FIELDS)):
            changed[path] = choice
    return changed
