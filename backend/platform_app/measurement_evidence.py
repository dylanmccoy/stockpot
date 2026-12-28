"""Food-scoped measurement evidence and deterministic conversions."""
from collections import deque
from datetime import datetime, timezone
from fractions import Fraction as F
import hashlib
import json
import re
from typing import Annotated, Any, Literal, NotRequired, TypedDict

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from platform_app import food_redirects, operations, split_answers, typical_weights
from platform_app.catalog import names_for, the_food_named, visible
from platform_app.catalog_values import key
from platform_app.ingredient_models import Amount, requirements
from platform_app.persistence import encode, execute, uid
from platform_app.observations import Observation, record
from platform_app.stale import stale_edit
from platform_app.units import sum_amounts, unit_info

VERSION = "food-evidence-1"
Convention = Literal["us_customary", "metric", "uk"]
Basis = Literal["purchase", "consumption", "usable"]
Certainty = Literal["exact", "estimated"]
Provenance = Literal["measured", "reviewed_reference", "derived", "accepted_estimate"]
UnitKind = Literal["item", "package"]
# Names a weight of `typical_weights` among the evidence of a conversion. A saved measurement has a random ID.
TYPICAL = "typical-weight"


class ObservationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    food: str = Field(min_length=1, max_length=300)
    food_id: str | None = Field(default=None, max_length=128)
    state: str = Field(default="", max_length=100)
    form: str = Field(default="", max_length=100)
    convention: Convention
    basis: Basis = "consumption"
    # Only a plan that names it uses the measurement. Without one it counts in every recipe.
    context: str = Field(default="", max_length=300)
    source: str = Field(min_length=1, max_length=300)
    from_amount: Amount
    to_amount: Amount
    certainty: Certainty
    provenance: Provenance
    unit_kind: UnitKind | None = None
    package_size: Amount | None = None
    supersedes: str | None = Field(default=None, max_length=128)

    @field_validator("context")
    @classmethod
    def named(cls, value: str) -> str:
        """Blanks name nothing. A measurement with them would count nowhere, as nobody could name it."""
        return value if value.strip() else ""

    @model_validator(mode="after")
    def scalar(self):
        for amount in (self.from_amount, self.to_amount):
            if amount.kind != "measured" or not amount.value or not amount.unit or amount.sum:
                raise ValueError("Observations require single positive amounts with units")
        if self.package_size and (self.package_size.kind != "measured" or not self.package_size.value
                                  or not self.package_size.unit or self.package_size.sum):
            raise ValueError("Package size requires a single amount and unit")
        if self.provenance in ("derived", "accepted_estimate") and self.certainty != "estimated":
            raise ValueError("Derived and accepted estimates remain estimated")
        if self.provenance == "measured" and self.certainty != "exact":
            raise ValueError("Record measurement uncertainty in the amount")
        return self


# What the routes reply. These only document: a reply is sent as it was made or saved, and nothing checks it
# against them but tests/test_platform_t01.py. A key is `NotRequired` only if some reply lacks it.
class SavedAmount(TypedDict):
    kind: Literal["measured"]
    value: str
    min: None
    max: None
    unit: str
    approximate: bool
    source_unit: NotRequired[str]


class SavedEvidence(TypedDict):
    id: str
    version: str
    food: str
    food_id: str | None
    state: str
    form: str
    convention: Convention
    basis: Basis
    context: str
    source: str
    from_amount: SavedAmount
    to_amount: SavedAmount
    certainty: Certainty
    provenance: Provenance
    unit_kind: UnitKind | None
    package_size: SavedAmount | None
    supersedes: str | None
    unassigned: NotRequired[Annotated[Literal[True], Field(
        description="The split of a merge left it with neither food, so it converts nothing.")]]


class EvidenceList(TypedDict):
    evidence: list[SavedEvidence]


class SavedAccounting(TypedDict):
    food: str
    food_id: str | None
    state: str
    basis: Basis
    unit: str


