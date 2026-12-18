"""Persistent, revisioned self-paced cooking sessions."""

from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from math import ceil
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from sqlalchemy import select

from app.database import SessionDep, TransactionRoute
from app.models import CookingSession, Meal, MealCompletion, PartialMealCompletion, _utcnow
from app.schemas.cooking_sessions import SessionChange, SessionRead, SessionStart
from app.schemas.meal_completion import CompletionRead, CompletionRequest, CompletionReview, PartialRequest
from app.schemas.meals import MealDishIn
from app.schemas.prepared_stock import PreparedUse
from app.schemas.recipe import RecipeRead
from app.security import CurrentUser, get_current_user
from app.services.cooking_schedule import adaptive_schedule, component_metadata, equipment_warnings, plan_schedule, serving_summary
from app.services.cooking_snapshot import prune_snapshot_actions
from app.services.meal_completion import complete, review
from app.services.meal_requirements import meal_serving_multiplier
from app.services.partial_completion import record_partial
from app.services.prepared_stock import PreparedPlan, consume_prepared
from app.services.recipe_access import get_recipe
from app.services.recipe_choices import resolved_recipe
from app.services.recipe_components import component_plan

router = APIRouter(
    prefix="/api/cooking-sessions",
    tags=["cooking-sessions"],
    route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)


def _read(session: CookingSession) -> SessionRead:
    snapshot = session.snapshot
    metadata = component_metadata(snapshot["dishes"], snapshot.get("components"))
    if metadata is not None:
        parents, paths = metadata
        snapshot = {**snapshot, "dishes": [
            {**dish, "component_parent_index": parents[index], "component_path": paths[index]}
            for index, dish in enumerate(snapshot["dishes"])
        ]}
    schedule = session.progress.get("schedule_result")
    if "schedule_result" not in session.progress or (schedule and "optimal" not in schedule):
        schedule = plan_schedule(session.snapshot["dishes"], session.progress.get("schedule_request"),
                                 session.snapshot.get("components"))
    timings = session.progress.get("task_timings", {})
    if session.progress.get("schedule_request") and session.progress["status"] == "active" and (timings or schedule != session.progress.get("schedule_baseline")):
        schedule = adaptive_schedule(snapshot["dishes"], session.progress["schedule_request"],
                                     snapshot.get("components"), timings or {}, _utcnow(),
                                     session.progress.get("schedule_baseline"))
    elif schedule and "warnings" not in schedule:
        schedule = {**schedule, "warnings": equipment_warnings(snapshot["dishes"], schedule["tasks"]),
                    "original_finish": schedule.get("finish")}
    if schedule:
        schedule = {**schedule, **serving_summary(snapshot["dishes"], schedule)}
    return SessionRead(
        id=session.id, revision=session.revision, created_at=session.created_at,
        updated_at=session.updated_at, snapshot=snapshot, progress=session.progress,
        schedule=schedule,
    )


