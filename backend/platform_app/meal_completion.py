"""Review what a cook session takes from stock, then record it, in one go or part by part.

A review names the dishes and batches to record. It saves what recording them would take from stock
and changes none of it. Completing works that out again and refuses if any line would come out
differently, so a cook never records deductions they have not seen. Each part is recorded once, and
the last one closes the cook session. Recording also takes the answers of `cook_answers`. The deductions, credits, answers,
record and observations commit together. It starts from the review and not from a version of the cook session, so a timer
that rings costs nobody their answers.

A record never changes, and `cook_undo` needs all that it did to take it back. So it names every stock change, planned meal
and shopping item it made, and keeps what the cook sent as `answers`.
"""
from datetime import datetime, timezone
from fractions import Fraction
import json

from fastapi import HTTPException
from pydantic import Field

from platform_app import cook_answers, cook_sessions, draw_down, food_redirects, meal_deductions, meal_outputs, meals, operations
from platform_app.contracts import StrictModel
from platform_app.database import one, write_transaction
from platform_app.observations import Observation, record
from platform_app.food_uses import IMMUTABLE, PINNED, Use, reading
from platform_app.persistence import encode, execute, uid
from platform_app.recipes import read_recipe
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

NOT_DEDUCTED = "Recorded without deduction"
NOT_ANSWERED = {"rating": None, "note": None}


class Edit(StrictModel):
    """What the cook changed about one reviewed line."""

    scope_id: meals.Identity
    line_id: meals.Identity
    amount: str | None = Field(default=None, max_length=200)
    # Recording accepts every estimate that the review lists. False declines this one.
    accept_estimate: bool = Field(default=True, strict=True)
    skip: bool = Field(default=False, strict=True)
    note: str = Field(default="", max_length=1000)

    @property
    def key(self):
        return self.scope_id, self.line_id


class Review(cook_sessions.Change):
    # Every part that is not recorded yet, when left out.
    scope_ids: list[meals.Identity] | None = Field(default=None, min_length=1, max_length=1000)


class Complete(cook_answers.Answers, cook_sessions.Change):
    review_id: meals.Identity
    deduct: bool = Field(strict=True)
    edits: list[Edit] = Field(max_length=15000)
    outputs: list[meal_outputs.Output] = Field(default_factory=list, max_length=1000)


def review(engine, actor, identity, payload, clock):
    """Save what recording these parts would take now. It replaces this cook's earlier review."""
    def change(connection):
        row = cook_sessions.opened(connection, actor, identity, payload.version)
        snapshot = _snapshot(connection, actor, row)
        chosen = _chosen(snapshot, _recorded_scopes(connection, identity), payload.scope_ids)
        found = meal_deductions.lines(connection, actor, snapshot, chosen)
        outputs = {scope: meal_outputs.planned(connection, actor, batch)
                   for scope, batch in _batches(snapshot).items() if scope in chosen}
        shown = {"id": uid(), "cook_session_id": identity, "reviewed_by": actor["username"],
                 "reviewed_at": cook_sessions.moment(clock).isoformat(),
                 **_meal(connection, identity, snapshot, chosen, meal_deductions.propose(connection, actor, found), outputs)}
        used = {line.key: line.food_id for line in found}
        shown["foods"] = cook_answers.foods(connection, actor["household_id"], filter(None, (used[key] for key in _lines(shown))))
        redirects = food_redirects.saved(connection, actor["household_id"])
        for key, line in _lines(shown).items():
            line["food_id"] = used[key] and food_redirects.resolve(redirects, used[key])
        earlier = one(connection, "SELECT id FROM meal_cook_reviews WHERE cook_session_id=:session AND actor_id=:actor",
                      session=identity, actor=actor["id"])
        if earlier:
            cook_sessions.discard_review(connection, earlier["id"], "A newer cook review replaced this one")
        execute(connection, "INSERT INTO meal_cook_reviews VALUES (:id, :session, :actor, :review)",
                id=shown["id"], session=identity, actor=actor["id"], review=encode(shown))
        return shown
    return operations.run(engine, actor, payload.operation_id, "cook_session.review",
                          operations.sent(payload, cook_session_id=identity), change,
                          about=lambda shown: [*{pin["recipe_id"] for pin in shown["pins"]}, shown["id"]])


def _snapshot(connection, actor, row):
    return meal_deductions.as_assigned(connection, actor["household_id"], row["id"], json.loads(row["snapshot"]))