class AccountingUnit(TypedDict):
    food_key: str
    state: str
    basis: Basis
    unit: str


class AccountingList(TypedDict):
    preferences: list[AccountingUnit]


class CandidateSource(TypedDict):
    recipe_id: str
    revision_id: str
    choice_id: str | None
    title: str
    source: str


class EvidenceCandidate(TypedDict):
    id: str
    family: str
    food: str
    food_id: str | None
    state: str
    form: str
    preparation: list[str]
    evidence_state: str
    convention: Convention | None
    basis: Basis
    context: str
    from_amount: dict[str, Any]
    to_amount: dict[str, Any]
    provenance: Literal["candidate"]
    sources: list[CandidateSource]


class CandidateList(TypedDict):
    candidates: list[EvidenceCandidate]


def every_entry(connection, actor):
    """Each measurement of the household, also one that a later measurement replaced.

    Its food is the one that the split of a merge assigned it to. One that a split left open is `unassigned`:
    it stays readable, but counts for no food and replaces nothing, except another open one.
    """
    household = actor["household_id"]
    answers = split_answers.of_records(connection, household, "evidence")
    redirects = food_redirects.saved(connection, household) if answers else {}
    entries = {}
    for row in execute(connection, """SELECT id, payload FROM measurement_evidence
            WHERE household_id=:h ORDER BY rowid""", h=household).mappings():
        entry = {"id": row["id"], **json.loads(row["payload"])}
        if row["id"] in answers:
            answer = answers[row["id"]][-1]
            entry.update({"food_id": answer.food} if answer.food else {"unassigned": True})
            if answer.food and key(entry["food"]) not in names_for(connection, household, redirects, answer.food):
                entry["food"] = answer.name  # The name of the other food would say that it is about that one.
        entries[row["id"]] = entry

    corrected = {identity: entry.get("supersedes") for identity, entry in entries.items()}

    def replaces(entry):
        """What a measurement corrects. An answer can move it to another food than the one it was saved for.

        It then corrects the newest one before it that is about its own food. So does one that corrects a
        measurement that a split left open.
        """
        older = corrected[entry["id"]]
        if entry["id"] not in answers and not entries.get(older, {}).get("unassigned"):
            return older
        if entry.get("unassigned"):
            return None
        meant = entry.get("food_id") and food_redirects.resolve(redirects, entry["food_id"])
        while older in entries:
            other = entries[older]
            if not other.get("unassigned") and other.get("food_id") and food_redirects.resolve(redirects, other["food_id"]) == meant:
                return older
            older = corrected[older]
        return older

    replaced = set()
    for entry in entries.values():
        if corrected[entry["id"]]:
            if entries.get(corrected[entry["id"]], {}).get("unassigned"):
                replaced.add(corrected[entry["id"]])  # Only the newest one is still open.
            entry["supersedes"] = replaces(entry)
            replaced.add(entry["supersedes"])
    return [{**entry, "superseded": entry["id"] in replaced} for entry in entries.values()]


def list_evidence(connection, actor, food=None):
    """The measurements that no later one replaced, also those that a split left with neither food."""
    return [{name: value for name, value in e.items() if name != "superseded"} for e in every_entry(connection, actor)
            if not e["superseded"] and (food is None or key(e["food"]) == key(food))]


class EvidenceByFood:
    """Measurements to convert with, by the ID of their food, or by the name of what has none.

    `typical` has the weights of `typical_weights` by food. Nothing here uses them unless it asks for them.
    """

    def __init__(self, by_food, by_name, typical=None):
        self._by_food, self._by_name, self._typical = by_food, by_name, typical

    def of_food(self, food_id):
        return self._by_food.get(food_id)

    def of_name(self, name):
        return self._by_name.get(name)

    def typical(self, food_id) -> typical_weights.Weights | None:
        """What a cup of this food typically weighs, by how it is measured."""
        return self._typical.of(food_id) if self._typical else None

    def about(self, choice):
        """Those that can be about a choice, as `matches_food` compares them."""
        food_id = choice.get("food_id")
        return (self.of_food(food_id) if food_id else self.of_name(key(choice.get("food") or ""))) or ()


