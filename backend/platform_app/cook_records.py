"""Pinned cook reviews and atomic, retry-safe stock deductions."""
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
import re
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import cook_plan, stock
from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import lookup_operation


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Review(Strict):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    revision_id: str = Field(min_length=1, max_length=128)
    choices: dict[str, tuple[str, str | None]] = Field(default_factory=dict, max_length=15000)


class Edit(Strict):
    requirement_id: str = Field(min_length=1, max_length=128)
    amount: str | None = Field(default=None, max_length=60)
    accept_estimate: bool = False
    skip: bool = False
    note: str = Field(default="", max_length=1000)
    proposed_text: str = Field(default="", max_length=4000)


class Complete(Strict):
    operation_id: str = Field(min_length=1, max_length=128)
    review_id: str = Field(min_length=1, max_length=128)
    deduct: bool = True
    edits: list[Edit] = Field(default_factory=list, max_length=15000)
    discrepancies: str = Field(default="", max_length=2000)
    retained: str = Field(default="", max_length=2000)
    rating: int | None = Field(default=None, ge=1, le=5)
    feedback: str = Field(default="", max_length=4000)


def fingerprint(action, value):
    return hashlib.sha256(encode([action, value]).encode()).hexdigest()


def review(engine, actor, recipe_id, payload):
    digest = fingerprint("cook.review", [recipe_id, payload.model_dump()])
    with write_transaction(engine) as c:
        prior = lookup_operation(c, actor, payload.operation_id, digest)
        if prior is not None:
            return prior
        if cook_plan.read_recipe(c, actor, recipe_id).get("archived"):
            raise HTTPException(409, "Restore the recipe before reviewing a new cook")
        plan = cook_plan.read_plan(c, actor, recipe_id)
        if plan["version"] != payload.version or plan["revision_id"] != payload.revision_id:
            raise HTTPException(409, "Plan changed. Reload before reviewing.")
        actual = {r["requirement_id"]: (r["choice_id"], r["food_id"]) for r in plan["stock_check"]["rows"]}
        if actual != payload.choices:
            raise HTTPException(409, "Cooking choices changed. Reload the plan before reviewing.")
        rows = []
        for row in plan["stock_check"]["rows"]:
            needed = row.get("needed")
            rows.append({**row, "requested": needed[1] if needed else None,
                         "default_skip": not row["included"] or not row.get("food_id") or not needed})
        from platform_app.measurements import trusted_estimates
        identity = uid()
        result = {"trusted_estimates": trusted_estimates(c, actor["household_id"])["enabled"],
                  "id": identity, "recipe_id": recipe_id, "revision_id": plan["revision_id"],
                  "plan_version": plan["version"], "rows": rows, "unresolved": plan["unresolved"]}
        execute(c, """INSERT INTO cook_reviews(id,actor_id,household_id,recipe_id,revision_id,snapshot)
            VALUES (:id,:actor,:household,:recipe,:revision,:snapshot)""",
            id=identity, actor=actor["id"], household=actor["household_id"], recipe=recipe_id,
            revision=plan["revision_id"], snapshot=encode({"plan": plan, "review": result}))
        cook_plan.remember(c, actor, payload.operation_id, digest, recipe_id, result)
        return result


def quantity(value):
    if not value or not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", value):
        raise HTTPException(422, "Enter a bounded nonnegative quantity")
    try:
        n = Fraction(value)
    except (ValueError, ZeroDivisionError):
        raise HTTPException(422, "Enter a bounded nonnegative quantity")
    if n > 10**12 or n.denominator > 10**12:
        raise HTTPException(422, "Enter a bounded nonnegative quantity")
    return n


