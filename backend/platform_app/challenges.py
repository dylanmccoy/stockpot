"""Review challenge cases: list them, decide about one, say which source it came from, export the verified ones.

`challenge_cases` finds and groups them. Only a decision made here verifies one, and it is bound to the
exact input that was shown. Nothing here changes a run, a proposal, an import, a recipe or a parser rule.
"""
from typing import Annotated, Any, Literal, NamedTuple, NotRequired, TypedDict

from fastapi import Depends, HTTPException, Response
from pydantic import AfterValidator, Field, ValidationInfo, field_validator

from platform_app import (challenge_decisions, evaluation_bundle as bundles, evaluation_workflows as workflows,
                          operations, source_families, span_resolution_benchmark as line_scorer)
from platform_app.challenge_cases import LINE, Case, Cases, Evidence
from platform_app.database import read_transaction
from platform_app.lists import capped
from platform_app.recipes import StrictModel
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

DATASET = "stockpot-challenges-1"
FILE_NAME = "stockpot-challenges-v1.json"
LIST_LIMIT = 100
# A family that is a record's own name. It would tell an outsider the ID or the hash of the original page.
PRIVATE_FAMILIES = ("recipe:", "digest:")
REASONS = {
    **bundles.REASONS,
    "not_verified": "Nobody has verified this case as it is now.",
    "source_missing": "The source it was verified against is gone or has changed.",
    "family_required": "Its source family is a record of this household. Assign it a name first.",
}

Reason = Literal["disputed", "invalid", "unfamiliar", "repeatedly_corrected", "expensive"]
State = Literal["unverified", "verified", "rejected"]


# --- Requests ---------------------------------------------------------------------

def _plain(value: str) -> str:
    if bundles._printable(value) != value:
        raise ValueError("Use plain text.")
    return value


def _written(value: str) -> str:
    if not value.strip():
        raise ValueError("Write the reason for this decision.")
    return value


