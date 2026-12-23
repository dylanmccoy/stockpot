"""P23B4: exact runs and advisory qualification. Synthetic fixtures, a temporary database and the fake queue."""
import json

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app import evaluation_queue, evaluation_runs, evaluation_workflows as workflows, qualification
from platform_app.database import write_transaction
from platform_app.queue_client import Provider
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, queue
from tests.test_platform_p20 import PAGE as IMPORT_PAGE
from tests.test_platform_p23a2 import CASES, CONSTRAINED, GENERATION, HYBRID, P09, RUNS, Bench, answer_to, manifest

A, B = "a" * 64, "b" * 64
SOUP, SQUASH, TOAST = CASES


def provenance(alias, sha256, **changes):
    """What the broker reports for a finished job, in its own shape."""
    return {"model_alias": alias, "model_revision": f"{alias}:{(sha256 or 'unhashed')[:12]}",
            "artifact_fingerprint": {"size": 100, "mtime_ns": 1, "sha256": sha256},
            "runtime_build": "llama.cpp-build-13581", **changes}


class Models(Bench):
    """The queued-run bench with two models that can be asked for by name."""

    def exact(self, model="model-a", **changes):
        return self.start(**{"manifest_id": "qualify", "workflow": GENERATION, "model_policy": "exact",
                             "model": model, **changes})

    def reply(self, number, content=None, **changes):
        """Answer a request as the model it names."""
        alias = self.queue.job(number)["body"]["model_policy"]["model"]
        self.answer(number, content, resolved_model=alias, provenance=provenance(
            alias, {"model-a": A, "model-b": B}[alias], **changes))

    def finished(self, model="model-a", answer=None, **changes):
        """The ID of a finished exact run. Runs start a second apart, so their order is fixed."""
        self.clock.advance(1)
        return self.drive(self.exact(model, **changes), answer or self.reply)["run_id"]


@pytest.fixture
def bench(tmp_path, queue, clock, monkeypatch):
    monkeypatch.setattr(evaluation_queue, "now", clock)
    manifest(tmp_path, monkeypatch, "qualify", CASES)
    # P09 has no regression page with text, so its toast page becomes one.
    path = evaluation_runs.MANIFESTS["qualify"]
    data = json.loads(path.read_text())
    next(case for case in data["cases"] if case["id"] == TOAST)["split"] = "regression"
    path.write_text(json.dumps(data))
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        yield Models(platform, queue, clock)


# --- Exact runs -------------------------------------------------------------------

def test_exact_run_asks_for_one_model(bench):
    run_id = bench.finished(repetitions=1)
    assert [body["model_policy"] for body in bench.queue.submissions] == [{"mode": "exact", "model": "model-a"}] * 3
    view = bench.read(run_id)
    assert view["model"] == "model-a" and view["queued"]["identity"]["requested"] == {
        "model_policy": "exact", "model": "model-a", "priority": 0}
    assert {run["run_id"]: run["model"] for run in bench.alice.get(RUNS).json()["runs"]} == {run_id: "model-a"}

    # An import check and an ordinary run ask for the household's own policy, as before.
    bench.alice.post("/api/imports", content=IMPORT_PAGE,
                     headers={"Content-Type": "text/html", "X-Operation-Key": "import-1"})
    ordinary = bench.start(manifest_id="qualify", repetitions=1)
    worker = bench.worker()
    for _ in range(4):
        bench.tick(worker)
    later = bench.queue.submissions[3:]
    assert {body["task"] for body in later} == {"source-selection", CONSTRAINED}
    assert [body["model_policy"] for body in later] == [{"mode": "default"}] * len(later)
    assert bench.read(ordinary)["model"] is None


def test_an_exact_run_adds_only_a_model_name(bench):
    fixtures.recipe(bench.alice)
    mine = ("operations", "evaluation_runs", "evaluation_cases", "evaluation_attempts", "owned_jobs")
    before = bench.dump(*mine)
    assert before["observations"]

    bench.finished(repetitions=1)
    bench.drive(bench.start(manifest_id="qualify", workflow=GENERATION, repetitions=1))

    # The keys and the group are opaque and differ between any two runs.
    exact, ordinary = ([{name: value for name, value in body.items() if name not in (
        "idempotency_key", "group_id", "model_policy")} for body in bodies]
        for bodies in (bench.queue.submissions[:3], bench.queue.submissions[3:]))
    assert exact == ordinary
    assert bench.queue.submissions[0].keys() == bench.queue.submissions[3].keys()
    assert bench.dump(*mine) == before


@pytest.mark.parametrize("second, reasons", [
    (provenance("model-a", A), []),
    (provenance("model-a", None, model_revision=f"model-a:{A[:12]}"), ["identity_missing"]),
    (provenance("model-a", A, artifact_fingerprint=None), ["identity_missing"]),
    (provenance("model-a", A, artifact_fingerprint=A), ["identity_missing"]),
    (provenance("model-a", A.upper(), model_revision=f"model-a:{A[:12]}"), ["identity_missing"]),
    (provenance("model-a", A, model_revision=None), ["identity_missing"]),
    (provenance(None, A, model_revision=f"model-a:{A[:12]}"), ["identity_missing"]),
    (None, ["identity_missing"]),
    (provenance("model-a", A, model_revision="model-a:other"), ["revision_changed"]),
    (provenance("model-a", B, model_revision=f"model-a:{A[:12]}"), ["fingerprint_changed"]),
])
def test_verified_identity(bench, second, reasons):
    """One request that reports something else, or nothing, leaves the whole run unverified."""
    numbers = iter(range(6))

    def answer(number):
        reported = second if next(numbers) == 1 else provenance("model-a", A)
        bench.answer(number, provenance=reported)

    queued = bench.queued(bench.finished(answer=answer))

    identity = queued["identity"]
    assert [reason["code"] for reason in identity["exact"]["reasons"]] == reasons
    assert identity["exact"]["supported"] is (not reasons)
    assert (identity["executed_model"], identity["model_revision"], identity["sha256"]) == (
        (None,) * 3 if reasons else ("model-a", f"model-a:{A[:12]}", A))
    kept = queued["attempts"][0]["identity"]
    assert (kept["model_revision"], kept["sha256"], kept["executed_model"]) == (f"model-a:{A[:12]}", A, None)
    assert all(attempt["score"]["passed"] for attempt in queued["attempts"])


