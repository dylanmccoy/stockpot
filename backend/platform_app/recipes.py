"""Immutable traditional recipe documents and atomic revision updates."""

from contextlib import nullcontext
import hashlib
import json
from datetime import datetime, timezone

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app.database import one, write_transaction
from platform_app.persistence import encode, execute, uid
from platform_app.observations import Observation, record
from platform_app.ingredient_models import Interpretation, identify_interpretation
from platform_app.measurements import Convention
from platform_app.engineering import Engineering, normalize_graph
from platform_app import components as component_links


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Group(StrictModel):
    id: str | None = Field(default=None, min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=300)


class Line(StrictModel):
    id: str | None = Field(default=None, min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=4000)
    group: str | None = Field(default=None, min_length=1, max_length=128)
    unresolved: bool = False
    optional: bool = False
    interpretation: Interpretation | None = None


class Document(StrictModel):
    version: int = Field(default=1, strict=True, ge=1, le=1)
    title: str = Field(min_length=1, max_length=300)
    convention: Convention | None = None
    ingredient_groups: list[Group] = Field(default_factory=list, max_length=100)
    ingredients: list[Line] = Field(default_factory=list, max_length=500)
    instruction_groups: list[Group] = Field(default_factory=list, max_length=100)
    steps: list[Line] = Field(default_factory=list, max_length=500)
    engineering: Engineering | None = None
    outputs: list[component_links.RecipeOutput] = Field(default_factory=list, max_length=50)
    components: list[component_links.ComponentUse] = Field(default_factory=list, max_length=100)


