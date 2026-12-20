"""Household-scoped food identities and explicit, directed relationships."""
from datetime import datetime, timezone
from difflib import SequenceMatcher
import hashlib
import json
from fractions import Fraction
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid

from platform_app.catalog_values import key



class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Mutation(Model):
    operation_id: str = Field(min_length=1, max_length=128)


class CategoryCreate(Mutation):
    name: str = Field(min_length=1, max_length=100)


class FoodCreate(Mutation):
    name: str = Field(min_length=1, max_length=300)
    form: str = Field(default="", max_length=100)
    category_id: str | None = Field(default=None, max_length=128)


class AliasCreate(Mutation):
    name: str = Field(min_length=1, max_length=300)


class RelationCreate(Mutation):
    target_id: str = Field(min_length=1, max_length=128)
    kind: Literal["satisfies", "substitute"]
    note: str = Field(min_length=1, max_length=1000)
    quantity_factor: str | None = Field(default=None, max_length=40)
    requested_unit: str | None = Field(default=None, max_length=80)
    substitute_unit: str | None = Field(default=None, max_length=80)


def visible(connection, table, identity, household):
    # table is always a constant supplied by this module.
    row = one(connection, f"SELECT * FROM {table} WHERE id=:id AND (household_id IS NULL OR household_id=:household)",
              id=identity, household=household)
    if not row:
        raise HTTPException(404, "Catalog item not found")
    return dict(row)


def validate_choices(connection, document, household):
    for line in document.get("ingredients", []):
        for requirement in (line.get("interpretation") or {}).get("requirements", []):
            for choice in requirement["choices"]:
                if choice.get("food_id"):
                    food = visible(connection, "foods", choice["food_id"], household)
                    aliases = execute(connection, """SELECT normalized FROM food_aliases WHERE food_id=:id
                        AND (household_id IS NULL OR household_id=:h)""", id=food["id"], h=household).scalars().all()
                    if key(choice["food"]) not in [food["normalized"], *aliases]:
                        raise HTTPException(422, "Food wording does not match the selected catalog identity")
                evidence = choice.get("selection_evidence")
                if evidence:
                    if not choice.get("food_id"):
                        raise HTTPException(422, "Selection evidence requires a catalog identity")
                    for candidate in [evidence.get("suggestion"), *(evidence.get("alternatives") or [])]:
                        if candidate:
                            visible(connection, "foods", candidate, household)
                satisfaction = choice.get("satisfaction")
                substitution = choice.get("substitution")
                if satisfaction:
                    if substitution:
                        raise HTTPException(422, "A choice cannot be both a satisfaction and a substitution")
                    if not satisfaction.get("relation_id"):
                        if choice.get("food_id"):
                            raise HTTPException(422, "Portable satisfaction requires explicit catalog approval")
                    else:
                        relation = visible(connection, "food_relations", satisfaction["relation_id"], household)
                        target = visible(connection, "foods", relation["target_id"], household)
                        aliases = execute(connection, """SELECT normalized FROM food_aliases
                            WHERE food_id=:id AND (household_id IS NULL OR household_id=:h)""",
                            id=target["id"], h=household).scalars().all()
                        if (relation["kind"] != "satisfies" or relation["source_id"] != choice.get("food_id")
                                or key(satisfaction["requested_food"]) not in [target["normalized"], *aliases]
                                or (satisfaction.get("requested_form") is not None and key(satisfaction["requested_form"]) != target["form"])):
                            raise HTTPException(422, "Satisfaction does not match the approved relationship")
                        satisfaction["requested_form"] = target["form"] or None
                if substitution:
                    requested = substitution["requested_amount"]
                    actual = choice["amount"]
                    factor = substitution["quantity_factor"]
                    import re
                    try:
                        if not re.fullmatch(r"\d+(?:/\d+)?", factor):
                            raise ValueError()
                        ratio = Fraction(factor)
                        if (ratio <= 0 or requested["kind"] != "measured" or actual["kind"] != "measured"
                                or requested.get("sum") or actual.get("sum")):
                            raise ValueError()
                        for field in ("value", "min", "max"):
                            before, after = requested.get(field), actual.get(field)
                            if (before is None) != (after is None) or (before is not None and Fraction(before) * ratio != Fraction(after)):
                                raise ValueError()
                        if requested["approximate"] != actual["approximate"]:
                            raise ValueError()
                    except (ValueError, ZeroDivisionError):
                        raise HTTPException(422, "Substitution amount does not match the requested amount and factor")
                    if not substitution.get("relation_id"):
                        if choice.get("food_id"):
                            raise HTTPException(422, "Portable substitution requires explicit catalog approval")
                        continue
                    relation = visible(connection, "food_relations", substitution["relation_id"], household)
                    target = visible(connection, "foods", relation["target_id"], household)
                    target_aliases = execute(connection, """SELECT normalized FROM food_aliases
                        WHERE food_id=:id AND (household_id IS NULL OR household_id=:h)""",
                        id=target["id"], h=household).scalars().all()
                    if (relation["kind"] != "substitute" or relation["source_id"] != choice.get("food_id")
                            or (choice.get("amount") or {}).get("kind") != "measured"
                            or key(requested.get("unit") or "") != relation["requested_unit"]
                            or key((choice.get("amount") or {}).get("unit") or "") != relation["substitute_unit"]
                            or relation["quantity_factor"] != substitution["quantity_factor"]
                            or key(substitution["requested_food"]) not in [target["normalized"], *target_aliases]
                            or (substitution.get("requested_form") is not None and key(substitution["requested_form"]) != target["form"])):
                        raise HTTPException(422, "Substitution does not match the approved relationship")
                    substitution["requested_form"] = target["form"] or None


