"""Training examples: allow single evaluation cases, preview the exact lines, download them.

`Standing.reasons` is the only judge of what may leave. The choices, an allow, the preview and the
download all ask it. Nothing here trains, calls a provider or records an observation. The rules:
docs/platform/tickets/P23B3.md#eligibility-table.
"""
from datetime import datetime, timezone
import hashlib
import json
from typing import Annotated, Any, Literal, NamedTuple, TypedDict

from fastapi import Depends, HTTPException, Response
from pydantic import AfterValidator, Field, ValidationInfo, field_validator

from platform_app import evaluation, evaluation_bundle, operations, source_families
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.lists import capped
from platform_app.persistence import encode, execute, uid
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

EXAMPLE = "stockpot-training-example/1"
FILE_NAME = "stockpot-training-examples-v1.jsonl"
# Whole texts, so that "CC0-1.0 except photos" does not pass. The last one is the note of the P09 cases.
LICENSES = frozenset({"CC0-1.0", "CC-BY-4.0", "Synthetic fixture written for Stockpot. No third-party content."})
REASONS = {
    **evaluation_bundle.REASONS,
    "regression": "Kept for regression checks, together with everything related to it.",
    "license_missing": "No license is recorded.",
    "license_not_accepted": "Its license is not on the list of licenses that allow sharing. It may be private.",
    "training_not_allowed": "Nobody in this household has allowed training use.",
    "training_revoked": "Training use was revoked.",
    "training_case_changed": "The case changed after training use was allowed. Allow it again.",
}
CONSENT = ("training_not_allowed", "training_revoked", "training_case_changed")
DOWNLOAD = "training.export"


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _described(codes):
    return [{"code": code, "message": REASONS[code]} for code in codes]


# --- Eligibility ------------------------------------------------------------------

def _case_digest(dataset, case) -> str:
    """What a person allowed: the whole case and its dataset version. Never returned, because it covers
    the hash of the original page."""
    record = {"case": case, "dataset_version": dataset.manifest["dataset_version"]}
    return _sha256(json.dumps(record, sort_keys=True).encode())


def _licensed(text) -> bool:
    return isinstance(text, str) and text.strip() in LICENSES


def _newest(connection, actor):
    """The decision in force for each case that this household ever decided about."""
    rows = execute(connection, """SELECT c.*, u.username FROM training_consents c JOIN users u ON u.id = c.actor_id
        WHERE c.household_id = :household ORDER BY c.version""", household=actor["household_id"]).mappings()
    return {(row["manifest_id"], row["case_id"]): row for row in rows}


class Standing:
    """Every dataset and this household's newest decisions, read at one moment."""

    def __init__(self, connection, actor):
        self.datasets = evaluation_bundle.read_datasets()
        self.cases = {(manifest_id, case["id"]): case for manifest_id, dataset in self.datasets.items()
                      for case in dataset.manifest["cases"]}
        families = source_families.read(connection, actor["household_id"])
        self.sealed = evaluation_bundle.sealed_cases(self.datasets, families=families).cases
        self.regression = evaluation_bundle.sealed_cases(self.datasets, "regression", families).cases
        self.decisions = _newest(connection, actor)

    def case(self, manifest_id, case_id) -> dict[str, Any]:
        if (manifest_id, case_id) not in self.cases:
            raise HTTPException(404, "One of these cases was not found.")
        return self.cases[manifest_id, case_id]

    def digest(self, manifest_id, case) -> str:
        return _case_digest(self.datasets[manifest_id], case)

    def reasons(self, manifest_id, case) -> list[str]:
        """Every reason that keeps this case out, in a fixed order. A sealed case gets no other one."""
        key = manifest_id, case["id"]
        if key in self.sealed:
            return ["sealed"]
        reasons = ["regression"] if key in self.regression else []
        if unverified := evaluation.exclusion_reason(case):
            reasons.append(unverified)
        license_note = case.get("license")
        if not isinstance(license_note, str) or not license_note.strip():
            reasons.append("license_missing")
        elif not _licensed(license_note):
            reasons.append("license_not_accepted")
        decision = self.decisions.get(key)
        if decision is None:
            reasons.append("training_not_allowed")
        elif decision["state"] == "revoked":
            reasons.append("training_revoked")
        elif decision["case_digest"] != self.digest(manifest_id, case):
            reasons.append("training_case_changed")
        return reasons


