"""Redacted evaluation bundles: choose verified development cases, preview the exact file, download it.

Preview and export call one `build` over current data, so they refuse the same things and
the digest of a preview names one exact file. Nothing here writes to the database.
"""
import argparse
from collections import defaultdict
from datetime import datetime
import hashlib
import json
import math
from pathlib import Path
import re
import sys
from typing import Any, Literal, NamedTuple, TypedDict, cast

from fastapi import Depends, HTTPException, Query, Response
from pydantic import Field, ValidationInfo, field_validator

from platform_app import evaluation, evaluation_runs, source_blobs, source_families
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.lists import capped
from platform_app.persistence import execute
from platform_app.prompt_exchange import REDACTED, redact_text, refuse_leaks, refuse_split_keys, walk
from platform_app.refusals import refuse
from platform_app.session_values import LONG_TOKEN, NESTED_SESSIONS, SESSIONS, UUID, mark
from platform_app.stale import stale_edit

FORMAT, VERSION = "stockpot-evaluation-bundle", 1
# Names the rules of `_redact`. A change to them, to `redact_text` or to `session_values`, needs a new name.
REDACTION = "bundle-redaction/2"
CASE_LIMIT, IMPORT_LIMIT, BYTE_LIMIT = 500, 10, 10 * 1024 * 1024
LISTED_CASES, LISTED_IMPORTS = 1000, 100
FILE_NAME = "stockpot-evaluation-bundle-v1.json"

REASONS = {
    "sealed": "Held back for final testing, together with everything related to it.",
    "household_preference_excluded": "This is a household preference, not a check against the source.",
    "unreviewed": "Not reviewed yet.",
    "accepted_not_verified": "Accepted, but not checked against its source.",
    "missing_or_mismatched_verification": "Its verification is missing or names another source.",
    "username_in_recipe": "Its recipe contains a word that is also a username in this household.",
    "not_text": "This source is not readable text.",
}

# Sent unchanged. A field missing here is redacted.
_CODES = frozenset({
    "case_id", "split", "source_family", "input.media_type", "verification.review_level",
    "verification.correction_origin", "verification.verified_at", "versions.dataset", "versions.scorer",
    "versions.redaction", "media_type",
    # Of a measurement line.
    "task", "expected.terms[].field", "expected.abstain[]", "recorded_answer.terms[].field",
    "recorded_answer.terms[].kind", "recorded_answer.terms[].reason",
})
_POSITION = re.compile(r"\[[0-9]+\]")
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
FAMILY = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}")
_MOMENT = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,6})?)?"
                     r"(?:Z|[+-][0-9]{2}:[0-9]{2})?")


