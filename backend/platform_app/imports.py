"""Durable capture and review. Source bytes and draft history are independent."""

import hashlib
import json
import zlib
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Annotated, Any, Literal, NotRequired, TypedDict
from urllib.parse import urlsplit, urlunsplit

from fastapi import HTTPException
from pydantic import AfterValidator, Field, model_validator

from platform_app.capture import MAX_BYTES, HoldsCredential
from platform_app.cards import extract_cards
from platform_app.chat_answer import ChatAnswer
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction, write_transaction
from platform_app.lists import capped
from platform_app import (automatic_foods, challenge_decisions, chat_answer, chat_comparison, conversion_suggestions,
    import_decisions, import_doubts, operations, recipe_drawings, review_records)
from platform_app.food_uses import EDITABLE, IMMUTABLE, Use, reading
from platform_app.observations import Choice, Observation, record
from platform_app.refusals import refuse
from platform_app.stages import finished, queue_new_import, stop_import
from platform_app.recipes import (Document, Save, WholeDocument, encode, with_empty_fields, execute, normalize,
    promote_group_labels, reidentify, uid, write_recipe)
from platform_app.source_blobs import keep_bytes, release_bytes, stored_bytes
from platform_app.stale import stale_edit

MATCH_LIMIT = 20


class Review(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    draft_id: str = Field(min_length=1, max_length=128)


class Rejection(review_records.Reason, Review):
    """Closing an import without a recipe."""


class Answer(StrictModel):
    """What a person said about one doubt, or null where they left it open."""
    id: str = Field(min_length=1, max_length=128)
    answer: import_doubts.Answer | None


def each_once(answers):
    if len({each.id for each in answers}) < len(answers):
        raise ValueError("List each doubt once")
    return answers


Answers = Annotated[list[Answer], Field(max_length=5000), AfterValidator(each_once)]


class Answered(StrictModel):
    """What a person made of a draft. `doubts` lists every doubt that was shown."""
    document: WholeDocument | None = None
    doubts: Answers | None = None

    @model_validator(mode="after")
    def document_with_doubts(self):
        if self.document is not None and self.doubts is None:
            raise ValueError("Send the doubts that were shown with the document")
        return self


class Approval(Answered, Review):
    """Without `doubts` this is the approval that asks about whole lists."""
    reviewed_conflicts: bool = False
    # What a chat answered, when the document was made from that. Its doubts are worked out from it again.
    chat_answer: ChatAnswer | None = None

    @model_validator(mode="after")
    def document_with_answer(self):
        if self.chat_answer is not None and self.document is None:
            raise ValueError("Send the document that was made from the answer")
        return self


class Candidate(Review):
    index: int = Field(ge=0, lt=50)


class Correction(Review):
    document: WholeDocument


class Edited(StrictModel):
    """A draft as a person changed it so far."""
    document: WholeDocument


class EditedImport(Edited):
    chat_answer: ChatAnswer | None = None


def now():
    return datetime.now(timezone.utc)


def origin_url(value):
    if not value:
        return None
    if len(value) > 2048:
        raise HTTPException(422, "Origin is too long")
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError()
        _ = parsed.port
    except ValueError as exc:
        raise HTTPException(422, "Origin must be an HTTP(S) URL without credentials") from exc
    # Query strings and fragments commonly contain private tokens.
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))


def operation(engine, actor, key, action, data, change, *, doubts=True):
    """Keep only what names the result. A retry rebuilds its reply from the import as it is now."""
    valid_key(key)

    def kept(connection):
        result = change(connection)
        return {k: result[k] for k in ("id", "draft_id", "state", "recipe_id", "outcome", "unmatched_food_count") if k in result}
    # The reply drops a removed recipe by itself, so nothing needs erasing.
    reply = operations.run(engine, actor, key, action, data, kept, about=[],
                           rebuild=lambda connection, saved: _reply(connection, actor, saved))
    return for_review(engine, actor, reply) if doubts else reply


def valid_key(key):
    if not key or len(key) > 128:
        raise HTTPException(422, "A valid idempotency key is required")


