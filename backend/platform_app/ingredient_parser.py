"""The rules for ingredient lines. They read only what the wording proves."""

from fractions import Fraction
import re
from typing import TypeGuard
import unicodedata

from platform_app.catalog_seed import FOODS, NAMES
from platform_app.catalog_values import key, same_but_for_number
from platform_app.ingredient_models import Amount, Choice, Interpretation, Requirement
from platform_app.purposes import DOING, PURPOSE
from platform_app.text_repair import with_plain_notes
from platform_app.units import ALIASES, unit_info

VERSION = "ingredient-rules-13"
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
# Units that only an ingredient line may use. In a step, "180 C" is a temperature and "4 pieces" is no amount of food.
# T and t are left out: a page that lost its capitals would turn a tablespoon into a teaspoon.
SHORT = {word: ALIASES[word] for word in "c tb tbsps tsps pt pts qt qts gal gals doz gr gm gms".split()}
LINE_UNITS = {**UNITS, **SHORT}
LINE_COUNTED = {**COUNTED, "bottle": "bottles", "branch": "branches", "carton": "cartons", "container": "containers", "dash": "dashes",
                "dessertspoon": "dessertspoons", "drop": "drops", "ear": "ears", "envelope": "envelopes", "leaf": "leaves",
                "loaf": "loaves", "packet": "packets", "piece": "pieces", "pod": "pods", "punnet": "punnets", "rasher": "rashers",
                "rib": "ribs", "sachet": "sachets", "scoop": "scoops", "sheet": "sheets", "splash": "splashes", "stem": "stems",
                "strip": "strips", "tub": "tubs"}
SHORT_COUNTED = {"pkg": "package", "pkgs": "packages"}
# One of these may begin the name of a food, as in "1 drop cookie dough", "1 sheet cake" and "1 strip steak". "Of" proves the unit.
NEEDS_OF = frozenset("bottle drop leaf loaf pod rib sheet stem strip".split())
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
# Without a number, one of these is one: "sprig thyme" and "dash of hot sauce". The other units need "of" for that.
ONE_ALONE = frozenset("bunch dash handful pinch splash sprig".split())
# One food, though "and" is in its name.
JOINED_NAMES = re.compile(r"(?<!\w)(?:half(?:-and-| (?:and|&) )half|mac(?:aroni)? (?:and|&) cheese|pork (?:and|&) beans)(?!\w)", re.I)
# A number inside the name of a food, as in "10x sugar", "2% milk" and "five-spice powder".
NUMBERED_NAMES = re.compile(r"(?<!\w)(?:\d+x|\d+(?:\.\d+)?%|two percent|(?:five|seven|nine|twelve|5|7|9|12)[ -](?:spice|grain|bean))(?!\w)", re.I)
# "peeled", "finely" and "skin-on" describe a food. "Seed", "seaweed" and "jelly" are foods.
_DESCRIBES = re.compile(r"(?:(?<!e)ed|-(?:in|on|off|free))$")
_DESCRIBING = {*DESCRIPTIONS, *PREPS, "pureed", "cut", "dry", "cold", "warm", "hot", "crisp", "thin", "thick", "lean",
               "leaves", "stems", "stalks", "tops", "tender", "torn", "simmering", "finely", "thinly", "thickly", "roughly", "coarsely", "lightly", "freshly"}
# Words that only measure. "And 2 sprigs for garnish" is more of the food before it.
ONLY_MEASURES = frozenset([*UNITS, *LINE_COUNTED, *LINE_COUNTED.values(), *INFORMAL])
# The part of a food, or a unit. By itself, as in "plus 2 tbsp juice", it does not say of which food.
NOT_BY_ITSELF = frozenset([*"""brine drippings fat flakes flesh fronds halves juice liquid peel pulp rind seeds slices wedges
                           yolk yolks white whites zest garnish""".split(),
                           *ONLY_MEASURES])
# What is left from cooking another food, and how warm the first one is. Neither is a second food to buy.
OF_THE_DISH = re.compile(r"\b(?:blanching|braising|cooking|marinating|pasta|poaching|potato|rice|simmering|soaking|steaming)\s+(?:water|liquid|juices?)\b"
                         r"|\b(?:lukewarm|tepid|(?:room\s+)?temperature)$", re.I)
# No food starts with these, as in "1 cup milk or enough to cover" or "2 apples and 2 to serve".
NOT_A_FOOD = re.compile(r"(?:it|them|to|as|at|on|for|more|less|additional|thereabouts|enough|until|if|use|set|none|omit|skip|leave|not|slightly|possibly"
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
            + "|".join(word for word, unit in LINE_UNITS.items() if (unit_info(unit, "us_customary") or ("", ""))[1] in ("mass", "volume")) + ")")