# --- Decisions --------------------------------------------------------------------

def _plain(value: str) -> str:
    if evaluation_bundle.printable(value) != value:
        raise ValueError("Use plain text.")
    return value


def _written(value: str) -> str:
    if not value.strip():
        raise ValueError("Write why this case may be used for training.")
    return value


Name = Annotated[str, Field(min_length=1, max_length=128), AfterValidator(_plain)]


class RevokeRequest(StrictModel):
    operation_id: Name
    manifest_id: Name
    case_id: Name
    version: int = Field(ge=1)


class AllowRequest(StrictModel):
    operation_id: Name
    manifest_id: Name
    case_id: Name
    version: int = Field(ge=0)
    reason: Annotated[str, Field(min_length=1, max_length=500), AfterValidator(_plain), AfterValidator(_written)]


def _consent(row):
    return row and {"state": row["state"], "version": row["version"], "decided_by": row["username"],
                    "decided_at": row["decided_at"], "reason": row["reason"]}


def _decide(connection, actor, payload, state, case_digest=None, reason=None):
    row = {"manifest_id": payload.manifest_id, "case_id": payload.case_id, "version": payload.version + 1,
           "state": state, "reason": reason, "decided_at": datetime.now(timezone.utc).isoformat()}
    execute(connection, """INSERT INTO training_consents (id, household_id, manifest_id, case_id, version, state,
        case_digest, reason, actor_id, decided_at) VALUES (:id, :household, :manifest_id, :case_id, :version, :state,
        :digest, :reason, :actor, :decided_at)""", id=uid(), household=actor["household_id"], digest=case_digest,
        actor=actor["id"], **row)
    return {"manifest_id": payload.manifest_id, "case_id": payload.case_id,
            "consent": _consent({**row, "username": actor["username"]})}


def _refuse_outdated(payload, decision):
    version = decision["version"] if decision else 0
    if payload.version != version:
        raise stale_edit("training_consent_changed", "Someone in this household decided about this case since. "
                         "Check the newest decision.", version=version)


def allow(connection, actor, payload):
    """One case of one dataset, as it is now. Any change to it needs a new decision."""
    standing = Standing(connection, actor)
    case = standing.case(payload.manifest_id, payload.case_id)
    _refuse_outdated(payload, standing.decisions.get((payload.manifest_id, payload.case_id)))
    reasons = [code for code in standing.reasons(payload.manifest_id, case) if code not in CONSENT]
    if reasons:
        raise HTTPException(409, {"message": "This case cannot be allowed for training. "
                                  + " ".join(REASONS[code] for code in reasons), "reasons": _described(reasons)})
    return _decide(connection, actor, payload, "allowed", standing.digest(payload.manifest_id, case), payload.reason)


def revoke(connection, actor, payload):
    """Needs only the decision, so it works for a case that is sealed or gone."""
    decision = _newest(connection, actor).get((payload.manifest_id, payload.case_id))
    _refuse_outdated(payload, decision)
    if decision and decision["state"] == "revoked":
        raise HTTPException(409, "Training use of this case is already revoked.")
    return _decide(connection, actor, payload, "revoked")


# --- The file ---------------------------------------------------------------------

class CaseSelection(StrictModel):
    manifest_id: Name
    case_ids: list[Name] = Field(min_length=1)

    @field_validator("case_ids")
    @classmethod
    def different(cls, values):
        return evaluation_bundle.all_different(values, evaluation_bundle.CASE_LIMIT, "cases")


