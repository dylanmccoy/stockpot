"""Which ingredient amounts a pinned source states.

An ingredient used more than once needs evidence for every typed share: words in the pinned
source that give that amount of that ingredient, in a unit that converts exactly to the total's.
The reviewer may mark a passage the automatic reading misses; the passage still has to say it.
The automatic reading refuses an amount when anything in its sentence or step could change it.
A marked passage is judged only beside its amount: the reviewer answers for the rest.
Anything neither can read stays unsupported.

Conversion reviews call only `unsupported_shares`, `stated_numbers` and `has_number`.
"""
from collections import Counter
from fractions import Fraction
import re

from platform_app.ingredient_parser import UNITS, interpret, unreadable
from platform_app.measurements import unit_info

# `[unreadable]` is part of the wording, not a reference. A line that holds it states no amount.
MARKER = re.compile(r"\s*\[(?!unreadable\])([A-Za-z0-9_-]{1,12})\]", re.I)
VULGAR = {"¼": "1/4", "½": "1/2", "¾": "3/4", "⅓": "1/3", "⅔": "2/3",
          "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8"}
NUMBER = re.compile(r"(?<![\d./])(?:(\d+)\s*(?=[¼½¾⅓⅔⅛⅜⅝⅞])|(\d+)\s+(?=\d+/\d+))?"
                    r"(\d+/[1-9]\d*|\d+(?:\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])(\s*(?:hours?|hrs?|h)\b)?")
UNIT_WORDS = "|".join(sorted((word for word in UNITS if UNITS[word] != "unit"), key=len, reverse=True))
COUNTS = ("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve")
# Amounts and times written out, rewritten as digits before they are read. Order matters.
SPELLED = [(r"\bhalf(?: an)?[ -]hour\b", "30 minutes"), (r"\bquarter of an hour\b", "15 minutes"),
           (r"\ban hour and a half\b", "90 minutes"), (r"\ban hour\b", "1 hour"),
           (r"\bthree[ -]quarters\b", "3/4"), (r"\btwo[ -]thirds\b", "2/3"),
           (r"\b(?:a|one)[ -]quarter\b|\bquarter of\b", "1/4"), (r"\b(?:a|one)[ -]third\b|\bthird of\b", "1/3"),
           *((rf"\b{word}\b", str(value)) for value, word in enumerate(COUNTS, 1)),
           (r"\b(\d+) and a half\b", r"\1.5"), (r"\b(?:(?:a|1)[ -])?half\b", "1/2"),
           # "a tablespoon" is one; "half a cup" and "a third of a cup" are not.
           (rf"(?<!of )(?<![\d/] )\b(?:a|an) (?=(?:{UNIT_WORDS})\b)", "1 ")]
# Larger number words are read only inside a passage the reviewer marked, and by `has_number`.
TEENS = ("thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen")
TENS = ("twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")

AMOUNT = r"(?<![\w./-])(?P<amount>(?:\d+\s+)?\d+/[1-9]\d*|\d+(?:\.\d+)?|(?:\d+\s*)?[¼½¾⅓⅔⅛⅜⅝⅞])"
UNIT = rf"(?:(?P<unit>{UNIT_WORDS})\b\.?)?"
HANDLING = "remaining|reserved|melted|softened|cold|chilled"
FILLERS = rf"(?:(?:of|the|your|large|medium|small|{HANDLING})\s+)*"
DESCRIBED = (rf"(?:(?:of|the|your|this|large|medium|small|good|soft|warm|hot|fresh|unsalted|salted|"
             rf"chopped|sliced|grated|finely|extra|diced|cubed|firm|(?:(?:firmly|lightly)\s+)?packed|room[- ]temperature|{HANDLING})\s+)*")