def test_an_unverified_run_names_the_missing_value(bench):
    numbers = iter(range(6))

    def answer(number):
        bench.reply(number, **({"artifact_fingerprint": {"size": 1, "mtime_ns": 1, "sha256": None}}
                               if next(numbers) == 0 else {}))

    [reason] = bench.queued(bench.finished(answer=answer))["identity"]["exact"]["reasons"]
    assert reason == {"code": "identity_missing", "message": "At least one request reported no file hash."}


def test_another_model_is_not_kept(bench):
    numbers = iter(range(3))

    def answer(number):
        if next(numbers) == 1:
            # The queue selected and ran another model. Under `default` that would be allowed.
            bench.answer(number, resolved_model="model-b", provenance=provenance("model-b", B))
        else:
            bench.reply(number)

    queued = bench.queued(bench.finished(answer=answer, repetitions=1))

    swapped = queued["attempts"][1]
    assert (swapped["state"], swapped["error"]["code"], swapped["outcome"], swapped["raw"]) == (
        "failed", "model_substituted", None, None)
    assert [reason["code"] for reason in queued["identity"]["exact"]["reasons"]] == [
        "model_substituted", "mixed_models", "revision_changed", "fingerprint_changed"]
    assert queued["identity"]["executed_model"] is None


def test_a_failed_request_leaves_the_run_unverified(bench):
    numbers = iter(range(6))

    def answer(number):
        if next(numbers) == 5:
            bench.queue.job(number).update(status="failed", error="out of memory")
        else:
            bench.reply(number)

    view = bench.read(bench.finished(answer=answer))
    assert view["state"] == "complete"
    assert [reason["code"] for reason in view["queued"]["identity"]["exact"]["reasons"]] == ["identity_missing"]


@pytest.mark.parametrize("policy", ["default", "auto"])
def test_only_an_exact_run_can_be_verified(bench, policy):
    run_id = bench.drive(
        bench.start(manifest_id="qualify", model_policy=policy, repetitions=1),
        lambda number: bench.answer(number, provenance=provenance("model-a", A)))["run_id"]
    identity = bench.queued(run_id)["identity"]
    assert [reason["code"] for reason in identity["exact"]["reasons"]] == ["not_exact"]
    assert (identity["reported_models"], identity["executed_model"], identity["sha256"]) == (["model-a"], None, None)


def test_saved_answers_stay_with_their_model(bench):
    first = bench.finished("model-a", repetitions=1)
    assert len(bench.queue.submissions) == 3
    bench.finished("model-b", uncached=False, repetitions=1)
    assert len(bench.queue.submissions) == 6
    again = bench.finished("model-a", uncached=False, repetitions=1)
    assert len(bench.queue.submissions) == 6
    assert {attempt["cached_from"]["run_id"] for attempt in bench.attempts(again)} == {first}
    assert [reason["code"] for reason in bench.queued(again)["identity"]["exact"]["reasons"]] == ["identity_missing"]
    # Nor does an ordinary run take them.
    bench.drive(bench.start(manifest_id="qualify", workflow=GENERATION, uncached=False, repetitions=1))
    assert len(bench.queue.submissions) == 9


# --- The rules, on plain values -----------------------------------------------------

EXPECTED = {case["id"]: case["expected"] for case in json.loads((P09 / "manifest.json").read_text())["cases"]}
FAMILIES = {SOUP: ("representative", "family-soup-b"), SQUASH: ("challenge", "family-conflict-c"),
            TOAST: ("regression", "family-blog-d")}
VERSIONS = {name: "1" for name in ("workflow", "prompt", "schema", "validator", "preprocessing", "request", "scorer")}
MODELS = {"model-a": A, "model-b": B}
SAVED, FAILED = "saved", "failed"


def said(case_id, ingredients=None, steps=None):
    """An answer to a case. Lines not given are the right ones."""
    right = EXPECTED[case_id]
    lines = {field: [line["text"] for line in right[field]] if given is None else given
             for field, given in (("ingredients", ingredients), ("steps", steps))}
    return {"title": right["title"], **{field: [{"text": text, "group": None} for text in texts]
                                        for field, texts in lines.items()}}


def verified(model):
    return {"executed_model": model, "model_revision": f"{model}:1", "sha256": MODELS[model],
            "exact": {"supported": True, "reasons": []}}


def unverified(code="identity_missing"):
    return {"executed_model": None, "model_revision": None, "sha256": None,
            "exact": {"supported": False, "reasons": [{"code": code, "message": "Why."}]}}


