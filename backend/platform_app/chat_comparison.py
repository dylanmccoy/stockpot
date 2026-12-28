"""What a chat's answer says about an import, compared with the original. Pure functions, and nothing here is stored.

The *original* is every text of the page and every line of its data. The *recipe as it was read* is what the import had
before anyone asked a chat. An answer is a claim: a line counts as in the original only if whole texts of the original
say exactly it, so words inside a longer text, such as a comment or a hidden instruction, prove nothing.
"""
from collections import Counter, defaultdict
import hashlib
import re
from typing import NamedTuple
import unicodedata

from platform_app import card_lines, chat_answer, import_decisions, import_doubts, recipe_facts
from platform_app.import_doubts import FIELDS, HELD, LACKED, NOT_IN_ORIGINAL, Doubt
from platform_app.recipes import with_empty_fields
from platform_app.text_repair import with_plain_notes

GROUPS = {"ingredients": "ingredient_groups", "steps": "instruction_groups"}
_TOKEN = re.compile(rf"{card_lines.NUMBER.pattern}|[^\W\d_]+")
_NUMBERED, _LABELLED = re.compile(r"^\d{1,2}\s+"), re.compile(r"^[^:]{1,80}:\s*")
_COUNT = re.compile(r"\d{1,3}[.)]\s+")
_BESIDE = re.compile(r"\s*[|·•]\s*")  # "Total time: 35 minutes | Serves 4"
# So that a hostile page cannot take minutes: places to start from, and lines to compare one line with.
MOST_STARTS, MOST_ALIKE = 200, 30


class Compared(NamedTuple):
    document: dict
    doubts: list
    left_out: list  # The lines that the first reading left out and the answer too.
    not_used: list


def compare(view, text):
    """The recipe that an answer makes of an import, and what of it needs a look.

    `view` is the import as it is stored. The same answer always gives the same lines and doubts, so the server works
    them out again before it saves and believes no list that a request sends.
    """
    texts = text.splitlines()
    answer = chat_answer.read(texts)
    recipe, original = view["original_document"], Texts(_every_text(view))
    document = import_doubts.named({"version": 1, "title": _title(view, answer), **_facts(view, answer, original),
                                    **_lines(answer, recipe, original)})
    match = _Match(document, recipe, original)
    document = with_empty_fields(_grouped(document, recipe, match))
    unproven, nearest = _not_in_original(document, original, match)
    apart, others = _differing(recipe, view["evidence"], match, nearest)
    found = unproven + apart + _lacking(match, others, {identity for identity, _ in nearest.values()})
    left_out = [each for each in import_doubts.left_out_lines(view["evidence"], view["source"]["media_type"])
                if not match.document_says(_said(each))]
    kept = recipe_facts.stated(document)
    unused = {place for place, (field, value) in answer.fact_places.items() if kept.get(field) != value}
    return Compared(document, import_doubts.in_order(found + import_doubts.of_lines(document), document, document), left_out,
                    [" ".join(texts[place].split()) for place in sorted({*answer.ignored, *unused})])


def unanswered(found, document):
    """The doubts about words that the original lacks and that still stand in a document, wherever that is."""
    standing = {_said(line["text"]) for field in FIELDS for line in document[field]}
    return [doubt for doubt in found if doubt.rule == NOT_IN_ORIGINAL and _said(doubt.about[0]) in standing]


def _said(text):
    """The numbers and words of a text in their order, whatever its signs and the spelling of units and fractions."""
    text = with_plain_notes(_COUNT.sub("", text.strip(), count=1))
    return tuple(" ".join(found.split()) for found in _TOKEN.findall(card_lines.plain(unicodedata.normalize("NFC", text))))


class Texts:
    """Texts in their order, to find the one that says something, or some that say it one after the other."""

    def __init__(self, texts):
        self.texts = texts
        self.said = [_said(text) for text in texts]
        self.at, self._starts = defaultdict(list), defaultdict(list)
        for place, said in enumerate(self.said):
            if said:
                self.at[said].append(place)
                self._starts[said[0]].append(place)

    def run(self, whole):
        """The places of two or more texts in a row that say exactly `whole`, or none."""
        for start in self._starts.get(whole[0], ())[:MOST_STARTS] if whole else ():
            length = 0
            for end in range(start, min(start + card_lines.PARTS, len(self.said))):
                part = self.said[end]
                if not part or whole[length:length + len(part)] != part:
                    break
                length += len(part)
                if length == len(whole):
                    if end > start:
                        return range(start, end + 1)
                    break
        return range(0)


