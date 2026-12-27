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
from pydantic import Field, field_validator

from platform_app import automatic_foods, conversion_jobs, operations, review_records
from platform_app.amount_evidence import MARKER, stated_numbers, unsupported_shares
from platform_app.contracts import StrictModel
from platform_app.conversion_transfer import merge, placed
from platform_app.database import one, read_transaction
from platform_app.engineering import resolved_inputs, states_no_amount, validate_graph
from platform_app.food_uses import EDITABLE, IMMUTABLE, Use, reading
from platform_app.ingredient_models import needs_in
from platform_app.ingredient_parser import interpret
from platform_app.interchange import unlinked_uses
from platform_app.observations import Choice, Observation, record
from platform_app.recipes import (Document, canonical_document, encode, with_empty_fields, execute,
    normalize, persist_document, read_recipe, uid)
from platform_app.refusals import refuse
from platform_app.stale import recipe_changed, stale_edit

ENGINEERING_VERSION = "engineering-exchange/1"
INCOMPLETE = "Tick Complete graph when every link is reviewed."
DOUBTED = ("reading", "allocation", "dependency")  # Unknown times and yields are ordinary.


def response_digest(format, response):
    """Names one exact pasted answer, so a review opens on the one that was checked."""
    return hashlib.sha256(f"{format}\n{response}".encode()).hexdigest()


class Passage(StrictModel):
    """Words in the pinned source that the reviewer says give one ingredient's amount."""
    ingredient_id: str = Field(min_length=1, max_length=128)
    line_id: str = Field(min_length=1, max_length=128)
    text: str = Field(min_length=1, max_length=4000)  # As long as a line, which can be marked as a whole.


