"""Pinned cook reviews and atomic, retry-safe stock deductions."""
from collections import defaultdict
from datetime import datetime, timezone
from fractions import Fraction
import json

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import catalog, cook_plan, draw_down, food_redirects, food_uses, meal_deductions, operations, stock, stock_check
from platform_app.database import one, write_transaction
from platform_app.food_uses import IMMUTABLE, PINNED, Pick, Use, reading
from platform_app.ingredient_models import requirements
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
            if line.row["remainder"] or draw_down.recordable(line.row["requested"], str(Fraction(line.row["requested"]) / Fraction(source["factor"]))):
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
        if "reviewed_supply" in use:
            for supply, sign in ((use["reviewed_supply"], -1), (use["supply"], 1)):
                for key, amount in _parts(supply, "set_aside"):
                    held[key] += sign * amount
    return held


def _parts(supply, *names):
    """Each balance that a linked use draws on or holds, with the amount."""
    return [(draw_down.BalanceKey(supply["food"]["id"], part["unit"], part["state"], part["basis"]), Fraction(part["amount"]))
            for name in names for part in supply[name]]


def _live(row):
    """The snapshot of a saved review, with the lines that a split of their food checked again.

    What was reviewed stays in the snapshot, so read a review through here before its food matters.
    """
    snapshot = json.loads(row["snapshot"])
    again = json.loads(row["checked_again"] or "{}")
    plan, reviewed = snapshot["plan"], snapshot["review"]
    raw = [again.get(line["requirement_id"], {"row": line})["row"] for line in reviewed["rows"] if not line.get("prepared")]
    prepared = [line for line in reviewed["rows"] if line.get("prepared")]
    for use in plan["uses"]:
        if found := again.get(food_uses.use_line(use["path"])):
            use["reviewed_supply"], use["supply"] = use["supply"], found["supply"]
            plan["prepared_stock"] += found["estimated"]
    if any("reviewed_supply" in use for use in plan["uses"]):
        prepared, reviewed["not_taken"] = _prepared(reviewed["recipe_id"], plan)
    reviewed["rows"] = [*prepared, *raw]
    return snapshot


def check_again(c, household, foods, answers):
    """Check each line about one of these foods again, in every review that is not recorded yet.

    Two foods that were one had one stock and the same measurements. `answers` has the food of each line that a
    split asked about, by review and line. The amounts of the recipe and what the cook chose stay as reviewed.
    A line can be checked again by one split after another. Each starts from what was reviewed and from the food
    that the earlier answers gave the ingredient, which is kept as `asks`.
    """
    redirects = food_redirects.saved(c, household)
    for review in execute(c, """SELECT r.*, v.document FROM cook_reviews r JOIN revisions v ON v.id=r.revision_id
            WHERE r.household_id=:h AND NOT EXISTS (SELECT 1 FROM cook_records k WHERE k.review_id=r.id)""", h=household).mappings().all():
        named, live = answers.get(review["id"], {}), _live(review)
        plan, earlier, again = live["plan"], json.loads(review["checked_again"] or "{}"), {}

        def meant(line, food):
            return named.get(line) or food_redirects.resolve(redirects, food)

        for use in plan["uses"]:
            line, food = food_uses.use_line(use["path"]), use["supply"]["food"]
            if food and meant(line, food["id"]) in foods:
                use["supply"] = meal_deductions.supplied_by(
                    c, household, use.get("reviewed_supply", use["supply"]), meant(line, food["id"]))
                again[line] = {"supply": use["supply"], "estimated": [
                    {**key._asdict(), "estimated": True, "held": "0"} for key, _ in _parts(use["supply"], "shares")
                    if (stock.balance(c, household, *key) or {}).get("estimated")]}
        lines = {row["requirement_id"]: (row, row["food_id"] and meant(row["requirement_id"], row["food_id"]))
                 for row in live["review"]["rows"] if not row.get("prepared")}
        if any(food in foods for _, food in lines.values()):
            document, asks = json.loads(review["document"]), {}
            for _, requirement in requirements(document):
                line = requirement["id"]
                for choice in requirement["choices"]:
                    # Only the alternative that was reviewed. An author's other one may have no food.
                    if line in lines and choice["id"] == lines[line][0]["choice_id"] and choice.get("food_id"):
                        asked = earlier.get(line, {}).get("asks", choice["food_id"])
                        if line in named and food_redirects.resolve(redirects, asked) in foods:
                            asked = named[line]
                        choice["food_id"] = asks[line] = asked
            actor = {"id": review["actor_id"], "household_id": household}
            for row in _checked(c, actor, document, plan, lines):
                line = row["requirement_id"]
                if lines[line][1] in foods:
                    again[line] = {"row": row, **({"asks": asks[line]} if line in asks else {})}
        if again:
            execute(c, "UPDATE cook_reviews SET checked_again=:again WHERE id=:id", id=review["id"],
                    again=encode({**earlier, **again}))


