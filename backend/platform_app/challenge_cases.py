"""Challenge cases: evidence of something a person should check, grouped by source family and input.

Nothing here is stored. Evidence is read from its owner each time: an unfamiliar measurement, an
evaluation attempt or an import that was corrected again and again. One case is one task, one
normalized input and one family (`source_families`). `challenge_decisions` holds what was decided.
"""
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import json
from uuid import UUID

from platform_app import (challenge_decisions, evaluation, evaluation_bundle, evaluation_workflows as workflows,
                          source_blobs, source_families, span_resolution)
from platform_app.database import one
from platform_app.persistence import encode, execute

RECIPE, LINE = evaluation.RECIPE, evaluation.LINE
REASONS = ("disputed", "invalid", "unfamiliar", "repeatedly_corrected", "expensive")
STATES = ("unverified", "verified", "rejected")
# An unread one of these changes an amount.
CRITICAL = ("quantity", "unit", *span_resolution.CONVERSIONS)


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


@dataclass
class Evidence:
    kind: str
    id: str
    reasons: list[str]
    source_family: str
    call_count: int
    high_risk: bool
    found_at: datetime
    title: str | None
    input_sha256: str
    # The line itself. A page is read only when it is shown or exported.
    text: str | None = None
    source_available: bool = True
    refers_to: dict = field(default_factory=dict)

    @property
    def task(self):
        return RECIPE if self.text is None else LINE

    @property
    def same_input(self):
        """What makes two inputs one: the same words of a line, or the same bytes of a page."""
        return self.input_sha256 if self.text is None else " ".join(self.text.split()).casefold()


def _moment(value):
    at = datetime.fromisoformat(value)
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


# --- Evidence ---------------------------------------------------------------------

def _completed_reviews(connection, household, proposal_id):
    return [json.loads(result) for result in execute(connection, """SELECT result FROM owned_jobs
        WHERE household_id = :h AND owner_kind = 'food_proposal' AND owner_id = :id AND state = 'complete'
        ORDER BY attempt""", h=household, id=proposal_id).scalars()]


def _unfamiliar(connection, household):
    rows = execute(connection, """SELECT c.*, p.recipe_id, json_extract(p.frozen, '$.text') AS line,
        (SELECT coalesce(sum(j.calls), 0) FROM owned_jobs j WHERE j.household_id = c.household_id
            AND j.owner_kind = 'food_proposal' AND j.owner_id = c.proposal_id) AS calls
        FROM challenge_candidates c JOIN food_proposals p ON p.id = c.proposal_id
        WHERE c.household_id = :h""", h=household).mappings().all()
    for row in rows:
        terms = span_resolution.fold(_completed_reviews(connection, household, row["proposal_id"])) or []
        yield Evidence(
            kind="food_proposal", id=row["proposal_id"], reasons=["unfamiliar"], source_family=row["source_family"],
            call_count=row["calls"], found_at=_moment(row["created_at"]), title=row["line"], text=row["line"],
            high_risk=any(term["field"] in CRITICAL and term["state"] != "accepted" for term in terms),
            input_sha256=_sha256(row["line"]),
            refers_to={"recipe_id": row["recipe_id"], "ingredient_id": row["occurrence_id"]})


def _disputes_a_number(review, spans):
    text = {span["locator"]: span["text"] for span in spans}
    return any(evaluation.extract_numbers(text.get(locator, "")) for lines in workflows.FIELDS
               for side in ("model_only", "baseline_only") for locator in review[lines][side])


def _registered(datasets, manifest_id, case_id, input_sha256):
    """The registered case with this exact page, or None once it changed or went."""
    cases = datasets[manifest_id].manifest["cases"] if manifest_id in datasets else []
    return next((case for case in cases if case["id"] == case_id and case.get("input_sha256") == input_sha256), None)


def _attempts(connection, household, datasets):
    # A saved answer has no job of its own, and a cancelled job may never have been answered.
    rows = execute(connection, """SELECT a.id, a.run_id, a.case_id, a.state, a.result, a.error_code, a.finished_at,
        j.calls, c.frozen, r.manifest_id FROM evaluation_attempts a
        JOIN evaluation_runs r ON r.id = a.run_id
        JOIN evaluation_cases c ON c.run_id = a.run_id AND c.case_id = a.case_id
        JOIN owned_jobs j ON j.id = a.job_id
        WHERE r.household_id = :h AND a.state IN ('complete', 'failed') AND j.state != 'cancelled'
        AND (j.calls > 1 OR a.error_code = 'invalid_result' OR json_type(a.result, '$.review') = 'object')""",
        h=household).mappings().all()
    for row in rows:
        frozen, result = json.loads(row["frozen"]), json.loads(row["result"]) if row["result"] else None
        review, wrong = (result["review"], result["score"]["wrong_numbers"]["count"] > 0) if result else (None, False)
        disputed = workflows.disputed_lines(review) > 0
        invalid, expensive = row["error_code"] == "invalid_result", row["calls"] > 1
        if not (disputed or invalid or expensive):
            continue
        yield Evidence(
            kind="evaluation_attempt", id=row["id"], source_family=frozen["source_family"], call_count=row["calls"],
            reasons=[name for name, found in (("disputed", disputed), ("invalid", invalid), ("expensive", expensive))
                     if found],
            high_risk=wrong or disputed and _disputes_a_number(review, frozen["candidates"]),
            found_at=_moment(row["finished_at"]), title=frozen["expected"].get("title"),
            input_sha256=frozen["input_sha256"],
            source_available=_registered(datasets, row["manifest_id"], row["case_id"], frozen["input_sha256"]) is not None,
            refers_to={"run_id": row["run_id"], "manifest_id": row["manifest_id"], "case_id": row["case_id"]})


