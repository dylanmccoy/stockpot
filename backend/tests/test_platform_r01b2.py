"""R01B2: a queue that is held up, copies of a busy installation, requests sent again, and who may read what. Linux only.

The same steps run by hand against real processes, from `backend/`:

    uv run python -m tests.test_platform_r01b2 <step> --address <url> --saved <file>

The steps are `fill`, `buy`, `cook`, `read`, `repeat`, `finish`, `apart`, `cancel` and `delete`. `jobs --database <file>`
lists what a file sends to the queue, and `queue --port <port>` is a stand-in for the local queue. docs/platform/release-report.md shows their use.
"""
import argparse
from contextlib import closing, contextmanager
import json
from pathlib import Path
import sqlite3
import sys
from threading import Event, Thread

import httpx
import pytest

from platform_app.backup import RestoreError, create_platform_backup, stage_restore
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests.fake_queue import FakeQueue
from tests.platform_fixtures import clock, cook_session, dish_of, installation, queue
from tests.test_platform_e04b import use
from tests.test_platform_e04c import prepared_food
from tests.test_platform_e05b import butter, cook
from tests.test_platform_p18 import op
from tests.test_platform_p20 import ANSWER, PAGE
from tests.test_platform_p25 import historical_choice, onion_recipe
from tests.test_platform_p26 import choose_size, draft, flour_recipe, set_tracking, tracking
from tests.test_platform_persistence_contract import dump
from tests.test_platform_r01a import DISABLED, installations, until
from tests.test_platform_r01b1 import CODE, ORIGIN, PASSWORD, answer, digest, of_another_version, ok

# Alice and Carol share a household. Bob has his own.
ALICE, CAROL, BOB = "alice", "carol", "bob"
JOIN_CODE = "0123456789ABCDEF"
BUTTER = "food:butter"
PERSONAL_UNITS, FOOD_CHOICE, PURCHASE_SIZE = "display.personal_units", "food.choice", "purchase.size"
# The model's word for "I cannot tell", which is a whole answer to a request for a diagram.
UNKNOWN = {"decision": "unknown"}
FLOUR_SIZE = 'purchase:["food:flour","g","",""]'
ONIONS = ["food:yellow-onion", "food:red-onion"]


# --- The steps, over HTTP -------------------------------------------------------

def enter(client, name, action="login", **fields):
    """Sign in or register. The client keeps the session."""
    reply = ok(client.post(f"/api/{action}", json={"username": name, "password": PASSWORD, **fields},
                           headers={"X-Registration-Code": CODE} if action == "register" else {}))
    client.headers["Authorization"] = "Bearer " + reply["token"]
    return client


def register(people):
    """Two people in one household, and one in another."""
    enter(people[ALICE], ALICE, "register")
    ok(people[ALICE].post("/api/join-codes", json={"operation_id": "join", "code": JOIN_CODE}))
    enter(people[CAROL], CAROL, "register", join_code=JOIN_CODE)
    enter(people[BOB], BOB, "register")


def send(client, request):
    return client.request(request["method"], request["url"], **request["sent"])


def first_time(client, saved, name, url, **sent):
    """Send a request and keep it with its reply, to send it again later."""
    request = {"method": "POST", "url": url, "sent": sent}
    request["reply"] = ok(send(client, request))
    saved["requests"][name] = request
    return request["reply"]


def fill(people):
    """Two recipes, one page that is imported twice, and a diagram that Alice asks the local AI for."""
    alice, saved = people[ALICE], {"requests": {}}
    saved["sauce_food"] = prepared_food(alice, "Butter sauce")
    sauce = cook(alice, "Butter sauce", butter("400"), steps=[{"text": "Melt."}], outputs=[
        {"id": "temp:sauce", "label": "Sauce", "food_id": saved["sauce_food"], "yield": {"amount": "500", "unit": "g"}}])
    pasta = cook(alice, "Pasta", butter("150"), components=[use(sauce, "400")], steps=[{"text": "Boil."}])
    saved.update(sauce=sauce, pasta=pasta)
    imported = {"content": PAGE.decode(), "headers": {"Content-Type": "text/html", "X-Source-Origin": ORIGIN}}
    first = first_time(alice, saved, "import", "/api/imports", content=imported["content"],
                       headers={**imported["headers"], "X-Operation-Key": "import"})
    second = ok(alice.post("/api/imports", content=imported["content"],
                           headers={**imported["headers"], "X-Operation-Key": "import-2"}))
    saved["imports"] = [first["id"], second["id"]]
    review = ok(alice.post(f"/api/recipes/{sauce['id']}/engineering-conversions", json={
        "operation_id": "diagram", "base_revision": sauce["revision_id"], "document": sauce["document"]}))
    ok(alice.post(f"/api/engineering-conversions/{review['id']}/generate", json={
        "operation_id": "draw", "version": review["version"]}))
    saved["diagram"] = review["id"]
    saved["jobs"] = list(asked_of_ai(alice, saved))
    assert stock(alice) == {}
    return saved


