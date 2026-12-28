"""One press that saves an import with its edits and answers, and the undo of a saved import."""
import json
from typing import TypedDict

from fastapi import HTTPException
from pydantic import Field

from platform_app import automatic_foods, chat_comparison, history, import_doubts, operations
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.imports import (as_sent, correct, doubts_of, now, operation, read_by_chat, read_import, remove_import,
    save_as_recipe)
from platform_app.observations import Observation, record
from platform_app.recipes import execute, normalize, read_recipe, with_empty_fields
from platform_app.refusals import refuse
from platform_app.stages import finished
from platform_app.stale import stale_edit

LONGEST = import_doubts.MOST_LINES


class Undo(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class _Finished(Exception):
    """A local AI check finished after the doubts were worked out."""


def answered(found, answers, shown, *, known=True):
    """The doubts left open, and those about a missing line that the person says they added.

    `shown(found)` gives the doubts for the refusal of a list without one of them, unless `known` is false.
    """
    given = {each.id: each.answer for each in answers}
    if known and any(doubt.identity not in given for doubt in found):
        raise stale_edit("doubts_changed", "Something else in this recipe needs a look. Your edits are kept.",
                         doubts=shown(found))
    asked = [(doubt, given[doubt.identity]) for doubt in found if doubt.identity in given]
    if any(answer is not None and answer not in doubt.answers for doubt, answer in asked):
        raise HTTPException(422, "That is not an answer to this doubt")
    return [doubt for doubt, answer in asked if answer is None], [doubt for doubt, answer in asked if answer == "add"]


def recipe_to_save(document, original, draft, found, answers, shown, *, known=True):
    """The document with what its open doubts add to it."""
    recipe = import_doubts.with_open_doubts(document, original, draft, *answered(found, answers, shown, known=known))
    if any(len(recipe[field]) > LONGEST for field in import_doubts.FIELDS):
        raise HTTPException(422, f"With its open lines this recipe has more than {LONGEST} ingredients or steps")
    return recipe


def same_recipe(connection, recipe_id, document):
    """Whether a document has the same lines and marks as the first revision of a recipe."""
    first = one(connection, "SELECT document FROM revisions WHERE recipe_id = :id AND number = 1", id=recipe_id)
    return first is not None and _without_ids(json.loads(first["document"])) == _without_ids(document)


def _without_ids(document):
    """A document in which each ID is only a number, and without the foods that nobody chose."""
    document = {**with_empty_fields(document), "ingredients": [automatic_foods.as_unread(line) for line in document["ingredients"]]}
    numbers = {}

    def number(value):
        if isinstance(value, dict):
            if value.get("id"):
                numbers.setdefault(value["id"], len(numbers))
            value = list(value.values())
        for each in value if isinstance(value, list) else ():
            number(each)

    def replaced(value):
        if isinstance(value, dict):
            return {name: replaced(each) for name, each in value.items()}
        if isinstance(value, list):
            return [replaced(each) for each in value]
        return numbers.get(value, value) if isinstance(value, str) else value
    number(document)
    return replaced(document)


def already_saved(recipe_id):
    return refuse(409, "already_closed", "This was saved before. Open the recipe to change it.", recipe_id=recipe_id)


def closed(current):
    if current["state"] == "approved":
        return already_saved(current["recipe_id"])
    return refuse(409, "already_closed", "This import was rejected", recipe_id=None)


def _draft(connection, actor, import_id, draft_id):
    """The import with the draft that a request names. An open import takes only its latest one."""
    current = read_import(connection, actor, import_id)
    if current["state"] == "review" and current["draft_id"] != draft_id:
        raise stale_edit("import_changed", "Import changed", current_draft_id=current["draft_id"])
    row = one(connection, "SELECT document FROM import_drafts WHERE id = :id AND import_id = :import", id=draft_id,
              **{"import": import_id})
    if current["state"] == "rejected" or not row:
        raise closed(current)
    return {**current, "document": json.loads(row["document"])}


def approve(engine, actor, import_id, payload, inference):
    """Save the draft or the document made of it. Its doubts and foods are worked out before the write, which then only
    looks whether anything changed."""
    while True:
        try:
            return _approve(engine, actor, import_id, payload, inference)
        except _Finished:
            continue


def _documents(view, checked, payload):
    """The document that a request leaves as the draft, and the recipe that it saves."""
    original, draft = view["original_document"], view["document"]
    document = normalize(payload.document, draft) if payload.document else with_empty_fields(draft)
    if payload.chat_answer is not None:
        return document, _made_from_answer(view, payload, as_sent(document, payload.document))
    # The recipe of a saved import is only compared.
    return document, recipe_to_save(document, original, draft, doubts_of(view, checked), payload.doubts,
                                    lambda found: import_doubts.shown(found, original, draft),
                                    known=view["state"] == "review")


def _made_from_answer(view, payload, document):
    """The recipe to save of a document that a person made from a chat's answer. `document` has the IDs that were sent,
    which name the lines in doubt."""
    read = read_by_chat(view, payload.chat_answer)
    recipe = recipe_to_save(document, read.document, read.document, read.doubts, payload.doubts,
                            lambda found: import_doubts.shown(found, read.document, read.document), known=view["state"] == "review")
    given = {each.id: each.answer for each in payload.doubts}
    if waiting := [doubt for doubt in chat_comparison.unanswered(read.doubts, read.document, document) if given.get(doubt.identity) is None]:
        raise refuse(422, "answer_needed", "Some lines differ from the original. Say what to do with them first.",
                     doubts=import_doubts.shown(waiting, read.document, read.document))
    return recipe


def _approve(engine, actor, import_id, payload, inference):
    data = operations.sent(payload, import_id=import_id)
    view = checked = document = recipe = None
    with read_transaction(engine) as connection:
        if operations.prior(connection, actor, payload.operation_id, "import.approve", data) is None:
            view, checked = _draft(connection, actor, import_id, payload.draft_id), finished(connection, actor, import_id)
    if view:  # A repeated request gets its saved reply below.
        document, recipe = _documents(view, checked, payload)
    read = automatic_foods.read_first(engine, actor, payload.operation_id, "import.approve", data,
                                      lambda connection: (recipe, None))

    def action(connection):
        current = read_import(connection, actor, import_id)
        if current["state"] == "approved" and current["recipe_id"] and same_recipe(connection, current["recipe_id"], recipe):
            return {**current, "unmatched_food_count": 0}
        if current["state"] != "review":
            raise closed(current)
        if current["draft_id"] != payload.draft_id:
            raise stale_edit("import_changed", "Import changed", current_draft_id=current["draft_id"])
        # A chat's answer has its own doubts, whatever the local AI finds.
        if payload.chat_answer is None and finished(connection, actor, import_id) != checked:
            raise _Finished
        if correct(connection, actor, payload.operation_id, current, document):
            current = read_import(connection, actor, import_id)
        return save_as_recipe(connection, actor, payload.operation_id, current, recipe, read, inference)
    return operation(engine, actor, payload.operation_id, "import.approve", data, action)


class UndoneImport(TypedDict):
    """What undo replies. It only documents, as in measurement_evidence.py."""
    deleted_import_id: str
    removed_recipe_id: str
    source_deleted: bool


def undo(engine, actor, import_id, payload):
    """Remove an import and the recipe it made, while nothing else has touched or used that recipe."""
    def change(connection):
        current = read_import(connection, actor, import_id)
        recipe_id = current["recipe_id"]
        problem, used_by = _in_the_way(connection, actor, current)
        if problem:
            raise refuse(409, "undo_refused", REFUSED[problem], problem=problem, **({"used_by": used_by} if used_by else {}))
        history.remove_recipe(connection, actor, recipe_id)
        removed = remove_import(connection, actor, import_id)
        record(connection, payload.operation_id, "import.undone", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=now(), action="import.undone",
            source=import_id, revision=None, result=recipe_id, choice="deliberate"))
        return {"deleted_import_id": import_id, "removed_recipe_id": recipe_id, "source_deleted": removed["source_deleted"]}
    # The reply names a recipe that is already gone, so nothing can erase it later.
    return operations.run(engine, actor, payload.operation_id, "import.undo",
                          operations.sent(payload, import_id=import_id), change, about=[])