def evidence(run_id, *passes, model="model-a", builds=("build-1",), blocked=(), **changes):
    """One finished run as the routes load it. Each pass maps a case to an answer that is not the right one."""
    attempts = []
    for repetition, answers in enumerate(passes, 1):
        for case_id in CASES:
            given = FAILED if case_id in blocked else answers.get(case_id, said(case_id))
            own = given not in (SAVED, FAILED)
            attempts.append({
                "id": f"{run_id}-{repetition}-{case_id}", "case_id": case_id, "repetition": repetition,
                "state": "failed" if given == FAILED else "complete", "sent": given != SAVED and case_id not in blocked,
                "error_code": None if given != FAILED else "not_sendable" if case_id in blocked else "remote_failed",
                "saved": given == SAVED, "calls": int(given != SAVED and case_id not in blocked), "completed": own,
                "result": workflows.judge({"workflow": GENERATION, "expected": EXPECTED[case_id]},
                                          given if isinstance(given, str) else json.dumps(given)) if own else None,
                "runtime_build": builds[len(attempts) % len(builds)], "active_seconds": 2.0, "queue_seconds": 30.0})
    return {"run_id": run_id, "kind": "queued", "state": "complete", "started_at": f"2026-12-23T00:00:0{run_id[-1]}",
            "workflow": GENERATION, "versions": VERSIONS, "requested_model": model, "identity": verified(model),
            "dataset": {"manifest_id": "qualify", "dataset_version": "1", "manifest_sha256": "f" * 64},
            "cases": [{"id": case_id, "split": FAMILIES[case_id][0], "source_family": FAMILIES[case_id][1],
                       "expected": EXPECTED[case_id], "blocked": "No text." if case_id in blocked else None}
                      for case_id in CASES], "attempts": attempts, **changes}


def compared(baseline=({}, {}), candidate=({}, {}), findings=(), before=None, after=None):
    """The report on two runs, by the answers of their passes and by changes to each run."""
    return qualification.judge([evidence("old-1", *baseline, **(before or {}))],
                               [evidence("new-2", *candidate, model="model-b", **(after or {}))], list(findings))


def offline(run_id):
    return {**evidence(run_id), "kind": "offline", "identity": None, "cases": [], "attempts": [],
            "requested_model": None, "workflow": "platform_cards", "versions": {"baseline": "recipe-cards/1"}}


BOTH = [("too_few_passes", "candidate", None), ("identity_unverified", "candidate", "new-2")]


@pytest.mark.parametrize("given, failed", [
    ({"candidate": ({}, {SOUP: SAVED})}, [("too_few_passes", "candidate", None)]),
    ({"candidate": ({},)}, [("too_few_passes", "candidate", None)]),
    ({"baseline": ({}, {TOAST: FAILED})}, [("too_few_passes", "baseline", None)]),
    ({"after": {"identity": unverified()}}, [("identity_unverified", "candidate", "new-2")]),
    ({"before": {"identity": unverified("not_exact")}}, [("identity_unverified", "baseline", "old-1")]),
    ({"after": {"dataset": {"manifest_id": "qualify", "dataset_version": "2", "manifest_sha256": "e" * 64}}},
     [("manifest_differs", None, None)]),
    ({"after": {"workflow": CONSTRAINED}}, [("workflow_differs", None, None)]),
    ({"after": {"versions": {**VERSIONS, "scorer": "2"}}}, [("scorer_differs", None, None)]),
    *(({"after": {"versions": {**VERSIONS, name: "2"}}}, [("versions_differ", None, None)])
      for name in ("workflow", "prompt", "schema", "validator", "preprocessing", "request")),
    ({"before": {"workflow": HYBRID}, "after": {"workflow": HYBRID}}, [("workflow_not_scored", None, None)]),
    ({"after": {"state": "cancelled"}}, [("run_not_complete", "candidate", "new-2")]),
    ({"after": {"identity": verified("model-a")}}, [("same_model", None, None)]),
    ({"candidate": ({}, {SOUP: SAVED}), "after": {"identity": unverified()}}, BOTH),
    # The strongest reasons to block do not turn missing evidence into a verdict.
    ({"candidate": ({TOAST: said(TOAST, steps=[])}, {SOUP: SAVED}), "after": {"identity": unverified()},
      "findings": [{"kind": "privacy_failure", "reason": "It named a guest."}]}, BOTH),
])
def test_prerequisites(given, failed):
    report = compared(**given)

    assert report["verdict"] == "insufficient_evidence"
    assert [(item["code"], item["side"], item["run_id"]) for item in report["failed_prerequisites"]] == failed
    assert all(item["message"] for item in report["failed_prerequisites"])
    # No score change is listed, and what a person recorded stays.
    assert (report["blockers"], report["drops"], report["cases"], report["splits"]) == ([], [], [], None)
    assert report["findings"] == given.get("findings", [])


def test_prerequisites_say_what_is_missing():
    report = compared(candidate=({}, {SOUP: SAVED, SQUASH: SAVED}),
                      after={"versions": {**VERSIONS, "prompt": "2", "schema": "2"}, "identity": unverified()})
    versions, passes, identity = report["failed_prerequisites"]
    assert versions["versions"] == ["prompt", "schema"]
    assert (passes["independent_pass_count"], passes["saved_answer_count"]) == (1, 2)
    assert identity["reasons"] == [{"code": "identity_missing", "message": "Why."}]
    assert report["versions"] is None and report["workflow"] == GENERATION
    assert (report["baseline"]["model"], report["candidate"]["model"]) == (
        {"alias": "model-a", "revision": "model-a:1", "sha256": A}, None)


def test_mixed_and_offline_sets():
    mixed = qualification.judge([evidence("old-1", {}), evidence("old-2", {}, model="model-b")],
                                [evidence("new-3", {}, {}, model="model-b")], [])
    assert [(item["code"], item["side"]) for item in mixed["failed_prerequisites"]] == [("identity_mixed", "baseline")]
    assert mixed["baseline"]["model"] is None

    replay = qualification.judge([offline("old-1")], [evidence("new-2", {}, {})], [])
    assert replay["verdict"] == "insufficient_evidence"
    assert [(item["code"], item["side"]) for item in replay["failed_prerequisites"]] == [
        ("offline_run", "baseline"), ("too_few_passes", "baseline")]
    # A replay next to enough live passes still cannot join a set.
    joined = qualification.judge([offline("old-1"), evidence("old-2", {}, {})],
                                 [evidence("new-3", {}, {}, model="model-b")], [])
    assert [item["code"] for item in joined["failed_prerequisites"]] == ["offline_run"]


