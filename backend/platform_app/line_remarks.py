"""Whether what the reader left over of an ingredient line names another food.

"1 lb chicken breast, plus 2 cups chicken broth" is matched to the chicken alone. The broth stays a remark that
no stock check sees, so having chicken is not having everything. Only wording that is known to describe or cut a
food, or to say how much more of it, names none: "or to taste", "cut into cubes". Any other wording may name one.
"""
from functools import cached_property
import re

from platform_app.catalog_values import counted, key
from platform_app.ingredient_parser import interpret, names_food

# These say how much of something, before or without a number.
MUCH = re.compile(r"(?:(?:an?|another|about|around|approximately|roughly|up to|extra|additional|more|some|few|little|bit|couple|several|the|their|its|of)\s+)+")
SIZE = re.compile(r"\W*(?:inch(?:es)?|in\.|cm|mm|minutes?|hours?|days?|times?|servings?|people)(?!\w)")
# A part of the food before it, as in "plus wedges to serve", unless it is a part "of" something.
PART = re.compile(r"\W*(?:pieces?|slices?|strips?|chunks?|cubes?|wedges?|halves|half|quarters?|portions?|batch(?:es)?|sprigs?|leaves|leaf|stalks?"
                  r"|fronds?|sheets?|zest|juices?|skins?|liquid|pinch(?:es)?|dash(?:es)?|splash|drizzle|sprinkle|squeeze|knob|sticks?|cloves?|handful|each"
                  r"|others?|another|more|extra)(?!\w)(?:\s+of(?!\w))?\s*")
# What follows these is a purpose or an example.
PURPOSE = re.compile(r"(?<!\w)(?:for|to|such as|like|preferably|see)(?!\w).*")
# Words that describe a food beside those the reader knows.
DESCRIBING = re.compile(
    r"(?<![\w-])(?:ground|whole|well|very|only|just|about|parts?|white|light|dark|green|red|yellow|small|medium|large|big|long|short|ripe|firm"
    r"|soft|tough|sharp|outer|inner|good|quality|best|high|low|your|favou?rite|any|colou?r|kind|brand|homemade|store-bought|temperature|room"
    r"|rinds?|seeds?|cores?|ribs|tails?|heads?|bones?|shells?|skins?|fat|ends?|roots?|necks?|bias|diagonal|crosswise|lengthwise|thickness|size"
    r"|bite-size|rings|coins|matchsticks|full-fat|unsalted|salted|unsweetened|sweetened|plain|raw|frozen|shaken|well-shaken|broken|beaten|left"
    r"|knife|fork|hand|the|an?|of|it|as|is|are|not|if|from|on|at|by|then|but|still|also|other|all|both|same|total|weight|excess|optional|needed"
    r"|necessary|desired)(?![\w-])")
BREAK = re.compile(r"[,;()+&]|(?<![\w-])(?:plus|as well as|along with|together with|and|with|or|in)(?![\w-])")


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
            for food, counted_out in self._added[words]:
                # What is left of "egg yolks" without the egg is still a food. Of "softened butter" nothing is.
                left = self._pattern.sub("\0", PURPOSE.sub("", food)).strip()
                rest = left.replace("\0", " ").strip()
                # "Seeds removed" is about the food itself, but "1 cup seeds" is one more thing to have.
                if names_food(rest) and (counted_out or names_food(DESCRIBING.sub(" ", rest).strip())) or re.search(r"\0 whites?$", left):
                    return True
        return False


def _added(words):
    """What each part of a remark is about, and whether an amount of it is given."""
    # "1 (14 oz) can dashi" is one thing.
    for part in BREAK.split(re.sub(r"(?<=\d)\s*\([^()]*\)", " ", words)):
        for need in interpret(_without(MUCH, part.strip())).requirements:
            for choice in need.choices:
                food = _without(MUCH, choice.food.casefold().strip())
                if not SIZE.match(food):
                    yield _without(PART, food), choice.amount.kind == "measured"


def _without(start, words):
    """The words without what they start with, if they do."""
    match = start.match(words)
    return words[match.end():] if match else words