def _family(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if not bundles.FAMILY.fullmatch(value):
        raise ValueError("A family name has 1 to 200 letters, digits, dots, colons, slashes, hyphens or underscores, "
                         "and starts with a letter or digit.")
    if value.casefold().startswith(PRIVATE_FAMILIES):
        raise ValueError("A family name cannot start with recipe: or digest:.")
    return value


Name = Annotated[str, Field(min_length=1, max_length=128), AfterValidator(_plain)]


class Edit(StrictModel):
    operation_id: Name
    version: Name


class Decision(Edit):
    reason: Annotated[str, Field(min_length=1, max_length=500), AfterValidator(_plain), AfterValidator(_written)]


class Verify(Decision):
    # Its form depends on the case, so it is checked there. Until then a key that was used comes first.
    expected: dict[str, Any]

    @field_validator("expected")
    @classmethod
    def readable(cls, value):
        try:
            bundles.encode_bundle(value)
        except (ValueError, RecursionError):  # Half a character, or a number without a value.
            raise ValueError("The answer holds text or a number that cannot be saved.") from None
        return value


class Reject(Decision):
    correction_origin: Literal["household_preference"] | None = None


class AssignFamily(Edit):
    source_family: Annotated[str | None, AfterValidator(_family)]


class Selection(StrictModel):
    challenge_ids: list[Name] = Field(min_length=1)

    @field_validator("challenge_ids")
    @classmethod
    def different(cls, values):
        return bundles._different(values, bundles.CASE_LIMIT, "cases")


class ExportRequest(Selection):
    preview_digest: Name
    reviewed_challenge_ids: list[Name]

    @field_validator("reviewed_challenge_ids")
    @classmethod
    def selected(cls, values, info: ValidationInfo):
        if not set(values) <= set(info.data.get("challenge_ids", values)):
            raise ValueError("Only something you selected can be marked as reviewed.")
        return bundles._different(values, bundles.CASE_LIMIT, "reviewed cases")


# --- Reading ----------------------------------------------------------------------

def _found(cases: Cases, challenge_id) -> Case:
    case = cases.find(challenge_id)
    if case is None:
        raise HTTPException(404, "This challenge case was not found.")
    return case


def _summary(case: Case):
    """What the list shows. A sealed case keeps its name only, so that a wrong family can be taken back."""
    return {
        "challenge_id": case.id, "task": case.task,
        "title": None if case.sealed else (case.shown or case.evidence[0]).title, "state": case.state,
        "reasons": case.reasons, "risk": "high" if case.high_risk else "normal",
        "evidence_count": len(case.evidence), "call_count": case.call_count, "source_family": case.source_family,
        "source_available": case.source_available, "sealed": case.sealed, "version": case.version,
    }


def _evidence(item: Evidence):
    return {"kind": item.kind, "id": item.id, "reasons": item.reasons, "source_family": item.source_family,
            "call_count": item.call_count, "source_available": item.source_available, **item.refers_to}


def _decision(row, sealed):
    return row and {
        "state": row["state"], "expected": None if sealed else row["expected"], "reason": row["reason"],
        "correction_origin": row["correction_origin"], "decided_by": row["username"], "decided_at": row["decided_at"],
        "evidence_id": row["evidence_id"]}


def _text(raw: bytes, task):
    """What a person reads. A page may start with a byte order mark, but every character of a line counts."""
    try:
        return raw.decode("utf-8" if task == LINE else "utf-8-sig")
    except UnicodeDecodeError:
        return None


def listing(engine, actor, reason=None, state=None):
    with read_transaction(engine) as connection:
        cases = Cases(connection, actor["household_id"]).all
    chosen = [case for case in cases if (reason is None or reason in case.reasons) and state in (None, case.state)]
    return capped("challenges", [_summary(case) for case in chosen[:LIST_LIMIT + 1]], LIST_LIMIT)


def read(engine, actor, challenge_id):
    with read_transaction(engine) as connection:
        cases = Cases(connection, actor["household_id"])
        case = _found(cases, challenge_id)
        shown = None if case.sealed else case.shown
        source = suggested = recorded = None
        if shown:
            media_type, origin, raw = cases.source(shown)
            source = {"media_type": media_type, "origin": origin, "text": _text(raw, case.task)}
            suggested, recorded = cases.suggested_answer(shown), cases.recorded_answer(shown)
    return {**_summary(case), "input": source, "suggested_answer": suggested, "recorded_answer": recorded,
            "evidence": [_evidence(item) for item in case.evidence], "decision": _decision(case.decision, case.sealed),
            "earlier_decisions": [_decision(row, case.sealed) for row in case.earlier]}


# --- Decisions --------------------------------------------------------------------

def _page_problem(expected):
    """Why this cannot be the reviewed recipe of a page, or None. An empty one says that none is there."""
    if expected.keys() != {"title", *workflows.FIELDS} or not isinstance(expected["title"], str):
        return "The answer for a page has a title, ingredients and steps."
    if len(expected["title"]) > workflows.LINE_LIMIT:
        return "The title is too long."
    for name in workflows.FIELDS:
        lines = expected[name]
        if not isinstance(lines, list) or len(lines) > workflows.LINES_LIMIT:
            return f"The {name} are a list of at most {workflows.LINES_LIMIT} lines."
        for line in lines:
            if (not isinstance(line, dict) or line.keys() != {"text", "group"} or not isinstance(line["text"], str)
                    or not line["text"].strip() or len(line["text"]) > workflows.LINE_LIMIT):
                return f"Each line of the {name} has a text and a group."
            if line["group"] is not None and (not isinstance(line["group"], str)
                                              or not 1 <= len(line["group"]) <= workflows.GROUP_LIMIT):
                return f"A group of the {name} is a name or null."
    return None


def _current(cases, challenge_id, payload):
    case = _found(cases, challenge_id)
    if case.version != payload.version:
        raise stale_edit("challenge_changed", "This case changed since you opened it. Your entries are kept. "
                         "Load the newest version.", version=case.version)
    return case


def _saved(connection, actor, challenge_id):
    case = _found(Cases(connection, actor["household_id"]), challenge_id)
    return {"challenge_id": case.id, "state": case.state, "version": case.version}


def _decide(connection, actor, case, state, payload, evidence, *, expected=None, correction_origin=None):
    challenge_decisions.save(connection, actor, case_ids=case.ids, state=state, evidence=evidence, expected=expected,
                             reason=payload.reason, correction_origin=correction_origin)
    return _saved(connection, actor, case.id)


def verify(connection, actor, challenge_id, payload):
    case = _current(Cases(connection, actor["household_id"]), challenge_id, payload)
    if case.sealed:
        raise HTTPException(409, REASONS["sealed"])
    if case.shown is None:
        raise HTTPException(409, "The source of this case is gone or has changed, so nothing can be checked against it.")
    problem = (line_scorer.expected_problem(case.shown.text, payload.expected) if case.task == LINE
               else _page_problem(payload.expected))
    if problem:
        raise HTTPException(422, problem)
    return _decide(connection, actor, case, "verified", payload, case.shown, expected=payload.expected)


def reject(connection, actor, challenge_id, payload):
    case = _current(Cases(connection, actor["household_id"]), challenge_id, payload)
    return _decide(connection, actor, case, "rejected", payload, case.shown or case.evidence[0],
                   correction_origin=payload.correction_origin)


def assign_family(connection, actor, challenge_id, payload):
    case = _current(Cases(connection, actor["household_id"]), challenge_id, payload)
    source_families.assign(connection, actor, case.recorded_families, payload.source_family)
    return _saved(connection, actor, case.id)


# --- Export -----------------------------------------------------------------------

class Built(NamedTuple):
    bundle: dict[str, Any] | None
    data: bytes
    removals: list[dict[str, Any]]
    exclusions: list[dict[str, Any]]


def _exclusion(cases: Cases, case: Case) -> str | None:
    """The first reason that needs no content."""
    if case.sealed:
        return "sealed"
    origins = [case.decision, *(cases.registered(evidence) for evidence in case.evidence)]
    if any(record and record.get("correction_origin") == "household_preference" for record in origins):
        return "household_preference_excluded"
    if case.decision is None or case.state != "verified":
        return "not_verified"
    evidence = case.evidence_of(case.decision)
    if evidence is None or not evidence.source_available or evidence.input_sha256 != case.decision["input_sha256"]:
        return "source_missing"
    return "family_required" if case.source_family.casefold().startswith(PRIVATE_FAMILIES) else None


def _as_registered(cases: Cases, case: Case, evidence, media_type, origin):
    """The verified case with the fields of one in a dataset."""
    decision, registered = case.decision, cases.registered(evidence)
    assert decision is not None
    return {
        "id": case.id, "split": "challenge", "source_family": case.source_family, "media_type": media_type,
        "origin": origin, "expected": decision["expected"], "review_level": "verified", "correction_origin": None,
        "verification": {"verified_by": decision["username"], "verified_at": decision["decided_at"],
                         "reason": decision["reason"]},
        "provenance": "Stockpot challenge: " + ", ".join(case.reasons),
        "license": registered.get("license") if registered else None,
    }


def _entry(cases, case, evidence, source, identifiers):
    """The bundle entry of one case, not yet redacted."""
    media_type, origin, raw = source
    record = _as_registered(cases, case, evidence, media_type, origin)
    bundles._refuse_unwritable(record)
    if case.task != LINE:
        return bundles._entry(record, raw, DATASET, identifiers)
    # A page holds no recipe here, so the shared fields are read with an empty one.
    entry = bundles._entry({**record, "expected": {"title": "", "ingredients": [], "steps": []}}, raw, DATASET,
                           identifiers)
    return {**entry, "task": LINE, "input": {**entry["input"], "text": _text(raw, LINE)}, "expected": record["expected"], "recorded_answer": cases.recorded_answer(evidence),
            "versions": {**entry["versions"], "scorer": line_scorer.VERSION}}


def _names_a_member(entry, identifiers):
    if entry.get("task") != LINE:
        return bundles._names_a_member(entry, identifiers)
    values = [term["value"] or "" for answer in ("expected", "recorded_answer") for term in entry[answer]["terms"]]
    return any(identifiers.names.search(text) for text in (entry["input"]["text"], *values))


def build(engine, actor, challenge_ids) -> Built:
    """The exact file for these cases, and why each other one is left out. Writes nothing."""
    exclusions, entries, removals = [], [], []

    def leave_out(case, code, message=None):
        exclusions.append({"kind": "case", "id": case.id, "code": code, "message": message or REASONS[code]})

    with read_transaction(engine) as connection:
        cases = Cases(connection, actor["household_id"])
        chosen = {case.id: case for case in [_found(cases, challenge_id) for challenge_id in challenge_ids]}
        identifiers, size = bundles.household_identifiers(connection, actor["household_id"]), 0
        for _, case in sorted(chosen.items()):
            if code := _exclusion(cases, case):
                leave_out(case, code)
                continue
            assert case.decision is not None
            evidence = case.evidence_of(case.decision)
            source = cases.source(evidence)
            size += len(source[2])
            if size > bundles.BYTE_LIMIT:
                raise bundles._too_large("This selection holds more than 10 MiB of text. Choose less.")
            try:
                entry = _entry(cases, case, evidence, source, identifiers)
            except bundles._Unsupported as exc:
                leave_out(case, "unsupported_case", f"An export cannot hold this case. {exc}.")
                continue
            if _names_a_member(entry, identifiers):
                leave_out(case, "username_in_recipe")
            else:
                entries.append((case, entry))

    cleaned = []
    for case, entry in entries:
        removed: list[dict[str, Any]] = []
        result = bundles.cleaned_entry(entry, identifiers, removed)
        if case.task == LINE and any(item["path"].startswith(("input.", "expected.", "recorded_answer."))
                                     for item in removed):
            leave_out(case, "unsupported_case", "An export cannot hold this case. Something private would be removed "
                      "from its line, and its parts would then point elsewhere.")
            continue
        cleaned.append(result)
        removals += removed
    exclusions.sort(key=lambda item: item["id"])
    if not cleaned:
        return Built(None, b"", [], exclusions)
    bundle = {"format": bundles.FORMAT, "version": bundles.VERSION, "entries": cleaned, "attachments": []}
    data = bundles.encode_bundle(bundle)
    if len(data) > bundles.BYTE_LIMIT:
        raise bundles._too_large("The finished file is larger than 10 MiB. Choose fewer cases.", byte_size=len(data))
    return Built(bundle, data, removals, exclusions)


def preview(engine, actor, payload):
    built = build(engine, actor, payload.challenge_ids)
    return {"bundle": built.bundle, "byte_size": len(built.data),
            "preview_digest": bundles._sha256(built.data) if built.bundle else None,
            "removals": built.removals, "exclusions": built.exclusions}


def export(engine, actor, payload):
    """The previewed bytes, once each case in them was marked as reviewed."""
    built = build(engine, actor, payload.challenge_ids)
    if built.bundle is None or bundles._sha256(built.data) != payload.preview_digest:
        raise stale_edit("preview_changed", "This file changed after the preview. Preview it again.")
    included = [entry["case_id"] for entry in built.bundle["entries"]]
    if missing := [case_id for case_id in included if case_id not in payload.reviewed_challenge_ids]:
        raise refuse(422, "review_required", "Review every case before downloading.", challenge_ids=missing)
    return built.data


# --- Replies ----------------------------------------------------------------------

class ChallengeSummary(TypedDict):
    challenge_id: str
    task: Literal["recipe", "measurement_spans"]
    title: str | None
    state: State
    reasons: list[Reason]
    risk: Literal["high", "normal"]
    evidence_count: int
    call_count: int
    source_family: str
    source_available: bool
    sealed: bool
    version: str


class ChallengeList(TypedDict):
    challenges: list[ChallengeSummary]
    challenges_truncated: bool


class ChallengeInput(TypedDict):
    media_type: str
    origin: str | None
    text: str | None


class LinePart(TypedDict):
    """A part of a line. `start` and `end` count characters."""
    field: str
    start: int
    end: int
    value: str | None


class ReviewedParts(TypedDict):
    """The right answer for a line, with the fields that must stay unknown."""
    terms: list[LinePart]
    abstain: list[str]


class RecordedPart(LinePart):
    kind: str
    reason: str | None


class RecordedParts(TypedDict):
    terms: list[RecordedPart]


class ChallengeEvidence(TypedDict):
    """One place where the case was found: a recipe line, an import or an evaluation attempt."""
    kind: Literal["food_proposal", "evaluation_attempt", "import"]
    id: str
    reasons: list[Reason]
    source_family: str
    call_count: int
    source_available: bool
    recipe_id: NotRequired[str | None]
    ingredient_id: NotRequired[str | None]
    run_id: NotRequired[str]
    manifest_id: NotRequired[str]
    case_id: NotRequired[str]


class ChallengeDecision(TypedDict):
    state: Literal["verified", "rejected"]
    expected: bundles.ReviewedRecipe | ReviewedParts | None
    reason: str
    correction_origin: str | None
    decided_by: str | None
    decided_at: str
    evidence_id: str


class ChallengeCase(ChallengeSummary):
    input: ChallengeInput | None
    suggested_answer: bundles.ReviewedRecipe | ReviewedParts | None
    recorded_answer: bundles.ReviewedRecipe | RecordedParts | None
    evidence: list[ChallengeEvidence]
    decision: ChallengeDecision | None
    earlier_decisions: list[ChallengeDecision]


class SavedChallenge(TypedDict):
    """The case after a decision. It can have joined another one, with another ID."""
    challenge_id: str
    state: State
    version: str


class LineEntry(bundles.EntryFacts):
    task: Literal["measurement_spans"]
    expected: ReviewedParts
    recorded_answer: RecordedParts


class ChallengeBundle(TypedDict):
    format: str
    version: int
    entries: list[bundles.BundleEntry | LineEntry]
    attachments: list[bundles.BundleAttachment]


class ChallengePreview(TypedDict):
    bundle: ChallengeBundle | None
    byte_size: int
    preview_digest: str | None
    removals: list[bundles.TextRemoval]
    exclusions: list[bundles.LeftOut]


def install(app, authenticate, engine):
    def write(action, change, challenge_id, payload, actor):
        return operations.run(engine, actor, payload.operation_id, action,
                              operations.sent(payload, challenge_id=challenge_id),
                              lambda connection: change(connection, actor, challenge_id, payload), about=[])

    @app.get("/api/challenges", responses={200: {"model": ChallengeList}})
    def list_challenges(reason: Reason | None = None, state: State | None = None, actor=Depends(authenticate)):
        return listing(engine, actor, reason, state)

    @app.get("/api/challenges/{challenge_id}", responses={200: {"model": ChallengeCase}})
    def read_challenge(challenge_id: str, actor=Depends(authenticate)):
        return read(engine, actor, challenge_id)

    @app.post("/api/challenges/export/preview", responses={200: {"model": ChallengePreview}})
    def preview_challenges(payload: Selection, actor=Depends(authenticate)):
        return preview(engine, actor, payload)

    @app.post("/api/challenges/export")
    def export_challenges(payload: ExportRequest, actor=Depends(authenticate)):
        # The bytes themselves. JSON around them would leave the browser to rebuild the file.
        return Response(export(engine, actor, payload), media_type="application/json", headers={
            "Content-Disposition": f'attachment; filename="{FILE_NAME}"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})

    @app.post("/api/challenges/{challenge_id}/verify", responses={200: {"model": SavedChallenge}})
    def verify_challenge(challenge_id: str, payload: Verify, actor=Depends(authenticate)):
        return write("challenge.verify", verify, challenge_id, payload, actor)

    @app.post("/api/challenges/{challenge_id}/reject", responses={200: {"model": SavedChallenge}})
    def reject_challenge(challenge_id: str, payload: Reject, actor=Depends(authenticate)):
        return write("challenge.reject", reject, challenge_id, payload, actor)

    @app.post("/api/challenges/{challenge_id}/assign-family", responses={200: {"model": SavedChallenge}})
    def assign_challenge_family(challenge_id: str, payload: AssignFamily, actor=Depends(authenticate)):
        return write("challenge.assign_family", assign_family, challenge_id, payload, actor)
