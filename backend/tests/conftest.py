"""Test seam for the backend suite (R-8, Phase 2).

No `app.dependency_overrides` anywhere. The app under test is built with the
production factory `create_app(settings, engine)` over an engine produced by
the production `make_engine(...)`. Because `make_engine` recognises the
in-memory URL and returns a `StaticPool` engine, the fixture engine carries the
`connect` / `begin` listeners as production (`isolation_level=None`,
`PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`, `BEGIN IMMEDIATE`). See
`test_engine_listeners.py` for the listener-parity assertions (R-8).

Isolation: each test gets a fresh `make_engine("sqlite://")` engine. A
StaticPool in-memory database lives only as long as its single pooled
connection, so a new engine per test == a brand-new empty schema.
`create_app`'s lifespan runs `Base.metadata.create_all` when `TestClient` is
entered as a context manager.
"""

import contextlib
import importlib
import os
import shutil
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx import Response
from hypothesis import HealthCheck, settings
from hypothesis.internal.conjecture import providers
from hypothesis.internal.constants_ast import Constants
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher
from sqlalchemy.engine import Engine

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
# user. Both apps build their hasher at import, so this must run before they are imported.
# Subprocesses keep the production hasher. See `test_password_hashing.py`.
PasswordHash.recommended = classmethod(
    lambda cls: cls((Argon2Hasher(time_cost=1, memory_cost=8, parallelism=1),))
)

from tests import route_cache

route_cache.install()

from app.config import Settings
from app.database import make_engine
from app.main import create_app


def pytest_sessionstart(session):
    """Compile the test files once, on all CPUs. In CI they are new, and otherwise every worker compiles all of them."""
    is_worker = "PYTEST_XDIST_WORKER" in os.environ
    if "CI" not in os.environ or is_worker or not session.config.getoption("numprocesses", None):
        return
    names = sorted(f"tests.{path.stem}" for path in Path(__file__).parent.glob("test_*.py"))
    importlib.import_module("platform_app.main")  # Once, for all of the processes below.
    count = os.cpu_count() or 1
    children = []
    for number in range(count):
        child = os.fork()
        if not child:
            for name in names[number::count]:
                with contextlib.suppress(BaseException):  # The collection reports what is wrong with a file.
                    importlib.import_module(name)
            os._exit(0)
        children.append(child)
    for child in children:
        os.waitpid(child, 0)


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
    items[:] = shard(items, config.getoption("--shard"))
    workers = int(os.environ.get("PYTEST_XDIST_WORKER_COUNT", 1))
    items[:] = long_first(items, lambda item: item.get_closest_marker("long"), workers)


@pytest.hookimpl(optionalhook=True)
def pytest_xdist_auto_num_workers(config):
    """Use more workers than CPUs for `-n auto`, because the longest tests mostly wait for processes."""
    return min(12, max(2, (os.cpu_count() or 1) * 3 // 2))


# Fixed registration code so the auth fixtures below (and Pass 2c's auth tests)
# have a stable secret. `allow_registration=True` opens the endpoint.
REGISTRATION_CODE = "phase2-test-registration-code"

_TEST_USERNAME = "tester"
_TEST_PASSWORD = "correct horse battery"  # Valid length for RegisterRequest.


@pytest.fixture(name="test_settings")
def test_settings_fixture() -> Settings:
    """A `Settings` instance wired for the in-memory test app.

    Explicit kwargs outrank env vars and `.env` in pydantic-settings, so this is
    hermetic regardless of the developer's environment.
    """
    return Settings(
        database_url="sqlite://",
        allow_registration=True,
        registration_code=REGISTRATION_CODE,
    )


@pytest.fixture(name="test_engine")
def test_engine_fixture(test_settings: Settings) -> Iterator[Engine]:
    """Create an in-memory engine with the production listeners attached."""
    engine = make_engine(test_settings.database_url)
    try:
        yield engine
    finally:
        engine.dispose()


@pytest.fixture(name="built_app")
def built_app_fixture(test_settings: Settings, test_engine: Engine) -> FastAPI:
    """Build the test app with the production factory and no overrides."""
    return create_app(test_settings, test_engine)


@pytest.fixture(name="client")
def client_fixture(built_app: FastAPI) -> Iterator[TestClient]:
    """Yield a client whose lifespan creates the in-memory database schema."""
    with TestClient(built_app) as c:
        yield c


# --------------------------------------------------------------------------- #
# Auth fixtures.
#
# These call `POST /api/auth/register` and `POST /api/auth/login`, which Pass 2c
# implements. They are written against those endpoints now (per R-8), but no
# test consumes them yet, so they are not exercised until 2c lands auth. They
# are NOT fake-auth stubs: they hit the real endpoints and will fail loudly
# (404) if used before 2c. Pass 2c migrates the recipe tests onto `auth_client`.
# --------------------------------------------------------------------------- #


def _response_error(action: str, response: Response) -> str:
    return f"{action} failed: {response.status_code} {response.text}"


def _register_and_login(c: TestClient, username: str, password: str) -> dict:
    registration = {
        "username": username,
        "password": password,
        "code": REGISTRATION_CODE,
    }
    reg = c.post(
        "/api/auth/register",
        json=registration,
    )
    assert reg.status_code == 201, _response_error("register", reg)
    login = c.post(
        "/api/auth/login",
        json={"username": username, "password": password},
    )
    assert login.status_code == 200, _response_error("login", login)
    body = login.json()
    assert "token" in body, body
    return body


@pytest.fixture(name="user")
def user_fixture(client: TestClient) -> dict:
    """The registered user's `UserRead` (id, username, created_at)."""
    return _register_and_login(client, _TEST_USERNAME, _TEST_PASSWORD)["user"]


@pytest.fixture(name="auth_client")
def auth_client_fixture(client: TestClient) -> TestClient:
    """`client` with a valid `Authorization: Bearer <token>` header attached."""
    body = _register_and_login(client, _TEST_USERNAME, _TEST_PASSWORD)
    token = body["token"]
    client.headers["Authorization"] = f"Bearer {token}"
    return client
