"""Conservative ingredient interpretation with an independently benchmarkable adapter."""

from fractions import Fraction
import re
import unicodedata

from app.services.ingredient_parse import parse_ingredient as specialist_parse
from platform_app.ingredient_models import Amount, Choice, Interpretation, Requirement
from platform_app.units import unit_info

VERSION = "ingredient-rules-7"
SPECIALIST_VERSION = "stockpot-ingredient-parser-1"
# Written where a page could not be read. It may hide a number, so nothing beside it is exact.
UNREADABLE = "[unreadable]"
GLYPHS = {glyph: unicodedata.normalize("NFKC", glyph).replace("⁄", "/") for glyph in "½¼¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚⅐⅑⅒"}
NUMBER = r"(?:\d+\s+\d+/\d+|\d+/\d+|\d*\.\d+|\d+)"
DASH = "[–—‐‑‒−-]"
# "3 to 4 cups" is a range, but the 4 in "3 to 4-pound" is a size.
PREFIX = re.compile(rf"^(?P<low>{NUMBER})(?:\s*{DASH}\s*(?P<high>{NUMBER})|\s+to\s+(?P<to>{NUMBER})(?=\s)(?!\s+(?:\d+/|-)))?", re.I)
UNITS = {
    "tsp": "tsp", "teaspoon": "tsp", "teaspoons": "tsp",
    "tbsp": "tbsp", "tablespoon": "tbsp", "tablespoons": "tbsp",
    "cup": "cup", "cups": "cup", "g": "g", "kg": "kg", "ml": "ml",
    "oz": "oz", "lb": "lb", "clove": "clove", "cloves": "clove",
    "can": "can", "cans": "can", "box": "box", "boxes": "box",
    "slice": "slice", "slices": "slice", "pinch": "pinch", "handful": "handful",
    "wineglass": "wineglass", "wineglasses": "wineglass", "block": "block", "blocks": "block",
    "l": "l", "mg": "mg", "pint": "pint", "pints": "pint",
    "quart": "quart", "quarts": "quart", "gallon": "gallon", "gallons": "gallon",
    "unit": "unit", "units": "unit", "dozen": "dozen", "dozens": "dozen",
    "gram": "g", "grams": "g", "kilogram": "kg", "kilograms": "kg",
    "milligram": "mg", "milligrams": "mg", "milliliter": "ml", "milliliters": "ml",
    "millilitre": "ml", "millilitres": "ml", "liter": "l", "liters": "l", "litre": "l", "litres": "l",
    "ounce": "oz", "ounces": "oz", "pound": "lb", "pounds": "lb", "lbs": "lb", "tbs": "tbsp",
}
# Things a cook counts, with their plurals. The two must agree with the number: "2 stick pretzels" is two pretzels.
COUNTED = {"bag": "bags", "bulb": "bulbs", "bunch": "bunches", "handful": "handfuls", "head": "heads", "jar": "jars",
           "knob": "knobs", "package": "packages", "pinch": "pinches", "sprig": "sprigs", "stalk": "stalks",
           "stick": "sticks"}
PREPS = {"minced": "mince", "chopped": "chop", "diced": "dice", "drained": "drain",
         "sliced": "slice", "grated": "grate", "beaten": "beat"}

# Words that describe a counted food. Any other word beside its name may be a unit, as in "head garlic".
DESCRIPTIONS = frozenset(
    "small medium large big baby medium-sized fresh frozen dried ripe unripe raw cooked whole organic peeled unpeeled "
    "boneless skinless sweet white brown red yellow green black purple".split())

# Measures nobody can convert, as in "a splash of milk".
INFORMAL = frozenset("dab dash dollop drizzle drop drops glug smidgen splash sprinkle squeeze".split())
# One food, though "and" is in its name.
JOINED_NAMES = re.compile(r"(?<!\w)(?:half (?:and|&) half|mac(?:aroni)? (?:and|&) cheese|pork (?:and|&) beans)(?!\w)", re.I)
# "peeled", "finely" and "skin-on" describe a food. "Seed", "seaweed" and "jelly" are foods.
_DESCRIBES = re.compile(r"(?:(?<!e)ed|-(?:in|on|off|free))$")
_DESCRIBING = {*DESCRIPTIONS, *PREPS, "pureed", "cut", "dry", "cold", "warm", "hot", "crisp", "thin", "thick", "lean",
               "leaves", "stems", "stalks", "tops", "tender", "torn", "simmering", "finely", "thinly", "thickly", "roughly", "coarsely", "lightly", "freshly"}
