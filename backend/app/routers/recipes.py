"""Recipe API route handlers."""

from hashlib import sha256
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from app.database import SessionDep, TransactionRoute
from app.models import (
    CookLog,
    InventoryItem,
    Recipe,
    RecipeIdentitySequence,
    RecipeIngredient,
    RecipeIngredientOptions,
    RecipeStep,
    RecipeStepAction,
    _utcnow,
)
from app.normalize import normalize_name
from app.schemas import (
    AvailabilityReport,
    CookLogRead,
    CookRequest,
    RecipeCreate,
    RecipeIngredientIn,
    RecipeRead,
    RecipeStepIn,
    RecipeUpdate,
    RecipeDefaultsRequest,
    RecipeSelectionRequest,
    ResolvedRecipe,
)
from app.security import CurrentUser, get_current_user
from app.schemas.prepared_stock import PreparedUse
from app.schemas.recipe import RecipeComponentPlan
from app.services import prepared_stock
from app.services.recipe_access import RECIPE_OPTIONS, ensure_step_records as _ensure_step_records, get_recipe as _get_or_404
from app.services.recipe_choices import resolve_ingredients, resolved_recipe
from app.services.recipe_components import component_plan, planned_requirements, save_composition
from app.services.prepared_stock import PreparedPlan
from app.services.ingredient_parse import parse_ingredient
from app.services.inventory_math import StockRow, check_availability, deduct_calc

router = APIRouter(
    prefix="/api/recipes",
    tags=["recipes"],
    route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)

# A pasted `str` element is bounded before it reaches the parser. This is the
# single guard that keeps every string sink fed by a pasted line inside its
# column: `raw_text`, and the parser's `item` / `note` — `item` falls back to
# the whole cleaned line when nothing parses (spec.md §5.2, R-4).
_PASTED_LINE_MAX = 200

_EAGER = RECIPE_OPTIONS


def _identity_error(kind: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=f"{kind} identity must belong to this recipe and appear once",
    )


def _ensure_ingredient_sequence(db: Session) -> RecipeIdentitySequence:
    """Persist the high-water mark before any existing child rows can be deleted."""
    sequence = db.get(RecipeIdentitySequence, "recipe_ingredient")
    max_id = db.scalar(select(func.max(RecipeIngredient.id))) or 0
    if sequence is None:
        sequence = RecipeIdentitySequence(
            name="recipe_ingredient",
            next_id=max_id + 1,
        )
        db.add(sequence)
    elif sequence.next_id <= max_id:
        sequence.next_id = max_id + 1
    db.flush()
    return sequence


def _next_ingredient_id(sequence: RecipeIdentitySequence | None) -> int:
    """Allocate from a sequence initialized once for the current transaction."""
    if sequence is None:
        raise RuntimeError("ingredient identity sequence was not initialized")
    allocated = sequence.next_id
    sequence.next_id += 1
    return allocated


def _normalize_author_unit(unit: str | None) -> str | None:
    """Lower-case and strip one trailing `.` — the same shape the parser stores.

    Deliberately does *not* singularize: the stored value is the author's unit,
    display text only, and `2 cup flour` reads wrong. Every consumer that does
    arithmetic calls `normalize_unit_token`, which singularizes internally
    (spec.md §5.2).
    """
    if unit is None:
        return None
    unit = unit.strip().lower()
    if unit.endswith("."):
        unit = unit[:-1]
    return unit or None


def _build_ingredients(elements: list[RecipeIngredientIn | str]) -> list[dict]:
    """Parse replacement elements while retaining any supplied identity."""
    rows: list[dict] = []
    for element in elements:
        if isinstance(element, str):
            element = element[:_PASTED_LINE_MAX]
            if not element.strip():
                continue
            rows.append(
                {"id": None, **parse_ingredient(element), "raw_text": element}
            )
        else:
            if not (element.item and element.item.strip()):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="ingredient object requires a non-empty item",
                )
            rows.append(
                {
                    "id": element.id,
                    "quantity": element.quantity,
                    "unit": _normalize_author_unit(element.unit),
                    "item": element.item,
                    "note": element.note,
                    "raw_text": element.raw_text,
                }
            )
    return rows