def test_passes_count_across_runs():
    split = qualification.judge([evidence("old-2", {}), evidence("old-1", {})],
                                [evidence("new-3", {}, {}, model="model-b")], [])
    assert split["verdict"] == "eligible_for_review"
    assert split["baseline"]["measurements"]["independent_pass_count"] == 2
    assert [run["run_id"] for run in split["baseline"]["runs"]] == ["old-1", "old-2"]


NO_SALT = said(SOUP, ingredients=["1 cup red lentils", "4 cups water"])
TOSS = "Toss squash with oil."


def bake(line):
    return said(SQUASH, steps=[TOSS, line])


def soup(lentils="1 cup red lentils", water="4 cups water", salt="1/2 tsp salt"):
    return said(SOUP, ingredients=[lentils, water, salt])


NO_LENTILS = said(SOUP, ingredients=["4 cups water", "1/2 tsp salt"])
ONE_STEP = said(TOAST, steps=["Melt butter in skillet."])


@pytest.mark.parametrize("baseline, candidate, verdict, blockers, drops", [
    pytest.param(({}, {}), ({}, {}), "eligible_for_review", [], [], id="both-correct"),
    pytest.param(({SOUP: NO_SALT}, {}), ({}, {SQUASH: bake("Bake at 375 degrees for 25 minutes.")}), "blocked",
                 [("invented_number", ["375"], False)],
                 ["pass_share", "step_precision", "step_recall", "wrong_numbers", "new_number_disagreement",
                  "line_lost", "line_wrong"],
                 id="average-improves"),
    pytest.param(({SQUASH: bake("Bake at 350 degrees F for 25 minutes.")},) * 2,
                 ({SQUASH: bake("Bake at 375 degrees F for 25 minutes.")},) * 2, "blocked",
                 [("invented_number", ["375"], False)] * 2, ["wrong_numbers", "new_number_disagreement", "line_wrong"],
                 id="recall-unchanged"),
    pytest.param(({SQUASH: bake("Bake at 350 degrees F for 25 minutes.")},) * 2,
                 ({SQUASH: bake("Bake at 350 degrees until done.")},) * 2, "needs_rationale", [],
                 ["wrong_numbers", "new_number_disagreement", "line_wrong"], id="number-lost"),
    pytest.param(({}, {}), ({}, {SQUASH: said(SQUASH, ingredients=[
        "1 tbsp olive oil", "2 cups squash cubes", "1/2 tsp smoked paprika"])}), "blocked",
        [("invented_number", ["1/2"], False)], ["pass_share", "ingredient_precision", "extra_lines", "line_wrong"],
        id="extra-ingredient"),
    pytest.param(({}, {}), ({}, {SQUASH: said(SQUASH, steps=[
        TOSS, "Bake at 350 degrees for 25 minutes.", "Rest 2 minutes before you eat."])}), "needs_rationale", [],
        ["pass_share", "step_precision", "extra_lines", "line_wrong"], id="extra-step-known-number"),
    pytest.param(({}, {}), ({SOUP: NO_SALT}, {SOUP: NO_SALT}), "needs_rationale", [],
                 ["pass_share", "ingredient_recall", "missing_lines", "line_lost"], id="missing-ingredient"),
    pytest.param(({}, {}), ({}, {TOAST: said(TOAST, steps=["Melt butter in skillet."])}), "blocked",
                 [("broken_regression", None, None)], ["pass_share", "step_recall", "missing_lines", "line_lost"], id="regression"),
    pytest.param(
        ({}, {TOAST: said(TOAST, steps=["Melt butter in skillet."])}),
        ({TOAST: said(TOAST, steps=["Melt butter in skillet."])}, {}), "eligible_for_review", [], [],
        id="regression-already-unstable"),
    # The baseline states the same wrong number, and it blocks all the same.
    pytest.param(({SQUASH: bake("Bake at 375 degrees for 25 minutes.")},) * 2,
                 ({SQUASH: bake("Bake at 375 degrees for 25 minutes.")}, {}), "blocked",
                 [("invented_number", ["375"], True)], [], id="baseline-has-it-too"),
    pytest.param(({}, {}), ({}, {SQUASH: bake("Bake at 25 degrees for 350 minutes.")}), "blocked",
                 [("invented_number", ["25", "350"], False)],
                 ["pass_share", "step_precision", "step_recall", "wrong_numbers", "new_number_disagreement",
                  "line_lost", "line_wrong"],
                 id="numbers-swapped"),
    # One wrong number replaces another, so every count and mean is equal.
    pytest.param(({SQUASH: bake("Bake at 350 degrees until done.")},) * 2,
                 ({SQUASH: bake("Bake until done, 25 minutes for squash.")},) * 2, "needs_rationale", [],
                 ["new_number_disagreement", "line_wrong"], id="another-lost-number"),
    # Each set loses one line, so every total is equal. A gain on one line hides no loss on another.
    pytest.param(({SOUP: NO_SALT},) * 2, ({SOUP: NO_LENTILS},) * 2, "needs_rationale", [], ["line_lost"],
                 id="another-line-lost"),
    pytest.param(({SOUP: soup(salt="1/2 tbsp salt")},) * 2, ({SOUP: soup(water="4 tbsp water")},) * 2,
                 "needs_rationale", [], ["line_lost", "line_wrong"], id="another-unit-wrong"),
    pytest.param(({SOUP: soup(salt="1/2 tbsp salt")},) * 2, ({SOUP: soup(salt="1/2 cup salt")},) * 2,
                 "needs_rationale", [], ["line_wrong"], id="same-line-worse-unit"),
    pytest.param(({}, {}), ({}, {SOUP: "Sorry, I cannot read this."}), "needs_rationale", [],
                 ["pass_share", "ingredient_recall", "step_recall", "missing_lines", "rejected_answers", "line_lost"],
                 id="rejected"),
])
def test_verdicts(baseline, candidate, verdict, blockers, drops):
    report = compared(baseline, candidate)

    assert report["verdict"] == verdict, report["blockers"] + report["drops"]
    assert [(item["code"], item.get("numbers"), item.get("in_baseline")) for item in report["blockers"]] == blockers
    assert [item["code"] for item in report["drops"]] == drops
    for item in report["blockers"] + report["drops"]:
        # Each reason names its case and leads to the candidate answers behind it.
        links = item.get("evidence") or [item]
        assert item["case_id"] in CASES and item["message"]
        assert all(link["attempt_id"] == f"new-2-{link['repetition']}-{item['case_id']}" for link in links)


