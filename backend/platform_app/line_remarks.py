"""Whether what the reader left over of an ingredient line asks for nothing else.

"1 lb chicken breast, plus 2 cups chicken broth" is matched to the chicken alone. The broth stays a remark that no
stock check sees, so having chicken is not having everything.

A remark is harmless only when each of its clauses is, from its first word to its last, one of a few closed phrases.
Words are never judged by themselves: "leaves" is fine in "leaves only" and proves nothing in "plus lime leaves". So
wording that nobody thought of is unclear and never harmless. When a harmless one is unclear, add a phrase, not a word.

    STATE    how the line's own food is or gets: "peeled and cut into 1/2-inch cubes", "leaves and tender stems"
    ENOUGH   "or to taste", "if needed", "for serving", "divided", "see note"
    SAME     the line's own amount again, in brackets or after "about", as long as nothing was added before it
    SPLIT    "1 beaten and 1 whole"
    MORE     "plus more for the pan": no number, no container, no noun but the food itself or a cut of it

An amount that is added ("plus 2 tbsp for dusting") is a further one. Anything else may be another food.
"""
from fractions import Fraction as F
from functools import cached_property, lru_cache
import re

from platform_app.catalog_values import key, plurals
from platform_app.ingredient_parser import ALSO_DONE, HOW, PREPS, UNITS, WORDS
from platform_app.units import unit_info

NOTHING, FURTHER, UNKNOWN = "nothing", "further", "unknown"


def _one(words):
    """A pattern for one of these words or phrases, the longest first."""
    listed = sorted({*(words.split("|") if "|" in words else words.split())}, key=lambda word: (-len(word), word))
    # Atomic, so a word that matches is never tried a second way. A long remark would take minutes otherwise.
    return "(?>" + "|".join(map(re.escape, listed)) + r")(?!\w)"


# --- Words, by the only place where they may stand ---
# These leave it the same food. A word that can make another product is not here: dried, ground, frozen, smoked, sweetened, a color.
CUT = " ".join([*PREPS, *HOW, *ALSO_DONE, "melted softened crumbled shredded crushed torn julienned snipped shaved sifted"])
STATE_WORDS = _one("|".join([*CUT.split(), "patted dry", "patted very dry", "freshly ground", "coarsely ground", "finely ground"]) + "|" + "|".join("""
    mashed pureed smashed whisked squeezed cold warm fresh chilled cooled warmed hot unpeeled scrubbed cleaned husked hulled deveined thawed defrosted
    separated cut broken pounded butterflied scored tied untied zested juiced soaked packed removed discarded reserved picked split shaken stirred
    spooned leveled levelled skinned boned deboned pressed wiped flattened shaped cooked uncooked toasted blanched steamed boiled undrained unsalted
    salted unsweetened unrefined filtered refrigerated blended strained sieved loosely tightly firmly well gently slightly partially evenly diagonally
    lengthwise crosswise overnight rough fine thin thick small medium large big short long soft firm ripe unripe tender whole raw lean mild sharp
    smooth clean natural plain organic boneless skinless seedless quality good best very just still again apart open only spicy not too preferred
    preferably left""".split()))
ADJECTIVES = _one("the their its a any light dark pale white green red yellow inner outer pin tender thick thin tough woody small large excess own")
PARTS = _one("bones bone core cores end ends fat head heads juice juices leaf leaves liquid peel pit pits root roots rind ribs seed seeds "
            "shell shells skin skins stalk stalks stem stems tail tails top tops zest part parts pith membrane membranes gills sprigs")
CUTS = _one("batons bits bite chunks coins cubes cube dice disc discs florets half halves matchsticks pieces piece quarters ribbons rings rounds slices slice "
           "spears strips thirds wedges sticks fillets chop chops")
# What a cook cuts from the food itself, by food. Of lime juice there are no wedges.
CITRUS = frozenset("food:lemon food:lime food:orange".split())
HERBS = frozenset("food:parsley food:cilantro food:mint food:fresh-basil food:fresh-dill food:fresh-thyme food:fresh-rosemary food:fresh-oregano food:fresh-sage".split())
CUT_FROM = {"wedges": CITRUS, "slices": CITRUS, "zest": CITRUS, "sprigs": HERBS}
WITH_IT = _one("skin skins tail tails shell shells bone bones head heads fat rind stem stems juice juices top tops")
TOOL = _one("knife fork spoon grater peeler mallet")
LENGTH = r"(?:about )?#(?: |-)?(?:inches|inch|in|cm|mm)(?!\w)(?! \w*(?:rack|piece of))"
TIME = r"# (?:minutes|minute|min|hours|hour|days|day)"
MEASURE = _one("tsp teaspoon teaspoons tbsp tbs tablespoon tablespoons cup cups c g gram grams kg ml l liter liters litre litres oz ounce ounces lb lbs "
              "pound pounds pint pints quart quarts stick sticks clove cloves")
