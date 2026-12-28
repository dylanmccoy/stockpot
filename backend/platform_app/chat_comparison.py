"""What a chat's answer says about an import, compared with the original. Pure functions, and nothing here is stored.

The *original* is every text of the page and every line of its data. The *recipe as it was read* is what the import had
before anyone asked a chat. An answer is a claim: a line counts as in the original only if whole texts of the original
say exactly it, so words inside a longer text, such as a comment or a hidden instruction, prove nothing.
"""
from bisect import bisect_right
from collections import Counter, defaultdict
import hashlib
from itertools import accumulate
import re
from typing import NamedTuple
import unicodedata

from platform_app import card_lines, chat_answer, import_decisions, import_doubts, kept_lines, recipe_facts
from platform_app.import_doubts import FIELDS, HELD, LACKED, NOT_IN_ORIGINAL, Doubt
from platform_app.recipes import with_empty_fields
from platform_app.text_repair import with_plain_notes

_TOKEN = re.compile(rf"{card_lines.NUMBER.pattern}|[^\W\d_]+|%|(?<=\d)[\"'″′”’]")
# Signs that change an amount, in the words that `_said` then finds. In "1 T" and "1 t" only the case tells them apart.
_AMOUNTS = ((re.compile(r"(?<![^\W\d_]|['’])T(?!\w)"), " tbsp"), (re.compile(r"(?<![^\W\d_]|['’])t(?!\w)"), " tsp"),
            (re.compile(r"(?<!\d)\.(?=\d)"), "0."), (re.compile(r"(?<=\d)\s*[/⁄]\s*(?=\d)"), "/"),
            (re.compile(r"(?<=[^\d\s])\s+[-−–](?=\d)|(?<=\()[-−–](?=\d)|(?:^|(?<=[^\d\s]))\s*[-−–](?=\d+\s*(?:°|º|deg))"), " minus "))
_NUMBERED, _LABELLED = re.compile(r"^\d{1,2}\s+"), re.compile(r"^[^:]{1,80}:\s*")
_BESIDE = re.compile(r"\s*[|·•]\s*")  # "Total time: 35 minutes | Serves 4"
# So that a hostile page cannot take minutes: places to start from, and lines to compare one line with.
MOST_STARTS, MOST_ALIKE = 200, 10
MOST_SPLIT = 12  # Lines on both sides that say the same with other line breaks.


class Compared(NamedTuple):
    document: dict
    doubts: list
    left_out: list  # The lines that the first reading left out and the answer too.
    not_used: list
    order: list  # The IDs of the steps in the order of the recipe as it was read.


def compare(view, text):
    """The recipe that an answer makes of an import, and what of it needs a look.

    `view` is the import as it is stored. The same answer always gives the same lines and doubts, so the server works
    them out again before it saves and believes no list that a request sends.
    """
    texts = text.splitlines()
    answer = chat_answer.read(texts)
    recipe, original = view["original_document"], Texts(*_sources(view))
    lines, empty = _lines(answer, recipe, original, view["evidence"])
    differing = import_doubts.differing(recipe, import_decisions.chosen(view["evidence"]))
    lines = {field: _apart(lines[field], recipe[field], differing) for field in FIELDS}
    document = import_doubts.named({"version": 1, "title": _title(view, answer), **_facts(view, answer, original),
                                    **lines})
    match = _Match(document, recipe, original)
    document = with_empty_fields(_grouped(document, recipe, match))
    unproven, nearest = _not_in_original(document, original, match)
    apart, others = _differing(recipe, differing, match, nearest)
    found = unproven + apart + _lacking(match, others, {identity for identity, _ in nearest.values()})
    left_out = [each for each in import_doubts.left_out_lines(view["evidence"], view["source"]["media_type"])
                if not match.document_says(_said(each))]
    kept = recipe_facts.stated(document)
    unused = {place for place, (field, value) in answer.fact_places.items() if kept.get(field) != value}
    return Compared(document, import_doubts.in_order(found + import_doubts.of_lines(document), document, document), left_out,
                    [" ".join(texts[place].split()) for place in sorted({*answer.ignored, *unused, *empty})],
                    match.order())


