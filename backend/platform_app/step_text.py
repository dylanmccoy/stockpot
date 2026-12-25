"""The times and amounts written in one step's text, with their places.

Places count the characters of the text as it was saved, so nothing here rewrites it. Only
wording that proves a reading is read. A time is read whole or left out.
"""
from fractions import Fraction
import re
from typing import NamedTuple
import unicodedata

from platform_app.ingredient_parser import COUNTED, INFORMAL, LINE_COUNTED, UNITS

ONES = {word: value for value, word in enumerate(
    "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen "
    "sixteen seventeen eighteen nineteen".split(), 1)}
TENS = {word: value * 10 for value, word in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)}
PARTS = {"half": Fraction(1, 2), "quarter": Fraction(1, 4), "fourth": Fraction(1, 4), "third": Fraction(1, 3)}
GLYPHS = "½¼¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘⅙⅚⅐⅑⅒"
DASHES = "-‐‑‒–—−"
MOST_SECONDS = 7 * 24 * 60 * 60

_FRACTION = r"\d{1,4}[/⁄∕]\d{1,4}"
_PART = r"(?:(?:(?:an?|one)[\s-]+)?(?:half|quarter|third)|two[\s-]+thirds?|three[\s-]+(?:quarters?|fourths?))\b"
_WORD = rf"(?:(?:{'|'.join(TENS)})(?:[\s-](?:{'|'.join(list(ONES)[:9])}))?|{'|'.join(sorted(ONES, key=len, reverse=True))})\b"
_DIGITS = (rf"(?:\d{{1,4}}(?:\s+|[{DASHES}]){_FRACTION}|\d{{1,4}}\s*[{DASHES}]?[{GLYPHS}]|{_FRACTION}|[{GLYPHS}]"
           r"|\d{1,3}(?:,\d{3})+(?:\.\d{1,6})?|\d{1,7}(?:\.\d{1,6})?|\.\d{1,6})")
# "1½", "1 and 1/2", "two and a half", "half a", "twenty-five", "an"
_NUMBER = (rf"(?:(?:{_FRACTION}|[{GLYPHS}]|{_PART})(?:\s+of)?[\s-]+an?\b|{_PART}"
           rf"|(?:{_DIGITS}|{_WORD})(?:[\s-]+and[\s-]+(?:{_FRACTION}|[{GLYPHS}]|{_PART}))?|\ban?\b|\banother\b)")
_START = r"(?<![\w/:.⁄∕])(?<!\d,)"
_RANGE = (rf"{_START}(?P<low>{_NUMBER})(?:\s*(?P<join>[{DASHES}]|\bto\b|\bor\b|\band\b)\s*(?P<high>{_NUMBER}))?")


def before(text, start):
    """What stands right before a place. A step can be long, so only the nearest words are read."""
    return text[max(0, start - 60):start]


def number(text):
    """The value of a written number, or None where it can be read two ways, as in "11⁄2"."""
    text = text.casefold()
    for glyph in GLYPHS:
        text = text.replace(glyph, " " + unicodedata.normalize("NFKC", glyph) + " ")
    # A dotted "İ" and a dotless "ı" both match "i".
    text = text.replace("\u0307", "").replace("ı", "i")
    total = Fraction()
    for part in re.split(r"\band\b", text):
        value, share = None, False
        for word in re.findall(r"\d+[/⁄∕]\d+|\d[\d,]*(?:\.\d+)?|\.\d+|[a-z]+", part):
            if "/" in word or "⁄" in word or "∕" in word:
                top, bottom = map(int, re.split(r"[/⁄∕]", word))
                if not 0 < top < bottom:
                    return None
                value, share = (value or 0) + Fraction(top, bottom), True
            elif word.removesuffix("s") in PARTS:
                value, share = (value or 1) * PARTS[word.removesuffix("s")], True
            elif word in ("a", "an", "another"):
                value = value if share else Fraction(1)
            elif word != "of":
                value = (value or 0) + Fraction(ONES.get(word) or TENS.get(word) or word.replace(",", ""))
        if value is None:
            return None
        total += value
    return total or None