# No food starts with these, as in "1 cup milk or enough to cover" or "2 apples and 2 to serve".
NOT_A_FOOD = re.compile(r"(?:to|as|at|on|for|more|less|additional|thereabouts|enough|until|if|use|set|none|omit|skip|leave|not|slightly|possibly"
                        r"|whatever|any|cut(?=\s+(?:in|into|up|to|on|crosswise|lengthwise|\d+)\b|\s*$)|extra(?=\s+(?:for|to|if|as)\b|\s*$))\b", re.I)
# "1/4 cup liquid reserved" is part of a food the line already named. "Reserved juice" is a food of its own.
KEPT_BACK = re.compile(r"\b(?:reserved(?!\s+\w)|removed|discarded)\b", re.I)
# What follows one of these is about the food before it, as in "torn into pieces" or "toasted until golden".
_ABOUT = re.compile(r"(?:^|\s)(?:in|into|until|with|overnight|lengthwise|crosswise|still)(?:\s.*)?$", re.I | re.S)

WORDS = {word: str(n) for n, word in enumerate(
    "one two three four five six seven eight nine ten eleven twelve".split(), 1)}
SPELLED = re.compile(rf"^(?:(?P<half>half(?:\s+an?)?)|(?P<one>an?)|(?P<low>{'|'.join(WORDS)})"
                     rf"(?:\s+to\s+(?P<high>{'|'.join(WORDS)}))?)\s+(?P<rest>.+)$", re.I | re.S)
# Page text writes "1⁄2" with its own slash. "11⁄2" is often 1½ with its space lost, so it stays as it is.
FRACTION_SLASH = re.compile(r"(?<!\d)(\d+)[⁄∕](\d+)(?!\d)")
# "1 and 1/2 cups" is one amount, where an amount may start.
AND_FRACTION = re.compile(r"(^|\b(?:about|approximately|or|and|plus)\s+|[+&]\s*)(\d+)\s+(?:and|&)\s+(\d+)/(\d+)(?=\s+[^\W\d])", re.I)
_MEASURED = "|".join(sorted((word for word, unit in UNITS.items() if (unit_info(unit, "us_customary") or ("", ""))[1] in ("mass", "volume")),
                            key=len, reverse=True))
_SPELLED_PART = rf"(?:half|third|quarter|fourth|fifth|eighth|{'|'.join(WORDS)})\b"
# What follows a number that is a size or a share: "% milk", "-ounce bag chips", " inch steaks". No food starts with "in",
# and a quotation mark before a word opens a name.
SIZE = re.compile(rf"\s*(?:%|per\s?cent\b|{DASH}(?:{'|'.join(UNITS)}|fl|fluid)(?!\w)|{DASH}?\s*(?:in|inch|inches|cm|mm)(?!\w)|[\"”″](?!\w))", re.I)
# What follows only part of a number: "/ 2 cups", "-3 cups" after "1-2".
REST_OF_NUMBER = re.compile(rf"\s*(?:[¹²³⁰-⁹⅟↉]|[/⁄∕]\s*\d|{DASH}\s*\d)|\.\s*\d")
# "and a half cups", "to 4-pound chicken", "and 3 small eggs"
REST_OF_AMOUNT = re.compile(rf"\s*(?:and|&|to)\s+(?:\.?\d|(?:an?\s+)?{_SPELLED_PART}|an?\s+(?:{_MEASURED})\b)", re.I)
SECOND_MEASURE = re.compile(rf"(?P<dash>{DASH}\s*)?(?P<number>{NUMBER}|(?:{'|'.join(WORDS)})\b)(?:\s|{DASH})*"
                            rf"(?P<fluid>fl(?:uid)?\.?\s*)?(?P<unit>{_MEASURED})(?!\w|-\w)", re.I)