def _get(db, session_id):
    session = db.get(CookingSession, session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Cooking session not found")
    return session


def _snapshot_recipe(db, recipe_id, multiplier, selections, created_at=None):
    recipe = get_recipe(db, recipe_id, ensure_steps=True)
    if created_at is not None and recipe.created_at != created_at:
        raise HTTPException(status_code=409, detail="A source recipe changed. Review the meal before starting.")
    source = RecipeRead.model_validate(recipe).model_dump(mode="json")
    resolved = resolved_recipe(recipe, multiplier, selections).model_dump(mode="json")
    step_ids = resolved["step_ids"]
    actions = prune_snapshot_actions(step_ids, resolved["step_actions"])
    steps = [
        {"id": identity, "text": text, "action": action}
        for identity, text, action in zip(step_ids, resolved["steps"], actions, strict=True)
    ]
    return {
        "recipe_id": recipe.id, "title": recipe.title,
        "recipe_created_at": recipe.created_at.isoformat(),
        "recipe_updated_at": recipe.updated_at.isoformat(),
        "multiplier": multiplier, "source": source,
        "ingredients": resolved["ingredients"],
        "steps": steps,
    }


def _snapshot_dishes(db, recipe_id, multiplier, selections, created_at=None, prepared=None, position=0, groups=None, records=None, offset=0):
    """Snapshot each linked preparation once at its resolved scale."""
    root = _snapshot_recipe(db, recipe_id, multiplier, selections, created_at)
    recipe = get_recipe(db, recipe_id)
    ownership = {"lines": [], "stock": []}
    requirements, batches, issues, _ = component_plan(db, recipe, multiplier, selections, prepared, (position,), ownership)
    if issues:
        raise HTTPException(status_code=409, detail="; ".join(issues))
    if groups is not None:
        lines = []
        for requirement in requirements:
            row = asdict(requirement)
            row['ingredient_id'] = 1 + sum(len(group['lines']) for group in groups) + len(lines)
            lines.append(row)
        groups.append({'recipe_id': recipe_id, 'title': root['title'], 'position': position, 'lines': lines})
    root["component_parent_index"] = None
    root["component_path"] = None
    dishes = [root]
    for batch in batches:
        dish = _snapshot_recipe(db, batch["recipe_id"], batch["multiplier"], {})
        parent = batch["parent_batch_index"]
        dish["component_parent_index"] = 0 if parent is None else parent + 1
        dish["component_path"] = batch["path"]
        dishes.append(dish)
    if records is not None:
        def key(owner):
            return f"dish:{offset + (owner + 1 if owner is not None else 0)}"
        for index, dish in enumerate(dishes):
            source = dish["source"]
            parent = None if index == 0 else dish["component_parent_index"]
            records.append({
                "key": f"dish:{offset + index}", "position": position,
                "label": f"{root['title']} (dish {position + 1})" + (f" / {dish['component_path']}" if index else ""),
                "parent_key": f"dish:{offset + parent}" if parent is not None else None,
                "title": dish["title"], "recipe_id": dish["recipe_id"],
                "recipe_created_at": dish["recipe_created_at"],
                "yield_unit": source.get("yield_unit"),
                "expected_yield": (source["yield_quantity"] * dish["multiplier"]
                                   if source.get("yield_quantity") and source.get("yield_unit") else None),
                "ingredient_ids": [line["ingredient_id"] for line, owner in zip(lines, ownership["lines"], strict=True)
                                   if key(owner) == f"dish:{offset + index}"] if groups is not None else [],
                "stock_keys": [stock_key for stock_key, owner in ownership["stock"] if key(owner) == f"dish:{offset + index}"],
            })
    return dishes


def _set_schedule(progress, snapshot, mode, target, consumers, now):
    """Validate and store a schedule against the frozen session snapshot."""
    metadata = component_metadata(snapshot["dishes"], snapshot.get("components"))
    if metadata is None:
        raise HTTPException(status_code=422, detail="Linked preparation relationships are unavailable.")
    parents, _ = metadata
    for child, step_ids in consumers.items():
        if (child < 0 or child >= len(parents) or parents[child] is None
                or not step_ids or not set(step_ids) <= {
                    step["id"] for step in snapshot["dishes"][parents[child]]["steps"]
                }):
            raise HTTPException(status_code=422, detail="Choose a step in the linked preparation's parent.")
    if mode == "ready_by":
        if target is None or abs((target - now).total_seconds()) > 366 * 86400:
            raise HTTPException(status_code=422, detail="Choose a ready-by date within a year.")
        target = target.astimezone(timezone.utc)
    elif target is not None:
        raise HTTPException(status_code=422, detail="Start now does not accept a target.")
    progress["schedule_request"] = {
        "mode": mode, "anchor": now.isoformat(),
        "target": target.isoformat() if target else None,
        "component_consumers": {str(child): list(dict.fromkeys(steps)) for child, steps in consumers.items()},
    }
    baseline = plan_schedule(snapshot["dishes"], progress["schedule_request"], snapshot.get("components"))
    progress["schedule_baseline"] = baseline
    progress["schedule_result"] = baseline


@router.post("", response_model=SessionRead, status_code=status.HTTP_201_CREATED)
def start_session(payload: SessionStart, current_user: CurrentUser, db: SessionDep):
    if sum(value is not None for value in (payload.recipe_id, payload.meal_id, payload.dishes)) != 1:
        raise HTTPException(status_code=422, detail="Choose a recipe, meal, or dishes")
    prepared = PreparedPlan(db, payload.component_sources)
    groups = []
    records = []
    if payload.recipe_id is not None:
        dishes = _snapshot_dishes(db, payload.recipe_id, payload.multiplier, payload.selections, prepared=prepared, groups=groups, records=records)
        title = dishes[0]["title"]
    else:
        if payload.meal_id is not None:
            meal = db.get(Meal, payload.meal_id)
            if meal is None:
                raise HTTPException(status_code=404, detail="Meal not found")
            title = meal.name
            inputs = [MealDishIn.model_validate(row) for row in meal.dishes]
        else:
            title = payload.title or "Cooking session"
            inputs = payload.dishes or []
        included = [dish for dish in inputs if dish.included]
        if not included:
            raise HTTPException(status_code=422, detail="Include at least one dish")
        dishes = []
        for position, dish in enumerate(inputs):
            if not dish.included:
                continue
            recipe = get_recipe(db, dish.recipe_id)
            scale = meal_serving_multiplier(recipe, dish)
            group = _snapshot_dishes(
                db, dish.recipe_id, scale * payload.multiplier, dish.selections,
                dish.recipe_created_at, prepared, position, groups, records, len(dishes),
            )
            offset = len(dishes)
            for member in group:
                if member["component_parent_index"] is not None:
                    member["component_parent_index"] += offset
            dishes.extend(group)
    prepared.validate_choices()
    now = _utcnow()
    session = CookingSession(
        created_by_id=current_user.id, created_at=now, updated_at=now, revision=1,
        snapshot={"title": title, "meal_id": payload.meal_id, "dishes": dishes,
                  "components": prepared.lines, "requirements": groups, "recordable": records},
        progress={"status": "active", "guidance": False, "checks": [], "timers": []},
    )
    if payload.initial_schedule:
        progress = dict(session.progress)
        _set_schedule(progress, session.snapshot, payload.initial_schedule.mode,
                      payload.initial_schedule.ready_by, {}, now)
        session.progress = progress
    db.add(session)
    db.flush()
    return _read(session)


@router.get("", response_model=list[SessionRead])
def list_sessions(db: SessionDep, recipe_id: int | None = Query(default=None, gt=0)):
    rows = db.scalars(select(CookingSession).order_by(CookingSession.updated_at.desc(), CookingSession.id.desc()))
    return [
        _read(row) for row in rows
        if row.progress["status"] not in ("abandoned", "completed")
        and (recipe_id is None or any(d["recipe_id"] == recipe_id for d in row.snapshot["dishes"]))
    ]


@router.get("/history", response_model=list[CompletionRead])
def completion_history(db: SessionDep):
    full = list(db.scalars(select(MealCompletion)))
    partial = list(db.scalars(select(PartialMealCompletion)))
    return [{**row.result, "session_id": row.session_id} for row in sorted(
        [*full, *partial], key=lambda row: (row.created_at, row.id), reverse=True)]


@router.get("/{session_id}/completion", response_model=CompletionReview)
def review_completion(session_id: int, db: SessionDep):
    session = _get(db, session_id)
    if session.progress["status"] not in ("active", "paused"):
        raise HTTPException(409, "This session is closed.")
    return review(session, db)


def _conflict_response(session: CookingSession, detail: str) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content={
            "detail": detail,
            "current": _read(session).model_dump(mode="json"),
        },
    )


