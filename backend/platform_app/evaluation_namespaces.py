"""Imported evaluation cases, one namespace for each imported bundle.

`evaluation_import` checks a bundle before it gets here. The cases can be read and replayed offline
by their own household, and nothing else uses them. What the file says about permission, license
and verification is kept as its claim.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID

from fastapi import HTTPException

from platform_app.database import one, read_transaction
from platform_app.lists import capped
from platform_app.persistence import encode, execute, uid

LIST_LIMIT = 100
_SUMMARY = """SELECT id AS namespace_id, dataset_version, case_count,
    json_array_length(attachments) AS attachment_count, byte_size, created_at FROM evaluation_namespaces"""


def publish(connection, actor, bundle, byte_size):
    """Store a checked bundle as a new namespace. The caller owns the transaction."""
    entries = sorted(bundle["entries"], key=lambda entry: entry["case_id"])
    # The order of an export, so that the same content always reads back the same.
    attachments = sorted(bundle["attachments"], key=lambda source: source["sha256"])
    summary = {"namespace_id": uid(), "dataset_version": entries[0]["versions"]["dataset"], "case_count": len(entries)}
    execute(connection, """INSERT INTO evaluation_namespaces (id, household_id, actor_id, dataset_version, case_count,
        byte_size, attachments, created_at) VALUES (:namespace_id, :household, :actor, :dataset_version, :case_count,
        :byte_size, :attachments, :at)""", **summary, household=actor["household_id"], actor=actor["id"],
        byte_size=byte_size, attachments=encode(attachments), at=datetime.now(timezone.utc).isoformat())
    for entry in entries:
        execute(connection, """INSERT INTO evaluation_namespace_cases (namespace_id, household_id, case_id, entry)
            VALUES (:namespace, :household, :case, :entry)""", namespace=summary["namespace_id"],
            household=actor["household_id"], case=entry["case_id"], entry=encode(entry))
    return {**summary, "attachment_count": len(attachments)}


def summaries(connection, actor):
    rows = execute(connection, _SUMMARY + " WHERE household_id = :household ORDER BY rowid DESC LIMIT :limit",
                   household=actor["household_id"], limit=LIST_LIMIT + 1).mappings()
    return capped("namespaces", [dict(row) for row in rows], LIST_LIMIT)


def not_found():
    return HTTPException(404, "These imported cases were not found.")


def is_id(value):
    """Whether a name has the form of a namespace ID, which no registered dataset has."""
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def _entries(connection, actor, namespace_id):
    rows = execute(connection, """SELECT entry FROM evaluation_namespace_cases
        WHERE namespace_id = :id AND household_id = :household ORDER BY case_id""",
        id=namespace_id, household=actor["household_id"])
    return [json.loads(entry) for entry, in rows]


def read(connection, actor, namespace_id):
    where = " WHERE id = :id AND household_id = :household"
    ids = {"id": namespace_id, "household": actor["household_id"]}
    summary = one(connection, _SUMMARY + where, **ids)
    if summary is None:
        raise not_found()
    stored = one(connection, "SELECT attachments FROM evaluation_namespaces" + where, **ids)
    return {**summary, "entries": _entries(connection, actor, namespace_id),
            "attachments": json.loads(stored["attachments"])}


def _case(entry, input_path):
    """The case as `evaluation.load_manifest` reads one. A measurement line also has its task and recorded answer."""
    verification, page = dict(entry["verification"]), entry["input"]
    return {
        "id": entry["case_id"], "split": entry["split"], "source_family": entry["source_family"],
        "input_path": input_path, "input_sha256": page["sha256"], "media_type": page["media_type"],
        "origin": page["origin"], "review_level": verification.pop("review_level"),
        "correction_origin": verification.pop("correction_origin"),
        "verification": {**verification, "source_digest": page["sha256"]}, "expected": entry["expected"],
        **{name: entry[name] for name in ("task", "recorded_answer") if name in entry},
    }


def write_manifest(entries, folder: Path):
    """Write the entries of a checked bundle to an empty folder, as a manifest with its inputs. Gives its path.

    Files are named by position, so no text from a bundle becomes a path. The same entries always
    make the same bytes.
    """
    cases = []
    for position, entry in enumerate(entries, 1):
        name = f"{position}.input"
        (folder / name).write_bytes(entry["input"]["text"].encode())
        cases.append(_case(entry, name))
    path = folder / "manifest.json"
    path.write_bytes(encode({"schema_version": 1, "dataset_version": entries[0]["versions"]["dataset"],
                             "cases": cases}).encode())
    return path


@contextmanager
def manifest_file(engine, actor, namespace_id):
    """A manifest of the namespace in a folder that lasts for this block. None if this household has no such one."""
    with read_transaction(engine) as connection:
        entries = _entries(connection, actor, namespace_id)
    if not entries:
        yield None
        return
    try:
        folder = TemporaryDirectory(prefix="stockpot-namespace-")
    except OSError as exc:
        raise _unprepared() from exc
    with folder as directory:
        try:
            path = write_manifest(entries, Path(directory))
        except OSError as exc:
            raise _unprepared() from exc
        yield path


def _unprepared():
    return HTTPException(503, "The imported cases could not be prepared for a replay. Try again.")