class DownloadRequest(CaseSelection):
    operation_id: Name
    preview_digest: Name
    reviewed_case_ids: list[Name]

    @field_validator("reviewed_case_ids")
    @classmethod
    def selected(cls, values, info: ValidationInfo):
        if not set(values) <= set(info.data.get("case_ids", values)):
            raise ValueError("Only something you selected can be marked as reviewed.")
        return evaluation_bundle.all_different(values, evaluation_bundle.CASE_LIMIT, "reviewed cases")


def _line(entry) -> dict[str, Any]:
    """The fields of one example, named one by one from the redacted bundle entry."""
    answer = entry["expected"]
    empty = not (answer["title"].strip() or answer["ingredients"] or answer["steps"])
    return {"schema": EXAMPLE, "case_id": entry["case_id"],
            "dataset_version": entry["versions"]["dataset"], "redaction": entry["versions"]["redaction"],
            "input": {name: entry["input"][name] for name in ("media_type", "origin", "text", "sha256")},
            "target": None if empty else answer, "abstention": {"reason": "no_recipe"} if empty else None,
            "provenance": entry["provenance"], "license": entry["license"]}


class Built(NamedTuple):
    lines: list[dict[str, Any]]
    written: list[bytes]
    removals: list[dict[str, Any]]
    exclusions: list[dict[str, Any]]

    @property
    def data(self) -> bytes:
        return b"".join(self.written)


def _removals(found, included):
    """What was removed from the lines, by its place there. A removal elsewhere in the case is not theirs."""
    places = {"input": "input", "expected": "target", "provenance": "provenance"}
    return [{"case_id": item["id"], "path": places[top] + item["path"][len(top):],
             "categories": item["categories"], "count": item["count"]}
            for item in found if item["id"] in included and (top := item["path"].split(".")[0]) in places]


def build(engine, actor, payload: CaseSelection, standing: Standing) -> Built:
    """The exact lines for a selection, and why each other case is left out. Writes nothing."""
    left_out = {case_id: _described(standing.reasons(payload.manifest_id, standing.case(payload.manifest_id, case_id)))
                for case_id in payload.case_ids}
    eligible = [case_id for case_id, reasons in left_out.items() if not reasons]
    entries, removals = [], []
    if eligible:
        entries, _, removals, unfit = evaluation_bundle.clean_entries(engine, actor, evaluation_bundle.Selection(
            manifest_id=payload.manifest_id, case_ids=eligible), standing.datasets)
        left_out.update({item["id"]: [{"code": item["code"], "message": item["message"]}] for item in unfit})
        # A username inside the license would leave a text that nobody has accepted.
        left_out.update({entry["case_id"]: [{"code": "license_not_accepted", "message":
                                             "Its license contains a word that is also a username in this household."}]
                         for entry in entries if not _licensed(entry["license"])})
    lines = [_line(entry) for entry in entries if not left_out[entry["case_id"]]]
    written = [evaluation_bundle.encode_bundle(line) + b"\n" for line in lines]
    size = sum(map(len, written))
    if size > evaluation_bundle.BYTE_LIMIT:
        raise evaluation_bundle.too_large("The finished file is larger than 10 MiB. Choose fewer cases.", byte_size=size)
    return Built(lines, written, _removals(removals, {line["case_id"] for line in lines}),
                 [{"case_id": case_id, "reasons": reasons} for case_id, reasons in sorted(left_out.items()) if reasons])


def preview(engine, actor, payload):
    with read_transaction(engine) as connection:
        standing = Standing(connection, actor)
    built = build(engine, actor, payload, standing)
    return {"lines": built.lines, "byte_size": len(built.data),
            "preview_digest": _sha256(built.data) if built.lines else None,
            "removals": built.removals, "exclusions": built.exclusions}


def _preview_changed():
    return stale_edit("preview_changed", "These examples changed after the preview. Preview them again.")


