"""What a person should look at before an import becomes a recipe. Pure functions, and nothing here is stored.
What a chat's answer adds to that is in chat_comparison.py.

A *doubt* belongs to one place in the recipe and has its answers. A *reason to wait* is about the whole import.
The words of a page are only compared here, never followed.
"""
from collections import Counter
from difflib import SequenceMatcher
import hashlib
import re
from typing import Literal, NamedTuple

from platform_app import card_lines, line_parts, page_lines, step_details
from platform_app.cards import LABELS, STEP_LABEL
from platform_app.ingredient_parser import interpret
from platform_app.persistence import encode, uid

FIELDS = ("ingredients", "steps")
MOST_LINES = 500
Answer = Literal["page", "data", "keep", "remove", "add", "leave_out", "split"]
WORDED, HELD, LACKED = ("page", "data"), ("keep", "remove"), ("add", "leave_out")
NOT_IN_ORIGINAL = "not_in_original"  # The one rule whose doubts must be answered before a recipe is saved (U26-D2).
# Lines that no step has to name.
_ON_THE_SIDE = re.compile(r"\bfor\s+(?:garnish\w*|serving)\b|\bto\s+(?:serve|taste)\b", re.I)
_WATER = re.compile(r"(?:(?:cold|cool|chilled|iced?|warm|hot|lukewarm|tepid|boiling|boiled|simmering|filtered|tap|fresh|clean|plain|"
                    r"room|temperature)[\s-]+)*water(?:\s+to\s+cover)?", re.I)
# "All-purpose flour" is not the word "all".
_EVERYTHING = re.compile(r"(?<![\w-])all(?![\w-]|\s+purpose\b)|\bremaining\s+ingredients\b", re.I)
_WORD = re.compile(r"[^\W\d_]{2,}")
# What an amount can say beside its unit.
_MEASURE = re.compile(r"\b(?:cans?|tins?|jars?|bags?|boxe?s?|packs?|packets?|packages?|sticks?|slices?|pieces?|bunche?s?|"
                      r"heads?|handfuls?|pinche?s?|dash|dashes|sprigs?|small|medium|large|heaped|about|and|or|to)\b|\s+", re.I)
# Lines that only name what follows them.
_HEADING = re.compile(
    r"(?:(?:recipe|cook['’]?s|chef['’]?s|baker['’]?s)\s+)?(?:notes?|tips?|nutrition(?:al)?(?:\s+(?:facts|information|info|values?))?(?:\s*\(.*\))?|"
    r"equipment|tools|storage|substitutions?|variations?|faqs?|comments?|reviews?|ingredients?|directions?|instructions?|method|"
    r"preparation)|(?:for\s+)?(?:dough|topping|filling|sauce|icing|frosting|glaze|marinade|dressing|garnish|crust|batter)s?|"
    r"(?:to|for)\s+(?:serve|serving|garnish|decorate)|step\s+\d+\s*(?:/|of)\s*\d+|for\s+the(?:\s+[^\W\d_]+){1,3}", re.I)


# "3-4 hours." is the end of the step before it.
_ONLY_A_TIME = re.compile(r"\W*\d[\d\s/.,–-]*[^\W\d_]+\W*")
# "0 as needed oil" has the number of a site that has no amount.
_NOTHING = re.compile(r"\W*0(?:[.,]0+)?(?![\d.,/⁄])")
# "Looking for more soups?" is the title of something else and no step, and "To make the icing" that of the next ones.
_LEADS_ON = re.compile(r"[^.!?]+\?\s*|to\s+make\s+the(?:\s+[^\W\d_]+){1,3}\W*", re.I)


# "For a softer bun, click here" sends the cook to another page.
_POINTS = re.compile(r"\b(?:go|click|tap|find\s+(?:it|them|one)|get\s+(?:it|them|one)|see)\s+here\b(?!\s+and\s+there)", re.I)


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
    found = differing(original, candidate)
    found += _checked(original, checked, found)
    typed = _typed_in(found, original, original, draft)
    found = [doubt for n, doubt in enumerate(found) if n not in typed and _unchanged(doubt, original, draft)]
    return in_order(found + of_lines(draft), original, draft)