def encode_bundle(value) -> bytes:
    """The canonical form. Digests, the preview and the file all use it."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# --- Reading cases ----------------------------------------------------------------

class Dataset(NamedTuple):
    path: Any
    manifest: dict[str, Any]


def read_datasets() -> dict[str, Dataset]:
    """Every dataset this household can read. All are needed, because a held-out case in one seals others."""
    try:
        return {manifest_id: Dataset(path, evaluation.load_manifest(path))
                for manifest_id, path in sorted(evaluation_runs.MANIFESTS.items())}
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The registered manifest cannot be read") from exc


def _case_page(dataset, case) -> bytes:
    try:
        page = evaluation.case_input(dataset.path, case)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The registered manifest cannot be read") from exc
    if _sha256(page) != case["input_sha256"]:  # Changed since the manifest was read.
        raise HTTPException(503, "The registered manifest cannot be read")
    return page


class Sealed(NamedTuple):
    cases: set[tuple[str, str]]
    inputs: set[str]
    families: set[str]


def sealed_cases(datasets, split="held_out", families=source_families.NONE) -> Sealed:
    """Every case related to one of `split` by family or equal input, through any number of steps.

    Only recorded hashes are compared. No held-out file is opened. `families` are the household's own
    names and pages, which can relate two cases that the datasets keep apart.
    """
    related, waiting = defaultdict(list), []
    for family, digest in families.pages:
        links = [("family", families.family(family)), ("input", digest.casefold())]
        for link in links:
            related[link].append((None, links))
    for manifest_id, dataset in datasets.items():
        for case in dataset.manifest["cases"]:
            links = [("family", families.family(case["source_family"]))]
            if isinstance(case.get("input_sha256"), str) and case["input_sha256"]:
                links.append(("input", case["input_sha256"].casefold()))
            entry = (manifest_id, case["id"]), links
            for link in links:
                related[link].append(entry)
            if case["split"] == split:
                waiting.append(entry)
    cases, seen = set(), set()
    while waiting:
        key, links = waiting.pop()
        if key:
            cases.add(key)
        for link in links:
            if link not in seen:
                seen.add(link)
                waiting.extend(related[link])
    return Sealed(cases, {value for kind, value in seen if kind == "input"},
                  {value for kind, value in seen if kind == "family"})


def _ineligible(manifest_id, case, sealed):
    """The first reason that needs no content. Sealed comes first, so nothing else describes such a case."""
    return "sealed" if (manifest_id, case["id"]) in sealed.cases else evaluation.exclusion_reason(case)


# --- Redaction --------------------------------------------------------------------

class Identifiers:
    """What names this household. IDs are found anywhere, usernames as whole words."""

    def __init__(self, household_id, members):
        ids = [household_id, *(member["id"] for member in members)]
        self.ids = re.compile("|".join(map(re.escape, ids)), re.I)
        names = sorted((member["username"] for member in members), key=len, reverse=True)
        self.names = re.compile(rf"(?<!\w)(?:{'|'.join(map(re.escape, names))})(?!\w)", re.I)
        # A name such as "redacted" must not match a mark that is already there.
        self.names_or_mark = re.compile(rf"{re.escape(REDACTED)}|{self.names.pattern}", re.I)


def _redact(value: str, identifiers: Identifiers) -> tuple[str, int, list[str]]:
    """The text without credentials, contact details and household identifiers, and what was removed."""
    text, count, kinds = redact_text(value, (
        *SESSIONS, ("identifier", identifiers.ids, mark), ("identifier", UUID, mark), LONG_TOKEN),
        first=NESTED_SESSIONS)
    # Usernames go last, so that an address holding one is removed whole.
    named = 0

    def unnamed(match):
        nonlocal named
        if match[0].startswith("["):
            return match[0]
        named += 1
        return REDACTED

    text = identifiers.names_or_mark.sub(unnamed, text)
    return text, count + named, sorted({*kinds, "username"} if named else kinds)


def _cleaned(record, identifiers, kind, record_id, removals) -> dict[str, Any]:
    """The record with every text field redacted. Adds what was removed to `removals`."""
    def visit(path, field, value):
        if _POSITION.sub("[]", path) in _CODES:
            return value
        text, count, kinds = _redact(value, identifiers)
        if count:
            removals.append({"kind": kind, "id": record_id, "path": path, "categories": kinds, "count": count})
        return text
    return cast(dict[str, Any], walk(record, visit))


# --- One entry --------------------------------------------------------------------

class _Unsupported(Exception):
    """The case does not fit a v1 entry. The message names the field, never its content."""


def _refuse_unwritable(case):
    """JSON has no form for these numbers and UTF-8 none for half a character, so nothing is built."""
    def visit(value, path):
        if isinstance(value, dict):
            for key, item in value.items():
                visit(key, path)
                visit(item, f"{path}.{key}")
        elif isinstance(value, list):
            for index, item in enumerate(value):
                visit(item, f"{path}[{index}]")
        elif isinstance(value, float) and not math.isfinite(value):
            raise HTTPException(422, _printable(f"{case['id']}: {path} is not a finite number."))
        elif isinstance(value, str) and _printable(value) != value:
            raise HTTPException(422, _printable(f"{case['id']}: {path} holds text that cannot be saved."))
    for name in ("expected", "verification", "origin", "provenance", "license"):
        visit(case.get(name), name)


def _printable(value: str) -> str:
    return value.encode("utf-8", "replace").decode("utf-8")


def _code(field, value, allowed):
    if not isinstance(value, str) or not allowed(value):
        raise _Unsupported(f"{field} has a form that an export cannot hold")
    return value


def _written_code(field, value, form, identifiers):
    """A code that someone wrote. It leaves unchanged, so one that would need redaction is refused."""
    _code(field, value, form.fullmatch)
    unnamed = UUID.sub("", value)
    # Numbers in a name can look like a phone number, so that finding says nothing here.
    _, long_token, replace = LONG_TOKEN
    if set(redact_text(value, SESSIONS, NESTED_SESSIONS)[2]) - {"phone"} or long_token.sub(replace, unnamed) != unnamed:
        raise _Unsupported(f"{field} looks like it holds a secret or an address")
    if identifiers.ids.search(value) or identifiers.names.search(value):
        raise _Unsupported(f"{field} holds a name or an ID of this household")
    return value


def _text(field, value, *, optional=False):
    if optional and (value is None or isinstance(value, str) and not value.strip()):
        return None
    if not isinstance(value, str):
        raise _Unsupported(f"{field} is not text")
    return value


def _fields(field, value, names):
    if not isinstance(value, dict) or value.keys() != names:
        raise _Unsupported(f"{field} has a missing or further field")
    return value


def _lines(field, value):
    if not isinstance(value, list):
        raise _Unsupported(f"{field} is not a list")
    lines = []
    for index, line in enumerate(value):
        at = f"{field}[{index}]"
        _fields(at, line, {"text", "group"})
        lines.append({"text": _text(f"{at}.text", line["text"]),
                      "group": _text(f"{at}.group", line["group"], optional=True)})
    return lines


def is_moment(value):
    try:
        return bool(_MOMENT.fullmatch(value) and datetime.fromisoformat(value))
    except ValueError:
        return False


def _entry(case, page, dataset_version, identifiers):
    """The v1 fields of a case, named one by one so that nothing else can leave. Not yet redacted."""
    verification = case["verification"]
    expected = _fields("expected", case.get("expected"), {"title", "ingredients", "steps"})
    origin = _text("origin", case.get("origin"), optional=True)
    try:
        page = page.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise _Unsupported("input is not UTF-8 text") from exc
    return {
        "case_id": _written_code("case_id", case["id"], NAME, identifiers),
        "split": case["split"],
        "source_family": _written_code("source_family", case["source_family"], FAMILY, identifiers),
        "input": {
            "media_type": _code("input.media_type", case.get("media_type", "text/html"),
                                ("text/html", "text/plain").__contains__),
            # Query strings and fragments commonly hold private tokens.
            "origin": origin and re.split("[?#]", origin, maxsplit=1)[0],
            "text": page,
        },
        "expected": {
            "title": _text("expected.title", expected["title"]),
            "ingredients": _lines("expected.ingredients", expected["ingredients"]),
            "steps": _lines("expected.steps", expected["steps"]),
        },
        "verification": {
            "review_level": case["review_level"],
            "correction_origin": None if case.get("correction_origin") is None else _code(
                "verification.correction_origin", case["correction_origin"], "source_correction".__eq__),
            "verified_by": _text("verification.verified_by", verification["verified_by"]),
            "verified_at": _code("verification.verified_at", verification["verified_at"], is_moment),
            "reason": _text("verification.reason", verification["reason"]),
        },
        "provenance": _text("provenance", case.get("provenance"), optional=True),
        "license": _text("license", case.get("license"), optional=True),
        "versions": {
            "dataset": _written_code("versions.dataset", dataset_version, NAME, identifiers),
            "scorer": evaluation.SCORER, "redaction": REDACTION,
        },
    }


def _names_a_member(entry, identifiers):
    lines = entry["expected"]["ingredients"] + entry["expected"]["steps"]
    return any(identifiers.names.search(line["text"]) or identifiers.names.search(line["group"] or "")
               for line in lines)


# --- The bundle -------------------------------------------------------------------

def _different(values, limit, what):
    if len(values) > limit:
        raise ValueError(f"Choose at most {limit} {what}.")
    if len(set(values)) != len(values):
        raise ValueError(f"Name each of the {what} once.")
    return values


_ID_LENGTH = Field(min_length=1, max_length=128)


class Selection(StrictModel):
    manifest_id: str = _ID_LENGTH
    case_ids: list[str] = Field(min_length=1)
    import_ids: list[str] = Field(default=[])

    @field_validator("case_ids", "import_ids")
    @classmethod
    def usable(cls, values, info: ValidationInfo):
        cases = info.field_name == "case_ids"
        if any(not 1 <= len(value) <= 128 for value in values):
            raise ValueError("An ID has 1 to 128 characters.")
        if any(_printable(value) != value for value in values):
            raise ValueError("An ID is plain text.")
        return _different(values, CASE_LIMIT if cases else IMPORT_LIMIT, "cases" if cases else "sources")


class ExportRequest(Selection):
    preview_digest: str = _ID_LENGTH
    reviewed_case_ids: list[str]
    reviewed_import_ids: list[str] = Field(default=[])

    @field_validator("reviewed_case_ids", "reviewed_import_ids")
    @classmethod
    def selected(cls, values, info: ValidationInfo):
        field = str(info.field_name).removeprefix("reviewed_")
        if not set(values) <= set(info.data.get(field, values)):
            raise ValueError("Only something you selected can be marked as reviewed.")
        return _different(values, CASE_LIMIT, "reviewed items")


def _too_large(message, **values):
    return HTTPException(413, {"message": message, "byte_limit": BYTE_LIMIT, **values})


def _exclusion(kind, record_id, code, message=None):
    return {"kind": kind, "id": record_id, "code": code, "message": message or REASONS[code]}


def _not_found():
    """One wording for a case, a dataset and another household's import, so none reveals that it exists."""
    return HTTPException(404, "One of these cases or sources was not found.")