SECONDS = {"s": 1, "m": 60, "h": 3600}
_TIME_UNIT = r"(?P<unit>seconds?|secs?|minutes?|mins?|hours?|hrs?|h)(?!\w)"
TIME = re.compile(
    rf"{_RANGE}(?P<gap>\s*[{DASHES}]?\s*)(?:(?:more|additional|extra|further|full|whole|good|solid)\s+)?{_TIME_UNIT}"
    r"(?:[\s-]+and[\s-]+(?P<tail>(?:an?|one)[\s-]+(?:half|quarter))\b(?!\s+(?:an?|of|the|\w+s?\s+of)\b))?", re.I)
_LIST = "|".join((*ONES, *TENS, "half", "couple", "few"))
_ANY_NUMBER = rf"(?:[\d{GLYPHS}]|\.\d|(?:{_LIST})\b)"
# The front of a number that goes on, whatever joins the two: "1 & 1/2", "15- to 20", "2 / 3", "one and a".
_GOES_BEFORE = re.compile(
    rf"(?:[\d{GLYPHS}]|\b(?:{_LIST}|hundred|thousand|dozen))\s*(?:[^\w\s.,:;!?()°º\"'”’]\s*)*"
    r"(?:(?:and|to|or|by|plus|thru|through|till?|until|x|times|n)\s*)?(?:(?:about|around)\s+)?$", re.I)
# What may not come right before a time: the rest of a number, a limit, or a repeat.
_TIME_BEFORE = re.compile(
    r"(?:\bof\s+(?=$)|\bplus\s+|\+\s*|\b(?:every|each|per|up to|under|within|below|at most|than|maximum|max|minus|less|last|final|by|once|twice|times|between)"
    r"(?:\s+(?:other|the|of|about|around))*\s*|\b(?:the\s+)?(?:last|final)\s+|\bdays?\s+(?:and\s+)?|[~x×]\s*[\d.]*x\s*)$", re.I)
_LISTED_BEFORE = re.compile(rf"[\d{GLYPHS}],\s*$")
_JOINED_AFTER = re.compile(
    rf"\s*(?:,\s*|\((?=\s*or\b))?(?:[{DASHES}+x×*]|\b(?:to|or|and|by|plus)\b)?\s*(?:(?:about|around|even|maybe|another|an\s+extra)\s+)?{_ANY_NUMBER}", re.I)
_TEMPERATURE_AFTER = re.compile(r"\s*(?:,\s*)?(?:to|at|and)?\s*\d+\s*(?:°|º|degrees?\b|[FC]\b)", re.I)
# What follows must not turn the wait into a rate, a limit or a moment.
_TIME_AFTER = re.compile(
    r"\s*(?:,\s*|\()?(?:/|(?:(?:for\s+)?(?:per|each|every)|an?)\s+(?!(?:side|batch|layer|piece|time)\b)\w|"
    r"(?:for\s+(?:an?|1|one)\s+\d|to\s+(?:the|a)\s+(?:pound|lb|kilo|kg))|"
    r"(?:or\s+(?:less|fewer|under|sooner)|less|fewer|short|shy|under|max\w*|tops|at\s+(?:the\s+)?most|"
    r"prior|ahead|earlier|early|beforehand|in\s+advance|ago|old|from|left|remain\w*|to\s+(?:go|spare)|apart|"
    r"steaks?|oats?|oatmeal|rice|noodles?|intervals?|increments?)\b)", re.I)
_BEFORE_MOMENT = re.compile(r"\s*(?:,\s*)?before\b", re.I)
_WAITS = (r"(?:for|rest(?:ing)?|stand(?:ing)?|sit(?:ting)?|cool(?:ing)?|chill(?:ing)?|cook(?:ing)?|simmer(?:ing)?|"
          r"bake|roast|boil|steep|soak|marinate|refrigerate|freeze|rise|proof|wait|steam|fry|saute|sauté|grill)")
