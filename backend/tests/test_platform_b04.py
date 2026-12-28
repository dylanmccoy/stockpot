"""B04: a pasted link is read in the background, survives a restart and makes one import."""
from collections import Counter
from contextlib import closing, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
from threading import Event, Lock, Thread
import time

from fastapi.testclient import TestClient
import pytest
from sqlalchemy.exc import IntegrityError, OperationalError

from platform_app import import_doubts, import_links, imports, owned_jobs, public_url
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.database import read_transaction, write_transaction
from platform_app.imports import url_hash
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import Clock, installation, queue
from tests.test_platform_b03b import CLEAR, card, count, half_an_emoji, observed, rice
from tests.test_platform_p04 import Response, transport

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


def test_the_reply_does_not_wait_for_the_page(tmp_path, pages):
    """With the app's own threads, and no model."""
    pages.gate = Event()
    with installation(tmp_path / "platform.sqlite") as instance:
        alice = instance.register()
        try:
            assert paste(alice)["stage"] == "waiting"
            assert pages.entered.wait(10)
            [link] = links(alice)
            assert (link["stage"], link["state"], link["done"]) == ("reading", "sending", False)
        finally:
            pages.gate.set()
        assert settled(alice)[0]["stage"] == "saved"
    assert pages.asked == [READ]


def settled(client, seconds=20):
    """The links once each is done, read by the app's own threads."""
    until = time.monotonic() + seconds
    while True:
        found = links(client)
        if all(link["done"] for link in found):
            return found
        assert time.monotonic() < until, found
        time.sleep(0.02)


def test_the_count_follows_the_import(kitchen, pages):
    alice = kitchen.register()
    pages.pages[READ] = card(["2 cups flour", "1 lb beef", "1 lb pork"], ["Heat the pan."])
    paste(alice)
    work(kitchen)
    [link] = links(alice)

    def agrees():
        draft = alice.get(f"/api/imports/{link['import_id']}").json()
        [now] = links(alice)
        assert (now["doubt_count"], now["review_reasons"]) == (len(draft["doubts"]), draft["review_reasons"])
        return now, draft
    now, draft = agrees()
    assert now["doubt_count"] == 3
    draft["document"]["ingredients"].pop()
    draft["document"]["title"] = "Meat"
    assert alice.put(f"/api/imports/{draft['id']}", json={
        "operation_id": "put", "draft_id": draft["draft_id"], "document": draft["document"]}).status_code == 200
    now, draft = agrees()
    assert (now["doubt_count"], now["title"]) == (2, "Meat")
    assert alice.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": "approve", "draft_id": draft["draft_id"]}).status_code == 200
    [now] = links(alice)
    assert (now["stage"], now["doubt_count"], now["review_reasons"]) == ("saved", 0, [])
    assert now["recipe_id"] == alice.get(f"/api/imports/{draft['id']}").json()["recipe_id"]


def test_a_finished_check_changes_the_count(tmp_path, pages, clock, queue):
    with installation(tmp_path / "platform.sqlite", inference=Provider(queue.url), clock=clock) as instance:
        alice = by_hand(instance).register()
        pages.pages[READ] = DOUBTED
        paste(alice)
        work(instance)
        [link] = links(alice)
        answer = {"recipes": [{"title": 0, "ingredients": [2], "steps": [5]}]}
        worker = Worker(instance.app.state.engine, Provider(queue.url), clock)
        assert worker.tick()
        spans = json.loads(queue.submissions[0]["payload"]["messages"][1]["content"])
        lines = {span["text"]: span["id"] for span in spans}
        answer = {"recipes": [{"title": lines["Bread"], "ingredients": [lines["2 cups flour"]], "steps": [lines["Brown the beef."]]}]}
        queue.complete(answer)
        clock.advance(60)
        assert worker.tick()
        draft = alice.get(f"/api/imports/{link['import_id']}").json()
        [now] = links(alice)
        assert now["doubt_count"] == len(draft["doubts"]) > link["doubt_count"]


def test_a_check_that_finishes_during_the_count(kitchen, pages, monkeypatch):
    alice = kitchen.register()
    pages.pages[READ] = DOUBTED
    paste(alice)
    work(kitchen)
    checks, whole = [None], imports.for_review
    monkeypatch.setattr(import_links, "finished", lambda *args: checks[-1])

    def meanwhile(engine, actor, view):
        found = whole(engine, actor, view)
        if len(checks) == 1:
            checks.append({"recipes": []})  # Too late for this count.
            return found
        return {**found, "doubts": found["doubts"] * 2}
    monkeypatch.setattr(import_links, "for_review", meanwhile)
    assert [links(alice)[0]["doubt_count"] for _ in range(3)] == [1, 2, 2]


def test_a_list_of_many_open_imports_stays_quick(kitchen, pages, monkeypatch):
    alice = kitchen.register()
    for n in range(4):
        pages.pages[f"https://example.org/{n}"] = card(["2 cups flour", f"{n + 1} lb beef"], ["Brown the beef."], title=f"Stew {n}")
        paste(alice, f"https://example.org/{n}", f"paste-{n}")
    work(kitchen)
    counted = [link["doubt_count"] for link in links(alice)]
    assert counted == [1, 1, 1, 1]

    # As after a restart: nothing is remembered, and each count takes most of what one list may spend.
    kitchen.app.state.import_links.counts = import_links.Counts(kitchen.app.state.engine)
    seconds, calls, whole = [0.0], [], imports.for_review
    monkeypatch.setattr(import_links.time, "monotonic", lambda: seconds[0])

    def slow(engine, actor, view):
        seconds[0] += 0.6
        calls.append(view["id"])
        return whole(engine, actor, view)
    monkeypatch.setattr(import_links, "for_review", slow)
    first = links(alice)
    assert [(link["stage"], link["doubt_count"], link["review_reasons"]) for link in first] == [
        ("ready_to_check", 1, []), ("ready_to_check", 1, []), ("ready_to_check", None, None), ("ready_to_check", None, None)]
    assert [link["doubt_count"] for link in links(alice)] == counted
    assert [link["doubt_count"] for link in links(alice)] == counted
    assert len(calls) == len(set(calls)) == 4


def test_a_save_commits_while_the_list_counts(kitchen, pages, monkeypatch):
    alice, other = kitchen.register(), kitchen.login()
    pages.pages[READ] = DOUBTED
    paste(alice)
    work(kitchen)
    kitchen.app.state.import_links.counts = import_links.Counts(kitchen.app.state.engine)
    started, committed, whole, replies = Event(), Event(), import_doubts.doubts, []

    def slowly(*args):
        started.set()
        assert committed.wait(20), "The other save waited for the list"
        return whole(*args)
    monkeypatch.setattr(import_doubts, "doubts", slowly)
    reading = Thread(target=lambda: replies.extend(links(alice)))
    reading.start()
    try:
        assert started.wait(20)
        fixtures.recipe(other)
    finally:
        committed.set()
        reading.join()
    assert replies[0]["doubt_count"] == 1