def _about(records, choice):
    """The measurements that can be about a choice, from a list or `EvidenceByFood`."""
    return records.about(choice) if isinstance(records, EvidenceByFood) else records


def usable_evidence(connection, actor):
    """The measurements to convert with, each for the food that its own food stands for now.

    The choice to convert needs that food too. `food_redirects.live_document` gives it.
    """
    redirects = food_redirects.saved(connection, actor["household_id"])
    by_food, by_name = {}, {}
    for entry in list_evidence(connection, actor):
        if not entry.get("unassigned"):
            entry = food_redirects.live_choice(redirects, entry)
            food_id = entry.get("food_id")
            (by_food if food_id else by_name).setdefault(food_id or key(entry.get("food") or ""), []).append(entry)
            # A typed name is of the food that has it too, or no recipe with that food would use what someone weighed.
            if not food_id and not entry.get("context") and (food := the_food_named(connection, actor["household_id"], entry["food"])):
                named = {**entry, "food_id": food["id"], "form": entry.get("form") or food["form"]}
                by_food.setdefault(food["id"], []).append(named)
    return EvidenceByFood(by_food, by_name, typical_weights.TypicalWeights(redirects))


def _check_food(connection, household, payload):
    """Refuse wording that is not the name of the food, or of one that was merged into it."""
    if payload.food_id:
        visible(connection, "foods", payload.food_id, household)
        named = [visible(connection, "foods", food, household)["normalized"]
                 for food in food_redirects.alike(food_redirects.saved(connection, household), payload.food_id)]
        if key(payload.food) not in named:
            raise HTTPException(422, "Food wording does not match the selected identity")


def recipe_candidates(connection, actor):
    """Collect author equivalents as candidates, deduplicating known source families.

    These are never physical measurements or automatic conversion evidence.
    """
    rows = execute(connection, """SELECT r.id, r.head_id, r.source_revision_id, v.document,
        (SELECT s.origin FROM imports i JOIN import_sources s ON s.id=i.source_id
         WHERE i.recipe_id=r.id AND i.household_id=r.household_id LIMIT 1) AS origin,
        (SELECT s.digest FROM imports i JOIN import_sources s ON s.id=i.source_id
         WHERE i.recipe_id=r.id AND i.household_id=r.household_id LIMIT 1) AS digest,
        p.origin AS image_origin, p.digest AS image_digest
        FROM recipes r JOIN revisions v ON v.id=r.head_id
        LEFT JOIN image_sources p ON p.recipe_id=r.id AND p.household_id=r.household_id
        WHERE r.household_id=:h AND r.archived=0 ORDER BY r.id""", h=actor["household_id"]).mappings().all()
    parents = {}
    def root(token):
        parents.setdefault(token, token)
        while parents[token] != token:
            parents[token] = parents[parents[token]]
            token = parents[token]
        return token
    def join(a, b):
        a, b = root(a), root(b)
        if a != b:
            parents[max(a, b)] = min(a, b)
    revision_recipe = dict(execute(connection, """SELECT v.id, r.id FROM revisions v
        JOIN recipes r ON r.id=v.recipe_id WHERE r.household_id=:h""", h=actor["household_id"]).all())
    for row in rows:
        recipe = "recipe:" + row["id"]
        if row["source_revision_id"]:
            parent = revision_recipe.get(row["source_revision_id"])
            if parent:
                join(recipe, "recipe:" + parent)
        for origin in filter(None, (row["origin"], row["image_origin"])):
            join(recipe, "url:" + origin)
        for digest in filter(None, (row["digest"], row["image_digest"])):
            join(recipe, "digest:" + digest)
    pending = []
    for row in rows:
        doc = json.loads(row["document"])
        for _, requirement in requirements(doc):
            for choice in requirement["choices"]:
                for eq in choice.get("equivalents") or []:
                    if eq.get("source_family"):
                        join("recipe:" + row["id"], "family:" + key(eq["source_family"]))
                    pending.append((row, doc, choice, eq))
    candidates = {}
    for row, doc, choice, eq in pending:
        family = root("recipe:" + row["id"])
        signature = {"family": family, "food": key(choice["food"]), "state": choice.get("state") or "",
            "form": choice.get("form_constraint") or "", "food_id": choice.get("food_id"),
            "preparation": choice.get("preparation") or [], "evidence_state": eq.get("state") or choice.get("state") or "",
            "convention": eq.get("convention") or doc.get("convention"),
            "basis": eq.get("basis", "consumption"), "context": eq.get("context") or "",
            "from_amount": choice["amount"], "to_amount": eq["amount"]}
        identity = hashlib.sha256(encode(signature).encode()).hexdigest()
        if identity not in candidates:
            candidates[identity] = {"id": identity, **signature, "provenance": "candidate", "sources": []}
        candidates[identity]["sources"].append({"recipe_id": row["id"], "revision_id": row["head_id"],
            "choice_id": choice.get("id"), "title": doc.get("title"), "source": eq.get("source", "author")})
    return list(candidates.values())


