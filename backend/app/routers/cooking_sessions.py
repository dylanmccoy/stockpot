"""Persistent, revisioned self-paced cooking sessions."""

from datetime import datetime, timedelta
from math import ceil
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from app.cooking_models import CookingSession
from app.database import SessionDep, TransactionRoute
from app.models import _utcnow
from app.routers.meals import _get_meal
from app.routers.recipes import _get_or_404
from app.schemas.recipe import PositiveQuantity, RecipeRead
from app.schemas.common import IngredientSelections
from app.schemas.meals import MealDishIn
from app.security import CurrentUser, get_current_user
from app.services.recipe_choices import resolved_recipe

router = APIRouter(
    prefix="/api/cooking-sessions",
    tags=["cooking-sessions"],
    route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)


class SessionStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    recipe_id: int | None = Field(default=None, gt=0)
    meal_id: int | None = Field(default=None, gt=0)
    dishes: list[MealDishIn] | None = Field(default=None, min_length=1, max_length=100)
    title: str | None = Field(default=None, max_length=200)
    multiplier: PositiveQuantity = 1
    selections: IngredientSelections = {}


class SessionChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(gt=0)
    action: Literal[
        "check", "uncheck", "pause", "resume", "abandon", "guidance",
        "timer_start", "timer_pause", "timer_resume", "timer_cancel",
    ]
    item: str | None = None
    enabled: bool | None = None
    timer_id: str | None = None
    label: str | None = Field(default=None, min_length=1, max_length=120)
    seconds: int | None = Field(default=None, gt=0, le=604800)


class SessionRead(BaseModel):
    id: int
    revision: int
    created_at: datetime
    updated_at: datetime
    snapshot: dict
    progress: dict


def _read(session: CookingSession) -> SessionRead:
    return SessionRead(
        id=session.id, revision=session.revision, created_at=session.created_at,
        updated_at=session.updated_at, snapshot=session.snapshot, progress=session.progress,
    )