def _reply(connection, actor, saved):
    current = read_import(connection, actor, saved["id"])
    snapshot = one(connection, "SELECT document FROM import_drafts WHERE id = :draft AND import_id = :id",
                   draft=saved["draft_id"], id=saved["id"])
    gone = {"recipe_id": None} if current["recipe_removed"] and saved["state"] == "approved" else {}
    return {**current, **saved, **gone, "document": json.loads(snapshot["document"])}


def read_import(connection, actor, import_id):
    row = one(connection, """SELECT i.id, i.state, i.head_id, i.recipe_id, s.id AS source_id,
        s.digest, s.origin, s.method, s.encoding, s.media_type, s.captured_at, d.document
        FROM imports i JOIN import_sources s ON s.id = i.source_id
        JOIN import_drafts d ON d.id = i.head_id
        WHERE i.id = :id AND i.household_id = :household AND s.household_id = :household""",
        id=import_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Import not found")
    run = one(connection, "SELECT evidence FROM import_runs WHERE import_id = :id", id=import_id)
    initial = one(connection, """SELECT id, document FROM import_drafts
        WHERE import_id = :id AND parent_id IS NULL""", id=import_id)
    return {"id": row["id"], "state": row["state"], "draft_id": row["head_id"],
            "recipe_id": row["recipe_id"], "recipe_removed": row["state"] == "approved" and row["recipe_id"] is None,
            "document": json.loads(row["document"]),
            "original_document": json.loads(initial["document"]), "original_revision": initial["id"],
            "source": {k: row[k] for k in ("source_id", "digest", "origin", "method", "encoding", "media_type", "captured_at")},
            "evidence": json.loads(run["evidence"])}


def for_review(engine, actor, view):
    """An import as every reply gives it, with what a person should look at. Working that out can take a second for a
    long recipe, so nothing is locked."""
    drawn = {**view, "drawing": recipe_drawings.draw(view["document"], {})}
    if view["state"] != "review":
        return {**drawn, "doubts": [], "split_lines": {}, "review_reasons": [], "reason_lines": {}, "left_out_lines": []}
    checked, earlier = _looked_up(engine, actor, view)
    left_out = import_doubts.left_out_lines(view["evidence"], view["source"]["media_type"])
    found = doubts_of(view, checked)
    return {**drawn, "doubts": import_doubts.shown(found, view["original_document"], view["document"]),
            "split_lines": import_doubts.split_lines(found, view["document"]), "left_out_lines": left_out,
            **_reasons_of(view, view["document"], earlier, left_out)}


@contextmanager
def told_apart():
    """Refuses a chat's answer that is no recipe, or too long a one."""
    try:
        yield
    except chat_answer.NoRecipe as exc:
        raise refuse(422, "no_recipe", "This answer has no recipe. It needs ingredients or steps under their headings.") from exc
    except chat_answer.TooMany as exc:
        raise HTTPException(422, str(exc)) from exc


def read_by_chat(view, text):
    """What a chat's answer makes of an import. See chat_comparison.compare."""
    with told_apart():
        return chat_comparison.compare(view, text)


def as_sent(edited, document):
    """A normalized document in which the lines have the IDs that were sent."""
    return {**edited, **{field: [{**line, "id": own.id or line["id"]} for line, own in zip(edited[field], getattr(document, field))]
                         for field in import_doubts.FIELDS}}


def preview_answer(engine, actor, view, text):
    """An answer as the recipe of its import, with what a person should look at. Nothing is stored."""
    read = read_by_chat(view, text)
    _, earlier = _looked_up(engine, actor, view)
    document = read.document
    return {"document": document, "doubts": import_doubts.shown(read.doubts, document, document),
            "split_lines": import_doubts.split_lines(read.doubts, document), "left_out_lines": read.left_out,
            "not_used": read.not_used, **_reasons_with_order(view, document, earlier, read)}


def _reasons_with_order(view, document, earlier, read):
    """The reasons of a document made from an answer, with the steps that it has in another order than the original."""
    told, moved = _reasons_of(view, document, earlier, read.left_out), chat_comparison.out_of_order(read.order, document)
    # Who moves a step of a right answer knows it.
    if not moved or not chat_comparison.out_of_order(read.order, read.document):
        return told
    return {"review_reasons": [*told["review_reasons"], "steps_moved"], "reason_lines": {**told["reason_lines"], "steps_moved": moved}}


def _reasons_with_answer(engine, actor, view, document, text):
    read = read_by_chat(view, text)
    _, earlier = _looked_up(engine, actor, view)
    edited = as_sent(normalize(document, view["document"]), document)
    # A line in doubt keeps its doubt when it moves.
    held = import_doubts.held([doubt for doubt in read.doubts if doubt.rule != import_doubts.NOT_IN_ORIGINAL], read.document,
                              read.document, edited) + chat_comparison.unanswered(read.doubts, read.document, edited)
    ids = {doubt.identity for doubt in held}
    return {**_reasons_with_order(view, edited, earlier, read), "doubt_ids": [each.identity for each in read.doubts if each.identity in ids],
            "doubt_lines": import_doubts.doubt_lines(edited)}


def reasons_now(engine, actor, import_id, document, answer=None):
    """What still needs a look in a document that a person made of the draft. Nothing is stored.

    Lines are named as `document` names them.
    """
    with read_transaction(engine) as connection:
        view = read_import(connection, actor, import_id)
    if view["state"] != "review":
        return {"review_reasons": [], "reason_lines": {}, "doubt_ids": [], "doubt_lines": {}}
    if answer is not None:
        return _reasons_with_answer(engine, actor, view, document, answer)
    checked, earlier = _looked_up(engine, actor, view)
    edited = normalize(document, view["document"])
    sent = {line["id"]: own.id for field in import_doubts.FIELDS for line, own in zip(edited[field], getattr(document, field))}
    told = _reasons_of(view, edited, earlier)
    held = import_doubts.held(doubts_of(view, checked), view["original_document"], view["document"], edited)

    def named(found):
        return {code: [sent[line] for line in lines if sent[line]] for code, lines in found.items()}
    return {**told, "reason_lines": named(told["reason_lines"]), "doubt_ids": [doubt.identity for doubt in held],
            "doubt_lines": named(import_doubts.doubt_lines(edited))}


def _looked_up(engine, actor, view):
    """The answer of the latest finished local AI check, and whether this source was imported before."""
    with read_transaction(engine) as connection:
        return finished(connection, actor, view["id"]), _pasted_before(connection, actor, view["id"])


def _reasons_of(view, document, earlier, left_out=None):
    about = document, view["evidence"], view["source"]["media_type"]
    return {"review_reasons": import_doubts.reasons(*about, earlier=earlier, left_out=left_out),
            "reason_lines": import_doubts.reason_lines(*about)}


def doubts_of(view, checked):
    """`checked` is the answer of the latest finished local AI check."""
    evidence = view["evidence"]
    return import_doubts.doubts(view["original_document"], view["document"], import_decisions.chosen(evidence),
                                import_doubts.recipe_checked(checked, evidence))


def _pasted_before(connection, actor, import_id):
    """Whether this pasted or uploaded source has an earlier import that is open or whose recipe exists.

    A link asks about that before its import is made. Another recipe of the same page shares its source.
    """
    return one(connection, """SELECT 1 FROM imports i JOIN import_sources s ON s.id = i.source_id
        JOIN import_sources t ON t.household_id = s.household_id AND t.digest = s.digest AND t.id <> s.id
        JOIN imports e ON e.source_id = t.id AND e.rowid < i.rowid
        WHERE i.id = :id AND i.household_id = :household AND s.method IN ('paste', 'upload')
        AND (e.state = 'review' OR e.recipe_id IS NOT NULL) LIMIT 1""",
        id=import_id, household=actor["household_id"]) is not None


def extract_document(raw, media_type, origin, selected=None, *, check=True):
    """Deterministic extraction of one candidate, the best one by default, normalized as a reviewable draft."""
    document, evidence = extract_cards(raw, media_type, origin, check=check)
    if selected is not None:
        candidates = evidence.get("candidates", [])
        if selected >= len(candidates):
            raise ValueError("Candidate not found")
        document = candidates[selected]["document"]
        evidence["selected"] = selected
    return normalize(Document.model_validate(promote_group_labels(document)), None), evidence


def fresh_copy(document):
    """Approved recipes own fresh line and group identities. The reviewed snapshot stays immutable."""
    copied = json.loads(encode(document))
    reidentify(copied, temp_id=lambda: "temp:" + uid(), graph_id=uid)
    return copied


def normalized_candidate(candidate):
    return normalize(Document.model_validate(promote_group_labels(candidate["document"])), None)


def add_import(connection, actor, source_id, document, evidence):
    """Another review draft over retained source bytes, with its own extraction run."""
    import_id, revision, run_id, timestamp = uid(), uid(), uid(), now().isoformat()
    execute(connection, """INSERT INTO imports (id, household_id, source_id, state)
        VALUES (:id, :household, :source, 'review')""", id=import_id,
        household=actor["household_id"], source=source_id)
    execute(connection, """INSERT INTO import_drafts VALUES
        (:id, :import, NULL, :doc, :actor, :time, 'extraction')""",
        id=revision, **{"import": import_id}, doc=encode(document), actor=actor["id"], time=timestamp)
    execute(connection, "UPDATE imports SET head_id = :head WHERE id = :id", head=revision, id=import_id)
    execute(connection, "INSERT INTO import_runs VALUES (:id, :import, :version, :evidence)",
            id=run_id, **{"import": import_id}, version=evidence["version"], evidence=encode(evidence))
    return import_id, revision, run_id


def capture_identity(source, save_when_clear):
    """What makes two captures the same request. One that may not save itself is what it was before it could."""
    return [*source, "save_when_clear"] if save_when_clear else source


def capture(engine, actor, key, raw, media_type, method, origin, *, identity=None, decision=None, inference=None,
            refresh_of=None, selected=None, also=None, save_when_clear=False):
    """`also(connection, import_id)` runs in the same transaction, once the import is saved. With `save_when_clear` an
    import that needs nobody to look at it becomes a recipe there too. A second look at a page never does."""
    if not raw or len(raw) > MAX_BYTES:
        raise HTTPException(422, "Source must contain between 1 byte and 20 MB")
    if media_type not in ("text/plain", "text/html"):
        raise HTTPException(415, "Use UTF-8 plain text or HTML")
    resolved_url = origin
    origin = origin_url(origin)
    digest = hashlib.sha256(raw).hexdigest()
    try:
        document, evidence = extract_document(raw, media_type, origin, selected, check=method != "url")
        if refresh_of:
            evidence["refresh_of"] = refresh_of
        if method == "url" and not any(c["document"]["ingredients"] or c["document"]["steps"]
                                        for c in evidence.get("candidates", [])):
            raise ValueError("No recipe content was found. Paste the recipe instead.")
        if method == "url":
            evidence["url_identity"] = {
                "requested": url_hash(identity[1]),
                "resolved": url_hash(resolved_url),
            }
    except HoldsCredential as exc:
        raise refuse(422, "holds_credential", str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    compressed = zlib.compress(raw)
    identity = identity or capture_identity([digest, media_type, method, origin], save_when_clear)
    clear = (save_when_clear and decision != "recheck" and not import_doubts.reasons(document, evidence, media_type, earlier=False)
             and not import_doubts.doubts(document, document, import_decisions.chosen(evidence), None))
    read = automatic_foods.read_first(engine, actor, key, "import.capture", identity,
                                      lambda connection: (document, None)) if clear else None

    def action(connection):
        matches = []
        if method == "url":
            matches = url_matches(connection, actor, url_hash(identity[1]), digest, url_hash(resolved_url),
                                  identity[1], resolved_url)
            if matches and decision == "recheck":
                evidence["recheck_of"] = matches[0]["id"]
            if matches and decision is None:
                raise imported_before(matches)
        source_id, import_id, revision = uid(), uid(), uid()
        timestamp = now().isoformat()
        keep_bytes(connection, actor["household_id"], digest, compressed, len(raw))
        execute(connection, """INSERT INTO import_sources VALUES
            (:id, :household, :digest, :origin, :method, 'utf-8', :media, :time, 'recipe-source')""",
                id=source_id, household=actor["household_id"], digest=digest, origin=origin,
                method=method, media=media_type, time=timestamp)
        execute(connection, """INSERT INTO imports (id, household_id, source_id, state)
            VALUES (:id, :household, :source, 'review')""",
                id=import_id, household=actor["household_id"], source=source_id)
        execute(connection, """INSERT INTO import_drafts VALUES
            (:id, :import, NULL, :document, :actor, :time, 'extraction')""",
                id=revision, **{"import": import_id}, document=encode(document), actor=actor["id"], time=timestamp)
        execute(connection, "UPDATE imports SET head_id = :head WHERE id = :id", head=revision, id=import_id)
        execute(connection, "INSERT INTO import_runs VALUES (:id, :import, :version, :evidence)",
                id=uid(), **{"import": import_id}, version=evidence["version"], evidence=encode(evidence))
        if method == "url" and decision and matches:
            record(connection, key, "import.source_decision", Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=now(),
                action="import.source_decision", source=matches[0]["id"], revision=revision,
                alternatives=["existing", "recheck", "copy"], result=decision, choice="deliberate"))
        queue_new_import(connection, actor, import_id, inference)
        if also:
            also(connection, import_id)
        current = read_import(connection, actor, import_id)
        if clear and not _pasted_before(connection, actor, import_id):
            return save_as_recipe(connection, actor, key, current, document, read, inference, decided="automatic")
        return current
    return operation(engine, actor, key, "import.capture", identity, action)


def save_as_recipe(connection, actor, key, current, document, read, inference, *, decided: Choice = "deliberate"):
    """Make a recipe of an open import. The recipe, the decision, the observations and the request for a diagram commit together.

    Saved recipes own fresh line identities. The reviewed draft stays as it was.
    """
    saved = write_recipe(connection, actor, Save(operation_id=key, document=Document.model_validate(fresh_copy(document))),
                         read=read, decided=decided)
    execute(connection, "UPDATE imports SET state = 'approved', recipe_id = :recipe WHERE id = :id",
            recipe=saved["id"], id=current["id"])
    record(connection, key, "import.approved", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=now(), action="import.approved",
        source=current["id"], revision=current["draft_id"], result=saved["id"], choice=decided))
    conversion_suggestions.start(connection, actor, key, saved["id"], inference)
    return {**read_import(connection, actor, current["id"]), "unmatched_food_count": saved["unmatched_food_count"]}


