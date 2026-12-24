"""Reads an ingredient line: the rules first, then the `ingredient-parser` library as a checked backup.

The library never decides alone, because it also gets lines wrong with full confidence. It says which words are
a second measure, a preparation or part of the name. The rules must then read the rest in full, and both must have
found the same food, amount and unit. Otherwise the line stays as the rules left it.

Only this module imports the library.
"""
from fractions import Fraction
from functools import cache
import logging
import re
from threading import Lock
from typing import NamedTuple

from platform_app.ingredient_models import Amount, Choice, Evidence, Interpretation
from platform_app.ingredient_parser import (COUNTED, INFORMAL, NUMBER, NUMBER_WORDS, PREPS, SAYS_AMOUNT, UNITS, VERSION,
                                            interpret, names_food, unreadable)
from platform_app.units import unit_info

logger = logging.getLogger(__name__)
CONFIDENCE = 0.9
LENGTH_LIMIT = 300  # The longest food name. The library is slow on long text, which is no ingredient line.
HUGE = re.compile(r"\d{7}|\de[+-]?\d", re.I)  # The library writes "1e9999999999" out in full, which never ends.

# An amount for each person or piece, or one that something is taken from.
NOT_THE_WHOLE = re.compile(r"(?<!\w)(?:per|each|apiece|minus|less)(?!\w)", re.I)
BRACKETS = re.compile(r"\s*\(([^()]*)\)")
SAYS_HOW = re.compile(r"\s*(?:optional|divided)\s*", re.I)  # The rules read these in brackets.
JOINS = re.compile(r"(?<!\w)(?:and|or|plus|with)(?!\w)|[&+/]", re.I)
# "Juice of 1 lemon" needs one lemon, and says what to do with it.
TAKEN_FROM = re.compile(r"((?:finely\s+)?(?:grated\s+)?(?:juice|zest)(?:\s+(?:and|&)\s+(?:juice|zest))?)\s+of\s+(?:the\s+)?(?=\S)", re.I)
INFORMAL_WORDS = {word + ending: word for word in INFORMAL - {"drops"} for ending in ("", "s", "es")}
IN_WORDS = re.compile(rf"((?:an?|one|{NUMBER})\s+)({'|'.join(sorted(INFORMAL_WORDS, key=len, reverse=True))})(?=\s+\S)", re.I)
CONTAINERS = {"bag", "box", "can", "jar", "package"}  # A size beside one of these is what it holds.

# Only these words are known to say what a cook does with the food. Words that make another product of it, as "canned",
# "dried", "ground" and "white" do, are not among them, so they stay in sight.
LENGTH = re.compile(rf"(?<!\S)(?:about\s+)?{NUMBER}(?:\s*(?:[-–]|to)\s*{NUMBER})?[\s-]*(?:inch(?:es)?|in\.|cm|mm|\"|”)(?![a-z])", re.I)
PREPARES = frozenset([*PREPS, *"""
    melted cooled softened chilled warmed cold warm room temperature at peeled unpeeled scrubbed washed rinsed trimmed
    seeded deseeded cored stemmed pitted hulled husked shelled deveined squeezed drained patted thawed defrosted
    cubed halved quartered julienned shredded crushed smashed mashed torn crumbled snipped shaved sifted whisked separated
    cut broken pounded butterflied scored tied zested juiced toasted soaked overnight packed
    finely coarsely roughly thinly thickly lightly firmly loosely well very freshly gently slightly
    and then in into to lengthwise crosswise diagonally half halves quarters wedges rounds cubes chunks pieces slices strips
    matchsticks rings batons coins florets ribbons bite bite-size bite-sized size sized small medium large thick thin inch
    seeds stems core skin pith ends tops removed discarded
    """.split()])


class _Found(NamedTuple):
    """What the library made of a line. No type of the library is in it."""
    food: str
    amounts: list[tuple[Fraction, Fraction, str]]  # Low, high and unit.
    preparation: frozenset[str]


# --- The library --------------------------------------------------------------

_one_at_a_time = Lock()  # The library keeps the confidence of the last line on the model that all threads share.


@cache
def load():
    """The library, ready to read, or None. Call this when the server starts. It never uses the network."""
    try:
        import ingredient_parser
        ingredient_parser.parse_ingredient("1 cup flour")  # Loads the model.
        return ingredient_parser
    except Exception:
        logger.exception("The backup for ingredient lines did not load. The rules read alone.")
        return None


