"""Score recorded measurement reviews against reviewed terms without a database or provider."""
import argparse
from collections import Counter
import json
from pathlib import Path

from platform_app import owner_work
from platform_app.span_resolution import CONVERSIONS, KINDS, REPEATABLE, VALUE_LIMIT, VERSIONS, stated_number, validate

VERSION = "measurement-spans-score/1"
UNAVAILABLE = "unavailable"
INVENTING = ("number", "conversion")
# The fields `score` can count as read. A correct review leaves the others unknown.
READABLE = tuple(field for field in KINDS if field not in (*CONVERSIONS, "other"))


def _ratio(correct, total):
    return {"correct": correct, "total": total} if total else UNAVAILABLE


def _term_problem(text, term):
    if not isinstance(term, dict) or term.keys() != {"field", "start", "end", "value"}:
        return "A part needs exactly a field, a start, an end and a value."
    field, start, end, value = term["field"], term["start"], term["end"], term["value"]
    if field not in READABLE:
        return "A part must be " + ", ".join(READABLE[:-1]) + f" or {READABLE[-1]}."
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(text):
        return f"The {field} lies outside the line."
    if text[start:end] != text[start:end].strip():
        return f"The {field} starts or ends with a space."
    if field not in ("quantity", "unit"):
        return None if value is None else f"The {field} is its own wording, so it takes no value."
    if not isinstance(value, str) or not value.strip() or len(value) > VALUE_LIMIT:
        return f"The {field} needs a value of 1 to {VALUE_LIMIT} characters."
    if field == "quantity" and not stated_number(value):
        return "The quantity needs a number such as 2, 3/2 or 2-3."
    return None


def expected_problem(text, expected):
    """Why this cannot be the reviewed answer for a line, or None. It may name what no parser reads yet."""
    if not isinstance(expected, dict) or expected.keys() != {"terms", "abstain"} or not all(
            isinstance(value, list) for value in expected.values()):
        return "The answer for a line has a list of terms and a list of fields to abstain from."
    terms, abstain = expected["terms"], expected["abstain"]
    if not terms and not abstain:
        return "Name at least one part, or one that must stay unknown."
    if problem := next(filter(None, (_term_problem(text, term) for term in terms)), None):
        return problem
    if any(not isinstance(field, str) or field not in KINDS for field in abstain) or len(set(abstain)) != len(abstain):
        return "Name each field that must stay unknown once."
    fields = [term["field"] for term in terms]
    if any(fields.count(field) > 1 for field in fields if field not in REPEATABLE):
        return "Only a preparation can appear more than once."
    if both := sorted(set(fields) & set(abstain)):
        return f"The {both[0]} cannot be both read and unknown."
    placed = sorted((term["start"], term["end"]) for term in terms)
    if any(end > start for (_, end), (start, _) in zip(placed, placed[1:])):
        return "Two parts overlap."
    return None


def line_problem(text, expected, answer):
    """Why this line, reviewed answer and recorded answer cannot be scored, or None."""
    try:
        validate({"text": text}, json.dumps(answer))
    except owner_work.Invalid:
        return "The recorded answer is not the expected shape."
    return expected_problem(text, expected)


def score(case):
    """One recorded answer through the real validator.

    `expected` are the terms a correct review accepts and `abstain` the fields it should leave
    unknown. An invented number is a critical failure even when validation caught it.
    """
    terms = validate({"text": case["text"]}, case["answer"])["terms"]
    accepted = {(x["field"], x["start"], x["end"]): x["value"] for x in terms if x["state"] == "accepted"}
    rejected = {(x["field"], x["start"], x["end"]) for x in terms if x["state"] == "rejected"}
    correct, false_abstentions, wrong = 0, 0, 0
    for term in case["expected"]:
        at = (term["field"], term["start"], term["end"])
        if at in accepted and accepted[at] == term["value"]:
            correct += 1
        elif at in accepted:
            wrong += term["field"] == "quantity"
        elif at not in rejected and not any(x["field"] == term["field"] and x["state"] == "rejected" for x in terms):
            false_abstentions += 1
    abstained = 0
    for field in case["abstain"]:
        answers = [x for x in terms if x["field"] == field]
        abstained += bool(answers) and all(x["kind"] == "unknown" and x["state"] == "unresolved" for x in answers)
    invented = wrong + sum(x["code"] in INVENTING for x in terms)
    return {"id": case["id"], "group": case["group"], "fields": _ratio(correct, len(case["expected"])),
            "whole_line": correct == len(case["expected"]) and not case["abstain"] and not rejected,
            "abstention": _ratio(abstained, len(case["abstain"])), "false_abstentions": false_abstentions,
            "rejected": len(rejected), "invented_numbers": invented, "accepted_inventions": int(wrong),
            "critical_failures": ["invented_number"] * invented}


def _sum(cases, name):
    found = [case[name] for case in cases if case[name] != UNAVAILABLE]
    return _ratio(sum(x["correct"] for x in found), sum(x["total"] for x in found))


def _lines(cases):
    return _ratio(sum(case["whole_line"] for case in cases), len(cases))


def replay(corpus):
    cases = [score(case) for case in corpus["cases"]]
    groups = {}
    for name in dict.fromkeys(case["group"] for case in cases):
        members = [case for case in cases if case["group"] == name]
        groups[name] = {"fields": _sum(members, "fields"), "whole_lines": _lines(members),
                        "correct_abstention": _sum(members, "abstention")}
    totals = {name: sum(case[name] for case in cases)
              for name in ("false_abstentions", "rejected", "invented_numbers", "accepted_inventions")}
    return {"dataset": corpus["version"], "scorer_version": VERSION, "versions": VERSIONS, "cases": cases,
            "groups": groups, "live_seconds": UNAVAILABLE,
            "failures": dict(sorted(Counter(name for case in cases for name in case["critical_failures"]).items())),
            "totals": {"fields": _sum(cases, "fields"), "whole_lines": _lines(cases), **totals}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    print(json.dumps(replay(json.loads(args.corpus.read_text(encoding="utf-8"))), indent=2, sort_keys=True,
                     ensure_ascii=False))
