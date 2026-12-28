"""Import, source refresh and queued check routes."""
from typing import Literal

from fastapi import Depends, Header, HTTPException, Request, Response
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from platform_app import chat_imports, import_links, import_saving, operations, refresh, stages
from platform_app.capture import MAX_BYTES
from platform_app.contracts import StrictModel
from platform_app.database import read_transaction
from platform_app.imports import (
    Approval, Candidate, CapturedImport, Correction, EditedImport, ImportList, ReasonsNow, Rejection, capture, capture_identity, delete_import,
    existing_url_matches, for_review, imported_before, list_imports, read_import, reasons_now,
    record_url_failure, review, select_candidate, saved_url_reply, source_bytes,
)
from platform_app.public_url import FetchError, destination, fetch_public
from platform_app.worker import worker_status


class Deletion(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class URLImport(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    url: str = Field(min_length=1, max_length=2048)
    decision: Literal["recheck", "copy"] | None = None
    save_when_clear: bool = False


def install(app, authenticate, engine, path, inference, clock):
    chat_imports.install(app, authenticate, engine)
    import_links.install(app, authenticate, engine, inference, clock, lambda url: fetch_public(url))

    @app.post("/api/recipes/{recipe_id}/refresh", responses={200: {"model": refresh.PageCheck}})
    def refresh_recipe(recipe_id: str, payload: refresh.Request, actor=Depends(authenticate)):
        return refresh.refresh(engine, actor, recipe_id, payload, fetch=fetch_public, inference=inference)

    @app.get("/api/recipes/{recipe_id}/refresh", responses={200: {"model": refresh.PageProposals}})
    def read_refresh(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return refresh.read_proposal(connection, actor, recipe_id)

    @app.post("/api/imports/{import_id}/merge", responses={200: {"model": refresh.MergedImport}})
    def merge_refresh(import_id: str, payload: refresh.Merge, actor=Depends(authenticate)):
        return refresh.merge(engine, actor, import_id, payload)

    @app.post("/api/imports", status_code=201, responses={201: {"model": CapturedImport}})
    async def start_import(request: Request, x_operation_key: str = Header(),
                           x_source_origin: str | None = Header(default=None),
                           x_source_method: str = Header(default="paste"),
                           x_save_when_clear: bool = Header(default=False), actor=Depends(authenticate)):
        if x_source_method not in ("paste", "upload"):
            raise HTTPException(422, "Invalid acquisition method")
        media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, "Source exceeds 20 MB")
            data.extend(chunk)
        return await run_in_threadpool(capture, engine, actor, x_operation_key, bytes(data),
                                       media_type, x_source_method, x_source_origin, inference=inference,
                                       save_when_clear=x_save_when_clear)

    @app.post("/api/imports/url", status_code=201)
    def import_url(payload: URLImport, actor=Depends(authenticate)):
        operations.client_key(payload.operation_id)
        url = None
        try:
            url, _, _ = destination(payload.url)
            identity = capture_identity(["url", url, payload.decision], payload.save_when_clear)
            prior = saved_url_reply(engine, actor, payload.operation_id, identity)
            if prior:
                return prior
            if payload.decision is None:
                matches = existing_url_matches(engine, actor, url)
                if matches:
                    raise imported_before(matches)
            raw, media, final_url = fetch_public(url)
            return capture(engine, actor, payload.operation_id, raw, media, "url", final_url,
                           identity=identity, decision=payload.decision, inference=inference,
                           save_when_clear=payload.save_when_clear)
        except FetchError as exc:
            record_url_failure(engine, actor, payload.operation_id, url, str(exc))
            raise HTTPException(422, {"message": str(exc), "fallback": "paste"}) from exc
        except HTTPException as exc:
            if exc.status_code == 422:
                record_url_failure(engine, actor, payload.operation_id, url, "Source could not be reviewed.")
                raise HTTPException(422, {"message": str(exc.detail), "fallback": "paste"}) from exc
            raise

    @app.get("/api/imports", responses={200: {"model": ImportList}})
    def imports_list(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"imports": list_imports(connection, actor)}

    @app.get("/api/imports/{import_id}", responses={200: {"model": CapturedImport}})
    def import_detail(import_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            view = read_import(connection, actor, import_id)
        return for_review(engine, actor, view)

    @app.get("/api/imports/{import_id}/source")
    def import_source(import_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            data = source_bytes(connection, actor, import_id)
        return Response(data, media_type="application/octet-stream", headers={
            "Content-Disposition": 'attachment; filename="source.bin"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})

    @app.post("/api/imports/{import_id}/candidate", responses={200: {"model": CapturedImport}})
    def choose_candidate(import_id: str, payload: Candidate, actor=Depends(authenticate)):
        return select_candidate(engine, actor, import_id, payload, inference=inference)

    @app.post("/api/imports/{import_id}/reasons", responses={200: {"model": ReasonsNow}})
    def read_reasons(import_id: str, payload: EditedImport, actor=Depends(authenticate)):
        return reasons_now(engine, actor, import_id, payload.document, payload.chat_answer)

    @app.put("/api/imports/{import_id}", responses={200: {"model": CapturedImport}})
    def correct_import(import_id: str, payload: Correction, actor=Depends(authenticate)):
        return review(engine, actor, import_id, payload, "edit")

    @app.post("/api/imports/{import_id}/approve", responses={200: {"model": CapturedImport}})
    def approve_import(import_id: str, payload: Approval, actor=Depends(authenticate)):
        if payload.doubts is None:
            return review(engine, actor, import_id, payload, "approve", inference)
        return import_saving.approve(engine, actor, import_id, payload, inference)

    @app.post("/api/imports/{import_id}/reject", responses={200: {"model": CapturedImport}})
    def reject_import(import_id: str, payload: Rejection, actor=Depends(authenticate)):
        return review(engine, actor, import_id, payload, "reject")

    @app.post("/api/imports/{import_id}/undo", responses={200: {"model": import_saving.UndoneImport}})
    def undo_import(import_id: str, payload: import_saving.Undo, actor=Depends(authenticate)):
        return import_saving.undo(engine, actor, import_id, payload)

    @app.delete("/api/imports/{import_id}")
    def remove_import(import_id: str, payload: Deletion, actor=Depends(authenticate)):
        return delete_import(engine, actor, import_id, payload.operation_id)

    def check_view(actor, import_id):
        with read_transaction(engine) as connection:
            view = stages.read_check(connection, actor, import_id, inference)
        return {**view, "configured": inference is not None and inference.verification != "disabled",
                "verification": inference.verification if inference else None, "worker": worker_status(path)}

    @app.get("/api/imports/{import_id}/check", responses={200: {"model": stages.ImportCheck}})
    def read_import_check(import_id: str, actor=Depends(authenticate)):
        return check_view(actor, import_id)

    @app.post("/api/imports/{import_id}/check", responses={200: {"model": stages.ImportCheck}})
    def request_import_check(import_id: str, payload: stages.Request, actor=Depends(authenticate)):
        stages.request_check(engine, actor, import_id, payload, inference)
        return check_view(actor, import_id)

    @app.post("/api/imports/{import_id}/check/cancel", responses={200: {"model": stages.ImportCheck}})
    def cancel_import_check(import_id: str, payload: stages.Cancel, actor=Depends(authenticate)):
        stages.cancel_check(engine, actor, import_id, payload)
        return check_view(actor, import_id)
