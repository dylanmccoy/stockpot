"""Take a recorded meal back: its stock, the leftovers it planned and what it put on the list, all of it or nothing.

A cook record never changes and a cook session records each part once. So an undo marks the record in `meal_cook_undos` and
opens a copy of the cook, which can be finished again. The copy's snapshot names the undone record. Nothing else links the
two, and what the cook answered is read from that record each time.

The rules are those of taking back a purchase: `stock.protections` knows what happened to each balance since. Stock comes
back whole or not at all, but a leftover plan or list item that someone changed is theirs now. It stays, and the reply says so.
"""
from datetime import datetime, timezone
import json
from typing import Literal, get_args

from pydantic import Field

from platform_app import (catalog, cook_sessions, food_redirects, meal_completion, meal_deductions, planned_meals, shopping,
                          shopping_purchases, stock)
from platform_app.contracts import StrictModel
from platform_app.database import one
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute
from platform_app.refusals import refuse

# Why a cook cannot be taken back, apart from its stock.
PARTS = {"several_records": "This cook was recorded in more than one go", "partly_recorded": "Only a part of this cook was recorded"}
SINCE: dict[stock.Protection, str] = {**shopping_purchases.SINCE, "used": "Less {} is left than this cook added"}
# Why something that Done added stays.
KEPT: dict[tuple[str, str], str] = {
    ("planned_meal", "changed"): "Someone changed these leftovers since, so they stay planned",
    ("shopping_item", "bought"): "It was bought since, so it stays",
    ("shopping_item", "ran_out"): "It ran out in another cook since, so it stays on the list",
    ("shopping_item", "ticked"): "Someone ticked it since, so it stays on the list",
    ("shopping_item", "changed"): "Someone changed it since, so it stays on the list"}


class CookUndo(StrictModel):
    operation_id: str = Field(min_length=1, max_length=128)


class CookUndoPreview(StrictModel):
    """Nothing to send. The record is in the URL."""


def undo(engine, actor, record_id, payload, clock):
    """Put everything back and open the copy, or refuse and change nothing."""
    def change(connection):
        made, tracking = _standing(connection, actor, record_id), stock.tracking_preferences(connection, actor["household_id"])
        if found := _refusal(connection, actor, made, tracking):
            raise refuse(409, "undo_refused", found["reason"], problem=found["problem"], food=found["food"])
        session, now = cook_sessions.stored(connection, actor, made["cook_session_id"]), cook_sessions.moment(clock)
        uncounted = {entry["id"] for food in made.get("ran_out", []) for entry in food["stock_changes"] if entry.get("stale")}
        stock.take_back_all(connection, actor, payload.operation_id, _stock_changes(made), "Took back cook " + record_id, tracking, uncounted)
        plans, items, kept = _added(connection, actor, made)
        for plan in plans:
            planned_meals.take_off(connection, actor, payload.operation_id, plan, key="planned_meal.deleted:" + plan["id"])
        for item in items:
            shopping.take_off(connection, actor, item, payload.operation_id)
        execute(connection, "INSERT INTO meal_cook_undos VALUES (:record, :actor, :now)", record=record_id, actor=actor["id"], now=now.isoformat())
        snapshot = meal_deductions.as_assigned(connection, actor["household_id"], session["id"], json.loads(session["snapshot"]))
        copy = cook_sessions.reopen(connection, session, {**snapshot, "undone_record_id": record_id}, now)
        planned_meals.moved_cook(connection, actor, payload.operation_id, session["id"], copy)
        record(connection, payload.operation_id, "cook.undo", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc), action="cook.undo",
            source=session["id"], revision=None, choice="deliberate", result=encode({"cook_record_id": record_id, "cook_session_id": copy})))
        return copy, {"undone_record_id": record_id, "kept": kept,
                      "answers": _answers(connection, actor, cook_sessions.stored(connection, actor, copy))[0]}
    return cook_sessions.write(engine, actor, payload, "cook_record.undo", change, record_id=record_id)


def preview(connection, actor, record_id):
    """What the undo would refuse, or what it would leave. It writes nothing."""
    made = _standing(connection, actor, record_id)
    found = _refusal(connection, actor, made, stock.tracking_preferences(connection, actor["household_id"]))
    if found:
        return {**found, "kept": []}
    return {"problem": None, "reason": None, "food": None, "kept": _added(connection, actor, made)[2]}


def _standing(connection, actor, record_id):
    """The record, or a refusal of one that was already taken back."""
    made = meal_completion.read(connection, actor, record_id)
    if found := _undone(connection, made["cook_session_id"]):
        raise refuse(409, "already_closed", f"{found['undone_by']} already took this cook back.", cook_session_id=found["cook_session_id"])
    return made


