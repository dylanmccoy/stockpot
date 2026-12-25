"""Check an evaluation bundle from a file, and import it whole.

Preview and import read the same bytes with one `check`, so they refuse the same things. Nothing in
the file is followed: a path or an instruction in it is text. Matching digests show that a file
agrees with itself, not who made it or whether what it says is true.
"""
import hashlib
import json
from pathlib import Path
import re
from typing import Any, TypedDict

from fastapi import Depends, Header, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from platform_app import evaluation_namespaces as namespaces, operations
from platform_app.database import read_transaction
from platform_app.evaluation_bundle import (
    BYTE_LIMIT, CASE_LIMIT, FAMILY, FORMAT, IMPORT_LIMIT, NAME, REASONS, VERSION, BundleAttachment, BundleEntry, Dataset,
    encode_bundle, is_moment, read_datasets, sealed_cases,
)
from platform_app.evaluation import LINE
from platform_app.lists import capped
from platform_app.span_resolution_benchmark import line_problem

SPLITS = ("representative", "challenge", "regression")
PROBLEM_LIMIT = 100
ACTION = "evaluation.import"
# A name from the file that is safe to repeat.
_FIELD = re.compile("[A-Za-z0-9_-]{1,64}")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _refused(problems):
    return HTTPException(422, {"message": "This file cannot be imported. Nothing was saved.",
                               **capped("fields", problems, PROBLEM_LIMIT)})


# --- Reading ----------------------------------------------------------------------

class _Repeated(ValueError):
    pass


