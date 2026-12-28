"""Disposable loopback server for Playwright. Never uses a household database."""

import base64
import hashlib
import io
import json
import os
import signal
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time

from PIL import Image
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher
import uvicorn

# Nearly every journey registers a person, and the household's hash keeps the four cores of a CI runner busy for it.
# `accounts` makes its hasher at import, so this comes before it, as in `conftest.py`.
PasswordHash.recommended = classmethod(
    lambda cls: cls((Argon2Hasher(time_cost=1, memory_cost=8, parallelism=1),))
)

from platform_app import conversion_jobs, conversion_suggestions, import_routes, imports, queue_client
from platform_app.main import create_app
from platform_app.persistence import execute
from platform_app.public_url import FetchError
from platform_app.queue_client import Provider
from platform_app.recipes import read_recipe
from platform_app.worker import run
from platform_app.worker_ticks import Worker
from tests import disputed_page
from tests.fake_queue import FakeQueue
from tests.test_platform_b03b import card


# Requests whose first acknowledgement was dropped.
LOST = set()


def fixture_fetch(url):
    if url == "https://recipes.example/soup":
        return (b"<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul>"
                b"<h2>Steps</h2><p>Simmer</p>", "text/html", url)
    # The import fetches the versioned URL; a refresh fetches the saved origin, which drops the query.
    # The upstream therefore changes one step between the import and the refresh, with no shared counter.
    if url == "https://recipes.example/cake?version=1":
        return (b"<h1>Cake</h1><h2>Ingredients</h2><ul><li>Salt</li></ul>"
                b"<h2>Steps</h2><p>Simmer</p>", "text/html", url)
    if url == "https://recipes.example/cake":
        return (b"<h1>Cake</h1><h2>Ingredients</h2><ul><li>Salt</li></ul>"
                b"<h2>Steps</h2><p>Simmer gently</p>", "text/html", url)
    # Conflict fixture: the household edits one ingredient while the source changes the same one.
    if url == "https://recipes.example/conflict?version=1":
        return (b"<h1>Cake</h1><h2>Ingredients</h2><ul><li>Salt</li></ul>"
                b"<h2>Steps</h2><p>Simmer</p>", "text/html", url)
    if url == "https://recipes.example/conflict":
        return (b"<h1>Cake</h1><h2>Ingredients</h2><ul><li>Kosher salt</li></ul>"
                b"<h2>Steps</h2><p>Simmer gently</p>", "text/html", url)
    # Links that are pasted on Recipes. The first page needs no check, and the second never uses its flour.
    if url.startswith("https://kitchen.example/"):
        if "slow" in url:
            time.sleep(1.5)
        if "dal" in url:
            return card(["2 cups lentils", "1 tsp salt"], ["Boil the lentils.", "Add the salt."], title="Coconut dal"), "text/html", url
        if "stew" in url:
            return card(["2 cups flour", "1 lb beef"], ["Brown the beef."], title="Beef stew"), "text/html", url
        if "rice" in url:
            return card(["200 g rice", "50 g butter", "1 onion"],
                        ["Fry the onion for 8 minutes.", "Add the rice and the butter."],
                        title="Butter rice"), "text/html", url
    raise FetchError("The page is blocked. Paste it instead.")


def complete(queue, job, content, **extra):
    queue.complete(content, number=list(queue.jobs).index(job["id"]), **extra)


def newer_extractor():
    """The second extraction of a page reads its "20 g sugar" as "30 g sugar", as a later code version might."""
    current, seen = imports.extract_cards, set()

    def extract(raw, media_type, origin=None, **options):
        document, evidence = current(raw, media_type, origin, **options)
        if raw in seen:
            for candidate in evidence["candidates"]:
                for line in candidate["document"]["ingredients"]:
                    if line["text"] == "20 g sugar":
                        line["text"], line["interpretation"] = "30 g sugar", None
        seen.add(raw)
        return document, evidence

    return extract


slowed = set()


def graph(question, later):
    """One action per step. The first ingredient is split over the first two, and a later answer renames the last."""
    ingredients, steps = question["ingredients"], question["steps"]
    actions = [{"id": f"a{n}", "step_id": step["id"], "label": step["text"].split()[0].rstrip("."),
                "prerequisites": [f"a{n - 1}"] if n else [], "inputs": []} for n, step in enumerate(steps)]
    use = {"source": "ingredient", "source_id": ingredients[0]["id"]}
    actions[0]["inputs"].append({**use, "quantity": "60"})
    actions[1]["inputs"].append({**use, "remainder": True})
    actions[-1].update(passive_minutes="5", label="Rest longer" if later else actions[-1]["label"])
    if "Branch" in question["title"]:  # The second step starts by itself, which counts as a doubt.
        actions[1]["prerequisites"] = []
        if len(actions) > 2:
            actions[2]["prerequisites"] = ["a0", "a1"]
    if "Shared" in question["title"]:  # Two steps take one result, and nothing says how much. That blocks it.
        actions[0]["outputs"] = [{"id": "o0", "label": "Base"}]
        for action in actions[1:3]:
            action["inputs"].append({"source": "output", "source_id": "o0"})
    return {"decision": "graph", "engineering": {
        "totals": [{"ingredient_id": ingredients[0]["id"], "quantity": "100", "unit": "g"}], "actions": actions}}


