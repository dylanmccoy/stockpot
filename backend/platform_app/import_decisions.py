"""What one import check sends and how its answer is judged. Pure functions.

A *scope* is frozen on each stage row: the selected card, the context level, the
locators sent, the fields asked for and the fields already validated. The request and
the judgement both read it, so an answer can cite only what was sent.

A page scope (`card` None) is the automatic and first check. A card scope covers the
selected recipe card, widens once to the excerpt around it and is judged field by field.
"""

import hashlib
import json
from typing import NamedTuple

from platform_app import selection
from platform_app.persistence import encode

FIELDS = ("title", "ingredients", "steps")
CARD_HIDDEN = "This card has no visible text to check"
DUPLICATE_ERROR = "The answer selected the same text twice."
# Two cards are the same recipe when their titles match or half of their wording does.
SAME_CARD = 0.5


class Outcome(NamedTuple):
    result: dict | None = None
    decisions: dict | None = None
    widened: dict | None = None
    error: str | None = None
    feedback: str | None = None


def chosen(evidence):
    """The candidate the draft was built from, or None when extraction found none."""
    candidates = evidence.get("candidates") or []
    return candidates[evidence.get("selected", 0)] if candidates else None


def _wording(candidate, spans):
    """The words a card was built from, which survive a change of locators or of reading."""
    text = {span["locator"]: span["text"] for span in spans}
    lines = [text[item["locator"]] for item in candidate.get("locators") or [] if item["locator"] in text]
    if not lines:
        document = candidate["document"]
        lines = [document.get("title") or ""] + [
            line["text"] for field in ("ingredients", "steps") for line in document.get(field, [])]
    return {" ".join(line.casefold().split()) for line in lines if line.strip()}


def match_card(retained, extracted):
    """The index of the newly extracted card that is the retained one, or None when unsure."""
    old = chosen(retained)
    if old is None:
        return None
    words, title = _wording(old, retained.get("spans") or []), (old.get("title") or "").casefold().strip()
    scores = []
    for index, candidate in enumerate(extracted.get("candidates") or []):
        other = _wording(candidate, extracted.get("spans") or [])
        overlap = len(words & other) / max(1, len(words | other))
        same = bool(title) and (candidate.get("title") or "").casefold().strip() == title
        if overlap >= SAME_CARD:
            # Wording decides. A shared title only separates cards with equal wording.
            scores.append(((overlap, same), index))
    best = max(scores, default=None)
    if best is None or sum(score == best[0] for score, _ in scores) > 1:
        return None
    return best[1]


def input_digest(source_digest, evidence, stage, versions):
    """Binds one stage's inputs: the retained source, the selected card and the code versions."""
    value = {"source": source_digest, "card": chosen(evidence), "stage": stage, "versions": versions}
    return hashlib.sha256(encode(value).encode()).hexdigest()


def _locators(candidate):
    return [item["locator"] for item in candidate.get("locators") or []]


def card_spans(evidence):
    """The selected card's locators and its excerpt, or None for a card with no visible text.

    The excerpt runs from after the previous card to before the next one. Plain text and
    a page with no card found are checked whole.
    """
    spans = [span["locator"] for span in evidence.get("spans") or []]
    card = chosen(evidence) or {}
    own = _locators(card)
    if not own:
        return None if card.get("structured_source") else (spans, spans)
    low, high = min(own), max(own)
    index = evidence.get("selected", 0)
    others = [_locators(other) for i, other in enumerate(evidence["candidates"]) if i != index and _locators(other)]
    before = max((max(other) for other in others if max(other) < low), default=-1)
    after = min((min(other) for other in others if min(other) > high), default=None)
    return ([i for i in spans if low <= i <= high],
            [i for i in spans if before < i and (after is None or i < after)])


def page_scope(level=0):
    return {"card": None, "level": level, "locators": None, "fields": None, "kept": {}}