_UNIT = "|".join([_MEASURE, *LINE_UNITS, *COUNTED, *COUNTED.values()])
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
SECOND_MEASURE = re.compile(rf"({NUMBER})[\s-]*(fl(?:uid)?\.?\s*)?({'|'.join(LINE_UNITS)})(?!\w|-)", re.I)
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
# "1 can (15 oz) black beans" and "2 cans (14 oz each) tomatoes" put it in brackets there.
SIZE_BEHIND = re.compile(rf"^(?P<count>\d+)\s+(?P<container>{CONTAINER})\s*\(\s*(?P<size>{NUMBER})[\s-]*(?P<unit>{SIZE_UNIT})(?P<each>\s+each)?\s*\)\s*(?P<food>(?!(?:(?:in\s+)?total|combined|altogether|each)\b)[^\s,].*)$", re.I | re.S)
# One stick holds what the brackets say. "2 sticks (1 cup)" says it of both, and a stick of celery may be measured chopped.
STICK_HOLDS = re.compile(rf"^1\s+stick\s*\(\s*({NUMBER})\s*(cup|tbsps?|tablespoons?)\.?\s*\)\s*((?:[^\W\d]+\s+)*(?:butter|margarine|shortening)(?!\w).*)$", re.I | re.S)
HELD_SIZE = re.compile(rf"\b(?:{CONTAINER}|stick)\s*\(", re.I)
# "Olive or canola oil" says "oil" of both. Wine and cider are drinks of their own, beside a vinegar too.
SHARED_LAST = frozenset("oil stock broth juice vinegar".split())
OWN_DRINK = re.compile(r"\b(?:wine|cider)$", re.I)
CATALOG = {key(name): food[0] for food in FOODS for name in (food[1], *NAMES.get(food[0], ()))}
SEASONING = r"(?:(?:kosher|sea|table|flaky|coarse|coarsely|fine|finely|black|white|fresh|freshly|ground|cracked)\s+)*(?:salt|pepper)"
SEASONINGS = re.compile(rf"({SEASONING})\s+(?:and|&)\s+({SEASONING})(\s+to\s+taste|\s+as\s+needed)?", re.I)
# Signs of a second amount or food, as in "a pound and a half of beef" or "1 bag of 6 lemons".
ANOTHER = re.compile(rf"\b(?:and|with|minus|less|per|apiece|half|an?|{'|'.join(WORDS)})\b|[&/\d]", re.I)
JOINED = re.compile(r",?\s+(?:and|&)\s+", re.I)
FURTHER = re.compile(r",\s*plus\s+", re.I)
# "For the topping" and "and more for dusting" say why, and name no food.
WHAT_FOR = re.compile(rf"(?P<food>.*?[^\s,])\s+(?P<purpose>(?:(?:and|plus|with)\s+(?:(?:some\s+)?(?:more|extra)|a\s+(?:little|bit)(?:\s+(?:more|extra))?)\s+)?{PURPOSE})", re.I | re.S)
# How full the cup is. It leaves the food as it is, and so does the warmth of butter.
PACKED = re.compile(r"((?:(?:firmly|gently|lightly|loosely|tightly|well)[\s-]+)?packed|melted|softened)\s+(?=\S)", re.I)
# Two ways to cut one food, as in "shredded or julienned carrots", or two sizes of it. "Dried or fresh" may be two foods.
_WAY = rf"(?:(?:{'|'.join(HOW)})\s+)?(?:chopped|crumbled|cubed|diced|grated|halved|julienned|minced|pressed|quartered|shaved|shredded|sliced|slivered|torn)"
_SIZE = r"(?:small|medium|large|extra[\s-]large|jumbo)"
EITHER_WAY = re.compile(rf"(?<!\S)(?:{_WAY}\s+or\s+{_WAY}|(?P<size>{_SIZE}\s+or\s+{_SIZE}))(?=\s+[^\W\d])(?!\s+or\b)", re.I)
EITHER_WAY_AFTER = re.compile(rf"(?<=,)\s*{_WAY}\s+or\s+{_WAY}\s*(?=,|$)", re.I)
HELD = "\0"  # Stands for each space of such a phrase, so that it is one word and nothing splits it.
# "9-inch pie crust": how long or thick a food is, never how many. Two measures may say the same, as in "5cm/2in piece".
# "9x13-inch", "9-by-13-inch" and "9- to 10-inch" name two of them.
_LENGTH = (rf"{NUMBER}(?:\s*{DASH}?\s*(?:{DASH}|(?:to|by)\b|[x×])\s*{DASH}?\s*{NUMBER}){{0,2}}(?:\s|{DASH})*"
           r"(?:inch(?:es)?(?!\w)|in(?!\w|-(?!thick|long|wide|square|round|diameter|cube|piece|slice))\.?|[cm]m(?!\w)|(?:centi|milli)met(?:er|re)s?(?!\w)|\"|”|″)")
_LONG = rf"{_LENGTH}(?:\s*/\s*{_LENGTH})?(?:[\s-]*(?:thick|long|wide|square|round|diameter)(?!\w))?"
_CUTS = r"(?:chunks|cubes|fingers|knobs|lengths|pieces|rounds|slabs|slices|sprigs|squares|stalks|sticks|strips|wedges|branch|chunk|cube|length|section|square)"
_LENGTH_AND_CUT = rf"(?:about\s+)?{_LONG}(?:[\s-]+(?:thick\s+)?{_CUTS}(?!\w))?"
A_LENGTH = re.compile(_LENGTH_AND_CUT, re.I)
# The first number may be how many there are, as in "2 x 5cm piece" and "4 1/2-inch thick chops". Nobody can tell, so a length
# that begins so says no amount, and it is no harmless remark either.
MAY_COUNT = re.compile(rf"(?:about\s+)?(?!1(?![\d./]))\d+(?:(?P<times>\s*[x×])|\s+\d+/\d|\s+{DASH}\s*\d)", re.I)
LENGTH_FIRST = re.compile(rf"(?P<length>{_LENGTH_AND_CUT})[\s-]*(?:of\s+)?(?P<food>(?!of\b)\S.*)", re.I | re.S)
_ONE_CUT = re.compile(r"(?:knob|piece|slice|sprig|stalk|stick|strip)\s+(?:of\s+)?[^\W\d]", re.I)
# Named by itself, one of these is one. "2-inch ginger" is not one ginger.
_ONE_THING = re.compile(r"(?:[^\W\d]+(?:-[^\W\d]+)*\s+)*(?:baguette|cake|crust|pita|shell|stick|tortilla)", re.I)
# What a weight may come in without making another food of it. Jars, cartons and cans do, except for these cans ([B12-D1]).
_HOLDER = frozenset("bag pack package punnet tub".split())
_SAME_IN_A_TIN = re.compile(r"(?:(?:black|borlotti|butter|cannellini|garbanzo|haricot|(?:red\s+)?kidney|pinto|white)\s+beans|chick\s?peas"
                            r"|(?:(?:brown|green)\s+)?lentils|sweet\s?corn|corn)", re.I)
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


