"""Portable manual prompt exchange with explicit redaction, validation, and approval.

Works with every AI provider and CLI disabled. Never makes outbound network calls.
Reuses Interchange v1 parsing/validation and immutable revision persistence.
"""

from __future__ import annotations

from datetime import date, datetime, timezone
import hashlib
import json
import re
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import Field
import yaml

from platform_app import automatic_foods, operations
from platform_app.amount_evidence import MARKER
from platform_app.contracts import StrictModel
from platform_app.conversion import ENGINEERING_VERSION, response_digest, response_errors
from platform_app.database import one, read_transaction, write_transaction
from platform_app.food_uses import EDITABLE, IMMUTABLE, Use, found, mentioned
from platform_app.ingredient_models import Interpretation
from platform_app.interchange import (
    InterchangeError,
    export_document,
    parse_interchange,
    parse_json,
    parse_yaml,
    validate_for_edit,
)
from platform_app.observations import Observation, record
from platform_app.recipes import (
    encode,
    execute,
    persist_document,
    read_recipe,
    save_errors,
    uid,
)
from platform_app.refusals import refuse
from platform_app.session_values import LONG_TOKEN, NESTED_SESSIONS, REDACTED, SESSIONS, UUID, mark
from platform_app.stale import recipe_changed, stale_edit

PROMPT_VERSION = "manual-exchange/1"
MAX_NOTE_LENGTH = 2000
# Exported strings that are codes, never redacted. A field missing here is redacted (E03A2-D6).
_CODE_FIELDS = frozenset({
    "id", "group", "step_id", "source_id", "ingredient_id", "action_id", "prerequisites", "reference",
    "quantity", "fraction", "custom_factor", "active_minutes", "passive_minutes", "value", "min", "max",
    "amount", "quantity_factor", "unit", "source_unit",
})

_MANUAL_RULES = (
    "Respond with a single valid Interchange v1 YAML or JSON document only.",
    "Preserve existing IDs for kept groups, ingredients, and steps; use temp:<name> only for new referenced groups.",
    "Do not invent missing quantities or omit steps. Mark uncertain lines with unresolved: true.",
)

_ENGINEERING_EXAMPLE = """version: 1
title: Example glaze
ingredients:
  - id: line-butter
    original: 100 g butter
steps:
  - id: step-melt
    text: Melt 60 g butter [A].
  - id: step-stir
    text: Stir in the rest.
engineering:
  complete: true
  totals:
    - ingredient_id: line-butter
      quantity: "100"
      unit: g
  actions:
    - id: melt
      step_id: step-melt
      label: Melt
      active_minutes: null
      inputs:
        - source: ingredient
          source_id: line-butter
          quantity: "60"
          reference: A
      outputs:
        - id: melted
          label: Melted butter
    - id: stir
      step_id: step-stir
      label: Stir
      prerequisites: [melt]
      inputs:
        - source: ingredient
          source_id: line-butter
          remainder: true
        - source: output
          source_id: melted
"""

_ENGINEERING_RULES = (
    "Respond with a single valid Interchange v1 YAML or JSON document only, without a Markdown code fence.",
    "Return the recipe below with an added `engineering` graph.",
    "Keep all wording and IDs. Only `[reference]` markers may be added to steps.",
    "Copy every `[REDACTED]` back unchanged. It stands for private text that was removed.",
    "Leave unstated amounts, times and yields out, and set `complete: false` when unsure.",
    "",
    "## The engineering graph",
    "- `complete`: true only when every ingredient and step is linked and every amount is supported.",
    "- `totals`: `ingredient_id`, `quantity` (a number or fraction as a string) and `unit` for an ingredient that is shared.",
    "- `actions`: `id`, `step_id`, `label`, plus optional `prerequisites` (earlier action IDs), `equipment`,",
    "  `temperature`, `active_minutes`, `passive_minutes`, `cue` and `optional`.",
    "- `inputs`: `source` (`ingredient` or `output`) and `source_id`, then at most one of `quantity`, `fraction`",
    "  or `remainder: true` for whatever is left of the total.",
    "- `outputs`: `id`, `label` and, only when the source states it, `quantity` and `unit`.",
    "- `reference`: a short token on one input or output, written as `[token]` in that action's step.",
    "",
    "## Example (a different recipe)",
    "```yaml",
    _ENGINEERING_EXAMPLE.rstrip(),
    "```",
)

