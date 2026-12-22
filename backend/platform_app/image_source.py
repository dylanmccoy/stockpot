"""Image sources: one upload, its sanitized bytes and the transcript a person types from it.

Identical bytes are stored once per household. Every upload owns its own transcript.
Nothing here reads the picture. Only saved text becomes a recipe.
"""
from datetime import datetime, timezone
import hashlib
import unicodedata
from urllib.parse import unquote
import zlib

from fastapi import Depends, Header, HTTPException, Request, Response
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from platform_app.capture import check_secrets, extract
from platform_app.database import one, read_transaction
from platform_app.image_copy import MAX_UPLOAD_BYTES, ImageRefused, check_type, sanitize
from platform_app.imports import keep_bytes, origin_url, release_bytes, stored_bytes
from platform_app.observations import Observation, record
from platform_app.recipes import Document, Save, StrictModel, execute, run_operation, save_recipe, uid


class Edit(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)
    text: str = Field(max_length=100_000)


class Versioned(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)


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


def _own_key(operation_id):
    if operation_id.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")


def _observe(connection, actor, operation_id, name, source_id, result, revision=None):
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
        _observe(connection, actor, key, "captured", source_id, "review")
        return {"id": source_id, "transcript_id": transcript_id, "version": 1, "state": "review"}
    # The upload itself is the input. A decoder update may change the copy.
    return run_operation(engine, actor, key, "image.capture", {
        "digest": hashlib.sha256(raw).hexdigest(), "media_type": media_type,
        "attribution": attribution, "origin": origin}, action)


def _row(connection, actor, source_id):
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


def detail(connection, actor, source_id):
    return _view(_row(connection, actor, source_id), DETAIL)


def picture(connection, actor, source_id):
    row = _row(connection, actor, source_id)
    return stored_bytes(connection, actor["household_id"], row["digest"]), row["media_type"]


def reading(text):
    """The recipe that approving this text would save, and the lines it would leave out."""
    document, evidence = extract(text.encode(), "text/plain")
    lines = {span["locator"]: span["text"] for span in evidence["spans"]}
    return {"rules": evidence["version"], "document": document,
            "unassigned": [lines[locator] for locator in evidence["unassigned"]], "warnings": evidence["warnings"]}


def transcript(connection, actor, source_id):
    row = _row(connection, actor, source_id)
    return {"id": row["transcript_id"], "source_id": source_id, "version": row["version"], "text": row["text"],
            "reading": reading(row["text"])}


def _changed(row, message):
    return HTTPException(409, {"message": message, "version": row["version"]})


def _current(connection, actor, source_id, version):
    row = _row(connection, actor, source_id)
    if row["version"] != version:
        raise _changed(row, "This transcript changed elsewhere.")
    return row


def edit(engine, actor, source_id, payload):
    _own_key(payload.operation_id)

    def action(connection):
        row = _current(connection, actor, source_id, payload.version)
        if row["state"] != "review":
            raise _changed(row, "This transcript was approved. Edit the recipe instead.")
        version = row["version"]
        if payload.text != row["text"]:
            try:
                reading(payload.text)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            version += 1
            execute(connection, """UPDATE image_transcripts SET text = :text, version = :version, actor_id = :actor,
                updated_at = :now WHERE source_id = :source""", text=payload.text, version=version,
                actor=actor["id"], now=_now().isoformat(), source=source_id)
            _observe(connection, actor, payload.operation_id, "corrected", source_id, "correction")
        return {"id": row["transcript_id"], "source_id": source_id, "version": version}
    return run_operation(engine, actor, payload.operation_id, "image.edit",
                         {"source_id": source_id, "version": payload.version, "text": payload.text}, action)