# Why more of it is needed. Any other noun may be a second food or a second use of it.
DOING = _one("serving garnish garnishing dusting greasing brushing drizzling sprinkling frying sauteing searing cooking baking coating kneading rolling finishing "
            "topping tossing seasoning thinning dipping spreading shaping boiling rubbing decoration decorating oiling flouring")
DO = _one("serve garnish grease dust brush drizzle sprinkle finish top coat cover season thin decorate toss")
PLACE = _one("pan|pans|baking pan|baking dish|baking sheet|baking sheets|baking tray|cake pan|cake tin|loaf pan|muffin tin|frying pan|dish|tin|tray|pot|skillet"
            "|griddle|grill|grates|bowl|counter|board|work surface|worktop|surface|countertop|hands|top|tops|parchment|foil|rolling pin|table")
MIX = _one("dough crust filling topping sauce glaze batter frosting marinade dressing")  # Only after "the": "for serving sauce" may be a sauce.
TARGET = rf"(?: (?:on |over |in )?(?:(?:(?:the|your|a) )?{PLACE}|the {MIX}))"
PURPOSE = (rf"(?:for (?:{DOING}(?: (?:and|or) {DOING})?{TARGET}?|(?:(?:the|your) )?{PLACE}(?: and {PLACE})?|the {MIX})"
           rf"|to {DO}(?: (?:and|or) {DO})?{TARGET}?)")
TASTE = (r"(?:(?:adjust )?(?:to|or to|according to) (?:your )?taste|(?:only |just )?(?:if|as|when) (?:you like|you prefer|needed|desired|required|necessary|wanted|frozen|using)"
         r"|if possible)")
ENOUGH = rf"(?:(?:or |and )?(?:{TASTE}|{PURPOSE}|enough {PURPOSE})(?: {PURPOSE}| {TASTE})?)"
SOME = _one("more|extra|additional|some|some more|some extra|a little|a little more|a little extra|a bit|a bit more|a pinch|a pinch more|less")
MORE = (rf"(?:(?:or|and|with|then) )?(?:plus )?(?:(?:slightly |a )?{SOME})(?: {_one(CUT)})*(?: @)?(?: {ENOUGH})?"
        rf"|(?:plus|with) (?:(?:more|extra|some|additional) )?(?:{_one(CUT)} )*(?:@ )?(?P<cut>{_one(' '.join(CUT_FROM))})(?: {ENOUGH})?")
NOTE = (r"(?:please )?see (?:the )?(?:recipe )?(?:notes?|above|below)(?: (?:above|below))?|(?:divided|optional)(?: topping| garnish)?|or so"
        r"|(?:any|or another) (?:kind|variety|color|colour|type|brand|size)(?: will do| works)?")
INTO = rf"(?:(?:in|into|to) (?:(?>{_one('about|a|bite size|bite sized|size|sized')}|{LENGTH}|#|{STATE_WORDS}|{CUTS}) )*{CUTS}(?: {LENGTH})?(?: (?:thick|long|wide)(?!\w))?)"
FACT = (rf"(?:(?:at )?room temp(?:erature)?|{LENGTH}(?: (?:thickness|thick|long|wide|diameter)(?!\w))?|on (?:the|a) (?:bias|diagonal)|with a (?:\w+ )?{TOOL}"
        rf"|(?:for |about )?{TIME}|(?:straight )?(?:from|in) the (?:fridge|freezer|refrigerator)|to (?:a |about )?{LENGTH}(?: (?:thickness|thick)(?!\w))?|until {STATE_WORDS}"
        rf"|(?:skin|bone|tails?|shells?|rind|fat|stems?) (?:on|in|off|free)(?!\w)|bite sized? {CUTS}|full fat|low fat|fat free|(?:from|if) (?:frozen|fresh|large|small|thick|whole|dry|cold)(?!\w)|(?:into|in) (?:a |the )?measuring cups?|leveled off|{INTO}|{STATE_WORDS})")
