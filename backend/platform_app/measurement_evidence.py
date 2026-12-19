"""Food-scoped measurement evidence and deterministic conversions."""
from collections import deque
from datetime import datetime, timezone
from fractions import Fraction as F
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from platform_app.ingredient_models import Amount
from platform_app.catalog_values import key
from platform_app.database import one, write_transaction
from platform_app.persistence import encode, execute, uid
from platform_app.observations import Observation, record

VERSION = "food-evidence-1"



class ObservationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    food: str = Field(min_length=1, max_length=300)
    state: str = Field(default="", max_length=100)
    form: str = Field(default="", max_length=100)
    convention: Literal["us_customary", "metric", "uk"]
    basis: Literal["purchase", "consumption", "usable"] = "consumption"
    context: str = Field(min_length=1, max_length=300)
    source: str = Field(min_length=1, max_length=300)
    from_amount: Amount
    to_amount: Amount
    certainty: Literal["exact", "estimated"]
    provenance: Literal["measured", "reviewed_reference", "derived", "accepted_estimate"]
    supersedes: str | None = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def scalar(self):
        for amount in (self.from_amount, self.to_amount):
            if amount.kind != "measured" or not amount.value or not amount.unit or amount.sum:
                raise ValueError("Observations require single positive amounts with units")
        if self.provenance in ("derived", "accepted_estimate") and self.certainty != "estimated":
            raise ValueError("Derived and accepted estimates remain estimated")
        if self.provenance == "measured" and self.certainty != "exact":
            raise ValueError("Record measurement uncertainty in the amount")
        return self


def list_evidence(connection, actor, food=None):
    rows = execute(connection, """SELECT id, payload FROM measurement_evidence
        WHERE household_id=:h ORDER BY rowid""", h=actor["household_id"]).mappings().all()
    import json
    entries = [{"id": row["id"], **json.loads(row["payload"])} for row in rows]
    superseded = {e["supersedes"] for e in entries if e.get("supersedes")}
    return [e for e in entries if e["id"] not in superseded and (food is None or key(e["food"]) == key(food))]


