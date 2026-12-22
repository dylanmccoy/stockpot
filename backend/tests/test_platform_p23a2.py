"""P23A2: queued evaluation runs. Synthetic fixtures, a temporary database and the fake queue."""
import json
from pathlib import Path
import subprocess
import sys

BACKEND = Path(__file__).resolve().parents[1]


def test_recorded_answers_replay():
    def replay():
        return subprocess.run(
            [sys.executable, "-m", "platform_app.evaluation_workflows", "tests/fixtures/workflows_p23a2.json"],
            cwd=BACKEND, capture_output=True, text=True, check=True, timeout=60).stdout

    first = replay()
    assert replay() == first
    report = json.loads(first)
    assert report["totals"] == {
        "cases": 9, "answered": 6, "abstained": 1, "unnecessary_abstentions": 1, "rejected": 2, "passed": 4,
        "wrong_numbers": 1, "disputed_lines": 1}
    rows = report["results"]
    assert [row["outcome"] for row in rows] == [
        "answered", "answered", "abstained", "rejected", "answered", "answered", "rejected", "answered", "answered"]
    assert rows[0]["passed"] is True
    assert rows[1]["ingredient_recall"] == 0.6667
    assert rows[2]["ingredient_recall"] == 0.0 and rows[2]["ingredient_precision"] is None
    assert rows[3]["reason"] == "The answer referred to text that is not in the source."
    assert rows[4]["passed"] is True and rows[4]["group_retention"] == 1.0
    assert rows[5]["wrong_numbers"] == 1 and rows[5]["step_recall"] == 0.5
    assert rows[6]["reason"] == "The answer is not the expected shape."
    assert rows[7]["passed"] is True and rows[7]["disputed_lines"] == 0
    assert rows[8]["passed"] is True and rows[8]["disputed_lines"] == 1