def _get(db, session_id):
    session = db.get(CookingSession, session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Cooking session not found")
    return session


def _snapshot_recipe(db, recipe_id, multiplier, selections, created_at=None):
    recipe = _get_or_404(db, recipe_id, ensure_steps=True)
    if created_at is not None and recipe.created_at != created_at:
        raise HTTPException(status_code=409, detail="A source recipe changed. Review the meal before starting.")
    source = RecipeRead.model_validate(recipe).model_dump(mode="json")
    resolved = resolved_recipe(recipe, multiplier, selections).model_dump(mode="json")
    return {
        "recipe_id": recipe.id, "title": recipe.title,
        "recipe_created_at": recipe.created_at.isoformat(),
        "recipe_updated_at": recipe.updated_at.isoformat(),
        "multiplier": multiplier, "source": source,
        "ingredients": resolved["ingredients"],
        "steps": [
            {"text": text, "action": action}
            for text, action in zip(resolved["steps"], resolved["step_actions"], strict=True)
        ],
    }


@router.post("", response_model=SessionRead, status_code=status.HTTP_201_CREATED)
def start_session(payload: SessionStart, current_user: CurrentUser, db: SessionDep):
    if sum(value is not None for value in (payload.recipe_id, payload.meal_id, payload.dishes)) != 1:
        raise HTTPException(status_code=422, detail="Choose a recipe, meal, or dishes")
    if payload.recipe_id is not None:
        dishes = [_snapshot_recipe(db, payload.recipe_id, payload.multiplier, payload.selections)]
        title = dishes[0]["title"]
    else:
        if payload.meal_id is not None:
            meal = _get_meal(db, payload.meal_id)
            title = meal.name
            inputs = [MealDishIn.model_validate(row) for row in meal.dishes]
        else:
            title = payload.title or "Cooking session"
            inputs = payload.dishes or []
        included = [dish for dish in inputs if dish.included]
        if not included:
            raise HTTPException(status_code=422, detail="Include at least one dish")
        dishes = []
        for dish in included:
            recipe = _get_or_404(db, dish.recipe_id)
            baseline = dish.base_servings or recipe.servings
            scale = dish.portions / baseline if dish.portions and baseline else 1
            dishes.append(_snapshot_recipe(
                db, dish.recipe_id, scale * payload.multiplier, dish.selections,
                dish.recipe_created_at,
            ))
    now = _utcnow()
    session = CookingSession(
        created_by_id=current_user.id, created_at=now, updated_at=now, revision=1,
        snapshot={"title": title, "meal_id": payload.meal_id, "dishes": dishes},
        progress={"status": "active", "guidance": False, "checks": [], "timers": []},
    )
    db.add(session)
    db.flush()
    return _read(session)


@router.get("", response_model=list[SessionRead])
def list_sessions(db: SessionDep, recipe_id: int | None = Query(default=None, gt=0)):
    rows = db.scalars(select(CookingSession).order_by(CookingSession.updated_at.desc(), CookingSession.id.desc()))
    return [
        _read(row) for row in rows
        if row.progress["status"] != "abandoned"
        and (recipe_id is None or any(d["recipe_id"] == recipe_id for d in row.snapshot["dishes"]))
    ]


@router.get("/{session_id}", response_model=SessionRead)
def get_session(session_id: int, db: SessionDep):
    return _read(_get(db, session_id))


def _valid_check(session, item):
    valid = set()
    for dish_index, dish in enumerate(session.snapshot["dishes"]):
        for index, _ in enumerate(dish["ingredients"]):
            valid.add(f"{dish_index}:ingredient:{index}")
        for index, _ in enumerate(dish["steps"]):
            valid.add(f"{dish_index}:step:{index}")
    return item in valid


@router.patch("/{session_id}", response_model=SessionRead)
def change_session(session_id: int, payload: SessionChange, db: SessionDep):
    session = _get(db, session_id)
    if session.revision != payload.revision:
        raise HTTPException(status_code=409, detail="This session changed on another device. Reload and try again.")
    progress = dict(session.progress)
    if progress["status"] == "abandoned":
        raise HTTPException(status_code=409, detail="This session was abandoned.")
    now = _utcnow()
    action = payload.action
    if action in ("check", "uncheck"):
        if progress["status"] != "active" or not _valid_check(session, payload.item):
            raise HTTPException(status_code=422, detail="Choose an item in an active session.")
        checks = set(progress["checks"])
        if action == "check":
            checks.add(payload.item)
        else:
            checks.discard(payload.item)
        progress["checks"] = sorted(checks)
    elif action == "pause":
        progress["status"] = "paused"
    elif action == "resume":
        progress["status"] = "active"
    elif action == "abandon":
        progress["status"] = "abandoned"
    elif action == "guidance":
        if payload.enabled is None:
            raise HTTPException(status_code=422, detail="Choose whether guidance is enabled.")
        progress["guidance"] = payload.enabled
    else:
        timers = [dict(timer) for timer in progress["timers"]]
        if action == "timer_start":
            if progress["status"] != "active" or payload.seconds is None or not payload.label:
                raise HTTPException(status_code=422, detail="An active session, label and duration are required.")
            timers.append({
                "id": uuid4().hex, "label": payload.label, "status": "running",
                "deadline": (now + timedelta(seconds=payload.seconds)).isoformat(),
                "remaining_seconds": None,
            })
        else:
            timer = next((t for t in timers if t["id"] == payload.timer_id), None)
            if timer is None:
                raise HTTPException(status_code=422, detail="Timer not found.")
            if action == "timer_cancel":
                timers.remove(timer)
            elif action == "timer_pause":
                if timer["status"] != "running":
                    raise HTTPException(status_code=409, detail="Timer is already paused.")
                remaining = max(0, ceil((datetime.fromisoformat(timer["deadline"]) - now).total_seconds()))
                timer.update(status="paused", deadline=None, remaining_seconds=remaining)
            elif action == "timer_resume":
                if timer["status"] != "paused":
                    raise HTTPException(status_code=409, detail="Timer is already running.")
                timer.update(status="running", deadline=(now + timedelta(seconds=timer["remaining_seconds"])).isoformat(),
                             remaining_seconds=None)
        progress["timers"] = timers
    session.progress = progress
    session.revision += 1
    session.updated_at = now
    db.flush()
    return _read(session)