def of_lines(draft):
    """The doubts that depend only on the lines of a recipe."""
    return _unused(draft) + _several_foods(draft)


def in_order(found, original, draft):
    """The doubts in the order of the lines of the draft, each with an ID of its own."""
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


def _unchanged(doubt, original, draft):
    before, now = ({line["id"]: line["text"] for line in document[doubt.field]} for document in (original, draft))
    return all(now.get(identity) == before[identity] for identity in doubt.lines)


def _typed_in(found, original, before, now):
    """Which of these doubts are about a missing line that a person typed in between two documents, by place.

    One typed line settles one doubt: that at its own place, or else the first with its words.
    """
    typed = set()
    for field in FIELDS:
        kept = {line["id"] for line in before[field]}
        texts = Counter(_said_key(line["text"]) for line in before[field])
        new = Counter(_said_key(line["text"]) for line in now[field]) - texts
        behind, last = set(), None
        for line in now[field]:
            if line["id"] in kept:
                last = line["id"]
            else:
                behind.add((_said_key(line["text"]), last))
        here = {line["id"] for line in now[field]} & kept
        missing = [n for n, doubt in enumerate(found) if doubt.field == field and not doubt.lines]
        for n in sorted(missing, key=lambda n: (_said_key(_missing_words(found[n])),
                                                _still_there(found[n], original, here)) not in behind):
            words = _said_key(_missing_words(found[n]))
            if new[words] > 0:
                new[words] -= 1
                typed.add(n)
    return typed


def _said_key(text):
    """What a line says. “1.5 cups” and “15 cups” have the same letters and digits, and other numbers."""
    return card_lines.key(text), tuple(card_lines.numbers(text))


def named(document):
    """The document with an ID for each line, so that a doubt can name it.

    A line gets it from its own words, because the text can change while a person edits the recipe of an older one.
    """
    result, seen = dict(document), Counter()
    for field in FIELDS:
        result[field] = []
        for line in document[field]:
            identity = "temp:" + hashlib.sha256(f"{field}\n{line['text']}".encode()).hexdigest()[:32]
            seen[identity] += 1
            result[field].append({"id": identity if seen[identity] == 1 else f"{identity}-{seen[identity]}", **line})
    return result


def differing(original, candidate):
    """One doubt for each place where the page and its data disagree. The evidence has only the two whole lists."""
    found = []
    for conflict in (candidate or {}).get("conflicts") or []:
        field = conflict["field"]
        lines = original[field]
        texts, places = card_lines.differences(conflict["structured"], conflict["visible"], steps=field == "steps")
        # The draft has a text that is too long for one line as several.
        parts = [(n, part) for n, text in enumerate(texts) for part in card_lines.fitting(text)]
        found_at = _aligned([part for _, part in parts], [line["text"] for line in lines])
        at = {}
        for place, (n, _) in enumerate(parts):
            if place in found_at:
                at.setdefault(n, []).append(found_at[place])
        for each in places:
            ids = tuple(lines[own]["id"] for n in each.places for own in at.get(n, ()))
            before = next((lines[at[n][-1]]["id"] for n in range(each.after - 1, -1, -1) if n in at), None)
            if not ids:
                found += _missing("texts_differ", field, before, each.page, each.data)
                continue
            answers = WORDED if each.page and each.data else HELD
            found.append(Doubt("texts_differ", field, ids, before, tuple(each.page) or None, tuple(each.data) or None, answers))
    return found


def _missing(rule, field, after, page, data):
    """The doubts about text that the draft lacks: one for each line that it makes, so that each can be added and saved."""
    return [Doubt(rule, field, (), after, (line,) if page else None, None if page else (line,), LACKED)
            for line in card_lines.fitting(" ".join(page or data))]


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
        # The check can quote the last line of a recipe that a chat wrote.
        theirs = [line["text"] for line in (checked or {}).get(field, []) if card_lines.key(line["text"]) != "endofrecipe"]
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
            if n in others:
                continue
            before = max((at for place, at in places.items() if place < n), default=None)
            after = None if before is None else original[field][before]["id"]
            found += [doubt for doubt in _missing("local_check", field, after, (text,), None) if not any(
                not other.lines and other.field == field and card_lines.same_words(_missing_words(doubt), _missing_words(other))
                for other in known)]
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