def _ask(text) -> _Found | None:
    """What the library found, if it is sure of one food and of every amount."""
    library = load()
    if library is None:
        return None
    try:
        with _one_at_a_time:
            found = library.parse_ingredient(text, string_units=True, expect_name_in_output=False)
        [name] = found.name
        amounts = [(amount.quantity, amount.quantity_max, _unit(amount.unit)) for amount in found.amount]
        if min(part.confidence for part in (name, *found.amount)) < CONFIDENCE:
            return None
        if not all(isinstance(value, Fraction) for low, high, _ in amounts for value in (low, high)):
            return None
        sure = found.preparation is not None and found.preparation.confidence >= CONFIDENCE
        return _Found(name.text, amounts, frozenset(_words(found.preparation.text) if sure else ()))
    except Exception:  # Whatever is wrong in there, the rules have read the line already.
        return None


# --- The checks ---------------------------------------------------------------

def _words(text):
    return re.findall(r"[^\W_]+(?:-[^\W_]+)*", text.casefold())


def _unit(written):
    """The rules' name of a unit, or the wording when they do not know it."""
    word = " ".join(written.casefold().replace(".", "").split())
    names = {**UNITS, **INFORMAL_WORDS, **{plural: one for one, plural in COUNTED.items()}}
    for name in (word, word.removesuffix("s")):  # The library writes "tbsps".
        if known := unit_info(name, "us_customary"):
            return known[0]
        if name in names or name in COUNTED:
            return names.get(name, name)
    return word


def _bounds(amount: Amount):
    return Fraction(amount.value or amount.min or 0), Fraction(amount.value or amount.max or 0), _unit(amount.unit or "")


def _measure(text) -> Amount | None:
    """The amount that these words are, with nothing else in them."""
    reading = interpret(text + " ingredient")
    if reading.unresolved or len(reading.requirements) != 1 or len(reading.requirements[0].choices) != 1:
        return None
    choice = reading.requirements[0].choices[0]
    plain = choice == Choice(food="ingredient", amount=choice.amount)
    return choice.amount if plain and choice.amount.unit and not choice.amount.sum else None


def _same_amount(main: Amount, other: Amount):
    """Whether a measure in brackets says the whole amount again, and whether it is of the same kind.

    "4 (6 oz) fillets" gives the size of one, and "1 onion (1 cup)" measures it chopped. Nothing proves either.
    """
    (low, high, unit), (other_low, other_high, other_unit) = _bounds(main), _bounds(other)
    if bool(main.value) != bool(other.value):
        return False, False
    kind, other_kind = unit_info(unit, "us_customary"), unit_info(other_unit, "us_customary")
    if not kind or kind[1] == "count":
        weighs = other_kind is not None and other_kind[1] == "mass"
        return low == high == 1 and unit not in {"dozen", *CONTAINERS} and weighs, False
    if not other_kind or other_kind[1] != kind[1]:
        return other_kind is None or other_kind[1] != "count", False
    close = all(abs(one * kind[2] - two * other_kind[2]) <= one * kind[2] / 10
                for one, two in ((low, other_low), (high, other_high)))
    return close, True


def _same_food(food, found: _Found):
    """Whether the rules' name is the library's, maybe with words that describe it, as in "chopped walnuts"."""
    said, name = _words(food), _words(found.food)
    for start in range(len(said) - len(name) + 1):
        if name and said[start:start + len(name)] == name:
            return not names_food(" ".join(said[:start] + said[start + len(name):]))
    return False


def _prepares(words, found: _Found):
    """Whether these words only say what to do with the food, by the library's account and by ours."""
    known = _words(LENGTH.sub(" ", words))
    return bool(known) and PREPARES.issuperset(known) and found.preparation.issuperset(known)


