"""Score engineering proposals against reviewed references without a database or provider."""
import argparse
from collections import Counter
from fractions import Fraction
import json
from pathlib import Path

from platform_app.conversion import MARKER, keeps_wording
from platform_app.conversion_generate import check
from platform_app.interchange import InterchangeError, parse_interchange, validate_for_edit
from platform_app.owner_work import Invalid

VERSION = "conversion-graph/2"


def _references(document, graph):
    steps = {line["id"] for line in document["steps"]}
    ingredients = {line["id"] for line in document["ingredients"]}
    actions = {a["id"] for a in graph["actions"]}
    outputs = {o["id"] for a in graph["actions"] for o in a["outputs"]}
    checks = []
    for action in graph["actions"]:
        checks.append(action["step_id"] in steps)
        checks += [prior in actions for prior in action.get("prerequisites", [])]
        checks += [item["source_id"] in (ingredients if item["source"] == "ingredient" else outputs)
                   for item in action.get("inputs", [])]
    declared = {item.get("reference") for a in graph["actions"] for item in a.get("inputs", []) + a["outputs"]} - {None}
    written = {token for line in document["steps"] for token in MARKER.findall(line["text"])}
    checks += [token in written for token in sorted(declared)]
    return {"valid": sum(checks), "total": len(checks)}


def _acyclic(graph):
    producer = {o["id"]: a["id"] for a in graph["actions"] for o in a["outputs"]}
    pending = {a["id"]: set(a.get("prerequisites", [])) | {producer.get(i["source_id"]) for i in a.get("inputs", [])
                                                        if i["source"] == "output"} for a in graph["actions"]}
    while pending:
        ready = [identity for identity, priors in pending.items() if not priors & pending.keys()]
        if not ready:
            return False
        for identity in ready:
            del pending[identity]
    return True


def _timing(graph):
    """Known durations per prose step. Action identities differ between drafts."""
    return Counter((a["step_id"], name, str(Fraction(a[name]))) for a in graph["actions"]
                   for name in ("active_minutes", "passive_minutes") if a.get(name) is not None)


def _uses(graph):
    return Counter((a["step_id"], i["source"], i["source_id"]) for a in graph["actions"]
                   for i in a.get("inputs", []) if i["source"] == "ingredient")


def _amounts(graph):
    return Counter((a["step_id"], i["source_id"], str(i.get("quantity")), str(i.get("fraction")), bool(i.get("remainder")))
                   for a in graph["actions"] for i in a.get("inputs", [])
                   if i.get("quantity") is not None or i.get("fraction") is not None or i.get("remainder"))


def _conservation(graph):
    """Count ingredients whose allocations do not add up to their declared total."""
    totals = {t["ingredient_id"]: Fraction(t["quantity"]) for t in graph["totals"]}
    uses = {}
    for action in graph["actions"]:
        for item in action.get("inputs", []):
            if item["source"] == "ingredient":
                uses.setdefault(item["source_id"], []).append(item)
    violations = 0
    for identity in totals.keys() | uses.keys():
        items = uses.get(identity, [])
        measured = [i for i in items if i.get("quantity") is not None or i.get("fraction") is not None]
        remainders = sum(bool(i.get("remainder")) for i in items)
        if identity not in totals:
            violations += bool(remainders or (measured and graph["complete"]))
            continue
        total = totals[identity]
        used = sum((Fraction(i["quantity"]) if i.get("quantity") is not None else Fraction(i["fraction"]) * total
                    for i in measured), Fraction())
        complete_split = items and len(measured) == len(items)
        violations += bool(not items or used > total or remainders > 1 or (remainders and used == total)
                           or (complete_split and used != total))
    return violations


def _omitted_steps(graph, expected):
    """Expected steps that no action covers."""
    return len({a["step_id"] for a in expected["actions"]} - {a["step_id"] for a in graph["actions"]})


def score(case):
    source, proposal, expected = case["source"], case["proposal"], case["expected"]
    graph = proposal["engineering"]
    references = _references(proposal, graph)
    found, wanted = _timing(graph), _timing(expected)
    timing = {"expected": sum(wanted.values()), "matched": sum((found & wanted).values()),
              "invented": sum((found - wanted).values())}
    critical = _omitted_steps(graph, expected)
    omitted = sum((_uses(expected) - _uses(graph)).values()) + critical
    invented = sum((_amounts(graph) - _amounts(expected)).values())
    repairs = sum(((_amounts(graph) - _amounts(expected)) + (_amounts(expected) - _amounts(graph))
                   + (found - wanted) + (wanted - found)
                   + (_uses(graph) - _uses(expected)) + (_uses(expected) - _uses(graph))).values())
    result = {"id": case["id"], "references": references, "acyclic": _acyclic(graph),
              "invalid_edges": references["total"] - references["valid"], "critical_omissions": critical,
              "prose_preserved": keeps_wording(source, proposal), "timing": timing, "omissions": omitted,
              "invented_amounts": invented, "conservation_violations": _conservation(graph), "repairs": repairs}
    failures = [name for name, failed in (
        ("references", references["valid"] != references["total"]), ("cycle", not result["acyclic"]),
        ("prose", not result["prose_preserved"]),
        ("timing", timing["invented"] or timing["matched"] != timing["expected"]),
        ("omissions", omitted), ("invented_amounts", invented),
        ("conservation", result["conservation_violations"])) if failed]
    return {**result, "failures": failures, "passed": not failures}


def score_response(case):
    """A pasted answer is read the way an exchange reads it, then scored as a proposal."""
    try:
        proposal, _ = validate_for_edit(parse_interchange(case["format"], case["response"]), case["source"])
    except InterchangeError as exc:
        return {"id": case["id"], "paths": [error["path"] for error in exc.errors],
                "failures": ["malformed"], "passed": False}
    return score({**case, "proposal": proposal})


def score_answer(case):
    """A queued answer is checked the way the worker checks it, then scored as a proposal."""
    try:
        result = check(case["source"], case["id"], case["answer"])
    except Invalid as error:
        failure, reason = "malformed", str(error)
    else:
        if result["decision"] == "graph":
            return score({**case, "proposal": {**case["source"], "engineering": result["engineering"]}})
        failure, reason = "abstention", None
    # Nothing was proposed, so every expected step is missing.
    return {"id": case["id"], "critical_omissions": _omitted_steps({"actions": []}, case["expected"]),
            "reason": reason, "failures": [failure], "passed": False}


def _case(case):
    if "answer" in case:
        return score_answer(case)
    return score_response(case) if "response" in case else score(case)


def replay(corpus):
    cases = [_case(case) for case in corpus["cases"]]
    return {"dataset": corpus["version"], "scorer_version": VERSION, "cases": cases,
            "passed": sum(case["passed"] for case in cases), "total": len(cases),
            # A proposal needs manual repair when it failed, abstained or differs from the reviewed graph.
            "repair_share": {"needed": sum(not case["passed"] or case.get("repairs", 0) > 0 for case in cases),
                             "total": len(cases)},
            "failures": dict(sorted(Counter(name for case in cases for name in case["failures"]).items()))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus", type=Path)
    args = parser.parse_args()
    print(json.dumps(replay(json.loads(args.corpus.read_text(encoding="utf-8"))), indent=2, sort_keys=True))
