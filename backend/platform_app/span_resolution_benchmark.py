"""Score recorded measurement reviews against reviewed terms without a database or provider."""
import argparse
from collections import Counter
import json
from pathlib import Path

from platform_app.span_resolution import VERSIONS, validate

VERSION = "measurement-spans-score/1"
UNAVAILABLE = "unavailable"
INVENTING = ("number", "conversion")


def _ratio(correct, total):
    return {"correct": correct, "total": total} if total else UNAVAILABLE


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