def test_reading_the_list_writes_nothing(kitchen, pages):
    alice = kitchen.register()
    pages.pages["https://example.org/stew"] = DOUBTED
    paste(alice)
    paste(alice, "https://example.org/stew", "stew")
    work(kitchen)
    paste(alice, key="again")
    paste(alice, "https://example.org/rice", "rice")
    before = dump(kitchen)
    assert {link["stage"] for link in links(alice)} == {"saved", "ready_to_check", "question", "waiting"}
    assert dump(kitchen) == before


def dump(instance):
    with instance.app.state.engine.connect() as db:
        names = db.exec_driver_sql("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").scalars().all()
        return {name: db.exec_driver_sql(f'SELECT * FROM "{name}"').all() for name in names}


ACTIONS = {"answer": {"decision": "copy"}, "retry": {}, "cancel": {}, "dismiss": {}}


def test_when_a_link_leaves_the_list(kitchen, pages, clock):
    alice = kitchen.register()
    pages.pages["https://example.org/gone"] = public_url.FetchError("The page is empty. Paste the recipe instead.")
    pages.pages["https://example.org/stew"] = DOUBTED
    saved = paste(alice)
    checked = paste(alice, "https://example.org/stew", "stew")
    failed = paste(alice, "https://example.org/gone", "gone")
    clock.advance(1000)
    work(kitchen)
    question = paste(alice, key="question")
    clock.advance(24 * 3600 - 1)
    assert [link["link_id"] for link in links(alice)] == [each["link_id"] for each in (question, failed, checked, saved)]
    clock.advance(1)
    assert [link["link_id"] for link in links(alice)] == [question["link_id"], failed["link_id"]]
    for link in (saved, checked):
        assert act(alice, link, "dismiss").status_code == 404
    assert len(alice.get("/api/imports").json()["imports"]) == 2
    waiting = paste(alice, "https://example.org/rice", "rice")  # Also clears away what is no longer listed.
    assert {job["owner_id"] for job in jobs(kitchen)} == {each["link_id"] for each in (question, failed, waiting)}


def test_a_link_whose_import_is_gone(kitchen, pages):
    alice = kitchen.register()
    names = ("undone", "deleted", "rejected", "purged", "archived")
    for name in names:
        pages.pages[f"https://example.org/{name}"] = (
            DOUBTED.replace(b"Bread", name.encode()) if name in ("deleted", "rejected") else CLEAR.replace(b"Bread", name.encode()))
        paste(alice, f"https://example.org/{name}", name)
    work(kitchen)
    found = {link["title"]: link for link in links(alice)}
    assert found.keys() == set(names)
    url = f"/api/imports/{found['undone']['import_id']}"
    assert alice.post(url + "/undo", json={"operation_id": "undo"}).status_code == 200
    assert alice.request("DELETE", f"/api/imports/{found['deleted']['import_id']}", json={"operation_id": "delete"}).status_code == 200
    draft = alice.get(f"/api/imports/{found['rejected']['import_id']}").json()
    assert alice.post(f"/api/imports/{draft['id']}/reject", json={
        "operation_id": "reject", "draft_id": draft["draft_id"]}).status_code == 200
    archive(alice, found["archived"]["recipe_id"])
    purge(alice, found["purged"]["recipe_id"])
    [left] = links(alice)
    assert (left["title"], left["stage"], left["recipe_id"]) == ("archived", "saved", found["archived"]["recipe_id"])
    before = dump(kitchen)
    for name in names[:-1]:
        for action, fields in ACTIONS.items():
            assert act(alice, found[name], action, f"{name}-{action}", **fields).status_code == 404
        # The lost reply of the paste is asked for again. It makes no second import.
        assert repaste(alice, name).status_code == 404
    assert dump(kitchen) == before and work(kitchen) == 0


def repaste(client, name):
    return client.post("/api/imports/links", json={"operation_id": name, "url": f"https://example.org/{name}"})


def archive(client, recipe_id):
    revision = client.get(f"/api/recipes/{recipe_id}").json()["revision_id"]
    assert client.post(f"/api/recipes/{recipe_id}/archive", json={
        "operation_id": "archive-" + recipe_id, "base_revision": revision}).status_code == 200
    return revision


def purge(client, recipe_id):
    revision, url = archive(client, recipe_id), f"/api/recipes/{recipe_id}"
    response = client.post(url + "/purge", json={
        "operation_id": "purge-" + recipe_id, "base_revision": revision,
        "preview_digest": fixtures.purge_preview(client, url)["preview_digest"]})
    assert response.status_code == 200, response.text


def test_permanent_removal_of_the_recipe_of_a_link(kitchen):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    [link] = links(alice)
    assert link["recipe_id"] and "Bread" not in repr(jobs(kitchen)) and link["recipe_id"] not in repr(jobs(kitchen))
    purge(alice, link["recipe_id"])
    assert links(alice) == [] and count(kitchen, "recipes") == 0
    assert "Bread" not in repr([job["result"] for job in jobs(kitchen)])


# --- Questions and actions ----------------------------------------------------

def test_a_known_address_asks_before_the_fetch(kitchen, pages):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    [saved] = links(alice)
    asked = paste(alice, key="again")
    assert (asked["stage"], asked["state"], asked["done"], asked["problem"], asked["matches_truncated"]) == (
        "question", "needs_attention", True, "imported_before", False)
    assert asked["matches"] == [{"id": saved["import_id"], "state": "approved", "recipe_id": saved["recipe_id"], "title": "Bread"}]
    assert (asked["title"], asked["fallback"], asked["import_id"], asked["doubt_count"]) == (None, None, None, None)
    assert work(kitchen) == 0 and pages.asked == [READ] and links(alice)[0] == asked

    answer = act(alice, asked, "answer", decision="copy")
    assert answer.status_code == 202, answer.text
    waiting = answer.json()
    assert (waiting["link_id"], waiting["stage"], waiting["started_at"]) == (asked["link_id"], "waiting", asked["started_at"])
    assert waiting["job_id"] != asked["job_id"] and waiting["matches"] == []
    work(kitchen)
    assert links(alice)[0]["stage"] == "saved" and count(kitchen, "recipes") == 2 and pages.asked == [READ] * 2


