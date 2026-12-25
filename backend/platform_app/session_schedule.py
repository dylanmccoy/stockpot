"""Put a solved schedule on the clock: when each task of one cook session starts and ends.

Pure, like `schedule`, whose minutes count from `from_at`. What is stored is the request and the
solver's reply. Every date and every conflict over a tool is worked out from those when it is read, so
nothing can disagree.

A schedule that the cook saves is worked out anew. After each task action it is worked out again from the one in
force, for the same request. `baseline` keeps the times that the cook saved, to tell what became later since and to
plan from when a report is taken back.
"""
from dataclasses import replace
from datetime import datetime, timedelta
from fractions import Fraction
from functools import cache
from importlib.resources import files
from typing import Any

from platform_app import equipment, schedule

MINUTE = 60_000_000  # In microseconds.
FAR = 10**9  # The most minutes that the solver takes, about 1900 years.


@cache
def zone_names():
    """The time zones a schedule can name. The machine's own list differs from one to the next."""
    names = files("tzdata").joinpath("zones").read_text("utf-8").split()
    return frozenset(names) - {"Factory"}  # Browsers cannot show this one.


def _add(moment, minutes):
    return moment + timedelta(microseconds=round(Fraction(minutes) * MINUTE))


def _between(earlier, later):
    return Fraction((later - earlier) // timedelta(microseconds=1), MINUTE)


def _whole(moment):
    """The minute that a moment falls in."""
    return moment.replace(second=0, microsecond=0)


def _reported(progress, start):
    """What the cook reported about each task, as minutes from `start`."""
    def since(at):
        return at and _between(start, _whole(datetime.fromisoformat(at)))
    return {name: schedule.Progress(
        started=since(said["started_at"]), completed=since(said["completed_at"]),
        not_before=said["held_from_at"] and since(said["held_from_at"]) + Fraction(said["held_minutes"]),
        added_active=Fraction(said["added_active_minutes"]), added_passive=Fraction(said["added_passive_minutes"]))
        for name, said in progress.items()}


def undated(row):
    """Whether it says no clock time for what is not started: a target may still be met, but a time is missing."""
    return row["outcome"] == "unproven" and row["solution"]["total_minutes"] is None


def _ends(row):
    """The finish of each task and dish that the schedule is sure of."""
    solution, open_ended = row["solution"], undated(row)
    return {"tasks": {task["id"]: task["finish"] for task in solution["tasks"] if task["finish"] is not None
                      and task["reason"] is None and (not open_ended or task["started_at"] or task["completed_at"])},
            "dishes": {dish["dish_id"]: dish["ready"] for dish in solution["dishes"] if dish["ready"] is not None and not open_ended}}


def finish_at(row):
    """When everything is over, or None if the schedule cannot tell."""
    finish = row["solution"]["finish"]
    return None if finish is None or undated(row) else _add(datetime.fromisoformat(row["from_at"]), finish)


def starts(row) -> dict[str, Any] | None:
    """When each task starts in this schedule, to plan again from, or None if it gives no clock times."""
    return None if undated(row) else {"from_at": row["from_at"], "tasks": {
        task["id"]: task["start"] for task in row["solution"]["tasks"]}}


def saved_starts(baseline) -> dict[str, Any] | None:
    """The same of the schedule that the cook last saved."""
    return None if baseline["starts"] is None else {"from_at": baseline["from_at"], "tasks": baseline["starts"]}


def placed(keep, task_id, row):
    """These starts, but with one task where `row` has it."""
    own = starts(row)
    start = own["tasks"].get(task_id) if own else None
    if own and start is not None:
        start = str(_between(*(datetime.fromisoformat(each["from_at"]) for each in (keep, own))) + Fraction(start))
    return {**keep, "tasks": {**keep["tasks"], task_id: start}}


def work_out(snapshot, recorded, asked, now, progress, baseline=None, keep=None):
    """What to store for this request. Raises `ScheduleError`, or `OverflowError` for a date past the year 9999.

    `progress` holds what the cook reported, by task ID. `baseline` is that of the schedule in force. Without it, work can start
    at the next whole minute, so the times shown and the minutes late add up. With it, a moment counts as the minute it
    falls in, so that a press some seconds late makes no dinner late. `keep` is what `starts` gave for the schedule to
    follow, in which only what must moves. Without it, the tasks are planned anew.
    A target that the order found does not meet is no reason to date the work before now, so it is then dated from now.
    """
    start = _whole(now)
    if baseline is None and start < now:
        start += timedelta(minutes=1)
    said = _reported(progress, start)
    begun = any(each.started is not None or each.completed is not None for each in said.values())
    options = {"plating_minutes": asked["plating_minutes"], "recorded": recorded,
               "apart": equipment.kept_apart(asked["equipment_answers"], equipment.uses(snapshot))}
    target = asked["ready_by_at"] and _between(start, datetime.fromisoformat(asked["ready_by_at"]))
    if target is not None and abs(target) > FAR:
        raise schedule.ScheduleError("too_far", "Choose a nearer time to be ready by")
    aim = None if target is None else str(target)
    places = None
    if keep is not None:
        since = _between(start, datetime.fromisoformat(keep["from_at"]))
        places = {name: None if at is None else since + Fraction(at) for name, at in keep["tasks"].items()}
    solution = schedule.solve(snapshot, target=aim, progress=said, former=places, **options)
    outcome = solution["outcome"]
    if places is None and outcome in ("impossible", "unproven") and solution["total_minutes"] is not None:
        solution = schedule.solve(snapshot, progress=said, **options)
    unheld = solution["proven_minutes"]
    if outcome == "unproven" and solution["total_minutes"] is None and not begun:
        # A delay is counted from now. If work starts later, it may pass in the meantime and prove nothing.
        free = {name: replace(each, not_before=None) for name, each in said.items()}
        unheld = schedule.solve(snapshot, target=aim, progress=free, **options)["proven_minutes"]
    # `start` is an actual one if there is any, also one of a part recorded since.
    solution |= {"begun": begun, "started": any(each.started is not None for each in said.values()), "unheld_minutes": unheld, "tasks": [
        {**task, **{name: progress[task["id"]][name] if task["id"] in progress else None
                    for name in ("started_at", "completed_at")}} for task in solution["tasks"]]}
    row = {**asked, "saved_at": now.isoformat(), "from_at": start.isoformat(), "outcome": outcome, "solution": solution}
    row["baseline"] = baseline or {
        "from_at": row["from_at"], "starts": (starts(row) or {}).get("tasks"), **_ends(row)}
    dated({**row, "version": 0}, snapshot)  # Raises OverflowError now, not on every later read.
    return row


def dated(row, snapshot):
    """The schedule as a client reads it. A field that this schedule cannot tell is null.

    With a time missing nothing has a finish. `proven_minutes` still counts for sure, so it gives the earliest
    finish or, for a target that may yet be met, the latest start. Nobody can say then when a task starts, apart
    from what has started already.
    """
    solution, start = row["solution"], datetime.fromisoformat(row["from_at"])
    target = row["ready_by_at"] and datetime.fromisoformat(row["ready_by_at"])
    met, firm, begun = row["outcome"] == "met", solution["total_minutes"] is not None, solution["begun"]
    open_ended = undated(row)
    answers, uses = row["equipment_answers"], equipment.uses(snapshot)
    known, saved = _ends(row), row["baseline"]
    since = _between(datetime.fromisoformat(saved["from_at"]), start)

    def at(minutes, actual=False):
        return None if minutes is None or (open_ended and not actual) else _add(start, minutes).isoformat()

    def behind(kind, name):
        """How much later it is over than in the schedule that the cook saved. Null when either is not sure."""
        if name not in known[kind] or name not in saved[kind]:
            return None
        return str(max(Fraction(), since + Fraction(known[kind][name]) - Fraction(saved[kind][name])))

    def fixed(task):
        return bool(task["started_at"] or task["completed_at"])

    late = Fraction(solution["total_minutes"]) - _between(start, target) if firm and target and not met else None
    return {
        **{name: row[name] for name in ("version", "saved_at", "from_at", "mode", "ready_by_at", "time_zone",
                                        "plating_minutes", "outcome", "equipment_answers")},
        "preview_digest": solution["preview_digest"], "estimate": solution["estimate"],
        "start_at": at(solution["start"], solution["started"]) if firm or begun else None, "finish_at": at(solution["finish"]),
        "earliest_finish_at": None if firm else at(solution["proven_minutes"], begun),
        "latest_start_at": (_add(target, "-" + solution["unheld_minutes"]).isoformat()
                            if open_ended and target and not begun else None),
        "late_minutes": None if late is None else str(late), "slack_minutes": solution["start"] if met and not begun else None,
        "dishes": [{"dish_id": dish["dish_id"], "ready_at": at(dish["ready"]), "hold_minutes": dish["hold_minutes"],
                    "behind_minutes": behind("dishes", dish["dish_id"])} for dish in solution["dishes"]],
        "unclear_task_ids": equipment.unclear(uses), "takes_turns": equipment.turns(answers, uses),
        "conflicts": [{"cause": found["cause"], "task_ids": found["task_ids"],
                       "dish_ids": [uses[name].dish_id for name in found["task_ids"]],
                       "start_at": at(found["start"]), "finish_at": at(found["finish"])}
                      # What is done holds no tool any more.
                      for found in equipment.conflicts(answers, uses, [t for t in solution["tasks"] if not t["completed_at"]])],
        "tasks": [{**{name: value for name, value in task.items() if name not in ("start", "finish")},
                   **({"equipment": uses[task["id"]].equipment, "temperature": uses[task["id"]].temperature}
                      if task["id"] in uses else {"equipment": None, "temperature": None}),
                   "behind_minutes": behind("tasks", task["id"]),
                   "start_at": at(task["start"], fixed(task)), "finish_at": at(task["finish"], fixed(task))}
                  for task in solution["tasks"]]}