# --- Notes after the food ---
# A note after a dash or a star is read as one after a comma: "potatoes - peeled", "rice* rinsed". "Low-fat" has no such dash.
# Nor has "Ro*Tel" a star.
_MARK = re.compile(r"(?<=\s)[-–—](?=\s)|(?P<star>(?!(?<=\w)\*+\w)\*+(?:\s+\*+)*)")
_FIGURE = r"[\d¼-¾⅐-⅞]"
# A dash behind a number is in a range or a name, as in "1 - 2 cups" and "7 - Up". A star between two means "times".
_BEHIND_A_NUMBER = re.compile(rf"{_FIGURE}\s*$")
# No food ends with one of these, so the dash behind it is in a name that someone wrote with spaces, as in "all - purpose flour".
_NAME_GOES_ON = re.compile(r"(?:\b(?:air|all|and|bite|cold|deep|double|dry|extra|farm|fire|five|free|full|grass|half|hand|high|home|large|long|low|lower|medium|multi"
                           r"|non|old|or|oven|pan|pre|quick|ready|reduced|self|semi|short|slow|small|stir|stone|store|sun|thick|thin|un|vine|whole|wild|with"
                           r"|[a-z])|&)\s*$", re.I)
_NAME_ENDS = re.compile(r"\s*(?:free(?!\s+(?:range|from|of)\b)|style|sized?(?!\s+of\b))(?!\w)|\s*(?:and|&|n)\s+[-–—]\s", re.I)
# The same for what makes one name with the word before it, as in "salt - reduced soy sauce" and "Pepper - Jack cheese".
_AND_A_FOOD = re.compile(r"\s*(?:based|boiled|cured|dried|flavou?red|grade|infused|leaf|packed|raising|reduced|rising|salted)\s+(?P<food>[^\W\d_]{3,})", re.I)
_TWO_WORDS = re.compile(r"\b(?:(?:colby|monterey|pepper)\s+-\s+jack|sugar\s+-\s+snap|apple\s+-\s+cider|ice\s+-\s+cold|coca\s+-\s+cola|tex\s+-\s+mex"
                        r"|[bp][ao]k\s+-\s+cho[iy]|baking\s+-\s+(?:powder|soda)|cream\s+-\s+cheese|chocolate\s+-\s+chips?|sea\s+-\s+salt)\b", re.I)
_AND_ANOTHER = re.compile(r"\s*(?:and|&)\s+(?P<food>[^\W\d_]+)", re.I)  # "Salt* and pepper"
_NO_FOOD = frozenset("and at for from in into on or overnight then until weight well with".split())
_BONE = re.compile(r"\b(?:bone|fat|head|peel|rind|root|shell|skin|stem|tail)\s*$", re.I)
_IN_OR_ON = re.compile(r"\s*(?:in|on|off)(?!\w)(?!\s+(?:an?|the|\d))", re.I)
_BEFORE_A_FOOD = frozenset([*ONLY_MEASURES, *SHORT, *COUNTED, *COUNTED.values(), *SHORT_COUNTED, *INFORMAL, *(f"{word}s" for word in INFORMAL), *"""
    all-purpose baking couple few flat freeze generous good hard heavy lg light med several sm soft some sour
    a about an and approx approximately approximate around cm each extra fl half heaped heaping imperial inch inches level metric mm of or plus quarter rounded
    scant to uk us x one two three four five six seven eight nine ten eleven twelve""".split()])
# "Acme® Rice Sides™ - Beef" is the name of one product, and a star behind a brand, as in "ACME* rice", is no note either.
_BRAND = re.compile(r"[®™]")
# A star in front of one of these is inside a name, as in "soy* sauce" and "*heavy* cream".
_ENDS_A_NAME = re.compile(r"\s+(?:beans?|broth|butter|cheese|cream|flour|juice|milk|oil|paste|powder|rice|salt|sauce|seeds?|stock|sugar|syrup|vinegar|wine)"
                          r"\s*(?:$|[,(*]|[-–—]\s)", re.I)
# Examples of the food before them. "If you like" and "cut like matchsticks" name none.
_EXAMPLE = re.compile(r"(?<![\s,])[\s,]+(?P<word>such\s+as|like|e\.?\s?g\b\.?,?)(?=\s*\w)", re.I)
_SOMEBODY_LIKES = re.compile(r"\b(?:anything|as|do|don['’]?t|feels?|i|if|is|it|just|looks?|more|much|not|something|tastes?|they|to|we|would|you)\s*$", re.I)
_LIKES_IT = re.compile(r"\s*(?:it|so|that|them|this|to)\b", re.I)
# A food with a measure of its own is no part of a note: "oil such as canola or 2 tbsp butter", "flour - sifted, or 3 cups rye".
_MEASURED = rf"(?:about\s+)?{_FIGURE}[\d\s./¼-¾⅐-⅞]*(?:{_MEASURE})(?!\w)"
# So is one that is counted, as in "milk such as whole and 2 eggs", "and a pinch of salt" and "and pepper to taste".
_COUNTED_OUT = (rf"(?:about\s+)?(?:{_FIGURE}[\d\s./¼-¾⅐-⅞]*(?<=\s)(?=[^\W\d_])|(?:{'|'.join(WORDS)})\s"
                rf"|an?\s+(?:\w+\s+)?(?:{_UNIT}|{'|'.join(INFORMAL)})(?!\w))|(?!more\b)[^,]*\bto\s+taste\b")