PACKAGES = {**{word: word + "s" for word in "can jar package bag block bottle tin envelope packet carton tub stick".split()},
            "box": "boxes", "pouch": "pouches"}
# The size of one container, as in "2 (15-ounce) cans", "2 x 400 g cans" or "1 14-ounce can".
SIZE_UNIT = r"(g|grams?|kg|ml|oz|ounces?)\.?"
CONTAINER = r"((?:can|jar|package|bag|block)s?|box(?:es)?)"
SIZED = [re.compile(rf"^({NUMBER})\s*\(\s*({NUMBER})[\s-]*{SIZE_UNIT}\s*\)\s*{CONTAINER}\s+(.*)$", re.I | re.S),
         re.compile(rf"^({NUMBER})\s*[×x]\s*({NUMBER})[\s-]*{SIZE_UNIT}\s+{CONTAINER}\s+(.*)$", re.I | re.S),
         re.compile(rf"^(\d+)\s+(\d+(?:\.\d+)?)-{SIZE_UNIT}\s+{CONTAINER}\s+(.*)$", re.I | re.S)]
# "2 cans 400g chickpeas" puts the size after the container. The groups match the patterns above.
SIZED_AFTER = re.compile(rf"^(?P<count>{NUMBER})\s+(?P<container>{CONTAINER})\s+(?P<size>{NUMBER})[\s-]*(?P<unit>{SIZE_UNIT})\s+(?P<food>.*)$", re.I | re.S)
SEASONING = r"(?:(?:kosher|sea|table|flaky|coarse|coarsely|fine|finely|black|white|fresh|freshly|ground|cracked)\s+)*(?:salt|pepper)"
SEASONINGS = re.compile(rf"({SEASONING})\s+(?:and|&)\s+({SEASONING})(\s+to\s+taste|\s+as\s+needed)?", re.I)
# Signs of a second amount or food, as in "a pound and a half of beef" or "1 bag of 6 lemons".
ANOTHER = re.compile(rf"\b(?:and|with|minus|less|per|apiece|half|an?|{'|'.join(WORDS)})\b|[&/\d]", re.I)
JOINED = re.compile(r",?\s+(?:and|&)\s+", re.I)
# Words that make an alternative too unlike the first food to take its amount, as in "broth or bouillon cubes".
FORMS = frozenset("dried dry powder powdered cube cubes bouillon spray paste concentrate extract granules granulated ground "
                  "flake flakes instant base canned packet packets stevia sweetener".split())
GROUND_MEAT = re.compile(r"\bground\s+(?=beef|pork|turkey|chicken|lamb|veal|bison|meat)", re.I)
HEDGE = re.compile(r"^(?:about|approximately)\s+", re.I)


def names_food(text):
    """Whether this wording names a food, rather than describing one or saying what to do with it."""
    return not (NOT_A_FOOD.match(text.strip()) or KEPT_BACK.search(text) or all(
        word in _DESCRIBING or _DESCRIBES.search(word) for word in _ABOUT.sub("", text).casefold().split()))


def _unlike(one, other):
    """Whether an amount of one food says nothing about the other.

    That holds for two forms of one food ("garlic powder" and "garlic") and for a form only one of
    them has ("broth" and "bouillon cubes").
    """
    words, others = ({re.sub(r"(?:(?<=o)es|s)$", "", word) for word in GROUND_MEAT.sub("", food).casefold().split()}
                     for food in (one, other))
    forms = {word.removesuffix("s") for word in FORMS}
    return words <= others or others <= words or bool((words ^ others) & forms)


def unreadable(text):
    return UNREADABLE in text.casefold()


def fraction(s):
    return str(sum((Fraction(x) for x in s.split()), Fraction()))


def _below_one(top, bottom):
    return 0 < int(top) < int(bottom)


def _plain_numbers(text):
    """Write every fraction as "1 1/2"."""
    for glyph, replacement in GLYPHS.items():
        text = text.replace(glyph, " " + replacement + " ")
    text = FRACTION_SLASH.sub(lambda said: f"{said[1]}/{said[2]}" if _below_one(said[1], said[2]) else said[0], text)
    return AND_FRACTION.sub(lambda said: f"{said[1]}{said[2]} {said[3]}/{said[4]}" if _below_one(said[3], said[4]) else said[0], text)


