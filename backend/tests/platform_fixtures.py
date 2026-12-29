"""Opt-in, synthetic platform installations. Import fixtures in the tests that need them."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, contextmanager
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Event
import time

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import event

from platform_app import accounts, automatic_foods, conversion_generate, conversion_jobs, food_resolution, recognition, recognition_jobs
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.ingredient_models import Interpretation
from platform_app.main import create_app
from tests.fake_queue import FakeQueue

# These modules queue work at `time.time()`. The `clock` fixture gives them the clock of the test.
QUEUEING = (conversion_generate, conversion_jobs, food_resolution, recognition, recognition_jobs)

# The first use of a session on a new UTC day changes its row, so a test that compares the whole database
# before and after would fail at midnight. The day in which the tests started lasts an hour longer here.
STARTED = int(time.time())
_session_end = accounts._session_end
accounts._session_end = lambda now: _session_end(STARTED if 0 <= now - STARTED < 3600 else now)


class Platform:
    def __init__(self, path, app, stack):
        self.path = path
        self.app = app
        self._stack = stack

    def client(self):
        return self._stack.enter_context(TestClient(self.app))

    def register(self, name="alice"):
        client = self.client()
        response = client.post("/api/register", headers={"X-Registration-Code": "fixture-code"},
                               json={"username": name, "password": "password123"})
        assert response.status_code == 201, response.text
        client.headers["Authorization"] = "Bearer " + response.json()["token"]
        return client

    def login(self, name="alice"):
        client = self.client()
        response = client.post("/api/login", json={"username": name, "password": "password123"})
        assert response.status_code == 200, response.text
        client.headers["Authorization"] = "Bearer " + response.json()["token"]
        return client


@contextmanager
def installation(path, inference=None, clock=time.time, updates_folder=None):
    """Open a test file, including a populated restart. Close clients before the engine."""
    with ExitStack() as stack:
        app = create_app(path, "fixture-code", inference=inference, clock=clock, updates_folder=updates_folder)
        stack.callback(app.state.engine.dispose)
        yield Platform(path, app, stack)


@pytest.fixture
def platform(tmp_path):
    with temporary_platform(tmp_path) as instance:
        yield instance


@contextmanager
def temporary_platform(tmp_path):
    with TemporaryDirectory(dir=tmp_path) as directory:
        with installation(Path(directory) / "platform.sqlite") as instance:
            yield instance


def request_hash(action, fields, **target):
    """The stored hash of a request that sent only `fields`. Independent of the app's models and encoder."""
    request = [action, {"target": target, "fields": fields}]
    return hashlib.sha256(json.dumps(request, ensure_ascii=False, sort_keys=True,
                                     separators=(",", ":")).encode("utf-8")).hexdigest()


def whole(document):
    """The document with every field it leaves out set to empty, as a replacement needs."""
    return {"version": 1, "servings": None, "total_minutes": None, "convention": None,
            "ingredient_groups": [], "ingredients": [], "instruction_groups": [], "steps": [],
            "engineering": None, "outputs": [], "components": [], **document}


def recipe_of(reply):
    """A save's reply as opening the recipe shows it, without the count that belongs to that save."""
    return {name: value for name, value in reply.items() if name != "unmatched_food_count"}


@pytest.fixture
def unread_lines(monkeypatch):
    """Recipes keep their lines unread, as those from before B03A, so that a test can give the first reading."""
    monkeypatch.setattr(automatic_foods, "read_line", lambda text: Interpretation(unresolved=[text]))


def as_saved(read):
    """A recipe read without what the read works out, to compare with the reply of a save."""
    worked_out = {"scale", "step_details", "last_rating", "last_note", "tags"}
    assert worked_out <= read.keys()
    return {name: value for name, value in read.items() if name not in worked_out}


def recipe(client, operation="create", document=None):
    response = client.post("/api/recipes", json={
        "operation_id": operation, "document": document if document is not None else {"title": "Soup"}})
    assert response.status_code == 201, response.text
    return recipe_of(response.json())


def linked_recipes(client):
    child = recipe(client, "sauce", {"title": "Sauce", "outputs": [
        {"label": "Sauce", "yield": {"amount": "400", "unit": "g"}}]})
    output = child["document"]["outputs"][0]
    parent = recipe(client, "pasta", {"title": "Pasta", "components": [{
        "label": output["label"], "recipe_id": child["id"], "revision_id": child["revision_id"],
        "output_id": output["id"], "amount": "100", "unit": "g"}]})
    return child, parent


def food(client, name="Fixture flour", operation="food", **changes):
    response = client.post("/api/catalog/foods", json={"operation_id": operation, "name": name, "form": "", **changes})
    assert response.status_code == 201, response.text
    return response.json()


