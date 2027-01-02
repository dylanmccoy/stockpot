"""Reads an ingredient line: the rules first, then the `ingredient-parser` library as a checked backup.

The library never decides alone, because it also gets lines wrong with full confidence. It says which words are
a second measure, a preparation or part of the name. The rules must then read the rest in full, and both must have
found the same food, amount and unit. Otherwise the line stays as the rules left it.

Only this module imports the library, and only inside functions: the import takes almost a second, and the rules read
alone when it fails.
"""
import csv
from fractions import Fraction
from functools import cache
import gzip
from importlib.resources import files
import io
import logging
import re
from threading import Lock
from typing import NamedTuple
import unicodedata

from platform_app.catalog_seed import FOODS, NAMES
from platform_app.ingredient_models import Amount, Choice, Evidence, Interpretation
from platform_app.ingredient_parser import (COUNTED, DESCRIPTIONS, INFORMAL, NUMBER, NUMBER_WORDS, PREPS, SAYS_AMOUNT, UNITS, VERSION,
                                            amount_only_in_remarks, interpret, names_food, unreadable, with_notes_apart)
from platform_app.text_repair import with_plain_notes
from platform_app.units import unit_info

logger = logging.getLogger(__name__)
CONFIDENCE = 0.9
LENGTH_LIMIT = 300  # The longest food name. The library is slow on long text, which is no ingredient line.
# Many countries write "1.000 g" for a thousand.
THOUSANDS = re.compile(r"(?<![\d.,])[1-9]\d{0,2}\.\d{3}(?!\d)")
HUGE = re.compile(r"\d{7}|\de[+-]?\d", re.I)  # The library writes "1e9999999999" out in full, which never ends.

# An amount for each person or piece, or one that something is taken from.
NOT_THE_WHOLE = re.compile(r"(?<!\w)(?:per|each|apiece|minus|less)(?!\w)", re.I)
BRACKETS = re.compile(r"\s*\(([^()]*)\)")
SAYS_HOW = re.compile(r"\b(?:optional|divided)\b", re.I)  # The rules read these in brackets, when nothing else is there.
JOINS = re.compile(r"(?<!\w)(?:and|or|plus|with)(?!\w)|[&+/]", re.I)
# "Juice of 1 lemon" needs one lemon, and says what to do with it.
TAKEN_FROM = re.compile(r"((?:finely\s+)?(?:grated\s+)?(?:juice|zest)(?:\s+(?:and|&)\s+(?:juice|zest))?)\s+of\s+(?:the\s+)?(?=\S)", re.I)
INFORMAL_WORDS = {word + ending: word for word in INFORMAL - {"drops"} for ending in ("", "s", "es")}
# With "of", because "1 drop cookie dough" is a dough.
IN_WORDS = re.compile(rf"((?:an?|one|{NUMBER})\s+)({'|'.join(sorted(INFORMAL_WORDS, key=len, reverse=True))})(?=\s+of\s+\S)", re.I)
# A size beside one of these is what it holds.
CONTAINERS = {"bag", "bottle", "box", "can", "carton", "container", "envelope", "jar", "package", "packet", "punnet", "sachet", "tub"}

# Only these words are known to say what a cook does with the food. Words that make another product of it, as "canned",
# "dried", "ground" and "white" do, are not among them, so they stay in sight.
LENGTH = re.compile(rf"(?<!\S)(?:about\s+)?{NUMBER}(?:\s*(?:[-–]|to)\s*{NUMBER})?[\s-]*(?:inch(?:es)?|in\.|cm|mm|\"|”)(?![a-z])", re.I)
ACTIONS = frozenset([*PREPS, *"""
    melted cooled softened chilled warmed cold warm temperature peeled unpeeled scrubbed washed rinsed trimmed
    seeded deseeded cored stemmed pitted husked shelled deveined drained patted thawed defrosted
    cubed halved quartered julienned smashed torn crumbled snipped shaved sifted whisked separated
    cut broken pounded butterflied scored tied zested juiced soaked packed removed discarded
    """.split()])
# "Crushed", "toasted", "shredded", "mashed" and "hulled" are left out. "Red pepper, crushed" and "sesame oil, toasted" name
# what a shop sells beside the plain one. So is "squeezed", because "1/4 cup lime, squeezed" is juice.

# These only go with an action. Alone they may name another food, as in "beef stock, cubes", or say how much, as in "and then half".
DETAILS = frozenset("""
    room at finely coarsely roughly thinly thickly lightly firmly loosely well very freshly gently slightly overnight
    and then in into to lengthwise crosswise diagonally half halves quarters wedges rounds cubes chunks pieces slices strips
    matchsticks rings batons coins florets ribbons bite bite-size bite-sized size sized small medium large thick thin inch
    seeds stems core skin pith ends tops
    """.split())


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
        food_names()
        return ingredient_parser
    except Exception:
        logger.exception("The backup for ingredient lines did not load. The rules read alone.")
        return None


