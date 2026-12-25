"""Advice on whether repeated runs support reviewing one model against another. It changes no model.

`judge` holds every rule and is pure. The routes load the evidence of finished runs, which never change,
and call it again on every read. Change `RULES` whenever a rule here changes.
"""
from collections import Counter
from datetime import datetime, timezone
from fractions import Fraction
import json
import statistics
from typing import Annotated, Literal, NotRequired, TypedDict

from fastapi import Depends, HTTPException
from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from platform_app import evaluation, evaluation_queue, evaluation_runs, evaluation_workflows as workflows, operations
from platform_app.database import one, read_transaction
from platform_app.lists import capped
from platform_app.persistence import encode, execute, uid

RULES = "qualification/1"
VARIABLE = "model"
PASSES_NEEDED = 2
LIST_LIMIT = 50
SIDES = ("baseline", "candidate")
# A verdict on a model needs every one of these equal. The scorer has a check of its own.
VERSIONS = ("workflow", "prompt", "schema", "validator", "preprocessing", "request")
RATIOS = {"pass_share": "Share of answers that passed", "ingredient_precision": "Ingredient precision",
          "ingredient_recall": "Ingredient recall", "step_precision": "Step precision",
          "step_recall": "Step recall", "group_retention": "Group retention"}
COUNTS = {"missing_lines": "Missing lines", "extra_lines": "Extra lines", "wrong_numbers": "Lines with wrong numbers",
          "duplicate_ingredients": "Duplicate ingredients", "step_order_violations": "Steps out of order",
          "rejected_answers": "Rejected answers"}
LINES = {"line_lost": "Right less often than for the baseline",
         "group_lost": "Under the right group less often than for the baseline",
         "line_wrong": "Wrong or extra more often than for the baseline",
         "steps_swapped": "In the wrong order more often than for the baseline"}
FINDINGS = {"unsafe_merge": "Unsafe merges", "privacy_failure": "Privacy failures",
            "overwritten_correction": "Overwritten corrections"}
NOT_MEASURED = {"correction_effort": "Correction effort", "units": "Units", "yield": "Yield", "title": "Title"}


# --- The rules --------------------------------------------------------------------

def judge(baseline, candidate, findings):
    """The report on two sets of run evidence. Reads only its arguments."""
    sides = {"baseline": _ordered(baseline), "candidate": _ordered(candidate)}
    runs = [run for side in SIDES for run in sides[side]]
    live = [run for run in runs if run["kind"] == "queued"]
    cases = {case["id"]: case for run in live for case in run["cases"]}
    sendable = [case for case in cases.values() if not case["blocked"]]
    failed = _prerequisites(sides)
    blockers = [] if failed else [
        *_invented_numbers(sides, sendable), *_broken_regressions(sides, sendable),
        *({"code": "recorded_finding", "message": f"Recorded by a person: {FINDINGS[finding['kind']].lower()}.",
           **finding} for finding in findings)]
    drops = [] if failed else _drops(sides, sendable)
    rows = [] if failed else _cases(sides, sendable, {blocker.get("case_id") for blocker in blockers})
    recorded = {finding["kind"] for finding in findings}
    dataset = _shared([run["dataset"] for run in runs], key="manifest_sha256")
    return {
        "verdict": "insufficient_evidence" if failed else "blocked" if blockers
        else "needs_rationale" if drops else "eligible_for_review",
        "rules": RULES, "dataset": dataset, "workflow": _shared([run["workflow"] for run in live]),
        "versions": _shared([run["versions"] for run in live]),
        **{side: _set(sides[side]) for side in SIDES},
        "failed_prerequisites": failed, "blockers": blockers, "drops": drops, "findings": findings,
        "cautions": [] if failed else _cautions(sides),
        "not_measured": [
            *([] if any(case["split"] == "regression" for case in sendable)
              else [{"code": "regression", "label": "Regressions"}]),
            *({"code": code, "label": label} for code, label in {**FINDINGS, **NOT_MEASURED}.items()
              if code not in recorded)],
        "not_sent": [{"case_id": case["id"], "split": case["split"], "source_family": case["source_family"],
                      "reason": case["blocked"]} for case in cases.values() if case["blocked"]],
        "cases": rows,
        "splits": None if failed else _splits(sides, sendable, {row["id"] for row in rows if row["changed"]}),
    }