def complete(engine, actor, payload):
    digest = fingerprint("cook.complete", payload.model_dump())
    with write_transaction(engine) as c:
        prior = lookup_operation(c, actor, payload.operation_id, digest)
        if prior is not None:
            return prior
        review = one(c, "SELECT * FROM cook_reviews WHERE id=:id AND actor_id=:actor AND household_id=:h",
                     id=payload.review_id, actor=actor["id"], h=actor["household_id"])
        if not review:
            raise HTTPException(404, "Cook review not found")
        if one(c, "SELECT id FROM cook_records WHERE review_id=:id", id=payload.review_id):
            raise HTTPException(409, "This cook has already been recorded")
        snapshot = json.loads(review["snapshot"])
        rows = snapshot["review"]["rows"]
        edits = {e.requirement_id: e for e in payload.edits}
        if len(edits) != len(payload.edits) or set(edits) - {r["requirement_id"] for r in rows}:
            raise HTTPException(422, "Unknown or repeated requirement")
        record_id = uid()
        effects = []
        by_id = {r["requirement_id"]: r for r in rows}
        from platform_app.measurements import trusted_estimates
        trust = trusted_estimates(c, actor["household_id"])["enabled"]
        for row in sorted(rows, key=lambda r: r.get("deduction_priority", 0)):
            edit = edits.get(row["requirement_id"])
            raw = edit.amount if edit and edit.amount is not None else row["requested"]
            requested = quantity(raw) if raw is not None else None
            effect = {"requirement_id": row["requirement_id"], "food_id": row["food_id"],
                      "food": row["food"], "unit": row["unit"], "requested": str(requested) if requested is not None else None,
                      "actual": "0", "changes": [], "reason": "", "note": edit.note if edit else "",
                      "proposed_text": edit.proposed_text if edit else "", "choice_id": row["choice_id"],
                      "estimate_accepted": bool(edit and edit.accept_estimate), "estimated": row["estimated"],
                      "options": row["options"]}
            effects.append(effect)
            if not payload.deduct:
                effect["reason"] = "Recorded without deduction"
                continue
            if not row["included"] or row["default_skip"] or (edit and edit.skip):
                effect["reason"] = "Omitted or unresolved"
                continue
            if row["estimated"] and not (trust or (edit and edit.accept_estimate)):
                effect["reason"] = "Estimate not approved"
                continue
            if not requested or not row["unit"]:
                effect["reason"] = "No measurable quantity"
                continue
            food = row["food_id"]
            mode, _, _ = stock.setting(c, actor["household_id"], food)
            if mode != "quantity":
                effect["reason"] = "Stock is not quantity tracked"
                continue
            remaining = requested
            unapproved_current = False
            for resource in row.get("deduction_resources", []):
                key = resource["key"]
                factor = Fraction(resource["factor"])
                if factor <= 0 or key[0] != food:
                    continue
                balance = one(c, """SELECT * FROM stock_balances WHERE household_id=:h AND food_id=:f
                    AND unit=:u AND state=:s AND basis=:b""", h=actor["household_id"], f=food,
                    u=key[1], s=key[2], b=key[3])
                if not balance or balance["stale"]:
                    continue
                if balance["estimated"] and not (trust or (edit and edit.accept_estimate)):
                    unapproved_current = True
                    continue
                before = Fraction(balance["value"])
                amount = min(before, remaining / factor)
                if amount <= 0:
                    continue
                changed = stock.change(c, actor, stock.Change(operation_id=payload.operation_id, food_id=food,
                    action="remove", expected_version=balance["version"], amount=str(amount), unit=key[1],
                    state=key[2], basis=key[3], estimated=bool(row["estimated"] or resource.get("estimated")),
                    reason="Cook " + record_id))
                effect["changes"].append({"id": changed["id"], "unit": key[1], "before": str(before),
                                          "after": changed["value"], "amount": str(amount), "estimated": changed["estimated"],
                                          "conversion": resource.get("conversion"), "factor": resource["factor"]})
                remaining -= amount * factor
                if not remaining:
                    break
            effect["actual"] = str(requested - remaining)
            effect["reason"] = ("Current stock is estimated; approval required" if remaining and unapproved_current else
                                "Current stock limited deduction" if remaining else "Deducted")
        result = {"id": record_id, "review_id": payload.review_id, "recipe_id": review["recipe_id"],
                  "revision_id": review["revision_id"], "effects": effects, "discrepancies": payload.discrepancies,
                  "retained": payload.retained, "rating": payload.rating, "feedback": payload.feedback,
                  "plan": snapshot["plan"]}
        execute(c, """INSERT INTO cook_records(id,review_id,actor_id,household_id,recipe_id,revision_id,created_at,result)
            VALUES (:id,:review,:actor,:h,:recipe,:revision,:time,:result)""", id=record_id,
            review=payload.review_id, actor=actor["id"], h=actor["household_id"], recipe=review["recipe_id"],
            revision=review["revision_id"], time=datetime.now(timezone.utc).isoformat(), result=encode(result))
        req_by_id = {r["id"]: r for r in snapshot["plan"].get("requirements", [])}
        for effect in effects:
            row = by_id[effect["requirement_id"]]
            available = list(dict.fromkeys(o["food_id"] for o in row["options"] if o["available"] and o["food_id"]))
            known = any(o["status"] in ("sufficient", "short", "out", "low", "available", "always") for o in row["options"])
            selection = snapshot["plan"]["selections"].get(row["requirement_id"], {})
            choices = req_by_id.get(row["requirement_id"], {}).get("choices") or []
            default_choice_id = choices[0]["id"] if choices else None
            suggestion = next(
                (o["food_id"] for o in row["options"] if o.get("choice_id") == default_choice_id and o.get("food_id")),
                row["food_id"],
            )
            edit = edits.get(row["requirement_id"])
            deliberate = bool(not payload.deduct or selection.get("explicit") or (edit and (edit.accept_estimate or
                edit.skip != row["default_skip"] or edit.note or edit.proposed_text or
                (edit.amount is not None and (row["requested"] is None or
                 Fraction(edit.amount) != Fraction(row["requested"]))))))
            record(c, payload.operation_id, "cook.consume." + row["requirement_id"], Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="cook.consume", source=review["recipe_id"], revision=review["revision_id"],
                suggestion=suggestion, alternatives=available if known else None, result=encode(effect),
                choice="deliberate" if deliberate else "passive"))
        record(c, payload.operation_id, "cook.complete", Observation(actor_id=actor["id"],
            household_id=actor["household_id"], time=datetime.now(timezone.utc), action="cook.complete",
            source=review["recipe_id"], revision=review["revision_id"], result=encode(result), choice="deliberate"))
        cook_plan.remember(c, actor, payload.operation_id, digest, review["recipe_id"], result)
        return result