def _recorded_scopes(connection, identity):
    return {scope for made in cook_sessions.cook_records(connection, identity) for scope in made["scope_ids"]}


def _chosen(snapshot, recorded, asked):
    """The scopes to review, or a refusal of any that cannot be recorded."""
    known = {scope["scope_id"] for scope in snapshot["scopes"]}
    if asked is None:
        return known - recorded
    if len(set(asked)) != len(asked) or set(asked) - known:
        raise HTTPException(422, "Name each dish or batch of this cook session once")
    if recorded & set(asked):
        raise refuse(409, "wrong_state", "A part of this was already recorded. Review only what is left.",
                     scope_ids=sorted(recorded & set(asked)))
    return set(asked)


def _batches(snapshot):
    return {scope: batch for dish in snapshot["dishes"] for scope, batch in meal_deductions.batches_of(dish).items()}


def _meal(connection, identity, snapshot, chosen, shown, outputs):
    """The chosen dishes and batches, each with its lines, as a review and a record show them.

    `fresh` lists what a part uses straight from a batch of this meal, which takes nothing from stock.
    """
    fresh = meal_deductions.fresh(snapshot)
    # A record of one batch still says which dish it was for.
    dishes = {dish["dish_id"]: {"dish_title": dish["title"], "dish_number": number}
              for number, dish in enumerate(snapshot["dishes"], 1)}
    scales = {scope: part["scale"] for dish in snapshot["dishes"] for scope, part in
              ((dish["dish_id"], dish), *((batch["batch_id"], batch) for batch in dish["batches"]))}
    return {"meal_name": snapshot["meal"] and snapshot["meal"]["name"],
            "pins": cook_sessions.pinned(connection, identity),
            "scopes": [{**scope, **dishes[scope["dish_id"]], "scale": scales[scope["scope_id"]],
                        "lines": [line for (scope_id, _), line in shown.items() if scope_id == scope["scope_id"]],
                        "fresh": fresh.get(scope["scope_id"], []), "output": outputs.get(scope["scope_id"])}
                       for scope in snapshot["scopes"] if scope["scope_id"] in chosen],
            "warnings": [warning for warning in snapshot["warnings"]
                         if (warning["batch_id"] or warning["dish_id"]) in chosen],
            "expansion": snapshot["expansion"]}


def _lines(meal):
    return {(scope["scope_id"], line["line_id"]): line for scope in meal["scopes"] for line in scope["lines"]}


def pending(connection, actor, identity):
    """The reviews nobody has confirmed yet, latest first. The household shares them."""
    cook_sessions.stored(connection, actor, identity)
    return [json.loads(row) for row in execute(connection, """SELECT review FROM meal_cook_reviews
        WHERE cook_session_id=:id ORDER BY rowid DESC""", id=identity).scalars()]


def discard(engine, actor, identity, review_id):
    """Drop a review. Doing it twice is the same as once."""
    with write_transaction(engine) as connection:
        cook_sessions.open_now(connection, actor, identity)
        if one(connection, "SELECT id FROM meal_cook_reviews WHERE id=:id AND cook_session_id=:session",
               id=review_id, session=identity):
            cook_sessions.discard_review(connection, review_id, "This cook review was discarded")
        return {"cancelled": True}


def _checked(edits, reviewed):
    """The edits by line, or a refusal of one that does not fit the review."""
    found = {edit.key: edit for edit in edits}
    if len(found) != len(edits) or set(found) - set(reviewed):
        raise HTTPException(422, "Change each line of this cook review once")
    for key, edit in found.items():
        line = reviewed[key]
        if edit.amount is not None:
            draw_down.quantity(edit.amount, *([Fraction(line["requested"])] if line["requested"] else []))
        if line["available"] is None and (edit.amount is not None or edit.skip or _accepts(edit)):
            raise HTTPException(422, "Nothing can be taken from stock for this line")
    return found


def _accepts(edit):
    """Whether the cook accepted the estimate of this very line, and not only pressed Done."""
    return edit.accept_estimate and "accept_estimate" in edit.model_fields_set


