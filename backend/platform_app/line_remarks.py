"""Whether what the reader left over of an ingredient line names another food.

"1 lb chicken breast, plus 2 cups chicken broth" is matched to the chicken alone. The broth stays a remark that
no stock check sees, so having chicken is not having everything. "Or to taste" and "cut into cubes" name no food.
"""
from functools import cached_property
import re

from platform_app.catalog_values import counted, key
from platform_app.ingredient_parser import interpret, names_food

# A second amount and what it is of, as in "plus 2 cups dashi". Only this wording proves a food that no list has.
ADDED = re.compile(r"(?:(?<!\w)(?:plus|and|with)|&|\+)\s+(?=an?\s|\d|[¼-¾⅐-⅞]|(?:one|two|three|four|five|six|half)\s)")
# These follow an amount that is no second food, as in "with 1 inch of fat" or "and 2 more".
SIZES = re.compile(r"\W*(?:inch|inches|cm|mm|minutes?|hours?|days?|times?|pieces?|slices?|strips?|chunks?|cubes?|halves|half|quarters?|portions?"
                   r"|batch(?:es)?|servings?|people|of|more|extra|little|bit|few|lot|each|other|another)\b")


class Remarks:
    """Reads remarks with the names of one household's foods. `foods` is a `food_resolution.Foods`."""

    def __init__(self, foods):
        self._foods = foods
        self._read = {}

    @cached_property
    def _names(self):
        found = {}
        for food, names in self._foods.names.items():
            for name in names:
                found.setdefault(name, set()).add(food)
                # "Pepper" by itself is no food's name, because it means two. Either one is still a food.
                if name.endswith(" pepper"):
                    found.setdefault("pepper", set()).add(food)
        return found

    @cached_property
    def _pattern(self):
        """Every name, the longest first, so "chicken broth" is not read as "chicken"."""
        self._ordered = sorted(self._names, key=lambda name: (-len(name), name))
        return re.compile(rf"(?<!\w)(?:{'|'.join(f'({counted(name)})' for name in self._ordered)})")

    def _named(self, words):
        """The foods that each name in these words can mean, and whether an amount of an unknown food is left."""
        if words not in self._read:
            named = []

            def take(match):
                named.append(self._names[self._ordered[match.lastindex - 1]])
                return "\0"
            rest = self._pattern.sub(take, key(words))
            self._read[words] = named, any(_adds_food(rest[match.end():]) for match in ADDED.finditer(rest))
        return self._read[words]

    def name_another(self, fragments, own):
        """Whether these remarks name a food that the line's own foods are not and do not stand in for."""
        def another(meant):
            return meant.isdisjoint(own) and not any(self._foods.relation("satisfies", food, meant) for food in own)
        return any(unknown or any(map(another, named)) for named, unknown in map(self._named, fragments))


def _adds_food(words):
    """Whether an amount of something starts here."""
    words = re.split(r"[,;()\0]|(?<!\w)(?:plus|and|with)(?!\w)", words)[0].strip()
    return any(choice.amount.kind == "measured" and names_food(choice.food) and not SIZES.match(choice.food.casefold())
               for need in interpret(words).requirements for choice in need.choices) if words else False
