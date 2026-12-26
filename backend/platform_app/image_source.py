"""Image sources: one upload, its sanitized bytes and the transcript a person types from it.

Identical bytes are stored once per household. Every upload owns its own transcript.
Nothing here reads the picture. `recognition` does, on request. Only saved text becomes a recipe.
"""
from collections import Counter
from datetime import datetime, timezone
import hashlib
import unicodedata
from urllib.parse import unquote
import zlib

from fastapi import Depends, Header, HTTPException, Request
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from platform_app import (automatic_foods, conversion_suggestions, image_replies as replies, import_doubts, operations,
    recipe_drawings, recognition_jobs)
from platform_app.capture import check_secrets, extract
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.image_copy import ImageRefused, sanitize
from platform_app.image_http import image_response, image_type, receive_image
from platform_app.import_saving import already_saved, recipe_to_save, same_recipe
from platform_app.imports import Answered, Edited, ReasonsNow, origin_url
from platform_app.observations import Observation, record
from platform_app.recipes import Document, Save, execute, normalize, uid, with_empty_fields, write_recipe
from platform_app.source_blobs import keep_bytes, release_bytes, stored_bytes
from platform_app.stale import stale_edit


MAX_TEXT = 100_000


class Edit(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)
    text: str = Field(max_length=MAX_TEXT)


class Versioned(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)


class Approval(Answered, Versioned):
    """Without `doubts` the text is saved as it reads."""


def refused(status, message):
    return HTTPException(status, {"message": message, "fallback": "manual"})


def _attribution(header):
    """Percent-encoded because plain headers cannot hold “½” or “é”."""
    if not header:
        return None
    try:
        value = unquote(header, errors="strict").strip()
        check_secrets(value, "text/plain")
    except UnicodeDecodeError as exc:
        raise refused(422, "Attribution must be percent-encoded UTF-8.") from exc
    except ValueError as exc:
        raise refused(422, str(exc)) from exc
    # Only control characters and line breaks. Other scripts and emoji need their own spaces and joiners.
    if len(value) > 500 or any(unicodedata.category(char) in ("Cc", "Zl", "Zp") for char in value):
        raise refused(422, "Attribution must be one line of up to 500 characters.")
    return value or None


def _origin(header):
    try:
        return origin_url(header)
    except HTTPException as exc:
        raise refused(exc.status_code, exc.detail) from exc


def _now():
    return datetime.now(timezone.utc)


def observe(connection, actor, operation_id, name, source_id, result, revision=None):
    record(connection, operation_id, "image." + name, Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=_now(), action="image." + name,
        source=source_id, revision=revision, result=result, choice="deliberate"))


def capture(engine, actor, key, raw, media_type, attribution, origin):
    """Store a sanitized upload with an empty transcript. Decoding stays outside the transaction."""
    try:
        copy = sanitize(raw, media_type)
    except ImageRefused as exc:
        raise refused(exc.status, str(exc)) from exc
    compressed = zlib.compress(copy.data)

    def action(connection):
        source_id, transcript_id, now = uid(), uid(), _now().isoformat()
        keep_bytes(connection, actor["household_id"], copy.digest, compressed, len(copy.data))
        execute(connection, """INSERT INTO image_sources
            (id, household_id, digest, media_type, width, height, origin, attribution, category, actor_id,
             captured_at, state)
            VALUES (:id, :household, :digest, :media, :width, :height, :origin, :attribution, 'image-source', :actor,
                    :now, 'review')""",
            id=source_id, household=actor["household_id"], digest=copy.digest, media=copy.media_type,
            width=copy.width, height=copy.height, origin=origin, attribution=attribution, actor=actor["id"], now=now)
        execute(connection, "INSERT INTO image_transcripts VALUES (:id, :source, 1, '', :actor, :now, :now)",
                id=transcript_id, source=source_id, actor=actor["id"], now=now)
        observe(connection, actor, key, "captured", source_id, "review")
        return {"id": source_id, "transcript_id": transcript_id, "version": 1, "state": "review"}
    # The upload itself is the input. A decoder update may change the copy.
    return operations.run(engine, actor, key, "image.capture", {
        "digest": hashlib.sha256(raw).hexdigest(), "media_type": media_type,
        "attribution": attribution, "origin": origin}, action, about=[])