@pytest.mark.parametrize("same", ["content", "address"])
def test_a_known_page_asks_after_the_fetch(kitchen, pages, same):
    alice = kitchen.register()
    paste(alice)
    pages.pages["https://short.example/1"] = (CLEAR, "https://other.example/") if same == "content" else (rice(1), READ)
    second = paste(alice, "https://short.example/1", "short")
    assert second["stage"] == "waiting"
    work(kitchen)
    link, first = links(alice)
    assert (link["stage"], link["site"], [match["id"] for match in link["matches"]]) == (
        "question", "short.example", [first["import_id"]])
    assert count(kitchen, "imports") == 1 and work(kitchen) == 0


def test_a_match_that_is_gone_is_left_out(kitchen, pages, monkeypatch):
    monkeypatch.setattr(import_links, "MATCH_LIMIT", 2)
    monkeypatch.setattr(imports, "MATCH_LIMIT", 2)
    alice = kitchen.register()
    for n in range(3):
        link = paste(alice, key=f"paste-{n}")
        if n:
            assert act(alice, link, "answer", decision="copy").status_code == 202
        work(kitchen)
    asked = paste(alice, key="again")
    assert (len(asked["matches"]), asked["matches_truncated"]) == (2, True)
    for match in asked["matches"]:
        assert alice.post(f"/api/imports/{match['id']}/undo", json={"operation_id": "undo-" + match["id"]}).status_code == 200
    now = links(alice)[0]
    assert (now["stage"], now["matches"]) == ("question", [])
    assert act(alice, now, "answer", decision="copy").status_code == 202
    work(kitchen)
    assert links(alice)[0]["stage"] == "saved"


def test_a_copy_may_save_itself_and_a_recheck_never(kitchen, pages):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    [first] = links(alice)
    for decision, stage in (("recheck", "ready_to_check"), ("copy", "saved")):
        asked = paste(alice, key=decision)
        assert act(alice, asked, "answer", decision=decision).status_code == 202
        work(kitchen)
        assert links(alice)[0]["stage"] == stage, decision
    # The earlier imports are gone by the time of the answer, so nothing on the page says that it is a second look.
    asked = paste(alice, key="alone")
    for match in asked["matches"]:
        assert alice.request("DELETE", f"/api/imports/{match['id']}", json={"operation_id": "delete-" + match["id"]}).status_code == 200
    assert act(alice, asked, "answer", decision="recheck").status_code == 202
    work(kitchen)
    now = links(alice)[0]
    assert (now["link_id"], now["stage"], now["doubt_count"]) == (asked["link_id"], "ready_to_check", 0)
    assert first["import_id"] != now["import_id"]


TAKES = {"waiting": {"cancel"}, "reading": {"cancel"}, "question": {"answer", "cancel", "dismiss"},
         "failed": {"retry", "cancel", "dismiss"}, "ready_to_check": {"dismiss"}, "saved": {"dismiss"}}


@pytest.mark.parametrize("action", ["answer", "retry", "cancel", "dismiss"])
@pytest.mark.parametrize("stage", TAKES)
def test_each_action_at_each_stage(kitchen, pages, clock, stage, action):
    alice = kitchen.register()
    if stage == "question":
        paste(alice, key="known")
        work(kitchen)
    pages.pages[READ] = {"failed": public_url.FetchError("The page is empty."), "ready_to_check": DOUBTED}.get(stage, CLEAR)
    paste(alice)
    if stage == "reading":
        with write_transaction(kitchen.app.state.engine) as db:
            owned_jobs.claim_local(db, owner_kind="import_link", now=clock())
    elif stage != "waiting":
        work(kitchen)
    link = links(alice)[0]
    assert link["stage"] == stage
    before = dump(kitchen)
    response = act(alice, link, action, **ACTIONS[action])
    if action not in TAKES[stage]:
        detail = response.json()["detail"]
        assert (response.status_code, detail["code"], detail["stage"]) == (409, "wrong_state", stage)
        assert dump(kitchen) == before
    elif action in ("cancel", "dismiss"):
        assert (response.status_code, response.json()) == (200, {"removed_link_id": link["link_id"]})
        assert link["link_id"] not in {job["owner_id"] for job in jobs(kitchen)}
    else:
        assert (response.status_code, response.json()["stage"]) == (202, "waiting")
        assert response.json()["job_id"] != link["job_id"]


def test_dismiss_keeps_the_import(kitchen):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    [link] = links(alice)
    assert act(alice, link, "dismiss").json() == {"removed_link_id": link["link_id"]}
    assert links(alice) == [] and jobs(kitchen) == []
    assert alice.get(f"/api/imports/{link['import_id']}").json()["recipe_id"] == link["recipe_id"]


def test_cancel_leaves_nothing(kitchen, pages):
    alice = kitchen.register()
    link = paste(alice)
    cancelled = act(alice, link, "cancel")
    assert (cancelled.status_code, cancelled.json()) == (200, {"removed_link_id": link["link_id"]})
    assert act(alice, link, "cancel").json() == cancelled.json()
    assert (links(alice), jobs(kitchen), work(kitchen), pages.asked) == ([], [], 0, [])
    assert count(kitchen, "imports") == 0 and observed(kitchen) == []


@pytest.mark.parametrize("page", [CLEAR, public_url.FetchError("The page is empty. Paste the recipe instead."), "known"])
def test_a_page_after_the_cancel_makes_nothing(kitchen, pages, page):
    alice = kitchen.register()
    if page == "known":
        paste(alice, key="first")
        page = (CLEAR, READ)
        work(kitchen)
    before = (count(kitchen, "imports"), count(kitchen, "import_sources"), observed(kitchen), len(jobs(kitchen)))
    url = "https://example.org/other"
    pages.pages[url], pages.gate = page, Event()
    pages.entered.clear()
    link = paste(alice, url, "other")
    reading = Thread(target=lambda: work(kitchen))
    reading.start()
    try:
        assert pages.entered.wait(20)
        [now] = [each for each in links(alice) if each["link_id"] == link["link_id"]]
        assert now["stage"] == "reading" and act(alice, now, "cancel").status_code == 200
    finally:
        pages.gate.set()
        reading.join()
    assert (count(kitchen, "imports"), count(kitchen, "import_sources"), observed(kitchen), len(jobs(kitchen))) == before


def test_a_cancel_after_the_import_was_made(kitchen):
    alice = kitchen.register()
    seen = paste(alice)
    work(kitchen)
    before = dump(kitchen)
    refused = act(alice, seen, "cancel")
    assert (refused.status_code, refused.json()["detail"]["code"], refused.json()["detail"]["stage"]) == (409, "wrong_state", "saved")
    assert dump(kitchen) == before