def save_evidence(engine, actor, payload):
    data = payload.model_dump(exclude={"operation_id"})

    def mutate(connection):
        _check_food(connection, actor["household_id"], payload)
        if payload.supersedes:
            active = {e["id"]: e for e in list_evidence(connection, actor)}
            old = active.get(payload.supersedes)
            if not old:
                raise stale_edit("evidence_changed", "Evidence changed or belongs to another household")
        identity = uid()
        result = {"id": identity, **data, "version": VERSION}
        execute(connection, """INSERT INTO measurement_evidence (id, household_id, actor_id, payload)
            VALUES (:id, :h, :actor, :payload)""", id=identity, h=actor["household_id"],
            actor=actor["id"], payload=encode(result))
        record(connection, payload.operation_id, "measurement.evidence", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="measurement.evidence", source=payload.supersedes, revision=None,
            result=identity, choice="deliberate"))
        return result

    return operations.run(engine, actor, payload.operation_id, "measurement.evidence", operations.sent(payload), mutate,
                          about=[])


def multiply(amount, factor, estimated=False):
    """Scale a measured amount without rounding or changing package contents."""
    if amount.kind != "measured":
        return amount.model_dump()
    if amount.sum:
        return {**amount.model_dump(), "sum": [multiply(t, factor, estimated) for t in amount.sum],
                "approximate": amount.approximate or estimated}
    result = amount.model_dump()
    for field in ("value", "min", "max"):
        if result.get(field) is not None:
            result[field] = str(F(result[field]) * factor)
    result["approximate"] = amount.approximate or estimated
    return result


def scalar_ratio(a):
    if a.get("kind", "measured") != "measured" or a.get("sum") or not a.get("value"):
        return None
    return F(a["value"])


def food_scope(food):
    return "id:" + food["food_id"] if food.get("food_id") else "name:" + key(food.get("food") or "")


def food_of_scope(scope):
    """The food ID in a `food_scope`, or None for something without a food."""
    return scope.removeprefix("id:") if scope.startswith("id:") else None


def matches_food(record, choice):
    return (food_scope(record) == food_scope(choice)
            and key(record.get("form") or "") == key(choice.get("form_constraint") or ""))


def proportional_ratio(a, b):
    """Accept ranges only when both endpoints imply the same factor."""
    if a.get("sum") or b.get("sum") or a.get("kind", "measured") != "measured" or b.get("kind", "measured") != "measured":
        return None
    left = [a.get("value")] * 2 if a.get("value") else [a.get("min"), a.get("max")]
    right = [b.get("value")] * 2 if b.get("value") else [b.get("min"), b.get("max")]
    if not all(left + right):
        return None
    ratios = [F(y) / F(x) for x, y in zip(left, right)]
    return ratios[0] if ratios[0] == ratios[1] else None