@cache
def food_names():
    """Whole names of foods, without any unit: the USDA's, which come with the library, and those of our starter foods.

    After the first comma the USDA names cuts and forms, as in "Pork, fresh, leg". Its brands are in capitals.
    """
    with (files("ingredient_parser") / "en/data/fdc_ingredients.csv.gz").open("rb") as packed:
        rows = csv.DictReader(io.TextIOWrapper(gzip.GzipFile(fileobj=packed), encoding="utf-8"))
        usda = [re.split("[,(]", row["description"])[0] for row in rows if not re.search("[A-Z]{3}", row["description"])]
    ours = [*(food[1] for food in FOODS), *(name for names in NAMES.values() for name in names)]
    units = {*UNITS, *INFORMAL_WORDS, *COUNTED, *COUNTED.values()}
    return frozenset(" ".join(words) for name in [*usda, *ours] if (words := _letters(name)) and units.isdisjoint(words)
                     and not any(unit_info(word, "us_customary") for word in words))


def _ask(text) -> _Found | None:
    """What the library found, if it is sure of one food and of every amount."""
    library = load()
    if library is None:
        return None
    from ingredient_parser.dataclasses import IngredientAmount
    try:
        with _one_at_a_time:
            found = library.parse_ingredient(text, string_units=True, expect_name_in_output=False)
        [name] = found.name
        if min(part.confidence for part in (name, *found.amount)) < CONFIDENCE:
            return None
        amounts = []
        for amount in found.amount:
            if not isinstance(amount, IngredientAmount):  # Two together, as in "1 lb 2 oz".
                return None
            low, high = amount.quantity, amount.quantity_max
            if not isinstance(low, Fraction) or not isinstance(high, Fraction):  # "a few"
                return None
            amounts.append((low, high, _unit(str(amount.unit))))
        done = found.preparation
        return _Found(name.text, amounts, frozenset(_words(done.text) if done and done.confidence >= CONFIDENCE else ()))
    except Exception:  # Whatever is wrong in there, the rules have read the line already.
        return None


# --- The checks ---------------------------------------------------------------

def _words(text):
    return re.findall(r"[^\W_]+(?:-[^\W_]+)*", text.casefold())


def _letters(text):
    """The words of a name without accents, so that "jalapeño" is "jalapeno"."""
    plain = "".join(each for each in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(each))
    return re.findall(r"[^\W\d_]+", plain)


def _is_a_food(name):
    """Whether this is the whole name of one food, maybe after words that describe it.

    Any other word may be a unit, as in "doz eggs", "bowls strawberries" and "TL Salz".
    """
    words = name.casefold().split()
    while words and not _known(words) and (words[0] in DESCRIPTIONS or re.search("-(?:in|on|off|free)$", words[0])):
        words.pop(0)
    return bool(words) and _known(words)


def _known(words):
    name = " ".join(_letters(" ".join(words)))
    return not food_names().isdisjoint((name, name + "s", name.removesuffix("s"), name.removesuffix("es"),
                                        re.sub("ies$", "y", name), re.sub("ves$", "f", name)))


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
    if other_kind and other_kind[1] != kind[1] and "oz" in (unit, other_unit):
        # "1 cup honey (8 oz)" may mean fluid ounces, and a cup of honey weighs 12. Nothing says which.
        sizes = [unit_info("fl oz" if name == "oz" else name, "us_customary") for name in (unit, other_unit)]
        if all(size and size[1] == "volume" for size in sizes):
            one, two = [size[2] for size in sizes if size]
            if _close((low, high), one, (other_low, other_high), two):
                return False, False
    if not other_kind or other_kind[1] != kind[1]:
        return other_kind is None or other_kind[1] != "count", False
    return _close((low, high), kind[2], (other_low, other_high), other_kind[2]), True


def _close(amount, size, other, other_size):
    """Whether two amounts of one kind are within 10%, at both ends of a range."""
    return all(abs(one * size - two * other_size) <= one * size / 10 for one, two in zip(amount, other))


def _same_food(food, found: _Found):
    """Whether the rules' name is the library's, maybe with words before it that describe it, as in "chopped walnuts".

    Words after it say more: "flour with butter", "flour for dusting", or "chickpeas cooked", which weigh more than dried ones.
    """
    said, name = _words(food), _words(found.food)
    before = len(said) - len(name)
    return bool(name) and said[max(before, 0):] == name and not names_food(" ".join(said[:max(before, 0)]))


def _prepares(words, choice: Choice, found: _Found):
    """Whether these words only say what to do with the food, by the library's account and by ours."""
    known = _words(LENGTH.sub(" ", words))
    if choice.amount.unit and {"juiced", "zested"}.intersection(known):
        return False  # "1/4 cup lemon, juiced" is a cup of juice.
    return not ACTIONS.isdisjoint(known) and (ACTIONS | DETAILS).issuperset(known) and found.preparation.issuperset(known)


class _Trimmed(NamedTuple):
    """A line without what the rules cannot read, and what was taken out."""
    rest: str
    measures: list[Amount]
    notes: list[str]
    taken: str  # "juice" in "juice of 1 lemon".
    informal: str  # "splash" in "a splash of milk", which `rest` has as a pinch.


