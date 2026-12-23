"""Small shared persistence helpers."""
import json
import secrets
from uuid import uuid4

from sqlalchemy import text


def uid():
    return str(uuid4())


def new_version():
    """For a record that can be deleted and made again. Counting up could repeat a version."""
    return secrets.randbelow(2**53 - 1) + 1


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def execute(connection, sql, **params):
    return connection.execute(text(sql), params)
