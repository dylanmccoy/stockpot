"""Replay recorded source-selection answers against reviewed line ids.

`uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json`

An acceptable answer matches the reviewed ids, or is rejected or abstains where the
case says so. The cost of a wrong answer is a misleading comparison: it is never
applied to a draft, stock or household knowledge.
"""
import argparse
import json
from pathlib import Path

from platform_app import selection


def score(chosen, expected):
    """None when there is no denominator."""
    hit = len(set(chosen) & set(expected))
    return (hit / len(chosen) if chosen else None), (hit / len(expected) if expected else None)


def replay(corpus):
    results = []
    for case in corpus["cases"]:
        spans = [{"locator": i, "text": t} for i, t in enumerate(case["spans"])]
        expected = case["expected"]
        chosen = {"ingredients": [], "steps": []}
        try:
            answer = selection.parse(json.dumps(case["response"]), spans)
            outcome = "abstained" if answer["abstained"] else "selected"
            for field in chosen:
                chosen[field] = [s["locator"] for r in answer["recipes"] for s in r[field]]
        except selection.Invalid:
            outcome = "rejected"
        ingredient_precision, ingredient_recall = score(chosen["ingredients"], expected["ingredients"])
        step_precision, step_recall = score(chosen["steps"], expected["steps"])
        results.append({
            "name": case["name"], "outcome": outcome, "chosen": chosen,
            "ingredient_precision": ingredient_precision, "ingredient_recall": ingredient_recall,
            "step_precision": step_precision, "step_recall": step_recall,
            "as_expected": outcome == expected["outcome"],
        })
    return {"dataset": corpus["version"], "versions": selection.VERSIONS, "cases": results,
            "as_expected": sum(r["as_expected"] for r in results), "total": len(results)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    print(json.dumps(replay(json.loads(args.corpus.read_text(encoding="utf-8"))), indent=2, ensure_ascii=False))