def _apply_ingredient_options(ingredients, elements):
    rows = [element for element in elements if not isinstance(element, str) or element[:_PASTED_LINE_MAX].strip()]
    for ingredient, element in zip(ingredients, rows, strict=True):
        if not isinstance(element, RecipeIngredientIn):
            continue
        if not (element.model_fields_set & {"optional", "default_included", "default_alternative", "alternatives", "scaling"}):
            continue
        previous = dict(ingredient.options.data) if ingredient.options else {}
        choice_fields = {"optional", "default_included", "default_alternative", "alternatives"}
        data = previous.copy() if not (element.model_fields_set & choice_fields) else {
            "optional": element.optional,
            "default_included": element.default_included,
            "default_alternative": element.default_alternative,
            "alternatives": [
                {**alt.model_dump(), "id": alt.id or uuid4().hex}
                for alt in element.alternatives
            ],
        }
        scaling = element.scaling.model_dump() if element.scaling else None
        if "scaling" not in element.model_fields_set:
            scaling = ingredient.scaling
        data.pop("scaling", None)
        if scaling:
            data["scaling"] = scaling
        if data == {"optional": False, "default_included": True, "default_alternative": None, "alternatives": []}:
            ingredient.options = None
        elif ingredient.options:
            ingredient.options.data = data
        else:
            ingredient.options = RecipeIngredientOptions(data=data)


def _ingredient_signature(values: dict) -> tuple:
    return tuple(
        values[key] for key in ("quantity", "unit", "item", "note", "raw_text")
    )


def _prepare_reconciliation(
    reserved: list[int], existing: dict[int, object], kind: str
) -> tuple[set[int], set[int]]:
    if len(reserved) != len(set(reserved)) or any(
        identity not in existing for identity in reserved
    ):
        raise _identity_error(kind)
    return set(reserved), set(existing)


def _match_reconciled_row(
    identity: int | None,
    existing: dict[int, object],
    unused: set[int],
    kind: str,
    fallback,
):
    if identity is not None:
        row = existing.get(identity)
        if row is None or identity not in unused:
            raise _identity_error(kind)
        unused.remove(identity)
        return row
    row = fallback()
    if row is not None:
        unused.remove(row.id)
    return row


def _reconcile_ingredients(
    recipe: Recipe,
    elements: list[RecipeIngredientIn | str],
    *,
    explicit_identities: bool,
    id_sequence: RecipeIdentitySequence,
) -> list[RecipeIngredient]:
    desired = _build_ingredients(elements)
    existing = {row.id: row for row in recipe.ingredients}
    reserved = [values["id"] for values in desired if values["id"] is not None]
    reserved_ids, unused = _prepare_reconciliation(reserved, existing, "Ingredient")
    result: list[RecipeIngredient] = []
    for position, values in enumerate(desired):
        identity = values.pop("id")
        signature = _ingredient_signature(values)
        row = _match_reconciled_row(
            identity,
            existing,
            unused,
            "Ingredient",
            lambda sig=signature: (
                None
                if explicit_identities
                else next(
                    (
                        candidate
                        for candidate in recipe.ingredients
                        if candidate.id in unused
                        and candidate.id not in reserved_ids
                        and _ingredient_signature(
                            {
                                "quantity": candidate.quantity,
                                "unit": candidate.unit,
                                "item": candidate.item,
                                "note": candidate.note,
                                "raw_text": candidate.raw_text,
                            }
                        )
                        == sig
                    ),
                    None,
                )
            ),
        )
        if row is None:
            row = RecipeIngredient(
                id=_next_ingredient_id(id_sequence),
                normalized_name=normalize_name(values["item"]),
                **values,
            )
        else:
            for key, value in values.items():
                setattr(row, key, value)
            row.normalized_name = normalize_name(row.item)
        row.position = position
        result.append(row)
    return result


def _step_values(
    elements: list[str | RecipeStepIn],
) -> list[tuple[int | None, str]]:
    return [
        (element.id, element.text)
        if isinstance(element, RecipeStepIn)
        else (None, element)
        for element in elements
    ]