def unanswered(found, read, document):
    """The doubts about words that the original lacks, or has less often, and that still stand in a document, wherever
    that is. `read` is the document that the answer made."""
    before, now = (Counter(_said(line["text"]) for field in FIELDS for line in each[field]) for each in (read, document))
    ids = {line["id"] for field in FIELDS for line in document[field]}
    about = defaultdict(list)
    for doubt in found:
        if doubt.rule == NOT_IN_ORIGINAL:
            about[_said(doubt.about[0])].append(doubt)
    # Of lines that say the same, the one that is gone is the one that nobody asks about any more.
    waiting = {doubt.identity for said, doubts in about.items()
               for doubt in sorted(doubts, key=lambda doubt: doubt.lines[0] not in ids)[:max(now[said] - before[said] + len(doubts), 0)]}
    return [doubt for doubt in found if doubt.identity in waiting]


def out_of_order(order, document):
    """The IDs of the steps that now stand before one that they came after. `order` is what they had in the original."""
    places = {line["id"]: place for place, line in enumerate(document["steps"])}
    here = [places[identity] for identity in order if identity in places]
    return [document["steps"][place]["id"] for n, place in enumerate(here) if place < max(here[:n], default=-1)]


def _said(text):
    """The numbers and words of a text in their order, whatever its signs and the spelling of units and fractions."""
    text = with_plain_notes(chat_answer.COUNT.sub("", text.strip()))
    for sign, words in _AMOUNTS:
        text = sign.sub(words, text)
    return tuple(" ".join(found.split()) for found in _TOKEN.findall(card_lines.plain(unicodedata.normalize("NFC", text))))


class Texts:
    """Texts in their order, to find the one that says something, or some that say it one after the other.

    `times` is how often they have each. A page, its data and the recipe as it was read say the same lines, so give each
    of them as a source of its own. The one that says a line most often counts.
    """

    def __init__(self, *sources):
        self.texts = [text for texts in sources for text in texts]
        self.said = [_said(text) for text in self.texts]
        self.at, self._starts = defaultdict(list), defaultdict(list)
        self._rows: dict[tuple, list] = {}
        self._source = [n for n, texts in enumerate(sources) for _ in texts]
        self.times: Counter = Counter()
        said = iter(self.said)
        for texts in sources:
            self.times |= Counter(next(said) for _ in texts)
        for place, said in enumerate(self.said):
            if said:
                self.at[said].append(place)
                self._starts[said[0]].append(place)

    def run(self, whole):
        """The places of the first two or more texts in a row that say exactly `whole`, or none."""
        return next(iter(self.runs(whole)), range(0))

    def runs(self, whole):
        """The places of every such row, without those that begin inside the one before."""
        if whole not in self._rows:
            found: list[range] = []
            for places in self._runs(whole):
                if not found or places.start >= found[-1].stop:
                    found.append(places)
            self._rows[whole] = found
        return self._rows[whole]

    def how_often(self, whole):
        """How often one text or some in a row say exactly `whole`."""
        rows = Counter(self._source[places.start] for places in self.runs(whole))
        return max(self.times[whole], *rows.values(), 0)

    def _runs(self, whole):
        for start in self._starts.get(whole[0], ())[:MOST_STARTS] if whole else ():
            length = 0
            for end in range(start, min(start + card_lines.PARTS, len(self.said))):
                part = self.said[end]
                if not part or self._source[end] != self._source[start] or whole[length:length + len(part)] != part:
                    break
                length += len(part)
                if length == len(whole):
                    if end > start:
                        yield range(start, end + 1)
                    break


def _sources(view):
    """What the page shows, what the recipe of it says as it was read, and what its data says."""
    candidate = import_decisions.chosen(view["evidence"]) or {}
    conflicts = candidate.get("conflicts") or []
    return [[span["text"] for span in view["evidence"].get("spans") or []],
            *([line["text"] for field in FIELDS for line in document.get(field) or []]
              for document in (view["original_document"], candidate.get("document") or {})),
            *([text for conflict in conflicts for text in conflict[side]] for side in ("structured", "visible"))]


def _title(view, answer):
    """The import keeps its name. One without a name gets that of the answer."""
    draft = view["document"]
    nameless = "title_missing" in import_doubts.reasons(draft, view["evidence"], view["source"]["media_type"], earlier=False)
    return (nameless and answer.title) or draft["title"]


