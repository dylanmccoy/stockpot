"""Household-scoped food identities and explicit, directed relationships.

`visible` returns the row of the ID it was given, also for a food that was merged into another.
Everything else here answers for the foods that are in use now.
"""
from collections.abc import Set
from datetime import datetime, timezone
from difflib import SequenceMatcher
from fractions import Fraction
import re
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import food_redirects, operations, recipe_foods
from platform_app.database import one
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid

from platform_app.catalog_values import key, same_but_for_number
from platform_app.ingredient_models import every_requirement
from platform_app.refusals import refuse

SEARCH_LIMIT, HISTORY_LIMIT, PICK_LIMIT = 20, 20, 10


# What the routes for categories and new foods reply. These only document, as in measurement_evidence.py.
class SavedCategory(TypedDict):
    id: str
    household_id: Annotated[str | None, Field(description="Null for one of the app's own.")]
    name: str
    normalized: str


class Categories(TypedDict):
    categories: list[SavedCategory]


class SavedFood(TypedDict):
    id: str
    household_id: Annotated[str | None, Field(description="Null for one of the app's own.")]
    name: str
    normalized: str
    form: str
    category_id: str | None
    state: Literal["curated", "draft", "approved"]


class PickedFood(TypedDict):
    id: str
    name: str
    form: str


class RecipesWithFoods(TypedDict):
    foods: Annotated[list[PickedFood], Field(description="Those in use now that the IDs stand for, each once, in the order asked.")]
    recipe_ids: Annotated[list[str], Field(description="Archived recipes too.")]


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


# What a search replies. These only document, as in measurement_evidence.py.
class SavedRelation(TypedDict):
    id: str
    household_id: str | None
    source_id: str
    target_id: str
    kind: Literal["satisfies", "substitute"]
    note: str
    quantity_factor: str | None
    requested_unit: str | None
    substitute_unit: str | None


class OfferedRelation(SavedRelation):
    target_name: str
    target_form: str


class FoundFood(SavedFood):
    """`basis` says what matched: its `name`, an `alias`, or how it relates to the food that did."""
    score: Annotated[float, Field(description="1 for the same name, 0.95 for one that differs only in number.")]
    basis: Literal["name", "alias", "satisfies", "substitute"]
    relationships: NotRequired[list[OfferedRelation]]


class FoodResults(TypedDict):
    foods: list[FoundFood]
    foods_truncated: bool


def visible(connection, table, identity, household):
    # table is always a constant supplied by this module.
    row = one(connection, f"SELECT * FROM {table} WHERE id=:id AND (household_id IS NULL OR household_id=:household)",
              id=identity, household=household)
    if not row:
        raise HTTPException(404, "Catalog item not found")
    return dict(row)


def the_food_named(connection, household, name):
    """The food in use that has exactly this name, or None if none or several have it."""
    redirects = food_redirects.saved(connection, household)
    found = execute(connection, """SELECT id FROM foods WHERE normalized=:name AND (household_id IS NULL OR household_id=:h)
        UNION SELECT food_id FROM food_aliases WHERE normalized=:name AND (household_id IS NULL OR household_id=:h)""",
                    name=key(name), h=household).scalars()
    foods = {food_redirects.resolve(redirects, food) for food in found}
    return visible(connection, "foods", foods.pop(), household) if len(foods) == 1 else None


def names_for(connection, household, redirects, food_id):
    """Every name a choice of this food may use: its own, its aliases' and those of each food merged with it."""
    return set(execute(connection, """SELECT normalized FROM foods WHERE id IN (SELECT value FROM json_each(:foods))
        UNION SELECT normalized FROM food_aliases WHERE food_id IN (SELECT value FROM json_each(:foods))
        AND (household_id IS NULL OR household_id=:h)""", h=household,
        foods=encode(food_redirects.alike(redirects, food_id))).scalars())


def retired_relations(connection, household):
    """The IDs of the relationships this household stopped using in a merge. Their rows stay for what names them."""
    return set(execute(connection, "SELECT relation_id FROM retired_relations WHERE household_id=:h", h=household).scalars())


def live_relations(connection, household, redirects, returning: Set[str] = frozenset()):
    """The household's relationships between the foods that are in use now, by ID.

    One that a merge retired or that is between two foods that became the same is gone. Where several
    became the same, the one whose foods were merged most recently counts, and one that names both
    foods in use comes first. `returning` has the IDs of retired ones to count all the same.
    """
    retired = retired_relations(connection, household).difference(returning)
    relations = [dict(row) for row in execute(connection, """SELECT * FROM food_relations
        WHERE household_id IS NULL OR household_id=:h ORDER BY id""", h=household).mappings() if row["id"] not in retired]
    if not redirects:
        return relations
    found = {}
    for relation in relations:
        ends = [relation["source_id"], relation["target_id"]]
        distance = sum(food_redirects.alike(redirects, food).index(food) for food in ends)
        source, target = (food_redirects.resolve(redirects, food) for food in ends)
        place = relation["kind"], source, target
        if source != target and (place not in found or distance < found[place][0]):
            found[place] = distance, {**relation, "source_id": source, "target_id": target}
    return sorted((relation for _, relation in found.values()), key=lambda relation: relation["id"])


