"""Schema definitions and exports."""

from app.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    RegisterRequest,
    TokenResponse,
    UserMini,
    UserRead,
)
from app.schemas.prepared_stock import (
    ComponentSource, PreparedEventRead, PreparedLine, PreparedStockRead, PreparedUse, PreparedYield,
)
from app.schemas.preferences import (
    DefaultFormatUpdate,
    FormatPreferences,
    RecipeFormat,
    RecipeFormatUpdate,
)
from app.schemas.conversion_drafts import (
    DraftEdit, DraftImport, DraftRead, DraftRevision, DraftStart, LocalDraftRequest,
)
from app.schemas.common import ORMModel
from app.schemas.cook_logs import (
    CookDeductionRead,
    CookLogList,
    CookLogRead,
    CookRequest,
)
from app.schemas.grocery import (
    GroceryListCreate,
    GroceryListItemIn,
    GroceryListItemRead,
    GroceryListItemUpdate,
    GroceryListRead,
)
from app.schemas.meals import (
    MealCreate,
    MealDishIn,
    MealDishRead,
    MealGroceryRequest,
    MealRead,
    MealRequirement,
    MealRequirementSource,
    MealRequirementsRead,
    MealRequirementsRequest,
)
from app.schemas.inventory import (
    InventoryItemCreate,
    InventoryItemRead,
    InventoryItemUpdate,
)
from app.schemas.recipe import (
    AvailabilityLine,
    AvailabilityReport,
    RecipeActionIn,
    RecipeActionRead,
    RecipeBase,
    RecipeCreate,
    RecipeIngredientIn,
    RecipeIngredientRead,
    RecipeDefaultsRequest,
    RecipeSelectionRequest,
    ResolvedRecipe,
    RecipeRead,
    RecipeStepIn,
    RecipeUpdate,
)

__all__ = [
    "ComponentSource", "PreparedEventRead", "PreparedLine", "PreparedStockRead", "PreparedUse", "PreparedYield",
    # Conversion drafts
    "DraftEdit", "DraftImport", "DraftRead", "DraftRevision", "DraftStart", "LocalDraftRequest",
    # Common
    "ORMModel",
    # Auth
    "RegisterRequest",
    "ChangePasswordRequest",
    "LoginRequest",
    "UserMini",
    "UserRead",
    "TokenResponse",
    # Preferences
    "RecipeFormat",
    "FormatPreferences",
    "DefaultFormatUpdate",
    "RecipeFormatUpdate",
    # Recipe
    "RecipeActionIn",
    "RecipeActionRead",
    "RecipeBase",
    "RecipeCreate",
    "RecipeUpdate",
    "RecipeRead",
    "RecipeIngredientIn",
    "RecipeStepIn",
    "RecipeIngredientRead",
    "RecipeDefaultsRequest",
    "RecipeSelectionRequest",
    "ResolvedRecipe",
    "AvailabilityLine",
    "AvailabilityReport",
    # Cook logs
    "CookRequest",
    "CookDeductionRead",
    "CookLogRead",
    "CookLogList",
    # Meal completion
    "CompletionRead",
    "CompletionRequest",
    "CompletionReview",
    # Meals
    "MealGroceryRequest",
    "MealRequirement",
    "MealRequirementSource",
    "MealRequirementsRead",
    "MealRequirementsRequest",
    "MealCreate",
    "MealDishIn",
    "MealDishRead",
    "MealRead",
    # Inventory
    "InventoryItemCreate",
    "InventoryItemUpdate",
    "InventoryItemRead",
    # Grocery
    "GroceryListCreate",
    "GroceryListItemIn",
    "GroceryListItemUpdate",
    "GroceryListItemRead",
    "GroceryListRead",
]

from app.schemas.cooking_sessions import SessionChange, SessionRead, SessionStart
from app.schemas.meal_completion import CompletionRead, CompletionRequest, CompletionReview