_WAITED = re.compile(rf"\b{_WAITS}\s+(?:(?:it|them)\s+)?(?:(?:for|about|around|approximately|roughly|at least|an?)\s+)*$", re.I)
# "a 10-minute rest" is a wait and "2 minute steaks" are not.
_WAIT_NAME = re.compile(
    r"\s*(?:$|[^\w\s]|(?:rest|simmer|boil|soak|bake|cook|chill|stand|rise|proof|marinade|steep|wait|timer|roast|"
    r"cool|nap|sear|steam|blanch|knead|infusion|burst|cooling|resting|cooking|baking|simmering|mark)s?\b)", re.I)


class Time(NamedTuple):
    start: int
    end: int
    low: Fraction
    high: Fraction


class _Piece(NamedTuple):
    start: int
    end: int
    low: Fraction | None
    high: Fraction | None
    unit: str


def _bounds(match):
    """The two ends of a written range, or two equal ends. None where they cannot be told."""
    low = number(match["low"])
    high = number(match["high"]) if match["high"] else low
    if low is None or high is None or (match["high"] and low >= high):
        return None
    return low, high


def _time_piece(text, match):
    unit = match["unit"][0].casefold()
    piece = _Piece(match.start(), match.end(), None, None, unit)
    bounds = _bounds(match)
    # "Transfer to a second bowl" is no time.
    ordinal = unit == "s" and match["low"].casefold() in ("a", "an", "another")
    # "20/25 minutes" and "3/4 minutes" are ranges, and "3/4 hour" is a part of one.
    slash = (re.fullmatch(_FRACTION, match["low"]) and not match["high"] and not match["tail"]
             and match["unit"].casefold() not in ("second", "minute", "hour"))
    if not bounds or ordinal or slash or ((match["join"] or "").casefold() == "and" and not re.search(r"\bbetween\s+$", before(text, match.start()), re.I)):
        return piece
    low, high = bounds
    if match["tail"]:
        if match["high"]:
            return piece
        low = high = low + (number(match["tail"]) or 0)
    single = not match["unit"].casefold().endswith("s") and match["unit"][-1].casefold() not in "hn" and high != 1
    single = single or (match["unit"].casefold() in ("min", "hr") and bool(match["gap"].strip()))
    if (single or match["gap"].strip()) and high >= 1 and not _WAIT_NAME.match(text, match.end()):
        return piece
    return piece._replace(low=low * SECONDS[unit], high=high * SECONDS[unit])


def _after(text, end):
    """Where a time's own words end, with the period of "min." when the sentence goes on."""
    short = re.search(r"(?:hr|min|sec)s?$|\d\s*h$", text[max(0, end - 6):end], re.I)
    return end + 1 if short and re.match(r"\.\s*[^A-Z\s]", text[end:end + 9]) else end


def _compound(text, first, second):
    """"1 hour 10 minutes" as one time. False when the two are apart, None when nobody can tell."""
    gap = text[_after(text, first.end):second.start].casefold()
    if not re.fullmatch(r"\s*(?:,\s*)?(?:and\s+)?", gap):
        return False
    if SECONDS[second.unit] >= SECONDS[first.unit]:
        return None if not gap.strip() else False
    if "," in gap or first.low is None or second.high is None or first.low != first.high or second.high >= SECONDS[first.unit]:
        return None
    return _Piece(first.start, second.end, first.low + second.low, first.low + second.high, second.unit)


def _ranged(text, first, second):
    """"45 seconds to 1 minute" as one time. False when the two are apart, None when nobody can tell."""
    if not re.fullmatch(rf"\s*(?:[{DASHES}]|to|or)\s*(?:about\s+)?", text[_after(text, first.end):second.start], re.I):
        return False
    if first.low is None or second.low is None or first.low != first.high or first.low >= second.high:
        return None
    return _Piece(first.start, second.end, first.low, second.high, second.unit)