class PartRead(ValueError):
    """The number read is only part of an amount or, with `size`, part of a size or a share."""

    def __init__(self, size=False):
        super().__init__("Only part of the amount was read")
        self.size = size


def _goes_on(amount, rest):
    """Whether a second measure may belong to the first, as in "1 lb 4 oz" or "1 cup - 2 cups"."""
    second, first = SECOND_MEASURE.match(rest), unit_info(amount.unit, "us_customary")
    unit = second and unit_info("fl oz" if second["fluid"] else UNITS[second["unit"].casefold()], "us_customary")
    if not second or not first or not unit or unit[1] != first[1]:
        return False
    number = Fraction(fraction(WORDS.get(second["number"].casefold(), second["number"])))
    if second["dash"]:
        return unit[2] == first[2] and number > Fraction(amount.value or amount.max)
    return unit[2] < first[2] and number * unit[2] < first[2]


def _counts_packages(amount, word):
    """Whether "2-15 oz cans" may be two cans. In "10-12 oz bag" the bag does not agree with ten."""
    info = unit_info(amount.unit, "us_customary")
    return bool(info) and info[1] != "count" and word in (PACKAGES.values() if Fraction(amount.min) > 1 else PACKAGES)


def _counted(word, several):
    """The unit a counted word names, when it agrees with the number beside it."""
    return next((unit for unit, plural in COUNTED.items() if word == (plural if several else unit)), None)


def _in_digits(text):
    """Write a spelled amount in digits, if what follows proves that it is one.

    A unit does, as in "two cups flour". So does one plain food, as in "two large eggs". Anything
    else stays as written, because "five spice powder" and "two percent milk" are names.
    """
    if re.match(r"(?:(?:small|medium|large)\s+)?(?:pinch|handful)\s+\S", text, re.I):
        return text if ANOTHER.search(text.split(",")[0]) else "1 " + text
    said = SPELLED.match(text)
    if not said:
        return text
    low, high = (WORDS.get((said[name] or "").casefold()) for name in ("low", "high"))
    number = f"{low} to {high}" if high else "1/2" if said["half"] else low or "1"
    several = number not in ("1", "1/2")
    words = said["rest"].casefold().split(",")[0].split()
    named = [word for word in words if word not in DESCRIPTIONS]
    measured = words[1:] if words[:1] and words[0] in ("small", "medium", "large") else words
    unit = measured[0].rstrip(".") if measured else ""
    article = (said["half"] or "").casefold() != "half"
    plural = bool(named) and named[-1].endswith("s") and not named[-1].endswith(("ss", "us"))
    sized = re.match(rf"\(?\s*\d+(?:\.\d+)?[\s-]*{SIZE_UNIT}\s*\)?\s*{CONTAINER}\s", said["rest"], re.I)
    if ANOTHER.search(said["rest"].split(",")[0], sized.end() if sized else 0) or re.match(r"pounds? cakes?\b", " ".join(named)):
        return text
    if (sized or unit in UNITS or _counted(unit, several)
            or (article and len(named) == 1 and named[0].isalpha() and plural == several)
            or named == ["garlic", "cloves" if several else "clove"]):
        return f"{number} {said['rest']}"
    return text


def _or_so(parts):
    """Whether "or" may join two amounts of one food, as in "1 egg or two" or "a lemon or 2 for serving".

    A spelled amount beside "or" is one of two foods only when every part spells its own, as in
    "an onion or two shallots".
    """
    if len(parts) < 2:
        return False
    parts = [HEDGE.sub("", part.strip(" ,")) for part in parts]
    spelled = [_in_digits(part) != part for part in parts]
    return (spelled[0] and not all(spelled)) or any(
        part.split(",")[0].strip().casefold() in {*WORDS, "so", "more"} for part in parts)


