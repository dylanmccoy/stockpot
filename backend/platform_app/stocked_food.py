"""What a line says of a food that is no part of which food the household has or buys: a cut made at home, and a size.

`ingredient_parser` writes what a cook does into the state of a line, with the time that it is done: "1 onion, chopped"
is "chop after measuring" and "1 cup chopped onion" is "chop before measuring". A conversion needs both, because a cup
of chopped onion weighs less than a cup of onion does. It keeps "large" as the size, and stock has that in the basis.

Stock, shopping and readiness compare and save what `place`, `in_stock` and `basis_in_stock` give instead. Any other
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


class Place(NamedTuple):
    """What tells one balance of a food from another."""

    unit: Any
    state: str
    basis: str


def place(unit: Any, state: str | None, basis: str | None, *, usable: bool = False) -> Place:
    return Place(unit, in_stock(state, unit, usable=usable), basis_in_stock(basis, unit))


def in_stock(state: str | None, unit: str | None, *, usable: bool = False) -> str:
    """The state that a food measured in this unit has in stock and on a shopping list.

    Whatever is done at home goes. Only a volume keeps what was done before it was measured: nobody knows how much of
    the plain food a cup of chopped onion is without its weight. A number, a weight or no unit at all is of the plain food.

    A `usable` amount never is: 200 g of drained beans is not 200 g from the can. Its state then names another thing,
    “drained”, and only the time goes.
    """
    info = unit_info(unit, "us_customary")
    volume = info is not None and info[1] == "volume"
    stages = (state or "").split("; ")
    if usable:
        return "; ".join(in_words(each).removesuffix(AFTER) if _is_cut(each, AFTER) or not volume and _is_cut(each, BEFORE)
                         else each for each in stages)
    kept = [each for each in stages if not _is_cut(each, AFTER) and (volume or not _is_cut(each, BEFORE))]
    return state or "" if len(kept) == len(stages) else "; ".join(kept)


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