def measurement(client, food, operation="measure", **changes):
    response = client.post("/api/measurements/evidence", json={
        "operation_id": operation, "food": food["name"], "food_id": food["id"],
        "from_amount": {"value": "1", "unit": "cup"}, "to_amount": {"value": "120", "unit": "g"},
        "convention": "metric", "context": "level", "source": "kitchen scale",
        "certainty": "exact", "provenance": "measured", **changes})
    assert response.status_code == 200, response.text
    return response.json()


def stock(client, food_id="food:butter", amount="600", unit="g", operation="initial", **changes):
    response = client.post("/api/stock/change", json={
        "operation_id": operation, "food_id": food_id, "action": "recalibrate",
        "version": 0, "amount": amount, "unit": unit, "reason": "Physical kitchen record", **changes})
    assert response.status_code == 200, response.text
    return response.json()


def redirect(engine, household, source, target, version=1):
    """Make one food stand for another in a household and leave every row where it is. A real merge moves some."""
    with engine.begin() as db:
        db.exec_driver_sql("INSERT INTO food_redirects(household_id,source_id,target_id,version) VALUES (?,?,?,?)",
                           (household, source, target, version))


def unkeyed(body):
    """A write's body as its preview takes it, without the key."""
    return {name: value for name, value in body.items() if name != "operation_id"}


def purge_preview(client, url, headers=None):
    """What removing the recipe at `url` for good would touch, with the digest that confirms it."""
    current = client.get(url, headers=headers).json()
    response = client.post(url + "/purge/preview", headers=headers, json={"base_revision": current["revision_id"]})
    assert response.status_code == 200, response.text
    return response.json()


def discard_success(send):
    """Require a successful write, but give the caller no response to build its retry from."""
    with closing(send()) as response:
        response.raise_for_status()


def race_writes(engine, first, second):
    """Hold both connections just before SQLite serializes their first write transactions."""
    synchronized = Event()
    ready = Barrier(2, action=synchronized.set, timeout=10)

    def synchronize(connection, cursor, statement, parameters, context, executemany):
        if statement == "BEGIN IMMEDIATE" and not synchronized.is_set():
            ready.wait()

    event.listen(engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            left, right = pool.submit(first), pool.submit(second)
            results = left.result(), right.result()
            assert synchronized.is_set(), "Expected two concurrent write transactions"
            return results
    finally:
        event.remove(engine, "before_cursor_execute", synchronize)


@contextmanager
def fail_after_write(engine):
    """Fail a recipe save after its observation and saved reply have both been inserted."""
    with engine.begin() as db:
        db.exec_driver_sql("""CREATE TRIGGER fixture_failure AFTER INSERT ON operations
                             BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
    try:
        yield
    finally:
        with engine.begin() as db:
            db.exec_driver_sql("DROP TRIGGER fixture_failure")


def restore_backup(source, target):
    backup = create_platform_backup(source, source.parent / "backups")
    return backup["manifest"], stage_restore(backup["manifest_path"], target)


class Clock:
    def __init__(self):
        self.value = 1_000_000.0

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += seconds


@pytest.fixture
def queue():
    with closing(FakeQueue()) as fake:
        yield fake


class _TimeOf:
    """The `time` module with another clock."""

    def __init__(self, clock):
        self.time = clock

    def __getattr__(self, name):
        return getattr(time, name)


@pytest.fixture
def clock(monkeypatch):
    """The only clock of a worker test. Work that a route queues is due at once, however long the setup took."""
    clock = Clock()
    for module in QUEUEING:
        monkeypatch.setattr(module, "time", _TimeOf(clock))
    return clock


def meal(client, dishes, operation="meal", name="Steak dinner", multiplier="2"):
    """Save a meal. Each dish is (recipe, factor) or a full dish mapping."""
    body = [dish if isinstance(dish, dict) else dish_of(*dish) for dish in dishes]
    response = client.post("/api/meals", json={
        "operation_id": operation, "name": name, "multiplier": multiplier, "dishes": body})
    assert response.status_code == 201, response.text
    return response.json()


def dish_of(recipe, factor="1", **changes):
    return {"id": None, "recipe_id": recipe["id"], "revision_id": recipe["revision_id"], "included": True,
            "factor": factor, "selections": {}, "component_choices": [], **changes}


def previewed(client, dishes, multiplier="1", **changes):
    """The body that starts cooking this plan, with the digest of its preview. Every dish needs an ID."""
    body = {"multiplier": multiplier, "dishes": dishes, **changes}
    response = client.post("/api/meals/preview", json=body)
    assert response.status_code == 200, response.text
    assert response.json()["ready"], response.text
    return {**body, "preview_digest": response.json()["preview_digest"]}


def cook_session(client, dishes, operation="cook", **changes):
    """Start cooking a plan as it is now."""
    response = client.post("/api/cook-sessions", json={"operation_id": operation, **previewed(client, dishes, **changes)})
    assert response.status_code == 201, response.text
    return response.json()