def _each_measured(text):
    """The parts of "1 cup flour and 2 eggs", when every one states its own amount and food.

    Anything else stays whole, because "and" also joins amounts ("1 cup and 2 tbsp flour"), names
    ("half and half") and descriptions ("peeled and diced").
    """
    parts = JOINED.split(text)
    if len(parts) < 2 or re.search(r"\bor\b|[()]", text, re.I):
        return None
    for position, part in enumerate(parts):
        # What follows a comma is read by the caller. With a number, it may divide the first food,
        # as in "2 lemons, 1 juiced and 1 cut into wedges".
        named, *rest = part.split(",")
        try:
            choice = _choice(named)
        except PartRead as found:
            # "Whole and 2% milk" is one food, and a comma already sets the words apart from it.
            if found.size or "," in "".join(parts[:position]):
                return None
            raise
        if (not choice or choice.amount.kind != "measured" or not choice.food[0].isalpha()
                or not names_food(choice.food) or re.search(r"\d|\b(?:per|apiece|reserved)\b", choice.food, re.I)
                or any(ANOTHER.search(segment) for segment in rest)):
            return None
    return parts


def _share_amount(choices):
    """Give "plain yogurt" its cup in "1 cup buttermilk or plain yogurt".

    Only a weight or a volume carries over. "2 cloves garlic or garlic powder" and "4 chicken
    breasts or tofu" do not say how much of the second food to use.
    """
    first, *others = choices
    terms = first.amount.sum or [first.amount]
    if (first.amount.kind != "measured" or first.package or ANOTHER.search(JOINED_NAMES.sub("", first.food)) or not all(unit_info(term.unit, "us_customary") for term in terms)
            or any(other.amount.kind == "measured" for other in others)):
        return
    for other in others:
        words = set(other.food.casefold().split())
        own_amount = (ANOTHER.search(JOINED_NAMES.sub("", other.food))
                      or words & {"of", "few", "several", "couple", "some", *INFORMAL, *UNITS, *COUNTED, *COUNTED.values()})
        if (other.amount.kind == "unspecified" and names_food(other.food) and not own_amount
                and not _unlike(first.food, other.food)):
            other.amount = first.amount.model_copy(deep=True)