def buy(people, saved):
    """Two packs of 500 g butter, from the shopping list into stock."""
    alice = people[ALICE]
    item, = ok(alice.post("/api/shopping-list/items", json={"operation_id": "list", "items": [
        {"name": "Butter", "food_id": BUTTER, "unit": "g", "package_size": "500", "packages": 2}]}))["items"]
    item = ok(alice.post(f"/api/shopping-list/items/{item['id']}/tick", json={
        "operation_id": "tick", "version": item["version"]}))
    bought = first_time(alice, saved, "purchase", "/api/shopping-list/receive", json={
        "operation_id": "receive", "items": [{"id": item["id"], "version": item["version"]}]})
    assert [[each[name] for name in ("name", "package_size", "packages", "received_amount", "received_unit")]
            for each in bought["bought_items"]] == [["Butter", "500", 2, "1000", "g"]]
    assert stock(alice) == {BUTTER: "1000"}


def cook_sauce(people, saved):
    """Cook 1 kg of sauce from 800 g butter for the pasta, and put 600 g of it away. The pasta stays open."""
    alice, sauce, pasta = people[ALICE], saved["sauce"], saved["pasta"]
    session = cook_session(alice, [dish_of(pasta, id="pasta", component_choices=[{
        "path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
        "output_id": sauce["document"]["outputs"][0]["id"], "extra_amount": "600"}])])
    url = f"/api/cook-sessions/{session['id']}"
    batch = next(each["scope_id"] for each in ok(alice.get(url))["snapshot"]["scopes"] if each["batch_id"])
    review = ok(alice.post(url + "/cook-reviews", json={
        "operation_id": "sauce-review", "version": session["version"], "scope_ids": [batch]}))
    made = first_time(alice, saved, "part", url + "/complete", json={
        "operation_id": "sauce-done", "version": session["version"], "review_id": review["id"], "deduct": True, "edits": [],
        "outputs": [{"scope_id": batch, "actual_amount": "1000", "used_amount": "400", "retained_amount": "600",
                     "discarded_amount": "0", "credit": {"food_id": saved["sauce_food"]}}]})
    assert (made["state"], stock(alice)) == ("active", {BUTTER: "200", saved["sauce_food"]: "600"})
    # The recipe changes afterwards. The cook keeps the one that it began with.
    document = {**pasta["document"], "title": "Pasta, more salt"}
    edited = ok(alice.put(f"/api/recipes/{pasta['id']}", json={
        "operation_id": "edit", "base_revision": pasta["revision_id"], "document": document}))
    saved.update(session=session["id"], batch=batch, record=made["cook_record"]["id"], edited=edited["revision_id"])
    saved["shown"] = {url: answer(alice, url) for url in pages(saved)}


def pages(saved):
    recipes = [f"/api/recipes/{saved[name]['id']}" for name in ("sauce", "pasta")]
    return [*recipes, *[url + "/history" for url in recipes], *[f"/api/imports/{each}" for each in saved["imports"]],
            "/api/shopping-list", "/api/stock", "/api/stock/history/" + BUTTER, "/api/stock/history/" + saved["sauce_food"],
            f"/api/cook-sessions/{saved['session']}", "/api/cook-records/meals", f"/api/cook-records/meals/{saved['record']}"]


def check_shown(people, saved):
    """Every page answers as it did when it was saved, the cook with what is left of it."""
    alice = people[ALICE]
    for url, shown in saved["shown"].items():
        assert answer(alice, url) == shown, url
    for each in saved["imports"]:
        assert alice.get(f"/api/imports/{each}/source").content == PAGE
    pasta = {each["id"]: each["document"]["title"] for each in
             ok(alice.get(f"/api/recipes/{saved['pasta']['id']}/history"))["revisions"]}
    assert pasta == {saved["pasta"]["revision_id"]: "Pasta", saved["edited"]: "Pasta, more salt"}
    session = ok(alice.get(f"/api/cook-sessions/{saved['session']}"))
    assert (session["state"], session["cook_records"]) == (
        "active", [{"id": saved["record"], "scope_ids": [saved["batch"]]}])


def finish_pasta(people, saved):
    """Record what is left of the meal: the pasta, with the recipe that it began with."""
    alice, url = people[ALICE], f"/api/cook-sessions/{saved['session']}"
    version = ok(alice.get(url))["version"]
    review = ok(alice.post(url + "/cook-reviews", json={"operation_id": "pasta-review", "version": version}))
    assert [(each["scope_id"], each["title"], each["revision_id"]) for each in review["scopes"]] == [
        ("pasta", "Pasta", saved["pasta"]["revision_id"])]
    made = ok(alice.post(url + "/complete", json={
        "operation_id": "pasta-done", "version": version, "review_id": review["id"], "deduct": True, "edits": []}))
    assert (made["state"], stock(alice)) == ("completed", {BUTTER: "50", saved["sauce_food"]: "600"})