def approve(engine, actor, source_id, payload):
    """Save the transcript as one recipe and pin image, text version and revision to each other."""
    _own_key(payload.operation_id)

    def action(connection):
        row = _current(connection, actor, source_id, payload.version)
        recipe_id, revision_id = row["recipe_id"], row["approved_revision"]
        if row["state"] == "review":
            if not row["text"].strip():
                raise HTTPException(422, "Type the recipe before approving it.")
            read = reading(row["text"])
            saved = save_recipe(engine, actor, Save(operation_id="internal:" + uid(),
                document=Document.model_validate(read["document"])), connection=connection)
            recipe_id, revision_id = saved["id"], saved["revision_id"]
            execute(connection, """UPDATE image_sources SET state = 'approved', recipe_id = :recipe,
                approved_revision = :revision, approved_version = :version, reading_rules = :rules WHERE id = :id""",
                recipe=recipe_id, revision=revision_id, version=row["version"], rules=read["rules"], id=source_id)
            _observe(connection, actor, payload.operation_id, "approved", source_id, recipe_id, revision_id)
        elif recipe_id is None:
            raise _changed(row, "The recipe from this image was permanently removed.")
        return {"id": source_id, "state": "approved", "version": row["version"], "recipe_id": recipe_id,
                "revision_id": revision_id}
    return run_operation(engine, actor, payload.operation_id, "image.approve",
                         {"source_id": source_id, "version": payload.version}, action)


def remove(engine, actor, source_id, payload):
    """Reject a draft, or remove an image whose recipe is gone. Shared bytes stay while anything names them."""
    _own_key(payload.operation_id)

    def action(connection):
        row = _current(connection, actor, source_id, payload.version)
        if row["recipe_id"] is not None:
            raise _changed(row, "The recipe still uses this image. Permanently remove the recipe first.")
        execute(connection, "DELETE FROM image_transcripts WHERE source_id = :id", id=source_id)
        execute(connection, "DELETE FROM image_sources WHERE id = :id", id=source_id)
        deleted = release_bytes(connection, actor["household_id"], row["digest"]) == 0
        _observe(connection, actor, payload.operation_id, "rejected" if row["state"] == "review" else "removed",
                 source_id, "deleted_bytes" if deleted else "retained_shared_bytes")
        return {"id": source_id, "removed": True, "bytes_deleted": deleted}
    return run_operation(engine, actor, payload.operation_id, "image.remove",
                         {"source_id": source_id, "version": payload.version}, action)


def install(app, authenticate, engine):
    @app.post("/api/image-sources", status_code=201)
    async def upload_image(request: Request, x_operation_key: str = Header(default=""),
                           x_source_attribution: str | None = Header(default=None),
                           x_source_origin: str | None = Header(default=None), actor=Depends(authenticate)):
        media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        try:
            check_type(media_type)
        except ImageRefused as exc:
            raise refused(exc.status, str(exc)) from exc
        if not 1 <= len(x_operation_key) <= 128 or x_operation_key.startswith("internal:"):
            raise refused(422, "A valid operation key is required.")
        attribution, origin = _attribution(x_source_attribution), _origin(x_source_origin)
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_UPLOAD_BYTES:
                raise refused(413, "Use an image of up to 10 MB.")
            data.extend(chunk)
        return await run_in_threadpool(capture, engine, actor, x_operation_key, bytes(data), media_type,
                                       attribution, origin)

    @app.get("/api/image-sources")
    def list_images(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return listing(connection, actor)

    @app.get("/api/image-sources/{source_id}")
    def read_image_source(source_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return detail(connection, actor, source_id)

    @app.get("/api/image-sources/{source_id}/image")
    def read_image(source_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            data, media_type = picture(connection, actor, source_id)
        return Response(data, media_type=media_type, headers={
            "Content-Disposition": f'attachment; filename="source.{media_type[6:]}"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})

    @app.get("/api/image-sources/{source_id}/transcript")
    def read_transcript(source_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return transcript(connection, actor, source_id)

    @app.patch("/api/image-sources/{source_id}/transcript")
    def edit_transcript(source_id: str, payload: Edit, actor=Depends(authenticate)):
        return edit(engine, actor, source_id, payload)

    @app.post("/api/image-sources/{source_id}/approve")
    def approve_image(source_id: str, payload: Versioned, actor=Depends(authenticate)):
        return approve(engine, actor, source_id, payload)

    @app.delete("/api/image-sources/{source_id}")
    def remove_image(source_id: str, payload: Versioned, actor=Depends(authenticate)):
        return remove(engine, actor, source_id, payload)