def _ordered(runs):
    return sorted(runs, key=lambda run: (run["started_at"], run["run_id"]))


def _shared(values, key=None):
    """The value every run has, or None when they disagree."""
    said = {encode(value[key] if key else value) for value in values}
    return values[0] if len(said) == 1 else None


def _answers(runs, case_id=None):
    """Every answer a set gave itself, in a fixed order. A saved answer belongs to another attempt."""
    return [{"run_id": run["run_id"], **attempt} for run in runs for attempt in run["attempts"]
            if attempt["result"] and case_id in (None, attempt["case_id"])]


def _link(answer):
    return {"run_id": answer["run_id"], "repetition": answer["repetition"], "attempt_id": answer["id"]}


def _about(case):
    return {"case_id": case["id"], "split": case["split"], "source_family": case["source_family"]}


def _independent_passes(run):
    """Repetitions in which every case that can be sent has an answer of its own."""
    wanted = {case["id"] for case in run["cases"] if not case["blocked"]}
    answered = {}
    for attempt in run["attempts"]:
        if attempt["result"]:
            answered.setdefault(attempt["repetition"], set()).add(attempt["case_id"])
    return sum(wanted <= cases for cases in answered.values())


def _verified(run):
    return run["kind"] == "queued" and run["identity"]["exact"]["supported"]


def _identities(runs):
    return {(run["identity"]["executed_model"], run["identity"]["model_revision"], run["identity"]["sha256"])
            for run in runs if _verified(run)}


def _prerequisites(sides):
    """Everything that keeps the runs from supporting a verdict, in a fixed order."""
    failed = []

    def fail(code, message, side=None, run=None, **values):
        failed.append({"code": code, "message": message, "side": side, "run_id": run and run["run_id"], **values})

    placed = [(side, run) for side in SIDES for run in sides[side]]
    live = [(side, run) for side, run in placed if run["kind"] == "queued"]

    def values(name):
        return {encode(run[name]) for _, run in live}

    for side, run in live:
        if run["state"] != "complete":
            fail("run_not_complete", f"A {side} run is {run['state']}, not complete.", side, run)
    for side, run in placed:
        if run["kind"] != "queued":
            fail("offline_run", f"A {side} run is an offline replay, which asks no model.", side, run)
    if len({run["dataset"]["manifest_sha256"] for _, run in placed}) > 1:
        fail("manifest_differs", "The runs used different fixtures.")
    if len(values("workflow")) > 1:
        fail("workflow_differs", "The runs used different workflows.")
    if len({run["versions"]["scorer"] for _, run in live}) > 1:
        fail("scorer_differs", "The runs were scored by different rules.")
    by_workflow = {}
    for _, run in live:
        by_workflow.setdefault(run["workflow"], []).append(run["versions"])
    changed = [name for name in VERSIONS
               if any(len({versions[name] for versions in group}) > 1 for group in by_workflow.values())]
    if changed:
        fail("versions_differ", f"The runs used different versions of: {', '.join(changed)}.", versions=changed)
    if workflows.HYBRID in by_workflow:
        fail("workflow_not_scored", "Hybrid verification scores the draft made without a model, "
                                    "so it cannot show how good the model is.")
    for side in SIDES:
        passes = sum(_independent_passes(run) for run in sides[side])
        saved = sum(attempt["saved"] for run in sides[side] for attempt in run["attempts"])
        if passes < PASSES_NEEDED:
            fail("too_few_passes", f"The {side} set has {passes} of the {PASSES_NEEDED} independent passes it needs. "
                 "A pass with a saved or missing answer does not count.", side,
                 independent_pass_count=passes, saved_answer_count=saved)
    for side, run in live:
        if not _verified(run):
            fail("identity_unverified", f"The model of a {side} run is not verified.", side, run,
                 reasons=run["identity"]["exact"]["reasons"])
    for side in SIDES:
        if len(_identities(sides[side])) > 1:
            fail("identity_mixed", f"The {side} runs used more than one model, revision or model file.", side)
    files = [{sha256 for _, _, sha256 in _identities(sides[side])} for side in SIDES]
    if len(files[0]) == 1 and files[0] == files[1]:
        fail("same_model", "Both sets ran the same model file, so no model was compared.")
    return failed


