"""Shared access to recipes and their legacy ordered steps."""

from fastapi import HTTPException
from sqlalchemy.orm import Session, selectinload

from app.models import Recipe, RecipeIngredient, RecipeStep

RECIPE_OPTIONS = (
    selectinload(Recipe.composition),
    selectinload(Recipe.ingredients).selectinload(RecipeIngredient.options),
    selectinload(Recipe.step_records).selectinload(RecipeStep.action),
    selectinload(Recipe.created_by),
)


def ensure_step_records(db: Session, recipe: Recipe) -> None:
    if not recipe.step_records and recipe.steps:
        recipe.step_records = [
            RecipeStep(position=position, text=text)
            for position, text in enumerate(recipe.steps)
        ]
        db.flush()


def get_recipe(db: Session, recipe_id: int, *, ensure_steps: bool = False) -> Recipe:
    recipe = db.get(Recipe, recipe_id, options=RECIPE_OPTIONS)
    if recipe is None:
        raise HTTPException(status_code=404, detail="Recipe not found")
    if ensure_steps:
        ensure_step_records(db, recipe)
    return recipe