def _once(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise _Repeated
    return fields


def _parse(data: bytes):
    """The JSON value of the file. Numbers without a value stay, and fail at their field."""
    try:
        # From text, because given bytes `json` also takes UTF-16, a byte order mark and half characters.
        return json.loads(data.decode("utf-8"), object_pairs_hook=_once)
    except UnicodeDecodeError:
        problem = "This file is not UTF-8 text."
    except _Repeated:
        problem = "An object in this file has the same field twice."
    except RecursionError:
        problem = "This file is nested too deeply."
    except ValueError:  # Broken JSON, or a whole number of thousands of digits.
        problem = "This file is not JSON that can be read. It may be cut off."
    raise _refused([{"field": "", "message": problem}])


# --- One value --------------------------------------------------------------------

class _Problems:
    """What is wrong, by place. A place is the keys and positions that lead to it."""

    def __init__(self, lines):
        self.found = {}
        self.lines = lines  # Whether the file may hold measurement lines.

    def add(self, place, message):
        self.found[place, message] = None

    @property
    def full(self):
        """More than are listed. The walk goes in file order, so it can stop."""
        return len(self.found) > PROBLEM_LIMIT

    def listed(self, root):
        orders = {}

        def position(problem):
            node: Any = root
            positions = []
            for part in problem[0]:
                if isinstance(node, dict):
                    if id(node) not in orders:
                        orders[id(node)] = {name: index for index, name in enumerate(node)}
                    positions.append(orders[id(node)].get(part, len(node)))  # A missing field comes last.
                    node = node.get(part)
                else:
                    positions.append(part)
                    node = node[part]
            return positions

        return [{"field": _written(place), "message": message}
                for place, message in sorted(self.found, key=position)]


def _written(place):
    """("entries", 0, "digest") as `entries[0].digest`."""
    return "".join(f"[{part}]" if isinstance(part, int) else f".{part}" for part in place).removeprefix(".")


def _is_text(value):
    try:
        return isinstance(value, str) and value.encode() is not None
    except UnicodeEncodeError:  # Half a character.
        return False


def _text(value, place, problems):
    if not _is_text(value):
        problems.add(place, "This must be text.")


def _text_or_null(value, place, problems):
    if value is not None and not _is_text(value):
        problems.add(place, "This must be text or null.")


def _written_text(value, place, problems):
    if not _is_text(value) or not value.strip():
        problems.add(place, "This must be text that is not blank.")


def _code(allowed, message):
    def check(value, place, problems):
        if not isinstance(value, str) or not allowed(value):
            problems.add(place, message)
    return check


def _choice(*choices):
    return _code(choices.__contains__, f"This must be {' or '.join(choices)}.")


def _correction(value, place, problems):
    if value is not None and value != "source_correction":
        problems.add(place, "This must be source_correction or null.")


def _version(value, place, problems):
    if type(value) is not int or value != VERSION:
        problems.add(place, f"This format version is not supported. Only version {VERSION} is.")


def _anything(value, place, problems):
    pass


def _record(fields):
    """An object with exactly these fields."""
    def check(value, place, problems):
        if not isinstance(value, dict):
            problems.add(place, "This must be an object.")
            return
        for name, item in value.items():
            if problems.full:
                return
            if name in fields:
                fields[name](item, (*place, name), problems)
            elif _FIELD.fullmatch(name):
                problems.add((*place, name), "The format has no such field.")
            else:
                problems.add(place, "This holds a field that the format does not have.")
        for name in fields:
            if name not in value:
                problems.add((*place, name), "This field is missing.")
    return check


def _list(item, *, least=0, most=None, limits=""):
    def check(value, place, problems):
        if not isinstance(value, list):
            problems.add(place, "This must be a list.")
        elif len(value) < least or most is not None and len(value) > most:
            problems.add(place, limits)
        else:
            for index, one in enumerate(value):
                if problems.full:
                    return
                item(one, (*place, index), problems)
    return check


_LINES = _list(_record({"text": _text, "group": _text_or_null}))
_NAMED = _code(NAME.fullmatch, "This must be 1 to 128 letters, digits, dots, colons, hyphens or underscores, "
                               "and start with a letter or digit.")
_LONG_NAME = _code(FAMILY.fullmatch, "This must be 1 to 200 letters, digits, dots, colons, slashes, hyphens or "
                                     "underscores, and start with a letter or digit.")
_SHARED = {
    "case_id": _NAMED,
    "split": _choice(*SPLITS),
    "source_family": _LONG_NAME,
    "input": _record({"media_type": _choice("text/html", "text/plain"), "origin": _text_or_null, "text": _text,
                      "sha256": _text}),
    "verification": _record({
        "review_level": _choice("verified"), "correction_origin": _correction, "verified_by": _written_text,
        "verified_at": _code(is_moment, "This must be a date and time, such as 2026-12-18T09:30:00Z."),
        "reason": _written_text}),
    "provenance": _text_or_null,
    "license": _text_or_null,
    # Another scorer or redaction version is a fact about the file, and is kept.
    "versions": _record({"dataset": _NAMED, "scorer": _LONG_NAME, "redaction": _LONG_NAME}),
    "digest": _text,
}
_ENTRY = _record({**_SHARED, "expected": _record({"title": _text, "ingredients": _LINES, "steps": _LINES})})
# `line_problem` checks what is inside these, once their form allows it.
_LINE_ENTRY = _record({
    **_SHARED, "task": _choice(LINE), "expected": _record({"terms": _list(_anything), "abstain": _list(_anything)}),
    "recorded_answer": _record({"terms": _list(_anything)})})
_ATTACHMENT = _record({"media_type": _choice("text/html", "text/plain"), "text": _text, "sha256": _text})


# --- The whole bundle -------------------------------------------------------------

def _entry(entry, place, problems):
    before = len(problems.found)
    line = problems.lines and isinstance(entry, dict) and "task" in entry
    (_LINE_ENTRY if line else _ENTRY)(entry, place, problems)
    if len(problems.found) > before:
        return  # Its form is wrong, so there is nothing certain to hash.
    if line and (problem := line_problem(entry["input"]["text"], entry["expected"], entry["recorded_answer"])):
        problems.add((*place, "expected"), problem)
    if entry["digest"] != _sha256(encode_bundle({name: entry[name] for name in entry if name != "digest"})):
        problems.add((*place, "digest"), "This does not match the entry. Something in it was changed.")


_BUNDLE = _record({
    "format": _code(FORMAT.__eq__, f"This must be {FORMAT}."),
    "version": _version,
    "entries": _list(_entry, least=1, most=CASE_LIMIT, limits=f"A bundle holds 1 to {CASE_LIMIT} cases."),
    "attachments": _list(_ATTACHMENT, most=IMPORT_LIMIT, limits=f"A bundle holds at most {IMPORT_LIMIT} sources."),
})


def _items(bundle, name, limit):
    """The objects in a list of the bundle by position, if it is a list of a size that was walked."""
    items = bundle.get(name) if isinstance(bundle, dict) else None
    return [(index, item) for index, item in enumerate(items) if isinstance(item, dict)] if (
        isinstance(items, list) and len(items) <= limit) else []


def _hashed(holder, place, problems):
    """The hash of the text in an input or attachment. The one beside it must be the same."""
    if not isinstance(holder, dict) or not _is_text(holder.get("text")):
        return None
    actual = _sha256(holder["text"].encode())
    if _is_text(holder.get("sha256")) and holder["sha256"] != actual:
        problems.add((*place, "sha256"), "This does not match the text beside it.")
    return actual


def _compare(cases, problems):
    """What only shows between two entries. `cases` holds the valid codes of each, and None for others."""
    seen: dict[tuple[str, str], Any] = {}

    def differs(kind, value, against):
        return value is not None and against is not None and seen.setdefault((kind, value), against) != against

    dataset = None
    for index, case in cases:
        place = ("entries", index)
        if case["case_id"] is not None and seen.setdefault(("id", case["case_id"]), index) != index:
            problems.add((*place, "case_id"), "Another case in this file has the same ID.")
        family = case["source_family"] and case["source_family"].casefold()
        if differs("family", family, case["split"]):
            problems.add((*place, "source_family"), "This family is also in another split.")
        if differs("input", case["input_sha256"], case["split"]):
            problems.add((*place, "input", "sha256"), "A case in another split has the same input.")
        dataset = dataset or case["dataset"]
        if case["dataset"] not in (None, dataset):
            problems.add((*place, "versions", "dataset"), "All cases in a file must come from one dataset version.")


def _refuse_sealed(cases, sources, datasets, problems):
    """Refuse whatever is related to a held-out case here. The message says no more than an export does."""
    imported = [{"id": index, "split": "representative", "input_sha256": case["input_sha256"],
                 "source_family": case["source_family"] or f"\0{index}"} for index, case in cases]
    # A registered dataset always has a name, so this one cannot be confused with it.
    sealed = sealed_cases({**datasets, "": Dataset(None, {"cases": imported})})
    for index, _ in cases:
        if ("", index) in sealed.cases:
            problems.add(("entries", index), REASONS["sealed"])
    for index, digest in sources:
        if digest in sealed.inputs:
            problems.add(("attachments", index), REASONS["sealed"])


def _codes(entry, digest):
    """What entries are compared by. A value with the wrong form is None, and has its own problem."""
    def code(holder, name, form):
        value = holder.get(name) if isinstance(holder, dict) else None
        return value if isinstance(value, str) and form(value) else None
    return {"case_id": code(entry, "case_id", NAME.fullmatch), "split": code(entry, "split", SPLITS.__contains__),
            "source_family": code(entry, "source_family", FAMILY.fullmatch), "input_sha256": digest,
            "dataset": code(entry.get("versions"), "dataset", NAME.fullmatch)}


def check(data: bytes, *, lines=False) -> dict[str, Any]:
    """The bundle in these bytes, or a refusal that names every problem up to a limit.

    The app cannot replay a measurement line, so only `unpack` allows `lines`.
    """
    datasets = read_datasets()
    bundle, problems = _parse(data), _Problems(lines)
    _BUNDLE(bundle, (), problems)
    cases = [(index, _codes(entry, _hashed(entry.get("input"), ("entries", index, "input"), problems)))
             for index, entry in _items(bundle, "entries", CASE_LIMIT)]
    sources = [(index, _hashed(source, ("attachments", index), problems))
               for index, source in _items(bundle, "attachments", IMPORT_LIMIT)]
    _compare(cases, problems)
    _refuse_sealed(cases, sources, datasets, problems)
    if problems.found:
        listed = problems.listed(bundle)
        raise _refused(listed)
    return bundle


def unpack(source: Path, folder: Path):
    """Write the cases of a bundle to an empty folder that `evaluation replay` reads. Nothing if a check fails."""
    if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
        raise ValueError("The folder is not empty.")
    with source.open("rb") as file:
        data = file.read(BYTE_LIMIT + 1)
    if len(data) > BYTE_LIMIT:
        raise ValueError("The bundle is larger than 10 MiB.")
    bundle = check(data, lines=True)
    folder.mkdir(parents=True, exist_ok=True)
    return namespaces.write_manifest(bundle["entries"], folder)


def preview(data: bytes):
    """What an import of these bytes would publish. Writes nothing."""
    bundle = check(data)
    entries = sorted(bundle["entries"], key=lambda entry: entry["case_id"])
    return {
        "dataset_version": entries[0]["versions"]["dataset"], "byte_size": len(data), "case_count": len(entries),
        "attachment_count": len(bundle["attachments"]),
        "split_counts": {split: sum(entry["split"] == split for entry in entries) for split in SPLITS},
        "cases": [{"case_id": entry["case_id"], "title": entry["expected"]["title"], "split": entry["split"],
                   "source_family": entry["source_family"], "license": entry["license"],
                   "verified_by": entry["verification"]["verified_by"],
                   "verified_at": entry["verification"]["verified_at"]} for entry in entries],
    }


def publish(engine, actor, key, data: bytes):
    """Publish every case in one transaction, or none."""
    same = {"sha256": _sha256(data)}
    # A retry gets its answer without another check, whose rules may have changed since.
    with read_transaction(engine) as connection:
        saved = operations.prior(connection, actor, key, ACTION, same)
    if saved is not None:
        return saved
    bundle = check(data)
    return operations.run(engine, actor, key, ACTION, same,
                          lambda connection: namespaces.publish(connection, actor, bundle, len(data)), about=[])


async def _body(request: Request) -> bytes:
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > BYTE_LIMIT:
            raise HTTPException(413, {"message": "This file is larger than 10 MiB.", "byte_limit": BYTE_LIMIT})
        data.extend(chunk)
    return bytes(data)


class CheckedCase(TypedDict):
    """A case in a file that nobody imported yet. All of it is what the file says."""
    case_id: str
    title: str
    split: str
    source_family: str
    license: str | None
    verified_by: str
    verified_at: str


class CheckedBundle(TypedDict):
    dataset_version: str
    byte_size: int
    case_count: int
    attachment_count: int
    split_counts: dict[str, int]
    cases: list[CheckedCase]


class PublishedDataset(TypedDict):
    namespace_id: str
    dataset_version: str
    case_count: int
    attachment_count: int


class ImportedDataset(PublishedDataset):
    byte_size: int
    created_at: str


class ImportedDatasetList(TypedDict):
    namespaces: list[ImportedDataset]
    namespaces_truncated: bool


class OpenedDataset(ImportedDataset):
    entries: list[BundleEntry]
    attachments: list[BundleAttachment]


def install(app, authenticate, engine):
    @app.post("/api/evaluation-bundles/import/preview", responses={200: {"model": CheckedBundle}})
    async def preview_bundle_import(request: Request, actor=Depends(authenticate)):
        return await run_in_threadpool(preview, await _body(request))

    @app.post("/api/evaluation-bundles/import", status_code=201, responses={201: {"model": PublishedDataset}})
    async def import_bundle(request: Request, x_operation_key: str = Header(min_length=1, max_length=128),
                            actor=Depends(authenticate)):
        operations.client_key(x_operation_key)
        return await run_in_threadpool(publish, engine, actor, x_operation_key, await _body(request))

    @app.get("/api/evaluation-namespaces", responses={200: {"model": ImportedDatasetList}})
    def evaluation_namespaces(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return namespaces.summaries(connection, actor)

    @app.get("/api/evaluation-namespaces/{namespace_id}", responses={200: {"model": OpenedDataset}})
    def evaluation_namespace(namespace_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return namespaces.read(connection, actor, namespace_id)
