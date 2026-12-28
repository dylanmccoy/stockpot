"""What each household reads from a database, in a few numbers that an update compares.

The release before and after an update read one copy of the database. If they differ, the update goes back. So a part
holds only what is stored, such as IDs, names and amounts. What is worked out from that may change for a good reason.
Raise the version of a part when its content changes. Only equal versions are compared. The result names no record.
"""
import asyncio
from collections.abc import Callable
from datetime import date, timedelta
import hashlib
import json
from pathlib import Path
import time
from typing import NamedTuple
from urllib.parse import urlencode

from platform_app import accounts, planned_meals
from platform_app.database import read_transaction, write_transaction
from platform_app.main import create_app
from platform_app.persistence import execute


class _NoAnswer(RuntimeError):
    """Its text names only a route."""


class Part(NamedTuple):
    version: int
    read: Callable  # Takes `get`, which asks a route, and the days with planned meals. Returns a list.


def _picked(rows, *names):
    return [[row[name] for name in names] for row in rows]


async def _recipes(get, _):
    found = (await get("/api/recipes", include_archived="true"))["recipes"]
    return [[*fields, sorted(tag["name"] for tag in recipe["tags"])] for recipe, fields in zip(
        found, _picked(found, "id", "revision_id", "title", "archived"), strict=True)]


async def _stock(get, _):
    foods = (await get("/api/stock", view="all"))["foods"]
    return [[food["id"], *fields] for food in foods
            for fields in _picked(food["balances"], "unit", "state", "basis", "value", "version")]


async def _shopping(get, _):
    """Without what was bought, which is a list of the last few."""
    return _picked((await get("/api/shopping-list"))["items"], "id", "name", "amount", "unit", "ticked_at", "version")


async def _plans(get, days):
    found, end = [], None
    for first in days:
        if end and first <= end:
            continue
        end = min(days[-1], first + timedelta(days=planned_meals.RANGE_LIMIT - 1))
        rows = (await get("/api/planned-meals", start_on=first.isoformat(), end_on=end.isoformat()))["planned_meals"]
        found += _picked(rows, "id", "planned_on", "slot", "recipe_id", "meal_id", "portions", "version")
    return found


async def _cooks(get, _):
    """Without the done steps, because a timer that runs out between two readings changes them."""
    return [[cook["id"], cook["version"], sorted(part["recipe_id"] for part in cook["parts"]),
             _picked(cook["timers"], "id", "label", "state", "duration_seconds")]
            for cook in (await get("/api/cook-sessions"))["cook_sessions"]]


PARTS = {"recipes": Part(1, _recipes), "stock": Part(1, _stock), "shopping": Part(1, _shopping),
         "plans": Part(1, _plans), "cooks": Part(1, _cooks)}


def read(path: Path):
    """Lines of `part/version/household` with how many rows it has and their digest. The path must be a copy: it is
    signed in to."""
    app = create_app(path)
    engine = app.state.engine
    try:
        with read_transaction(engine) as connection:
            people = execute(connection, "SELECT household_id, min(id) AS id FROM users GROUP BY household_id ORDER BY 1").all()
        lines = [("households/1/all", str(len(people)))]
        for number, (household, person) in enumerate(people, 1):
            with write_transaction(engine) as connection:
                token = accounts.start_session(connection, person, int(time.time()))["token"]
            for name, found in asyncio.run(_read_all(app, token, _days(engine, household))):
                rows = sorted(json.dumps(row, sort_keys=True) for row in found)  # Another order is no other content.
                digest = hashlib.sha256("\n".join(rows).encode()).hexdigest()
                lines.append((f"{name}/{PARTS[name].version}/{number}", f"{len(found)} {digest}"))
        return lines
    finally:
        engine.dispose()


def _days(engine, household):
    with read_transaction(engine) as connection:
        found = execute(connection, "SELECT DISTINCT planned_on FROM planned_meals WHERE household_id = :household "
                                    "ORDER BY 1", household=household).scalars().all()
    return [date.fromisoformat(day) for day in found]


async def _read_all(app, token, days):
    async def get(path, **query):
        return await _get(app, path, query, token)
    return [(name, await _read_part(name, part, get, days)) for name, part in PARTS.items()]


async def _read_part(name, part, get, days):
    try:
        return await part.read(get, days)
    except _NoAnswer:
        raise
    except Exception as exc:  # Its text can quote a record, and the caller keeps it in a log.
        raise RuntimeError(f"{name} cannot be read: {type(exc).__name__}") from None


async def _get(app, path, query, token):
    """Ask the app as a browser would, without a port."""
    status, body = None, b""
    asked = [{"type": "http.request", "body": b"", "more_body": False}]

    async def receive():
        return asked.pop() if asked else await asyncio.Event().wait()

    async def send(message):
        nonlocal status, body
        if message["type"] == "http.response.start":
            status = message["status"]
        else:
            body += message.get("body", b"")
    await app({"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
               "path": path, "raw_path": path.encode(), "root_path": "", "query_string": urlencode(query).encode(),
               "headers": [(b"host", b"localhost"), (b"authorization", f"Bearer {token}".encode())],
               "client": ("127.0.0.1", 1), "server": ("127.0.0.1", 80)}, receive, send)
    if status != 200:
        raise _NoAnswer(f"GET {path} answers {status}")
    return json.loads(body)