def _facts(view, answer, original):
    """Servings and time of the import. Where it has none, those of the answer that the original says too."""
    short = [text for text in original.texts if len(text) < 200]
    texts = [*short, *(part for text in short for part in _BESIDE.split(text)),
             *(f"{one} {two}" for one, two in zip(original.texts, original.texts[1:]) if len(one) + len(two) < 200)]
    known = {recipe_facts.in_line(text) for text in texts}
    return {**{field: value for field, value in answer.facts.items() if (field, value) in known},
            **recipe_facts.stated(view["document"])}


def _titles(recipe):
    """The names of the sections of a recipe, by their IDs."""
    return {group["id"]: group["title"] for groups in kept_lines.LINES.values() for group in recipe.get(groups) or []}


def _lines(answer, recipe, original, evidence):
    """The lines of an answer, each with the section that a line above it names. Also gives the places of the names
    without a line below them, which nothing in the recipe shows."""
    titles = {_said(title) for title in _titles(recipe).values()}
    headings = titles | {_said(span["text"]) for span in evidence.get("spans") or []
                         if span["kind"] == "heading" or span["text"].endswith(":")}
    # What the recipe has as a line is one, also with a colon. A page can have the name of a section among its ingredients.
    own = {_said(line["text"]) for field in FIELDS for line in recipe[field]
           if field == "steps" or not line["text"].rstrip().endswith(":")} - titles
    lines, empty = {}, []
    for field in FIELDS:
        section, used, lines[field] = None, False, []
        for row in getattr(answer, field):
            name = row.text.strip(" :")
            said = _said(name)
            if len(name) <= 300 and said not in own and (row.leads and said in original.at or row.dressed and said in headings):
                empty += [section.place] if section and not used else []
                section, used = row._replace(text=name), False
            else:
                lines[field].append({"text": row.text, "group": section and section.text})
                used = True
        empty += [section.place] if section and not used else []
    return lines, empty


def proven(document, original, matched=(), used=()):
    """The IDs of the lines that whole texts say: one, or some in a row. Lines in a row can also make up one text, such
    as the steps of one paragraph. A text proves as many lines as there are of it. `matched` are lines that are proven
    already, and `used` the texts that did that."""
    lines = {field: Texts([line["text"] for line in document[field]]) for field in FIELDS}
    found = set(matched)
    used = Counter(used) | Counter(said for field, now in lines.items() for line, said in zip(document[field], now.said)
                                   if line["id"] in found)

    def left(field):
        return ((line["id"], said) for line, said in zip(document[field], lines[field].said) if line["id"] not in found)
    # Some lines can say one text. A paragraph can also say once more what the lines above it say, so it proves no copies.
    for field, now in lines.items():
        for whole, often in original.times.items():
            for places in now.runs(whole):
                here = Counter(now.said[place] for place in places)
                fresh = [(identity, said) for identity, said in ((document[field][place]["id"], now.said[place]) for place in places)
                         if identity not in found]
                if not fresh or used[whole] >= often:
                    continue
                used[whole] += 1
                for identity, said in fresh:
                    if used[said] < max(original.how_often(said), here[said]):
                        used[said] += 1
                        found.add(identity)
    for field in FIELDS:
        for identity, said in left(field):
            if used[said] < original.times[said]:
                used[said] += 1
                found.add(identity)
    for field in FIELDS:
        for identity, said in left(field):
            row = Counter(original.said[place] for place in original.run(said))
            if row and used[said] < original.how_often(said) and all(used[each] + n <= original.times[each] for each, n in row.items()):
                used.update([said, *row.elements()])
                found.add(identity)
    return found


def _aligned(ours, theirs):
    """The parts of two lists that say the same in the same order, as places in both. A part is as short as it can be: one
    line on each side, or one that the other side splits. Of all ways this one keeps the most words."""
    best = [[0] * (len(theirs) + 1) for _ in range(len(ours) + 1)]
    ends = {}
    for i in reversed(range(len(ours))):
        for j in reversed(range(len(theirs))):
            best[i][j] = max(best[i + 1][j], best[i][j + 1])
            if ours[i] and theirs[j] and ours[i][0] == theirs[j][0] and (end := _same_part(ours, i, theirs, j)):
                words = sum(map(len, ours[i:end[0]])) + best[end[0]][end[1]]
                if words >= best[i][j]:
                    best[i][j], ends[i, j] = words, end
    i = j = 0
    while i < len(ours) and j < len(theirs):
        if (i, j) in ends:
            end = ends[i, j]
            yield range(i, end[0]), range(j, end[1])
            i, j = end
        elif best[i + 1][j] >= best[i][j + 1]:
            i += 1
        else:
            j += 1