# "60 g (2 oz) butter": the same amount again in another unit.
SECOND_MEASURE = (rf"(?:\(\s*(?:about\s+)?(?:\d+\s+)?[\d./¼½¾⅓⅔⅛⅜⅝⅞]+\s*(?:{UNIT_WORDS})\b\.?\s*\)\s*)?")
# A food name ends its phrase: "butter cookies" is not butter.
END = (r"(?=\s*$|\s*[^\w\s]|\s+(?:and|or|plus|then|in|into|to|with|for|over|on|onto|at|from|until|under|"
       r"before|after|as|so|while|through|by|the|a|an|is|are|aside|together|gently|slowly|gradually|evenly|"
       r"briefly|lightly|completely|each|along|of|off|up|down|out|back|goes|go|gets|will|should|must|can|"
       r"first|now|later|next|only|too|also|per|if|when|once|without|around|between|inside|all)\b)")
# What may not surround an amount: the rest of a range, a hedge, a multiplier, a per-each
# count, or a number word left over from a compound this module did not read.
UNIT_TEXT = rf"(?:(?:{UNIT_WORDS})\b\.?\s*)?"
JOINER = r"(?:to|or|-|–|—|x|×)"
BEFORE = re.compile(
    rf"(?:\d\s*{UNIT_TEXT}{JOINER}|\d[\s-]*(?:and)?|\bbetween\s+[\d./]+\s*{UNIT_TEXT}and|"
    rf"\b(?:{'|'.join(TEENS + TENS)}|hundred|thousand|million|dozen|score)\b[\s-]*(?:and)?|"
    r"\b(?:up to|at least|at most|about|around|roughly|approximately|nearly|than|between)|~)\s*$", re.I)
AFTER_AMOUNT = re.compile(rf"\s*{UNIT_TEXT}{JOINER}\s*(?:(?:about|around)\s+)?\d", re.I)
AFTER_NAME = re.compile(rf"\s*(?:(?:per|each|every|apiece|(?:(?:to|for)\s+)?an?|or so|or more|or less)\b|{JOINER}\s*\d)", re.I)
# Hedges, multipliers and alternatives can sit anywhere in a sentence, so all of it is read.
SENTENCE_END = re.compile(r"[.!?](?=\s+[A-Z(\"']|\s*$)|[;\n]")
NUM = r"(?:\d[\d./]*|[¼½¾⅓⅔⅛⅜⅝⅞])"
# Times, temperatures and sizes. These numbers are never amounts of food.
MEASURES = re.compile(
    rf"(?:(?:about|around|roughly|another|a further)\s+)?(?<![\w./]){NUM}(?:\s*(?:-|–|to)\s*{NUM})?[\s-]*"
    r"(?:°\s*[CF]\b|degrees(?:\s*[CF]\b)?|(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|cm|mm|inch(?:es)?)\b)", re.I)
# Another amount in the same list: "25 g sugar and", "the flour (100 g)".
ITEM = (rf"(?:{NUM}\s*(?:{UNIT_WORDS})\b\.?\s+(?:[a-z]+\s+){{0,2}}?[a-z]+|"
        rf"(?:the\s+)?(?:[a-z]+\s+){{0,2}}?[a-z]+\s*\(\s*{NUM}\s*(?:{UNIT_WORDS})\b\.?\s*\))")
JOIN = r"(?:,\s*(?:(?:and|then)\s+)?|\s+(?:and|then|into|with)\s+)"
LISTED_BEFORE = re.compile(rf"(?<!\bfor )(?<!\bper )(?<![\w./]){ITEM}(?:{JOIN})", re.I)
LISTED_AFTER = re.compile(rf"{JOIN}{ITEM}(?=\s*(?:$|[).,;!?]|and\b))", re.I)
# What may open a sentence before the amount: a place or a moment, one verb, an article. "For the
# sauce," names a part of this recipe. "For a crisp crust," and "For a bigger cake," set a condition.
BOUND = (r"(?:over|under|above|below|than|within|beyond|past|exceed\w*|maximum|minimum|up|about|around|"
         r"nearly|almost|roughly|approx\w*)")
