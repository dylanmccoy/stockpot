"""P23B4: exact runs and advisory qualification. Synthetic fixtures, a temporary database and the fake queue."""
import json

import pytest

from platform_app import evaluation_queue, evaluation_runs
from platform_app.queue_client import Provider
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, queue
from tests.test_platform_p20 import PAGE as IMPORT_PAGE
from tests.test_platform_p23a2 import CASES, CONSTRAINED, GENERATION, HYBRID, RUNS, Bench, answer_to, manifest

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