def _same_part(ours, i, theirs, j):
    """Where the shortest part ends that starts at these two lines and says the same in both lists, or None."""
    ends, words, other = [i + 1, j + 1], list(ours[i]), list(theirs[j])
    while words != other:
        shorter, longer = sorted((words, other), key=len)
        if longer[:len(shorter)] != shorter or len(shorter) == len(longer):
            return None
        side, lines = (0, ours) if shorter is words else (1, theirs)
        if ends[side] == len(lines) or not lines[ends[side]] or ends[0] - i + ends[1] - j > MOST_SPLIT:
            return None
        shorter += lines[ends[side]]
        ends[side] += 1
    return tuple(ends)


class _Match:
    """Which lines of the document the original has, and which of them each line of the recipe as it was read became."""

    def __init__(self, document, recipe, original):
        self.recipe = {field: recipe[field] for field in FIELDS}
        self.lines = {field: document[field] for field in FIELDS}
        self.now = {field: Texts([line["text"] for line in document[field]]) for field in FIELDS}
        self.sections = {_said(line["group"]) for field in FIELDS for line in document[field] if line["group"]}
        self.became: dict[str, list] = {}  # By the ID of a line of the recipe as it was read. A section name became no line.
        used = self._match(recipe)
        self.proven = proven(document, original, {identity for ids in self.became.values() for identity in ids}, used)
        self._without_labels(recipe["steps"], self.lines["steps"])
        for field in FIELDS:
            for line in recipe[field]:
                if _said(line["text"]) in self.sections:
                    self.became.setdefault(line["id"], [])

    def _run(self, said, first=FIELDS[0]):
        for field in sorted(FIELDS, key=lambda field: field != first):
            if places := self.now[field].run(said):
                return [self.lines[field][place]["id"] for place in places]
        return []

    def lines_that_say(self, said, field):
        """The IDs of the one line or the run of lines that say this, or none."""
        for each in sorted(FIELDS, key=lambda each: each != field):
            if places := self.now[each].at.get(said):
                return [self.lines[each][places[0]]["id"]]
        return self._run(said, field)

    def behind(self, field, identity):
        """The line of the document that stands where this line of the recipe stood, or where the nearest before it did."""
        ids = [line["id"] for line in self.recipe[field]]
        here = {line["id"] for line in self.lines[field]}
        before = ids[:ids.index(identity) + 1] if identity in ids else []
        return next((own for each in reversed(before) for own in reversed(self.became.get(each, ())) if own in here), None)

    def document_says(self, said):
        return said in self.sections or any(said in now.at for now in self.now.values()) or bool(self._run(said))

    def order(self):
        steps = {line["id"] for line in self.lines["steps"]}
        return [ids[0] for line in self.recipe["steps"] if (ids := self.became.get(line["id"])) and ids[0] in steps]

    def _match(self, recipe):
        """Gives each line of the recipe lines of its own, or one that is lost would have no name. What says the same in
        the same order comes first, and then what the answer moved. Returns the texts that found their lines."""
        before = {field: Texts([line["text"] for line in recipe[field]]) for field in FIELDS}
        used: set[str] = set()

        def pair(own, places, field, theirs):
            """Each line gets those that have some of its words."""
            ids = [self.lines[field][place]["id"] for place in theirs]
            used.update(ids)
            ends = [*accumulate(len(self.now[field].said[place]) for place in theirs)]
            start = 0
            for place in places:
                end = start + len(before[own].said[place])
                self.became[recipe[own][place]["id"]] = [
                    identity for identity, last, words in zip(ids, ends, map(len, (self.now[field].said[n] for n in theirs)))
                    if last > start and last - words < end]
                start = end

        def is_free(own, places, field, theirs):
            return not any(recipe[own][place]["id"] in self.became for place in places) and used.isdisjoint(
                self.lines[field][place]["id"] for place in theirs)
        for field in FIELDS:
            for places, theirs in _aligned(before[field].said, self.now[field].said):
                pair(field, places, field, theirs)
        for other in (False, True):
            for own in FIELDS:
                field = FIELDS[(FIELDS.index(own) + other) % 2]
                ours, now = before[own], self.now[field]
                # The longest first, because their parts can say the same as another line. The answer splits, joins or keeps.
                found = [(range(place, place + 1), theirs) for place, said in enumerate(ours.said) for theirs in now.runs(said)]
                found += [(places, range(place, place + 1)) for place, said in enumerate(now.said) for places in ours.runs(said)]
                found += [(range(place, place + 1), range(same, same + 1)) for place, said in enumerate(ours.said) for same in now.at.get(said, ())]
                for places, theirs in found:
                    if is_free(own, places, field, theirs):
                        pair(own, places, field, theirs)
        return [said for field in FIELDS for line, said in zip(recipe[field], before[field].said) if line["id"] in self.became]

    def _without_labels(self, before, lines):
        """A page can name or number a step, as in "Sauce: stir well", and its data has only the step."""
        used = {identity for ids in self.became.values() for identity in ids}
        free = [line for line in lines if line["id"] in self.proven and line["id"] not in used]
        by_words = defaultdict(list)
        for place, line in enumerate(free):
            for said in _unlabelled(line["text"]):
                by_words[said].append((place, line["id"]))
        for line in before:
            if line["id"] not in self.became:
                same = [(place, identity) for said in _unlabelled(line["text"]) for place, identity in by_words[said]
                        if identity not in used]
                if same:  # The first one, so that the same answer always gives the same recipe.
                    self.became[line["id"]] = [min(same)[1]]
                    used.add(min(same)[1])