def _checked(c, actor, document, plan, lines):
    """The rows of these lines from the stock there is now, each with the alternative and food it was planned with."""
    chosen = []
    for line in plan["requirements"]:
        if line["id"] in lines:
            row, food = lines[line["id"]]
            called = {"food": catalog.visible(c, "foods", food, actor["household_id"])["name"]} if food else {}
            chosen.append({**line, **called, "selection": {**line["selection"], "choice_id": row["choice_id"], "explicit": True,
                                                 "stock_food_id": None if line["selection"]["substitute"] else food}})
    reserved, redirects = defaultdict(Fraction), food_redirects.saved(c, actor["household_id"])
    for use in plan["uses"]:
        for key, amount in _parts(use["supply"], "shares", "set_aside"):
            reserved[key._replace(food_id=food_redirects.resolve(redirects, key.food_id))] += amount
    _, checked = stock_check.check_parts(
        c, actor, [stock_check.Part(document, {"requirements": chosen, "unresolved": []}, settled=True)], reserved)
    return draw_down.proposed(checked["rows"])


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
        snapshot, live = json.loads(review["snapshot"]), _live(review)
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
    rows = execute(c, """SELECT id,snapshot,checked_again FROM cook_reviews r WHERE r.recipe_id=:recipe
        AND r.actor_id=:actor AND r.household_id=:h
        AND NOT EXISTS (SELECT 1 FROM cook_records c WHERE c.review_id=r.id) ORDER BY r.rowid DESC""",
        recipe=recipe_id, actor=actor["id"], h=actor["household_id"]).mappings()
    return [_live(row)["review"] for row in rows]


def _picks(snapshot, revision):
    """What recording a review will take from stock."""
    rows = snapshot["review"]["rows"]
    picks = [Pick(row["food_id"], revision, row["requirement_id"], row["choice_id"], at=(None, row["requirement_id"]))
             for row in rows if row["food_id"] and not row.get("prepared")]
    # A review from before prepared rows takes nothing for a linked use.
    return picks + (meal_deductions.prepared_picks(snapshot["plan"]) if "not_taken" in snapshot["review"] else [])


def naming(c, household, wanted):
    """Every cook review and cook record that names a wanted food. Until it is recorded, a review is its author's alone."""
    rows = execute(c, """SELECT r.id,r.actor_id,r.revision_id,r.snapshot,r.checked_again,k.id AS record_id,k.result,json_extract(v.document,'$.title') AS title
        FROM cook_reviews r JOIN revisions v ON v.id=r.revision_id LEFT JOIN cook_records k ON k.review_id=r.id
        WHERE r.household_id=:h ORDER BY r.rowid DESC""", h=household).mappings().all()
    for row, uses in reading(rows, wanted, "snapshot", "checked_again"):
        recorded = row["record_id"] is not None
        yield Use("cook_review", IMMUTABLE if recorded else PINNED, row["id"], row["title"], content=[row["snapshot"], row["checked_again"]],
                  uses=uses, owner=None if recorded else row["actor_id"],
                  picks=[] if recorded else _picks(_live(row), row["revision_id"]))
    for row, uses in reading(rows, wanted, "result"):
        yield Use("cook_record", IMMUTABLE, row["record_id"], row["title"], content=row["result"], uses=uses)
