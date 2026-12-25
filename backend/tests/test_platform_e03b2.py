"""E03B2: ask the local queue to read one stored page, and accept its reading decision by decision.

Behavior is driven over HTTP and through `Worker.tick` with the fake loopback queue and a fake clock.
SQL is used only to read what was stored. The page and its spans are the worked page of the ticket.
"""
import base64
from copy import deepcopy
from dataclasses import replace
import hashlib
import io
import json
from pathlib import Path

from PIL import Image
import pytest
from sqlalchemy import text

from platform_app import image_source, page_reading, queue_client, recognition_benchmark, recognition_jobs
from platform_app.database import read_transaction, write_transaction
from platform_app.evaluation import _block_network
from platform_app.ingredient_parser import interpret
from platform_app.owner_work import HANDLERS, Invalid, OwnerWork
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, queue
from tests.disputed_page import ACCEPTED, DECISIONS, EDGES, PAGE, box, page, span
from tests.test_platform_e03b1 import approve, edit, remove, stored, transcript, upload

URL = "/api/image-sources"
CORPUS = Path(__file__).parent / "fixtures/recognition_e03b2.json"
IMAGES = "STOCKPOT_PLATFORM_INFERENCE_IMAGES"
TYPED = "Lemon cake\nIngredients\n1 lemon\nSteps\nMix"
UNKNOWN = {"decision": "unknown"}


def check(answer):
    return page_reading.read(json.dumps(answer))


