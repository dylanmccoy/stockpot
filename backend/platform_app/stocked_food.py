"""What a line says of a food that is no part of which food the household has or buys: a cut made at home, and a size.

`ingredient_parser` writes what a cook does into the state of a line, with the time that it is done: "1 onion, chopped"
is "chop after measuring" and "1 cup chopped onion" is "chop before measuring". A conversion needs both, because a cup
of chopped onion weighs less than a cup of onion does. It keeps "large" as the size, and stock has that in the basis.

Stock, shopping and readiness compare and save what `place`, `in_stock` and `basis_in_stock` give instead. "1 can sliced
olives" is the exception: they are sold sliced, so the cut stays, in words, also where the can counts by weight. Any other
state, such as cooked, and any other basis, such as a pack of 500 g, names another thing to have and stays.
"""
from collections.abc import Callable, Iterable
import re
from typing import Any, NamedTuple

from platform_app.catalog_values import key
from platform_app.ingredient_parser import ALSO_DONE, HOW, PREPS
from platform_app.units import unit_info

BEFORE, AFTER = " before measuring", " after measuring"
# The words of a cut. A person can type another state in the same way, such as "cooked before measuring".
CUTS = frozenset({*PREPS, *PREPS.values(), *HOW, *ALSO_DONE, "and"})
_DONE: dict[str, str] = {action: word for word, action in PREPS.items()}
_SIZE = r"(?:(?:extra|x) ?)?(?:small|medium|med|large|big|jumbo|xl)(?: sized?)?"
SIZES = re.compile(rf"{_SIZE}(?: ?(?:or|to|/) ?{_SIZE})*")
# A large jar holds more than another, unlike a large onion, which is one onion.
CONTAINERS = frozenset("bag bottle box can carton container envelope jar pack package packet punnet sachet tin tub".split())
# What is done at home to a food from a container too. Any other cut before it is what one buys: "1 can diced tomatoes".
_AT_HOME = frozenset("drain drained rinsed washed beat beaten".split())
_NAMED = frozenset(PREPS) - _AT_HOME


class Place(NamedTuple):
    """What tells one balance of a food from another."""

    unit: Any
    state: str
    basis: str


def place(unit: Any, state: str | None, basis: str | None, *, usable: bool = False) -> Place:
    return Place(unit, in_stock(state, unit, usable=usable), basis_in_stock(basis, unit))


def in_stock(state: str | None, unit: str | None, *, usable: bool = False, packed: bool | None = None) -> str:
    """The state that a food measured in this unit has in stock and on a shopping list.

    Whatever is done at home goes. A volume keeps what was done before it was measured: nobody knows how much of the
    plain food a cup of chopped onion is without its weight. A container keeps it too, in words, as one buys a can of
    diced tomatoes. `packed` says whether an amount is from one, when the unit does not. A number, a weight or no unit
    at all is of the plain food.

    A `usable` amount never is: 200 g of drained beans is not 200 g from the can. Its state then names another thing,
    “drained”, and only the time goes.
    """
    info = unit_info(unit, "us_customary")
    volume = info is not None and info[1] == "volume"
    stages = (state or "").split("; ")
    if usable:
        return "; ".join(in_words(each).removesuffix(AFTER) if _is_cut(each, AFTER) or not volume and _is_cut(each, BEFORE)
                         else each for each in stages)

    def kept(stage):
        if _is_cut(stage, AFTER):
            return ""
        if volume or not _is_cut(stage, BEFORE):
            return stage
        return _as_sold(stage) if (unit in CONTAINERS if packed is None else packed) else ""

    return "; ".join(filter(None, map(kept, stages)))


def state_of(choice: dict, unit: str | None, name: str = "") -> str:
    """`in_stock` for a choice of a line, which can come from a container and count by weight. `name` is of its food."""
    return in_stock(choice.get("state"), unit, usable=choice.get("basis") == "usable", packed=is_packed(choice, name))


def is_packed(choice: dict, name: str = "") -> bool:
    """Whether a choice is of containers of a cut food. A person can also write them as “cans” or “boxes”.

    Not where the name of the food has a cut: “Canned diced tomatoes” are not diced once more.
    """
    unit = key((choice.get("amount") or {}).get("unit") or "")
    container = choice.get("package") or not CONTAINERS.isdisjoint((unit, unit.removesuffix("s"), unit.removesuffix("es")))
    return bool(container) and not _names_a_cut(name)


def beside_name(state: str, unit: str | None, name: str) -> str:
    """The state of a balance or list line without a cut that the name of its food has. A merge can bring one.

    Cans of “Canned diced tomatoes” are of that cut whatever they say, as an older one can be of “chopped tomatoes”.
    """
    words = key(state).split()
    cut = CUTS.issuperset(words) and not _AT_HOME.issuperset(words)
    said = unit in CONTAINERS and _names_a_cut(name) or {*words} < {*key(name).split()}
    return "" if cut and said else state


def _names_a_cut(name: str) -> bool:
    return not _NAMED.isdisjoint(key(name).split())


def _as_sold(stage: str) -> str:
    """The cut that a food is sold with, such as “thinly sliced”, or nothing where it was only drained or washed."""
    words = " ".join(word for word in key(stage).removesuffix(BEFORE).split() if word not in _AT_HOME)
    cut = re.sub(r"^and | and$", "", re.sub(r"\band( and)+\b", "and", words))
    return "" if {*HOW, "and"}.issuperset(cut.split()) else _DONE.get(cut, cut)


def _is_cut(stage: str, when: str) -> bool:
    words = key(stage)
    return words.endswith(when) and CUTS.issuperset(words.removesuffix(when).split())


def basis_in_stock(basis: str | None, unit: str | None) -> str:
    """The package that a food in this unit comes in. “Large” is none, unless it says which container."""
    sized = unit not in CONTAINERS and SIZES.fullmatch(key((basis or "").replace("-", " ")))
    return "" if sized else basis or ""


def in_words(state: str | None) -> str:
    """A state as a cook reads it: “chopped”, or “chopped after measuring” where the time matters."""
    return "; ".join(map(_said, (state or "").split("; ")))


def _said(stage: str) -> str:
    for when in (BEFORE, AFTER):
        if stage.endswith(when):
            action = stage.removesuffix(when)
            return _DONE.get(action, action) + (AFTER if when == AFTER else "")
    return stage


def plain_last[T](saved: Iterable[T], place_of: Callable[[T], tuple[str | None, str, str]]) -> list[T]:
    """What was saved for several places of a food that are one now, so that in a dict what was saved for the plain food wins."""
    return sorted(saved, key=lambda each: place(*place_of(each)) == tuple(place_of(each)))