def _every_text(view):
    """What the page shows, and behind it what its data says."""
    candidate = import_decisions.chosen(view["evidence"]) or {}
    texts = [span["text"] for span in view["evidence"].get("spans") or []]
    for document in (view["original_document"], candidate.get("document") or {}):
        texts += [line["text"] for field in FIELDS for line in document.get(field) or []]
    for conflict in candidate.get("conflicts") or []:
        texts += [*conflict["structured"], *conflict["visible"]]
    return texts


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
    return {group["id"]: group["title"] for groups in GROUPS.values() for group in recipe.get(groups) or []}


def _lines(answer, recipe, original):
    """The lines of an answer, each with the section that a line above it names. Only a name of the original is one."""
    known = {_said(title) for title in _titles(recipe).values()} | original.at.keys()
    lines = {}
    for field in FIELDS:
        section, lines[field] = None, []
        for row in getattr(answer, field):
            name = row.text.strip(" :")
            if row.names_section and len(name) <= 300 and _said(name) in known:
                section = name
            else:
                lines[field].append({"text": row.text, "group": section})
    return lines


def proven(document, original):
    """The IDs of the lines that whole texts say: one, or some in a row. Lines in a row can also make up one text, such
    as the steps of one paragraph."""
    found = set()
    for field in FIELDS:
        lines = document[field]
        now = Texts([line["text"] for line in lines])
        found |= {line["id"] for line, said in zip(lines, now.said) if said in original.at or original.run(said)}
        found |= {lines[place]["id"] for said in original.at for place in now.run(said)}
    return found


class _Match:
    """Which lines of the document the original has, and which of them each line of the recipe as it was read became."""

    def __init__(self, document, recipe, original):
        self.recipe = {field: recipe[field] for field in FIELDS}
        self.lines = {field: document[field] for field in FIELDS}
        self.now = {field: Texts([line["text"] for line in document[field]]) for field in FIELDS}
        self.sections = {_said(line["group"]) for field in FIELDS for line in document[field] if line["group"]}
        self.proven = proven(document, original)
        self.became: dict[str, list] = {}  # By the ID of a line of the recipe as it was read. A section name became no line.
        self._match(recipe)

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

    def _match(self, recipe):
        before = {field: Texts([line["text"] for line in recipe[field]]) for field in FIELDS}
        ours = [(field, line["id"], said) for field in FIELDS for line, said in zip(recipe[field], before[field].said)]
        # Of two lines that say the same, each needs one of its own. A line can stand in the other list.
        free = {field: {said: [self.lines[field][place]["id"] for place in places] for said, places in now.at.items()}
                for field, now in self.now.items()}
        for other in (False, True):
            for field, identity, said in ours:
                same = free[FIELDS[(FIELDS.index(field) + other) % 2]].get(said)
                if same and identity not in self.became:
                    self.became[identity] = [same.pop(0)]
        for field, identity, said in ours:
            if identity not in self.became and (ids := self._run(said, field)):
                self.became[identity] = ids
        for field, now in self.now.items():
            for line, said in zip(self.lines[field], now.said):
                for own in FIELDS:
                    for place in before[own].run(said):
                        self.became.setdefault(recipe[own][place]["id"], [line["id"]])
        self._without_labels(recipe["steps"], self.lines["steps"])
        for _, identity, said in ours:
            if said in self.sections:
                self.became.setdefault(identity, [])

    def _without_labels(self, before, lines):
        """A page can name or number a step, as in "Sauce: stir well", and its data has only the step."""
        used = {identity for ids in self.became.values() for identity in ids}
        free = [line for line in lines if line["id"] in self.proven and line["id"] not in used]
        for line in before:
            if line["id"] in self.became:
                continue
            same = next((each for each in free if _unlabelled(each["text"]) & _unlabelled(line["text"])), None)
            if same:
                free.remove(same)
                self.became[line["id"]] = [same["id"]]


def _unlabelled(text):
    return {_said(text), _said(_NUMBERED.sub("", text)), _said(_LABELLED.sub("", text))} - {()}


def _grouped(document, recipe, match):
    """The document with its sections. A line that the recipe had before keeps its own."""
    titles = _titles(recipe)
    before = {identity: titles[line["group"]] for field in FIELDS for line in recipe[field] if line.get("group") in titles
              for identity in match.became.get(line["id"], ())}
    result = dict(document)
    for field, groups in GROUPS.items():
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
    for field in FIELDS:
        for line in document[field]:
            if line["id"] in match.proven:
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


def _differing(recipe, evidence, match, nearest):
    """The doubts about places where the page and its data disagree, moved to the lines of the answer. An answer settles
    none of them, whichever text it has. Also gives the other text of each line of the recipe that the answer lacks."""
    meant = defaultdict(list)
    for identity, (before, _) in nearest.items():
        meant[before].append(identity)
    found, others = [], {}
    for doubt in import_doubts.differing(recipe, import_decisions.chosen(evidence)):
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