def _choice(text) -> Choice | None:
    text = text.strip(" ,")
    approximate = bool(HEDGE.match(text))
    text = HEDGE.sub("", text)
    if re.search(r"\s*\+\s*|\s+plus\s+", text, re.I):
        pieces = re.split(r"\s*\+\s*|\s+plus\s+", text, flags=re.I)
        if not 2 <= len(pieces) <= 20:
            return None
        terms = [_choice(piece + " ingredient") for piece in pieces[:-1]]
        last = _choice(pieces[-1])
        if not last or any(not t or t.food != "ingredient" for t in terms):
            return None
        amounts = [t.amount for t in terms if t] + [last.amount]
        infos = [unit_info(a.unit, "us_customary") for a in amounts]
        if any(a.kind != "measured" or a.sum is not None for a in amounts) or not all(infos) or len({i[1] for i in infos if i}) != 1:
            return None
        last.amount = Amount(sum=amounts, approximate=approximate)
        return last
    text = _in_digits(text)
    package = None
    after = SIZED_AFTER.match(text)
    if after and not ANOTHER.search(after["food"].split(",")[0]):
        text = f"{after['count']} ({after['size']} {after['unit']}) {after['container']} {after['food']}"
    packed = next(filter(None, (pattern.match(text) for pattern in SIZED)), None)
    if packed:
        if ANOTHER.search(packed[5].split(",")[0]) and (packed.re is SIZED[2] or _counted(packed[4].casefold(), packed[4][-1] in "sS")):
            return None
        try:
            package = Amount(value=fraction(packed[2]), unit=UNITS[packed[3].casefold()])
            text = f"{packed[1]} {packed[4]} {packed[5]}"
        except (ValueError, ZeroDivisionError):
            return None
    amount = None
    match = PREFIX.match(text)
    if match:
        low, high = match["low"], match["high"] or match["to"]
        try:
            amount = Amount(min=fraction(low), max=fraction(high), approximate=approximate) if high else Amount(value=fraction(low), approximate=approximate)
        except (ValueError, ZeroDivisionError):
            return None
        text = text[match.end():]
        if SIZE.match(text) or REST_OF_NUMBER.match(text):
            raise PartRead(size=bool(SIZE.match(text)))
        text = text.strip()
    parts = [p.strip() for p in text.split(",")]
    text = parts[0]
    preparation = [PREPS[p.casefold()] for p in parts[1:] if p.casefold() in PREPS]
    if len(preparation) != len(parts[1:]):
        return None
    for pattern, kind in ((r"\s+to\s+taste$", "to_taste"), (r"\s+as\s+needed$", "as_needed")):
        if re.search(pattern, text, re.I):
            if amount is not None:
                return None
            text = re.sub(pattern, "", text, flags=re.I)
            amount = Amount(kind=kind)
    size = None
    tokens = text.split()
    if not amount and len(tokens) >= 4 and tokens[0].casefold() in ("small", "medium", "large") and tokens[1].casefold() in ("wineglass", "handful", "pinch") and tokens[2].casefold() == "of":
        amount = Amount(value="1")
    if amount and tokens and tokens[0].casefold() in ("small", "medium", "large"):
        size = tokens.pop(0).casefold()
    if amount and amount.kind != "measured" and tokens and tokens[0].casefold().rstrip(".") in UNITS:
        return None
    if amount and amount.kind == "measured":
        for count in (3, 2):
            if len(tokens) < count:
                continue
            original_unit = " ".join(token.rstrip(".") for token in tokens[:count])
            candidate = original_unit.casefold()
            regional = candidate.startswith(("us ", "metric ", "uk ", "imperial "))
            if candidate in ("fl oz", "fluid ounce", "fluid ounces") or (regional and unit_info(candidate, "us_customary")):
                amount.unit = candidate
                if original_unit != candidate:
                    amount.source_unit = original_unit
                tokens = tokens[count:]
                if tokens and tokens[0].casefold() == "of":
                    tokens.pop(0)
                break
    if amount and amount.kind == "measured" and not amount.unit and tokens and tokens[0].casefold().rstrip(".") in UNITS:
        original_unit = tokens.pop(0).rstrip(".")
        unit = UNITS[original_unit.casefold()]
        amount.unit = unit
        if original_unit != unit:
            amount.source_unit = original_unit
        if tokens and tokens[0].casefold() == "of":
            tokens.pop(0)
    if amount and amount.kind == "measured" and not amount.unit and len(tokens) > 1:
        unit = _counted(tokens[0].casefold(), Fraction(amount.value or amount.max or 1) > 1)
        if unit and not ANOTHER.search(" ".join(tokens[1:])):
            written = tokens.pop(0)
            amount.unit, amount.source_unit = unit, written if written != unit else None
            if len(tokens) > 1 and tokens[0].casefold() == "of":
                tokens.pop(0)
    if (amount and amount.kind == "measured" and not amount.unit and len(tokens) > 1
            and [t.casefold() for t in tokens[-2:]] in (["garlic", "clove"], ["garlic", "cloves"])
            and all(t.casefold() in DESCRIPTIONS for t in tokens[:-2])):
        # The unit may follow the food. Without it, "4 garlic cloves" counts four whole garlics.
        # Any other word may be the real unit, as in "1 jar garlic cloves".
        amount.unit, amount.source_unit = "clove", tokens.pop()
    if amount and amount.kind == "measured":
        rest = " ".join(tokens)
        if (REST_OF_AMOUNT.match(rest) or _goes_on(amount, rest)
                or match and match["high"] and tokens and _counts_packages(amount, tokens[0].casefold())):
            raise PartRead(size=rest[:3].casefold() == "to ")  # "1 to 2-inch cubes"
    before = bool(tokens and tokens[0].casefold() in PREPS)
    after_preparation = list(preparation)
    if before:
        preparation.insert(0, PREPS[tokens.pop(0).casefold()])
    stages = ([preparation[0] + " before measuring"] if before else []) + [
        p + " after measuring" for p in after_preparation]
    food = " ".join(tokens).strip()
    if not food or len(food) > 300 or re.search(r"[()×=]|\b(?:or|each|divided)\b", food, re.I):
        return None
    return Choice(food=food, amount=amount or Amount(kind="unspecified"), package=package, size=size, preparation=preparation,
                  state="; ".join(stages))