_ASKS_FOR_MORE = re.compile(rf",?\s+(?:\+|plus\b|(?:and|or|&)\s+(?:{_MEASURED}|{_COUNTED_OUT})|(?:and|&)\s+an?\s)", re.I)
_OR_IN_A_NOTE = re.compile(rf"(?:(?<=[^\s,])|(?<=,)(?!\s+or\s+{_MEASURED}))\s+(?=or\s)", re.I)
# Examples in a part that is a remark anyway belong to it, as in "rice, plus garnish such as nori".
_IN_A_REMARK = re.compile(rf",\s*(?:and|as|for|plus|then|to|with)\b(?!\s+(?:{_MEASURED}|{_COUNTED_OUT}))[^,]*$", re.I)
_JOINS = re.compile(r"\b(?:and|or)\b|&", re.I)
# Stand for a space and a comma inside a note, so that an "or" there splits nothing and a list stays in one piece.
_KEPT_SPACE, _KEPT_COMMA = "\1", "\2"


def _names_a_food_in(text):
    """Whether any part of this names a food, besides amounts and words that describe."""
    return any(words and names_food(" ".join(words)) for words in (
        [word for word in re.findall(r"[^\W\d_]+(?:[-'’][^\W\d_]+)*", part.casefold()) if word not in _BEFORE_A_FOOD] for part in text.split(",")))


def _outside_brackets(text):
    """The text with a dot for each character in brackets, so that nothing in there is taken for a mark."""
    depth, shown = 0, []
    for char in text:
        depth += char == "("
        shown.append("." if depth else char)
        depth = max(0, depth - (char == ")"))
    return "".join(shown)


def _ends_the_food(mark, before, after, named):
    """Whether a note follows this dash or star. None means that none does and the star is only left out.

    `named` tells whether the line named a food before this mark or an earlier one.
    """
    behind_a_number = _BEHIND_A_NUMBER.search(before)
    if not before.strip() or behind_a_number and (not mark["star"] or re.match(rf"\s*{_FIGURE}", after)):
        return False
    if mark["star"]:
        other = _AND_ANOTHER.match(after)
        if _ENDS_A_NAME.match(after) or other and names_food(other["food"]):
            return None
        if not named:  # "1 cup *basmati rice"
            return None if names_food(after) else False
        *_, word = before.split()
        brand = word.isupper() and len(word) > 1 and not (before + after).isupper() or word[:1].isupper() and _BRAND.search(before)
        return None if brand or re.match(r"\s*(?:[^\w\s&]|$)", after) else True
    other = _AND_A_FOOD.match(after)
    return bool(named and re.search(r"\w", after) and not (
        other and other["food"].casefold() not in _NO_FOOD and names_food(other["food"])
        or _TWO_WORDS.search(f"{before.split()[-1]} - {' '.join(after.split()[:1])}") or
        _NAME_GOES_ON.search(before) or _NAME_ENDS.match(after) or _BONE.search(before) and _IN_OR_ON.match(after)
        or _BRAND.search(before) and re.match(r"\s*[A-Z][a-z]", after)))


def _examples_in(text):
    """What is before the examples in this text, with a comma unless they are in a remark, the examples in one piece and what is behind them."""
    seen = _outside_brackets(text)
    for said in _EXAMPLE.finditer(seen):
        before, after = seen[:said.start()], seen[said.end():]
        if not _names_a_food_in(before):
            continue
        if said["word"].casefold() == "like" and (_SOMEBODY_LIKES.search(before) or _LIKES_IT.match(after) or "," not in said[0]
                                                  and not names_food(before.split()[-1])):
            continue
        other = _ASKS_FOR_MORE.search(after)
        first, *more = (after[:other.start()] if other else after).split(",")
        # A list goes on to its last "or" or "and". "Peeled and diced" is not of it.
        several = 0
        for place, part in enumerate(more, 1):
            if not names_food(_JOINS.sub(" ", part).replace(".", " ")):
                break
            several = place if _JOINS.search(part) else several
        end = said.end() + len(",".join([first, *more[:several]]))
        return (text[:said.start()] + "," * (not _IN_A_REMARK.search(before)), re.sub(r"\s", _KEPT_SPACE, text[said.start("word"):end]).replace(",", _KEPT_COMMA),
                text[end:] if other else _with_or_kept(text[end:]))
    return text, "", ""


def _with_or_kept(words):
    """Words after a food, in which "or" makes no second food without a measure. "Diced or sliced" is a preparation."""
    return _OR_IN_A_NOTE.sub(_KEPT_SPACE, EITHER_WAY_AFTER.sub(lambda said: " " + _held(said), words))


def _is_another_choice(note):
    """Whether this note is a second food, as in "1 cup milk - or cream"."""
    return bool(re.match(r"or\b", note, re.I))


def _kept_note(note):
    if _is_another_choice(note):
        return note
    # "Optional" alone is no remark, but "optional garnish" is one.
    return ((_KEPT_SPACE if re.match(r"(?:optional|divided)\b(?!\s*(?:,|$))", note, re.I) else "")
            + _with_or_kept("," + note)[1:].strip())


