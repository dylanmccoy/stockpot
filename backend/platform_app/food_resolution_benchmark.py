"""Score recorded food rankings against reviewed choices without a database or provider."""
import argparse
from collections import Counter
import json
from pathlib import Path

from platform_app.food_resolution import VERSIONS, validate
from platform_app.owner_work import Invalid
from platform_app.persistence import encode

VERSION = "food-rank-score/1"
UNAVAILABLE = "unavailable"


def score(case):
    """One recorded answer through the real validator.

    `acceptable` are the right first choices, `plausible` the foods a good shortlist names, and
    `abstain` says that naming no food is right. A false merge is an accepted first choice that is
    not acceptable.
    """
    try:
        result, rejected = validate({"frozen_input": encode(case["frozen"])}, case["answer"]), None
    except Invalid as error:
        result, rejected = {}, str(error)
    ranked = result.get("food_ids", [])
    acceptable, plausible = case["acceptable"], case["plausible"]
    top = ({"correct": int(bool(ranked) and ranked[0] in acceptable), "total": 1} if acceptable else UNAVAILABLE)
    abstention = None
    if result.get("decision") in ("none", "unknown"):
        abstention = "correct" if case["abstain"] else "unnecessary"
    false_merge = bool(ranked) and ranked[0] not in acceptable
    return {"id": case["id"], "group": case["group"], "top_choice": top,
            "recall": ({"found": len(set(ranked) & set(plausible)), "plausible": len(plausible)}
                       if plausible else UNAVAILABLE),
            "abstention": abstention, "rejected": rejected, "false_merge": false_merge,
            "failures": ["false_merge"] if false_merge else []}


def _ratio(correct, total):
    return {"correct": correct, "total": total} if total else UNAVAILABLE


def replay(corpus):
    cases = [score(case) for case in corpus["cases"]]
    abstains = {case["id"] for case in corpus["cases"] if case["abstain"]}
    groups = {}
    for name in dict.fromkeys(case["group"] for case in cases):
        members = [case for case in cases if case["group"] == name]
        tops = [case["top_choice"] for case in members if case["top_choice"] != UNAVAILABLE]
        expected = [case for case in members if case["id"] in abstains]
        groups[name] = {
            "top_choice": _ratio(sum(top["correct"] for top in tops), len(tops)),
            "correct_abstention": _ratio(sum(case["abstention"] == "correct" for case in expected), len(expected))}
    return {"dataset": corpus["version"], "scorer_version": VERSION, "versions": VERSIONS, "cases": cases,
            "groups": groups, "live_seconds": UNAVAILABLE,
            "failures": dict(sorted(Counter(name for case in cases for name in case["failures"]).items())),
            "totals": {"unnecessary_abstentions": sum(case["abstention"] == "unnecessary" for case in cases),
                       "rejected": sum(case["rejected"] is not None for case in cases),
                       "false_merges": sum(case["false_merge"] for case in cases)}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    print(json.dumps(replay(json.loads(args.corpus.read_text(encoding="utf-8"))), indent=2, sort_keys=True))
