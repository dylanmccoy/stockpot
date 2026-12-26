"""Cook plan, grocery creation, cook review and completed cook routes."""
import logging

from fastapi import Depends
from starlette.concurrency import run_in_threadpool

from platform_app import (cook_plan, cook_record_replies as replies, cook_records, groceries, operations, plan_replies,
                          recipe_summaries)
from platform_app.database import read_transaction
from platform_app.turns import read_in_turn

log = logging.getLogger("stockpot.plans")


def install(app, authenticate, engine):
    @app.get("/api/recipes/{recipe_id}/cooking-plan", responses={200: {"model": plan_replies.CookingPlan}})
    async def get_cook_plan(recipe_id: str, actor=Depends(authenticate)):
        return await read_in_turn(engine, lambda connection: recipe_summaries.with_summary(
            connection, actor, recipe_id, cook_plan.read_plan(connection, actor, recipe_id)))

    @app.post("/api/recipes/{recipe_id}/cooking-plan/preview", responses={200: {"model": plan_replies.CookingPlan}})
    async def preview_cook_plan(recipe_id: str, payload: cook_plan.PlanPreview, actor=Depends(authenticate)):
        return await read_in_turn(engine, lambda connection: recipe_summaries.with_summary(
            connection, actor, recipe_id, cook_plan.preview_plan(connection, actor, recipe_id, payload)))

    @app.put("/api/recipes/{recipe_id}/cooking-plan", responses={200: {"model": plan_replies.SavedCookingPlan}})
    async def put_cook_plan(recipe_id: str, payload: cook_plan.PlanSave, actor=Depends(authenticate)):
        saved = await run_in_threadpool(cook_plan.save_plan, engine, actor, recipe_id, payload)
        if "summary" in saved:
            return saved
        # After the commit, because it reads all of stock and the foods, and other writes would wait for that.
        try:
            reply = await read_in_turn(engine, lambda connection: recipe_summaries.with_summary(
                connection, actor, recipe_id, saved))
            if "summary" not in reply:
                return reply
            return await run_in_threadpool(operations.complete, engine, actor, payload.operation_id, reply, "summary")
        except Exception:
            log.exception("A plan was saved, and what it lacks could not be worked out or kept")
            return saved

    @app.delete("/api/recipes/{recipe_id}/cooking-plan")
    def remove_cook_plan(recipe_id: str, payload: cook_plan.PlanDelete, actor=Depends(authenticate)):
        return cook_plan.delete_plan(engine, actor, recipe_id, payload)

    @app.post("/api/recipes/{recipe_id}/cooking-plan/groceries", status_code=201)
    def create_groceries(recipe_id: str, payload: groceries.Create, actor=Depends(authenticate)):
        return groceries.create(engine, actor, recipe_id, payload)

    @app.post("/api/recipes/{recipe_id}/cook-reviews", status_code=201)
    def review_cook(recipe_id: str, payload: cook_records.Review, actor=Depends(authenticate)):
        return cook_records.review(engine, actor, recipe_id, payload)

    @app.get("/api/recipes/{recipe_id}/cook-reviews", responses={200: {"model": replies.SingleCookReviews}})
    def pending_cook_reviews(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_reviews": cook_records.pending(connection, actor, recipe_id)}

    @app.delete("/api/cook-reviews/{review_id}")
    def cancel_cook_review(review_id: str, actor=Depends(authenticate)):
        return cook_records.cancel(engine, actor, review_id)

    @app.post("/api/cook-records", status_code=201)
    def complete_cook(payload: cook_records.Complete, actor=Depends(authenticate)):
        return cook_records.complete(engine, actor, payload)

    @app.get("/api/cook-records/{record_id}/proposal", responses={200: {"model": replies.RecipeProposal}})
    def propose_cook(record_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_records.proposal(connection, actor, record_id)

    @app.get("/api/recipes/{recipe_id}/cook-records", responses={200: {"model": replies.SingleCookRecords}})
    def cook_history(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_records": cook_records.history(connection, actor, recipe_id)}