FACTS = rf"(?:{FACT}(?: {FACT})*+)"
PART = rf"(?:(?:with|without|in) (?:{LENGTH} (?:of )?)?(?:{ADJECTIVES} )*+{WITH_IT}|(?:{ADJECTIVES} (?:and (?={ADJECTIVES}))?)*+{PARTS})(?: (?:left )?(?:(?:on|in|off|intact)(?!\w)|{FACTS}))?"
JOIN = "(?:and then|and|or|but|then)"
STATE = rf"(?:(?:and|but|then) {FACTS}|{PART}|{FACTS})(?: {JOIN} (?:{PART}|{FACTS}))*+"
HEDGE = "(?:about|approximately|approx|roughly|around|from|or about)"
AGAIN = rf"# ?(?:(?>{STATE_WORDS}|to) )*(?:{MEASURE}|{CUTS}|@)?(?: (?:{FACTS}|each|total|in total))?"
SAME = re.compile(rf"{HEDGE} {AGAIN}(?: (?:\(|or) ?{AGAIN})?")
SAME_INSIDE = re.compile(AGAIN)
EACH = re.compile(rf"# {MEASURE} (?:each|total|in total|(?:is|equals|=) # {MEASURE})")
SPLIT = re.compile(rf"#(?: {MEASURE})? {FACTS}(?: and #(?: {MEASURE})? {FACTS})++")
HALF = "and a half"
OF = re.compile(rf"#(?: ({MEASURE}))?")
CLOSED = re.compile(rf"(?!{PARTS}$)(?:{STATE}|{FACTS}(?: {JOIN} {FACTS})* {PURPOSE})(?!.)|{ENOUGH}|{NOTE}|{HALF}")
ASKS = re.compile(rf"(?:{MORE})")
AMOUNT = r"(?:#|an?|half an?)"
ADDS = re.compile(rf"(?:(?:plus|and|with|then|or) )?(?:(?:another|an extra|an additional|about|up to|extra|additional) )*(?:{AMOUNT}(?= )|#|another)"
                  rf"(?: (?:extra|additional|more|whole|heaping|scant|large|small))*(?: {MEASURE})?(?: (?:extra|additional|more|of))*"
                  rf"(?: {FACTS})??(?: @)?(?: {_one(CUT)}| {INTO})*(?: {ENOUGH})?")

FIGURE = r"\d+(?:[.,/]\d+)?(?: \d+/\d+)?"
NUMBERS = re.compile(rf"(?<![\w.])(?:{FIGURE}\s*(?:-|to)\s*)?(?P<last>{FIGURE})(?![\d/])"
                     rf"|(?<!\w)(?:a )?(?P<word>{'|'.join(WORDS)}|half an?|couple|several|few|dozen|quarter|third)(?: of)?(?: an?)?(?!\w)")
LIMIT = 200  # Characters. A longer remark is no note about one food.


@lru_cache(maxsize=8192)  # Every read of the recipe list asks for the same food names and remarks.
def _plain(words):
    """The remark in small letters, with hyphens as spaces and "#" for every number, and those numbers. Of a range the last counts."""
    said = re.sub("[⁄∕]", "/", key(re.sub(r"(?<=\d)(?=[¼-¾⅐-⅞])", " ", words)))
    # "@", "$" and "#" get a meaning below, so a remark may not bring its own.
    said = re.sub("[@$#]", " ? ", said)
    said = re.sub("[‐-―−]", "-", said).replace("~", " about ").replace("*", " ").replace("&", " and ").replace("+", " plus ")
    said = re.sub(r"(?<=\d)\s*(?:\"|”|″)", " inch ", said).replace("’", "'")
    said = re.sub(r"(?<=[a-z])\.(?=\s|$|[),;])", " ", said).replace("as well as", " plus ").replace("along with", " plus ")
    said = re.sub(rf"\(\s*(?:about )?{FIGURE}\s*(?:cm|mm|inch|inches)\s*\)", " ", said)  # "1 inch (2.5 cm) pieces"
    said = re.sub(r"(?<!\w)(washed|rinsed) and (?:patted )?dried(?!\w)", r"\1", said)  # Not the dried kind of the food.
    figures = []

    def number(match):
        figures.append(_value(match["last"] or match["word"]))
        return " # "
    said = NUMBERS.sub(number, said)
    return " ".join(re.sub(r"([,;()])", r" \1 ", said.replace("-", " ")).split()), tuple(figures)


def _value(written):
    if written in WORDS:
        return F(WORDS[written])
    if written[0].isdigit():
        try:
            return sum(map(F, written.replace(",", ".").split()), F())
        except (ValueError, ZeroDivisionError):
            pass
    return F(1, 2) if written.startswith("half") else F(10**9)  # "A few" fits in no amount.