def search(connection, household, query):
    q = key(query)
    if not q:
        return []
    foods = execute(connection, """SELECT * FROM foods WHERE household_id IS NULL OR household_id=:h""",
                    h=household).mappings().all()
    aliases = execute(connection, """SELECT food_id, normalized FROM food_aliases
        WHERE household_id IS NULL OR household_id=:h""", h=household).mappings().all()
    names = {}
    for alias in aliases:
        names.setdefault(alias["food_id"], []).append(alias["normalized"])
    ranked = []
    for food in foods:
        candidates = [(food["normalized"], "name")] + [(a, "alias") for a in names.get(food["id"], [])]
        score, basis = max((1.0 if n == q else 0.85 if n.startswith(q + " ") else
                            0.75 if q.startswith(n + " ") else SequenceMatcher(None, q, n).ratio() * 0.65, kind)
                           for n, kind in candidates)
        if score >= 0.35:
            ranked.append({**dict(food), "score": round(score, 4), "basis": basis})
    # Suggestions use only direct incoming relationships.
    exact = {f["id"] for f in ranked if f["score"] == 1.0}
    by_id = {f["id"]: f for f in foods}
    existing = {f["id"]: f for f in ranked}
    relations = execute(connection, """SELECT * FROM food_relations
        WHERE household_id IS NULL OR household_id=:h ORDER BY kind,id""", h=household).mappings()
    for relation in relations:
        if relation["target_id"] not in exact:
            continue
        source = by_id.get(relation["source_id"])
        if source is None or source["id"] in exact:
            continue
        entry = existing.get(source["id"])
        if entry is None:
            entry = {**dict(source), "score": 0.8, "basis": relation["kind"]}
            ranked.append(entry)
            existing[source["id"]] = entry
        target = by_id[relation["target_id"]]
        entry.setdefault("relationships", []).append({**dict(relation), "target_name": target["name"], "target_form": target["form"]})
    return sorted(ranked, key=lambda f: (-f["score"], f["name"].casefold(), f["id"]))[:20]


