"""Whether what the reader left over of an ingredient line may name another food, or asks for more of its own.

"1 lb chicken breast, plus 2 cups chicken broth" is matched to the chicken alone. The broth stays a remark that
no stock check sees, so having chicken is not having everything. A remark names no other food only when each of
its words is known to describe or cut the line's own food, or to say how much more of it: "or to taste", "cut
into cubes", "plus more for the pan". Any word that is not listed here may be a food. "Plus 200 g butter" asks
for more of the line's own food than the stock check knows of.
"""
from functools import cached_property
import re

from platform_app.catalog_values import key, plurals
from platform_app.ingredient_parser import ALSO_DONE, COUNTED, DESCRIPTIONS, HOW, INFORMAL, PREPS, UNITS

TOKENS = re.compile(r"\w+|[^\w\s]")
PLAIN = frozenset("""
    a about additional again all also an and another any are as at away be both but by can cans each extra few for from has have if in into is it its
    just least less little lot more most not of off on one ones only or other others out over per plus possible quite rather so some still such that
    the their them then these they this to together too two three four five six seven eight nine ten eleven twelve until up use used using very when which will with without
    you your
    needed necessary desired optional preferably taste divided total
    amount bit bite couple dozen half halves number pair quarter quarters rest size sized sizes thickness third thirds weight
    batch batches bunches clove cloves cube cubes chunk chunks coin coins floret florets handfuls heads inch inches cm mm knobs leaf leaves
    matchstick matchsticks part parts piece pieces pinches portion portions ribbon ribbons ring rings round rounds serving servings sheet sheets slice
    slices spear spears sprigs stalks sticks strip strips wedge wedges
    bias crosswise diagonal diagonally lengthwise side sides hand hands knife fork spoon grater peeler
    air bowl counter fridge oven pan pans pot refrigerator room skillet surface tin tray temperature
    baking brushing coating cooking dusting finishing frying garnish garnishing greasing kneading rolling serve serve serving sprinkling drizzling tossing
    minute minutes hour hours overnight night day days time times
    c cover dice disc discs enough grease immerse ingredients lean measuring mild pin rough save separated straight temp thinning topping work
    best big brand bright chilled clean clear cold color colour cool crisp crumbly cut dark dry firm foamy fine full golden good heavy high homemade hot
    kind large light long loose low medium melted natural new plain quality raw ripe round runs sharp short skinny small smooth soft store bought tender
    thick thin tight tiny torn tough type warm well whole young
    beaten broken frozen ground left shaken split bone boneless skinless seedless
    excess inner outer bottom top tops
    note notes see above below recipe
""".split()) | {*HOW, *ALSO_DONE, *PREPS, *DESCRIPTIONS, *INFORMAL, *UNITS, *COUNTED, *COUNTED.values()}
DONE = re.compile(r"\w+(?<!e)ed|\w+(?<!jel)ly")  # "Peeled" and "tightly", but not "seed" or "jelly".
AMOUNT = re.compile(r"[\d¼-¾⅐-⅞]+(?:g|kg|ml|l|oz|lb)?")
LENGTH = re.compile(r"\d+(?:cm|mm)")
# Parts of the line's own food, as in "seeds removed". Added or with an amount they are something else to have: "1 cup seeds".
OWN_PART = frozenset("""bones core cores end ends fat head juice juices liquid neck peel pit pits rib ribs rind root roots seed seeds shell shells skin skins
    stem stems tail tails zest""".split())
WITH_IT = frozenset("juice juices zest".split())  # "1 lemon, plus zest" is of that lemon.
SIZE = frozenset("inch inches cm mm minute minutes hour hours day days".split())
END = frozenset(",;()")
ADDING = frozenset("plus & +".split())
NUMBERS = frozenset("one two three four five six seven eight nine ten eleven twelve half quarter third couple dozen another".split())
MORE = frozenset("extra additional more".split())
UNCOUNTED = frozenset("dash dashes handful handfuls knob knobs pinch pinches".split()) | INFORMAL