def _said(numbers):
    return ", ".join(numbers) if numbers else "no number"


def _invented(answer, recipe_numbers):
    """Numbers one answer states that the expected recipe does not have there, with a key to match them by."""
    score = answer["result"]["score"]
    for item in score["wrong_numbers"]["items"]:
        expected, actual = item["expected_numbers"], item["actual_numbers"]
        remaining = iter(expected)
        if all(number in remaining for number in actual):
            continue  # Numbers are only missing, so the line states nothing false.
        surplus = list((Counter(actual) - Counter(expected)).elements())
        yield ((item["field"], item["expected_text"], tuple(actual)),
               {"field": item["field"], "line": item["actual_text"], "numbers": surplus or actual,
                "expected_numbers": expected},
               f"This line has {_said(actual)} where the expected recipe has {_said(expected)}.")
    for field in ("ingredients", "steps"):
        for line in score[f"extra_{field}"]["items"]:
            unknown = [number for number in dict.fromkeys(evaluation.extract_numbers(line))
                       if number not in recipe_numbers]
            if unknown:
                yield ((field, None, line), {"field": field, "line": line, "numbers": unknown, "expected_numbers": []},
                       f"This extra line has {_said(unknown)}, which is nowhere in the expected recipe.")


def _invented_numbers(sides, cases):
    found = []
    for case in cases:
        numbers = {number for field in ("ingredients", "steps") for line in case["expected"].get(field, [])
                   for number in evaluation.extract_numbers(line["text"])}
        known = {key for answer in _answers(sides["baseline"], case["id"]) for key, _, _ in _invented(answer, numbers)}
        for answer in _answers(sides["candidate"], case["id"]):
            for key, line, message in _invented(answer, numbers):
                found.append({"code": "invented_number",
                              "message": message + (" A baseline answer has it too." if key in known else ""),
                              **_about(case), **_link(answer), **line, "in_baseline": key in known})
    return found


def _passed(answers):
    return {"hits": sum(answer["result"]["score"]["passed"] for answer in answers), "total": len(answers)}


def _broken_regressions(sides, cases):
    found = []
    for case in cases:
        if case["split"] != "regression":
            continue
        answers = {side: _answers(sides[side], case["id"]) for side in SIDES}
        before, after = (_passed(answers[side]) for side in SIDES)
        if after["hits"] * before["total"] < before["hits"] * after["total"]:
            found.append({
                "code": "broken_regression",
                "message": f"This regression case passed {before['hits']} of {before['total']} for the baseline "
                           f"and {after['hits']} of {after['total']} for the candidate.",
                **_about(case), "baseline": before, "candidate": after,
                "evidence": [_link(answer) for answer in answers["candidate"]
                             if not answer["result"]["score"]["passed"]]})
    return found


def _measure(answer, name):
    """One number for one answer. None when the scorer had nothing to divide by."""
    score = answer["result"]["score"]
    if name == "pass_share":
        return int(score["passed"])
    if name == "rejected_answers":
        return int(answer["result"]["outcome"] == "rejected")
    if name == "missing_lines":
        return score["missing_ingredients"]["count"] + score["missing_steps"]["count"]
    if name == "extra_lines":
        return score["extra_ingredients"]["count"] + score["extra_steps"]["count"]
    if name == "duplicate_ingredients":
        return score["duplicate_ingredient_errors"]["count"]
    return score[name]["count"] if name in COUNTS else score[name]


