"""Working meal requirements and grocery generation."""

from pydantic import Field, model_validator

from app.schemas.common import ORMModel
from app.schemas.meals import MealDishIn


class MealRequirementsRequest(ORMModel):
    # Portions are effective portions for this run, after whole-meal scaling.
    dishes: list[MealDishIn] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def require_included_dish(self):
        if not any(dish.included for dish in self.dishes):
            raise ValueError("A meal must include at least one dish")
        return self


class MealGroceryRequest(MealRequirementsRequest):
    name: str | None = Field(default=None, max_length=200)


class MealRequirementSource(ORMModel):
    dish_position: int
    dish_title: str
    ingredient_id: int
    quantity: float | None
    unit: str | None


class MealRequirement(ORMModel):
    normalized_name: str
    item: str
    unit: str
    need: float | None
    have: float | None
    short: float | None
    status: str
    nettable: bool
    display_unit: str
    display_need: float | None
    display_have: float | None
    display_short: float | None
    sources: list[MealRequirementSource]


class MealRequirementsRead(ORMModel):
    requirements: list[MealRequirement]