def _reconcile_steps(
    recipe: Recipe,
    elements: list[str | RecipeStepIn],
    *,
    explicit_identities: bool,
) -> list[RecipeStep]:
    existing = {step.id: step for step in recipe.step_records}
    values = _step_values(elements)
    reserved = [identity for identity, _ in values if identity is not None]
    reserved_ids, unused = _prepare_reconciliation(reserved, existing, "Step")
    result: list[RecipeStep] = []
    texts: list[str] = []
    for position, (identity, text) in enumerate(values):
        step = _match_reconciled_row(
            identity,
            existing,
            unused,
            "Step",
            lambda target=text: (
                None
                if explicit_identities
                else next(
                    (
                        candidate
                        for candidate in recipe.step_records
                        if candidate.id in unused
                        and candidate.id not in reserved_ids
                        and candidate.text == target
                    ),
                    None,
                )
            ),
        )
        if step is None:
            step = RecipeStep(position=position, text=text)
        else:
            element = elements[position]
            action_supplied = isinstance(element, RecipeStepIn) and "action" in element.model_fields_set
            if step.text != text and step.action and not action_supplied:
                # A legacy text edit has no span information. Keep selector links
                # and discard spans whose positions can no longer be trusted.
                step.action.data = step.action.data | {"mentions": []}
            step.text = text
            step.position = position
        result.append(step)
        texts.append(text)
    recipe.steps = texts
    return result


def _resolve_step_links(
    steps: list[RecipeStep],
    step_ids: set[int],
    ids: list[int],
    positions: list[int],
    consumer: int,
    kind: str,
) -> list[int]:
    if any(pos >= len(steps) for pos in positions):
        raise HTTPException(status_code=422, detail=f"Step {consumer}: unknown {kind} position")
    result = ids + [steps[pos].id for pos in positions]
    if len(result) != len(set(result)) or not set(result) <= step_ids:
        raise HTTPException(status_code=422, detail=f"Step {consumer}: unknown or repeated {kind}")
    return result


def _resolve_action_source(
    entry,
    *,
    consumer: int,
    kind: str,
    ingredients: list[RecipeIngredient],
    steps: list[RecipeStep],
    ingredient_ids: list[int],
    result_ids: list[int],
) -> tuple[int | None, list[int]]:
    if (entry.source_id is None) == (entry.source_position is None):
        raise HTTPException(status_code=422, detail=f"Step {consumer}: choose one {kind} source")
    pool, allowed = (
        (ingredients, ingredient_ids)
        if entry.source == "ingredient"
        else (steps, result_ids)
    )
    identity = entry.source_id
    if entry.source_position is not None:
        if entry.source_position >= len(pool):
            raise HTTPException(status_code=422, detail=f"Step {consumer}: unknown {kind} source")
        identity = pool[entry.source_position].id
    return identity, allowed


def _resolve_allocations(
    action,
    *,
    consumer: int,
    ingredients: list[RecipeIngredient],
    steps: list[RecipeStep],
    ingredient_ids: list[int],
    result_ids: list[int],
) -> list[dict]:
    resolved_allocations = []
    seen_allocations = set()
    for allocation in action.allocations:
        identity, allowed = _resolve_action_source(
            allocation,
            consumer=consumer,
            kind="allocation",
            ingredients=ingredients,
            steps=steps,
            ingredient_ids=ingredient_ids,
            result_ids=result_ids,
        )
        key = (allocation.source, identity)
        if identity not in allowed or key in seen_allocations:
            raise HTTPException(
                status_code=422,
                detail=f"Step {consumer}: invalid or repeated allocation source",
            )
        if allocation.mode in ("remainder", "to_taste") and allocation.amount is not None:
            raise HTTPException(status_code=422, detail=f"Step {consumer}: unexpected allocation amount")
        if allocation.mode in ("amount", "proportion") and allocation.amount is None:
            raise HTTPException(status_code=422, detail=f"Step {consumer}: allocation amount required")
        seen_allocations.add(key)
        resolved_allocations.append(
            allocation.model_dump(exclude={"source_position"}) | {"source_id": identity}
        )
    return resolved_allocations