def _food_and_notes(text):
    """The line up to its first note, and each note that a dash or a star begins."""
    seen, pieces, at, named = _outside_brackets(text), [""], 0, False
    for mark in _MARK.finditer(seen):
        before, after = seen[:mark.start()], seen[mark.end():]
        named = named or _names_a_food_in(before)
        ends = _ends_the_food(mark, before, after, named)
        if ends is not False:
            pieces[-1] += text[at:mark.start()]
            at = mark.end()
        if ends:
            pieces.append("")
    pieces[-1] += text[at:]
    return [piece.strip() for piece in pieces]


def with_notes_apart(text):
    """The line with a comma before each note that a dash, a star or a word such as "like" begins. See `as_written`."""
    if not (_MARK.search(text) or _EXAMPLE.search(text)):
        return text
    food, *notes = _food_and_notes(text)
    before, examples, behind = _examples_in(food)
    return ", ".join([f"{before} {examples}{behind}" if examples else food, *map(_kept_note, notes)])


def without_notes(text):
    """The line without those notes and examples, to read only its amount. A note that may add to the amount, or is a second food, stays."""
    food, *notes = _food_and_notes(text)
    before, _, behind = _examples_in(food)
    return ", ".join([as_written(before.removesuffix(",") + behind), *(note for note in notes if _is_another_choice(note) or _ASKS_FOR_MORE.search(" " + note))])


def as_written(text):
    """The words of `with_notes_apart` without the signs that hold them together."""
    return text.replace(_KEPT_SPACE, " ").replace(_KEPT_COMMA, ",").strip()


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


def _take_packed(tokens, amount, noted):
    """The words of a food without "packed", "melted" or "softened" before it, which go to `noted`."""
    said = PACKED.match(" ".join(tokens)) if amount and amount.kind == "measured" and amount.unit else None
    if not said or tokens[len(said[0].split())].casefold() in ("and", "or", "&") or not names_food(" ".join(tokens)[said.end():]):
        return tokens
    noted.append(" ".join(said[1].casefold().split()))
    return " ".join(tokens)[said.end():].split()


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
    unit = second and ("fl oz" if second[2] else LINE_UNITS[second[3].casefold()])
    if not second or not any({unit, amount.unit} <= system for system in SYSTEMS):
        return False
    one, part = (Fraction((unit_info(name, "us_customary") or ("", "", 0))[2]) for name in (amount.unit, unit))
    return part < one and Fraction(fraction(second[1])) * part < one


def _counted(word, several):
    """The unit a counted word names, when it agrees with the number beside it."""
    return next((unit for unit, plural in COUNTED.items() if word == (plural if several else unit)), None)


def _unit_at(words, several):
    """The unit that the first of these words is, when it agrees with its number and the next words are a food."""
    word, rest = words[0].casefold().rstrip("."), " ".join(words[1:])
    word = SHORT_COUNTED.get(word, word)
    of = bool(rest) and words[1].casefold() == "of"
    unit = next((unit for unit, plural in LINE_COUNTED.items() if word == (plural if several else unit)), None)
    if not unit or unit in NEEDS_OF and not several and not of:
        return None
    left = NUMBERED_NAMES.sub("", JOINED_NAMES.sub("", rest))
    if ANOTHER.search(left):
        # A bag holds its peas and carrots together. "2 sprigs thyme and rosemary" may be two of each.
        both = re.fullmatch(r"(?:of\s+)?([^\W\d][^\d,&/]*?)\s+(?:and|&|with)\s+([^\W\d][^\d,&/]*)", left, re.I)
        if unit not in ("bag", "jar", "package") or not both or any(ANOTHER.search(food) or not names_food(food) for food in both.groups()):
            return None
    return unit


def _unit_after(tokens, several):
    """The unit behind its food, as in "3 rosemary sprigs". "Beef ribs" are a food, and "parsley stalks" a part of one."""
    if len(tokens) < 2:
        return None
    word = tokens[-1].casefold()
    unit = next((unit for unit in ("bulb", "rib", "sprig", "stalk") if word == (LINE_COUNTED[unit] if several else unit)), None)
    food = tokens[_prepared_first(tokens):-1]
    if (not unit or not food or unit in ("rib", "stalk") and food[-1].casefold() not in ("celery", "lemongrass") or not names_food(" ".join(food))
            or not all(re.fullmatch(r"[^\W\d]+(?:-[^\W\d]+)*", each) for each in food) or ANOTHER.search(" ".join(food))
            or any(re.fullmatch(rf"{_PACKAGE}e?s?", each, re.I) for each in food)):
        return None
    return unit


def _one_alone(text):
    """Whether a measure without a number begins this text, so that it is one, as in "dash of hot sauce"."""
    said = re.match(r"(?:(?:small|medium|large)\s+)?(\w+)\s+(of\s+)?\S", text, re.I)
    word = said[1].casefold() if said else ""
    return bool(word in ONE_ALONE or said and said[2] and word in LINE_COUNTED) and not (
        ANOTHER.search(text.split(",")[0]) or re.search(r"\s(?:to\s+taste|as\s+needed)\b", text, re.I))


