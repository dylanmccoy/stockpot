"""Explicit refresh of a recipe saved from a public URL.

Fetch only on request. The proposal is an import that records its recipe; nothing
changes the saved head until a merge names the proposal, its head and the head it
was compared against. Per field, the reviewed source, the incoming proposal and the
household head decide what is automatic and what needs a choice.
"""

import hashlib
import json
from datetime import datetime, timezone
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from platform_app.database import one, read_transaction
from platform_app.imports import capture, extract_document, fresh_copy, operation, origin_url, read_import, record_url_failure
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.recipes import Document, Save, StrictModel, read_recipe, save_recipe

FIELDS = {
    "title": ("title",),
    "convention": ("convention",),
    "ingredients": ("ingredient_groups", "ingredients"),
    "steps": ("instruction_groups", "steps"),
    "engineering": ("engineering",),
}
LINES = {"ingredients": ("ingredients", "ingredient_groups"), "steps": ("steps", "instruction_groups")}
LIST_KEYS = {"ingredient_groups", "ingredients", "instruction_groups", "steps"}
DEFAULTS = {"unchanged": "household", "household": "household", "same": "household",
            "incoming": "incoming", "conflict": None}


class Request(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class Merge(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    revision: str = Field(min_length=1, max_length=128)
    base_revision: str = Field(min_length=1, max_length=128)
    choices: dict[str, Literal["incoming", "household"]] = Field(default_factory=dict, max_length=len(FIELDS))


def now():
    return datetime.now(timezone.utc)


def _without_ids(value):
    if isinstance(value, dict):
        return {key: _without_ids(item) for key, item in value.items() if key != "id"}
    if isinstance(value, list):
        return [_without_ids(item) for item in value]
    return value


def canonical(document, field):
    """Compare meaning, not identity: a group reference is its title."""
    if field in LINES:
        lines_key, groups_key = LINES[field]
        titles = {group["id"]: group["title"] for group in document.get(groups_key, [])}
        return {
            "groups": [group["title"] for group in document.get(groups_key, [])],
            "lines": [{**_without_ids(line), "group": titles.get(line.get("group"))}
                      for line in document.get(lines_key, [])],
        }
    return _without_ids(document.get(FIELDS[field][0]))


def display(document, field):
    if field in LINES:
        return [line["text"] for line in document.get(LINES[field][0], [])]
    value = document.get(FIELDS[field][0])
    if value is None:
        return []
    if field == "title":
        return [value]
    return [json.dumps(value, sort_keys=True, ensure_ascii=False)]


def classify(baseline, incoming, household):
    """Three-way status for one field: reviewed source, incoming proposal, household head."""
    if incoming == baseline:
        return "household" if household != baseline else "unchanged"
    if household == incoming:
        return "same"
    return "incoming" if household == baseline else "conflict"


def compare(baseline, incoming, household):
    """Pure comparison of three documents. Returns per-field status, default choice and conflicts."""
    fields = []
    for field in FIELDS:
        status = classify(canonical(baseline, field), canonical(incoming, field), canonical(household, field))
        fields.append({"field": field, "status": status, "default": DEFAULTS[status],
                       "incoming": display(incoming, field), "household": display(household, field)})
    return {"fields": fields, "conflicts": [item["field"] for item in fields if item["status"] == "conflict"]}


def upstream_changed(baseline, incoming):
    return any(canonical(baseline, field) != canonical(incoming, field) for field in FIELDS)


def apply(household, incoming, taken):
    """Household document with the taken fields replaced from the incoming proposal."""
    merged = json.loads(encode(household))
    for field in taken:
        for key in FIELDS[field]:
            merged[key] = incoming.get(key, [] if key in LIST_KEYS else None)
    return merged


def _baseline(connection, actor, recipe_id):
    """The latest reviewed source for the recipe: its most recent approved import."""
    row = one(connection, """SELECT id FROM imports WHERE recipe_id = :recipe AND household_id = :household
        AND state = 'approved' ORDER BY rowid DESC LIMIT 1""", recipe=recipe_id, household=actor["household_id"])
    return read_import(connection, actor, row["id"]) if row else None


def _open_proposal(connection, actor, recipe_id):
    row = one(connection, """SELECT i.id FROM imports i JOIN import_runs r ON r.import_id = i.id
        WHERE i.household_id = :household AND i.state = 'review' AND i.recipe_id IS NULL
        AND json_extract(r.evidence, '$.refresh_of') = :recipe ORDER BY i.rowid DESC LIMIT 1""",
        household=actor["household_id"], recipe=recipe_id)
    return row["id"] if row else None


def _proposal_view(connection, actor, recipe_id, import_id):
    proposal = read_import(connection, actor, import_id)
    recipe = read_recipe(connection, actor, recipe_id)
    baseline = _baseline(connection, actor, recipe_id)
    return {
        "import": {"id": proposal["id"], "revision": proposal["revision"], "state": proposal["state"]},
        "preview": {"base_revision": recipe["revision_id"],
                    **compare(baseline["document"], proposal["document"], recipe["document"])},
    }


def read_proposal(connection, actor, recipe_id):
    """The open proposal for reload, or none. Other households get 404 from read_recipe."""
    read_recipe(connection, actor, recipe_id)
    import_id = _open_proposal(connection, actor, recipe_id)
    return {"proposal": _proposal_view(connection, actor, recipe_id, import_id) if import_id else None}


def refresh(engine, actor, recipe_id, payload, *, fetch, inference=None):
    """Fetch the recipe's source once, on request. Outcomes: unchanged, no_source_change or proposed."""
    with read_transaction(engine) as connection:
        recipe = read_recipe(connection, actor, recipe_id)
        if recipe.get("archived"):
            raise HTTPException(409, "Restore the archived recipe before refreshing")
        baseline = _baseline(connection, actor, recipe_id)
    if baseline is None or baseline["source"]["method"] != "url":
        raise HTTPException(422, "Only a recipe saved from a public URL can be refreshed")
    url = baseline["source"]["origin"]
    selected = baseline["evidence"].get("selected", 0)
    try:
        raw, media, final_url = fetch(url)
        if hashlib.sha256(raw).hexdigest() == baseline["source"]["digest"]:
            return {"outcome": "unchanged"}
        incoming, _ = extract_document(raw, media, origin_url(final_url), selected)
        if not upstream_changed(baseline["document"], incoming):
            return {"outcome": "no_source_change"}
        imported = capture(engine, actor, payload.operation_id, raw, media, "url", final_url,
                           identity=["url", url, "recheck"], decision="recheck", inference=inference,
                           refresh_of=recipe_id, selected=selected)
    except HTTPException as exc:
        # Fetch, origin and extraction failures leave the saved head and its history untouched.
        message = str(exc.detail)
        record_url_failure(engine, actor, payload.operation_id, url, message)
        raise HTTPException(422, {"message": message, "fallback": "paste"}) from exc
    except ValueError as exc:  # includes public_url.FetchError
        message = str(exc)
        record_url_failure(engine, actor, payload.operation_id, url, message)
        raise HTTPException(422, {"message": message, "fallback": "paste"}) from exc
    with read_transaction(engine) as connection:
        return {"outcome": "proposed", **_proposal_view(connection, actor, recipe_id, imported["id"])}


def merge(engine, actor, import_id, payload):
    """Apply the chosen fields as one revision. Identical payloads replay; stale heads conflict."""
    def action(connection):
        proposal = read_import(connection, actor, import_id)
        recipe_id = proposal["evidence"].get("refresh_of")
        if not recipe_id or proposal["state"] != "review":
            raise HTTPException(409, "This refresh proposal is closed")
        if proposal["revision"] != payload.revision:
            raise HTTPException(409, {"message": "Import changed", "current_revision": proposal["revision"]})
        recipe = read_recipe(connection, actor, recipe_id)
        if recipe["revision_id"] != payload.base_revision:
            raise HTTPException(409, {"message": "Recipe changed", "current_revision": recipe["revision_id"]})
        baseline = _baseline(connection, actor, recipe_id)
        view = compare(baseline["document"], proposal["document"], recipe["document"])
        statuses = {item["field"]: item for item in view["fields"]}
        for field, choice in payload.choices.items():
            if choice == "incoming" and statuses[field]["status"] in ("unchanged", "household"):
                raise HTTPException(422, f"No upstream change to accept for {field}")
        missing = [field for field in view["conflicts"] if field not in payload.choices]
        if missing:
            raise HTTPException(422, {"message": "Resolve competing edits before merging", "fields": missing})
        taken = [field for field in FIELDS
                 if (payload.choices.get(field) or statuses[field]["default"]) == "incoming"]
        document = Document.model_validate(apply(recipe["document"], fresh_copy(proposal["document"]), taken))
        saved = save_recipe(engine, actor, Save(operation_id="merge:" + payload.operation_id, document=document,
                                                base_revision=payload.base_revision,
                                                reason="Applied source refresh"),
                            recipe_id, connection=connection)
        execute(connection, "UPDATE imports SET state = 'approved', recipe_id = :recipe WHERE id = :id",
                recipe=recipe_id, id=import_id)
        changed = saved["revision_id"] != recipe["revision_id"]
        record(connection, payload.operation_id, "recipe.refresh_merged", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=now(),
            action="recipe.refresh_merged", source=recipe_id, revision=saved["revision_id"],
            result="merged" if changed else "unchanged", choice="deliberate"))
        return {**read_import(connection, actor, import_id), "recipe": read_recipe(connection, actor, recipe_id),
                "outcome": "merged" if changed else "unchanged"}
    return operation(engine, actor, payload.operation_id,
                     ["merge", import_id, payload.model_dump(exclude={"operation_id"})], action)
