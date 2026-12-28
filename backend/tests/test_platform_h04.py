"""H04: what stays of a baseline that read pages with the first app, and links to what is still here."""

from pathlib import Path
import re
import subprocess

import pytest

from platform_app import evaluation
from tests.platform_fixtures import platform
from tests.test_platform_p23a1 import Children, RUNS, opened, rows, submit

DROPPED, VERSION = "existing_website_import", "website-import/legacy-1"
# A build that still has the baseline. Its reader does not matter, only the name and version that it saves.
EARLIER = f"""
import sys
from platform_app import evaluation

evaluation.BASELINES["{DROPPED}"] = ("{VERSION}", evaluation.BASELINES["library_recipe_scrapers"][1])
raise SystemExit(evaluation.main(sys.argv[1:]))
"""


def test_a_run_of_a_dropped_baseline_still_opens(platform, monkeypatch):
    alice = platform.register("alice")
    with monkeypatch.context() as earlier:
        earlier.setitem(evaluation.BASELINES, DROPPED, (VERSION, None))
        Children(earlier).script(EARLIER)
        old = submit(alice, baseline=DROPPED).json()["run_id"]

    run = opened(alice, old)
    assert (run["state"], run["baseline"]) == ("complete", DROPPED)
    assert (run["report"]["baseline"], run["report"]["baseline_version"]) == (DROPPED, VERSION)
    assert [listed["baseline"] for listed in alice.get(RUNS).json()["runs"]] == [DROPPED]

    new = submit(alice, "run-2").json()["run_id"]
    for current, prior in ((new, old), (old, new)):
        comparison = opened(alice, current, compare_to=prior)["comparison"]
        assert (comparison["prior_run_id"], comparison["status"]) == (prior, "compared")
        assert comparison["result"]["changed_cases"]


def test_a_dropped_baseline_cannot_start(platform, monkeypatch):
    alice = platform.register("alice")
    children = Children(monkeypatch)
    refused = submit(alice, baseline=DROPPED)
    assert (refused.status_code, refused.json()) == (
        422, {"detail": {"code": "invalid_request", "message": "Choose a registered manifest and baseline"}})
    assert children.launches == [] and rows(platform, "evaluation_runs", "operations") == {
        "evaluation_runs": 0, "operations": 0}


@pytest.mark.docs
def test_every_link_leads_somewhere():
    """In each Markdown file, a link to a file of the repository. `platform_tickets` also checks headings, in docs/platform only."""
    root = Path(__file__).resolve().parents[2]
    listed = subprocess.run(["git", "ls-files", "-z"], cwd=root, capture_output=True, text=True, check=True).stdout
    files = [name for name in listed.split("\0") if name]
    here = {root / name for name in files}
    here |= {folder for file in here for folder in file.parents}
    lost = []
    for name in files:
        if not name.endswith(".md") or name.startswith("backend/tests/fixtures/"):
            continue
        prose = re.sub(r"```.*?```|`[^`\n]*`", "", (root / name).read_text(encoding="utf-8"), flags=re.S)
        for link in re.findall(r"\]\(([^)#\s]+)[^)]*\)", prose):
            if not re.match(r"[a-z]+:", link) and Path((root / name).parent / link).resolve() not in here:
                lost.append(f"{name}: {link}")
    assert not lost
