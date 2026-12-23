"""Pinned cook reviews and atomic, retry-safe stock deductions."""
from collections import defaultdict
from datetime import datetime, timezone
from fractions import Fraction
import json

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import cook_plan, draw_down, food_redirects, food_uses, meal_deductions, operations, split_answers, stock_check
from platform_app.database import one, write_transaction
from platform_app.food_uses import IMMUTABLE, PINNED, Pick, Use, reading
from platform_app.measurement_evidence import every_entry
from platform_app.measurements import trusted_estimates
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse
from platform_app.stale import stale_edit


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Review(Strict):
    operation_id: str = Field(min_length=1, max_length=128)
    version: int = Field(ge=0)
    base_revision: str = Field(min_length=1, max_length=128)
    choices: dict[str, tuple[str, str | None]] = Field(default_factory=dict, max_length=15000)


class Complete(Strict):
    operation_id: str = Field(min_length=1, max_length=128)
    review_id: str = Field(min_length=1, max_length=128)
    deduct: bool = True
    edits: list[draw_down.Edit] = Field(default_factory=list, max_length=15000)
    discrepancies: str = Field(default="", max_length=2000)
    retained: str = Field(default="", max_length=2000)
    rating: int | None = Field(default=None, ge=1, le=5)
    feedback: str = Field(default="", max_length=4000)


def _prepared(recipe_id, plan):
    """The prepared portions a plan takes from stock, as rows of a review, and the portions that take nothing.

    What a linked use takes is decided once, in `meal_deductions`, for a meal and for a single recipe.
    """
    uses = {tuple(use["path"]): use for use in plan["uses"]}
    batches = {batch["batch_id"]: batch for batch in plan["batches"]}
    estimated = {_balance(shown) for shown in plan["prepared_stock"] if shown["estimated"]}

    def named(path):
        """The linked recipe as the plan names it, below the ones that lead to it."""
        steps = (uses[path[:depth]] for depth in range(1, len(path) + 1))
        return {"recipe": " › ".join(step["title"] or step["label"] for step in steps), "original": uses[path]["label"]}

    rows, not_taken = [], []
    dish = {"dish_id": recipe_id, "uses": plan["uses"], "batches": plan["batches"]}
    for line in meal_deductions.prepared_lines(dish):
        reason = line.reason
        if line.row:
            source, = line.row["deduction_resources"]
            if draw_down.recordable(line.row["requested"], str(Fraction(line.row["requested"]) / Fraction(source["factor"]))):
                rows.append({**line.row, **named(line.path), "prepared": True, "explicit": line.explicit,
                             "deduction_priority": -1,
                             "estimated_stock": draw_down.BalanceKey(*source["key"]) in estimated})
                continue
            reason = meal_deductions.TOO_PRECISE
        not_taken.append({**named(line.path), "food": line.view["food"], "unit": line.view["unit"],
                          "requested": line.view["requested"], "reason": reason})
    for _, use in meal_deductions.fresh_uses(dish):
        supply, batch = use["supply"], batches[use["batch_id"]]
        not_taken.append({
            **named(tuple(use["path"])), "food": supply["food"]["name"] if supply["food"] else use["label"],
            "unit": supply["unit"], "requested": supply["made"],
            "reason": f"Planned to use it from the {batch['title']} batch, whose ingredients are not taken either"})
    return rows, not_taken


def _balance(shown):
    """The balance that one entry of a plan's `prepared_stock` describes."""
    return draw_down.BalanceKey(shown["food_id"], shown["unit"], shown["state"], shown["basis"])


def _held(snapshot):
    """What the plan keeps for linked uses beyond their portions, which no ingredient line may use.

    A review from before prepared rows deducts as it did then.
    """
    if "not_taken" not in snapshot["review"]:
        return {}
    held = defaultdict(Fraction)
    for shown in snapshot["plan"]["prepared_stock"]:
        held[_balance(shown)] += Fraction(shown["held"])
    for use in snapshot["plan"]["uses"]:
        supply = use["supply"]
        for part in supply["set_aside"] if "reviewed_food_id" in supply else ():
            kept = draw_down.BalanceKey(supply["reviewed_food_id"], part["unit"], part["state"], part["basis"])
            held[kept] -= Fraction(part["amount"])
            held[kept._replace(food_id=supply["food"]["id"])] += Fraction(part["amount"])
    return held


def _live(c, household, identity, stored):
    """The snapshot of a review, where a line that a split of its food assigned names that food.

    What is stored never changes, so read a review through here before its food matters.
    """
    snapshot = json.loads(stored)
    assigned = split_answers.of_lines(c, household, "cook_review", identity)
    if assigned:
        meal_deductions.assign_uses(assigned, None, snapshot["plan"]["uses"])
        dish = {"dish_id": snapshot["review"]["recipe_id"], **{name: snapshot["plan"][name] for name in ("uses", "batches")}}
        # A prepared row is about a linked use, and there is one for each balance that the use takes from.
        use_of = {line.view["line_id"]: food_uses.use_line(line.path) for line in meal_deductions.prepared_lines(dish)}
        others = _measured_for_others(c, household)
        for row in snapshot["review"]["rows"]:
            place = None, use_of.get(row["requirement_id"], row["requirement_id"])
            if place in assigned:
                _assign(row, assigned, place, others(assigned.last(place).food))
    return snapshot


