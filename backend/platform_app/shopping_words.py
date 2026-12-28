"""What the recipe of a shopping item says of it: the words of its lines, and the measure they ask in.

Nothing here is stored. `requirement_ids` of an item names the lines, and they are read from the revision that the
item was added with. These are facts, and the page writes the words. An item keeps its exact amount: nothing here
says how much to buy, only how much one can or cup of the recipe is in the unit of the item.
"""
from collections.abc import Iterable
from fractions import Fraction as F
from functools import cached_property, lru_cache
import json
from typing import Annotated, NamedTuple, TypedDict

from pydantic import Field

from platform_app import food_redirects, typical_weights
from platform_app.catalog_values import key
from platform_app.ingredient_models import needs_in
from platform_app.measurement_evidence import usable_evidence
from platform_app.persistence import encode, execute
from platform_app.stock_check import bounds, shown_conversion
from platform_app.units import unit_info

# A long list names the same few units again and again.
_unit = lru_cache(maxsize=1024)(unit_info)


class LineMeasure(TypedDict):
    amount: Annotated[str | None, Field(description="How many of `unit` the line asks for as written. Null for a range or a choice of foods.")]
    unit: str
    size: Annotated[str | None, Field(description="What one package holds, in `size_unit`. Both are null without a package.")]
    size_unit: str | None
    one: Annotated[str, Field(description="How much one of them is in the unit of the item, exactly.")]


class RecipeLine(TypedDict):
    text: str
    recipe: Annotated[str | None, Field(description="The linked recipe that has the line, or null for the item's own.")]
    beside: Annotated[list[str], Field(description="The other foods that the line asks for.")]
    measure: Annotated[LineMeasure | None, Field(description="Null if the line is no single measure of the item's food, or someone changed the item.")]


class _Revision:
    """One saved recipe, read once for all the items that name it."""

    def __init__(self, document):
        self.title = document.get("title")
        self.convention = document.get("convention") or "us_customary"
        self.lines = document.get("ingredients") or []
        self._places = {identity: place for place, line in enumerate(self.lines) for identity in (
            line.get("id"), *(need.get("id") for need in needs_in(line.get("interpretation")))) if identity}

    def place(self, cover):
        """Where the line is that an item covers, or None if this revision has no such line."""
        return next((self._places[identity] for identity in (cover.get("requirement_id"), cover.get("ingredient_id"))
                     if identity in self._places), None)