def complete(engine, actor, identity, payload, clock):
    """Record the reviewed dishes and batches with the cook's answers in one go, or refuse and change nothing."""
    def change(connection):
        row, household = cook_sessions.open_now(connection, actor, identity), actor["household_id"]
        saved = one(connection, "SELECT review FROM meal_cook_reviews WHERE id=:id AND cook_session_id=:session",
                    id=payload.review_id, session=identity)
        if not saved:
            raise HTTPException(404, "This cook review was replaced or discarded. Review the meal again.")
        shown = json.loads(saved["review"])
        if "foods" not in shown:
            raise stale_edit("stock_changed", "This cook review is from before an update. Review the meal again.")
        reviewed, chosen = _lines(shown), {scope["scope_id"] for scope in shown["scopes"]}
        for line in reviewed.values():
            # It only tells the page which lines share stock. A merge that moves any shows in the amounts and changes.
            line.pop("food_id", None)
        edits = _checked(payload.edits, reviewed)
        snapshot, record_id = _snapshot(connection, actor, row), uid()
        batches = _batches(snapshot)
        outputs = meal_outputs.check(payload.outputs, {scope["scope_id"]: scope["output"] for scope in shown["scopes"]}, batches)
        finishes = len(_recorded_scopes(connection, identity) | chosen) == len(snapshot["scopes"])
        cook_answers.check(payload, shown, whole=bool(snapshot["meal"]) and finishes, kept=_kept_as(connection, household, outputs))
        meal_outputs.check_foods(connection, actor, outputs, batches)
        cook_answers.check_stock(connection, household, payload.ran_out, shown)
        found = meal_deductions.lines(connection, actor, snapshot, chosen)
        if payload.deduct:
            if meal_deductions.propose(connection, actor, found) != reviewed:
                raise stale_edit("stock_changed", "Stock changed since this review. Review the meal again.")
            taken = meal_deductions.deduct(connection, actor, found, reviewed, edits, operation_id=payload.operation_id,
                                           reason="Cook " + record_id)
        else:
            taken = {key: _untaken(line, edits.get(key)) for key, line in reviewed.items()}
        effects = {key: _recorded(line, edits.get(key), payload.deduct) for key, line in taken.items()}
        ran_out = cook_answers.run_out(connection, actor, payload.ran_out, shown, operation_id=payload.operation_id,
                                       reason="Ran out in cook " + record_id)
        # After every deduction, or a line of this record could take what was only now put away.
        kept = meal_outputs.keep(connection, actor, outputs, batches, operation_id=payload.operation_id,
                                 reason="Kept from cook " + record_id)
        now = cook_sessions.moment(clock)
        ran_out = cook_answers.shop(connection, actor, ran_out, payload.operation_id)
        leftovers = cook_answers.plan_leftovers(connection, actor, payload.leftovers, snapshot, cook_session_id=identity,
                                                operation_id=payload.operation_id)
        made = {"id": record_id, "cook_session_id": identity, "created_at": now.isoformat(),
                "recorded_by": actor["username"], "deducted": payload.deduct,
                **_meal(connection, identity, snapshot, chosen, effects, kept), "ran_out": ran_out, "leftovers": leftovers,
                "answers": _sent(payload)}
        said = cook_answers.of_scopes(payload)
        for scope in made["scopes"]:
            scope.update(said.get(scope["scope_id"], NOT_ANSWERED))
        execute(connection, "INSERT INTO meal_cook_records VALUES (:id, :session, :actor, :now, :result)",
                id=record_id, session=identity, actor=actor["id"], now=made["created_at"], result=encode(made))
        for scope in made["scopes"]:
            credit = scope["output"] and scope["output"]["credit"]
            execute(connection, "INSERT INTO meal_cook_scopes VALUES (:session, :scope, :record, :credit)",
                    session=identity, scope=scope["scope_id"], record=record_id,
                    credit=credit and credit["stock_change_id"])
        _observe(connection, actor, payload, made, found, _decided(edits, reviewed))
        if finishes:
            cook_sessions.close(connection, identity, "completed", now)
        else:
            drop_reviews(connection, identity, chosen, "A part of this cook review was recorded. Review what is left.")
            cook_sessions.advance(connection, identity, now)
        return identity, {"cook_record": made}
    return cook_sessions.write(engine, actor, payload, "cook_session.complete", change, cook_session_id=identity)


def _sent(payload):
    """The answers as sent, with an empty list for a kind that was left out.

    An edit that leaves `accept_estimate` out says less than one that has it, so nothing is filled in there.
    """
    named = {"operation_id", "version", "review_id"}
    return {**payload.model_dump(exclude=named), **payload.model_dump(exclude=named, exclude_unset=True)}