def card_scope(evidence, task, *, level=0, fields=FIELDS, kept=None):
    """A scope over the selected card, or None when the card has no visible text."""
    found = card_spans(evidence)
    if found is None:
        return None
    card, excerpt = found
    if task == selection.NOTES_TASK:
        # Notes surround a recipe more often than they sit inside it.
        level, locators, fields = 1, excerpt, ["notes"]
    elif level:
        locators = excerpt
    else:
        wanted = set(card)
        locators = [s["locator"] for s in selection.narrow(
            [s for s in evidence["spans"] if s["locator"] in wanted])]
    return {"card": evidence.get("selected", 0), "level": level, "locators": locators,
            "fields": list(fields), "kept": kept or {}}


def sent_spans(task, spans, scope):
    if scope["card"] is not None:
        wanted = set(scope["locators"])
        return [span for span in spans if span["locator"] in wanted]
    if task == selection.TASK and scope["level"] == 0:
        return selection.narrow(spans)
    return spans


def prompt(task, spans, scope, feedback=None):
    """The messages for one frozen scope. A request for every field is the shipped one."""
    sent = sent_spans(task, spans, scope)
    if task == selection.NOTES_TASK:
        return selection.notes_messages(sent, feedback=feedback)
    if scope["card"] is None:
        # The whole source must fit one request, even when the first pass sends only part of it.
        selection.require_sendable(spans)
        return selection.messages(sent, feedback=feedback)
    if set(scope["fields"]) == set(FIELDS):
        return selection.messages(sent, feedback=feedback)
    return selection.field_messages(sent, scope["fields"], feedback=feedback)


def judge(content, spans, fields, kept):
    """One card's answer, field by field. Returns states and our validation message for each bad field."""
    ids = {span["locator"] for span in spans}

    def all_invalid(message):
        return {field: {"state": "invalid", "locators": [], "error": message} for field in fields}

    try:
        answer = json.loads(content)
    except (ValueError, RecursionError):
        return all_invalid(selection.SHAPE_ERROR)
    recipes = answer.get("recipes") if isinstance(answer, dict) and set(answer) == {"recipes"} else None
    if recipes == []:
        return {field: {"state": "unknown", "locators": []} for field in fields}
    if not isinstance(recipes, list) or len(recipes) != 1 or not isinstance(recipes[0], dict) \
            or not set(recipes[0]) <= set(FIELDS):
        return all_invalid(selection.SHAPE_ERROR)

    states, named = {}, {}
    for field in fields:
        value = recipes[0].get(field)
        values = [] if value is None else [value] if field == "title" else value
        if not isinstance(values, list) or any(type(item) is not int for item in values):
            states[field] = {"state": "invalid", "locators": [], "error": selection.SHAPE_ERROR}
            continue
        named[field] = values
        if any(item not in ids for item in values):
            states[field] = {"state": "invalid", "locators": [], "error": selection.UNKNOWN_ID_ERROR}
        elif len(set(values)) != len(values):
            states[field] = {"state": "invalid", "locators": [], "error": DUPLICATE_ERROR}
        else:
            states[field] = {"state": "selected" if values else "unknown", "locators": sorted(values)}
    held = {item for locators in kept.values() for item in locators}
    for field, values in named.items():
        others = {item for other, items in named.items() if other != field for item in items}
        if set(values) & (others | held) and states[field]["state"] != "invalid":
            states[field] = {"state": "invalid", "locators": [], "error": DUPLICATE_ERROR}
    return states


def recipe_result(spans, selected):
    """The shipped result shape, with the wording rebuilt from the captured spans."""
    if not selected:
        return {"recipes": [], "abstained": True}
    text = {span["locator"]: span["text"] for span in spans}

    def lines(field):
        return [{"locator": i, "text": text[i]} for i in selected.get(field, []) if i in text]

    title = lines("title")
    return {"recipes": [{"title": title[0] if title else None, "ingredients": lines("ingredients"),
                         "steps": lines("steps")}], "abstained": False}


