"""Review and record a meal, or some of its dishes and batches, from its cook session, read the records and take one back."""
from fastapi import Depends

from platform_app import cook_record_replies as replies, cook_undo, meal_completion
from platform_app.database import read_transaction


def install(app, authenticate, engine, clock):
    @app.post("/api/cook-sessions/{cook_session_id}/cook-reviews", status_code=201, responses={201: {"model": replies.MealCookReview}})
    def review_meal_cook(cook_session_id: str, payload: meal_completion.Review, actor=Depends(authenticate)):
        return meal_completion.review(engine, actor, cook_session_id, payload, clock)

    @app.get("/api/cook-sessions/{cook_session_id}/cook-reviews")
    def pending_meal_cook_reviews(cook_session_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_reviews": meal_completion.pending(connection, actor, cook_session_id)}

    @app.delete("/api/cook-sessions/{cook_session_id}/cook-reviews/{review_id}")
    def discard_meal_cook_review(cook_session_id: str, review_id: str, actor=Depends(authenticate)):
        return meal_completion.discard(engine, actor, cook_session_id, review_id)

    @app.post("/api/cook-sessions/{cook_session_id}/complete", responses={200: {"model": replies.FinishedCook}})
    def complete_cook_session(cook_session_id: str, payload: meal_completion.Complete, actor=Depends(authenticate)):
        return meal_completion.complete(engine, actor, cook_session_id, payload, clock)

    @app.get("/api/cook-records/meals", responses={200: {"model": replies.CookRecordList}})
    def list_meal_cook_records(recipe_id: str | None = None, meal_id: str | None = None, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_records": meal_completion.history(connection, actor, recipe_id, meal_id)}

    @app.get("/api/cook-records/meals/{record_id}", responses={200: {"model": replies.MealCookRecord}})
    def get_meal_cook_record(record_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_undo.read_record(connection, actor, record_id)

    @app.post("/api/cook-records/meals/{record_id}/undo/preview", responses={200: {"model": replies.UndoCheck}})
    def preview_undo_meal_cook(record_id: str, payload: cook_undo.CookUndoPreview, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_undo.preview(connection, actor, record_id)

    @app.post("/api/cook-records/meals/{record_id}/undo", responses={200: {"model": replies.TakenBackCook}})
    def undo_meal_cook(record_id: str, payload: cook_undo.CookUndo, actor=Depends(authenticate)):
        return cook_undo.undo(engine, actor, record_id, payload, clock)
