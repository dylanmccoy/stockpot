"""Revision comparison and explicit recipe lifecycle operations."""

from datetime import datetime, timezone
from difflib import SequenceMatcher
import hashlib
import json
import re

from fastapi import HTTPException
from pydantic import Field

from platform_app import components
from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record
from platform_app.recipes import canonical_document, Document, Save, StrictModel, encode, execute, promote_group_labels, read_recipe, save_recipe, uid


class Action(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    base_revision: str


class Restore(Action):
    revision_id: str
    reason: str | None = Field(default=None, max_length=500)


class Fork(Restore):
    title: str | None = Field(default=None, min_length=1, max_length=300)


class Purge(Action):
    confirmation: str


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
    for field in components.FIELDS:
        old = {entry["id"]: entry for entry in before.get(field, [])}
        new = {entry["id"]: entry for entry in after.get(field, [])}
        for identity in {**old, **new}:
            prior, entry = old.get(identity), new.get(identity)
            if prior != entry:
                kind = "added" if prior is None else "removed" if entry is None else "replaced"
                changes.append({"kind": kind, "field": field, "id": identity,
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
    cooks = one(connection, "SELECT COUNT(*) AS count FROM cook_records WHERE recipe_id=:id", id=recipe_id)["count"]
    reviews = one(connection, """SELECT COUNT(*) AS count FROM cook_reviews r
        WHERE r.recipe_id=:id AND NOT EXISTS (SELECT 1 FROM cook_records c WHERE c.review_id=r.id)""",
        id=recipe_id)["count"]
    plans = one(connection, "SELECT COUNT(*) AS count FROM cook_plans WHERE recipe_id=:id", id=recipe_id)["count"]
    drafts = one(connection, "SELECT COUNT(*) AS count FROM grocery_lists WHERE recipe_id=:id", id=recipe_id)["count"]
    conversions = one(connection, "SELECT COUNT(*) AS count FROM conversions WHERE recipe_id=:id AND state='review'",
                      id=recipe_id)["count"]
    parents = components.dependents(connection, actor["household_id"], recipe_id)
    data = {"recipe_id": recipe_id, "head": current["revision_id"], "variants": children,
            **({"dependent_conversions": conversions} if conversions else {}),
            **({"dependent_recipes": parents} if parents else {}),
            **({"dependent_cook_plans": plans} if plans else {}), **({"dependent_cooks": cooks} if cooks else {}),
            **({"dependent_cook_reviews": reviews} if reviews else {}),
            **({"dependent_grocery_drafts": drafts} if drafts else {}),
            **({"preserved_images": images} if images else {}),
            "preserved_imports": imports, "dependent_prompt_exchanges": exchanges}
    data["confirmation"] = hashlib.sha256(encode(data).encode()).hexdigest()
    return data


def operation(engine, actor, recipe_id, action, payload):
    if payload.operation_id.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")
    fingerprint = hashlib.sha256(encode([recipe_id, action, payload.model_dump()]).encode()).hexdigest()
    with write_transaction(engine) as connection:
        if one(connection, "SELECT operation_id FROM operations WHERE actor_id = :actor AND operation_id = :operation", actor=actor["id"], operation=payload.operation_id):
            raise HTTPException(409, "Operation key was used for different input")
        prior = one(connection, """SELECT payload_hash, response FROM lifecycle_operations
            WHERE actor_id = :actor AND operation_id = :operation""",
            actor=actor["id"], operation=payload.operation_id)
        if prior:
            if prior["payload_hash"] != fingerprint:
                raise HTTPException(409, "Operation key was used for different input")
            response = json.loads(prior["response"])
            if response.get("_removed"):
                raise HTTPException(410, "The recipe was permanently removed")
            return response
        current = read_recipe(connection, actor, recipe_id)
        if current["revision_id"] != payload.base_revision:
            raise HTTPException(409, "Recipe changed. Refresh before continuing.")
        now = datetime.now(timezone.utc)
        if action in ("archive", "unarchive"):
            execute(connection, "UPDATE recipes SET archived = :archived WHERE id = :id",
                    archived=int(action == "archive"), id=recipe_id)
            result = read_recipe(connection, actor, recipe_id)
        elif action == "restore":
            result = save_recipe(engine, actor, Save(operation_id="internal:" + uid(),
                base_revision=payload.base_revision, document=Document(title="Restore")),
                recipe_id, connection=connection, restore_revision=payload.revision_id, reason=payload.reason)
        elif action == "fork":
            if current.get("archived"):
                raise HTTPException(409, "Restore the archived recipe before forking")
            target = promote_group_labels(revision(connection, recipe_id, payload.revision_id)["document"])
            target["title"] = payload.title or target["title"][:290] + " (variant)"
            line_ids = {}
            for field, groups in (("ingredients", "ingredient_groups"), ("steps", "instruction_groups")):
                mapping = {}
                for group in target.get(groups, []):
                    old_id = group["id"]
                    group["id"] = "temp:" + uid()
                    mapping[old_id] = group["id"]
                for line in target[field]:
                    old_id = line["id"]
                    line["id"] = "temp:" + uid()
                    line_ids[old_id] = line["id"]
                    if line.get("interpretation"):
                        for requirement in line["interpretation"]["requirements"]:
                            requirement["id"] = None
                            for choice in requirement["choices"]:
                                choice["id"] = None
                    if line.get("group") is not None:
                        line["group"] = mapping[line["group"]]
            components.reissue(target)
            graph = target.get("engineering")
            if graph:
                action_ids = {a["id"]: uid() for a in graph["actions"]}
                for entry in target.get("components", []):
                    if entry.get("action_id"):
                        entry["action_id"] = action_ids.get(entry["action_id"], entry["action_id"])
                output_ids = {o["id"]: uid() for a in graph["actions"] for o in a["outputs"]}
                for total in graph["totals"]:
                    total["ingredient_id"] = line_ids.get(total["ingredient_id"], total["ingredient_id"])
                for graph_action in graph["actions"]:
                    graph_action["step_id"] = line_ids.get(graph_action["step_id"], graph_action["step_id"])
                    graph_action["id"] = action_ids[graph_action["id"]]
                    graph_action["prerequisites"] = [action_ids.get(i, i) for i in graph_action["prerequisites"]]
                    for output in graph_action["outputs"]:
                        output["id"] = output_ids[output["id"]]
                    for item in graph_action["inputs"]:
                        mapping = line_ids if item["source"] == "ingredient" else output_ids
                        item["source_id"] = mapping.get(item["source_id"], item["source_id"])
            result = save_recipe(engine, actor, Save(operation_id="internal:" + uid(),
                document=Document.model_validate(target), reason=payload.reason), connection=connection, copied=True)
            execute(connection, "UPDATE recipes SET source_revision_id = :source WHERE id = :id",
                    source=payload.revision_id, id=result["id"])
            result = read_recipe(connection, actor, result["id"])
        elif action == "purge":
            preview = dependencies(connection, actor, recipe_id)
            if payload.confirmation != preview["confirmation"]:
                raise HTTPException(409, "Dependencies changed. Review removal again.")
            if preview["variants"]:
                raise HTTPException(409, "Variants still depend on this recipe")
            if preview.get("dependent_recipes"):
                raise HTTPException(409, "Other recipes link to this recipe")
            if preview.get("dependent_cooks"):
                raise HTTPException(409, "Cooking records retain this recipe and its revision")
            if preview.get("dependent_cook_reviews"):
                raise HTTPException(409, "Discard dependent cook reviews before permanent removal")
            if preview.get("dependent_cook_plans"):
                raise HTTPException(409, "Discard dependent cooking plans before permanent removal")
            if preview.get("dependent_grocery_drafts"):
                raise HTTPException(409, "Remove dependent grocery drafts before permanent removal")
            if preview.get("dependent_conversions"):
                raise HTTPException(409, "Finish or cancel the conversion review before permanent removal")
            if preview["dependent_prompt_exchanges"]:
                raise HTTPException(409, "Prompt exchanges still depend on this recipe")
            if not current.get("archived"):
                raise HTTPException(409, "Archive the recipe before permanent removal")
            execute(connection, "INSERT INTO purge_authorizations VALUES (:id)", id=recipe_id)
            execute(connection, "UPDATE recipes SET head_id = NULL WHERE id = :id", id=recipe_id)
            execute(connection, "UPDATE imports SET recipe_id = NULL WHERE recipe_id = :id", id=recipe_id)
            execute(connection, "UPDATE image_sources SET recipe_id = NULL, approved_revision = NULL WHERE recipe_id = :id",
                    id=recipe_id)
            execute(connection, """UPDATE operations SET response = :removed
                WHERE json_extract(response, '$.id') = :id""", id=recipe_id, removed=encode({"_removed": True}))
            execute(connection, """UPDATE lifecycle_operations SET response = :removed
                WHERE json_extract(response, '$.id') = :id""", id=recipe_id, removed=encode({"_removed": True}))
            execute(connection, """UPDATE operations SET response = :removed WHERE json_extract(response, '$.recipe_id') = :id""",
                    id=recipe_id, removed=encode({"_removed": True}))
            # Closed reviews no longer need the source. Open ones blocked removal above.
            execute(connection, "DELETE FROM conversions WHERE recipe_id = :id", id=recipe_id)
            execute(connection, "DELETE FROM revisions WHERE recipe_id = :id", id=recipe_id)
            execute(connection, "DELETE FROM purge_authorizations WHERE recipe_id = :id", id=recipe_id)
            execute(connection, "DELETE FROM recipes WHERE id = :id", id=recipe_id)
            result = {"removed": recipe_id}
        else:
            raise ValueError("Unknown lifecycle action")
        record(connection, payload.operation_id, "recipe." + action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=now,
            action="recipe." + action, source=recipe_id, revision=payload.revision_id if action in ("restore", "fork") else current["revision_id"],
            result=("variant:" + result["id"] if action == "fork" else
                    "revision:" + result["revision_id"] if action == "restore" else action), choice="deliberate"))
        execute(connection, "INSERT INTO lifecycle_operations VALUES (:actor, :operation, :hash, :response)",
                actor=actor["id"], operation=payload.operation_id, hash=fingerprint, response=encode(result))
        return result