def _measured_for_others(c, household):
    """Finds the measurements that are about any food but this one, or that a split left with none."""
    redirects = food_redirects.saved(c, household)
    entries = [entry for entry in every_entry(c, {"household_id": household}) if entry.get("food_id")]
    return lambda food: {entry["id"] for entry in entries if entry.get("unassigned") or (
        food_redirects.resolve(redirects, entry["food_id"]) != food_redirects.resolve(redirects, food))}


def _assign(row, assigned, place, others):
    """Take a reviewed row from the food that it was assigned to, out of the same balances of that food.

    An amount that was worked out with a measurement of the other food says nothing about this one, so it is unknown.
    """
    answer, former = assigned.last(place), row["food_id"]
    meal_deductions.rename(row, answer)
    measured = {each["id"] for source in row["deduction_resources"] for each in (source["conversion"] or {}).get("evidence", ())}
    if measured & others:
        row.update(status="unknown", unit=None, needed=None, requested=None, allocated=None, shortfall=None, shortfall_min=None,
                   default_skip=True, deduction_resources=[])
        return
    if assigned.food(place, former) == answer.food:
        for source in row["deduction_resources"]:
            source["key"][0] = answer.food
    else:  # Another food was planned, in balances of its own.
        row["deduction_resources"] = draw_down.stored_sources([{
            "key": (answer.food, row["unit"], "", ""), "factor": 1, "conversion": None, "estimated": False}]) if row["unit"] else []


def review(engine, actor, recipe_id, payload):
    def change(c):
        opened = cook_plan.open_plan(c, actor, recipe_id, before="starting a new cook review",
                                     version=payload.version, base_revision=payload.base_revision)
        plan = opened.show()
        actual = {r["requirement_id"]: (r["choice_id"], r["food_id"]) for r in plan["stock_check"]["rows"]}
        asked = {requirement: (choice, food and food_redirects.resolve(opened.redirects, food))
                 for requirement, (choice, food) in payload.choices.items()}
        if actual != asked:
            raise stale_edit("cooking_plan_changed", "Cooking choices changed. Reload the plan before reviewing.",
                             version=plan["version"])
        identity = uid()
        prepared, not_taken = _prepared(recipe_id, plan)
        result = {"trusted_estimates": trusted_estimates(c, actor["household_id"])["enabled"],
                  "id": identity, "recipe_id": recipe_id, "revision_id": plan["revision_id"],
                  "plan_version": plan["version"], "rows": [*prepared, *draw_down.proposed(plan["stock_check"]["rows"])],
                  "not_taken": not_taken, "expansion": plan["expansion"], "unresolved": plan["unresolved"]}
        execute(c, """INSERT INTO cook_reviews(id,actor_id,household_id,recipe_id,revision_id,snapshot)
            VALUES (:id,:actor,:household,:recipe,:revision,:snapshot)""",
            id=identity, actor=actor["id"], household=actor["household_id"], recipe=recipe_id,
            revision=plan["revision_id"], snapshot=encode({"plan": plan, "review": result}))
        return result

    return operations.run(engine, actor, payload.operation_id, "cook.review",
                          operations.sent(payload, recipe_id=recipe_id), change,
                          about=lambda reply: [recipe_id, reply["id"]])


def complete(engine, actor, payload):
    def change(c):
        review = one(c, "SELECT * FROM cook_reviews WHERE id=:id AND actor_id=:actor AND household_id=:h",
                     id=payload.review_id, actor=actor["id"], h=actor["household_id"])
        if not review:
            raise HTTPException(404, "Cook review not found")
        if one(c, "SELECT id FROM cook_records WHERE review_id=:id", id=payload.review_id):
            raise refuse(409, "already_closed", "This cook review has already been recorded")
        snapshot, live = json.loads(review["snapshot"]), _live(c, actor["household_id"], review["id"], review["snapshot"])
        rows = live["review"]["rows"]
        record_id = uid()
        effects = draw_down.take(c, actor, rows, payload.edits, operation_id=payload.operation_id,
                                 reason="Cook " + record_id, deduct=payload.deduct, held=_held(live))
        by_id = {r["requirement_id"]: r for r in rows}
        edits = {e.requirement_id: e for e in payload.edits}
        for effect in effects:
            row, edit = by_id[effect["requirement_id"]], edits.get(effect["requirement_id"])
            if row.get("prepared"):
                effect.update({name: row[name] for name in ("prepared", "recipe", "original")})
                if payload.deduct and edit and edit.skip:
                    effect["reason"] = "Skipped by the cook"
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
            selection = snapshot["plan"]["selections"].get(row["requirement_id"], {})
            choices = req_by_id.get(row["requirement_id"], {}).get("choices") or []
            default_choice_id = choices[0]["id"] if choices else None
            suggestion = next(
                (o["food_id"] for o in row["options"] if o.get("choice_id") == default_choice_id and o.get("food_id")),
                row["food_id"],
            )
            edit = edits.get(row["requirement_id"])
            explicit = row["explicit"] if row.get("prepared") else selection.get("explicit")
            deliberate = bool(not payload.deduct or explicit or draw_down.edited(row, edit))
            record(c, payload.operation_id, "cook.consume." + row["requirement_id"], Observation(
                actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
                action="cook.consume", source=review["recipe_id"], revision=review["revision_id"],
                suggestion=suggestion, alternatives=stock_check.available(row, "food_id") if stock_check.availability_known(row) else None, result=encode(effect),
                choice="deliberate" if deliberate else "passive"))
        record(c, payload.operation_id, "cook.complete", Observation(actor_id=actor["id"],
            household_id=actor["household_id"], time=datetime.now(timezone.utc), action="cook.complete",
            source=review["recipe_id"], revision=review["revision_id"], result=encode(result), choice="deliberate"))
        return result

    return operations.run(engine, actor, payload.operation_id, "cook.complete",
                          operations.sent(payload), change, about=lambda reply: cook_plan.recipes_in(reply["recipe_id"], reply["plan"]))