def mutate(engine, actor, payload, action, perform):
    fingerprint = hashlib.sha256(encode({"action": action, **payload.model_dump()}).encode()).hexdigest()
    with write_transaction(engine) as c:
        previous = one(c, "SELECT * FROM catalog_operations WHERE actor_id=:a AND operation_id=:o",
                       a=actor["id"], o=payload.operation_id)
        if previous:
            if previous["payload_hash"] != fingerprint:
                raise HTTPException(409, "Operation key was used for different input")
            return json.loads(previous["response"])
        result = perform(c)
        execute(c, "INSERT INTO catalog_operations VALUES (:a,:o,:hash,:response)",
                a=actor["id"], o=payload.operation_id, hash=fingerprint, response=encode(result))
        record(c, "catalog:" + payload.operation_id, action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action=action, source=result["id"], revision=None, result="approved", choice="deliberate"))
        return result


def clean_name(name):
    name = name.strip()
    if not name:
        raise HTTPException(422, "A name is required")
    return name


def create_category(c, actor, payload):
    name = clean_name(payload.name)
    h = actor["household_id"]
    if one(c, """SELECT id FROM food_categories WHERE normalized=:n AND
        (household_id IS NULL OR household_id=:h)""", n=key(name), h=h):
        raise HTTPException(409, "Category already exists")
    identity = uid()
    execute(c, "INSERT INTO food_categories VALUES (:id,:h,:name,:n)", id=identity, h=h, name=name, n=key(name))
    return visible(c, "food_categories", identity, h)


def create_food(c, actor, payload):
    name = clean_name(payload.name)
    h = actor["household_id"]
    if payload.category_id:
        visible(c, "food_categories", payload.category_id, h)
    if one(c, """SELECT id FROM food_aliases WHERE normalized=:n AND
        (household_id IS NULL OR household_id=:h)""", n=key(name), h=h):
        raise HTTPException(409, "Name already belongs to a food alias")
    if one(c, """SELECT id FROM foods WHERE normalized=:n AND form=:form
        AND (household_id IS NULL OR household_id=:h)""", n=key(name), form=key(payload.form), h=h):
        raise HTTPException(409, "Food already exists; select its identity")
    identity = uid()
    execute(c, """INSERT INTO foods(id,household_id,name,normalized,form,category_id,status)
        VALUES (:id,:h,:name,:n,:form,:category,'draft')""", id=identity, h=h, name=name,
        n=key(name), form=key(payload.form), category=payload.category_id)
    return visible(c, "foods", identity, h)


def approve_food(c, actor, identity):
    h = actor["household_id"]
    food = visible(c, "foods", identity, h)
    if food["household_id"] != h:
        raise HTTPException(403, "Curated foods are read-only")
    execute(c, "UPDATE foods SET status='approved' WHERE id=:id", id=identity)
    return visible(c, "foods", identity, h)


def create_alias(c, actor, identity, payload):
    h = actor["household_id"]
    visible(c, "foods", identity, h)
    name = clean_name(payload.name)
    normalized = key(name)
    if one(c, """SELECT id FROM food_aliases WHERE normalized=:n AND
        (household_id IS NULL OR household_id=:h)""", n=normalized, h=h) or one(c, """SELECT id FROM foods
        WHERE normalized=:n AND (household_id IS NULL OR household_id=:h)""", n=normalized, h=h):
        raise HTTPException(409, "Name already belongs to a food or alias")
    result = uid()
    execute(c, "INSERT INTO food_aliases VALUES (:id,:h,:food,:name,:n)",
            id=result, h=h, food=identity, name=name, n=normalized)
    return {"id": result, "food_id": identity, "name": name}