def _resolve_mentions(
    action,
    step: RecipeStep,
    *,
    consumer: int,
    ingredients: list[RecipeIngredient],
    steps: list[RecipeStep],
    ingredient_ids: list[int],
    result_ids: list[int],
) -> list[dict]:
    mentions = []
    previous_end = 0
    encoded = step.text.encode("utf-16-le")
    prior_step_ids = {s.id for s in steps[: consumer - 1]}
    for mention in sorted(action.mentions, key=lambda m: m.start):
        identity, allowed = _resolve_action_source(
            mention,
            consumer=consumer,
            kind="mention",
            ingredients=ingredients,
            steps=steps,
            ingredient_ids=ingredient_ids,
            result_ids=result_ids,
        )
        if mention.source == "result" and identity not in prior_step_ids:
            raise HTTPException(
                status_code=422,
                detail=f"Step {consumer}: move the result before this step or remove its mention",
            )
        if identity not in allowed or not previous_end <= mention.start < mention.end <= len(encoded) // 2:
            raise HTTPException(
                status_code=422,
                detail=f"Step {consumer}: invalid mention; repair the linked input",
            )
        try:
            encoded[mention.start * 2 : mention.end * 2].decode("utf-16-le")
        except UnicodeDecodeError:
            raise HTTPException(status_code=422, detail=f"Step {consumer}: invalid mention span") from None
        mentions.append(
            {"source": mention.source, "source_id": identity, "start": mention.start, "end": mention.end}
        )
        previous_end = mention.end
    return mentions


def _validate_step_graph(steps: list[RecipeStep], valid_ingredient_ids: set[int]) -> None:
    by_id = {step.id: step for step in steps}
    positions = {step.id: index for index, step in enumerate(steps)}
    edges: dict[int, list[int]] = {}
    for step in steps:
        if not step.action:
            edges[step.id] = []
            continue
        data = step.action.data
        if not step.text.strip():
            raise HTTPException(status_code=422, detail="A structured action requires a full instruction")
        if not set(data["ingredient_ids"]) <= valid_ingredient_ids:
            raise _identity_error("Action ingredient")
        inputs = data.get("input_step_ids", [])
        dependencies = inputs + data.get("prerequisite_step_ids", [])
        for ref in dependencies:
            if ref not in by_id:
                raise HTTPException(
                    status_code=422,
                    detail=f"Step {positions[step.id] + 1} references a missing step",
                )
        for ref in inputs:
            if not by_id[ref].action or not by_id[ref].action.data.get("output_name"):
                raise HTTPException(
                    status_code=422,
                    detail=f"Step {positions[step.id] + 1} requires a named output from step {positions[ref] + 1}",
                )
        edges[step.id] = dependencies

    visiting: set[int] = set()
    visited: set[int] = set()

    def visit(identity: int) -> None:
        if identity in visiting:
            raise HTTPException(
                status_code=422,
                detail=f"Dependency cycle involving step {positions[identity] + 1}",
            )
        if identity in visited:
            return
        visiting.add(identity)
        for prerequisite in edges[identity]:
            visit(prerequisite)
        visiting.remove(identity)
        visited.add(identity)

    for step in steps:
        visit(step.id)
    for identity, dependencies in edges.items():
        for prerequisite in dependencies:
            if positions[prerequisite] >= positions[identity]:
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"Step {positions[identity] + 1} must follow step "
                        f"{positions[prerequisite] + 1}; reorder or remove the link"
                    ),
                )


