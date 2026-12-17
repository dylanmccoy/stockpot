"""Shared schema utilities."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

AlternativeId = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
OriginalIngredient = Annotated[int, Field(strict=True, ge=-1, le=-1)]
IngredientChoice = AlternativeId | OriginalIngredient | None
IngredientSelections = dict[int, IngredientChoice]


class ORMModel(BaseModel):
    """Base model for ORM object serialization."""

    model_config = ConfigDict(from_attributes=True)
