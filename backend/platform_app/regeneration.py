"""Rerun one stage of a saved import from its retained evidence. Nothing is fetched.

Extraction runs the current extractor on the stored snapshot and opens a proposal
import, which only a confirmed merge applies. Source selection and notes queue a
new card-scoped check on the same import.
"""

from typing import Literal

from fastapi import Depends, HTTPException
from pydantic import Field

from platform_app import cards, import_decisions, refresh, stages
from platform_app.database import one, read_transaction
from platform_app.imports import (add_import, extract_document, normalized_candidate, now, read_import,
                                  source_bytes)
from platform_app.observations import Observation, record
from platform_app.recipes import StrictModel, read_recipe, run_operation

EXTRACTION = "extraction"
# Two cards are the same recipe when their titles match or half of their wording does.
SAME_CARD = 0.5


class Preview(StrictModel):
    revision: str = Field(min_length=1, max_length=128)
    stage: Literal["extraction", "source-selection", "supplemental-notes"]


class Submit(Preview):
    operation_id: str = Field(min_length=1, max_length=128)
    input_digest: str = Field(min_length=1, max_length=128)
    previous_id: str | None = Field(max_length=128)
    base_revision: str | None = Field(max_length=128)


def _recipe(connection, actor, imported):
    """The saved recipe this import was approved into, or None."""
    if not imported["recipe_id"]:
        return None
    try:
        return read_recipe(connection, actor, imported["recipe_id"])
    except HTTPException:
        return None


def _extraction_block(connection, actor, imported, recipe):
    if imported["state"] == "review":
        return "The draft is still open for editing, so edit it directly."
    if imported["state"] == "rejected":
        return "This import was rejected."
    if recipe is None:
        return "The recipe was removed."
    if recipe.get("archived"):
        return "The recipe is archived. Restore it first."
    if recipe.get("source_import_id") != imported["id"]:
        return "A newer source was applied to this recipe."
    return None


def _queued_block(connection, actor, imported, provider, task, previous, planned):
    if imported["state"] == "rejected":
        return "This import was rejected."
    if provider is None:
        return "Local AI is not configured."
    if provider.verification == "disabled":
        return "Local AI checks are turned off."
    if import_decisions.card_spans(imported["evidence"]) is None:
        return import_decisions.CARD_HIDDEN
    if previous is None:
        return "There is no earlier run to regenerate."
    if previous["state"] in stages.ACTIVE:
        return "A check is already running."
    reason = stages.limit_reason(connection, {**planned, "household_id": actor["household_id"], "task": task})
    return f"Inference limit reached: {reason}." if reason else None


def _inspect(connection, actor, import_id, revision, stage, provider):
    """The preview of one regeneration, and the rows a submission needs."""
    imported = read_import(connection, actor, import_id)
    if imported["revision"] != revision:
        raise HTTPException(409, "Import changed. Reload it.")
    evidence = imported["evidence"]
    recipe = _recipe(connection, actor, imported)
    chosen = import_decisions.chosen(evidence) or {}
    context = {"imported": imported, "recipe": recipe, "previous": None, "planned": None}
    view = {
        "selected": {"index": evidence.get("selected", 0),
                     "title": chosen.get("title") or imported["original_document"]["title"]},
        "base_revision": recipe["revision_id"] if recipe else None,
        "previous_id": None, "previous_version": None, "previous_result": None,
    }
    if stage == EXTRACTION:
        run = one(connection, "SELECT id, version FROM import_runs WHERE import_id = :id", id=import_id)
        view.update(
            previous_id=run["id"], previous_version={"extractor": run["version"]},
            previous_result=imported["original_document"], current_version={"extractor": cards.VERSION},
            input_digest=import_decisions.input_digest(
                imported["source"]["digest"], evidence, stage, {"extractor": cards.VERSION}),
            blocked_reason=_extraction_block(connection, actor, imported, recipe))
    else:
        previous = stages.latest(connection, actor, import_id, stage)
        planned = stages.plan(connection, actor, import_id, stage, previous, regenerate=True)
        if previous:
            presented = stages.present(previous, {"head_id": imported["revision"], "state": imported["state"],
                                                  "digest": imported["source"]["digest"]}, evidence)
            view.update(previous_id=previous["id"], previous_version=presented["versions"],
                        previous_result=presented["result"])
        view.update(
            current_version=stages.versions_of(evidence, stage),
            input_digest=planned["stage_digest"],
            blocked_reason=_queued_block(connection, actor, imported, provider, stage, previous, planned))
        context.update(previous=previous, planned=planned)
    return view, context


def _require_current(view, payload):
    """The submission names what it previewed. Anything that moved since is refused before anything else."""
    if (payload.input_digest, payload.previous_id, payload.base_revision) != (
            view["input_digest"], view["previous_id"], view["base_revision"]):
        raise HTTPException(409, "The saved source or recipe changed. Preview it again.")
    if view["blocked_reason"]:
        raise HTTPException(409, view["blocked_reason"])


def _wording(candidate, spans):
    """The words a card was built from, which survive a change of locators or of reading."""
    text = {span["locator"]: span["text"] for span in spans}
    lines = [text[item["locator"]] for item in candidate.get("locators") or [] if item["locator"] in text]
    if not lines:
        document = candidate["document"]
        lines = [document.get("title") or ""] + [
            line["text"] for field in ("ingredients", "steps") for line in document.get(field, [])]
    return {" ".join(line.casefold().split()) for line in lines if line.strip()}