def repeat(people, saved):
    """Send the import, the purchase and the partial meal again, exactly as they were. Each gets its first reply."""
    alice = people[ALICE]
    before = stock(alice)
    for name, request in saved["requests"].items():
        assert ok(send(alice, request)) == request["reply"], name
    assert stock(alice) == before
    assert len(ok(alice.get("/api/imports"))["imports"]) == len(saved["imports"])
    assert len(ok(alice.get("/api/shopping-list"))["bought_items"]) == 1


def refuse_changed(people, saved):
    """The same keys with another request."""
    changed = {
        "import": {**saved["requests"]["import"]["sent"], "content": PAGE.decode() + "<p>More.</p>"},
        "purchase": _with(saved, "purchase", items=[
            {**each, "amount": "1", "unit": "g"} for each in saved["requests"]["purchase"]["sent"]["json"]["items"]]),
        "part": _with(saved, "part", deduct=False)}
    for name, sent in changed.items():
        assert send(people[ALICE], {**saved["requests"][name], "sent": sent}).status_code == 409, name


def _with(saved, name, **fields):
    return {"json": {**saved["requests"][name]["sent"]["json"], **fields}}


def foreign_requests(saved):
    """Reads and writes that name records of Alice's household."""
    imports, recipe = f"/api/imports/{saved['imports'][0]}", f"/api/recipes/{saved['pasta']['id']}"
    session, pasta = f"/api/cook-sessions/{saved['session']}", saved["pasta"]
    diagram = f"/api/engineering-conversions/{saved['diagram']}"
    item = saved["requests"]["purchase"]["sent"]["json"]["items"][0]
    draft_id = saved["requests"]["import"]["reply"]["draft_id"]
    reads = [imports, imports + "/source", imports + "/check", recipe, recipe + "/history", session, diagram,
             f"/api/cook-records/meals/{saved['record']}"]
    return [*(("GET", url, None) for url in reads),
            ("DELETE", imports, {"operation_id": "x"}),
            ("POST", imports + "/approve", {"operation_id": "x", "draft_id": draft_id}),
            ("POST", imports + "/check/cancel", {"job_id": saved["jobs"][0]}),
            ("POST", diagram + "/generate/cancel", {"operation_id": "x", "job_id": saved["jobs"][-1]}),
            ("PUT", recipe, {"operation_id": "x", "base_revision": pasta["revision_id"], "document": pasta["document"]}),
            ("POST", "/api/shopping-list/receive", {"operation_id": "x", "items": [item]}),
            ("POST", session + "/cook-reviews", {"operation_id": "x", "version": 2}),
            ("POST", session + "/complete", saved["requests"]["part"]["sent"]["json"]),
            ("POST", "/api/cook-sessions", {"operation_id": "x", "multiplier": "1", "preview_digest": "0" * 64,
                                            "dishes": [dish_of(pasta, id="mine")]}),
            ("POST", "/api/meals", {"operation_id": "x", "name": "Mine", "multiplier": "1", "dishes": [dish_of(pasta)]})]


def check_apart(people, saved):
    """Bob gets nothing of Alice's household by its IDs, and finds none of it in his own lists."""
    bob = people[BOB]
    for method, url, body in foreign_requests(saved):
        response = bob.request(method, url, **({"json": body} if body else {}))
        assert response.status_code == 404, (method, url, response.status_code, response.text)
        assert not any(word in response.text for word in ("Pasta", "Soup", "Butter")), response.text
    listed = {url: ok(bob.get(url)) for url in ("/api/recipes", "/api/imports", "/api/shopping-list", "/api/stock",
                                                "/api/cook-sessions", "/api/cook-records/meals")}
    assert {url: found[name] for url, found in listed.items() for name in found if isinstance(found[name], list) and found[name]} == {}
    assert ok(bob.get("/api/stock/history/" + BUTTER))["changes"] == []


def cancel_waiting(people, saved):
    """Cancel everything that this file has not sent."""
    for job_id, job in asked_of_ai(people[ALICE], saved).items():
        if job["state"] == "queued":
            cancel(people[ALICE], job, job_id)


def cancel(client, job, job_id):
    ok(client.post(job["cancel"], json={"job_id": job_id, **({"operation_id": "cancel"} if job["diagram"] else {})}))


def delete_first(people, saved):
    """Delete the first import and show all that the app says about it. The page stays for the other one."""
    alice, (first, second) = people[ALICE], saved["imports"]
    print("reply:", json.dumps(ok(alice.request("DELETE", f"/api/imports/{first}", json={"operation_id": "delete"}))))
    print("its check:", alice.get(f"/api/imports/{first}/check").status_code)
    assert alice.get(f"/api/imports/{second}/source").content == PAGE
    saved["imports"] = [second]


def stock(client):
    return {food["id"]: food["balances"][0]["value"] for food in ok(client.get("/api/stock"))["foods"]}


