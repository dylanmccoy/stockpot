"""The rules for ingredient lines. They read only what the wording proves."""

from fractions import Fraction
import re
import unicodedata

from platform_app.ingredient_models import Amount, Choice, Interpretation, Requirement
from platform_app.units import unit_info

VERSION = "ingredient-rules-9"
# Written where a page could not be read. It may hide a number, so nothing beside it is exact.
UNREADABLE = "[unreadable]"
GLYPHS = {"½": "1/2", "¼": "1/4", "¾": "3/4", "⅓": "1/3", "⅔": "2/3", "⅛": "1/8"}
NUMBER = r"(?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
# "3 to 4 cups" is a range, but the 4 in "3 to 4-pound" is a size.
PREFIX = re.compile(rf"^(?P<low>{NUMBER})(?:\s*[–—-]\s*(?P<high>{NUMBER})|\s+to\s+(?P<to>{NUMBER})(?=\s)(?!\s+(?:\d+/|-)))?\s*", re.I)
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
# Words that may stand beside one of these before a food, as in "finely chopped onion" or "peeled and diced carrots".
# Any other word may make another food of it, as in "roasted and chopped peanuts".
HOW = frozenset("very finely coarsely roughly thinly thickly lightly freshly".split())
ALSO_DONE = frozenset("peeled seeded deseeded cored pitted stemmed trimmed shelled washed rinsed halved quartered cubed".split())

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
DASH = "[–—‐‑‒−-]"
_MEASURE = (r"(?:(?:us|uk|metric|imperial)\s+)?(?:fl(?:uid)?\.?\s*)?(?:"
            + "|".join(word for word, unit in UNITS.items() if (unit_info(unit, "us_customary") or ("", ""))[1] in ("mass", "volume")) + ")")
_UNIT = "|".join([_MEASURE, *UNITS, *COUNTED, *COUNTED.values()])
# Numbers with no word between them, as in "1⅜" or "1 to 2".
_FIGURES = rf"(?:[\d\s./⁄∕¹²³⁰-⁹₀-₉⅐-⅞]|(?:{DASH}|\bto\b)(?!\s*[a-z]))"
_PACKAGE = "(?:can|jar|package|pack|packet|bag|block|bottle|tin|envelope|carton|container|tub|stick|box|pouch)"


def _before(number, unit=_UNIT):
    """Match part of a number only when a unit follows, maybe after the rest of a range.

    Before anything else, as in "4 ⅜ inch steaks" or "2 ⅜ oz packets", the first number may be a count.
    """
    return re.compile(rf"{number}(?={_FIGURES}{{0,20}}(?:{unit})(?!\w|{DASH})(?!\.?\s+{_PACKAGE}(?:e?s)?\b))", re.I)


# "11⁄2" is not read, because it is often 1½ with its space lost.
_FRACTION = r"(?:[⅐-⅞]|(?<![\d./⁄∕])\d[⁄∕]\d+)"
# A count may stand before a spaced fraction, as in "2 ⅜ slices", unless a weight or volume follows.
FIGURES = [_before(rf"{_FIGURES}{{1,40}}", _MEASURE), _before(rf"(?!{_FIGURES}{{0,40}}?\d\s+{_FRACTION}){_FIGURES}{{1,40}}")]
AND_FRACTION = _before(rf"(^|\b(?:about|approximately|and)\s+|&\s*)(\d+)\s+(?:and|&)\s+(\d+/\d+|{_FRACTION})")
# What is left when only part of a number was read, as in "2% milk", "12-ounce bag chips", "1 / 2 cups" or "1 and a half cups".
REST = [re.compile(rf"%|{DASH}{_MEASURE}(?!\w)", re.I), _before(rf"(?:[/⁄∕¹²³⁰-⁹]|{DASH}(?=\s*\d)|\.\s+(?=\d))"),
        _before(rf"(?:and|&|to)\s+(?:(?:an?|half|third|quarter|{'|'.join(WORDS)})\s+)*")]
SECOND_MEASURE = re.compile(rf"({NUMBER})[\s-]*(fl(?:uid)?\.?\s*)?({'|'.join(UNITS)})(?!\w|-)", re.I)
# Units that a cook adds together, as in "1 lb 4 oz".
SYSTEMS = ({"lb", "oz"}, {"kg", "g"}, {"l", "ml"}, {"gallon", "quart", "pint", "cup", "fl oz", "tbsp", "tsp"})
# Many countries write "1.000 g" for a thousand.
THOUSANDS = re.compile(r"(?<![\d.,])[1-9]\d{0,2}\.\d{3}\s*(?:g|grams?|ml|millilit(?:er|re)s?|mg|milligrams?)(?!\w)", re.I)
# "Or to taste" and "or enough to cover" say how much, and name no second food.
SO_MUCH = re.compile(r"to\b|as\s+(?:needed|required|desired|necessary|much|many|you)\b|enough\s+(?:to|for)\b"
                     r"|(?:more|less|enough)(?=\s*(?:$|[,;(]|(?:to|if|as|for|depending)\b))", re.I)
# "2-15 oz cans" is two cans, or 2 to 15 oz. "2 percent milk" states no amount.
UNCLEAR = re.compile(rf"{NUMBER}\s*per\s?cent\b|(?![01]\b)\d+\s*[–—-]\s*\d+\s*{_MEASURE}\.?\s+{_PACKAGE}e?s\b", re.I)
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
# Wording that states an amount the parser did not read, as in "two eggs" or "a handful of parsley".
NUMBER_WORDS = "|".join([*WORDS, "half", "quarter"])
MEASURES = "|".join(sorted(UNITS))
SAYS_AMOUNT = re.compile(
    rf"\d|(?<!\w)(?:{NUMBER_WORDS}|couple|few|several|{MEASURES})(?!\w)|^an?(?!\w)|(?<!\w)(?:of|an?)$")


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
    """The sum of the numbers written here. "11/2" is refused, because it is often 1½ with its space lost."""
    if any(len(top) > 1 and int(top) > int(bottom) for top, bottom in re.findall(r"(\d+)/(\d+)", s)):
        raise ValueError("The space of a mixed number may be missing")
    return str(sum((Fraction(x) for x in s.split()), Fraction()))


