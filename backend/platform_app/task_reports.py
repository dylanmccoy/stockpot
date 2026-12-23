"""What the cook reported about the tasks of a schedule, and the plan that follows from it.

Pure. A report is a row of `cook_session_reports`. The rows in order are all that is kept: `told` says what they come
to for each task. Each one is planned from the starts that were in force before it, so the plan depends on their order.
That is why taking one back leaves it out and plans the rest again, each at its own time, from the schedule that the
cook last saved. No plan from in between is kept, as it could hold the effect of another one taken back since.

`plan(at, progress, keep)` works out the schedule for the request in force, as `session_schedule.work_out` stores it.
"""
from datetime import datetime
from fractions import Fraction

from platform_app import session_schedule

AMOUNTS = ("delay_minutes", "added_active_minutes", "added_passive_minutes")
UNSAID = {"started_at": None, "completed_at": None, **dict.fromkeys(AMOUNTS, "0"), "held_from_at": None, "held_minutes": None}
# What each action that can be undone leaves empty then.
SAYS = {"start": ("started_at",), "complete": ("completed_at",), "delay": (*AMOUNTS, "held_from_at", "held_minutes")}


def report(version, at, kind, task_id=None, undone=None, amounts=None):
    """One row. An `again` only plans at its time, as Resume does and an undo that left nothing else behind."""
    return {"version": version, "at": at.isoformat(), "kind": kind, "task_id": task_id, "undone": undone,
            **dict.fromkeys(AMOUNTS, "0"), **(amounts or {}), "held_from_at": None, "held_minutes": None}


def told(reports):
    """What the reports come to for each task that one still says something about."""
    found = {}
    for each in reports:
        kind, said = each["kind"], found.setdefault(each["task_id"], dict(UNSAID))
        if kind == "undo":
            said.update({name: UNSAID[name] for name in SAYS[each["undone"]]})
        elif kind == "delay":
            said.update({name: str(Fraction(said[name]) + Fraction(each[name])) for name in AMOUNTS})
            if each["held_from_at"]:
                said.update(held_from_at=each["held_from_at"], held_minutes=each["held_minutes"])
        elif kind != "again":
            said[SAYS[kind][0]] = each["at"]
    return {name: said for name, said in sorted(found.items(), key=lambda item: item[0] or "") if said != UNSAID}


def says(said, action):
    """Whether this action of a task is reported and not taken back."""
    return any(said[name] != UNSAID[name] for name in SAYS[action])


def problem(said, action, undone):
    """Why the cook cannot report this about a task by now, or None. `undone` is what an undo takes back."""
    if undone:
        if undone != "complete" and says(said, "complete"):
            return "This task is done. Undo that first."
        if not says(said, undone):
            return {"start": "This task was not started, so there is nothing to undo.",
                    "complete": "This task is not done, so there is nothing to undo.",
                    "delay": "This task was not delayed, so there is nothing to undo."}[undone]
    elif action == "start" and (says(said, "start") or says(said, "complete")):
        return "This task was already started or done."
    elif says(said, "complete"):
        return "This task is already done."
    return None


def hold(delay, before):
    """Count a delayed start from the one in `before`, the plan without the delay. False if it has none there."""
    if delay["delay_minutes"] == "0":
        return True
    planned = session_schedule.starts(before)
    start = planned["tasks"].get(delay["task_id"]) if planned else None
    if not planned or start is None:
        return False
    delay.update(held_from_at=planned["from_at"], held_minutes=str(Fraction(start) + Fraction(delay["delay_minutes"])))
    return True


def follow(plan, reports, keep):
    """The plan after the last of these reports, where `keep` holds the starts in force before it."""
    last, progress = reports[-1], told(reports)
    at, said = datetime.fromisoformat(last["at"]), progress.get(last["task_id"], UNSAID)
    if last["kind"] == "undo" and keep and not said["started_at"]:
        # Its start in force was the actual or delayed one, also in the schedule that the cook saved.
        keep = session_schedule.placed(keep, last["task_id"], plan(at, progress, None))
    return plan(at, progress, keep)


def replay(plan, reports, baseline):
    """The plan after all these reports, worked out from the schedule that the cook last saved.

    A delay made since is counted again from the start that its task has by then, and changed in place. If it has none, the
    delay stays at the instant it had.
    """
    keep, found = session_schedule.saved_starts(baseline), None
    for count, each in enumerate(reports, 1):
        if each["version"] > baseline["version"]:
            if each["kind"] == "delay":
                hold(each, plan(datetime.fromisoformat(each["at"]), told(reports[:count - 1]), keep))
            found = follow(plan, reports[:count], keep)
            keep = session_schedule.starts(found)
    return found