def _undone(connection, cook_session_id):
    """Who took a cook back and when, with the copy that goes on from it, or None."""
    row = one(connection, """SELECT a.username AS undone_by, u.undone_at, (SELECT c.id FROM cook_sessions c
            WHERE c.household_id = s.household_id AND json_extract(c.snapshot, '$.undone_record_id') = u.record_id) AS cook_session_id
        FROM meal_cook_undos u JOIN users a ON a.id = u.undone_by JOIN meal_cook_records r ON r.id = u.record_id
        JOIN cook_sessions s ON s.id = r.cook_session_id WHERE s.id = :id""", id=cook_session_id)
    return row and dict(row)


def _stock_changes(made):
    """The stock changes of a record, in its order."""
    found = []
    for scope in made["scopes"]:
        found += [change["id"] for line in scope["lines"] for change in line["changes"]]
        if scope["output"] and scope["output"]["credit"]:
            found.append(scope["output"]["credit"]["stock_change_id"])
    return found + [change["id"] for food in made.get("ran_out", []) for change in food["stock_changes"]]


def _refusal(connection, actor, made, tracking):
    """The first thing that keeps a cook from being taken back, or None."""
    records = cook_sessions.cook_records(connection, made["cook_session_id"])
    parts = {scope["scope_id"] for scope in cook_sessions.snapshot(connection, actor, made["cook_session_id"])["scopes"]}
    if len(records) > 1 or parts != set(records[0]["scope_ids"]):
        problem = "several_records" if len(records) > 1 else "partly_recorded"
        return {"problem": problem, "reason": PARTS[problem] + ", so it cannot be taken back.", "food": None}
    foods = {}
    for (food, *_), problems in stock.protections(connection, actor["household_id"], _stock_changes(made), tracking).items():
        foods.setdefault(food, set()).update(problems)
    for food in foods.keys() & _ran_out_since(connection, actor["household_id"], made, tracking.redirects):
        foods[food].add("counted")
    for food, problems in foods.items():
        if problems:
            name = catalog.visible(connection, "foods", food, actor["household_id"])["name"]
            problem = min(problems, key=get_args(stock.Protection).index)
            return {"problem": problem, "reason": SINCE[problem].format(name) + ", so this cook cannot be taken back.",
                    "food": {"id": food, "name": name}}
    return None


def _ran_out_since(connection, household, made, redirects):
    """The foods in use that a later cook said ran out. One that read 0 or Out already has no stock change that tells."""
    return {food_redirects.resolve(redirects, food) for food in execute(connection, """SELECT json_extract(f.value, '$.food_id')
        FROM meal_cook_records r JOIN cook_sessions s ON s.id = r.cook_session_id, json_each(r.result, '$.ran_out') f
        WHERE s.household_id = :household AND r.id NOT IN (SELECT record_id FROM meal_cook_undos)
        AND (r.created_at, r.rowid) > (SELECT created_at, rowid FROM meal_cook_records WHERE id = :id)""",
        household=household, id=made["id"]).scalars()}


def _added(connection, actor, made):
    """The leftover plans and the list items that Done added and nobody changed since, and what is kept of the others."""
    plans = planned_meals.as_added(connection, actor, [each["planned_meal_id"] for each in made.get("leftovers", []) if each["planned_meal_id"]])
    redirects = food_redirects.saved(connection, actor["household_id"])
    needed = _ran_out_since(connection, actor["household_id"], made, redirects)
    stored = shopping.as_stored(connection, actor["household_id"], [food["shopping_item_id"] for food in made.get("ran_out", [])])
    items = [{**stored[food["shopping_item_id"]], "needed": food_redirects.resolve(redirects, food["food_id"]) in needed}
             for food in made.get("ran_out", []) if food["shopping_item_id"] in stored]

    def kept(kind, saved, name, problem):
        return {"kind": kind, "id": saved["id"], "name": name, "problem": problem, "reason": KEPT[kind, problem]}
    return ([plan for plan in plans if plan["untouched"]], [item for item in items if not _changed(item)], [
        *(kept("planned_meal", plan, plan["title"], "changed") for plan in plans if not plan["untouched"]),
        *(kept("shopping_item", item, item["name"], problem) for item in items if (problem := _changed(item)))])


def _changed(item) -> Literal["bought", "ticked", "changed", "ran_out"] | None:
    """Why a list item is no longer only of the cook that added it."""
    return ("bought" if item["received_at"] else "ticked" if item["ticked_at"] else "changed" if item["version"] != 1
            else "ran_out" if item["needed"] else None)