def _requested_form(connection, household, redirects, target, sent):
    """The form to save for the food a relationship stands in for, or a refusal when it has another.

    A merged food can differ from its survivor in form. A recipe from before the merge keeps the old one.
    """
    survivor = visible(connection, "foods", food_redirects.resolve(redirects, target["id"]), household)
    forms = (survivor["form"], target["form"])
    if sent is None:
        return None if "" in forms else survivor["form"]
    return (key(sent) or None) if key(sent) in forms else False


def _approved(relation, kind, choice, redirects):
    """Whether this relationship is of that kind and starts at the chosen food."""
    return relation["kind"] == kind and choice.get("food_id") is not None and (
        food_redirects.resolve(redirects, relation["source_id"]) == food_redirects.resolve(redirects, choice["food_id"]))


def stands_in(redirects, relations, requested, actual):
    """Whether one food is the one asked for, or satisfies it by one of these live relationships."""
    requested, actual = (food_redirects.resolve(redirects, food) for food in (requested, actual))
    return requested == actual or any(
        (relation["source_id"], relation["target_id"], relation["kind"]) == (actual, requested, "satisfies")
        for relation in relations)


def validate_choices(connection, document, household, redirects=None):
    """Refuse a choice whose food, wording or relationship does not match the catalog. Keeps every ID as sent.

    Pass `redirects` to ask what the household's catalog would say with other ones.
    """
    redirects = food_redirects.saved(connection, household) if redirects is None else redirects
    for _, requirement in every_requirement(document):
        for choice in requirement["choices"]:
            if choice.get("food_id"):
                food = visible(connection, "foods", choice["food_id"], household)
                if key(choice["food"]) not in names_for(connection, household, redirects, food["id"]):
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
                    if (not _approved(relation, "satisfies", choice, redirects)
                            or key(satisfaction["requested_food"]) not in names_for(connection, household, redirects, target["id"])
                            or (form := _requested_form(connection, household, redirects, target, satisfaction.get("requested_form"))) is False):
                        raise HTTPException(422, "Satisfaction does not match the approved relationship")
                    satisfaction["requested_form"] = form
            if substitution:
                requested = substitution["requested_amount"]
                actual = choice["amount"]
                factor = substitution["quantity_factor"]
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
                if (not _approved(relation, "substitute", choice, redirects)
                        or (choice.get("amount") or {}).get("kind") != "measured"
                        or key(requested.get("unit") or "") != relation["requested_unit"]
                        or key((choice.get("amount") or {}).get("unit") or "") != relation["substitute_unit"]
                        or relation["quantity_factor"] != substitution["quantity_factor"]
                        or key(substitution["requested_food"]) not in names_for(connection, household, redirects, target["id"])
                        or (form := _requested_form(connection, household, redirects, target, substitution.get("requested_form"))) is False):
                    raise HTTPException(422, "Substitution does not match the approved relationship")
                substitution["requested_form"] = form


def search(connection, household, query, limit=SEARCH_LIMIT):
    """The closest foods to a name, best first. The name of a food merged into another finds that one.

    Among equal matches come the household's own foods, then those it has ever had in stock, then by name.
    """
    q = key(query)
    if not q:
        return []
    redirects = food_redirects.saved(connection, household)
    everything = execute(connection, """SELECT * FROM foods WHERE household_id IS NULL OR household_id=:h""",
                         h=household).mappings().all()
    foods = [food for food in everything if food["id"] not in redirects]
    aliases = execute(connection, """SELECT food_id, normalized FROM food_aliases
        WHERE household_id IS NULL OR household_id=:h""", h=household).mappings().all()
    names = {}
    for name in [*aliases, *({"food_id": food["id"], **food} for food in everything if food["id"] in redirects)]:
        names.setdefault(food_redirects.resolve(redirects, name["food_id"]), []).append(name["normalized"])
    ranked = []
    for food in foods:
        candidates = [(food["normalized"], "name")] + [(a, "alias") for a in names.get(food["id"], [])]
        score, basis = max((1.0 if n == q else 0.95 if same_but_for_number(n, q) else 0.85 if n.startswith(q + " ") else
                            0.75 if q.startswith(n + " ") else SequenceMatcher(None, q, n).ratio() * 0.65, kind)
                           for n, kind in candidates)
        if score >= 0.35:
            ranked.append({**dict(food), "score": round(score, 4), "basis": basis})
    # Suggestions use only direct incoming relationships.
    exact = {f["id"] for f in ranked if f["score"] == 1.0} or {f["id"] for f in ranked if f["score"] == 0.95}
    by_id = {f["id"]: f for f in foods}
    existing = {f["id"]: f for f in ranked}
    for relation in sorted(live_relations(connection, household, redirects), key=lambda relation: relation["kind"]):
        if relation["target_id"] not in exact:
            continue
        source = by_id.get(relation["source_id"])
        if source is None or source["id"] in exact:
            continue
        entry = existing.get(source["id"])
        if entry is None:
            entry = {**dict(source), "score": 0, "basis": relation["kind"]}
            ranked.append(entry)
            existing[source["id"]] = entry
        # Above a food that only shares the first word, or twenty of those would cut this one off.
        entry["score"] = max(entry["score"], 0.9)
        target = by_id[relation["target_id"]]
        entry.setdefault("relationships", []).append({**relation, "target_name": target["name"], "target_form": target["form"]})
    held = _ever_held(connection, household, redirects)
    return sorted(ranked, key=lambda f: (-f["score"], f["household_id"] is None, f["id"] not in held,
                                         f["name"].casefold(), f["id"]))[:limit]