def create_relation(c, actor, identity, payload):
    h = actor["household_id"]
    visible(c, "foods", identity, h)
    visible(c, "foods", payload.target_id, h)
    rows = execute(c, """SELECT source_id,target_id,kind FROM food_relations
        WHERE household_id IS NULL OR household_id=:h""", h=h).mappings().all()
    if any(r["source_id"] == identity and r["target_id"] == payload.target_id and r["kind"] == payload.kind for r in rows):
        raise HTTPException(409, "Relationship already exists")
    edges = {}
    for row in rows:
        edges.setdefault(row["source_id"], []).append(row["target_id"])
    pending, seen = [payload.target_id], set()
    while pending:
        node = pending.pop()
        if node == identity:
            raise HTTPException(422, "Relationship would create a cycle")
        if node not in seen:
            seen.add(node)
            pending.extend(edges.get(node, []))
    factor = None
    if payload.kind == "substitute":
        try:
            import re
            if not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", payload.quantity_factor or ""):
                raise ValueError()
            ratio = Fraction(payload.quantity_factor or "")
            if ratio <= 0 or len(str(ratio)) > 40:
                raise ValueError()
            factor = str(ratio)
            if not payload.requested_unit or not payload.substitute_unit:
                raise ValueError()
        except (ValueError, ZeroDivisionError):
            raise HTTPException(422, "Provide a positive quantity factor for a substitution")
    elif any(x is not None for x in (payload.quantity_factor, payload.requested_unit, payload.substitute_unit)):
        raise HTTPException(422, "Satisfaction does not use a quantity factor")
    result = uid()
    execute(c, """INSERT INTO food_relations(id,household_id,source_id,target_id,kind,note,quantity_factor,requested_unit,substitute_unit)
        VALUES (:id,:h,:source,:target,:kind,:note,:factor,:requested,:subunit)""", id=result, h=h, source=identity,
        target=payload.target_id, kind=payload.kind, note=clean_name(payload.note), factor=factor,
        requested=key(payload.requested_unit) if payload.requested_unit else None,
        subunit=key(payload.substitute_unit) if payload.substitute_unit else None)
    return {"id": result, "source_id": identity, "target_id": payload.target_id, "kind": payload.kind, "quantity_factor": factor}


def detail(c, household, identity):
    food = visible(c, "foods", identity, household)
    aliases = execute(c, """SELECT id,name FROM food_aliases WHERE food_id=:id AND
        (household_id IS NULL OR household_id=:h) ORDER BY name""", id=identity, h=household).mappings().all()
    relations = execute(c, """SELECT r.*, s.name AS source_name,t.name AS target_name FROM food_relations r
        JOIN foods s ON s.id=r.source_id JOIN foods t ON t.id=r.target_id
        WHERE (r.source_id=:id OR r.target_id=:id) AND (r.household_id IS NULL OR r.household_id=:h)
        ORDER BY r.id""", id=identity, h=household).mappings().all()
    recipes = execute(c, """SELECT r.id,v.document FROM recipes r JOIN revisions v ON v.id=r.head_id
        WHERE r.household_id=:h AND r.archived=0""", h=household).mappings().all()
    usage = []
    for row in recipes:
        doc = json.loads(row["document"])
        if any(ch.get("food_id") == identity for line in doc.get("ingredients", [])
               for req in (line.get("interpretation") or {}).get("requirements", []) for ch in req["choices"]):
            usage.append({"id": row["id"], "title": doc["title"]})
    from platform_app.measurement_evidence import list_evidence, read_accounting
    from platform_app.groceries import defaults
    actor = {"household_id": household}
    evidence = [e for e in list_evidence(c, actor) if e.get("food_id") == identity]
    accounting = [r for r in read_accounting(c, actor) if r["food_key"] == "id:" + identity]
    purchases = [r for r in defaults(c, household).values() if r["food_id"] == identity]
    balances = [dict(r) for r in execute(c, """SELECT unit,state,basis,value,estimated,stale FROM stock_balances
        WHERE household_id=:h AND food_id=:id ORDER BY unit,state,basis""", h=household, id=identity).mappings()]
    history = [dict(r) for r in execute(c, """SELECT id,action,unit,after_value,created_at FROM stock_changes
        WHERE household_id=:h AND food_id=:id ORDER BY sequence DESC LIMIT 20""", h=household, id=identity).mappings()]
    return {**food, "aliases": [dict(a) for a in aliases], "relations": [dict(r) for r in relations], "recipes": usage,
            "knowledge": {"evidence": evidence, "accounting": accounting, "purchase_defaults": purchases,
                          "stock": balances, "history": history}}
