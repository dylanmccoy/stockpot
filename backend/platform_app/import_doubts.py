"""What a person should look at before an import becomes a recipe. Pure functions, and nothing here is stored.

A *doubt* belongs to one place in the recipe and has its answers. A *reason to wait* is about the whole import.
The words of a page are only compared here, never followed.
"""
from collections import Counter
from difflib import SequenceMatcher
import hashlib
import re
from typing import Literal, NamedTuple

from platform_app import card_lines, step_details
from platform_app.cards import LABELS
from platform_app.ingredient_parser import interpret
from platform_app.persistence import encode, uid

FIELDS = ("ingredients", "steps")
MOST_LINES = 500
Answer = Literal["page", "data", "keep", "remove", "add", "leave_out", "split"]
WORDED, HELD, LACKED = ("page", "data"), ("keep", "remove"), ("add", "leave_out")
# Lines that no step has to name.
_ON_THE_SIDE = re.compile(r"\bfor\s+(?:garnish\w*|serving)\b|\bto\s+(?:serve|taste)\b", re.I)
_WATER = re.compile(r"(?:(?:cold|cool|chilled|iced?|warm|hot|lukewarm|tepid|boiling|boiled|simmering|filtered|tap|fresh|clean|plain|"
                    r"room|temperature)[\s-]+)*water(?:\s+to\s+cover)?", re.I)
# "All-purpose flour" is not the word "all".
_EVERYTHING = re.compile(r"(?<![\w-])all(?![\w-]|\s+purpose\b)|\bremaining\s+ingredients\b", re.I)
_WORD = re.compile(r"[^\W\d_]{2}")


class Doubt(NamedTuple):
    rule: str
    field: str
    lines: tuple  # The IDs of its lines. Empty when the draft lacks the line.
    after: str | None  # The line that a missing one follows.
    page: tuple | None
    data: tuple | None
    answers: tuple
    about: tuple = ()  # What else tells it from another doubt of the same rule.

    @property
    def identity(self):
        value = [self.rule, self.field, self.lines, None if self.lines else self.after, self.page, self.data, self.about]
        return hashlib.sha256(encode(value).encode()).hexdigest()[:32]


def doubts(original, draft, candidate, checked):
    """The doubts about a draft, in the order of its lines.

    `original` is the draft as it was read, `candidate` its recipe in the evidence and `checked` the recipe that the
    latest finished local AI check found, or None. What a person changed since in those lines is no longer in doubt.
    """
    found = _differing(original, candidate)
    found += _checked(original, checked, found)
    found = [doubt for doubt in found if _stands(doubt, original, draft)] + _unused(draft) + _several_foods(draft)
    places = {line["id"]: n for field in FIELDS for n, line in enumerate(draft[field])}

    def place(doubt):
        after = _still_there(doubt, original, places)
        at = places[doubt.lines[0]] if doubt.lines else places[after] + 0.5 if after else -1
        return FIELDS.index(doubt.field), at
    return _distinct(sorted(found, key=place))


def shown(found, original, draft):
    """The doubts as the API gives them."""
    here = {line["id"] for field in FIELDS for line in draft[field]}
    return [{"id": doubt.identity, "rule": doubt.rule, "field": doubt.field,
             "line_id": doubt.lines[0] if doubt.lines else None, "more_line_ids": list(doubt.lines[1:]),
             "after_line_id": None if doubt.lines else _still_there(doubt, original, here),
             "page_text": doubt.page and " ".join(doubt.page), "data_text": doubt.data and " ".join(doubt.data),
             "answers": list(doubt.answers)} for doubt in found]


def _distinct(found):
    """Two missing lines with the same words at the same place get two IDs."""
    seen = Counter()
    result = []
    for doubt in found:
        same = seen[doubt.identity]
        seen[doubt.identity] += 1
        result.append(doubt._replace(about=(*doubt.about, same)) if same else doubt)
    return result


def _still_there(doubt, original, here):
    """The line that a missing one follows, or the nearest one before it that was kept."""
    ids = [line["id"] for line in original[doubt.field]]
    before = ids[:ids.index(doubt.after) + 1] if doubt.after in ids else []
    return next((identity for identity in reversed(before) if identity in here), None)


def _count(document, field, words):
    return sum(card_lines.same_words(words, line["text"]) for line in document[field])


def _stands(doubt, original, draft):
    if doubt.lines:
        before, now = ({line["id"]: line["text"] for line in document[doubt.field]} for document in (original, draft))
        return all(now.get(identity) == before[identity] for identity in doubt.lines)
    words = " ".join(doubt.page or doubt.data)
    return _count(draft, doubt.field, words) <= _count(original, doubt.field, words)