def _ever_held(connection, household, redirects):
    """The foods in use now that the household has ever had some of.

    An entry that was undone does not count. Nor does one that a merge brought in: the merged food has its own
    entries, which count for the survivor until the merge is undone.
    """
    return {food_redirects.resolve(redirects, food) for food in execute(connection, """SELECT DISTINCT food_id
        FROM stock_changes c WHERE household_id=:h AND action NOT IN ('mode','transfer') AND after_value NOT IN ('0','out','unknown')
        AND NOT EXISTS (SELECT 1 FROM stock_changes u WHERE u.reverses_id=c.id)""", h=household).scalars()}


def mutate(engine, actor, payload, action, perform, **target):
    """`target` names the record in the URL, unless `action` does."""
    def change(c):
        result = perform(c)
        record(c, "catalog:" + payload.operation_id, action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action=action, source=result["id"], revision=None, result="approved", choice="deliberate"))
        return result

    return operations.run(engine, actor, payload.operation_id, action, operations.sent(payload, **target), change, about=[])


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
        raise refuse(409, "already_exists", "Category already exists")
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
        raise refuse(409, "already_exists", "Name already belongs to a food alias", name=name)
    if one(c, """SELECT id FROM foods WHERE normalized=:n AND form=:form
        AND (household_id IS NULL OR household_id=:h)""", n=key(name), form=key(payload.form), h=h):
        raise refuse(409, "already_exists", "Food already exists; select its identity", name=name)
    identity = uid()
    execute(c, """INSERT INTO foods(id,household_id,name,normalized,form,category_id,state)
        VALUES (:id,:h,:name,:n,:form,:category,'draft')""", id=identity, h=h, name=name,
        n=key(name), form=key(payload.form), category=payload.category_id)
    return visible(c, "foods", identity, h)


def approve_food(c, actor, identity):
    h = actor["household_id"]
    visible(c, "foods", identity, h)
    identity = food_redirects.resolve(food_redirects.saved(c, h), identity)
    food = visible(c, "foods", identity, h)
    if food["household_id"] != h:
        raise HTTPException(403, "Curated foods are read-only")
    execute(c, "UPDATE foods SET state='approved' WHERE id=:id", id=identity)
    return visible(c, "foods", identity, h)


def create_alias(c, actor, identity, payload):
    h = actor["household_id"]
    visible(c, "foods", identity, h)
    identity = food_redirects.resolve(food_redirects.saved(c, h), identity)
    name = clean_name(payload.name)
    normalized = key(name)
    if one(c, """SELECT id FROM food_aliases WHERE normalized=:n AND
        (household_id IS NULL OR household_id=:h)""", n=normalized, h=h) or one(c, """SELECT id FROM foods
        WHERE normalized=:n AND (household_id IS NULL OR household_id=:h)""", n=normalized, h=h):
        raise refuse(409, "already_exists", "Name already belongs to a food or alias")
    result = uid()
    execute(c, "INSERT INTO food_aliases VALUES (:id,:h,:food,:name,:n)",
            id=result, h=h, food=identity, name=name, n=normalized)
    return {"id": result, "food_id": identity, "name": name}