class Save(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    document: Document
    base_revision: str | None = None
    reason: str | None = Field(default=None, max_length=500)


def canonical_document(document):
    """Canonical representation for no-op comparison across P01 and Interchange v1."""
    return {
        "version": document.get("version", 1),
        "title": document["title"],
        **({"engineering": document["engineering"]} if document.get("engineering") else {}),
        **({"convention": document["convention"]} if document.get("convention") else {}),
        **({"outputs": document["outputs"]} if document.get("outputs") else {}),
        **({"components": document["components"]} if document.get("components") else {}),
        "ingredient_groups": [
            {"id": g["id"], "title": g["title"]}
            for g in document.get("ingredient_groups", [])
        ],
        "ingredients": [
            {
                "id": line["id"],
                "text": line["text"],
                "group": line.get("group"),
                "unresolved": bool(line.get("unresolved", False)),
                **({"optional": True} if line.get("optional") else {}),
                **({"interpretation": line["interpretation"]} if line.get("interpretation") else {}),
            }
            for line in document.get("ingredients", [])
        ],
        "instruction_groups": [
            {"id": g["id"], "title": g["title"]}
            for g in document.get("instruction_groups", [])
        ],
        "steps": [
            {
                "id": line["id"],
                "text": line["text"],
                "group": line.get("group"),
                "optional": bool(line.get("optional", False)),
            }
            for line in document.get("steps", [])
        ],
    }


def is_temp_group_id(identity, allowed):
    """Return True when identity is a non-blank document-local temp:<name> group ID."""
    return (
        identity is not None
        and identity.startswith("temp:")
        and bool(identity[5:].strip())
        and identity not in allowed
    )


def promote_group_labels(raw):
    """Convert P03 label-only line.group strings into canonical Interchange v1 groups."""
    copied = json.loads(encode(raw))
    for field, group_field in (
        ("ingredients", "ingredient_groups"),
        ("steps", "instruction_groups"),
    ):
        if copied.get(group_field):
            continue
        groups = []
        by_title = {}
        for line in copied.get(field, []):
            label = line.get("group")
            if isinstance(label, str) and label.strip():
                title = label.strip()[:300]
                if title not in by_title:
                    group_id = "temp:" + uid()
                    by_title[title] = group_id
                    groups.append({"id": group_id, "title": title})
                line["group"] = by_title[title]
            else:
                line["group"] = None
        if groups:
            copied[group_field] = groups
    return copied


def reidentify(document, temp_id, graph_id):
    """Give a copy that becomes its own recipe new identities, keeping its references together.

    `temp_id` names groups, lines, outputs and uses for normalize to replace.
    `graph_id` names actions and their results, which normalize keeps as sent.
    """
    line_ids = {}
    for field, groups in (("ingredients", "ingredient_groups"), ("steps", "instruction_groups")):
        mapping = {}
        for group in document.get(groups, []):
            old_id = group["id"]
            group["id"] = temp_id()
            mapping[old_id] = group["id"]
        for line in document.get(field, []):
            old_id = line["id"]
            line["id"] = temp_id()
            line_ids[old_id] = line["id"]
            if line.get("interpretation"):
                for requirement in line["interpretation"]["requirements"]:
                    requirement["id"] = None
                    for choice in requirement["choices"]:
                        choice["id"] = None
            if line.get("group") is not None:
                line["group"] = mapping[line["group"]]
    component_links.reissue(document, temp_id)
    graph = document.get("engineering")
    if not graph:
        return
    action_ids = {a["id"]: graph_id() for a in graph["actions"]}
    for entry in document.get("components", []):
        if entry.get("action_id"):
            entry["action_id"] = action_ids.get(entry["action_id"], entry["action_id"])
    output_ids = {o["id"]: graph_id() for a in graph["actions"] for o in a["outputs"]}
    for total in graph["totals"]:
        total["ingredient_id"] = line_ids.get(total["ingredient_id"], total["ingredient_id"])
    for action in graph["actions"]:
        action["step_id"] = line_ids.get(action["step_id"], action["step_id"])
        action["id"] = action_ids[action["id"]]
        action["prerequisites"] = [action_ids.get(i, i) for i in action["prerequisites"]]
        for output in action["outputs"]:
            output["id"] = output_ids[output["id"]]
        for item in action["inputs"]:
            mapping = line_ids if item["source"] == "ingredient" else output_ids
            item["source_id"] = mapping.get(item["source_id"], item["source_id"])


def normalize(document, previous):
    result = document.model_dump()
    result["title"] = result["title"].strip()
    if not result["title"]:
        raise HTTPException(422, "Title is required")
    seen = set()
    seen_input = set()
    group_ids = {}
    for field in ("ingredient_groups", "instruction_groups"):
        allowed = {g["id"] for g in previous.get(field, [])} if previous else set()
        group_map = {}
        for group in result[field]:
            group["title"] = group["title"].strip()
            if not group["title"]:
                raise HTTPException(422, "Empty group titles are not allowed")
            identity = group["id"]
            if identity is not None and (identity in seen_input or identity in seen):
                raise HTTPException(422, "Duplicate or foreign group identity")
            temporary = is_temp_group_id(identity, allowed)
            if identity is not None and identity not in allowed and not temporary:
                raise HTTPException(422, "Duplicate or foreign group identity")
            final_id = uid() if (identity is None or temporary) else identity
            if identity is not None:
                seen_input.add(identity)
                group_map[identity] = final_id
            group["id"] = final_id
            seen.add(final_id)
        group_ids[field] = group_map
    line_maps = {}
    for field, group_field, extra_key in (
        ("ingredients", "ingredient_groups", "unresolved"),
        ("steps", "instruction_groups", "optional"),
    ):
        allowed = {line["id"] for line in previous.get(field, [])} if previous else set()
        cleaned = []
        line_map = {}
        for line in result[field]:
            if not line["text"].strip():
                raise HTTPException(422, "Empty lines are not allowed")
            identity = line["id"]
            temporary = is_temp_group_id(identity, allowed)
            if identity is not None and ((identity not in allowed and not temporary) or identity in seen_input or identity in seen):
                raise HTTPException(422, "Duplicate or foreign line identity")
            group_ref = line["group"]
            if group_ref is not None:
                if group_ref not in group_ids[group_field]:
                    raise HTTPException(422, "Unknown group reference")
                group_ref = group_ids[group_field][group_ref]
            final_id = uid() if temporary else identity or uid()
            if identity is not None:
                line_map[identity] = final_id
            if identity is not None:
                seen_input.add(identity)
            seen.add(final_id)
            interpretation = None
            if field == "ingredients" and line.get("interpretation"):
                old_line = next((x for x in (previous or {}).get(field, []) if x.get("id") == identity), {})
                try:
                    interpretation = identify_interpretation(line["interpretation"], old_line.get("interpretation"), text=line["text"])
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from exc
            cleaned.append({
                "id": final_id,
                "text": line["text"],
                "group": group_ref,
                extra_key: bool(line[extra_key]),
                **({"optional": True} if field == "ingredients" and line.get("optional") else {}),
                **({"interpretation": interpretation} if interpretation else {}),
            })
        result[field] = cleaned
        line_maps[field] = {**{line["id"]: line["id"] for line in cleaned}, **line_map}
    try:
        graph = normalize_graph(document.engineering, line_maps["ingredients"], line_maps["steps"], result)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if graph is None:
        result.pop("engineering", None)
    else:
        result["engineering"] = graph
    for field in component_links.FIELDS:
        entries = [entry.model_dump(exclude_none=True) for entry in getattr(document, field)]
        component_links.identify(entries, (previous or {}).get(field, []))
        if entries:
            result[field] = entries
        else:
            result.pop(field, None)
    return result


def latest_source(connection, actor, recipe_id):
    """The newest capture approved into a recipe. A regeneration keeps its source's capture time."""
    return one(connection, """SELECT i.id FROM imports i JOIN import_sources s ON s.id = i.source_id
        WHERE i.recipe_id = :id AND i.state = 'approved' AND i.household_id = :household
        ORDER BY s.captured_at DESC, i.rowid DESC LIMIT 1""", id=recipe_id, household=actor["household_id"])


def read_recipe(connection, actor, recipe_id):
    row = one(connection, """SELECT r.id, r.archived, r.source_revision_id, v.id AS revision_id, v.number, v.document
        FROM recipes r JOIN revisions v ON v.id = r.head_id
        WHERE r.id = :id AND r.household_id = :household""",
        id=recipe_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Recipe not found")
    result = {"id": row["id"], "revision_id": row["revision_id"],
              "number": row["number"], "document": json.loads(row["document"])}
    origin = latest_source(connection, actor, recipe_id)
    if row["archived"]:
        result["archived"] = True
    if row["source_revision_id"]:
        result["source_revision_id"] = row["source_revision_id"]
    if origin:
        result["source_import_id"] = origin["id"]
    image = one(connection, "SELECT id FROM image_sources WHERE recipe_id = :id AND household_id = :household",
                id=recipe_id, household=actor["household_id"])
    if image:
        result["source_image_id"] = image["id"]
    return result


def persist_document(connection, actor, recipe_id, current, document, operation_id, fingerprint,
                     action="recipe.saved", *, reason=None, force=False, record_operation=True, copied=False,
                     offered=()):
    """Write a normalized document as an immutable revision unless unchanged.

    A copied document, from a fork or a restore, carries food choices nobody made just now.
    """
    if current and current.get("archived"):
        raise HTTPException(409, "Restore the archived recipe before editing")
    from platform_app.catalog import validate_choices
    validate_choices(connection, document, actor["household_id"])
    component_links.validate_links(connection, actor, recipe_id, document)
    previous = current["document"] if current else None
    if previous is not None and canonical_document(previous) == canonical_document(document) and not force:
        result = current
    else:
        if current is None:
            execute(connection, "INSERT INTO recipes (id, household_id) VALUES (:id, :household)",
                    id=recipe_id, household=actor["household_id"])
            number, parent = 1, None
        else:
            number, parent = current["number"] + 1, current["revision_id"]
        revision = uid()
        timestamp = datetime.now(timezone.utc).isoformat()
        execute(connection, """INSERT INTO revisions
            (id, recipe_id, number, parent_id, actor_id, created_at, document, reason)
            VALUES (:id, :recipe, :number, :parent, :actor, :time, :document, :reason)""",
            id=revision, recipe=recipe_id, number=number, parent=parent,
            actor=actor["id"], time=timestamp, document=encode(document), reason=reason)
        execute(connection, "UPDATE recipes SET head_id = :head WHERE id = :id",
                head=revision, id=recipe_id)
        result = read_recipe(connection, actor, recipe_id)
        outcome = "imported" if action == "recipe.imported" else "created" if parent is None else "edited"
        record(connection, operation_id, action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"],
            time=datetime.fromisoformat(timestamp), action=action,
            source=recipe_id, revision=revision, result=outcome, choice="deliberate",
        ))
        if action in ("recipe.saved", "recipe.interchange_saved") and not copied:
            for output in component_links.chosen_foods(connection, recipe_id,
                    (previous or {}).get("outputs", []), document.get("outputs", []), offered):
                record(connection, operation_id, "output.food_selected:" + output["id"], Observation(
                    actor_id=actor["id"], household_id=actor["household_id"],
                    time=datetime.fromisoformat(timestamp), action="recipe.output_food_selected",
                    source=recipe_id, revision=revision, result=output["food_id"], choice="deliberate"))
            old_choices = {ch["id"]: ch for line in (previous or {}).get("ingredients", [])
                for req in (line.get("interpretation") or {}).get("requirements", [])
                for ch in req["choices"] if ch.get("id")}
            for line in document.get("ingredients", []):
                for req in (line.get("interpretation") or {}).get("requirements", []):
                    for choice in req["choices"]:
                        old = old_choices.get(choice["id"], {})
                        fields = ("food_id", "substitution", "satisfaction")
                        if choice.get("food_id") and any(old.get(field) != choice.get(field) for field in fields):
                            evidence = choice.get("selection_evidence") or {}
                            action_name = ("food.substituted" if choice.get("substitution") else
                                           "food.satisfied" if choice.get("satisfaction") else "food.selected")
                            context = None
                            if action_name == "food.selected":
                                from platform_app.catalog_values import key
                                alias = one(connection, """SELECT a.normalized,f.form FROM food_aliases a
                                    JOIN foods f ON f.id=a.food_id WHERE a.food_id=:food AND a.normalized=:name
                                    AND (a.household_id IS NULL OR a.household_id=:h)""",
                                    food=choice["food_id"], name=key(choice["food"]), h=actor["household_id"])
                                if alias:
                                    context = {"approved_alias": alias["normalized"], "form": alias["form"]}
                            record(connection, operation_id, "food.selected:" + choice["id"], Observation(
                                actor_id=actor["id"], household_id=actor["household_id"],
                                time=datetime.fromisoformat(timestamp), action=action_name,
                                source=recipe_id, revision=revision, suggestion=evidence.get("suggestion"),
                                alternatives=evidence.get("alternatives"), result=choice["food_id"],
                                context=context, choice="deliberate"))
    if record_operation:
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :operation, :hash, :response)""",
            actor=actor["id"], operation=operation_id, hash=fingerprint, response=encode(result))
    return result


def lookup_operation(connection, actor, operation_id, fingerprint):
    """Return a cached response for an identical operation."""
    if one(connection, "SELECT operation_id FROM lifecycle_operations WHERE actor_id = :actor AND operation_id = :operation",
           actor=actor["id"], operation=operation_id):
        raise HTTPException(409, "Operation key was used for different input")
    prior = one(connection, """SELECT payload_hash, response FROM operations
        WHERE actor_id = :actor AND operation_id = :operation""",
        actor=actor["id"], operation=operation_id)
    if not prior:
        return None
    if prior["payload_hash"] != fingerprint:
        raise HTTPException(409, "Operation key was used for different input")
    response = json.loads(prior["response"])
    if response.get("_cancelled_review"):
        raise HTTPException(410, "This cook review was cancelled")
    if response.get("_removed"):
        raise HTTPException(410, "The recipe was permanently removed")
    return response


def run_operation(engine, actor, operation_id, action, data, mutate):
    """Replay an actor's receipt or commit mutate(connection) and its receipt together.

    For operations fingerprinted by action and validated fields (without operation_id).
    The feature owns mutable checks, effects and observations on the supplied connection.
    """
    fingerprint = hashlib.sha256(encode({"action": action, **data}).encode()).hexdigest()
    with write_transaction(engine) as connection:
        prior = lookup_operation(connection, actor, operation_id, fingerprint)
        if prior is not None:
            return prior
        result = mutate(connection)
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :op, :hash, :response)""", actor=actor["id"], op=operation_id,
            hash=fingerprint, response=encode(result))
        return result


