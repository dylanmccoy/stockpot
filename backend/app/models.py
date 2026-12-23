"""SQLAlchemy models for persistent recipe application data."""

from datetime import datetime, timezone

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base, UtcDateTime


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    """A user who can authenticate and own application records."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(50), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)

    # Case-insensitive unique constraint on username.
    __table_args__ = (
        Index("uq_users_username_lower", func.lower(username), unique=True),
    )

    sessions: Mapped[list["Session"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class Session(Base):
    """An authentication session belonging to a user."""

    __tablename__ = "sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token: Mapped[str] = mapped_column(
        String(64), nullable=False, unique=True, index=True
    )
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    last_used_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime, nullable=False)

    user: Mapped[User] = relationship(
        back_populates="sessions",
        passive_deletes=True,
    )


class Recipe(Base):
    """A recipe and its preparation metadata."""

    __tablename__ = "recipes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    prep_time: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cook_time: Mapped[int | None] = mapped_column(Integer, nullable=True)
    servings: Mapped[float | None] = mapped_column(Float, nullable=True)
    cuisine: Mapped[str | None] = mapped_column(String(100), nullable=True)
    source_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Reserved for v2 image support: nothing writes it in v1, but `RecipeRead`
    # exposes it so the field does not appear later as a breaking addition.
    photo_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    tags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    steps: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=_utcnow, onupdate=_utcnow
    )
    # Attribution only, and never reassigned. No cascade: deleting a user (which
    # v1 never does) must not take their recipes with them.
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"), nullable=True
    )

    created_by: Mapped[User | None] = relationship()
    ingredients: Mapped[list["RecipeIngredient"]] = relationship(
        back_populates="recipe",
        order_by="RecipeIngredient.position",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    step_records: Mapped[list["RecipeStep"]] = relationship(
        back_populates="recipe",
        order_by="RecipeStep.position",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )

    composition: Mapped["RecipeComposition | None"] = relationship(
        cascade="all, delete-orphan", uselist=False, passive_deletes=True,
    )

    @property
    def yield_quantity(self):
        return self.composition.yield_quantity if self.composition else None

    @property
    def yield_unit(self):
        return self.composition.yield_unit if self.composition else None

    @property
    def components(self):
        return self.composition.components if self.composition else []

    # No cascade: a cook log outlives its recipe. `ON DELETE SET NULL` +
    # `passive_deletes` lets the DB null `recipe_id` on delete; the
    # `recipe_title` snapshot keeps the history readable (spec.md §1).
    cook_logs: Mapped[list["CookLog"]] = relationship(
        back_populates="recipe", passive_deletes=True
    )


class RecipeComposition(Base):
    """Optional yield and linked component batches for a recipe."""
    __tablename__ = "recipe_compositions"

    recipe_id: Mapped[int] = mapped_column(
        ForeignKey("recipes.id", ondelete="CASCADE"), primary_key=True,
    )
    yield_quantity: Mapped[float | None] = mapped_column(Float, nullable=True)
    yield_unit: Mapped[str | None] = mapped_column(String(30), nullable=True)
    # Creation times identify references after a deletion and ID reuse.
    components: Mapped[list[dict]] = mapped_column(JSON, nullable=False, default=list)


class RecipeIngredient(Base):
    """An ordered ingredient belonging to a recipe."""

    __tablename__ = "recipe_ingredients"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    recipe_id: Mapped[int] = mapped_column(
        ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False
    )
    # 0-based, contiguous, server-assigned from the request array order.
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    # NULL means "to taste"; when set the schema guarantees > 0 and finite.
    quantity: Mapped[float | None] = mapped_column(Float, nullable=True)
    # The author's unit as written (lower-cased, one trailing "." stripped),
    # never singularized: display text only. Arithmetic goes through
    # `normalize_unit_token`.
    unit: Mapped[str | None] = mapped_column(String(30), nullable=True)
    item: Mapped[str] = mapped_column(String(200), nullable=False)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    normalized_name: Mapped[str] = mapped_column(
        String(200), nullable=False, index=True
    )
    # The verbatim pasted line (already truncated to 200 chars) for string
    # elements; NULL for structured ones.
    raw_text: Mapped[str | None] = mapped_column(String(300), nullable=True)

    recipe: Mapped[Recipe] = relationship(back_populates="ingredients")
    options: Mapped["RecipeIngredientOptions | None"] = relationship(
        cascade="all, delete-orphan", uselist=False, passive_deletes=True,
    )

    @property
    def scaling(self) -> dict | None:
        return self.options.data.get("scaling") if self.options else None

    @property
    def optional(self) -> bool:
        return bool(self.options and self.options.data.get("optional", False))

    @property
    def default_included(self) -> bool:
        return self.options.data.get("default_included", True) if self.options else True

    @property
    def default_alternative(self) -> str | None:
        return self.options.data.get("default_alternative") if self.options else None

    @property
    def alternatives(self) -> list[dict]:
        return self.options.data.get("alternatives", []) if self.options else []

    __table_args__ = (
        Index("ix_recipe_ingredients_recipe_position", "recipe_id", "position"),
    )


class RecipeIngredientOptions(Base):
    """Optional author choices kept in an additive table for existing databases."""

    __tablename__ = "recipe_ingredient_options"

    ingredient_id: Mapped[int] = mapped_column(
        ForeignKey("recipe_ingredients.id", ondelete="CASCADE"), primary_key=True
    )
    data: Mapped[dict] = mapped_column(JSON, nullable=False)


class RecipeStep(Base):
    """A persisted instruction occurrence with identity independent of position."""

    __tablename__ = "recipe_steps"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    recipe_id: Mapped[int] = mapped_column(
        ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)

    recipe: Mapped[Recipe] = relationship(back_populates="step_records")

    action: Mapped["RecipeStepAction | None"] = relationship(
        back_populates="step", cascade="all, delete-orphan", uselist=False,
        passive_deletes=True,
    )

    __table_args__ = (
        Index("ix_recipe_steps_recipe_position", "recipe_id", "position"),
        {"sqlite_autoincrement": True},
    )


class RecipeStepAction(Base):
    """Optional structured metadata for one instruction occurrence."""

    __tablename__ = "recipe_step_actions"

    step_id: Mapped[int] = mapped_column(
        ForeignKey("recipe_steps.id", ondelete="CASCADE"), primary_key=True
    )
    data: Mapped[dict] = mapped_column(JSON, nullable=False)
    step: Mapped[RecipeStep] = relationship(back_populates="action")


class RecipeIdentitySequence(Base):
    """Non-reusing ingredient IDs across deletes, including legacy databases."""

    __tablename__ = "recipe_identity_sequences"

    name: Mapped[str] = mapped_column(String(50), primary_key=True)
    next_id: Mapped[int] = mapped_column(Integer, nullable=False)


class InventoryItem(Base):
    """An ingredient quantity currently held in inventory."""

    __tablename__ = "inventory_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Display text. Set on first insert into a `(match_name, unit_bucket)`
    # row and only changed by `PATCH` — the additive `POST` upsert leaves it
    # untouched on conflict (spec.md §1, §5.5).
    item: Mapped[str] = mapped_column(String(200), nullable=False)
    # `normalize_name(item)`; tracks `item`.
    normalized_name: Mapped[str] = mapped_column(
        String(200), nullable=False, index=True
    )
    # The recipe<->inventory match key. User-editable but canonical: every value
    # (default or supplied) is `normalize_name`d before store; `""` after
    # normalize -> 422 (N5).
    match_name: Mapped[str] = mapped_column(
        String(200),
        nullable=False,
        index=True,
    )
    # "mass" | "volume" | "count" | "opaque:<canonical-token>". Widened to 30 to
    # fit `opaque:` + a long unknown token.
    unit_bucket: Mapped[str] = mapped_column(String(30), nullable=False)
    # Source of truth, in the bucket's canonical unit (g / ml / count / raw
    # opaque amount). Must stay `>= 0` and finite (spec.md §1): a finite request
    # can still overflow to `+inf` through unit conversion or the additive
    # upsert, and `x < 9e999` (SQLite parses the literal as `+Inf`) rejects that
    # and NaN at the database boundary.
    quantity_base: Mapped[float] = mapped_column(
        Float,
        nullable=False,
        default=0.0,
    )
    # Preferred display unit only — never drives math. NULL / opaque => display
    # in the canonical unit.
    display_unit: Mapped[str | None] = mapped_column(String(30), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime, default=_utcnow, onupdate=_utcnow
    )
    # Attribution only, never reassigned. No cascade: deleting a user (which v1
    # never does) must not take their inventory with them.
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"), nullable=True
    )

    __table_args__ = (
        UniqueConstraint(
            "match_name",
            "unit_bucket",
            name="uq_inventory_match_bucket",
        ),
        CheckConstraint(
            "quantity_base >= 0 AND quantity_base < 9e999",
            name="ck_inventory_quantity_base_nonneg_finite",
        ),
    )


class GroceryList(Base):
    """A named collection of grocery list items."""

    __tablename__ = "grocery_lists"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20),
        nullable=False,
        default="active",
    )
    # Informational only, **no FK** — a deleted source recipe must not touch
    # this list (spec.md §1).
    source_recipe_ids: Mapped[list[int]] = mapped_column(
        JSON, nullable=False, default=list
    )
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    # Attribution only, never reassigned. No cascade: deleting a user (which v1
    # never does) must not take their grocery lists with them.
    created_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"), nullable=True
    )

    created_by: Mapped[User | None] = relationship()
    items: Mapped[list["GroceryListItem"]] = relationship(
        back_populates="grocery_list",
        order_by="GroceryListItem.id",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class GroceryListItem(Base):
    """An individual item on a grocery list."""

    __tablename__ = "grocery_list_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    grocery_list_id: Mapped[int] = mapped_column(
        ForeignKey("grocery_lists.id", ondelete="CASCADE"), nullable=False
    )
    item: Mapped[str] = mapped_column(String(200), nullable=False)
    # `normalize_name(item)`; recomputed whenever `item` is edited.
    normalized_name: Mapped[str] = mapped_column(
        String(200), nullable=False, index=True
    )
    # For `source="generated"`: the shortfall in the bucket's canonical unit.
    # For `source="manual"`: as the user typed. `None` = to taste / no amount.
    quantity: Mapped[float | None] = mapped_column(Float, nullable=True)
    unit: Mapped[str | None] = mapped_column(String(30), nullable=True)
    checked: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
    )
    # Set when `checked` flips true, cleared to NULL when it flips false.
    checked_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime,
        nullable=True,
    )
    # Set by `submit` when the line is applied.
    submitted_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime,
        nullable=True,
    )
    source: Mapped[str] = mapped_column(String(20), nullable=False)
    # `false` = the true shortfall is uncertain (incompatible stock present).
    nettable: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
    )
    # Idempotency guard **and** freeze flag: once true, the line rejects further
    # PATCH / DELETE (spec.md §5.6).
    added_to_inventory: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    # Canonical amount / unit `submit` actually added, for the applied snapshot.
    applied_quantity: Mapped[float | None] = mapped_column(Float, nullable=True)
    applied_unit: Mapped[str | None] = mapped_column(String(30), nullable=True)

    grocery_list: Mapped[GroceryList] = relationship(
        back_populates="items", passive_deletes=True
    )


class CookLog(Base):
    """A historical record of cooking a recipe."""

    __tablename__ = "cook_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # `ON DELETE SET NULL`: the row survives its recipe (spec.md §1).
    recipe_id: Mapped[int | None] = mapped_column(
        ForeignKey("recipes.id", ondelete="SET NULL"), nullable=True
    )
    # Snapshot taken at cook time, so a deleted recipe stays named in history.
    recipe_title: Mapped[str] = mapped_column(String(200), nullable=False)
    # The schema guarantees `> 0` and finite on the HTTP path; the check is
    # defense in depth, mirroring `inventory_items.quantity_base`.
    multiplier: Mapped[float] = mapped_column(
        Float,
        nullable=False,
        default=1.0,
    )
    # `false` = the event was logged without touching stock.
    deducted: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=True,
    )
    cooked_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    # Attribution only, never reassigned. No cascade: deleting a user (which v1
    # never does) must not take their cook history with them.
    cooked_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id"), nullable=True
    )
    # One entry per member ingredient; `[]` when `deducted=false`. Stored raw,
    # serialized through `list[CookDeductionRead]` on read (spec.md §1, §5.4).
    deductions: Mapped[list[dict]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )

    recipe: Mapped[Recipe | None] = relationship(back_populates="cook_logs")
    cooked_by: Mapped[User | None] = relationship()

    __table_args__ = (
        CheckConstraint(
            "multiplier > 0 AND multiplier < 9e999",
            name="ck_cook_logs_multiplier_positive_finite",
        ),
    )


class Meal(Base):
    """A named household meal with editable default dish choices."""

    __tablename__ = "meals"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # Recipe ids intentionally have no foreign key: deleting a recipe must keep
    # its meal reference so reopening can flag the missing dish for repair.
    dishes: Mapped[list[dict]] = mapped_column(JSON, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow, onupdate=_utcnow)
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_by: Mapped[User | None] = relationship()


class CookingSession(Base):
    """A household cooking snapshot with independently revisioned progress."""

    __tablename__ = "cooking_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    snapshot: Mapped[dict] = mapped_column(JSON)
    progress: Mapped[dict] = mapped_column(JSON)


class MealCompletion(Base):
    """One immutable completion per cooking session, including its audit data."""

    __tablename__ = "meal_completions"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_id: Mapped[int] = mapped_column(ForeignKey("cooking_sessions.id"), unique=True)
    request_key: Mapped[str] = mapped_column(String(40), unique=True)
    request: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    created_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)


class UserFormatPreference(Base):
    """A reader's default recipe presentation."""

    __tablename__ = "user_format_preferences"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    format: Mapped[str] = mapped_column(String(20), nullable=False)