def _numbers(document):
    """The numbers of each line that has any, by its ID."""
    return {(lines, line["id"]): numbers for lines in workflows.FIELDS for line in document[lines]
            if (numbers := evaluation.extract_numbers(line["text"]))}


def _corrected(connection, household):
    corrections = {}
    for source, time in execute(connection, """SELECT json_extract(envelope, '$.source'), json_extract(envelope, '$.time')
            FROM observations WHERE household_id = :h AND json_extract(envelope, '$.action') = 'import.corrected'""",
            h=household):
        corrections.setdefault(source, []).append(_moment(time))
    repeated = {source: sorted(times) for source, times in corrections.items() if len(times) > 1}
    rows = execute(connection, """SELECT i.id, i.recipe_id, s.origin, s.digest, head.document,
        first.document AS extracted FROM imports i JOIN import_sources s ON s.id = i.source_id
        JOIN import_drafts head ON head.id = i.head_id
        JOIN import_drafts first ON first.import_id = i.id AND first.parent_id IS NULL
        WHERE i.household_id = :h AND i.id IN (SELECT value FROM json_each(:ids))""",
        h=household, ids=encode(list(repeated))).mappings()
    for row in rows:
        document = json.loads(row["document"])
        yield Evidence(
            kind="import", id=row["id"], reasons=["repeatedly_corrected"], call_count=0, found_at=repeated[row["id"]][1],
            source_family=source_families.recorded_family(row["origin"], row["digest"]), title=document["title"],
            high_risk=_numbers(json.loads(row["extracted"])) != _numbers(document), input_sha256=row["digest"],
            refers_to={"recipe_id": row["recipe_id"], "ingredient_id": None})


# --- Cases ------------------------------------------------------------------------

def _case_id(household, evidence):
    """The ID a case has while its family is only the recorded one. It covers the household's own ID,
    so nobody can find a short line by guessing."""
    parts = [household, evidence.task, evidence.same_input, source_families.key(evidence.source_family)]
    return str(UUID(bytes=hashlib.sha256(encode(parts).encode()).digest()[:16], version=5))


def _content(decision):
    return decision["state"], decision["expected"], decision["correction_origin"]


class Case:
    """Evidence about one input of one family, oldest first."""

    def __init__(self, household, evidence: list[Evidence], families, sealed, decisions):
        self.evidence = sorted(evidence, key=lambda item: (item.found_at, item.id))
        first = self.evidence[0]
        self.task, self.recorded_families = first.task, {item.source_family for item in evidence}
        self.id = _case_id(household, first)
        self.ids = {_case_id(household, item) for item in evidence}
        self.source_family = families.name(first.source_family)
        self.sealed = (families.family(first.source_family) in sealed.families
                       or self.task == RECIPE and first.input_sha256.casefold() in sealed.inputs)
        # What a person sees, and what a decision is made on.
        self.shown = next((item for item in self.evidence if item.source_available), None)
        self.source_available = self.shown is not None
        about = [decision for decision in decisions if decision["case_ids"] & self.ids]
        self.decision = self._standing(about)
        self.earlier = [decision for decision in reversed(about)
                        if decision["state"] != "withdrawn" and decision is not self.decision]
        self.state = self.decision["state"] if self.decision else "unverified"
        found = {reason for item in evidence for reason in item.reasons}
        self.reasons = [reason for reason in REASONS if reason in found]
        self.high_risk = any(item.high_risk for item in evidence)
        self.call_count = sum(item.call_count for item in evidence)
        self.version = _sha256(encode([
            sorted(self.ids), self.source_family, self.shown and [self.shown.id, self.shown.input_sha256],
            sorted(str(families.assignment(name)) for name in self.recorded_families), [row["id"] for row in about]]))

    def _standing(self, about):
        """The decision that counts, if any.

        Each ID has its newest one. After a join every ID needs one and they must agree. An ID without one
        may have lost it to a removal. The answer must also be about the very input shown now, since its
        offsets mean other words in a line that is spaced differently.
        """
        newest = {case_id: decision for decision in about for case_id in decision["case_ids"] & self.ids}
        if newest.keys() != self.ids:
            return None
        last = max(newest.values(), key=lambda decision: decision["number"])
        agreed = all(_content(decision) == _content(last) for decision in newest.values())
        about_this = self.shown is None or last["input_sha256"] == self.shown.input_sha256
        return last if agreed and about_this and self.evidence_of(last) else None

    def evidence_of(self, decision):
        """The evidence a decision was made on, while the case holds it."""
        return next((item for item in self.evidence
                     if (item.kind, item.id) == (decision["evidence_kind"], decision["evidence_id"])), None)

    @property
    def order(self):
        return not self.high_risk, -len(self.evidence), -self.call_count, self.id


