"""Move a recipe's groups into a child recipe that the parent then links.

The split is worked out here from a stored parent revision. A preview shows it with
symbolic IDs, and a save repeats it under the write lock with real ones.
"""
from fractions import Fraction
import hashlib
from itertools import count
import json
from typing import NamedTuple

from fastapi import Depends, HTTPException
from pydantic import Field, ValidationError, field_validator

from platform_app import components
from platform_app.database import read_transaction
from platform_app.engineering import resolved_inputs
from platform_app.recipes import (Document, StrictModel, encode, normalize, persist_document, read_recipe,
                                  reidentify, run_operation, uid)

Identity = str | None


class Output(components.ComponentModel):
    """What one batch of the child makes. No yield means the amount is unknown."""

    label: str = Field(min_length=1, max_length=300)
    yield_: components.Measure | None = Field(default=None, alias="yield")

    @field_validator("label")
    @classmethod
    def named(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Name the output")
        return value


class Handoff(components.Measure):
    """What one parent action takes from the child in place of a group's result."""

    source_output_id: str | None = Field(default=None, min_length=1, max_length=128)
    action_id: str | None = Field(default=None, min_length=1, max_length=128)


class Selection(StrictModel):
    base_revision: str = Field(min_length=1, max_length=128)
    ingredient_group_ids: list[str] = Field(max_length=100)
    instruction_group_ids: list[str] = Field(min_length=1, max_length=100)
    child_title: str = Field(min_length=1, max_length=300)
    output: Output
    handoffs: list[Handoff] = Field(default_factory=list, max_length=100)

    @field_validator("child_title")
    @classmethod
    def titled(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Title is required")
        return value


class Promote(Selection):
    preview_digest: str = Field(min_length=1, max_length=64)
    operation_id: str = Field(min_length=1, max_length=128)


class Split(NamedTuple):
    child: dict
    parent: dict
    crossings: list
    ingredient_group_ids: list
    instruction_group_ids: list


def _chosen(document, field, wanted):
    """The selected group IDs in document order."""
    known = [group["id"] for group in document.get(field, [])]
    if len(set(wanted)) != len(wanted):
        raise HTTPException(422, "A group is selected twice")
    if set(wanted) - set(known):
        raise HTTPException(404, "Group not found")
    return [identity for identity in known if identity in wanted]


def _source(handoffs, actions, inside, made, produced):
    """The graph output the handoffs replace, after checking who takes it."""
    if len({handoff.source_output_id for handoff in handoffs}) > 1:
        raise HTTPException(422, "One promotion creates one output. Change the selection.")
    source = handoffs[0].source_output_id
    if source is not None and source not in made:
        raise HTTPException(404, "Output not found")
    known = {action["id"] for action in actions}
    if any(handoff.action_id is not None and handoff.action_id not in known for handoff in handoffs):
        raise HTTPException(404, "Action not found")
    if source is not None and source not in produced:
        raise HTTPException(422, "The selected actions do not make that output")
    if source is None and produced:
        raise HTTPException(422, "Name the output the handoff takes")
    consumers = {action["id"] for action in actions if action["id"] not in inside and any(
        item["source"] == "output" and item["source_id"] == source for item in action["inputs"])}
    takers = [handoff.action_id for handoff in handoffs]
    if consumers:
        if len(set(takers)) != len(takers) or not set(takers) <= consumers:
            raise HTTPException(422, "Give one handoff to each action that uses the output")
    elif takers != [None]:
        raise HTTPException(422, "Nothing outside the selection uses that output, so send one handoff without an action")
    return source


def _crossings(document, graph, inside, moved_ingredients, made, produced, repaired):
    """Every link between the selection and the rest that the handoffs do not replace."""
    actions = graph.get("actions", [])
    by_id = {action["id"]: action for action in actions}
    lines = {line["id"]: line["text"] for line in document.get("ingredients", [])}
    try:
        resolved = resolved_inputs(graph) if actions else []
    except ValueError:
        resolved = []
    found = []

    def add(kind, action, source_id, message, amount=None, unit=None):
        found.append({"kind": kind, "action_id": action["id"], "source_id": source_id,
                      "message": message, "amount": amount, "unit": unit})

    for action in actions:
        here = action["id"] in inside
        for source, source_id in dict.fromkeys((i["source"], i["source_id"]) for i in action["inputs"]):
            if source == "ingredient":
                if source_id in lines and (source_id in moved_ingredients) != here:
                    side = "from outside" if here else "from"
                    add("ingredient", action, source_id,
                        f"{action['label']} uses {lines[source_id]} {side} the selected group.")
                continue
            if source_id not in made or (source_id in produced) == here:
                continue
            output = made[source_id]
            if here:
                add("input", action, source_id,
                    f"{action['label']} uses {output['label']} from outside the selected group.")
            elif (action["id"], source_id) not in repaired:
                amounts = [entry["resolved_quantity"] for entry in resolved if entry["action_id"] == action["id"]
                           and entry["source"] == "output" and entry["source_id"] == source_id]
                total = None if not amounts or None in amounts else sum(map(Fraction, amounts))
                add("output", action, source_id,
                    f"{action['label']} uses {output['label']} from the selected group.",
                    str(total) if total else None, output.get("unit"))
        for prior in dict.fromkeys(action["prerequisites"]):
            if prior in by_id and (prior in inside) != here:
                side = "outside" if here else "in"
                add("prerequisite", action, prior,
                    f"{action['label']} needs {by_id[prior]['label']} first, {side} the selected group.")
    return found


def split(document, selection):
    """Divide a stored parent into what moves with the selected groups and what stays."""
    document = json.loads(encode(document))
    ingredient_groups = _chosen(document, "ingredient_groups", selection.ingredient_group_ids)
    instruction_groups = _chosen(document, "instruction_groups", selection.instruction_group_ids)
    moved_ingredients = {line["id"] for line in document.get("ingredients", []) if line.get("group") in ingredient_groups}
    moved_steps = {line["id"] for line in document.get("steps", []) if line.get("group") in instruction_groups}
    graph = document.get("engineering") or {}
    actions = graph.get("actions", [])
    inside = {action["id"] for action in actions if action["step_id"] in moved_steps}
    made = {output["id"]: output for action in actions for output in action["outputs"]}
    produced = {output["id"] for action in actions if action["id"] in inside for output in action["outputs"]}
    repaired = set()
    if selection.handoffs:
        source = _source(selection.handoffs, actions, inside, made, produced)
        repaired = {(handoff.action_id, source) for handoff in selection.handoffs}
    crossings = _crossings(document, graph, inside, moved_ingredients, made, produced, repaired)

    child = {"version": document.get("version", 1), "title": selection.child_title,
             **({"convention": document["convention"]} if document.get("convention") else {})}
    parent = dict(document)
    for field, chosen in (("ingredient_groups", ingredient_groups), ("instruction_groups", instruction_groups)):
        child[field] = [group for group in document.get(field, []) if group["id"] in chosen]
        parent[field] = [group for group in document.get(field, []) if group["id"] not in chosen]
    for field, moved in (("ingredients", moved_ingredients), ("steps", moved_steps)):
        child[field] = [line for line in document.get(field, []) if line["id"] in moved]
        parent[field] = [line for line in document.get(field, []) if line["id"] not in moved]
    if graph:
        totals = [total for total in graph["totals"] if total["ingredient_id"] in moved_ingredients]
        moved_actions = [action for action in actions if action["id"] in inside]
        parent["engineering"] = {**graph,
            "totals": [total for total in graph["totals"] if total["ingredient_id"] not in moved_ingredients],
            "actions": [{**action, "inputs": [item for item in action["inputs"] if not (
                item["source"] == "output" and (action["id"], item["source_id"]) in repaired)]}
                for action in actions if action["id"] not in inside]}
        if totals or moved_actions:
            child["engineering"] = {"complete": graph["complete"], "totals": totals, "actions": moved_actions}
    uses = document.get("components", [])
    child["components"] = [use for use in uses if use.get("action_id") in inside]
    parent["components"] = [use for use in uses if use.get("action_id") not in inside]
    return Split(child, parent, crossings, ingredient_groups, instruction_groups)


def _child(moved, selection, temp_id, graph_id):
    reidentify(moved.child, temp_id=temp_id, graph_id=graph_id)
    moved.child["outputs"] = [{"id": "temp:output", **selection.output.model_dump(exclude_none=True)}]
    return moved.child


def _uses(selection, child_id, revision_id, output_id, temp_id):
    return [{"id": temp_id(), "label": selection.output.label, "amount": handoff.amount, "unit": handoff.unit,
             "recipe_id": child_id, "revision_id": revision_id, "output_id": output_id,
             **({"action_id": handoff.action_id} if handoff.action_id else {})}
            for handoff in selection.handoffs]


def _normalized(document, previous):
    try:
        model = Document.model_validate(document)
    except ValidationError as exc:
        raise HTTPException(422, "The promoted recipes would be invalid: " + exc.errors()[0]["msg"]) from exc
    return normalize(model, previous)


def _head(connection, actor, recipe_id, base_revision):
    current = read_recipe(connection, actor, recipe_id)
    if current.get("archived"):
        raise HTTPException(409, "Restore the archived recipe before editing")
    if base_revision != current["revision_id"]:
        raise HTTPException(409, {"message": "Recipe changed", "current_revision": current["revision_id"]})
    return current


def _digest(recipe_id, selection, moved):
    """Identify the request against its base revision, which fixes the documents."""
    return hashlib.sha256(encode({
        "version": 1, "recipe_id": recipe_id, "base_revision": selection.base_revision,
        "child_title": selection.child_title, "output": selection.output.model_dump(exclude_none=True),
        "handoffs": [handoff.model_dump() for handoff in selection.handoffs],
        "ingredient_group_ids": moved.ingredient_group_ids,
        "instruction_group_ids": moved.instruction_group_ids,
    }).encode()).hexdigest()


def preview(connection, actor, recipe_id, selection):
    """What a save would write, with symbolic IDs. Writes nothing."""
    current = _head(connection, actor, recipe_id, selection.base_revision)
    moved = split(current["document"], selection)
    numbers = count(1)

    def temp():
        return f"temp:{next(numbers)}"

    child = _child(moved, selection, temp, temp)
    kept = moved.parent["components"]
    uses = _uses(selection, "temp:child", "temp:child-revision", "temp:output", temp)
    parent = {**moved.parent, "components": [*kept, *uses]}
    if not moved.crossings:
        _normalized(child, None)
        _normalized(parent, current["document"])
        components.validate_links(connection, actor, "temp:child", child)
        components.validate_links(connection, actor, recipe_id, {**parent, "components": kept})
        components.reject_cycle(connection, actor["household_id"], recipe_id, parent["title"],
                                [use["recipe_id"] for use in parent["components"] if use.get("recipe_id")],
                                unsaved={"temp:child": child})
    for line in child["ingredients"]:
        for requirement in (line.get("interpretation") or {}).get("requirements", []):
            requirement["id"] = temp()
            for choice in requirement["choices"]:
                choice["id"] = temp()
    for document in (child, parent):
        for field in components.FIELDS:
            if not document.get(field):
                document.pop(field, None)
    ready = selection.handoffs and not moved.crossings
    return {"base_revision": selection.base_revision, "child_document": child, "parent_document": parent,
            "crossings": moved.crossings,
            "preview_digest": _digest(recipe_id, selection, moved) if ready else None}


def promote(engine, actor, recipe_id, payload):
    """Save the child and then the parent that links it, under one receipt."""
    if payload.operation_id.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")

    def mutate(connection):
        current = _head(connection, actor, recipe_id, payload.base_revision)
        moved = split(current["document"], payload)
        if moved.crossings or not payload.handoffs:
            raise HTTPException(422, "Repair every reference across the selection before promoting")
        if payload.preview_digest != _digest(recipe_id, payload, moved):
            raise HTTPException(409, "The promotion changed. Preview it again.")

        def temp():
            return "temp:" + uid()

        def save(identity, previous, document, action, reason=None):
            return persist_document(connection, actor, identity, previous, document, payload.operation_id, "",
                                    action, reason=reason, record_operation=False, copied=True)

        child_id = uid()
        child = save(child_id, None, _normalized(_child(moved, payload, temp, uid), None), "recipe.promoted",
                     ("Promoted from " + current["document"]["title"])[:500])
        output_id = child["document"]["outputs"][0]["id"]
        uses = _uses(payload, child_id, child["revision_id"], output_id, temp)
        parent = {**moved.parent, "components": [*moved.parent["components"], *uses]}
        saved = save(recipe_id, current, _normalized(parent, current["document"]), "recipe.group_replaced")
        return {"id": recipe_id, "parent_revision_id": saved["revision_id"], "child_id": child_id,
                "child_revision_id": child["revision_id"], "output_id": output_id,
                "use_ids": [use["id"] for use in saved["document"]["components"][-len(uses):]]}

    return run_operation(engine, actor, payload.operation_id, "promote_group",
                         {"recipe_id": recipe_id, **payload.model_dump(exclude={"operation_id"})}, mutate)


def install(app, authenticate, engine):
    @app.post("/api/recipes/{recipe_id}/promote-group/preview")
    def preview_promotion(recipe_id: str, payload: Selection, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return preview(connection, actor, recipe_id, payload)

    @app.post("/api/recipes/{recipe_id}/promote-group", status_code=201)
    def promote_group(recipe_id: str, payload: Promote, actor=Depends(authenticate)):
        return promote(engine, actor, recipe_id, payload)