def correct(connection, actor, key, current, document):
    """Make a changed document the import's new draft. Returns whether it changed."""
    if document == with_empty_fields(current["document"]):
        return False
    revision, timestamp = uid(), now()
    execute(connection, "INSERT INTO import_drafts VALUES (:id, :import, :parent, :doc, :actor, :time, 'correction')",
            id=revision, **{"import": current["id"]}, parent=current["draft_id"], doc=encode(document),
            actor=actor["id"], time=timestamp.isoformat())
    execute(connection, "UPDATE imports SET head_id = :head WHERE id = :id", head=revision, id=current["id"])
    record(connection, key, "import.corrected", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=timestamp, action="import.corrected",
        source=current["id"], revision=revision, result="correction", choice="deliberate",
        context=review_records.corrected_import(current["document"], document)))
    return True


def review(engine, actor, import_id, payload, kind, inference=None):
    data = operations.sent(payload, import_id=import_id)
    read = automatic_foods.read_first(engine, actor, payload.operation_id, "import.approve", data, lambda connection: (
        read_import(connection, actor, import_id)["document"], None)) if kind == "approve" else None

    def action(connection):
        current = read_import(connection, actor, import_id)
        if current["state"] == "approved" and kind == "approve" and current["draft_id"] == payload.draft_id:
            return {**current, "unmatched_food_count": 0}
        if current["draft_id"] != payload.draft_id or current["state"] != "review":
            raise stale_edit("import_changed", "Import changed", current_draft_id=current["draft_id"])
        if kind == "edit":
            correct(connection, actor, payload.operation_id, current, normalize(payload.document, current["document"]))
        elif kind == "approve":
            conflicts = current["evidence"].get("candidates", [])
            selected = current["evidence"].get("selected", 0)
            if conflicts and conflicts[selected].get("conflicts") and not getattr(payload, "reviewed_conflicts", False):
                raise HTTPException(422, "Review the conflicting source evidence before approval")
            return save_as_recipe(connection, actor, payload.operation_id, current, current["document"], read, inference)
        else:
            execute(connection, "UPDATE imports SET state = 'rejected' WHERE id = :id", id=import_id)
            stop_import(connection, actor, import_id)
            record(connection, payload.operation_id, "import.rejected", Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=now(),
                action="import.rejected", source=import_id, revision=payload.draft_id,
                result="rejected", choice="deliberate", context=review_records.rejected(payload)))
        return read_import(connection, actor, import_id)
    return operation(engine, actor, payload.operation_id, "import." + kind, data, action)