def asked_of_ai(client, saved):
    """What the app says about everything that was asked of the local AI, by job: both checks, then the diagram."""
    found = {}
    for each in saved["imports"]:
        view = ok(client.get(f"/api/imports/{each}/check"))
        found[view["check"]["job_id"]] = {"state": view["check"]["state"], "on": view["configured"], "diagram": False,
                                          "cancel": f"/api/imports/{each}/check/cancel"}
    url = f"/api/engineering-conversions/{saved['diagram']}"
    view = ok(client.get(url))
    found[view["generation"]["job_id"]] = {"state": view["generation"]["state"], "on": view["local"]["configured"],
                                           "diagram": True, "cancel": url + "/generate/cancel"}
    return found


def jobs(path):
    """What a file knows of everything that it sends to the queue, also for an import that is gone. Read-only."""
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute("""
            SELECT * FROM (SELECT id, task, client_key, external_id, state, remote_cancel FROM import_stages ORDER BY rowid)
            UNION ALL SELECT id, task, id, remote_id, state, iif(cancel_requested, 'requested', NULL) FROM owned_jobs
            WHERE owner_kind <> 'import_link'""")]


# --- The tests ------------------------------------------------------------------

class House:
    """One installation with its people, and a worker that only works when the test says so."""

    def __init__(self, instance, path, worker, clock):
        self.path, self.worker, self._clock = path, worker, clock
        self.people = {name: instance.client() for name in (ALICE, CAROL, BOB)}
        self.alice, self.carol, self.bob = self.people.values()

    def sign_in(self):
        for name, client in self.people.items():
            enter(client, name)

    def work(self, ticks=3):
        """Each tick asks the queue one thing, for the checks and for the diagram in turn."""
        for _ in range(ticks):
            self._clock.advance(120)
            self.worker.tick()

    def states(self, saved):
        return [job["state"] for job in asked_of_ai(self.alice, saved).values()]


@pytest.fixture
def opened(queue, clock):
    @contextmanager
    def open_house(path, verification="always"):
        provider = Provider(queue.url, verification=verification)
        with installation(path, inference=provider) as instance:
            yield House(instance, path, Worker(instance.app.state.engine, provider, clock=clock), clock)
    return open_house


@pytest.fixture
def path(tmp_path):
    (tmp_path / "live").mkdir()
    return tmp_path / "live" / "platform.sqlite"


@pytest.fixture
def filled(opened, path):
    """Two checks and a diagram that wait to be sent, and no butter."""
    with opened(path) as house:
        register(house.people)
        yield house, fill(house.people)


@pytest.fixture
def busy(filled, queue):
    """The queue holds all three jobs. Meanwhile the butter was bought, and the sauce cooked and recorded."""
    house, saved = filled
    house.work()
    hold(queue)
    buy(house.people, saved)
    cook_sauce(house.people, saved)
    return house, saved


def hold(queue):
    for job in queue.jobs.values():
        job["status"] = "running"


def release(queue):
    for number, job in enumerate(list(queue.jobs.values())):
        queue.complete(ANSWER if job["body"]["task"] == "source-selection" else UNKNOWN, number)


def keys_in(queue):
    return [body["idempotency_key"] for body in queue.submissions]


def archive(path):
    return Path(create_platform_backup(path, path.parent.parent / "archives")["manifest_path"])


def restored(manifest, folder):
    target = folder / "copy" / "platform.sqlite"
    assert not target.parent.exists()
    return target, stage_restore(manifest, target)


def but_sessions(path):
    return {**dump(path), "sessions": None}


# Busy installation

def test_buying_does_not_wait_for_the_model(filled, queue):
    house, saved = filled
    house.work()
    hold(queue)
    # The worker now asks about a job, and the queue does not answer.
    queue.entered.clear()
    queue.gate = Event()
    asking = Thread(target=house.work, args=(1,))
    asking.start()
    assert queue.entered.wait(10)
    buy(house.people, saved)
    cook_sauce(house.people, saved)
    assert asking.is_alive()
    assert [job["status"] for job in queue.jobs.values()] == ["running"] * 3
    assert house.states(saved) == ["submitted"] * 3
    queue.gate.set()
    asking.join()
    release(queue)
    house.work(6)
    assert house.states(saved) == ["complete"] * 3
    assert stock(house.alice) == {BUTTER: "200", saved["sauce_food"]: "600"}


def test_a_restart_goes_on_with_the_same_job(busy, opened, queue):
    house, saved = busy
    before, known = dump(house.path), jobs(house.path)
    assert {each["external_id"]: each["client_key"] for each in known} == {
        name: job["body"]["idempotency_key"] for name, job in queue.jobs.items()}
    with opened(house.path) as again:
        assert dump(house.path) == before
        again.sign_in()
        check_shown(again.people, saved)
        again.work()
        assert again.states(saved) == ["submitted"] * 3
        release(queue)
        again.work()
        assert again.states(saved) == ["complete"] * 3
    assert jobs(house.path) == [{**each, "state": "complete"} for each in known]
    assert sorted(keys_in(queue)) == sorted(each["client_key"] for each in known)


