"""Engineering conversion reviews: a proposal pinned to one revision until it is approved.

The proposal lives apart from the recipe. It may add an engineering graph and inline
`[reference]` markers to steps, never change source wording. No exchange or provider is used.
"""
from collections import Counter
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import re
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from platform_app.database import one, write_transaction
from platform_app.engineering import resolved_inputs, validate_graph
from platform_app.ingredient_parser import UNITS, interpret
from platform_app.observations import Observation, record
from platform_app.recipes import (Document, StrictModel, canonical_document, encode, execute,
    lookup_operation, normalize, persist_document, read_recipe, uid)

MARKER = re.compile(r"\s*\[([A-Za-z0-9_-]{1,12})\]")
VULGAR = {"¼": "1/4", "½": "1/2", "¾": "3/4", "⅓": "1/3", "⅔": "2/3",
          "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8"}
NUMBER = re.compile(r"(?<![\d./])(?:(\d+)\s*(?=[¼½¾⅓⅔⅛⅜⅝⅞])|(\d+)\s+(?=\d+/\d+))?"
                    r"(\d+/[1-9]\d*|\d+(?:\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])(\s*(?:hours?|hrs?|h)\b)?")
COUNTS = ("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve")
# Amounts and times written out, rewritten as digits before NUMBER reads them. Order matters.
SPELLED = [(r"\bhalf(?: an)?[ -]hour\b", "30 minutes"), (r"\bquarter of an hour\b", "15 minutes"),
           (r"\ban hour and a half\b", "90 minutes"), (r"\ban hour\b", "1 hour"),
           (r"\bthree[ -]quarters\b", "3/4"), (r"\btwo[ -]thirds\b", "2/3"),
           (r"\b(?:a|one)[ -]quarter\b|\bquarter of\b", "1/4"), (r"\b(?:a|one)[ -]third\b|\bthird of\b", "1/3"),
           *((rf"\b{word}\b", str(value)) for value, word in enumerate(COUNTS, 1)),
           (r"\b(\d+) and a half\b", r"\1.5"), (r"\b(?:(?:a|1)[ -])?half\b", "1/2")]
UNIT_WORDS = "|".join(sorted((word for word in UNITS if UNITS[word] != "unit"), key=len, reverse=True))


