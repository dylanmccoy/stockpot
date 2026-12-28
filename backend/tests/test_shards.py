"""CI splits the suite with `--shard`. Every test must land in exactly one part."""
import os
from pathlib import Path
import subprocess
import sys

import pytest

from tests.conftest import long_first, shard


@pytest.mark.parametrize("count", [1, 2, 3, 7])
def test_shards_cover_every_test_once(count):
    items = list(range(100))
    parts = [shard(items, f"{index}/{count}") for index in range(1, count + 1)]
    assert sorted(sum(parts, [])) == items


@pytest.mark.parametrize("spec", ["0/2", "3/2"])
def test_a_shard_outside_the_range_is_refused(spec):
    with pytest.raises(pytest.UsageError):
        shard([1, 2], spec)


@pytest.mark.parametrize("workers", [1, 5, 6, 12])
@pytest.mark.parametrize("long", [set(), {99}, set(range(40, 54)), set(range(100))])
def test_every_worker_starts_with_its_share_of_the_long_tests(workers, long):
    dealt = long_first(list(range(100)), long.__contains__, workers)
    assert sorted(dealt) == list(range(100))
    shares = []
    for number in range(workers):  # As `--dist worksteal` cuts the list.
        size = len(dealt) // (workers - number)
        part, dealt = dealt[:size], dealt[size:]
        shares.append(sum(item in long for item in part))
        assert all(item in long for item in part[:shares[-1]])
    assert max(shares) - min(shares) <= 1


FILES = {
    "test_good.py": "open('ran', 'a').write('x')\ndef test_good():\n    pass\n",
    "test_fails.py": "def test_fails():\n    kept = 1\n    assert kept == 2\n",
    "test_syntax.py": "def test_never(:\n    pass\n",
    "test_import.py": "import no_such_module\n",
    "other.py": "",
}


@pytest.mark.parametrize("workers", ["0", "2"])
def test_rewriting_before_the_workers_start_hides_nothing(tmp_path, workers):
    """Each file runs or fails as always, and pytest still explains a failure. Without workers nothing is done before."""
    for name, source in FILES.items():
        (tmp_path / name).write_text(source)
    (tmp_path / "conftest.py").write_text(
        f"import sys\nfrom pathlib import Path\nsys.path.insert(0, {str(Path(__file__).parents[1])!r})\n"
        "from tests.rewrite_once import rewrite_once\n"
        "def pytest_xdist_setupnodes(config):\n    rewrite_once(config)\n    assert not Path('ran').exists()\n"
        "    Path('found').write_text(' '.join(path.name for path in Path('__pycache__').iterdir()))\n")
    clean = {name: value for name, value in os.environ.items() if not name.startswith("PYTEST_")}
    done = subprocess.run([sys.executable, "-m", "pytest", "-n", workers, "--continue-on-collection-errors", "--rootdir", ".", "."],
                          cwd=tmp_path, env=clean, capture_output=True, text=True)
    assert "1 failed, 1 passed, 2 errors" in done.stdout and "INTERNALERROR" not in done.stdout + done.stderr, done.stdout
    assert "assert 1 == 2" in done.stdout and "SyntaxError" in done.stdout and "no_such_module" in done.stdout
    found = tmp_path / "found"
    assert found.exists() == (workers == "2")
    if found.exists():
        names = found.read_text()
        assert "test_good." in names and "test_fails." in names and "test_syntax." not in names and "other." not in names