def _record_with_conflict(db, session_id: int, recorder, payload, current_user: CurrentUser):
    session = _get(db, session_id)
    try:
        return recorder(session, payload, current_user, db)
    except HTTPException as exc:
        if exc.status_code != 409:
            raise
        db.rollback()
        return _conflict_response(session, exc.detail)


@router.post("/{session_id}/completion", status_code=201, response_model=CompletionRead)
def record_completion(session_id: int, payload: CompletionRequest, current_user: CurrentUser, db: SessionDep):
    return _record_with_conflict(db, session_id, complete, payload, current_user)


@router.post("/{session_id}/partial", status_code=201, response_model=CompletionRead)
def partial_completion(session_id: int, payload: PartialRequest, current_user: CurrentUser, db: SessionDep):
    return _record_with_conflict(db, session_id, record_partial, payload, current_user)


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


def _sync_task_checks(dishes, progress, now):
    """Keep optional step checks and guided task completion consistent."""
    checked = set()
    for check in progress.get("checks", []):
        parts = check.split(":")
        if len(parts) == 3 and parts[1] == "step":
            index, position = int(parts[0]), int(parts[2])
            checked.add(f"{index}:{dishes[index]['steps'][position]['id']}")
    timings = {key: dict(value) for key, value in progress.get("task_timings", {}).items()}
    for key, timing in list(timings.items()):
        if key not in checked and timing.get("from_check"):
            del timings[key]
        elif key not in checked and timing.pop("check_completed", False):
            timing["finished_at"] = None
    for key in checked:
        if key in timings:
            if not timings[key].get("finished_at"):
                timings[key].update(finished_at=now.isoformat(), check_completed=True)
        elif progress.get("schedule_request"):
            timings[key] = {"started_at": now.isoformat(), "finished_at": now.isoformat(), "from_check": True}
    progress["task_timings"] = timings


