"""P23A1 frozen offline evaluation runs through the authenticated HTTP boundary.

The child process is real. Tests replace `command` to hold, end or stall it.
"""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import sqlite3
import sys
from threading import Thread
import time
from urllib.request import urlopen

import pytest
from sqlalchemy.exc import IntegrityError

from platform_app import evaluation, evaluation_runs
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform

RUNS = "/api/evaluation-runs"
P09 = {"manifest_id": "p09", "baseline": "platform_cards"}
P09_SHA = "e9a080b43938fd58d9f4019c7932cae779b6f441f182a52277ef000538e28f8e"
ELIGIBLE = ["rep_grouped_bread", "rep_jsonld_soup", "chal_temp_conflict", "chal_plain_unstructured",
            "reg_nested_howto"]
EXCLUDED = [("excl_unreviewed", "unreviewed"), ("excl_accepted_not_verified", "accepted_not_verified"),
            ("excl_household_pref", "household_preference_excluded"), ("sealed_pasta", "held_out_sealed")]
CHECKS = {"units": {"status": "unscorable", "reason": "units_not_compared"},
          "dom_location": {"status": "missing", "reason": "not_reported"}}
PAGE = b"<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Steps</h2><p>Simmer</p>"

# Runs the real CLI, but stops at the first case until the test creates `release`.
HELD = """
import os, pathlib, socket, sys, time
from platform_app import evaluation

ready, release, network = (pathlib.Path(value) for value in sys.argv[1:4])
version, runner = evaluation.BASELINES["platform_cards"]
attempts, blocked = [], []

def audit(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "socket.sendto"):
        attempts.append(event)

sys.addaudithook(audit)

def held(raw, media_type, origin):
    if not ready.exists():
        try:
            socket.create_connection(("127.0.0.1", 9), timeout=1)
        except RuntimeError as exc:
            blocked.append(str(exc))
        ready.write_text(str(os.getpid()))
        deadline = time.monotonic() + 30
        while not release.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
    return runner(raw, media_type, origin)

evaluation.BASELINES["platform_cards"] = (version, held)
code = evaluation.main(sys.argv[4:])
network.write_text(repr((attempts, blocked)))
raise SystemExit(code)
"""


def submit(client, key="run-1", **changes):
    return client.post(RUNS, json={"operation_id": key, **P09, **changes})