def _sources(connection, actor, import_ids, sealed):
    """The chosen sources of this household by import, and those left out."""
    sources, exclusions = {}, []
    for import_id in import_ids:
        row = one(connection, """SELECT s.digest, s.media_type, b.byte_size FROM imports i
            JOIN import_sources s ON s.id = i.source_id
            JOIN source_blobs b ON b.household_id = s.household_id AND b.digest = s.digest
            WHERE i.id = :id AND i.household_id = :household AND s.household_id = :household""",
            id=import_id, household=actor["household_id"])
        if row is None:
            raise _not_found()
        if row["digest"] in sealed.inputs:
            exclusions.append(_exclusion("import", import_id, "sealed"))
        else:
            sources[import_id] = row
    return sources, exclusions


def _fitting(cases, dataset, identifiers):
    """The v1 entries of the cases that fit one, not yet redacted, and the others with their reason."""
    entries, exclusions = {}, []
    for case, page in cases:
        _refuse_unwritable(case)
        try:
            entry = _entry(case, page, dataset.manifest["dataset_version"], identifiers)
        except _Unsupported as exc:
            exclusions.append(_exclusion("case", case["id"], "unsupported_case",
                                         f"An export cannot hold this case. {_printable(str(exc))}."))
            continue
        if _names_a_member(entry, identifiers):
            exclusions.append(_exclusion("case", case["id"], "username_in_recipe"))
        else:
            entries[case["id"]] = entry
    return entries, exclusions


