"""Settle a recipe's lines from the page's data and its visible text. Pure functions.

The page's data, as recipe-scrapers reads it, decides which lines a recipe has and in what order.
The visible card gives the headings, the wording of a line with other numbers, and the place on the page.
"""

from collections import Counter
from difflib import SequenceMatcher
from functools import lru_cache
from math import isqrt
import re
import textwrap
import unicodedata
from typing import NamedTuple

GLYPH = re.compile("[¼-¾⅐-⅞]")
NUMBER = re.compile(r"\d+\s+\d+/\d+|\d+/\d+|\d+(?:[.,]\d+)?")
# A page often writes a unit in full and its data short.
UNITS = {long + end: short for long, short in (
    ("teaspoon", "tsp"), ("tablespoon", "tbsp"), ("ounce", "oz"), ("pound", "lb"), ("gram", "g"), ("kilogram", "kg"),
    ("milliliter", "ml"), ("millilitre", "ml"), ("liter", "l"), ("litre", "l"), ("tsp", "tsp"), ("tbsp", "tbsp"),
    ("lb", "lb")) for end in ("", "s")}
UNIT = re.compile(rf"(?<![^\W\d_])(?:{'|'.join([*UNITS, *UNITS.values(), 'cups?', 'pints?', 'quarts?'])})(?![^\W\d_])")
LIKE_WORDS = 0.6
CELLS = 20_000  # Pairs of unequal lines to compare for one list, so that a hostile page cannot take minutes.
LONGEST = 4000  # Characters in one line.
PARTS = 40  # Lines that one line may be split into.
# Buttons between or beside the lines: "1x2x3x", "Step 1", "US Customary Metric".
FURNITURE = re.compile(
    r"(?:scale\s*)?(?:[\d\s./]+x)+|(?:scale|step \d+|(?:us|u\.s\.)?\s*(?:customary)?\s*(?:[-/|–]\s*)?metric|cook mode.*|"
    r"prevent your screen.*|ingredients?|jump to .*|print.*|photo by .*|advertisement|save recipe|deselect all|select all)")
# Headings after the ingredients that start something else.
OTHER_SECTION = re.compile(
    r"\b(?:nutrition\w*|calories?|equipment|tools?|utensils?|details|notes?|tips?|tags?|share this|follow|comments?|reviews?|"
    r"ratings?|related|more recipes|you (?:may|might)|videos?|shop|meal plan\w*|plan your|get started|newsletter|subscribe|"
    r"substitut\w+|storage|faqs?|about|instructions?|directions?|method|how to|preparation|recipes?|step \d+/\d+)\b", re.I)
# Of those, the headings that start steps, as in "How to make the icing".
MORE_STEPS = re.compile(r"\b(?:instructions?|directions?|method|how to|preparation|step \d+/\d+)\b", re.I)


class Settled(NamedTuple):
    lines: list
    shown: list  # The visible lines that belong to the recipe, without the buttons and comments around it.
    conflict: bool


class Difference(NamedTuple):
    """Something that only the page or its data says, or that they say differently."""
    places: range  # Its lines in the settled list. Empty when that list lacks it.
    after: int  # How many settled lines stand before it.
    page: list
    data: list


@lru_cache(maxsize=2048)
def _ascii(text):
    """The text in one spelling of its case, fractions and units."""
    text = GLYPH.sub(lambda found: " " + unicodedata.normalize("NFKC", found[0]) + " ", text)
    return UNIT.sub(lambda found: UNITS.get(found[0], found[0]), text.replace("⁄", "/").replace("×", "x").casefold())


def key(text):
    """The letters and digits alone, so spacing, punctuation, ½ against 1/2 and tsp against teaspoon make no difference."""
    return re.sub(r"[\W_]+", "", _ascii(text))


def numbers(text):
    return [" ".join(found.split()) for found in NUMBER.findall(_ascii(text))]


def plain(text):
    """The text in one spelling, for a comparison that needs its numbers in place."""
    return _ascii(text)


def tokens(text):
    """Its words, units included."""
    return re.findall(r"[^\W\d_]+", _ascii(text))


def _words(text):
    """Its words, without numbers and units."""
    return Counter(re.findall(r"[^\W\d_]+", UNIT.sub(" ", _ascii(text))))


def wording(text):
    return list(_words(text))


def _alike(left, right):
    """How much of their wording two lines share, from 0 to 1. Numbers do not count."""
    total = left.total() + right.total()
    return 2 * (left & right).total() / total if total else 0


