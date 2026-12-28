"""Revision comparison and explicit recipe lifecycle operations."""

from datetime import datetime, timezone
from difflib import SequenceMatcher
import hashlib
import json
import re
from typing import Any, Literal, NotRequired, TypedDict

from fastapi import HTTPException
from pydantic import Field

from platform_app import (
    challenge_decisions, components, conversion_jobs, cook_sessions, food_resolution, groceries, grocery_meals, meal_completion, meals,
    operations, planned_meals, recipe_facts, recipe_foods, recipe_pictures, recipe_tags, recipe_words, shopping,
)
from platform_app.contracts import StrictModel
from platform_app.database import one
from platform_app.observations import Observation, record
from platform_app.recipes import canonical_document, Document, Save, encode, execute, promote_group_labels, read_recipe, reidentify, uid, write_recipe
from platform_app.refusals import refuse
from platform_app.stale import recipe_changed, stale_edit


class Action(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    base_revision: str


class Restore(Action):
    revision_id: str
    reason: str | None = Field(default=None, max_length=500)


class Fork(Restore):
    title: str | None = Field(default=None, min_length=1, max_length=300)


class PurgePreview(StrictModel):
    base_revision: str = Field(min_length=1, max_length=128)


class Purge(Action):
    preview_digest: str = Field(min_length=1, max_length=128)


def revision(connection, recipe_id, revision_id):
    row = one(connection, """SELECT v.*, u.username AS actor FROM revisions v
        JOIN users u ON u.id = v.actor_id WHERE v.id = :id AND v.recipe_id = :recipe""",
        id=revision_id, recipe=recipe_id)
    if not row:
        raise HTTPException(404, "Revision not found")
    return {"id": row["id"], "number": row["number"], "parent_id": row["parent_id"],
            "actor": row["actor"], "created_at": row["created_at"], "reason": row["reason"],
            "document": json.loads(row["document"])}


def quantity_parts(value):
    number = r"(?:\d+(?:[./]\d+)?(?:\s+\d+/\d+)?(?:\s*[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])?|[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])"
    match = re.match(r"^\s*(" + number + r"(?:\s*[-–]\s*" + number + r")?)\s*([^\d\s].*)$", value)
    return (match.group(1), match.group(2).strip()) if match else None


def _kind(before, after):
    return "added" if before is None else "removed" if after is None else "replaced"


def compare(before, after):
    def aligned(document, other):
        result = canonical_document(document)
        for field, groups in (("ingredients", "ingredient_groups"), ("steps", "instruction_groups")):
            if result[groups]:
                continue
            titles = {g["title"]: g["id"] for g in other.get(groups, [])}
            found = {}
            for line in result[field]:
                label = line.get("group")
                if not label:
                    continue
                if label not in found:
                    found[label] = titles.get(label, "legacy:" + label)
                line["group"] = found[label]
            result[groups] = [{"id": identity, "title": title} for title, identity in found.items()]
        return result

    before, after = aligned(before, after), aligned(after, before)
    changes = []
    if before.get("engineering") != after.get("engineering"):
        changes.append({"kind": "replaced", "field": "engineering",
                        "before": before.get("engineering"), "after": after.get("engineering")})
    if before["title"] != after["title"]:
        changes.append({"kind": "title", "before": before["title"], "after": after["title"]})
    changes += recipe_facts.changes(before, after)
    for field in components.FIELDS:
        old = {entry["id"]: entry for entry in before.get(field, [])}
        new = {entry["id"]: entry for entry in after.get(field, [])}
        for identity in {**old, **new}:
            prior, entry = old.get(identity), new.get(identity)
            if prior != entry:
                changes.append({"kind": _kind(prior, entry), "field": field, "id": identity,
                                **({"before": prior} if prior else {}), **({"after": entry} if entry else {})})

    def moved_ids(old, new):
        old_ids = {item["id"] for item in old}
        new_ids = {item["id"] for item in new}
        a = [item["id"] for item in old if item["id"] in new_ids]
        b = [item["id"] for item in new if item["id"] in old_ids]
        stable = set()
        for match in SequenceMatcher(a=a, b=b, autojunk=False).get_matching_blocks():
            stable.update(a[match.a:match.a + match.size])
        return (old_ids & new_ids) - stable

    for field in ("ingredient_groups", "instruction_groups"):
        old, new = before[field], after[field]
        old_map = {g["id"]: g for g in old}
        new_map = {g["id"]: g for g in new}
        moved = moved_ids(old, new)
        for group in old:
            if group["id"] not in new_map:
                changes.append({"kind": "removed", "field": field, "before": group})
        for index, group in enumerate(new):
            prior = old_map.get(group["id"])
            if prior is None:
                changes.append({"kind": "added", "field": field, "after": group})
                continue
            if group["id"] in moved:
                changes.append({"kind": "moved", "field": field, "before": prior, "to": index})
            if prior != group:
                changes.append({"kind": "replaced", "field": field, "before": prior, "after": group})

    def display(line, document, group_field):
        result = dict(line)
        groups = {g["id"]: g["title"] for g in document[group_field]}
        result["group"] = groups.get(line.get("group"), line.get("group"))
        return result

    for field, groups in (("ingredients", "ingredient_groups"), ("steps", "instruction_groups")):
        old, new = before[field], after[field]
        old_map = {line["id"]: line for line in old}
        new_map = {line["id"]: line for line in new}
        moved = moved_ids(old, new)
        for index, line in enumerate(old):
            if line["id"] not in new_map:
                changes.append({"kind": "removed", "field": field, "id": line["id"],
                                "before": display(line, before, groups), "from": index})
        for index, line in enumerate(new):
            identity = line["id"]
            if identity not in old_map:
                changes.append({"kind": "added", "field": field, "id": identity,
                                "after": display(line, after, groups), "to": index})
                continue
            prior = old_map[identity]
            if identity in moved:
                changes.append({"kind": "moved", "field": field, "id": identity,
                                "from": next(i for i, item in enumerate(old) if item["id"] == identity),
                                "to": index, "before": display(prior, before, groups)})
            if prior != line:
                a, b = (quantity_parts(prior["text"]), quantity_parts(line["text"])) if field == "ingredients" else (None, None)
                flag = "unresolved" if field == "ingredients" else "optional"
                kind = "quantity" if (a and b and a[1] == b[1] and a[0] != b[0]
                    and prior.get("group") == line.get("group") and prior[flag] == line[flag]) else "replaced"
                changes.append({"kind": kind, "field": field, "id": identity,
                                "before": display(prior, before, groups), "after": display(line, after, groups)})
    return changes


def history(connection, actor, recipe_id):
    current = read_recipe(connection, actor, recipe_id)
    ids = execute(connection, "SELECT id FROM revisions WHERE recipe_id = :id ORDER BY number DESC",
                  id=recipe_id).scalars().all()
    items = [revision(connection, recipe_id, identity) for identity in ids]
    for index, item in enumerate(items):
        prior = items[index + 1]["document"] if index + 1 < len(items) else {"title": "", "ingredients": [], "steps": []}
        item["summary"] = compare(prior, item["document"])
    return {"current": current["revision_id"], "revisions": items, "related": related(connection, actor, recipe_id)}


def related(connection, actor, recipe_id):
    rows = execute(connection, """WITH RECURSIVE ancestors(id) AS (
        SELECT id FROM recipes WHERE id = :id AND household_id = :household
        UNION SELECT v.recipe_id FROM ancestors a JOIN recipes r ON r.id = a.id
        JOIN revisions v ON v.id = r.source_revision_id
    ), family(id) AS (
        SELECT id FROM ancestors
        UNION SELECT r.id FROM family f JOIN revisions v ON v.recipe_id = f.id
        JOIN recipes r ON r.source_revision_id = v.id WHERE r.household_id = :household
    ) SELECT r.id, r.archived, v.document FROM family f JOIN recipes r ON r.id = f.id
      JOIN revisions v ON v.id = r.head_id WHERE r.household_id = :household ORDER BY r.id""",
      id=recipe_id, household=actor["household_id"]).mappings().all()
    return [{"id": row["id"], "archived": bool(row["archived"]), "title": json.loads(row["document"])["title"]} for row in rows]


class _Named(TypedDict):
    id: str
    title: str


# What history and compare reply. They only document, as in measurement_evidence.py.
# One difference between two versions. What it holds follows from its kind and its field.
RecipeChange = TypedDict("RecipeChange", {
    "kind": Literal["added", "removed", "replaced", "moved", "quantity", "title"],
    "field": NotRequired[str], "id": NotRequired[str], "before": NotRequired[Any], "after": NotRequired[Any],
    "from": NotRequired[int], "to": NotRequired[int]})


class RecipeChanges(TypedDict):
    changes: list[RecipeChange]


class ShownRevision(TypedDict):
    id: str
    number: int
    parent_id: str | None
    actor: str
    created_at: str
    reason: str | None
    document: dict[str, Any]
    summary: list[RecipeChange]


class RelatedRecipe(_Named):
    archived: bool


class RecipeHistory(TypedDict):
    """`related` holds the recipe itself too."""
    current: str
    revisions: list[ShownRevision]
    related: list[RelatedRecipe]


class DependentRecipe(_Named):
    current: bool


class DependentMeal(TypedDict):
    id: str
    name: str


class UnfinishedExchange(TypedDict):
    id: str
    state: str


class RecipeDependencies(TypedDict):
    """What still uses a recipe. It only documents, as in measurement_evidence.py. What nothing uses is left out."""
    recipe_id: str
    head: str
    variants: list[str]
    preserved_imports: list[str]
    dependent_prompt_exchanges: list[UnfinishedExchange]
    picture: NotRequired[dict[str, Any]]
    planned_meal_count: NotRequired[int]
    shopping_item_count: NotRequired[int]
    dependent_engineering_conversion_count: NotRequired[int]
    dependent_recipes: NotRequired[list[DependentRecipe]]
    dependent_meals: NotRequired[list[DependentMeal]]
    dependent_cook_session_count: NotRequired[int]
    abandoned_cook_session_count: NotRequired[int]
    dependent_cooking_plan_count: NotRequired[int]
    dependent_cook_record_count: NotRequired[int]
    dependent_cook_review_count: NotRequired[int]
    dependent_grocery_list_count: NotRequired[int]
    preserved_image_count: NotRequired[list[str]]
    food_proposal_count: NotRequired[int]
    challenge_candidate_count: NotRequired[int]
    challenge_review_count: NotRequired[int]
    finished_prompt_exchange_count: NotRequired[int]


def dependencies(connection, actor, recipe_id):
    current = read_recipe(connection, actor, recipe_id)
    children = execute(connection, """SELECT r.id FROM recipes r JOIN revisions v ON v.id = r.source_revision_id
        WHERE v.recipe_id = :id AND r.household_id = :household ORDER BY r.id""",
        id=recipe_id, household=actor["household_id"]).scalars().all()
    imports = execute(connection, """SELECT id FROM imports WHERE recipe_id = :id
        AND household_id = :household ORDER BY id""", id=recipe_id, household=actor["household_id"]).scalars().all()
    images = execute(connection, """SELECT id FROM image_sources WHERE recipe_id = :id
        AND household_id = :household ORDER BY id""", id=recipe_id, household=actor["household_id"]).scalars().all()
    exchanges = [dict(row) for row in execute(connection, """SELECT id, state FROM prompt_exchanges
        WHERE recipe_id = :id AND household_id = :household ORDER BY id""",
        id=recipe_id, household=actor["household_id"]).mappings()]
    unfinished = [row for row in exchanges if row["state"] in ("exported", "validated")]
    finished = len(exchanges) - len(unfinished)
    cooks = one(connection, "SELECT COUNT(*) AS count FROM cook_records WHERE recipe_id=:id", id=recipe_id)["count"]
    reviews = one(connection, """SELECT COUNT(*) AS count FROM cook_reviews r
        WHERE r.recipe_id=:id AND NOT EXISTS (SELECT 1 FROM cook_records c WHERE c.review_id=r.id)""",
        id=recipe_id)["count"]
    meal_cooks, meal_reviews = meal_completion.uses(connection, recipe_id)
    cooks, reviews = cooks + meal_cooks, reviews + meal_reviews
    # A plan of another recipe can pin one of this recipe's revisions on a linked use.
    plans = one(connection, """SELECT COUNT(*) AS count FROM cook_plans p WHERE p.recipe_id=:id OR EXISTS (
        SELECT 1 FROM json_each(p.data, '$.component_choices') choice
        JOIN revisions v ON v.id = json_extract(choice.value, '$.revision_id') WHERE v.recipe_id=:id)""",
        id=recipe_id)["count"]
    drafts = one(connection, "SELECT COUNT(*) AS count FROM grocery_lists WHERE recipe_id=:id", id=recipe_id)["count"]
    drafts += grocery_meals.count_using(connection, recipe_id)
    # A diagram that nobody touched goes with the recipe.
    conversions = one(connection, f"""SELECT COUNT(*) AS count FROM conversions WHERE recipe_id=:id AND state='review'
        AND NOT {conversion_jobs.UNTOUCHED}""", id=recipe_id)["count"]
    proposals = execute(connection, "SELECT id FROM food_proposals WHERE recipe_id=:id", id=recipe_id).scalars().all()
    reviewed = challenge_decisions.count(connection, actor["household_id"], "food_proposal", proposals)
    examples = one(connection, """SELECT COUNT(*) AS count FROM challenge_candidates c
        JOIN food_proposals p ON p.id = c.proposal_id WHERE p.recipe_id=:id""", id=recipe_id)["count"]
    parents = components.dependents(connection, actor["household_id"], recipe_id)
    used_in = meals.uses(connection, actor["household_id"], recipe_id)
    cooking, abandoned = cook_sessions.uses(connection, recipe_id)
    picture = recipe_pictures.summary(connection, recipe_id)
    planned = len(planned_meals.of_recipe(connection, recipe_id))
    shopping_items = len(shopping.of_recipe(connection, recipe_id))
    return {"recipe_id": recipe_id, "head": current["revision_id"], "variants": children,
            **({"picture": picture} if picture else {}),
            **({"planned_meal_count": planned} if planned else {}),
            **({"shopping_item_count": shopping_items} if shopping_items else {}),
            **({"dependent_engineering_conversion_count": conversions} if conversions else {}),
            **({"dependent_recipes": parents} if parents else {}),
            **({"dependent_meals": used_in} if used_in else {}),
            **({"dependent_cook_session_count": cooking} if cooking else {}),
            **({"abandoned_cook_session_count": abandoned} if abandoned else {}),
            **({"dependent_cooking_plan_count": plans} if plans else {}), **({"dependent_cook_record_count": cooks} if cooks else {}),
            **({"dependent_cook_review_count": reviews} if reviews else {}),
            **({"dependent_grocery_list_count": drafts} if drafts else {}),
            **({"preserved_image_count": images} if images else {}),
            **({"food_proposal_count": len(proposals)} if proposals else {}),
            **({"challenge_candidate_count": examples} if examples else {}),
            **({"challenge_review_count": reviewed} if reviewed else {}),
            **({"finished_prompt_exchange_count": finished} if finished else {}),
            "preserved_imports": imports, "dependent_prompt_exchanges": unfinished}


class RemovalPreview(RecipeDependencies):
    grocery_lists: NotRequired[list[groceries.HoldingList]]
    private_grocery_list_count: NotRequired[int]
    blocked_reason: str | None
    preview_digest: str


# What refuses a permanent removal, in the order it is reported.
REMOVAL_BLOCKS = (
    ("variants", "Variants still depend on this recipe"),
    ("dependent_recipes", "Other recipes link to this recipe"),
    ("dependent_meals", "Replace or remove this recipe in its meals before permanent removal"),
    ("dependent_cook_session_count", "Abandon the cook sessions that use this recipe before permanent removal"),
    ("dependent_cook_record_count", "Cook records retain this recipe and its revision"),
    ("dependent_cook_review_count", "Discard dependent cook reviews before permanent removal"),
    ("dependent_cooking_plan_count", "Discard dependent cooking plans before permanent removal"),
    ("dependent_grocery_list_count", "Remove dependent grocery lists before permanent removal"),
    ("dependent_engineering_conversion_count", "Finish or cancel the conversion draft before permanent removal"),
    ("dependent_prompt_exchanges", "Prompt exchanges still depend on this recipe"),
)


def purge_preview(connection, actor, recipe_id, payload):
    """What a permanent removal would touch, and the first reason it would be refused."""
    current = read_recipe(connection, actor, recipe_id)
    if current["revision_id"] != payload.base_revision:
        raise recipe_changed(current, "Recipe changed. Refresh before continuing.")
    found = dependencies(connection, actor, recipe_id)
    blocked = next((reason for name, reason in REMOVAL_BLOCKS if found.get(name)), None)
    if not blocked and not current.get("archived"):
        blocked = "Archive the recipe before permanent removal"
    # Plans and shopping items by ID, because swapping one for another leaves their count as it was.
    confirmed = {**found, "planned_meals": planned_meals.of_recipe(connection, recipe_id),
                 "shopping_items": shopping.of_recipe(connection, recipe_id)}
    lists, private = groceries.holding(connection, actor, recipe_id)
    return {**found, **({"grocery_lists": lists} if lists else {}),
            **({"private_grocery_list_count": private} if private else {}), "blocked_reason": blocked,
            "preview_digest": hashlib.sha256(encode(confirmed).encode()).hexdigest()}


def remove_recipe(connection, actor, recipe_id):
    """Delete a recipe with its revisions and everything that goes with them. The caller has checked what still uses it."""
    execute(connection, "INSERT INTO purge_authorizations VALUES (:id)", id=recipe_id)
    execute(connection, "UPDATE recipes SET head_id = NULL WHERE id = :id", id=recipe_id)
    execute(connection, "UPDATE imports SET recipe_id = NULL WHERE recipe_id = :id", id=recipe_id)
    execute(connection, "UPDATE image_sources SET recipe_id = NULL, approved_revision = NULL WHERE recipe_id = :id",
            id=recipe_id)
    recipe_pictures.remove(connection, recipe_id)
    recipe_tags.remove(connection, actor, recipe_id)
    planned_meals.forget_recipe(connection, recipe_id)
    shopping.forget_recipe(connection, recipe_id)
    operations.forget(connection, recipe_id, "The recipe was permanently removed")
    # Closed reviews, one that nobody touched and closed prompt exchanges no longer need the source. Others blocked removal.
    conversion_jobs.forget_recipe(connection, actor["household_id"], recipe_id)
    execute(connection, "DELETE FROM conversions WHERE recipe_id = :id", id=recipe_id)
    execute(connection, "DELETE FROM prompt_exchanges WHERE recipe_id = :id", id=recipe_id)
    food_resolution.forget_recipe(connection, actor["household_id"], recipe_id)
    cook_sessions.forget_recipe(connection, recipe_id)
    recipe_foods.remove(connection, recipe_id)
    recipe_words.remove(connection, recipe_id)
    execute(connection, "DELETE FROM revisions WHERE recipe_id = :id", id=recipe_id)
    execute(connection, "DELETE FROM purge_authorizations WHERE recipe_id = :id", id=recipe_id)
    execute(connection, "DELETE FROM recipes WHERE id = :id", id=recipe_id)


def operation(engine, actor, recipe_id, action, payload):
    def change(connection):
        current = read_recipe(connection, actor, recipe_id)
        if current["revision_id"] != payload.base_revision:
            raise recipe_changed(current, "Recipe changed. Refresh before continuing.")
        now = datetime.now(timezone.utc)
        if action in ("archive", "unarchive"):
            execute(connection, "UPDATE recipes SET archived = :archived WHERE id = :id",
                    archived=int(action == "archive"), id=recipe_id)
            if action == "archive":
                conversion_jobs.close_suggestion(connection, actor, payload.operation_id, recipe_id)
            result = read_recipe(connection, actor, recipe_id)
        elif action == "restore":
            result = write_recipe(connection, actor, Save(operation_id=payload.operation_id,
                base_revision=payload.base_revision, document=Document(title="Restore"), reason=payload.reason),
                recipe_id, restore_revision=payload.revision_id)
        elif action == "fork":
            if current.get("archived"):
                raise refuse(409, "recipe_archived", "Unarchive the recipe before making a variant")
            target = promote_group_labels(revision(connection, recipe_id, payload.revision_id)["document"])
            target["title"] = payload.title or target["title"][:290] + " (variant)"
            reidentify(target, temp_id=lambda: "temp:" + uid(), graph_id=uid)
            result = write_recipe(connection, actor, Save(operation_id=payload.operation_id,
                document=Document.model_validate(target), reason=payload.reason), copied=True)
            execute(connection, "UPDATE recipes SET source_revision_id = :source WHERE id = :id",
                    source=payload.revision_id, id=result["id"])
            recipe_pictures.copy(connection, actor, recipe_id, result["id"])
            recipe_tags.copy(connection, recipe_id, result["id"])
            result = read_recipe(connection, actor, result["id"])
        elif action == "purge":
            preview = purge_preview(connection, actor, recipe_id, payload)
            if payload.preview_digest != preview["preview_digest"]:
                raise stale_edit("preview_changed", "Dependencies changed. Review removal again.")
            if preview["blocked_reason"]:
                raise HTTPException(409, preview["blocked_reason"])
            remove_recipe(connection, actor, recipe_id)
            result = {"removed": recipe_id}
        else:
            raise ValueError("Unknown lifecycle action")
        record(connection, payload.operation_id, "recipe." + action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=now,
            action="recipe." + action, source=recipe_id, revision=payload.revision_id if action in ("restore", "fork") else current["revision_id"],
            result=("variant:" + result["id"] if action == "fork" else
                    "revision:" + result["revision_id"] if action == "restore" else action), choice="deliberate"))
        return result

    # A removal names a recipe that is already gone, so nothing can erase its reply later.
    return operations.run(engine, actor, payload.operation_id, "recipe." + action,
                          operations.sent(payload, recipe_id=recipe_id), change,
                          about=lambda reply: [reply["id"]] if "id" in reply else [])