def answer_late(queue, job):
    """The whole answer to a conversion, although its cook has just cancelled it."""
    if job["body"]["task"] == "graph-conversion":
        complete(queue, job, graph(json.loads(job["body"]["payload"]["messages"][1]["content"]), False))


ANSWERED = {}  # Graph answers given for each review.


def answer_evaluation(queue, job):
    """Answer a live evaluation request from its page headings.

    Validated generation leaves Roast Squash queued, so a cancel has finished cases to keep. The first
    hybrid request for Country Bread loses its acknowledgement, so there is something to resolve.
    An exact run gets every answer, with the model it names. `model-b` leaves out the soup's last ingredient.
    """
    spans = json.loads(job["body"]["payload"]["messages"][1]["content"])
    text = [span["text"] for span in spans]
    task, key = job["body"]["task"], job["body"]["idempotency_key"]
    model, extra = job["body"]["model_policy"].get("model"), {}
    if model:
        # The broker's own shape for a finished job.
        sha256 = hashlib.sha256(model.encode()).hexdigest()
        extra = {"resolved_model": model, "provenance": {
            "model_alias": model, "model_revision": f"{model}:{sha256[:12]}",
            "artifact_fingerprint": {"size": 100, "mtime_ns": 1, "sha256": sha256},
            "runtime_build": "llama.cpp-build-13581"}}
    if task == "hybrid-verification" and text[0] == "Country Bread" and key not in LOST:
        LOST.add(key)
        queue.lose_acknowledgement = True
        return
    start = text.index("Ingredients")
    middle = text.index("Steps" if "Steps" in text else "Directions")
    ingredients, steps = range(start + 1, middle), range(middle + 1, len(text))
    if model == "model-b" and text[0] == "Simple Lentil Soup":
        ingredients = ingredients[:-1]
    if task != "structured-generation":
        complete(queue, job, {"recipes": [{"title": 0, "ingredients": list(ingredients), "steps": list(steps)}]},
                 **extra)
    elif model or text[0] != "Roast Squash":
        complete(queue, job, {"title": text[0],
                              "ingredients": [{"text": text[i], "group": None} for i in ingredients],
                              "steps": [{"text": text[i], "group": None} for i in steps]}, **extra)


def term(field, start, end, kind, value=None, reason=None):
    return {"field": field, "start": start, "end": end, "kind": kind, "value": value, "reason": reason}


# Measurement reviews by line. "2 cups flour, sifted twice" first claims the wrong number, so it can be retried.
SPANS = {
    "🍋 2 cups flour, sifted twice": [
        term("quantity", 2, 3, "number", "2"), term("unit", 4, 8, "unit", "cup"), term("food", 9, 14, "words"),
        term("other", 0, 1, "unknown", reason="unfamiliar"), term("other", 16, 28, "unknown", reason="unfamiliar")],
    "2 glugs milk": [
        term("quantity", 0, 1, "number", "2"), term("unit", 2, 7, "unknown", reason="unfamiliar"),
        term("food", 8, 12, "words")],
    "2 cups flour, sifted twice": [
        term("quantity", 0, 1, "number", "3"), term("unit", 2, 6, "unit", "cup"), term("food", 7, 12, "words"),
        term("other", 14, 26, "unknown", reason="unfamiliar")],
}


def measurement_spans(question):
    """A term retry is answered correctly. An unlisted line is left unanswered."""
    if "term" in question:
        return [term("quantity", 0, 1, "number", "2")]
    return SPANS.get(question["line"])