# What the routes reply. These only document, as in measurement_evidence.py.
class ListedImport(TypedDict):
    id: str
    state: Literal["review", "approved", "rejected"]
    source_id: str
    title: str
    refresh_of: Annotated[str | None, Field(description="The recipe that a refresh or a regeneration is about.")]


class ImportList(TypedDict):
    imports: list[ListedImport]


class ImportSource(TypedDict):
    source_id: str
    digest: str
    origin: str | None
    method: str
    encoding: str
    media_type: str
    captured_at: str


class ShownDoubt(TypedDict):
    id: str
    rule: Literal["no_step_uses", "two_foods", "texts_differ", "local_check", "not_in_original", "answer_lacks"]
    field: Literal["ingredients", "steps"]
    line_id: str | None
    more_line_ids: list[str]
    after_line_id: str | None
    page_text: str | None
    data_text: str | None
    answers: list[import_doubts.Answer]


class DrawingWords(TypedDict):
    dish_type: str
    color: str
    ingredients: list[str]


class SourceText(TypedDict):
    locator: int
    kind: str
    text: str
    level: NotRequired[int | None]
    list: NotRequired[int | None]
    item: NotRequired[int | None]


class SourceRecipe(TypedDict):
    title: str
    document: dict[str, Any]
    locators: NotRequired[list[Any]]
    conflicts: NotRequired[list[dict[str, Any]]]
    structured_source: NotRequired[dict[str, Any] | None]
    two_recipes: NotRequired[bool]
    lines_missing: NotRequired[bool]
    perhaps_tools: NotRequired[list[str]]
    steps_run_together: NotRequired[bool]