def _unlabelled(text):
    return {_said(text), _said(_NUMBERED.sub("", text)), _said(_LABELLED.sub("", text))} - {()}


def _grouped(document, recipe, match):
    """The document with its sections. A line that the recipe had before keeps its own."""
    titles = _titles(recipe)
    before = {identity: titles[line["group"]] for field in FIELDS for line in recipe[field] if line.get("group") in titles
              for identity in match.became.get(line["id"], ())}
    result = dict(document)
    for field, groups in kept_lines.LINES.items():
        names = [before.get(line["id"]) or line["group"] for line in document[field]]
        ids = {name: "temp:" + hashlib.sha256(f"{groups}\n{name}".encode()).hexdigest()[:32] for name in names if name}
        result[groups] = [{"id": identity, "title": name} for name, identity in ids.items()]
        flag = "unresolved" if field == "ingredients" else "optional"
        result[field] = [{**line, "group": ids.get(name), flag: False} for line, name in zip(document[field], names)]
    return result


def _not_in_original(document, original, match):
    """One doubt for each line that the original does not have. Beside it the line of the original that it may be meant
    to be: one that no other line is. Also gives these by the ID of their line."""
    taken = {said for now in match.now.values() for said in now.at} | match.sections
    unread = _Alike([(None, text) for text, said in zip(original.texts, original.said) if said and said not in taken])
    before = {field: _Alike([(line["id"], line["text"]) for line in lines if line["id"] not in match.became])
              for field, lines in match.recipe.items()}
    found, nearest = [], {}
    there = {_said(line["text"]) for field in FIELDS for line in document[field] if line["id"] in match.proven}
    for field in FIELDS:
        for line in document[field]:
            if line["id"] in match.proven:
                continue
            if _said(line["text"]) in there:  # One more than the original has.
                found.append(Doubt(NOT_IN_ORIGINAL, field, (line["id"],), None, None, (line["text"],), HELD, (line["text"],)))
                continue
            others = (before[field], *(each for other, each in before.items() if other != field), unread)
            identity, text = next((near for lines in others if (near := lines.take(line["text"]))), (None, None))
            found.append(Doubt(NOT_IN_ORIGINAL, field, (line["id"],), None, (text,) if text else None, None,
                               ("page", "keep") if text else HELD, (line["text"],)))
            if text:
                nearest[line["id"]] = identity, text
    return found, nearest