OPENING = re.compile(
    r"\W*(?:(?:in|on|for (?:the|your|this)|for(?=\s*,)|meanwhile)\b[^,;:\d]*,\s*)?(?:(?:then|and|now|next|first|finally)\s+)*"
    r"(?:(?:(?:pour|spoon|drizzle|sprinkle|brush|scatter|grate|ladle)\s+(?:over|on)|"
    rf"(?!{BOUND}\b)[a-z]+(?:\s+(?:in|out|on|together|through|with))?)\s+)?"
    r"(?:(?:the|another|a further)\s+)?", re.I)
# What a cook fills, one or several.
# "The remaining 1" is a tin or an egg. "The remaining 1/2 cup" and "another 1 cup" are amounts.
FILLED = (r"(?:tin|pan|tray|dish|mould|mold|cake|loaf|layer|bowl|ramekin|pot|sheet|case|jar|glass|one|"
          rf"1(?![\d./]*\d|\s*(?:{UNIT_WORDS})\b))")
SEVERAL = r"(?:tins|pans|trays|dishes|moulds|molds|cakes|loaves|layers|bowls|ramekins|pots|sheets|cases|jars|glasses|ones)"
ORDINAL = r"(?:others?|next|last|final|remaining|second|third|fourth|fifth|sixth|2nd|3rd|[4-9]th)"
DENY = re.compile(
    r"\b(?:each|every|larger|bigger|smaller|per|apiece|a time|both|twice|thrice|times|doubl\w*|tripl\w*|lots?|batch(?:es)?|"
    r"additions?|portions?|halv\w*|divid\w*|split\w*|repeat\w*|again|more|less|fewer|about|around|"
    r"roughly|approx\w*|nearly|almost|maybe|perhaps|or|even|up to|at (?:least|most)|give or take|"
    r"generous\w*|scant\w*|heap\w*|odd|some|little|bit|optional\w*|taste|needed|required|necessary|desired|"
    r"extra|plus|minus|intervals?|if|"
    # "60 g butter in the tins": some for each of them.
    rf"(?:in|into|on|onto|over|among|between)\s+(?:all\s+)?(?:of\s+)?(?:the\s+|your\s+)?(?:\w+\s+)?{SEVERAL})\b|[~±]|"
    r"(?:\d\s*|-)ish\b",
    re.I)
# Said anywhere in the step, these repeat what an earlier sentence did.
REPEATED = re.compile(
    r"\b(?:each|every|per|apiece|a time|twice|thrice|times|repeat\w*|again|batch(?:es)?|intervals?|"
    r"do the same|(?:the )?same (?:for|with|to|in|on|into)|do (?:this|that|it) (?:again|too|for|with|to|in|on)|"
    r"from time to time|now and then|as you go|likewise|similarly|ditto)\b", re.I)
# These two read the whole step, where most amounts and places are other work: "reduce to 1 cup", "line a second tin".
# So they refuse only wording that itself says more of the same. The rest is E03A1-G6 in the register.
# "Then the second tin.": a place with nothing said about it.
AGAIN = re.compile(
    rf"\b(?:then|now|and|also)\s+(?:in\s+|into\s+)?(?:(?:the|a|your)\s+(?:rest of (?:the|your)\s+{SEVERAL}|"
    rf"{ORDINAL}\s+(?:{FILLED}|{SEVERAL})|(?<!side, then the )(?<!side then the )(?<!side and then the )(?:other|second))|"
    rf"(?:another|1 more)\s+{FILLED}|{FILLED}\s+[2-9])\s*(?:$|[.,;!?])", re.I)
# "The remaining 60 g", "another 20 g at the end", "20 g of it": an amount with no food after it.
UNNAMED = re.compile(
    rf"(?:\b(?:remaining|last|final|another|further|extra)\s+{NUM}\s*(?:{UNIT_WORDS})\b"
    r"(?:\s*$|\.(?=\s*$|\s+(?-i:[A-Z]))|\s*[,;:!?]|"
    r"\s+(?:and|or|then|in|into|to|with|for|over|on|onto|at|from|until|before|after|as|once|when|off|now|later|just|\w+ly)\b)|"
    rf"\b(?:remaining|last|final)\s+{NUM}\s*(?:$|[.,;:!?](?!\d))|{NUM}\s*(?:{UNIT_WORDS})\b\s+of\s+(?:it|them)\b)", re.I)
