"""Schema definitions and exports."""

from app.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    RegisterRequest,
    TokenResponse,
    UserMini,
    UserRead,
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
from app.schemas.meal_requirements import (
    MealGroceryRequest,
    MealRequirement,
    MealRequirementSource,
    MealRequirementsRead,
    MealRequirementsRequest,
)
from app.schemas.meals import MealCreate, MealDishIn, MealDishRead, MealRead
from app.schemas.inventory import (
    InventoryItemCreate,
    InventoryItemRead,
    InventoryItemUpdate,
)
from app.schemas.recipe import (
    AvailabilityLine,
    AvailabilityReport,
    RecipeBase,
    RecipeCreate,
    RecipeIngredientIn,
    RecipeIngredientRead,
    RecipeRead,
    RecipeStepIn,
    RecipeUpdate,
)

__all__ = [
    # Common
    "ORMModel",
    # Auth
    "RegisterRequest",
    "ChangePasswordRequest",
    "LoginRequest",
    "UserMini",
    "UserRead",
    "TokenResponse",
    # Recipe
    "RecipeBase",
    "RecipeCreate",
    "RecipeUpdate",
    "RecipeRead",
    "RecipeIngredientIn",
    "RecipeStepIn",
    "RecipeIngredientRead",
    "AvailabilityLine",
    "AvailabilityReport",
    # Cook logs
    "CookRequest",
    "CookDeductionRead",
    "CookLogRead",
    "CookLogList",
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