def cleaned_entry(entry, identifiers, removals):
    """The redacted entry with its hashes. Adds what was removed to `removals`."""
    # The checks report a path, so each record is named in front of its fields.
    case_id = entry["case_id"]
    refuse_split_keys({case_id: entry})
    entry = _cleaned(entry, identifiers, "case", case_id, removals)
    refuse_leaks({case_id: entry})
    entry["input"]["sha256"] = _sha256(entry["input"]["text"].encode())
    return {**entry, "digest": _sha256(encode_bundle(entry))}


def household_identifiers(connection, household):
    members = execute(connection, "SELECT id, username FROM users WHERE household_id = :household",
                      household=household).mappings()
    return Identifiers(household, [dict(row) for row in members])


class Built(NamedTuple):
    bundle: dict[str, Any] | None
    data: bytes | None
    import_ids: list[str]
    removals: list[dict[str, Any]]
    exclusions: list[dict[str, Any]]


def clean_entries(engine, actor, selection: Selection, datasets):
    """The redacted entries and attachments of a selection, and what was removed or left out. Writes nothing."""
    dataset = datasets.get(selection.manifest_id)
    if dataset is None:
        raise _not_found()
    known = {case["id"]: case for case in dataset.manifest["cases"]}
    if not known.keys() >= set(selection.case_ids):
        raise _not_found()
    household, chosen, exclusions = actor["household_id"], [], []
    # One moment, so that a family assigned meanwhile cannot seal a case and leave its page in.
    with read_transaction(engine) as connection:
        sealed = sealed_cases(datasets, families=source_families.read(connection, household))
        for case_id in sorted(selection.case_ids):
            case = known[case_id]
            code = _ineligible(selection.manifest_id, case, sealed)
            if code:
                exclusions.append(_exclusion("case", case_id, code))
            else:
                chosen.append((case, _case_page(dataset, case)))
        identifiers = household_identifiers(connection, household)
        rows, left_out = _sources(connection, actor, sorted(selection.import_ids), sealed)
        fitting, unfit = _fitting(chosen, dataset, identifiers)
        # Checked before anything large is decompressed or redacted.
        if (sum(len(page) for case, page in chosen if case["id"] in fitting)
                + sum(row["byte_size"] for row in rows.values())) > BYTE_LIMIT:
            raise _too_large("This selection holds more than 10 MiB of text. Choose less.")
        stored = {import_id: source_blobs.stored_bytes(connection, household, row["digest"])
                  for import_id, row in rows.items()}

    removals, attachments = [], []
    entries = [cleaned_entry(entry, identifiers, removals) for entry in fitting.values()]
    for import_id, raw in stored.items():
        try:
            source = {"media_type": rows[import_id]["media_type"], "text": raw.decode("utf-8-sig")}
        except UnicodeDecodeError:
            left_out.append(_exclusion("import", import_id, "not_text"))
            continue
        name = f"source {import_id}"
        refuse_split_keys({name: source})
        source = _cleaned(source, identifiers, "import", import_id, removals)
        refuse_leaks({name: source})
        attachments.append((_sha256(source["text"].encode()), import_id, source))
    return entries, attachments, removals, sorted(exclusions + unfit, key=lambda item: item["id"]) + left_out