class Create(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    base_revision: str = Field(min_length=1, max_length=128)
    document: Document


class Change(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=1)
    document: Document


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


def _digits(value):
    for pattern, digits in SPELLED:
        value = re.sub(pattern, digits, value, flags=re.I)
    return value


def stated_numbers(value):
    """Numbers written in source prose. Hours are also counted as minutes."""
    found = set()
    for whole_vulgar, whole_slash, number, hours in NUMBER.findall(_digits(value or "")):
        amount = Fraction(VULGAR.get(number, number)) + int(whole_vulgar or whole_slash or 0)
        found.add(amount)
        if hours:
            found.add(amount * 60)
    return found


def _mention(food):
    """An amount written just before this food, such as "60 g of the butter"."""
    *earlier, head = food.casefold().split()
    heads = "|".join(map(re.escape, {head, head.removesuffix("s"), head.removesuffix("es")}))
    modifiers = f"(?:(?:{'|'.join(map(re.escape, earlier))})\\s+)*" if earlier else ""
    return re.compile(
        r"(?<![\w./-])(?P<number>(?:\d+\s+)?\d+/[1-9]\d*|\d+(?:\.\d+)?|(?:\d+\s*)?[¼½¾⅓⅔⅛⅜⅝⅞])"
        rf"\s*(?:a\s+)?(?:(?P<unit>{UNIT_WORDS})\b\.?)?\s*(?:(?:of|the|your|remaining|reserved|large|medium|small|melted|softened|cold|chilled)\s+)*"
        rf"(?P<name>{modifiers}(?:{heads})(?:es|s)?)(?![\w-])", re.I)


def _named_foods(lines):
    """Every ingredient line's food names, with the pattern for an amount written before each."""
    found = []
    for identity, line in lines.items():
        reading = line.get("interpretation") or {}
        if reading.get("source_text") not in (None, line["text"]) or not reading.get("requirements"):
            reading = interpret(line["text"]).model_dump()
        for food in {choice["food"] for requirement in reading["requirements"]
                     for choice in requirement["choices"] if choice.get("food")}:
            found.append((identity, len(food.split()), _mention(food)))
    return found


def stated_amounts(step, named, identity, total_unit):
    """What a step says about one ingredient: amounts in the total's unit, and portions of the whole.

    Each number belongs to the ingredient whose name follows it most fully. A number that two
    lines claim equally, or that ends a range, belongs to none.
    """
    measure = UNITS.get((total_unit or "").casefold().rstrip("."))
    measure = None if measure == "unit" else measure
    text = _digits(step)
    spots = {}
    for owner, words, pattern in named:
        for match in pattern.finditer(text):
            # The longest written name wins, then the one with the fewest words left out.
            score = (match.end(), len(match["name"].split()) - words)
            best = spots.get(match.start())
            if not best or score > best[0]:
                spots[match.start()] = (score, {owner}, match)
            elif score == best[0]:
                best[1].add(owner)
    amounts, portions = set(), set()
    for start, (_, owners, match) in spots.items():
        if owners != {identity} or re.search(r"\d\s*(?:to|or|-|–)\s*$", text[:start]):
            continue
        number = sum(Fraction(VULGAR.get(part, part)) for part in
                     re.findall(r"\d+/\d+|\d+(?:\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞]", match["number"]))
        unit = UNITS.get((match["unit"] or "").casefold())
        if unit:
            if unit == measure:
                amounts.add(number)
            continue
        if number < 1:
            portions.add(number)
        if not measure:
            amounts.add(number)
    return amounts, portions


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


def _share(item):
    """The typed part of an ingredient an input takes: whether it is a fraction, and how much."""
    amount = item.get("quantity") or item.get("fraction")
    if item.get("remainder") or amount is None:
        return None
    return bool(item.get("fraction")), Fraction(amount)


def _unstated(item, uses, totals, said):
    """A share that is not the ingredient's one whole use and that the step does not write."""
    share = _share(item)
    if share is None:
        return False
    fraction, number = share
    amounts, portions = said
    key = (item["source"], item["source_id"])
    total = totals.get(key[1])
    if uses[key] == 1 and number == (1 if fraction else total):
        return False
    if fraction:
        return number not in portions
    # "Half the butter" also states 50 g of a 100 g total.
    return number not in amounts and not (total and number / total in portions)


def invented_splits(source, document):
    """Shares that neither the source step nor the source's own saved graph gives.

    Returns (step number, amount as typed) pairs.
    """
    graph = document.get("engineering") or {"totals": [], "actions": []}
    totals = {total["ingredient_id"]: Fraction(total["quantity"]) for total in graph["totals"]}
    uses = Counter((i["source"], i["source_id"]) for a in graph["actions"] for i in a["inputs"])
    saved = {(a["step_id"], i["source_id"], _share(i))
             for a in (source.get("engineering") or {}).get("actions", []) for i in a["inputs"]}
    units = {total["ingredient_id"]: total["unit"] for total in graph["totals"]}
    named = _named_foods({line["id"]: line for line in source.get("ingredients", [])})
    steps = {line["id"]: (number, MARKER.sub("", line["text"]))
             for number, line in enumerate(source.get("steps", []), 1)}
    found = []
    for action in graph["actions"]:
        number, prose = steps.get(action["step_id"], (0, ""))
        for item in action["inputs"]:
            identity = item["source_id"]
            if (item["source"] == "ingredient"
                    and _unstated(item, uses, totals, stated_amounts(prose, named, identity, units.get(identity)))
                    and (action["step_id"], item["source_id"], _share(item)) not in saved):
                found.append((number, item.get("quantity") or item.get("fraction")))
    return found


def field_warnings(document):
    """Uncertain readings, allocations, dependencies, durations and yields, one per field."""
    graph = document.get("engineering") or {"totals": [], "actions": []}
    actions = graph["actions"]
    steps = {line["id"]: line["text"] for line in document.get("steps", [])}
    lines = {line["id"]: line for line in document.get("ingredients", [])}
    totals = {total["ingredient_id"]: Fraction(total["quantity"]) for total in graph["totals"]}
    units = {total["ingredient_id"]: total["unit"] for total in graph["totals"]}
    outputs = {o["id"]: o for a in actions for o in a["outputs"]}
    named = _named_foods(lines)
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
            if _unstated(item, uses, totals, stated_amounts(prose, named, key[1], units.get(key[1]))):
                amount = item.get("quantity") or item.get("fraction")
                flag("allocation", field, subject, f"{amount} is not stated in the source step.")
            elif uses[key] > 1 and _share(item) is None and not item.get("remainder"):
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


def blockers(source, document):
    """Why this proposal cannot be approved yet."""
    found = []
    if not keeps_wording(source, document):
        found.append("Keep the source wording. Only inline references may be added.")
    graph = document.get("engineering")
    if not graph or not graph["actions"]:
        return found + ["Add at least one action."]
    if not graph["complete"]:
        found.append("Tick Complete graph when every link is reviewed.")
    found.extend(f"Step {number}: {amount} is not stated in the source step. Use the source's amounts or a remainder."
                 for number, amount in invented_splits(source, document))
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


def allocations(source, document):
    """Resolved amounts, only when the graph conserves its totals without inventing a split."""
    graph = document.get("engineering")
    if not graph or invented_splits(source, document):
        return []
    try:
        _check_complete(document)
    except ValueError:
        return []
    return [{"action_id": item["action_id"], "source": item["source"], "source_id": item["source_id"],
             "remainder": bool(item.get("remainder")), "quantity": item["resolved_quantity"]}
            for item in resolved_inputs({**graph, "complete": False})]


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
    document = json.loads(row["document"])
    return {"id": row["id"], "recipe_id": row["recipe_id"], "state": row["state"], "version": row["version"],
            "base_revision": row["base_revision"], "current_revision": current["revision_id"],
            "stale": row["base_revision"] != current["revision_id"], "source": source,
            "provenance": json.loads(row["provenance"]), "document": document,
            "warnings": json.loads(row["warnings"]),
            "blockers": blockers(source, document) if row["state"] == "review" else [],
            "allocations": allocations(source, document), "applied_revision": row["applied_revision"]}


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
    return provenance


def create(engine, actor, recipe_id, payload):
    def action(connection):
        recipe = read_recipe(connection, actor, recipe_id)
        if recipe.get("archived"):
            raise HTTPException(409, "Restore the archived recipe before converting it")
        if payload.base_revision != recipe["revision_id"]:
            raise HTTPException(409, {"message": "Recipe changed", "current_revision": recipe["revision_id"]})
        document = _proposal(payload.document, recipe["document"])
        conversion_id, now = uid(), datetime.now(timezone.utc).isoformat()
        execute(connection, """INSERT INTO conversions
            (id, household_id, recipe_id, base_revision, actor_id, state, version,
             provenance, document, warnings, created_at, updated_at)
            VALUES (:id, :household, :recipe, :base, :actor, 'review', 1,
                    :provenance, :document, :warnings, :now, :now)""",
            id=conversion_id, household=actor["household_id"], recipe=recipe_id,
            base=recipe["revision_id"], actor=actor["id"],
            provenance=encode(_provenance(connection, actor, recipe)), document=encode(document),
            warnings=encode(field_warnings(document)), now=now)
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
        document = _proposal(payload.document, _source(connection, row["base_revision"]))
        if document != json.loads(row["document"]):
            execute(connection, """UPDATE conversions SET document = :document, warnings = :warnings,
                version = version + 1, updated_at = :now WHERE id = :id""",
                document=encode(document), warnings=encode(field_warnings(document)),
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
            problems = blockers(recipe["document"], document)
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