def _apply_actions(
    steps: list[RecipeStep],
    elements: list[str | RecipeStepIn],
    ingredients: list[RecipeIngredient],
) -> None:
    """Resolve references after step IDs are allocated, then validate the graph."""
    valid_ids = {row.id for row in ingredients}
    step_ids = {step.id for step in steps}

    for consumer, (step, element) in enumerate(zip(steps, elements, strict=True), start=1):
        if not (isinstance(element, RecipeStepIn) and "action" in element.model_fields_set):
            continue
        action = element.action
        if action is None:
            step.action = None
            continue
        if any(pos >= len(ingredients) for pos in action.ingredient_positions):
            raise _identity_error("Action ingredient")
        ids = action.ingredient_ids + [
            ingredients[pos].id for pos in action.ingredient_positions
        ]
        if len(ids) != len(set(ids)) or not set(ids) <= valid_ids:
            raise _identity_error("Action ingredient")
        data = action.model_dump(exclude={
            "batch_count", "ingredient_ids", "ingredient_positions", "input_step_ids",
            "input_step_positions", "prerequisite_step_ids", "prerequisite_step_positions", "allocations", "mentions",
        })
        data["ingredient_ids"] = ids
        result_ids = _resolve_step_links(
            steps, step_ids, action.input_step_ids, action.input_step_positions, consumer, "result"
        )
        data["allocations"] = _resolve_allocations(
            action,
            consumer=consumer,
            ingredients=ingredients,
            steps=steps,
            ingredient_ids=ids,
            result_ids=result_ids,
        )
        data["mentions"] = _resolve_mentions(
            action,
            step,
            consumer=consumer,
            ingredients=ingredients,
            steps=steps,
            ingredient_ids=ids,
            result_ids=result_ids,
        )
        data["input_step_ids"] = result_ids
        data["prerequisite_step_ids"] = _resolve_step_links(
            steps,
            step_ids,
            action.prerequisite_step_ids,
            action.prerequisite_step_positions,
            consumer,
            "prerequisite",
        )
        if step.action is None:
            step.action = RecipeStepAction(data=data)
        else:
            step.action.data = data

    _validate_step_graph(steps, valid_ids)


def _stock_rows(db: Session) -> list[StockRow]:
    """Every `inventory_items` row as an ORM-free `StockRow`."""
    return [
        StockRow(
            id=row.id,
            match_name=row.match_name,
            unit_bucket=row.unit_bucket,
            quantity_base=row.quantity_base,
        )
        for row in db.scalars(select(InventoryItem))
    ]


@router.get("", response_model=list[RecipeRead])
def list_recipes(db: SessionDep) -> list[Recipe]:
    stmt = (
        select(Recipe)
        .options(*_EAGER)
        .order_by(Recipe.created_at.desc(), Recipe.id.desc())
    )
    recipes = list(db.scalars(stmt))
    for recipe in recipes:
        _ensure_step_records(db, recipe)
    return recipes


@router.post("", response_model=RecipeRead, status_code=status.HTTP_201_CREATED)
def create_recipe(
    payload: RecipeCreate, current_user: CurrentUser, db: SessionDep
) -> Recipe:
    # Both stamps come from one `_utcnow()` call: two column defaults would fire
    # independently and leave a freshly created recipe with `created_at` a few
    # microseconds behind `updated_at` (spec.md §1, §7).
    now = _utcnow()
    recipe = Recipe(
        **payload.model_dump(exclude={"ingredients", "steps", "yield_quantity", "yield_unit", "components"}),
        steps=[text for _, text in _step_values(payload.steps)],
        created_at=now,
        updated_at=now,
        created_by_id=current_user.id,
    )
    ingredient_values = _build_ingredients(payload.ingredients)
    if any(row["id"] is not None for row in ingredient_values):
        raise _identity_error("Ingredient")
    if any(identity is not None for identity, _ in _step_values(payload.steps)):
        raise _identity_error("Step")
    id_sequence = _ensure_ingredient_sequence(db) if ingredient_values else None
    recipe.ingredients = [
        RecipeIngredient(
            id=_next_ingredient_id(id_sequence),
            position=position,
            normalized_name=normalize_name(values["item"]),
            **{key: value for key, value in values.items() if key != "id"},
        )
        for position, values in enumerate(ingredient_values)
    ]
    recipe.step_records = [
        RecipeStep(position=position, text=text)
        for position, text in enumerate(recipe.steps)
    ]
    _apply_ingredient_options(recipe.ingredients, payload.ingredients)
    db.add(recipe)
    db.flush()
    save_composition(db, recipe, payload)
    _apply_actions(recipe.step_records, payload.steps, recipe.ingredients)
    db.flush()  # populate ids / positions; TransactionRoute owns the commit
    return recipe


