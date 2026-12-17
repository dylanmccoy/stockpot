"""Schedule one cook's active work while allowing unattended work to overlap."""

from datetime import datetime, timedelta
from math import ceil


def _minutes(value):
    return value if isinstance(value, int) and 0 <= value <= 525600 else None


def plan_schedule(dishes, request):
    if not request:
        return None
    anchor = datetime.fromisoformat(request["anchor"])
    target = datetime.fromisoformat(request["target"]) if request.get("target") else None
    tasks = {}
    for dish_index, dish in enumerate(dishes):
        previous = None
        for step in dish["steps"]:
            action = step.get("action") or {}
            key = (dish_index, step["id"])
            dependencies = [(dish_index, identity) for identity in set(
                action.get("input_step_ids", []) + action.get("prerequisite_step_ids", [])
            )]
            if not dependencies and previous is not None:
                dependencies = [previous]
            tasks[key] = {
                "dish": dish["title"], "label": action.get("label") or step["text"],
                "active": _minutes(action.get("active_minutes")),
                "passive": _minutes(action.get("passive_minutes")),
                "dependencies": dependencies,
            }
            previous = key
    completed, occupied, result = {}, [], []
    incomplete = False
    while tasks:
        candidates = []
        for key, task in tasks.items():
            if not all(dep in completed for dep in task["dependencies"]):
                continue
            start = max((completed[dep] for dep in task["dependencies"]), default=0)
            active = task["active"] or 0
            if active:
                for left, right in sorted(occupied):
                    if start + active <= left:
                        break
                    if start < right:
                        start = right
            candidates.append((start, key))
        if not candidates:
            incomplete = True
            for key, task in tasks.items():
                result.append((key, task, None, None, None))
            break
        start, key = min(candidates)
        task = tasks.pop(key)
        active, passive = task["active"] or 0, task["passive"] or 0
        incomplete |= task["active"] is None or task["passive"] is None
        active_end = start + active
        end = active_end + passive
        if active:
            occupied.append((start, active_end))
        completed[key] = end
        result.append((key, task, start, active_end, end))
    duration = max(completed.values(), default=0)
    earliest = anchor + timedelta(minutes=duration)
    start_at = max(anchor, target - timedelta(minutes=duration)) if target else anchor

    def instant(minutes):
        return (start_at + timedelta(minutes=minutes)).isoformat() if minutes is not None else None

    rows = [{
        "dish_index": key[0], "step_id": key[1], "dish": task["dish"], "label": task["label"],
        "active_minutes": task["active"], "passive_minutes": task["passive"],
        "start": instant(start), "active_end": instant(active_end), "end": instant(end),
    } for key, task, start, active_end, end in result]
    return {
        "mode": request["mode"], "target": request.get("target"),
        "start": start_at.isoformat(), "finish": instant(duration),
        "earliest_finish": earliest.isoformat(), "incomplete": incomplete,
        "delay_minutes": max(0, ceil((earliest - target).total_seconds() / 60)) if target else 0,
        "tasks": rows,
    }
