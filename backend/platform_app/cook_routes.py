"""Cook plan, grocery creation, cook review and completed cook routes."""
from fastapi import Depends

from platform_app import cook_plan, cook_records, groceries
from platform_app.database import read_transaction


def install(app, authenticate, engine):
    @app.get("/api/recipes/{recipe_id}/cook-plan")
    def get_cook_plan(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_plan.read_plan(connection, actor, recipe_id)

    @app.post("/api/recipes/{recipe_id}/cook-plan/preview")
    def preview_cook_plan(recipe_id: str, payload: cook_plan.PlanPreview, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_plan.preview_plan(connection, actor, recipe_id, payload)

    @app.put("/api/recipes/{recipe_id}/cook-plan")
    def put_cook_plan(recipe_id: str, payload: cook_plan.PlanSave, actor=Depends(authenticate)):
        return cook_plan.save_plan(engine, actor, recipe_id, payload)

    @app.delete("/api/recipes/{recipe_id}/cook-plan")
    def remove_cook_plan(recipe_id: str, payload: cook_plan.PlanDelete, actor=Depends(authenticate)):
        return cook_plan.delete_plan(engine, actor, recipe_id, payload)

    @app.post("/api/recipes/{recipe_id}/cook-plan/groceries", status_code=201)
    def create_groceries(recipe_id: str, payload: groceries.Create, actor=Depends(authenticate)):
        return groceries.create(engine, actor, recipe_id, payload)

    @app.post("/api/recipes/{recipe_id}/cook-reviews", status_code=201)
    def review_cook(recipe_id: str, payload: cook_records.Review, actor=Depends(authenticate)):
        return cook_records.review(engine, actor, recipe_id, payload)

    @app.get("/api/recipes/{recipe_id}/cook-reviews")
    def pending_cook_reviews(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_reviews": cook_records.pending(connection, actor, recipe_id)}

    @app.delete("/api/cook-reviews/{review_id}")
    def cancel_cook_review(review_id: str, actor=Depends(authenticate)):
        return cook_records.cancel(engine, actor, review_id)

    @app.post("/api/cooks", status_code=201)
    def complete_cook(payload: cook_records.Complete, actor=Depends(authenticate)):
        return cook_records.complete(engine, actor, payload)

    @app.get("/api/cooks/{cook_id}/proposal")
    def propose_cook(cook_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_records.proposal(connection, actor, cook_id)

    @app.get("/api/recipes/{recipe_id}/cooks")
    def cook_history(recipe_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_records": cook_records.history(connection, actor, recipe_id)}