def save_recipe(engine, actor, payload, recipe_id=None, *, connection=None, restore_revision=None, reason=None,
                copied=False):
    # Fields added after a key was first used must not change its fingerprint while empty.
    unused = {name for name in ("engineering", *component_links.FIELDS) if not getattr(payload.document, name)}
    fingerprint = hashlib.sha256(encode({
        "recipe_id": recipe_id, **payload.model_dump(exclude={"reason": True, **({"document": unused} if unused else {})}),
        **({"reason": payload.reason} if payload.reason is not None else {}),
        **({"restore_revision": restore_revision, "reason": reason} if restore_revision else {})
    }).encode()).hexdigest()
    with (write_transaction(engine) if connection is None else nullcontext(connection)) as connection:
        cached = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if cached is not None:
            return cached
        current = None
        if recipe_id:
            current = read_recipe(connection, actor, recipe_id)
            if payload.base_revision != current["revision_id"]:
                raise HTTPException(409, {"message": "Recipe changed", "current_revision": current["revision_id"]})
            if current.get("archived"):
                raise HTTPException(409, "Restore the archived recipe before editing")
        else:
            if payload.base_revision is not None:
                raise HTTPException(422, "A new recipe cannot have a base revision")
            recipe_id = uid()
        if restore_revision:
            historical = one(connection, "SELECT document FROM revisions WHERE id = :id AND recipe_id = :recipe",
                             id=restore_revision, recipe=recipe_id)
            if not historical:
                raise HTTPException(404, "Revision not found")
            original = json.loads(historical["document"])
            target = Document.model_validate(promote_group_labels(original))
            document = normalize(target, original)
        else:
            document = normalize(payload.document, current["document"] if current else None)
        return persist_document(connection, actor, recipe_id, current, document, payload.operation_id,
            fingerprint, reason=reason if restore_revision else payload.reason, force=bool(restore_revision),
            copied=copied or bool(restore_revision),
            offered=[output.id for output in payload.document.outputs])