@pytest.mark.parametrize("kind", ["unsafe_merge", "privacy_failure", "overwritten_correction"])
def test_recorded_findings_block(kind):
    finding = {"kind": kind, "reason": "Seen while reading pass 2."}
    report = compared(findings=[finding])
    assert report["verdict"] == "blocked" and report["drops"] == []
    [blocker] = report["blockers"]
    assert {name: blocker[name] for name in ("code", "kind", "reason")} == {"code": "recorded_finding", **finding}
    assert kind not in [item["code"] for item in report["not_measured"]]


def test_the_reason_names_the_line_and_both_numbers():
    report = compared(({SOUP: NO_SALT}, {}), ({}, {SQUASH: bake("Bake at 375 degrees for 25 minutes.")}))
    [blocker] = report["blockers"]
    assert blocker == {
        "code": "invented_number", "case_id": SQUASH, "split": "challenge", "source_family": "family-conflict-c",
        "message": "This line has 375, 25 where the expected recipe has 350, 25.", "run_id": "new-2", "repetition": 2,
        "attempt_id": f"new-2-2-{SQUASH}", "field": "steps", "line": "Bake at 375 degrees for 25 minutes.",
        "numbers": ["375"], "expected_numbers": ["350", "25"], "in_baseline": False}
    # The average that improved stands in its own split and cancels nothing.
    recall = report["splits"]["representative"]
    assert (recall["baseline"]["ingredient_recall"], recall["candidate"]["ingredient_recall"]) == (
        {"hits": 5, "total": 6, "value": 0.8334}, {"hits": 6, "total": 6, "value": 1.0})
    repeated = compared(({SQUASH: bake("Bake at 375 degrees for 25 minutes.")}, {}),
                        ({SQUASH: bake("Bake at 375 degrees for 25 minutes.")}, {}))
    assert repeated["blockers"][0]["message"].endswith("A baseline answer has it too.")


def test_a_lost_line_is_named():
    report = compared(({SOUP: NO_SALT},) * 2, ({}, {SOUP: NO_LENTILS}))
    [drop] = report["drops"]
    assert (drop["code"], drop["lines"], drop["message"]) == (
        "line_lost", ["1 cup red lentils"], "Right less often than for the baseline: “1 cup red lentils”.")
    assert [link["repetition"] for link in drop["evidence"]] == [2]


def test_groups_and_step_order_are_compared_line_by_line(monkeypatch):
    """One group lost for another, and one swap for another, leave every total equal."""
    names, steps = ("Dough", "Sauce"), ("Knead the dough.", "Simmer tomatoes.", "Bake everything together.")
    lines = [{"text": text, "group": name} for text, name in zip(("flour", "tomatoes"), names)]
    monkeypatch.setitem(EXPECTED, SOUP, {"title": "Pizza", "ingredients": lines,
                                         "steps": [{"text": text, "group": None} for text in steps]})

    def answer(lost, order):
        return {"title": "Pizza", "steps": [{"text": steps[number], "group": None} for number in order],
                "ingredients": [{**line, "group": None if line["group"] == lost else line["group"]} for line in lines]}

    report = compared(({SOUP: answer("Dough", (1, 0, 2))},) * 2, ({SOUP: answer("Sauce", (0, 2, 1))},) * 2)
    assert report["verdict"] == "needs_rationale"
    assert [(drop["code"], drop["lines"]) for drop in report["drops"]] == [
        ("group_lost", ["tomatoes"]), ("steps_swapped", list(steps[1:]))]


@pytest.mark.parametrize("baseline, candidate, changed", [
    (({}, {}), ({}, {}, {}), False),
    (({}, {TOAST: ONE_STEP}), ({TOAST: ONE_STEP}, {}), False),
    (({}, {TOAST: ONE_STEP}), ({}, {TOAST: ONE_STEP}, {}, {TOAST: ONE_STEP}), False),
    (({}, {TOAST: ONE_STEP}), ({}, {}, {TOAST: ONE_STEP}), True),
])
def test_neither_pass_count_nor_order_makes_a_difference(baseline, candidate, changed):
    report = compared(baseline, candidate)
    assert [case["changed"] for case in report["cases"]] == [False, False, changed]
    assert report["splits"]["regression"]["sources"][0]["changed_cases"] == ([TOAST] if changed else [])


