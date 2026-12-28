"""What the card of a recipe shows without a look at stock: its facts, its picture or drawing and its cooks. Reads only.

What a revision says never changes, so each is parsed and drawn once and then kept. Its drawing also comes from the
names of its foods, and those are compared again each time.
"""
import json
from typing import NamedTuple, TypedDict

from platform_app import food_redirects, recipe_drawings, recipe_facts, recipe_pictures, recipe_tags
from platform_app.persistence import encode, execute
from platform_app.questions import Asked, weight

CLEAN_PLATES = 5  # The rating a cook gives when everything was eaten.
NEVER = {"cooked_count": 0, "last_cooked_at": None, "last_rating": None, "clean_plates_count": 0, "last_note": None}


# What the route replies. These only document, as in measurement_evidence.py.
class RecipeCard(TypedDict):
    id: str
    revision_id: str
    title: str
    servings: int | None
    total_minutes: int | None
    picture: recipe_pictures.RecipePicture
    drawing: recipe_pictures.DrawnDish | None
    cooked_count: int
    last_cooked_at: str | None
    last_rating: int | None
    clean_plates_count: int
    tags: list[recipe_tags.RecipeTag]


class CardList(TypedDict):
    recipes: list[RecipeCard]


class _Written(NamedTuple):
    """What one revision says, and the drawing for it."""

    facts: dict
    drawing: dict | None
    names: tuple  # Each food that the drawing asked for, with the name it had.
    size: int


def _write(document, names):
    asked = {}

    def name_of(food_id):
        asked[food_id] = names.get(food_id)
        return asked[food_id]
    facts = {"title": document["title"], **{name: document.get(name) for name in recipe_facts.FIELDS}}
    drawing = recipe_drawings.draw(document, Asked(name_of))
    return _Written(facts, drawing, tuple(asked.items()), weight((facts, drawing, tuple(asked.items()))))


class Cards:
    """The cards of these recipes, `(recipe_id, revision_id)`, in one snapshot. `names` has the name of each food in use by every ID it has.

    `kept` is a `kept_results.KeptResults` to use and to fill with `keep`.
    """

    def __init__(self, connection, household, recipes, names, kept=None):
        self._household, self._names, self._kept = household, names, kept
        identities = [recipe_id for recipe_id, _ in recipes]
        self._pictures = recipe_pictures.pictures(connection, household, identities)
        only = identities[0] if len(identities) == 1 else None
        self._cooks = _cooks(connection, household, only)
        self._tags = recipe_tags.of_recipes(connection, household, only)
        before = kept and kept.get("cards", household) or {}
        self._written = {revision_id: before[revision_id] for _, revision_id in recipes
                         if revision_id in before and self._still_true(before[revision_id])}
        self._new = len(self._written) < len(before)

    def _still_true(self, written):
        return all(self._names.get(food_id) == name for food_id, name in written.names)

    def __contains__(self, revision_id):
        """Whether `of` needs no document for this revision."""
        return revision_id in self._written

    def of(self, recipe_id, revision_id, document):
        """One card. `document` is the text of the revision."""
        if revision_id not in self._written:
            self._written[revision_id], self._new = _write(json.loads(document), self._names), True
        written, picture = self._written[revision_id], self._pictures[recipe_id]
        return {"id": recipe_id, "revision_id": revision_id, **written.facts, "picture": picture,
                "drawing": picture["drawing"] or written.drawing,
                **{name: value for name, value in self._cooks.get(recipe_id, NEVER).items() if name != "last_note"},
                "tags": self._tags.get(recipe_id, [])}

    def keep(self):
        if self._kept and self._new:
            self._kept.put("cards", self._household, value=self._written, size=weight([*self._written]) + sum(each.size for each in self._written.values()))


def begin(connection, actor, kept):
    """Every card, in the order of the recipe list, for `turns.read_in_pieces`."""
    household = actor["household_id"]
    recipes = [(row["id"], row["revision_id"]) for row in execute(connection, """SELECT id, head_id AS revision_id FROM recipes
        WHERE household_id = :household AND NOT archived ORDER BY id""", household=household).mappings()]
    redirects = food_redirects.saved(connection, household)
    names = dict(execute(connection, "SELECT id, name FROM foods WHERE household_id IS NULL OR household_id = :household",
                         household=household).all())
    names.update({retired: names[food_redirects.resolve(redirects, retired)] for retired in redirects})
    cards = Cards(connection, household, recipes, names, kept)
    documents = dict(execute(connection, "SELECT id, document FROM revisions WHERE id IN (SELECT value FROM json_each(:wanted))",
                             wanted=encode([revision_id for _, revision_id in recipes if revision_id not in cards])).all())

    def work():
        found = []
        for recipe_id, revision_id in recipes:
            if revision_id not in cards:
                yield
            found.append(cards.of(recipe_id, revision_id, documents.get(revision_id)))
        cards.keep()
        return found
    return work()


# How often it was cooked


def _cooks(connection, household, recipe_id=None):
    """How often each recipe was cooked and what cooks last said of it.

    A cook session counts once for a recipe, also with several dishes of it, by the rating given last. That is the one
    of its latest record, or in one record the one of the later dish. A rating has the time of the record that holds it.
    """
    found = {}
    for row in execute(connection, """
            SELECT recipe_id, id AS cook, created_at, json_extract(result, '$.rating') AS rating,
                json_extract(result, '$.feedback') AS note, rowid AS place, 0 AS dish FROM cook_records
            WHERE household_id = :household AND (:recipe IS NULL OR recipe_id = :recipe)
        UNION ALL
            SELECT json_extract(scope.value, '$.recipe_id'), s.id, r.created_at, json_extract(scope.value, '$.rating'),
                json_extract(scope.value, '$.note'), r.rowid, scope.key
            FROM meal_cook_records r JOIN cook_sessions s ON s.id = r.cook_session_id, json_each(r.result, '$.scopes') scope
            WHERE s.household_id = :household AND json_extract(scope.value, '$.batch_id') IS NULL
                AND (:recipe IS NULL OR json_extract(scope.value, '$.recipe_id') = :recipe)
                AND r.id NOT IN (SELECT record_id FROM meal_cook_undos)
            ORDER BY created_at, place, dish""", household=household, recipe=recipe_id).mappings():
        said = found.setdefault(row["recipe_id"], {"ratings": {}, "last": {}})
        said["ratings"].setdefault(row["cook"], None)
        said["last"]["last_cooked_at"] = row["created_at"]
        if row["rating"] is not None:
            said["ratings"][row["cook"]] = said["last"]["last_rating"] = row["rating"]
        if (row["note"] or "").strip():
            said["last"]["last_note"] = row["note"].strip()
    return {recipe: {**NEVER, **said["last"], "cooked_count": len(said["ratings"]),
                     "clean_plates_count": [*said["ratings"].values()].count(CLEAN_PLATES)} for recipe, said in found.items()}


def last_said(connection, household, recipe_id):
    """The newest rating and the newest note that a cook gave this recipe. One without a note hides no older one."""
    cooks = _cooks(connection, household, recipe_id).get(recipe_id, NEVER)
    return {name: cooks[name] for name in ("last_rating", "last_note")}
