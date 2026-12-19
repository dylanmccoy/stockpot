"""Replay reviewed ingredient structures without changing household data."""
import argparse
from fractions import Fraction
import json
from pathlib import Path

from app.services.ingredient_parse import parse_ingredient
from platform_app.ingredient_models import Amount, Choice, Interpretation, Requirement
from platform_app.ingredient_parser import interpret, VERSION, SPECIALIST_VERSION


def projection(value):
    data = value.model_dump()
    for key in ("source_text", "parser_version", "needs_review"):
        data.pop(key, None)
    for requirement in data["requirements"]:
        requirement.pop("id", None)
        for choice in requirement["choices"]:
            choice.pop("id", None)
            # Source spelling is preserved for display; the corpus compares normalized structure.
            for amount in (choice.get("amount"), choice.get("package")):
                if amount:
                    amount.pop("source_unit", None)
                    for term in amount.get("sum") or []:
                        term.pop("source_unit", None)
    return data


def specialist(text):
    parsed = parse_ingredient(text)
    quantity = parsed["quantity"]
    amount = Amount(value=str(Fraction(str(quantity))), unit=parsed["unit"]) if quantity else Amount(kind="unspecified")
    return Interpretation(requirements=[Requirement(choices=[Choice(food=parsed["item"], amount=amount)])])


def differences(expected, actual, path="$"):
    """Return field-level mismatches, including missing choices and quantity values."""
    if isinstance(expected, dict) and isinstance(actual, dict):
        return [p for k in sorted(set(expected) | set(actual))
                for p in differences(expected.get(k), actual.get(k), f"{path}.{k}")]
    if isinstance(expected, list) and isinstance(actual, list):
        return [p for i in range(max(len(expected), len(actual)))
                for p in differences(expected[i] if i < len(expected) else None,
                                     actual[i] if i < len(actual) else None, f"{path}[{i}]")]
    return [] if expected == actual else [path]


def replay(corpus):
    results = []
    for case in corpus["cases"]:
        expected = projection(Interpretation.model_validate(case["expected"]))
        actual = projection(interpret(case["input"]))
        baseline = projection(specialist(case["input"]))
        fields = differences(expected, actual)
        critical = [p for p in fields if (".amount" in p or ".package" in p)
                    and (p.endswith((".value", ".min", ".max", ".unit", ".kind")) or p.endswith("]"))]
        results.append({"input": case["input"], "expected": expected, "rules": actual,
                        "specialist": baseline, "mismatched_fields": fields, "critical_quantity_errors": len(critical),
                        "rules_match": actual == expected, "specialist_match": baseline == expected})
    return {"dataset": corpus["version"], "rules_version": VERSION,
            "specialist_version": SPECIALIST_VERSION, "cases": results,
            "rules_correct": sum(r["rules_match"] for r in results),
            "specialist_correct": sum(r["specialist_match"] for r in results),
            "critical_quantity_errors": sum(r["critical_quantity_errors"] for r in results), "total": len(results)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    print(json.dumps(replay(json.loads(args.corpus.read_text(encoding="utf-8"))), indent=2, ensure_ascii=False))