class Remarks:
    """Reads remarks with the names of one household's foods. `foods` is a `food_resolution.Foods`."""

    def __init__(self, foods):
        self._foods = foods
        self._named = {}

    @cached_property
    def _exact(self):
        """The foods of each name as it is written."""
        found = {}
        for food, names in self._foods.names.items():
            for name in names:
                found.setdefault(name, set()).add(food)
        return found

    @cached_property
    def _names(self):
        """The foods of each name, by its first word and then by all its words, in the singular and the plural."""
        found = {}
        for food, names in self._foods.names.items():
            for name in names:
                # "Pepper" by itself is no food's name, because it means two. Either one is still a food.
                for known in (name, *(["pepper"] if name in ("black pepper", "white pepper") else [])):
                    for form in {known, *plurals(known)}:
                        words = tuple(_plain(form)[0].split())
                        if not words:
                            continue  # A food that is called "-".
                        found.setdefault(words[0], {}).setdefault(words, set()).add(food)
        # The longest first, so "chicken broth" is not read as "chicken".
        return {first: sorted(named.items(), key=lambda pair: -len(pair[0])) for first, named in found.items()}

    def _tokens(self, remark):
        """The words of a remark, with a set of foods in the place of each name, and its numbers."""
        if remark not in self._named:
            words, figures = _plain(remark)
            words, figures, tokens, at, gone = words.split(), [*figures], [], 0, 0
            while at < len(words):
                name, foods = next(((name, foods) for name, foods in self._names.get(words[at], ())
                                    if tuple(words[at:at + len(name)]) == name), ((words[at],), None))
                tokens.append(foods or words[at])
                if foods:
                    # The number in "7 up" is no amount.
                    first = words[:at].count("#") - gone
                    gone += name.count("#")
                    del figures[first:first + name.count("#")]
                at += len(name)
            self._named[remark] = tokens, figures
        return self._named[remark]

    def read(self, fragments, own, amount=None):
        """What the remarks of one line say together: NOTHING, FURTHER or UNKNOWN.

        `own` is the food on hand, and `amount` the number and unit that the line asks of it, if it is one number.
        """
        remark = " , ".join(fragments)
        if len(remark) > LIMIT:
            return UNKNOWN

        def mine(foods):
            return not foods.isdisjoint(own) or any(self._foods.relation("satisfies", food, foods) for food in own)
        tokens, figures = self._tokens(remark)
        if any((other := self._exact.get(f"{word} {name}")) and not mine(other)
               for word in tokens if isinstance(word, str) for food in own for name in self._foods.names.get(food, ())):
            return UNKNOWN  # "1 onion, red" is a red onion, if the food list has one.
        if "food:garlic" not in own and not {"clove", "cloves"}.isdisjoint(word for word in tokens if isinstance(word, str)):
            return UNKNOWN
        said = " ".join(word if isinstance(word, str) else "@" if mine(word) else "$" for word in tokens)
        return _together(said, iter(figures), own, amount)


def _clauses(said):
    """Each clause with whether it stands in brackets. "Plus" always starts one."""
    depth, clause = 0, []
    for word in [*said.split(), ","]:
        ends = word in (",", ";", "(", ")")
        if ends or word == "plus":
            if clause and clause != ["plus"]:
                yield " ".join(clause), depth > 0
            clause = []
            depth = max(0, depth + (word == "(") - (word == ")"))
        if not ends:
            clause.append(word)


def _together(said, figures, own, amount):
    """What the clauses of a remark come to. "@" is the line's own food, "$" another one and "#" a number."""
    found, added = NOTHING, False
    for clause, inside in _clauses(said):
        numbers = [next(figures) for _ in range(clause.count("#"))]
        if CLOSED.fullmatch(clause):
            continue
        if asks := ASKS.fullmatch(clause):
            if asks["cut"] and CUT_FROM[asks["cut"]].isdisjoint(own):
                return UNKNOWN
            added = True
        elif not added and (SAME.fullmatch(clause) or EACH.fullmatch(clause) or inside and SAME_INSIDE.fullmatch(clause)):
            if _sizes(clause, numbers, amount, first=True) is False:
                found = FURTHER
        elif not added and SPLIT.fullmatch(clause):
            if not _sizes(clause, numbers, amount):
                found = FURTHER
        elif ADDS.fullmatch(clause):
            found, added = FURTHER, True
        else:
            return UNKNOWN
    return found


def _sizes(clause, numbers, amount, *, first=False):
    """Whether the amounts in a clause fit in the amount of the line, or None when they cannot be compared."""
    line = unit_info(amount[1] or "unit", "us_customary") if amount else None
    if not line:
        return None
    total = 0
    for number, unit in [*zip(numbers, OF.findall(clause))][:1 if first else None]:
        info = unit_info(UNITS.get(unit, unit) or "unit", "us_customary")
        if not info or info[1] != line[1]:
            return None
        total += number * F(info[2])
    return total <= F(amount[0]) * F(line[2]) * F(11, 10)
