"""P23A3: what is kept so that a failed answer or a correction can be scored later.

The queue side runs through `Worker.tick` with the fake loopback queue and a fake clock. SQL reads what
was stored, because no reply may show it.
"""
from contextlib import closing
from copy import deepcopy
import hashlib
import json
import sqlite3
import time

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app import evaluation_queue, owned_jobs, queue_client
from platform_app.backup import create_platform_backup
from platform_app.database import read_transaction
from platform_app.owner_work import Refused, Superseded
from platform_app.queue_client import Provider
from platform_app.worker import Stop, run
from platform_app.worker_ticks import Worker
from tests import (platform_fixtures as fixtures, test_platform_e03b1 as e03b1, test_platform_p22a1b as p22a1b,
                   test_platform_p23b1a as p23b1a, test_platform_p23b2 as p23b2, test_platform_p23b3 as p23b3)
from tests.platform_fixtures import clock, queue, unread_lines
from tests.test_platform_p22a1b import GOOD, synthetic
from tests.test_platform_p23a2 import manifest
from tests.test_platform_p23b1a import dataset

bench = p22a1b.bench
LIMIT = 20_000
SECRET = "grandmother plum cake"  # No quote, which SQL would double.
HASH = "5ec7e7" * 10 + "5ec7"  # Stands in for that of an import check.


def kept(bench, job_id):
    job = bench.job(job_id)
    return job["answer"], job["answer_cut"]


def finished(bench, content, *, worker=None, owner="o1", **extra):
    """One job sent, answered with this text and read by the worker."""
    job, worker = bench.start(owner), worker or bench.worker()
    bench.drain(worker)
    bench.queue.complete(content, **extra)
    bench.drain(worker)
    return job


# --- The answer ---------------------------------------------------------------

@pytest.mark.parametrize("content", ["Sorry, I cannot say.", "", ' {"pick": "zzz"}\n\n', "½ cup crème\u0000🍋"])
def test_a_rejected_answer_is_kept_as_received(bench, content):
    job_id = finished(bench, content, provenance={"model_alias": "qwen"})
    job = bench.job(job_id)
    assert (job["state"], job["problem"]) == ("failed", "invalid_result")
    assert kept(bench, job_id) == (content, 0)
    # One row holds what is needed to score it.
    assert job["frozen_input"] == bench.frozen() and len(job["prompt_sha256"]) == 64
    assert '"reported_model":"qwen"' in job["execution"]