# --- Failures -----------------------------------------------------------------

def test_a_failure_keeps_its_message_and_offers_paste(kitchen, pages, monkeypatch):
    """The first address fails in the real reader."""
    alice = kitchen.register()
    fetch = public_url.fetch_public
    transport(monkeypatch, [Response(403)])
    monkeypatch.setattr("platform_app.import_routes.fetch_public",
                        lambda url: fetch(url) if url.endswith("blocked") else (b"<h1>News</h1><p>Nothing to cook.</p>", "text/html", url))
    paste(alice, "https://example.org/blocked", "blocked")
    paste(alice, "https://example.org/news", "news")
    work(kitchen)
    news, blocked = links(alice)
    assert {name: blocked[name] for name in ("stage", "state", "done", "problem", "reason", "fallback", "site", "title")} == {
        "stage": "failed", "state": "failed", "done": True, "problem": "fetch_failed", "fallback": "paste", "site": "example.org",
        "reason": "The page is blocked or unavailable. Paste it instead.", "title": None}
    assert (news["stage"], news["problem"], news["reason"], news["fallback"]) == (
        "failed", "page_unreadable", "No recipe content was found. Paste the recipe instead.", "paste")
    monkeypatch.setattr("platform_app.import_routes.fetch_public", pages.fetch)
    again = act(alice, blocked, "retry").json()
    assert (again["stage"], again["problem"], again["reason"], again["fallback"], again["retries_left"]) == ("waiting", None, None, None, 2)
    work(kitchen)
    assert links(alice)[1]["stage"] == "saved"


@pytest.mark.parametrize("body", [b"Only words", b"\xff\xfe<p>", b"<p>\x00</p>", b"<p>Api key: sk-1234567890abcdef1234567890</p>",
                                  b"<ul>" + b"<li>1 egg</li>" * 20001])
def test_every_message_of_today_is_kept(kitchen, pages, body):
    alice = kitchen.register()
    pages.pages[READ] = body
    old = alice.post("/api/imports/url", json={"operation_id": "old", "url": URL})
    assert old.status_code == 422
    paste(alice)
    work(kitchen)
    [link] = links(alice)
    assert (link["problem"], link["reason"]) == ("page_unreadable", old.json()["detail"]["message"])


def test_a_clock_that_is_set_back_holds_no_link(kitchen, clock):
    alice = kitchen.register()
    paste(alice)
    clock.advance(-3600)
    assert work(kitchen) == 1 and links(alice)[0]["stage"] == "saved"


def test_three_retries_keep_the_answer(kitchen, pages):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    asked = paste(alice, key="again")
    pages.pages[READ] = public_url.FetchError("The page timed out. Paste it instead.")
    act(alice, asked, "answer", decision="recheck")
    for left in (3, 2, 1, 0):
        work(kitchen)
        link = links(alice)[0]
        assert (link["stage"], link["retries_left"]) == ("failed", left)
        response = act(alice, link, "retry")
        assert response.status_code == (202 if left else 409), response.text
    assert (response.json()["detail"]["code"], response.json()["detail"]["stage"]) == ("wrong_state", "failed")
    assert {json.loads(job["frozen_input"])["decision"] for job in jobs(kitchen) if job["attempt"] > 1} == {"recheck"}
    assert len(pages.asked) == 5


def test_a_lost_claim_is_tried_three_times(kitchen, pages, clock, monkeypatch):
    alice = kitchen.register()
    paste(alice)

    def die(job):
        """A killed process asked for the page and says nothing more."""
        pages.asked.append(READ)
        raise owned_jobs.StaleClaim()
    monkeypatch.setattr(kitchen.app.state.import_links, "_import", die)
    for n in range(1, 4):
        assert work(kitchen) == 1 and len(pages.asked) == n
        clock.advance(119)
        assert work(kitchen) == 0 and links(alice)[0]["stage"] == "reading"
        clock.advance(1)
    assert work(kitchen) == 1 and len(pages.asked) == 3
    [link] = links(alice)
    assert (link["stage"], link["problem"], link["fallback"], link["retries_left"]) == ("failed", "interrupted", "paste", 3)
    assert link["reason"] == "Reading this page was interrupted three times. Try again or paste the recipe."
    assert observed(kitchen) == [("import.url_failed", "automatic")]
    monkeypatch.undo()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", pages.fetch)
    act(alice, link, "retry")
    work(kitchen)
    assert links(alice)[0]["stage"] == "saved"


def test_a_locked_database_makes_the_import_later(kitchen, pages, clock, monkeypatch):
    alice = kitchen.register()
    paste(alice)
    whole = imports.keep_bytes

    def locked(*args):
        error = sqlite3.OperationalError("database is locked")
        error.sqlite_errorcode = sqlite3.SQLITE_BUSY
        raise OperationalError("BEGIN IMMEDIATE", None, error)
    monkeypatch.setattr(imports, "keep_bytes", locked)
    assert work(kitchen) == 1
    assert links(alice)[0]["stage"] == "reading" and count(kitchen, "imports") == 0
    monkeypatch.setattr(imports, "keep_bytes", whole)
    assert work(kitchen) == 0
    clock.advance(120)
    assert work(kitchen) == 1 and len(pages.asked) == 2
    assert links(alice)[0]["stage"] == "saved" and count(kitchen, "imports") == 1


def test_an_unexpected_error_or_state_can_be_tried_again(kitchen, pages):
    alice = kitchen.register()
    pages.pages[READ] = RuntimeError("a bug")
    paste(alice)
    paste(alice, "https://example.org/next", "next")
    work(kitchen)
    after, broken = links(alice)
    assert after["stage"] == "saved"
    fixed = "Something went wrong while this page was read. Try again or paste the recipe."
    assert (broken["stage"], broken["problem"], broken["reason"], broken["fallback"]) == ("failed", "internal_error", fixed, "paste")

    waiting = paste(alice, "https://example.org/rice", "rice")
    pages.pages["https://example.org/rice"] = rice(3)
    for state, problem in (("uncertain", "lost_acknowledgement"), ("needs_attention", "unknown_task")):
        with write_transaction(kitchen.app.state.engine) as db:
            db.exec_driver_sql("UPDATE owned_jobs SET state = ?, problem = ? WHERE id = ?", (state, problem, waiting["job_id"]))
        odd = links(alice)[0]
        assert (odd["stage"], odd["problem"], odd["reason"], odd["done"]) == ("failed", "internal_error", fixed, True)
        waiting = act(alice, odd, "retry").json()
        assert waiting["stage"] == "waiting"
    work(kitchen)
    assert links(alice)[0]["stage"] == "saved"