def _drops(sides, cases):
    """Every measure on which the candidate does worse for one case. A gain elsewhere hides none."""
    found = []
    for case in cases:
        before, after = (_answers(sides[side], case["id"]) for side in SIDES)
        for name, label in {**RATIOS, **COUNTS}.items():
            known = [[(answer, value) for answer in answers if (value := _measure(answer, name)) is not None]
                     for answers in (before, after)]
            if not all(known):
                continue
            means = [round(statistics.fmean(value for _, value in pairs), 4) for pairs in known]
            sign = 1 if name in RATIOS else -1
            if sign * means[1] >= sign * means[0]:
                continue
            said = [f"{mean:.2%}" if name in RATIOS else f"{mean:g} per pass" for mean in means]
            found.append({
                "code": name, "message": f"{label} {'fell' if sign > 0 else 'rose'} from {said[0]} to {said[1]}.",
                **_about(case), "baseline": means[0], "candidate": means[1],
                "evidence": [_link(answer) for answer, value in known[1] if sign * value < sign * means[0]]})
        found += [*_new_disagreements(case, before, after), *_worse_lines(case, before, after)]
    return found


def _mistakes(case, answer):
    """What one answer has wrong, line by line, as the scorer reads lines."""
    output, score = answer["result"]["output"] or {}, answer["result"]["score"]

    def lines(recipe, *names):
        return Counter((field, *(evaluation.normalize_text(line.get(name) or "") for name in names))
                       for field in ("ingredients", "steps") for line in recipe.get(field) or [])

    expected, stated = lines(case["expected"], "text"), lines(output, "text")
    grouped = Counter({line: count for line, count in lines(case["expected"], "text", "group").items() if line[2]})
    return {"line_lost": expected - stated, "group_lost": grouped - lines(output, "text", "group"),
            "line_wrong": stated - expected,
            "steps_swapped": Counter(tuple(item["expected_order"]) for item in score["step_order_violations"]["items"])}


def _worse_lines(case, before, after):
    """Lines the candidate has wrong more often. Totals are equal when it gains one line and loses another."""
    written = {(field, evaluation.normalize_text(line["text"])): line["text"]
               for recipe in (*(answer["result"]["output"] or {} for answer in after), case["expected"])
               for field in ("ingredients", "steps") for line in recipe.get(field) or []}
    old, new = ([_mistakes(case, answer) for answer in answers] for answers in (before, after))
    found, lost = [], set()
    for code, label in LINES.items():
        counts = [sum((mistakes[code] for mistakes in side), Counter()) for side in (old, new)]
        worse = [key for key, count in counts[1].items() if count * len(old) > counts[0][key] * len(new)]
        if code == "line_lost":
            lost = set(worse)
        if code == "group_lost":
            worse = [key for key in worse if key[:2] not in lost]
        if worse:
            texts = list(dict.fromkeys(text for key in worse for text in (
                key if code == "steps_swapped" else [written[key[:2]]])))
            found.append({"code": code, "message": f"{label}: {', '.join(f'“{text}”' for text in texts)}.",
                          **_about(case), "lines": texts,
                          "evidence": [_link(answer) for answer, mistakes in zip(after, new)
                                       if any(mistakes[code][key] for key in worse)]})
    return found


def _new_disagreements(case, before, after):
    """Lines whose numbers are wrong in a way no baseline answer has. Counts and recall can stay equal."""
    def wrong(answer):
        return {(item["field"], item["expected_text"], tuple(item["actual_numbers"])): item
                for item in answer["result"]["score"]["wrong_numbers"]["items"]}

    known = {key for answer in before for key in wrong(answer)}
    fresh = {}
    for answer in after:
        for key, item in wrong(answer).items():
            if key not in known:
                fresh.setdefault(key, (item, []))[1].append(_link(answer))
    return [{"code": "new_number_disagreement",
             "message": f"This line has {_said(item['actual_numbers'])} where the expected recipe has "
                        f"{_said(item['expected_numbers'])}. No baseline answer has that.",
             **_about(case), "field": item["field"], "line": item["actual_text"], "numbers": item["actual_numbers"],
             "expected_numbers": item["expected_numbers"], "evidence": links} for item, links in fresh.values()]