class Cases:
    """Every challenge case of one household, read at one moment."""

    def __init__(self, connection, household):
        self.connection, self.household = connection, household
        self.datasets = evaluation_bundle.read_datasets()
        families = source_families.read(connection, household)
        sealed = evaluation_bundle.sealed_cases(self.datasets, families=families)
        decisions = challenge_decisions.read(connection, household)
        groups: dict[tuple, list[Evidence]] = {}
        for item in (*_unfamiliar(connection, household), *_attempts(connection, household, self.datasets),
                     *_corrected(connection, household)):
            groups.setdefault((item.task, item.same_input, families.family(item.source_family)), []).append(item)
        self.all = sorted((Case(household, evidence, families, sealed, decisions) for evidence in groups.values()),
                          key=lambda case: case.order)
        self._by_id = {case_id: case for case in self.all for case_id in case.ids}

    def find(self, case_id):
        """The case with this ID, or the one it was joined to."""
        return self._by_id.get(case_id)

    def registered(self, evidence):
        """The registered case behind an evaluation attempt."""
        if evidence.kind != "evaluation_attempt":
            return None
        return _registered(self.datasets, evidence.refers_to["manifest_id"], evidence.refers_to["case_id"],
                           evidence.input_sha256)

    def source(self, evidence):
        """The exact input: its media type, origin and bytes."""
        if evidence.kind == "food_proposal":
            return "text/plain", None, evidence.text.encode()
        if case := self.registered(evidence):
            return (case.get("media_type", "text/html"), case.get("origin"),
                    evaluation_bundle._case_page(self.datasets[evidence.refers_to["manifest_id"]], case))
        row = one(self.connection, """SELECT s.media_type, s.origin, s.digest FROM imports i
            JOIN import_sources s ON s.id = i.source_id WHERE i.id = :id AND i.household_id = :h""",
            id=evidence.id, h=self.household)
        assert row is not None
        return row["media_type"], row["origin"], source_blobs.stored_bytes(self.connection, self.household, row["digest"])

    def recorded_answer(self, evidence):
        """What was first answered: the model's terms or recipe, or what was extracted. Never a later edit."""
        if evidence.kind == "food_proposal":
            terms = next(result["terms"] for result in _completed_reviews(self.connection, self.household, evidence.id)
                         if "terms" in result)
            # A stated equivalent is kept with a reason of its own, which no answer may give.
            return {"terms": [{**{name: term[name] for name in ("field", "start", "end", "kind", "value")},
                               "reason": term["reason"] if term["kind"] == "unknown" else None} for term in terms]}
        if evidence.kind == "import":
            return self._draft(evidence, "d.parent_id IS NULL")
        row = one(self.connection, "SELECT result FROM evaluation_attempts WHERE id = :id", id=evidence.id)
        output = json.loads(row["result"])["output"] if row and row["result"] else None
        return output and evaluation_recipe(output)

    def suggested_answer(self, evidence):
        """What a person starts their review from, in the form of an expected answer."""
        if case := self.registered(evidence):
            return evaluation_recipe(case["expected"])
        if evidence.kind == "import":
            return self._draft(evidence, "d.id = i.head_id")
        terms = span_resolution.fold(_completed_reviews(self.connection, self.household, evidence.id)) or []
        read = [{name: term[name] for name in ("field", "start", "end", "value")} for term in terms
                if term["state"] == "accepted"]
        fields = {term["field"] for term in read}
        return {"terms": read, "abstain": list(dict.fromkeys(
            term["field"] for term in terms if term["state"] == "unresolved" and term["field"] not in fields))}

    def _draft(self, evidence, which):
        row = one(self.connection, f"""SELECT d.document FROM imports i JOIN import_drafts d ON d.import_id = i.id
            WHERE i.id = :id AND i.household_id = :h AND {which}""", id=evidence.id, h=self.household)
        assert row is not None
        document = json.loads(row["document"])
        groups = {group["id"]: group["title"] for name in ("ingredient_groups", "instruction_groups")
                  for group in document.get(name, [])}
        return evaluation_recipe({"title": document["title"], **{name: [
            {"text": line["text"], "group": groups.get(line.get("group"), line.get("group"))}
            for line in document[name]] for name in workflows.FIELDS}})


def evaluation_recipe(recipe):
    """The fields of a recipe that an evaluation compares."""
    return {"title": recipe.get("title") or "", **{name: [
        {"text": line["text"], "group": line.get("group")} for line in recipe.get(name, [])]
        for name in workflows.FIELDS}}
