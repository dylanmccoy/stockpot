"""Record actual prepared yields and explicitly consume retained stock."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from app.database import SessionDep, TransactionRoute
from app.models import PreparedStock, Recipe
from app.schemas import PreparedEventRead, PreparedStockRead, PreparedUse, PreparedYield
from app.security import CurrentUser, get_current_user
from app.services.prepared_stock import base_amount, _retry, _record, consume_prepared
from app.units import Dimension, bucket_of, from_base

router = APIRouter(
    prefix="/api/prepared-stock", tags=["prepared-stock"], route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)


def _display_quantity(row):
    try:
        dimension = Dimension(row.unit_bucket)
    except ValueError:
        return row.quantity_base
    return from_base(row.quantity_base, dimension, row.display_unit)


@router.get("", response_model=list[PreparedStockRead])
def list_prepared(db: SessionDep):
    return [
        {"id": row.id, "recipe_id": row.recipe_id, "recipe_created_at": row.recipe_created_at,
         "title": row.title, "unit": row.display_unit, "unit_bucket": row.unit_bucket,
         "quantity_base": row.quantity_base, "quantity": _display_quantity(row)}
        for row in db.scalars(select(PreparedStock).order_by(PreparedStock.title, PreparedStock.id))
    ]


@router.post("/yield", status_code=201, response_model=PreparedEventRead)
def record_yield(payload: PreparedYield, current_user: CurrentUser, db: SessionDep):
    event, data = _retry(db, payload, "yield")
    if event:
        return {"event_id": event.id, "stock_id": event.stock_id, "record": event.data}
    recipe = db.get(Recipe, payload.recipe_id)
    if not recipe or recipe.created_at != payload.recipe_created_at:
        raise HTTPException(409, "The source recipe changed or was removed.")
    if not recipe.yield_unit or bucket_of(recipe.yield_unit) != bucket_of(payload.unit):
        raise HTTPException(422, "Actual yield must use a unit compatible with the recipe yield.")
    bucket = bucket_of(payload.unit)
    amount = base_amount(payload.retained, payload.unit)
    stock = None
    if amount > 0:
        stock = db.scalar(select(PreparedStock).where(
            PreparedStock.recipe_id == recipe.id,
            PreparedStock.recipe_created_at == recipe.created_at.isoformat(),
            PreparedStock.unit_bucket == bucket,
        ))
        if stock is None:
            stock = PreparedStock(recipe_id=recipe.id, recipe_created_at=recipe.created_at.isoformat(),
                                  title=recipe.title, unit_bucket=bucket, display_unit=payload.unit,
                                  quantity_base=amount)
            db.add(stock)
        else:
            stock.quantity_base += amount
        db.flush()
    return _record(db, current_user, stock, data)


@router.post("/use", status_code=201, response_model=PreparedEventRead)
def use_prepared(payload: PreparedUse, current_user: CurrentUser, db: SessionDep):
    return consume_prepared(payload, current_user, db)