def _kept_as(connection, household, outputs):
    """The foods in use that batch output is kept as. A new one cannot have run out."""
    redirects = food_redirects.saved(connection, household)
    return {food_redirects.resolve(redirects, output.credit.food_id) for output in outputs.values()
            if output.credit and output.credit.food_id}


def drop_reviews(connection, identity, scopes, reason):
    """Discard every pending review of one of these parts, whoever made it."""
    for row in execute(connection, "SELECT id, review FROM meal_cook_reviews WHERE cook_session_id=:id",
                       id=identity).mappings().all():
        if scopes & {scope["scope_id"] for scope in json.loads(row["review"])["scopes"]}:
            cook_sessions.discard_review(connection, row["id"], reason)


def _untaken(line, edit):
    amount = line["requested"] if not edit or edit.amount is None else str(Fraction(edit.amount))
    return {**line, "requested": amount, "actual": "0", "changes": [], "unused": [],
            "reason": line["reason"] if line["available"] is None else NOT_DEDUCTED}


def _recorded(line, edit, deducted):
    """What a record keeps of a line. The stock it was reviewed against is in its changes."""
    kept = {name: value for name, value in line.items() if name not in ("available", "on_hand", "needs_approval", "taken")}
    accepted = line["needs_approval"] and deducted and not (edit and (edit.skip or not edit.accept_estimate))
    return {**kept, "note": edit.note if edit else "", "estimate_accepted": accepted}


def _decided(edits, reviewed):
    """The lines the cook changed or accepted an estimate of, not only sent back or accepted with Done.

    Leaving an estimate out is weak evidence. A screen can send that for each one nobody touched.
    """
    return {key for key, edit in edits.items() if edit.skip or edit.note
            or reviewed[key]["needs_approval"] and _accepts(edit)
            or edit.amount is not None and Fraction(edit.amount) != Fraction(reviewed[key]["requested"])}


def _observe(connection, actor, payload, made, found, decided):
    """One event per line, scoped by its dish or batch, one per split, answered dish and food that ran out, and one for the record.

    An observation outlives its recipe, so it says that there is a note and not which.
    """
    scopes = {scope["scope_id"]: scope for scope in made["scopes"]}
    effects = _lines(made)

    def event(key, source, revision, choice, **values):
        record(connection, payload.operation_id, key, Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action=key.split(":")[0], source=source, revision=revision, choice=choice, **values))

    for line in found:
        scope = scopes[line.scope_id]
        event("cook.consume:" + encode(line.key), scope["recipe_id"], scope["revision_id"],
              "deliberate" if not payload.deduct or line.explicit or line.key in decided else "passive",
              suggestion=line.suggestion, alternatives=line.alternatives, result=encode(effects[line.key]))
    for scope in made["scopes"]:
        if scope["output"]:
            event("cook.output:" + scope["scope_id"], scope["recipe_id"], scope["revision_id"], "deliberate",
                  result=encode(scope["output"]))
        if scope["rating"] or scope["note"]:
            event("cook.rated:" + scope["scope_id"], scope["recipe_id"], scope["revision_id"], "deliberate",
                  result=encode({"rating": scope["rating"], "has_note": bool(scope["note"])}))
    for food in made["ran_out"]:
        event("cook.ran_out:" + food["food_id"], food["food_id"], None, "deliberate", result=encode(food))
    event("cook.complete", made["cook_session_id"], None, "deliberate",
          result=encode({"cook_record_id": made["id"], "deducted": payload.deduct}))