# In the amount's own sentence any such amount counts: "and 20 g to finish".
UNNAMED_BESIDE = re.compile(
    rf"{NUM}\s*(?:{UNIT_WORDS})\b\s+(?:to|for|before|after|at|on|in|when|once|just|over|off|later|extra|more)\b", re.I)

# "Melt 60 g butter in a pan with some salt over low heat.": the only words after an amount in which "some" leaves it
# alone. It has to stand before the whole name of another line, and nothing else may follow the amount.
IN_ONE = r"\s+in\s+(?:a|the|your)\s+(?:(?:large|medium|small|heavy|wide|non-?stick)\s+)?(?:pan|pot|saucepan|frying pan|skillet|bowl)"
ON_HEAT = r"\s+(?:over|on)\s+(?:a\s+)?(?:low|medium|high|gentle)\s+heat"


def _some_of_another(suffix, names, own):
    """Whether these words only add some of another line's food, which shares no word with this one."""
    def words(food):
        return {word.removesuffix("s") for word in re.findall(r"\w+", food.casefold())}
    taken = set().union(*map(words, own))
    others = "|".join(re.escape(food) for food in sorted(names, key=len, reverse=True) if words(food) and not words(food) & taken)
    return bool(others) and re.fullmatch(
        rf"(?:{IN_ONE})?\s+(?:with|and)\s+some\s+(?:{others})(?:{IN_ONE}|{ON_HEAT})?\s*", suffix, re.I) is not None


def _whole_sentence(text, start, phrase_start, end, others=(), own=()):
    """Whether nothing else in the sentence changes the amount in text[phrase_start:end].

    `own` are the names of the food it is an amount of, and `others` those of the other lines.
    """
    stops = [match.end() for match in SENTENCE_END.finditer(text) if match.end() <= phrase_start]
    stop = SENTENCE_END.search(text, start)
    prefix = MEASURES.sub(" ", text[stops[-1] if stops else 0:phrase_start])
    suffix = text[end:max(end, stop.start() if stop else len(text))]
    suffix = "" if _some_of_another(suffix, others, own) else MEASURES.sub(" ", suffix)
    if DENY.search(prefix + " " + suffix) or REPEATED.search(text) or AGAIN.search(text) or UNNAMED.search(text) or UNNAMED_BESIDE.search(suffix):
        return False
    prefix, suffix = LISTED_BEFORE.sub("", prefix), LISTED_AFTER.sub("", suffix)
    return bool(OPENING.fullmatch(prefix)) and not re.search(NUM, prefix + " " + suffix)


def _exact(text, match, unit_end, others, own):
    """Whether the amount in this phrase is one plain number, taken once."""
    start = match.start("amount")
    return (not (BEFORE.search(text[:start]) or AFTER_AMOUNT.match(text, unit_end)
                 or AFTER_NAME.match(text, match.end()))
            and _whole_sentence(text, start, match.start(), match.end(), others, own)
            and _plain_beside(text, match, unit_end))


# Beside a marked amount: a hedge, an alternative or a part. The nearest words decide; the
# reviewer who marked the passage answers for the rest of the sentence and step.
_NOT_SHAPES = ("pour", "spoon", "drizzle", "sprinkle", "brush", "scatter", "grate", "ladle")
HEDGED_BEFORE = re.compile(
    r"(?:\b(?:under|above|below|beyond|almost|maybe|perhaps|some|any|all|part|most|much|than|to|about|around|near|"
    r"close|past|only|just|say|not|no|nor|but|or|rather|quite|healthy|full|level|(?:maximum|minimum|max|min)\.?(?:\s+of)?|exceeding|"
    r"scant|generous\w*|good|heap\w*|rounded|bare|barely|as much as|as little as|\w+ly)|\bapprox\.?|\b(?:a|an)\s+[a-z]+|"
    + "".join(rf"(?<!\b{verb} )" for verb in _NOT_SHAPES)
    + r"\bover|\b(?:(?:some|little|bit|part|most|rest|remainder)\s+of|\d+/\d+(?:\s+of)?)"
    r"(?:\s+(?:the|your|this|that))?|\bof\s+(?:the|your|this|that))\s*$", re.I)