def _token(unit, convention):
    info = unit_info(unit, convention)
    return (info[1], info[2]) if info else ("opaque:" + key(unit or ""), F(1))


def comparable_measurement_ratio(record):
    """Return a normalized mass/volume ratio for an actual comparable measurement."""
    source, target = record["from_amount"], record["to_amount"]
    src = unit_info(source.get("unit"), record["convention"])
    dst = unit_info(target.get("unit"), record["convention"])
    if not src or not dst or {src[1], dst[1]} != {"mass", "volume"}:
        return None
    ratio = None
    if (record["provenance"] == "measured" and record["certainty"] == "exact"
            and not source.get("approximate") and not target.get("approximate")
            and not record.get("unit_kind") and not record.get("package_size")):
        a, b = scalar_ratio(source), scalar_ratio(target)
        if a and b:
            ratio = str(b * dst[2] / (a * src[2]))
    return src[1], dst[1], ratio


def resolve(amount, target, convention, evidence, *, state="", basis="consumption", context=""):
    """Resolve scoped evidence with bounded paths and interval factors."""
    if amount.get("kind", "measured") != "measured" or amount.get("sum"):
        return {"status": "unavailable", "reason": "A single measured amount is required"}
    if not amount.get("unit") or not target:
        return {"status": "unavailable", "reason": "A source and target unit are required"}
    src, sf = _token(amount.get("unit"), convention)
    dst, df = _token(target, convention)
    details = {}
    edges = {}

    def applies(e):
        return (key(e.get("state", "")) == key(state) and e.get("basis", "consumption") == basis
                and (e.get("anywhere") or e.get("convention") in (None, "", convention)) and e.get("context") in (None, "", context))

    def token(unit, e=None):
        # A cup that was weighed in one kitchen is that cup in every recipe, whichever cup the recipe has.
        return _token(unit, e["convention"] if e and e.get("anywhere") and e.get("convention") else convention)

    def bounds_of(e):
        a, b = e["from_amount"], e["to_amount"]
        ratio = proportional_ratio(a, b)
        if ratio:
            return ratio, ratio
        if (scalar := scalar_ratio(a)) and b.get("min") and b.get("max"):
            return F(b["min"]) / scalar, F(b["max"]) / scalar
        return None

    def measures(e):
        return {token(e[name].get("unit"), e)[0] for name in ("from_amount", "to_amount")}

    # What was saved for the state as it is written here goes before the same measures under another spelling.
    written = [measures(e) for e in evidence if e.get("state", "") == state and applies(e) and bounds_of(e)]
    for index, e in enumerate(evidence):
        if not applies(e) or not (bounds := bounds_of(e)) or e.get("state", "") != state and measures(e) in written:
            continue
        a, b = e["from_amount"], e["to_amount"]
        ak, af = token(a.get("unit"), e)
        bk, bf = token(b.get("unit"), e)
        identity = e.get("id", str(index))
        details[identity] = {"id": identity, "source": e.get("source", "recipe package"),
            "certainty": e.get("certainty", "exact"), "context": e.get("context", ""),
            "from_amount": a, "to_amount": b}
        factor = (bounds[0] * bf / af, bounds[1] * bf / af)
        if ak == bk:
            if ak in (src, dst) and factor != (F(1), F(1)):
                return {"status": "conflict", "reason": "Applicable evidence disagrees with conventional units",
                        "evidence": [details[identity]]}
            continue
        priority = e.get("priority", 3)
        approx = e.get("certainty") == "estimated" or a.get("approximate") or b.get("approximate")
        edges.setdefault(ak, []).append((bk, factor, priority, approx, identity))
        edges.setdefault(bk, []).append((ak, (1/factor[1], 1/factor[0]), priority, approx, identity))
    if src == dst:
        bounds, path, estimated = (sf / df, sf / df), [], bool(amount.get("approximate"))
    else:
        queue = deque([(src, (F(1), F(1)), [], False, [], {src})])
        found = []
        while queue:
            node, ratio, path, approx, ranks, visited = queue.popleft()
            if len(path) >= 8:
                continue
            for nxt, factor, rank, uncertain, identity in edges.get(node, []):
                if nxt in visited:
                    continue
                p, r = path + [identity], ranks + [rank]
                v = (ratio[0] * factor[0], ratio[1] * factor[1])
                if nxt == dst:
                    found.append((max(r), len(p), v, p, approx or uncertain))
                else:
                    queue.append((nxt, v, p, approx or uncertain, r, visited | {nxt}))
            if len(queue) + len(found) > 2000:
                return {"status": "conflict", "reason": "Too many evidence paths"}
        if not found:
            return {"status": "unavailable", "reason": "No applicable evidence"}
        found.sort(key=lambda f: (f[0], f[1], f[3]))
        rank, length, bounds, path, estimated = found[0]
        if any(f[2] != bounds for f in found):
            ids = list(dict.fromkeys(i for f in found[:20] for i in f[3]))
            return {"status": "conflict", "reason": "Applicable evidence disagrees",
                    "paths": [f[3] for f in found[:20]], "evidence": [details[i] for i in ids]}
        bounds = (bounds[0] * sf / df, bounds[1] * sf / df)
        estimated = bool(estimated or amount.get("approximate"))
    result = dict(amount)
    low = F(amount.get("value") or amount["min"]) * bounds[0]
    high = F(amount.get("value") or amount["max"]) * bounds[1]
    result.update(value=str(low) if low == high else None, min=None if low == high else str(low),
                  max=None if low == high else str(high), unit=target, source_unit=None, approximate=estimated)
    return {"status": "estimated" if estimated else "exact", "amount": result,
            "path": path, "evidence": [details[i] for i in path], "version": VERSION, "basis": basis, "state": state}


