"""B05: an imported recipe asks the local model for a diagram by itself, behind everything a person asked for.

Driven over HTTP and through `Worker.tick` with the fake loopback queue and a fake clock. SQL reads what was stored, and sets up states that would take hours.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import copy
import json
from pathlib import Path
import time
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import DBAPIError, IntegrityError

from platform_app import conversion, conversion_generate, conversion_suggestions, import_links, owned_jobs, queue_client
from platform_app.database import write_transaction
from platform_app.engineering import Action, Input, Output
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from platform_deploy import app as deployed
from tests import platform_fixtures as fixtures
from tests import test_platform_b03b as b03b, test_platform_b04 as b04, test_platform_e03a3 as e03a3
from tests import test_platform_e03a2 as e03a2, test_platform_e04a2 as e04a2
from tests import test_platform_p13a1b as p13a1b, test_platform_p22a1b as p22a1b
from tests.platform_fixtures import clock, purge_preview, queue, race_writes
from tests.test_platform_e03b1 import approve as approve_picture, edit as edit_picture, transcript, upload

STEPS = ["Melt 60 g butter.", "Stir in the rest.", "Rest the sauce 5 minutes."]
UNKNOWN = {"decision": "unknown"}
TICK = "Tick Complete graph when every link is reviewed."


def page(title="Butter sauce", steps=STEPS):
    return b03b.card(["100 g butter"], steps, title=title)


class Bench(e03a3.Bench):
    """A household whose imports save themselves and whose clear pages are not checked, unless a test says otherwise."""

    def imported(self, title="Butter sauce", body=None, client=None):
        """The recipe that a clear import made of itself."""
        saved = b03b.opened(client or self.alice, body or page(title), self.key(), save=True)
        assert saved["state"] == "approved", saved
        return self.latest(saved["recipe_id"], client)

    def latest(self, recipe_id, client=None):
        response = (client or self.alice).get(f"/api/recipes/{recipe_id}")
        assert response.status_code == 200, response.text
        return response.json()

    def drafts(self, recipe=None):
        return [{**row, "provenance": json.loads(row["provenance"])} for row in self.rows(
            "SELECT * FROM conversions ORDER BY rowid") if recipe is None or row["recipe_id"] == recipe["id"]]

    def draft(self, recipe):
        """Its newest draft as its own route gives it, also while no list shows it."""
        return self.view(self.drafts(recipe)[-1])

    def listing(self, recipe, client=None):
        response = (client or self.alice).get(f"/api/recipes/{recipe['id']}/engineering-conversions")
        assert response.status_code == 200, response.text
        return response.json()

    def listed(self, recipe):
        return self.listing(recipe)["engineering_conversions"]

    def job_of(self, recipe):
        found = {job["owner_id"]: job for job in self.jobs()}
        return found.get(self.drafts(recipe)[-1]["id"])

    def answered(self, recipe, **changes):
        """The suggestion once the model gave a good answer."""
        draft = self.draft(recipe)
        self.submit()
        self.answer(e03a3.graph(draft, **changes))
        return self.view(draft)

    def accept(self, review, key=None, client=None, **body):
        return self.post(review, "approve", {"operation_id": key or self.key(), "version": review["version"],
                                             "complete": True, **body}, client)

    def change_recipe(self, recipe, title="Better sauce"):
        recipe = self.latest(recipe["id"])
        response = self.alice.put(f"/api/recipes/{recipe['id']}", json={
            "operation_id": self.key(), "base_revision": recipe["revision_id"],
            "document": {**recipe["document"], "title": title}})
        assert response.status_code == 200, response.text
        return self.latest(recipe["id"])

    def act(self, recipe, action, **body):
        response = self.alice.post(f"/api/recipes/{recipe['id']}/{action}", json={
            "operation_id": self.key(), "base_revision": self.latest(recipe["id"])["revision_id"], **body})
        assert response.status_code in (200, 201), response.text
        return response.json()

    def purge(self, recipe):
        self.act(recipe, "archive")
        return self.act(recipe, "purge", preview_digest=self.removal(recipe)["preview_digest"])

    def removal(self, recipe):
        return purge_preview(self.alice, f"/api/recipes/{recipe['id']}")

    def recorded(self, prefix="conversion."):
        return [(event["action"], event["choice"]) for row in self.rows("SELECT envelope FROM observations ORDER BY rowid")
                if (event := json.loads(row["envelope"]))["action"].startswith(prefix)]

    def sent(self):
        """The drafts that the queue got a request for, in order."""
        return [body["group_id"] for body in self.queue.submissions if body["task"] == "graph-conversion"]


@contextmanager
def household(tmp_path, queue, clock, name="platform.sqlite", **provider):
    provider = {"verification": "uncertain", "images": True, **provider}
    with fixtures.installation(tmp_path / name, inference=Provider(queue.url, **provider)) as platform:
        yield Bench(platform, queue, clock)


@pytest.fixture
def bench(tmp_path, queue, clock):
    clock.value = time.time()  # Routes queue work with the real time.
    with household(tmp_path, queue, clock) as found:
        yield found


def test_saving_does_not_wait_for_the_model(bench):
    recipe = bench.imported()
    assert bench.queue.requests == []
    [draft] = bench.drafts()
    assert (draft["recipe_id"], draft["base_revision"], draft["state"], draft["version"]) == (
        recipe["id"], recipe["revision_id"], "review", 1)
    assert (draft["provenance"]["method"], draft["provenance"]["automatic"]) == ("automatic", True)
    assert draft["provenance"]["source_import_id"] == recipe["source_import_id"]
    assert draft["actor_id"] == bench.rows("SELECT id FROM users")[0]["id"]
    [job] = bench.jobs()
    assert (job["owner_id"], job["state"], job["attempt"], job["calls"]) == (draft["id"], "queued", 1, 0)


def test_a_long_recipe_is_not_read_again_under_the_lock(bench, monkeypatch):
    read = []
    monkeypatch.setattr(conversion, "_reading_problem", lambda line: read.append(line["text"]))
    recipe = bench.imported(body=b03b.card([f"{n} g butter" for n in range(1, 301)],
                                           [f"Stir the butter for {n} minutes." for n in range(1, 101)]))
    assert read == []
    monkeypatch.undo()
    # Once a person asks for it, its warnings are there like those of any other draft.
    draft = bench.ask(bench.draft(recipe))
    assert len([each for each in draft["warnings"] if each["kind"] == "allocation"]) == 300


def test_nothing_changes_before_accept(bench):
    recipe = bench.imported()
    draft = bench.answered(recipe)
    tables = ("conversions", "observations", "operations", "owned_jobs", "revisions")
    before = [bench.count(table) for table in tables]
    [listed] = bench.listed(recipe)
    assert (listed["id"], listed["version"]) == (draft["id"], 2)
    assert [bench.count(table) for table in tables] == before
    assert bench.latest(recipe["id"]) == recipe
    assert bench.count("revisions") == 1


# --- Which imports ask --------------------------------------------------------

def self_saved(bench):
    return bench.imported()["id"], None


def with_doubts(bench):
    draft = b03b.opened(bench.alice, b04.DOUBTED, bench.key())
    saved = b03b.done(b03b.save(bench.alice, draft, key="save"))
    return saved["recipe_id"], lambda key: b03b.save(bench.alice, draft, key=key)


def without_doubts(bench):
    draft = b03b.opened(bench.alice, page(), bench.key())

    def approve(key):
        return bench.alice.post(f"/api/imports/{draft['id']}/approve", json={"operation_id": key, "draft_id": draft["draft_id"]})
    return approve("save").json()["recipe_id"], approve


def picture(bench, first="save"):
    source = upload(bench.alice)
    edit_picture(bench.alice, source, "Pancakes\nIngredients\n1 cup sugar\nSteps\nMix the sugar.", 1)
    return approve_picture(bench.alice, source, 2, first).json()["recipe_id"], lambda key: approve_picture(
        bench.alice, source, 2, key)


def picture_with_doubts(bench):
    source = upload(bench.alice)
    edit_picture(bench.alice, source, "Pancakes\nIngredients\n1 cup sugar\n2 cups flour\nSteps\nMix the sugar.", 1)
    view = transcript(bench.alice, source)

    def save(key):
        return b03b.save_picture(bench.alice, source, view, key=key)
    return save("save").json()["recipe_id"], save


@pytest.mark.parametrize("way", [self_saved, with_doubts, without_doubts, picture, picture_with_doubts])
def test_each_way_to_save_an_import_makes_one(bench, way):
    recipe_id, again = way(bench)
    recipe = bench.latest(recipe_id)
    [draft], [job] = bench.drafts(), [job for job in bench.jobs() if job["owner_kind"] == "conversion"]
    assert (draft["recipe_id"], draft["base_revision"], job["owner_id"]) == (recipe_id, recipe["revision_id"], draft["id"])
    for key in ("save", "other") if again else ():
        response = again(key)
        assert response.status_code == 200 and response.json()["recipe_id"] == recipe_id, response.text
    assert (len(bench.drafts()), bench.count("owned_jobs")) == (1, 1)


@pytest.fixture
def linked(tmp_path, queue, clock, monkeypatch):
    """An installation with a model that reads links only when the test says so."""
    clock.value = time.time()
    pages = b04.Pages()
    pages.pages[b04.READ] = page()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", pages.fetch)
    provider = Provider(queue.url, verification="uncertain")
    with fixtures.installation(tmp_path / "links.sqlite", inference=provider, clock=clock) as platform:
        b04.by_hand(platform)
        bench = Bench(platform, queue, clock)
        bench.pages = pages
        yield bench


def test_repeats_make_no_second_one(bench, linked):
    first = b03b.opened(bench.alice, page(), "same", save=True)
    assert b03b.opened(bench.alice, page(), "same", save=True)["recipe_id"] == first["recipe_id"]
    assert (len(bench.drafts()), bench.count("owned_jobs")) == (1, 1)

    linked.pages.pages[b04.READ] = queue_client.QueueError("The site broke")
    link = b04.paste(linked.alice)
    b04.work(linked.platform)
    linked.pages.pages[b04.READ] = page()
    [link] = b04.links(linked.alice)
    assert link["stage"] == "failed" and linked.drafts() == []
    assert b04.act(linked.alice, link, "retry", "retry").status_code == 202
    b04.work(linked.platform)
    assert b04.act(linked.alice, link, "retry", "retry").status_code == 202
    b04.work(linked.platform)
    [draft] = linked.drafts()
    assert draft["actor_id"] == linked.rows("SELECT id FROM users")[0]["id"]
    assert [job["owner_id"] for job in linked.jobs() if job["owner_kind"] == "conversion"] == [draft["id"]]


def test_two_devices_saving_one_import_make_one(bench):
    draft = b03b.opened(bench.alice, page(), "paste")
    other = bench.platform.login()
    replies = race_writes(bench.engine, lambda: b03b.save(bench.alice, draft, key="one"),
                          lambda: b03b.save(other, draft, key="two"))
    assert {reply.status_code for reply in replies} == {200}
    assert (len(bench.drafts()), bench.count("owned_jobs"), bench.count("recipes")) == (1, 1, 1)


def test_other_recipes_start_none(bench):
    typed = bench.recipe()
    exported = bench.alice.get(f"/api/recipes/{typed['id']}/export").json()["content"]
    copied = bench.alice.post("/api/interchange/import", json={
        "operation_id": bench.key(), "format": "yaml", "content": exported}).json()
    variant = bench.act(typed, "variants", revision_id=typed["revision_id"])
    for recipe in (typed, copied, variant):
        bench.change_recipe(recipe)
    bench.tick()
    assert bench.drafts() == [] and bench.jobs() == []

    # A variant of an imported recipe is not an import either.
    imported = bench.imported()
    variant = bench.act(imported, "variants", revision_id=imported["revision_id"])
    bench.change_recipe(variant)
    bench.tick()
    assert bench.drafts(variant) == [] and len(bench.drafts()) == 1

    # Nor is a recipe made from a group.
    made = e04a2.promote(bench.alice, bench.latest(fixtures.recipe(bench.alice, bench.key(), e04a2.lasagna())["id"]))
    assert made.is_success, made.text
    [child] = bench.rows(
        "SELECT recipe_id FROM revisions WHERE json_extract(document, '$.title') = 'Tomato sauce'")
    bench.change_recipe(bench.latest(child["recipe_id"]))
    bench.tick()
    assert len(bench.drafts()) == 1

    # One saved before this release has no draft that a change could close.
    bench.sql("DELETE FROM owned_jobs")
    bench.sql("DELETE FROM conversions")
    bench.change_recipe(imported)
    bench.tick()
    assert bench.drafts() == []


def test_a_merged_refresh_is_only_a_change(bench, monkeypatch):
    pages = {"body": page()}
    monkeypatch.setattr("platform_app.import_routes.fetch_public", lambda url: (pages["body"], "text/html", url))
    saved = bench.alice.post("/api/imports/url", json={
        "operation_id": "link", "url": "https://example.org/sauce", "save_when_clear": True}).json()
    recipe = bench.latest(saved["recipe_id"])
    pages["body"] = page(steps=[*STEPS[:2], "Rest the sauce 9 minutes."])
    proposal = bench.alice.post(f"/api/recipes/{recipe['id']}/refresh", json={"operation_id": "refresh"}).json()
    assert len(bench.drafts()) == 1  # Looking again makes none.
    merged = bench.alice.post(f"/api/imports/{proposal['import']['id']}/merge", json={
        "operation_id": "merge", "draft_id": proposal["import"]["draft_id"], "base_revision": recipe["revision_id"],
        "choices": {"title": "household", "ingredients": "household", "steps": "incoming"}})
    assert merged.status_code == 200, merged.text
    assert [draft["state"] for draft in bench.drafts(recipe)] == ["cancelled"]
    bench.tick()
    assert [draft["state"] for draft in bench.drafts(recipe)] == ["cancelled", "review"]


def test_recipes_that_get_no_suggestion(bench):
    draft = b03b.opened(bench.alice, page(), bench.key())
    empty = b03b.done(b03b.save(bench.alice, draft, document={**draft["document"], "steps": []}, key="no-steps"))
    long = bench.imported(body=page(title="Long", steps=[*STEPS, *(f"Stir in the {n} " + "word " * 180 for n in range(80))]))
    assert empty["recipe_id"] and bench.drafts() == [] and bench.jobs() == []
    assert bench.listing(long)["local"]["reason"] == "This recipe is too long for one local request"

    # A graph that somebody made in the editor is not asked for again.
    recipe = bench.imported("Drawn sauce")
    document = {**recipe["document"], "engineering": {"complete": False, "totals": [], "actions": [
        {"id": "mine", "step_id": recipe["document"]["steps"][0]["id"], "label": "Melt", "prerequisites": [], "inputs": [],
         "outputs": []}]}}
    saved = bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"], "document": document})
    assert saved.status_code == 200, saved.text
    bench.tick()
    assert [each["state"] for each in bench.drafts()] == ["cancelled"]


@pytest.mark.parametrize("provider", [None, {"verification": "disabled"}])
def test_without_local_ai_nothing_is_made(tmp_path, queue, clock, provider):
    clock.value = time.time()
    path = tmp_path / "platform.sqlite"
    off = provider and Provider(queue.url, **provider)
    with fixtures.installation(path, inference=off) as platform:
        bench = Bench(platform, queue, clock)
        recipe = bench.imported()
        with_doubts(bench), picture(bench, "picture")
        assert bench.drafts() == [] and bench.jobs() == []
        local = bench.listing(recipe)["local"]
        assert (local["configured"], local["reason"]) == (False, queue_client.turned_off(off))
    # Nor does a worker that somebody starts by hand, for a recipe that changes while the model is off.
    with household(tmp_path, queue, clock, name="on.sqlite") as bench:
        recipe = bench.imported()
        bench.change_recipe(recipe)
        conversion_suggestions.advance(bench.engine, clock(), off)
        assert [draft["state"] for draft in bench.drafts()] == ["cancelled"]
    assert queue.requests == []


def test_a_link_saved_without_a_queue(tmp_path, clock, monkeypatch):
    """The trial of an update or restore starts only the app, without the address of the queue."""
    monkeypatch.setenv("STOCKPOT_PLATFORM_INFERENCE_URL", "http://127.0.0.1:9")
    monkeypatch.setattr(queue_client, "_exchange", lambda *_: pytest.fail("It asked a queue"))
    trial = deployed.environment(SimpleNamespace(database=lambda pair: Path("db"), release=lambda pair: Path("release")), {})
    assert not [name for name in trial if "INFERENCE" in name]
    monkeypatch.delenv("STOCKPOT_PLATFORM_INFERENCE_URL")
    assert queue_client.from_environment() is None

    pages = b04.Pages()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", pages.fetch)
    with fixtures.installation(tmp_path / "platform.sqlite", inference=queue_client.from_environment(), clock=clock) as platform:
        alice = b04.by_hand(platform).register()
        b04.paste(alice)
        b04.work(platform)
        assert b04.links(alice)[0]["stage"] == "saved"
        assert (b03b.count(platform, "conversions"), b03b.count(platform, "owned_jobs", "owner_kind <> 'import_link'")) == (0, 0)


def test_uncertain_verification_makes_suggestions(tmp_path, queue, clock):
    clock.value = time.time()
    for verification in ("always", "uncertain"):
        with household(tmp_path, queue, clock, name=verification, verification=verification) as bench:
            recipe = bench.imported()
            assert [draft["recipe_id"] for draft in bench.drafts()] == [recipe["id"]], verification


# --- Which one is sent --------------------------------------------------------

def test_a_persons_work_goes_first(bench):
    bench.imported()
    own = bench.open()
    asked = bench.ask(own)["generation"]["job_id"]
    bench.tick()
    assert bench.sent() == [own["id"]]
    # It is at the queue, then it waits for its next try. The suggestion waits behind both.
    bench.queue.complete(UNKNOWN)
    bench.sql("UPDATE owned_jobs SET state = 'queued', remote_id = NULL, next_due = :later WHERE id = :id",
              later=bench.clock() + 5000, id=asked)
    bench.tick()
    assert bench.sent() == [own["id"]]
    bench.cancel(own, asked)
    bench.tick()
    assert bench.sent() == [own["id"], bench.drafts()[0]["id"]]


def test_what_does_not_hold_a_suggestion_back(linked):
    recipe = linked.imported()
    b04.paste(linked.alice, "https://example.org/other")
    [*_, link] = linked.jobs()
    assert (link["owner_kind"], link["state"]) == (import_links.KIND, "queued")
    own = linked.ask(linked.open())
    for state in ("uncertain", "needs_attention"):
        linked.sql("UPDATE owned_jobs SET state = :state WHERE id = :id", state=state, id=own["generation"]["job_id"])
        linked.sql("UPDATE owned_jobs SET state = 'queued', remote_id = NULL, next_due = 0 WHERE owner_id = :id",
                   id=linked.draft(recipe)["id"])
        linked.tick()
    assert linked.sent() == [linked.draft(recipe)["id"]] * 2


def test_an_import_check_goes_first(tmp_path, queue, clock):
    clock.value = time.time()
    with household(tmp_path, queue, clock, verification="always") as bench:
        recipe, bob = bench.imported(), bench.platform.register("bob")
        b03b.opened(bob, page("Another sauce"), "bob")  # Another household's check counts too.
        for _ in range(4):
            bench.tick()
        assert [body["task"] for body in queue.submissions] == ["source-selection"] * 2
        for job in queue.jobs.values():
            job.update(status="failed", error="Broken")
        for _ in range(4):
            bench.tick()
        assert bench.sent() == [bench.draft(recipe)["id"]]


def test_a_request_during_the_choice(bench):
    recipe, own = bench.imported(), bench.open()
    p22a1b.blocked_tick(bench, bench.worker(), lambda: bench.ask(own))
    assert bench.sent() == [bench.draft(recipe)["id"]]
    bench.clock.advance(1)  # Too soon to look at the first one again.
    bench.worker().tick()
    assert bench.sent() == [bench.draft(recipe)["id"], own["id"]]
    assert [job["state"] for job in bench.jobs()] == ["submitted", "submitted"]
    assert not any(method == "DELETE" for method, _ in bench.queue.requests)


def test_a_request_at_the_same_moment_as_the_choice(bench):
    recipe, own = bench.imported(), bench.open()
    bench.clock.value = time.time() + 1  # Setup can take longer than a second, and the work is due at the real time.
    race_writes(bench.engine, bench.worker().tick, lambda: bench.ask(own))
    bench.clock.advance(1)
    bench.worker().tick()
    assert own["id"] in bench.sent()
    if bench.sent()[0] == own["id"]:
        assert bench.job_of(recipe)["state"] == "queued"


def test_two_workers_send_one(bench):
    for number in range(3):
        bench.imported(f"Sauce {number}")
    bench.clock.value = time.time() + 1  # Setup can take longer than a second, and the work is due at the real time.
    race_writes(bench.engine, bench.worker().tick, bench.worker().tick)
    bench.clock.advance(1)
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(lambda worker: worker.tick(), (bench.worker(), bench.worker())))
    assert sorted(job["state"] for job in bench.jobs()) == ["queued", "queued", "submitted"]
    assert len(bench.sent()) == 1


def test_fifty_imports_wait_behind_each_other(tmp_path, queue, clock):
    clock.value = time.time()
    queue.on_submit = lambda job: job["body"]["task"] == "graph-conversion" or job.update(status="failed", error="Broken")
    with household(tmp_path, queue, clock, verification="always") as bench:
        for number in range(50):
            bench.imported(f"Sauce {number}")
        order, worker = [draft["id"] for draft in bench.drafts()], bench.worker()

        def until(count):
            for _ in range(300):
                if len(bench.sent()) == count:
                    return
                bench.tick(worker)
            pytest.fail(f"Only {len(bench.sent())} were sent")

        until(1)
        assert [body["task"] for body in queue.submissions[:-1]] == ["source-selection"] * 50
        for count in range(2, 11):
            bench.tick(worker), bench.tick(worker)
            assert len(bench.sent()) == count - 1  # Never two at once.
            queue.complete(UNKNOWN)
            until(count)
        assert bench.sent() == order[:10]
        own = bench.open()
        bench.ask(own)
        until(11)
        assert bench.sent()[-1] == own["id"]
        states = [job["state"] for job in bench.jobs()]
        assert (states.count("complete"), states.count("submitted"), states.count("queued")) == (9, 2, 40)


@pytest.mark.parametrize("answer", ["unknown", "invalid", "failed", "refused"])
def test_no_usable_answer_shows_nothing_and_is_not_tried_again(bench, answer):
    first, second = bench.imported(), bench.imported("Second sauce")
    if answer == "refused":
        bench.queue.submit_status = 400
        bench.tick()
        bench.queue.submit_status = None
    else:
        bench.submit()
        if answer == "failed":
            bench.queue.job().update(status="failed", error="Broken")
            bench.tick()
        else:
            bench.answer(UNKNOWN if answer == "unknown" else "I like butter")
    assert bench.listed(first) == []
    for _ in range(4):
        bench.tick()
    assert bench.sent().count(bench.draft(first)["id"]) == (answer != "refused")
    assert bench.sent()[-1] == bench.draft(second)["id"]
    assert [job["attempt"] for job in bench.jobs()] == [1, 1]
    assert bench.latest(first["id"]) == first and bench.listed(first) == []


def test_an_unreachable_queue_gets_it_later(bench):
    recipe = bench.imported()
    nowhere = Worker(bench.engine, Provider("http://127.0.0.1:9"), clock=bench.clock)
    bench.tick(nowhere), bench.tick(nowhere)
    job = bench.job_of(recipe)
    assert (job["state"], job["problem"], job["calls"]) == ("queued", "queue_unreachable", 0)
    assert bench.listed(recipe) == []
    bench.tick()
    assert bench.sent() == [bench.draft(recipe)["id"]]


def test_a_worker_killed_after_the_claim(bench):
    first, second = bench.imported(), bench.imported("Second sauce")
    with write_transaction(bench.engine) as connection:
        claimed = owned_jobs.claim(connection, now=bench.clock() + 1, registered={("conversion", "graph-conversion")})
    assert claimed["owner_id"] == bench.draft(first)["id"]
    bench.clock.advance(60)
    bench.worker().tick()
    assert bench.sent() == []
    for _ in range(3):
        bench.tick()
    assert (bench.job_of(first)["state"], bench.sent()) == ("uncertain", [bench.draft(second)["id"]])
    assert bench.listed(first) == []


def test_an_idle_worker_takes_no_write_lock(bench):
    first, _ = bench.imported(), bench.imported("Second sauce")
    bench.tick()
    long = bench.imported("Third sauce")
    document = {**long["document"], "steps": [{"text": "word " * 200} for _ in range(80)]}
    assert bench.alice.put(f"/api/recipes/{long['id']}", json={
        "operation_id": "long", "base_revision": long["revision_id"], "document": document}).status_code == 200
    bench.sql("UPDATE owned_jobs SET next_due = :later WHERE state = 'submitted'", later=bench.clock() + 5000)
    with write_transaction(bench.engine):  # A tick that wanted to write would wait here and fail.
        assert bench.worker().tick() is False
    assert bench.sent() == [bench.draft(first)["id"]]


# --- What is seen -------------------------------------------------------------

def test_the_list_hides_it_until_the_answer(bench):
    recipe = bench.imported()
    draft = bench.draft(recipe)
    assert (draft["state"], draft["answer_ready"], bench.listed(recipe)) == ("review", False, [])
    bench.submit()
    assert bench.listed(recipe) == []
    bench.answer(e03a3.graph(draft))
    [listed] = bench.listed(recipe)
    assert listed == {
        "id": draft["id"], "recipe_id": recipe["id"], "state": "review", "version": 2, "base_revision": recipe["revision_id"],
        "stale": False, "provenance": draft["provenance"], "origin_engineering_conversion_id": None, "answer_ready": True,
        "doubt_count": 0}
    assert listed.items() <= bench.view(draft).items()
    bench.change_recipe(recipe)
    assert bench.listed(recipe) == []
    closed = bench.view(draft)
    assert (closed["state"], closed["answer_ready"], closed["doubt_count"]) == ("cancelled", False, None)


def test_a_food_merge_leaves_out_a_hidden_draft(bench):
    k = p13a1b.Kitchen(bench.platform, client=bench.alice)
    a, b = k.pair()
    draft = b03b.opened(bench.alice, page(), bench.key())
    line = {"text": "100 g butter", "interpretation": {"requirements": [{"choices": [
        {"food": "Scallions A", "food_id": a, "amount": {"value": "100", "unit": "g"}}]}]}}
    changed = b03b.put(bench.alice, draft, {**draft["document"], "ingredients": [line]})
    saved = bench.alice.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": "approve", "draft_id": changed["draft_id"]}).json()
    recipe = bench.latest(saved["recipe_id"])
    hidden = k.preview(a, b)
    assert p13a1b.rows(hidden, "recipe_revision") and not p13a1b.rows(hidden, "engineering_conversion")
    review = bench.answered(recipe)
    assert [row["id"] for row in p13a1b.rows(k.preview(a, b), "engineering_conversion")] == [review["id"]]
    bench.change_recipe(recipe)
    assert not p13a1b.rows(k.preview(a, b), "engineering_conversion")


def test_the_removal_preview_stays_the_same(bench):
    recipe = bench.imported()
    waiting = bench.removal(recipe)
    draft = bench.answered(recipe)
    assert bench.removal(recipe) == waiting
    assert "dependent_engineering_conversion_count" not in waiting
    assert bench.decide(draft, "reject").status_code == 200
    assert bench.removal(recipe) == waiting  # As if there had never been one.


def test_what_counts_as_a_doubt(bench):
    clear = bench.answered(bench.imported())
    assert {warning["kind"] for warning in clear["warnings"]} == {"duration"}
    assert (clear["blockers"], clear["doubt_count"]) == ([TICK], 0)

    steps = [*STEPS, "Serve."]
    recipe = bench.imported("Served sauce", page("Served sauce", steps))
    draft = bench.draft(recipe)
    bench.submit()
    bench.answer(e03a3.graph({"source": {**draft["source"], "steps": draft["source"]["steps"][:3]}}))
    [listed] = bench.listed(recipe)
    review = bench.view(draft)
    assert [warning["message"] for warning in review["warnings"] if warning["kind"] == "dependency"] == ["No action covers this step."]
    counted = [each for each in review["blockers"] if each != TICK]
    assert listed["doubt_count"] == review["doubt_count"] == len(counted) + 1
    # A yield that the model left out is no doubt.
    recipe = bench.imported("Third sauce")
    answer = e03a3.graph(bench.draft(recipe))
    answer["engineering"]["actions"][0]["outputs"] = [{"id": "o", "label": "Melted butter"}]
    bench.submit()
    bench.answer(answer)
    review = bench.draft(recipe)
    assert "yield" in {warning["kind"] for warning in review["warnings"]} and review["doubt_count"] == 0


def test_an_answer_keeps_only_what_its_step_can_prove(bench):
    """Links, names, ingredient amounts and a time that the step states. Each other field is a claim, a new one too."""
    source = bench.draft(bench.imported("Baked sauce", page("Baked sauce", [*STEPS, "Bake at 180°C."])))["source"]
    plain = e03a3.graph({"source": {**source, "steps": source["steps"][:3]}})
    stir, rest = plain["engineering"]["actions"][1:3]
    stir["outputs"] = [{"id": "sauce", "label": "Sauce"}]
    rest["inputs"] = [{"source": "output", "source_id": "sauce"}]
    rest["passive_minutes"] = "5"
    bake = {"id": "bake", "step_id": source["steps"][3]["id"], "label": "Bake", "prerequisites": ["rest"]}
    rest["id"] = "rest"
    plain["engineering"]["actions"].append(bake)

    claimed = copy.deepcopy(plain)
    melt, stir, rest, bake = claimed["engineering"]["actions"]
    claimed["engineering"]["complete"] = True
    # "180°C" stands in the step, and still "medium onion" is no medium heat: no wording is searched for one.
    bake.update(temperature="180°C", equipment="Oven", cue="Until brown", optional=True)
    melt["inputs"][0].update(scale_mode="custom", custom_factor="3", reference="B")
    stir["inputs"][0].update(scale_mode="fixed", reference="B")
    stir["outputs"][0].update(quantity="500", unit="g", reference="S")
    rest["inputs"][0].update(fraction="1/2", scale_mode="fixed", reference="S")

    def checked(answer):
        return conversion_generate.check(source, "review", json.dumps(answer))["engineering"]

    kept = checked(plain)
    assert checked(claimed) == kept
    assert kept["totals"] == plain["engineering"]["totals"]
    assert [action["label"] for action in kept["actions"]] == ["Melt", "Stir", "Rest", "Bake"]
    assert [(share.get("quantity"), share.get("remainder")) for action in kept["actions"][:2] for share in action["inputs"]] == [
        ("60", False), (None, True)]
    assert kept["actions"][2]["passive_minutes"] == "5"
    assert kept["actions"][2]["inputs"][0]["source_id"] == kept["actions"][1]["outputs"][0]["id"]
    assert kept["actions"][3]["prerequisites"] == [kept["actions"][2]["id"]]
    # A field that is added to the model needs an answer here: is it proved, or left out?
    assert set(Action.model_fields) == {
        "id", "step_id", "label", "prerequisites", "inputs", "outputs", "active_minutes", "passive_minutes",
        "equipment", "temperature", "cue", "optional"}
    assert set(Input.model_fields) == {
        "source", "source_id", "quantity", "fraction", "remainder", "scale_mode", "custom_factor", "reference"}
    assert set(Output.model_fields) == {"id", "label", "quantity", "unit", "reference"}


@pytest.mark.parametrize("claim,scale,planned", [
    ({"scale_mode": "custom", "custom_factor": "3"}, "1", "100"), ({"scale_mode": "fixed"}, "2", "200")])
def test_an_invented_scaling_never_reaches_a_plan(bench, claim, scale, planned):
    recipe = bench.imported(body=page(steps=["Melt 100 g butter."]))
    [line], [step] = recipe["document"]["ingredients"], recipe["document"]["steps"]
    draft = bench.draft(recipe)
    bench.submit()
    bench.answer({"decision": "graph", "engineering": {
        "totals": [{"ingredient_id": line["id"], "quantity": "100", "unit": "g"}],
        "actions": [{"id": "melt", "step_id": step["id"], "label": "Melt", "inputs": [
            {"source": "ingredient", "source_id": line["id"], "quantity": "100", **claim}],
            "outputs": [{"id": "melted", "label": "Melted butter", "quantity": "500", "unit": "g"}]}]}})
    assert bench.listed(recipe)[0]["doubt_count"] == 0
    saved = bench.accept(bench.view(draft))
    assert saved.status_code == 200, saved.text
    recipe = bench.latest(recipe["id"])
    [output] = recipe["document"]["engineering"]["actions"][0]["outputs"]
    assert (output["label"], output.get("quantity")) == ("Melted butter", None)
    preview = bench.alice.post(f"/api/recipes/{recipe['id']}/cooking-plan/preview", json={
        "base_revision": recipe["revision_id"], "version": 0, "scale": scale, "selections": {}, "checked": [],
        "component_choices": []})
    assert preview.status_code == 200, preview.text
    assert [need["amount"]["value"] for need in preview.json()["requirements"]] == [planned]


@pytest.mark.parametrize("named", [
    "Bake at 220°C", "Simmer 7 minutes", "Simmer seven minutes", "Simmer for twenty minutes", "Add ½ cup sugar",
    "Rest an hour", "Bake at 220", "Stir in half of the milk", "Bake at 180°C"])
def test_a_name_with_a_number_gives_way_to_the_step(bench, named):
    """Nothing looks whether the step says it, because “5 to 7 minutes” has the words of “7 minutes” too."""
    recipe = bench.imported("Baked sauce", page("Baked sauce", [*STEPS[:2], "Bake at 180°C for 5 to 7 minutes."]))
    draft = bench.draft(recipe)
    answer = e03a3.graph(draft)
    answer["engineering"]["actions"][2].update(
        label=named, outputs=[{"id": "sauce", "label": "Sauce, 500 g"}, {"id": "crust", "label": "Golden crust"}])
    bench.submit()
    bench.answer(answer)
    assert bench.listed(recipe)[0]["doubt_count"] == 0
    assert bench.accept(bench.view(draft)).status_code == 200
    actions = bench.latest(recipe["id"])["document"]["engineering"]["actions"]
    said = "Bake at 180°C for 5 to 7 minutes."
    assert [action["label"] for action in actions] == ["Melt", "Stir", said]
    assert [output["label"] for output in actions[2]["outputs"]] == ["Result of: " + said, "Golden crust"]


@pytest.mark.parametrize("step,name", [
    ("Bake [B] at 180°C.", "Bake at 180°C."),
    ("Stir the sauce " + "slowly " * 12 + "for 1 1/2 minutes.", "Stir the sauce " + "slowly " * 11 + "slowly…"),
    ("Stir " + "slowly " * 30, "Stir " + "slowly " * 12 + "slowly…"),
    ("x" * 300, "x" * 99 + "…"), ("[B]", "Step")])
def test_the_words_of_a_step_as_a_name(step, name):
    """A cut never ends in a number, which could be half of one."""
    assert conversion_generate._words_of(step) == name and len(name) <= 100


def test_whether_a_model_can_make_one(bench):
    recipe = bench.recipe()
    local = bench.listing(recipe)["local"]
    assert local == {"configured": True, "reason": None, "worker": {"alive": False}}
    bench.act(recipe, "archive")
    assert bench.listing(recipe)["local"]["reason"] == "Unarchive the recipe before asking for an engineering conversion"
    assert bench.queue.requests == []


# --- When a person takes over -------------------------------------------------

@pytest.mark.parametrize("deed", ["edit", "request", "approve", "reject", "cancel"])
def test_what_a_person_does_clears_the_mark(bench, deed):
    draft = b03b.opened(bench.alice, page(), "paste", save=True)
    recipe = bench.latest(draft["recipe_id"])
    review = bench.answered(recipe)
    if deed == "edit":
        actions = review["document"]["engineering"]["actions"]
        review = bench.edit(review, {**review["document"], "engineering": {
            **review["document"]["engineering"], "actions": [{**actions[0], "label": "Melt slowly"}, *actions[1:]]}})
    elif deed == "request":
        bench.ask(review)
    else:
        response = bench.accept(review) if deed == "approve" else bench.decide(review, deed)
        assert response.status_code == 200, response.text
    [listed] = bench.listed(recipe)
    assert "automatic" not in listed["provenance"] and listed["provenance"]["method"] == "automatic"
    if listed["state"] == "review":
        assert bench.removal(recipe)["dependent_engineering_conversion_count"] == 1
        assert b03b.refusal(b03b.undo(bench.alice, draft))["used_by"] == ["dependent_engineering_conversion_count"]


def test_a_save_that_changes_nothing_takes_nothing_over(bench):
    recipe = bench.imported()
    review = bench.answered(recipe)
    assert bench.edit(review, review["document"])["version"] == review["version"]
    assert bench.drafts(recipe)[0]["provenance"]["automatic"] is True


@pytest.mark.parametrize("deed", ["edit", "approve", "reject", "cancel", "own"])
def test_no_suggestion_after_a_person_decided(bench, deed):
    recipe = bench.imported()
    review = bench.answered(recipe)
    if deed == "edit":
        graph = review["document"]["engineering"]
        bench.edit(review, {**review["document"], "engineering": {**graph, "actions": graph["actions"][:2]}})
    elif deed == "own":
        own = bench.open(recipe)
        assert bench.decide(own, "cancel").status_code == 200
    else:
        assert (bench.accept(review) if deed == "approve" else bench.decide(review, deed)).status_code == 200
    before = len(bench.drafts())
    for title in ("One", "Two"):
        bench.change_recipe(recipe, title)
        bench.tick()
    assert len(bench.drafts()) == before


def test_asking_for_a_waiting_suggestion(bench):
    first, second = bench.imported(), bench.imported("Second sauce")
    draft = bench.draft(second)
    asked = bench.generate(draft, key="ask")
    assert asked.status_code == 200, asked.text
    assert asked.json()["generation"]["job_id"] == bench.job_of(second)["id"]
    assert bench.generate(draft, key="ask").json()["generation"]["job_id"] == bench.job_of(second)["id"]
    assert [each["id"] for each in bench.listed(second)] == [draft["id"]]
    assert bench.count("owned_jobs") == 2
    bench.tick()
    assert bench.sent() == [draft["id"]]  # Ahead of the one that was saved first.
    bench.answer(UNKNOWN)
    bench.tick()
    assert bench.sent()[-1] == bench.draft(first)["id"]
    refused = bench.generate(bench.draft(first))
    assert (refused.status_code, refused.json()["detail"]["message"]) == (409, "A request is already running.")
    assert bench.drafts(first)[0]["provenance"]["automatic"] is True


def test_stopping_the_request_of_a_suggestion_takes_it_over(bench):
    recipe = bench.imported()
    draft = bench.draft(recipe)
    bench.cancel(draft, bench.job_of(recipe)["id"])
    [listed] = bench.listed(recipe)
    assert listed["id"] == draft["id"] and "automatic" not in listed["provenance"]
    bench.change_recipe(recipe)
    bench.tick()
    assert len(bench.drafts()) == 1 and bench.queue.requests == []


def test_a_waiting_suggestion_can_be_asked_for(bench):
    draft = bench.draft(bench.imported())
    assert (draft["local"]["can_generate"], draft["local"]["reason"]) == (True, None)
    bench.submit()
    draft = bench.view(draft)
    assert (draft["local"]["can_generate"], draft["local"]["reason"]) == (False, "A request is already running.")


def test_an_own_draft_closes_the_suggestion(bench):
    for answered in (False, True):
        recipe = bench.imported(f"Sauce {answered}")
        suggested = bench.answered(recipe) if answered else bench.draft(recipe)
        own = bench.open(recipe)
        assert [each["id"] for each in bench.listed(recipe)] == [own["id"]]
        assert bench.view(suggested)["state"] == "cancelled"
        assert bench.job_of({"id": recipe["id"]}) is None  # The own draft has none.
        [job] = [job for job in bench.jobs() if job["owner_id"] == suggested["id"]]
        assert job["state"] == ("complete" if answered else "cancelled")


def pasted(bench, recipe, engineering, key):
    """An own draft from an answer that somebody pasted from a chat."""
    exchange = e03a2.export(bench.alice, {}, recipe, key="export-" + key)
    answer = e03a2.exported_answer(exchange, lambda document: document.update(engineering=engineering))
    checked = e03a2.validate(bench.alice, {}, exchange, answer).json()
    assert checked["valid"] is True, checked
    opened = e03a2.open_review(bench.alice, {}, recipe, exchange["id"], checked["exchange"]["response_digest"], "open-" + key)
    assert opened.status_code == 201, opened.text
    return opened.json()


def test_a_pasted_answer_closes_the_suggestion(bench):
    recipe = bench.imported()
    suggested = bench.draft(recipe)
    own = pasted(bench, recipe, e03a3.graph(suggested)["engineering"], "one")
    assert [each["id"] for each in bench.listed(recipe)] == [own["id"]]
    assert bench.view(suggested)["state"] == "cancelled"
    assert [job["state"] for job in bench.jobs()] == ["cancelled"]


# --- When the recipe changes --------------------------------------------------

def test_every_change_closes_the_draft(bench):
    recipe = bench.imported()
    review = bench.answered(recipe)
    bench.change_recipe(recipe)
    assert bench.view(review)["state"] == "cancelled"
    refused = bench.accept(review)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "already_closed")
    bench.tick()
    bench.act(recipe, "restore", revision_id=recipe["revision_id"])
    assert [draft["state"] for draft in bench.drafts(recipe)] == ["cancelled", "cancelled"]
    bench.tick()
    assert bench.drafts(recipe)[-1]["base_revision"] == bench.latest(recipe["id"])["revision_id"]


def test_a_failed_change_closes_nothing(bench):
    recipe = bench.imported()
    with fixtures.fail_after_write(bench.engine), pytest.raises(DBAPIError):
        bench.change_recipe(recipe)
    assert (bench.drafts(recipe)[0]["state"], bench.job_of(recipe)["state"]) == ("review", "queued")


def test_a_late_answer_for_a_closed_draft(bench):
    recipe = bench.imported()
    draft = bench.draft(recipe)
    bench.submit()
    changed = bench.change_recipe(recipe)
    bench.queue.complete(e03a3.graph(draft))
    for _ in range(3):
        bench.tick()
    closed = bench.view(draft)
    assert (closed["state"], closed["version"], closed["generated"]) == ("cancelled", 1, None)
    assert bench.latest(recipe["id"]) == changed and bench.listed(recipe) == []


def test_a_change_queues_once(bench):
    recipe = bench.imported()
    for title in ("One", "Two", "Three"):
        changed = bench.change_recipe(recipe, title)
    assert len(bench.drafts()) == 1
    race_writes(bench.engine, lambda: conversion_suggestions.advance(bench.engine, bench.clock(), Provider(bench.queue.url)),
                lambda: conversion_suggestions.advance(bench.engine, bench.clock(), Provider(bench.queue.url)))
    first, second = bench.drafts()
    assert (first["state"], second["state"], second["base_revision"]) == ("cancelled", "review", changed["revision_id"])
    assert (second["actor_id"], second["provenance"]["automatic"]) == (first["actor_id"], True)
    assert [job["state"] for job in bench.jobs()] == ["cancelled", "queued"]
    bench.tick()
    assert bench.sent() == [second["id"]]


def test_three_for_one_recipe(bench):
    recipe = bench.imported()
    for title in ("One", "Two", "Three", "Four"):
        bench.change_recipe(recipe, title)
        bench.tick()
    assert [draft["state"] for draft in bench.drafts(recipe)] == ["cancelled"] * 3
    assert len(bench.jobs()) == 3


def test_archiving_closes_the_draft(bench):
    recipe = bench.imported()
    bench.act(recipe, "archive")
    assert (bench.drafts(recipe)[0]["state"], bench.job_of(recipe)["state"]) == ("cancelled", "cancelled")
    bench.act(recipe, "unarchive")
    bench.tick()
    assert len(bench.drafts(recipe)) == 1 and bench.queue.requests == []
    bench.change_recipe(recipe)
    bench.tick()
    assert [draft["state"] for draft in bench.drafts(recipe)] == ["cancelled", "review"]


@pytest.mark.parametrize("way", ["purge", "undo"])
@pytest.mark.parametrize("sent", [False, True])
def test_removal_and_undo_close_the_draft(bench, way, sent):
    saved = b03b.opened(bench.alice, page(), "paste", save=True)
    recipe = bench.latest(saved["recipe_id"])
    review = bench.draft(recipe)
    if sent:
        bench.submit()
    if way == "undo":
        b03b.done(b03b.undo(bench.alice, saved))
    else:
        bench.purge(recipe)
    assert bench.drafts() == [] and bench.count("recipes") == 0
    if not sent:
        assert bench.jobs() == []
        return
    [job] = bench.jobs()
    assert (job["frozen_input"], job["cancel_requested"]) == ("", 1)
    bench.queue.complete(e03a3.graph(review))
    for _ in range(3):
        bench.tick()
    assert ("DELETE", "/queue/jobs/job-1") in bench.queue.requests
    assert bench.jobs()[0]["state"] == "cancelled" and bench.drafts() == []
    # The blanked job stands in nobody's way.
    other = bench.imported("Next sauce")
    bench.tick()
    assert bench.sent()[-1] == bench.draft(other)["id"]


def test_undo_after_the_answer(bench):
    saved = b03b.opened(bench.alice, page(), "paste", save=True)
    bench.answered(bench.latest(saved["recipe_id"]))
    b03b.done(b03b.undo(bench.alice, saved))
    assert (bench.count("conversions"), bench.count("owned_jobs"), bench.count("recipes")) == (0, 0, 0)


# --- Accept -------------------------------------------------------------------

def test_accept_in_one_request(bench):
    recipe = bench.imported()
    review = bench.answered(recipe)
    saved = bench.accept(review)
    assert saved.status_code == 200, saved.text
    assert (saved.json()["state"], saved.json()["document"]["engineering"]["complete"]) == ("approved", True)
    after = bench.latest(recipe["id"])
    assert (after["revision_id"], after["number"]) == (saved.json()["applied_revision"], 2)
    assert after["document"]["engineering"]["complete"] is True
    assert [action["label"] for action in after["document"]["engineering"]["actions"]] == ["Melt", "Stir", "Rest"]
    assert after["document"]["steps"] == recipe["document"]["steps"]


def test_accept_names_what_is_missing(bench):
    recipe = bench.imported()
    review = bench.answered(recipe, first="70")
    before = bench.drafts()
    refused = bench.accept(review)
    problems = refused.json()["detail"]["blockers"]
    assert refused.status_code == 422 and problems and TICK not in problems
    assert any("70" in problem for problem in problems) and refused.json()["detail"]["message"] == problems[0]
    assert bench.drafts() == before and bench.latest(recipe["id"]) == recipe
    empty = bench.imported("Other sauce")
    assert bench.accept(bench.draft(empty)).json()["detail"]["blockers"] == ["Add at least one action."]


def test_approval_without_the_field_is_as_before(tmp_path, bench, queue, clock):
    review = bench.answered(bench.imported())
    for body in ({}, {"complete": False}):
        refused = bench.post(review, "approve", {"operation_id": bench.key(), "version": review["version"], **body})
        assert refused.json()["detail"]["blockers"] == [TICK]
    with fixtures.installation(tmp_path / "off.sqlite") as platform:  # No local AI at all.
        off = Bench(platform, queue, clock)
        recipe = off.recipe()
        graph = e03a3.graph({"source": recipe["document"]})["engineering"]
        own = off.open(recipe, {**recipe["document"], "engineering": graph})
        assert own["document"]["engineering"]["complete"] is False
        assert off.accept(own).status_code == 200
        assert off.latest(recipe["id"])["document"]["engineering"]["complete"] is True
        recipe = off.recipe(title="Pasted sauce")
        own = pasted(off, recipe, e03a3.graph({"source": recipe["document"]})["engineering"], "off")
        assert off.accept(own).status_code == 200
        assert off.latest(recipe["id"])["document"]["engineering"]["complete"] is True


def test_only_the_household_sees_and_accepts(bench):
    recipe = bench.imported()
    review = bench.answered(recipe)
    stranger, guest = bench.platform.register("bob"), bench.platform.client()
    for client, status in ((guest, 401), (stranger, 404)):
        assert client.get(f"/api/recipes/{recipe['id']}/engineering-conversions").status_code == status
        assert bench.accept(review, client=client).status_code == status
    assert bench.latest(recipe["id"]) == recipe


def test_an_unusable_complete_changes_nothing(bench):
    review = bench.answered(bench.imported())
    before = bench.drafts()
    assert bench.accept(review, complete="maybe").status_code == 422
    for action in ("reject", "cancel"):
        assert bench.post(review, action, {"operation_id": bench.key(), "version": review["version"], "complete": True}
                          ).status_code == 422
    assert bench.drafts() == before


def test_accept_again_late_and_twice(bench):
    recipe = bench.imported()
    review = bench.answered(recipe)
    late = bench.accept({**review, "version": 1})
    assert (late.status_code, late.json()["detail"]["code"], late.json()["detail"]["version"]) == (
        409, "engineering_conversion_changed", 2)
    replies = race_writes(bench.engine, lambda: bench.accept(review, "accept"),
                          lambda: bench.accept(review, "accept", bench.platform.login()))
    assert [reply.status_code for reply in replies] == [200, 200]
    assert bench.count("revisions") == 2
    bench.change_recipe(recipe)
    again = bench.accept(review, "accept")
    assert again.json()["applied_revision"] == replies[0].json()["applied_revision"] and bench.count("revisions") == 3
    reused = bench.post(review, "approve", {"operation_id": "accept", "version": review["version"]})
    assert (reused.status_code, reused.json()["detail"]["code"]) == (409, "key_reused")


# --- Shared rules -------------------------------------------------------------

@pytest.mark.parametrize("table", ["conversions", "owned_jobs"])
def test_a_failure_saves_nothing(bench, table):
    draft = b03b.opened(bench.alice, page(), "paste")
    tables = ("recipes", "revisions", "conversions", "owned_jobs", "observations", "operations")
    before = [bench.count(each) for each in tables]
    bench.sql(f"CREATE TRIGGER broken BEFORE INSERT ON {table} BEGIN SELECT RAISE(ABORT, 'broken'); END")
    with pytest.raises(IntegrityError):
        b03b.save(bench.alice, draft)
    with pytest.raises(IntegrityError):
        b03b.paste(bench.alice, page("Other"), "other", save=True)
    assert [bench.count(each) for each in tables] == before and bench.count("imports") == 1
    bench.sql("DROP TRIGGER broken")
    b03b.done(b03b.save(bench.alice, draft))
    assert len(bench.drafts()) == 1


def test_what_is_recorded(bench):
    asked = [("conversion.opened", "automatic"), ("conversion.generate_requested", "automatic")]
    closed = [("conversion.cancelled", "automatic")]
    recipe = bench.imported()
    assert bench.recorded() == asked
    bench.change_recipe(recipe)
    bench.tick(), bench.tick()
    assert bench.recorded() == asked + closed + asked
    bench.act(recipe, "archive")
    assert bench.recorded() == asked + closed + asked + closed
    bench.tick()  # The one at the queue is cancelled there.
    before = len(bench.recorded())
    second = bench.imported("Second sauce")
    bench.open(second)
    assert bench.recorded()[before:] == asked + closed + [("conversion.opened", "deliberate")]
    before = len(bench.recorded())
    review = bench.answered(bench.imported("Third sauce"))
    bench.accept(review, "accept"), bench.accept(review, "accept")
    assert bench.recorded()[before:] == asked + [("conversion.approved", "deliberate")]


def test_the_request_is_that_of_a_person(bench):
    recipe = bench.imported()
    own = bench.open(recipe=bench.recipe())
    bench.ask(own)
    bench.submit()
    bench.answer(UNKNOWN)
    review = bench.answered(recipe)
    [person, automatic] = bench.queue.submissions
    assert person.keys() == automatic.keys()
    for name in ("priority", "client", "task", "model_policy"):
        assert person[name] == automatic[name], name
    assert automatic["priority"] == 0
    assert person["payload"]["messages"][0] == automatic["payload"]["messages"][0]
    assert {name: value for name, value in person["payload"].items() if name != "messages"} == {
        name: value for name, value in automatic["payload"].items() if name != "messages"}
    generated = review["generated"]
    frozen = json.loads(bench.job_of(recipe)["frozen_input"])
    assert (generated["source_digest"], generated["versions"], generated["input_version"]) == (
        frozen["source_digest"], frozen["versions"], 1)
    assert frozen["base_revision"] == recipe["revision_id"] and generated["requested"]["model_policy"] == "default"


def test_an_edit_during_the_request_stays(bench):
    recipe = bench.imported()
    draft = bench.draft(recipe)
    bench.submit()
    graph = {"complete": False, "totals": [], "actions": [
        {"id": "mine", "step_id": e03a3.ids(draft)[0], "label": "My own", "prerequisites": [], "inputs": [], "outputs": []}]}
    edited = bench.edit(draft, {**draft["document"], "engineering": graph})
    bench.answer(e03a3.graph(draft))
    after = bench.view(draft)
    assert (after["version"], after["document"], after["generated"]) == (edited["version"], edited["document"], None)
    assert [each["id"] for each in bench.listed(recipe)] == [draft["id"]]


def test_a_suggestion_survives_a_restart_and_a_restore(tmp_path, queue, clock):
    clock.value = time.time()
    with household(tmp_path, queue, clock) as bench:
        recipe, second = bench.imported(), bench.imported("Second sauce")
        bench.submit()
        before = bench.drafts(), bench.jobs()
        fixtures.restore_backup(bench.platform.path, tmp_path / "restored.sqlite")
    for name in ("platform.sqlite", "restored.sqlite"):
        with fixtures.installation(tmp_path / name, inference=Provider(queue.url, verification="uncertain")) as platform:
            again = Bench.__new__(Bench)
            again.platform, again.queue, again.clock, again.keys = platform, queue, clock, 100
            again.engine, again.alice = platform.app.state.engine, platform.login()
            assert (again.drafts(), again.jobs()) == before
            queue.complete(e03a3.graph(again.draft(recipe)), number=0)
            again.tick()
            assert [each["id"] for each in again.listed(recipe)] == [before[0][0]["id"]]
            assert again.job_of(second)["state"] == "queued" and len(queue.submissions) == 1