HEDGE = re.compile(
    r"\b(?:or|nor|but|maybe|perhaps|possibly|probably|ideally|preferably|optional\w*|more|less|fewer|most|least|"
    r"max\w*|min\w*|tops|approx\w*|roughly|about|around|nearly|almost|odd|ish|up to|if|unless|say|rather|instead|"
    r"otherwise|alternatively|either|except\w*|excluding|minus|reserv\w*|sav\w*|keep\w* back|hold\w* back|not|push|"
    r"quite|upwards?|though|although|however|depend\w*|whichever|whatever|ideal\w*|prefer\w*|scant|generous\w*|"
    r"heap\w*|at (?:a|1) (?:pinch|stretch|squeeze)|bar\s+(?:a|an|the)|(?:touch|tad|smidge|little|bit)\s+(?:over|under|more|less)|"
    r"adjust\w*|(?:set\w*|leav\w*|hold\w*|keep\w*)\s+aside\s+(?:a|an|some|\d)|"
    r"(?:set\w*|leav\w*|hold\w*|keep\w*)\s+(?:a|an|some|\d+)\s+(?:\w+\s+){0,2}(?:aside|back|behind))\b|[~±]", re.I)
# A clause that ends on "under", "over", "shy of": "a fraction under". "over low heat" does not end there.
ENDS_SHORT_OR_OVER = re.compile(
    r"\b(?:(?:a\s+\w+|well|just|slightly|\d+\s+\w+)\s+(?:under|over)|(?:shy|short)(?:\s+of\b.*)?)\s*$", re.I)
# More of the same food, in the nearest clauses: "and another 20 g", "and 20 g extra".
MORE_OF_IT = re.compile(
    rf"\b(?:another|further|additional|plus)\s+(?:a\s+)?(?:about\s+)?{NUM}|"
    rf"{NUM}\s*(?:{UNIT_WORDS})?\b\.?\s*(?:extra|more|additional|further|besides|too|again|later|once|now)\b", re.I)
CLAUSE = re.compile(r"[,;()/—–:]|\s-\s")
STARTS_WITH_NUMBER = re.compile(rf"\s*{NUM}")
# Right after the amount only: "60 g butter, to taste". Later, "season to taste" is about something else.
LEAVES_IT_OPEN = re.compile(
    r"\s*[,(]?\s*(?:to|as|according to)\s+(?:(?:your|you|per|much as)\s+)*"
    r"(?:taste|liking|like|wish\w*|needed?|required?|necessary|desired|preference)\b", re.I)
ONE_AT_A_TIME = re.compile(r"\s*1 at a time\s*", re.I)
SECOND_MEASURE_AFTER = re.compile(rf"\s*\(\s*(?:about\s+)?{NUM}\s*(?:{UNIT_WORDS})\b\.?\s*\)", re.I)


def _plain_beside(text, match, unit_end, others=()):
    """Whether a marked amount is one plain number, whatever the rest of its sentence says.

    `others` are the foods of the other lines.
    """
    start = match.start("amount")
    stop = SENTENCE_END.search(text, match.end())
    tail = text[match.end():stop.start() if stop else len(text)]
    tail = MEASURES.sub(" ", SECOND_MEASURE_AFTER.sub(" ", tail, count=1))
    clauses = [clause for clause in CLAUSE.split(tail) if clause.strip()]
    other = "|".join(_name(food).replace("?P<name>", "?:") for food in others) or r"(?!)"
    # "60 g butter, then the eggs, 1 at a time": the eggs go in one by one.
    if len(clauses) > 1 and ONE_AT_A_TIME.fullmatch(clauses[1]) and re.fullmatch(rf"\s*(?:and\s+)?then\s+(?:the\s+)?(?:{other})\s*", clauses[0], re.I):
        del clauses[1]
    nearest = clauses[:2]
    # A range or an alternative right after the name: "60 g butter to 80 g", "or up to 80 g".
    ranged = rf"\s*[,;(/]?\s*{JOINER}\s*(?:(?:up to|even|maybe|perhaps|about|around|roughly|approximately)\s+)?{NUM}"
    return not (BEFORE.search(text[:start]) or HEDGED_BEFORE.search(text[:start])
                or AFTER_AMOUNT.match(text, unit_end) or re.compile(ranged, re.I).match(text, match.end())
                or LEAVES_IT_OPEN.match(tail)
                or MORE_OF_IT.search(" ".join(nearest))
                or any(HEDGE.search(clause) or STARTS_WITH_NUMBER.match(clause) or ENDS_SHORT_OR_OVER.search(clause)
                       for clause in nearest))