def reasons(draft, evidence, media_type, *, earlier, left_out=None):
    """Why an import waits for a person whatever its lines say. `earlier` is whether this source was imported before.
    Pass `left_out` if `left_out_lines` was called already."""
    chosen = _chosen(evidence)
    if left_out is None:
        left_out = left_out_lines(evidence, media_type)
    look = next((code for name, code in (("regeneration", "regeneration"), ("refresh_of", "refresh"),
                                         ("recheck_of", "recheck")) if evidence.get(name)), None)
    lines = reason_lines(draft, evidence, media_type)
    found = {
        "several_recipes": len(evidence.get("candidates") or []) > 1 or bool(chosen.get("two_recipes")) or (media_type == "text/plain" and _starts_again(evidence)),
        "title_missing": draft["title"].strip().casefold() == "untitled import" or (
            media_type == "text/plain" and _named_after_a_line(draft, evidence)),
        "ingredients_missing": not draft["ingredients"],
        "steps_missing": not draft["steps"],
        look: look is not None,
        "imported_before": earlier,
        "lines_cut": any(len(chosen.get("document", draft)[field]) >= MOST_LINES for field in FIELDS),
        "lines_left_out": bool(left_out) or bool(chosen.get("lines_missing")),
        "no_page_data": media_type == "text/html" and not chosen.get("structured_source"),
        "no_amounts": bool(draft["ingredients"]) and not any(card_lines.numbers(line["text"]) for line in draft["ingredients"]),
        "written_by_chat": bool(evidence.get("written_by_chat")),
        **{code: code in lines for code in LINE_REASONS},
    }
    return [code for code, holds in found.items() if holds]


LINE_REASONS = ("line_without_words", "heading_as_line", "tools_among_ingredients", "numbers_before_steps", "steps_run_together",
                "repeated_lines")


def reason_lines(draft, evidence, media_type):
    """The IDs of the lines behind each reason that is about lines of the draft, in their order. A reason that does not
    hold is not in it."""
    chosen = _chosen(evidence)
    page = media_type == "text/html"  # Pasted text is read as before.
    ingredients, steps = draft["ingredients"], draft["steps"]
    groups = {group["id"]: group["title"] for group in draft.get("ingredient_groups") or []}

    def wordless(line, field):
        text = line["text"]
        if not _WORD.search(text):
            return True
        if field == "steps":
            return page and bool(_ONLY_A_TIME.fullmatch(text))
        return _only_an_amount(text) or page and bool(_NOTHING.match(text))

    def heading(line, field):
        text = line["text"]
        return _is_heading(text) or page and bool(field == "steps" and _LEADS_ON.fullmatch(text) or _POINTS.search(text))

    def tool(line):
        # A draft that is not saved yet has the name of the section on the line.
        section = groups.get(line.get("group"), line.get("group"))
        return bool(section and page_lines.names_tools(section)) or card_lines.key(line["text"]) in (chosen.get("perhaps_tools") or ())
    every = [(line, field) for field in FIELDS for line in draft[field]]
    numbered = page and page_lines.perhaps_numbered(steps, [line["text"] for line in ingredients])
    found = {
        "line_without_words": [line for line, field in every if wordless(line, field)],
        "heading_as_line": [line for line, field in every if heading(line, field)],
        "tools_among_ingredients": [line for line in ingredients if page and tool(line)],
        "numbers_before_steps": page_lines.numbered(steps) if numbered else [],
        "steps_run_together": steps if chosen.get("steps_run_together") and len(steps) == 1 else [],
        "repeated_lines": [line for field in FIELDS if len(again := _repeats(draft[field])) > 1 for line in again],
    }
    return {code: [line.get("id") for line in found[code]] for code in LINE_REASONS if found[code]}


def _named_after_a_line(draft, evidence):
    """Whether pasted text started with "Ingredients", so that its first line became the name."""
    first, second = [span["text"] for span in [*(evidence.get("spans") or [])[:2], {"text": ""}, {"text": ""}]][:2]
    return first.lower().strip(" :") in LABELS and draft["title"] == second