def save_evidence(engine, actor, payload):
    import hashlib
    from platform_app.recipes import lookup_operation
    data = payload.model_dump(exclude={"operation_id"})
    fingerprint = hashlib.sha256(encode({"action": "measurement.evidence", **data}).encode()).hexdigest()
    with write_transaction(engine) as connection:
        prior = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if prior is not None:
            return prior
        if payload.supersedes:
            active = {e["id"]: e for e in list_evidence(connection, actor)}
            old = active.get(payload.supersedes)
            if not old or key(old["food"]) != key(payload.food):
                raise HTTPException(409, "Evidence changed or belongs to another household")
        identity = uid()
        result = {"id": identity, **data, "version": VERSION}
        execute(connection, """INSERT INTO measurement_evidence (id, household_id, actor_id, payload)
            VALUES (:id, :h, :actor, :payload)""", id=identity, h=actor["household_id"],
            actor=actor["id"], payload=encode(result))
        record(connection, payload.operation_id, "measurement.evidence", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="measurement.evidence", source=payload.supersedes, revision=None,
            result=identity, choice="deliberate"))
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :op, :hash, :response)""", actor=actor["id"], op=payload.operation_id,
            hash=fingerprint, response=encode(result))
        return result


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


def token(unit, convention):
    from platform_app.measurements import unit_info
    info = unit_info(unit, convention)
    return (info[1], info[2]) if info else ("opaque:" + key(unit or ""), F(1))


def resolve(amount, target, convention, evidence, *, state="", basis="consumption", context=""):
    """Resolve scoped edges, preferring direct compatible units and reviewed evidence."""
    if amount.get("kind", "measured") != "measured" or amount.get("sum"):
        return {"status": "unavailable", "reason": "A single measured amount is required"}
    if not amount.get("unit") or not target:
        return {"status": "unavailable", "reason": "A source and target unit are required"}
    src, sf = token(amount.get("unit"), convention)
    dst, df = token(target, convention)
    if src == dst:
        ratio, path, estimated = sf / df, [], bool(amount.get("approximate"))
    else:
        edges = {}
        for index, e in enumerate(evidence):
            if e.get("state", "") != state or e.get("basis", "consumption") != basis:
                continue
            if e.get("convention") and e["convention"] != convention:
                continue
            if e.get("context") and e["context"] != context:
                continue
            a, b = e["from_amount"], e["to_amount"]
            numeric_ratio = proportional_ratio(a, b)
            if not numeric_ratio:
                continue
            ak, af = token(a.get("unit"), convention)
            bk, bf = token(b.get("unit"), convention)
            if ak == bk:
                continue
            r = numeric_ratio * bf / af
            priority = e.get("priority", 3)
            approx = e.get("certainty") == "estimated" or a.get("approximate") or b.get("approximate")
            identity = e.get("id", str(index))
            edges.setdefault(ak, []).append((bk, r, priority, approx, identity))
            edges.setdefault(bk, []).append((ak, 1/r, priority, approx, identity))
        queue = deque([(src, F(1), [], False, [], {src})])
        found = []
        while queue:
            node, ratio, path, approx, ranks, visited = queue.popleft()
            if len(path) >= 4:
                continue
            for nxt, factor, rank, uncertain, identity in edges.get(node, []):
                if nxt in visited:
                    continue
                p, r = path + [identity], ranks + [rank]
                v = ratio * factor
                if nxt == dst:
                    found.append((max(r), len(p), v, p, approx or uncertain))
                else:
                    queue.append((nxt, v, p, approx or uncertain, r, visited | {nxt}))
            if len(queue) > 2000:
                return {"status": "conflict", "reason": "Too many evidence paths"}
        if not found:
            return {"status": "unavailable", "reason": "No applicable evidence"}
        found.sort(key=lambda f: (f[0], f[1], f[3]))
        rank, length, ratio, path, estimated = found[0]
        if any(f[2] != ratio for f in found):
            return {"status": "conflict", "reason": "Applicable evidence disagrees", "paths": [f[3] for f in found[:20]]}
        ratio *= sf / df
        estimated = bool(estimated or amount.get("approximate"))
    result = dict(amount)
    for field in ("value", "min", "max"):
        if result.get(field) is not None:
            result[field] = str(F(result[field]) * ratio)
    result.update(unit=target, source_unit=None, approximate=estimated)
    details = [{"id": e.get("id"), "source": e.get("source", "recipe package"),
                "certainty": e.get("certainty", "exact")} for e in evidence if e.get("id") in path]
    return {"status": "estimated" if estimated else "exact", "amount": result,
            "path": path, "evidence": details, "version": VERSION, "basis": basis, "state": state}


def normalize_sum(amount, convention):
    """Reduce compatible sum terms to a single range before applying food evidence."""
    if not amount.get("sum"):
        return amount
    from platform_app.measurements import sum_amounts
    from platform_app.ingredient_models import Amount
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
        edge("per-item", {"value": "1", "unit": original.get("unit")}, part,
             "estimated" if part.get("approximate") else "exact")
    for i, eq in enumerate(choice.get("equivalents") or []):
        edge("author-" + str(i), original, eq["amount"], eq.get("certainty", "exact"),
             eq.get("basis", "consumption"), eq.get("context", ""), eq.get("convention"))
        evidence[-1]["state"] = eq.get("state") or state
        evidence[-1]["source"] = eq.get("source", "author")
    return evidence


def choice_conversion(choice, target, convention, records, basis="consumption", context=""):
    """Convert one choice without counting its alternative representations twice."""
    amount = normalize_sum(choice.get("amount") or {}, convention)
    choice = {**choice, "amount": amount}
    state = choice.get("state") or ""
    facts = choice_evidence(choice)
    for record in records:
        if (key(record["food"]) != key(choice["food"]) or record["provenance"] == "accepted_estimate"
                or key(record.get("form") or "") != key(choice.get("form_constraint") or "")):
            continue
        facts.append({**record, "priority": {"measured": 2, "reviewed_reference": 3, "derived": 4}[record["provenance"]]})
    if basis == "usable" and choice.get("basis") != "usable":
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
        usable_facts = [e for e in facts if e.get("state", "") == y["state"]]
        result = resolve(yielded, target, convention, usable_facts, state=y["state"], basis="usable", context=context)
        if result.get("path") is not None:
            result["path"] = ["yield", *result["path"]]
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
    for r in records:
        if key(r["food"]) == key(choice["food"]) and r["provenance"] != "accepted_estimate":
            units.extend([r["from_amount"]["unit"], r["to_amount"]["unit"]])
    return list(dict.fromkeys(units))


class AccountingPreference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    food: str = Field(min_length=1, max_length=300)
    state: str = Field(default="", max_length=100)
    basis: Literal["purchase", "consumption", "usable"]
    unit: str = Field(min_length=1, max_length=80)


def read_accounting(connection, actor):
    rows = execute(connection, """SELECT food_key, state, basis, unit FROM measurement_preferences
        WHERE household_id=:h ORDER BY food_key, state, basis""", h=actor["household_id"]).mappings().all()
    return [dict(row) for row in rows]


def save_accounting(engine, actor, payload):
    import hashlib
    from platform_app.recipes import lookup_operation
    data = payload.model_dump(exclude={"operation_id"})
    if not key(payload.food) or not payload.unit.strip():
        raise HTTPException(422, "Food and unit cannot be blank")
    fingerprint = hashlib.sha256(encode({"action": "measurement.accounting", **data}).encode()).hexdigest()
    with write_transaction(engine) as connection:
        prior = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if prior is not None:
            return prior
        execute(connection, """INSERT INTO measurement_preferences (household_id,food_key,state,basis,unit)
            VALUES (:h,:food,:state,:basis,:unit) ON CONFLICT(household_id,food_key,state,basis)
            DO UPDATE SET unit=excluded.unit""", h=actor["household_id"], food=key(payload.food),
            state=payload.state, basis=payload.basis, unit=payload.unit)
        record(connection, payload.operation_id, "measurement.accounting", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="measurement.accounting", source=payload.food, revision=None,
            result=payload.unit, choice="deliberate"))
        execute(connection, """INSERT INTO operations (actor_id,operation_id,payload_hash,response)
            VALUES (:actor,:op,:hash,:response)""", actor=actor["id"], op=payload.operation_id,
            hash=fingerprint, response=encode(data)
        )
        return data