def _interpret(text: str) -> Interpretation:
    """Return suggestions for review. Unrecognized wording stays on the occurrence."""
    if len(text) > 4000:
        raise ValueError("Ingredient exceeds 4000 characters")
    if unreadable(text):
        food = Choice(food=text.strip()[:300], amount=Amount(kind="unspecified"))
        return Interpretation(requirements=[Requirement(choices=[food])], unresolved=[UNREADABLE])
    working = _plain_numbers(text.strip()).strip()
    optional = bool(re.search(r"\boptional\b", working, re.I))
    divided = bool(re.search(r"\bdivided\b", working, re.I))
    working = re.sub(r"\s*\((?:optional|divided)\)", "", working, flags=re.I)
    working = re.sub(r",\s*(?:optional|divided)\b", "", working, flags=re.I)
    seasoned = re.fullmatch(r"([^,]+),\s*(to\s+taste|as\s+needed)", working, re.I)
    if seasoned:
        # "1 tsp salt, to taste" keeps its teaspoon, and two foods are not one.
        plain = _choice(seasoned[1])
        if plain and plain.amount.kind == "unspecified" and (
                SEASONINGS.fullmatch(seasoned[1]) or not ANOTHER.search(seasoned[1])):
            working = f"{seasoned[1]} {seasoned[2]}"
    seasonings = SEASONINGS.fullmatch(working)
    each = re.fullmatch(rf"({NUMBER})\s+(\w+)\s+each\s+(.+)", working, re.I)
    requirements = []
    if each:
        chunks = [f"{each[1]} {each[2]} {food.strip()}" for food in re.split(r"\s+and\s+", each[3], flags=re.I)]
        alternatives = [[chunk] for chunk in chunks]
    elif not (optional or divided) and (joined := _each_measured(working)):
        alternatives = [[part] for part in joined]
    elif seasonings:
        alternatives = [[seasonings[1] + (seasonings[3] or "")], [seasonings[2] + (seasonings[3] or "")]]
    elif re.search(r"\b(?:salt|pepper)\s+(?:and|&)\s+(?:salt|pepper)\b", working, re.I):
        return Interpretation(unresolved=[text])
    else:
        alternatives = [re.split(r"\s+or\s+", working, flags=re.I)]
    if any(_or_so(parts) for parts in alternatives):
        return Interpretation(unresolved=[text])
    if len(alternatives) > 30 or any(len(parts) > 30 for parts in alternatives):
        return Interpretation(unresolved=[text])
    unresolved = []
    for parts in alternatives:
        cleaned_parts = []
        for part in parts:
            segments = part.strip(" ,").split(",")
            known = [segments[0]]
            for segment in segments[1:]:
                if segment.strip().casefold() in PREPS:
                    known.append(segment)
                elif segment.strip():
                    unresolved.append(segment.strip())
            cleaned_parts.append(",".join(known))
        choices = [_choice(part) for part in cleaned_parts]
        if any(choice is None for choice in choices):
            # The specialist is useful for simple lines, but never infer complex
            # structures or convert opaque units from its scalar output.
            if len(alternatives) == 1 and len(parts) == 1 and not re.search(r"[()×+,;–—]|\b(?:each|divided|optional|plus)\b", working, re.I):
                candidate = specialist_parse(working)
                if candidate["quantity"] is not None and candidate["unit"] and candidate["item"] != working:
                    choice = Choice(food=candidate["item"], amount=Amount(value=str(candidate["quantity"]), unit=candidate["unit"]))
                    choices = [choice]
            if any(choice is None for choice in choices):
                return Interpretation(unresolved=[text])
        readable = [choice for choice in choices if choice]
        _share_amount(readable)
        requirements.append(Requirement(choices=readable, optional=optional, divided=divided))
    return Interpretation(requirements=requirements, unresolved=unresolved[:30])


def interpret(text: str) -> Interpretation:
    """Attach provenance and safely abstain on bounded-model errors."""
    try:
        result = _interpret(text)
    except (ValueError, ZeroDivisionError, OverflowError):
        result = Interpretation(unresolved=[text[:4000]])
    return result.model_copy(update={"source_text": text[:4000], "parser_version": VERSION})
