"""Finds recipes by the words of their title, ingredients and steps.

`recipe_words` is a full-text (FTS5) table with a copy of what the current revision of each recipe says. Only a new
revision and the removal of a recipe change it. SQLite finds the recipes and marks the words. It knows no lines, so a
sign of our own ends each one.
"""
from functools import lru_cache
import re
from typing import TypedDict
import unicodedata

from platform_app.catalog_values import plurals
from platform_app.persistence import execute

LONGEST_SEARCH = 300
LONGEST_LINE = 160
SHORTEST_SINGULAR = 3

# Ends a line. SQLite takes a sign for private use for a letter, so the last word of a line is never next to the first of
# the next one.
_END = "\ue000"
_BETWEEN = f" {_END} "
_ON, _OFF, _ESCAPE = "\ue001", "\ue002", "\x10"
# A text that has one of these itself, or a NUL where SQLite would stop reading, gets two signs for it that are no letters.
_RESERVED = dict(zip((_END, _ON, _OFF, _ESCAPE, "\0"), "\x11\x12\x13\x14\x15"))
_HIDDEN = str.maketrans({sign: _ESCAPE + name for sign, name in _RESERVED.items()})
_SHOWN = {name: sign for sign, name in _RESERVED.items()}

# Step 3 of `migrations` fills the table with these two as well. A later version that changes what they give leaves that
# step a copy of them as they are now, and fills the table anew.
INSERT = "INSERT INTO recipe_words (recipe_id, title, ingredients, steps) VALUES (:recipe, :title, :ingredients, :steps)"


def columns_of(document):
    """What the table holds of a document, by column."""
    return {"title": (document.get("title") or "").translate(_HIDDEN),
            **{field: _BETWEEN.join(line["text"].translate(_HIDDEN) for line in document.get(field) or [])
               for field in ("ingredients", "steps")}}


def copy(connection, document, recipe_id):
    """Note the words of a new revision in place of those of the one before."""
    execute(connection, "DELETE FROM recipe_words WHERE recipe_id = :id", id=recipe_id)
    execute(connection, INSERT, recipe=recipe_id, **columns_of(document))


def remove(connection, recipe_id):
    """Forget the words of a recipe for good. Its index keeps deleted words, also with `secure-delete`, so it is made anew."""
    execute(connection, "DELETE FROM recipe_words WHERE recipe_id = :id", id=recipe_id)
    execute(connection, "INSERT INTO recipe_words (recipe_words) VALUES ('rebuild')")


class FoundRecipe(TypedDict):
    """Each line is a list of texts, and every second one of them has a typed word. No line has only words of the title."""
    id: str
    lines: list[list[str]]


class RecipesWithWords(TypedDict):
    recipes: list[FoundRecipe]


def search(connection, household, typed):
    """The household's recipes that have every typed word somewhere. Archived ones are left out."""
    words = _Words(typed)
    if not words:
        return {"recipes": []}
    rows = execute(connection, """SELECT r.id, highlight(recipe_words, 1, :on, :off), highlight(recipe_words, 2, :on, :off),
            highlight(recipe_words, 3, :on, :off) FROM recipe_words JOIN recipes r ON r.id = recipe_words.recipe_id
        WHERE recipe_words MATCH :query AND r.household_id = :household AND NOT r.archived""",
        on=_ON, off=_OFF, query=words.query, household=household).all()
    return {"recipes": [{"id": recipe, "lines": _lines(words, title, ingredients, steps)}
                        for recipe, title, ingredients, steps in rows]}


class _Words:
    """What a cook typed, as a query and to tell which of its words a mark in a text has."""

    def __init__(self, typed):
        typed = re.sub(r"[\0-\x1f\x7f\ue000-\uf8ff]", " ", typed)
        # SQLite finds nothing at all for a word without a letter or digit.
        # Of a word that is there twice the last one counts, since the last word may still be typed.
        words = [word for word in dict.fromkeys(map(_bare, reversed(typed.split()))) if any(map(str.isalnum, word))][::-1]
        self._forms = [_forms(word) for word in words]
        self.query = " AND ".join(f"({self._either(word, forms, word is words[-1])})" for word, forms in zip(words, self._forms))
        self.all = frozenset(range(len(words)))
        self.of = lru_cache(maxsize=None)(self._of)

    def __bool__(self):
        return bool(self._forms)

    @staticmethod
    def _either(word, forms, last):
        """One word of a query, quoted so that no sign in it means anything."""
        quoted = ['"' + form.replace('"', '""') + '"' for form in (word, *forms[1:])]
        return " OR ".join([quoted[0] + "*", *quoted[1:]] if last else quoted)

    def _of(self, marked):
        """The numbers of the typed words that a marked text has."""
        parts = _parts(marked)
        found = {number for number, forms in enumerate(self._forms) for place, form in enumerate(forms)
                 if _has(parts, _parts(form), start=not place and number == len(self._forms) - 1)}
        return found or self.all  # SQLite marked it, so it has one, in letters that Python reads otherwise.