def _differing(original, candidate):
    """One doubt for each place where the page and its data disagree. The evidence has only the two whole lists."""
    found = []
    for conflict in (candidate or {}).get("conflicts") or []:
        field = conflict["field"]
        lines = original[field]
        texts, places = card_lines.differences(conflict["structured"], conflict["visible"], steps=field == "steps")
        at = _aligned(texts, [line["text"] for line in lines])
        for each in places:
            ids = tuple(lines[at[n]]["id"] for n in each.places if n in at)
            before = next((lines[at[n]]["id"] for n in range(each.after - 1, -1, -1) if n in at), None)
            answers = LACKED if not ids else WORDED if each.page and each.data else HELD
            found.append(Doubt("texts_differ", field, ids, before, tuple(each.page) or None, tuple(each.data) or None, answers))
    return found


def _aligned(texts, lines):
    """Where each text is among the lines of the draft, by place. A draft holds no more than 500 lines."""
    if texts == lines:
        return {n: n for n in range(len(texts))}
    blocks = SequenceMatcher(None, texts, lines, autojunk=False).get_matching_blocks()
    return {block.a + n: block.b + n for block in blocks for n in range(block.size)}


def _checked(original, checked, known):
    """One doubt for each line that only the draft or only the local AI check has.

    A part in which the check found nothing says nothing about the draft. The check quotes the page, so the words of
    its lines, and of those it left out, are the page's text.
    """
    found = []
    for field in FIELDS:
        theirs = [line["text"] for line in (checked or {}).get(field, [])]
        lines = original[field]
        if not theirs:
            continue
        places, others = {}, set()
        for ours, matched in card_lines.pairs([line["text"] for line in lines], theirs):
            others |= set(matched)
            places.update({n: ours[-1] for n in matched})
            lines = [None if n in ours else line for n, line in enumerate(lines)]
        for line in filter(None, lines):
            if not any(line["id"] in doubt.lines for doubt in known):
                found.append(Doubt("local_check", field, (line["id"],), None, (line["text"],), None, HELD))
        for n, text in enumerate(theirs):
            if n in others or any(not doubt.lines and doubt.field == field and card_lines.same_words(
                    text, " ".join(doubt.page or doubt.data)) for doubt in known):
                continue
            before = max((at for place, at in places.items() if place < n), default=None)
            after = None if before is None else original[field][before]["id"]
            found.append(Doubt("local_check", field, (), after, (text,), None, LACKED))
    return found


def recipe_checked(result, evidence):
    """The recipe in an answer of the local AI check that is the import's own, or None. An answer may hold the
    page's other recipes too."""
    candidates = evidence.get("candidates") or []
    if not result or not candidates:
        return None

    def keys(document):
        return {(field, card_lines.key(line["text"])) for field in FIELDS for line in document.get(field, [])}
    place = evidence.get("selected", 0)
    own = keys(candidates[place]["document"])
    others = set().union(*(keys(each["document"]) for n, each in enumerate(candidates) if n != place)) - own
    if not result["recipes"]:
        return None
    found = max(result["recipes"], key=lambda recipe: len(keys(recipe) & own))
    # With several recipes on either side, one that shares no line is another one.
    if not keys(found) & own and len(candidates) + len(result["recipes"]) > 2:
        return None
    return {field: [line for line in found[field] if (field, card_lines.key(line["text"])) not in others] for field in FIELDS}


def _unused(draft):
    if any(_EVERYTHING.search(step["text"]) for step in draft["steps"]):
        return []
    # An import without steps waits for that, and not once more for each of its ingredients.
    used = step_details.uses(draft) if draft["steps"] else {}
    return [Doubt("no_step_uses", "ingredients", (line["id"],), None, None, None, ("remove", "keep"), (line["text"],))
            for line in draft["ingredients"] if used.get(line["id"]) == [] and not _ON_THE_SIDE.search(line["text"])
            and not _is_water(line["text"])]


def _is_water(text):
    foods = [choice.food for need in interpret(text).requirements for choice in need.choices]
    return bool(foods) and all(_WATER.fullmatch(food.strip()) for food in foods)


def _several_foods(draft):
    return [Doubt("two_foods", "ingredients", (line["id"],), None, None, None, ("split", "keep"), (line["text"],))
            for line in draft["ingredients"] if len(interpret(line["text"]).requirements) > 1]


