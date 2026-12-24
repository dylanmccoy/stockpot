"""Print the platform's OpenAPI schema, which the client's types are made from.

Run `npm run api:types` in frontend/ instead of this. It needs no server and no database of yours.
"""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from platform_app.main import create_app


def describe(app) -> str:
    """The schema as text. Sorted, so that branches with different routes change different lines."""
    return json.dumps(app.openapi(), sort_keys=True)


def main():
    with TemporaryDirectory() as folder:
        app = create_app(Path(folder) / "platform.sqlite")
        try:
            sys.stdout.write(describe(app))
        finally:
            app.state.engine.dispose()


if __name__ == "__main__":
    main()