def history(c, actor, recipe_id):
    cook_plan.read_recipe(c, actor, recipe_id)
    return [json.loads(r["result"]) for r in execute(c, """SELECT result FROM cook_records
        WHERE household_id=:h AND recipe_id=:recipe ORDER BY created_at DESC""",
        h=actor["household_id"], recipe=recipe_id).mappings()]


def proposal(c, actor, cook_id):
    row = one(c, """SELECT r.*, v.document AS original FROM cook_records r
        JOIN revisions v ON v.id=r.revision_id WHERE r.id=:id AND r.household_id=:h""",
        id=cook_id, h=actor["household_id"])
    if not row:
        raise HTTPException(404, "Cook not found")
    current = cook_plan.read_recipe(c, actor, row["recipe_id"])
    if current.get("archived"):
        raise HTTPException(409, "Restore the recipe before proposing a revision")
    document = current["document"]
    original = json.loads(row["original"])
    review = one(c, "SELECT snapshot FROM cook_reviews WHERE id=:id", id=row["review_id"])
    lines = {r["requirement_id"]: r["line_id"] for r in json.loads(review["snapshot"])["review"]["rows"]}
    original_lines = {line["id"]: line for line in original["ingredients"]}
    effects = json.loads(row["result"])
    for effect in effects["effects"]:
        text = effect.get("proposed_text", "").strip()
        line_id = lines.get(effect["requirement_id"])
        for line in document["ingredients"]:
            if text and line["id"] == line_id and line.get("text") == original_lines.get(line_id, {}).get("text"):
                line["text"] = text
                line["interpretation"] = None
                line["unresolved"] = True
    reason = ("Cook feedback: " + (effects.get("feedback") or effects.get("discrepancies") or "review actual corrections"))[:500]
    return {"document": document, "reason": reason, "base_revision": current["revision_id"]}


def cancel(engine, actor, review_id):
    """Discard an uncompleted preview without affecting a completed cook."""
    with write_transaction(engine) as c:
        review = one(c, "SELECT id FROM cook_reviews WHERE id=:id AND actor_id=:actor AND household_id=:h",
                     id=review_id, actor=actor["id"], h=actor["household_id"])
        if not review:
            return {"cancelled": True}
        if one(c, "SELECT id FROM cook_records WHERE review_id=:id", id=review_id):
            raise HTTPException(409, "This cook has already been recorded")
        execute(c, """UPDATE operations SET response=:cancelled WHERE actor_id=:actor
            AND json_extract(response,'$.id')=:id AND json_extract(response,'$.plan_version') IS NOT NULL""",
                cancelled=encode({"_cancelled_review": True}), actor=actor["id"], id=review_id)
        execute(c, "DELETE FROM cook_reviews WHERE id=:id", id=review_id)
        return {"cancelled": True}


def pending(c, actor, recipe_id):
    cook_plan.read_recipe(c, actor, recipe_id)
    rows = execute(c, """SELECT snapshot FROM cook_reviews r WHERE r.recipe_id=:recipe
        AND r.actor_id=:actor AND r.household_id=:h
        AND NOT EXISTS (SELECT 1 FROM cook_records c WHERE c.review_id=r.id) ORDER BY r.rowid DESC""",
        recipe=recipe_id, actor=actor["id"], h=actor["household_id"]).mappings()
    return [json.loads(row["snapshot"])["review"] for row in rows]