def reasons(draft, evidence, media_type, *, earlier):
    """Why an import waits for a person whatever its lines say. `earlier` is whether this source was imported before."""
    candidates = evidence.get("candidates") or []
    chosen = candidates[evidence.get("selected", 0)] if candidates else {}
    look = next((code for name, code in (("regeneration", "regeneration"), ("refresh_of", "refresh"),
                                         ("recheck_of", "recheck")) if evidence.get(name)), None)
    lines = [line["text"] for field in FIELDS for line in draft[field]]
    found = {
        "several_recipes": len(candidates) > 1,
        "title_missing": draft["title"].strip().casefold() == "untitled import" or (
            media_type == "text/plain" and _named_after_a_line(draft, evidence)),
        "ingredients_missing": not draft["ingredients"],
        "steps_missing": not draft["steps"],
        look: look is not None,
        "imported_before": earlier,
        "lines_cut": any(len(chosen.get("document", draft)[field]) >= MOST_LINES for field in FIELDS),
        "lines_left_out": media_type == "text/plain" and bool(evidence.get("unassigned")),
        "no_page_data": media_type == "text/html" and not chosen.get("structured_source"),
        "no_amounts": bool(draft["ingredients"]) and not any(card_lines.numbers(line["text"]) for line in draft["ingredients"]),
        "line_without_words": not all(_WORD.search(text) for text in lines),
        "repeated_lines": any(_repeats(draft[field]) > 1 for field in FIELDS),
    }
    return [code for code, holds in found.items() if holds]


def _named_after_a_line(draft, evidence):
    """Whether pasted text started with "Ingredients", so that its first line became the name."""
    first, second = [span["text"] for span in [*(evidence.get("spans") or [])[:2], {"text": ""}, {"text": ""}]][:2]
    return first.lower().strip(" :") in LABELS and draft["title"] == second


def _repeats(lines):
    """How many lines say what another line of their section says."""
    return sum(count - 1 for count in Counter((line.get("group"), card_lines.key(line["text"])) for line in lines).values())


def with_open_doubts(document, draft, open_doubts, added):
    """The recipe to save when some doubts about `draft` were left open and `document` is what a person made of it.

    An ingredient in doubt is marked, and a step in doubt gets the words of the page. A line that the draft lacks goes
    in, unless only the data has that step. A line that the person changed or removed is no longer in doubt. `added` are
    the doubts about missing lines that were answered with their addition.
    """
    result = {**document, **{field: [dict(line) for line in document[field]] for field in FIELDS}}
    texts = {line["id"]: line["text"] for field in FIELDS for line in draft[field]}
    # The missing lines that the person typed in already, by their words.
    typed = Counter()
    for doubt in [*open_doubts, *added]:
        if not doubt.lines:
            words = _missing_words(doubt)
            typed[doubt.field, words] = _count(document, doubt.field, words) - _count(draft, doubt.field, words)
    for doubt in added:
        typed[doubt.field, _missing_words(doubt)] -= 1
    behind = {}
    for doubt in open_doubts:
        words = "" if doubt.lines else _missing_words(doubt)
        if words and typed[doubt.field, words] > 0:
            typed[doubt.field, words] -= 1
        elif words and (doubt.field == "ingredients" or doubt.page):
            _put_back(result[doubt.field], doubt, draft, behind)
    for doubt in open_doubts:
        lines = result[doubt.field]
        own = [line for line in lines if line["id"] in doubt.lines]
        if not own or {line["id"]: line["text"] for line in own} != {identity: texts[identity] for identity in doubt.lines}:
            continue
        if doubt.field == "ingredients":
            for line in own:
                line["unresolved"] = True
        elif doubt.page and [line["text"] for line in own] != list(doubt.page):
            at = lines.index(own[0])
            lines[at:at + 1] = [{**own[0], "id": uid() if n else own[0]["id"], "text": text} for n, text in enumerate(doubt.page)]
            result[doubt.field] = [line for line in lines if line["id"] not in doubt.lines[1:]]
    return result


def _missing_words(doubt):
    return " ".join(doubt.page or doubt.data)


def _put_back(lines, doubt, draft, behind):
    """Add a missing line after the line it follows, behind those already added there."""
    here = {line["id"]: n for n, line in enumerate(lines)}
    after = _still_there(doubt, draft, here)
    at = here[behind.get((doubt.field, after), after)] + 1 if (doubt.field, after) in behind or after else 0
    line = {"id": uid(), "text": _missing_words(doubt), "group": lines[here[after]]["group"] if after else None,
            **({"unresolved": True} if doubt.field == "ingredients" else {"optional": False})}
    behind[doubt.field, after] = line["id"]
    lines.insert(at, line)