def owned(connection, actor, source_id):
    row = one(connection, """SELECT s.*, t.id AS transcript_id, t.version, t.text, b.byte_size
        FROM image_sources s JOIN image_transcripts t ON t.source_id = s.id
        JOIN source_blobs b ON b.household_id = s.household_id AND b.digest = s.digest
        WHERE s.id = :id AND s.household_id = :household""", id=source_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Image source not found")
    return row


SUMMARY = ("id", "state", "version", "attribution", "captured_at", "recipe_id")
DETAIL = (*SUMMARY, "transcript_id", "digest", "media_type", "width", "height", "byte_size", "origin",
          "approved_revision", "approved_version", "reading_rules")


def _view(row, fields):
    return {**{field: row[field] for field in fields},
            "recipe_removed": row["state"] == "approved" and row["recipe_id"] is None}


def listing(connection, actor):
    rows = execute(connection, """SELECT s.*, t.version FROM image_sources s
        JOIN image_transcripts t ON t.source_id = s.id
        WHERE s.household_id = :household ORDER BY s.rowid DESC""", household=actor["household_id"]).mappings()
    return [_view(row, SUMMARY) for row in rows]


def detail(connection, actor, source_id, provider):
    row = owned(connection, actor, source_id)
    return {**_view(row, DETAIL), "recognition": recognition_jobs.view(connection, row),
            "local": recognition_jobs.local(connection, row, provider)}


def picture(connection, actor, source_id):
    row = owned(connection, actor, source_id)
    return stored_bytes(connection, actor["household_id"], row["digest"]), row["media_type"]


def _read(text):
    """The recipe that approving this text would save, and the evidence it was read from."""
    return extract(text.encode(), "text/plain")


def reading(text):
    """The recipe that approving this text would save, and the lines it would leave out."""
    return _reading(*_read(text))


def _reading(document, evidence):
    unused = set(evidence["unassigned"])
    lines = [{"locator": span["locator"], "text": span["text"], "unused": span["locator"] in unused} for span in evidence["spans"]]
    return {"rules": evidence["version"], "document": document, "lines": lines,
            "unassigned": [line["text"] for line in lines if line["unused"]], "warnings": evidence["warnings"]}


def _named(document):
    """The document with an ID for each line, so that a doubt can name it.

    A line gets it from its own words, because the text can change while a person edits the recipe of an older one.
    """
    named, seen = dict(document), Counter()
    for field in import_doubts.FIELDS:
        named[field] = []
        for line in document[field]:
            identity = "temp:" + hashlib.sha256(f"{field}\n{line['text']}".encode()).hexdigest()[:32]
            seen[identity] += 1
            named[field].append({"id": identity if seen[identity] == 1 else f"{identity}-{seen[identity]}", **line})
    return with_empty_fields(named)


def _doubts(draft):
    """Only the doubts about single lines. A transcript has no page data to compare with."""
    return import_doubts.doubts(draft, draft, None, None)


def _reasons_of(draft, evidence):
    about = draft, evidence, "text/plain"
    return {"review_reasons": import_doubts.reasons(*about, earlier=False), "reason_lines": import_doubts.reason_lines(*about)}


def transcript(row):
    """The saved text with its recipe and, while that is not saved, what a person should look at."""
    document, evidence = _read(row["text"])
    draft = _named(document)
    view = {"id": row["transcript_id"], "source_id": row["id"], "version": row["version"], "text": row["text"],
            "reading": {**_reading(document, evidence), "document": draft}, "drawing": recipe_drawings.draw(draft, {})}
    if row["state"] != "review":
        return {**view, "doubts": [], "split_lines": {}, "review_reasons": [], "reason_lines": {}}
    found = _doubts(draft)
    return {**view, "doubts": import_doubts.shown(found, draft, draft), "split_lines": import_doubts.split_lines(found, draft),
            **_reasons_of(draft, evidence)}


def reasons_now(row, document):
    """What still needs a look in a document that a person made of the text, with its lines as `document` names them."""
    if row["state"] != "review":
        return {"review_reasons": [], "reason_lines": {}, "doubt_ids": [], "doubt_lines": {}}
    read, evidence = _read(row["text"])
    draft, edited = _named(read), document.model_dump()
    held = import_doubts.held(_doubts(draft), draft, draft, edited)
    told = _reasons_of(edited, evidence)

    def named(found):
        return {code: [line for line in lines if line] for code, lines in found.items()}
    return {**told, "reason_lines": named(told["reason_lines"]), "doubt_ids": [doubt.identity for doubt in held],
            "doubt_lines": named(import_doubts.doubt_lines(edited))}


def _changed(row, message):
    return HTTPException(409, {"message": message, "version": row["version"]})


def current(connection, actor, source_id, version):
    row = owned(connection, actor, source_id)
    if row["version"] != version:
        raise stale_edit("transcript_changed", "This transcript changed elsewhere.", version=row["version"])
    return row


def replace_text(connection, actor, row, text):
    """Save the text of an open image and return its version, which rises only when the text changes."""
    if text == row["text"]:
        return row["version"]
    if len(text) > MAX_TEXT:
        raise HTTPException(422, f"Shorten this text to {MAX_TEXT:,} characters.")
    try:
        reading(text)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    execute(connection, """UPDATE image_transcripts SET text = :text, version = :version, actor_id = :actor,
        updated_at = :now WHERE source_id = :source""", text=text, version=row["version"] + 1,
        actor=actor["id"], now=_now().isoformat(), source=row["id"])
    return row["version"] + 1


def edit(engine, actor, source_id, payload):
    def action(connection):
        row = current(connection, actor, source_id, payload.version)
        if row["state"] != "review":
            raise _changed(row, "This transcript was approved. Edit the recipe instead.")
        version = replace_text(connection, actor, row, payload.text)
        if version != row["version"]:
            observe(connection, actor, payload.operation_id, "corrected", source_id, "correction")
        return {"id": row["transcript_id"], "source_id": source_id, "version": version}
    return operations.run(engine, actor, payload.operation_id, "image.edit",
                          operations.sent(payload, source_id=source_id), action, about=[])


def _with_answers(row, payload):
    """The recipe that a person made of the transcript. It is only compared once the transcript was saved."""
    draft = _named(reading(row["text"])["document"])
    document = payload.document.model_dump() if payload.document else draft
    return recipe_to_save(document, draft, draft, _doubts(draft), payload.doubts,
                          lambda found: import_doubts.shown(found, draft, draft), known=row["state"] == "review")


def approve(engine, actor, source_id, payload, provider):
    """Save the transcript as one recipe and pin image, text version and revision to each other.

    With `doubts` it saves what the person made of the text. The transcript stays as it was.
    """
    data = operations.sent(payload, source_id=source_id)
    recipe = None
    if payload.doubts is not None:
        with read_transaction(engine) as connection:
            if operations.prior(connection, actor, payload.operation_id, "image.approve", data) is None:
                row = current(connection, actor, source_id, payload.version)
                recipe = row if row["text"].strip() else None
        # A version keeps its text, so this holds until the write looks at the version again.
        recipe = recipe and _with_answers(recipe, payload)

    def documents(connection):
        row = current(connection, actor, source_id, payload.version)
        text = row["text"] if row["state"] == "review" else ""
        return recipe or (reading(text)["document"] if text.strip() else {"ingredients": []}), None

    read = automatic_foods.read_first(engine, actor, payload.operation_id, "image.approve", data, documents)

    def action(connection):
        row, unmatched = current(connection, actor, source_id, payload.version), 0
        recipe_id, revision_id = row["recipe_id"], row["approved_revision"]
        if row["state"] == "review":
            if not row["text"].strip():
                raise HTTPException(422, "Type the recipe before approving it.")
            parsed = reading(row["text"])
            saved = write_recipe(connection, actor, Save(operation_id=payload.operation_id,
                document=Document.model_validate(recipe or parsed["document"])), read=read)
            recipe_id, revision_id, unmatched = saved["id"], saved["revision_id"], saved["unmatched_food_count"]
            execute(connection, """UPDATE image_sources SET state = 'approved', recipe_id = :recipe,
                approved_revision = :revision, approved_version = :version, reading_rules = :rules WHERE id = :id""",
                recipe=recipe_id, revision=revision_id, version=row["version"], rules=parsed["rules"], id=source_id)
            recognition_jobs.stop(connection, row)
            observe(connection, actor, payload.operation_id, "approved", source_id, recipe_id, revision_id)
            conversion_suggestions.start(connection, actor, payload.operation_id, recipe_id, provider)
        elif recipe_id is None:
            raise _changed(row, "The recipe from this image was permanently removed.")
        elif recipe and not same_recipe(connection, recipe_id, normalize(Document.model_validate(recipe), None)):
            raise already_saved(recipe_id)
        return {"id": source_id, "state": "approved", "version": row["version"], "recipe_id": recipe_id,
                "revision_id": revision_id, "unmatched_food_count": unmatched}
    return operations.run(engine, actor, payload.operation_id, "image.approve", data, action,
                          about=lambda reply: [reply["recipe_id"]])


def remove(engine, actor, source_id, payload):
    """Reject a draft, or remove an image whose recipe is gone. Shared bytes stay while anything names them."""
    def action(connection):
        row = current(connection, actor, source_id, payload.version)
        if row["recipe_id"] is not None:
            raise _changed(row, "The recipe still uses this image. Permanently remove the recipe first.")
        recognition_jobs.forget(connection, row)
        execute(connection, "DELETE FROM image_transcripts WHERE source_id = :id", id=source_id)
        execute(connection, "DELETE FROM image_sources WHERE id = :id", id=source_id)
        deleted = release_bytes(connection, actor["household_id"], row["digest"]) == 0
        observe(connection, actor, payload.operation_id, "rejected" if row["state"] == "review" else "removed",
                source_id, "deleted_bytes" if deleted else "retained_shared_bytes")
        return {"id": source_id, "removed": True, "bytes_deleted": deleted}
    return operations.run(engine, actor, payload.operation_id, "image.remove",
                          operations.sent(payload, source_id=source_id), action, about=[])


def install(app, authenticate, engine, provider, worker_status):
    """`worker_status()` is passed in because the worker imports the recognition handler."""
    @app.post("/api/image-sources", status_code=201, responses={201: {"model": replies.UploadedImage}})
    async def upload_image(request: Request, x_operation_key: str = Header(default=""),
                           x_source_attribution: str | None = Header(default=None),
                           x_source_origin: str | None = Header(default=None), actor=Depends(authenticate)):
        try:
            media_type = image_type(request)
        except ImageRefused as exc:
            raise refused(exc.status, str(exc)) from exc
        if not 1 <= len(x_operation_key) <= 128 or x_operation_key.startswith("internal:"):
            raise refused(422, "A valid idempotency key is required.")
        attribution, origin = _attribution(x_source_attribution), _origin(x_source_origin)
        try:
            data = await receive_image(request)
        except ImageRefused as exc:
            raise refused(exc.status, str(exc)) from exc
        return await run_in_threadpool(capture, engine, actor, x_operation_key, data, media_type,
                                       attribution, origin)

    @app.get("/api/image-sources", responses={200: {"model": replies.ImageList}})
    def list_images(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"image_sources": listing(connection, actor)}

    @app.get("/api/image-sources/{source_id}", responses={200: {"model": replies.StoredImage}})
    def read_image_source(source_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            view = detail(connection, actor, source_id, provider)
        return {**view, "local": {**view["local"], "worker": worker_status()}}

    @app.get("/api/image-sources/{source_id}/image")
    def read_image(source_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            data, media_type = picture(connection, actor, source_id)
        return image_response(data, media_type, "source")

    @app.get("/api/image-sources/{source_id}/transcript", responses={200: {"model": replies.ImageTranscript}})
    def read_transcript(source_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            row = owned(connection, actor, source_id)
        return transcript(row)

    @app.post("/api/image-sources/{source_id}/reasons", responses={200: {"model": ReasonsNow}})
    def read_reasons(source_id: str, payload: Edited, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            row = owned(connection, actor, source_id)
        return reasons_now(row, payload.document)

    @app.patch("/api/image-sources/{source_id}/transcript", responses={200: {"model": replies.SavedText}})
    def edit_transcript(source_id: str, payload: Edit, actor=Depends(authenticate)):
        return edit(engine, actor, source_id, payload)

    @app.post("/api/image-sources/{source_id}/approve", responses={200: {"model": replies.ApprovedImage}})
    def approve_image(source_id: str, payload: Approval, actor=Depends(authenticate)):
        return approve(engine, actor, source_id, payload, provider)

    @app.delete("/api/image-sources/{source_id}", responses={200: {"model": replies.RemovedImage}})
    def remove_image(source_id: str, payload: Versioned, actor=Depends(authenticate)):
        return remove(engine, actor, source_id, payload)