def _refuse_not_allowed(standing, manifest_id, case_ids):
    """Names the cases that were reviewed or saved before, and that may no longer leave."""
    refused = [case_id for case_id in sorted(case_ids)
               if set(standing.reasons(manifest_id, standing.case(manifest_id, case_id))) & set(CONSENT)]
    if refused:
        raise stale_edit("training_consent_changed", "Training use of a reviewed case is not allowed now. "
                         "Preview the examples again.", case_ids=refused)


def download(engine, actor, payload):
    """The previewed bytes, and one audit record for each confirmed operation.

    The file is built before the write transaction, because redacting 10 MiB takes longer than another
    writer waits. The transaction then checks that nothing it was built from has changed.
    """
    sent = operations.sent(payload)
    with read_transaction(engine) as connection:
        chosen, reviewed = payload.case_ids, payload.reviewed_case_ids
        if saved := operations.prior(connection, actor, payload.operation_id, DOWNLOAD, sent):
            # A repeat holds the cases of the first file, whatever happened since to one that was left out.
            record = one(connection, "SELECT cases FROM training_exports WHERE id = :id", id=saved["training_export_id"])
            assert record is not None
            chosen = reviewed = [item["case_id"] for item in json.loads(record["cases"])]
        standing = Standing(connection, actor)
    for case_id in chosen:
        standing.case(payload.manifest_id, case_id)
    _refuse_not_allowed(standing, payload.manifest_id, reviewed)
    built = build(engine, actor, CaseSelection(manifest_id=payload.manifest_id, case_ids=chosen), standing)
    if not built.lines or _sha256(built.data) != payload.preview_digest:
        raise _preview_changed()
    included = [line["case_id"] for line in built.lines]
    if missing := [case_id for case_id in included if case_id not in payload.reviewed_case_ids]:
        raise refuse(422, "review_required", "Review every case before downloading.", case_ids=missing)

    def digest(moment, case_id):
        return moment.digest(payload.manifest_id, moment.case(payload.manifest_id, case_id))

    def save(connection):
        decisions, export_id = _newest(connection, actor), uid()
        execute(connection, """INSERT INTO training_exports (id, household_id, actor_id, created_at, manifest_id,
            dataset_version, file_sha256, byte_size, cases) VALUES (:id, :household, :actor, :at, :manifest, :version,
            :digest, :size, :cases)""", id=export_id, household=actor["household_id"], actor=actor["id"],
            at=datetime.now(timezone.utc).isoformat(), manifest=payload.manifest_id,
            version=built.lines[0]["dataset_version"], digest=payload.preview_digest, size=len(built.data),
            cases=encode([{"case_id": case_id, "line_sha256": _sha256(line),
                           "consent_version": decisions[payload.manifest_id, case_id]["version"]}
                          for case_id, line in zip(included, built.written)]))
        return {"training_export_id": export_id, "file_sha256": payload.preview_digest}

    def confirmed(connection, _stored):
        """Runs for a repeat too. A refusal here also takes back an audit record saved just now.

        A repeat sends the same preview digest, so `built` is the first file again.
        """
        now = Standing(connection, actor)
        _refuse_not_allowed(now, payload.manifest_id, included)
        if any(now.reasons(payload.manifest_id, now.case(payload.manifest_id, case_id))
               or digest(now, case_id) != digest(standing, case_id) for case_id in included):
            raise _preview_changed()
        return built.data

    return operations.run(engine, actor, payload.operation_id, DOWNLOAD, sent, save, about=[], rebuild=confirmed)


# --- Choices ----------------------------------------------------------------------

