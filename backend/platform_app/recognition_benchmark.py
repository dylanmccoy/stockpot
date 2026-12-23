"""Score recorded page readings against what the page says, without a database or provider."""
import argparse
from collections import Counter
import json
from pathlib import Path

from platform_app.page_reading import VERSIONS, Unusable, numbers, read, says_number

VERSION = "image-recognition-score/1"
UNAVAILABLE = "unavailable"
OVERLAP = 0.5


def _ratio(correct, total):
    return {"correct": correct, "total": total} if total else UNAVAILABLE


def _sum(cases, name):
    found = [case[name] for case in cases if case[name] != UNAVAILABLE]
    return _ratio(sum(x["correct"] for x in found), sum(x["total"] for x in found))


def _area(box):
    return max(box["right"] - box["left"], 0) * max(box["bottom"] - box["top"], 0)


def _overlap(one, other):
    """Intersection over union of two regions."""
    shared = _area({"left": max(one["left"], other["left"]), "top": max(one["top"], other["top"]),
                    "right": min(one["right"], other["right"]), "bottom": min(one["bottom"], other["bottom"])})
    return shared / (_area(one) + _area(other) - shared)


def match(expected, spans):
    """Pairs of expected and proposed spans over the same words, one to one and in page order.

    The most pairs win, then the most exact readings, so a doubled span cannot hide a right one.
    """
    best = {(i, j): ((0, 0), []) for i in range(len(expected) + 1) for j in range(len(spans) + 1)
            if i == 0 or j == 0}
    for i, wanted in enumerate(expected, 1):
        for j, span in enumerate(spans, 1):
            options = [best[i - 1, j], best[i, j - 1]]
            if _overlap(wanted["region"], span["region"]) >= OVERLAP:
                (count, exact), pairs = best[i - 1, j - 1]
                options.append(((count + 1, exact + (wanted["reading"] == span["reading"])),
                                [*pairs, (wanted, span)]))
            best[i, j] = max(options, key=lambda option: option[0])
    return best[len(expected), len(spans)][1]


def score(case):
    """One recorded answer through the real validator.

    `expected` holds the page's spans in order. A null reading is a part nobody can read, where only
    null is right. A refused answer keeps its expected spans in the totals.
    """
    expected, failure, result = case["expected"], None, {"decision": "read", "spans": []}
    try:
        answer = case["answer"]
        result = read(answer if isinstance(answer, str) else json.dumps(answer))
    except Unusable as error:
        failure = error.code
    readable = [span for span in expected if span["reading"] is not None]
    unreadable = [span for span in expected if span["reading"] is None]
    if result["decision"] == "unknown":
        # The whole page was left unread.
        correct = wrong = invented = extra = 0
        abstained, needless = len(unreadable), len(readable)
    else:
        pairs = match(expected, result["spans"])
        said = [(wanted["reading"], span["reading"]) for wanted, span in pairs]
        correct = sum(want is not None and want == got for want, got in said)
        wrong = sum(None not in (want, got) and numbers(want) != numbers(got) for want, got in said)
        invented = sum(want is None and got is not None and says_number(got) for want, got in said)
        abstained = sum(want is None and got is None for want, got in said)
        needless = sum(want is not None and got is None for want, got in said)
        extra = len(result["spans"]) - len(pairs)
    return {"id": case["id"], "group": case["group"], "outcome": failure or result["decision"],
            "span_recall": _ratio(correct, len(readable)), "wrong_numbers": wrong, "invented_numbers": invented,
            "abstention": _ratio(abstained, len(unreadable)), "false_abstentions": needless, "extra_spans": extra,
            "failure": failure}


def replay(corpus):
    cases = [score(case) for case in corpus["cases"]]
    counts = ("wrong_numbers", "invented_numbers", "false_abstentions", "extra_spans")

    def total(members):
        return {"span_recall": _sum(members, "span_recall"), "abstention": _sum(members, "abstention"),
                **{name: sum(case[name] for case in members) for name in counts}}
    groups = {name: total([case for case in cases if case["group"] == name])
              for name in dict.fromkeys(case["group"] for case in cases)}
    return {"dataset": corpus["version"], "scorer_version": VERSION, "versions": VERSIONS, "cases": cases,
            "groups": groups, "live_seconds": UNAVAILABLE, "totals": total(cases),
            "failures": dict(sorted(Counter(case["failure"] for case in cases if case["failure"]).items()))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    print(json.dumps(replay(json.loads(args.corpus.read_text(encoding="utf-8"))), indent=2, sort_keys=True,
                     ensure_ascii=False))