class Create(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    base_revision: str = Field(min_length=1, max_length=128)
    # A manual draft sends its document. A pasted answer names its exchange instead.
    document: Document | None = None
    exchange_id: str | None = Field(default=None, min_length=1, max_length=128)
    response_digest: str | None = Field(default=None, min_length=1, max_length=128)
    passages: list[Passage] = Field(default_factory=list, max_length=200)


class Change(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)
    document: Document | None = None
    passages: list[Passage] | None = Field(default=None, max_length=200)
    resolutions: dict[str, Literal["repaired", "discarded"]] | None = Field(default=None, max_length=2000)
    # The saved version the edits started from, when the reviewer kept them over a newer one.
    drafted_from: int | None = Field(default=None, ge=1)

    @field_validator("document", "passages", "resolutions", "drafted_from")
    @classmethod
    def never_empty(cls, value):
        if value is None:
            raise ValueError("Leave a field out to keep its saved value")
        return value


class TransferPreview(StrictModel):
    version: int = Field(ge=1)
    target_revision: str = Field(min_length=1, max_length=128)


class Transfer(TransferPreview):
    operation_id: str = Field(min_length=1, max_length=128)
    preview_digest: str = Field(min_length=1, max_length=128)


class Decision(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)


class Acceptance(Decision):
    """With `complete` the person also says that every link of the graph is there."""
    complete: bool = False


class Rejection(review_records.Reason, Decision):
    """Closing a review without a change to its recipe."""


def _wording(document):
    """Everything a proposal must keep, plus the inline markers found in its steps."""
    kept = canonical_document(document)
    kept.pop("engineering", None)
    markers = []
    for step in kept["steps"]:
        step["text"], positions = placed(step["text"])
        markers.append(positions)
    return kept, markers


def keeps_wording(source, document):
    before, original = _wording(source)
    after, proposed = _wording(document)
    return before == after and all(not (a - b) for a, b in zip(original, proposed))


def _changed_paths(source, document):
    """Where a proposal stopped keeping the source wording."""
    before, after = canonical_document(source), canonical_document(document)
    paths = []
    for field in sorted((before.keys() | after.keys()) - {"engineering"}):
        old, new = before.get(field), after.get(field)
        if field not in ("ingredients", "steps"):
            if old != new:
                paths.append(field)
            continue
        lines = {line["id"]: line for line in old}
        if [line["id"] for line in new] != list(lines):
            paths.append(field)
        for index, line in enumerate(new):
            prior = lines.get(line["id"])
            if prior is None:
                paths.append(f"{field}[{index}]")
                continue
            for name in sorted(prior.keys() | line.keys()):
                if field == "steps" and name == "text":
                    wording, kept = placed(prior[name])
                    text, positions = placed(line[name])
                    changed = wording != text or bool(kept - positions)
                else:
                    changed = prior.get(name) != line.get(name)
                if changed:
                    paths.append(f"{field}[{index}].{'original' if (field, name) == ('ingredients', 'text') else name}")
    return paths


def _foreign_paths(source, document):
    graph = document.get("engineering") or {"totals": [], "actions": []}
    steps = {line["id"] for line in source["steps"]}
    ingredients = {line["id"] for line in source["ingredients"]}
    saved = source.get("engineering") or {"totals": [], "actions": []}
    steps |= {action["step_id"] for action in saved["actions"]}
    ingredients |= {total["ingredient_id"] for total in saved["totals"]}
    ingredients |= {item["source_id"] for action in saved["actions"] for item in action["inputs"]
                    if item["source"] == "ingredient"}
    paths = [f"engineering.totals[{index}].ingredient_id" for index, total in enumerate(graph["totals"])
             if total["ingredient_id"] not in ingredients]
    for number, action in enumerate(graph["actions"]):
        base = f"engineering.actions[{number}]"
        if action["step_id"] not in steps:
            paths.append(base + ".step_id")
        paths += [f"{base}.inputs[{index}].source_id" for index, item in enumerate(action["inputs"])
                  if item["source"] == "ingredient" and item["source_id"] not in ingredients]
    return paths


def response_errors(source, document):
    """Why a pasted answer could not open a review, one entry per path. Empty when it can."""
    found = [{"path": path, "message": "Keep the source wording. Only inline references may be added.",
              "hint": "Return this value as the prompt showed it."} for path in _changed_paths(source, document)]
    found += [{"path": path, "message": "That ingredient or step is not part of this recipe.",
               "hint": "Use the IDs the prompt showed."} for path in _foreign_paths(source, document)]
    if found:
        return found
    try:  # The same checks that opening runs, so a valid answer always opens.
        _require_own_lines(source, canonical(Document.model_validate(document), source), [])
    except HTTPException as exc:
        detail = exc.detail["message"] if isinstance(exc.detail, dict) else exc.detail
        return [{"path": "$", "message": detail, "hint": "Repair the response."}]
    return []


def _reading_problem(line):
    """Why a complete graph cannot give this line a total, or None."""
    requirements = _read_requirements(line)
    if len(requirements) > 1:
        return "This line has more than one ingredient. Split it before completing the graph."
    if not requirements or not all(choice["amount"].get("value") or choice["amount"].get("sum")
                                   for choice in requirements[0]["choices"]):
        return "The source gives no exact amount."
    return None


def _read_requirements(line):
    """The line's requirements, or none when any of its wording is unread."""
    interpretation = automatic_foods.as_unread(line).get("interpretation") or {}  # As the graph itself is checked.
    if interpretation.get("source_text") not in (None, line["text"]):
        return []  # The reading describes wording the line no longer has.
    if line.get("unresolved") or interpretation.get("needs_review") or interpretation.get("unresolved"):
        return []
    requirements = needs_in(interpretation)
    if not requirements:
        parsed = interpret(line["text"]).model_dump()
        if parsed.get("needs_review") or parsed.get("unresolved"):
            return []
        requirements = needs_in(parsed)
    return requirements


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
        problem = _reading_problem(line)
        if problem:
            flag("reading", "ingredients." + identity, line["text"], problem)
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
                # Only the second one can be approved. See `validate_graph`.
                unknown = not states_no_amount(line) or any(t["ingredient_id"] == key[1] for t in graph["totals"])
                flag("allocation", field, subject, "The amount for this use is unknown." if unknown else
                     "The recipe gives no amount for this use.")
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
        found.append(INCOMPLETE)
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


def canonical(document, source):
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


def source_of(connection, revision_id):
    return json.loads(one(connection, "SELECT document FROM revisions WHERE id = :id", id=revision_id)["document"])


def find(connection, actor, conversion_id):
    """A draft of this household. Refuses with 404 when it has none by this ID."""
    row = one(connection, "SELECT * FROM conversions WHERE id = :id AND household_id = :household",
              id=conversion_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Conversion draft not found")
    return row


def _open_conflicts(conflicts):
    return [f"Resolve the conflict in {item['label']}: {item['reason']}"
            for item in conflicts if not item["resolution"]]


def merge_bases(row):
    """Every generated record the saved draft was built on, oldest first, each `from` the version it began at."""
    return json.loads(row["generated"]) if row["generated"] else []


def merge_base(bases, version):
    """The generated record that saved version was built on, or None before any answer."""
    return next((item["record"] for item in reversed(bases) if item["from"] <= version), None)


def _readiness(row, problems, warnings):
    """Whether an open draft holds an answer, and in how many places a person should look before accepting it."""
    if row["state"] != "review":
        return {"answer_ready": False, "doubt_count": None}
    return {"answer_ready": row["generated"] is not None,
            "doubt_count": sum(problem != INCOMPLETE for problem in problems)
            + sum(warning["kind"] in DOUBTED for warning in warnings)}


def _problems(row, source, document):
    """What keeps this open draft from being approved."""
    return _open_conflicts(json.loads(row["conflicts"])) + blockers(source, document, json.loads(row["passages"]))


def read(connection, actor, conversion_id):
    row = find(connection, actor, conversion_id)
    current = read_recipe(connection, actor, row["recipe_id"])
    source = source_of(connection, row["base_revision"])
    document, passages = json.loads(row["document"]), json.loads(row["passages"])
    warnings = json.loads(row["warnings"])
    problems = _problems(row, source, document) if row["state"] == "review" else []
    return {"id": row["id"], "recipe_id": row["recipe_id"], "state": row["state"], "version": row["version"],
            "base_revision": row["base_revision"], "current_revision": current["revision_id"],
            "stale": row["base_revision"] != current["revision_id"], "source": source,
            "provenance": json.loads(row["provenance"]), "document": document, "passages": passages,
            "warnings": warnings, "blockers": problems, **_readiness(row, problems, warnings),
            "allocations": allocations(source, document, passages), "applied_revision": row["applied_revision"],
            "exchange_id": row["exchange_id"], "origin_engineering_conversion_id": row["origin_conversion_id"],
            "conflicts": json.loads(row["conflicts"]), "unlinked_components": unlinked_uses(document),
            "generated": merge_base(merge_bases(row), row["version"]),
            "generation": conversion_jobs.view(connection, actor["household_id"], conversion_id)}


def listing(connection, actor, recipe_id):
    current = read_recipe(connection, actor, recipe_id)
    rows = execute(connection, f"""SELECT * FROM conversions WHERE recipe_id = :id AND household_id = :household
        AND {conversion_jobs.SEEN} ORDER BY rowid DESC""",
        id=recipe_id, household=actor["household_id"]).mappings()
    found = []
    for row in rows:
        problems = (_problems(row, source_of(connection, row["base_revision"]), json.loads(row["document"]))
                    if row["state"] == "review" else [])
        found.append({**{name: row[name] for name in ("id", "recipe_id", "state", "version", "base_revision")},
                      "origin_engineering_conversion_id": row["origin_conversion_id"],
                      "stale": row["base_revision"] != current["revision_id"],
                      "provenance": json.loads(row["provenance"]),
                      **_readiness(row, problems, json.loads(row["warnings"]))})
    return found


def observe(connection, actor, operation_id, name, conversion_id, revision, context=None,
            choice: Choice = "deliberate"):
    record(connection, operation_id, "conversion." + name, Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
        action="conversion." + name, source=conversion_id, revision=revision, result=name,
        choice=choice, context=context))


def provenance_of(connection, actor, recipe):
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


def _linked(connection, actor, recipe, payload):
    """The stored answer a review is opening, checked against what the reviewer validated."""
    row = one(connection, """SELECT * FROM prompt_exchanges WHERE id = :id AND household_id = :household
        AND recipe_id = :recipe""", id=payload.exchange_id, household=actor["household_id"], recipe=recipe["id"])
    if not row:
        raise HTTPException(404, "Prompt exchange not found")
    if row["prompt_version"] != ENGINEERING_VERSION:
        raise HTTPException(422, "Only an engineering exchange opens a conversion draft")
    holder = one(connection, "SELECT id FROM conversions WHERE exchange_id = :id", id=row["id"])
    if holder:
        raise HTTPException(409, {"message": "A conversion draft already holds this response.",
                                  "engineering_conversion_id": holder["id"]})
    if row["state"] != "validated":
        raise HTTPException(409, {"message": "Validate the response before starting its conversion draft."})
    if row["base_revision"] != recipe["revision_id"]:
        raise recipe_changed(recipe)
    if payload.response_digest != response_digest(row["draft_format"], row["draft_response"]):
        raise stale_edit("response_changed", "The response changed after it was checked. Check it again.")
    return row


def insert(connection, *, household, recipe_id, base, actor_id, provenance, document, passages, source,
           exchange_id=None, origin=None, conflicts=()):
    """The one place a review is written. It starts at version 1 and owns no revision.

    Without `source` its lines are not read for warnings, because nobody sees the review before it has an answer.
    """
    conversion_id, now = uid(), datetime.now(timezone.utc).isoformat()
    execute(connection, """INSERT INTO conversions
        (id, household_id, recipe_id, base_revision, actor_id, state, version, provenance, document, passages,
         warnings, exchange_id, origin_conversion_id, conflicts, created_at, updated_at)
        VALUES (:id, :household, :recipe, :base, :actor, 'review', 1, :provenance, :document, :passages,
                :warnings, :exchange, :origin, :conflicts, :now, :now)""",
        id=conversion_id, household=household, recipe=recipe_id, base=base, actor=actor_id,
        provenance=encode(provenance), document=encode(document), passages=encode(passages),
        warnings=encode(field_warnings(source, document, passages) if source else []), exchange=exchange_id, origin=origin,
        conflicts=encode(list(conflicts)), now=now)
    return conversion_id


def create(engine, actor, recipe_id, payload):
    def action(connection):
        linked = payload.exchange_id is not None or payload.response_digest is not None
        if linked == (payload.document is not None) or (linked and not (payload.exchange_id and payload.response_digest)):
            raise HTTPException(422, "Send either a document, or an exchange with its response digest")
        recipe = read_recipe(connection, actor, recipe_id)
        if recipe.get("archived"):
            raise refuse(409, "recipe_archived", "Unarchive the recipe before converting it")
        if payload.base_revision != recipe["revision_id"]:
            raise recipe_changed(recipe)
        exchange = _linked(connection, actor, recipe, payload) if linked else None
        proposed = (Document.model_validate(json.loads(exchange["validated_document"])) if exchange
                    else payload.document)
        document = canonical(proposed, recipe["document"])
        passages = [passage.model_dump() for passage in payload.passages]
        _require_own_lines(recipe["document"], document, passages)
        provenance = provenance_of(connection, actor, recipe)
        if exchange:
            provenance.update(method="manual_exchange", exchange_id=exchange["id"],
                              prompt_version=exchange["prompt_version"], prompt_sha256=exchange["prompt_sha256"],
                              response_digest=payload.response_digest)
        conversion_jobs.close_suggestion(connection, actor, payload.operation_id, recipe_id)
        conversion_id = insert(connection, household=actor["household_id"], recipe_id=recipe_id,
            base=recipe["revision_id"], actor_id=actor["id"], provenance=provenance, document=document,
            passages=passages, source=recipe["document"], exchange_id=exchange["id"] if exchange else None)
        observe(connection, actor, payload.operation_id, "opened", conversion_id, recipe["revision_id"])
        return read(connection, actor, conversion_id)
    return operations.run(engine, actor, payload.operation_id, "conversion.create",
                          operations.sent(payload, recipe_id=recipe_id), action,
                          about=lambda reply: [reply["recipe_id"]])


def find_at(connection, actor, conversion_id, version):
    """The same, refused as well when it is no longer at this version."""
    row = find(connection, actor, conversion_id)
    if row["version"] != version:
        raise stale_edit("engineering_conversion_changed", "This draft changed elsewhere.", version=row["version"])
    return row


def take_over(connection, row):
    """A person works on this draft from now on, so nothing closes, hides or replaces it by itself any more."""
    provenance = json.loads(row["provenance"])
    if provenance.pop("automatic", None) is None:
        return
    warnings = row["warnings"]
    if row["generated"] is None:  # See `insert`.
        warnings = encode(field_warnings(source_of(connection, row["base_revision"]), json.loads(row["document"]),
                                         json.loads(row["passages"])))
    execute(connection, "UPDATE conversions SET provenance = :provenance, warnings = :warnings WHERE id = :id",
            provenance=encode(provenance), warnings=warnings, id=row["id"])
    conversion_jobs.adopt(connection, row["household_id"], row["id"])


def change(engine, actor, conversion_id, payload):
    def action(connection):
        row = find_at(connection, actor, conversion_id, payload.version)
        if row["state"] != "review":
            raise refuse(409, "already_closed", f"This draft is already {row['state']}.")
        source = source_of(connection, row["base_revision"])
        held, marked = json.loads(row["document"]), json.loads(row["passages"])
        document = canonical(payload.document, source) if payload.document else held
        passages = (marked if payload.passages is None
                    else [passage.model_dump() for passage in payload.passages])
        _require_own_lines(source, document, passages)
        conflicts = json.loads(row["conflicts"])
        resolutions = payload.resolutions or {}
        if resolutions.keys() - {item["id"] for item in conflicts}:
            raise HTTPException(422, "That conflict is not part of this draft")
        conflicts = [{**item, "resolution": resolutions.get(item["id"], item["resolution"])} for item in conflicts]
        bases = merge_bases(row)
        base = merge_base(bases, payload.drafted_from or row["version"])
        rebased = base != merge_base(bases, row["version"])
        if rebased:
            # The next answer merges from the one these edits were made on, not from one never shown.
            bases.append({"from": row["version"] + 1, "record": base})
        if (rebased or with_empty_fields(document) != with_empty_fields(held) or passages != marked
                or conflicts != json.loads(row["conflicts"])):
            take_over(connection, row)
            execute(connection, """UPDATE conversions SET document = :document, passages = :passages,
                warnings = :warnings, conflicts = :conflicts, generated = :generated, version = version + 1,
                updated_at = :now WHERE id = :id""",
                generated=encode(bases) if bases else None,
                document=encode(document), passages=encode(passages),
                warnings=encode(field_warnings(source, document, passages)), conflicts=encode(conflicts),
                now=datetime.now(timezone.utc).isoformat(), id=conversion_id)
            observe(connection, actor, payload.operation_id, "corrected", conversion_id, row["base_revision"],
                    review_records.corrected_conversion(held, document, marked, passages))
        return read(connection, actor, conversion_id)
    return operations.run(engine, actor, payload.operation_id, "conversion.change",
                          operations.sent(payload, conversion_id=conversion_id), action,
                          about=lambda reply: [reply["recipe_id"]])


def _transfer(connection, actor, conversion_id, payload):
    """The draft a transfer would open, worked out again from what is saved now."""
    row = find(connection, actor, conversion_id)
    if row["state"] != "review":
        raise refuse(409, "already_closed", f"This draft is already {row['state']}.")
    row = find_at(connection, actor, conversion_id, payload.version)
    recipe = read_recipe(connection, actor, row["recipe_id"])
    if not one(connection, "SELECT id FROM revisions WHERE id = :id AND recipe_id = :recipe",
               id=payload.target_revision, recipe=recipe["id"]):
        raise HTTPException(404, "That revision is not part of this recipe")
    if recipe.get("archived"):
        raise refuse(409, "recipe_archived", "Unarchive the recipe before transferring corrections")
    if payload.target_revision != recipe["revision_id"]:
        raise recipe_changed(recipe)
    if payload.target_revision == row["base_revision"]:
        raise HTTPException(409, "This draft already starts from that revision")
    source, latest = source_of(connection, row["base_revision"]), recipe["document"]
    corrected = json.loads(row["document"])
    merged, passages, matches, conflicts = merge(source, corrected, json.loads(row["passages"]), latest,
        [item for item in json.loads(row["conflicts"])
         if not item["resolution"] and not item["id"].startswith("generated:")])
    document = canonical(Document.model_validate(merged), latest)
    _require_own_lines(latest, document, passages)
    digest = hashlib.sha256(encode([conversion_id, row["version"], row["base_revision"], recipe["revision_id"],
                                    document, passages, conflicts]).encode()).hexdigest()
    view = {"source": source, "corrected": corrected, "latest": latest, "matches": matches,
            "conflicts": conflicts, "preview_digest": digest}
    return row, recipe, document, passages, conflicts, view


def preview_transfer(engine, actor, conversion_id, payload):
    with read_transaction(engine) as connection:
        return _transfer(connection, actor, conversion_id, payload)[-1]


def transfer(engine, actor, conversion_id, payload):
    """Open a separate draft on the latest revision. The original review is not touched."""
    def action(connection):
        row, recipe, document, passages, conflicts, view = _transfer(connection, actor, conversion_id, payload)
        if view["preview_digest"] != payload.preview_digest:
            raise stale_edit("preview_changed", "The comparison changed. Compare the versions again.")
        provenance = {**provenance_of(connection, actor, recipe), "method": "transfer",
                      "origin_engineering_conversion_id": row["id"]}
        identity = insert(connection, household=actor["household_id"], recipe_id=recipe["id"],
            base=recipe["revision_id"], actor_id=actor["id"], provenance=provenance, document=document,
            passages=passages, source=recipe["document"], origin=row["id"], conflicts=conflicts)
        observe(connection, actor, payload.operation_id, "transferred", identity, recipe["revision_id"])
        return read(connection, actor, identity)
    return operations.run(engine, actor, payload.operation_id, "conversion.transfer",
                          operations.sent(payload, conversion_id=conversion_id), action,
                          about=lambda reply: [reply["recipe_id"]])


def _close_exchange(connection, actor, operation_id, row, state, applied):
    """The review's decision is its exchange's too, on the same connection. The answer stays as it was."""
    now = datetime.now(timezone.utc)
    execute(connection, """UPDATE prompt_exchanges SET state = :state, applied_revision = :applied,
        updated_at = :now WHERE id = :id""", state=state, applied=applied, now=now.isoformat(), id=row["exchange_id"])
    record(connection, operation_id, "prompt_exchange." + state, Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=now, action="prompt_exchange." + state,
        source=row["exchange_id"], revision=applied or row["base_revision"], result=state, choice="deliberate"))


