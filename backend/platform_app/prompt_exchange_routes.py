"""Manual prompt exchange routes."""
from fastapi import Depends

from platform_app.prompt_exchange import (
    ExchangeActionRequest,
    ExchangeApproveRequest,
    ExchangeExportRequest,
    ExchangePreviewRequest,
    ExchangeValidateRequest,
    approve_exchange,
    build_prompt_preview,
    cancel_exchange,
    export_exchange,
    get_exchange,
    list_exchanges,
    reject_exchange,
    validate_exchange,
)
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse


def install(app, authenticate, engine):
    @app.post("/api/recipes/{recipe_id}/prompt-exchanges/preview")
    def preview_prompt_exchange(
        recipe_id: str,
        payload: ExchangePreviewRequest,
        actor=Depends(authenticate),
    ):
        with engine.connect() as connection:
            current = read_recipe(connection, actor, recipe_id)
            if current.get("archived"):
                raise refuse(409, "recipe_archived", "Unarchive the recipe before previewing an edit prompt")
        return build_prompt_preview(
            current["document"], current["revision_id"], payload.instructions, payload.purpose)

    @app.get("/api/recipes/{recipe_id}/prompt-exchanges")
    def list_prompt_exchanges(recipe_id: str, actor=Depends(authenticate)):
        return {"prompt_exchanges": list_exchanges(engine, actor, recipe_id)}

    @app.post("/api/recipes/{recipe_id}/prompt-exchanges", status_code=201)
    def create_prompt_exchange(
        recipe_id: str,
        payload: ExchangeExportRequest,
        actor=Depends(authenticate),
    ):
        return export_exchange(engine, actor, recipe_id, payload)

    @app.get("/api/prompt-exchanges/{exchange_id}")
    def read_prompt_exchange(exchange_id: str, actor=Depends(authenticate)):
        return get_exchange(engine, actor, exchange_id)

    @app.post("/api/prompt-exchanges/{exchange_id}/validate")
    def validate_prompt_exchange(
        exchange_id: str,
        payload: ExchangeValidateRequest,
        actor=Depends(authenticate),
    ):
        return validate_exchange(engine, actor, exchange_id, payload)

    @app.post("/api/prompt-exchanges/{exchange_id}/approve")
    def approve_prompt_exchange(
        exchange_id: str,
        payload: ExchangeApproveRequest,
        actor=Depends(authenticate),
    ):
        return approve_exchange(engine, actor, exchange_id, payload)

    @app.post("/api/prompt-exchanges/{exchange_id}/reject")
    def reject_prompt_exchange(
        exchange_id: str,
        payload: ExchangeActionRequest,
        actor=Depends(authenticate),
    ):
        return reject_exchange(engine, actor, exchange_id, payload)

    @app.post("/api/prompt-exchanges/{exchange_id}/cancel")
    def cancel_prompt_exchange(
        exchange_id: str,
        payload: ExchangeActionRequest,
        actor=Depends(authenticate),
    ):
        return cancel_exchange(engine, actor, exchange_id, payload)