def _checked(text, rules: Interpretation) -> Interpretation | None:
    """The line as both readers understand it, or None when a check fails or nothing is gained."""
    if len(text) > LENGTH_LIMIT or HUGE.search(text) or unreadable(text) or NOT_THE_WHOLE.search(text):
        return None
    found = _ask(text)
    if found is None or re.search(rf"\d|(?<!\w)(?:{NUMBER_WORDS}|and|or)(?!\w)|&", found.food, re.I):
        return None

    # Take out what the rules cannot read. They read some sizes in brackets, as in "2 (15 oz) cans beans".
    measures, notes = [], []
    brackets = [] if rules.requirements else [each for each in BRACKETS.finditer(text) if not SAYS_HOW.fullmatch(each[1])]
    for bracket in brackets:
        measure = _measure(bracket[1])
        if measure and "," in text[:bracket.start()]:
            return None  # It may measure what is left after a preparation, as in "1 lemon, juiced (3 tbsp)".
        if measure:
            measures.append(measure)
        else:
            notes.append(bracket[1].strip())
    rest = text
    for bracket in brackets:
        rest = rest.replace(bracket[0], "" if text[bracket.end():].startswith(",") else " ", 1).strip()
    taken = TAKEN_FROM.match(rest)
    if taken:
        rest = rest[taken.end():]
    informal = IN_WORDS.match(rest)
    if informal:  # The rules read "a pinch of milk", so they can read a splash of it.
        several = informal[2].casefold() not in INFORMAL_WORDS.values()
        rest = f"{informal[1]}{'pinches' if several else 'pinch'}{rest[informal.end():]}"
    *described, last = found.food.split(", ")
    if described and not any(map(names_food, described)):  # "Boneless, skinless chicken breasts" is one name.
        rest = rest.replace(found.food, " ".join([*described, last]))

    # The rules read the rest, and the library must agree.
    reading = interpret(rest) if rest != text else rules
    if len(reading.requirements) != 1 or len(reading.requirements[0].choices) != 1:
        return None
    [choice] = reading.requirements[0].choices
    amount = choice.amount
    if informal:
        amount.unit, written = INFORMAL_WORDS[informal[2].casefold()], informal[2]
        amount.source_unit = written if written != amount.unit else None
    if SAYS_AMOUNT.search(choice.food.casefold()) or not names_food(choice.food) or not _same_food(choice.food, found):
        return None
    if amount.sum or amount.kind not in ("measured", "unspecified") or len(measures) > 1:
        return None
    if amount.kind == "unspecified" and (measures or taken) or taken and measures:
        return None
    stated = [amount] if amount.kind == "measured" else []
    if sorted(map(_bounds, [*stated, *([choice.package] if choice.package else []), *measures])) != sorted(found.amounts):
        return None
    for measure in measures:
        agrees, alike = _same_amount(amount, measure)
        if not agrees:
            return None
        if not alike:  # Stock takes a second weight for a weight as a conflict, unless they are equal to the gram.
            choice.equivalents.append(Evidence(amount=measure, source="author"))

    # Words that are left over.
    left = []
    if taken:
        if not found.preparation.issuperset(_words(taken[1])):
            return None
        choice.preparation.append(" ".join(taken[1].casefold().split()))
    for words in [*reading.unresolved, *notes]:
        if _prepares(words, found):
            choice.preparation.append(words)
        elif re.search(rf"\d|(?<!\w)(?:{NUMBER_WORDS})(?!\w)", LENGTH.sub(" ", words), re.I) or words in notes and JOINS.search(words):
            return None
        else:
            left.append(words)
    if rest == text and left == reading.unresolved:
        return None
    reading.unresolved = left
    # Checked again as a whole, because it is saved as it is.
    return Interpretation.model_validate({**reading.model_dump(), "source_text": rules.source_text, "parser_version": _reader()})


def _reader():
    return f"{VERSION}+ingredient-parser-{getattr(load(), '__version__', 'unknown')}"


def left_unread(reading: Interpretation):
    """Whether the rules left words, or an amount in the name of a food, for someone else to read."""
    return not reading.requirements or bool(reading.unresolved) or any(
        SAYS_AMOUNT.search(choice.food.casefold()) for need in reading.requirements for choice in need.choices)


def read_line(text: str) -> Interpretation:
    """How a whole recipe line reads, for the cook. Use `interpret` to judge a part of a line or a model's answer."""
    rules = interpret(text)
    if not left_unread(rules):
        return rules
    try:
        return _checked(text, rules.model_copy(deep=True)) or rules
    except ValueError:  # The two readings together make no valid one.
        return rules
