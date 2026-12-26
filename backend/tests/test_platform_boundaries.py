"""Rules about the repository itself that no feature test would notice.

`ticket_workflow preflight` checks the first two for a ticket. A PR without a ticket skips it.
"""
import re
import subprocess
from pathlib import Path

import pytest

from scripts.ticket_workflow import unmapped

ROOT = Path(__file__).resolve().parents[2]

# Tables that one module owns: who writes them, and who else may read them. Everyone else asks
# the owner. Add a reader only if the owner cannot answer, and say why in the PR.
OWNED = {
    "cook_plans": ("cook_plan", {"history"}),
    # The mode is a display choice, so no other answer may depend on it.
    "interface_preferences": ("view_preferences", set()),
    "operations": ("operations", set()),
    "owned_jobs": ("owned_jobs", {"challenge_cases", "conversion_generate", "evaluation_queue", "food_resolution",
                                  "recognition", "span_resolution"}),
    # `planned_meals` imports `meals`, so the deletion of a meal counts its own plans.
    "planned_meals": ("planned_meals", {"meals"}),
    "recipe_pictures": ("recipe_pictures", {"backup", "imports"}),
    "shopping_items": ("shopping", set()),
    "source_blobs": ("imports", {"backup", "evaluation_bundle", "image_source"}),
    "stock_settings": ("stock_settings", {"preferences"}),
}


def using(sources, table):
    """The modules whose SQL writes `table`, and those whose SQL reads it."""
    write = re.compile(rf'\b(?:INTO|UPDATE|DELETE\s+FROM)\s+"?{table}\b')
    read = re.compile(rf'(?<!DELETE )\b(?:FROM|JOIN)\s+"?{table}\b')
    return ({name for name, text in sources.items() if write.search(text)},
            {name for name, text in sources.items() if read.search(text)})


@pytest.mark.docs
def test_every_platform_module_is_in_the_map_beside_it():
    assert unmapped(ROOT) == []


def test_no_committed_file_is_one_git_ignores():
    found = subprocess.run(["git", "ls-files", "-ci", "--exclude-standard"], cwd=ROOT, capture_output=True,
                           text=True, check=True)
    assert found.stdout.splitlines() == []


@pytest.mark.parametrize("table", OWNED)
def test_only_its_owner_touches_a_table(table):
    owner, readers = OWNED[table]
    sources = {path.stem: path.read_text(encoding="utf-8") for path in (ROOT / "backend/platform_app").glob("*.py")}
    writing, reading = using(sources, table)
    assert writing == {owner}, "Write through the owner"
    assert reading - {owner} == readers, "Read through the owner, or remove a reader that is gone"


@pytest.mark.parametrize("sql, found", [
    ("INSERT INTO stock_settings(mode) VALUES (1)", ({"new"}, set())),
    ("UPDATE stock_settings SET mode = 1", ({"new"}, set())),
    ("DELETE FROM stock_settings", ({"new"}, set())),
    ("SELECT mode FROM\n    stock_settings", (set(), {"new"})),
    ("SELECT 1 FROM foods f JOIN stock_settings s ON s.target = f.id", (set(), {"new"})),
    ("SELECT mode FROM stock_settings_old", (set(), set())),
    ("from platform_app import stock_settings", (set(), set())),
])
def test_the_table_check_reads_sql(sql, found):
    assert using({"new": sql}, "stock_settings") == found
