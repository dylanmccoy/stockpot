"""Log a failure in the worker without the words that were being worked on.

The message of an exception can quote its input: pydantic shows the refused value, and SQLAlchemy every
bound one. Here those are a model's answer or a household's recipe.
"""
import logging
import sqlite3
import sys
import traceback

log = logging.getLogger("stockpot.worker")


def log_failure(message, *args):
    """Call while handling an exception. Logs its kind, SQLite's own reason if any, and where it was raised."""
    error = sys.exc_info()[1]
    assert error is not None
    cause = getattr(error, "orig", error)  # SQLAlchemy wraps SQLite's error, which names columns and no value.
    reason = f": {cause}" if isinstance(cause, sqlite3.Error) else ""
    log.error(message + "\n%s%s%s", *args, "".join(traceback.format_tb(error.__traceback__)),
              type(error).__name__, reason)
