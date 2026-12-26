"""Saved meal routes, the read-only review and preview of a plan, and shopping for it."""
from fastapi import Depends

from platform_app import groceries, meal_plan, meals, plan_replies
from platform_app.database import read_transaction
from platform_app.turns import read_in_turn


def install(app, authenticate, engine):
    @app.get("/api/meals", responses={200: {"model": plan_replies.MealList}})
    def list_meals(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"meals": meals.list_meals(connection, actor)}

    @app.post("/api/meals", status_code=201, responses={201: {"model": plan_replies.SavedMeal}})
    def create_meal(payload: meals.Create, actor=Depends(authenticate)):
        return meals.create(engine, actor, payload)

    @app.post("/api/meals/review", responses={200: {"model": plan_replies.MealReview}})
    def review_meal(payload: meals.Plan, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return meals.review(connection, actor, payload)

    @app.post("/api/meals/preview", responses={200: {"model": plan_replies.MealPreview}})
    async def preview_meal(payload: meal_plan.Preview, actor=Depends(authenticate)):
        return await read_in_turn(engine, lambda connection: meal_plan.preview(connection, actor, payload))

    @app.post("/api/meals/groceries", status_code=201)
    def create_meal_groceries(payload: groceries.CreateForMeal, actor=Depends(authenticate)):
        return groceries.create_for_meal(engine, actor, payload)

    @app.get("/api/meals/{meal_id}", responses={200: {"model": plan_replies.OpenedMeal}})
    def get_meal(meal_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return meals.read_meal(connection, actor, meal_id)

    @app.put("/api/meals/{meal_id}", responses={200: {"model": plan_replies.SavedMeal}})
    def replace_meal(meal_id: str, payload: meals.Replace, actor=Depends(authenticate)):
        return meals.replace(engine, actor, meal_id, payload)

    @app.delete("/api/meals/{meal_id}", responses={200: {"model": plan_replies.DeletedMeal}})
    def delete_meal(meal_id: str, payload: meals.Delete, actor=Depends(authenticate)):
        return meals.delete(engine, actor, meal_id, payload)
