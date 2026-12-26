"""Replay reviewed ingredient structures without changing household data."""
import argparse
from fractions import Fraction
import json
from pathlib import Path
import re

from app.services.ingredient_parse import parse_ingredient
from platform_app.ingredient_backup import left_unread, read_line
from platform_app.ingredient_models import Amount, Choice, Interpretation, Requirement, needs_in
from platform_app.ingredient_parser import interpret, names_food, SAYS_AMOUNT, VERSION
from platform_app.units import unit_info

SPECIALIST_VERSION = "stockpot-ingredient-parser-1"

def projection(value):
    data = value.model_dump()
    for key in ("source_text", "parser_version", "needs_review"):
        data.pop(key, None)
    for requirement in needs_in(data):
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


# --- What a cook would understand ---------------------------------------------

# Words that describe a food and still make another product of it.
PRODUCTS = frozenset("canned dried ground smoked unsalted salted frozen crushed toasted shredded mashed hulled".split())


def _parts(amount: Amount):
    """An amount as (low, high, unit) for each term, or None when it has no number."""
    if amount.kind != "measured":
        return None
    return [(Fraction(term.value or term.min or 0), Fraction(term.value or term.max or 0), term.unit or "")
            for term in amount.sum or [amount]]


def _expected(written):
    """"2-3 tbsp" as [(2, 3, "tbsp")], "to taste" as None, and False for wording that no single amount can hold."""
    if written in ("to taste", "as needed", "unstated"):
        return None
    found = []
    for term in written.split(" + "):
        said = re.fullmatch(r"([\d/.]+)(?:-([\d/.]+))?(?: ([a-z ]+))?", term)
        if not said:
            return False
        found.append((Fraction(said[1]), Fraction(said[2] or said[1]), said[3] or ""))
    return found


def _food_words(name):
    """The words that say which food it is, in the singular."""
    words = re.findall(r"[^\W_]+", name.casefold())
    core = [word for word in words if word in PRODUCTS or names_food(word)] or words
    return {re.sub(r"(?:(?<=[osx])es|(?<!s)s)$", "", re.sub("ves$", "f", word)) for word in core}


def _names(need, food):
    return any(_food_words(food) == _food_words(name) for name in (need["food"], *need.get("also", [])))


def _same_kind(amount, measure):
    """Whether both are weights, or both volumes. Such a measure may be left out, since it says the same again."""
    kinds = [info[1] for written in (amount, measure) for term in (_expected(written) or [])[:1]
             if (info := unit_info(term[2], "us_customary"))]
    return len(kinds) == 2 and kinds[0] == kinds[1]


def faults(case, reading):
    """Each amount or food that a reading gives and the line does not say, or that it loses without a word."""
    found = []
    needs = [[need, *need.get("or", [])] for need in case["needs"]]
    if len(reading.requirements) != len(needs):
        found.append(f"{len(reading.requirements)} foods for {len(needs)}")
    for options, requirement in zip(needs, reading.requirements):
        if len(requirement.choices) != len(options):
            found.append(f"{len(requirement.choices)} choices for {len(options)}")
        for need, choice in zip(options, requirement.choices):
            if _parts(choice.amount) != _expected(need["amount"]):
                found.append(f"amount of {choice.food} for {need['amount']}")
            # "Tomatoes" is right for canned ones while "canned" is among the words left over.
            if not any(_names(need, name) for name in (choice.food, " ".join([choice.food, *reading.unresolved]))):
                found.append(f"{choice.food} for {need['food']}")
            if choice.package and _parts(choice.package) != _expected(need.get("holds", "")):
                found.append(f"size of {choice.food}")
            stated = [_expected(measure) for measure in need.get("measures", [])]
            if any(_parts(other.amount) not in stated for other in choice.equivalents):
                found.append(f"another measure of {choice.food}")
            if not reading.unresolved and len(choice.equivalents) < sum(not _same_kind(need["amount"], measure)
                                                                        for measure in need.get("measures", [])):
                found.append(f"lost a measure of {choice.food}")
    return found


def judge(case, reading):
    """"read", "unsure" when the reading shows that words or an amount are left over, or "wrong"."""
    pairs = [(need, choice) for each, requirement in zip(case["needs"], reading.requirements)
             for need, choice in zip([each, *each.get("or", [])], requirement.choices)]
    # Words left in the name stay in sight, as in "2 | glugs olive oil", so the amount beside them is no claim.
    if not pairs or any(SAYS_AMOUNT.search(choice.food.casefold()) or _food_words(need["food"]) < _food_words(choice.food)
                        and not _names(need, choice.food) for need, choice in pairs):
        return "wrong" if pairs and reading.parser_version != VERSION and faults(case, reading) else "unsure"
    if not left_unread(reading):
        return "wrong" if faults(case, reading) else "read"
    # With words left over, the amount and the food that it does show must be right.
    shown = {**case, "needs": case["needs"][:len(reading.requirements)]}
    lost = any(choice.amount.kind != "measured" for _, choice in pairs)
    return "wrong" if faults(shown, reading) and not lost else "unsure"


def compare(corpus):
    """How often the rules alone, and the rules with the backup, read a line, leave it unsure or get it wrong."""
    cases = []
    for case in corpus["cases"]:
        rules, both = interpret(case["line"]), read_line(case["line"])
        cases.append({"line": case["line"], "rules": judge(case, rules), "with_backup": judge(case, both),
                      "asked": left_unread(rules), "backup": projection(both) if both != rules else None,
                      "faults": faults(case, both) if both != rules else []})
    return {"dataset": corpus["version"], "total": len(cases),
            **{reader: {result: sum(case[reader] == result for case in cases) for result in ("read", "unsure", "wrong")}
               for reader in ("rules", "with_backup")},
            "asked": sum(case["asked"] for case in cases), "answered": sum(case["backup"] is not None for case in cases),
            "refused": [case["line"] for case in cases if case["asked"] and case["backup"] is None], "cases": cases}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    corpus = json.loads(args.corpus.read_text(encoding="utf-8"))
    report = compare(corpus) if "needs" in corpus["cases"][0] else replay(corpus)
    print(json.dumps(report, indent=2, ensure_ascii=False))
