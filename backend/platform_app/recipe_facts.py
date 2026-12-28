"""How many a recipe serves and how long it takes: the two document fields, and reading them from page data or a line of text.

Only wording that proves a number is read. Anything else gives no value, so a cook never sees a guess.
"""

from fractions import Fraction
from math import ceil
import re
from typing import Annotated

from pydantic import Field

FIELDS = ("servings", "total_minutes")
MAX_SERVINGS = 1_000
MAX_MINUTES = 10_080  # one week
UNCLEAR = 0  # The data says something, but it proves no value.
Servings = Annotated[int, Field(strict=True, ge=1, le=MAX_SERVINGS)]
TotalMinutes = Annotated[int, Field(strict=True, ge=1, le=MAX_MINUTES)]

NUMBER = r"(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,6})"
RANGE = rf"(?P<low>{NUMBER})(?:\s*(?:-|–|—|to)\s*(?P<high>{NUMBER}))?"
PEOPLE = r"(?:servings?|portions?|people|persons?)"
YIELDS = [re.compile(pattern, re.I) for pattern in (
    RANGE,
    rf"(?:(?:makes|yields?)\s*:?\s*)?{RANGE}\s+{PEOPLE}",
    rf"(?:serves|servings?|portions)\s*:?\s*{RANGE}(?:\s+{PEOPLE})?",
)]
AMOUNT = r"[0-9]{1,6}(?:[.,][0-9]{1,6})?"
# An ISO 8601 duration. The part after T is there only when it says something.
DURATION = re.compile(
    rf"P(?:(?P<years>{AMOUNT})Y)?(?:(?P<months>{AMOUNT})M)?(?:(?P<weeks>{AMOUNT})W)?(?:(?P<days>{AMOUNT})D)?"
    rf"(?:T(?=[0-9])(?:(?P<hours>{AMOUNT})H)?(?:(?P<minutes>{AMOUNT})M)?(?:(?P<seconds>{AMOUNT})S)?)?", re.I)
# "Total time: 1 hour 10 minutes", and all of the line.
TOTAL = re.compile(
    r"(?:total\s+time\s*:?|total\s*:)\s*(?=[0-9])(?:(?P<hours>[0-9]{1,4})\s*(?:hours?|hrs?|h)(?![a-z])\.?)?(?:\s*(?:,|and)?\s*"
    r"(?P<minutes>[0-9]{1,5})\s*(?:minutes?|mins?|m)(?![a-z])\.?)?", re.I)
# The two lines as a chat is asked to write them.
FORM = re.compile(r"(?:servings|total\s+time)\s*:.*", re.I)
SECONDS = {"weeks": 604_800, "days": 86_400, "hours": 3_600, "minutes": 60, "seconds": 1}


def _servings(entry):
    """The number of servings one entry states, or None."""
    if isinstance(entry, (int, float)) and not isinstance(entry, bool):
        return int(entry) if entry == entry and abs(entry) <= MAX_SERVINGS and entry == int(entry) else None
    if not isinstance(entry, str):
        return None
    words = " ".join(entry.split()).removesuffix(".")
    found = next((match for pattern in YIELDS if (match := pattern.fullmatch(words))), None)
    if not found:
        return None
    low, high = (int((value or "0").replace(",", "")) for value in found.group("low", "high"))
    return low if found["high"] is None or low < high <= MAX_SERVINGS else None


def _entries(value, plain):
    """A field's values without their markup and without blanks."""
    listed = value if isinstance(value, list) else [value]
    cleaned = [plain(entry) if isinstance(entry, str) else entry for entry in listed]
    return [entry for entry in cleaned if entry is not None and entry != ""]


def servings(value, plain):
    """Sites repeat a yield, as in "24" and "24 cookies". One entry that says something else makes it unclear."""
    read = {_servings(entry) for entry in _entries(value, plain)}
    if not read:
        return None
    found = read.pop() if len(read) == 1 else None
    return found if found is not None and 1 <= found <= MAX_SERVINGS else UNCLEAR


def _seconds(value, plain):
    """A stated duration. Zero when none is stated, None when it cannot be read."""
    entries = _entries(value, plain)
    if not entries:
        return Fraction(0)
    found = DURATION.fullmatch(entries[0].strip()) if len(entries) == 1 and isinstance(entries[0], str) else None
    if not found:
        return None
    parts = {name: Fraction(text.replace(",", ".")) for name, text in found.groupdict().items() if text}
    # A year or a month has no fixed length. Some sites write both as zero.
    if not parts or parts.pop("years", 0) or parts.pop("months", 0):
        return None
    return sum((amount * SECONDS[name] for name, amount in parts.items()), Fraction(0))


def total_minutes(recipe, plain):
    """The stated total, or preparing plus cooking when both are stated. Part of a minute counts as one."""
    total = _seconds(recipe.get("totalTime"), plain)
    if total == 0:
        prepare, cook = (_seconds(recipe.get(name), plain) for name in ("prepTime", "cookTime"))
        if prepare is None or cook is None:
            return UNCLEAR
        if not prepare or not cook:
            return None
        total = prepare + cook
    minutes = ceil(total / 60) if total else UNCLEAR
    return minutes if minutes <= MAX_MINUTES else UNCLEAR


def in_line(line, *, form=False):
    """The field that a whole line of text gives and its value, such as "Serves 4", or None. With `form` only a line in
    the form that a chat is asked for counts, such as "Servings: 4"."""
    words = " ".join(line.split())
    if form and not FORM.fullmatch(words):
        return None
    if found := TOTAL.fullmatch(words):
        minutes = 60 * int(found["hours"] or 0) + int(found["minutes"] or 0)
        return ("total_minutes", minutes) if 1 <= minutes <= MAX_MINUTES else None
    # A number alone can be anything.
    value = _servings(words) if any(pattern.fullmatch(words.removesuffix(".")) for pattern in YIELDS[1:]) else None
    return ("servings", value) if value and value <= MAX_SERVINGS else None


def agreed_lines(found):
    """What lines of one text give together, from each place with its field and value, and the places of the lines
    that disagree and so give nothing."""
    values = {field: {value for name, value in found.values() if name == field} for field in FIELDS}
    return ({field: each.pop() for field, each in values.items() if len(each) == 1},
            [place for place, (field, _) in found.items() if len(values[field]) > 1])


def read(recipe, plain):
    """What this recipe data says, by document field, or UNCLEAR. `plain` takes the markup out of a text."""
    found = {"servings": servings(recipe.get("recipeYield"), plain), "total_minutes": total_minutes(recipe, plain)}
    return {field: value for field, value in found.items() if value is not None}


def stated(document):
    """The document's own values, without one that is null or missing. Both mean that nobody gave it."""
    return {field: document[field] for field in FIELDS if document.get(field) is not None}


def agreed(copies):
    """What copies of one recipe prove together. Copies that disagree, or one that is unclear, leave a value out."""
    found = {field: {copy[field] for copy in copies if field in copy} for field in FIELDS}
    return {field: value for field, values in found.items() if len(values) == 1 and (value := values.pop()) != UNCLEAR}


def changes(before, after):
    """Each value that differs between two documents, as the history lists a change."""
    before, after = stated(before), stated(after)
    return [{"kind": "added" if field not in before else "removed" if field not in after else "replaced",
             "field": field, **({"before": before[field]} if field in before else {}),
             **({"after": after[field]} if field in after else {})}
            for field in FIELDS if before.get(field) != after.get(field)]