def normalize_sum(amount, convention):
    """Reduce compatible sum terms to a single range before applying food evidence."""
    if not amount.get("sum"):
        return amount
    terms = [Amount.model_validate(t) for t in amount["sum"]]
    target = terms[0].unit
    total = sum_amounts(terms, convention, target)
    result = {"kind": "measured", "unit": target,
              "approximate": bool(amount.get("approximate") or total["estimated"])}
    if total["min"] == total["max"]:
        result["value"] = total["min"]
    else:
        result.update(min=total["min"], max=total["max"])
    return result


def choice_evidence(choice):
    """Build explicit recipe facts. Each package describes the contents of one unit."""
    evidence = []
    original = choice.get("amount") or {}
    state = choice.get("state") or ""
    def edge(identity, source, target, certainty="exact", basis="consumption", context="", convention=None):
        evidence.append({"id": identity, "from_amount": source, "to_amount": target,
                         "certainty": certainty, "priority": 1, "state": state,
                         "basis": choice.get("basis", basis) if basis == "consumption" else basis,
                         "context": context, "convention": convention})
    current, part = original, choice.get("package")
    depth = 0
    while part and depth < 8:
        edge("package-" + str(depth), {"value": "1", "unit": current.get("unit")},
             part, "estimated" if part.get("approximate") else "exact")
        current, part = part, part.get("package")
        depth += 1
    if choice.get("per_item"):
        part = choice["per_item"]
        info = unit_info(original.get("unit"), "us_customary")
        item_unit = "unit" if info and info[1] == "count" else original.get("unit")
        edge("per-item", {"value": "1", "unit": item_unit}, part,
             "estimated" if part.get("approximate") else "exact")
    for i, eq in enumerate(choice.get("equivalents") or []):
        edge("author-" + str(i), original, eq["amount"], eq.get("certainty", "exact"),
             eq.get("basis", "consumption"), eq.get("context", ""), eq.get("convention"))
        evidence[-1]["state"] = eq.get("state") or state
        evidence[-1]["source"] = eq.get("source", "author")
    return evidence