def history(c, actor, recipe_id):
    read_recipe(c, actor, recipe_id)
    return [json.loads(r["result"]) for r in execute(c, """SELECT result FROM cook_records
        WHERE household_id=:h AND recipe_id=:recipe ORDER BY created_at DESC""",
        h=actor["household_id"], recipe=recipe_id).mappings()]


def proposal(c, actor, cook_id):
    row = one(c, """SELECT r.*, v.document AS original FROM cook_records r
        JOIN revisions v ON v.id=r.revision_id WHERE r.id=:id AND r.household_id=:h""",
        id=cook_id, h=actor["household_id"])
    if not row:
        raise HTTPException(404, "Cook record not found")
    current = read_recipe(c, actor, row["recipe_id"])
    if current.get("archived"):
        raise refuse(409, "recipe_archived", "Unarchive the recipe before proposing a revision")
    document = current["document"]
    original = json.loads(row["original"])
    review = one(c, "SELECT snapshot FROM cook_reviews WHERE id=:id", id=row["review_id"])
    # A prepared portion comes from another recipe, so it has no line here to reword.
    lines = {r["requirement_id"]: r["ingredient_id"] for r in json.loads(review["snapshot"])["review"]["rows"]
             if not r.get("prepared")}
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
            raise refuse(409, "already_closed", "This cook review has already been recorded")
        operations.forget(c, review_id, "This cook review was cancelled")
        execute(c, "DELETE FROM cook_reviews WHERE id=:id", id=review_id)
        return {"cancelled": True}


def pending(c, actor, recipe_id):
    read_recipe(c, actor, recipe_id)
    rows = execute(c, """SELECT id,snapshot FROM cook_reviews r WHERE r.recipe_id=:recipe
        AND r.actor_id=:actor AND r.household_id=:h
        AND NOT EXISTS (SELECT 1 FROM cook_records c WHERE c.review_id=r.id) ORDER BY r.rowid DESC""",
        recipe=recipe_id, actor=actor["id"], h=actor["household_id"]).mappings()
    return [_live(c, actor["household_id"], row["id"], row["snapshot"])["review"] for row in rows.all()]


def _picks(snapshot, revision):
    """What recording a review will take from stock."""
    rows = snapshot["review"]["rows"]
    picks = [Pick(row["food_id"], revision, row["requirement_id"], row["choice_id"], at=(None, row["requirement_id"]))
             for row in rows if row["food_id"] and not row.get("prepared")]
    return picks + (meal_deductions.prepared_picks(snapshot["plan"]) if any(row.get("prepared") for row in rows) else [])


def naming(c, household, wanted):
    """Every cook review and cook record that names a wanted food. Until it is recorded, a review is its author's alone."""
    rows = execute(c, """SELECT r.id,r.actor_id,r.revision_id,r.snapshot,k.id AS record_id,k.result,json_extract(v.document,'$.title') AS title
        FROM cook_reviews r JOIN revisions v ON v.id=r.revision_id LEFT JOIN cook_records k ON k.review_id=r.id
        WHERE r.household_id=:h ORDER BY r.rowid DESC""", h=household).mappings().all()
    for row, uses in reading(rows, wanted, "snapshot"):
        recorded = row["record_id"] is not None
        yield Use("cook_review", IMMUTABLE if recorded else PINNED, row["id"], row["title"], content=row["snapshot"],
                  uses=uses, owner=None if recorded else row["actor_id"],
                  picks=[] if recorded else _picks(_live(c, household, row["id"], row["snapshot"]), row["revision_id"]))
    for row, uses in reading(rows, wanted, "result"):
        yield Use("cook_record", IMMUTABLE, row["record_id"], row["title"], content=row["result"], uses=uses)