def decide(engine, actor, conversion_id, payload, decision: Literal["approve", "reject", "cancel"]):
    def action(connection):
        row = find_at(connection, actor, conversion_id, payload.version)
        if row["state"] != "review":
            # A second approval finds the revision the first one appended.
            if row["state"] == "approved" and decision == "approve":
                return read(connection, actor, conversion_id)
            raise refuse(409, "already_closed", f"This draft is already {row['state']}.")
        take_over(connection, row)
        applied = None
        document = json.loads(row["document"])
        if decision == "approve":
            recipe = read_recipe(connection, actor, row["recipe_id"])
            if recipe.get("archived"):
                raise refuse(409, "recipe_archived", "Unarchive the recipe before approving")
            if recipe["revision_id"] != row["base_revision"]:
                raise recipe_changed(recipe)
            if getattr(payload, "complete", False) and document.get("engineering"):
                document["engineering"]["complete"] = True
            problems = _problems(row, recipe["document"], document)
            if problems:
                raise HTTPException(422, {"message": problems[0], "blockers": problems})
            saved = persist_document(connection, actor, recipe["id"], recipe,
                normalize(Document.model_validate(document), recipe["document"]),
                payload.operation_id, action="recipe.conversion_approved")
            applied = saved["revision_id"]
        state = {"approve": "approved", "reject": "rejected", "cancel": "cancelled"}[decision]
        execute(connection, """UPDATE conversions SET state = :state, applied_revision = :applied, document = :document,
            updated_at = :now WHERE id = :id""", state=state, applied=applied, document=encode(document),
            now=datetime.now(timezone.utc).isoformat(), id=conversion_id)
        conversion_jobs.stop(connection, actor["household_id"], conversion_id)
        observe(connection, actor, payload.operation_id, state, conversion_id, applied or row["base_revision"],
                review_records.rejected(payload))
        if row["exchange_id"]:
            _close_exchange(connection, actor, payload.operation_id, row, state, applied)
        return read(connection, actor, conversion_id)
    return operations.run(engine, actor, payload.operation_id, "conversion." + decision,
                          operations.sent(payload, conversion_id=conversion_id), action,
                          about=lambda reply: [reply["recipe_id"]])


def naming(connection, household, wanted):
    """Every engineering conversion that a person can find and that names a wanted food or relationship. Only an open
    one can change."""
    rows = execute(connection, f"""SELECT id, state, version, document, json_extract(document, '$.title') AS title
        FROM conversions WHERE household_id = :household AND {conversion_jobs.SEEN}
        ORDER BY state != 'review', rowid DESC""",
        household=household).mappings()
    for row, uses in reading(rows, wanted, "document"):
        yield Use("engineering_conversion", EDITABLE if row["state"] == "review" else IMMUTABLE, row["id"], row["title"],
                  version=row["version"], uses=uses)