def choice_conversion(choice, target, convention, records, basis="consumption", context=""):
    """Convert one choice without counting its alternative representations twice.

    What the recipe states and what was measured for a plan that names `context` counts first, and only then what the
    household measured for every recipe. Two of the same rank that disagree are a conflict, and nothing after them settles it.
    """
    found = [record for record in _about(records, choice) if matches_food(record, choice)]
    result = _choice_conversion(choice, target, convention, [each for each in found if each.get("context")], basis, context)
    everywhere = [{**each, "anywhere": True} for each in found if not each.get("context")]
    if result["status"] == "unavailable" and everywhere:
        return _choice_conversion(choice, target, convention, everywhere, basis, context)
    return result


def typical_conversion(choice, target, convention, weight, basis="consumption", context=""):
    """`choice_conversion` with what a cup of its food typically weighs, a `Weight`. Ask it only when nothing else tells.

    The result is an estimate, and its `evidence` starts with `TYPICAL` where the weight was used.
    """
    plain = {**choice, "state": "", "preparation": []}
    unit = weight.unit if convention == "us_customary" else "US " + weight.unit
    return _choice_conversion(plain, target, convention, [{
        "id": TYPICAL, "food": choice.get("food"), "food_id": choice.get("food_id"), "form": choice.get("form_constraint") or "",
        "state": "", "basis": "consumption", "context": "", "convention": "us_customary", "anywhere": True, "source": weight.source,
        "from_amount": {"value": weight.amount, "unit": unit}, "to_amount": {"value": weight.grams, "unit": "g"},
        "certainty": "estimated", "provenance": "reviewed_reference"}], basis, context)


def is_typical(conversion):
    """Whether a conversion rests on a typical weight."""
    return any(each["id"] == TYPICAL for each in conversion.get("evidence") or ())


def _choice_conversion(choice, target, convention, records, basis, context):
    amount = normalize_sum(choice.get("amount") or {}, convention)
    choice = {**choice, "amount": amount}
    state = choice.get("state") or ""
    facts = choice_evidence(choice)
    for record in records:
        if not matches_food(record, choice) or record["provenance"] == "accepted_estimate":
            continue
        # Older interpretations may record preparation without its measurement stage.
        if choice.get("preparation") and not state:
            continue
        # An estimate alone cannot establish the volume of an informal vessel.
        units = [record.get(field, {}).get("unit") for field in ("from_amount", "to_amount")]
        if record["provenance"] == "derived" and any(
            re.search(r"\b(?:wine\s*glass(?:es)?|handfuls?|pinch(?:es)?)\b", key(u or "")) for u in units):
            continue
        # Every opaque endpoint needs an explicit item classification or an
        # identified package size, including reverse and intermediate paths.
        if any(u and not unit_info(u, convention) for u in units):
            if choice.get("unit_kind") == record.get("unit_kind") == "item":
                pass
            else:
                size, recorded = choice.get("package"), record.get("package_size")
                if not size or not recorded or not size.get("value") or not recorded.get("value"):
                    continue
                sk, sf = _token(size.get("unit"), convention)
                rk, rf = _token(recorded.get("unit"), convention)
                if sk != rk or F(size["value"]) * sf != F(recorded["value"]) * rf:
                    continue
        facts.append({**record, "priority": {"measured": 2, "reviewed_reference": 3, "derived": 4}[record["provenance"]]})
    source_basis = choice.get("basis") or "consumption"
    if source_basis == "usable" and basis != "usable":
        return {"status": "unavailable", "reason": "Usable quantity cannot establish purchase or consumption quantity"}
    if basis != "usable" and source_basis != basis and (state or choice.get("yield")):
        return {"status": "unavailable", "reason": "No applicable evidence for changing measurement basis"}
    if basis == "usable" and source_basis != "usable":
        y = choice.get("yield")
        if not y:
            return {"status": "unavailable", "reason": "No applicable yield evidence"}
        if y.get("context") and context != y["context"]:
            return {"status": "unavailable", "reason": "Yield context differs"}
        if y.get("convention") and y["convention"] != convention:
            return {"status": "unavailable", "reason": "Yield convention differs"}
        # A yield is a directional change of state. Its amount is the total usable
        # amount for the original quantity, including any package count.
        original_value = scalar_ratio(amount)
        if not original_value:
            return {"status": "unavailable", "reason": "Yield requires a single source quantity"}
        yielded = dict(y["amount"])
        yielded["approximate"] = (yielded.get("approximate", False) or amount.get("approximate", False)
                                   or y.get("certainty") == "estimated")
        usable_facts = [e for e in facts if key(e.get("state", "")) == key(y["state"])]
        result = resolve(yielded, target, convention, usable_facts, state=y["state"], basis="usable", context=context)
        if result.get("path") is not None:
            result["path"] = ["yield", *result["path"]]
            result["evidence"] = [{"id": "yield", "source": y.get("source", "author"),
                                   "certainty": y.get("certainty", "exact")}, *result.get("evidence", [])]
        result["state"] = y["state"]
        return result
    # Package contents are physical facts for either purchase or consumption.
    # Explicit equivalents and observations keep their declared basis.
    if basis in ("purchase", "consumption", "usable"):
        facts = [{**e, "basis": basis} if e["id"].startswith(("package-", "per-item")) else e for e in facts]
    return resolve(amount, target, convention, facts, state=state, basis=basis, context=context)