def test_waiting_work_can_be_told_apart_with_ai_off(filled, opened, queue):
    house, saved = filled
    house.work(1)
    asked = list(queue.requests)
    with opened(house.path, verification="disabled") as off:
        off.sign_in()
        shown = asked_of_ai(off.alice, saved)
        assert {job["on"] for job in shown.values()} == {False}
        assert [job["state"] for job in shown.values()] == ["submitted", "queued", "queued"]
        assert [(each["id"], each["external_id"]) for each in jobs(house.path)] == list(
            zip(shown, ["job-1", None, None], strict=True))
        # A new import is saved without a check, so nothing joins them.
        added = ok(off.alice.post("/api/imports", content=PAGE, headers={
            "X-Operation-Key": "ai-off", "Content-Type": "text/html"}))
        assert ok(off.alice.get(f"/api/imports/{added['id']}/check"))["check"] is None
    assert len(jobs(house.path)) == 3
    assert queue.requests == asked


def delete(client, import_id):
    return ok(client.request("DELETE", f"/api/imports/{import_id}", json={"operation_id": "delete-" + import_id}))


def test_a_deleted_import_claims_no_cancellation(busy, opened, queue):
    house, saved = busy
    first, second = saved["imports"]
    sent = [each["external_id"] for each in jobs(house.path)]

    def cancelled():
        return [(each["state"], each["remote_cancel"], each["external_id"]) for each in jobs(house.path)]

    with opened(house.path, verification="disabled") as off:
        off.sign_in()
        # The reply is about this app's own records. It says nothing about the queue.
        assert delete(off.alice, first) == {
            "deleted_import_id": first, "source_deleted": True, "blob_deleted": False, "remaining_blob_references": 1}
        assert off.alice.get(f"/api/imports/{first}/check").status_code == 404
        # What was here is gone, and what the queue was sent can still be told by its job.
        assert cancelled() == [("cancelled", "requested", sent[0]), ("submitted", None, sent[1]), ("submitted", None, sent[2])]
        assert off.alice.get(f"/api/imports/{second}/source").content == PAGE
        # Deleting the last import of the page removes the page.
        assert delete(off.alice, second)["blob_deleted"] is True
        assert dump(house.path)["source_blobs"] == []
    # With AI on again the worker asks. The queue does not stop a job that runs, so nobody claims that it did.
    house.work(4)
    assert cancelled() == [("cancelled", "unconfirmed", sent[0]), ("cancelled", "unconfirmed", sent[1]),
                           ("submitted", None, sent[2])]
    assert {job["status"] for job in queue.jobs.values()} == {"running"}


def test_a_cancellation_that_the_queue_confirms_reads_differently(filled, queue):
    house, saved = filled
    house.work()
    waiting, running, _ = jobs(house.path)
    queue.jobs[running["external_id"]]["status"] = "running"
    for each in saved["imports"]:
        delete(house.alice, each)
    house.work(4)
    assert [each["remote_cancel"] for each in jobs(house.path)] == ["confirmed", "unconfirmed", None]
    assert queue.jobs[waiting["external_id"]]["status"] == "cancelled"


@pytest.mark.parametrize("dedup, made", [(False, 6), (True, 3)])
def test_a_copy_from_before_sending_can_send_twice(filled, opened, queue, tmp_path, dedup, made):
    house, _ = filled
    queue.dedup = dedup
    target, _ = restored(archive(house.path), tmp_path)
    house.work()
    keys = keys_in(queue)
    assert (len(queue.jobs), len(set(keys))) == (3, 3)
    with opened(target) as copy:
        assert [each["state"] for each in jobs(target)] == ["queued"] * 3
        copy.work()
    # The copy sends the same keys. A queue that ignores them does the work twice.
    assert len(queue.jobs) == made
    assert {job["body"]["idempotency_key"] for job in queue.jobs.values()} == set(keys)


def test_a_copy_sends_nothing_before_it_is_compared(filled, opened, queue, installations):
    house, saved = filled
    manifest = archive(house.path)
    house.work(2)  # After the backup, the first check and the diagram were sent.
    one = installations(queue.url)
    stage_restore(manifest, one.database)
    one.env["STOCKPOT_PLATFORM_INFERENCE_VERIFICATION"] = "disabled"
    asked = list(queue.requests)
    assert one.start().stdout.strip() == DISABLED
    assert one.gone() and queue.requests == asked
    first, second, diagram = jobs(one.database)
    assert [(each["state"], each["external_id"]) for each in (first, second, diagram)] == [("queued", None)] * 3
    # The queue already has two of them. The app cancels those with AI off.
    known = {each["id"] for each in (first, second, diagram) if each["client_key"] in keys_in(queue)}
    assert known == {first["id"], diagram["id"]}
    with opened(one.database, verification="disabled") as copy:
        copy.sign_in()
        for job_id, job in asked_of_ai(copy.alice, saved).items():
            if job_id in known:
                cancel(copy.alice, job, job_id)
    assert queue.requests == asked
    # Only now the worker may start. It sends the one that the queue has never seen.
    del one.env["STOCKPOT_PLATFORM_INFERENCE_VERIFICATION"]
    one.start()
    until(lambda: jobs(one.database)[1]["state"] == "submitted", message="the second check")
    mark = one.beat()
    one.beats_after(mark)  # It looked for more.
    one.beats_after(one.beat())
    one.stop()
    assert keys_in(queue) == [each["client_key"] for each in (first, diagram, second)]
    assert [each["state"] for each in jobs(one.database)] == ["cancelled", "submitted", "cancelled"]