def match_card(retained, extracted):
    """The index of the newly extracted card that is the retained one, or None when unsure."""
    old = import_decisions.chosen(retained)
    if old is None:
        return None
    words, title = _wording(old, retained.get("spans") or []), (old.get("title") or "").casefold().strip()
    scores = []
    for index, candidate in enumerate(extracted.get("candidates") or []):
        other = _wording(candidate, extracted.get("spans") or [])
        overlap = len(words & other) / max(1, len(words | other))
        same = bool(title) and (candidate.get("title") or "").casefold().strip() == title
        if overlap >= SAME_CARD:
            # Wording decides. A shared title only separates cards with equal wording.
            scores.append(((overlap, same), index))
    best = max(scores, default=None)
    if best is None or sum(score == best[0] for score, _ in scores) > 1:
        return None
    return best[1]


def _extract(raw, imported):
    """Run the current extractor on the stored snapshot and pick the same card. No write lock is held."""
    source = imported["source"]
    try:
        _, evidence = extract_document(raw, source["media_type"], source["origin"])
        index = match_card(imported["evidence"], evidence)
        if index is None:
            raise HTTPException(409, "The current extractor cannot tell which card is this recipe.")
        document = normalized_candidate(evidence["candidates"][index])
    except ValueError as error:
        raise HTTPException(409, "The saved source can no longer be extracted.") from error
    return document, {**evidence, "selected": index}


def _record(connection, actor, operation_id, import_id, revision, outcome):
    record(connection, operation_id, "import.regenerated", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=now(), action="import.regenerated",
        source=import_id, revision=revision, result=outcome, choice="deliberate"))


def _propose(connection, actor, payload, context, document, evidence):
    imported, recipe = context["imported"], context["recipe"]
    import_id = imported["id"]
    response = {"import_id": import_id, "stage": EXTRACTION, "outcome": "no_change", "run_id": None,
                "proposal_import_id": None}
    if not refresh.upstream_changed(imported["original_document"], document):
        _record(connection, actor, payload.operation_id, import_id, imported["revision"], "no_change")
        return response
    retained = imported["evidence"]
    link = {"source_import_id": import_id, "budget_import_id": stages.budget_of(retained, import_id),
            "baseline_import_id": import_id, "stage_digest": payload.input_digest}
    kept = {"url_identity": retained["url_identity"]} if "url_identity" in retained else {}
    proposal_id, revision, run_id = add_import(
        connection, actor, imported["source"]["source_id"], document,
        {**evidence, **kept, "refresh_of": recipe["id"], "regeneration": link})
    refresh.close_regenerations(connection, actor, recipe["id"], keep=proposal_id)
    _record(connection, actor, payload.operation_id, import_id, revision, "proposed")
    return {**response, "outcome": "proposed", "run_id": run_id, "proposal_import_id": proposal_id}


def preview(engine, actor, import_id, payload, provider):
    with read_transaction(engine) as connection:
        return _inspect(connection, actor, import_id, payload.revision, payload.stage, provider)[0]


def submit(engine, actor, import_id, payload, provider):
    if payload.operation_id.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")
    prepared = None
    with read_transaction(engine) as connection:
        read_import(connection, actor, import_id)  # A removed or foreign import replays nothing.
        replay = one(connection, "SELECT 1 FROM operations WHERE actor_id = :actor AND operation_id = :key",
                     actor=actor["id"], key=payload.operation_id)
        if not replay and payload.stage == EXTRACTION:
            view, context = _inspect(connection, actor, import_id, payload.revision, payload.stage, provider)
            _require_current(view, payload)
            prepared = context["imported"], source_bytes(connection, actor, import_id)
    if prepared:
        prepared = _extract(prepared[1], prepared[0])

    def mutate(connection):
        view, context = _inspect(connection, actor, import_id, payload.revision, payload.stage, provider)
        _require_current(view, payload)
        if prepared:
            return _propose(connection, actor, payload, context, *prepared)
        run_id = stages.queue_check(
            connection, actor, import_id, provider, request_key="internal:regenerate:" + payload.operation_id,
            choice="deliberate", previous=context["previous"], task=payload.stage, planned=context["planned"])
        return {"import_id": import_id, "stage": payload.stage, "outcome": "queued", "run_id": run_id,
                "proposal_import_id": None}

    result = run_operation(engine, actor, payload.operation_id, "regenerate",
                           {"import_id": import_id, **payload.model_dump(exclude={"operation_id"})}, mutate)
    if result["proposal_import_id"]:
        with read_transaction(engine) as connection:
            read_import(connection, actor, result["proposal_import_id"])
    return result


def install(app, authenticate, engine, inference):
    @app.post("/api/imports/{import_id}/regenerate/preview")
    def preview_regeneration(import_id: str, payload: Preview, actor=Depends(authenticate)):
        return preview(engine, actor, import_id, payload, inference)

    @app.post("/api/imports/{import_id}/regenerate")
    def regenerate_stage(import_id: str, payload: Submit, actor=Depends(authenticate)):
        return submit(engine, actor, import_id, payload, inference)
