"""One ingredient line with several foods, as a line for each food. Or none, when that could change what it says."""
from collections import Counter
import re

from platform_app.ingredient_parser import JOINED, interpret
from platform_app.text_repair import with_plain_notes

# "Salt and pepper, to taste" says it of both.
_FOR_ALL = re.compile(r"(.*?[^\s,])((?:,\s*|\s+)(?:to\s+taste|as\s+needed))\W*", re.I)
# "1 tsp each cumin and coriander" and "1 tsp each of salt and pepper".
_EACH = re.compile(r"(.*?\S)\s+each\s+(of\s+)?(.+)", re.I)
# "1 lb chicken breast, plus 2 cups chicken broth".
_PLUS = re.compile(r",\s*plus\s+", re.I)


def separate(text):
    """The lines, only when each alone reads as its food does in the whole line and no word but "and", "&", "each"
    or "plus" is lost. Otherwise None."""
    whole = interpret(text)
    if len(whole.requirements) < 2 or whole.unresolved:
        return None
    ways = ([lines[0], *(_begins_like(lines[0], line) for line in lines[1:])] for lines in _ways(with_plain_notes(text.strip())))
    return next((lines for lines in ways if _same(whole, text, lines)), None)


def _begins_like(first, line):
    """"Salt and pepper" starts with a capital, so each of its lines does."""
    return line[:1].upper() + line[1:] if first[:1].isupper() else line


def _ways(text):
    yield JOINED.split(text)
    yield _PLUS.split(text)
    if found := _FOR_ALL.fullmatch(text):
        yield [part + found[2] for part in JOINED.split(found[1])]
    if found := _EACH.fullmatch(text):
        yield [f"{found[1]} {found[2] or ''}{food}" for food in JOINED.split(found[3])]


def _same(whole, text, lines):
    if len(lines) != len(whole.requirements):
        return False
    alone = [interpret(line) for line in lines]
    if any(len(each.requirements) != 1 or each.unresolved for each in alone):
        return False
    lost = Counter(_words(text)) - sum((Counter(_words(line)) for line in lines), Counter())
    return lost.keys() <= {"and", "each", "plus"} and [_said(each) for each in alone] == [
        _said(whole, requirement) for requirement in whole.requirements]


def _words(text):
    return re.findall(r"[\w/.⁄]+", text.casefold())


def _said(reading, requirement=None):
    """What a line says of one food, without the IDs and the case of its letters."""
    told = (requirement or reading.requirements[0]).model_dump_json(exclude={"id": True, "choices": {"__all__": {"id"}}})
    return told.casefold(), reading.needs_review
