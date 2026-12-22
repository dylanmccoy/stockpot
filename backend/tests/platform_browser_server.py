"""Disposable loopback server for Playwright. Never uses a household database."""

import json
import os
import signal
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread

import uvicorn

from platform_app.main import create_app
from platform_app.public_url import FetchError
from platform_app.queue_client import Provider
from platform_app.worker import Worker, run
import platform_app.main as platform_main
from tests.fake_queue import FakeQueue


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
    raise FetchError("The page is blocked. Paste it instead.")


def complete(queue, job, content):
    queue.complete(content, number=list(queue.jobs).index(job["id"]))


def answer(queue, job):
    """Answer by task. A source or ingredient line saying HOLD stays queued."""
    if job["body"]["task"] == "food-rank":
        question = json.loads(job["body"]["payload"]["messages"][1]["content"])
        if "HOLD" not in question["line"]:
            ranked = [food["id"] for food in reversed(question["candidates"])]
            complete(queue, job, {"decision": "ranked", "food_ids": ranked})
        return
    # Import selection takes the lines between the fixture headings.
    spans = json.loads(job["body"]["payload"]["messages"][1]["content"])
    text = [span["text"] for span in spans]
    if any("HOLD" in line for line in text) or "Ingredients" not in text or "Steps" not in text:
        return
    start, middle = text.index("Ingredients"), text.index("Steps")
    complete(queue, job, {"recipes": [{"title": 0, "ingredients": list(range(start + 1, middle)),
                                       "steps": list(range(middle + 1, len(text)))}]})


def main():
    platform_main.fetch_public = fixture_fetch
    with TemporaryDirectory(prefix="stockpot-platform-browser-") as directory:
        database = Path(directory).resolve() / "platform.sqlite"
        queue, stop = FakeQueue(), Event()
        queue.on_submit = lambda job: answer(queue, job)
        # PLATFORM_TEST_PROVIDER=off serves the app as a household with no provider or worker has it.
        provider = None if os.environ.get("PLATFORM_TEST_PROVIDER") == "off" else Provider(queue.url)
        app = create_app(database, "p01-fixture", inference=provider)
        worker = None
        if provider:
            worker = Thread(target=run, args=(Worker(app.state.engine, Provider(queue.url)), database, stop, 0.2))
            worker.start()
        try:
            uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PLATFORM_TEST_API_PORT", "8019")))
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