def makes_up(whole, parts):
    """How many of the first keys make up exactly this one, or 0."""
    return _run(whole, parts, 0)


def _run(whole, parts, start):
    """How many parts from `start` make up exactly `whole`, or 0."""
    joined = ""
    for index in range(start, len(parts)):
        joined += parts[index]
        if joined == whole:
            return index + 1 - start
        if not whole.startswith(joined):
            break
    return 0


def _covers(whole, parts, start):
    """How many parts from `start` say about what `whole` says, and how much of it. No fewer than two."""
    left, covered, size = None, 0, 0
    for part in parts[start:start + PARTS]:
        shared = part & (left or whole)
        count = shared.total()
        if not part or count < LIKE_WORDS * part.total():
            break
        if left is None:
            left = Counter(whole)
        left.subtract(shared)
        covered += count
        size += 1
    share = covered / whole.total() if size > 1 else 0
    return (size, share) if share >= LIKE_WORDS else (0, 0)


def fitting(text):
    """The text as one line, or as several when it is too long for one. No word is lost."""
    return [text] if len(text) <= LONGEST else textwrap.wrap(text, LONGEST, break_on_hyphens=False)


def pairs(data, visible):
    """Match two lists of lines in order, as (data lines, visible lines) ranges. One line may match several."""
    left, right = [key(line) for line in data], [key(line) for line in visible]
    # The start of a very long line tells it apart, and keeps a hostile page from taking minutes.
    words = [_words(line[:1000]) for line in data], [_words(line[:1000]) for line in visible]
    found = []
    cells = CELLS
    i = j = 0
    # The last block is empty and closes the final gap.
    for block in SequenceMatcher(None, left, right, autojunk=False).get_matching_blocks():
        height, width = block.a - i, block.b - j
        if height * width > cells:
            height, width = min(height, isqrt(cells)), min(width, isqrt(cells))
        cells -= height * width
        found += _pairs_in_gap(left, right, words, (i, i + height), (j, j + width))
        found += [(range(block.a + n, block.a + n + 1), range(block.b + n, block.b + n + 1)) for n in range(block.size)]
        i, j = block.a + block.size, block.b + block.size
    return found


def _pairs_in_gap(left, right, words, rows, columns):
    """Match lines that are not equal so that the whole gap agrees best, not each line by itself."""
    left, right = left[:rows[1]], right[:columns[1]]
    ours, theirs = words[0][:rows[1]], words[1][:columns[1]]
    best: dict[tuple[int, int], tuple[float, int, int]] = {}  # (row, column): the score from there on, and the step taken: how many data and visible lines.
    for i in range(rows[1] - 1, rows[0] - 1, -1):
        for j in range(columns[1] - 1, columns[0] - 1, -1):
            steps: list[tuple[float, int, int]] = [(0, 0, 1), (0, 1, 0)]
            if not ours[i].keys().isdisjoint(theirs[j]):
                score = _alike(ours[i], theirs[j])
                if score < LIKE_WORDS and (not ours[i] - theirs[j] or not theirs[j] - ours[i]):
                    score = LIKE_WORDS  # "Garlic" for "3 cloves garlic, thinly sliced"
                if score >= LIKE_WORDS:
                    steps.append((score, 1, 1))
                size, share = _covers(ours[i], theirs, j)
                steps.append((0.9 * size * share, 1, size))
                size, share = _covers(theirs[j], ours, i)
                steps.append((0.9 * size * share, size, 1))
            if left[i] and (size := _run(left[i], right, j)):
                steps.append((size, 1, size))
            if right[j] and (size := _run(right[j], left, i)):
                steps.append((size, size, 1))
            best[i, j] = max((score + best.get((i + a, j + b), (0, 0, 0))[0], a, b) for score, a, b in steps if a or b)
    found = []
    i, j = rows[0], columns[0]
    while (i, j) in best:
        _, a, b = best[i, j]
        if a and b:
            found.append((range(i, i + a), range(j, j + b)))
        i, j = i + a, j + b
    return found


def same_words(ours, theirs):
    """Whether two lines differ only in spacing, punctuation and the spelling of units and fractions."""
    return key(ours) == key(theirs) and numbers(ours) == numbers(theirs)