def _in_digits(text):
    """Write a spelled amount in digits, if what follows proves that it is one.

    A unit does, as in "two cups flour". So does one plain food, as in "two large eggs". Anything
    else stays as written, because "five spice powder" and "two percent milk" are names.
    """
    if _one_alone(text):
        return "1 " + text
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
    if (sized or unit in UNITS or measured and _unit_at([unit, *measured[1:]], several)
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
    spelled = [not _one_alone(part) and _in_digits(part) != part for part in parts]
    return (spelled[0] and not all(spelled)) or any(
        part.split(",")[0].strip().casefold() in {*WORDS, "so", "more"} for part in parts)


def _measured_food(choice: Choice | None, length=None) -> TypeGuard[Choice]:
    """Whether this part of a line states an amount and a whole food of its own. "2 slices" does not."""
    return bool(choice and (length or choice.amount.kind == "measured") and choice.food[0].isalpha() and names_food(choice.food)
                and not re.search(r"\d|\b(?:per|apiece|reserved)\b", choice.food, re.I))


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
        length, named = _without_length(named)
        try:
            choice = _choice(named)
        except PartRead:
            return None
        # "And a little for the pan" is more of the first food.
        if choice and choice.purpose and not choice.amount.unit and not re.match(r"\W*\d", named):
            return None
        # Nor are "2 sprigs for garnish" and "1-inch piece" foods of their own.
        if choice and (choice.purpose or length) and choice.food.casefold() in ONLY_MEASURES:
            return None
        if not _measured_food(choice, length) or length and re.fullmatch(_CUTS, choice.food, re.I) or any(ANOTHER.search(segment) for segment in rest):
            return None
    return parts


def _further(text):
    """What ", plus" adds, when every part has an amount and a food of its own: the parts, or one food with a sum.

    "Plus 2 tbsp for dusting" and "plus wedges" stay as they are, and so does a food that may be the first one under
    another name, as in "plus 15 g butter" after unsalted butter.
    """
    parts = FURTHER.split(text)
    if len(parts) < 2 or re.search(r"\bor\b|[()]", text, re.I):
        return None
    choices = []
    for part in parts:
        named, *rest = part.split(",")
        if any(segment.strip().casefold() not in PREPS for segment in rest):
            return None
        try:
            choice = _choice(part) or (_choice(f"{part} {choices[0].food}") if choices and not rest else None)
        except (PartRead, ValueError):
            return None
        if (not _measured_food(choice) or choice.food.casefold() in NOT_BY_ITSELF or OF_THE_DISH.search(choice.food) or re.fullmatch(DOING, choice.food, re.I)
                or choice.amount.sum or choice.package
                or re.search(r"\b(?:for|from|if|in|into|of|on|that|the|to|until)\b", choice.food, re.I)
                or ANOTHER.search(JOINED_NAMES.sub("", choice.food))):
            return None
        choices.append(choice)
    first, *others = choices
    infos = [unit_info(choice.amount.unit, "us_customary") for choice in choices]
    kinds = {info[1] if info else None for info in infos}
    if all(same_but_for_number(first.food.casefold(), other.food.casefold()) for other in others):
        alike = all((other.preparation, other.size, other.purpose) == (first.preparation, first.size, None) for other in others)
        if not alike or first.purpose or len(kinds) != 1 or not kinds <= {"mass", "volume"}:
            return None
        return first.model_copy(update={"amount": Amount(sum=[choice.amount for choice in choices])})
    names = [{re.sub(r"(?:(?<=o)es|s)$", "", word) for word in choice.food.casefold().split()} for choice in choices]
    if any(one <= other for n, one in enumerate(names) for m, other in enumerate(names) if n != m) or not all(
            other.amount.unit for other in others):
        return None
    return parts


def _held(said):
    return re.sub(r"\s+", HELD, said[0].strip())


def _hold_either(text):
    """Make one word of "shredded or julienned" before a food, or after its comma, so that it is no choice of foods."""
    found = EITHER_WAY.search(text)
    if found:
        before = text[:found.start()].strip()
        try:
            amount = _choice(before + " ingredient") if before else None
        except ValueError:
            return text
        plain = not before or amount and amount == Choice(food="ingredient", amount=amount.amount)
        if plain and not (found["size"] and (not amount or amount.amount.unit)):
            text = text[:found.start()] + _held(found) + text[found.end():]
    return EITHER_WAY_AFTER.sub(lambda said: " " + _held(said), text)


def _without_length(part):
    """A part that begins with a length, as the words of that length and the rest, with "1" where it is one piece."""
    said = LENGTH_FIRST.fullmatch(part.strip(" ,"))
    if not said or not said["food"][0].isalpha():  # `_choice` reads nothing that begins with a length.
        return None, part
    food = said["food"]
    whole = not re.search(rf"{_CUTS}$", said["length"], re.I)
    # One piece is one, whatever its size. After "2 x" a cook writes "piece" of two as well.
    several = MAY_COUNT.match(said["length"])
    one = not (several and several["times"]) and (_ONE_CUT.match(food) or whole and _ONE_THING.fullmatch(food.split(",")[0].strip()))
    return " ".join(said["length"].split()), f"1 {food}" if one else food


def _share_last_word(choices, parts):
    """Give "olive" its oil in "olive or canola oil", when that names one starter food and nothing says how else to read it."""
    for choice, following, part in reversed([*zip(choices, choices[1:], parts)]):
        words = following.food.split()
        if words[-1].casefold() not in SHARED_LAST or following.amount.kind != "unspecified":
            continue
        named = {CATALOG[key(name)]: name for start in range(1, len(words)) if key(name := f"{choice.food} {' '.join(words[start:])}") in CATALOG}
        info = unit_info(choice.amount.unit, "us_customary")
        poured = choice.amount.kind == "unspecified" or choice.amount.kind == "measured" and info and info[1] == "volume"
        if (len(named) == 1 and poured and "," not in part.strip(" ,") and not (choice.preparation or choice.purpose or OWN_DRINK.search(choice.food))
                and not {*key(choice.food).split()} <= {*key(following.food).split()}):
            [choice.food] = named.values()


def _size_of_each(said):
    """Whether a size behind a container is that of one. "2 packages (16 oz)" and "2 cans (28 oz)" may be both together.

    Two cans of 14 or 15 oz (400 g) are read as that each, because half of it is hardly sold.
    """
    if said["each"] or said["count"] == "1":
        return True
    info = unit_info(UNITS[said["unit"].casefold().rstrip(".")], "us_customary")
    return bool(said["count"] == "2" and said["container"].casefold() == "cans" and info and info[1] == "mass"
                and 380 < Fraction(fraction(said["size"])) * info[2] < 450)


def _share_amount(choices, sized):
    """Give "plain yogurt" its cup in "1 cup buttermilk or plain yogurt".

    Only a weight or a volume carries over. "2 cloves garlic or garlic powder" and "4 chicken
    breasts or tofu" do not say how much of the second food to use. Neither does "1 tbsp paste or
    2-inch ginger", which says it by its length. `sized` holds the places of such foods.
    """
    first, *others = choices
    terms = first.amount.sum or [first.amount]
    if (first.amount.kind != "measured" or first.package or ANOTHER.search(JOINED_NAMES.sub("", first.food)) or not all(unit_info(term.unit, "us_customary") for term in terms)
            or any(other.amount.kind == "measured" for other in others)):
        return
    for place, other in enumerate(others, 1):
        words = set(other.food.casefold().split())
        own_amount = (ANOTHER.search(JOINED_NAMES.sub("", other.food))
                      or words & {"of", "few", "several", "couple", "some", *INFORMAL, *UNITS, *COUNTED, *COUNTED.values()})
        if (place not in sized and other.amount.kind == "unspecified" and names_food(other.food) and not own_amount
                and not _unlike(first.food, other.food)):
            other.amount = first.amount.model_copy(deep=True)


def _choice(text) -> Choice | None:
    text = text.strip(" ,")
    if LENGTH_FIRST.fullmatch(text):
        return None
    head, comma, tail = text.partition(",")
    what_for = WHAT_FOR.fullmatch(head.rstrip())
    if what_for and names_food(what_for["food"]):
        choice = _choice(what_for["food"] + comma + tail)
        if choice:
            choice.purpose = " ".join(what_for["purpose"].split())
        return choice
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
    behind = SIZE_BEHIND.match(text)
    if behind and _size_of_each(behind) and not ANOTHER.search(behind["food"].split(",")[0]):
        text = f"{behind['count']} ({behind['size']} {behind['unit']}) {behind['container']} {behind['food']}"
    packed = next(filter(None, (pattern.match(text) for pattern in SIZED)), None)
    if packed:
        if ANOTHER.search(packed[5].split(",")[0]) and (packed.re is SIZED[2] or _counted(packed[4].casefold(), packed[4][-1] in "sS")):
            return None
        try:
            package = Amount(value=fraction(packed[2]), unit=UNITS[packed[3].casefold()])
            text = f"{packed[1]} {packed[4]} {packed[5]}"
        except (ValueError, ZeroDivisionError):
            return None
    elif (stick := STICK_HOLDS.match(text)) and not ANOTHER.search(stick[3].split(",")[0]):
        package, text = Amount(value=fraction(stick[1]), unit=LINE_UNITS[stick[2].casefold()]), f"1 stick {stick[3]}"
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
    either = [p.replace(HELD, " ") for p in parts[1:] if HELD in p]
    parts = [p for p in parts if HELD not in p or p is parts[0]]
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
    if amount and tokens and (tokens[0].casefold() in ("small", "medium", "large") or HELD in tokens[0] and re.match(_SIZE, tokens[0], re.I)):
        size = tokens.pop(0).casefold().replace(HELD, " ")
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
    word = tokens[0].casefold().rstrip(".") if tokens else ""
    # "2 c. à soupe" is no cup.
    short = word in SHORT and len(tokens) > 1 and re.match(r"of$|[^\W\d]{3}", tokens[1], re.I)
    if amount and amount.kind == "measured" and not amount.unit and (word in UNITS or short):
        original_unit = tokens.pop(0).rstrip(".")
        unit = UNITS.get(word) or SHORT[word]
        amount.unit = unit
        if original_unit != unit:
            amount.source_unit = original_unit
        if tokens and tokens[0].casefold() == "of":
            tokens.pop(0)
        food = " ".join(tokens[2:] if [t.casefold() for t in tokens[1:2]] == ["of"] else tokens[1:])
        if (len(tokens) > 1 and food and unit in ("g", "kg", "oz", "lb", "ml", "l") and not ANOTHER.search(food)
                and (tokens[0].casefold() in _HOLDER or tokens[0].casefold() in ("tin", "can") and _SAME_IN_A_TIN.fullmatch(food))):
            tokens = food.split()
    if amount and amount.kind == "measured" and not amount.unit and len(tokens) > 1:
        several = Fraction(amount.value or amount.max or 1) > 1
        unit = _unit_at(tokens, several)
        if unit:
            written = tokens.pop(0)
            amount.unit, amount.source_unit = unit, written if written != unit and written.casefold().rstrip(".") not in SHORT_COUNTED else None
            if len(tokens) > 1 and tokens[0].casefold() == "of":
                tokens.pop(0)
        elif unit := _unit_after(tokens, several):
            written = tokens.pop()
            amount.unit, amount.source_unit = unit, written if written != unit else None
    if (amount and amount.kind == "measured" and not amount.unit and len(tokens) > 1
            and [t.casefold() for t in tokens[-2:]] in (["garlic", "clove"], ["garlic", "cloves"])
            and all(t.casefold() in DESCRIPTIONS for t in tokens[_prepared_first(tokens):-2])):
        # The unit may follow the food. Without it, "4 garlic cloves" counts four whole garlics.
        # Any other word may be the real unit, as in "1 jar garlic cloves".
        amount.unit, amount.source_unit = "clove", tokens.pop()
    if amount and amount.kind == "measured" and (REST[2].match(" ".join(tokens)) or _goes_on(amount, " ".join(tokens))):
        raise PartRead
    noted = []  # What is done to the food without a word about when.
    if HELD in (tokens or [""])[0]:
        noted.append(tokens.pop(0).replace(HELD, " "))
    tokens = _take_packed(tokens, amount, noted)
    before = _prepared_first(tokens)
    after_preparation = list(preparation)
    if before:
        done = " ".join(tokens[:before]).casefold()
        preparation.insert(0, PREPS.get(done, done))
        tokens = _take_packed(tokens[before:], amount, noted)
    preparation = [*noted, *preparation, *either]
    stages = ([preparation[len(noted)] + " before measuring"] if before else []) + [
        p + " after measuring" for p in after_preparation]
    food = " ".join(tokens).replace(HELD, " ").strip()
    if not food or len(food) > 300 or re.search(r"[()×=]|\b(?:or|each|divided)\b", food, re.I):
        return None
    return Choice(food=food, amount=amount or Amount(kind="unspecified"), package=package, size=size, preparation=preparation,
                  state="; ".join(stages))


def _interpret(text: str, notes_apart=True) -> Interpretation:
    """Return suggestions for review. Unrecognized wording stays on the occurrence."""
    if len(text) > 4000:
        raise ValueError("Ingredient exceeds 4000 characters")
    if unreadable(text):
        food = Choice(food=text.strip()[:300], amount=Amount(kind="unspecified"))
        return Interpretation(requirements=[Requirement(choices=[food])], unresolved=[UNREADABLE])
    if THOUSANDS.search(text):
        raise ValueError("The dot may mark thousands")
    working = with_plain_notes(text.strip())
    for glyph, replacement in GLYPHS.items():
        working = working.replace(glyph, " " + replacement + " ")
    working = with_notes_apart(working.strip()) if notes_apart else working.strip()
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
    working = _hold_either(working)
    seasonings = SEASONINGS.fullmatch(working)
    each = re.fullmatch(rf"({NUMBER})\s+(\w+)\s+each\s+(.+)", _leading(working), re.I)
    requirements = []
    if each:
        chunks = [f"{each[1]} {each[2]} {food.strip()}" for food in re.split(r"\s+and\s+", each[3], flags=re.I)]
        alternatives = [[chunk] for chunk in chunks]
    elif not (optional or divided) and (joined := _each_measured(working)):
        alternatives = [[part] for part in joined]
    elif not (optional or divided) and (further := _further(working)):
        if isinstance(further, Choice):
            return Interpretation(requirements=[Requirement(choices=[further])])
        alternatives = [[part] for part in further]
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
        cleaned_parts, sized = [], set()
        for place, part in enumerate(parts):
            length, part = _without_length(part)
            if length:
                unresolved.append(length)
                sized.add(place)
            segments = part.strip(" ,").split(",")
            known = [segments[0]]
            for segment in segments[1:]:
                if segment.strip().casefold() in PREPS or HELD in segment:
                    known.append(segment)
                elif segment.strip():
                    unresolved.append(segment.strip())
            cleaned_parts.append(",".join(known))
        choices = [_choice(part) for part in cleaned_parts]
        if any(choice is None for choice in choices):
            return Interpretation(unresolved=[text])
        readable = [choice for choice in choices if choice]
        # "1 package (3 oz) shrimp or crab boil" may be one food. Only an amount of its own proves the other one.
        if len(readable) > 1 and any(map(HELD_SIZE.search, cleaned_parts)) and not all(map(_measured_food, readable)):
            return Interpretation(unresolved=[text])
        _share_last_word(readable, parts)
        _share_amount(readable, sized)
        requirements.append(Requirement(choices=readable, optional=optional, divided=divided))
    return Interpretation(requirements=requirements, unresolved=[as_written(words) for words in unresolved[:30]])


# Every word that `line_remarks` takes for a number, and every measure.
_MAY_SAY_AN_AMOUNT = re.compile(rf"{SAYS_AMOUNT.pattern}|{_FIGURE}|(?<!\w)third(?!\w)")
_GIVES_EXAMPLES = re.compile(r"(?:such\s+as|like|e\.?\s?g)\b", re.I)


def _is_only_a_measure(words):
    """Whether these words are an exact amount and nothing else, as "2 tbsp" is."""
    try:
        said = _choice(words + " ingredient")
    except (ValueError, KeyError, ZeroDivisionError):
        return False
    return said is not None and said == Choice(food="ingredient", amount=said.amount) and not said.amount.approximate


def amount_only_in_remarks(reading):
    """Whether a food has no amount and a remark may say it, as in "Flour - about 2 cups".

    `line_remarks` takes "about" for the line's own amount said again. So with the note cut off, any flour in stock would be
    enough. Not so for only a measure, as in "Butter - 2 tbsp", nor beside examples: these always leave the line in doubt.
    """
    return (any(choice.amount.kind != "measured" for need in reading.requirements for choice in need.choices)
            and any(_MAY_SAY_AN_AMOUNT.search(words.casefold()) and not _is_only_a_measure(words) for words in reading.unresolved)
            and not any(map(_GIVES_EXAMPLES.match, reading.unresolved)))


def interpret(text: str) -> Interpretation:
    """Attach provenance and safely abstain on bounded-model errors."""
    try:
        result = _interpret(text)
        if amount_only_in_remarks(result):
            result = _interpret(text, notes_apart=False)
    except (ValueError, KeyError, ZeroDivisionError, OverflowError):
        result = Interpretation(unresolved=[text[:4000]])
    return result.model_copy(update={"source_text": text[:4000], "parser_version": VERSION})