class _Alike:
    """Lines by their words, to find the one that a line is probably meant to be. Each is found once."""

    def __init__(self, lines):
        self._lines = lines  # Each an ID, or None, and a text.
        self._at = defaultdict(list)
        for place, (_, text) in enumerate(lines):
            for word in card_lines.wording(text):
                self._at[word].append(place)
        self._used = set()

    def take(self, text):
        shared = Counter(place for word in card_lines.wording(text) for place in self._at.get(word, ())[:MOST_STARTS]
                         if place not in self._used)
        near = [place for place, _ in shared.most_common(MOST_ALIKE)]
        best = card_lines.closest(text, [self._lines[place][1] for place in near])
        if best is None:
            return None
        place = next(place for place in near if self._lines[place][1] == best)
        self._used.add(place)
        return self._lines[place]


def _apart(lines, before, differing):
    """The lines of an answer, where those that join a line in conflict with another are the lines of the original again.
    An answer to the doubt about that conflict changes whole lines, and would take the other with them."""
    at = {line["id"]: place for place, line in enumerate(before)}
    found = [(sorted(at[line] for line in doubt.lines), doubt) for doubt in differing if doubt.lines and doubt.lines[0] in at]
    if not found:
        return lines
    kept = [line["text"] for line in before]
    in_doubt = {place for places, _ in found for place in places}
    data = [(text, False) for text in kept]
    for places, doubt in sorted(found, key=lambda each: each[0], reverse=True):
        here = slice(places[0], places[-1] + 1)
        data[here] = [(text, True) for text in doubt.data or doubt.page or kept[here]]
    for side in ([(text, place in in_doubt) for place, text in enumerate(kept)], data):
        lines = _with_breaks_of(side, lines)
    return lines


def _with_breaks_of(side, lines):
    """The lines, where those that say a line in conflict and more have the line breaks of `side`, a list of texts and
    whether each is in conflict. The same order comes first, and then a line that the answer moved."""
    texts, now = Texts([text for text, _ in side]), [_said(line["text"]) for line in lines]
    parts = {theirs.start: (places, theirs) for places, theirs in _aligned(texts.said, now)}
    result, place = [], 0
    while place < len(lines):
        places, theirs = parts.get(place) or (
            next((row for row in texts.runs(now[place]) if any(side[n][1] for n in row)), range(0)), range(place, place + 1))
        if len(places) > 1 and any(side[n][1] for n in places):
            # Each keeps the section of the line that its first word is in.
            ends, start = [*accumulate(len(now[n]) for n in theirs)], 0
            for n in places:
                line = lines[theirs[bisect_right(ends, start)]]
                result.append({**line, "text": texts.texts[n]})
                start += len(texts.said[n])
        else:
            result += lines[theirs.start:theirs.stop]
        place = theirs.stop
    return result


def _differing(recipe, differing, match, nearest):
    """The doubts about places where the page and its data disagree, moved to the lines of the answer. An answer settles
    none of them, whichever text it has. Also gives the other text of each line of the recipe that the answer lacks."""
    meant = defaultdict(list)
    for identity, (before, _) in nearest.items():
        meant[before].append(identity)
    found, others = [], {}
    for doubt in differing:
        ids = [identity for line in doubt.lines for identity in match.became.get(line) or meant.get(line, ())]
        for texts in (doubt.page, doubt.data) if not ids else ():
            ids = ids or match.lines_that_say(_said(" ".join(texts or ())), doubt.field)
        if ids:
            answers = doubt.answers if doubt.lines else HELD
            found.append(doubt._replace(lines=tuple(dict.fromkeys(ids)), after=None, answers=answers))
            match.became.update({line: match.became.get(line) or ids for line in doubt.lines})
        elif doubt.lines:
            for line in doubt.lines:
                others[line] = doubt.page, doubt.data
        else:
            found.append(doubt._replace(after=match.behind(doubt.field, doubt.after)))
    return found, others


def _lacking(match, others, meant):
    """One doubt for each line of the recipe as it was read that the answer lacks. `meant` are those that stand beside a
    line of the answer already."""
    found = []
    for field in FIELDS:
        for line in match.recipe[field]:
            if line["id"] in match.became or line["id"] in meant:
                continue
            text = line["text"]
            other = next((words for each in others.get(line["id"], ()) if each and _said(words := " ".join(each)) != _said(text)), None)
            found.append(Doubt("answer_lacks", field, (), match.behind(field, line["id"]), (text,), (other,) if other else None, LACKED))
    return found