def build(engine, actor, selection: Selection):
    """The exact file for a selection and what was left out or removed. Writes nothing."""
    entries, attachments, removals, exclusions = clean_entries(engine, actor, selection, read_datasets())
    if not entries:
        return Built(None, None, [], [], exclusions)

    attachments.sort(key=lambda item: item[:2])
    bundle = {"format": FORMAT, "version": VERSION, "entries": entries,
              "attachments": [{**source, "sha256": digest} for digest, _, source in attachments]}
    data = encode_bundle(bundle)
    if len(data) > BYTE_LIMIT:
        raise _too_large("The finished file is larger than 10 MiB. Choose fewer cases or sources.",
                         byte_size=len(data))
    return Built(bundle, data, [import_id for _, import_id, _ in attachments], removals, exclusions)


def preview(engine, actor, selection):
    built = build(engine, actor, selection)
    return {"bundle": built.bundle, "attachment_import_ids": built.import_ids,
            "byte_size": len(built.data or b""), "preview_digest": built.data and _sha256(built.data),
            "removals": built.removals, "exclusions": built.exclusions}


def export(engine, actor, payload):
    """The previewed bytes, once each part of them was marked as reviewed."""
    built = build(engine, actor, payload)
    if built.bundle is None or built.data is None or _sha256(built.data) != payload.preview_digest:
        raise stale_edit("preview_changed", "This bundle changed after the preview. Preview it again.")
    cases = [entry["case_id"] for entry in built.bundle["entries"] if entry["case_id"] not in payload.reviewed_case_ids]
    sources = [import_id for import_id in built.import_ids if import_id not in payload.reviewed_import_ids]
    if cases or sources:
        raise refuse(422, "review_required", "Review every case and source before downloading.",
                     case_ids=cases, import_ids=sources)
    return built.data