def history(connection, actor, recipe_id=None, meal_id=None):
    """Every cook record of a meal that was not taken back, latest first, with what the cook said of each dish.

    With a recipe, only of meals that used it, linked or as a dish. With a saved meal, only of cooks of it.
    """
    if recipe_id is not None:
        read_recipe(connection, actor, recipe_id)
    if meal_id is not None:
        meals.stored(connection, actor, meal_id)
    rows = execute(connection, """SELECT r.id, r.cook_session_id, r.created_at, json_extract(r.result, '$.recorded_by') AS recorded_by,
            json_extract(r.result, '$.meal_name') AS meal_name, json_extract(r.result, '$.deducted') AS deducted,
            json_extract(s.snapshot, '$.scopes') AS scopes,
            (SELECT json_group_array(json_object('scope_id', json_extract(d.value, '$.scope_id'), 'recipe_id', json_extract(d.value, '$.recipe_id'),
                    'title', json_extract(d.value, '$.title'), 'rating', json_extract(d.value, '$.rating'), 'note', json_extract(d.value, '$.note')))
                FROM json_each(r.result, '$.scopes') d WHERE json_extract(d.value, '$.batch_id') IS NULL) AS dishes,
            (SELECT json_group_array(p.scope_id) FROM meal_cook_scopes p WHERE p.record_id = r.id) AS recorded
        FROM meal_cook_records r JOIN cook_sessions s ON s.id = r.cook_session_id
        WHERE s.household_id=:household AND r.id NOT IN (SELECT record_id FROM meal_cook_undos) AND (:meal IS NULL OR json_extract(s.snapshot, '$.meal.id') = :meal)
        AND (:recipe IS NULL OR EXISTS (
            SELECT 1 FROM cook_session_pins p WHERE p.cook_session_id = s.id AND p.recipe_id = :recipe))
        ORDER BY r.created_at DESC, r.rowid DESC""", household=actor["household_id"], recipe=recipe_id, meal=meal_id).mappings()

    def titles(row, batches):
        recorded = json.loads(row["recorded"])
        return [scope["title"] for scope in json.loads(row["scopes"])
                if bool(scope["batch_id"]) == batches and scope["scope_id"] in recorded]
    return [{**{name: row[name] for name in ("id", "cook_session_id", "created_at", "recorded_by", "meal_name")},
             "deducted": bool(row["deducted"]), "dish_titles": titles(row, False), "batch_titles": titles(row, True),
             "dishes": json.loads(row["dishes"]),
             "partial": len(json.loads(row["recorded"])) < len(json.loads(row["scopes"]))}
            for row in rows]


def read(connection, actor, record_id):
    row = one(connection, """SELECT r.result FROM meal_cook_records r JOIN cook_sessions s ON s.id = r.cook_session_id
        WHERE r.id=:id AND s.household_id=:household""", id=record_id, household=actor["household_id"])
    if not row:
        raise HTTPException(404, "Cook record not found")
    return json.loads(row["result"])


def uses(connection, recipe_id):
    """How many cook records and pending cook reviews of meals pin a recipe."""
    return tuple(execute(connection, f"""SELECT COUNT(*) FROM {table} WHERE cook_session_id IN (
        SELECT cook_session_id FROM cook_session_pins WHERE recipe_id=:recipe)""", recipe=recipe_id).scalar()
                 for table in ("meal_cook_records", "meal_cook_reviews"))


def naming(connection, household, wanted):
    """Every pending review and record of a meal that names a wanted food, and each credit for what was kept as one."""
    def title(made):
        return made["meal_name"] or ", ".join(scope["title"] for scope in made["scopes"])

    reviews = execute(connection, """SELECT r.id, r.review FROM meal_cook_reviews r JOIN cook_sessions s
        ON s.id = r.cook_session_id WHERE s.household_id=:household ORDER BY r.rowid DESC""", household=household).mappings()
    for row, uses in reading(reviews, wanted, "review"):
        yield Use("meal_cook_review", PINNED, row["id"], title(json.loads(row["review"])), content=row["review"], uses=uses)
    records = execute(connection, """SELECT r.id, r.result FROM meal_cook_records r JOIN cook_sessions s
        ON s.id = r.cook_session_id WHERE s.household_id=:household ORDER BY r.rowid DESC""", household=household).mappings()
    for row, uses in reading(records, wanted, "result"):
        yield Use("meal_cook_record", IMMUTABLE, row["id"], title(json.loads(row["result"])), content=row["result"], uses=uses)
    credits = execute(connection, """SELECT p.cook_session_id, p.scope_id, p.record_id, p.credit_change_id, c.food_id,
            r.result FROM meal_cook_scopes p JOIN stock_changes c ON c.id = p.credit_change_id
        JOIN meal_cook_records r ON r.id = p.record_id WHERE c.household_id=:household ORDER BY p.rowid DESC""",
                      household=household).mappings()
    for row in credits:
        if row["food_id"] in wanted:
            place = {"cook_session_id": row["cook_session_id"], "scope_id": row["scope_id"]}
            yield Use("leftover_credit", IMMUTABLE, place, title(json.loads(row["result"])),
                      content=[row["record_id"], row["credit_change_id"]],
                      uses=[{"field": "credit_change_id", "wording": None, "id": row["food_id"]}])