@router.get("/{recipe_id}", response_model=RecipeRead)
def get_recipe(recipe_id: int, db: SessionDep) -> Recipe:
    return _get_or_404(db, recipe_id, ensure_steps=True)


@router.patch("/{recipe_id}/ingredient-defaults", response_model=RecipeRead)
def save_ingredient_defaults(recipe_id: int, payload: RecipeDefaultsRequest, db: SessionDep):
    recipe = _get_or_404(db, recipe_id)
    if recipe.updated_at != payload.updated_at:
        raise HTTPException(status_code=409, detail="Recipe changed. Reload before saving defaults.")
    resolve_ingredients(recipe, payload.selections)
    for row in recipe.ingredients:
        if row.id not in payload.selections:
            continue
        choice = payload.selections[row.id]
        data = {
            "optional": row.optional,
            "default_included": choice is not None,
            "default_alternative": choice if isinstance(choice, str) else None,
            "alternatives": row.alternatives,
        }
        if row.scaling:
            data["scaling"] = row.scaling
        if row.options:
            row.options.data = data
        else:
            row.options = RecipeIngredientOptions(data=data)
    recipe.updated_at = _utcnow()
    db.flush()
    return recipe


@router.get("/{recipe_id}/components", response_model=RecipeComponentPlan)
def get_component_plan(recipe_id: int, db: SessionDep):
    recipe = _get_or_404(db, recipe_id)
    _, batches, issues, repairs = component_plan(db, recipe)
    return {"batches": batches, "issues": issues, "repairs": repairs}


@router.post("/{recipe_id}/resolve", response_model=ResolvedRecipe)
def resolve_recipe(recipe_id: int, payload: RecipeSelectionRequest, db: SessionDep):
    recipe = _get_or_404(db, recipe_id, ensure_steps=True)
    return resolved_recipe(recipe, payload.multiplier, payload.selections)


@router.post("/{recipe_id}/availability", response_model=AvailabilityReport)
def selected_recipe_availability(recipe_id: int, payload: RecipeSelectionRequest, db: SessionDep):
    recipe = _get_or_404(db, recipe_id)
    prepared = PreparedPlan(db)
    lines = check_availability(planned_requirements(db, recipe, payload.multiplier, payload.selections, prepared), _stock_rows(db))
    return AvailabilityReport(recipe_id=recipe.id, multiplier=payload.multiplier, lines=lines, components=prepared.lines,
                              all_available=all(line.status == "ok" for line in lines if line.status != "to_taste"))


@router.get("/{recipe_id}/availability", response_model=AvailabilityReport)
def recipe_availability(
    recipe_id: int,
    db: SessionDep,
    multiplier: float = Query(1.0, gt=0, allow_inf_nan=False),
) -> AvailabilityReport:
    """Per-ingredient availability against current stock (spec.md §5.3).

    `multiplier` is folded into each `ReqLine.quantity` here — a to-taste line
    stays `None`, never `None * multiplier` (R-1). `all_available` is true when
    every non-to-taste line is `ok` (an empty or all-to-taste recipe → true).
    """
    recipe = _get_or_404(db, recipe_id)

    prepared = PreparedPlan(db)
    lines = check_availability(planned_requirements(db, recipe, multiplier, {}, prepared), _stock_rows(db))
    all_available = all(
        line.status == "ok" for line in lines if line.status != "to_taste"
    )
    return AvailabilityReport(
        recipe_id=recipe.id,
        multiplier=multiplier,
        lines=lines,
        all_available=all_available,
        components=prepared.lines,
    )