class Recipes:
    """The recipes that these stored items came from. One read, however many items there are."""

    def __init__(self, c, household, rows: Iterable, redirects):
        self._connection, self._household, self._redirects = c, household, redirects
        self._weighed: dict[str, F | None] = {}
        self._covers = {row["id"]: [each for each in json.loads(row["requirement_ids"] or "[]") if not each["path"] or each.get("revision_id")]
                        for row in rows}
        wanted = {row["revision_id"] for row in rows if row["revision_id"]} | {
            each["revision_id"] for covers in self._covers.values() for each in covers if each["path"]}
        self._revisions = {row["id"]: _Revision(json.loads(row["document"])) for row in execute(
            c, "SELECT id,document FROM revisions WHERE id IN (SELECT value FROM json_each(:ids))", ids=encode(sorted(wanted))).mappings()}

    def title(self, row) -> str | None:
        """What the recipe of an item was called then."""
        return self._revisions[row["revision_id"]].title

    def lines(self, row) -> list[RecipeLine]:
        """The lines that an item covers, each once: those of its own recipe first, in the order of the recipe."""
        found: dict[tuple, _Covered] = {}
        for cover in self._covers[row["id"]]:
            linked = bool(cover["path"])
            revision = self._revisions.get(cover["revision_id"] if linked else row["revision_id"])
            place = revision and revision.place(cover)
            if revision is not None and place is not None:
                own = cover["revision_id"] if linked else ""
                found.setdefault((linked, own, place), _Covered(revision, revision.lines[place], linked, [])).covers.append(cover)
        # Linked recipes keep the order in which the item names them.
        order = {of: at for at, of in enumerate(dict.fromkeys(of for _, of, _ in found))}
        return [self._line(row, found[at]) for at in sorted(found, key=lambda at: (at[0], order[at[1]], at[2]))]

    def _line(self, row, covered) -> RecipeLine:
        revision, line, linked, covers = covered
        needs = needs_in(line.get("interpretation"))
        named = {cover.get("requirement_id") for cover in covers}
        mine = [need for need in needs if need.get("id") in named]
        return {"text": line["text"], "recipe": revision.title if linked else None,
                "beside": [choice["food"] for need in needs if mine and need not in mine for choice in need["choices"]],
                "measure": self._measure(row, revision.convention, line, mine, covers)}

    def _measure(self, row, convention, line, needs, covers) -> LineMeasure | None:
        if len(needs) != 1 or row["amount_edited"] or row["food_edited"] or any(cover.get("substitute") for cover in covers):
            return None
        choices = needs[0]["choices"]
        fitting = [choice for choice in choices if self._in_use(choice.get("food_id")) == self._in_use(row["food_id"])]
        if len(fitting) != 1 or not row["unit"]:
            return None
        amount = fitting[0]["amount"]
        if amount.get("kind", "measured") != "measured" or amount.get("sum"):
            return None
        found = _one(amount.get("unit") or "unit", fitting[0], row["unit"], convention) or self._weight_of_one(
            line, fitting[0], row["unit"], convention)
        if found is None:
            return None
        found["amount"] = amount.get("value") if len(choices) == 1 else None
        return found

    def _weight_of_one(self, line, choice, listed, convention) -> LineMeasure | None:
        """One cup or spoon of a food that the list counts in grams, as stock weighs it, or None where nobody knows its weight."""
        amount = choice["amount"]
        known, value = _unit(amount.get("unit"), convention), amount.get("value")
        inside = _unit(listed, convention)
        if (choice.get("package") or choice.get("per_item") or choice.get("basis") not in (None, "", "consumption") or not F(value or 0)
                or not (known and inside and (known[1], inside[1]) == ("volume", "mass"))):
            return None
        choice = food_redirects.live_choice(self._redirects, choice)
        # Many recipes have the same cup of flour, and working one out takes longer than all else about an item.
        asked = encode([convention, listed, {**typical_weights.asked(line, choice), "id": None}])
        if asked not in self._weighed:
            shown = shown_conversion(line, choice, listed, convention, self._evidence, "consumption", "")
            total = bounds(shown.get("amount")) if shown["status"] in ("exact", "estimated") else None
            # “2 cups (260 g)” weighs all of its cups, and not one.
            self._weighed[asked] = total[0] / F(value) if total and total[0] == total[1] else None
        one = self._weighed[asked]
        return {"amount": None, "unit": known[0], "size": None, "size_unit": None, "one": str(one)} if one else None

    @cached_property
    def _evidence(self):
        """What the household measured. A list asks for it only if one of its lines needs it, and then once."""
        return usable_evidence(self._connection, {"household_id": self._household})

    def _in_use(self, food):
        return food and food_redirects.resolve(self._redirects, food)


class _Covered(NamedTuple):
    revision: _Revision
    line: dict
    linked: bool
    covers: list


def _one(unit, choice, listed, convention) -> LineMeasure | None:
    """One of a recipe's units or packages in the unit that the list counts in, or None where that needs a conversion."""
    package, known = choice.get("package"), _unit(unit, convention)
    if choice.get("per_item"):
        return None
    if not package:
        one = _in(unit, listed, convention)
        return {"amount": None, "unit": known[0] if known else key(unit), "size": None, "size_unit": None, "one": str(one)} if one else None
    if known or not package.get("value") or package.get("package") or package.get("sum") or package.get("approximate"):
        return None
    size, inside = package["value"], _unit(package["unit"], convention)
    one = _in(package["unit"], listed, convention)
    full = F(size) * one if one else None
    return {"amount": None, "unit": key(unit), "size": size, "size_unit": inside[0] if inside else key(package["unit"]),
            "one": str(full)} if full else None


def _in(unit, listed, convention) -> F | None:
    ours, theirs = _unit(unit, convention), _unit(listed, convention)
    if ours and theirs:
        return ours[2] / theirs[2] if ours[1] == theirs[1] else None
    return F(1) if not ours and not theirs and key(unit) == key(listed) else None