def _digits(text):
    for pattern, digits in SPELLED:
        text = re.sub(pattern, digits, text, flags=re.I)
    return text


def _all_digits(text):
    """As `_digits`, plus teens, tens and hundreds: "one hundred and twenty" is 120."""
    text = _digits(re.sub(r"\ba hundred\b", "1 hundred", text, flags=re.I))
    for value, word in enumerate(TEENS, 13):
        text = re.sub(rf"\b{word}\b", str(value), text, flags=re.I)
    for value, word in enumerate(TENS, 2):
        text = re.sub(rf"\b{word}(?:[ -]([1-9])\b)?",
                      lambda match, value=value: str(value * 10 + int(match[1] or 0)), text, flags=re.I)
    return re.sub(r"\b(\d+) hundred(?:(?: and)? (\d{1,2})\b)?",
                  lambda match: str(int(match[1]) * 100 + int(match[2] or 0)), text, flags=re.I)


def _value(amount):
    return sum(Fraction(VULGAR.get(part, part))
               for part in re.findall(r"\d+/\d+|\d+(?:\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞]", amount))


def stated_numbers(text):
    """Every number written in source prose. Hours are also counted as minutes."""
    found = set()
    if unreadable(text or ""):
        return found
    for whole_vulgar, whole_slash, number, hours in NUMBER.findall(_digits(text or "")):
        amount = Fraction(VULGAR.get(number, number)) + int(whole_vulgar or whole_slash or 0)
        found.add(amount)
        if hours:
            found.add(amount * 60)
    return found


def has_number(text):
    """Whether the words hold any number, also a written one."""
    return bool(re.search(r"[\d¼½¾⅓⅔⅛⅜⅝⅞]", _all_digits(text)))


def _name(food):
    """A food name, its last word required and earlier ones optional."""
    *earlier, head = food.casefold().split()
    heads = "|".join(map(re.escape, {head, head.removesuffix("s"), head.removesuffix("es")}))
    before = f"(?:(?:{'|'.join(map(re.escape, earlier))})\\s+)*" if earlier else ""
    return rf"(?P<name>{before}(?:{heads})(?:es|s)?)(?![\w-])"


def _foods(lines):
    """The food names each ingredient line goes by, from its reading or the parser."""
    found = {}
    for identity, line in lines.items():
        reading = line.get("interpretation") or {}
        if reading.get("source_text") not in (None, line["text"]) or not reading.get("requirements"):
            reading = interpret(line["text"]).model_dump()
        found[identity] = frozenset(choice["food"].casefold() for requirement in reading["requirements"]
                                    for choice in requirement["choices"] if choice.get("food"))
    return found


