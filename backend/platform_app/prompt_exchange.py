"""Portable manual prompt exchange with explicit redaction, validation, and approval.

Works with every AI provider and CLI disabled. Never makes outbound network calls.
Reuses Interchange v1 parsing/validation and immutable revision persistence.
"""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import re
from typing import Any, Callable, Literal

from fastapi import HTTPException
from pydantic import Field

from platform_app import components
from platform_app.database import one, write_transaction
from platform_app.interchange import (
    InterchangeError,
    export_document,
    parse_interchange,
    validate_for_edit,
)
from platform_app.observations import Observation, record
from platform_app.recipes import (
    StrictModel,
    encode,
    execute,
    lookup_operation,
    persist_document,
    read_recipe,
    uid,
)

PROMPT_VERSION = "manual-exchange/1"
MAX_NOTE_LENGTH = 2000

_PRIVATE_KEY_BEGIN = re.compile(r"-----BEGIN (?:[A-Z0-9 ]{0,32} )?PRIVATE KEY-----", re.I)
_PRIVATE_KEY_END = re.compile(r"-----END (?:[A-Z0-9 ]{0,32} )?PRIVATE KEY-----", re.I)

_SECRET_KEYS = (
    r"password|passwd|secret|token|csrf[-_]?token|xsrf[-_]?token"
    r"|api[-_]?key|access[-_]?token|auth[-_]?token|session[-_]?id"
)
_QUERY_SECRET_KEYS = r"password|passwd|secret|csrf|xsrf|token|api[-_]?key|access[-_]?token|authorization|session[-_]?id|sig|signature|credential"

