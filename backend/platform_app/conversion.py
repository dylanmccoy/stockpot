"""Engineering conversion reviews: a proposal pinned to one revision until it is approved.

The proposal lives apart from the recipe. It may add an engineering graph and inline
`[reference]` markers to steps, never change source wording. No exchange or provider is used.
"""
from collections import Counter
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from platform_app.amount_evidence import MARKER, stated_numbers, unsupported_shares
from platform_app.database import one, write_transaction
from platform_app.engineering import resolved_inputs, validate_graph
from platform_app.ingredient_parser import interpret
from platform_app.observations import Observation, record
from platform_app.recipes import (Document, StrictModel, canonical_document, encode, execute,
    lookup_operation, normalize, persist_document, read_recipe, uid)

class Passage(StrictModel):
    """Words in the pinned source that the reviewer says give one ingredient's amount."""
    ingredient_id: str = Field(min_length=1, max_length=128)
    line_id: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=500)


class Create(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    base_revision: str = Field(min_length=1, max_length=128)
    document: Document
    passages: list[Passage] = Field(default_factory=list, max_length=200)


class Change(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)
    document: Document
    passages: list[Passage] | None = Field(default=None, max_length=200)


class Decision(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)
    decision: Literal["approve", "reject", "cancel"]


def _wording(document):
    """Everything a proposal must keep, plus the inline markers found in its steps."""
    kept = canonical_document(document)
    kept.pop("engineering", None)
    markers = []
    for step in kept["steps"]:
        step["text"], placed = _placed(step["text"])
        markers.append(placed)
    return kept, markers


def _placed(text):
    """Step text without markers, and where in that text each marker sat."""
    plain, markers, end = "", Counter(), 0
    for match in MARKER.finditer(text):
        plain += text[end:match.start()]
        markers[(len(plain.strip()), match[1])] += 1
        end = match.end()
    return (plain + text[end:]).strip(), markers


def keeps_wording(source, document):
    before, original = _wording(source)
    after, proposed = _wording(document)
    return before == after and all(not (a - b) for a, b in zip(original, proposed))


def _has_exact_amount(line):
    interpretation = line.get("interpretation") or {}
    if interpretation.get("source_text") not in (None, line["text"]):
        return False  # The reading describes wording the line no longer has.
    if line.get("unresolved") or interpretation.get("needs_review") or interpretation.get("unresolved"):
        return False
    requirements = interpretation.get("requirements") or []
    if not requirements:
        parsed = interpret(line["text"]).model_dump()
        if parsed.get("needs_review") or parsed.get("unresolved"):
            return False
        requirements = parsed.get("requirements") or []
    return bool(requirements) and all(
        choice["amount"].get("value") or choice["amount"].get("sum")
        for requirement in requirements for choice in requirement["choices"])


def field_warnings(source, document, passages):
    """Uncertain readings, allocations, dependencies, durations and yields, one per field."""
    graph = document.get("engineering") or {"totals": [], "actions": []}
    actions = graph["actions"]
    steps = {line["id"]: line["text"] for line in document.get("steps", [])}
    lines = {line["id"]: line for line in document.get("ingredients", [])}
    unstated = {(action, index): amount
                for action, index, _, amount in unsupported_shares(source, graph, passages)}
    outputs = {o["id"]: o for a in actions for o in a["outputs"]}
    action_ids = {a["id"] for a in actions}
    uses = Counter((i["source"], i["source_id"]) for a in actions for i in a["inputs"])
    found = []

    def flag(kind, field, subject, message):
        found.append({"kind": kind, "field": field, "subject": subject, "message": message})

    for identity, line in lines.items():
        if not _has_exact_amount(line):
            flag("reading", "ingredients." + identity, line["text"], "The source gives no exact amount.")
        if not uses[("ingredient", identity)]:
            flag("allocation", "ingredients." + identity, line["text"], "No action uses this ingredient.")
    covered = {a["step_id"] for a in actions}
    for identity, value in steps.items():
        if identity not in covered:
            flag("dependency", "steps." + identity, value, "No action covers this step.")
    for position, action in enumerate(actions):
        base = "actions." + action["id"]
        label = action["label"]
        prose = MARKER.sub("", steps.get(action["step_id"], ""))
        stated = stated_numbers(prose)
        linked = action["prerequisites"] or any(i["source"] == "output" for i in action["inputs"])
        if any(prior not in action_ids for prior in action["prerequisites"]):
            flag("dependency", base + ".prerequisites", label, "An earlier action is missing.")
        elif position and not linked:
            flag("dependency", base + ".prerequisites", label,
                 "No link to an earlier action. Confirm it can run on its own.")
        durations = [(name, action.get(name)) for name in ("active_minutes", "passive_minutes")]
        if all(value is None for _, value in durations):
            flag("duration", base + ".active_minutes", label, "Timing is unknown.")
        for name, value in durations:
            if value is not None and Fraction(value) and Fraction(value) not in stated:
                flag("duration", f"{base}.{name}", label, f"{value} minutes is not stated in the source step.")
        for index, item in enumerate(action["inputs"]):
            key = (item["source"], item["source_id"])
            field = f"{base}.inputs.{index}"
            if key[0] == "output":
                if key[1] not in outputs:
                    flag("dependency", field, label, "The linked result is missing.")
                continue
            line = lines.get(key[1])
            if line is None:
                flag("allocation", field, label, "The linked ingredient is missing.")
                continue
            subject = f"{label} · {line['text']}"
            amount = item.get("quantity") or item.get("fraction")
            if (action["id"], index) in unstated:
                flag("allocation", field, subject, f"{amount} is not stated in the source step.")
            elif uses[key] > 1 and amount is None and not item.get("remainder"):
                flag("allocation", field, subject, "The amount for this use is unknown.")
        for output in action["outputs"]:
            field = f"{base}.outputs.{output['id']}"
            quantity = output.get("quantity")
            if quantity is None:
                flag("yield", field, f"{label} · {output['label']}", "Yield is unknown.")
            elif Fraction(quantity) not in stated:
                flag("yield", field, f"{label} · {output['label']}", f"{quantity} is not stated in the source step.")
    return found


def _check_complete(document):
    """Apply the recipe's own complete-graph validation, whatever the draft's flag says."""
    validate_graph({**document["engineering"], "complete": True},
                   {line["id"] for line in document["ingredients"]},
                   {line["id"] for line in document["steps"]}, document)


def blockers(source, document, passages):
    """Why this proposal cannot be approved yet."""
    found = []
    if not keeps_wording(source, document):
        found.append("Keep the source wording. Only inline references may be added.")
    graph = document.get("engineering")
    if not graph or not graph["actions"]:
        return found + ["Add at least one action."]
    if not graph["complete"]:
        found.append("Tick Complete graph when every link is reviewed.")
    found.extend(f"Step {number}: {amount} is not stated in the source step. Use the source's amounts, "
                 "mark the passage that states it, or use a remainder."
                 for _, _, number, amount in unsupported_shares(source, graph, passages))
    declared = {item.get("reference") for a in graph["actions"] for item in a["inputs"] + a["outputs"]}
    originals = {line["id"]: Counter(MARKER.findall(line["text"])) for line in source.get("steps", [])}
    for number, step in enumerate(document["steps"], 1):
        for extra in sorted(set(Counter(MARKER.findall(step["text"])) - originals.get(step["id"], Counter())) - declared):
            found.append(f"Step {number}: inline reference [{extra}] is not linked to an input or result.")
    used = {i["source_id"] for a in graph["actions"] for i in a["inputs"] if i["source"] == "ingredient"}
    texts = {line["id"]: line["text"] for line in document["ingredients"]}
    for total in graph["totals"]:
        if total["ingredient_id"] not in used:
            found.append(f"The total for {texts.get(total['ingredient_id'], 'a missing ingredient')} is not used by any action.")
    try:
        _check_complete(document)
    except ValueError as exc:
        found.append(str(exc))
    return list(dict.fromkeys(found))


def allocations(source, document, passages):
    """Resolved amounts, only when the graph conserves its totals without inventing a split."""
    graph = document.get("engineering")
    if not graph or unsupported_shares(source, graph, passages):
        return []
    try:
        _check_complete(document)
    except ValueError:
        return []
    return [{"action_id": item["action_id"], "source": item["source"], "source_id": item["source_id"],
             "remainder": bool(item.get("remainder")), "quantity": item["resolved_quantity"]}
            for item in resolved_inputs({**graph, "complete": False})]


def _require_own_lines(source, document, passages):
    """Ingredient and step references must be this source's. Anything else is not found."""
    saved = (source.get("engineering") or {"totals": [], "actions": []})
    graph = document.get("engineering") or {"totals": [], "actions": []}

    def referenced(value):
        steps = {action["step_id"] for action in value["actions"]}
        ingredients = {total["ingredient_id"] for total in value["totals"]}
        ingredients |= {item["source_id"] for action in value["actions"] for item in action["inputs"]
                        if item["source"] == "ingredient"}
        return steps, ingredients

    own_steps = {line["id"] for line in source["steps"]}
    own_ingredients = {line["id"] for line in source["ingredients"]}
    saved_steps, saved_ingredients = referenced(saved)  # a saved draft may already point at a removed line
    steps, ingredients = referenced(graph)
    marked_ingredients = {passage["ingredient_id"] for passage in passages}
    marked_lines = {passage["line_id"] for passage in passages}
    if (steps - own_steps - saved_steps or ingredients - own_ingredients - saved_ingredients
            or marked_ingredients - own_ingredients or marked_lines - own_steps - own_ingredients):
        raise HTTPException(404, "That ingredient or step is not part of this recipe")
    texts = {line["id"]: line["text"] for line in source["ingredients"] + source["steps"]}
    if any(passage["text"] not in texts[passage["line_id"]] for passage in passages):
        raise HTTPException(422, "A marked passage must be copied from that source line")


def _proposal(document, source):
    """Canonical form of an edited draft. Incomplete work is kept, broken identity is not."""
    complete = bool(document.engineering and document.engineering.complete)
    if complete:
        document = document.model_copy(update={"engineering": document.engineering.model_copy(update={"complete": False})})
    result = normalize(document, source)
    if result.get("engineering"):
        result["engineering"]["complete"] = complete
    if not keeps_wording(source, result):
        raise HTTPException(422, "Keep the source wording. Only inline references may be added.")
    return result


def _source(connection, revision_id):
    return json.loads(one(connection, "SELECT document FROM revisions WHERE id = :id", id=revision_id)["document"])


def _row(connection, actor, conversion_id):
    row = one(connection, "SELECT * FROM conversions WHERE id = :id AND household_id = :household",
              id=conversion_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Conversion not found")
    return row


def read(connection, actor, conversion_id):
    row = _row(connection, actor, conversion_id)
    current = read_recipe(connection, actor, row["recipe_id"])
    source = _source(connection, row["base_revision"])
    document, passages = json.loads(row["document"]), json.loads(row["passages"])
    return {"id": row["id"], "recipe_id": row["recipe_id"], "state": row["state"], "version": row["version"],
            "base_revision": row["base_revision"], "current_revision": current["revision_id"],
            "stale": row["base_revision"] != current["revision_id"], "source": source,
            "provenance": json.loads(row["provenance"]), "document": document, "passages": passages,
            "warnings": json.loads(row["warnings"]),
            "blockers": blockers(source, document, passages) if row["state"] == "review" else [],
            "allocations": allocations(source, document, passages), "applied_revision": row["applied_revision"]}


def listing(connection, actor, recipe_id):
    read_recipe(connection, actor, recipe_id)
    ids = execute(connection, """SELECT id FROM conversions WHERE recipe_id = :id AND household_id = :household
        ORDER BY rowid DESC""", id=recipe_id, household=actor["household_id"]).scalars().all()
    return [read(connection, actor, identity) for identity in ids]


def _retryable(engine, actor, payload, identity, action):
    """Replay an identical request before looking at any version."""
    if payload.operation_id.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")
    fingerprint = hashlib.sha256(encode([*identity, payload.model_dump(exclude={"operation_id"})]).encode()).hexdigest()
    with write_transaction(engine) as connection:
        cached = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if cached is not None:
            return cached
        result = action(connection)
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :operation, :hash, :response)""",
            actor=actor["id"], operation=payload.operation_id, hash=fingerprint, response=encode(result))
        return result


def _observe(connection, actor, operation_id, name, conversion_id, revision):
    record(connection, operation_id, "conversion." + name, Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
        action="conversion." + name, source=conversion_id, revision=revision, result=name,
        choice="deliberate"))


def _provenance(connection, actor, recipe):
    provenance = {"method": "manual", "source_revision_id": recipe["revision_id"],
                  "revision_number": recipe["number"]}
    origin = one(connection, """SELECT i.id, s.method, s.origin, s.captured_at FROM imports i
        JOIN import_sources s ON s.id = i.source_id
        WHERE i.recipe_id = :id AND i.household_id = :household ORDER BY i.rowid DESC LIMIT 1""",
        id=recipe["id"], household=actor["household_id"])
    if origin:
        provenance.update(source_import_id=origin["id"], import_method=origin["method"],
                          origin=origin["origin"], captured_at=origin["captured_at"])
    image = one(connection, """SELECT s.id AS source_image_id, s.origin, s.attribution, s.captured_at,
        s.digest AS image_digest, t.id AS transcript_id, s.approved_version AS transcript_version, s.approved_revision
        FROM image_sources s JOIN image_transcripts t ON t.source_id = s.id
        WHERE s.recipe_id = :id AND s.household_id = :household""", id=recipe["id"], household=actor["household_id"])
    if image:
        provenance.update(image, import_method="image")
    return provenance


def create(engine, actor, recipe_id, payload):
    def action(connection):
        recipe = read_recipe(connection, actor, recipe_id)
        if recipe.get("archived"):
            raise HTTPException(409, "Restore the archived recipe before converting it")
        if payload.base_revision != recipe["revision_id"]:
            raise HTTPException(409, {"message": "Recipe changed", "current_revision": recipe["revision_id"]})
        document = _proposal(payload.document, recipe["document"])
        passages = [passage.model_dump() for passage in payload.passages]
        _require_own_lines(recipe["document"], document, passages)
        conversion_id, now = uid(), datetime.now(timezone.utc).isoformat()
        execute(connection, """INSERT INTO conversions
            (id, household_id, recipe_id, base_revision, actor_id, state, version,
             provenance, document, passages, warnings, created_at, updated_at)
            VALUES (:id, :household, :recipe, :base, :actor, 'review', 1,
                    :provenance, :document, :passages, :warnings, :now, :now)""",
            id=conversion_id, household=actor["household_id"], recipe=recipe_id,
            base=recipe["revision_id"], actor=actor["id"],
            provenance=encode(_provenance(connection, actor, recipe)), document=encode(document),
            passages=encode(passages),
            warnings=encode(field_warnings(recipe["document"], document, passages)), now=now)
        _observe(connection, actor, payload.operation_id, "opened", conversion_id, recipe["revision_id"])
        return read(connection, actor, conversion_id)
    return _retryable(engine, actor, payload, ["conversion.create", recipe_id], action)


def _open_row(connection, actor, conversion_id, version):
    row = _row(connection, actor, conversion_id)
    if row["version"] != version:
        raise HTTPException(409, {"message": "This draft changed elsewhere.", "version": row["version"]})
    return row


def change(engine, actor, conversion_id, payload):
    def action(connection):
        row = _open_row(connection, actor, conversion_id, payload.version)
        if row["state"] != "review":
            raise HTTPException(409, {"message": f"This review is already {row['state']}."})
        source = _source(connection, row["base_revision"])
        document = _proposal(payload.document, source)
        passages = (json.loads(row["passages"]) if payload.passages is None
                    else [passage.model_dump() for passage in payload.passages])
        _require_own_lines(source, document, passages)
        if document != json.loads(row["document"]) or passages != json.loads(row["passages"]):
            execute(connection, """UPDATE conversions SET document = :document, passages = :passages,
                warnings = :warnings, version = version + 1, updated_at = :now WHERE id = :id""",
                document=encode(document), passages=encode(passages),
                warnings=encode(field_warnings(source, document, passages)),
                now=datetime.now(timezone.utc).isoformat(), id=conversion_id)
            _observe(connection, actor, payload.operation_id, "corrected", conversion_id, row["base_revision"])
        return read(connection, actor, conversion_id)
    return _retryable(engine, actor, payload, ["conversion.change", conversion_id], action)


def decide(engine, actor, conversion_id, payload):
    def action(connection):
        row = _open_row(connection, actor, conversion_id, payload.version)
        if row["state"] != "review":
            # A second approval finds the revision the first one appended.
            if row["state"] == "approved" and payload.decision == "approve":
                return read(connection, actor, conversion_id)
            raise HTTPException(409, {"message": f"This review is already {row['state']}."})
        applied = None
        if payload.decision == "approve":
            recipe = read_recipe(connection, actor, row["recipe_id"])
            if recipe.get("archived"):
                raise HTTPException(409, "Restore the archived recipe before approving")
            if recipe["revision_id"] != row["base_revision"]:
                raise HTTPException(409, {"message": "Recipe changed", "current_revision": recipe["revision_id"]})
            document = json.loads(row["document"])
            problems = blockers(recipe["document"], document, json.loads(row["passages"]))
            if problems:
                raise HTTPException(422, {"message": problems[0], "blockers": problems})
            saved = persist_document(connection, actor, recipe["id"], recipe,
                normalize(Document.model_validate(document), recipe["document"]),
                payload.operation_id, "", action="recipe.conversion_approved", record_operation=False)
            applied = saved["revision_id"]
        state = {"approve": "approved", "reject": "rejected", "cancel": "cancelled"}[payload.decision]
        execute(connection, """UPDATE conversions SET state = :state, applied_revision = :applied,
            updated_at = :now WHERE id = :id""", state=state, applied=applied,
            now=datetime.now(timezone.utc).isoformat(), id=conversion_id)
        _observe(connection, actor, payload.operation_id, state, conversion_id, applied or row["base_revision"])
        return read(connection, actor, conversion_id)
    return _retryable(engine, actor, payload, ["conversion.decide", conversion_id], action)