def of_session(connection, actor, cook_session_id):
    """What an undo adds to a cook session: the answers from before it in the copy, and in the undone one where that is.

    `asked` has what the recipe asks beside each amount that someone typed, because the undone record has only what they typed.
    """
    answers, asked = _answers(connection, actor, cook_sessions.stored(connection, actor, cook_session_id))
    return {"answers": answers, "asked": asked, "undone": _undone(connection, cook_session_id)}


def read_record(connection, actor, record_id):
    """A cook record as it was saved. One that was taken back says so."""
    made = meal_completion.read(connection, actor, record_id)
    found = _undone(connection, made["cook_session_id"])
    return {**made, "undone": found} if found else made


def _answers(connection, actor, session):
    """What the cook answered before the undo, for the parts of the copy that are not recorded, as Done takes it now, and
    what the recipe asks where they typed an amount.

    No answers for any other cook, for a closed one, and when the undone record is from before answers were kept.
    """
    snapshot = json.loads(session["snapshot"])
    if session["state"] != "active" or "undone_record_id" not in snapshot:
        return None, []
    made = meal_completion.read(connection, actor, snapshot["undone_record_id"])
    if "answers" not in made:
        return None, []
    said, household = made["answers"], actor["household_id"]
    left = {scope["scope_id"] for scope in snapshot["scopes"]} - cook_sessions.recorded(connection, session["id"])
    redirects = food_redirects.saved(connection, household)
    kept_as = {scope["scope_id"]: food_redirects.resolve(redirects, scope["output"]["credit"]["food_id"])
               for scope in made["scopes"] if scope["output"] and scope["output"]["credit"]}
    lines = {}
    if said["edits"] or said["ran_out"]:
        lines = {line.key: line for line in meal_deductions.lines(
            connection, actor, meal_deductions.as_assigned(connection, household, session["id"], snapshot), left)}
    used = {food_redirects.resolve(redirects, line.food_id) for line in lines.values() if line.food_id}
    outputs = [{**output, "credit": output.get("credit") and {"food_id": kept_as[output["scope_id"]]}}
               for output in said["outputs"] if output["scope_id"] in left]
    # A food that is kept cannot have run out. Two foods of the undone cook can be one by now.
    used -= {output["credit"]["food_id"] for output in outputs if output["credit"]}
    # Nor one that came in since, which the next Done would empty or list again. Of two that are one by now, either is enough.
    own = _stock_changes(made)
    came_in = {food_redirects.resolve(redirects, food) for food, emptied in zip(said["ran_out"], made["ran_out"])
               if stock.came_in_since(connection, household, food, made["created_at"], redirects, own)
               or shopping.bought_since(connection, household, redirects, food, made["created_at"], emptied["shopping_item_id"])}
    ran_out = dict.fromkeys(food_redirects.resolve(redirects, food) for food in said["ran_out"])
    # A leftover plan that stayed is not planned again.
    planned = {plan["id"] for plan in planned_meals.as_added(connection, actor, [each["planned_meal_id"] for each in made["leftovers"]])}
    edits = [_edit(edit, lines[key]) for edit in said["edits"] if (key := (edit["scope_id"], edit["line_id"])) in lines]
    asked = _asked(made, edits, lines)
    return {**said, "edits": edits,
            "outputs": outputs, "dishes": [dish for dish in said["dishes"] if dish["scope_id"] in left],
            "ran_out": [food for food in ran_out if food in used - came_in],
            "leftovers": [each for each, plan in zip(said["leftovers"], made["leftovers"])
                          if plan["planned_meal_id"] not in planned and (each["scope_id"] is None or each["scope_id"] in left)]}, asked


def _asked(made, edits, lines):
    """What the recipe asks of each line with a typed amount, in the unit that it was typed in.

    It goes by the measurements of now, as the next review does. A line that they no longer tell it of is left out.
    """
    units = {(scope["scope_id"], line["line_id"]): line["unit"] for scope in made["scopes"] for line in scope["lines"]}
    found = []
    for edit in edits:
        key = edit["scope_id"], edit["line_id"]
        asked_in, unit = lines[key].asked_in, units.get(key)
        if edit.get("amount") is not None and asked_in and unit and (amount := asked_in(unit)):
            found.append({"scope_id": key[0], "line_id": key[1], "unit": unit, "amount": amount})
    return found


def _edit(edit, line):
    """An edit that Done takes for this line now. Of one that can no longer take from stock, only the note is left."""
    changes = edit.get("amount") is not None or edit.get("skip") or edit.get("accept_estimate")
    return {name: edit[name] for name in ("scope_id", "line_id", "note") if name in edit} if changes and not line.row else edit
