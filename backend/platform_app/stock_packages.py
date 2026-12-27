"""Fractional physical checks against a household's remembered package sizes."""
from fractions import Fraction as F
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from platform_app import food_redirects, groceries, stock
from platform_app.catalog import visible
from platform_app.measurements import number_text
from platform_app.stale import stale_edit


class Recalibrate(stock.Mutation):
    food_id: str = Field(min_length=1, max_length=128)
    unit: str = Field(min_length=1, max_length=80)
    state: str = Field(default="", max_length=100)
    basis: str = Field(default="", max_length=100)
    fraction: Literal["1", "3/4", "1/2", "1/4", "0"]
    version: int = Field(ge=0)
    default_version: int | None = Field(default=None, ge=1)


class PackageChecked(stock.StockChanged):
    fraction: Literal["1", "3/4", "1/2", "1/4", "0"]


def package_check(c, actor, payload):
    """Set a balance to a fraction of its remembered package size. Runs inside stock.mutate."""
    visible(c, "foods", payload.food_id, actor["household_id"])
    unit = stock.canonical("1", payload.unit)[1]
    food = food_redirects.resolve(food_redirects.saved(c, actor["household_id"]), payload.food_id)
    place = {"unit": unit, "state": payload.state, "basis": payload.basis}
    sizes = groceries.defaults(c, actor["household_id"])
    default = sizes.get((food, *place.values())) or next(
        (size for size in sizes.values() if size["food_id"] == food and stock.place_of(size) == stock.place_of(place)), None)
    if payload.default_version is not None and (not default or default["version"] != payload.default_version):
        raise stale_edit("package_size_changed", "Remembered package size changed. Refresh and review the package.",
                         version=default["version"] if default else 0)
    if not default:
        raise HTTPException(422, "Remember a package size before recalibrating by fraction")
    amount = F(default["size"]) * F(payload.fraction)
    if amount > 10**12:
        raise HTTPException(422, stock.UNBOUNDED)
    changed = stock.write(c, actor, stock.Change(operation_id=payload.operation_id, food_id=payload.food_id,
        action="recalibrate", version=payload.version, unit=unit, state=payload.state,
        basis=payload.basis, estimated=False,
        reason="Physical check: " + payload.fraction + " of a " + number_text(F(default["size"]))[0] + " " + unit + " package"), amount)[0]
    return {**changed, "fraction": payload.fraction}