def _read(text, foods):
    """Amounts the automatic reading can attribute: (amount text, unit word, ingredients claiming it).

    Each number goes to the ingredient whose name is written with it most fully. A number
    two lines claim equally goes to both, and so supports neither on its own.
    """
    spots = {}
    for identity, names in foods.items():
        others = {food for other, found in foods.items() if other != identity for food in found}
        for food in names:
            name = _name(food)
            for form in (rf"{AMOUNT}\s*(?:a\s+)?{UNIT}\s*{FILLERS}{name}{END}",
                         rf"\b(?:the|your|of)\s+(?:(?:{HANDLING})\s+)*{name}\s*\(\s*{AMOUNT}\s*{UNIT}\s*\)"):
                for match in re.finditer(form, text, re.I):
                    start = match.start("amount")
                    unit_end = match.end("unit") if match["unit"] else match.end("amount")
                    if not _exact(text, match, unit_end, others, names):
                        continue
                    score = (len(match["name"]), len(match["name"].split()) - len(food.split()))
                    best = spots.get(start)
                    if not best or score > best[0]:
                        spots[start] = (score, {identity}, match["amount"], match["unit"])
                    elif score == best[0]:
                        best[1].add(identity)
    return [(amount, unit, owners) for _, (_, owners, amount, unit) in sorted(spots.items())]


def _passage_shapes(food):
    """The only ways a marked passage can give this food's amount. Anything else is not read."""
    name = _name(food)
    amount = rf"{AMOUNT}\s*(?:a\s+)?{UNIT}"
    return (
        # "twenty grams of the good butter"
        rf"{amount}\s*{SECOND_MEASURE}{DESCRIBED}{name}{END}",
        # "butter: 20 g", "the butter (20 g)", "butter, 20 g now"
        rf"(?<![\w-]){name}\s*[,:(—–-]\s*{amount}(?=\s*(?:$|[).;,!?:]|(?:now|first|later|and|then|for)\b))",
        # "cut the butter and use 20 g of it"
        rf"(?<![\w-]){name}\s*(?:[,;]\s*)?(?:(?:and|then)\s+)*"
        rf"(?:(?:use|add|take|weigh|measure|reserve|melt|set aside)\s+)?{amount}\s+of\s+(?:it|them|this|that|these)\b",
    )


def _on_boundaries(line, start, end):
    """Whether a passage starts and ends between words and numbers, not inside one."""
    def inside(left, right):
        return (left.isalnum() and right.isalnum()) or (left.isdigit() and right in "./") or (
            left in "./" and right.isdigit())

    def grouped(before, after, digit_after):  # "1,060": a comma between two digits is part of the number
        return before.isdigit() and digit_after.isdigit() and after == ","
    return not ((start and inside(line[start - 1], line[start]))
                or (end < len(line) and inside(line[end - 1], line[end]))
                or (start >= 2 and grouped(line[start - 2], line[start - 1], line[start]))
                or (end + 1 < len(line) and grouped(line[end - 1], line[end], line[end + 1])))


def _marked(line, passage, identity, foods):
    """Amounts a reviewer-marked passage states for this ingredient: (amount text, unit word).

    The passage has to name the ingredient and no other, and give the amount in one of the
    shapes above. The words around the passage still count, so a passage cannot cut a range,
    a longer number or a longer food name short.
    """
    start = line.find(passage)
    if start < 0 or unreadable(line) or not _on_boundaries(line, start, start + len(passage)):
        return []
    before, inner, after = (_all_digits(MARKER.sub("", part)) for part in
                            (line[:start], passage, line[start + len(passage):]))
    text, first, last = before + inner + after, len(before), len(before) + len(inner)

    def named(pattern):
        return [match for match in re.finditer(pattern, text, re.I)
                if first <= match.start() and match.end() <= last]

    own = [match.span("name") for food in foods.get(identity, ())
           for match in named(rf"(?<![\w-]){_name(food)}{END}")]
    if not own:
        return []
    for other, names in foods.items():
        for food in names - foods[identity]:
            for match in named(rf"(?<![\w-]){_name(food)}"):
                begin, end = match.span("name")
                if not any(left <= begin and end <= right for left, right in own):
                    return []
    others = sorted({food for names in foods.values() for food in names if food.strip()} - foods[identity])
    found = {}
    for food in foods[identity]:
        for number, shape in enumerate(_passage_shapes(food)):
            for match in named(shape):
                if number and re.search(rf"{NUM}\s*(?:{UNIT_WORDS})?\b\.?\s*{SECOND_MEASURE}{DESCRIBED}$", text[:match.start()], re.I):
                    continue  # the name already has its amount: "60 g butter, 80 g now"
                unit_end = match.end("unit") if match["unit"] else match.end("amount")
                if _plain_beside(text, match, unit_end, others):
                    found[match.start("amount")] = (match["amount"], match["unit"])
    return list(found.values())