class ImportEvidence(TypedDict):
    version: str
    spans: list[SourceText]
    ingredients: list[Any]
    steps: list[Any]
    unassigned: list[int]
    warnings: list[str]
    candidates: NotRequired[list[SourceRecipe]]
    selected: NotRequired[int]
    structured_sources: NotRequired[list[Any]]
    snapshot: NotRequired[str]
    url_identity: NotRequired[dict[str, Any]]
    recheck_of: NotRequired[str]
    refresh_of: NotRequired[str]
    regeneration: NotRequired[dict[str, Any]]
    written_by_chat: NotRequired[bool]


class CapturedImport(TypedDict):
    id: str
    state: Literal["review", "approved", "rejected"]
    draft_id: str
    recipe_id: str | None
    recipe_removed: bool
    document: dict[str, Any]
    original_document: dict[str, Any]
    original_revision: str
    source: ImportSource
    evidence: ImportEvidence
    drawing: DrawingWords | None
    doubts: list[ShownDoubt]
    split_lines: Annotated[dict[str, list[str] | None], Field(description="By the ID of a doubt about several foods.")]
    review_reasons: list[str]
    reason_lines: Annotated[dict[str, list[str]], Field(description="The IDs of the lines that a reason is about.")]
    left_out_lines: Annotated[list[str], Field(description="The lines of the source behind `lines_left_out`. Empty when nobody knows which.")]
    unmatched_food_count: NotRequired[int]


