"""Schemas for saved, reusable household meal plans."""

from datetime import datetime
from typing import Literal

from pydantic import Field, model_validator

from app.schemas.auth import UserMini
from app.schemas.common import ORMModel
from app.schemas.recipe import PositiveQuantity, RecipeRead


class MealDishIn(ORMModel):
    recipe_id: int = Field(gt=0)
    recipe_created_at: datetime
    portions: PositiveQuantity | None = None
    included: bool = True
    # Explicit baseline for a recipe whose servings value was removed or changed.
    base_servings: PositiveQuantity | None = None
    base_servings_manual: bool = False


class MealCreate(ORMModel):
    name: str = Field(min_length=1, max_length=200)
    dishes: list[MealDishIn] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def require_included_dish(self):
        if not any(dish.included for dish in self.dishes):
            raise ValueError("A meal must include at least one dish")
        return self


class MealDishRead(ORMModel):
    position: int
    recipe_id: int
    recipe_created_at: datetime
    reference_title: str
    portions: float | None
    base_servings: float | None
    base_servings_manual: bool
    included: bool
    status: Literal["ready", "missing", "incompatible"]
    recipe: RecipeRead | None


class MealRead(ORMModel):
    id: int
    name: str
    dishes: list[MealDishRead]
    created_at: datetime
    updated_at: datetime
    created_by: UserMini | None