def _whole(text, piece):
    """Whether nothing beside a time says that it is a part, a limit or a rate."""
    near = before(text, piece.start)
    if _GOES_BEFORE.search(near) or re.search(rf"{_TIME_UNIT}\.?\s*,?\s*or\s+(?:for\s+)?$", near, re.I):
        return False
    if _TIME_BEFORE.search(near) and not (piece.low != piece.high and re.search(r"\bbetween\s+$", near, re.I)):
        return False
    if _LISTED_BEFORE.search(near) and re.search(r"\bor\b", text[piece.start:piece.end], re.I):
        return False
    end = _after(text, piece.end)
    if _JOINED_AFTER.match(text, end) and not _TEMPERATURE_AFTER.match(text, end):
        return False
    if _BEFORE_MOMENT.match(text, end) and not _WAITED.search(near):
        return False
    return not _TIME_AFTER.match(text, end)


def _pieces(text):
    """Everything that looks like a time, whether or not it can be read."""
    found = [_time_piece(text, match) for match in TIME.finditer(text)]
    for join in (_compound, _ranged):
        joined = []
        for piece in found:
            both = join(text, joined[-1], piece) if joined else False
            if both is None:
                both = _Piece(joined[-1].start, piece.end, None, None, piece.unit)
            joined[-1:] = [both] if both else [*joined[-1:], piece]
        found = joined
    return found


def timed(text):
    """Where the text writes a time, also one that `times` leaves out."""
    return [(piece.start, piece.end) for piece in _pieces(text)]


def times(text):
    """Each time in the text that says how long to wait, in seconds."""
    return [Time(piece.start, piece.end, piece.low, piece.high) for piece in _pieces(text)
            if piece.low is not None and piece.high is not None and 1 <= piece.low and piece.high <= MOST_SECONDS
            and piece.low.denominator == piece.high.denominator == 1 and _whole(text, piece)]


# Units the parser reads, then measures that nobody can convert, as in "a splash of milk".
_MEASURES = {**{word: unit for word, unit in UNITS.items() if unit != "unit"},
             "fl oz": "fl oz", "fl. oz": "fl oz", "fluid ounce": "fluid ounce", "fluid ounces": "fluid ounces"}
_COUNTED = {word: unit for unit, plural in COUNTED.items() for word in (unit, plural)}
# A step takes one of these as an amount only beside a line that has it, as in "Add 4 drops vanilla extract".
OF_ITS_LINE = {word: unit for unit, plural in LINE_COUNTED.items() for word in (unit, plural) if word in INFORMAL}
_UNIT = "|".join(re.escape(word) for word in sorted({*_MEASURES, *_COUNTED, *INFORMAL}, key=len, reverse=True))
_SIZE = r"\d+(?:\.\d+)?[\s-]*(?:oz|ounces?|g|grams?|kg|ml|lbs?|pounds?|cups?|quarts?|inch(?:es)?|cm)\b\.?"
_AMOUNT = re.compile(
    rf"{_RANGE}(?:(?:(?P<size>\s*\(\s*(?:about\s+)?{_SIZE}[^()]{{0,20}}\)\s*|\s+{_SIZE}\s+)|(?P<gap>\s*[{DASHES}]?\s*)"
    rf"(?P<heap>(?:heaping|heaped|level|scant|rounded|generous|big|small|medium|large|good|full|whole)\s+)?)(?P<unit>{_UNIT})(?![{DASHES}\w]))?", re.I)
_PAN = re.compile(
    r"\s*(?:[\w-]+\s+){0,2}?(?:dish|pan|saucepan|pot|stockpot|bowl|skillet|casserole|oven|mou?ld|jug|pitcher|container|baker|cooker|"
    r"ramekin|measure|measuring|processor|capacity|jar|tin|cocotte|loaf|tart|springform|bundt)s?\b", re.I)
