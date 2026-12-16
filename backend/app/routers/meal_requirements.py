"""Read-only meal availability and explicit grocery-list creation."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.database import SessionDep, TransactionRoute
from app.models import GroceryList, GroceryListItem, InventoryItem, Recipe, _utcnow
from app.schemas import (
    GroceryListRead,
    MealGroceryRequest,
    MealRequirementsRead,
    MealRequirementsRequest,
)
from app.security import CurrentUser, get_current_user
from app.services.meal_requirements import meal_requirements

router = APIRouter(
    prefix="/api/meals",
    tags=["meals"],
    route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)


def _calculate(db: Session, payload: MealRequirementsRequest):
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
        dishes.append((position, recipe, portions / basis))
    stock = list(db.scalars(select(InventoryItem)))
    return meal_requirements(dishes, stock)


@router.post("/requirements", response_model=MealRequirementsRead)
def get_requirements(payload: MealRequirementsRequest, db: SessionDep):
    requirements, _ = _calculate(db, payload)
    return {"requirements": requirements}


@router.post("/grocery", response_model=GroceryListRead, status_code=status.HTTP_201_CREATED)
def create_meal_grocery(payload: MealGroceryRequest, current_user: CurrentUser, db: SessionDep):
    _, lines = _calculate(db, payload)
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
