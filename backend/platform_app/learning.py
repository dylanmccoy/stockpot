"""Versioned learning from captured observations. Household records remain authoritative."""
from dataclasses import replace
import json
from datetime import datetime, timezone
import hashlib

from fastapi import Depends, HTTPException, Query
from pydantic import Field

from platform_app import food_redirects, operations, preferences, split_answers
from platform_app.contracts import StrictModel
from platform_app.database import one, read_transaction
from platform_app.groceries import positive
from platform_app.learning_evidence import (
    ACTIONS, Reader, calculate, disabled_intervals, observations, read_rule, reset_cutoffs, state,
)
from platform_app.learning_scoring import Rule
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.preference_names import Names
from platform_app.preference_subjects import CAPABILITIES, PERSONAL_UNITS, UNIT_MODES, alike, live, scope, validate_subject
from platform_app.preferences import overrides, permitted_food
from platform_app.stale import stale_edit
from platform_app.stock_settings import record_mode_changes, tracking_snapshot
from platform_app.units import unit_info


class RuleCreate(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    rule: Rule


class Replay(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    version: int = Field(ge=1)


def high_water(connection):
    return one(connection, """SELECT coalesce((SELECT seq FROM sqlite_sequence
        WHERE name='learning_observation_order'),0) AS n""")["n"]


class Control(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    enabled: bool


def control(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    current = state(connection, actor, payload.capability)
    if current["enabled"] != payload.enabled:
        if payload.enabled:
            execute(connection, """UPDATE learning_disabled SET end_sequence=:n
                WHERE household_id=:h AND owner_id=:o AND capability=:c AND end_sequence IS NULL""",
                h=household, o=owner, c=payload.capability, n=high_water(connection))
        else:
            execute(connection, "INSERT INTO learning_disabled VALUES (:id,:h,:o,:c,:n,NULL)",
                id=uid(), h=household, o=owner, c=payload.capability, n=high_water(connection))
        execute(connection, """INSERT INTO learning_state VALUES (:h,:o,:c,:v,:e)
            ON CONFLICT(household_id,owner_id,capability) DO UPDATE SET enabled=excluded.enabled""",
            h=household, o=owner, c=payload.capability, v=current["active_version"], e=int(payload.enabled))
    return {"capability": payload.capability, "enabled": payload.enabled}


class Subject(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    capability: str
    subject: str = Field(min_length=1, max_length=2048)


def reset(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    subjects = _subjects(connection, household, payload)
    for subject in subjects:
        execute(connection, """INSERT INTO learning_resets VALUES (:h,:o,:c,:s,:n)
            ON CONFLICT(household_id,owner_id,capability,subject) DO UPDATE SET cutoff=excluded.cutoff""",
            h=household, o=owner, c=payload.capability, s=subject, n=high_water(connection))
    _forget_manual(connection, household, owner, payload.capability, subjects)
    return {"capability": payload.capability, "subject": subjects[0], "reset": True}


def _subjects(connection, household, payload):
    """The subject asked about as it is now, then as it was for each food merged into that one."""
    validate_subject(connection, household, payload.capability, payload.subject)
    return alike(food_redirects.saved(connection, household), payload.capability, payload.subject)


def _forget_manual(connection, household, owner, capability, subjects):
    execute(connection, """DELETE FROM learning_overrides WHERE household_id=:h AND owner_id=:o
        AND capability=:c AND subject IN (SELECT value FROM json_each(:subjects))""",
        h=household, o=owner, c=capability, subjects=encode(subjects))


class Override(Subject):
    value: str | None = Field(default=None, max_length=2048)


def override(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    subjects = _subjects(connection, household, payload)
    if payload.value is None:
        _forget_manual(connection, household, owner, payload.capability, subjects)
    else:
        valid = (payload.capability == "food.choice" and permitted_food(
                    connection, household, payload.subject, payload.value))
        valid = valid or (payload.capability == "cook.optional" and payload.value in ("include", "omit"))
        valid = valid or (payload.capability == "display.personal_units" and payload.value in UNIT_MODES)
        if payload.capability == "display.personal_units" and payload.subject.startswith("display:"):
            valid = (payload.value in UNIT_MODES or
                     any(unit_info(payload.value, convention) for convention in ("metric", "us_customary", "uk")))
        if payload.capability == "stock.tracking":
            category = one(connection, """SELECT id FROM food_categories WHERE id=:id
                AND (household_id IS NULL OR household_id=:h)""", id=payload.subject, h=household)
            valid = bool(category) and payload.value in ("quantity", "presence", "always", "untracked")
        if payload.capability == "purchase.size":
            payload.value = str(positive(payload.value))
            valid = True
        if payload.capability == "measurement.accounting":
            valid = bool(payload.value.strip()) and len(payload.value) <= 80
        if not valid:
            raise HTTPException(422, "Invalid manual preference")
        if payload.capability == "food.choice":
            payload.value = food_redirects.resolve(food_redirects.saved(connection, household), payload.value)
        execute(connection, """INSERT INTO learning_overrides VALUES (:h,:o,:c,:s,:v)
            ON CONFLICT(household_id,owner_id,capability,subject) DO UPDATE SET value=excluded.value""",
            h=household, o=owner, c=payload.capability, s=subjects[0], v=payload.value)
    if payload.capability == "display.personal_units" and payload.subject.startswith("display:"):
        record(connection, payload.operation_id, "display.scoped", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="display.personal_units", source=subjects[0], revision=None,
            result=payload.value or "", choice="deliberate"))
    return {"capability": payload.capability, "subject": subjects[0], "value": payload.value}


def topic(actor, capability, subject=None):
    """What a saved reply is about: one subject, or every subject of a capability."""
    return "learning:" + encode([*scope(actor, capability), capability, subject])


def operation(engine, actor, payload, action, perform, *, about=()):
    def change(connection):
        capability = getattr(payload, "capability", None)
        if action == "activate":
            run = one(connection, "SELECT capability FROM learning_runs WHERE id=:id AND household_id=:h",
                      id=payload.run_id, h=actor["household_id"])
            capability = run["capability"] if run else None
        before = None
        if capability == "stock.tracking" and action in ("control", "override", "reset", "delete", "activate"):
            before = tracking_snapshot(connection, actor["household_id"])
        result = perform(connection)
        if before is not None:
            record_mode_changes(connection, actor, before)
        return result

    return operations.run(engine, actor, payload.operation_id, "learning." + action, operations.sent(payload), change,
                          about=about)


def create_rule(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    version = one(connection, """SELECT coalesce(max(version),1)+1 AS next FROM learning_rules
        WHERE household_id=:h AND owner_id=:o AND capability=:c""",
        h=household, o=owner, c=payload.capability)["next"]
    execute(connection, "INSERT INTO learning_rules VALUES (:h,:o,:c,:v,:rule)",
            h=household, o=owner, c=payload.capability, v=version, rule=payload.rule.model_dump_json())
    return {"capability": payload.capability, "version": version, "rule": payload.rule.model_dump()}


def fingerprint(connection, actor, capability):
    household, owner = scope(actor, capability)
    actor_id = actor["id"] if CAPABILITIES[capability] == "personal" else None
    rows = execute(connection, """SELECT q.sequence,o.id,o.envelope FROM observations o
        JOIN learning_observation_order q ON q.observation_id=o.id
        WHERE o.household_id=:h AND (:a IS NULL OR o.actor_id=:a) ORDER BY q.sequence""",
        h=household, a=actor_id).mappings()
    relevant = []
    for row in rows:
        try:
            action = json.loads(row["envelope"]).get("action")
        except (ValueError, AttributeError):
            continue
        if action in ACTIONS[capability]:
            relevant.append([row["sequence"], row["id"], row["envelope"]])
    resets = reset_cutoffs(connection, household, owner, capability)
    intervals = [list(r) for r in disabled_intervals(connection, household, owner, capability)]
    manual = overrides(connection, household, owner, capability)
    invalidations = []
    if capability == "measurement.estimate":
        invalidations = [list(row) for row in execute(connection, """SELECT observation_id,sequence,event_time,supersedes
            FROM learning_invalidations WHERE household_id=:h ORDER BY sequence""", h=household)]
    return hashlib.sha256(encode([state(connection, actor, capability), relevant, resets, intervals, manual,
                                  invalidations, food_redirects.saved(connection, household),
                                  split_answers.everything(connection, household)]).encode()).hexdigest()


def candidate(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    current = state(connection, actor, payload.capability)
    if not current["enabled"]:
        raise HTTPException(409, "Enable this capability before replaying")
    rule = read_rule(connection, actor, payload.capability, payload.version)
    result = calculate(connection, actor, payload.capability, rule)
    active = calculate(connection, actor, payload.capability, read_rule(connection, actor, payload.capability, current["active_version"]))
    result.update(id=uid(), capability=payload.capability, version=payload.version,
                  comparison={"active_version": current["active_version"], "score": active["score"]})
    execute(connection, "INSERT INTO learning_runs VALUES (:id,:h,:o,:c,:v,:fp,:result)",
            id=result["id"], h=household, o=owner, c=payload.capability, v=payload.version,
            fp=fingerprint(connection, actor, payload.capability), result=encode(result))
    return result


class Activate(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    run_id: str = Field(min_length=1, max_length=128)


def activate(connection, actor, payload):
    row = one(connection, "SELECT * FROM learning_runs WHERE id=:id AND household_id=:h",
              id=payload.run_id, h=actor["household_id"])
    if not row or scope(actor, row["capability"])[1] != row["owner_id"]:
        raise HTTPException(404, "Learning replay not found")
    if row["fingerprint"] != fingerprint(connection, actor, row["capability"]):
        raise stale_edit("learning_evidence_changed", "Learning evidence changed. Replay again.")
    household, owner = scope(actor, row["capability"])
    execute(connection, """INSERT INTO learning_state VALUES (:h,:o,:c,:v,1)
        ON CONFLICT(household_id,owner_id,capability) DO UPDATE SET active_version=excluded.active_version""",
        h=household, o=owner, c=row["capability"], v=row["version"])
    return {"capability": row["capability"], "active_version": row["version"]}


def learning_events(connection, actor, capability):
    household, _ = scope(actor, capability)
    actor_id = actor["id"] if CAPABILITIES[capability] == "personal" else None
    reader = Reader(connection, household, capability)
    for sequence, identity, key, event in observations(connection, household, actor_id):
        if event.action in ACTIONS[capability]:
            item = reader.read(key, event, identity)
            yield identity, event, item and replace(item, subject=live(reader.redirects, capability, item.subject))


def export_learning(connection, actor, capability, subject=None):
    household, owner = scope(actor, capability)
    subjects = None
    if subject is not None:
        validate_subject(connection, household, capability, subject)
        subjects = alike(food_redirects.saved(connection, household), capability, subject)
    events = [{"id": identity, "subject": item and item.subject, **event.model_dump(mode="json")}
              for identity, event, item in learning_events(connection, actor, capability)
              if subjects is None or item and item.subject in subjects]
    rules = [{"version": row["version"], "rule": json.loads(row["rule"])} for row in execute(connection,
        """SELECT version,rule FROM learning_rules WHERE household_id=:h AND owner_id=:o
        AND capability=:c ORDER BY version""", h=household, o=owner, c=capability).mappings()]
    return {"version": 1, "capability": capability, "scope": CAPABILITIES[capability],
            "state": state(connection, actor, capability), "rules": [{"version": 1, "rule": Rule().model_dump()}, *rules],
            "observations": events, "overrides": {s: v for s, v in overrides(connection, household, owner, capability).items()
                                                 if subjects is None or s in subjects},
            "resets": [s for s in reset_cutoffs(connection, household, owner, capability)
                       if subjects is None or s in subjects]}


def delete_learning(connection, actor, payload):
    household, owner = scope(actor, payload.capability)
    subjects = _subjects(connection, household, payload)
    selected = [(identity, event, item) for identity, event, item in learning_events(connection, actor, payload.capability)
                if item and item.subject == subjects[0]]
    for identity, event, item in selected:
        if item.supersedes:
            # Keep only the invalidation when deleting the correction's learning data.
            execute(connection, """INSERT INTO learning_invalidations SELECT :h,:o,sequence,:time,:s
                FROM learning_observation_order WHERE observation_id=:o""",
                h=household, o=identity, time=event.time.isoformat(), s=item.supersedes)
        execute(connection, "DELETE FROM observations WHERE id=:id", id=identity)
    # Candidate snapshots and cached responses can contain the deleted evidence.
    execute(connection, """DELETE FROM learning_runs WHERE household_id=:h AND owner_id=:o AND capability=:c""",
            h=household, o=owner, c=payload.capability)
    for about in (topic(actor, payload.capability), *(topic(actor, payload.capability, subject) for subject in subjects)):
        operations.forget(connection, about, "This learning result was deleted")
    reset(connection, actor, payload)
    return {"capability": payload.capability, "subject": subjects[0],
            "deleted_count": len(selected)}


def list_preferences(connection, actor, capability):
    household, owner = scope(actor, capability)
    current = state(connection, actor, capability)
    settings = preferences.read(connection, actor, capability)
    learned = settings.learned
    subjects = {*learned, *settings.manual, *(live(settings.redirects, capability, subject)
                                              for subject in reset_cutoffs(connection, household, owner, capability))}
    if capability == "display.personal_units":
        subjects.add(PERSONAL_UNITS)
    if capability in ("purchase.size", "measurement.accounting"):
        subjects.update(settings.saved)
    entries = []
    names = Names(connection, household, capability)
    for subject in sorted(subjects):
        try:
            explanation = settings.explain(subject)
        except HTTPException as exc:
            if exc.status_code == 404:
                continue
            raise
        entry = learned.get(subject)
        explanation["candidate"] = entry["value"] if entry else None
        if entry and entry["value"] and capability == "food.choice" and explanation["origin"] == "curated":
            explanation["reason"] = "Previous comparable personal choices; availability is checked when choosing"
        # A learned food is offered when it is on hand, so it is what the screen shows.
        waits = capability == "food.choice" and explanation["origin"] == "curated" and explanation["candidate"]
        explanation["subject_name"] = names.subject(subject)
        explanation["value_name"] = names.value(subject, waits or explanation["value"])
        entries.append(explanation)
    versions = [{"version": 1, "rule": Rule().model_dump()}]
    versions.extend({"version": row["version"], "rule": json.loads(row["rule"])} for row in execute(connection,
        """SELECT version,rule FROM learning_rules WHERE household_id=:h AND owner_id=:o
        AND capability=:c ORDER BY version""", h=household, o=owner, c=capability).mappings())
    return {"capability": capability, "scope": CAPABILITIES[capability], **current,
            "versions": versions, "preferences": entries}


def install(app, authenticate, engine):
    @app.get("/api/learning")
    def learning_status(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {cap: {**state(connection, actor, cap), "scope": kind}
                    for cap, kind in CAPABILITIES.items()}

    @app.get("/api/learning/preferences")
    def list_learned(capability: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return list_preferences(connection, actor, capability)

    @app.get("/api/learning/export")
    def export(capability: str, subject: str | None = None, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return export_learning(connection, actor, capability, subject)

    @app.post("/api/learning/delete")
    def delete(payload: Subject, actor=Depends(authenticate)):
        return operation(engine, actor, payload, "delete",
                         lambda connection: delete_learning(connection, actor, payload))

    @app.get("/api/learning/explain")
    def explain(capability: str, subject: str, available: list[str] | None = Query(default=None),
                explicit: str | None = None, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return preferences.read(connection, actor, capability).explain(subject, available, explicit)

    @app.post("/api/learning/rules")
    def add_rule(payload: RuleCreate, actor=Depends(authenticate)):
        return operation(engine, actor, payload, "rules",
                         lambda connection: create_rule(connection, actor, payload))

    @app.post("/api/learning/replay")
    def replay_rule(payload: Replay, actor=Depends(authenticate)):
        return operation(engine, actor, payload, "replay",
                         lambda connection: candidate(connection, actor, payload),
                         about=lambda _: [topic(actor, payload.capability)])

    @app.post("/api/learning/override")
    def save_override(payload: Override, actor=Depends(authenticate)):
        return operation(engine, actor, payload, "override",
                         lambda connection: override(connection, actor, payload),
                         about=lambda result: [topic(actor, payload.capability, result["subject"])])

    @app.post("/api/learning/control")
    def control_capability(payload: Control, actor=Depends(authenticate)):
        return operation(engine, actor, payload, "control",
                         lambda connection: control(connection, actor, payload))

    @app.post("/api/learning/reset")
    def reset_subject(payload: Subject, actor=Depends(authenticate)):
        return operation(engine, actor, payload, "reset",
                         lambda connection: reset(connection, actor, payload))

    @app.post("/api/learning/activate")
    def activate_rule(payload: Activate, actor=Depends(authenticate)):
        return operation(engine, actor, payload, "activate",
                         lambda connection: activate(connection, actor, payload))