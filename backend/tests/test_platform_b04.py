"""B04: a pasted link is read in the background, survives a restart and makes one import."""
from collections import Counter
from contextlib import closing
import json
import socket
from threading import Event, Lock

import pytest

from platform_app import public_url
from platform_app.imports import url_hash
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import Clock, installation
from tests.test_platform_b03b import CLEAR, card, count, observed

URL = "https://example.org/bread?for=me#top"
READ = "https://example.org/bread?for=me"  # What is asked for: no fragment.
DOUBTED = card(["2 cups flour", "1 lb beef"], ["Brown the beef."])
FIELDS = {"link_id", "stage", "started_at", "site", "title", "job_id", "state", "done", "cancelling", "problem", "reason",
          "fallback", "retries_left", "matches", "matches_truncated", "import_id", "recipe_id", "doubt_count", "review_reasons"}


class Pages:
    """The sites: a page, an error or a redirect target for each address, and what was asked."""

    def __init__(self):
        self.pages, self.asked, self.gate, self.inside, self.most = {}, [], None, 0, 0
        self.entered, self._lock = Event(), Lock()

    def fetch(self, url):
        with self._lock:
            self.asked.append(url)
            self.inside += 1
            self.most = max(self.most, self.inside)
            self.entered.set()
        try:
            if self.gate:
                assert self.gate.wait(20)
            page = self.pages.get(url, CLEAR)
            if isinstance(page, Exception):
                raise page
            body, final = page if isinstance(page, tuple) else (page, url)
            return body, "text/html", final
        finally:
            with self._lock:
                self.inside -= 1


@pytest.fixture
def pages(monkeypatch):
    pages = Pages()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", pages.fetch)
    return pages


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def kitchen(tmp_path, pages, clock):
    """An installation in which a link is read only when the test says so."""
    with installation(tmp_path / "platform.sqlite", clock=clock) as instance:
        by_hand(instance)
        yield instance


def by_hand(instance):
    instance.app.state.import_links.threads.size = 0
    return instance


def work(instance, times=20):
    """Read what is waiting, one page at a time, as a thread of the app would."""
    done = 0
    while done < times and instance.app.state.import_links.run_one():
        done += 1
    return done


def paste(client, url=URL, key="paste"):
    response = client.post("/api/imports/links", json={"operation_id": key, "url": url})
    assert response.status_code == 202, response.text
    return response.json()


def links(client):
    response = client.get("/api/imports/links")
    assert response.status_code == 200, response.text
    assert response.json().keys() == {"links"}
    return response.json()["links"]


def act(client, link, action, key=None, **fields):
    return client.post(f"/api/imports/links/{link['link_id']}/{action}", json={
        "operation_id": key or f"{action}-{link['job_id']}", "job_id": link["job_id"], **fields})


def jobs(instance, columns="*"):
    with instance.app.state.engine.connect() as db:
        return [dict(row) for row in db.exec_driver_sql(f"SELECT {columns} FROM owned_jobs ORDER BY rowid").mappings()]


# --- What a link says ---------------------------------------------------------

def test_what_a_link_says_at_each_stage(kitchen, pages, clock):
    alice = kitchen.register()
    first = paste(alice)
    assert first.keys() == FIELDS
    empty = {"title": None, "problem": None, "reason": None, "fallback": None, "matches": [], "matches_truncated": False,
             "import_id": None, "recipe_id": None, "doubt_count": None, "review_reasons": None, "cancelling": False}
    assert first == {**empty, "link_id": first["link_id"], "job_id": first["job_id"], "stage": "waiting", "state": "queued",
                     "done": False, "started_at": "1970-01-12T13:46:40+00:00", "site": "example.org", "retries_left": 3}
    assert links(alice) == [first] and pages.asked == []

    clock.advance(5)
    pages.pages[READ] = CLEAR, "https://www.example.org/bread/"
    assert work(kitchen) == 1
    [saved] = links(alice)
    imported = alice.get(f"/api/imports/{saved['import_id']}").json()
    assert imported["state"] == "approved" and saved["recipe_id"] == imported["recipe_id"]
    assert saved == {**first, "stage": "saved", "state": "complete", "done": True, "title": "Bread", "site": "www.example.org",
                     "import_id": imported["id"], "recipe_id": imported["recipe_id"], "doubt_count": 0, "review_reasons": []}

    pages.pages["https://example.org/stew"] = DOUBTED
    second = paste(alice, "https://example.org/stew", "second")
    work(kitchen)
    checked, before = links(alice)
    assert before == saved and checked["link_id"] == second["link_id"]
    assert (checked["stage"], checked["done"], checked["doubt_count"], checked["review_reasons"], checked["recipe_id"]) == (
        "ready_to_check", True, 1, [], None)
    assert checked["started_at"] == "1970-01-12T13:46:45+00:00"