class ReasonsNow(TypedDict):
    review_reasons: list[str]
    reason_lines: dict[str, list[str]]
    doubt_ids: Annotated[list[str], Field(description="The doubts of the saved draft that still hold.")]
    doubt_lines: Annotated[dict[str, list[str]], Field(description="The lines of this document that no step uses or that name two foods, by the rule of the doubt. It says so of every line, also of those that the saved draft lacks.")]


def list_imports(connection, actor):
    rows = execute(connection, """SELECT i.id, i.state, i.source_id, json_extract(d.document, '$.title') AS title,
        json_extract(r.evidence, '$.refresh_of') AS refresh_of
        FROM imports i JOIN import_drafts d ON d.id = i.head_id JOIN import_runs r ON r.import_id = i.id
        WHERE i.household_id = :household ORDER BY i.rowid DESC""", household=actor["household_id"]).mappings()
    return [dict(row) for row in rows]


def source_bytes(connection, actor, import_id):
    row = one(connection, """SELECT s.digest FROM imports i JOIN import_sources s ON s.id = i.source_id
        WHERE i.id = :id AND i.household_id = :household AND s.household_id = :household""",
        id=import_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Import not found")
    return stored_bytes(connection, actor["household_id"], row["digest"])


def delete_import(engine, actor, import_id, key):
    """Explicitly delete one import and prune source/blob rows only when unreferenced.

    Never deletes approved recipes, immutable recipe revisions, or prior observations.
    """
    def change(connection):
        removed = remove_import(connection, actor, import_id)
        record(connection, key, "import.deleted", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=now(),
            action="import.deleted", source=import_id, revision=None,
            result="deleted_blob" if removed["blob_deleted"] else "retained_shared_blob", choice="deliberate",
        ))
        return removed

    return operations.run(engine, actor, key, "import.delete", {"import_id": import_id}, change, about=[])