@pytest.mark.parametrize("table", ["recipes", "observations", "operations"])
def test_a_failure_leaves_nothing_half_done(kitchen, clock, table):
    """`operations` holds the saved reply, which is written last."""
    alice = kitchen.register()
    paste(alice)
    before = dump(kitchen)
    with write_transaction(kitchen.app.state.engine) as db:
        db.exec_driver_sql(f"CREATE TRIGGER fixture_failure AFTER INSERT ON {table} BEGIN SELECT RAISE(ABORT, 'fixture failure'); END")
    if table == "observations":
        with pytest.raises(IntegrityError):  # The failure cannot be recorded either, so the claim runs out.
            work(kitchen)
    else:
        work(kitchen)
    after = dump(kitchen)
    assert {name for name in after if after[name] != before[name]} <= {"owned_jobs", "observations", "learning_observation_order"}
    assert not {name for name, _ in observed(kitchen)} - {"import.url_failed"}
    assert json.loads(jobs(kitchen)[-1]["frozen_input"])["url"] == READ
    with write_transaction(kitchen.app.state.engine) as db:
        db.exec_driver_sql("DROP TRIGGER fixture_failure")
    clock.advance(120)
    if table == "observations":
        assert work(kitchen) == 1
    else:
        assert act(alice, links(alice)[0], "retry").status_code == 202 and work(kitchen) == 1
    assert links(alice)[0]["stage"] == "saved" and count(kitchen, "imports") == 1


def test_three_links_at_once_and_a_fourth_waits(tmp_path, pages):
    pages.gate = Event()
    with installation(tmp_path / "platform.sqlite") as instance:
        alice = instance.register()
        try:
            for n in range(4):
                pages.pages[f"https://example.org/{n}"] = rice(n + 1)
                paste(alice, f"https://example.org/{n}", f"paste-{n}")
            until = time.monotonic() + 20
            while len(pages.asked) < 3:
                assert time.monotonic() < until
                time.sleep(0.01)
            assert [link["stage"] for link in links(alice)] == ["waiting", "reading", "reading", "reading"]
            assert sorted(pages.asked) == [f"https://example.org/{n}" for n in range(3)]
        finally:
            pages.gate.set()
        assert {link["stage"] for link in settled(alice)} == {"saved"}
    assert pages.most == 3 and len(pages.asked) == 4 and pages.asked[3] == "https://example.org/3"


def test_a_failed_link_stops_no_other(tmp_path, pages):
    pages.pages["https://example.org/1"] = RuntimeError("a bug")
    with installation(tmp_path / "platform.sqlite") as instance:
        alice = instance.register()
        for n in range(3):
            if n != 1:
                pages.pages[f"https://example.org/{n}"] = rice(n + 1)
            paste(alice, f"https://example.org/{n}", f"paste-{n}")
        assert [link["stage"] for link in settled(alice)] == ["saved", "failed", "saved"]


# --- The address --------------------------------------------------------------

SECRETS = ("privatepath", "privatequery", "privatefragment")
PRIVATE = "https://example.org/privatepath?for=privatequery#privatefragment"