def test_splits_count_by_source():
    report = compared(candidate=({SOUP: NO_SALT}, {SOUP: NO_SALT}))
    assert list(report["splits"]) == ["representative", "challenge", "regression"]
    [soup] = report["splits"]["representative"]["sources"]
    assert (soup["source_family"], soup["case_count"], soup["changed_cases"]) == ("family-soup-b", 1, [SOUP])
    assert soup["baseline"]["ingredient_recall"] == {"hits": 6, "total": 6, "value": 1.0}
    assert soup["candidate"]["ingredient_recall"] == {"hits": 4, "total": 6, "value": 0.6667}
    assert (soup["baseline"]["passed"], soup["candidate"]["passed"]) == (
        {"hits": 2, "total": 2}, {"hits": 0, "total": 2})
    assert report["splits"]["challenge"]["sources"][0]["changed_cases"] == []


def test_a_blocked_case_is_listed_even_if_both_sets_agree():
    wrong = ({SQUASH: bake("Bake at 375 degrees for 25 minutes.")},) * 2
    report = compared(wrong, wrong)
    assert [case["changed"] for case in report["cases"]] == [False, True, False]
    assert report["splits"]["challenge"]["sources"][0]["changed_cases"] == [SQUASH]


def test_inconsistent_cases_link_to_their_answers():
    broken = said(TOAST, steps=["Melt butter in skillet."])
    report = compared(({}, {TOAST: broken}), ({}, {TOAST: broken}))
    toast = report["cases"][2]
    assert (toast["id"], toast["changed"]) == (TOAST, False)
    for side, run_id in (("baseline", "old-1"), ("candidate", "new-2")):
        assert toast[side] == {"passed": {"hits": 1, "total": 2}, "consistency": "changed", "evidence": [
            {"run_id": run_id, "repetition": repetition, "attempt_id": f"{run_id}-{repetition}-{TOAST}",
             "passed": repetition == 1} for repetition in (1, 2)]}
    assert [case["candidate"]["consistency"] for case in report["cases"]] == ["same", "same", "changed"]


def test_measures_stay_apart():
    report = compared(candidate=({SOUP: "Sorry."}, {}, {SQUASH: FAILED}), before={"blocked": (TOAST,)},
                      after={"blocked": (TOAST,)})
    assert report["verdict"] == "needs_rationale"
    measured = report["candidate"]["measurements"]
    assert measured == {
        "independent_pass_count": 2, "independent_answer_count": 5, "saved_answer_count": 0, "call_count": 6,
        "failures": {"rejected": 1, "no_answer": 1, "not_sent": 3},
        "active": {"known": 5, "unknown": 0, "median": 2.0, "p95": 2.0},
        "queue": {"known": 5, "unknown": 0, "median": 30.0, "p95": 30.0}, "correction_effort": None}
    # A page that cannot be sent is named. It is no regression, and no regression was tested.
    assert report["not_sent"] == [{"case_id": TOAST, "split": "regression", "source_family": "family-blog-d",
                                   "reason": "No text."}]
    assert TOAST not in [case["id"] for case in report["cases"]] and "regression" not in report["splits"]
    assert [item["label"] for item in report["not_measured"]] == [
        "Regressions", "Unsafe merges", "Privacy failures", "Overwritten corrections", "Correction effort", "Units",
        "Yield", "Title"]
    assert "Regressions" not in [item["label"] for item in compared()["not_measured"]]


@pytest.mark.parametrize("before, after, cautioned", [
    (("build-1",), ("build-1",), False), (("build-1",), ("build-2",), True), ((None,), (None,), True),
    (("build-1",), ("build-1", None), True), (("build-1", "build-2"), ("build-1", "build-2"), True)])
def test_a_runtime_change_is_a_caution(before, after, cautioned):
    report = compared(before={"builds": before}, after={"builds": after})
    assert report["verdict"] == "eligible_for_review"
    assert [item["code"] for item in report["cautions"]] == ["runtime_differs"] * cautioned


# --- The routes -----------------------------------------------------------------------

COMPARE, SAVED_AT = RUNS + "/compare", "/api/evaluation-qualifications"


def sets(baseline, candidate, **changes):
    return {"variable": "model", "baseline_run_ids": [baseline], "candidate_run_ids": [candidate], **changes}