@router.post(
    "/{recipe_id}/cook",
    response_model=CookLogRead,
    status_code=status.HTTP_201_CREATED,
)
def cook_recipe(
    recipe_id: int,
    payload: CookRequest,
    current_user: CurrentUser,
    db: SessionDep,
) -> CookLog:
    """Record a cook event and optionally draw inventory down.

    The `deduct_calc` proposal is applied with Core `UPDATE`s inside the
    request's single `BEGIN IMMEDIATE` transaction (`TransactionRoute` owns the
    commit). A Core `UPDATE` does not fire the ORM `onupdate`, so `updated_at`
    is bound explicitly. An `IntegrityError` / lock timeout rolls the whole
    thing back and surfaces as `409` via the global handlers.
    """
    recipe = _get_or_404(db, recipe_id)

    log = CookLog(
        recipe_id=recipe.id,
        recipe_title=recipe.title,
        multiplier=payload.multiplier,
        deducted=payload.deduct,
        cooked_by=current_user,
        deductions=[],
    )

    prepared = PreparedPlan(db)
    requirements = planned_requirements(db, recipe, payload.multiplier, payload.selections, prepared)
    if payload.deduct:
        proposal = deduct_calc(requirements, _stock_rows(db))
        now = _utcnow()
        for row_update in proposal.row_updates:
            db.execute(
                update(InventoryItem)
                .where(InventoryItem.id == row_update.row_id)
                .values(
                    quantity_base=row_update.new_quantity_base,
                    updated_at=now,
                )
            )
        log.deductions = proposal.log_entries

    db.add(log)
    db.flush()  # populate id / cooked_at; TransactionRoute owns the commit
    if payload.deduct:
        for line in prepared.lines:
            if line["used"]:
                key = sha256(line["key"].encode()).hexdigest()
                prepared_stock.consume_prepared(
                    PreparedUse(
                        request_key=f"cook:{log.id}:{key}",
                        stock_id=line["stock_id"],
                        amount=line["used"],
                        unit=line["unit"],
                    ),
                    current_user,
                    db,
                )
    return log


@router.get("/{recipe_id}/cook-logs", response_model=list[CookLogRead])
def list_cook_logs(recipe_id: int, db: SessionDep) -> list[CookLog]:
    """This recipe's made-history, newest-first, unpaginated (spec.md §5.4)."""
    _get_or_404(db, recipe_id)
    stmt = (
        select(CookLog)
        .options(selectinload(CookLog.cooked_by))
        .where(CookLog.recipe_id == recipe_id)
        .order_by(CookLog.cooked_at.desc(), CookLog.id.desc())
    )
    return list(db.scalars(stmt))


@router.put("/{recipe_id}", response_model=RecipeRead)
def update_recipe(
    recipe_id: int, payload: RecipeUpdate, db: SessionDep
) -> Recipe:
    recipe = _get_or_404(db, recipe_id, ensure_steps=True)
    if payload.expected_updated_at is not None and payload.expected_updated_at != recipe.updated_at:
        raise HTTPException(status_code=409, detail="This recipe changed in another session. Reload it before saving.")
    id_sequence = _ensure_ingredient_sequence(db)
    explicit_identities = payload.identity_mode == "explicit"
    children = _reconcile_ingredients(
        recipe,
        payload.ingredients,
        explicit_identities=explicit_identities,
        id_sequence=id_sequence,
    )
    step_records = _reconcile_steps(
        recipe,
        payload.steps,
        explicit_identities=explicit_identities,
    )

    _apply_ingredient_options(children, payload.ingredients)

    for key, value in payload.model_dump(
        exclude={"ingredients", "steps", "identity_mode", "expected_updated_at", "yield_quantity", "yield_unit", "components"}
    ).items():
        setattr(recipe, key, value)
    save_composition(db, recipe, payload)
    recipe.ingredients = children
    recipe.step_records = step_records
    db.flush()
    _apply_actions(step_records, payload.steps, children)
    # Set explicitly rather than leaning on `onupdate`: a PUT that changes only
    # the ingredient list leaves the `recipes` row itself clean, and `onupdate`
    # would not fire.
    recipe.updated_at = _utcnow()

    db.flush()  # TransactionRoute owns the commit
    return recipe


@router.delete("/{recipe_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_recipe(recipe_id: int, db: SessionDep) -> None:
    recipe = _get_or_404(db, recipe_id)
    _ensure_ingredient_sequence(db)
    db.delete(recipe)  # ingredients go with it via ON DELETE CASCADE
    db.flush()  # TransactionRoute owns the commit