def _choose(ours, theirs, steps):
    """The wording to use for one matched line, and whether the page and its data disagree about it."""
    if same_words(ours, theirs):
        # Some data runs its words together.
        return max(ours, theirs, key=lambda text: len(re.findall(r"\w+", _ascii(text)))), False
    if steps:
        if same_words(ours, re.sub(r"^\d{1,2}\s+", "", theirs)):
            return ours, False  # "4 Stir well": the page numbers its steps.
        if same_words(ours, re.sub(r"^[^:]{1,80}:\s*", "", theirs)):
            return theirs, False  # "Make the sauce: stir well": the page names its steps.
    return (ours if _lost(ours, theirs, steps) else theirs), True


def _lost(ours, theirs, steps):
    """Whether the page left out an amount or unit, as in "0.75 leek" for "0.75 cup (60 g) leek", or part of a step."""
    have, seen = Counter(numbers(ours)), Counter(numbers(theirs))
    more, fewer = _words(ours), _words(theirs)
    if fewer - more or not seen <= have:
        return False
    return seen < have or (steps and fewer < more) or (
        bool(UNIT.search(_ascii(ours))) and not UNIT.search(_ascii(theirs)))


def _left_out(ours, theirs):
    """Whether the page lacks words or a number of the data. Another number in its place is not a lack."""
    return bool(_words(ours) - _words(theirs)) or len(numbers(theirs)) < len(numbers(ours))


def covers(lines, others, labels):
    """Whether every one of `others` is in `lines`, in order and in about the same words, apart from headings."""
    labels = {key(label) for label in labels}
    found = {n for _, theirs in pairs(lines, others) for n in theirs}
    return all(n in found or other.rstrip().endswith(":") or key(other) in labels for n, other in enumerate(others))


def closest(text, lines):
    """The line that says nearly the same as `text`, or None."""
    own = _words(text)
    score, line = max(((_alike(own, _words(line)), line) for line in lines), default=(0, None))
    return line if score >= LIKE_WORDS else None


def _extra(visible, lists, used, steps):
    """The visible lines the data lacks that may be recipe lines, and not a button, a nutrition fact or a comment."""
    last = max(used)
    own = {lists[n] for n in used}
    groups = {visible[n].get("group") for n in used}
    for n, line in enumerate(visible):
        text, group = _ascii(line["text"]), line.get("group")
        if n in used or not re.search(r"[^\W\d_]", text) or FURNITURE.fullmatch(text.strip()):
            continue
        section = not steps and group and group not in groups and not OTHER_SECTION.search(group)
        if n < last or lists[n] in own or section or re.match(r"\W*\d", text):
            yield n


def beside(lines, visible, *, steps):
    """The places of the visible lines that match none of the recipe's lines."""
    if steps:
        lines, visible = ([re.sub(r"^\d+[.)]?\s+", "", text) for text in texts] for texts in (lines, visible))
    used = {n for _, theirs in pairs(lines, visible) for n in theirs}
    return [n for n in range(len(visible)) if n not in used]


def may_belong(text, group, *, steps):
    """Whether a line from a list on the page may be one of the recipe, and not a button, a link or a comment."""
    if FURNITURE.fullmatch(_ascii(text).strip()):
        return False
    if group and OTHER_SECTION.search(group) and not (steps and MORE_STEPS.search(group)):
        return False
    return len(re.findall(r"[^\W\d_]{2,}", text)) >= (5 if steps else 1)


def _with_groups(lines):
    """A line between two lines of one group belongs to it too."""
    for index, line in enumerate(lines):
        if line.get("group"):
            continue
        before = next((x["group"] for x in reversed(lines[:index]) if x.get("group")), None)
        after = next((x["group"] for x in lines[index + 1:] if x.get("group")), None)
        if before and before == after:
            line["group"] = before
    return lines


def _unnumbered(lines):
    return [{**line, "text": re.sub(r"^\d+[.)]\s+", "", line["text"])} for line in lines]


def _is_summary(data, texts, steps):
    """Whether the data has one line for a whole list, as in "Cheese, pasta, za'atar"."""
    return len(data) == 1 and len(texts) > 2 and not (steps and _run(key(data[0]["text"]), [key(x) for x in texts], 0))


