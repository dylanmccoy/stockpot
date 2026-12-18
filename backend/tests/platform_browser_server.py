"""Disposable loopback server for Playwright. Never uses a household database."""

from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn

from platform_app.main import create_app


def main():
    with TemporaryDirectory(prefix="stockpot-platform-browser-") as directory:
        app = create_app(Path(directory) / "platform.sqlite", "p01-fixture")
        try:
            uvicorn.run(app, host="127.0.0.1", port=8019)
        finally:
            app.state.engine.dispose()


if __name__ == "__main__":
    main()