def _ensure_schedule_baseline(snapshot, progress):
    baseline = progress.get("schedule_baseline") or plan_schedule(
        snapshot["dishes"], progress["schedule_request"], snapshot.get("components"),
    )
    progress["schedule_baseline"] = baseline
    return baseline


def _refresh_adaptive_schedule(snapshot, progress, now):
    if progress.get("schedule_request"):
        progress["schedule_result"] = adaptive_schedule(
            snapshot["dishes"],
            progress["schedule_request"],
            snapshot.get("components"),
            progress.get("task_timings", {}),
            now,
            progress.get("schedule_baseline"),
        )


def _apply_prepared_use(session, progress, item, current_user, db):
    line = next(
        (line for line in session.snapshot.get("components", []) if line["key"] == item),
        None,
    )
    if progress["status"] != "active" or not line or not line["stock_id"] or not line["used"]:
        raise HTTPException(422, "Choose a prepared allocation in an active session.")
    if any(
        item in component["stock_keys"]
        for component in session.snapshot.get("recordable", [])
        if component["key"] in progress.get("recorded_components", [])
    ):
        raise HTTPException(409, "This component was already recorded.")
    recorded = set(progress.get("prepared_used", []))
    if item not in recorded:
        request_key = "session:" + str(session.id) + ":" + sha256(item.encode()).hexdigest()
        consume_prepared(
            PreparedUse(
                request_key=request_key,
                stock_id=line["stock_id"],
                amount=line["used"],
                unit=line["unit"],
            ),
            current_user,
            db,
        )
        recorded.add(item)
    progress["prepared_used"] = sorted(recorded)


def _apply_check(session, progress, action, item, now):
    if progress["status"] != "active" or not _valid_check(session, item):
        raise HTTPException(status_code=422, detail="Choose an item in an active session.")
    checks = set(progress["checks"])
    if action == "check":
        checks.add(item)
    else:
        checks.discard(item)
    progress["checks"] = sorted(checks)
    if ":step:" in item:
        _sync_task_checks(session.snapshot["dishes"], progress, now)
        if progress.get("schedule_request"):
            baseline = _ensure_schedule_baseline(session.snapshot, progress)
            progress["schedule_result"] = (
                baseline
                if progress.get("task_timings")
                else adaptive_schedule(
                    session.snapshot["dishes"],
                    progress["schedule_request"],
                    session.snapshot.get("components"),
                    {},
                    now,
                    baseline,
                )
            )