def _measure(amount, unit, total_unit, convention):
    """One written amount as ("amount", in the total's unit) or ("portion", of the whole)."""
    number = _value(amount)
    stated = UNITS.get((unit or "").casefold())
    total = UNITS.get((total_unit or "").casefold().rstrip("."), (total_unit or "").casefold())
    if stated:
        ours, theirs = unit_info(stated, convention), unit_info(total_unit, convention)
        if ours and theirs:
            return [("amount", number * ours[2] / theirs[2])] if ours[1] == theirs[1] else []
        return [("amount", number)] if stated == total else []
    measured = unit_info(total_unit, convention)
    portion = [("portion", number)] if number < 1 else []
    return portion if measured and measured[1] != "count" else portion + [("amount", number)]


def _share(item):
    """The typed part of an ingredient an input takes: whether it is a fraction, and how much."""
    amount = item.get("quantity") or item.get("fraction")
    if item.get("remainder") or amount is None:
        return None
    return bool(item.get("fraction")), Fraction(amount)


def unsupported_shares(source, graph, passages):
    """Typed shares the pinned source does not support, as (action id, input index, step number, amount).

    A share needs no evidence when it is an ingredient's one whole use, or the source's own
    saved graph already has it. One written amount supports one input.
    """
    convention = source.get("convention") or "us_customary"
    ingredients = {line["id"]: line for line in source.get("ingredients", [])}
    steps = {line["id"]: (number, line["text"]) for number, line in enumerate(source.get("steps", []), 1)}
    texts = {line["id"]: line["text"] for line in source.get("ingredients", []) + source.get("steps", [])}
    foods = _foods(ingredients)
    totals = {total["ingredient_id"]: (Fraction(total["quantity"]), total["unit"]) for total in graph["totals"]}
    uses = Counter(item["source_id"] for action in graph["actions"] for item in action["inputs"]
                   if item["source"] == "ingredient")
    saved = Counter((action["step_id"], item["source_id"], _share(item))
                    for action in (source.get("engineering") or {}).get("actions", [])
                    for item in action["inputs"])
    spent, found = set(), []
    for action in graph["actions"]:
        number, prose = steps.get(action["step_id"], (0, ""))
        for index, item in enumerate(action["inputs"]):
            share = _share(item)
            if item["source"] != "ingredient" or share is None:
                continue
            identity, (fraction, typed) = item["source_id"], share
            total, unit = totals.get(identity, (None, None))
            if uses[identity] == 1 and typed == (1 if fraction else total):
                continue
            if saved[(action["step_id"], identity, share)]:
                saved[(action["step_id"], identity, share)] -= 1
                continue
            wanted = [("portion", typed)] if fraction else [("amount", typed)]
            if total and not fraction:
                wanted.append(("portion", typed / total))  # "Half the butter" is 50 g of 100 g.
            offers = [(action["step_id"], kind, value)
                      for amount, word, owners in _read(_digits(MARKER.sub("", prose)), foods)
                      if owners == {identity} and not unreadable(prose) for kind, value in _measure(amount, word, unit, convention)]
            for passage in passages:
                line = passage["line_id"]
                # An ingredient line speaks only for itself, and its total is not a share of it.
                if passage["ingredient_id"] != identity or (line in ingredients and line != identity):
                    continue
                offers += [(line, kind, value)
                           for amount, word in _marked(texts.get(line, ""), passage["text"], identity, foods)
                           for kind, value in _measure(amount, word, unit, convention)
                           if not (line in ingredients and (kind, value) in (("amount", total), ("portion", 1)))]
            names = foods.get(identity)
            hit = next((offer for offer in offers if offer[1:] in wanted and (offer, names) not in spent), None)
            if hit:
                spent.add((hit, names))
            else:
                found.append((action["id"], index, number, item.get("quantity") or item.get("fraction")))
    return found