@pytest.mark.parametrize("length, cut", [(LIMIT - 1, 0), (LIMIT, 0), (LIMIT + 1, 1), (3 * LIMIT, 1)])
def test_a_long_answer_is_cut_and_marked(bench, length, cut):
    content = ("é123456789" * (length // 10 + 1))[:length]
    assert kept(bench, finished(bench, content)) == (content[:LIMIT], cut)


def test_a_lone_surrogate_reads_as_a_question_mark(bench):
    assert kept(bench, finished(bench, "half \ud83c a lemon \ud83c\udf4b")) == ("half ? a lemon 🍋", 0)


def ends(bench, end):
    """How one job ends, and what it is answered."""
    content = dict(GOOD, note=SECRET)

    def validate(job, answer):
        return {"pick": "b"}

    def broken(*_):
        raise RuntimeError(SECRET)

    def refuse(error):
        def raising(*_):
            raise error("Not now.")
        return raising

    changes = {"check fails": {"validate": broken}, "apply fails": {"apply": broken},
               "refused": {"apply": refuse(Refused)}, "moved": {"apply": refuse(Superseded)}}.get(end, {})
    job_id, worker = bench.start(), bench.worker(**{"validate": validate, **changes})
    bench.drain(worker)
    if end == "queue failed":
        bench.queue.job().update(status="failed", error="boom")
    elif end == "no text":
        bench.queue.job().update(status="completed", result={"choices": []})
    elif end == "too large":
        bench.queue.complete("x" * (queue_client.MAX_RESPONSE_BYTES + 1))
    elif end == "other model":
        bench.queue.complete(content, resolved_model="qwen", provenance={"model_alias": "llama"})
    else:
        bench.queue.complete(content)
    if end in ("cancelled", "replaced"):
        halt = {"cancelled": lambda: bench.cancel(job_id),
                "replaced": lambda: (bench.edit(), bench.enqueue(version=2, digest="d2"))}[end]
        p22a1b.blocked_tick(bench, worker, halt)
    else:
        bench.drain(worker)
    return job_id


@pytest.mark.parametrize("end, state, problem, keeps", [
    ("succeeds", "complete", None, True),
    ("other model", "failed", "model_substituted", True),
    ("check fails", "failed", "internal_error", True),
    ("apply fails", "failed", "internal_error", True),
    ("refused", "failed", "refused", True),
    ("moved", "superseded", "owner_changed", True),
    ("cancelled", "cancelled", "finished_after_cancel", False),
    ("replaced", "cancelled", "finished_after_cancel", False),
    ("queue failed", "failed", "remote_failed", False),
    ("no text", "failed", "invalid_result", False),
    ("too large", "failed", "response_too_large", False),
])
def test_which_endings_keep_an_answer(bench, end, state, problem, keeps):
    job_id = ends(bench, end)
    assert bench.state(job_id) == (state, problem)
    assert kept(bench, job_id) == ((json.dumps(dict(GOOD, note=SECRET)), 0) if keeps else (None, 0))
    if end != "succeeds":
        assert bench.result() is None


def test_an_expired_claim_keeps_nothing_until_the_next_poll(bench):
    job_id, worker = bench.start(), bench.worker()
    bench.drain(worker)
    bench.queue.complete(GOOD)
    p22a1b.blocked_tick(bench, worker, lambda: bench.clock.advance(121))
    assert (bench.state(job_id), kept(bench, job_id)) == (("submitted", None), (None, 0))
    bench.drain(worker)
    assert bench.state(job_id) == ("complete", None) and kept(bench, job_id)[0] == '{"pick": "b"}'


def test_the_schema_refuses_a_malformed_record(bench):
    job_id = bench.start()
    for change in ("prompt_sha256 = 'abc'", "answer_cut = 2", "answer_cut = NULL", "answer_cut = 1"):
        with pytest.raises(IntegrityError):
            bench.sql(f"UPDATE owned_jobs SET {change} WHERE id = :id", id=job_id)


# --- The prompt hash ----------------------------------------------------------

def test_the_prompt_hash_names_the_messages(bench):
    def hash_of(job_id):
        return bench.job(job_id)["prompt_sha256"]

    first, second, other = bench.start("o1"), bench.start("o2"), bench.start("o3")
    assert hash_of(first) is None  # Nothing was sent yet.
    bench.drain(bench.worker())
    bench.drain(bench.worker(Provider(bench.queue.url, model_policy="auto", priority=5)))

    def changed(connection, job):
        return [{"role": "user", "content": "Pick one of a, b!"}]

    bench.drain(bench.worker(load=changed))
    # Worked out by hand from the message text alone.
    sent = b'[{"content":"Pick one of a, b","role":"user"}]'
    assert hash_of(first) == hash_of(second) == hashlib.sha256(sent).hexdigest()
    assert hash_of(other) == hashlib.sha256(sent.replace(b", b", b", b!")).hexdigest()


def test_a_resend_keeps_the_hash_of_the_messages_sent_last(bench):
    asked = ["first ½"]

    def load(connection, job):
        return [{"role": "user", "content": asked[0]}]

    job_id, worker = bench.start(), bench.worker(load=load)
    bench.queue.lose_acknowledgement = True
    bench.drain(worker)
    assert bench.state(job_id) == ("uncertain", "uncertain_submission")
    first = bench.job(job_id)["prompt_sha256"]
    assert first == hashlib.sha256(b'[{"content":"first \\u00bd","role":"user"}]').hexdigest()
    asked[0], bench.queue.lose_acknowledgement = "second", False
    bench.retry(job_id)
    bench.drain(worker)
    assert bench.state(job_id) == ("submitted", None)
    assert bench.job(job_id)["prompt_sha256"] == hashlib.sha256(b'[{"content":"second","role":"user"}]').hexdigest()


@pytest.mark.parametrize("meanwhile", ["nothing", "cancelled", "forgotten"])
def test_messages_that_never_left_change_no_hash(bench, monkeypatch, meanwhile):
    asked = ["first"]

    def load(connection, job):
        return [{"role": "user", "content": asked[0]}]

    new, away = bench.start(), Provider("http://127.0.0.1:1", timeout=0.2)
    bench.drain(bench.worker(away, load=load))
    assert (bench.state(new), bench.job(new)["prompt_sha256"]) == (("queued", "queue_unreachable"), None)
    bench.queue.lose_acknowledgement = True
    bench.drain(bench.worker(load=load))
    before = bench.job(new)["prompt_sha256"]
    assert bench.state(new)[0] == "uncertain" and before
    asked[0] = "second"
    bench.retry(new)
    submit = queue_client.submit

    def interrupted(*args):
        if meanwhile == "cancelled":
            bench.cancel(new)
        elif meanwhile == "forgotten":
            bench.write(owned_jobs.forget, household_id=bench.household, owner_kind=p22a1b.KIND, owner_id="o1",
                        now=bench.clock())
        return submit(*args)

    monkeypatch.setattr(queue_client, "submit", interrupted)
    bench.drain(bench.worker(away, load=load))
    assert bench.state(new)[0] == ("queued" if meanwhile == "nothing" else "cancelled")
    assert bench.job(new)["prompt_sha256"] == (None if meanwhile == "forgotten" else before)


# --- Logs and failed writes ---------------------------------------------------

def one_loop(bench, worker, tmp_path):
    """One pass of the loop that logs whatever a tick raises."""
    stop = Stop()
    tick = worker.tick
    worker.tick = lambda: (stop.set(), tick())[1]
    run(worker, tmp_path / "loop.sqlite", stop, interval=0)


@pytest.mark.parametrize("fails", ["check", "apply", "store"])
def test_a_failure_logs_no_answer(bench, caplog, tmp_path, fails):
    def quoting(*_):
        try:
            raise KeyError(SECRET)
        except KeyError as error:
            raise ValueError(f"cannot read {SECRET}") from error

    job_id = bench.start()
    worker = bench.worker(**{"check": {"validate": quoting}, "apply": {"apply": quoting}}.get(fails, {}))
    bench.drain(worker)
    bench.queue.complete({"pick": "b", "note": SECRET} if fails == "store" else GOOD)
    if fails == "store":
        bench.sql("""CREATE TRIGGER full_disk BEFORE UPDATE OF answer ON owned_jobs
            BEGIN SELECT RAISE(ABORT, 'disk full'); END""")
    bench.clock.advance(120)
    one_loop(bench, worker, tmp_path)
    assert job_id in caplog.text and SECRET not in caplog.text
    assert ("IntegrityError" if fails == "store" else "ValueError") in caplog.text


def test_a_failed_import_check_logs_no_answer(bench, caplog, tmp_path, monkeypatch):
    def quoting(*_):
        raise ValueError(f"cannot read {SECRET}")

    draft, worker = bench.capture(), bench.worker()
    bench.drain(worker)
    bench.queue.complete({"title": SECRET})
    monkeypatch.setattr("platform_app.import_decisions.evaluate", quoting)
    bench.clock.advance(120)
    one_loop(bench, worker, tmp_path)
    stage = bench.one("SELECT id, raw_output FROM import_stages WHERE import_id = :id", id=draft["id"])
    assert stage["id"] in caplog.text and "ValueError" in caplog.text and SECRET not in caplog.text
    assert stage["raw_output"] is None


def test_a_failed_evaluation_step_logs_no_value(full, monkeypatch, caplog):
    def fails(connection, *_):
        connection.execute(text("INSERT INTO evaluation_runs (id, state) VALUES (:secret, 'x')"), {"secret": SECRET})

    monkeypatch.setattr(evaluation_queue, "_step", fails)
    full.attempt("toast", content={"recipes": []})
    assert "Evaluation run" in caplog.text and "IntegrityError" in caplog.text and SECRET not in caplog.text


@pytest.mark.parametrize("column", ["answer", "state"])
def test_a_failed_write_keeps_nothing(bench, column):
    """A job's answer and its new state are saved together or not at all."""
    job_id, worker = bench.start(), bench.worker()
    bench.drain(worker)
    before = bench.job(job_id)
    bench.queue.complete(GOOD)
    # Only what the poll writes, not its claim.
    bench.sql(f"""CREATE TRIGGER full_disk BEFORE UPDATE OF {column} ON owned_jobs
        WHEN NEW.{column} IS NOT OLD.{column} BEGIN SELECT RAISE(ABORT, 'disk full'); END""")
    bench.clock.advance(120)
    with pytest.raises(IntegrityError):  # With `state`, recording that the publication failed fails too.
        worker.tick()
    after = bench.job(job_id)
    assert {name for name in after if after[name] != before[name]} <= {"claim_token", "claim_expires", "updated_at"}
    assert bench.result() is None
    bench.sql("DROP TRIGGER full_disk")
    bench.drain(worker)
    assert (bench.state(job_id), kept(bench, job_id)[0]) == (("complete", None), json.dumps(GOOD))


# --- What a correction changed ------------------------------------------------

LINES = ["2 cups flour", "1 pinch salt", "3 eggs"]
READ = {"requirements": [{"choices": [{"food": "flour", "amount": {"value": "2", "unit": "cup"}}]}]}


@pytest.fixture
def home(tmp_path, queue, unread_lines):
    with fixtures.installation(tmp_path / "platform.sqlite", inference=Provider(queue.url)) as platform:
        platform.alice = platform.register("alice")
        yield platform


def rows(home, sql, **params):
    with read_transaction(home.app.state.engine) as connection:
        return [dict(row) for row in connection.execute(text(sql), params).mappings()]


def observed(home, action):
    return [json.loads(row["envelope"]) for row in rows(
        home, "SELECT envelope FROM observations WHERE json_extract(envelope, '$.action') = :a ORDER BY rowid", a=action)]


def capture(client, key="capture"):
    page = json.dumps({"@type": "Recipe", "name": "Plum cake", "recipeIngredient": LINES, "recipeYield": "8",
                       "recipeInstructions": ["Whisk the eggs [well].", "Bake 30 minutes."]})
    response = client.post("/api/imports", content=f'<script type="application/ld+json">{page}</script>',
                           headers={"Content-Type": "text/html", "X-Operation-Key": key})
    assert response.status_code == 201, response.text
    return response.json()


def correct(client, draft, *changes, key="edit"):
    """Save the draft with these changes made to its document. Returns the import and the request."""
    document = deepcopy(draft["document"])
    for change in changes:
        change(document)
    body = {"operation_id": key, "draft_id": draft["draft_id"], "document": fixtures.whole(document)}
    response = client.put(f"/api/imports/{draft['id']}", json=body)
    assert response.status_code == 200, response.text
    return response.json(), body


def parts(home, action="import.corrected"):
    event = observed(home, action)[-1]
    assert event["context"].keys() == {"changed"} and event["choice"] == "deliberate"
    return json.loads(event["context"]["changed"])


def line(number, field="ingredients", **changes):
    return lambda document: document[field][number].update(changes)


def reading(number=0, **changes):
    choice = {**READ["requirements"][0]["choices"][0], **changes}
    return line(number, interpretation={"requirements": [{"choices": [choice]}]})


def grouped(document):
    document["ingredient_groups"] = [{"id": "temp:g", "title": "Dry"}]
    document["ingredients"][0]["group"] = "temp:g"


def acting(document, **changes):
    document["engineering"] = {"complete": False, "totals": [], "actions": [
        {"id": "whisk", "step_id": document["steps"][0]["id"], "label": "Whisk", "inputs": [], **changes}]}


def add(field, **entry):
    return lambda document: document[field].append(entry)


IMPORT_CASES = {
    "title": ([lambda d: d.update(title="Cake")], ["title"]),
    "reworded, amount and all": ([line(0, text="3 cups flour")], ["ingredient"]),
    "line added": ([add("ingredients", id=None, text="1 cup plums")], ["ingredient"]),
    "line removed": ([lambda d: d["ingredients"].pop()], ["ingredient"]),
    "line moved": ([lambda d: d["ingredients"].reverse()], ["ingredient"]),
    "line flagged": ([line(1, unresolved=True)], ["ingredient"]),
    "line optional": ([line(1, optional=True)], ["ingredient"]),
    "first reading, as the parser had it": ([line(0, interpretation="parsed")], []),
    "amount": ([reading(amount={"value": "3", "unit": "cup"})], ["amount"]),
    "another food": ([reading(food="rye flour")], ["link"]),
    "chosen food": ([reading(food_id="food:flour")], ["link"]),
    "reread": ([reading(preparation=["sifted"])], ["ingredient"]),
    "step reworded": ([line(1, "steps", text="Bake 40 minutes.")], ["step"]),
    "brackets that name no reference": ([line(0, "steps", text="Whisk the eggs.")], ["step"]),
    "step reworded and linked": ([line(0, "steps", text="Beat the eggs [a]."), lambda d: acting(d, inputs=[
        {"source": "ingredient", "source_id": d["ingredients"][2]["id"], "reference": "a"}])], ["step", "link"]),
    "a new line in a step": ([line(1, "steps", text="Bake 30 minutes.\n")], ["step"]),
    "step removed": ([lambda d: d["steps"].pop()], ["step"]),
    "group": ([grouped], ["group"]),
    "yield": ([add("outputs", label="Cake", **{"yield": {"amount": "8", "unit": "slices"}})], ["amount"]),
    "yield's food": ([add("outputs", label="Cake", food_id="food:flour")], ["link"]),
    "linked recipe": ([add("components", label="Icing", amount="1", unit="cup")], ["link"]),
    "cooking graph": ([acting], ["step"]),
    "convention": ([lambda d: d.update(convention="metric")], []),
    "several, once each": ([lambda d: d.update(title="Cake"), line(1, "steps", text="Bake."), line(0, text="Rye"),
                            line(1, text="Salt"), grouped], ["title", "ingredient", "step", "group"]),
}


@pytest.mark.parametrize("name", IMPORT_CASES)
def test_an_import_correction_names_its_parts(home, name):
    changes, expected = IMPORT_CASES[name]
    draft = capture(home.alice)
    if name == "first reading, as the parser had it":
        found = home.alice.post("/api/ingredients/interpret", json={"text": LINES[0]})
        assert found.status_code == 200, found.text
        changes = [line(0, interpretation=found.json())]
    correct(home.alice, draft, *changes)
    assert parts(home) == expected
    [event] = observed(home, "import.corrected")
    for word in ("flour", "Rye", "Cake", "Whisk", "Bake", "cup", "Dry"):
        assert word not in json.dumps(event)


def test_a_later_correction_is_compared_with_the_one_before(home):
    draft, _ = correct(home.alice, capture(home.alice), reading(food_id="food:flour"), acting, key="first")
    draft, _ = correct(home.alice, draft, reading(food_id="food:flour", amount={"value": "1", "unit": "cup"}), key="second")
    assert parts(home) == ["amount"]
    # The reading keeps no ID of the one before it, and its text is unchanged.
    draft, _ = correct(home.alice, draft, line(0, "steps", text="Whisk the eggs [well] [a]."), lambda d: acting(d, inputs=[
        {"source": "ingredient", "source_id": d["ingredients"][2]["id"], "reference": "a"}]), key="third")
    assert parts(home) == ["link"]


def test_confirming_a_reading_is_a_correction(home):
    draft, _ = correct(home.alice, capture(home.alice), reading(food_id="food:flour"), key="read")
    draft, _ = correct(home.alice, draft, line(0, text="2 cups flour, sifted"), key="reword")
    shown = home.alice.get(f"/api/imports/{draft['id']}").json()["document"]["ingredients"][0]["interpretation"]
    assert shown["needs_review"]
    correct(home.alice, draft, line(0, interpretation={
        **shown, "source_text": "2 cups flour, sifted", "needs_review": False}), key="confirm")
    assert parts(home) == ["ingredient"]


def test_one_of_two_equal_passages_is_removed(home):
    recipe = fixtures.recipe(home.alice, document={"title": "Butter sauce", "ingredients": [{"text": "100 g butter"}],
                                                   "steps": [{"text": "Melt half, then half."}]})
    half = {"ingredient_id": recipe["document"]["ingredients"][0]["id"],
            "line_id": recipe["document"]["steps"][0]["id"], "text": "half"}
    review = home.alice.post(f"/api/recipes/{recipe['id']}/engineering-conversions", json={
        "operation_id": "open", "base_revision": recipe["revision_id"], "document": recipe["document"],
        "passages": [half, half]}).json()
    assert home.alice.patch(f"/api/engineering-conversions/{review['id']}", json={
        "operation_id": "edit", "version": review["version"], "passages": [half]}).status_code == 200
    assert parts(home, "conversion.corrected") == ["amount"]


def test_a_conversion_correction_names_its_parts(home):
    recipe = fixtures.recipe(home.alice, document={"title": "Butter sauce", "ingredients": [{"text": "100 g butter"}],
                                                   "steps": [{"text": "Melt 60 g butter."}, {"text": "Stir."}]})
    butter, (melt, stir) = recipe["document"]["ingredients"][0]["id"], [s["id"] for s in recipe["document"]["steps"]]
    review = home.alice.post(f"/api/recipes/{recipe['id']}/engineering-conversions", json={
        "operation_id": "open", "base_revision": recipe["revision_id"], "document": recipe["document"]}).json()

    def graph(**changes):
        used = {"source": "ingredient", "source_id": butter, **changes.pop("use", {})}
        first = {"id": "a", "step_id": melt, "label": "Melt", "inputs": [used],
                 "outputs": [{"id": "melted", "label": "Butter", **changes.pop("result", {})}], **changes.pop("first", {})}
        second = {"id": "b", "step_id": stir, "label": "Stir", **changes.pop("second", {})}
        return {"complete": False, "totals": [], "actions": [first, second], **changes}

    total = {"totals": [{"ingredient_id": butter, "quantity": "100", "unit": "g"}]}
    word = [{"ingredient_id": butter, "line_id": melt, "text": "60 g"}]
    link = {"reference": "b1", "quantity": "60"}
    said = [line["text"] for line in recipe["document"]["steps"]]
    steps = [  # Each is one save over the one before.
        ({"engineering": graph()}, {}, ["step", "link"]),  # The actions, and the butter that one uses.
        ({"engineering": graph(first={"passive_minutes": "5"})}, {}, ["step"]),
        ({"engineering": graph(second={"prerequisites": ["a"]})}, {}, ["step", "link"]),
        ({"engineering": graph(**total, second={"prerequisites": ["a"]})}, {}, ["amount"]),
        ({"engineering": graph(**total, use={"quantity": "60"})}, {}, ["amount", "link"]),
        ({"engineering": graph(**total, use=link), "marked": True}, {}, ["link"]),
        ({"engineering": graph(**total, use=link, result={"quantity": "60", "unit": "g"}), "marked": True}, {}, ["amount"]),
        (None, {"passages": word}, ["amount"]),
        ({"engineering": {**graph(**total, use=link, result={"quantity": "60", "unit": "g"}), "complete": True},
          "marked": True}, {}, []),
    ]
    for number, (change, rest, expected) in enumerate(steps):
        body = {"operation_id": f"edit-{number}", "version": review["version"], **rest}
        if change:
            document = {**deepcopy(recipe["document"]), "engineering": change["engineering"]}
            document["steps"][0]["text"] = said[0] + (" [b1]" if change.get("marked") else "")
            body["document"] = document
        response = home.alice.patch(f"/api/engineering-conversions/{review['id']}", json=body)
        assert response.status_code == 200, response.text
        assert response.json()["version"] == review["version"] + 1, number
        review = response.json()
        assert parts(home, "conversion.corrected") == expected, number
    assert "butter" not in json.dumps(observed(home, "conversion.corrected")).lower()


# --- Rejecting ----------------------------------------------------------------

def opened(home, kind, key="opened"):
    """One open import or conversion: its reject URL, and what a decision must send."""
    if kind == "import":
        draft = capture(home.alice, key)
        return f"/api/imports/{draft['id']}", {"draft_id": draft["draft_id"]}
    recipe = fixtures.recipe(home.alice, key, {"title": "Soup", "steps": [{"text": "Simmer."}]})
    review = home.alice.post(f"/api/recipes/{recipe['id']}/engineering-conversions", json={
        "operation_id": key + "-open", "base_revision": recipe["revision_id"], "document": recipe["document"]}).json()
    return f"/api/engineering-conversions/{review['id']}", {"version": review["version"]}


KINDS = pytest.mark.parametrize("kind", ["import", "conversion"])
REASONS = ("wrong_recipe", "missing_content", "wrong_content", "not_wanted", "other")


@KINDS
def test_a_rejection_can_say_why(home, kind):
    given = [{"reason": reason} for reason in REASONS] + [{"reason": None}, {}]
    for number, extra in enumerate(given):
        url, body = opened(home, kind, f"n{number}")
        for wrong in ("bad", "", "Not_Wanted", 3, ["other"]):
            response = home.alice.post(url + "/reject", json={"operation_id": "wrong", **body, "reason": wrong})
            assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_request")
        assert home.alice.get(url).json()["state"] == "review" and len(observed(home, kind + ".rejected")) == number
        response = home.alice.post(url + "/reject", json={"operation_id": f"r{number}", **body, **extra})
        assert (response.status_code, response.json()["state"]) == (200, "rejected"), response.text
    assert [event["context"] for event in observed(home, kind + ".rejected")] == given[:5] + [None, None]


@KINDS
def test_only_rejecting_takes_a_reason(home, kind):
    url, body = opened(home, kind)
    document = home.alice.get(url).json()["document"]
    others = {"import": [("PUT", "", {"document": fixtures.whole(document)}), ("POST", "/approve", {})],
              "conversion": [("PATCH", "", {"document": document}), ("POST", "/approve", {}), ("POST", "/cancel", {})]}[kind]
    for method, action, extra in others:
        response = home.alice.request(method, url + action, json={
            "operation_id": "key", **body, **extra, "reason": "other"})
        assert response.status_code == 422, action
    assert home.alice.get(url).json()["state"] == "review"


@KINDS
def test_a_repeated_request_records_one_observation(home, kind):
    url, body = opened(home, kind)
    document = {**home.alice.get(url).json()["document"], "engineering": None}
    if kind == "import":
        method, change = "PUT", {**body, "document": fixtures.whole({**document, "title": "Cake"})}
    else:
        acting(document)
        method, change = "PATCH", {**body, "document": document}
    first, again = (home.alice.request(method, url, json={"operation_id": "edit", **change}) for _ in range(2))
    assert first.status_code == 200 and again.json() == first.json(), first.text
    assert len(observed(home, kind + ".corrected")) == 1

    body = {"draft_id": first.json()["draft_id"]} if kind == "import" else {"version": first.json()["version"]}
    reject = {"operation_id": "reject", **body, "reason": "not_wanted"}
    first, again = (home.alice.post(url + "/reject", json=reject) for _ in range(2))
    assert first.status_code == 200 and again.json() == first.json(), first.text
    for changed in ({**reject, "reason": "other"}, {name: reject[name] for name in reject if name != "reason"}):
        response = home.alice.post(url + "/reject", json=changed)
        assert (response.status_code, response.json()["detail"]["code"]) == (409, "key_reused")
    assert [event["context"] for event in observed(home, kind + ".rejected")] == [{"reason": "not_wanted"}]


@KINDS
def test_a_null_reason_is_the_same_request_as_none(home, kind):
    url, body = opened(home, kind)
    first, again = (home.alice.post(url + "/reject", json={"operation_id": "reject", **body, **extra})
                    for extra in ({}, {"reason": None}))
    assert (first.status_code, again.status_code) == (200, 200) and first.json() == again.json(), again.text
    assert len(observed(home, kind + ".rejected")) == 1


@KINDS
def test_two_devices_reject_once(home, kind):
    url, body = opened(home, kind)
    phone = home.login("alice")
    reject = {"operation_id": "reject", **body, "reason": "wrong_content"}
    replies = fixtures.race_writes(home.app.state.engine, *(
        lambda client=client: client.post(url + "/reject", json=reject) for client in (home.alice, phone)))
    assert [reply.status_code for reply in replies] == [200, 200] and replies[0].json() == replies[1].json()
    assert [event["context"] for event in observed(home, kind + ".rejected")] == [{"reason": "wrong_content"}]


@KINDS
def test_a_failed_decision_records_nothing(home, kind):
    url, body = opened(home, kind)
    document = home.alice.get(url).json()["document"]
    if kind == "import":
        document = fixtures.whole({**document, "title": "Cake"})
    else:
        acting(document)
    before = home.alice.get(url).json()
    client = TestClient(home.app, raise_server_exceptions=False, headers=home.alice.headers)
    with fixtures.fail_after_write(home.app.state.engine):
        assert client.post(url + "/reject", json={"operation_id": "r", **body, "reason": "other"}).status_code == 500
        assert client.request("PUT" if kind == "import" else "PATCH", url, json={
            "operation_id": "e", **body, "document": document}).status_code == 500
    assert home.alice.get(url).json() == before
    assert observed(home, kind + ".rejected") == observed(home, kind + ".corrected") == []


# --- Where an answer may not be seen, and when it goes ------------------------

class Everything(p23b2.Challenges):
    """One household with a job of every kind, each answered with words that no schema accepts."""

    def worker(self):
        return Worker(self.engine, Provider(self.queue.url, images=True), clock=self.clock)

    def answered(self, content, ticks=40):
        worker = self.worker()
        for _ in range(ticks):
            self.tick(worker)
            for number, job in enumerate(self.queue.jobs.values()):
                if job["status"] == "queued":
                    self.queue.complete(content, number)

    def convert(self, recipe, document=None):
        review = self.alice.post(f"/api/recipes/{recipe['id']}/engineering-conversions", json={
            "operation_id": self.key(), "base_revision": recipe["revision_id"],
            "document": document or recipe["document"]}).json()
        asked = self.alice.post(f"/api/engineering-conversions/{review['id']}/generate", json={
            "operation_id": self.key(), "version": review["version"]})
        assert asked.status_code == 200, asked.text
        return asked.json()

    def recipe_with_jobs(self):
        recipe = self.recipe("2 glugs milk", "1 onion")
        ranking = self.post(recipe, 1, rank=True)
        spans = self.post(recipe, 0, rank=True, task="measurement-spans")
        assert (ranking.status_code, spans.status_code) == (201, 201), ranking.text + spans.text
        return recipe, self.convert(recipe), ranking.json(), spans.json()

    def image(self):
        source = e03b1.upload(self.alice, key=self.key())
        asked = self.alice.post(f"/api/image-sources/{source['id']}/recognize", json={
            "operation_id": self.key(), "version": 1})
        assert asked.status_code == 200, asked.text
        return source

    def answers(self):
        return [(row["owner_kind"], row["answer"]) for row in self.rows("SELECT * FROM owned_jobs ORDER BY owner_kind, rowid")]


@pytest.fixture
def full(tmp_path, queue, clock, monkeypatch, unread_lines):
    clock.value = time.time()
    monkeypatch.setattr(evaluation_queue, "now", clock)
    for name, case_id in (("squash", p23b2.SQUASH), ("toast", p23b2.TOAST)):
        manifest(tmp_path, monkeypatch, name, [case_id])
    provider = Provider(queue.url, images=True)
    with fixtures.installation(tmp_path / "platform.sqlite", inference=provider) as platform:
        yield Everything(platform, queue, clock)


def test_no_job_reply_or_export_holds_an_answer(full, dataset):
    dataset(p23b3.example(), name="one")
    full.glugs()
    case = full.verified(full.assign(full.only(), "Glugs"))
    recipe, review, ranking, spans = full.recipe_with_jobs()
    source = full.image()
    draft = full.imported(full.page("1 cup oats"))
    # An unknown field is the one place where a check could repeat what was answered.
    full.answered(json.dumps({"decision": "graph", "engineering": {SECRET: SECRET}}))
    assert {kind for kind, answer in full.answers() if SECRET in answer} == {"conversion", "food_proposal", "image_source"}
    full.attempt("toast", content={"recipes": []})
    corrected = full.corrected(full.imported(full.page("1 cup rye")), "2 cups rye", "3 cups rye")
    run = full.rows("SELECT id FROM evaluation_runs")[0]["id"]
    full.sql("UPDATE owned_jobs SET answer = :secret", secret=SECRET)  # Also the answers that were accepted.
    full.sql("UPDATE import_stages SET raw_output = :secret, raw_output_cut = 1, prompt_sha256 = :hash",
             secret=SECRET, hash=HASH)
    exchange = full.alice.post(f"/api/recipes/{recipe['id']}/prompt-exchanges", json={"operation_id": full.key()}).json()

    names = {"recipe_id": recipe["id"], "engineering_conversion_id": review["id"], "source_id": source["id"],
             "import_id": draft["id"], "run_id": run, "challenge_id": case["challenge_id"],
             "exchange_id": exchange["id"], "identity": "food:onion", "food_id": "food:onion"}
    asked = {"before": recipe["revision_id"], "after": recipe["revision_id"], "food": "food:onion", "q": "onion",
             "capability": "food.choice", "format": "json", "ingredient_id": recipe["document"]["ingredients"][0]["id"]}
    replies = {}
    for path, methods in full.platform.app.openapi()["paths"].items():
        if "get" not in methods:
            continue
        for proposal in (ranking, spans):
            url = path
            for name, value in {**names, "proposal_id": proposal["id"]}.items():
                url = url.replace("{" + name + "}", value)
            query = {field["name"]: asked[field["name"]] for field in methods["get"].get("parameters", [])
                     if field["in"] == "query" and field["name"] in asked}
            replies[url] = full.alice.get(url, params=query)
    for url in (f"/api/engineering-conversions/{review['id']}", f"/api/food-proposals/{ranking['id']}",
                f"/api/food-proposals/{spans['id']}", f"/api/image-sources/{source['id']}", "/api/evaluation-runs/" + run,
                f"/api/imports/{draft['id']}/check", f"/api/challenges/{case['challenge_id']}", "/api/learning/export"):
        assert replies[url].status_code == 200, (url, replies[url].text)

    allowed = p23b3.allow(full.alice)
    shown = p23b3.preview(full.alice).json()
    replies["training"] = p23b3.download(full.alice, shown)
    replies["challenge preview"] = full.alice.post("/api/challenges/export/preview", json={
        "challenge_ids": [case["challenge_id"]]})
    assert not replies["challenge preview"].json()["exclusions"]
    replies["challenges"] = full.export(case)
    bundle = {"manifest_id": "p09", "case_ids": p23b1a.TWO, "import_ids": [draft["id"], corrected["id"]]}
    replies["bundle preview"] = full.alice.post("/api/evaluation-bundles/preview", json=bundle)
    replies["bundle"] = p23b1a.export(full.alice, replies["bundle preview"].json(), import_ids=bundle["import_ids"])
    replies["exchange preview"] = full.alice.post(f"/api/recipes/{recipe['id']}/prompt-exchanges/preview", json={})
    replies["merge"] = full.alice.post("/api/foods/merges/preview", json={
        "source_id": "food:onion", "survivor_id": "food:yellow-onion"})
    for name in ("training", "challenges", "bundle preview", "bundle", "exchange preview", "merge", "challenge preview"):
        assert replies[name].status_code == 200, (name, replies[name].text)
    # A decision and a cancellation reply with the job too.
    replies["regenerate"] = full.alice.post(f"/api/engineering-conversions/{review['id']}/generate", json={
        "operation_id": full.key(), "version": review["version"]})
    replies["reject"] = full.alice.post(f"/api/engineering-conversions/{review['id']}/reject", json={
        "operation_id": full.key(), "version": review["version"]})
    assert allowed.status_code == replies["regenerate"].status_code == replies["reject"].status_code == 200
    manifest_text = json.dumps(create_platform_backup(full.platform.path, full.platform.path.parent / "b")["manifest"])
    own = [HASH, *(row["prompt_sha256"] for row in full.rows("SELECT prompt_sha256 FROM owned_jobs") if row["prompt_sha256"])]
    leaks = [name for name, reply in replies.items()
             if any(word in reply.text for word in (SECRET, "raw_output", "answer_cut", *own))]
    assert leaks == [] and SECRET not in manifest_text


def left(full):
    """Every word the file holds, in the form a dump writes it."""
    with closing(sqlite3.connect(full.platform.path)) as database:
        return "\n".join(database.iterdump())


def close(full, review):
    url = f"/api/engineering-conversions/{review['id']}"
    body = {"operation_id": full.key(), "version": full.alice.get(url).json()["version"]}
    assert full.alice.post(url + "/reject", json=body).status_code == 200


def test_removal_takes_the_answers(full):
    recipe, review, ranking, spans = full.recipe_with_jobs()
    other, *_ = full.recipe_with_jobs()
    source, draft = full.image(), full.imported(full.page("1 cup oats") + "<p>1 cup oats</p>")
    full.answered(json.dumps({"no": SECRET}))
    owners = {row["owner_id"]: row["owner_kind"] for row in full.rows("SELECT owner_id, owner_kind FROM owned_jobs")}
    assert len(owners) == 7 and all(answer and SECRET in answer for _, answer in full.answers())
    stage = "SELECT raw_output FROM import_stages WHERE import_id = :id"
    assert SECRET in full.rows(stage, id=draft["id"])[0]["raw_output"]

    # Closing a review keeps its answer. Only permanent removal takes it.
    close(full, review)
    assert len(full.answers()) == 7
    _, purged = full.purge(recipe["id"])
    assert purged.status_code == 200, purged.text
    gone = {review["id"], ranking["id"], spans["id"]}
    kept = {row["owner_id"] for row in full.rows("SELECT owner_id FROM owned_jobs WHERE answer IS NOT NULL")}
    assert kept == owners.keys() - gone and not gone & {
        row["owner_id"] for row in full.rows("SELECT owner_id FROM owned_jobs")}

    assert e03b1.remove(full.alice, source, 1, key=full.key()).status_code == 200
    assert "image_source" not in dict(full.answers())
    removed = full.alice.request("DELETE", f"/api/imports/{draft['id']}", json={"operation_id": full.key()})
    assert removed.status_code == 200, removed.text
    assert full.rows(stage, id=draft["id"]) == [{"raw_output": None}]
    assert full.alice.get(f"/api/recipes/{other['id']}").status_code == 200 and SECRET in left(full)
    full.sql("DELETE FROM owned_jobs")
    assert SECRET not in left(full)  # Nothing else had a copy.


@pytest.mark.parametrize("when", ["at the queue", "while polling", "while sending"])
def test_a_late_answer_to_a_removed_recipe_is_dropped(full, when):
    recipe = full.recipe("1 onion")
    review = full.convert(recipe)
    worker = full.worker()

    def remove():
        close(full, review)
        _, purged = full.purge(recipe["id"])
        assert purged.status_code == 200, purged.text
        [job] = full.rows("SELECT * FROM owned_jobs")
        assert (job["frozen_input"], job["prompt_sha256"], job["answer"], job["answer_cut"]) == ("", None, None, 0)

    if when == "while sending":
        p22a1b.blocked_tick(full, worker, remove)
        full.queue.complete(SECRET)
    else:
        full.tick(worker)
        assert len(full.rows("SELECT prompt_sha256 FROM owned_jobs")[0]["prompt_sha256"]) == 64
        full.queue.complete(SECRET)
        if when == "while polling":
            p22a1b.blocked_tick(full, worker, remove)
        else:
            remove()
    for _ in range(3):
        full.tick(worker)
    [job] = full.rows("SELECT * FROM owned_jobs")
    assert job["state"] == "cancelled"
    assert (job["prompt_sha256"], job["answer"], job["answer_cut"], job["result"]) == (None, None, 0, None)
    assert SECRET not in left(full)


# --- Restart and restore ------------------------------------------------------

def test_restart_and_restore_keep_answers_and_hashes(synthetic, tmp_path, queue, clock):
    path, copy = tmp_path / "live" / "platform.sqlite", tmp_path / "copy" / "platform.sqlite"
    long = "é" * (LIMIT + 1)

    def recorded(platform):
        return {"jobs": rows(platform, "SELECT id, answer, answer_cut, prompt_sha256 FROM owned_jobs ORDER BY rowid"),
                "events": [event["context"] for action in ("import.corrected", "import.rejected")
                           for event in observed(platform, action)]}

    with fixtures.installation(path, inference=Provider(queue.url)) as platform:
        bench = p22a1b.Bench(platform, queue, clock)
        finished(bench, "not json")
        finished(bench, long, owner="o2")
        platform.alice = bench.alice
        draft, _ = correct(bench.alice, capture(bench.alice), line(0, text="3 cups flour"))
        assert bench.alice.post(f"/api/imports/{draft['id']}/reject", json={
            "operation_id": "no", "draft_id": draft["draft_id"], "reason": "not_wanted"}).status_code == 200
        before = recorded(platform)
    assert [(job["answer"], job["answer_cut"]) for job in before["jobs"]] == [("not json", 0), (long[:LIMIT], 1)]
    assert len({job["prompt_sha256"] for job in before["jobs"]} - {None}) == 1
    assert before["events"] == [{"changed": '["ingredient"]'}, {"reason": "not_wanted"}]
    with fixtures.installation(path) as platform:
        assert recorded(platform) == before
    fixtures.restore_backup(path, copy)
    with fixtures.installation(copy) as platform:
        assert recorded(platform) == before