_PRIVATE_KEY_BEGIN = re.compile(r"-----BEGIN (?:[A-Z0-9 ]{0,32} )?PRIVATE KEY-----", re.I)
_PRIVATE_KEY_END = re.compile(r"-----END (?:[A-Z0-9 ]{0,32} )?PRIVATE KEY-----", re.I)

_PASSWORD_KEYS = r"password|passwd|passphrase|pwd"
_TOKEN_KEYS = r"secret|token|api[-_]?key|access[-_]?key|private[-_]?key|session[-_]?id"
_QUERY_SECRET_KEYS = r"password|passwd|secret|csrf|xsrf|token|api[-_]?key|access[-_]?token|authorization|session[-_]?id|sig|signature|credential"


def _key(words):
    """A setting's name around one of `words`, as in OPENAI_API_KEY, client_secret or "password"."""
    return rf"""(?<![A-Za-z0-9_-])[A-Za-z0-9_-]*?(?:{words})(?:[-_][A-Za-z0-9]{{1,40}}){{0,6}}["']?"""


_QUOTED = r""""[^"\r\n]{1,500}"|'[^'\r\n]{1,500}'"""
# Another setting always ends a value, so that its own value is removed as well.
_NEXT = rf"""(?<!\[REDACTED)[^A-Za-z0-9_-]["']?[A-Za-z0-9_-]*?(?:{_PASSWORD_KEYS}|{_TOKEN_KEYS})[A-Za-z0-9_-]*["']?\s*[:=]"""
# A comma, semicolon or full stop belongs to a password unless the clause ends there.
_ENDS = rf"[,;.](?:\s|$)|{_NEXT}"

_ANY_QUOTE = r"""(?:\\*["'`]|\\+u002[27]|&quot;|&#(?:0?3[49]|x2[27]);)"""

# Each pattern keeps its first group. Quotes around a removed value stay too.
_SECRET_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("bearer_token", re.compile(r"(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}", re.I)),
    # The word "Basic" says nothing on its own: only the header's name before it does. Between quotes a comma
    # does too, and so does `"name": "Authorization", "value": "Basic …"`.
    ("secret_assignment", re.compile(
        rf"(Authorization(?:{_ANY_QUOTE}?\]?\s*(?:=>?|:)\s*{_ANY_QUOTE}?"
        rf"|{_ANY_QUOTE}\s*(?:,\s*)?(?:{_ANY_QUOTE}?value{_ANY_QUOTE}?\s*[:=]\s*)?{_ANY_QUOTE})"
        r"Basic\s+)[A-Za-z0-9._~+/=-]{4,}", re.I)),
    ("credential_url", re.compile(r"(https?://)[^\s/<>@:]{1,200}:[^\s/<>@]{1,200}(?=@)", re.I)),
    ("secret_query", re.compile(rf"([?&](?:{_QUERY_SECRET_KEYS})=)[^&\s\"'<>]+", re.I)),
    # A written password can hold spaces, so it runs to the end of its clause.
    ("secret_assignment", re.compile(
        rf"({_key(_PASSWORD_KEYS)}(?:\s*:\s*|\s+is\s+(?=\S*\d)))(?:{_QUOTED}|(?:(?!{_ENDS})[^\r\n<>])+)", re.I)),
    ("secret_assignment", re.compile(
        rf"({_key(_PASSWORD_KEYS)}\s*=\s*)(?:{_QUOTED}|(?:(?!{_ENDS})[^\s\"'<>])+)", re.I)),
    ("secret_assignment", re.compile(rf"({_key(_TOKEN_KEYS)}\s*[:=]\s*)(?:{_QUOTED}|(?:(?!{_NEXT})[^\s\"'<>;,])+)", re.I)),
)
_EMAIL = re.compile(r"()(?<![\w.%+-])[\w.%+-]+@[\w.-]+\.[^\W\d_]{2,}")