def compare(bench, body, client=None):
    response = (client or bench.alice).post(COMPARE, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def keep(bench, body, key=None, client=None):
    return (client or bench.alice).post(SAVED_AT, json={"operation_id": key or bench.key(), **body})


def leave_out_salt(bench):
    """An answer from a model that always loses the soup's last ingredient."""
    return lambda number: bench.reply(number, answer_to(bench.queue.job(number)["body"], without=(4,)))


@pytest.fixture
def pair(bench):
    """Two finished sets of two clean passes, one for each model."""
    return bench.finished("model-a"), bench.finished("model-b")


def test_two_verified_models_are_eligible(bench, pair):
    report = compare(bench, sets(*pair))
    assert (report["verdict"], report["variable"], report["rules"]) == (
        "eligible_for_review", "model", "qualification/1")
    assert report["failed_prerequisites"] == report["blockers"] == report["drops"] == report["cautions"] == []
    assert report["baseline"]["model"] == {"alias": "model-a", "revision": f"model-a:{A[:12]}", "sha256": A}
    assert report["candidate"]["model"] == {"alias": "model-b", "revision": f"model-b:{B[:12]}", "sha256": B}
    assert report["baseline"]["runtime_builds"] == ["llama.cpp-build-13581"]
    assert report["dataset"] == {name: bench.read(pair[0])["manifest"][name]
                                 for name in ("manifest_id", "dataset_version", "manifest_sha256")}
    assert report["workflow"] == GENERATION and report["versions"]["scorer"] == "recipe-lines/1"
    assert '"expected"' not in json.dumps(report)


def test_report_explains_two_sets(bench):
    baseline = bench.finished("model-a")
    numbers = iter(range(6))

    def once(number):
        # The third case is the regression. The second pass loses its last step.
        body = bench.queue.job(number)["body"]
        bench.reply(number, answer_to(body, steps=[5]) if next(numbers) == 5 else None)

    candidate = bench.finished("model-b", once)

    report = compare(bench, sets(baseline, candidate))

    assert report["verdict"] == "blocked"
    [broken] = report["blockers"]
    attempt = next(a for a in bench.attempts(candidate) if (a["case_id"], a["repetition"]) == (TOAST, 2))
    assert (broken["code"], broken["baseline"], broken["candidate"]) == (
        "broken_regression", {"hits": 2, "total": 2}, {"hits": 1, "total": 2})
    assert broken["evidence"] == [{"run_id": candidate, "repetition": 2, "attempt_id": attempt["id"]}]
    toast = next(case for case in report["cases"] if case["id"] == TOAST)
    assert toast["candidate"]["consistency"] == "changed"
    assert toast["candidate"]["evidence"][1]["attempt_id"] == attempt["id"] and attempt["score"]["passed"] is False


def test_a_saved_answer_is_not_a_second_pass(bench):
    baseline = bench.finished("model-a")
    candidate = bench.finished("model-b", uncached=False)
    report = compare(bench, sets(baseline, candidate))
    [failed] = report["failed_prerequisites"]
    assert (report["verdict"], failed["code"], failed["side"], failed["saved_answer_count"]) == (
        "insufficient_evidence", "too_few_passes", "candidate", 3)
    # A second uncached run supplies the missing pass.
    more = bench.finished("model-b", repetitions=1)
    assert compare(bench, sets(baseline, candidate, candidate_run_ids=[candidate, more]))["verdict"] == (
        "eligible_for_review")


def test_runs_that_ask_for_no_exact_model_prove_nothing(bench, pair):
    ordinary = bench.drive(
        bench.start(manifest_id="qualify", workflow=GENERATION),
        lambda number: bench.answer(number, provenance=provenance("model-b", B)))["run_id"]
    replay = bench.alice.post(RUNS, json={"operation_id": "offline", "manifest_id": "qualify",
                                          "baseline": "platform_cards"}).json()["run_id"]
    [failed] = compare(bench, sets(pair[0], ordinary))["failed_prerequisites"]
    assert (failed["code"], failed["run_id"], failed["reasons"][0]["code"]) == (
        "identity_unverified", ordinary, "not_exact")
    assert [item["code"] for item in compare(bench, sets(pair[0], replay))["failed_prerequisites"]] == [
        "offline_run", "too_few_passes"]


LONG = ["x" * 129], [f"run-{n}" for n in range(11)]


def test_refused_requests_change_nothing(bench, pair):
    bob = bench.platform.register("bob")
    body = sets(*pair)
    saved = keep(bench, body).json()["qualification_id"]
    guest = bench.platform.client()
    before = bench.dump()

    for response in (guest.post(COMPARE, json=body), keep(bench, body, client=guest), guest.get(SAVED_AT),
                     guest.get(f"{SAVED_AT}/{saved}")):
        assert response.status_code == 401
    missing = {"detail": {"code": "not_found", "message": "Evaluation run not found"}}
    for changes in ({"baseline_run_ids": ["unknown"]}, {"candidate_run_ids": [pair[1], "unknown"]}):
        for response in (bench.alice.post(COMPARE, json={**body, **changes}), keep(bench, {**body, **changes})):
            assert (response.status_code, response.json()) == (404, missing)
    for response in (bob.post(COMPARE, json=body), keep(bench, body, client=bob)):
        assert (response.status_code, response.json()) == (404, missing)
    assert bob.get(f"{SAVED_AT}/{saved}").json()["detail"]["message"] == "Qualification not found"
    assert bob.get(SAVED_AT).json() == {"qualifications": [], "qualifications_truncated": False}
    finding = {"kind": "unsafe_merge", "reason": "Seen."}
    for changes in (
            {"variable": "prompt"}, {"variable": None}, {"baseline_run_ids": []}, {"candidate_run_ids": LONG[0]},
            {"candidate_run_ids": LONG[1]}, {"candidate_run_ids": [pair[1], pair[1]]},
            {"candidate_run_ids": [pair[0]]}, {"findings": [{**finding, "kind": "other"}]},
            {"findings": [{**finding, "reason": " \n"}]}, {"findings": [{**finding, "reason": "x" * 2001}]},
            {"findings": [finding] * 21}, {"findings": [{**finding, "extra": 1}]}, {"verdict": "eligible_for_review"}):
        for response in (bench.alice.post(COMPARE, json={**body, **changes}), keep(bench, {**body, **changes})):
            assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_request"), changes
    for rationale in ("", "  ", "x" * 2001, 5):
        assert keep(bench, {**body, "rationale": rationale}).status_code == 422
    assert bench.dump() == before


def test_saved_qualification_reproduces_its_verdict(bench, monkeypatch):
    baseline, candidate = bench.finished("model-a"), bench.finished("model-b", leave_out_salt(bench))
    finding = {"kind": "overwritten_correction", "reason": "It undid a corrected line."}
    body = sets(baseline, candidate, findings=[finding])
    compared_now = compare(bench, body)
    assert compared_now["verdict"] == "blocked"

    response = keep(bench, {**body, "rationale": "Salt is added at the table."})
    assert response.status_code == 201
    saved = response.json()["qualification_id"]
    assert response.json() == {"qualification_id": saved, "verdict": "blocked"}

    first = bench.alice.get(f"{SAVED_AT}/{saved}").json()
    assert first["report"] == compared_now
    assert (first["rationale"], first["created_by"], first["saved"]) == (
        "Salt is added at the table.", "alice", {"verdict": "blocked", "rules": "qualification/1"})
    bench.finished("model-b")
    assert bench.alice.get(f"{SAVED_AT}/{saved}").json() == first
    assert bench.alice.get(SAVED_AT).json() == {"qualifications_truncated": False, "qualifications": [{
        "qualification_id": saved, "variable": "model", "verdict": "blocked", "created_at": first["created_at"],
        "baseline_run_ids": [baseline], "candidate_run_ids": [candidate]}]}

    # Later rules reach another verdict. The one that was saved stays beside it.
    monkeypatch.setattr(qualification, "RULES", "qualification/2")
    monkeypatch.setattr(qualification, "PASSES_NEEDED", 3)
    later = bench.alice.get(f"{SAVED_AT}/{saved}").json()
    assert later["saved"] == first["saved"]
    assert (later["report"]["verdict"], later["report"]["rules"]) == ("insufficient_evidence", "qualification/2")


def test_rationale_and_unfinished_runs(bench):
    baseline, candidate = bench.finished("model-a"), bench.finished("model-b", leave_out_salt(bench))
    body = sets(baseline, candidate)
    before = bench.dump()
    refused = keep(bench, body)
    assert (refused.status_code, refused.json()["detail"]) == (
        422, {"code": "invalid_request", "message": "Write why the lower quality is acceptable"})
    assert bench.dump() == before
    accepted = keep(bench, {**body, "rationale": "Salt is optional."}).json()
    opened = bench.alice.get(f"{SAVED_AT}/{accepted['qualification_id']}").json()
    # The reason stands beside the verdict and never turns it into an eligible one.
    assert (accepted["verdict"], opened["report"]["verdict"], opened["rationale"]) == (
        "needs_rationale", "needs_rationale", "Salt is optional.")

    waiting = bench.exact("model-b")
    for state in ("pending", "running"):
        assert bench.read(waiting)["state"] == state
        report = compare(bench, sets(baseline, waiting))
        assert report["failed_prerequisites"][0]["message"] == f"A candidate run is {state}, not complete."
        before = bench.dump()
        refused = keep(bench, sets(baseline, waiting))
        assert (refused.status_code, refused.json()["detail"]) == (409, {
            "code": "blocked", "message": "Wait until every chosen run has ended", "run_id": waiting, "state": state})
        assert bench.dump() == before
        bench.tick()
    # A run that was stopped has ended, so it can be saved as the insufficient evidence it is.
    bench.cancel(waiting)
    assert keep(bench, sets(baseline, waiting)).json()["verdict"] == "insufficient_evidence"


def test_comparing_and_saving_change_nothing_else(bench, pair):
    fixtures.recipe(bench.alice)
    before, listing = bench.dump(), bench.alice.get(RUNS).json()
    sent = len(bench.queue.requests)

    compare(bench, sets(*pair))
    assert bench.dump() == before

    assert keep(bench, sets(*pair)).status_code == 201
    mine = ("operations", "evaluation_qualifications", "evaluation_qualification_runs")
    assert bench.dump(*mine) == {name: rows for name, rows in before.items() if name not in mine}
    assert [bench.count(name) - len(before[name]) for name in mine] == [1, 1, 2]
    for _ in range(3):
        assert bench.tick() is False
    # No model policy, run or request changed, and nothing is due later.
    assert len(bench.queue.requests) == sent and bench.alice.get(RUNS).json() == listing
    assert bench.dump(*mine) == {name: rows for name, rows in before.items() if name not in mine}
    # The household's next request still asks for the model it always did.
    bench.start(manifest_id="qualify")
    bench.tick()
    assert bench.queue.submissions[-1]["model_policy"] == {"mode": "default"}


def test_two_devices_save_once(bench, pair):
    second = bench.platform.login("alice")
    left, right = fixtures.race_writes(bench.engine, lambda: keep(bench, sets(*pair), key="race"),
                                       lambda: keep(bench, sets(*pair), key="race", client=second))
    assert (left.status_code, left.json()) == (right.status_code, right.json()) and left.status_code == 201
    assert (bench.count("evaluation_qualifications"), bench.count("evaluation_qualification_runs")) == (1, 2)


def test_failed_save_leaves_nothing(bench, pair):
    before = bench.dump()
    with fixtures.fail_after_write(bench.engine), pytest.raises(IntegrityError):
        keep(bench, sets(*pair))
    assert bench.dump() == before


def test_saved_rows_cannot_change(bench, pair):
    keep(bench, sets(*pair))
    for change in ("evaluation_qualifications SET rationale = 'Later'", "evaluation_qualification_runs SET side = side"):
        with pytest.raises(IntegrityError, match="A saved qualification cannot change"):
            with write_transaction(bench.engine) as connection:
                connection.execute(text("UPDATE " + change))


def test_qualifications_survive_restart_and_restore(bench, pair, tmp_path):
    saved = keep(bench, sets(*pair)).json()["qualification_id"]
    first = bench.alice.get(f"{SAVED_AT}/{saved}").json()
    fixtures.restore_backup(bench.platform.path, tmp_path / "restored" / "platform.sqlite")
    sent = len(bench.queue.requests)
    for path in (bench.platform.path, tmp_path / "restored" / "platform.sqlite"):
        # Reading, comparing and saving need no provider.
        with fixtures.installation(path) as again:
            alice = again.login("alice")
            assert alice.get(f"{SAVED_AT}/{saved}").json() == first
            assert compare(bench, sets(*pair), client=alice) == first["report"]
            assert keep(bench, sets(*pair), key="later", client=alice).status_code == 201
    assert len(bench.queue.requests) == sent