# --- Choices ----------------------------------------------------------------------

def _shown(value):
    return _printable(value) if isinstance(value, str) and value.strip() else None


def choices(engine, actor, chosen=()):
    """What can be chosen, and why a case cannot. A sealed case is only counted.

    `chosen` names imports to list even past the limit, so one that is missing no longer exists.
    """
    datasets, household = read_datasets(), actor["household_id"]
    select = """SELECT i.id AS import_id, json_extract(d.document, '$.title') AS title, i.state,
        s.media_type, s.captured_at, b.byte_size FROM imports i
        JOIN import_sources s ON s.id = i.source_id
        JOIN source_blobs b ON b.household_id = s.household_id AND b.digest = s.digest
        JOIN import_drafts d ON d.id = i.head_id
        WHERE i.household_id = :household AND s.household_id = :household"""
    with read_transaction(engine) as connection:
        sealed = sealed_cases(datasets, families=source_families.read(connection, household))
        newest = execute(connection, select + " ORDER BY i.rowid DESC LIMIT :limit", household=household,
                         limit=LISTED_IMPORTS + 1).mappings()
        listed = capped("imports", [dict(row) for row in newest], LISTED_IMPORTS)
        names = {row["import_id"] for row in listed["imports"]}
        older = [one(connection, select + " AND i.id = :id", household=household, id=import_id)
                 for import_id in dict.fromkeys(chosen) if import_id not in names]
        listed["imports"] += [dict(row) for row in older if row]
    manifests = []
    for manifest_id, dataset in datasets.items():
        cases, held_back = [], 0
        for case in dataset.manifest["cases"]:
            code = _ineligible(manifest_id, case, sealed)
            if code == "sealed":
                held_back += 1
                continue
            expected = case.get("expected")
            cases.append({
                "case_id": _printable(case["id"]), "split": case["split"],
                "title": _shown(expected.get("title")) if isinstance(expected, dict) else None,
                "source_family": _printable(case["source_family"]), "license": _shown(case.get("license")),
                "available": code is None, "code": code, "reason": code and REASONS[code]})
        manifests.append({"manifest_id": manifest_id, "dataset_version": _printable(dataset.manifest["dataset_version"]),
                          "sealed_count": held_back, **capped("cases", cases, LISTED_CASES)})
    return {"manifests": manifests, **listed,
            "case_limit": CASE_LIMIT, "import_limit": IMPORT_LIMIT, "byte_limit": BYTE_LIMIT}


# --- Replies ----------------------------------------------------------------------

class BundleCase(TypedDict):
    """A case that can be chosen, or why it cannot."""
    case_id: str
    split: str
    title: str | None
    source_family: str
    license: str | None
    available: bool
    code: str | None
    reason: str | None


class BundleDataset(TypedDict):
    manifest_id: str
    dataset_version: str
    sealed_count: int
    cases: list[BundleCase]
    cases_truncated: bool


class BundleSource(TypedDict):
    """An import whose saved source can be attached."""
    import_id: str
    title: str | None
    state: str
    media_type: str
    captured_at: str
    byte_size: int


