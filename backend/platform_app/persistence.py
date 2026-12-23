"""Small shared persistence helpers."""
import json
from uuid import uuid4

from sqlalchemy import text


def uid():
    return str(uuid4())


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def storable(value):
    """Text that SQLite can save. A lone surrogate, which a model can answer with, becomes `?`."""
    return value.encode("utf-8", "replace").decode()


def execute(connection, sql, **params):
    return connection.execute(text(sql), params)