REFUSED = {
    "not_saved": "This import was not saved as a recipe",
    "recipe_removed": "The recipe of this import was already removed",
    "older_recipe": "This import changed a recipe that was there before",
    "edited": "The recipe was edited since",
    "used": "The recipe is used elsewhere",
}


def _in_the_way(connection, actor, current):
    """Why an import can no longer be undone, or None, and what uses its recipe."""
    evidence = current["evidence"]
    if current["state"] != "approved":
        return "not_saved", []
    if current["recipe_removed"]:
        return "recipe_removed", []
    if evidence.get("refresh_of") or evidence.get("regeneration"):
        return "older_recipe", []
    recipe_id = current["recipe_id"]
    if read_recipe(connection, actor, recipe_id)["number"] != 1:
        return "edited", []
    # Every name but the first two counts something that keeps the recipe or would go with it.
    found = history.dependencies(connection, actor, recipe_id)
    found = {**found, "preserved_imports": [each for each in found["preserved_imports"] if each != current["id"]]
             + _later_looks(connection, actor, recipe_id, current["id"])}
    used_by = [name for name, value in found.items() if value and name not in ("recipe_id", "head")]
    return ("used", used_by) if used_by else (None, [])


def _later_looks(connection, actor, recipe_id, import_id):
    """The refreshes and regenerations of a recipe, open or closed. They compare with the import it came from."""
    return execute(connection, """SELECT i.id FROM imports i JOIN import_runs r ON r.import_id = i.id
        WHERE i.household_id = :household AND i.id <> :id AND (json_extract(r.evidence, '$.refresh_of') = :recipe
            OR json_extract(r.evidence, '$.regeneration.baseline_import_id') = :id)""",
        household=actor["household_id"], recipe=recipe_id, id=import_id).scalars().all()