def _prepared_first(tokens):
    """How many words before the food say what to do with it: "chopped", "finely chopped" or "peeled and diced"."""
    words = [token.casefold() for token in tokens]
    if words[:1] == ["and"]:
        return 0
    end = next((n for n, word in enumerate(words) if word not in {*PREPS, *HOW, *ALSO_DONE, "and"}), len(words))
    while end and words[end - 1] not in {*PREPS, *ALSO_DONE}:
        end -= 1
    return end if end > 1 and not PREPS.keys().isdisjoint(words[:end]) else int(bool(words) and words[0] in PREPS)


class PartRead(ValueError):
    """The number read is only part of an amount."""


def _in_ascii(figures):
    figures = re.sub(_FRACTION, lambda said: f" {unicodedata.normalize('NFKC', said[0])} ".replace("⁄", "/").replace("∕", "/"), figures)
    return re.sub("[‐‑‒−]", "-", re.sub(r"(?<!\d)\.(?=\d)", "0.", figures)).lstrip()


def _and_fraction(said):
    return f"{said[1]}{said[2]} {_in_ascii(said[3])}"


def _leading(text):
    """Write the amount at the start the way `PREFIX` reads it. Later numbers belong to the food and stay as typed."""
    said = AND_FRACTION.match(text)
    if said:
        text = _and_fraction(said) + text[said.end():]
    for pattern in FIGURES:
        said = pattern.match(text)
        plain = _in_ascii(said[0]) if said else ""
        if said and PREFIX.fullmatch(plain):
            return plain + text[said.end():]
    return text


def _goes_on(amount, rest):
    """Whether a smaller measure after an amount may belong to it, as in "1 lb 4 oz beef"."""
    second = SECOND_MEASURE.match(rest)
    unit = second and ("fl oz" if second[2] else UNITS[second[3].casefold()])
    if not second or not any({unit, amount.unit} <= system for system in SYSTEMS):
        return False
    one, part = (Fraction((unit_info(name, "us_customary") or ("", "", 0))[2]) for name in (amount.unit, unit))
    return part < one and Fraction(fraction(second[1])) * part < one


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
    parts = JOINED.split(AND_FRACTION.sub(_and_fraction, text))
    if len(parts) < 2 or re.search(r"\bor\b|[()]", text, re.I):
        return None
    for part in parts:
        # What follows a comma is read by the caller. With a number, it may divide the first food,
        # as in "2 lemons, 1 juiced and 1 cut into wedges".
        named, *rest = part.split(",")
        try:
            choice = _choice(named)
        except PartRead:
            return None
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
    text = _in_digits(_leading(text))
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
    if UNCLEAR.match(text):
        raise ValueError("The first number may not be an amount")
    match = PREFIX.match(text)
    if match:
        low, high = match["low"], match["high"] or match["to"]
        try:
            amount = Amount(min=fraction(low), max=fraction(high), approximate=approximate) if high else Amount(value=fraction(low), approximate=approximate)
        except (ValueError, ZeroDivisionError):
            return None
        text = text[match.end():].strip()
        if any(rest.match(text) for rest in REST[:2]):
            raise PartRead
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
            and all(t.casefold() in DESCRIPTIONS for t in tokens[_prepared_first(tokens):-2])):
        # The unit may follow the food. Without it, "4 garlic cloves" counts four whole garlics.
        # Any other word may be the real unit, as in "1 jar garlic cloves".
        amount.unit, amount.source_unit = "clove", tokens.pop()
    if amount and amount.kind == "measured" and (REST[2].match(" ".join(tokens)) or _goes_on(amount, " ".join(tokens))):
        raise PartRead
    before = _prepared_first(tokens)
    after_preparation = list(preparation)
    if before:
        done = " ".join(tokens[:before]).casefold()
        preparation.insert(0, PREPS.get(done, done))
        tokens = tokens[before:]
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
    if THOUSANDS.search(text):
        raise ValueError("The dot may mark thousands")
    working = text.strip()
    for glyph, replacement in GLYPHS.items():
        working = working.replace(glyph, " " + replacement + " ")
    working = working.strip()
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
    each = re.fullmatch(rf"({NUMBER})\s+(\w+)\s+each\s+(.+)", _leading(working), re.I)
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
        unresolved.extend("or " + part.strip() for part in parts[1:] if SO_MUCH.match(part))
        parts = [part for n, part in enumerate(parts) if not n or not SO_MUCH.match(part)]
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
            return Interpretation(unresolved=[text])
        readable = [choice for choice in choices if choice]
        _share_amount(readable)
        requirements.append(Requirement(choices=readable, optional=optional, divided=divided))
    return Interpretation(requirements=requirements, unresolved=unresolved[:30])


def interpret(text: str) -> Interpretation:
    """Attach provenance and safely abstain on bounded-model errors."""
    try:
        result = _interpret(text)
    except (ValueError, KeyError, ZeroDivisionError, OverflowError):
        result = Interpretation(unresolved=[text[:4000]])
    return result.model_copy(update={"source_text": text[:4000], "parser_version": VERSION})