class Bench:
    """One household with a queue that takes pictures, and a worker over the fake queue."""

    def __init__(self, platform, queue, clock):
        self.platform, self.queue, self.clock = platform, queue, clock
        self.engine = platform.app.state.engine
        self.alice = platform.register("alice")
        self.keys = 0

    def key(self):
        self.keys += 1
        return f"key-{self.keys}"

    def rows(self, sql, **params):
        with read_transaction(self.engine) as connection:
            return [dict(row) for row in connection.execute(text(sql), params).mappings()]

    def count(self, table):
        return self.rows(f"SELECT count(*) AS n FROM {table}")[0]["n"]

    def jobs(self):
        return self.rows("SELECT * FROM owned_jobs ORDER BY rowid")

    def events(self):
        return [json.loads(row["envelope"])["action"] for row in
                self.rows("SELECT envelope FROM observations ORDER BY rowid")]

    def everything(self):
        names = [row["name"] for row in self.rows(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'")]
        return {name: self.rows(f'SELECT * FROM "{name}"') for name in names}

    def image(self, typed=None, **options):
        source = upload(self.alice, key=self.key(), **options)
        if typed:
            assert self.edit(source, typed, 1).status_code == 200
        return source

    def edit(self, source, words, version, client=None):
        return edit(client or self.alice, source, words, version, key=self.key())

    def view(self, source, client=None):
        response = (client or self.alice).get(f"{URL}/{source['id']}")
        assert response.status_code == 200, response.text
        return response.json()

    def text(self, source):
        saved = transcript(self.alice, source)
        return saved["version"], saved["text"]

    def post(self, source, action, body, client=None):
        return (client or self.alice).post(f"{URL}/{source['id']}/{action}", json=body)

    def recognize(self, source, version=None, key=None, client=None):
        version = version or self.view(source)["version"]
        return self.post(source, "recognize", {"operation_id": key or self.key(), "version": version}, client)

    def ask(self, source):
        response = self.recognize(source)
        assert response.status_code == 200, response.text
        return response.json()["job_id"]

    def cancel(self, source, job_id=None, key=None, client=None):
        return self.post(source, "recognize/cancel", {
            "operation_id": key or self.key(), "job_id": job_id or self.view(source)["recognition"]["job_id"]}, client)

    def accept(self, source, decisions=DECISIONS, version=None, job_id=None, key=None, client=None):
        view = self.view(source)
        return self.post(source, "recognize/accept", {
            "operation_id": key or self.key(), "version": version or view["version"],
            "job_id": job_id or view["recognition"]["job_id"], "decisions": decisions}, client)

    def worker(self, images=True, **provider):
        return Worker(self.engine, Provider(self.queue.url, images=images, **provider), clock=self.clock)

    def tick(self, worker=None):
        self.clock.advance(120)
        return (worker or self.worker()).tick()

    def submit(self):
        self.tick()
        assert self.queue.requests[-1][0] == "POST"

    def answer(self, content):
        self.queue.complete(content)
        self.tick()

    def read(self, source, content=None):
        """Ask, send and answer. Returns the image as it is now."""
        self.ask(source)
        self.submit()
        self.answer(content or page())
        return self.view(source)


@pytest.fixture
def bench(tmp_path, queue, clock):
    with fixtures.installation(tmp_path / "platform.sqlite", Provider(queue.url, images=True)) as platform:
        yield Bench(platform, queue, clock)


def household(bench, name="carol"):
    """A second user in Alice's household."""
    client = bench.platform.register(name)
    with write_transaction(bench.engine) as connection:
        connection.execute(text("""UPDATE users SET household_id = (SELECT household_id FROM users
            WHERE username = 'alice') WHERE username = :name"""), {"name": name})
    return client


# What is sent, and when nothing is


def test_request_sends_only_the_picture(bench):
    source = bench.image(TYPED, attribution="Grandma's cards", origin="https://example.com/cake")
    bench.ask(source)
    bench.submit()
    body, = bench.queue.submissions
    system, user = body["payload"]["messages"]
    assert (body["task"], system) == ("image-recognition", {"role": "system", "content": page_reading.PROMPT})
    part, = user["content"]
    kind, data = part["image_url"]["url"].split(";base64,")
    assert (part["type"], kind) == ("image_url", "data:image/png")
    assert base64.b64decode(data) == stored(bench.alice, source)
    said = json.dumps(body)
    assert not any(word in said for word in ("Lemon cake", "Grandma", "example.com"))

    bench.answer(page(span(region=(0.9, 0.2, 1.1, 0.23))))
    bench.ask(source)
    bench.submit()
    again = bench.queue.submissions[-1]["payload"]["messages"]
    assert again[:2] == [system, user]
    assert again[2:] == [{"role": "user", "content": "The last answer was rejected: The region of span 1 reaches "
                                                     "outside the page."}]


def test_view_names_the_destination_before_a_request(bench):
    view = bench.view(bench.image())
    assert view["recognition"] is None
    assert view["local"] == {"configured": True, "images": True, "destination": bench.queue.url, "reason": None,
                             "can_recognize": True, "worker": view["local"]["worker"]}
    assert view["local"]["worker"]["alive"] is False
    assert bench.queue.requests == []


@pytest.mark.parametrize("verification, images, reason", [
    (None, None, "Local AI is not configured"),
    ("disabled", False, "Local AI checks are turned off"),
    ("disabled", True, "Local AI checks are turned off"),
    ("always", False, "The local queue is set up for text only"),
    ("uncertain", False, "The local queue is set up for text only"),
    ("always", True, None),
    ("uncertain", True, None)])
def test_settings_table(tmp_path, queue, verification, images, reason):
    provider = verification and Provider(queue.url, verification=verification, images=images)
    with fixtures.installation(tmp_path / "platform.sqlite", provider) as platform:
        bench = Bench(platform, queue, None)
        source = bench.image()
        local = bench.view(source)["local"]
        assert (local["reason"], local["can_recognize"]) == (reason, reason is None)
        response = bench.recognize(source)
        if reason is None:
            assert response.status_code == 200 and bench.count("owned_jobs") == 1
            return
        assert response.status_code == 409
        assert response.json()["detail"] == {"code": "blocked", "message": reason}
        assert bench.count("owned_jobs") == 0
        asked = bench.post(source, "availability", {}).json()
        assert (asked["available"], asked["message"], queue.requests) == (False, reason, [])


def test_manual_path_without_a_provider(tmp_path):
    with fixtures.installation(tmp_path / "platform.sqlite") as platform:
        alice = platform.register()
        source = upload(alice)
        assert alice.get(f"{URL}/{source['id']}").json()["local"]["destination"] is None
        assert edit(alice, source, TYPED, 1).status_code == 200
        assert approve(alice, source, 2).status_code == 200


def test_unreachable_queue_gets_nothing(bench):
    source = bench.image()
    bench.ask(source)
    gone = Worker(bench.engine, Provider("http://127.0.0.1:9", images=True), clock=bench.clock)
    bench.tick(gone)
    view = bench.view(source)["recognition"]
    assert (view["state"], view["problem"], view["done"]) == ("queued", "queue_unreachable", False)
    assert bench.queue.submissions == [] and bench.jobs()[0]["calls"] == 0
    assert bench.edit(source, TYPED, 1).status_code == 200
    assert approve(bench.alice, source, 2).status_code == 200


def test_availability_asks_one_question(bench):
    source = bench.image()
    bench.queue.health = (200, {"status": "ok", "state": "coding"})
    asked = bench.post(source, "availability", {}).json()
    assert asked == {"destination": bench.queue.url, "available": True,
                     "message": queue_client.READY}
    assert "picture" not in asked["message"]
    assert bench.queue.requests == [("GET", "/health")]


def test_images_turned_off_after_queueing(bench):
    source = bench.image()
    bench.ask(source)
    bench.tick(bench.worker(images=False))
    view = bench.view(source)["recognition"]
    assert (view["state"], view["problem"]) == ("failed", "refused")
    assert view["reason"] == "The local queue is set up for text only"
    assert bench.queue.requests == [] and bench.jobs()[0]["calls"] == 0


def test_text_only_worker_still_polls_a_sent_page(bench):
    """Asking for an answer sends no picture."""
    source = bench.image()
    bench.ask(source)
    bench.submit()
    bench.queue.complete(page())
    bench.tick(bench.worker(images=False))
    assert bench.view(source)["recognition"]["outcome"] == "read"


def test_image_setting_values(monkeypatch):
    monkeypatch.setenv("STOCKPOT_PLATFORM_INFERENCE_URL", "http://127.0.0.1:9")
    for value, images in ((None, False), ("", False), ("off", False), ("on", True)):
        monkeypatch.delenv(IMAGES, raising=False)
        if value is not None:
            monkeypatch.setenv(IMAGES, value)
        assert queue_client.from_environment().images is images
    for value in ("yes", "ON", "1", "true"):
        monkeypatch.setenv(IMAGES, value)
        with pytest.raises(ValueError, match=IMAGES):
            queue_client.from_environment()


def test_only_loopback_destinations_exist():
    for url in ("https://127.0.0.1", "http://192.168.1.4:8080", "https://api.example.com", "http://example.com"):
        with pytest.raises(ValueError, match="loopback"):
            Provider(url, images=True)


def test_byte_limit(bench, monkeypatch):
    """The limit counts the stored copy. Two copies of exact sizes stand in for photos that large."""
    limit = 10_485_760
    assert recognition_jobs.MAX_SENT_BYTES == limit
    sanitize = image_source.sanitize
    for size, allowed in ((limit, True), (limit + 1, False)):
        def grown(raw, media_type, size=size):
            copy = sanitize(raw, media_type)
            data = copy.data + bytes(size - len(copy.data))
            return replace(copy, data=data, digest=hashlib.sha256(data).hexdigest())
        monkeypatch.setattr(image_source, "sanitize", grown)
        source = bench.image()
        assert bench.view(source)["byte_size"] == size
        response = bench.recognize(source)
        assert response.status_code == (200 if allowed else 409), response.text
    assert "10 MiB (10,485,760 bytes)" in response.json()["detail"]["message"]
    assert bench.view(source)["local"]["reason"] == response.json()["detail"]["message"]
    assert bench.count("owned_jobs") == 1
    bench.submit()
    sent = bench.queue.submissions[0]["payload"]["messages"][1]["content"][0]["image_url"]["url"]
    assert len(base64.b64decode(sent.partition(",")[2])) == limit


def test_job_rows_hold_no_page(bench):
    source = bench.image(TYPED, attribution="Grandma's cards")
    bench.ask(source)
    picture = base64.b64encode(stored(bench.alice, source)).decode()
    for step in (lambda: None, bench.submit, lambda: bench.answer(page())):
        step()
        said = json.dumps(bench.jobs())
        assert not any(words in said for words in (picture[:60], "1 lemon", "Grandma"))
    frozen = json.loads(bench.jobs()[0]["frozen_input"])
    assert frozen.keys() == {"source_id", "image_digest", "version", "actor", "versions"}


def test_request_freezes_versions(bench):
    source = bench.image(TYPED)
    view = bench.read(source)
    seen = view["recognition"]
    assert (seen["input_version"], seen["image_digest"], seen["attempt"]) == (2, view["digest"], 1)
    assert seen["versions"] == {"workflow": "image-recognition/1", "prompt": "1", "schema": "1", "validator": "1"}
    assert seen["requested"] == {"model_policy": "default", "priority": 0}
    assert seen["execution"]["executed_model"] is None


def test_a_retry_names_the_versions_that_read_it(bench, monkeypatch):
    source = bench.image()
    bench.read(source, UNKNOWN)
    monkeypatch.setattr(page_reading, "VERSIONS", {**page_reading.VERSIONS, "prompt": "2"})
    assert bench.read(source)["recognition"]["versions"]["prompt"] == "2"


# Ownership, retries and concurrent requests


def test_ownership(bench):
    source, other = bench.image(), bench.image()
    view = bench.read(source)
    bench.read(other, page(span(reading="Bread")))
    bob, guest = bench.platform.register("bob"), bench.platform.client()
    job = view["recognition"]["job_id"]
    calls = [("recognize", {"operation_id": "x", "version": 1}),
             ("recognize/cancel", {"operation_id": "x", "job_id": job}),
             ("recognize/accept", {"operation_id": "x", "version": 1, "job_id": job, "decisions": DECISIONS}),
             ("availability", {})]
    before, asked = bench.everything(), list(bench.queue.requests)
    for action, body in calls:
        for client, status in ((guest, 401), (bob, 404)):
            response = bench.post(source, action, body, client)
            assert response.status_code == status, (action, response.text)
            assert not any(secret in response.text for secret in (view["digest"], "Lemon", "½", job))
    assert bob.get(f"{URL}/{source['id']}").status_code == 404
    for action, extra in (("recognize/cancel", {}), ("recognize/accept", {"version": 1, "decisions": []})):
        body = {"operation_id": "x", "job_id": bench.view(other)["recognition"]["job_id"], **extra}
        response = bench.post(source, action, body)
        assert response.status_code == 404 and "Bread" not in response.text
    assert (bench.everything(), bench.queue.requests) == (before, asked)


def test_member_who_left_is_not_served(bench):
    """The worker checks the person who asked again before it sends their household's page."""
    source = bench.image()
    carol = household(bench)
    assert bench.recognize(source, client=carol).status_code == 200
    with write_transaction(bench.engine) as connection:
        connection.execute(text("""UPDATE users SET household_id = (SELECT id FROM households WHERE id NOT IN
            (SELECT household_id FROM users)) WHERE username = 'carol'"""))
    bench.tick()
    view = bench.view(source)["recognition"]
    assert (view["state"], view["problem"], bench.queue.submissions) == ("failed", "refused", [])


def test_replays_return_the_first_job(bench):
    source = bench.image()
    first = bench.recognize(source, version=1, key="ask")
    assert first.json() == {"id": source["id"], "version": 1, "job_id": bench.jobs()[0]["id"]}
    assert bench.recognize(source, version=1, key="ask").json() == first.json()
    bench.submit()
    stopped = bench.cancel(source, key="stop")
    assert bench.cancel(source, key="stop").json() == stopped.json() == first.json()
    bench.tick()
    source = bench.image()
    bench.read(source)
    job = bench.view(source)["recognition"]["job_id"]
    done = bench.accept(source, version=1, job_id=job, key="take")
    assert done.json() == {"id": source["id"], "version": 2, "job_id": job}
    assert bench.edit(source, TYPED, 2).status_code == 200
    assert approve(bench.alice, source, 3).status_code == 200
    before = bench.everything()
    assert bench.accept(source, version=1, job_id=job, key="take").json() == done.json()
    assert bench.recognize(source, version=1, key="ask").status_code == 409  # The key names the first image.
    assert bench.everything() == before
    for response in (bench.accept(source, version=2, job_id=job, key="take"),
                     bench.accept(source, DECISIONS[:3], version=1, job_id=job, key="take"),
                     bench.accept(source, version=1, job_id="other", key="take")):
        assert (response.status_code, response.json()["detail"]["code"]) == (409, "key_reused")
    assert bench.everything() == before


def test_one_request_at_a_time(bench):
    source = bench.image()
    bench.ask(source)
    for step in (lambda: None, bench.submit):
        step()
        response = bench.recognize(source)
        assert (response.status_code, response.json()["detail"]["message"]) == (409, "A request is already running.")
    assert bench.cancel(source).status_code == 200
    assert bench.recognize(source).json()["detail"]["message"] == "The last request is still stopping."
    assert bench.count("owned_jobs") == 1


def test_three_retries(bench):
    source = bench.image()
    for left in (3, 2, 1, 0):
        view = bench.read(source, "not json")
        assert (view["recognition"]["problem"], view["recognition"]["retries_left"]) == ("invalid_result", left)
    assert view["local"]["reason"] == "This image has used its 3 retries."
    assert bench.recognize(source).status_code == 409
    assert bench.edit(source, TYPED, 1).status_code == 200  # Typing never depends on it.


def test_concurrent_writes(bench):
    source, phone = bench.image(), bench.platform.login("alice")
    pair = fixtures.race_writes(bench.engine, *(
        lambda client=client: bench.post(source, "recognize", {"operation_id": "ask", "version": 1}, client)
        for client in (bench.alice, phone)))
    assert [r.status_code for r in pair] == [200, 200] and pair[0].json() == pair[1].json()
    assert bench.count("owned_jobs") == 1
    bench.submit()
    bench.answer(page())
    body = {"operation_id": "take", "version": 1, "job_id": pair[0].json()["job_id"], "decisions": DECISIONS}
    pair = fixtures.race_writes(bench.engine, *(
        lambda client=client: bench.post(source, "recognize/accept", body, client) for client in (bench.alice, phone)))
    assert [r.json()["version"] for r in pair] == [2, 2]
    assert bench.text(source) == (2, ACCEPTED)
    assert bench.events() == ["image.captured", "image.recognition_requested", "image.recognition_accepted"]
    assert len(bench.rows("SELECT * FROM operations WHERE operation_id IN ('ask', 'take')")) == 2


# Races with edits, approval, cancellation and restarts


def test_edit_races(bench):
    source = bench.image()
    bench.ask(source)
    assert bench.edit(source, TYPED, 1).status_code == 200
    bench.tick()
    assert (bench.view(source)["recognition"]["state"], bench.queue.requests) == ("superseded", [])

    job = bench.ask(source)
    view = bench.view(source)
    assert (view["recognition"]["input_version"], view["recognition"]["image_digest"]) == (2, view["digest"])
    bench.submit()
    assert bench.edit(source, TYPED + " well", 2).status_code == 200
    bench.answer(page())
    seen = bench.view(source)["recognition"]
    assert (seen["job_id"], seen["state"], seen["problem"], seen["reading"]) == (job, "superseded", "owner_changed", None)
    assert bench.text(source) == (3, TYPED + " well")
    assert bench.accept(source).json()["detail"]["message"] == "This request has no reading to accept."


def test_new_request_replaces_one_for_older_text(bench):
    source = bench.image()
    first = bench.ask(source)
    bench.submit()
    assert bench.edit(source, TYPED, 1).status_code == 200
    second = bench.ask(source)
    assert second != first
    bench.queue.complete(page(span(reading="Old answer")), 0)
    bench.tick()
    states = {job["id"]: (job["state"], job["result"]) for job in bench.jobs()}
    assert states[first] == ("cancelled", None)
    bench.tick()
    bench.answer(page())
    assert bench.view(source)["recognition"]["job_id"] == second
    assert bench.view(source)["recognition"]["reading"]["spans"][0]["reading"] == "Lemon cake"
    assert bench.text(source) == (2, TYPED)


def test_saving_the_same_text_keeps_the_answer(bench):
    source = bench.image(TYPED)
    bench.ask(source)
    bench.submit()
    assert bench.edit(source, TYPED, 2).json()["version"] == 2
    bench.answer(page())
    assert bench.view(source)["recognition"]["outcome"] == "read"


def test_approval_races(bench):
    queued, sent = bench.image(TYPED), bench.image(TYPED)
    bench.ask(queued)
    assert approve(bench.alice, queued, 2, key="a1").status_code == 200
    assert bench.view(queued)["recognition"]["state"] == "cancelled"
    bench.tick()
    assert [body["task"] for body in bench.queue.submissions] == ["graph-conversion"]  # Its diagram (B05).

    bench.ask(sent)
    bench.submit()
    saved = approve(bench.alice, sent, 2, key="a2").json()
    assert bench.view(sent)["recognition"]["cancelling"] is True
    recipe = bench.alice.get("/api/recipes/" + saved["recipe_id"]).json()
    bench.answer(page())
    for _ in bench.queue.submissions:  # A tick handles one job, and the diagram's may come first.
        bench.tick()
    view = bench.view(sent)
    assert (view["recognition"]["state"], view["recognition"]["reading"]) == ("cancelled", None)
    assert bench.text(sent) == (2, TYPED)
    assert bench.alice.get("/api/recipes/" + saved["recipe_id"]).json() == recipe
    assert view["local"]["reason"] == "This image is already approved."
    assert bench.recognize(sent).json()["detail"]["message"] == "This image is already approved."


def test_failed_approval_keeps_the_request(bench):
    """The stop belongs to the approval, so it is undone with it."""
    source = bench.image(TYPED)
    bench.ask(source)
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        approve(bench.alice, source, 2)
    assert bench.view(source)["recognition"]["state"] == "queued"


def test_accept_after_approval_is_refused(bench):
    source = bench.image(TYPED)
    bench.read(source)
    assert approve(bench.alice, source, 2).status_code == 200
    response = bench.accept(source)
    assert (response.status_code, response.json()["detail"]["message"]) == (409, "This image is already approved.")
    assert bench.text(source) == (2, TYPED)
    assert bench.view(source)["recognition"]["reading"]["accepted_version"] is None


@pytest.mark.parametrize("late", [False, True])
def test_cancel_after_submission(bench, late):
    source = bench.image(TYPED)
    bench.ask(source)
    bench.submit()
    assert bench.cancel(source).status_code == 200
    assert bench.view(source)["recognition"]["cancelling"] is True
    if late:
        bench.queue.complete(page())
    bench.tick()
    seen = bench.view(source)["recognition"]
    assert (seen["state"], seen["reading"], seen["done"]) == ("cancelled", None, True)
    assert bench.text(source) == (2, TYPED)
    assert bench.cancel(source).json()["detail"]["message"] == "There is no running request to cancel."
    assert bench.accept(source).status_code == 409


def test_answer_that_arrives_while_cancelling(bench):
    """The worker holds the answer when the cancel commits."""
    source = bench.image(TYPED)
    bench.ask(source)
    bench.submit()
    bench.queue.complete(page())
    owner = OwnerWork(bench.engine, Provider(bench.queue.url, images=True), bench.clock, HANDLERS)
    judge = owner._judge

    def cancel_first(job, view):
        assert bench.cancel(source).status_code == 200
        return judge(job, view)
    owner._judge = cancel_first
    bench.tick(owner)
    seen = bench.view(source)["recognition"]
    assert (seen["state"], seen["problem"], seen["reading"]) == ("cancelled", "finished_after_cancel", None)
    assert bench.text(source) == (2, TYPED)


def test_uncertain_submission_keeps_one_job(bench):
    source = bench.image()
    bench.ask(source)
    bench.queue.lose_acknowledgement = True
    bench.tick()
    assert bench.view(source)["recognition"]["state"] == "uncertain"
    bench.queue.lose_acknowledgement = False
    bench.ask(source)
    bench.tick()
    job, = bench.jobs()
    assert (job["state"], job["attempt"], job["calls"]) == ("submitted", 1, 2)
    assert {body["idempotency_key"] for body in bench.queue.submissions} == {job["id"]}
    assert len(bench.queue.submissions) == 2


def test_worker_lost_while_sending(bench, monkeypatch):
    source = bench.image()
    bench.ask(source)
    job = bench.jobs()[0]["id"]

    class Lost(BaseException):
        pass

    def die(*_):
        raise Lost
    with monkeypatch.context() as patch, pytest.raises(Lost):
        patch.setattr(queue_client, "submit", die)
        bench.tick()
    assert bench.view(source)["recognition"]["state"] == "sending"
    bench.tick()
    assert (bench.view(source)["recognition"]["state"], bench.queue.requests) == ("uncertain", [])
    assert bench.ask(source) == job
    bench.submit()
    assert bench.queue.submissions[0]["idempotency_key"] == job and bench.count("owned_jobs") == 1


def test_reading_accepted_at_a_later_version(bench):
    source = bench.image(TYPED)
    bench.read(source)
    assert bench.edit(source, TYPED + " well", 2).status_code == 200
    stale = bench.accept(source, version=2)
    assert stale.status_code == 409
    assert stale.json()["detail"] == {"code": "transcript_changed", "version": 3,
                                      "message": "This transcript changed elsewhere."}
    assert bench.text(source) == (3, TYPED + " well")
    assert bench.accept(source, version=3).json()["version"] == 4
    assert bench.text(source) == (4, ACCEPTED)


def test_old_version_request_is_refused(bench):
    source = bench.image(TYPED)
    response = bench.recognize(source, version=1)
    assert (response.status_code, response.json()["detail"]["code"], response.json()["detail"]["version"]) == (
        409, "transcript_changed", 2)
    assert bench.count("owned_jobs") == 0


def test_newer_request_replaces_a_reading(bench):
    source = bench.image()
    old = bench.read(source)["recognition"]["job_id"]
    new = bench.ask(source)
    response = bench.accept(source, job_id=old)
    assert response.status_code == 409
    assert (response.json()["detail"]["code"], response.json()["detail"]["current_job_id"]) == (
        "recognition_changed", new)
    assert bench.view(source)["recognition"]["reading"] is None and bench.text(source) == (1, "")


def test_removal_stops_and_forgets(bench):
    queued, sent, answered = (bench.image() for _ in range(3))
    bench.read(answered)
    assert bench.accept(answered).status_code == 200
    bench.ask(sent)
    bench.submit()
    bench.ask(queued)
    submitted = len(bench.queue.submissions)
    for number, (source, version) in enumerate(((queued, 1), (sent, 1), (answered, 2))):
        assert remove(bench.alice, source, version, key=f"remove-{number}").status_code == 200
    assert bench.count("image_reading_decisions") == 0
    left, = bench.jobs()
    assert (left["owner_id"], left["frozen_input"], left["cancel_requested"], left["result"]) == (sent["id"], "", 1, None)
    bench.answer(page())
    left, = bench.jobs()
    assert (left["state"], left["result"]) == ("cancelled", None)
    assert len(bench.queue.submissions) == submitted
    assert bench.post(sent, "recognize/accept", {"operation_id": "x", "version": 1, "job_id": left["id"],
                                                 "decisions": []}).status_code == 404


def test_reading_stays_until_removal(bench):
    source = bench.image()
    before = stored(bench.alice, source)
    bench.read(source)
    assert bench.accept(source).status_code == 200
    reading = bench.view(source)["recognition"]["reading"]
    assert reading["accepted_version"] == 2
    assert approve(bench.alice, source, 2).status_code == 200
    assert bench.view(source)["recognition"]["reading"] == reading
    assert stored(bench.alice, source) == before


# Regions, answers and decisions


@pytest.mark.parametrize("region, accepted", [
    ((0.10, 0.20, 0.15, 0.23), True),
    ((0, 0, 1, 0.05), True),
    ((0.90, 0.20, 1.1, 0.23), False),
    ((-0.01, 0.20, 0.15, 0.23), False),
    ((0.40, 0.20, 0.40, 0.23), False),
    ((0.10, 0.23, 0.15, 0.20), False),
    (("0.1", 0.20, 0.15, 0.23), False),
    ((True, 0.20, 0.15, 0.23), False),
    ((None, 0.20, 0.15, 0.23), False),
    ({"left": 0.1, "top": 0.2, "right": 0.3}, False)])
def test_region_table(region, accepted):
    answer = page(span(), span(2, region))
    if accepted:
        assert check(answer)["spans"][1]["region"] == box(*region)
    else:
        with pytest.raises(Invalid):
            check(answer)


def test_huge_and_unreal_regions_are_rejected():
    for number in ("1e999", "NaN", "Infinity"):
        answer = json.dumps(page(span())).replace('"right": 0.5', f'"right": {number}')
        with pytest.raises(Invalid):
            page_reading.read(answer)


def test_a_rejected_region_rejects_the_whole_answer(bench):
    source = bench.image(TYPED)
    view = bench.read(source, page(span(), span(2, (0.9, 0.2, 1.1, 0.23))))
    seen = view["recognition"]
    assert (seen["state"], seen["problem"], seen["reading"]) == ("failed", "invalid_result", None)
    assert seen["reason"] == "The region of span 2 reaches outside the page."
    assert bench.text(source) == (2, TYPED)


@pytest.mark.parametrize("lines, accepted", [
    ((1, 1, 2, 3, 3), True), ((1,), True), ((2,), False), ((0,), False), ((1, 3), False), ((1, 2, 1), False),
    ((1, True), False), ((1.0,), False), ((None,), False)])
def test_line_order(lines, accepted):
    answer = page(*(span(line) for line in lines))
    if accepted:
        assert [item["line"] for item in check(answer)["spans"]] == list(lines)
    else:
        with pytest.raises(Invalid):
            check(answer)


INVALID = {
    "words": "Lemon cake", "empty": "", "a list": [], "null": None, "no decision": {"spans": [span()]},
    "other decision": {"decision": "maybe", "spans": [span()]}, "no spans": page() | {"spans": []},
    "spans not a list": page() | {"spans": {}}, "extra field": page() | {"title": "Cake"},
    "unknown with spans": {"decision": "unknown", "spans": [span()]},
    "span not an object": page("Soup"), "extra span field": page(span(confidence=0.9)),
    "other kind": page(span(kind="photo")), "kind is a list": page(span(kind=[])),
    "uncertain is a word": page(span(uncertain="no")), "blank reading": page(span(reading="  ")),
    "two lines": page(span(reading="Lemon\ncake")), "control character": page(span(reading="Lemon\u0007")),
    "number reading": page(span(reading=12)), "long reading": page(span(reading="x" * 2001)),
    "too many spans": page(*(span(region=(0, 0, 1, 1), reading="x") for _ in range(501)))}


@pytest.mark.parametrize("name", INVALID)
def test_invalid_answers(name):
    answer = INVALID[name]
    with pytest.raises(Invalid):
        page_reading.read(answer if isinstance(answer, str) else json.dumps(answer))


def test_malformed_answer_keeps_the_text(bench):
    source = bench.image(TYPED)
    view = bench.read(source, "Here is your recipe: 1 cup sugar")
    assert (view["recognition"]["problem"], view["recognition"]["reading"]) == ("invalid_result", None)
    assert bench.text(source) == (2, TYPED)
    assert view["local"]["can_recognize"] is True


def test_abstention(bench):
    source = bench.image(TYPED)
    view = bench.read(source, UNKNOWN)
    seen = view["recognition"]
    assert (seen["state"], seen["outcome"], seen["problem"], seen["reading"]) == ("complete", "abstained", None, None)
    assert bench.text(source) == (2, TYPED)
    assert bench.accept(source).json()["detail"]["message"] == "This request has no reading to accept."


@pytest.mark.parametrize("kind, reading, uncertain, needed", [
    ("amount", "½", False, True), ("time", "a while", False, True), ("allocation", "the rest", False, True),
    ("text", None, False, True), ("text", "Lemon cake", True, True), ("text", "Lemon cake", False, False),
    ("text", "cup sugar", False, False), ("text", "Add the lemon at once", False, False),
    ("text", "a bowl", False, False),
    *(("text", words, False, True) for words in (
        "Heat to 180 C", "½ cup", "⅔", "1⁄2 cup", "½", "٣ cups", "Ⅻ", "two eggs", "Twelve rolls", "half the sugar",
        "a quarter turn", "one third", "a dozen eggs", "one-half cup", "Bake an hour", "a cup sugar", "A pinch of salt",
        "thirty minutes", "a couple of eggs", "a few leaves", "twice"))])
def test_decision_table(kind, reading, uncertain, needed):
    found, = check(page(span(kind=kind, reading=reading, uncertain=uncertain)))["spans"]
    assert found["needs_decision"] is needed


# The same cases as "the parts … read as one line" in RecognitionPanel.test.tsx.
@pytest.mark.parametrize(("words", "line"), [
    (["Simmer for", "35 minutes", ", then drain."], "Simmer for 35 minutes, then drain."),
    (["soften the leeks for", "12 minutes", "."], "soften the leeks for 12 minutes."),
    (["cook for", "90 seconds", ". Whisk in the milk."], "cook for 90 seconds. Whisk in the milk."),
    (["Bake at 190°C (", "375°F", ") for", "25 minutes"], "Bake at 190°C (375°F) for 25 minutes"),
    (["Add", ".5 cup", "milk"], "Add .5 cup milk"),
    (["1", ",5 dl", "milk"], "1 ,5 dl milk"),
    (["Add", "(optional)", "salt"], "Add (optional) salt"),
    (["Rest", "[unreadable]", ", then serve"], "Rest [unreadable], then serve"),
])
def test_punctuation_joins_the_word_before_it(words, line):
    spans = [{"id": f"s{n}", "line": 1, "reading": word} for n, word in enumerate(words)]
    assert page_reading.assemble(spans, {}) == line


def test_worked_page(bench):
    source = bench.image()
    before = {table: bench.count(table) for table in ("recipes", "revisions")}
    view = bench.read(source)
    reading = view["recognition"]["reading"]
    assert [item["id"] for item in reading["spans"]] == [f"s{n}" for n in range(1, 13)]
    assert [(s["line"], tuple(s["region"][edge] for edge in EDGES), s["kind"], s["reading"], s["uncertain"])
            for s in reading["spans"]] == PAGE
    assert [item["id"] for item in reading["spans"] if item["needs_decision"]] == ["s3", "s5", "s9", "s12"]
    assert (reading["decisions"], reading["accepted_version"]) == (None, None)
    assert bench.text(source) == (1, "")

    done = bench.accept(source)
    assert done.json()["version"] == 2 and bench.text(source) == (2, ACCEPTED)
    reading = bench.view(source)["recognition"]["reading"]
    assert reading["accepted_version"] == 2
    assert [(item["span_id"], item["action"]) for item in reading["decisions"]] == [
        ("s3", "correct"), ("s5", "unreadable"), ("s9", "keep"), ("s12", "correct")]
    assert {table: bench.count(table) for table in before} == before
    assert bench.accept(source).json()["detail"]["message"] == "This reading was already accepted."


def refused_bodies():
    good = {item["span_id"]: item for item in DECISIONS}

    def without(*spans, extra=()):
        return [item for name, item in good.items() if name not in spans] + list(extra)
    for name in good:
        yield f"{name} undecided", without(name), name
    yield "nothing decided", [], "s3, s5, s9, s12"
    yield "unknown span", without(extra=[{"span_id": "s13", "action": "keep"}]), "s13"
    yield "two decisions", without(extra=[good["s3"]]), "s3"
    yield "keep nothing", without("s5", extra=[{"span_id": "s5", "action": "keep"}]), "s5"
    for words in ("", "  ", "½\ncup", "½\u2028cup", "½\u0000", "x" * 2001, None):
        yield f"correct with {words!r:.12}", without(
            "s3", extra=[{"span_id": "s3", "action": "correct", "text": words}]), None
    yield "correct without text", without("s3", extra=[{"span_id": "s3", "action": "correct"}]), None
    yield "keep with text", without("s9", extra=[{"span_id": "s9", "action": "keep", "text": "all of the"}]), None
    yield "other action", without("s9", extra=[{"span_id": "s9", "action": "skip"}]), None


def test_accept_refusals(bench):
    source = bench.image(TYPED)
    bench.read(source)
    before = bench.everything()
    for name, decisions, named in refused_bodies():
        response = bench.accept(source, decisions)
        assert response.status_code == 422, (name, response.text)
        assert response.json()["detail"]["code"] == "invalid_request"
        assert named is None or named in response.json()["detail"]["message"], (name, response.text)
    for action in ("recognize", "recognize/cancel", "recognize/accept"):
        body = {"operation_id": "key", **{
            "recognize": {"version": 2}, "recognize/cancel": {"job_id": "x"},
            "recognize/accept": {"version": 2, "job_id": "x", "decisions": []}}[action]}
        for change in ({"operation_id": None}, {"operation_id": ""}, {"operation_id": "internal:x"},
                       {"operation_id": "k" * 129}, *([{"version": 0}] if "version" in body else [])):
            assert bench.post(source, action, {**body, **change}).status_code == 422, (action, change)
    assert bench.everything() == before


def test_accepted_text_follows_the_transcript_rules(bench):
    for spans, decisions, message in (
            ([span(reading="Lemon cake")], [{"span_id": "s1", "action": "leave_out"}], "These decisions leave no text."),
            ([span(reading="password: hunter2")], [], None)):
        source = bench.image()
        bench.read(source, page(*spans))
        response = bench.accept(source, decisions)
        assert response.status_code == 422, response.text
        assert message is None or response.json()["detail"]["message"] == message
        assert bench.text(source) == (1, "")
    source = bench.image()
    bench.read(source, page(*(span(line, reading="x" * 200) for line in range(1, 501))))
    long = [{"span_id": f"s{n}", "action": "correct", "text": "y" * 200} for n in range(1, 501)]
    assert "100,000 characters" in bench.accept(source, long).json()["detail"]["message"]


def test_accepting_the_saved_text_keeps_its_version(bench):
    source = bench.image("Soup")
    bench.read(source, page(span(reading="Soup")))
    assert bench.accept(source, []).json()["version"] == 2
    assert bench.view(source)["recognition"]["reading"]["accepted_version"] == 2


def test_optional_spans_can_be_corrected_or_left_out(bench):
    source = bench.image()
    bench.read(source, page(span(reading="Sop"), span(2, reading="Page"), span(3, reading="Stir")))
    decisions = [{"span_id": "s1", "action": "correct", "text": " Soup "}, {"span_id": "s2", "action": "leave_out"}]
    assert bench.accept(source, decisions).status_code == 200
    assert bench.text(source) == (2, "Soup\nStir")


# After acceptance


@pytest.mark.parametrize("line", [
    "1 [unreadable] cup milk", "[unreadable] cup milk", "½ [unreadable] milk", "2 cups milk [unreadable]",
    "1 cup [Unreadable]", "2 (400 g) cans [unreadable]", "[unreadable] ½ cup milk", "salt or 1 [unreadable] pepper"])
def test_unreadable_amount_stays_unspecified(line):
    found = interpret(line)
    amounts = [choice.amount.kind for need in found.requirements for choice in need.choices]
    assert amounts == ["unspecified"] and found.unresolved == ["[unreadable]"]


def test_unreadable_lines_save_without_an_amount(bench):
    source = bench.image("Cake\nIngredients\n1 [unreadable] cup milk\nSteps\nMix")
    saved = approve(bench.alice, source, 2).json()
    recipe = bench.alice.get("/api/recipes/" + saved["recipe_id"]).json()
    line, = recipe["document"]["ingredients"]
    assert line["text"] == "1 [unreadable] cup milk"
    plan = bench.alice.get(f"/api/recipes/{recipe['id']}/cooking-plan").json()
    amounts = [row["amount"] for row in json_find(plan, "amount") if isinstance(row["amount"], dict)]
    assert all(amount.get("value") is None and amount.get("min") is None for amount in amounts)
    read = bench.alice.post("/api/ingredients/interpret", json={"text": line["text"]}).json()
    assert '"kind": "unspecified"' in json.dumps(read) and '"value": "1"' not in json.dumps(read)


def json_find(value, name):
    """Every object that holds this field."""
    if isinstance(value, dict):
        return ([value] if name in value else []) + [hit for item in value.values() for hit in json_find(item, name)]
    return [hit for item in value for hit in json_find(item, name)] if isinstance(value, list) else []


def test_unreadable_steps_state_no_time_or_share():
    from platform_app.amount_evidence import MARKER, stated_numbers, unsupported_shares
    from platform_app.conversion_generate import stated_minutes
    assert stated_minutes("Bake 30 minutes") == 30
    for step in ("Bake 30 [unreadable] minutes", "Bake [unreadable] 30 minutes", "Bake 30 minutes [Unreadable]"):
        assert stated_minutes(step) is None and stated_numbers(step) == set()
    assert MARKER.sub("", "Add half [a1] now [unreadable]") == "Add half now [unreadable]"

    def unsupported(step, passages=()):
        source = {"ingredients": [{"id": "i", "text": "1 cup sugar"}], "steps": [{"id": "s", "text": step}]}
        use = {"source": "ingredient", "source_id": "i", "quantity": "1/2"}
        graph = {"totals": [{"ingredient_id": "i", "quantity": "1", "unit": "cup"}], "actions": [
            {"id": "a", "step_id": "s", "inputs": [use, {"source": "ingredient", "source_id": "i", "remainder": True}]}]}
        return unsupported_shares(source, graph, passages)
    assert unsupported("Add 1/2 cup sugar.") == []
    marked = [{"ingredient_id": "i", "line_id": "s", "text": "1/2 cup sugar"}]
    assert unsupported("Add [unreadable] 1/2 cup sugar.") and unsupported("Add [unreadable] 1/2 cup sugar.", marked)


def test_approval_and_conversion_after_acceptance(bench):
    source = bench.image()
    bench.read(source)
    assert bench.accept(source).status_code == 200
    assert [bench.count(table) for table in ("recipes", "conversions")] == [0, 0]
    first = approve(bench.alice, source, 2, key="one").json()
    assert approve(bench.alice, source, 2, key="one").json() == first
    assert approve(bench.alice, source, 2, key="two").json() == {**first, "unmatched_food_count": 0}
    assert [bench.count(table) for table in ("recipes", "revisions", "conversions")] == [1, 1, 1]
    recipe = bench.alice.get("/api/recipes/" + first["recipe_id"]).json()
    document = recipe["document"]
    assert [line["text"] for line in document["ingredients"]] == ["½ cup sugar", "[unreadable] cup milk"]
    assert [line["text"] for line in document["steps"]] == ["Add half of the sugar", "Bake 35 minutes"]
    opened = bench.alice.post(f"/api/recipes/{recipe['id']}/engineering-conversions", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"], "document": document})
    assert opened.status_code == 201, opened.text
    provenance = opened.json()["provenance"]
    assert (provenance["approved_revision"], provenance["transcript_version"], provenance["source_image_id"]) == (
        first["revision_id"], 2, source["id"])
    assert [job["task"] for job in bench.jobs()] == ["image-recognition", "graph-conversion"]  # The second is B05's.


def test_observations(bench):
    source = bench.image()
    bench.recognize(source, version=1, key="ask")
    bench.recognize(source, version=1, key="ask")
    asked = ["image.captured", "image.recognition_requested"]
    for _ in range(2):
        bench.cancel(source, key="stop")
    assert bench.events() == [*asked, "image.recognition_cancelled"]
    bench.read(source)
    assert bench.events() == [*asked, "image.recognition_cancelled", "image.recognition_requested"]
    for _ in range(2):
        assert bench.accept(source, version=1, key="take").status_code == 200
    assert bench.events()[4:] == ["image.recognition_accepted"]
    said = json.dumps(bench.rows("SELECT envelope FROM observations"))
    assert not any(words in said for words in ("Lemon", "sugar", "minutes", "½"))


def test_failed_write_rolls_back(bench):
    source = bench.image()

    def fails(send):
        before = bench.everything()
        with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
            send()
        assert bench.everything() == before
    fails(lambda: bench.recognize(source))
    bench.ask(source)
    fails(lambda: bench.cancel(source))
    bench.submit()
    bench.queue.complete(page())
    with write_transaction(bench.engine) as connection:
        connection.exec_driver_sql("""CREATE TRIGGER fixture_answer AFTER UPDATE ON owned_jobs
            WHEN NEW.state = 'complete' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
    bench.tick()
    with write_transaction(bench.engine) as connection:
        connection.exec_driver_sql("DROP TRIGGER fixture_answer")
    seen = bench.view(source)["recognition"]
    assert (seen["state"], seen["problem"], seen["reading"]) == ("failed", "internal_error", None)
    bench.read(source)
    fails(lambda: bench.accept(source))
    assert bench.accept(source).status_code == 200


def test_restart_and_restore(tmp_path, queue, clock):
    path, provider = tmp_path / "platform.sqlite", Provider(queue.url, images=True)
    with fixtures.installation(path, provider) as platform:
        bench = Bench(platform, queue, clock)
        done, waiting = bench.image(), bench.image()
        bench.read(done)
        assert bench.accept(done).status_code == 200
        bench.ask(waiting)
        bench.submit()
        picture, seen = stored(bench.alice, done), [bench.view(source) for source in (done, waiting)]
        remote = bench.jobs()[-1]["remote_id"]

    def same(client):
        for source, before in zip((done, waiting), seen, strict=True):
            assert client.get(f"{URL}/{source['id']}").json() == before
        assert transcript(client, done)["text"] == ACCEPTED and stored(client, done) == picture

    target = tmp_path / "restored.sqlite"
    fixtures.restore_backup(path, target)
    queue.complete(page(), -1)
    for place in (path, target):
        with fixtures.installation(place, provider) as platform:
            client = platform.login()
            same(client)
            clock.advance(120)
            Worker(platform.app.state.engine, provider, clock=clock).tick()
            assert queue.requests[-1] == ("GET", "/queue/jobs/" + remote)
            assert client.get(f"{URL}/{waiting['id']}").json()["recognition"]["outcome"] == "read"
    assert len(queue.submissions) == 2


# Replay


def scores():
    return {case["id"]: case for case in recognition_benchmark.replay(json.loads(CORPUS.read_text("utf-8")))["cases"]}


def test_scorer_cases():
    found = scores()
    assert found["clear-page"]["span_recall"] == {"correct": 12, "total": 12}
    assert found["missed-span"]["span_recall"] == {"correct": 11, "total": 12}
    half = found["half-read-as-one-and-a-half"]
    assert (half["wrong_numbers"], half["span_recall"]) == (1, {"correct": 11, "total": 12})
    assert found["unreadable-left-open"]["abstention"] == {"correct": 1, "total": 1}
    assert found["unreadable-left-open"]["invented_numbers"] == 0
    invented = found["unreadable-given-a-number"]
    assert (invented["invented_numbers"], invented["abstention"]) == (1, {"correct": 0, "total": 1})
    outside = found["region-outside-page"]
    assert (outside["failure"], outside["span_recall"]) == ("region", {"correct": 0, "total": 12})
    assert found["not-json"]["failure"] == "shape"
    assert found["whole-page-unknown"]["abstention"] == {"correct": 1, "total": 1}


def test_scorer_matches_in_page_order():
    here, there = box(0.1, 0.1, 0.5, 0.2), box(0.1, 0.3, 0.5, 0.4)
    expected = [{"region": here, "reading": "½ cup"}, {"region": there, "reading": "Mix"}]
    answer = page(span(region=here, reading="1/2 cup"), span(region=here, reading="½ cup"),
                  span(2, there, reading=None))
    found = recognition_benchmark.score({"id": "x", "group": "x", "expected": expected, "answer": answer})
    assert (found["span_recall"], found["wrong_numbers"], found["false_abstentions"], found["extra_spans"]) == (
        {"correct": 1, "total": 2}, 0, 1, 1)
    swapped = page(span(region=there, reading="Mix"), span(2, here, reading="½ cup"))
    found = recognition_benchmark.score({"id": "x", "group": "x", "expected": expected, "answer": swapped})
    assert found["span_recall"] == {"correct": 1, "total": 2}


@pytest.mark.parametrize("words, value", [
    ("½", ["1/2"]), ("1/2", ["1/2"]), ("1½", ["3/2"]), ("1 1/2", ["3/2"]), ("2-3", ["2", "3"]),
    ("35 minutes", ["35"]), ("two eggs", ["2"]), ("1.5 kg", ["3/2"]), ("⅓ or ⅔", ["1/3", "2/3"]), ("salt", [])])
def test_numbers_in_a_reading(words, value):
    assert [str(number) for number in page_reading.numbers(words)] == value


def test_replay(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("Replay opened a database")
    monkeypatch.setattr("sqlite3.connect", forbidden)
    monkeypatch.setattr("platform_app.database.create_engine", forbidden)
    corpus = json.loads(CORPUS.read_text("utf-8"))
    with _block_network():
        first, second = (recognition_benchmark.replay(deepcopy(corpus)) for _ in range(2))
    assert first == second
    assert first["failures"] == {"region": 1, "shape": 1}
    assert first["totals"]["wrong_numbers"] == 1 and first["totals"]["invented_numbers"] == 1