def _settle_pair(data, visible, ours, theirs, steps):
    """The lines to keep of one match, and whether the page and its data disagree about them."""
    ours_text, theirs_text = (" ".join(x[n]["text"] for n in r) for x, r in ((data, ours), (visible, theirs)))
    same = same_words(ours_text, theirs_text)
    found = [dict(data[n]) for n in ours]
    if len(ours) == len(theirs) == 1:
        found[0]["text"], other = _choose(ours_text, theirs_text, steps)
        return found, other
    if len(theirs) > 1 and (same and steps or not same and not _left_out(ours_text, theirs_text)):
        found = [{**data[ours.start], **visible[n]} for n in theirs]
    elif not same and steps and len(theirs) == 1 and not _left_out(ours_text, theirs_text) and (
            numbers(ours_text) != numbers(theirs_text)):
        found = [{**data[ours.start], "text": theirs_text}]
    return found, not same


def differences(data, shown, *, steps):
    """What a stored conflict says line by line, from the texts of the data and those `settle` gave as shown.

    Returns the texts of the settled list, and a `Difference` for each place where the two disagree.
    """
    data, shown = ([{"text": text} for text in texts] for texts in (data, shown))
    if steps:
        data, shown = _unnumbered(data), _unnumbered(shown)
    ours_all, texts = [line["text"] for line in data], [line["text"] for line in shown]
    if not texts:  # `cards.merge` keeps such data out of the recipe.
        return [], [Difference(range(0), 0, [], [text]) for text in ours_all]
    if _is_summary(data, texts, steps):
        return texts, [Difference(range(len(texts)), 0, texts, ours_all)]
    matched = pairs(ours_all, texts)
    lines, found, done, seen = [], [], 0, 0
    for ours, theirs in [*matched, (range(len(data), len(data)), range(len(texts), len(texts)))]:
        before = len(lines)
        for n in range(done, ours.start):
            found.append(Difference(range(len(lines), len(lines) + 1), len(lines), [], [ours_all[n]]))
            lines.append(ours_all[n])
        # With nothing in common, the page's lines stand behind those of its data.
        found += [Difference(range(0), before if matched else len(lines), [texts[n]], []) for n in range(seen, theirs.start)]
        done, seen = ours.stop, theirs.stop
        if ours:
            kept, other = _settle_pair(data, shown, ours, theirs, steps)
            if other:
                found.append(Difference(range(len(lines), len(lines) + len(kept)), len(lines),
                                        [texts[n] for n in theirs], [ours_all[n] for n in ours]))
            lines += [line["text"] for line in kept]
    return lines, found


def settle(data, visible, lists, *, steps):
    """One list of lines from both. `lists` has the number of the HTML list that each visible line is in, or None."""
    if steps:
        data, visible = _unnumbered(data), _unnumbered(visible)
    ours_all, texts = [line["text"] for line in data], [line["text"] for line in visible]
    if not data:
        return Settled([dict(line) for line in visible], texts, False)
    if not visible:
        return Settled([dict(line) for line in data], [], False)
    if _is_summary(data, texts, steps):
        return Settled([dict(line) for line in visible], texts, True)
    own_groups, page_groups = ({line["group"] for line in lines if line.get("group")} for lines in (data, visible))
    # One section around the whole list, such as "Instructions", says less than the headings on the page.
    grouped = bool(own_groups) and not (len(own_groups) == 1 and len(page_groups) > 1)
    if not grouped:
        data = [{name: value for name, value in line.items() if name != "group"} for line in data]
    lines, used, done, conflict = [], set(), 0, False
    for ours, theirs in pairs(ours_all, texts):
        conflict |= ours.start > done
        lines += [dict(line) for line in data[done:ours.start]]
        done = ours.stop
        used |= set(theirs)
        found, other = _settle_pair(data, visible, ours, theirs, steps)
        conflict |= other
        for index, line in enumerate(found):
            if grouped:
                group = data[ours[min(index, len(ours) - 1)]].get("group")
            else:
                group = visible[theirs[min(index, len(theirs) - 1)]].get("group")
            line.pop("group", None)
            if group:
                line["group"] = group
        lines += found
    conflict |= done < len(data)
    lines += [dict(line) for line in data[done:]]
    if not used:
        return Settled(lines, texts, True)
    extra = set(_extra(visible, lists, used, steps))
    return Settled(lines if grouped else _with_groups(lines), [texts[n] for n in sorted(used | extra)],
                   conflict or bool(extra))


def overlap(data, visible):
    """How many lines two lists have in common, and what share that is of the shorter list."""
    left, right = ({key(line["text"]) for line in lines} - {""} for lines in (data, visible))
    return len(left & right), len(left & right) / max(1, min(len(left), len(right)))