# Staged recovery

def test_a_copy_has_every_record_and_the_open_work(busy, opened, queue, tmp_path):
    house, saved = busy
    manifest = archive(house.path)
    before, content = digest(house.path), but_sessions(house.path)
    target, staged = restored(manifest, tmp_path)
    assert but_sessions(target) == content and dump(target)["sessions"] == []
    written = json.loads(manifest.read_text())
    assert written["observations_count"] == len(dump(target)["observations"]) > 0
    assert staged["table_counts"] == {name: len(rows) for name, rows in dump(house.path).items()}
    # Both imports share one stored page.
    assert (len(dump(target)["import_sources"]), len(dump(target)["source_blobs"])) == (2, 1)
    # Whatever is open still names its job.
    assert {each["external_id"]: each["client_key"] for each in jobs(target)} == {
        name: job["body"]["idempotency_key"] for name, job in queue.jobs.items()}
    with opened(target) as copy:
        copy.sign_in()
        check_shown(copy.people, saved)
        finish_pasta(copy.people, saved)
        sent = len(queue.submissions)
        release(queue)
        copy.work()
        assert copy.states(saved) == ["complete"] * 3
        assert len(queue.submissions) == sent
    assert digest(house.path) == before
    check_shown(house.people, saved)


def flipped(snapshot):
    content = bytearray(snapshot.read_bytes())
    content[len(content) // 2] ^= 0xFF
    snapshot.write_bytes(content)


def cut_short(snapshot):
    snapshot.write_bytes(snapshot.read_bytes()[:-4096])


def without_a_page(snapshot):
    """The file is sound, but a stored page is not what its name says."""
    with closing(sqlite3.connect(snapshot)) as db, db:
        db.execute("UPDATE source_blobs SET compressed = zeroblob(8)")


def vouch(manifest, snapshot):
    """Let the manifest name the changed file, so that only its content can give it away."""
    written = json.loads(manifest.read_text())
    manifest.write_text(json.dumps({**written, "snapshot_sha256": digest(snapshot), "byte_size": snapshot.stat().st_size}))


@pytest.mark.parametrize("spoil, vouched, reason", [
    (flipped, False, "digest/size mismatch"), (cut_short, False, "digest/size mismatch"),
    (without_a_page, True, "blob"), (of_another_version, True, "incompatible")])
def test_a_damaged_or_incompatible_backup_leaves_no_copy(busy, tmp_path, spoil, vouched, reason):
    house, saved = busy
    manifest = archive(house.path)
    before = digest(house.path)
    snapshot = manifest.with_name(json.loads(manifest.read_text())["snapshot_file"])
    spoil(snapshot)
    if vouched:
        vouch(manifest, snapshot)
    with pytest.raises(RestoreError, match=f"(?i){reason}"):
        restored(manifest, tmp_path)
    assert not (tmp_path / "copy").exists()
    assert digest(house.path) == before
    check_shown(house.people, saved)


@pytest.fixture
def copied(busy, opened, tmp_path):
    """The busy installation, restored elsewhere. Nobody has signed in yet."""
    house, saved = busy
    target, _ = restored(archive(house.path), tmp_path)
    with opened(target) as copy:
        yield copy, saved


def test_only_a_new_sign_in_opens_the_copy(busy, copied):
    house, _ = busy
    copy, saved = copied
    before = dump(copy.path)
    asked = [("GET", url, None) for url in saved["shown"]] + [
        (each["method"], each["url"], each["sent"]) for each in saved["requests"].values()]
    for old in (house.alice.headers["Authorization"], None):
        for method, url, sent in asked:
            headers = {**(sent or {}).get("headers", {}), **({"Authorization": old} if old else {})}
            response = copy.alice.request(method, url, **{**(sent or {}), "headers": headers})
            assert response.status_code == 401, (method, url)
    assert dump(copy.path) == before
    check_shown(house.people, saved)  # The old session still opens the running installation.
    copy.sign_in()
    check_shown(copy.people, saved)


def test_repeated_requests_change_nothing_in_the_copy(copied):
    copy, saved = copied
    copy.sign_in()
    before = but_sessions(copy.path)
    repeat(copy.people, saved)
    refuse_changed(copy.people, saved)
    assert but_sessions(copy.path) == before
    assert stock(copy.alice) == {BUTTER: "200", saved["sauce_food"]: "600"}
    # The same once the balance and the cook have moved on.
    finish_pasta(copy.people, saved)
    before = but_sessions(copy.path)
    repeat(copy.people, saved)
    assert but_sessions(copy.path) == before
    assert stock(copy.alice) == {BUTTER: "50", saved["sauce_food"]: "600"}


# Learning and isolation

def learning(client, path, **data):
    return ok(client.post("/api/learning/" + path, json={"operation_id": op(), **data}))


def explain(client, capability, subject, available=()):
    return ok(client.get("/api/learning/explain", params=[
        ("capability", capability), ("subject", subject), *[("available", each) for each in available]]))


def rebuild(client, capability, **rule):
    """Change the rules, work everything out again from the evidence and use the result."""
    version = learning(client, "rules", capability=capability, rule=rule)["version"]
    run = learning(client, "replay", capability=capability, version=version)
    learning(client, "activate", run_id=run["id"])
    assert ok(client.get("/api/learning"))[capability]["active_version"] == version > 1
    return run


@pytest.fixture
def family(opened, path):
    """Two people of one household and a third of another, without any history."""
    with opened(path, verification="disabled") as house:
        register(house.people)
        yield house


def test_learning_abstains_without_evidence(family):
    alice = family.alice
    for capability, subject, available in ((PURCHASE_SIZE, FLOUR_SIZE, ()), (FOOD_CHOICE, "food:onion", ONIONS)):
        found = explain(alice, capability, subject, available)
        assert (found["value"], found["origin"], found["counts"]) == (
            None, "insufficient", {"deliberate": 0, "passive": 0}), found
        run = learning(alice, "replay", capability=capability, version=1)
        assert (run["preferences"], run["score"]["scored"]) == ([], 0)
    assert draft(alice, {}, flour_recipe(alice, {}))["lines"][0]["package_size"] is None


def test_changed_rules_keep_choices_resets_and_families(family, opened, tmp_path):
    alice = family.alice
    # Two bags of 500 g were chosen, and 600 g was set by hand.
    for _ in range(2):
        choose_size(alice, {}, draft(alice, {}, flour_recipe(alice, {})), "500")
    learning(alice, "override", capability=PURCHASE_SIZE, subject=FLOUR_SIZE, value="600")
    # Yellow onions were chosen twice, and then that was forgotten.
    onion = onion_recipe(alice, {})
    for _ in range(2):
        historical_choice(family.path, ALICE, onion, ONIONS[0], ONIONS)
    assert explain(alice, FOOD_CHOICE, "food:onion", ONIONS)["value"] == ONIONS[0]
    learning(alice, "reset", capability=FOOD_CHOICE, subject="food:onion")
    # Two publishers wrote down what a cup weighs. Only the label tells them apart.
    for number, publisher in enumerate(("Publisher A", "Publisher B")):
        ok(alice.post("/api/recipes", json={"operation_id": f"bread-{number}", "document": {"title": "Bread", "ingredients": [
            {"text": "1 cup flour", "interpretation": {"requirements": [{"choices": [{
                "food": "Flour", "amount": {"value": "1", "unit": "cup"},
                "equivalents": [{"value": "120", "unit": "g", "source_family": publisher}]}]}]}}]}}))
    families = ok(alice.get("/api/measurements/candidates"))["candidates"]
    assert sorted(each["family"] for each in families) == ["family:publisher a", "family:publisher b"]

    target, _ = restored(archive(family.path), tmp_path)
    with opened(target, verification="disabled") as copy:
        copy.sign_in()
        alice = copy.alice
        sizes = rebuild(alice, PURCHASE_SIZE, minimum_deliberate=1)
        assert [(each["subject"], each["value"]) for each in sizes["preferences"]] == [(FLOUR_SIZE, "500")]
        found = explain(alice, PURCHASE_SIZE, FLOUR_SIZE)
        assert (found["value"], found["origin"]) == ("600", "manual")
        assert draft(alice, {}, flour_recipe(alice, {}))["lines"][0]["package_size"] == "600"
        onions = rebuild(alice, FOOD_CHOICE, minimum_deliberate=1)
        assert (onions["preferences"], onions["score"]["reset_excluded"]) == ([], 2)
        assert explain(alice, FOOD_CHOICE, "food:onion", ONIONS)["value"] is None
        rebuild(alice, "measurement.estimate", minimum_deliberate=1)
        assert ok(alice.get("/api/measurements/candidates"))["candidates"] == families
        # Without the choice by hand, what the new rules learned takes effect.
        learning(alice, "override", capability=PURCHASE_SIZE, subject=FLOUR_SIZE, value=None)
        found = explain(alice, PURCHASE_SIZE, FLOUR_SIZE)
        assert (found["value"], found["origin"]) == ("500", "learned")


def test_stale_tracking_asks_for_a_count(family, opened, tmp_path):
    def cumin(client, version, action="add", amount="10"):
        return client.post("/api/stock/change", json={
            "operation_id": op(), "food_id": "food:cumin", "action": action, "version": version, "amount": amount,
            "unit": "g", "reason": "Kitchen"})

    alice = family.alice
    for mode in ("quantity", "quantity", None):
        set_tracking(alice, {}, "category", "category:herbs", mode)
    ok(cumin(alice, 0, "recalibrate", "100"))
    # Learning goes off and on, so nobody knows what was used in between.
    for enabled in (False, True):
        learning(alice, "control", capability="stock.tracking", enabled=enabled)
    target, _ = restored(archive(family.path), tmp_path)
    with opened(target, verification="disabled") as copy:
        copy.sign_in()
        balance, = tracking(copy.alice, {}, "food:cumin")["balances"]
        assert balance["stale"]
        refused = cumin(copy.alice, balance["version"])
        assert refused.status_code == 409, refused.text
        assert tracking(copy.alice, {}, "food:cumin")["balances"] == [balance]
        ok(cumin(copy.alice, balance["version"], "recalibrate", "80"))
        balance, = tracking(copy.alice, {}, "food:cumin")["balances"]
        assert (balance["value"], balance["stale"]) == ("80", False)


def test_people_and_households_stay_apart_in_the_copy(busy, opened, tmp_path):
    house, saved = busy
    learning(house.alice, "override", capability=PERSONAL_UNITS, subject="personal.units", value="metric")
    learning(house.alice, "override", capability=FOOD_CHOICE, subject="food:onion", value=ONIONS[1])
    historical_choice(house.path, ALICE, onion_recipe(house.alice, {}), ONIONS[1], ONIONS)
    target, _ = restored(archive(house.path), tmp_path)
    with opened(target) as copy:
        copy.sign_in()

        def defaults(client):
            return (ok(client.get("/api/preferences/display"))["mode"],
                    explain(client, FOOD_CHOICE, "food:onion", ONIONS)["value"],
                    len(ok(client.get("/api/learning/export", params={"capability": FOOD_CHOICE}))["observations"]))

        assert defaults(copy.alice) == ("metric", ONIONS[1], 1)
        # Carol shares the kitchen, but not what Alice likes. Her own choice leaves Alice's alone.
        assert ok(copy.carol.get("/api/stock"))["foods"] == ok(copy.alice.get("/api/stock"))["foods"]
        assert defaults(copy.carol) == defaults(copy.bob) == ("original", None, 0)
        learning(copy.carol, "override", capability=PERSONAL_UNITS, subject="personal.units", value="us")
        assert (defaults(copy.alice)[0], defaults(copy.carol)[0], defaults(copy.bob)[0]) == ("metric", "us", "original")
        before = but_sessions(target)
        check_apart(copy.people, saved)
        assert but_sessions(target) == before
        check_shown(copy.people, saved)


# --- By hand --------------------------------------------------------------------

@contextmanager
def at(address):
    clients = {name: httpx.Client(base_url=address, timeout=30) for name in (ALICE, CAROL, BOB)}
    try:
        yield clients
    finally:
        for client in clients.values():
            client.close()


def stand_in(port):
    """The local queue's stand-in. It reads `hold`, `release` and `show` from stdin and ends with it."""
    with closing(FakeQueue(port=port)) as fake:
        print("listening on", fake.url, flush=True)
        for command in map(str.strip, sys.stdin):
            if command in ("hold", "release"):
                {"hold": hold, "release": release}[command](fake)
            for name, job in fake.jobs.items():
                print(command, name, job["status"], job["body"]["idempotency_key"], flush=True)
            print(command, "done:", len(fake.jobs), "jobs", flush=True)


def main():
    parser = argparse.ArgumentParser(description="One step of the recovery rehearsal, against an isolated installation.")
    steps = {"buy": buy, "cook": cook_sauce, "read": check_shown, "repeat": repeat, "finish": finish_pasta,
             "apart": check_apart, "cancel": cancel_waiting, "delete": delete_first}
    parser.add_argument("step", choices=["queue", "fill", "jobs", *steps])
    parser.add_argument("--address", help="of the app")
    parser.add_argument("--saved", type=Path, help="where the steps keep what they saved")
    parser.add_argument("--database", type=Path, help="for jobs. It is only read")
    parser.add_argument("--port", type=int, help="for queue")
    asked = parser.parse_args()
    needed = {"queue": ["port"], "jobs": ["database"]}.get(asked.step, ["address", "saved"])
    if missing := [name for name in needed if not getattr(asked, name)]:
        parser.error(f"{asked.step} needs --{missing[0]}")
    if asked.step == "queue":
        stand_in(asked.port)
        return 0
    if asked.step == "jobs":
        for each in jobs(asked.database):
            print(each["client_key"], each["task"], each["state"], each["external_id"], each["remote_cancel"])
        return 0
    with at(asked.address) as people:
        if asked.step == "fill":
            register(people)
            saved = fill(people)
        else:
            saved = json.loads(asked.saved.read_text())
            for name, client in people.items():
                enter(client, name)
            steps[asked.step](people, saved)
        asked.saved.write_text(json.dumps(saved, indent=1))
        print(f"{asked.step}: done. In stock:", json.dumps(stock(people[ALICE])))
        for job in asked_of_ai(people[ALICE], saved).values():
            print("diagram:" if job["diagram"] else "import check:", job["state"] + ",", "AI on" if job["on"] else "AI off")
    return 0


if __name__ == "__main__":
    sys.exit(main())