def holding(path, words):
    """The columns with one of these words."""
    with closing(sqlite3.connect(path)) as db:
        names = [name for name, in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")]
        return {f"{name}.{column[1]}" for name in names for column in db.execute(f'PRAGMA table_info("{name}")').fetchall()
                if any(word in str(value) for value, in db.execute(f'SELECT "{column[1]}" FROM "{name}"') for word in words)}


def test_the_address_is_blank_on_every_row_and_in_a_backup(kitchen, pages, tmp_path):
    alice = kitchen.register()
    paste(alice, PRIVATE, "first")
    work(kitchen)
    asked = paste(alice, PRIVATE, "second")
    read = PRIVATE.partition("#")[0]
    pages.pages[read] = public_url.FetchError("The page timed out. Paste it instead.")
    act(alice, asked, "answer", decision="copy")
    work(kitchen)
    assert act(alice, links(alice)[0], "retry").status_code == 202
    pages.pages[read] = CLEAR
    assert holding(kitchen.path, SECRETS[1:]) == {"owned_jobs.frozen_input"}
    work(kitchen)
    assert links(alice)[0]["stage"] == "saved"
    assert [job["frozen_input"] for job in jobs(kitchen)] == ["", "", "", ""]
    assert holding(kitchen.path, SECRETS[1:]) == set()
    fixtures.restore_backup(kitchen.path, tmp_path / "restored.sqlite")
    assert holding(tmp_path / "restored.sqlite", SECRETS[1:]) == set()
    assert holding(tmp_path / "restored.sqlite", SECRETS[:1]) == {"import_sources.origin"}


def test_no_reply_record_or_log_has_the_address(tmp_path, pages, clock, caplog):
    caplog.set_level(logging.WARNING, logger="httpx")
    caplog.set_level(logging.DEBUG)  # Last, because each call also sets what is caught of every logger.
    said = []
    with installation(tmp_path / "platform.sqlite", clock=clock) as instance:
        alice = by_hand(instance).register()
        read = PRIVATE.partition("#")[0]
        for page in (public_url.FetchError("The page timed out. Paste it instead."), RuntimeError(PRIVATE), b"<p>" + PRIVATE.encode()):
            pages.pages[read] = page
            link = paste(alice, PRIVATE, f"paste-{len(said)}")
            work(instance)
            [now] = [each for each in links(alice) if each["link_id"] == link["link_id"]]
            assert now["stage"] == "failed"
            said += [link, now, act(alice, now, "retry").json(), links(alice)]
        with TestClient(instance.app, raise_server_exceptions=False) as broken, write_transaction(instance.app.state.engine) as db:
            broken.headers.update(alice.headers)
            db.exec_driver_sql("CREATE TRIGGER fixture_failure AFTER INSERT ON owned_jobs BEGIN SELECT RAISE(ABORT, 'fixture failure'); END")
            db.commit()
            try:
                refused = broken.post("/api/imports/links", json={"operation_id": "broken", "url": PRIVATE})
                assert (refused.status_code, refused.json()["detail"]["code"]) == (500, "server_error")
                said.append(refused.text)
                with pytest.raises(Exception) as raised:
                    paste(alice, PRIVATE, "broken")
                said.append(str(raised.value))
            finally:
                db.exec_driver_sql("DROP TRIGGER fixture_failure")
        assert holding(instance.path, SECRETS) == {"owned_jobs.frozen_input"}
    told = json.dumps(said) + "".join(logging.Formatter().format(record) for record in caplog.records)
    assert "fixture failure" in told and "RuntimeError" in told
    assert not [word for word in SECRETS if word in told]


def test_a_reason_never_quotes_the_page(kitchen, pages, monkeypatch):
    """The reader cuts what is too long, so the error of a line that is not is provoked here."""
    alice = kitchen.register()
    whole = imports.extract_cards

    def too_long(*args, **options):
        document, evidence = whole(*args, **options)
        return {**document, "title": "Secret loaf " * 26}, evidence
    monkeypatch.setattr(imports, "extract_cards", too_long)
    old = alice.post("/api/imports/url", json={"operation_id": "old", "url": URL})
    assert old.status_code == 422 and "Secret loaf" in old.text
    paste(alice)
    work(kitchen)
    [link] = links(alice)
    assert (link["stage"], link["problem"], link["reason"]) == (
        "failed", "page_unreadable", "This page could not be read as a recipe. Paste the recipe instead.")
    assert "Secret loaf" not in repr(jobs(kitchen))


@pytest.mark.parametrize("replies, dns, reason", [
    ([Response(302, Location="http://127.0.0.1/private")], None, "Only public internet addresses can be imported."),
    ([Response(302, Location="http://user:pass@example.org/")], None,
     "Use a public HTTP(S) URL without credentials or private tokens."),
    ([Response(302, Location="/again")] * 5, None, "The page redirected too many times. Paste it instead."),
    ([], "10.0.0.1", "Only public internet addresses can be imported."),
    ([Response(200, b"x" * (public_url.MAX_BYTES + 1))], None,
     "The page exceeds the import size limit."),
])
def test_addresses_redirects_and_sizes_are_refused_as_today(tmp_path, clock, monkeypatch, replies, dns, reason):
    calls = transport(monkeypatch, replies, lambda host: dns or (host if host[0].isdigit() else "93.184.216.34"))
    with installation(tmp_path / "platform.sqlite", clock=clock) as instance:
        alice = by_hand(instance).register()
        paste(alice)
        work(instance)
        [link] = links(alice)
        assert (link["problem"], link["reason"]) == ("fetch_failed", reason)
        assert len(calls) == len(replies) and all(address == "93.184.216.34" for _, address, _ in calls)
        old = alice.post("/api/imports/url", json={"operation_id": "old", "url": "http://127.0.0.1/"})
        assert old.status_code == 422


# --- What stays ---------------------------------------------------------------

def test_the_worker_leaves_links_alone(tmp_path, pages, clock, queue):
    provider = Provider(queue.url, verification="disabled")
    with installation(tmp_path / "platform.sqlite", inference=provider, clock=clock) as instance:
        alice, engine = by_hand(instance).register(), instance.app.state.engine
        paste(alice)
        worker = Worker(engine, provider, clock)

        def left_alone():
            before = jobs(instance)
            with read_transaction(engine) as db:
                assert not owned_jobs.due(db, now=clock()) and not owned_jobs.due(db, now=clock(), registered=set())
            with write_transaction(engine) as db:
                assert owned_jobs.claim(db, now=clock()) is None and owned_jobs.claim(db, now=clock(), registered=set()) is None
            assert not worker.tick() and jobs(instance) == before
        left_alone()  # queued
        with write_transaction(engine) as db:
            assert owned_jobs.claim_local(db, owner_kind="import_link", now=clock())
        left_alone()  # reading
        clock.advance(500)
        left_alone()  # lost
        work(instance)
        left_alone()
        assert links(alice)[0]["stage"] == "saved" and queue.submissions == []


def test_links_work_without_a_model(kitchen, pages):
    """Every other test of this file has no model either. Here a page asks, is answered and is read again."""
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    act(alice, paste(alice, key="again"), "answer", decision="recheck")
    work(kitchen)
    assert [link["stage"] for link in links(alice)] == ["ready_to_check", "saved"] and count(kitchen, "import_stages") == 0


def test_the_old_route_makes_no_link(kitchen, pages):
    alice = kitchen.register()
    body = {"operation_id": "url", "url": URL}
    assert alice.post("/api/imports/url", json=body).status_code == 201
    assert alice.post("/api/imports/url", json={**body, "operation_id": "again"}).status_code == 409
    assert alice.post("/api/imports/url", json={"operation_id": "bad", "url": "file:///x"}).status_code == 422
    assert links(alice) == [] and jobs(kitchen) == []


def test_a_clean_page_saves_itself_once(kitchen, pages):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    assert (count(kitchen, "imports"), count(kitchen, "recipes")) == (1, 1) and work(kitchen) == 0
    [link] = links(alice)
    recipe = alice.get(f"/api/recipes/{link['recipe_id']}").json()
    assert (recipe["number"], recipe["source_import_id"]) == (1, link["import_id"])


# --- Shared -------------------------------------------------------------------

def test_links_are_for_the_household(kitchen, pages):
    alice, bob, guest = kitchen.register(), kitchen.register("bob"), kitchen.client()
    link = paste(alice)
    before = dump(kitchen)
    assert guest.get("/api/imports/links").status_code == 401
    assert guest.post("/api/imports/links", json={"operation_id": "x", "url": URL}).status_code == 401
    for action, fields in ACTIONS.items():
        assert act(guest, link, action, **fields).status_code == 401
        assert act(bob, link, action, **fields).status_code == 404
    assert links(bob) == [] and dump(kitchen) == before
    work(kitchen)
    assert paste(bob)["stage"] == "waiting"
    code = "23456789ABCDEFGH"
    made = alice.post("/api/join-codes", json={"operation_id": "join", "code": code})
    assert made.status_code == 201, made.text
    joined = guest.post("/api/register", json={"username": "carol", "password": "password123", "join_code": code})
    assert joined.status_code == 201, joined.text
    guest.headers["Authorization"] = "Bearer " + joined.json()["token"]
    assert links(guest) == links(alice) and len(links(guest)) == 1
    assert act(guest, links(guest)[0], "dismiss").status_code == 200 and links(alice) == []


def test_an_unusable_request_saves_nothing(kitchen):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    asked = paste(alice, key="asked")
    before = dump(kitchen)
    refused = alice.post("/api/imports/links", json={"operation_id": "bad", "url": "http://user:pass@example.org"})
    assert (refused.status_code, refused.json()["detail"]) == (422, {
        "code": "invalid_request", "fallback": "paste", "message": "Use a public HTTP(S) URL without credentials or private tokens."})
    for body in ({"operation_id": "internal:x", "url": URL}, {"operation_id": "x"}, {"operation_id": "x", "url": URL, "decision": "copy"},
                 {"operation_id": "x", "url": "https://example.org/" + "x" * 2048}):
        assert alice.post("/api/imports/links", json=body).status_code == 422
    assert act(alice, asked, "answer", decision="existing").status_code == 422
    assert act(alice, asked, "answer").status_code == 422
    assert act(alice, asked, "cancel", key="internal:x").status_code == 422
    assert dump(kitchen) == before


def test_an_old_job_is_refused(kitchen):
    alice = kitchen.register()
    paste(alice)
    work(kitchen)
    asked = paste(alice, key="asked")
    now = act(alice, asked, "answer", decision="copy").json()
    before = dump(kitchen)
    for action, fields in ACTIONS.items():
        detail = act(alice, asked, action, f"old-{action}", **fields)
        assert detail.status_code == 409
        assert (detail.json()["detail"]["code"], detail.json()["detail"]["current_job_id"]) == ("import_link_changed", now["job_id"])
    assert dump(kitchen) == before


def test_a_repeated_request_makes_one_import(kitchen, pages):
    alice = kitchen.register()
    first = paste(alice)
    assert paste(alice) == first and len(jobs(kitchen)) == 1
    work(kitchen)
    [saved] = links(alice)
    assert paste(alice) == saved and work(kitchen) == 0
    other = alice.post("/api/imports/links", json={"operation_id": "paste", "url": URL + "x"})
    assert (other.status_code, other.json()["detail"]["code"]) == (409, "key_reused")

    asked = paste(alice, key="asked")
    waiting = act(alice, asked, "answer", "answer", decision="copy").json()
    assert act(alice, asked, "answer", "answer", decision="copy").json() == waiting
    assert act(alice, asked, "answer", "answer", decision="recheck").json()["detail"]["code"] == "key_reused"
    assert act(alice, waiting, "answer", "answer", decision="copy").json()["detail"]["code"] == "key_reused"
    work(kitchen)
    assert act(alice, asked, "answer", "answer", decision="copy").json() == links(alice)[0]
    assert work(kitchen) == 0 and count(kitchen, "imports") == 2


def test_old_keys_of_a_link_that_is_gone_make_nothing(kitchen, pages):
    alice = kitchen.register()
    pages.pages[READ] = public_url.FetchError("The page timed out. Paste it instead.")
    paste(alice)
    work(kitchen)
    [failed] = links(alice)
    again = act(alice, failed, "retry", "retry").json()
    cancelled = act(alice, again, "cancel", "cancel").json()
    before = dump(kitchen)
    assert alice.post("/api/imports/links", json={"operation_id": "paste", "url": URL}).status_code == 404
    assert act(alice, failed, "retry", "retry").status_code == 404
    assert act(alice, again, "cancel", "cancel").json() == cancelled == {"removed_link_id": again["link_id"]}
    assert dump(kitchen) == before and work(kitchen) == 0


def test_two_devices_at_once(kitchen, pages):
    alice, tablet, engine = kitchen.register(), kitchen.login(), kitchen.app.state.engine
    one, two = fixtures.race_writes(engine, lambda: paste(alice), lambda: paste(tablet))
    assert one == two and len(jobs(kitchen)) == 1
    paste(alice, key="other")  # Its address is not known yet.
    assert work(kitchen) == 2
    asked, saved = links(alice)
    assert (asked["stage"], saved["stage"], count(kitchen, "imports"), len(pages.asked)) == ("question", "saved", 1, 1)
    answers = fixtures.race_writes(engine, lambda: act(alice, asked, "answer", "a", decision="copy"),
                                   lambda: act(tablet, asked, "answer", "b", decision="recheck"))
    assert sorted(each.status_code for each in answers) == [202, 409]
    [refused] = [each.json()["detail"] for each in answers if each.status_code == 409]
    assert (refused["code"], refused["current_job_id"]) == ("import_link_changed", links(alice)[0]["job_id"])


def test_what_is_recorded(kitchen, pages):
    alice = kitchen.register()
    pages.pages[READ] = public_url.FetchError("The page timed out. Paste it instead.")
    paste(alice)
    work(kitchen)
    act(alice, links(alice)[0], "retry")
    work(kitchen)
    assert observed(kitchen) == [("import.url_failed", "automatic")] * 2
    with kitchen.app.state.engine.connect() as db:
        failed = [json.loads(each) for each in db.exec_driver_sql("SELECT envelope FROM observations").scalars()]
    assert {(each["source"], each["result"]) for each in failed} == {(url_hash(READ), "The page timed out. Paste it instead.")}
    pages.pages[READ] = CLEAR
    act(alice, links(alice)[0], "retry")
    work(kitchen)
    saved = [("import.approved", "automatic"), ("import.url_failed", "automatic"), ("import.url_failed", "automatic"),
             ("recipe.saved", "automatic")]
    assert observed(kitchen) == saved
    act(alice, paste(alice, key="asked"), "answer", decision="recheck")
    work(kitchen)
    act(alice, links(alice)[0], "dismiss")
    act(alice, paste(alice, "https://example.org/other", "other"), "cancel")
    assert observed(kitchen) == sorted([*saved, ("import.source_decision", "deliberate")])


# --- Restarts, with real processes --------------------------------------------

class Site:
    """The one web server that a killed process reads from. It holds a page while `gate` is closed."""

    def __init__(self):
        self.asked, self.inside, self.together, self.gate = [], Counter(), 0, Event()
        self.gate.set()
        self.entered, lock, site = Event(), Lock(), self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                with lock:
                    site.asked.append(self.path)
                    site.inside[self.path] += 1
                    site.together = max(site.together, site.inside[self.path])
                    site.entered.set()
                site.gate.wait(30)
                body = CLEAR.replace(b"Bread", b"Bread " + self.path.partition("?")[0].strip("/").encode())
                try:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                except OSError:
                    pass  # The process that asked is gone.
                finally:
                    with lock:
                        site.inside[self.path] -= 1

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.gate.set()
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def site():
    with closing(Site()) as site:
        yield site


LINK = "http://recipes.example/one?for=privatequery"


@pytest.fixture
def home(tmp_path):
    """A database with one person and no process."""
    path = tmp_path / "platform.sqlite"
    with installation(path) as instance:
        instance.register()
    return path


@contextmanager
def signed_in(path):
    with installation(path) as instance:
        yield by_hand(instance).login()


def add(path, *urls):
    with signed_in(path) as alice:
        for url in urls:
            paste(alice, url, url)


@contextmanager
def app_process(path, site, *, kill="", later=0):
    """The app on this database. Its log is `path` with `.log`."""
    env = {**os.environ, "STOCKPOT_TEST_SITE": str(site.server.server_port), "STOCKPOT_TEST_KILL": kill, "STOCKPOT_TEST_LATER": str(later)}
    with path.with_name(path.name + ".log").open("a") as log:
        process = subprocess.Popen([sys.executable, "-m", "tests.link_server", str(path)], env=env, stdout=log, stderr=log,
                                   cwd=Path(__file__).parents[1])
        try:
            yield process
        finally:
            process.kill()
            process.wait(10)


def rows(path, sql):
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=10)) as db:
        return db.execute(sql).fetchall()


