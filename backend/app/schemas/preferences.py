"""Recipe presentation preference contracts."""

from typing import Literal

from pydantic import BaseModel

RecipeFormat = Literal["traditional", "engineering"]


class FormatPreferences(BaseModel):
    default_format: RecipeFormat
    recipe_overrides: dict[int, RecipeFormat]


class DefaultFormatUpdate(BaseModel):
    default_format: RecipeFormat


class RecipeFormatUpdate(BaseModel):
    format: RecipeFormat
