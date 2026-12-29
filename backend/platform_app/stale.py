"""Refusals of an edit that started from something no longer current.

The client reads `code`, never `message`. Do not change a code once it ships. See the
API conventions in docs/platform/api-conventions.md.
"""
from typing import Literal

from fastapi import HTTPException

Code = Literal[
    "challenge_changed",
    "cook_session_changed",
    "cooking_plan_changed",
    "doubts_changed",
    "engineering_conversion_changed",
    "evidence_changed",
    "grocery_list_changed",
    "household_settings_changed",
    "import_changed",
    "import_link_changed",
    "import_task_changed",
    "interface_preferences_changed",
    "kitchen_settings_changed",
    "layout_changed",
    "learning_evidence_changed",
    "linked_recipe_changed",
    "meal_changed",
    "package_size_changed",
    "picture_changed",
    "planned_meal_changed",
    "preview_changed",
    "proposal_changed",
    "recipe_changed",
    "recognition_changed",
    "response_changed",
    "shopping_item_changed",
    "stock_changed",
    "tag_changed",
    "training_consent_changed",
    "transcript_changed",
    "update_changed",
    "view_preferences_changed",
]


def stale_edit(code: Code, message: str, **current):
    """A 409 to raise. `current` is what the server has now, such as `version`."""
    return HTTPException(409, {"code": code, "message": message, **current})


def recipe_changed(recipe, message="This recipe changed. Your edits are preserved. "
                                   "Reopen the latest version to continue."):
    return stale_edit("recipe_changed", message, current_revision=recipe["revision_id"])
