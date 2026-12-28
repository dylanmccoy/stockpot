"""Set up the suite: files in memory, the same generated cases every time, cheap passwords and parts for CI."""

import gc
import os
import shutil
import sys
from pathlib import Path

import pytest
from hypothesis import HealthCheck, settings
from hypothesis.internal.conjecture import providers
from hypothesis.internal.constants_ast import Constants
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher

# Some agents run with bytecode off, and then every process the tests start compiles its imports again.
os.environ.pop("PYTHONDONTWRITEBYTECODE", None)
sys.dont_write_bytecode = False

# Every commit waits for the disk, and most tests commit to a file. Keep those files in memory
# where Linux offers it. Killing a process loses nothing there, so crash tests still hold.
MEMORY = Path("/dev/shm")
if "PYTEST_DEBUG_TEMPROOT" not in os.environ and os.access(MEMORY, os.W_OK) and (
        shutil.disk_usage(MEMORY).free > 2 * 1024**3):
    os.environ["PYTEST_DEBUG_TEMPROOT"] = str(MEMORY)

# Properties try the same cases in every run and on every worker. `derandomize` alone does not do that,
# because Hypothesis also tries constants from whatever project modules are loaded. It has no setting
# for that, so this replaces a private function. `pyproject.toml` pins the version that has it.
if not hasattr(providers, "_get_local_constants"):
    raise pytest.UsageError("Hypothesis no longer has providers._get_local_constants, so properties would try other cases "
                            "in each run. Find what replaced it, or go back to the version in uv.lock.")
providers._get_local_constants = lambda nothing=Constants(): nothing
# A busy machine is slow, and that is not a failure.
settings.register_profile("same", derandomize=True, database=None, deadline=None, max_examples=200,
                          suppress_health_check=[HealthCheck.too_slow])
settings.register_profile("explore", settings.get_profile("same"), derandomize=False, max_examples=5000)
settings.load_profile("same")

# Production hashing costs about 60 ms and 64 MB per password, and most tests register a
# user. The app builds its hasher at import, so this must run before it is imported.
# Subprocesses keep the production hasher. See `test_password_hashing.py`.
PasswordHash.recommended = classmethod(
    lambda cls: cls((Argon2Hasher(time_cost=1, memory_cost=8, parallelism=1),))
)

from tests import route_cache

route_cache.install()

from tests.rewrite_once import rewrite_once


def shard(items, spec):
    """Take every Nth test, so CI jobs `1/N` to `N/N` run each test exactly once between them."""
    index, count = map(int, spec.split("/"))
    if not 1 <= index <= count:
        raise pytest.UsageError(f"--shard {spec} is not between 1/{count} and {count}/{count}")
    return items[index - 1::count]


def long_first(items, is_long, workers):
    """Deal the long tests to the front of each worker's part, so that none starts when the others are done.

    `--dist worksteal` cuts the list into one part per worker, and an idle worker takes from the end of another part.
    """
    long, short = [item for item in items if is_long(item)], [item for item in items if not is_long(item)]
    dealt = []
    for number in range(workers):
        left = workers - number
        size = (len(items) - len(dealt)) // left  # As xdist cuts it.
        first = long[left - 1::left]
        del long[left - 1::left]
        rest = size - len(first)
        dealt += first + short[:rest]
        del short[:rest]
    return dealt


def pytest_addoption(parser):
    parser.addoption("--shard", default="1/1", metavar="I/N", help="run part I of N of the selected tests")


@pytest.hookimpl(trylast=True)  # After `-m` and `-k`, so that the parts are cut from the tests that run.
def pytest_collection_modifyitems(config, items):
    def is_long(item):
        return item.get_closest_marker("long") is not None

    # One worker makes the home that `prepared` copies, and the others that want it wait. So they do other tests first.
    long = sorted((item for item in items if is_long(item)), key=lambda item: "prepared" in item.fixturenames)
    # The long tests are much of the work, so the parts get equally many of them.
    spec = config.getoption("--shard")
    items[:] = shard(long, spec) + shard([item for item in items if not is_long(item)], spec)
    workers = int(os.environ.get("PYTEST_XDIST_WORKER_COUNT", 1))
    items[:] = long_first(items, is_long, workers)


def pytest_collection_finish():
    """Leave what the imports and the collection made out of the garbage collection. It stays for the whole run.

    Every full collection went through all of it again. With that, collecting was 17% of the processor time.
    """
    gc.collect()
    gc.freeze()


@pytest.hookimpl(optionalhook=True)
def pytest_xdist_setupnodes(config):
    rewrite_once(config)


@pytest.hookimpl(optionalhook=True)
def pytest_xdist_auto_num_workers(config):
    """Use more workers than CPUs for `-n auto`, because the longest tests mostly wait for processes."""
    return min(12, max(2, (os.cpu_count() or 1) * 3 // 2))