class RecipeFormatOverride(Base):
    """A reader's presentation choice for a single recipe."""

    __tablename__ = "recipe_format_overrides"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    recipe_id: Mapped[int] = mapped_column(
        ForeignKey("recipes.id", ondelete="CASCADE"), primary_key=True
    )
    format: Mapped[str] = mapped_column(String(20), nullable=False)

class ConversionDraft(Base):
    """Private review workspace. A recipe is written only on approval."""

    __tablename__ = "conversion_drafts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    source_recipe_id: Mapped[int | None] = mapped_column(Integer)
    source_updated_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    source_text: Mapped[str] = mapped_column(Text, nullable=False)
    source_url: Mapped[str | None] = mapped_column(String(500))
    attribution: Mapped[str | None] = mapped_column(String(500))
    source_snapshot: Mapped[dict | None] = mapped_column(JSON)
    conversion_metadata: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    proposal: Mapped[dict] = mapped_column(JSON, nullable=False)
    baseline: Mapped[dict] = mapped_column(JSON, nullable=False)
    manual_paths: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    flags: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    reviewed_flags: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="review")
    recipe_id: Mapped[int | None] = mapped_column(ForeignKey("recipes.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)


class LocalConversionJob(Base):
    """A private draft's single outstanding local provider request."""

    __tablename__ = "local_conversion_jobs"
    draft_id: Mapped[int] = mapped_column(
        ForeignKey("conversion_drafts.id", ondelete="CASCADE"), primary_key=True
    )
    provider: Mapped[str] = mapped_column(String(200), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    binding: Mapped[str] = mapped_column(String(64), nullable=False)
    provider_binding: Mapped[str] = mapped_column(String(64), nullable=False)
    request_key: Mapped[str] = mapped_column(String(36), nullable=False)
    job_id: Mapped[str | None] = mapped_column(String(36))


class PreparedStock(Base):
    """Retained output identified by the immutable identity of its source recipe."""

    __tablename__ = "prepared_stock"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    recipe_id: Mapped[int] = mapped_column(Integer)
    recipe_created_at: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(200))
    unit_bucket: Mapped[str] = mapped_column(String(40))
    display_unit: Mapped[str] = mapped_column(String(30))
    quantity_base: Mapped[float] = mapped_column(Float)
    __table_args__ = (
        UniqueConstraint("recipe_id", "recipe_created_at", "unit_bucket"),
        CheckConstraint("quantity_base >= 0 AND quantity_base < 9e999"),
    )


class PreparedEvent(Base):
    """Idempotency and audit record for prepared yield credits and stock use."""

    __tablename__ = "prepared_events"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    request_key: Mapped[str] = mapped_column(String(100), unique=True)
    data: Mapped[dict] = mapped_column(JSON)
    stock_id: Mapped[int | None] = mapped_column(ForeignKey("prepared_stock.id"))
    created_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)


class PartialMealCompletion(Base):
    """Immutable partial recording with a retry identity."""
    __tablename__ = "partial_meal_completions"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session_id: Mapped[int] = mapped_column(ForeignKey("cooking_sessions.id"), index=True)
    request_key: Mapped[str] = mapped_column(String(40), unique=True)
    request: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON, default=dict)
    created_by_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=_utcnow)
