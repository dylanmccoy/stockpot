"""Prepared component planning and yield records."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.recipe import PositiveQuantity


class ComponentSource(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["stock_first", "make_all", "buy_balance"] = "stock_first"
    use_amount: float | None = Field(default=None, ge=0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_mode(self):
        if self.mode == "make_all" and self.use_amount is not None:
            raise ValueError("Making all cannot use prepared stock")
        return self


class PreparedYield(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_key: str = Field(min_length=1, max_length=100)
    recipe_id: int = Field(gt=0)
    recipe_created_at: datetime
    actual: PositiveQuantity
    used_now: float = Field(ge=0, allow_inf_nan=False)
    retained: float = Field(ge=0, allow_inf_nan=False)
    unit: str = Field(min_length=1, max_length=30)

    @model_validator(mode="after")
    def validate_amounts(self):
        if self.used_now + self.retained > self.actual + 1e-9:
            raise ValueError("Used and retained quantities cannot exceed actual yield")
        return self


class PreparedUse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_key: str = Field(min_length=1, max_length=100)
    stock_id: int = Field(gt=0)
    amount: PositiveQuantity
    unit: str = Field(min_length=1, max_length=30)


class PreparedLine(BaseModel):
    key: str
    title: str
    recipe_id: int
    unit: str
    required: float
    available: float
    used: float
    make: float
    purchase: float
    mode: Literal["stock_first", "make_all", "buy_balance"]
    incompatible_stock: bool
    steps: list[str] = []
    stock_id: int | None


class PreparedStockRead(BaseModel):
    id: int
    recipe_id: int
    recipe_created_at: str
    title: str
    unit: str
    unit_bucket: str
    quantity_base: float
    quantity: float


class PreparedEventRead(BaseModel):
    event_id: int
    stock_id: int | None
    record: dict
