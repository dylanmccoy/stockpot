"""Disposable loopback server for Playwright. Never uses a household database."""

import os
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn

from platform_app.main import create_app
from platform_app.public_url import FetchError
import platform_app.main as platform_main


def fixture_fetch(url):
    if url == "https://recipes.example/soup":
        return (b"<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul>"
                b"<h2>Steps</h2><p>Simmer</p>", "text/html", url)
    raise FetchError("The page is blocked. Paste it instead.")


def main():
    platform_main.fetch_public = fixture_fetch
    with TemporaryDirectory(prefix="stockpot-platform-browser-") as directory:
        app = create_app(Path(directory) / "platform.sqlite", "p01-fixture")
        try:
            uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PLATFORM_TEST_API_PORT", "8019")))
        finally:
            app.state.engine.dispose()


if __name__ == "__main__":
    main()
