"""Authenticated recipe presentation preferences."""

from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import select

from app.database import SessionDep, TransactionRoute
from app.models import Recipe, RecipeFormatOverride, UserFormatPreference
from app.security import CurrentUser

router = APIRouter(
    prefix="/api/preferences", tags=["preferences"], route_class=TransactionRoute
)

RecipeFormat = Literal["traditional", "engineering"]


class FormatPreferences(BaseModel):
    default_format: RecipeFormat
    recipe_overrides: dict[int, RecipeFormat]


class DefaultFormatUpdate(BaseModel):
    default_format: RecipeFormat


class RecipeFormatUpdate(BaseModel):
    format: RecipeFormat


def read_preferences(db: SessionDep, user_id: int) -> FormatPreferences:
    default = db.get(UserFormatPreference, user_id)
    overrides = db.scalars(
        select(RecipeFormatOverride).where(RecipeFormatOverride.user_id == user_id)
    )
    return FormatPreferences(
        default_format=default.format if default else "traditional",
        recipe_overrides={row.recipe_id: row.format for row in overrides},
    )


def require_recipe(db: SessionDep, recipe_id: int) -> None:
    if db.get(Recipe, recipe_id) is None:
        raise HTTPException(status_code=404, detail="recipe not found")


@router.get("/formats", response_model=FormatPreferences)
def get_formats(user: CurrentUser, db: SessionDep) -> FormatPreferences:
    return read_preferences(db, user.id)


@router.put("/formats", response_model=FormatPreferences)
def set_default_format(
    payload: DefaultFormatUpdate, user: CurrentUser, db: SessionDep
) -> FormatPreferences:
    preference = db.get(UserFormatPreference, user.id)
    if preference is None:
        db.add(UserFormatPreference(user_id=user.id, format=payload.default_format))
    else:
        preference.format = payload.default_format
    db.flush()
    return read_preferences(db, user.id)


@router.put("/formats/recipes/{recipe_id}", response_model=FormatPreferences)
def set_recipe_format(
    recipe_id: int, payload: RecipeFormatUpdate, user: CurrentUser, db: SessionDep
) -> FormatPreferences:
    require_recipe(db, recipe_id)
    preference = db.get(RecipeFormatOverride, (user.id, recipe_id))
    if preference is None:
        db.add(RecipeFormatOverride(
            user_id=user.id, recipe_id=recipe_id, format=payload.format
        ))
    else:
        preference.format = payload.format
    db.flush()
    return read_preferences(db, user.id)


@router.delete("/formats/recipes/{recipe_id}", response_model=FormatPreferences)
def clear_recipe_format(
    recipe_id: int, user: CurrentUser, db: SessionDep
) -> FormatPreferences:
    require_recipe(db, recipe_id)
    preference = db.get(RecipeFormatOverride, (user.id, recipe_id))
    if preference is not None:
        db.delete(preference)
        db.flush()
    return read_preferences(db, user.id)