_REDACTION_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("bearer_token", re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{8,}", re.I)),
    ("credential_url", re.compile(r"(https?://)[^\s/<>@:]{1,200}:[^\s/<>@]{1,200}@", re.I)),
    ("secret_query", re.compile(rf"([?&](?:{_QUERY_SECRET_KEYS})=)[^&\s\"'<>]+", re.I)),
    (
        "secret_assignment",
        re.compile(
            rf"""(\b(?:{_SECRET_KEYS})\s*[:=]\s*)(?:"[^"\r\n]{{1,500}}"|'[^'\r\n]{{1,500}}'|[^\s"'<>;,]+)""",
            re.I,
        ),
    ),
    ("email", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("phone", re.compile(r"(?<!\d)(?:\+?\d[\d\s().-]{8,}\d)(?!\d)")),
)

_SECRET_LEAK_CHECK = re.compile(
    r"-----BEGIN (?:[A-Z0-9 ]{0,32} )?PRIVATE KEY-----"
    r"|\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{8,}"
    r"|https?://(?!\[REDACTED\])[^\s/<>@:]{1,200}:[^\s/<>@]{1,200}@"
    rf"|[?&](?:{_QUERY_SECRET_KEYS})=(?!\[REDACTED\])[^&\s\"'<>]+"
    rf"""|\b(?:{_SECRET_KEYS})\s*[:=]\s*(?!\[REDACTED\]|\"\[REDACTED\]\"|'\[REDACTED\]')(?:\"[^\"\r\n]{{1,500}}\"|'[^'\r\n]{{1,500}}'|[^\s\"'<>;,]{{4,}})""",
    re.I,
)


class ExchangePreviewRequest(StrictModel):
    instructions: str = Field(default="", max_length=MAX_NOTE_LENGTH)


class ExchangeExportRequest(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    instructions: str = Field(default="", max_length=MAX_NOTE_LENGTH)


class ExchangeValidateRequest(StrictModel):
    format: Literal["yaml", "json"] = "yaml"
    response: str = Field(max_length=512_000)
    prompt_sha256: str | None = Field(default=None, max_length=128)


class ExchangeApproveRequest(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class ExchangeActionRequest(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    response: str | None = Field(default=None, max_length=512_000)


def _redact_private_keys(value: str) -> tuple[str, int]:
    """Linear-time private key redaction (handles unclosed headers without backtracking)."""
    parts: list[str] = []
    pos = 0
    count = 0
    while True:
        begin = _PRIVATE_KEY_BEGIN.search(value, pos)
        if not begin:
            parts.append(value[pos:])
            break
        parts.append(value[pos : begin.start()])
        parts.append("[REDACTED]")
        count += 1
        end = _PRIVATE_KEY_END.search(value, begin.end())
        if end:
            pos = end.end()
        else:
            # Unclosed key block: redact to end of text so no key material leaks.
            break
    return "".join(parts), count


def redact_text(value: str) -> tuple[str, int, list[str]]:
    """Redact recognizable credentials, emails, and phone numbers from prompt text."""
    text, pk_count = _redact_private_keys(value)
    total = pk_count
    categories: list[str] = ["private_key"] if pk_count else []

    for name, pattern in _REDACTION_RULES:
        if name in ("credential_url", "secret_query"):
            text, count = pattern.subn(lambda m: f"{m.group(1)}[REDACTED]", text)
        elif name == "secret_assignment":
            def _sub_assign(m: re.Match[str]) -> str:
                full = m.group(0)
                prefix = m.group(1)
                val = full[len(prefix) :]
                if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                    return f"{prefix}{val[0]}[REDACTED]{val[-1]}"
                return f"{prefix}[REDACTED]"
            text, count = pattern.subn(_sub_assign, text)
        elif name == "bearer_token":
            text, count = pattern.subn("Bearer [REDACTED]", text)
        else:
            text, count = pattern.subn("[REDACTED]", text)
        if count:
            total += count
            categories.append(name)
    return text, total, categories


def build_prompt_preview(
    document: dict[str, Any],
    base_revision: str,
    instructions: str = "",
) -> dict[str, Any]:
    """Build a redacted, portable Interchange v1 prompt with zero household metadata or secrets."""
    raw_yaml = export_document(document, "yaml")
    redacted_yaml, yaml_count, yaml_cats = redact_text(raw_yaml)
    redacted_note, note_count, note_cats = redact_text(instructions.strip()) if instructions.strip() else ("", 0, [])

    parts = [
        f"# Stockpot manual recipe exchange ({PROMPT_VERSION})",
        "Respond with a single valid Interchange v1 YAML or JSON document only.",
        "Preserve existing IDs for kept groups, ingredients, and steps; use temp:<name> only for new referenced groups.",
        "Do not invent missing quantities or omit steps. Mark uncertain lines with unresolved: true.",
    ]
    if redacted_note:
        parts.extend(["", "## User request", redacted_note])
    parts.extend(["", "## Current recipe (Interchange v1 YAML, redacted)", "```yaml", redacted_yaml.rstrip(), "```"])
    prompt_text = "\n".join(parts) + "\n"

    if _SECRET_LEAK_CHECK.search(prompt_text):
        raise HTTPException(422, "Exported prompt still appears to contain a secret. Remove it before exporting.")

    categories = sorted(set(yaml_cats) | set(note_cats))
    return {
        "prompt_version": PROMPT_VERSION,
        "base_revision": base_revision,
        "redacted_prompt": prompt_text,
        "prompt_sha256": hashlib.sha256(prompt_text.encode("utf-8")).hexdigest(),
        "redaction_count": yaml_count + note_count,
        "redaction_categories": categories,
        "providers_enabled": False,
        "external_calls": 0,
    }


def _read_exchange(connection, actor, exchange_id: str):
    row = one(
        connection,
        """SELECT * FROM prompt_exchanges
        WHERE id = :id AND household_id = :household""",
        id=exchange_id,
        household=actor["household_id"],
    )
    if not row:
        raise HTTPException(404, "Prompt exchange not found")
    return dict(row)


def _format_exchange(row: dict[str, Any], current_revision: str | None = None) -> dict[str, Any]:
    return {
        "id": row["id"],
        "recipe_id": row["recipe_id"],
        "base_revision": row["base_revision"],
        "current_revision": current_revision,
        "stale": current_revision is not None and row["base_revision"] != current_revision,
        "state": row["state"],
        "prompt_version": row["prompt_version"],
        "prompt_sha256": row["prompt_sha256"],
        "redaction_count": row["redaction_count"],
        "draft_response": row["draft_response"],
        "draft_format": row["draft_format"],
        "applied_revision": row["applied_revision"],
        "providers_enabled": False,
        "external_calls": 0,
    }


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _run_exchange_op(
    engine,
    actor,
    operation_id: str,
    fingerprint_payload: dict[str, Any],
    action_fn: Callable[[Any], dict[str, Any]],
) -> dict[str, Any]:
    if operation_id.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")
    fingerprint = hashlib.sha256(encode(fingerprint_payload).encode()).hexdigest()
    with write_transaction(engine) as connection:
        cached = lookup_operation(connection, actor, operation_id, fingerprint)
        if cached is not None:
            return cached
        result = action_fn(connection, fingerprint)
        execute(
            connection,
            """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :operation, :hash, :response)""",
            actor=actor["id"],
            operation=operation_id,
            hash=fingerprint,
            response=encode(result),
        )
        return result


def export_exchange(engine, actor, recipe_id: str, payload: ExchangeExportRequest) -> dict[str, Any]:
    def action(connection, _fp):
        current = read_recipe(connection, actor, recipe_id)
        if current.get("archived"):
            raise HTTPException(409, "Restore the archived recipe before exporting an edit prompt")
        preview = build_prompt_preview(current["document"], current["revision_id"], payload.instructions)
        exchange_id = uid()
        timestamp = _now_iso()
        execute(
            connection,
            """INSERT INTO prompt_exchanges
            (id, household_id, recipe_id, base_revision, actor_id, state, prompt_version,
             prompt_sha256, redaction_count, draft_response, draft_format, validated_document,
             applied_revision, created_at, updated_at)
            VALUES (:id, :hh, :recipe, :base, :actor, 'exported', :ver, :sha, :redactions,
                    NULL, NULL, NULL, NULL, :ts, :ts)""",
            id=exchange_id,
            hh=actor["household_id"],
            recipe=recipe_id,
            base=current["revision_id"],
            actor=actor["id"],
            ver=preview["prompt_version"],
            sha=preview["prompt_sha256"],
            redactions=preview["redaction_count"],
            ts=timestamp,
        )
        record(
            connection,
            payload.operation_id,
            "prompt_exchange.exported",
            Observation(
                actor_id=actor["id"],
                household_id=actor["household_id"],
                time=datetime.fromisoformat(timestamp),
                action="prompt_exchange.exported",
                source=exchange_id,
                revision=current["revision_id"],
                result="exported",
                choice="deliberate",
            ),
        )
        return {**_format_exchange(_read_exchange(connection, actor, exchange_id), current["revision_id"]), **preview}

    return _run_exchange_op(
        engine,
        actor,
        payload.operation_id,
        {"action": "prompt_exchange.export", "recipe_id": recipe_id, **payload.model_dump()},
        action,
    )


def get_exchange(engine, actor, exchange_id: str) -> dict[str, Any]:
    with engine.connect() as connection:
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        return _format_exchange(row, current["revision_id"])


def validate_exchange(engine, actor, exchange_id: str, payload: ExchangeValidateRequest) -> dict[str, Any]:
    with write_transaction(engine) as connection:
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        if current.get("archived"):
            raise HTTPException(409, {"message": "Restore the archived recipe before editing a prompt exchange."})
        if row["state"] == "cancelled":
            raise HTTPException(409, {"message": "Prompt exchange was cancelled.", "exchange": _format_exchange(row, current["revision_id"])})
        if row["state"] == "approved":
            raise HTTPException(409, {"message": "Prompt exchange was already approved.", "exchange": _format_exchange(row, current["revision_id"])})

        # Persist draft_response and reset state='exported' so failed re-validation never stays 'validated'
        timestamp = _now_iso()
        execute(
            connection,
            """UPDATE prompt_exchanges
            SET state = 'exported', draft_response = :resp, draft_format = :fmt,
                validated_document = NULL, updated_at = :ts
            WHERE id = :id""",
            resp=payload.response,
            fmt=payload.format,
            ts=timestamp,
            id=exchange_id,
        )

        # Return structured valid=False (instead of raising) so the preserved draft_response commits
        if payload.prompt_sha256 is not None and payload.prompt_sha256 != row["prompt_sha256"]:
            updated = _read_exchange(connection, actor, exchange_id)
            return {
                "valid": False,
                "conflict": False,
                "current_revision": current["revision_id"],
                "errors": [
                    {
                        "path": "prompt_sha256",
                        "message": "Response does not match the exported prompt digest.",
                        "hint": "Paste the response returned for this exact exported prompt.",
                    }
                ],
                "exchange": _format_exchange(updated, current["revision_id"]),
            }

        stale = row["base_revision"] != current["revision_id"]
        if stale:
            updated = _read_exchange(connection, actor, exchange_id)
            return {
                "valid": False,
                "conflict": True,
                "current_revision": current["revision_id"],
                "errors": [
                    {
                        "path": "base_revision",
                        "message": "This recipe changed after the prompt was exported.",
                        "hint": "Your draft response is preserved. Start a fresh export against the latest revision to merge.",
                    }
                ],
                "exchange": _format_exchange(updated, current["revision_id"]),
            }

        try:
            doc = parse_interchange(payload.format, payload.response)
            normalized, summary = validate_for_edit(doc, current["document"])
            components.validate_links(connection, actor, row["recipe_id"], normalized)
        except (InterchangeError, HTTPException) as exc:
            updated = _read_exchange(connection, actor, exchange_id)
            return {
                "valid": False,
                "conflict": False,
                "current_revision": current["revision_id"],
                "errors": exc.errors if isinstance(exc, InterchangeError) else [components.preview_error(exc)],
                "exchange": _format_exchange(updated, current["revision_id"]),
            }

        execute(
            connection,
            """UPDATE prompt_exchanges
            SET state = 'validated', validated_document = :doc, updated_at = :ts
            WHERE id = :id""",
            doc=encode(normalized),
            ts=timestamp,
            id=exchange_id,
        )
        updated = _read_exchange(connection, actor, exchange_id)
        return {
            "valid": True,
            "conflict": False,
            "current_revision": current["revision_id"],
            "errors": [],
            "summary": summary,
            "exchange": _format_exchange(updated, current["revision_id"]),
        }


def approve_exchange(engine, actor, exchange_id: str, payload: ExchangeApproveRequest) -> dict[str, Any]:
    def action(connection, _fp):
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        if current.get("archived"):
            raise HTTPException(409, {"message": "Restore the archived recipe before editing a prompt exchange."})
        if row["state"] == "cancelled":
            raise HTTPException(409, {"message": "Prompt exchange was cancelled."})
        if row["state"] == "approved":
            raise HTTPException(409, {"message": "Prompt exchange was already approved."})
        if row["state"] != "validated" or not row["validated_document"]:
            raise HTTPException(422, "Validate a structured response before approving.")
        if row["base_revision"] != current["revision_id"]:
            raise HTTPException(409, {"message": "Recipe changed", "current_revision": current["revision_id"]})

        normalized = json.loads(row["validated_document"])
        saved = persist_document(
            connection,
            actor,
            row["recipe_id"],
            current,
            normalized,
            payload.operation_id,
            "",
            action="recipe.prompt_exchange_approved",
            record_operation=False,
        )
        timestamp = _now_iso()
        execute(
            connection,
            """UPDATE prompt_exchanges
            SET state = 'approved', applied_revision = :rev, updated_at = :ts
            WHERE id = :id""",
            rev=saved["revision_id"],
            ts=timestamp,
            id=exchange_id,
        )
        record(
            connection,
            payload.operation_id,
            "prompt_exchange.approved",
            Observation(
                actor_id=actor["id"],
                household_id=actor["household_id"],
                time=datetime.fromisoformat(timestamp),
                action="prompt_exchange.approved",
                source=exchange_id,
                revision=saved["revision_id"],
                result="approved",
                choice="deliberate",
            ),
        )
        return {
            "recipe": saved,
            "exchange": _format_exchange(_read_exchange(connection, actor, exchange_id), saved["revision_id"]),
        }

    return _run_exchange_op(
        engine,
        actor,
        payload.operation_id,
        {"action": "prompt_exchange.approve", "exchange_id": exchange_id, **payload.model_dump()},
        action,
    )


def reject_exchange(engine, actor, exchange_id: str, payload: ExchangeActionRequest) -> dict[str, Any]:
    def action(connection, _fp):
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        if row["state"] == "approved":
            raise HTTPException(409, {"message": "Cannot reject an already approved exchange."})
        if row["state"] == "cancelled":
            raise HTTPException(409, {"message": "Prompt exchange was cancelled."})

        timestamp = _now_iso()
        preserved = payload.response if payload.response is not None else row["draft_response"]
        execute(
            connection,
            """UPDATE prompt_exchanges
            SET state = 'rejected', draft_response = :resp, validated_document = NULL, updated_at = :ts
            WHERE id = :id""",
            resp=preserved,
            ts=timestamp,
            id=exchange_id,
        )
        record(
            connection,
            payload.operation_id,
            "prompt_exchange.rejected",
            Observation(
                actor_id=actor["id"],
                household_id=actor["household_id"],
                time=datetime.fromisoformat(timestamp),
                action="prompt_exchange.rejected",
                source=exchange_id,
                revision=current["revision_id"],
                result="rejected",
                choice="deliberate",
            ),
        )
        return _format_exchange(_read_exchange(connection, actor, exchange_id), current["revision_id"])

    return _run_exchange_op(
        engine,
        actor,
        payload.operation_id,
        {"action": "prompt_exchange.reject", "exchange_id": exchange_id, **payload.model_dump()},
        action,
    )


def cancel_exchange(engine, actor, exchange_id: str, payload: ExchangeActionRequest) -> dict[str, Any]:
    def action(connection, _fp):
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        if row["state"] == "approved":
            raise HTTPException(409, {"message": "Cannot cancel an already approved exchange."})

        timestamp = _now_iso()
        preserved = payload.response if payload.response is not None else row["draft_response"]
        execute(
            connection,
            """UPDATE prompt_exchanges
            SET state = 'cancelled', draft_response = :resp, validated_document = NULL, updated_at = :ts
            WHERE id = :id""",
            resp=preserved,
            ts=timestamp,
            id=exchange_id,
        )
        record(
            connection,
            payload.operation_id,
            "prompt_exchange.cancelled",
            Observation(
                actor_id=actor["id"],
                household_id=actor["household_id"],
                time=datetime.fromisoformat(timestamp),
                action="prompt_exchange.cancelled",
                source=exchange_id,
                revision=current["revision_id"],
                result="cancelled",
                choice="deliberate",
            ),
        )
        return _format_exchange(_read_exchange(connection, actor, exchange_id), current["revision_id"])

    return _run_exchange_op(
        engine,
        actor,
        payload.operation_id,
        {"action": "prompt_exchange.cancel", "exchange_id": exchange_id, **payload.model_dump()},
        action,
    )
