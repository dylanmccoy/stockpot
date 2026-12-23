"""Finds the saved records that name a food, for the modules that own them.

Each of those modules has a `naming(connection, household, wanted)` that yields one `Use` per record.
`wanted` holds food IDs and the IDs of relationships. Only an exact ID counts, so a record that names
`food:garlic-powder` does not name `food:garlic`. `merge_preview` decides what a member may see of each.
"""
from collections.abc import Iterable, Set
from dataclasses import dataclass, field
import json
import re
from typing import Any

from platform_app.persistence import encode

# What a merge may do to a record: change it, only read it as the surviving food, or leave it alone.
EDITABLE, PINNED, IMMUTABLE = "editable", "pinned", "immutable"
# What a person wrote or reads. It can never be an ID, whatever it says.
WORDING = frozenset({"food", "text", "title", "label", "name", "note", "notes", "original", "source_text"})


@dataclass(frozen=True)
class Pick:
    """A food that open work will use, and where a saved recipe says which food that is for."""

    food: str
    revision: str
    # An ingredient of that revision, and the alternative chosen for it if that is known.
    requirement: str | None = None
    choice: str | None = None
    # Without an ingredient it is for something made: an output of that revision, or of the recipe at the
    # end of this path of linked uses. Any of its outputs if none is named.
    output: str | None = None
    path: tuple = ()
    # Whether it is taken from stock for a linked use, and not made.
    portion: bool = False
    # Where its own record keeps it, for a split that has to change it there.
    at: tuple = ()


@dataclass(frozen=True)
class Use:
    """One saved record that names a wanted ID."""

    kind: str
    group: str
    # Its ID, or its key where the table has none.
    place: str | dict
    name: str | None = None
    # Its version, or everything that can change about it.
    version: int | None = None
    content: Any = None
    # Where it names the food: the field, the wording beside it and the ID.
    uses: list[dict] = field(default_factory=list)
    # The one member who may read it, or None when the household shares it.
    owner: str | None = None
    # The foods it will still take, shop for or make. Empty for a record of the past.
    picks: list[Pick] = field(default_factory=list)


def selected(revision, selections, choices=()) -> list[Pick]:
    """The foods a plan or a meal's dish picked, also for the ingredients of its linked recipes and what is kept of them."""
    dishes = ((None, revision, selections), *((use_line(choice["path"]), choice["revision_id"], choice["selections"]) for choice in choices))
    picks = [Pick(selection["stock_food_id"], of, requirement, selection["choice_id"], at=(use, requirement))
             for use, of, chosen in dishes for requirement, selection in chosen.items() if selection.get("stock_food_id")]
    return picks + [Pick(choice["retained_food_id"], choice["revision_id"], output=choice["output_id"], at=(use_line(choice["path"]), None))
                    for choice in choices if choice.get("retained_food_id")]


def repicked(selections, choices, foods):
    """What `selected` reads, with another food in some of its places. `foods` maps the `at` of a pick to its food."""
    def put(use, chosen):
        return {requirement: {**selection, "stock_food_id": foods.get((use, requirement), selection.get("stock_food_id"))}
                if (use, requirement) in foods else selection for requirement, selection in chosen.items()}

    return put(None, selections), [
        {**choice, "selections": put(use_line(choice["path"]), choice["selections"]),
         **({"retained_food_id": foods[use_line(choice["path"]), None]} if (use_line(choice["path"]), None) in foods else {})}
        for choice in choices]


def use_line(path) -> str:
    """The name of a linked use among the lines of a recipe, by the uses that lead to it."""
    return encode(list(path))


def found(value, wanted: Set[str]) -> list[dict]:
    """Each place in a stored JSON value that holds a wanted ID, once."""
    places = {}

    def walk(item, name, wording):
        if isinstance(item, dict):
            wording = next((item[key] for key in ("text", "food", "label", "title")
                            if isinstance(item.get(key), str) and item[key]), wording)
            for key, inner in item.items():
                if key in wanted:
                    places[name, wording, key] = None
                if key not in WORDING or not isinstance(inner, str):
                    walk(inner, key, wording)
        elif isinstance(item, list):
            for inner in item:
                walk(inner, name, wording)
        elif isinstance(item, str) and item in wanted:
            places[name, wording, item] = None

    walk(value, "", None)
    return [{"field": name, "wording": wording, "id": identity} for name, wording, identity in places]


def mentioned(text: str | None, wanted: Iterable[str]) -> list[dict]:
    """The wanted IDs in text that need not be JSON, such as a pasted answer."""
    return [{"field": "text", "wording": None, "id": identity} for identity in sorted(wanted)
            if text and re.search(rf"(?<![\w:-]){re.escape(identity)}(?![\w:-])", text)]


def reading(rows, wanted: Set[str], *columns: str):
    """Each row whose JSON columns name a wanted ID, as a dict, with the places."""
    for row in rows:
        texts = [row[column] for column in columns if row[column]]
        # Most records name neither food. Reading their JSON is the slow part.
        if any(identity in text for text in texts for identity in wanted):
            if places := found([json.loads(text) for text in texts], wanted):
                yield dict(row), places
