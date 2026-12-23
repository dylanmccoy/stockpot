"""Cook sessions: one occasion of cooking a reviewed dinner, frozen when it starts.

The snapshot is copied from the preview worked out inside the Start transaction and never changes.
A scope is one dish or one of its batches. Checks name the scope they belong to, so the same line
in two dishes is checked apart. Nothing here changes stock, a cooking plan or a cook record.
"""
from datetime import datetime, timezone
import json
from typing import Literal

from fastapi import HTTPException
from pydantic import Field, model_validator

from platform_app import meal_plan, meals, operations
from platform_app.database import one
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import StrictModel
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

LINES = {"ingredient": "ingredients", "step": "steps"}


class Start(meal_plan.Preview):
    """The body `/meals/preview` took, with the digest it returned."""

    operation_id: str = Field(min_length=1, max_length=128)
    preview_digest: str = Field(min_length=1, max_length=128)


class Check(StrictModel):
    scope_id: meals.Identity
    kind: Literal["ingredient", "step"]
    line_id: meals.Identity
    checked: bool = Field(strict=True)

    @property
    def line(self):
        return self.scope_id, self.kind, self.line_id


class Checks(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)
    checks: list[Check] = Field(min_length=1, max_length=1000)

    @model_validator(mode="after")
    def one_answer_per_line(self):
        if len({check.line for check in self.checks}) != len(self.checks):
            raise ValueError("Send each line once")
        return self