def _errors(states, *, skip=()):
    """Our own messages, never page text. One shared message is not repeated for each field."""
    found = {field: state["error"] for field, state in states.items()
             if state.get("error") and state["error"] not in skip}
    if len(set(found.values())) == 1:
        return next(iter(found.values()))
    return " ".join(f"{field}: {message}" for field, message in found.items()) or None


def _widened(evidence, scope, task, fields, kept):
    """The excerpt scope, when it adds text to a card's first pass and fits one request."""
    if scope["level"]:
        return None
    wider = card_scope(evidence, task, level=1, fields=fields, kept=kept)
    if not wider or not set(wider["locators"]) - set(scope["locators"]):
        return None
    try:
        selection.require_sendable(sent_spans(task, evidence["spans"], wider))
    except selection.NotSendable:
        return None
    return wider


def _evaluate_card(content, evidence, scope):
    spans = sent_spans(selection.TASK, evidence["spans"], scope)
    kept = scope["kept"]
    states = judge(content, spans, scope["fields"], kept)
    selected = {**kept, **{f: s["locators"] for f, s in states.items() if s["state"] == "selected"}}
    decisions = {field: {"state": "selected", "locators": kept[field]} if field in kept
                 else states.get(field, {"state": "unknown", "locators": []}) for field in FIELDS}
    unresolved = [field for field, state in states.items() if state["state"] != "selected"]
    if unresolved:
        wider = _widened(evidence, scope, selection.TASK, unresolved, selected)
        if wider:
            # An id outside the first pass may be valid in the excerpt, so it is not fed back.
            return Outcome(decisions=decisions, widened=wider,
                           feedback=_errors(states, skip=(selection.UNKNOWN_ID_ERROR,)))
    error = _errors(states)
    if error:
        return Outcome(decisions=decisions, error=error)
    return Outcome(result=recipe_result(evidence["spans"], selected), decisions=decisions)


def evaluate(task, content, evidence, scope):
    """What one completed answer means for its frozen scope."""
    spans = evidence.get("spans") or []
    if task == selection.TASK and scope["card"] is not None:
        return _evaluate_card(content, evidence, scope)
    sent = sent_spans(task, spans, scope)
    parse = selection.parse_notes if task == selection.NOTES_TASK else selection.parse
    # A narrow page answer that abstains or fails widens to every span, once.
    expands = task == selection.TASK and scope["level"] == 0 and len(selection.narrow(spans)) < len(spans)
    try:
        result = parse(content, sent)
    except selection.Invalid as error:
        if expands:
            feedback = None if str(error) == selection.UNKNOWN_ID_ERROR else str(error)
            return Outcome(widened=page_scope(1), feedback=feedback)
        return Outcome(error=str(error))
    if result.get("abstained") and expands:
        return Outcome(widened=page_scope(1))
    return Outcome(result=result)


def retry_scope(evidence, task, scope, *, decisions, raw_output):
    """What a retry of an invalid answer asks for: only the invalid fields, keeping the valid siblings.

    A failed page check keeps the fields of its single recipe that lie in the selected card.
    """
    if task != selection.TASK:
        return scope
    if scope["card"] is None:
        found = card_spans(evidence)
        if found is None:
            return scope
        card = set(found[0])
        states = judge(raw_output or "", [s for s in evidence["spans"] if s["locator"] in card], FIELDS, {})
        kept = {f: s["locators"] for f, s in states.items() if s["state"] == "selected"}
        fields = [field for field in FIELDS if field not in kept]
    else:
        # An answer with no readable text has no decisions, and the fields kept before it still hold.
        kept = {**scope["kept"], **{f: s["locators"] for f, s in (decisions or {}).items()
                                    if s["state"] == "selected"}}
        fields = [f for f, s in (decisions or {}).items() if s["state"] == "invalid"] or scope["fields"]
    return card_scope(evidence, task, level=scope["level"], fields=fields, kept=kept)