def _cautions(sides):
    builds = [{attempt["runtime_build"] for run in sides[side] for attempt in run["attempts"] if attempt["sent"]}
              for side in SIDES]
    if builds[0] == builds[1] and len(builds[0]) == 1 and None not in builds[0]:
        return []
    return [{"code": "runtime_differs",
             "message": "The sets did not report one equal runtime build, so the runtime could explain a change."}]


def _set(runs):
    live = [run for run in runs if run["kind"] == "queued"]
    attempts = [attempt for run in live for attempt in run["attempts"]]
    answers = _answers(live)
    timed = [answer for answer in answers if answer["completed"]]
    identities = _identities(runs)
    verified = len(identities) == 1 and all(_verified(run) for run in runs)
    return {
        "model": dict(zip(("alias", "revision", "sha256"), *identities)) if verified else None,
        "runtime_builds": sorted({attempt["runtime_build"] for attempt in attempts if attempt["runtime_build"]}),
        "runs": [{**{name: run[name] for name in ("run_id", "kind", "state", "started_at", "requested_model")},
                  "verified": _verified(run),
                  "reasons": run["identity"]["exact"]["reasons"] if run["kind"] == "queued" else []} for run in runs],
        "measurements": {
            "independent_pass_count": sum(_independent_passes(run) for run in live),
            "independent_answer_count": len(answers), "saved_answer_count": sum(attempt["saved"] for attempt in attempts),
            "call_count": sum(attempt["calls"] for attempt in attempts),
            "failures": {
                "rejected": sum(answer["result"]["outcome"] == "rejected" for answer in answers),
                "no_answer": sum(attempt["state"] == "failed" and not attempt["result"]
                                 and attempt["error_code"] != "not_sendable" for attempt in attempts),
                "not_sent": sum(attempt["error_code"] == "not_sendable" for attempt in attempts)},
            "active": evaluation_queue.spread([answer["active_seconds"] for answer in timed]),
            "queue": evaluation_queue.spread([answer["queue_seconds"] for answer in timed]),
            "correction_effort": None},
    }


def _shares(answers):
    """How often a set gave each distinct answer, whatever its number of passes or their order."""
    said = Counter(encode({name: answer["result"][name] for name in ("outcome", "output", "review")})
                   for answer in answers)
    return {answer: Fraction(count, len(answers)) for answer, count in said.items()}


def _cases(sides, cases, blocked):
    rows = []
    for case in cases:
        answers = {side: _answers(sides[side], case["id"]) for side in SIDES}
        rows.append({"id": case["id"], "split": case["split"], "source_family": case["source_family"],
                     "changed": case["id"] in blocked or _shares(answers["baseline"]) != _shares(answers["candidate"]),
                     **{side: {"passed": _passed(answers[side]),
                               "consistency": evaluation_queue.consistency(
                                   [answer["result"] for answer in answers[side]]),
                               "evidence": [{**_link(answer), "passed": answer["result"]["score"]["passed"]}
                                            for answer in answers[side]]} for side in SIDES}})
    return rows


