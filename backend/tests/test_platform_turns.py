"""Reads that judge recipes against stock take turns, and nothing else waits for them (U11A)."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock

import pytest
from fastapi.testclient import TestClient

from platform_app import recipe_list, recipe_summaries
from platform_app.database import read_transaction
from tests.test_platform_b07 import kitchen, noon, scope, step, timer
from tests.test_platform_e05a import rows
from tests.test_platform_e05b import either, picked
from tests.test_platform_h02 import until
from tests.test_platform_u11a import alice, body, ok, pasta, url

# More than the threads that all requests share, which are 40.
MANY = 45
LIST = "/api/recipe-summaries"


class Held:
    """The recipe list, which has the turn and waits for `go` before it reads anything."""

    def __init__(self, monkeypatch):
        self.began, self.go, self.lock = Event(), Event(), Lock()
        self.now = self.most = 0
        self.read = recipe_list.Library
        monkeypatch.setattr(recipe_list, "Library", self)

    def __call__(self, *args):
        with self.lock:
            self.now += 1
            self.most = max(self.most, self.now)
        self.began.set()
        try:
            assert self.go.wait(60)
            return self.read(*args)
        finally:
            with self.lock:
                self.now -= 1


@pytest.fixture
def server(kitchen, alice):
    """One event loop for all requests, as the real server has."""
    with TestClient(kitchen.app, headers=alice.headers, raise_server_exceptions=False) as client:
        yield client


@pytest.fixture
def pool():
    with ThreadPoolExecutor(MANY + 1) as threads:
        yield threads


def test_others_do_not_wait_for_a_pile_of_reads(kitchen, alice, server, pool, monkeypatch):
    made = pasta(alice, either("100"))
    sent = {"operation_id": "save", **body(ok(server.get(url(made))), picked(made, 0, 1))}
    held = Held(monkeypatch)
    try:
        reads = [pool.submit(server.get, LIST) for _ in range(MANY)]
        assert held.began.wait(30)
        # Each of these would hang until the pile is done, and `held` never lets go before.
        assert ok(server.get("/api/cook-sessions")) and ok(server.get("/api/shopping-list"))
        assert ok(server.get("/api/recipes"))
        started = ok(server.post("/api/cook-sessions", json={
            "operation_id": "cook", "recipe_id": made["id"], "scale": "1"}))
        ok(server.post(f"/api/cook-sessions/{started['id']}/timers", json={
            "operation_id": "timer", "version": started["version"],
            **timer(step(made, 0), scope(server, started["id"]))}))
        ok(server.post("/api/login", json={"username": "alice", "password": "password123"}))
        assert not any(read.done() for read in reads)
        # A plan is saved at once. Only its answer waits, because it says what the plan lacks.
        saving = pool.submit(server.put, url(made), json=sent)
        until(lambda: rows(kitchen, "SELECT * FROM cook_plans"))
        assert not saving.done()
    finally:
        held.go.set()
    assert all(ok(read.result(60)) for read in reads) and held.most == 1
    assert ok(saving.result(60))["summary"]["status"] == "missing"


@pytest.mark.parametrize("owner,name", [(recipe_list, "Library"), (recipe_summaries, "check")])
def test_a_read_that_fails_ends_its_turn(alice, server, monkeypatch, owner, name):
    """In its snapshot, or later while it works out a recipe."""
    pasta(alice, either("100"))
    real = getattr(owner, name)

    def broken(*_):
        raise RuntimeError("No list")

    monkeypatch.setattr(owner, name, broken)
    assert [server.get(LIST).status_code for _ in range(3)] == [500] * 3
    monkeypatch.setattr(owner, name, real)
    assert len(ok(server.get(LIST))["recipes"]) == 1


def ended(work):
    """What a generator returns."""
    while True:
        try:
            next(work)
        except StopIteration as done:
            return done.value


def test_a_read_within_a_read_does_not_wait_for_itself(kitchen, server, monkeypatch):
    real = recipe_list.Library

    def twice(connection, actor, kept):
        with read_transaction(kitchen.app.state.engine) as another:
            assert ended(real(another, actor, kept).judged()) == ended(real(connection, actor, kept).judged())
        return real(connection, actor, kept)

    monkeypatch.setattr(recipe_list, "Library", twice)
    assert server.get(LIST).status_code == 200
