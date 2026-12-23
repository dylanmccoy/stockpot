"""Follow a household's food redirects. `catalog` and `stock` will import this, so it imports neither."""
from collections.abc import Mapping

from fastapi import HTTPException


def saved(connection, household: str) -> dict[str, str]:
    """The household's redirects. None is stored until P13A2a adds the table."""
    return {}


def resolve(redirects: Mapping[str, str], food_id: str) -> str:
    """The food an ID stands for now. `redirects` maps each retired food to its successor."""
    seen = {food_id}
    while food_id in redirects:
        food_id = redirects[food_id]
        if food_id in seen:
            raise HTTPException(409, "These food redirects form a loop")
        seen.add(food_id)
    return food_id


def standing_for(redirects: Mapping[str, str], food_id: str) -> list[str]:
    """The food and every retired food that leads to it, nearest first."""
    found = [food_id]
    for successor in found:
        found.extend(sorted(old for old, new in redirects.items() if new == successor and old not in found))
    return found
