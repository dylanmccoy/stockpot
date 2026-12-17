"""Named meal API: durable defaults with live recipe references."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.database import SessionDep, TransactionRoute
from app.models import GroceryList, GroceryListItem, InventoryItem, Meal, Recipe, RecipeIngredient, _utcnow
from app.schemas import (
    GroceryListRead, MealCreate, MealRead, MealGroceryRequest,
    MealRequirementsRead, MealRequirementsRequest,
)
from app.services.meal_requirements import meal_requirements
from app.services.recipe_choices import resolve_ingredients
from app.security import CurrentUser, get_current_user

router = APIRouter(
    prefix="/api/meals",
    tags=["meals"],
    route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)

_MEAL_OPTIONS = (selectinload(Meal.created_by),)
_RECIPE_OPTIONS = (
    selectinload(Recipe.ingredients).selectinload(RecipeIngredient.options),
    selectinload(Recipe.created_by),
)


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
        choices_incompatible = False
        if recipe is not None:
            try:
                resolve_ingredients(recipe, {int(key): value for key, value in entry.get("selections", {}).items()})
            except HTTPException:
                choices_incompatible = True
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
                "selections": entry.get("selections", {}),
                "choices_incompatible": choices_incompatible,
                "status": (
                    "missing"
                    if recipe is None
                    else "incompatible"
                    if incompatible or choices_incompatible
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
    for dish in payload.dishes:
        resolve_ingredients(recipes[dish.recipe_id], dish.selections)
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
            "selections": {str(key): value for key, value in dish.selections.items()},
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


def _calculate_requirements(db: Session, payload: MealRequirementsRequest):
    included = [dish for dish in payload.dishes if dish.included]
    recipes = {
        recipe.id: recipe
        for recipe in db.scalars(
            select(Recipe)
            .options(selectinload(Recipe.ingredients))
            .where(Recipe.id.in_({dish.recipe_id for dish in included}))
        )
    }
    dishes = []
    for position, dish in enumerate(payload.dishes):
        if not dish.included:
            continue
        recipe = recipes.get(dish.recipe_id)
        if recipe is None or recipe.created_at != dish.recipe_created_at:
            raise HTTPException(status_code=409, detail="A meal recipe is missing or replaced")
        if recipe.servings is None and dish.base_servings and not dish.base_servings_manual:
            raise HTTPException(status_code=409, detail="A recipe needs a serving basis")
        basis = dish.base_servings if dish.base_servings_manual else recipe.servings
        basis = basis or recipe.servings or 1
        portions = dish.portions if dish.portions is not None else basis
        dishes.append((position, recipe, portions / basis, dish.selections))
    stock = list(db.scalars(select(InventoryItem)))
    return meal_requirements(dishes, stock)


@router.post("/requirements", response_model=MealRequirementsRead)
def get_requirements(payload: MealRequirementsRequest, db: SessionDep):
    requirements, _ = _calculate_requirements(db, payload)
    return {"requirements": requirements}


@router.post("/grocery", response_model=GroceryListRead, status_code=status.HTTP_201_CREATED)
def create_meal_grocery(payload: MealGroceryRequest, current_user: CurrentUser, db: SessionDep):
    _, lines = _calculate_requirements(db, payload)
    grocery = GroceryList(
        name=payload.name or f"Meal groceries {_utcnow().date().isoformat()}",
        status="active",
        source_recipe_ids=[dish.recipe_id for dish in payload.dishes if dish.included],
        created_by_id=current_user.id,
        items=[
            GroceryListItem(
                item=line.item,
                normalized_name=line.normalized_name,
                quantity=line.quantity,
                unit=line.unit,
                source="generated",
                checked=False,
                nettable=line.nettable,
                added_to_inventory=False,
            )
            for line in lines
        ],
    )
    db.add(grocery)
    db.flush()
    return grocery