def available_units(choice, records):
    units = []
    for part in (choice.get("package"), choice.get("per_item")):
        while part:
            if part.get("unit"):
                units.append(part["unit"])
            part = part.get("package")
    for eq in choice.get("equivalents") or []:
        if eq["amount"].get("unit"):
            units.append(eq["amount"]["unit"])
    if choice.get("yield") and choice["yield"]["amount"].get("unit"):
        units.append(choice["yield"]["amount"]["unit"])
    for r in _about(records, choice):
        if matches_food(r, choice) and r["provenance"] != "accepted_estimate":
            units.extend([r["from_amount"]["unit"], r["to_amount"]["unit"]])
    return list(dict.fromkeys(units))


class AccountingPreference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    food: str = Field(min_length=1, max_length=300)
    food_id: str | None = Field(default=None, max_length=128)
    state: str = Field(default="", max_length=100)
    basis: Basis
    unit: str = Field(min_length=1, max_length=80)


def save_accounting(engine, actor, payload):
    data = payload.model_dump(exclude={"operation_id"})
    if not key(payload.food) or not payload.unit.strip():
        raise HTTPException(422, "Food and unit cannot be blank")

    def mutate(connection):
        _check_food(connection, actor["household_id"], payload)
        choice = food_redirects.live_choice(food_redirects.saved(connection, actor["household_id"]), data)
        # Every spelling of a state is one state, so a unit saved under another one changes too.
        saved = execute(connection, "SELECT state FROM measurement_preferences WHERE household_id=:h AND food_key=:food AND basis=:basis",
                        h=actor["household_id"], food=food_scope(choice), basis=payload.basis).scalars()
        for state in {payload.state, *(each for each in saved if key(each) == key(payload.state))}:
            execute(connection, """INSERT INTO measurement_preferences (household_id,food_key,state,basis,unit)
                VALUES (:h,:food,:state,:basis,:unit) ON CONFLICT(household_id,food_key,state,basis)
                DO UPDATE SET unit=excluded.unit""", h=actor["household_id"], food=food_scope(choice),
                state=state, basis=payload.basis, unit=payload.unit)
        record(connection, payload.operation_id, "measurement.accounting", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="measurement.accounting", source=payload.food, revision=None,
            result=payload.unit, choice="deliberate", context={"food_key": food_scope(choice),
                "state": payload.state, "basis": payload.basis}))
        return choice

    return operations.run(engine, actor, payload.operation_id, "measurement.accounting", operations.sent(payload), mutate,
                          about=[])