def _bare(word):
    """A word without the signs around it, such as a comma. SQLite does not count them, and they would hide a plural."""
    return word.strip("".join(sign for sign in word if unicodedata.category(sign)[0] in "PSC"))


def _forms(word):
    """A word as SQLite compares it, and its English singular and plural."""
    plain = _plain(word)
    if len(plain) < SHORTEST_SINGULAR or not plain[-1].isalpha():
        return [plain]
    singulars = set() if plain.endswith("ss") else {stem for stem in (plain[:-1], plain[:-2], plain[:-3] + "y", plain[:-3] + "f")
                                                    if len(stem) >= SHORTEST_SINGULAR and plain in plurals(stem)}
    return [plain, *sorted(singulars | plurals(plain))]


def _plain(text):
    return "".join(sign for sign in unicodedata.normalize("NFD", text) if not unicodedata.combining(sign)).lower()


def _parts(text):
    """Its words, for a comparison. SQLite takes "ς" for "σ", which `lower` keeps apart."""
    return re.findall(r"[^\W_]+", _plain(text).casefold())


def _has(parts, wanted, *, start):
    """Whether `wanted` stands in `parts` without a gap. With `start` its last part may be the start of one."""
    size = len(wanted)
    return bool(wanted) and any(
        parts[at:at + size - 1] == wanted[:-1] and (parts[at + size - 1].startswith(wanted[-1]) if start else parts[at + size - 1] == wanted[-1])
        for at in range(len(parts) - size + 1))


def _lines(words, title, *fields):
    """The first lines that have what the title lacks, without one that adds nothing."""
    lacking = words.all - {number for _, mark in _split(title) for number in words.of(mark)}
    found = []
    for field in fields:
        if _ON not in field:
            continue
        for line in field.split(_BETWEEN):
            if not lacking:
                return found
            if _ON not in line:
                continue
            texts, new = _split(line), []
            for place, (_, mark) in enumerate(texts):
                if more := lacking & words.of(mark):
                    lacking -= more
                    new.append(place)
            if new:
                found += _shortened(texts, line.rpartition(_OFF)[2], new)
    return found


def _split(text):
    """Each marked word in a text, with what stands before it."""
    return [tuple(part.split(_ON)) for part in text.split(_OFF)[:-1]]


def _shortened(texts, rest, new):
    """A line as texts of which every second one is marked. A long one is cut around the marks at the places `new`."""
    texts = [_shown(text) for pair in texts for text in pair] + [_shown(rest)]
    if sum(map(len, texts)) <= LONGEST_LINE:
        return [texts]
    line, marks, at = "".join(texts), [], 0
    for text, mark in zip(texts[::2], texts[1::2]):
        marks.append((at + len(text), at + len(text) + len(mark)))
        at = marks[-1][1]
    room = LONGEST_LINE - 2  # For two “…”.
    together = []
    for start, end in (marks[place] for place in new):
        if together and end - together[-1][0] <= room:
            together[-1][1] = end
        else:
            together.append([start, min(end, start + room)])
    cuts, low = [], 0
    for (start, end), high in zip(together, [*(start for start, _ in together[1:]), len(line)]):
        left, right = _around(line, start, end, room - (end - start), low, high)
        cuts.append(_cut(line, marks, left, right, start))
        low = right  # The next part repeats nothing of this one.
    return cuts


def _around(line, start, end, free, low, high):
    """Where to cut a line to show what stands from `start` to `end`, with up to `free` more signs around it, only whole
    words, and nothing before `low` or after `high`."""
    left = max(low, start - free // 2)
    right = min(high, end + free - (start - left))
    left = max(low, min(left, start - (free - (right - end))))
    if left:
        left = next((at for at in range(left, start) if line[at - 1].isspace()), start)
    if right < len(line):
        right = next((at for at in range(right, end, -1) if line[at].isspace()), end)
    return left, right


def _cut(line, marks, left, right, start):
    """The texts of a line from `left` to `right`, which has the mark at `start`."""
    texts, at = [], left
    for first, last in marks:
        if first >= left and first < right and (last <= right or first == start):
            texts += [line[at:first], line[first:min(last, right)]]
            at = min(last, right)
    texts.append(line[at:right])
    return ["…" * bool(left) + texts[0], *texts[1:-1], texts[-1] + "…" * (right < len(line))]


def _shown(text):
    """A text without the signs of our own."""
    return re.sub(f"{_ESCAPE}(.)", lambda found: _SHOWN[found[1]], text) if _ESCAPE in text else text