# Any long run of digits may be a phone number. Only a run that reads as cooking amounts is kept:
# a range, or two amounts with the second in brackets, as in "1000 - 1200", "2 (14.5 - 15.5" and
# "25 - 30 (350". A list number may come first, and the next sentence may start with a number.
_DIGITS = re.compile(r"(?<!\d)\+?\d[\d\s().-]{8,}\d(?!\d)")
_NUMBER = r"(?:(?:[1-9]\d{0,3}|0)(?:\.\d{1,3})?|[1-9]\d\d00)"
_AMOUNT = rf"({_NUMBER})(?:([ ]?-[ ]?)({_NUMBER}))?"
_AMOUNTS = re.compile(rf"(?:\d{{1,2}}\.\s+)?{_AMOUNT}(?:[ ]?\({_AMOUNT})?(?:\.\s+{_NUMBER})?")
_DATE = re.compile(r"(?<![\d.-])(?:19|20)\d\d-\d\d-\d\d(?![\d-])")


class ExchangePreviewRequest(StrictModel):
    instructions: str = Field(default="", max_length=MAX_NOTE_LENGTH)
    purpose: Literal["engineering"] | None = None


class ExchangeExportRequest(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    instructions: str = Field(default="", max_length=MAX_NOTE_LENGTH)
    purpose: Literal["engineering"] | None = None
    # What the preview showed. An engineering export releases only that.
    base_revision: str | None = Field(default=None, min_length=1, max_length=128)
    preview_digest: str | None = Field(default=None, min_length=1, max_length=128)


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


def _remove(match: re.Match[str]) -> str:
    kept, value = match[1], match[0][len(match[1]):]
    quote = value[0] if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'" else ""
    return f"{kept}{quote}{REDACTED}{quote}"


def _is_cooking(digits: str) -> bool:
    """Whether a run of digits is one or two amounts, each a number or a plausible low to high range."""
    match = _AMOUNTS.fullmatch(digits)
    if not match:
        return False
    for low, dash, high in (match.group(1, 2, 3), match.group(4, 5, 6)):
        numbers = [float(number) for number in (low, high) if number]
        # Recipes round large amounts. Phone numbers seldom do.
        if any(number >= 1000 and number % 10 for number in numbers):
            return False
        # 555-1234 climbs too, but no recipe writes so wide a range.
        widest = 5 if numbers and numbers[0] < 100 else 3 if dash == " - " else 2
        if high and not numbers[0] < numbers[1] <= numbers[0] * widest:
            return False
    return True


def _is_dated(digits: str) -> bool:
    """Whether a run of digits is only real dates, and perhaps amounts or an hour beside them."""
    def real(match):
        try:
            date.fromisoformat(match[0])
        except ValueError:
            return match[0]
        return "|"

    parts = _DATE.sub(real, digits).split("|")
    beside = [part.strip(" \t\r\n.()-") for part in parts]
    return len(parts) > 1 and all(not part or re.fullmatch(r"\d\d", part) or _is_cooking(part) for part in beside)


def redact_text(value: str, extra=(), first=(), keep_dates=False) -> tuple[str, int, list[str]]:
    """Redact recognizable credentials, emails, and phone numbers from prompt text.

    `extra` holds more rules, each a name, a pattern and its replacement. They run once the
    credentials and addresses are gone, whose shape they could break, and before the phone
    rule, which would leave part of a long code behind. `first` holds rules that run before the
    credentials, whose removal would break the brackets those rules look for. `keep_dates` stops
    the phone rule from taking a date such as 2026-12-18.
    """
    text, total = _redact_private_keys(value)
    categories: list[str] = ["private_key"] if total else []

    def apply(name, pattern, replace, text):
        def change(match):
            nonlocal total
            result = replace(match)
            if result != match[0]:
                total += 1
                if name not in categories:
                    categories.append(name)
            return result
        return pattern.sub(change, text)

    # Removing one value can uncover the edge of the next, so repeat until nothing changes.
    for _ in range(5):
        before = text
        for name, pattern, replace in first:
            text = apply(name, pattern, replace, text)
        for name, pattern in (*_SECRET_RULES, ("email", _EMAIL)):
            text = apply(name, pattern, _remove, text)
        for name, pattern, replace in extra:
            text = apply(name, pattern, replace, text)
        text = apply("phone", _DIGITS, lambda m: m[0] if _is_cooking(m[0]) or keep_dates and _is_dated(m[0])
                     else REDACTED, text)
        if text == before:
            break
    return text, total, categories


def redact_outgoing(value: str) -> tuple[str, int, list[str]]:
    """Also removes session values and long tokens, as a bundle does, and keeps dates."""
    return redact_text(value, (*SESSIONS, ("token", UUID, mark), LONG_TOKEN), NESTED_SESSIONS, keep_dates=True)


def refuse_leaks(document, note=""):
    """A last look at every string that leaves, including the codes that are never redacted."""
    def visit(path, field, value):
        if _PRIVATE_KEY_BEGIN.search(value) or any(pattern.sub(_remove, value) != value
                                                   for _, pattern in _SECRET_RULES):
            raise HTTPException(422, f"{path} still appears to contain a secret. Remove it before exporting.")
        return value

    walk(document, visit)
    visit("instructions", None, note)


def walk(value, visit, path="", field=None):
    """Rebuild a document, passing each string with its path and field name."""
    if isinstance(value, dict):
        return {key: walk(item, visit, f"{path}.{key}" if path else key, key) for key, item in value.items()}
    if isinstance(value, list):
        return [walk(item, visit, f"{path}[{index}]", field) for index, item in enumerate(value)]
    return visit(path, field, value) if isinstance(value, str) else value


def _redacted_export(document: dict[str, Any]):
    """The portable document, the same with each free-text field redacted, and what was removed."""
    # An automatic reading is not part of the prompt. `_read_response` gives it back.
    shown = {**document, "ingredients": [automatic_foods.as_unread(line) for line in document.get("ingredients", [])]}
    exported = json.loads(export_document(shown, "json"))
    removed: list[dict[str, Any]] = []

    def visit(path, field, value):
        if field in _CODE_FIELDS:
            return value
        cleaned, count, categories = redact_outgoing(value)
        if count:
            removed.append({"path": path, "categories": sorted(categories), "count": count})
        return cleaned

    return exported, walk(exported, visit), removed


def refuse_split_keys(exported):
    """A key block that runs over several fields would leave its middle lines in the prompt."""
    def visit(path, field, value):
        position = 0
        while begin := _PRIVATE_KEY_BEGIN.search(value, position):
            end = _PRIVATE_KEY_END.search(value, begin.end())
            if not end:
                raise HTTPException(422, f"A private key starts in {path} and does not end there. Remove it first.")
            position = end.end()
        return value

    walk(exported, visit)


def _refill(answer: str, shown: str, source: str) -> str | None:
    """Put the removed spans back into a step that gained inline references."""
    parts, kept = shown.split(REDACTED), answer.split(REDACTED)
    found = re.fullmatch("(.*?)".join(map(re.escape, parts)), source, re.S) if len(kept) == len(parts) else None
    if not found:
        return None
    filled = "".join(text + span for text, span in zip(kept, [*found.groups(), ""]))
    return filled if MARKER.sub("", filled).strip() == MARKER.sub("", source).strip() else None


def _with_aliases(exported):
    """Answer to either name an ingredient's wording and requirements may come back under."""
    for entry in exported["ingredients"]:
        entry["text"] = entry["original"]
        if "requirements" in entry:
            entry["interpretation"] = {**entry.get("interpretation", {}), "requirements": entry["requirements"]}
    return exported


def restore_redactions(answer: Any, document: dict[str, Any]):
    """Put original wording back where an answer kept what the prompt showed.

    Returns the restored answer, the restored paths and the paths that still hold
    a redaction mark. Entries are matched by stable ID, and by position without one.
    """
    source, shown, _ = _redacted_export(document)
    restored: list[str] = []
    left: list[str] = []

    def walk(value, shown, source, path):
        if isinstance(value, str):
            if isinstance(shown, dict):  # A compact line stands for its wording.
                key = "original" if "original" in shown else "text"
                shown, source = shown.get(key), source.get(key)
            if isinstance(shown, str) and shown != source:
                filled = source if value == shown else None
                if filled is None and path.startswith("steps"):
                    filled = _refill(value, shown, source)
                if filled is not None:
                    restored.append(path)
                    return filled
            if REDACTED in value and value != source:
                left.append(path)
            return value
        if isinstance(value, dict):
            if not isinstance(shown, dict):
                shown, source = {}, {}
            return {key: walk(item, shown.get(key), source.get(key), f"{path}.{key}" if path else key)
                    for key, item in value.items()}
        if isinstance(value, list):
            if not isinstance(shown, list):
                shown, source = [], []
            identities = {item["id"]: index for index, item in enumerate(shown)
                          if isinstance(item, dict) and item.get("id")}
            result = []
            for index, item in enumerate(value):
                if identities:
                    place = identities.get(item.get("id")) if isinstance(item, dict) else None
                else:
                    place = index if index < len(shown) else None
                pair = (None, None) if place is None else (shown[place], source[place])
                result.append(walk(item, *pair, f"{path}[{index}]"))
            return result
        return value

    return walk(answer, _with_aliases(shown), _with_aliases(source), ""), restored, left


def build_prompt_preview(
    document: dict[str, Any],
    base_revision: str,
    instructions: str = "",
    purpose: str | None = None,
) -> dict[str, Any]:
    """Build a redacted, portable Interchange v1 prompt with zero household metadata or secrets."""
    exported, redacted, redactions = _redacted_export(document)
    refuse_split_keys(exported)
    redacted_yaml = yaml.safe_dump(redacted, allow_unicode=True, sort_keys=False, default_flow_style=False)
    note, note_count, note_categories = redact_outgoing(instructions.strip()) if instructions.strip() else ("", 0, [])
    if note_count:
        redactions.append({"path": "instructions", "categories": sorted(note_categories), "count": note_count})
    refuse_leaks(redacted, note)
    version = ENGINEERING_VERSION if purpose == "engineering" else PROMPT_VERSION

    parts = [
        f"# Stockpot manual recipe exchange ({version})",
        *(_ENGINEERING_RULES if purpose == "engineering" else _MANUAL_RULES),
    ]
    if note:
        parts.extend(["", "## User request", note])
    parts.extend(["", "## Current recipe (Interchange v1 YAML, redacted)", "```yaml", redacted_yaml.rstrip(), "```"])
    prompt_text = "\n".join(parts) + "\n"

    return {
        "prompt_version": version,
        "purpose": purpose,
        "base_revision": base_revision,
        "redacted_prompt": prompt_text,
        "preview_digest": hashlib.sha256(prompt_text.encode("utf-8")).hexdigest(),
        "redaction_count": sum(item["count"] for item in redactions),
        "redaction_categories": sorted({name for item in redactions for name in item["categories"]}),
        "redactions": redactions,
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


def _holder(connection, exchange_id: str) -> str | None:
    """The review this exchange opened. From then on the review is its only writer."""
    row = one(connection, "SELECT id FROM conversions WHERE exchange_id = :id", id=exchange_id)
    return row["id"] if row else None


def _require_unheld(connection, exchange_id: str) -> None:
    if holder := _holder(connection, exchange_id):
        raise HTTPException(409, {"message": "A conversion draft holds this response. Finish it there.",
                                  "engineering_conversion_id": holder})


def _purpose(row):
    return "engineering" if row["prompt_version"] == ENGINEERING_VERSION else None


def _format_exchange(connection, row: dict[str, Any], current_revision: str | None = None) -> dict[str, Any]:
    draft = row["draft_response"]
    return {
        "id": row["id"],
        "recipe_id": row["recipe_id"],
        "purpose": _purpose(row),
        "base_revision": row["base_revision"],
        "current_revision": current_revision,
        "stale": current_revision is not None and row["base_revision"] != current_revision,
        "state": row["state"],
        "prompt_version": row["prompt_version"],
        "prompt_sha256": row["prompt_sha256"],
        "redaction_count": row["redaction_count"],
        "draft_response": draft,
        "draft_format": row["draft_format"],
        "response_digest": None if draft is None else response_digest(row["draft_format"], draft),
        "engineering_conversion_id": _holder(connection, row["id"]),
        "applied_revision": row["applied_revision"],
        "created_at": row["created_at"],
        "providers_enabled": False,
        "external_calls": 0,
    }


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def export_exchange(engine, actor, recipe_id: str, payload: ExchangeExportRequest) -> dict[str, Any]:
    def action(connection):
        current = read_recipe(connection, actor, recipe_id)
        if current.get("archived"):
            raise refuse(409, "recipe_archived", "Unarchive the recipe before exporting an edit prompt")
        if payload.purpose == "engineering" and not (payload.base_revision and payload.preview_digest):
            raise HTTPException(422, "Preview the prompt, then export what you read")
        if payload.base_revision not in (None, current["revision_id"]):
            raise recipe_changed(current)
        preview = build_prompt_preview(
            current["document"], current["revision_id"], payload.instructions, payload.purpose)
        if payload.preview_digest not in (None, preview["preview_digest"]):
            raise stale_edit("preview_changed", "The prompt changed since you read it. Preview it again.")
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
            sha=preview["preview_digest"],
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
        return {**_format_exchange(connection, _read_exchange(connection, actor, exchange_id), current["revision_id"]), **preview}

    return operations.run(engine, actor, payload.operation_id, "prompt_exchange.export",
                          operations.sent(payload, recipe_id=recipe_id), action,
                          about=lambda reply: [reply["recipe_id"]])


def get_exchange(engine, actor, exchange_id: str) -> dict[str, Any]:
    with read_transaction(engine) as connection:
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        return _format_exchange(connection, row, current["revision_id"])


def list_exchanges(engine, actor, recipe_id: str) -> list[dict[str, Any]]:
    """Every exchange for a recipe, newest first, so another device can take one up."""
    with read_transaction(engine) as connection:
        current = read_recipe(connection, actor, recipe_id)
        rows = execute(connection, """SELECT * FROM prompt_exchanges
            WHERE recipe_id = :id AND household_id = :household ORDER BY rowid DESC""",
            id=recipe_id, household=actor["household_id"]).mappings().all()
        return [{"id": row["id"], "recipe_id": row["recipe_id"], "purpose": _purpose(row), "state": row["state"],
                 "base_revision": row["base_revision"], "stale": row["base_revision"] != current["revision_id"],
                 "engineering_conversion_id": _holder(connection, row["id"]), "created_at": row["created_at"]} for row in rows]


def _read_response(payload, document, engineering: bool):
    """Parse a pasted answer, restore what was redacted and check it against the pinned recipe."""
    parsed = parse_interchange(payload.format, payload.response)
    raw = (parse_yaml if payload.format == "yaml" else parse_json)(payload.response)
    answer, restored, left = restore_redactions(raw, document)
    if left:
        raise InterchangeError([{
            "path": path, "message": "This changed value still contains [REDACTED].",
            "hint": "Write the wording you want in its place, or return the value exactly as the prompt showed it.",
        } for path in left])
    if restored:
        parsed = parse_interchange("json", json.dumps(answer, ensure_ascii=False, separators=(",", ":")))
    automatic = {(line["id"], line["text"]): line["interpretation"] for line in document.get("ingredients", [])
                 if (line.get("interpretation") or {}).get("automatic")}
    for line in parsed.ingredients:
        if line.interpretation is None and (line.id, line.text) in automatic:
            line.interpretation = Interpretation.model_validate(automatic[line.id, line.text])
    complete = bool(parsed.engineering and parsed.engineering.complete)
    if engineering and complete:
        # As in a saved draft: an impossible allocation opens with blockers rather than failing here.
        parsed = parsed.model_copy(update={"engineering": parsed.engineering.model_copy(update={"complete": False})})
    normalized, summary = validate_for_edit(parsed, document)
    if engineering:
        if normalized.get("engineering"):
            normalized["engineering"]["complete"] = complete
        if errors := response_errors(document, normalized):
            raise InterchangeError(errors)
    return normalized, summary, restored


def validate_exchange(engine, actor, exchange_id: str, payload: ExchangeValidateRequest) -> dict[str, Any]:
    with write_transaction(engine) as connection:
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        _require_unheld(connection, exchange_id)
        if current.get("archived"):
            raise refuse(409, "recipe_archived", "Unarchive the recipe before editing a prompt exchange.")
        if row["state"] == "cancelled":
            raise refuse(409, "already_closed", "Prompt exchange was cancelled.", exchange=_format_exchange(connection, row, current["revision_id"]))
        if row["state"] == "approved":
            raise refuse(409, "already_closed", "Prompt exchange was already approved.", exchange=_format_exchange(connection, row, current["revision_id"]))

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
                "exchange": _format_exchange(connection, updated, current["revision_id"]),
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
                "exchange": _format_exchange(connection, updated, current["revision_id"]),
            }

        try:
            normalized, summary, restored = _read_response(
                payload, current["document"], row["prompt_version"] == ENGINEERING_VERSION)
            errors = save_errors(connection, actor, row["recipe_id"], normalized)
            if errors:
                raise InterchangeError(errors)
        except InterchangeError as exc:
            updated = _read_exchange(connection, actor, exchange_id)
            return {
                "valid": False,
                "conflict": False,
                "current_revision": current["revision_id"],
                "errors": exc.errors,
                "exchange": _format_exchange(connection, updated, current["revision_id"]),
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
            "restored": restored,
            "exchange": _format_exchange(connection, updated, current["revision_id"]),
        }


def approve_exchange(engine, actor, exchange_id: str, payload: ExchangeApproveRequest) -> dict[str, Any]:
    def action(connection):
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        _require_unheld(connection, exchange_id)
        if row["prompt_version"] == ENGINEERING_VERSION:
            raise HTTPException(409, {"message": "Approve an engineering response in its conversion draft."})
        if current.get("archived"):
            raise refuse(409, "recipe_archived", "Unarchive the recipe before editing a prompt exchange.")
        if row["state"] == "cancelled":
            raise refuse(409, "already_closed", "Prompt exchange was cancelled.")
        if row["state"] == "approved":
            raise refuse(409, "already_closed", "Prompt exchange was already approved.")
        if row["state"] != "validated" or not row["validated_document"]:
            raise HTTPException(422, "Validate a structured response before approving.")
        if row["base_revision"] != current["revision_id"]:
            raise recipe_changed(current)

        normalized = json.loads(row["validated_document"])
        saved = persist_document(
            connection,
            actor,
            row["recipe_id"],
            current,
            normalized,
            payload.operation_id,
            action="recipe.prompt_exchange_approved",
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
            "exchange": _format_exchange(connection, _read_exchange(connection, actor, exchange_id), saved["revision_id"]),
        }

    return operations.run(engine, actor, payload.operation_id, "prompt_exchange.approve",
                          operations.sent(payload, exchange_id=exchange_id), action,
                          about=lambda reply: [reply["recipe"]["id"]])


def reject_exchange(engine, actor, exchange_id: str, payload: ExchangeActionRequest) -> dict[str, Any]:
    def action(connection):
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        _require_unheld(connection, exchange_id)
        if row["state"] == "approved":
            raise refuse(409, "already_closed", "Cannot reject an already approved exchange.")
        if row["state"] == "cancelled":
            raise refuse(409, "already_closed", "Prompt exchange was cancelled.")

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
        return _format_exchange(connection, _read_exchange(connection, actor, exchange_id), current["revision_id"])

    return operations.run(engine, actor, payload.operation_id, "prompt_exchange.reject",
                          operations.sent(payload, exchange_id=exchange_id), action,
                          about=lambda reply: [reply["recipe_id"]])


def cancel_exchange(engine, actor, exchange_id: str, payload: ExchangeActionRequest) -> dict[str, Any]:
    def action(connection):
        row = _read_exchange(connection, actor, exchange_id)
        current = read_recipe(connection, actor, row["recipe_id"])
        _require_unheld(connection, exchange_id)
        if row["state"] == "approved":
            raise refuse(409, "already_closed", "Cannot cancel an already approved exchange.")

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
        return _format_exchange(connection, _read_exchange(connection, actor, exchange_id), current["revision_id"])

    return operations.run(engine, actor, payload.operation_id, "prompt_exchange.cancel",
                          operations.sent(payload, exchange_id=exchange_id), action,
                          about=lambda reply: [reply["recipe_id"]])


def naming(connection, household, wanted):
    """Every prompt exchange that names a wanted food or relationship. It has no version, so its state counts.

    Closing one clears the checked document but keeps the pasted answer, which need not be JSON.
    """
    rows = execute(connection, """SELECT e.id, e.state, e.validated_document, e.draft_response,
            json_extract(v.document, '$.title') AS title FROM prompt_exchanges e JOIN revisions v ON v.id = e.base_revision
        WHERE e.household_id = :household ORDER BY e.state NOT IN ('exported', 'validated'), e.rowid DESC""",
        household=household).mappings()
    for row in rows:
        document = json.loads(row["validated_document"]) if row["validated_document"] else None
        if uses := found(document, wanted) or mentioned(row["draft_response"], wanted):
            yield Use("prompt_exchange", EDITABLE if row["state"] in ("exported", "validated") else IMMUTABLE, row["id"],
                      row["title"], content=[row["state"], row["validated_document"], row["draft_response"]], uses=uses)
