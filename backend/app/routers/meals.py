"""Named meal API: durable defaults with live recipe references."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.database import SessionDep, TransactionRoute
from app.models import Meal, Recipe, _utcnow
from app.schemas import MealCreate, MealRead
from app.security import CurrentUser, get_current_user

router = APIRouter(
    prefix="/api/meals",
    tags=["meals"],
    route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)

_MEAL_OPTIONS = (selectinload(Meal.created_by),)
_RECIPE_OPTIONS = (selectinload(Recipe.ingredients), selectinload(Recipe.created_by))


def _get_meal(db: Session, meal_id: int) -> Meal:
    meal = db.get(Meal, meal_id, options=_MEAL_OPTIONS)
    if meal is None:
        raise HTTPException(status_code=404, detail="Meal not found")
    return meal


def _read(meal: Meal, db: Session) -> dict:
    dishes = []
    ids = [int(entry["recipe_id"]) for entry in meal.dishes]
    recipes = (
        {
            recipe.id: recipe
            for recipe in db.scalars(
                select(Recipe).options(*_RECIPE_OPTIONS).where(Recipe.id.in_(ids))
            )
        }
        if ids
        else {}
    )
    for position, entry in enumerate(meal.dishes):
        current_recipe = recipes.get(entry["recipe_id"])
        # SQLite can reuse the highest deleted INTEGER PRIMARY KEY. Match the
        # immutable creation timestamp as well as the ID so a replacement row
        # can never revive an old meal link.
        same_recipe = (
            current_recipe is not None
            and entry.get("recipe_created_at")
            == current_recipe.created_at.isoformat()
        )
        recipe = current_recipe if same_recipe else None
        incompatible = (
            same_recipe
            and entry.get("base_servings") is not None
            and current_recipe.servings is None
            and not entry.get("base_servings_manual", False)
        )
        dishes.append(
            {
                "position": position,
                "recipe_id": entry["recipe_id"],
                "recipe_created_at": entry["recipe_created_at"],
                "reference_title": entry["reference_title"],
                "portions": entry["portions"],
                "base_servings": entry.get("base_servings"),
                "base_servings_manual": entry.get("base_servings_manual", False),
                "included": entry["included"],
                "status": (
                    "missing"
                    if recipe is None
                    else "incompatible"
                    if incompatible
                    else "ready"
                ),
                "recipe": recipe,
            }
        )
    return {
        "id": meal.id,
        "name": meal.name,
        "dishes": dishes,
        "created_at": meal.created_at,
        "updated_at": meal.updated_at,
        "created_by": meal.created_by,
    }


def _replace_dishes(db: Session, payload: MealCreate) -> list[dict]:
    recipe_ids = {dish.recipe_id for dish in payload.dishes}
    recipes = {
        recipe.id: recipe
        for recipe in db.scalars(select(Recipe).where(Recipe.id.in_(recipe_ids)))
    }
    if len(recipes) != len(recipe_ids):
        raise HTTPException(
            status_code=422,
            detail="Every dish must reference an existing recipe",
        )
    if any(
        recipes[dish.recipe_id].created_at != dish.recipe_created_at
        for dish in payload.dishes
    ):
        raise HTTPException(
            status_code=409,
            detail="A recipe changed while this meal was being edited",
        )
    return [
        {
            "recipe_id": dish.recipe_id,
            "recipe_created_at": recipes[dish.recipe_id].created_at.isoformat(),
            "reference_title": recipes[dish.recipe_id].title,
            "portions": (
                dish.portions
                if dish.portions is not None
                else recipes[dish.recipe_id].servings
            ),
            "base_servings": (
                dish.base_servings
                if dish.base_servings is not None
                else recipes[dish.recipe_id].servings
            ),
            "base_servings_manual": (
                dish.base_servings is not None and dish.base_servings_manual
            ),
            "included": dish.included,
        }
        for dish in payload.dishes
    ]


@router.get("", response_model=list[MealRead])
def list_meals(db: SessionDep) -> list[dict]:
    meals = db.scalars(
        select(Meal)
        .options(*_MEAL_OPTIONS)
        .order_by(Meal.created_at.desc(), Meal.id.desc())
    )
    return [_read(meal, db) for meal in meals]


@router.post("", response_model=MealRead, status_code=status.HTTP_201_CREATED)
def create_meal(payload: MealCreate, current_user: CurrentUser, db: SessionDep) -> dict:
    now = _utcnow()
    meal = Meal(
        name=payload.name,
        dishes=_replace_dishes(db, payload),
        created_at=now,
        updated_at=now,
        created_by_id=current_user.id,
    )
    db.add(meal)
    db.flush()
    return _read(meal, db)


@router.get("/{meal_id}", response_model=MealRead)
def get_meal(meal_id: int, db: SessionDep) -> dict:
    return _read(_get_meal(db, meal_id), db)


@router.put("/{meal_id}", response_model=MealRead)
def update_meal(meal_id: int, payload: MealCreate, db: SessionDep) -> dict:
    meal = _get_meal(db, meal_id)
    dishes = _replace_dishes(db, payload)
    meal.name = payload.name
    meal.dishes = dishes
    meal.updated_at = _utcnow()
    db.flush()
    return _read(meal, db)


@router.delete("/{meal_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_meal(meal_id: int, db: SessionDep) -> None:
    db.delete(_get_meal(db, meal_id))
