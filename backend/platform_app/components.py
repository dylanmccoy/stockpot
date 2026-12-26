"""Recipe outputs and links to another household recipe's output.

A link names a child recipe, the revision last reviewed, one of its outputs and
the amount the parent needs. It copies nothing: the yield and method stay with
the child, and the graph of current recipe heads must stay free of cycles.
"""
from fractions import Fraction
from itertools import zip_longest
import json
from typing import Any, TypedDict

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from platform_app import food_redirects
from platform_app.database import one
from platform_app.engineering import normalize_quantity
from platform_app.measurements import unit_info
from platform_app.persistence import execute, uid


class ComponentModel(BaseModel):
    model_config = ConfigDict(extra="forbid", serialize_by_alias=True)


class Measure(ComponentModel):
    amount: str = Field(max_length=32)
    unit: str = Field(min_length=1, max_length=40)

    @field_validator("amount")
    @classmethod
    def positive(cls, value):
        value = normalize_quantity(value)
        if not Fraction(value):
            raise ValueError("Use an amount above zero")
        return value

    @field_validator("unit")
    @classmethod
    def named(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Name the unit")
        return value


class RecipeOutput(ComponentModel):
    """What one batch of this recipe makes. No yield means the amount is unknown."""

    id: str | None = Field(default=None, min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=300)
    food_id: str | None = Field(default=None, min_length=1, max_length=128)
    yield_: Measure | None = Field(default=None, alias="yield")


def require_whole_link(link):
    if len({value is None for value in (link.recipe_id, link.revision_id, link.output_id)}) != 1:
        raise ValueError("A link names a recipe, its reviewed revision and an output")
    return link


class ComponentUse(Measure):
    """One use of a child output. No recipe means the link needs relinking."""

    id: str | None = Field(default=None, min_length=1, max_length=128)
    label: str = Field(min_length=1, max_length=300)
    recipe_id: str | None = Field(default=None, min_length=1, max_length=128)
    revision_id: str | None = Field(default=None, min_length=1, max_length=128)
    output_id: str | None = Field(default=None, min_length=1, max_length=128)
    action_id: str | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def whole_link(self):
        return require_whole_link(self)


# The document lists this module owns, each with the keys that only mean something
# inside one household and so never leave in an export.
HOUSEHOLD_KEYS = {"outputs": ("food_id",), "components": ("recipe_id", "revision_id", "output_id")}
FIELDS = tuple(HOUSEHOLD_KEYS)


def portable(field, entry):
    return {key: value for key, value in entry.items() if key not in HOUSEHOLD_KEYS[field]}


def keep_local(field, entries, previous):
    """Give an edited export its household references back.

    They stay with the entry's ID, so renaming an output or a use keeps them.
    """
    stored = {entry["id"]: entry for entry in previous}
    keys = HOUSEHOLD_KEYS[field]
    for entry in entries:
        prior = stored.get(entry.get("id"))
        if prior and not any(entry.get(key) for key in keys):
            entry.update({key: prior[key] for key in keys if key in prior})


def reissue(document, temp_id=lambda: "temp:" + uid()):
    """Mark every output and use for a new identity, for a copy that becomes its own recipe."""
    for field in FIELDS:
        for entry in document.get(field, []):
            entry["id"] = temp_id()


def identify(entries, previous):
    """Keep the identities of the previous revision and assign one to each new entry."""
    known = {entry["id"] for entry in previous}
    claimed = set()
    for entry in entries:
        identity = entry.get("id")
        temporary = identity is not None and identity.startswith("temp:") and identity not in known
        if identity is not None and (identity in claimed or not (temporary or identity in known)):
            raise HTTPException(422, "Duplicate or foreign component identity")
        claimed.add(identity)
        entry["id"] = uid() if identity is None or temporary else identity
    return entries


def chosen_foods(connection, recipe_id, previous, outputs, offered):
    """The outputs whose food this save chose, rather than carried over.

    `offered` holds the IDs as sent, in order. A recovered draft offers an entry
    removed elsewhere back as temp:<its old ID>, so keeping that food is no choice.
    """
    before = {output["id"]: output.get("food_id") for output in previous}
    for output, sent in zip_longest(outputs, offered):
        food = output.get("food_id")
        if not food:
            continue
        if output["id"] in before:
            if food != before[output["id"]]:
                yield output
        elif not (sent and sent.startswith("temp:") and one(connection, """SELECT v.id
                FROM revisions v, json_each(v.document, '$.outputs') held
                WHERE v.recipe_id = :recipe AND json_extract(held.value, '$.id') = :identity
                  AND json_extract(held.value, '$.food_id') = :food LIMIT 1""",
                recipe=recipe_id, identity=sent.removeprefix("temp:"), food=food)):
            yield output


def validate_links(connection, actor, recipe_id, document):
    """Check every reference a revision is about to hold, inside the writing transaction."""
    from platform_app.catalog import visible

    household = actor["household_id"]
    for output in document.get("outputs", []):
        if output.get("food_id"):
            visible(connection, "foods", output["food_id"], household)
    graph = document.get("engineering") or {}
    actions = {action["id"] for action in graph.get("actions", [])}
    children = []
    for use in document.get("components", []):
        if graph.get("complete") and use.get("action_id") and use["action_id"] not in actions:
            raise HTTPException(422, "A component use names an unknown action")
        child = use.get("recipe_id")
        if not child:
            continue
        if not one(connection, "SELECT id FROM recipes WHERE id = :id AND household_id = :household",
                   id=child, household=household):
            raise HTTPException(404, "Linked recipe not found")
        reviewed = one(connection, "SELECT document FROM revisions WHERE id = :id AND recipe_id = :recipe",
                       id=use["revision_id"], recipe=child)
        if not reviewed:
            raise HTTPException(404, "Linked revision not found")
        if not any(o["id"] == use["output_id"] for o in json.loads(reviewed["document"]).get("outputs", [])):
            raise HTTPException(422, "The linked output is not part of the reviewed revision")
        children.append(child)
    reject_cycle(connection, household, recipe_id, document["title"], children)


class LinkQuestion(BaseModel):
    """The parts of a use that decide its flags. A whole use may be sent."""

    id: str | None = Field(default=None, max_length=128)
    recipe_id: str | None = Field(default=None, max_length=128)
    revision_id: str | None = Field(default=None, max_length=128)
    output_id: str | None = Field(default=None, max_length=128)
    unit: str = Field(default="", max_length=40)

    @model_validator(mode="after")
    def whole_link(self):
        return require_whole_link(self)


class Review(ComponentModel):
    components: list[LinkQuestion] = Field(max_length=100)


# What the review replies. It only documents, as in measurement_evidence.py.
class LinkedRevision(TypedDict):
    revision_id: str
    number: int
    title: str
    output: dict[str, Any] | None
    ingredients: list[str]
    steps: list[str]


class ReviewedLink(TypedDict):
    id: str | None
    flags: list[str]
    reviewed: LinkedRevision | None
    current: LinkedRevision | None


class ReviewedLinks(TypedDict):
    links: list[ReviewedLink]


def review(connection, household, uses):
    """Compare each link's reviewed revision with the child as it is now. Writes nothing."""
    redirects = food_redirects.saved(connection, household)
    return [{"id": use.id, **link_state(redirects, use, lambda recipe: find_recipe(connection, household, recipe),
                                        lambda recipe, revision: find_revision(connection, household, recipe, revision))}
            for use in uses]


def find_recipe(connection, household, recipe_id):
    return one(connection, "SELECT head_id, archived FROM recipes WHERE id = :id AND household_id = :household",
               id=recipe_id, household=household)


def find_revision(connection, household, recipe_id, revision_id):
    """One revision of a recipe of this household, or None."""
    return one(connection, """SELECT v.id, v.number, v.document FROM revisions v JOIN recipes r ON r.id = v.recipe_id
        WHERE v.id = :id AND r.id = :recipe AND r.household_id = :household""",
        id=revision_id, recipe=recipe_id, household=household)


def link_state(redirects, use, recipe_of, revision_of):
    """The flags and both sides of one link. The two functions find a recipe and one of its revisions, or None."""
    if not use.recipe_id:
        return {"flags": ["unlinked"], "reviewed": None, "current": None}
    recipe = recipe_of(use.recipe_id)
    rows = [recipe and revision_of(use.recipe_id, identity) for identity in (use.revision_id, recipe and recipe["head_id"])]
    if not all(rows):
        return {"flags": ["missing"], "reviewed": None, "current": None}
    reviewed, current = (_snapshot(row, use.output_id) for row in rows)
    output = current["output"]
    measure = (output or {}).get("yield")
    flags = [name for name, raised in (
        ("changed", reviewed["revision_id"] != current["revision_id"]),
        ("archived", recipe["archived"]),
        ("missing_output", not output),
        ("unknown_yield", output and not measure),
        ("incompatible", measure and use.unit.strip() and unit_kind(use.unit) != unit_kind(measure["unit"])),
    ) if raised]
    for side in (reviewed, current):
        side["output"] = side["output"] and food_redirects.live_choice(redirects, side["output"])
    return {"flags": flags, "reviewed": reviewed, "current": current}


def _snapshot(row, output_id):
    """What a cook needs to judge one revision of a child: its output and method."""
    document = json.loads(row["document"])
    return {"revision_id": row["id"], "number": row["number"], "title": document["title"],
            "output": next((o for o in document.get("outputs", []) if o["id"] == output_id), None),
            "ingredients": [line["text"] for line in document.get("ingredients", [])],
            "steps": [line["text"] for line in document.get("steps", [])]}


def unit_kind(unit):
    """Units of one dimension convert. Any other token only matches itself."""
    for convention in ("us_customary", "metric", "uk"):
        known = unit_info(unit, convention)
        if known:
            return known[1]
    return "token:" + " ".join(unit.casefold().split()).rstrip(".")


def dependents(connection, household, child):
    """Recipes whose retained revisions link this child. Old revisions can be restored."""
    rows = execute(connection, """SELECT r.id, h.document,
            MAX(v.id = r.head_id) AS current FROM recipes r
        JOIN revisions v ON v.recipe_id = r.id JOIN revisions h ON h.id = r.head_id
        WHERE r.household_id = :household AND r.id != :child AND EXISTS (
            SELECT 1 FROM json_each(v.document, '$.components') use
            WHERE json_extract(use.value, '$.recipe_id') = :child)
        GROUP BY r.id ORDER BY r.id""", household=household, child=child).mappings()
    return [{"id": row["id"], "title": json.loads(row["document"])["title"],
             "current": bool(row["current"])} for row in rows]


def reject_cycle(connection, household, parent, title, children, unsaved=None):
    """Follow current links along the active path. Two paths to one child are fine.

    `unsaved` maps the ID of a child that is only being previewed to its document.
    """
    titles = {parent: title}
    trail, pending, cleared = [parent], [iter(children)], set()
    while pending:
        child = next(pending[-1], None)
        if child is None:
            pending.pop()
            cleared.add(trail.pop())
        elif child == parent:
            path = [{"id": identity, "title": titles[identity]} for identity in [*trail, parent]]
            raise HTTPException(422, {"path": path, "message": "Recipe links form a cycle: "
                                      + " → ".join(node["title"] for node in path)})
        elif child not in cleared and child not in trail:
            current = (unsaved or {}).get(child)
            if current is None:
                row = one(connection, """SELECT v.document FROM recipes r JOIN revisions v ON v.id = r.head_id
                    WHERE r.id = :id AND r.household_id = :household""", id=child, household=household)
                current = json.loads(row["document"])
            titles[child] = current["title"]
            trail.append(child)
            pending.append(iter([use["recipe_id"] for use in current.get("components", []) if use.get("recipe_id")]))