def until(check, seconds=40):
    end = time.monotonic() + seconds
    while not (found := check()):
        assert time.monotonic() < end
        time.sleep(0.02)
    return found


def made(path):
    """Imports, recipes, finished jobs that name an import, and jobs that still hold an address."""
    return tuple(rows(path, f"SELECT count(*) FROM {table}")[0][0] for table in (
        "imports WHERE state = 'approved'", "recipes",
        "owned_jobs WHERE state = 'complete' AND json_extract(result, '$.import_id') IN (SELECT id FROM imports)",
        "owned_jobs WHERE frozen_input <> ''"))


def all_done(path):
    return not rows(path, "SELECT 1 FROM owned_jobs WHERE state IN ('queued', 'sending')")


NOTHING, ONE = (0, 0, 0, 1), (1, 1, 1, 0)


@pytest.mark.parametrize("step, left, asked", [
    ("queued", NOTHING, 1), ("claimed", NOTHING, 1), ("loading", NOTHING, 2), ("read", NOTHING, 2),
    ("finishing", NOTHING, 2), ("saving", NOTHING, 2), ("committed", ONE, 1)])
@pytest.mark.long
def test_a_killed_process_leaves_one_import(home, site, step, left, asked):
    """`left` is what the dead process leaves, and `asked` how often the page was asked for in the end."""
    add(home, LINK)
    if step == "loading":
        site.gate.clear()
    with app_process(home, site, kill="" if step == "loading" else step) as process:
        if step == "loading":
            assert site.entered.wait(40)
            process.kill()
        assert process.wait(40) == -signal.SIGKILL
    site.gate.set()
    assert made(home) == left
    if left == NOTHING and step != "queued":
        with app_process(home, site):  # The claim still counts.
            time.sleep(1.5)
            assert made(home) == NOTHING and rows(home, "SELECT state, calls FROM owned_jobs") == [("sending", 1)]
    with app_process(home, site, later=121):
        until(lambda: all_done(home))
    assert made(home) == ONE and len(site.asked) == asked
    assert "privatequery" not in home.with_name(home.name + ".log").read_text()