def _starts_again(evidence):
    """Whether pasted text has another "Ingredients" behind its steps."""
    labels = [LABELS.get(span["text"].lower().strip(" :")) for span in evidence.get("spans") or []]
    return "steps" in labels and "ingredients" in labels[labels.index("steps"):]


def _chosen(evidence):
    """The recipe of the page that the import is of. Pasted text has none."""
    candidates = evidence.get("candidates") or []
    return candidates[evidence.get("selected", 0)] if candidates else {}


def left_out_lines(evidence, media_type):
    """The lines of the source that the recipe lacks, each once and in the order of the source. A page can also lack
    lines that nobody can name, which `lines_missing` says."""
    spans = {span["locator"]: span for span in evidence.get("spans") or []}
    if media_type == "text/plain":
        return list(dict.fromkeys(spans[at]["text"] for at in evidence.get("unassigned") or []))
    return _listed_beside(_chosen(evidence), spans)


def _listed_beside(chosen, spans):
    """The lines that the page lists beside those of the recipe and that are in neither the recipe nor a doubt.

    Text behind the last list does not count: on all pages measured it was a note or a button.
    """
    between = _between_lists(chosen, spans)
    if not chosen.get("structured_source"):
        return list(dict.fromkeys(text for _, text in between))  # It waits for that.
    group, visible = None, {field: [] for field in FIELDS}
    for place, entry in enumerate(chosen.get("locators") or []):
        span = spans.get(entry["locator"], {"kind": None, "text": ""})
        if entry.get("role") in ("around", "beside"):
            continue  # The reader knows that it is a button, a kitchen tool or the like, or it is in `between`.
        if entry.get("role") == "line":
            visible[entry["field"]].append((place, span["text"], group, span["kind"]))
        else:
            group = span["text"] if entry.get("role") in ("group", "name") else None
    # A page can list its recipe twice.
    known = {(field, card_lines.key(line["text"])) for field in FIELDS for line in chosen["document"][field]}
    known |= {(conflict["field"], card_lines.key(text)) for conflict in chosen.get("conflicts") or [] for text in conflict["visible"]}
    more = between
    for field, found in visible.items():
        steps = field == "steps"
        beside = card_lines.beside([line["text"] for line in chosen["document"][field]], [text for _, text, _, _ in found], steps=steps)
        for place, text, heading, kind in (found[n] for n in beside):
            words = re.sub(r"^\d+[.)]\s+", "", text) if steps else text
            own = field, card_lines.key(words)
            if kind == "item" and own not in known and card_lines.may_belong(text, heading, steps=steps):
                known.add(own)
                more.append((place, words))
    return list(dict.fromkeys(words for _, words in sorted(more)))


def _between_lists(chosen, spans):
    """The texts before and between the lists of a field that the recipe does not have, each with its place among the locators."""
    known = {(field, card_lines.key(text)) for field in FIELDS for line in chosen["document"][field] for text in (line["text"], line.get("group") or "")}
    known |= {(conflict["field"], card_lines.key(text)) for conflict in chosen.get("conflicts") or [] for text in conflict["visible"]}
    lines = {field: [card_lines.key(line["text"]) for line in chosen["document"][field]] for field in FIELDS}

    def said(field, own, text):
        """Whether a line has this text. A page can also print its ingredients, or parts of them, between the steps."""
        return own in lines["steps"] or own in lines["ingredients"] or (
            field == "steps" and len(card_lines.wording(text)) > 1 and any(own in line for line in lines["ingredients"]))
    # Where the page has data, the reader looked whether a text between two lists can be a line. The name of a part
    # that no line has as its section is always one that is lost. An import from before has neither role.
    roles = ("name",) if chosen.get("structured_source") and not chosen.get("lines_missing") else ("name", "beside")
    found = [(place, entry["field"], entry["role"], spans[entry["locator"]]["text"]) for place, entry in enumerate(chosen.get("locators") or [])
             if entry.get("role") in roles and entry["locator"] in spans]
    return [(place, text) for place, field, role, text in found if (field, own := card_lines.key(text)) not in known
            and not (role == "beside" and said(field, own, text)) and not page_lines.surely_no_line(text)]