def _trimmed(text, rules: Interpretation, found: _Found) -> _Trimmed | None:
    measures, notes, rest, after = [], [], text, text
    # The rules read some sizes in brackets, as in "2 (15 oz) cans beans".
    for bracket in [] if rules.requirements else BRACKETS.finditer(text):
        inside = bracket[1].strip()
        if SAYS_HOW.fullmatch(inside):
            continue
        measure = _measure(inside)
        if measure and "," in text[:bracket.start()] or not inside or SAYS_HOW.search(inside):
            return None  # It may measure what is left after a preparation, as in "1 lemon, juiced (3 tbsp)".
        measures.extend([measure] if measure else [])
        notes.extend([] if measure else [inside])
        after = text[bracket.end():]
        rest = rest.replace(bracket[0], "" if after.startswith(",") else " ", 1).strip()
    if not re.search(r"\w", after):  # The dot or star after a last bracket is no part of the food.
        rest = rest.rstrip(" .,;:!*")
    taken = TAKEN_FROM.match(rest)
    if taken:
        rest = rest[taken.end():]
    informal = IN_WORDS.match(rest)
    if informal:
        several = informal[2].casefold() not in INFORMAL_WORDS.values()
        rest = f"{informal[1]}{'pinches' if several else 'pinch'}{rest[informal.end():]}"
    *described, last = found.food.split(", ")
    if described and not any(map(names_food, described)):  # "Boneless, skinless chicken breasts" is one name.
        rest = rest.replace(found.food, " ".join([*described, last]))
    return _Trimmed(rest, measures, notes, " ".join(taken[1].casefold().split()) if taken else "", informal[2] if informal else "")


def _agree(choice: Choice, line: _Trimmed, found: _Found):
    """Whether the rules' reading of the rest and the library's of the line are the same food and amounts."""
    amount = choice.amount
    if SAYS_AMOUNT.search(choice.food.casefold()) or not names_food(choice.food) or not _same_food(choice.food, found):
        return False
    if amount.kind == "measured" and not amount.unit and not _is_a_food(choice.food):
        return False  # Both readers count "2 doz eggs" as two.
    if amount.sum or amount.kind not in ("measured", "unspecified") or len(line.measures) > 1:
        return False
    if amount.kind == "unspecified" and (line.measures or line.taken) or line.taken and line.measures:
        return False
    stated = [amount] if amount.kind == "measured" else []
    held = [choice.package] if choice.package else []
    return sorted(map(_bounds, [*stated, *held, *line.measures])) == sorted(found.amounts)


def _states_another(words):
    """Whether words that are left over hold an amount, besides a length such as "1/4 inch thick"."""
    return re.search(rf"\d|(?<!\w)(?:{NUMBER_WORDS})(?!\w)", LENGTH.sub(" ", words), re.I)


def _checked(text, rules: Interpretation) -> Interpretation | None:
    """The line as both readers understand it, or None when a check fails or nothing is gained."""
    if len(text) > LENGTH_LIMIT or HUGE.search(text) or THOUSANDS.search(text) or unreadable(text) or NOT_THE_WHOLE.search(text):
        return None
    found = _ask(text)
    if found is None or re.search(rf"\d|(?<!\w)(?:{NUMBER_WORDS}|and|or)(?!\w)|&", found.food, re.I):
        return None
    line = _trimmed(text, rules, found)
    if line is None:
        return None
    reading = interpret(line.rest) if line.rest != text else rules
    if len(reading.requirements) != 1 or len(reading.requirements[0].choices) != 1:
        return None
    [choice] = reading.requirements[0].choices
    if line.informal:
        choice.amount.unit = INFORMAL_WORDS[line.informal.casefold()]
        choice.amount.source_unit = line.informal if line.informal != choice.amount.unit else None
    if not _agree(choice, line, found) or not found.preparation.issuperset(_words(line.taken)):
        return None
    for measure in line.measures:
        agrees, alike = _same_amount(choice.amount, measure)
        if not agrees:
            return None
        if not alike:  # Stock takes a second weight for a weight as a conflict, unless they are equal to the gram.
            choice.equivalents.append(Evidence(amount=measure, source="author"))

    choice.preparation.extend([line.taken] if line.taken else [])
    left = []
    for words in [*reading.unresolved, *line.notes]:
        if _prepares(words, choice, found):
            choice.preparation.append(words)
        elif _states_another(words) or words in line.notes and JOINS.search(words):
            return None
        else:
            left.append(words)
    if line.rest == text and left == reading.unresolved:
        return None
    reading.unresolved = left
    if amount_only_in_remarks(reading) and with_notes_apart(line.rest) != line.rest:
        return None  # As in `interpret`, for an amount in the brackets that were taken out: "Ricotta - drained (about a cup)".
    # Checked again as a whole, because it is saved as it is.
    return Interpretation.model_validate({**reading.model_dump(), "source_text": rules.source_text, "parser_version": _version()})


def _version():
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
        return _checked(with_plain_notes(text), rules.model_copy(deep=True)) or rules
    except ValueError:  # The two readings together make no valid one.
        return rules