def create_relation(c, actor, identity, payload):
    h = actor["household_id"]
    visible(c, "foods", identity, h)
    visible(c, "foods", payload.target_id, h)
    redirects = food_redirects.saved(c, h)
    identity, target = (food_redirects.resolve(redirects, food) for food in (identity, payload.target_id))
    rows = live_relations(c, h, redirects)
    if any(r["source_id"] == identity and r["target_id"] == target and r["kind"] == payload.kind for r in rows):
        raise refuse(409, "already_exists", "Relationship already exists")
    edges = {}
    for row in rows:
        edges.setdefault(row["source_id"], []).append(row["target_id"])
    pending, seen = [target], set()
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
    units = [key(unit) if unit else None for unit in (payload.requested_unit, payload.substitute_unit)]
    if retired := _retired_before(c, h, identity, target, payload.kind):
        # Its row never went, and recipes can name it. So it comes back as it was approved.
        if [retired["quantity_factor"], retired["requested_unit"], retired["substitute_unit"]] != [factor, *units]:
            raise refuse(409, "already_exists", "This relationship was approved before, with other amounts")
        execute(c, "DELETE FROM retired_relations WHERE household_id=:h AND relation_id=:r", h=h, r=retired["id"])
        return {name: retired[name] for name in ("id", "source_id", "target_id", "kind", "quantity_factor")}
    result = uid()
    execute(c, """INSERT INTO food_relations(id,household_id,source_id,target_id,kind,note,quantity_factor,requested_unit,substitute_unit)
        VALUES (:id,:h,:source,:target,:kind,:note,:factor,:requested,:subunit)""", id=result, h=h, source=identity,
        target=target, kind=payload.kind, note=clean_name(payload.note), factor=factor,
        requested=units[0], subunit=units[1])
    return {"id": result, "source_id": identity, "target_id": target, "kind": payload.kind, "quantity_factor": factor}


def _retired_before(c, household, source, target, kind):
    """The relationship between these two foods that the household stopped using in a merge, or None."""
    return one(c, """SELECT r.* FROM food_relations r JOIN retired_relations t ON t.relation_id=r.id AND t.household_id=:h
        WHERE r.source_id=:source AND r.target_id=:target AND r.kind=:kind ORDER BY r.household_id IS NULL LIMIT 1""",
        h=household, source=source, target=target, kind=kind)


def detail(c, household, identity):
    """The food an ID stands for now, with the names, relationships and recipes of each food merged into it."""
    asked = visible(c, "foods", identity, household)
    redirects = food_redirects.saved(c, household)
    foods = food_redirects.alike(redirects, identity)
    food = visible(c, "foods", foods[0], household)
    aliases = execute(c, """SELECT id,name FROM food_aliases WHERE food_id IN (SELECT value FROM json_each(:foods))
        AND (household_id IS NULL OR household_id=:h)
        UNION ALL SELECT id,name FROM foods WHERE id IN (SELECT value FROM json_each(:merged)) ORDER BY name""",
        foods=encode(foods), merged=encode(foods[1:]), h=household).mappings().all()
    relations = [{**relation, "source_name": visible(c, "foods", relation["source_id"], household)["name"],
                  "target_name": visible(c, "foods", relation["target_id"], household)["name"]}
                 for relation in live_relations(c, household, redirects)
                 if food["id"] in (relation["source_id"], relation["target_id"])]
    recipes = execute(c, """SELECT r.id, json_extract(v.document, '$.title') AS title FROM recipes r JOIN revisions v ON v.id=r.head_id
        WHERE r.id IN (SELECT value FROM json_each(:using)) AND r.archived=0 ORDER BY r.rowid""",
        using=encode(recipe_foods.using(c, household, [foods]))).mappings().all()
    return {**food, "aliases": [dict(a) for a in aliases], "relations": relations, "recipes": [dict(recipe) for recipe in recipes],
            "merged_from": None if asked["id"] == food["id"] else {"id": asked["id"], "name": asked["name"]}}


def recipes_with(c, household, identities):
    """The recipes that use every one of these foods, with the foods in use now that the IDs stand for.

    A recipe also uses a food when it asks for one that satisfies it, or for one that it satisfies.
    """
    asked = [visible(c, "foods", identity, household)["id"] for identity in identities]
    redirects = food_redirects.saved(c, household)
    foods = [*dict.fromkeys(food_redirects.resolve(redirects, identity) for identity in asked)]
    satisfying = [relation for relation in live_relations(c, household, redirects) if relation["kind"] == "satisfies"]
    wanted = []
    for food in foods:
        near = {relation[end] for relation in satisfying if food in (relation["source_id"], relation["target_id"])
                for end in ("source_id", "target_id")}
        wanted.append(sorted(same for each in {food, *near} for same in food_redirects.alike(redirects, each)))
    found = [visible(c, "foods", food, household) for food in foods]
    return {"foods": [{name: food[name] for name in ("id", "name", "form")} for food in found],
            "recipe_ids": recipe_foods.using(c, household, wanted)}
