"""Put a solved schedule on the clock: when each task of one cook session starts and ends.

Pure, like `schedule`, whose minutes count from `from_at`. What is stored is the request and the
solver's reply. Every date and every conflict over a tool is worked out from those when it is read, so
nothing can disagree.
"""
from datetime import datetime, timedelta
from fractions import Fraction
from functools import cache
from importlib.resources import files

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


def work_out(snapshot, recorded, asked, now):
    """What to store for this request. Raises `ScheduleError`, or `OverflowError` for a date past the year 9999.

    Work can start at the next whole minute, so the times shown and the minutes late add up. A target that
    the order found does not meet is no reason to date the work before now, so it is then dated from now.
    """
    start = now.replace(second=0, microsecond=0)
    start += timedelta(minutes=1 if start < now else 0)
    options = {"plating_minutes": asked["plating_minutes"], "recorded": recorded,
               "apart": equipment.kept_apart(asked["equipment_answers"], equipment.uses(snapshot))}
    target = asked["ready_by_at"] and _between(start, datetime.fromisoformat(asked["ready_by_at"]))
    if target is not None and abs(target) > FAR:
        raise schedule.ScheduleError("too_far", "Choose a nearer time to be ready by")
    solution = schedule.solve(snapshot, target=None if target is None else str(target), **options)
    outcome = solution["outcome"]
    if outcome in ("impossible", "unproven") and solution["total_minutes"] is not None:
        solution = schedule.solve(snapshot, **options)
    row = {**asked, "saved_at": now.isoformat(), "from_at": start.isoformat(), "outcome": outcome, "solution": solution}
    dated({**row, "version": 0}, snapshot)  # Raises OverflowError now, not on every later read.
    return row


def dated(row, snapshot):
    """The schedule as a client reads it. A field that this schedule cannot tell is null.

    With a time missing nothing has a finish. `proven_minutes` still counts for sure, so it gives the earliest
    finish or, for a target that may yet be met, the latest start. Nobody can say then when a task starts.
    """
    solution, start = row["solution"], datetime.fromisoformat(row["from_at"])
    target = row["ready_by_at"] and datetime.fromisoformat(row["ready_by_at"])
    met, firm = row["outcome"] == "met", solution["total_minutes"] is not None
    undated = row["outcome"] == "unproven" and not firm
    answers, uses = row["equipment_answers"], equipment.uses(snapshot)

    def at(minutes):
        return None if minutes is None or undated else _add(start, minutes).isoformat()

    late = Fraction(solution["total_minutes"]) - _between(start, target) if firm and target and not met else None
    return {
        **{name: row[name] for name in ("version", "saved_at", "from_at", "mode", "ready_by_at", "time_zone",
                                        "plating_minutes", "outcome", "equipment_answers")},
        "preview_digest": solution["preview_digest"], "estimate": solution["estimate"],
        "start_at": at(solution["start"]) if firm else None, "finish_at": at(solution["finish"]),
        "earliest_finish_at": None if firm else at(solution["proven_minutes"]),
        "latest_start_at": _add(target, "-" + solution["proven_minutes"]).isoformat() if undated and target else None,
        "late_minutes": None if late is None else str(late), "slack_minutes": solution["start"] if met else None,
        "dishes": [{"dish_id": dish["dish_id"], "ready_at": at(dish["ready"]),
                    "hold_minutes": dish["hold_minutes"]} for dish in solution["dishes"]],
        "unclear_task_ids": equipment.unclear(uses),
        "conflicts": [{"cause": found["cause"], "task_ids": found["task_ids"],
                       "dish_ids": [uses[name].dish_id for name in found["task_ids"]],
                       "start_at": at(found["start"]), "finish_at": at(found["finish"])}
                      for found in equipment.conflicts(answers, uses, solution["tasks"])],
        "tasks": [{**{name: value for name, value in task.items() if name not in ("start", "finish")},
                   **({"equipment": uses[task["id"]].equipment, "temperature": uses[task["id"]].temperature}
                      if task["id"] in uses else {"equipment": None, "temperature": None}),
                   "start_at": at(task["start"]), "finish_at": at(task["finish"])} for task in solution["tasks"]]}