class Abandon(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(strict=True, ge=1)


def _reviewed_plan(connection, actor, payload):
    """The plan as it is now, or the reason it is not the one the cook reviewed."""
    shown = meal_plan.preview(connection, actor, payload)
    included = [dish for dish in shown["dishes"] if dish["included"]]
    if any("missing" in dish["flags"] for dish in included):
        raise HTTPException(404, "Recipe or revision not found")
    for dish in included:
        if "changed" in dish["flags"]:
            raise stale_edit("recipe_changed", "A recipe in this plan changed. Review it before cooking.",
                             dish_id=dish["id"], current_revision=dish["current"]["revision_id"])
    plan = shown["plan"]
    for dish in included if plan else ():
        # Stock never supplies a linked recipe in one of these states, so its method is still missing.
        paths = [warning["path"] for warning in plan["warnings"]
                 if warning["code"] == "not_expanded" and warning["dish_id"] == dish["id"]
                 and {"changed", "archived", "missing"} & set(warning["flags"])]
        if paths:
            raise stale_edit("linked_recipe_changed", "A linked recipe needs review before cooking.",
                             dish_id=dish["id"], paths=paths)
    if not plan or shown["preview_digest"] != payload.preview_digest:
        raise stale_edit("preview_changed", "The plan or its stock changed. Review it again before cooking.")
    return plan


def _scopes(plan):
    """One scope per dish and one per batch, or a refusal when two of them share an ID."""
    found = []
    for dish in plan["dishes"]:
        for part, scope_id, batch_id in ((dish, dish["dish_id"], None),
                                         *((batch, batch["batch_id"], batch["batch_id"]) for batch in dish["batches"])):
            found.append({"scope_id": scope_id, "dish_id": dish["dish_id"], "batch_id": batch_id,
                          "recipe_id": part["recipe_id"], "revision_id": part["revision_id"], "title": part["title"]})
    if len({scope["scope_id"] for scope in found}) != len(found):
        raise HTTPException(422, "Two parts of this plan share an ID. Remove one dish and add it again.")
    return found


def _pins(plan):
    """Every recipe revision the snapshot names: its dishes, its batches and the uses stock covers."""
    parts = [part for dish in plan["dishes"] for part in (dish, *dish["batches"],
                                                          *(use for use in dish["uses"] if use["reviewed"]))]
    return sorted({(part["recipe_id"], part["revision_id"]) for part in parts})


def _parts(snapshot):
    """The frozen recipe text of each scope."""
    return {identity: part["document"] for dish in snapshot["dishes"]
            for identity, part in ((dish["dish_id"], dish), *((batch["batch_id"], batch) for batch in dish["batches"]))}


def _checked(connection, identity):
    return [dict(row) for row in execute(connection, """SELECT scope_id, kind, line_id FROM cook_session_checks
        WHERE cook_session_id=:id ORDER BY scope_id, kind, line_id""", id=identity).mappings()]


def _stored(connection, actor, identity):
    row = one(connection, """SELECT s.*, u.username AS started_by FROM cook_sessions s JOIN users u ON u.id = s.actor_id
        WHERE s.id=:id AND s.household_id=:household""", id=identity, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Cook session not found")
    return row


def _open(connection, actor, identity, version):
    """The cook session to change. A closed one says so, whatever version the client has."""
    row = _stored(connection, actor, identity)
    if row["state"] != "active":
        raise refuse(409, "already_closed", "This cook session was abandoned.")
    if row["version"] != version:
        raise stale_edit("cook_session_changed", "This cook session changed on another device. Review its progress.",
                         version=row["version"], checks=_checked(connection, identity))
    return row


def _write(engine, actor, payload, action, change, **target):
    """Commit `change(connection)`, which returns the cook session's ID, and reply with its progress.

    The snapshot is left out of the reply, so saved replies stay small.
    """
    pinned = []

    def changed(connection):
        identity = change(connection)
        pinned.extend(execute(connection, """SELECT DISTINCT recipe_id FROM cook_session_pins
            WHERE cook_session_id=:id ORDER BY recipe_id""", id=identity).scalars())
        row = _stored(connection, actor, identity)
        return {"id": identity, "version": row["version"], "state": row["state"],
                "checks": _checked(connection, identity)}
    return operations.run(engine, actor, payload.operation_id, action, operations.sent(payload, **target), changed,
                          about=lambda _: pinned)


def start(engine, actor, payload):
    def change(connection):
        plan = _reviewed_plan(connection, actor, payload)
        meal = meals.stored(connection, actor, payload.meal_id) if payload.meal_id else None
        snapshot = {"schema_version": 1, "preview_digest": payload.preview_digest, "multiplier": payload.multiplier,
                    "meal": {name: meal[name] for name in ("id", "version", "name")} if meal else None,
                    "scopes": _scopes(plan),
                    **{name: plan[name] for name in ("dishes", "rows", "warnings", "expansion")}}
        identity = uid()
        execute(connection, "INSERT INTO cook_sessions VALUES (:id, :household, :actor, :now, 'active', 1, :snapshot)",
                id=identity, household=actor["household_id"], actor=actor["id"],
                now=datetime.now(timezone.utc).isoformat(), snapshot=encode(snapshot))
        for recipe_id, revision_id in _pins(plan):
            execute(connection, "INSERT INTO cook_session_pins VALUES (:id, :recipe, :revision)",
                    id=identity, recipe=recipe_id, revision=revision_id)
        return identity
    return _write(engine, actor, payload, "cook_session.start", change)


def check(engine, actor, identity, payload):
    def change(connection):
        row = _open(connection, actor, identity, payload.version)
        parts = _parts(json.loads(row["snapshot"]))
        known = {(scope_id, kind, line["id"]) for scope_id, document in parts.items()
                 for kind, field in LINES.items() for line in document.get(field, [])}
        if not {asked.line for asked in payload.checks} <= known:
            raise HTTPException(422, "Check only lines of this cook session")
        for asked in payload.checks:
            execute(connection, """INSERT OR IGNORE INTO cook_session_checks VALUES (:id, :scope, :kind, :line)"""
                    if asked.checked else """DELETE FROM cook_session_checks WHERE cook_session_id=:id
                    AND scope_id=:scope AND kind=:kind AND line_id=:line""",
                    id=identity, scope=asked.scope_id, kind=asked.kind, line=asked.line_id)
        execute(connection, "UPDATE cook_sessions SET version = version + 1 WHERE id=:id", id=identity)
        return identity
    return _write(engine, actor, payload, "cook_session.check", change, cook_session_id=identity)


def abandon(engine, actor, identity, payload):
    def change(connection):
        _open(connection, actor, identity, payload.version)
        execute(connection, "UPDATE cook_sessions SET state = 'abandoned', version = version + 1 WHERE id=:id",
                id=identity)
        return identity
    return _write(engine, actor, payload, "cook_session.abandon", change, cook_session_id=identity)


def list_active(connection, actor):
    """What a cook can resume, latest first."""
    rows = execute(connection, """SELECT s.id, s.version, s.started_at, u.username AS started_by,
            json_extract(s.snapshot, '$.meal.name') AS meal_name, json_extract(s.snapshot, '$.scopes') AS scopes
        FROM cook_sessions s JOIN users u ON u.id = s.actor_id
        WHERE s.household_id=:household AND s.state='active' ORDER BY s.started_at DESC, s.id""",
        household=actor["household_id"]).mappings()
    return [{**{name: row[name] for name in ("id", "version", "started_at", "started_by", "meal_name")},
             "dish_titles": [scope["title"] for scope in json.loads(row["scopes"]) if not scope["batch_id"]]}
            for row in rows]


def read(connection, actor, identity):
    row = _stored(connection, actor, identity)
    return {**{name: row[name] for name in ("id", "version", "state", "started_at", "started_by")},
            "checks": _checked(connection, identity), "snapshot": json.loads(row["snapshot"])}


def uses(connection, recipe_id):
    """How many cook sessions pin a recipe, by state. Only active ones need it kept."""
    counts = dict(execute(connection, """SELECT state, COUNT(*) FROM cook_sessions WHERE id IN (
        SELECT cook_session_id FROM cook_session_pins WHERE recipe_id=:recipe) GROUP BY state""",
        recipe=recipe_id).tuples().all())
    return counts.get("active", 0), counts.get("abandoned", 0)


def forget_recipe(connection, recipe_id):
    """Delete the abandoned cook sessions that hold the text of a recipe being removed for good."""
    execute(connection, """DELETE FROM cook_sessions WHERE state='abandoned' AND id IN (
        SELECT cook_session_id FROM cook_session_pins WHERE recipe_id=:recipe)""", recipe=recipe_id)
