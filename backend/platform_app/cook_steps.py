"""Where a cook is in each dish or batch of a cook session, and how many minutes are left.

Pure: it reads the frozen snapshot beside what was checked, timed, recorded and reported. A step is done when it is
checked, or when it has an open timer and every open one is overdue. So a timer that runs out moves the cook on
without a write. What is told of the current step follows what the cook chose, and is left out where that is not sure.
"""
from datetime import datetime, timedelta
from fractions import Fraction

from platform_app import schedule, step_details
from platform_app.catalog_values import key


def _parts(snapshot):
    """Each dish and batch by the ID of its scope."""
    return {identity: part for dish in snapshot["dishes"] for identity, part in (
        (dish["dish_id"], dish), *((batch["batch_id"], batch) for batch in dish["batches"]))}


def documents(snapshot):
    """The frozen recipe text of each scope."""
    return {identity: part["document"] for identity, part in _parts(snapshot).items()}


def step_ids(snapshot, scope_id):
    """The steps of one scope in order, or none for a scope that is not there."""
    return [step["id"] for step in documents(snapshot).get(scope_id, {}).get("steps", [])]


def follow(snapshot, active, checked, timers, recorded, reported, finish_at, now):
    """The minutes left and each part with its current step, at the time `now`.

    `checked` holds (scope, step). `timers` are the open ones with their `status`, `recorded` the scopes that are,
    `reported` what the cook said about each task and `finish_at` when a schedule that is followed ends, if it can tell.
    """
    overdue = {}
    for timer in timers:
        if timer["step"]:
            overdue.setdefault(tuple(timer["step"][name] for name in ("scope_id", "step_id")), []).append(
                timer["status"] == "overdue")
    done = checked | {step for step, over in overdue.items() if all(over)}
    parts = _parts(snapshot)
    return {"remaining_minutes": _minutes(snapshot, done, timers, recorded, reported, finish_at, now) if active else None,
            "parts": [_followed(scope, parts[scope["scope_id"]], done, active, scope["scope_id"] in recorded)
                      for scope in snapshot["scopes"]]}


def _followed(scope, part, done, active, recorded):
    steps = part["document"].get("steps", [])
    done_ids = [step["id"] for step in steps if (scope["scope_id"], step["id"]) in done]
    at = next((n for n, step in enumerate(steps) if step["id"] not in done_ids), None) if active and not recorded else None
    return {**scope, "scale": part["scale"], "recorded": recorded, "done_step_ids": done_ids,
            "current_step": None if at is None else {
                "step_id": steps[at]["id"], "step_number": at + 1, "step_count": len(steps), "text": steps[at]["text"],
                **_details(part, at)}}


def _details(part, at):
    """The times and amounts of a step at the cook's scale, for the ingredients that the cook uses as written."""
    unknown = part["scale"] is None or "requirements" not in part
    left_out, changed = _choices(part)
    found = step_details.read(part["document"], "1" if unknown else part["scale"])[at]

    def unsure(ingredient_id):
        return unknown or ingredient_id in left_out or ingredient_id in changed
    return {"times": found["times"],
            "written_amounts": [{**written, "as_written": True, "ingredient_id": None, "amount": None}
                                if unknown or unsure(written["ingredient_id"]) else written
                                for written in found["written_amounts"]],
            "ingredients": [{**used, "amount": None} if unsure(used["ingredient_id"]) else used
                            for used in found["ingredients"] if used["ingredient_id"] not in left_out]}


def _choices(part):
    """The ingredients that the cook left out, and those whose amount is no longer the recipe's own at this scale."""
    lines = {}
    for line in part.get("requirements", ()):
        lines.setdefault(line["ingredient_id"], []).append(line)
    left_out = {name for name, asked in lines.items() if not any(line["included"] for line in asked)}
    # A batch waits for the cook to say how some of its lines scale.
    waiting = {line["ingredient_id"] for line in part.get("inputs", ()) if line["pending"]}
    return left_out, waiting | {name for name, asked in lines.items()
                                if not all(line["included"] and _as_written(line) for line in asked)}


def _as_written(line):
    selection, wrote, uses = line["selection"], line["choices"][0], line["choice"]
    return (selection["choice_id"] == wrote["id"] and not selection["substitute"] and selection["scale_mode"] == "normal"
            and (uses.get("food_id") == wrote.get("food_id") or key(uses["food"]) == key(wrote["food"])))


def _minutes(snapshot, done, timers, recorded, reported, finish_at, now):
    """A saved schedule says when dinner is ready, unless a timer ends later. Without one, or once that has passed or
    nothing is left, the diagrams do."""
    progress = {}
    for scope_id, document in documents(snapshot).items():
        for action in (document.get("engineering") or {}).get("actions", []):
            name = schedule.task_id(scope_id, "action", action["id"])
            said = reported.get(name)
            progress[name] = schedule.Progress(
                completed=Fraction() if (scope_id, action["step_id"]) in done or said and said["completed_at"] else None,
                added_active=Fraction(said["added_active_minutes"] if said else 0),
                added_passive=Fraction(said["added_passive_minutes"] if said else 0))
        for step_id in step_ids(snapshot, scope_id):
            name = schedule.task_id(scope_id, "step", step_id)
            said = reported.get(name)
            if (scope_id, step_id) in done or said and said["completed_at"]:
                progress[name] = schedule.Progress(completed=Fraction())
    left, held = schedule.remaining(snapshot, recorded, progress, *_timed(timers, now))
    if finish_at and finish_at > now and left != 0:
        return max(-((now - finish_at) // timedelta(minutes=1)), held)
    return left


def _timed(timers, now):
    """The longest time that an open timer of each step has counted so far, and the longest it has to go, in minutes."""
    counted, waits = {}, {}
    for timer in timers:
        if timer["step"]:
            left = Fraction(timer["remaining_seconds"] if timer["deadline_at"] is None else
                            max(0, (datetime.fromisoformat(timer["deadline_at"]) - now).total_seconds()))
            step = timer["step"]["scope_id"], timer["step"]["step_id"]
            counted[step] = max(counted.get(step, Fraction()), (timer["duration_seconds"] - left) / 60)
            waits[step] = max(waits.get(step, Fraction()), left / 60)
    return counted, waits