class Remarks:
    """Reads remarks with the names of one household's foods. `foods` is a `food_resolution.Foods`."""

    def __init__(self, foods):
        self._foods = foods
        self._read = {}

    @cached_property
    def _names(self):
        """The foods of each name, by its first word and then by all its words, in the singular and the plural."""
        found = {}
        for food, names in self._foods.names.items():
            for name in names:
                # "Pepper" by itself is no food's name, because it means two. Either one is still a food.
                for known in (name, *(["pepper"] if name in ("black pepper", "white pepper") else [])):
                    for form in {known, *plurals(known)}:
                        words = tuple(TOKENS.findall(form))
                        found.setdefault(words[0], {}).setdefault(words, set()).add(food)
        # The longest first, so "chicken broth" is not read as "chicken".
        return {first: sorted(named.items(), key=lambda pair: -len(pair[0])) for first, named in found.items()}

    def _parsed(self, remark):
        """The foods that each name in a remark can mean, whether other words may be a food too, and whether it asks for more."""
        if remark not in self._read:
            words, named, rest, at = TOKENS.findall(key(remark)), [], [], 0
            while at < len(words):
                name, foods = next(((name, foods) for name, foods in self._names.get(words[at], ())
                                    if tuple(words[at:at + len(name)]) == name), ((words[at],), None))
                if foods:
                    named.append(foods)
                rest.append(None if foods else words[at])
                at += len(name)
            self._read[remark] = named, _unclear(rest), _further(rest)
        return self._read[remark]

    def may_name_another(self, fragments, own):
        """Whether these remarks name, or may name, a food that `own` are not and do not stand in for."""
        def another(meant):
            return meant.isdisjoint(own) and not any(self._foods.relation("satisfies", food, meant) for food in own)
        return any(unclear or any(map(another, named)) for named, unclear, _ in map(self._parsed, fragments))

    def ask_for_more(self, fragments):
        """Whether these remarks add an amount to the line, as in "plus 2 tbsp for dusting"."""
        return any(self._parsed(remark)[2] for remark in fragments)


def _unclear(words):
    """Whether a word that is not known to be harmless is left. None stands for the line's own food."""
    added = amount = example = False
    for at, word in enumerate(words):
        after = words[at + 1:]
        if word in END:
            added = amount = example = False
        elif word in ADDING:
            added, amount, example = True, False, False
        elif word is not None and AMOUNT.fullmatch(word):
            amount = amount or not SIZE & {*after[:5]}
        elif word == "such" and after[:1] == ["as"]:
            example = True  # A brand or a kind of the food itself.
        elif word is None:
            # An egg white is no egg.
            if after[:1] in (["white"], ["whites"]):
                return True
        elif word in OWN_PART:
            if amount or added and word not in WITH_IT:
                return True
        elif not (example and not amount or word in PLAIN or DONE.fullmatch(word) or LENGTH.fullmatch(word) or not re.search(r"\w", word)):
            return True
    return False


def _further(words):
    """Whether an amount is added to the line. None stands for the line's own food.

    "About 3 tbsp" and "1 diced and 1 sliced" say the line's own amount again.
    """
    added = joined = False
    number = more = False
    for at, word in enumerate(words):
        after = words[at + 1:]
        if word in ADDING or word in ("well", "along", "together") and after[:1] in (["as"], ["with"]):
            added, joined, number, more = True, False, False, False
        elif word in ("and", "with", "or"):
            added, joined, number, more = added and word != "or", word != "or" and _counts(after), False, False
        elif word in END:
            # "Plus more (about 2 tbsp)" still adds.
            added, joined, number, more = added and word == "(", False, False, False
        else:
            number = number or _counts(words[at:])
            more = more or word in MORE or word == "another" and _counts(after)
            if number and (added or more or joined and word in ("for", "to")):
                return True
    return False


def _counts(words):
    """Whether these words start with an amount that someone can count, as "2 tbsp" and "a stick" but not "a pinch"."""
    if not words or words[0] is None:
        return False
    if words[0] in ("a", "an"):
        return len(words) > 1 and (words[1] is None or words[1] in {*UNITS, *COUNTED} - UNCOUNTED)
    return (words[0] in NUMBERS or bool(AMOUNT.fullmatch(words[0]))) and words[1:2] != ["pinch"]