def _splits(sides, cases, changed):
    """Scores by split and source family, never pooled into one number."""

    def scores(members, split):
        reports = {}
        for side in SIDES:
            answers = [answer for case in members for answer in _answers(sides[side], case["id"])]
            family_of = {case["id"]: case["source_family"] for case in members}
            rows = [{"split": split, "source_family": family_of[answer["case_id"]], "score": answer["result"]["score"], "error": None,
                     "elapsed_ms": None, "checks": evaluation.CHECKS} for answer in answers]
            report = {"cases": rows, "splits": {split: evaluation.aggregate_split(rows)}}
            reports[side] = {"passed": _passed(answers), **evaluation_runs.split_side(report, split)}
        return {"case_count": len(members), **reports}

    result = {}
    for split in evaluation.ALLOWED_SPLITS:
        members = [case for case in cases if case["split"] == split]
        if members:
            families = dict.fromkeys(case["source_family"] for case in members)
            grouped = {family: [case for case in members if case["source_family"] == family] for family in families}
            result[split] = {**scores(members, split), "sources": [
                {"source_family": family, **scores(group, split),
                 "changed_cases": [case["id"] for case in group if case["id"] in changed]}
                for family, group in grouped.items()]}
    return result


# --- Loading, saving and the routes -------------------------------------------------

def _written(value):
    if not value.strip():
        raise ValueError("Write a reason.")
    return value


Reason = Annotated[str, Field(min_length=1, max_length=2000), AfterValidator(_written)]
RunIds = Annotated[list[Annotated[str, Field(min_length=1, max_length=128)]], Field(min_length=1, max_length=10)]


