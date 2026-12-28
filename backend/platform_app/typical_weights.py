"""What a cup or a spoon of a common food typically weighs, for a cook who never weighed one.

The figures are those of USDA in `reference_weights.json`, which `scripts/reference_weights.py` checks against its source.
They are the last choice, after what a recipe states and what the household measured, and always an estimate. A wrong one
would spoil the stock of a household without a word, so whatever is in doubt has none:

- Only weights by volume count. A piece or a stick has no one size, and drained beans are not what a can holds.
- `said` names what a line asks to weigh. A line with words that nobody read has none, except for “packed”, “melted” and
  “softened”, which count where the table has them, and for what says how much more is needed or what it is for.
- A food that the household made has none, whatever its name. Of merged foods it is what their starter foods agree on.
"""
from collections.abc import Iterable, Mapping
from fractions import Fraction as F
from functools import cache
import json
from pathlib import Path
from typing import NamedTuple

from platform_app import food_redirects
from platform_app.catalog_seed import FOODS
from platform_app.catalog_values import key
from platform_app.units import unit_info

TABLE = Path(__file__).with_name("reference_weights.json")
# Ready needs this much more than the estimate, and missing means less than this part of it. Scooped flour weighs 150 g a cup
# and spooned flour 125 g.
ENOUGH, TOO_LITTLE = F(5, 4), F(4, 5)
_BEFORE, _AFTER = " before measuring", " after measuring"
# A cup of it weighs the same. Butter is measured by its stick, whatever a cook does with it then.
_SOFT, _SOFT_FOODS = ("melted", "softened"), ("food:butter", "food:unsalted-butter")
_PACKED = ("packed", "firmly packed")


class Weight(NamedTuple):
    """What `amount` of `unit`, in US measures, weighs in grams."""

    amount: str
    unit: str
    grams: str
    source: str
    # The form of the food that was weighed, such as fresh.
    form: str

    @property
    def density(self) -> F:
        info = unit_info(self.unit, "us_customary")
        assert info, "Only rows by volume are read"
        return F(self.grams) / (F(self.amount) * info[2])


# By what is measured, as `said` names it. Without a word it is the food as it is bought.
Weights = Mapping[str, Weight]


@cache
def _table() -> dict[str, dict[str, Weight]]:
    """Every row by volume, by its starter food."""
    foods: dict[str, dict[str, Weight]] = {}
    forms = {"food:" + slug: form for slug, _, form, _ in FOODS}
    for row in json.loads(TABLE.read_text(encoding="utf-8"))["weights"]:
        info = unit_info(row["unit"], "us_customary")
        if info and info[1] == "volume" and "drain" not in row["preparation"]:
            measured = row["state"] or row["preparation"] and row["preparation"] + _BEFORE
            foods.setdefault(row["food_id"], {})[measured] = Weight(
                row["amount"], row["unit"], row["grams"], "USDA FoodData Central " + row["fdc_id"], forms[row["food_id"]])
    for food, weights in foods.items():
        for measured in [*weights]:
            # “1 cup walnuts, chopped” is a cup of whole ones. The food has to be one that is measured both ways.
            if measured.endswith(_BEFORE) and "" in weights:
                weights[measured.removesuffix(_BEFORE) + _AFTER] = weights[""]
        if packed := weights.get("pack" + _BEFORE):
            weights.update(dict.fromkeys(_PACKED, packed))
        if food in _SOFT_FOODS:
            weights.update(dict.fromkeys(_SOFT, weights[""]))
    return foods


def rows() -> dict[str, dict[str, Weight]]:
    """The weight of each starter food, by what is measured. A copy, for who checks them all."""
    return {food: dict(weights) for food, weights in _table().items()}


class TypicalWeights:
    """The weights of one household's foods as they are merged now."""

    def __init__(self, redirects: Mapping[str, str]):
        behind: dict[str, set[str]] = {}
        for food in redirects:
            behind.setdefault(food_redirects.resolve(redirects, food), set()).add(food)
        self._merged = {food: _agreed([each for each in (*retired, food) if _is_starter(each)]) for food, retired in behind.items()}

    def of(self, food_id: str | None) -> Weights | None:
        """The weights of a food in use, or None."""
        if not food_id:
            return None
        return self._merged[food_id] if food_id in self._merged else _table().get(food_id)


def _is_starter(food: str) -> bool:
    return food.startswith("food:")


def _agreed(foods: Iterable[str]) -> Weights | None:
    """What all of these weigh alike. One without a weight agrees with none."""
    known = [_table().get(food) or {} for food in foods]
    if not known:
        return None
    first, *others = known
    return {measured: weight for measured, weight in first.items()
            if all(measured in other and other[measured].density == weight.density for other in others)} or None


def said(line: dict, choice: dict) -> str | None:
    """What this choice of an ingredient line asks to weigh, in the words of `Weights`, or None when that is in doubt.

    The reader keeps “cooked” in “1 cup rice, cooked” as a remark. It is no state, so the line would take that weight from
    raw rice. Outside a state only the few words count that leave the food what it is in stock, and else what says how much
    more is needed or what it is for.
    """
    if choice.get("size"):
        return None
    left = unread(line)
    stages = [stage for stage in (choice.get("state") or "").split("; ") if stage]
    done = [each for each in choice.get("preparation") or [] if not any(stage.startswith(each + " ") for stage in stages)]
    beside = [*map(key, done), *left]
    words = [*map(key, stages), *beside]
    if len(words) > 1 or not {*beside} <= {*_PACKED, *_SOFT}:
        return None
    return words[0] if words else ""


def asked(line: dict, choice: dict) -> dict:
    """A choice that also names what it asks to weigh, for `of_choice` and `measured_as`. One without that has no typical weight."""
    return {**choice, "weighed_as": said(line, choice), "unread": bool(unread(line))}


def as_bought(line: dict, choice: dict) -> bool:
    """Whether a cup of this choice is a cup of the food as it is bought. A cup of chopped onion is not, nor one in doubt."""
    words = said(line, choice)
    return words is not None and (words in ("", *_PACKED, *_SOFT) or words.endswith(_AFTER))


def unread(line: dict) -> list[str]:
    """The remarks of a line that can change what a cup of its food weighs."""
    from platform_app import line_remarks  # Takes 0.2 s to load, and each evaluation run is a process of its own.

    return line_remarks.beyond_more((line.get("interpretation") or {}).get("unresolved") or [])


def measured_as(weights: Weights | None, choice: dict) -> list[dict]:
    """How to ask for the household's own weight of a choice, one after another. None is right for a line with words nobody read.

    A cup of melted butter is a cup of butter, and brown sugar is packed to be measured, so what the household weighed counts
    for those too. It saves neither word with it, unless it weighed both.
    """
    measured = choice.get("weighed_as")
    if measured in (*_PACKED, *_SOFT) and measured in (weights or {}):
        plain = {**choice, "preparation": [], "unread": False}
        return [{**plain, "state": state} for state in (measured, *(["pack" + _BEFORE] if measured in _PACKED else []), "")]
    return [] if choice.get("unread") else [choice]


def of_choice(weights: Weights | None, choice: dict) -> Weight | None:
    """The one of these weights that is of what the choice asks for, or None."""
    measured = choice.get("weighed_as")
    weight = weights.get(measured) if weights and measured is not None else None
    form = {*key(choice.get("form_constraint") or "").split()}
    return weight if weight and form <= {*key(weight.form).split()} else None
