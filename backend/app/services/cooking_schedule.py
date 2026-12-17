"""Schedule one cook's active work while allowing unattended work to overlap."""

from datetime import datetime, timedelta
from math import ceil


def _minutes(value):
    return value if isinstance(value, int) and 0 <= value <= 525600 else None


def _tasks(dishes):
    tasks = {}
    for dish_index, dish in enumerate(dishes):
        previous = None
        for step in dish["steps"]:
            action = step.get("action") or {}
            key = (dish_index, step["id"])
            dependencies = {(dish_index, identity) for identity in (
                action.get("input_step_ids", []) + action.get("prerequisite_step_ids", [])
            )}
            if not action and previous is not None:
                dependencies.add(previous)
            tasks[key] = {
                "dish": dish["title"], "label": action.get("label") or step["text"],
                "active": _minutes(action.get("active_minutes")),
                "passive": _minutes(action.get("passive_minutes")),
                "dependencies": dependencies,
            }
            previous = key
    return tasks


def _order_tasks(tasks):
    """Find a feasible order, searching all orders for small plans."""
    children = {key: [] for key in tasks}
    pending = {key: len(task["dependencies"]) for key, task in tasks.items()}
    for key, task in tasks.items():
        for dependency in task["dependencies"]:
            if dependency not in children:
                return None
            children[dependency].append(key)
    ready = [key for key in tasks if not pending[key]]
    topology = []
    while ready:
        key = ready.pop()
        topology.append(key)
        for child in children[key]:
            pending[child] -= 1
            if not pending[child]:
                ready.append(child)
    if len(topology) != len(tasks):
        return None
    tails = {}
    for key in reversed(topology):
        task = tasks[key]
        tails[key] = (task["active"] or 0) + (task["passive"] or 0) + max(
            (tails[child] for child in children[key]), default=0
        )

    def candidates_for(ends, cook_free):
        candidates = []
        for key, task in tasks.items():
            if key in ends or not task["dependencies"] <= ends.keys():
                continue
            release = max((ends[d] for d in task["dependencies"]), default=0)
            active = task["active"] or 0
            start = max(release, cook_free) if active else release
            candidates.append((start, -tails[key], key))
        return sorted(candidates)

    if len(tasks) > 9:
        # Prefer early starts and long downstream paths for larger plans.
        ends, rows, cook_free = {}, [], 0
        while len(ends) < len(tasks):
            start, _, key = candidates_for(ends, cook_free)[0]
            task = tasks[key]
            active_end = start + (task["active"] or 0)
            end = active_end + (task["passive"] or 0)
            if task["active"]:
                cook_free = active_end
            ends[key] = end
            rows.append((key, start, active_end, end))
        return rows

    best = None
    best_finish = float("inf")

    def search(ends, cook_free, rows, finish):
        nonlocal best, best_finish
        if finish >= best_finish:
            return
        if len(ends) == len(tasks):
            best, best_finish = rows, finish
            return
        for start, _, key in candidates_for(ends, cook_free):
            task = tasks[key]
            active_end = start + (task["active"] or 0)
            end = active_end + (task["passive"] or 0)
            next_free = max(cook_free, active_end) if task["active"] else cook_free
            search({**ends, key: end}, next_free, [*rows, (key, start, active_end, end)], max(finish, end))

    search({}, 0, [], 0)
    return best


def plan_schedule(dishes, request):
    if not request:
        return None
    anchor = datetime.fromisoformat(request["anchor"])
    target = datetime.fromisoformat(request["target"]) if request.get("target") else None
    tasks = _tasks(dishes)
    order = _order_tasks(tasks)
    incomplete = order is None or any(
        t["active"] is None or t["passive"] is None for t in tasks.values()
    )
    duration = max((row[3] for row in order), default=0) if order else 0
    # Keep datetime arithmetic bounded for malformed or impractically long plans.
    incomplete |= duration > 525600 * 10
    if incomplete:
        rows = [(key, None, None, None) for key in tasks]
        start_at = finish = earliest = None
    else:
        earliest = anchor + timedelta(minutes=duration)
        start_at = max(anchor, target - timedelta(minutes=duration)) if target else anchor
        finish = start_at + timedelta(minutes=duration)
        rows = order or []

    def instant(minutes):
        return (start_at + timedelta(minutes=minutes)).isoformat() if minutes is not None else None

    return {
        "mode": request["mode"], "target": request.get("target"),
        "start": start_at.isoformat() if start_at else None,
        "finish": finish.isoformat() if finish else None,
        "earliest_finish": earliest.isoformat() if earliest else None,
        "incomplete": incomplete,
        "delay_minutes": max(0, ceil((earliest - target).total_seconds() / 60)) if target and earliest else 0,
        "tasks": [{
            "dish_index": key[0], "step_id": key[1], "dish": tasks[key]["dish"],
            "label": tasks[key]["label"], "active_minutes": tasks[key]["active"],
            "passive_minutes": tasks[key]["passive"],
            "start": instant(start), "active_end": instant(active_end), "end": instant(end),
        } for key, start, active_end, end in rows],
    }