class BundleChoices(TypedDict):
    manifests: list[BundleDataset]
    imports: list[BundleSource]
    imports_truncated: bool
    case_limit: int
    import_limit: int
    byte_limit: int


class ReviewedLine(TypedDict):
    text: str
    group: str | None


class ReviewedRecipe(TypedDict):
    """The right answer for a page. An empty one says that it holds no recipe."""
    title: str
    ingredients: list[ReviewedLine]
    steps: list[ReviewedLine]


class CaseInput(TypedDict):
    media_type: str
    origin: str | None
    text: str
    sha256: str


class CaseVerification(TypedDict):
    review_level: str
    correction_origin: str | None
    verified_by: str
    verified_at: str
    reason: str


class CaseVersions(TypedDict):
    dataset: str
    scorer: str
    redaction: str


class EntryFacts(TypedDict):
    """What a file holds about one case beside its answers."""
    case_id: str
    split: str
    source_family: str
    input: CaseInput
    verification: CaseVerification
    provenance: str | None
    license: str | None
    versions: CaseVersions
    digest: str


class BundleEntry(EntryFacts):
    expected: ReviewedRecipe


class BundleAttachment(TypedDict):
    media_type: str
    text: str
    sha256: str


class EvaluationBundle(TypedDict):
    format: str
    version: int
    entries: list[BundleEntry]
    attachments: list[BundleAttachment]


class TextRemoval(TypedDict):
    """What was removed from one text before it leaves."""
    kind: Literal["case", "import"]
    id: str
    path: str
    categories: list[str]
    count: int


class LeftOut(TypedDict):
    kind: Literal["case", "import"]
    id: str
    code: str
    message: str


class BundlePreview(TypedDict):
    bundle: EvaluationBundle | None
    attachment_import_ids: list[str]
    byte_size: int
    preview_digest: str | None
    removals: list[TextRemoval]
    exclusions: list[LeftOut]


def install(app, authenticate, engine):
    @app.get("/api/evaluation-bundles/choices", responses={200: {"model": BundleChoices}})
    def bundle_choices(import_id: list[str] = Query(default=[], max_length=LISTED_IMPORTS),
                       actor=Depends(authenticate)):
        return choices(engine, actor, import_id)

    @app.post("/api/evaluation-bundles/preview", responses={200: {"model": BundlePreview}})
    def preview_bundle(payload: Selection, actor=Depends(authenticate)):
        return preview(engine, actor, payload)

    @app.post("/api/evaluation-bundles/export")
    def export_bundle(payload: ExportRequest, actor=Depends(authenticate)):
        # The bytes themselves. JSON around them would leave the browser to rebuild the file.
        return Response(export(engine, actor, payload), media_type="application/json", headers={
            "Content-Disposition": f'attachment; filename="{FILE_NAME}"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})


def main(argv=None):
    parser = argparse.ArgumentParser(description="Work with evaluation bundles offline")
    unpack = parser.add_subparsers(dest="command", required=True).add_parser(
        "unpack", help="Check a bundle and write its cases to an empty folder for an offline replay")
    unpack.add_argument("bundle", type=Path)
    unpack.add_argument("folder", type=Path)
    args = parser.parse_args(argv)
    from platform_app import evaluation_import  # It imports this module, so not at the top.

    try:
        manifest = evaluation_import.unpack(args.bundle, args.folder)
    except HTTPException as exc:
        detail: Any = exc.detail
        lines = [detail["message"], *(f"{item['field']}: {item['message']}" for item in detail.get("fields", []))
                 ] if isinstance(detail, dict) else [str(detail)]
        sys.stderr.write("bundle error: " + "\n  ".join(lines) + "\n")
        return 2
    except (OSError, ValueError) as exc:
        sys.stderr.write(f"bundle error: {exc}\n")
        return 2
    sys.stdout.write(f"{manifest}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