class Finding(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["unsafe_merge", "privacy_failure", "overwritten_correction"]
    reason: Reason


class Comparison(BaseModel):
    """The variable is checked after the saved reply, so a reused key with another one conflicts."""
    model_config = ConfigDict(extra="forbid", strict=True)
    variable: str = Field(min_length=1, max_length=128)
    baseline_run_ids: RunIds
    candidate_run_ids: RunIds
    findings: list[Finding] = Field(default=[], max_length=20)


class SaveRequest(Comparison):
    operation_id: str = Field(min_length=1, max_length=128)
    rationale: Reason | None = None


# What the routes reply. These only document: a reply is sent as it was made or saved, and nothing checks it
# against them but tests/test_platform_u17a.py.
Verdict = Literal["insufficient_evidence", "blocked", "needs_rationale", "eligible_for_review"]


class PassedCount(TypedDict):
    hits: int
    total: int


class AnswerLink(TypedDict):
    run_id: str
    repetition: int
    attempt_id: str


class JudgedAnswer(AnswerLink):
    passed: bool


class ReportReason(evaluation_queue.CodedMessage):
    """One reason of any kind. It is about a run, a case or neither, and says no more than its rule knows."""
    side: NotRequired[Literal["baseline", "candidate"] | None]
    run_id: NotRequired[str | None]
    repetition: NotRequired[int]
    attempt_id: NotRequired[str]
    case_id: NotRequired[str]
    split: NotRequired[str]
    source_family: NotRequired[str]
    field: NotRequired[str]
    line: NotRequired[str]
    lines: NotRequired[list[str]]
    numbers: NotRequired[list[str]]
    expected_numbers: NotRequired[list[str]]
    in_baseline: NotRequired[bool]
    kind: NotRequired[str]
    reason: NotRequired[str]
    reasons: NotRequired[list[evaluation_queue.CodedMessage]]
    versions: NotRequired[list[str]]
    independent_pass_count: NotRequired[int]
    saved_answer_count: NotRequired[int]
    baseline: NotRequired[PassedCount | float]
    candidate: NotRequired[PassedCount | float]
    evidence: NotRequired[list[AnswerLink]]


class JudgedDataset(TypedDict):
    manifest_id: str
    dataset_version: str
    manifest_sha256: str


class VerifiedModel(TypedDict):
    alias: str
    revision: str
    sha256: str


class JudgedRun(TypedDict):
    run_id: str
    kind: Literal["offline", "queued"]
    state: Literal["pending", "running", "complete", "failed", "cancelled"]
    started_at: str
    requested_model: str | None
    verified: bool
    reasons: list[evaluation_queue.CodedMessage]


class SetFailures(TypedDict):
    rejected: int
    no_answer: int
    not_sent: int


class SetMeasurements(TypedDict):
    independent_pass_count: int
    independent_answer_count: int
    saved_answer_count: int
    call_count: int
    failures: SetFailures
    active: evaluation_queue.TimeSpread
    queue: evaluation_queue.TimeSpread
    correction_effort: None


class JudgedSet(TypedDict):
    model: VerifiedModel | None
    runtime_builds: list[str]
    runs: list[JudgedRun]
    measurements: SetMeasurements


class RecordedFinding(TypedDict):
    kind: Literal["unsafe_merge", "privacy_failure", "overwritten_correction"]
    reason: str


class UnmeasuredTopic(TypedDict):
    code: str
    label: str


class UnsentCase(TypedDict):
    case_id: str
    split: str
    source_family: str
    reason: str


class JudgedCaseSide(TypedDict):
    passed: PassedCount
    consistency: Literal["same", "changed", "not_measured"]
    evidence: list[JudgedAnswer]


class JudgedCase(TypedDict):
    id: str
    split: str
    source_family: str
    changed: bool
    baseline: JudgedCaseSide
    candidate: JudgedCaseSide


class SetScores(evaluation_runs.PooledMetrics):
    passed: PassedCount


class SourceScores(TypedDict):
    source_family: str
    case_count: int
    baseline: SetScores
    candidate: SetScores
    changed_cases: list[str]


class SplitReport(TypedDict):
    case_count: int
    baseline: SetScores
    candidate: SetScores
    sources: list[SourceScores]


class QualificationReport(TypedDict):
    variable: str
    verdict: Verdict
    rules: str
    dataset: JudgedDataset | None
    workflow: str | None
    versions: dict[str, str] | None
    baseline: JudgedSet
    candidate: JudgedSet
    failed_prerequisites: list[ReportReason]
    blockers: list[ReportReason]
    drops: list[ReportReason]
    findings: list[RecordedFinding]
    cautions: list[evaluation_queue.CodedMessage]
    not_measured: list[UnmeasuredTopic]
    not_sent: list[UnsentCase]
    cases: list[JudgedCase]
    splits: dict[str, SplitReport] | None


class StoredQualification(TypedDict):
    qualification_id: str
    verdict: Verdict


class ListedQualification(StoredQualification):
    variable: str
    created_at: str
    baseline_run_ids: list[str]
    candidate_run_ids: list[str]


class QualificationList(TypedDict):
    qualifications: list[ListedQualification]
    qualifications_truncated: bool


class SavedVerdict(TypedDict):
    verdict: Verdict
    rules: str


class OpenedQualification(TypedDict):
    qualification_id: str
    created_at: str
    created_by: str
    rationale: str | None
    saved: SavedVerdict
    report: QualificationReport


def _load(connection, row):
    """One run as `judge` reads it. An offline replay asked no model, so it only has its dataset."""
    manifest = json.loads(row["manifest"])
    shared = {"run_id": row["id"], "kind": row["kind"], "state": row["state"], "started_at": row["started_at"],
              "workflow": row["baseline"], "versions": manifest["versions"],
              "dataset": {name: manifest[name] for name in ("manifest_id", "dataset_version", "manifest_sha256")}}
    if row["kind"] == "offline":
        return {**shared, "requested_model": None, "identity": None, "cases": [], "attempts": []}
    return {**shared, **evaluation_queue.evidence(connection, row)}


def _rows(connection, actor, payload):
    if payload.variable != VARIABLE:
        raise HTTPException(422, "Only the model can be compared")
    ids = [*payload.baseline_run_ids, *payload.candidate_run_ids]
    if len(set(ids)) != len(ids):
        raise HTTPException(422, "Choose each run once")
    return {side: [evaluation_queue.run_row(connection, actor, run_id) for run_id in chosen]
            for side, chosen in zip(SIDES, (payload.baseline_run_ids, payload.candidate_run_ids))}


def _report(connection, rows, findings):
    baseline, candidate = ([_load(connection, row) for row in rows[side]] for side in SIDES)
    return {"variable": VARIABLE, **judge(baseline, candidate, findings)}


def _findings(payload):
    return [finding.model_dump() for finding in payload.findings]


def save(connection, actor, payload):
    """Keep the runs, what was recorded about them and the verdict that the server reaches now."""
    rows = _rows(connection, actor, payload)
    for row in (row for side in SIDES for row in rows[side]):
        if row["state"] in ("pending", "running"):
            raise HTTPException(409, {"message": "Wait until every chosen run has ended",
                                      "run_id": row["id"], "state": row["state"]})
    findings = _findings(payload)
    verdict = _report(connection, rows, findings)["verdict"]
    if verdict == "needs_rationale" and payload.rationale is None:
        raise HTTPException(422, "Write why the lower quality is acceptable")
    qualification_id = uid()
    execute(connection, """INSERT INTO evaluation_qualifications (id, household_id, actor_id, variable, findings,
        rationale, verdict, rules, created_at) VALUES (:id, :household, :actor, :variable, :findings, :rationale,
        :verdict, :rules, :at)""", id=qualification_id, household=actor["household_id"], actor=actor["id"],
        variable=payload.variable, findings=encode(findings), rationale=payload.rationale, verdict=verdict,
        rules=RULES, at=datetime.now(timezone.utc).isoformat())
    for side in SIDES:
        for row in rows[side]:
            execute(connection, """INSERT INTO evaluation_qualification_runs (qualification_id, run_id, side)
                VALUES (:id, :run, :side)""", id=qualification_id, run=row["id"], side=side)
    return {"qualification_id": qualification_id, "verdict": verdict}


def _saved_runs(connection, qualification_id):
    rows = execute(connection, """SELECT r.*, q.side FROM evaluation_qualification_runs q
        JOIN evaluation_runs r ON r.id = q.run_id WHERE q.qualification_id = :id ORDER BY r.started_at, r.id""",
        id=qualification_id).mappings().all()
    return {side: [row for row in rows if row["side"] == side] for side in SIDES}


def _summary(connection, row):
    runs = _saved_runs(connection, row["id"])
    return {"qualification_id": row["id"], **{name: row[name] for name in ("variable", "verdict", "created_at")},
            **{f"{side}_run_ids": [run["id"] for run in runs[side]] for side in SIDES}}


def read(connection, actor, qualification_id):
    row = one(connection, """SELECT q.*, u.username FROM evaluation_qualifications q JOIN users u ON u.id = q.actor_id
        WHERE q.id = :id AND q.household_id = :household""", id=qualification_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Qualification not found")
    return {"qualification_id": row["id"], "created_at": row["created_at"], "created_by": row["username"],
            "rationale": row["rationale"], "saved": {"verdict": row["verdict"], "rules": row["rules"]},
            "report": _report(connection, _saved_runs(connection, row["id"]), json.loads(row["findings"]))}


def install(app, authenticate, engine):
    @app.post("/api/evaluation-runs/compare", responses={200: {"model": QualificationReport}})
    def compare_evaluation_runs(payload: Comparison, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return _report(connection, _rows(connection, actor, payload), _findings(payload))

    @app.post("/api/evaluation-qualifications", status_code=201, responses={201: {"model": StoredQualification}})
    def save_evaluation_qualification(payload: SaveRequest, actor=Depends(authenticate)):
        return operations.run(engine, actor, payload.operation_id, "evaluation.qualify", operations.sent(payload),
                              lambda connection: save(connection, actor, payload), about=[])

    @app.get("/api/evaluation-qualifications", responses={200: {"model": QualificationList}})
    def evaluation_qualifications(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            rows = execute(connection, """SELECT * FROM evaluation_qualifications WHERE household_id = :household
                ORDER BY created_at DESC, id DESC LIMIT :limit""", household=actor["household_id"],
                limit=LIST_LIMIT + 1).mappings().all()
            return capped("qualifications", [_summary(connection, row) for row in rows], LIST_LIMIT)

    @app.get("/api/evaluation-qualifications/{qualification_id}", responses={200: {"model": OpenedQualification}})
    def evaluation_qualification(qualification_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return read(connection, actor, qualification_id)