def _apply_task_timing(session, progress, payload, now):
    if progress["status"] != "active" or not progress.get("schedule_request"):
        raise HTTPException(422, "An active guided schedule is required.")
    timings = {key: dict(value) for key, value in progress.get("task_timings", {}).items()}
    if payload.action != "schedule_refresh":
        index, step_id = payload.dish_index, payload.step_id
        dishes = session.snapshot["dishes"]
        if index is None or index >= len(dishes) or not any(
            step["id"] == step_id for step in dishes[index]["steps"]
        ):
            raise HTTPException(422, "Choose a scheduled step.")
        key = f"{index}:{step_id}"
        if payload.action == "task_start":
            if key in timings:
                raise HTTPException(409, "This task has already started.")
            timings[key] = {"started_at": now.isoformat(), "finished_at": None}
        else:
            if key not in timings or timings[key].get("finished_at"):
                raise HTTPException(409, "Start this task before finishing it.")
            timings[key]["finished_at"] = now.isoformat()
            timings[key]["check_completed"] = True
            position = next(
                i for i, step in enumerate(dishes[index]["steps"]) if step["id"] == step_id
            )
            progress["checks"] = sorted(set(progress["checks"]) | {f"{index}:step:{position}"})
    progress["task_timings"] = timings
    baseline = _ensure_schedule_baseline(session.snapshot, progress)
    if not timings:
        progress["schedule_result"] = adaptive_schedule(
            session.snapshot["dishes"],
            progress["schedule_request"],
            session.snapshot.get("components"),
            timings,
            now,
            baseline,
        )


def _apply_schedule_change(session, progress, payload, now):
    if progress["status"] != "active" or payload.schedule_mode is None:
        raise HTTPException(status_code=422, detail="Choose a schedule for an active session.")
    if payload.schedule_mode == "off":
        progress["schedule_request"] = None
        progress["schedule_result"] = None
        progress["schedule_baseline"] = None
    else:
        _set_schedule(
            progress,
            session.snapshot,
            payload.schedule_mode,
            payload.ready_by,
            payload.component_consumers or {},
            now,
        )
        _sync_task_checks(session.snapshot["dishes"], progress, now)


def _apply_timer_change(progress, payload, now):
    timers = [dict(timer) for timer in progress["timers"]]
    action = payload.action
    if action == "timer_start":
        if progress["status"] != "active" or payload.seconds is None or not payload.label:
            raise HTTPException(status_code=422, detail="An active session, label and duration are required.")
        timers.append({
            "id": uuid4().hex,
            "label": payload.label,
            "status": "running",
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
            timer.update(
                status="running",
                deadline=(now + timedelta(seconds=timer["remaining_seconds"])).isoformat(),
                remaining_seconds=None,
            )
    progress["timers"] = timers


@router.patch("/{session_id}", response_model=SessionRead)
def change_session(session_id: int, payload: SessionChange, current_user: CurrentUser, db: SessionDep):
    session = _get(db, session_id)
    if payload.action == "prepared_use" and payload.item in session.progress.get("prepared_used", []):
        return _read(session)
    if session.revision != payload.revision:
        return _conflict_response(session, "This session changed on another device. Reload and try again.")
    progress = dict(session.progress)
    if progress["status"] in ("abandoned", "completed"):
        raise HTTPException(status_code=409, detail="This session is closed.")
    now = _utcnow()
    action = payload.action
    if action == "prepared_use":
        _apply_prepared_use(session, progress, payload.item, current_user, db)
    elif action in ("check", "uncheck"):
        _apply_check(session, progress, action, payload.item, now)
    elif action == "pause":
        _refresh_adaptive_schedule(session.snapshot, progress, now)
        progress["status"] = "paused"
    elif action == "resume":
        progress["status"] = "active"
        _refresh_adaptive_schedule(session.snapshot, progress, now)
    elif action == "abandon":
        progress["status"] = "abandoned"
    elif action == "guidance":
        if payload.enabled is None:
            raise HTTPException(status_code=422, detail="Choose whether guidance is enabled.")
        progress["guidance"] = payload.enabled
    elif action in ("task_start", "task_finish", "schedule_refresh"):
        _apply_task_timing(session, progress, payload, now)
    elif action == "schedule":
        _apply_schedule_change(session, progress, payload, now)
    else:
        _apply_timer_change(progress, payload, now)
    session.progress = progress
    session.revision += 1
    session.updated_at = now
    db.flush()
    return _read(session)