def answer(queue, job):
    """Answer by task. A source, ingredient or step line saying HOLD stays queued.

    The first answer for a source with a line saying SLOW uses an hour of active time. A line saying DIFFER is
    followed by an answer that leaves out the last ingredient, so it conflicts with extraction.
    """
    queue.lose_acknowledgement = False
    if job["body"]["task"] == "image-recognition":
        # Only the disputed page is answered. Any other picture stays queued.
        url = job["body"]["payload"]["messages"][1]["content"][0]["image_url"]["url"]
        if Image.open(io.BytesIO(base64.b64decode(url.partition(",")[2]))).size == (1200, 1600):
            complete(queue, job, disputed_page.page())
        return
    if job["body"]["task"] == "graph-conversion":
        question = json.loads(job["body"]["payload"]["messages"][1]["content"])
        if any("LATE" in step["text"] for step in question["steps"]):
            job["status"] = "running"  # Its answer comes once a cook cancels it.
            return
        review = job["body"]["group_id"]
        # "HOLD ONCE" holds the first request only, so a journey can cancel it and ask again.
        held = [step["text"] for step in question["steps"] if "HOLD" in step["text"]]
        if held and not ("ONCE" in held[0] and review in ANSWERED):
            ANSWERED.setdefault(review, 0)
            return
        later = ANSWERED.get(review, 0) > 0
        ANSWERED[review] = ANSWERED.get(review, 0) + 1
        if "Puzzle" in question["title"]:
            complete(queue, job, {"decision": "unknown"})
            return
        job.update(created_at=100, started_at=112)
        complete(queue, job, graph(question, later))
        return
    if job["body"]["task"] in ("constrained-selection", "structured-generation", "hybrid-verification"):
        return answer_evaluation(queue, job)
    if job["body"]["task"] == "measurement-spans":
        terms = measurement_spans(json.loads(job["body"]["payload"]["messages"][1]["content"]))
        if terms:
            complete(queue, job, {"terms": terms})
        return
    if job["body"]["task"] == "food-rank":
        question = json.loads(job["body"]["payload"]["messages"][1]["content"])
        if "HOLD" not in question["line"]:
            ranked = [food["id"] for food in reversed(question["candidates"])]
            complete(queue, job, {"decision": "ranked", "food_ids": ranked})
        return
    system, user = (message["content"] for message in job["body"]["payload"]["messages"])
    spans = json.loads(user)
    text = [span["text"] for span in spans]
    if any("HOLD" in line for line in text):
        return
    seconds = 1
    if any("SLOW" in line for line in text) and user not in slowed:
        slowed.add(user)
        seconds = 3600
    extra = {"attempt_history": [{"id": 1, "attempt_number": 1, "started_at": 0, "ended_at": seconds}]}
    if job["body"]["task"] == "supplemental-notes":
        notes = [span["id"] for span in spans if "keeps" in span["text"]]
        complete(queue, job, {"notes": notes}, **extra)
        return
    # Import selection takes the lines between the fixture headings.
    if "Ingredients" not in text or "Steps" not in text:
        return
    start, middle = text.index("Ingredients"), text.index("Steps")
    end = next((i for i in range(middle + 1, len(text)) if text[i] == "Notes"), len(text))
    values = {"title": 0, "ingredients": [spans[i]["id"] for i in range(start + 1, middle)],
              "steps": [spans[i]["id"] for i in range(middle + 1, end)]}
    values["title"] = spans[0]["id"]
    if any("DIFFER" in line for line in text):
        values["ingredients"] = values["ingredients"][:-1]
    # A retry or a wider pass may ask for some fields only.
    asked = [name for name in values if f'"{name}":' in system] or list(values)
    complete(queue, job, {"recipes": [{name: values[name] for name in asked}]}, **extra)


def only_when_named(start):
    """Suggest a diagram only for an imported recipe with "Suggested" in its title.

    The queue here answers at once, so a journey that opens a draft of its own would find the suggestion instead.
    """
    def named(connection, actor, key, recipe_id, provider):
        title = read_recipe(connection, actor, recipe_id)["document"]["title"]
        if "Suggested" in title:
            start(connection, actor, key, recipe_id, provider)
            # It would wait for every import that another journey holds.
            for (draft,) in execute(connection, "SELECT id FROM conversions WHERE recipe_id = :id", id=recipe_id).all():
                conversion_jobs.adopt(connection, actor["household_id"], draft)

    return named


def main():
    conversion_suggestions.start = only_when_named(conversion_suggestions.start)
    import_routes.fetch_public = fixture_fetch
    imports.extract_cards = newer_extractor()
    queue_client.retry_delay = lambda backoff: 0.05  # The fake queue answers at once.
    memory = "/dev/shm" if os.access("/dev/shm", os.W_OK) else None  # Otherwise each save waits for the disk.
    with TemporaryDirectory(prefix="stockpot-platform-browser-", dir=memory) as directory:
        database = Path(directory).resolve() / "platform.sqlite"
        queue, stop = FakeQueue(), Event()
        queue.on_submit = lambda job: answer(queue, job)
        queue.on_cancel = lambda job: answer_late(queue, job)
        queue.health = (200, {"status": "ok", "state": "paused"})  # As the real one is before work arrives.
        # PLATFORM_TEST_PROVIDER=off serves the app as a household with no provider or worker has it.
        # PLATFORM_TEST_VERIFICATION sets the household's verification policy: always, uncertain or disabled.
        verification = os.environ.get("PLATFORM_TEST_VERIFICATION", "always")
        provider = None if os.environ.get("PLATFORM_TEST_PROVIDER") == "off" else Provider(
            queue.url, verification=verification, images=True)
        app = create_app(database, "p01-fixture", inference=provider)
        worker = None
        if provider:
            worker = Thread(target=run, args=(Worker(app.state.engine, provider), database, stop, 0.02))
            worker.start()
        try:
            # Playwright reuses connections. The default closes them after 5 idle seconds, sometimes as a request is sent.
            uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PLATFORM_TEST_API_PORT", "8019")),
                        timeout_keep_alive=120)
        finally:
            # Playwright signals the process group and uv can forward the same interrupt.
            # Once Uvicorn has stopped, let the worker, queue and engine finish cleanup.
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            stop.set()
            if worker:
                worker.join(15)
            queue.close()
            app.state.engine.dispose()


if __name__ == "__main__":
    main()