def opened(client, run_id, **params):
    response = client.get(f"{RUNS}/{run_id}", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def wait_for(path, seconds=20):
    deadline = time.monotonic() + seconds
    while not path.exists():
        assert time.monotonic() < deadline, f"{path.name} never appeared"
        time.sleep(0.01)


class Children:
    """Count launches and swap the child's command."""

    def __init__(self, monkeypatch):
        self.monkeypatch, self.real, self.launches = monkeypatch, evaluation_runs.command, []
        self.use(self.real)

    def use(self, build):
        def counted(manifest, baseline, run_id, output):
            self.launches.append(run_id)
            return build(manifest, baseline, run_id, output)
        self.monkeypatch.setattr(evaluation_runs, "command", counted)

    def script(self, source, *values):
        self.use(lambda *args: [sys.executable, "-c", source, *map(str, values), *self.real(*args)[3:]])

    @contextmanager
    def held(self, directory):
        """Hold the next replay. Leaving the block releases it."""
        ready, release, network = (directory / name for name in ("ready", "release", "network"))
        self.script(HELD, ready, release, network)
        try:
            yield ready, network
        finally:
            release.touch()


@contextmanager
def loopback_page(monkeypatch):
    """Serve the import fixture over a real socket in the API process."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(PAGE)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever)
    thread.start()

    def fetch(url):
        with urlopen(f"http://127.0.0.1:{server.server_port}/", timeout=5) as response:
            return response.read(), "text/html", url

    monkeypatch.setattr("platform_app.import_routes.fetch_public", fetch)
    try:
        yield
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_replay_isolated_while_household_writes(platform, monkeypatch, tmp_path):
    alice = platform.register("alice")
    other = {"Authorization": platform.login("alice").headers["Authorization"]}
    children = Children(monkeypatch)
    with loopback_page(monkeypatch), ThreadPoolExecutor(max_workers=1) as pool:
        with children.held(tmp_path) as (ready, network):
            run = pool.submit(submit, alice)
            wait_for(ready)
            # One client means one event loop, so a handler that blocks it cannot pass.
            imported = alice.post("/api/imports/url", headers=other, json={
                "operation_id": "import", "url": "https://recipes.example/soup"})
            saved = alice.post("/api/recipes", headers=other,
                               json={"operation_id": "save", "document": {"title": "Stew"}})
            repeated = alice.post(RUNS, headers=other, json={"operation_id": "run-1", **P09})
            assert not run.done()
        response = run.result(timeout=30)

    assert imported.status_code == 201, imported.text
    assert saved.status_code == 201, saved.text
    assert response.status_code == 201, response.text
    assert repeated.json() == response.json()
    assert children.launches == [response.json()["run_id"]]
    # The child's probe was blocked, and no connection or lookup got past the block.
    assert network.read_text() == "([], ['Network access is blocked during offline evaluation replay.'])"
    finished = opened(alice, response.json()["run_id"])
    assert finished["state"] == "complete" and finished["error"] is None
    assert len(finished["report"]["cases"]) == 5
    assert alice.get("/api/recipes/" + saved.json()["id"]).status_code == 200


def rows(platform, *tables):
    with closing(sqlite3.connect(platform.path)) as database:
        return {table: database.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in tables}


def gone(pid, seconds=10):
    """Whether the process ends. A zombie still answers, so a reaped child is gone at once."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(0.02)
    return False


def failed(client, run_id, code):
    run = opened(client, run_id)
    assert (run["state"], run["report"]) == ("failed", None)
    assert run["error"] == {"code": code, "message": evaluation_runs.ERRORS[code]}
    return run


def test_early_exit_leaves_a_failed_run(platform, monkeypatch):
    alice = platform.register("alice")
    children = Children(monkeypatch)
    children.use(lambda *_: [sys.executable, "-c", "raise SystemExit(3)"])

    response = submit(alice, "exit-1")
    assert response.status_code == 201, response.text
    run_id = response.json()["run_id"]
    assert len(children.launches) == 1
    run = failed(alice, run_id, "evaluator_exited")
    assert run["error"]["message"] == "The evaluator stopped before it produced a report."
    assert run["manifest"]["manifest_sha256"] == P09_SHA
    assert [case["id"] for case in run["manifest"]["inputs"]] == ELIGIBLE
    assert [(case["id"], case["reason"]) for case in run["manifest"]["exclusions"]] == EXCLUDED

    assert submit(alice, "exit-1").json() == {"run_id": run_id}
    conflict = submit(alice, "exit-1", baseline="library_recipe_scrapers")
    assert (conflict.status_code, conflict.json()["detail"]["message"]) == (409, "Idempotency key was used for different input")
    assert submit(alice, "exit-2", manifest_id="../manifest.json").status_code == 422
    assert len(children.launches) == 1

    children.use(children.real)
    second = submit(alice, "ok-1").json()["run_id"]
    assert second != run_id and len(children.launches) == 2
    assert opened(alice, second)["state"] == "complete"
    comparison = opened(alice, second, compare_to=run_id)["comparison"]
    assert comparison == {"prior_run_id": run_id, "status": "unavailable", "reason": "prior_not_complete",
                          "result": None, "cases": [], "splits": {}}
    assert opened(alice, run_id, compare_to=second)["comparison"]["reason"] == "current_not_complete"
    assert rows(platform, "evaluation_runs", "operations", "observations", "recipes", "revisions") == {
        "evaluation_runs": 2, "operations": 2, "observations": 0, "recipes": 0, "revisions": 0}


def test_timeout_kills_and_reaps_the_child_group(platform, monkeypatch, tmp_path):
    alice = platform.register("alice")
    pids = tmp_path / "pids"
    stalled = """
import os, pathlib, subprocess, sys, time
grandchild = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
pathlib.Path(sys.argv[1]).write_text(f"{os.getpid()} {grandchild.pid}")
time.sleep(60)
"""
    Children(monkeypatch).use(lambda *_: [sys.executable, "-c", stalled, str(pids)])
    monkeypatch.setattr(evaluation_runs, "TIME_LIMIT", 3.0)

    started = time.monotonic()
    response = submit(alice)
    assert response.status_code == 201, response.text
    assert time.monotonic() - started < 15
    child, grandchild = map(int, pids.read_text().split())
    with pytest.raises(ProcessLookupError):
        os.kill(child, 0)
    assert gone(grandchild)
    failed(alice, response.json()["run_id"], "timed_out")


# Runs the real CLI, then applies the change named by the first argument to its report.
# Writes the saved report as its own, after the change.
ALTERED = """
import json, pathlib, sys

change, saved, argv = sys.argv[1], sys.argv[2], sys.argv[3:]
report = json.loads(pathlib.Path(saved).read_text())
report["run_id"] = argv[argv.index("--run-id") + 1]
exec(change)
pathlib.Path(argv[argv.index("--output") + 1]).write_text(report if isinstance(report, str) else json.dumps(report))
"""


MISMATCHES = [
    "report['run_id'] = 'other'",
    "report['baseline'] = 'existing_website_import'",
    "report['baseline_version'] = 'other/9'",
    "report['manifest_sha256'] = '0' * 64",
    "report['offline'] = False",
    "report['sealed_mode'] = True",
    "report['cases'].pop()",
    "report['cases'][0]['input_sha256'] = '0' * 64",
    "report['excluded'].pop()",
    "del report['cases']",
    "del report['splits']",
    "del report['cases'][0]['score']",
    "del report['cases'][0]['split']",
    "report = []",
    "report = '{'",
    "report['padding'] = 'x' * 5_000_000",
]


def test_mismatched_report_is_refused(platform, monkeypatch, tmp_path):
    alice, children, saved = platform.register("alice"), Children(monkeypatch), tmp_path / "saved.json"
    report = evaluation.replay_manifest(evaluation_runs.MANIFESTS["p09"], baseline="platform_cards")
    saved.write_text(json.dumps(report))
    children.script(ALTERED, "pass", saved)
    assert opened(alice, submit(alice, "as it is").json()["run_id"])["state"] == "complete"

    for change in MISMATCHES:
        children.script(ALTERED, change, saved)
        run_id = submit(alice, change).json()["run_id"]
        assert opened(alice, run_id)["state"] == "failed", change
        failed(alice, run_id, "invalid_report")


@pytest.mark.parametrize(("argv", "code"), [
    (["/nonexistent/evaluator"], "launch_failed"),
    ([sys.executable, "-c", "pass"], "evaluator_exited"),
])
def test_child_that_reports_nothing_fails_the_run(platform, monkeypatch, argv, code):
    alice = platform.register("alice")
    Children(monkeypatch).use(lambda *_: argv)

    failed(alice, submit(alice).json()["run_id"], code)


def test_interrupted_run_fails_once_and_ignores_a_late_result(platform, monkeypatch):
    alice = platform.register("alice")
    children = Children(monkeypatch)
    finish, late = evaluation_runs.finish, {}
    monkeypatch.setattr(evaluation_runs, "finish", lambda engine, run_id, **result: late.update(result))
    run_id = submit(alice).json()["run_id"]
    assert opened(alice, run_id)["state"] == "running"
    busy = submit(alice, "run-2")
    assert (busy.status_code, busy.json()["detail"]["message"]) == (409, "An evaluation is already running")

    deadline = time.time() + evaluation_runs.TIME_LIMIT + evaluation_runs.GRACE
    monkeypatch.setattr(evaluation_runs, "now", lambda: deadline + 1)
    interrupted = failed(alice, run_id, "interrupted")
    assert finish(platform.app.state.engine, run_id, **late) is False
    assert opened(alice, run_id) == interrupted
    assert submit(alice).json() == {"run_id": run_id}

    monkeypatch.setattr(evaluation_runs, "finish", finish)
    assert opened(alice, submit(alice, "run-2").json()["run_id"])["state"] == "complete"
    assert len(children.launches) == 2


def test_retry_returns_the_original_run(platform, monkeypatch):
    alice = platform.register("alice")
    second = platform.login("alice")
    children = Children(monkeypatch)
    fixtures.discard_success(lambda: submit(alice))

    original = submit(second)
    assert original.status_code == 201
    assert children.launches == [original.json()["run_id"]]
    before = opened(alice, original.json()["run_id"])
    for change in ({"baseline": "library_recipe_scrapers"}, {"baseline": "unregistered"},
                   {"manifest_id": "unregistered"}):
        conflict = submit(alice, **change)
        assert (conflict.status_code, conflict.json()["detail"]) == (
            409, {"code": "key_reused", "message": "Idempotency key was used for different input"})
    # A registry that can no longer be read does not take the saved answer away.
    monkeypatch.setitem(evaluation_runs.MANIFESTS, "p09", evaluation_runs.BACKEND / "missing.json")
    assert submit(alice).json() == original.json()
    unreadable = submit(alice, "run-2")
    assert (unreadable.status_code, unreadable.json()["detail"]["message"]) == (503, "The registered manifest cannot be read")
    assert opened(alice, original.json()["run_id"]) == before
    assert len(children.launches) == 1
    assert rows(platform, "evaluation_runs", "operations") == {"evaluation_runs": 1, "operations": 1}


def test_same_key_race_launches_once(platform, monkeypatch):
    alice = platform.register("alice")
    second = platform.login("alice")
    children = Children(monkeypatch)

    first, other = fixtures.race_writes(platform.app.state.engine, lambda: submit(alice), lambda: submit(second))

    assert first.status_code == other.status_code == 201
    assert first.json() == other.json() and children.launches == [first.json()["run_id"]]
    assert rows(platform, "evaluation_runs", "operations") == {"evaluation_runs": 1, "operations": 1}


def test_failure_saving_the_reply_leaves_no_run_or_launch(platform, monkeypatch):
    alice = platform.register("alice")
    children = Children(monkeypatch)

    with fixtures.fail_after_write(platform.app.state.engine), pytest.raises(IntegrityError):
        submit(alice)

    assert children.launches == []
    assert rows(platform, "evaluation_runs", "operations") == {"evaluation_runs": 0, "operations": 0}
    assert submit(alice).status_code == 201 and len(children.launches) == 1


@pytest.mark.parametrize("body", [
    {"manifest_id": "tests/fixtures/p09/manifest.json"},
    {"manifest_id": "/etc/passwd"},
    {"baseline": "platform_cards; rm -rf /"},
    {"baseline": "compare"},
    {"manifest_id": ""},
    {"operation_id": ""},
    {"operation_id": "k" * 129},
    {"path": "tests/fixtures/p09/manifest.json"},
    {"command": ["sh", "-c", "true"]},
    {"include_held_out": True},
])
def test_paths_and_commands_are_refused_before_launch(platform, monkeypatch, body):
    alice = platform.register("alice")
    children = Children(monkeypatch)

    response = alice.post(RUNS, json={"operation_id": "run-1", **P09, **body})

    assert response.status_code == 422, response.text
    assert children.launches == []
    assert rows(platform, "evaluation_runs", "operations") == {"evaluation_runs": 0, "operations": 0}


def test_runs_stay_in_their_household(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    mine, theirs = submit(alice).json()["run_id"], submit(bob).json()["run_id"]

    assert [run["run_id"] for run in alice.get(RUNS).json()["runs"]] == [mine]
    assert [run["run_id"] for run in bob.get(RUNS).json()["runs"]] == [theirs]
    missing = {"detail": {"code": "not_found", "message": "Evaluation run not found"}}
    for url in (f"{RUNS}/{theirs}", f"{RUNS}/{theirs}?compare_to={mine}", f"{RUNS}/{mine}?compare_to={theirs}",
                f"{RUNS}/unknown", f"{RUNS}/{mine}?compare_to=unknown"):
        response = alice.get(url)
        assert (response.status_code, response.json()) == (404, missing), url
    signed_out = platform.client()
    assert signed_out.get(RUNS).status_code == 401
    assert signed_out.get(f"{RUNS}/{mine}").status_code == 401
    assert signed_out.get(f"{RUNS}/{mine}?compare_to={mine}").status_code == 401
    assert submit(signed_out, "run-2").status_code == 401


def test_selectors_list_registered_names(platform):
    alice = platform.register("alice")
    empty = alice.get(RUNS).json()
    reason = "Local AI is not configured"
    assert empty == {
        "manifest_ids": ["p09"], "runs": [], "runs_truncated": False,
        "baselines": ["existing_website_import", "library_recipe_scrapers", "platform_cards"],
        "workflows": [{"id": name, "label": label, "available": False, "reason": reason} for name, label in (
            ("constrained-selection", "Constrained selection"), ("structured-generation", "Validated generation"),
            ("hybrid-verification", "Hybrid verification"))],
        "model_policies": [{"id": "default", "available": True, "reasons": []},
                           {"id": "auto", "available": True, "reasons": []},
                           {"id": "exact", "available": True, "reasons": []}],
        "eligible_cases": {"p09": 5}, "configured": False, "worker": {"alive": False}}

    run_id = submit(alice).json()["run_id"]

    [summary] = alice.get(RUNS).json()["runs"]
    run = opened(alice, run_id)
    assert summary == {name: run[name] for name in
                       ("run_id", "kind", "manifest_id", "baseline", "state", "started_at", "finished_at",
                        "model")}
    assert summary["model"] is None and summary["kind"] == "offline"
    assert summary["state"] == "complete" and summary["finished_at"] >= summary["started_at"]


def stable(report):
    return {**report, "run_id": None, "cases": [{**case, "elapsed_ms": None} for case in report["cases"]],
            "splits": {name: {**split, "median_elapsed_ms": None, "max_elapsed_ms": None}
                       for name, split in report["splits"].items()}}


def test_two_runs_show_five_cases_and_four_exclusions(platform):
    alice = platform.register("alice")
    first, second = (opened(alice, submit(alice, key).json()["run_id"]) for key in ("run-1", "run-2"))

    assert first["run_id"] != second["run_id"]
    for run in (first, second):
        report, manifest = run["report"], run["manifest"]
        assert report["run_id"] == run["run_id"] and report["manifest_sha256"] == P09_SHA
        assert [case["id"] for case in report["cases"]] == ELIGIBLE
        assert all(case["score"]["passed"] and case["error"] is None for case in report["cases"])
        assert [(case["id"], case["reason"]) for case in report["excluded"]] == EXCLUDED
        assert manifest["synthetic"] is True and manifest["dataset_version"] == "p09-synthetic-1"
        assert [case["input_sha256"] for case in manifest["inputs"]] == [
            case["input_sha256"] for case in report["cases"]]
        assert manifest["versions"] == {"baseline": report["baseline_version"], "python": report["python_version"],
                                        "recipe_scrapers": report["recipe_scrapers_version"]}
        assert report["code_version"]
    assert stable(first["report"]) == stable(second["report"])
    assert first["manifest"] == second["manifest"]

    # The sealed case contributes its ID, split and reason only.
    sealed = next(case for case in json.loads(evaluation_runs.MANIFESTS["p09"].read_text())["cases"]
                  if case["id"] == "sealed_pasta")
    private = [sealed["input_path"], sealed["input_sha256"], sealed["source_family"], sealed["expected"]["title"],
               *(line["text"] for line in sealed["expected"]["ingredients"])]
    with closing(sqlite3.connect(platform.path)) as database:
        stored = "\n".join(database.iterdump())
    for value in private:
        assert value not in json.dumps([first, second]) and value not in stored, value


def test_reopened_run_keeps_manifest_errors_and_timings(platform):
    alice = platform.register("alice")
    run_id = submit(alice, baseline="library_recipe_scrapers").json()["run_id"]
    saved = opened(alice, run_id)

    again = opened(platform.login("alice"), run_id)

    assert again == saved
    cases = {case["id"]: case for case in again["report"]["cases"]}
    assert [name for name, case in cases.items() if case["error"]] == [
        "rep_grouped_bread", "chal_plain_unstructured", "reg_nested_howto"]
    assert all(case["elapsed_ms"] >= 0 for case in cases.values())
    assert [case["id"] for case in again["manifest"]["inputs"]] == ELIGIBLE


def test_comparison_preserves_first_report(platform):
    alice = platform.register("alice")
    first = submit(alice).json()["run_id"]
    saved = opened(alice, first)
    second = submit(alice, "run-2", baseline="library_recipe_scrapers").json()["run_id"]

    compared = opened(alice, second, compare_to=first)

    comparison = compared.pop("comparison")
    assert compared == opened(alice, second)
    assert (comparison["prior_run_id"], comparison["status"], comparison["reason"]) == (first, "compared", None)
    assert comparison["result"]["before_baseline"] == "platform_cards"
    assert comparison["result"]["after_baseline"] == "library_recipe_scrapers"
    assert [case["id"] for case in comparison["cases"]] == ELIGIBLE
    assert [case["id"] for case in comparison["cases"] if case["changed"]] == sorted(
        comparison["result"]["changed_cases"], key=ELIGIBLE.index)
    assert "rep_grouped_bread" in comparison["result"]["changed_cases"]
    bread = comparison["cases"][0]
    assert bread["prior"]["passed"] is True and bread["prior"]["error"] is None
    assert bread["current"]["error"]
    assert bread["current"]["elapsed_ms"] == opened(alice, second)["report"]["cases"][0]["elapsed_ms"]
    # A failed extraction returned no lines, so precision has nothing to divide by.
    assert bread["current"]["ingredient_precision"] == {"hits": 0, "total": 0, "value": None}
    assert bread["prior"]["ingredient_recall"] == {"hits": 4, "total": 4, "value": 1.0}
    assert bread["current"]["checks"] == bread["prior"]["checks"] == CHECKS
    assert list(comparison["splits"]) == ["representative", "challenge", "regression", "held_out"]
    empty = {"hits": 0, "total": 0, "value": None}
    assert comparison["splits"]["held_out"]["current"]["ingredient_recall"] == empty
    assert opened(alice, first) == saved


def controlled_manifest(directory):
    """Two verified cases. One JSON-LD line for a whole list is a summary, so `platform_cards` keeps the visible eggs."""
    cases = []
    for case_id, split, visible, linked, step in (
        ("eggs", "challenge", ["1 egg", "1 egg", "1 egg"], ["1 egg"], "Whisk eggs."),
        ("soup", "representative", ["1 cup lentils", "4 cups water"], ["1 cup lentils", "4 cups water"],
         "Simmer 20 minutes."),
    ):
        data = json.dumps({"@context": "https://schema.org", "@type": "Recipe", "name": case_id,
                           "recipeIngredient": linked,
                           "recipeInstructions": [{"@type": "HowToStep", "text": step}]})
        items = "".join(f"<li>{line}</li>" for line in visible)
        page = (f'<!doctype html><html><head><script type="application/ld+json">{data}</script></head><body>'
                f"<h1>{case_id}</h1><h2>Ingredients</h2><ul>{items}</ul>"
                f"<h2>Instructions</h2><ol><li>{step}</li></ol></body></html>").encode()
        (directory / f"{case_id}.html").write_bytes(page)
        digest = hashlib.sha256(page).hexdigest()
        cases.append({
            "id": case_id, "split": split, "source_family": f"family-{case_id}", "input_path": f"{case_id}.html",
            "media_type": "text/html", "input_sha256": digest, "review_level": "verified",
            "verification": {"verified_by": "fixture-curator", "verified_at": "2026-12-21T00:00:00+00:00",
                             "source_digest": digest, "reason": "Authored with the page."},
            "expected": {"title": case_id, "ingredients": [{"text": line, "group": None} for line in visible],
                         "steps": [{"text": step, "group": None}]},
        })
    path = directory / "manifest.json"
    path.write_text(json.dumps({"schema_version": 1, "dataset_version": "controlled-1", "cases": cases}))
    return path


def test_dropped_occurrence_changes_one_case(platform, monkeypatch, tmp_path):
    alice = platform.register("alice")
    monkeypatch.setitem(evaluation_runs.MANIFESTS, "controlled", controlled_manifest(tmp_path))
    before = submit(alice, "before", manifest_id="controlled").json()["run_id"]
    after = submit(alice, "after", manifest_id="controlled", baseline="library_recipe_scrapers").json()["run_id"]

    comparison = opened(alice, after, compare_to=before)["comparison"]

    assert comparison["result"]["changed_cases"] == ["eggs"]
    cases = {case["id"]: case for case in comparison["cases"]}
    assert (cases["eggs"]["changed"], cases["soup"]["changed"]) == (True, False)
    full, third = {"hits": 3, "total": 3, "value": 1.0}, {"hits": 1, "total": 3, "value": 0.3333}
    assert cases["eggs"]["prior"]["ingredient_recall"] == full
    assert cases["eggs"]["current"]["ingredient_recall"] == third
    challenge = comparison["splits"]["challenge"]
    assert (challenge["prior"]["ingredient_recall"], challenge["current"]["ingredient_recall"]) == (full, third)
    assert challenge["prior"]["ingredient_precision"] == full
    assert challenge["current"]["ingredient_precision"] == {"hits": 1, "total": 1, "value": 1.0}
    for split in ("regression", "held_out"):
        for side in comparison["splits"][split].values():
            assert side["ingredient_recall"] == {"hits": 0, "total": 0, "value": None}

    mismatched = submit(alice, "p09").json()["run_id"]
    for current, prior in ((mismatched, before), (after, mismatched)):
        assert opened(alice, current, compare_to=prior)["comparison"] == {
            "prior_run_id": prior, "status": "manifest_mismatch", "reason": "manifest_changed",
            "result": None, "cases": [], "splits": {}}


def test_manifest_mismatch_returns_no_deltas(platform, monkeypatch, tmp_path):
    """A run that failed still says its manifest differs, before any delta."""
    alice = platform.register("alice")
    monkeypatch.setitem(evaluation_runs.MANIFESTS, "controlled", controlled_manifest(tmp_path))
    current = submit(alice).json()["run_id"]
    Children(monkeypatch).use(lambda *_: [sys.executable, "-c", "raise SystemExit(3)"])
    prior = submit(alice, "run-2", manifest_id="controlled").json()["run_id"]

    comparison = opened(alice, current, compare_to=prior)["comparison"]

    assert (comparison["status"], comparison["result"], comparison["cases"]) == ("manifest_mismatch", None, [])


def test_replay_leaves_recipes_and_learning_unchanged(platform, monkeypatch):
    alice = platform.register("alice")
    fixtures.recipe(alice)

    def snapshot():
        with closing(sqlite3.connect(platform.path)) as database:
            names = [name for name, in database.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
            return {name: sorted(map(repr, database.execute(f"SELECT * FROM {name}")))
                    for name in names if name not in ("evaluation_runs", "operations")}

    before = snapshot()
    assert opened(alice, submit(alice).json()["run_id"])["state"] == "complete"
    Children(monkeypatch).use(lambda *_: [sys.executable, "-c", "raise SystemExit(3)"])
    assert opened(alice, submit(alice, "run-2").json()["run_id"])["state"] == "failed"

    assert snapshot() == before


def test_restart_and_restore_keep_both_runs(tmp_path, monkeypatch):
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path) as instance:
        alice = instance.register("alice")
        first = submit(alice).json()["run_id"]
        second = submit(alice, "run-2", baseline="library_recipe_scrapers").json()["run_id"]
        children = Children(monkeypatch)
        children.use(lambda *_: [sys.executable, "-c", "raise SystemExit(3)"])
        third = submit(alice, "run-3").json()["run_id"]
        saved = {run_id: opened(alice, run_id) for run_id in (first, second, third)}
        listed = alice.get(RUNS).json()
        comparison = opened(alice, second, compare_to=first)
    assert [run["state"] for run in saved.values()] == ["complete", "complete", "failed"]

    _, restored = fixtures.restore_backup(path, tmp_path / "restored.sqlite")
    for copy in (path, tmp_path / "restored.sqlite"):
        with fixtures.installation(copy) as instance:
            alice = instance.login("alice")
            assert {run_id: opened(alice, run_id) for run_id in saved} == saved
            assert alice.get(RUNS).json() == listed
            assert opened(alice, second, compare_to=first) == comparison
            assert submit(alice).json() == {"run_id": first}
            assert rows(instance, "evaluation_runs", "operations", "observations") == {
                "evaluation_runs": 3, "operations": 3, "observations": 0}
    assert len(children.launches) == 1


def test_run_that_cannot_prepare_fails_at_once(platform, monkeypatch):
    alice = platform.register("alice")
    children = Children(monkeypatch)

    def full(**_):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(evaluation_runs, "TemporaryDirectory", full)

    response = submit(alice)

    assert response.status_code == 201, response.text
    failed(alice, response.json()["run_id"], "launch_failed")
    assert children.launches == []