def remove_import(connection, actor, import_id):
    """Delete an import with its drafts and evidence, and its source once nothing else names it."""
    row = one(connection, """SELECT i.id, i.source_id, s.digest
        FROM imports i JOIN import_sources s ON s.id = i.source_id
        WHERE i.id = :id AND i.household_id = :household AND s.household_id = :household""",
        id=import_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Import not found")

    source_id = row["source_id"]
    stop_import(connection, actor, import_id, erase=True)
    challenge_decisions.forget(connection, actor["household_id"], "import", [import_id])
    execute(connection, "UPDATE imports SET head_id = NULL WHERE id = :id", id=import_id)
    execute(connection, "DELETE FROM import_runs WHERE import_id = :id", id=import_id)
    execute(connection, "DELETE FROM import_drafts WHERE import_id = :id", id=import_id)
    execute(connection, "DELETE FROM imports WHERE id = :id", id=import_id)

    shared = one(connection, "SELECT 1 FROM imports WHERE source_id = :source_id", source_id=source_id) is not None
    if not shared:
        execute(connection, "DELETE FROM import_sources WHERE id = :source_id AND household_id = :household",
                source_id=source_id, household=actor["household_id"])
    remaining = release_bytes(connection, actor["household_id"], row["digest"])
    return {"deleted_import_id": import_id, "source_deleted": not shared,
            "blob_deleted": remaining == 0, "remaining_blob_references": remaining}


def select_candidate(engine, actor, import_id, payload, *, inference=None):
    def action(connection):
        current = read_import(connection, actor, import_id)
        if current["draft_id"] != payload.draft_id:
            raise stale_edit("import_changed", "Import changed", current_draft_id=current["draft_id"])
        evidence = current["evidence"]
        candidates = evidence.get("candidates", [])
        if payload.index >= len(candidates):
            raise HTTPException(404, "Candidate not found")
        if payload.index == evidence.get("selected"):
            return current
        source = one(connection, "SELECT source_id FROM imports WHERE id = :id", id=import_id)
        existing = one(connection, """SELECT i.id FROM imports i JOIN import_runs r ON r.import_id = i.id
            WHERE i.source_id = :source AND i.household_id = :household AND i.state <> 'rejected'
            AND json_extract(r.evidence, '$.selected') = :selected
            AND json_extract(r.evidence, '$.regeneration') IS NULL ORDER BY i.rowid LIMIT 1""",
            source=source["source_id"], household=actor["household_id"], selected=payload.index)
        if existing:
            return read_import(connection, actor, existing["id"])
        # Another card is an ordinary import and no version of the recipe that this one is about.
        dropped = ("regeneration", "refresh_of")
        selected = {**{k: v for k, v in evidence.items() if k not in dropped}, "selected": payload.index}
        document = normalized_candidate(candidates[payload.index])
        new_id, _, _ = add_import(connection, actor, source["source_id"], document, selected)
        queue_new_import(connection, actor, new_id, inference)
        return read_import(connection, actor, new_id)
    reply = operation(engine, actor, payload.operation_id, "import.candidate",
                      operations.sent(payload, import_id=import_id), action, doubts=False)
    with engine.connect() as connection:
        current = read_import(connection, actor, reply["id"])
    return for_review(engine, actor, current)


def url_hash(url):
    return hashlib.sha256(url.encode()).hexdigest()


def url_matches(connection, actor, requested, digest=None, resolved=None, requested_url=None, resolved_url=None):
    rows = execute(connection, """SELECT i.id, i.state, i.recipe_id,
        json_extract(d.document, '$.title') AS title
        FROM imports i JOIN import_sources s ON s.id = i.source_id
        JOIN import_drafts d ON d.id = i.head_id
        JOIN import_runs r ON r.import_id = i.id
        WHERE i.household_id = :household AND s.household_id = :household
        AND (s.digest = :digest OR (s.method IN ('paste', 'upload') AND s.origin IN (:origin1, :origin2))
            OR json_extract(r.evidence, '$.url_identity.requested') IN (:requested, :resolved)
            OR json_extract(r.evidence, '$.url_identity.resolved') IN (:requested, :resolved))
        ORDER BY CASE i.state WHEN 'approved' THEN 0 WHEN 'review' THEN 1 ELSE 2 END,
        i.rowid DESC LIMIT :limit""", household=actor["household_id"], limit=MATCH_LIMIT + 1,
        requested=requested, resolved=resolved or requested, digest=digest,
        origin1=query_free(requested_url), origin2=query_free(resolved_url)).mappings()
    return [dict(row) for row in rows]


def query_free(url):
    # Older paste and upload origins omit queries. Match only unambiguous URLs.
    return url if url and "?" not in url and "#" not in url else None


def imported_before(matches):
    return refuse(409, "imported_before", "This source was imported before.", **capped("matches", matches, MATCH_LIMIT))


def existing_url_matches(engine, actor, url):
    with engine.connect() as connection:
        return url_matches(connection, actor, url_hash(url), requested_url=url)


def saved_url_reply(engine, actor, key, identity):
    with engine.connect() as connection:
        saved = operations.prior(connection, actor, key, "import.capture", identity)
        reply = None if saved is None else _reply(connection, actor, saved)
    return reply and for_review(engine, actor, reply)


def record_url_failure(engine, actor, key, url, reason):
    with write_transaction(engine) as connection:
        if operations.used(connection, actor, key):
            return
        prior = one(connection, """SELECT id FROM observations WHERE actor_id = :actor
            AND operation_id = :key AND event_key = 'import.url_failed'""", actor=actor["id"], key=key)
        if not prior:
            observe_url_failure(connection, actor, key, url, reason)


def observe_url_failure(connection, actor, key, url, reason):
    record(connection, key, "import.url_failed", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=now(),
        action="import.url_failed", source=url_hash(url) if url else None,
        revision=None, result=reason, choice="automatic"))


def naming(connection, household, wanted):
    """Every import draft that names a wanted food or relationship. Only the latest of an open import can change.

    A draft outlives its recipe. Once that was permanently removed, only the ID is given.
    """
    rows = execute(connection, """SELECT d.id, d.document, i.state, i.state = 'review' AND i.head_id = d.id AS open,
            json_extract(d.document, '$.title') AS title, (i.state = 'approved' AND i.recipe_id IS NULL) OR EXISTS (
                SELECT 1 FROM import_runs n WHERE n.import_id = i.id AND json_extract(n.evidence, '$.refresh_of') IS NOT NULL
                AND json_extract(n.evidence, '$.refresh_of') NOT IN (SELECT id FROM recipes)) AS removed
        FROM import_drafts d JOIN imports i ON i.id = d.import_id
        WHERE i.household_id = :household ORDER BY open DESC, d.rowid DESC""", household=household).mappings()
    for row, uses in reading(rows, wanted, "document"):
        if row["removed"]:
            row, uses = {**row, "title": None}, [{**use, "wording": None} for use in uses]
        yield Use("import_draft", EDITABLE if row["open"] else IMMUTABLE, row["id"], row["title"],
                  content=[row["state"], row["document"]], uses=uses)