_PIECES_BEFORE = re.compile(r"\b(?:into|in|among|between|makes?|serves?|yields?|step|steps|no\.|number|mark)\s+(?:(?:about|the|another)\s+)*$", re.I)
_NEIGHBOURS = re.compile(rf"\s*(?:,|\(|/|&|\+|x|×|[{DASHES}]|\b(?:and|plus|minus|less|or|to)\b)*\s*\(?\s*(?:(?:about|another|an? extra)\s+)?", re.I)
_GOES_ON = re.compile(rf"\s*(?:[{DASHES}x×/]|to\b|or\b)\s*[\d{GLYPHS}]", re.I)


class Written(NamedTuple):
    """A number of something. `amounts` holds (low, high, unit, word) for each term, or nothing when it is not certain."""
    start: int
    end: int
    amounts: tuple
    counted: bool  # A bare number, which is an amount only beside the name of a food.
    article: bool  # "a" or "an"


def _written(match):
    word = match["unit"]
    bounds = _bounds(match) if (match["join"] or "").casefold() != "and" else None
    article = match["low"].casefold() in ("a", "an", "another") and not match["high"]
    start, end = match.span()
    if not word:
        return Written(start, end, ((*bounds, None, None),) if bounds else (), True, article)
    folded = " ".join(word.casefold().split())
    unit = _MEASURES.get(folded) or _COUNTED.get(folded) or OF_ITS_LINE.get(folded)
    # "1-1/2 cups" is mostly 1½, and sometimes 1 to 1½.
    # "2/3 tbsp" may be 2 to 3.
    span = re.fullmatch(r"(\d+)[/⁄∕](\d+)", match["low"])
    either = span and 1 < int(span[1]) == int(span[2]) - 1 and (unit == "tbsp" or folded in _COUNTED)
    unsure = not unit or either or match["size"] or match["heap"] or re.match(rf"\d+\s*[{DASHES}]", match["low"])
    return Written(start, end, ((*bounds, unit, word),) if bounds and not unsure else (), False, article)


def written(text):
    """Every amount in the text, in order. Sizes, pans, pieces and times are left out."""
    waits = {place for start, end in timed(text) for place in range(start, end)}
    found = []
    for match in _AMOUNT.finditer(text):
        if match.start() in waits or match.end() - 1 in waits:
            continue
        near = before(text, match.start())
        if match["unit"]:
            word = match["unit"].casefold()
            article = match["low"].casefold() in ("a", "an", "another")
            if ((match["gap"] or "").strip() or _PAN.match(text, match.end())
                    or (article and len(word) < 3 and word not in ("lb", "oz", "kg"))
                    or (word in _COUNTED or word in ("slice", "slices", "block", "blocks", "box", "boxes", "can", "cans"))
                    and _PIECES_BEFORE.search(near)):
                continue
        elif (_PIECES_BEFORE.search(near) and not re.search(r"\bin\s+$", near, re.I)) or (match["low"].casefold() == "another"):
            continue
        amount = _written(match)
        # "Three-fifths of a cup" is not one cup.
        if _GOES_BEFORE.search(near) or (amount.article and re.search(r"\bof\s+$", near, re.I)) or _GOES_ON.match(text, match.end()):
            amount = amount._replace(amounts=())
        found.append(amount)
    return _merged(text, found)


def _merged(text, found):
    """"1 cup plus 2 tbsp" as one sum. Any other amounts side by side are uncertain, as in "60 g (2 oz)"."""
    runs = []
    for amount in found:
        last = runs[-1][-1] if runs else None
        if last and not last.counted and not amount.counted and _NEIGHBOURS.fullmatch(text, last.end, amount.start):
            runs[-1].append(amount)
        else:
            runs.append([amount])
    result = []
    for run in runs:
        if (len(run) == 2 and re.fullmatch(r"\s+plus\s+", text[run[0].end:run[1].start], re.I)
                and all(len(amount.amounts) == 1 for amount in run)):
            result.append(run[0]._replace(end=run[1].end, amounts=run[0].amounts + run[1].amounts))
        else:
            result += run if len(run) == 1 else [amount._replace(amounts=()) for amount in run]
    return result