def _only_an_amount(text):
    """Whether an ingredient names no food, as in "2 cups" when its flour is on the next line."""
    return bool(card_lines.numbers(text)) and not _MEASURE.sub("", " ".join(card_lines.wording(text)))


def _is_heading(text):
    return bool(_WORD.search(text)) and (
        text.rstrip().endswith(":") or bool(STEP_LABEL.fullmatch(text) or _HEADING.fullmatch(text.strip(" *#-–—."))))


def _repeats(lines):
    """The lines that say what a line before them in their section says."""
    seen, again = set(), []
    for line in lines:
        said = line.get("group"), _said_key(line["text"])
        if said in seen:
            again.append(line)
        seen.add(said)
    return again


def held(found, original, draft, document):
    """Which of these doubts about `draft` a document that a person made of it did not settle."""
    typed = _typed_in(found, original, draft, document)
    from_lines = {doubt.identity for doubt in of_lines(document)}
    return [doubt for n, doubt in enumerate(found) if n not in typed and (
        doubt.identity in from_lines if doubt.rule in ("no_step_uses", "two_foods") else _unchanged(doubt, draft, document))]


def doubt_lines(document):
    """The lines behind each kind of doubt that depends only on the recipe itself, by their IDs."""
    found = {"no_step_uses": _unused(document), "two_foods": _several_foods(document)}
    return {rule: [line for doubt in doubts for line in doubt.lines] for rule, doubts in found.items()}


def split_lines(found, draft):
    """The lines that each line with several foods can be split into, by the ID of its doubt, or None."""
    texts = {line["id"]: line["text"] for line in draft["ingredients"]}
    return {doubt.identity: line_parts.separate(texts[doubt.lines[0]]) for doubt in found if doubt.rule == "two_foods"}


def with_open_doubts(document, original, draft, open_doubts, added):
    """The recipe to save when some doubts about `draft` were left open and `document` is what a person made of it.

    An ingredient in doubt is marked, and a step in doubt gets the words of the page. A line that the draft lacks goes
    in, unless only the data has that step. A line that the person changed or removed is no longer in doubt. `added` are
    the doubts about missing lines that were answered with their addition.
    """
    result = {**document, **{field: [dict(line) for line in document[field]] for field in FIELDS}}
    texts = {line["id"]: line["text"] for field in FIELDS for line in draft[field]}
    # A line that the person typed in already is not missing.
    typed = _typed_in([*added, *open_doubts], original, draft, document)
    behind = {}
    for n, doubt in enumerate(open_doubts, len(added)):
        if not doubt.lines and n not in typed and (doubt.field == "ingredients" or doubt.page):
            _put_back(result[doubt.field], doubt, original, behind)
    for doubt in open_doubts:
        lines = result[doubt.field]
        own = [line for line in lines if line["id"] in doubt.lines]
        if not own or {line["id"]: line["text"] for line in own} != {identity: texts[identity] for identity in doubt.lines}:
            continue
        if doubt.field == "ingredients":
            for line in own:
                line["unresolved"] = True
            continue
        page = [part for text in doubt.page or () for part in card_lines.fitting(text)]
        if page and sorted(line["text"] for line in own) != sorted(page):
            shown_lines = [{**own[0], "id": uid() if n else own[0]["id"], "text": text} for n, text in enumerate(page)]
            result[doubt.field] = [new for line in lines for new in (
                shown_lines if line is own[0] else [] if line["id"] in doubt.lines else [line])]
    return result


def _missing_words(doubt):
    return " ".join(doubt.page or doubt.data)


def _put_back(lines, doubt, original, behind):
    """Add a missing line after the line it follows, behind those already added there."""
    here = {line["id"]: n for n, line in enumerate(lines)}
    after = _still_there(doubt, original, here)
    at = here[behind.get((doubt.field, after), after)] + 1 if (doubt.field, after) in behind or after else 0
    line = {"id": uid(), "text": _missing_words(doubt), "group": lines[here[after]]["group"] if after else None,
            **({"unresolved": True} if doubt.field == "ingredients" else {"optional": False})}
    behind[doubt.field, after] = line["id"]
    lines.insert(at, line)