def choices(engine, actor):
    """Every case with its decision and what keeps it out. A sealed case is only counted."""
    with read_transaction(engine) as connection:
        standing = Standing(connection, actor)
    shown, printable = evaluation_bundle.shown_text, evaluation_bundle.printable
    manifests = []
    for manifest_id, dataset in standing.datasets.items():
        cases = [case for case in dataset.manifest["cases"] if (manifest_id, case["id"]) not in standing.sealed]
        manifests.append({
            "manifest_id": manifest_id, "dataset_version": printable(dataset.manifest["dataset_version"]),
            "sealed_count": len(dataset.manifest["cases"]) - len(cases),
            **capped("cases", [{
                "case_id": printable(case["id"]), "split": case["split"],
                "title": shown(case["expected"].get("title")) if isinstance(case.get("expected"), dict) else None,
                "source_family": printable(case["source_family"]), "license": shown(case.get("license")),
                "consent": _consent(standing.decisions.get((manifest_id, case["id"]))),
                "reasons": _described(standing.reasons(manifest_id, case)),
            } for case in cases], evaluation_bundle.LISTED_CASES)})
    return {"manifests": manifests, "case_limit": evaluation_bundle.CASE_LIMIT,
            "byte_limit": evaluation_bundle.BYTE_LIMIT}


# --- Replies ----------------------------------------------------------------------

class TrainingReason(TypedDict):
    code: str
    message: str


class TrainingConsent(TypedDict):
    """The newest decision of the household about one case."""
    state: Literal["allowed", "revoked"]
    version: int
    decided_by: str
    decided_at: str
    reason: str | None


class TrainingCase(TypedDict):
    case_id: str
    split: str
    title: str | None
    source_family: str
    license: str | None
    consent: TrainingConsent | None
    reasons: list[TrainingReason]


class TrainingDataset(TypedDict):
    manifest_id: str
    dataset_version: str
    sealed_count: int
    cases: list[TrainingCase]
    cases_truncated: bool


class TrainingChoices(TypedDict):
    manifests: list[TrainingDataset]
    case_limit: int
    byte_limit: int


class SavedConsent(TypedDict):
    manifest_id: str
    case_id: str
    consent: TrainingConsent


class Abstention(TypedDict):
    reason: str


class TrainingExample(TypedDict):
    """One line of the file. It has a target or an abstention."""
    schema: str
    case_id: str
    dataset_version: str
    redaction: str
    input: evaluation_bundle.CaseInput
    target: evaluation_bundle.ReviewedRecipe | None
    abstention: Abstention | None
    provenance: str | None
    license: str


class TrainingRemoval(TypedDict):
    case_id: str
    path: str
    categories: list[str]
    count: int


class TrainingLeftOut(TypedDict):
    case_id: str
    reasons: list[TrainingReason]


class TrainingPreview(TypedDict):
    lines: list[TrainingExample]
    byte_size: int
    preview_digest: str | None
    removals: list[TrainingRemoval]
    exclusions: list[TrainingLeftOut]


def install(app, authenticate, engine):
    @app.get("/api/training-exports/choices", responses={200: {"model": TrainingChoices}})
    def training_choices(actor=Depends(authenticate)):
        return choices(engine, actor)

    @app.post("/api/training-consents/allow", responses={200: {"model": SavedConsent}})
    def allow_training(payload: AllowRequest, actor=Depends(authenticate)):
        return operations.run(engine, actor, payload.operation_id, "training.allow", operations.sent(payload),
                              lambda connection: allow(connection, actor, payload), about=[])

    @app.post("/api/training-consents/revoke", responses={200: {"model": SavedConsent}})
    def revoke_training(payload: RevokeRequest, actor=Depends(authenticate)):
        return operations.run(engine, actor, payload.operation_id, "training.revoke", operations.sent(payload),
                              lambda connection: revoke(connection, actor, payload), about=[])

    @app.post("/api/training-exports/preview", responses={200: {"model": TrainingPreview}})
    def preview_training(payload: CaseSelection, actor=Depends(authenticate)):
        return preview(engine, actor, payload)

    @app.post("/api/training-exports/download")
    def download_training(payload: DownloadRequest, actor=Depends(authenticate)):
        # The bytes themselves. JSON around them would leave the browser to rebuild the file.
        return Response(download(engine, actor, payload), media_type="application/x-ndjson", headers={
            "Content-Disposition": f'attachment; filename="{FILE_NAME}"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})