@pytest.mark.alone
def test_starting_and_stopping_wait_for_no_page(home, site):
    """As an update stops the app. The page is still loading when the process ends, and is read by the next one."""
    add(home, LINK)
    site.gate.clear()
    with app_process(home, site) as process:
        assert site.entered.wait(40)
        until(lambda: "startup complete" in home.with_name(home.name + ".log").read_text())
        stopping = time.monotonic()
        process.terminate()
        process.wait(10)
        assert time.monotonic() - stopping < 5
    assert made(home) == NOTHING
    site.gate.set()
    with app_process(home, site, later=121):
        until(lambda: all_done(home))
    assert made(home) == ONE


def test_stopping_waits_for_a_save(home, site):
    """The file can be copied after the app ended, with no write of it cut off."""
    add(home, LINK)
    with app_process(home, site, kill="slow") as process:
        until(lambda: "SAVING" in home.with_name(home.name + ".log").read_text())
        process.terminate()
        process.wait(10)
    assert not home.with_name(home.name + "-journal").exists() and made(home) == ONE


def test_two_processes_never_read_one_page_together(home, site):
    urls = [f"http://recipes.example/{n}" for n in range(8)]
    add(home, *urls)
    site.gate.clear()
    with app_process(home, site), app_process(home, site):
        until(lambda: len(site.asked) == 6)
        time.sleep(0.5)
        assert len(site.asked) == 6  # Three for each process.
        site.gate.set()
        until(lambda: all_done(home))
    assert made(home) == (8, 8, 8, 0)
    assert site.together == 1 and sorted(site.asked) == [f"/{n}" for n in range(8)]


def test_a_restored_backup_makes_no_second_import(home, site, tmp_path):
    """A backup from the middle of a read and one from after it, each opened as the only copy."""
    add(home, LINK)
    site.gate.clear()
    with app_process(home, site):
        assert site.entered.wait(40)
        during = create_platform_backup(home, tmp_path / "during")
        site.gate.set()
        until(lambda: all_done(home))
    after = create_platform_backup(home, tmp_path / "after")
    for name, backup, asked in (("one", during, 2), ("two", after, 2)):
        restored = tmp_path / name / "platform.sqlite"
        stage_restore(backup["manifest_path"], restored)
        with app_process(restored, site, later=121):
            until(lambda: all_done(restored))
            time.sleep(0.3)
        assert made(restored) == ONE and len(site.asked) == asked
        with signed_in(restored) as alice:
            [link] = links(alice)
            assert link["stage"] == "saved" and link["title"] == "Bread one"


def test_half_an_emoji_in_page_data_stops_no_link(kitchen, pages):
    alice = kitchen.register()
    pages.pages[READ] = half_an_emoji()
    paste(alice)
    work(kitchen)
    [link] = links(alice)
    assert (link["stage"], link["problem"], link["title"]) == ("saved", None, "Bread")


def test_links_survive_a_restart(tmp_path, pages, clock):
    """And a restore, with what every link asks, says and has left."""
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    pages.pages["https://example.org/stew"] = DOUBTED
    pages.pages["https://example.org/gone"] = public_url.FetchError("The page timed out. Paste it instead.")
    with installation(path, clock=clock) as instance:
        alice = by_hand(instance).register()
        for key, url in (("saved", URL), ("stew", "https://example.org/stew"), ("gone", "https://example.org/gone")):
            paste(alice, url, key)
        work(instance)
        act(alice, links(alice)[0], "retry")
        work(instance)
        paste(alice, key="question")
        paste(alice, "https://example.org/late", "waiting")
        before = links(alice)
    assert [link["stage"] for link in before] == ["waiting", "question", "failed", "ready_to_check", "saved"]
    assert before[2]["retries_left"] == 2
    fixtures.restore_backup(path, restored)
    pages.pages["https://example.org/late"] = rice(2)
    for each in (path, restored):
        with installation(each, clock=clock) as instance:
            alice = by_hand(instance).login()
            assert links(alice) == before
            act(alice, before[1], "answer", decision="copy")
            work(instance)
            assert [link["stage"] for link in links(alice)] == ["saved", "saved", "failed", "ready_to_check", "saved"]
