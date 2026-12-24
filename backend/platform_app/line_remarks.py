"""Whether what the reader left over of an ingredient line names another food.

"1 lb chicken breast, plus 2 cups chicken broth" is matched to the chicken alone. The broth stays a remark that
no stock check sees, so having chicken is not having everything. "Or to taste" and "cut into cubes" name no food.
"""
from functools import cached_property
import re

from platform_app.catalog_values import counted, key
from platform_app.ingredient_parser import interpret, names_food

# These say how much of something, before or without a number.
_MUCH = r"(?:an?|another|about|around|approximately|roughly|up to|extra|additional|more|some|few|little|bit|couple|several|the|of)\s+"
_NUMBER = r"(?:\d|[¼-¾⅐-⅞]|(?:one|two|three|four|five|six|half)\s)"
# What adds something to the line. "And" and "with" do so only before an amount: "peeled and chopped" adds nothing.
ADDED = re.compile(rf"(?<!\w)(?:plus|as well as|along with|together with)\s+|\+\s*|(?:(?<!\w)(?:and|with)|&)\s+(?=(?:{_MUCH})*{_NUMBER}|an?\s+\w+\s+of\s)")
MUCH = re.compile(rf"(?:{_MUCH})+")
SIZE = re.compile(r"\W*(?:inch(?:es)?|in\.|cm|mm|minutes?|hours?|days?|times?|servings?|people)(?!\w)")
# A part of the food before it, as in "plus wedges to serve", unless it is a part "of" something.
PART = re.compile(r"\W*(?:pieces?|slices?|strips?|chunks?|cubes?|wedges?|halves|half|quarters?|portions?|batch(?:es)?|sprigs?|leaves|leaf|stalks?"
                  r"|fronds?|sheets?|zest|juices?|skins?|liquid|pinch(?:es)?|dash(?:es)?|splash|drizzle|sprinkle|squeeze|knob|sticks?|cloves?|handful|each|others?|another|more|extra)(?!\w)(?:\s+of(?!\w))?\s*")
PURPOSE = re.compile(r"(?<!\w)(?:for|to)(?!\w).*")


class Remarks:
    """Reads remarks with the names of one household's foods. `foods` is a `food_resolution.Foods`."""

    def __init__(self, foods):
        self._foods = foods
        self._added = {}

    @cached_property
    def _names(self):
        found = {}
        for food, names in self._foods.names.items():
            for name in names:
                found.setdefault(name, set()).add(food)
                # "Pepper" by itself is no food's name, because it means two. Either one is still a food.
                if name in ("black pepper", "white pepper"):
                    found.setdefault("pepper", set()).add(food)
        return found

    @cached_property
    def _pattern(self):
        """Every name, the longest first, so "chicken broth" is not read as "chicken"."""
        self._ordered = sorted(self._names, key=lambda name: (-len(name), name))
        return re.compile(rf"(?<!\w)(?:{'|'.join(f'({counted(name)})' for name in self._ordered)})")

    def _known(self, match):
        """The foods that a name found in a remark can mean."""
        return self._names[self._ordered[match.lastindex - 1]]

    def name_another(self, fragments, own):
        """Whether these remarks name a food that the line's own foods are not and do not stand in for."""
        def another(match):
            meant = self._known(match)
            return meant.isdisjoint(own) and not any(self._foods.relation("satisfies", food, meant) for food in own)
        for words in map(key, fragments):
            if any(map(another, self._pattern.finditer(words))):
                return True
            if words not in self._added:
                self._added[words] = [*_added(words)]
            for food in self._added[words]:
                # What is left of "egg yolks" without the egg is still a food. Of "softened butter" nothing is.
                left = PURPOSE.sub("", self._pattern.sub(" ", food)).rstrip()
                if names_food(left.strip()) or re.search(r"\s\swhites?$", left):
                    return True
        return False


def _added(words):
    """What a remark adds to its line, without the amounts, whether or not a food has that name."""
    words = re.sub(r"\([^()]*\)", " ", words) if re.search(r"\d\s*\(", words) else words
    for match in ADDED.finditer(words):
        added = ADDED.split(re.split(r"[,;()]", words[match.end():])[0])[0]
        for need in interpret(MUCH.sub("", added, count=1) if MUCH.match(added) else added).requirements:
            for choice in need.choices:
                food = choice.food.casefold().strip()
                food = MUCH.sub("", food, count=1) if MUCH.match(food) else food
                if not SIZE.match(food):
                    yield PART.sub("", food, count=1) if PART.match(food) else food
