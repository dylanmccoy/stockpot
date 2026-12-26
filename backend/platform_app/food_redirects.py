"""Follow a household's food redirects. `catalog` and `stock` import this, so it imports neither.

A redirect makes one food stand for another in one household. Nothing that was saved is rewritten:
live work asks here which food an ID stands for now, and history keeps the ID it was saved with.
Hash or compare a request before resolving it, or a retry stops being the same request.
"""
from collections.abc import Callable, Mapping
from typing import Any, TypeVar

from fastapi import HTTPException

from platform_app.ingredient_models import needs_in
from platform_app.persistence import execute

K = TypeVar("K")
V = TypeVar("V")

# Where a plan or meal keeps the food a cook picked. Recipes use `food_id` instead.
PICKS = ("stock_food_id", "retained_food_id")


def saved(connection, household: str) -> dict[str, str]:
    """The household's redirects, each retired food with its successor.

    Refuses all of them when one loops or names a food the household cannot see, so no caller acts
    on a food that nobody can open. Load them once for a request and pass them on.
    """
    rows = execute(connection, """SELECT r.source_id, r.target_id, COUNT(f.id) AS seen FROM food_redirects r
        LEFT JOIN foods f ON f.id IN (r.source_id, r.target_id) AND (f.household_id IS NULL OR f.household_id = r.household_id)
        WHERE r.household_id = :h GROUP BY r.source_id ORDER BY r.source_id""", h=household).mappings().all()
    if any(row["seen"] < 2 for row in rows):
        raise HTTPException(404, "Catalog item not found")
    redirects = {row["source_id"]: row["target_id"] for row in rows}
    for food_id in redirects:
        resolve(redirects, food_id)
    return redirects


def path(redirects: Mapping[str, str], food_id: str) -> list[str]:
    """The food and each one it was merged into, ending at the food it stands for now."""
    found = [food_id]
    while found[-1] in redirects:
        food_id = redirects[found[-1]]
        if food_id in found:
            raise HTTPException(409, "These food redirects form a loop")
        found.append(food_id)
    return found


def resolve(redirects: Mapping[str, str], food_id: str) -> str:
    """The food an ID stands for now. `redirects` maps each retired food to its successor."""
    return path(redirects, food_id)[-1]


def standing_for(redirects: Mapping[str, str], food_id: str) -> list[str]:
    """The food and every retired food that leads to it, nearest first."""
    found = [food_id]
    for successor in found:
        found.extend(sorted(old for old, new in redirects.items() if new == successor and old not in found))
    return found


def alike(redirects: Mapping[str, str], food_id: str) -> list[str]:
    """Every ID of the same food: the one it stands for now, then the retired ones, nearest first."""
    return standing_for(redirects, resolve(redirects, food_id))


def carried(redirects: Mapping[str, str], found: Mapping[K, V], food_of: Callable[[K], str | None],
            moved: Callable[[K, str], K]) -> dict[K, V]:
    """Saved values by their place, as the live foods have them.

    A value of a retired food counts for its survivor when that has none in the same place. The
    nearest retired food wins. `food_of` reads the food in a place and `moved` puts another there.
    """
    def distance(place):
        food_id = food_of(place)
        return alike(redirects, food_id).index(food_id) if food_id else 0

    if not redirects:
        return dict(found)
    result = {}
    for place in sorted(found, key=distance):
        food_id = food_of(place)
        result.setdefault(moved(place, resolve(redirects, food_id)) if food_id else place, found[place])
    return result


def live_picks(redirects: Mapping[str, str], value: Any) -> Any:
    """A plan, meal or reply with every food a cook picked as the one it stands for now."""
    if not redirects:
        return value
    if isinstance(value, dict):
        return {name: resolve(redirects, each) if name in PICKS and each else live_picks(redirects, each)
                for name, each in value.items()}
    return [live_picks(redirects, each) for each in value] if isinstance(value, (list, tuple)) else value


def picks_as_saved(redirects: Mapping[str, str], sent: Any, stored: Any) -> Any:
    """`sent` with the stored ID of every pick that still means the same food.

    The IDs of batches are hashed from picks, so opening a saved meal after a redirect keeps them.
    """
    if not redirects:
        return sent
    if isinstance(sent, dict) and isinstance(stored, dict):
        return {name: stored[name] if name in PICKS and each and stored.get(name)
                and resolve(redirects, each) == resolve(redirects, stored[name])
                else picks_as_saved(redirects, each, stored.get(name)) for name, each in sent.items()}
    if isinstance(sent, list) and isinstance(stored, list):
        # Dishes have an ID and linked choices a path. Neither list keeps its order.
        named = {str(each.get("id") or each.get("path")): each for each in stored if isinstance(each, dict)}
        return [picks_as_saved(redirects, each, named.get(str(each.get("id") or each.get("path"))))
                if isinstance(each, dict) else each for each in sent]
    return sent


def live_choice(redirects: Mapping[str, str], choice: dict) -> dict:
    """One ingredient choice or recipe output with the food it stands for now. Its wording stays."""
    food_id = choice.get("food_id")
    return {**choice, "food_id": resolve(redirects, food_id)} if food_id and food_id in redirects else choice


def live_document(redirects: Mapping[str, str], document: dict) -> dict:
    """A recipe to plan or cook from. Never save it: a recipe keeps the food IDs it was saved with."""
    if not redirects:
        return document
    ingredients = []
    for line in document.get("ingredients") or []:
        read = line.get("interpretation")
        if needs_in(read):
            read = {**read, "requirements": [
                {**requirement, "choices": [live_choice(redirects, choice) for choice in requirement["choices"]]}
                for requirement in needs_in(read)]}
        ingredients.append({**line, "interpretation": read} if "interpretation" in line else line)
    return {**document, "ingredients": ingredients,
            **({"outputs": [live_choice(redirects, output) for output in document["outputs"]]}
               if document.get("outputs") else {})}
