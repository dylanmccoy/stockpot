"""Schedule one cook's active work while allowing unattended work to overlap."""

from collections import defaultdict, deque
from datetime import datetime, timedelta
from heapq import heappop, heappush
import json
from math import ceil


def _minutes(value):
    return value if isinstance(value, int) and 0 <= value <= 525600 else None


def component_metadata(dishes, prepared_lines=None):
    if all("component_parent_index" in dish for dish in dishes):
        return ([dish["component_parent_index"] for dish in dishes],
                [dish.get("component_path") for dish in dishes])

    # Older snapshots contain the resolved batches in depth-first order and
    # their original links in source. Never consult the mutable recipe library.
    parents, paths = [], []

    allocations = {}
    for line in prepared_lines or []:
        try:
            key = tuple(json.loads(line["key"]))
            allocations[key] = line
        except (KeyError, TypeError, ValueError):
            return None
    last_position = -1

    def visit(index, parent, path, position):
        if index >= len(dishes):
            raise ValueError
        parents.append(parent)
        paths.append(" / ".join(path) if path else None)
        links = dishes[index].get("source", {}).get("components", [])
        batches = {}
        for link in links:
            batches.setdefault(link["batch"], link["recipe_id"])
        next_index = index + 1
        for batch, recipe_id in batches.items():
            if allocations:
                allocation = allocations.get((position, *path, batch))
                if not allocation or allocation["recipe_id"] != recipe_id:
                    raise ValueError
                if allocation["make"] <= 0:
                    continue
            if next_index >= len(dishes) or dishes[next_index]["recipe_id"] != recipe_id:
                raise ValueError
            next_index = visit(next_index, index, (*path, batch), position)
        return next_index

    try:
        index = 0
        while index < len(dishes):
            links = dishes[index].get("source", {}).get("components", [])
            position = last_position + 1
            if allocations and links:
                first = links[0]
                candidates = [key[0] for key, line in allocations.items()
                              if len(key) == 2 and isinstance(key[0], int) and key[0] > last_position
                              and key[1] == first["batch"] and line["recipe_id"] == first["recipe_id"]]
                if not candidates:
                    raise ValueError
                position = min(candidates)
            index = visit(index, None, (), position)
            if links:
                last_position = position
    except (KeyError, ValueError, RecursionError):
        return None
    return parents, paths


def _tasks(dishes, consumers, prepared_lines):
    components = component_metadata(dishes, prepared_lines)
    if components is None:
        return None
    parents, paths = components
    if any(parent is not None and (parent < 0 or parent >= index)
           for index, parent in enumerate(parents)):
        return None
    roots = [index for index, parent in enumerate(parents) if parent is None]
    root_for = {}
    for index, parent in enumerate(parents):
        root_for[index] = index if parent is None else root_for[parent]
    root_numbers = {index: number for number, index in enumerate(roots, 1)}
    tasks = {}
    for dish_index, dish in enumerate(dishes):
        previous = None
        title = dish["title"]
        root = root_for[dish_index]
        if len(roots) > 1:
            owner = f"{dishes[root]['title']} ({root_numbers[root]})"
            title = f"{title} · {owner}" + (f" / {paths[dish_index]}" if paths[dish_index] else "")
        elif paths[dish_index]:
            title += " · " + paths[dish_index]
        if not dish["steps"]:
            tasks[(dish_index, 0)] = {
                "dish": title, "label": "Preparation time unknown",
                "active": None, "passive": None, "dependencies": set(),
            }
        for step in dish["steps"]:
            action = step.get("action") or {}
            key = (dish_index, step["id"])
            dependencies = {(dish_index, identity) for identity in (
                action.get("input_step_ids", []) + action.get("prerequisite_step_ids", [])
            )}
            if not action and previous is not None:
                dependencies.add(previous)
            tasks[key] = {
                "dish": title, "label": action.get("label") or step["text"],
                "active": _minutes(action.get("active_minutes")),
                "passive": _minutes(action.get("passive_minutes")),
                "dependencies": dependencies,
            }
            previous = key
    # Links do not identify consuming steps. Until the cook selects them,
    # conservatively require the batch before every parent step.
    keys_by_dish = {}
    for key in tasks:
        keys_by_dish.setdefault(key[0], []).append(key)
    for child, parent in enumerate(parents):
        if parent is not None:
            if parent < 0 or parent >= child:
                return None
            completion = (child, -1)
            tasks[completion] = {
                "dish": dishes[child]["title"], "label": "Batch complete",
                "active": 0, "passive": 0, "dependencies": set(keys_by_dish[child]),
                "internal": True,
            }
            parent_steps = keys_by_dish.get(parent, [])
            if parent_steps:
                selected = consumers.get(str(child), [key[1] for key in parent_steps])
                for step_id in selected:
                    key = (parent, step_id)
                    if key not in tasks:
                        return None
                    tasks[key]["dependencies"].add(completion)
    return tasks


def _order_tasks(tasks):
    """Find a feasible order, searching all orders for small plans."""
    children = {key: [] for key in tasks}
    pending = {key: len(task["dependencies"]) for key, task in tasks.items()}
    for key, task in tasks.items():
        for dependency in task["dependencies"]:
            if dependency not in children:
                return None, False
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
        return None, False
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

    markers = {key: task for key, task in tasks.items() if task.get("internal")}

    def advance_markers(ends):
        ends = dict(ends)
        while True:
            ready = [key for key, task in markers.items()
                     if key not in ends and task["dependencies"] <= ends.keys()]
            if not ready:
                return ends
            for key in ready:
                ends[key] = max((ends[d] for d in tasks[key]["dependencies"]), default=0)

    if sum(not task.get("internal") for task in tasks.values()) > 12:
        # Schedule ready tasks using heaps rather than rescanning every task.
        pending = {key: len(task["dependencies"]) for key, task in tasks.items()}
        active_waiting, active_ready, passive_ready = [], [], []
        ends, rows, cook_free = {}, [], 0

        def enqueue(key):
            task = tasks[key]
            release = max((ends[d] for d in task["dependencies"]), default=0)
            heappush(active_waiting if task["active"] else passive_ready, (release, -tails[key], key))

        for key in tasks:
            if not pending[key]:
                enqueue(key)
        while len(ends) < len(tasks):
            while active_waiting and active_waiting[0][0] <= cook_free:
                _, priority, key = heappop(active_waiting)
                heappush(active_ready, (priority, key))
            active_choice = ((cook_free, *active_ready[0]) if active_ready else
                             active_waiting[0] if active_waiting else None)
            passive_choice = passive_ready[0] if passive_ready else None
            if passive_choice is not None and (active_choice is None or passive_choice < active_choice):
                start, _, key = heappop(passive_ready)
            elif active_ready:
                _, key = heappop(active_ready)
                start = cook_free
            else:
                start, _, key = heappop(active_waiting)
            task = tasks[key]
            active_end = start + (task["active"] or 0)
            end = active_end + (task["passive"] or 0)
            if task["active"]:
                cook_free = active_end
            ends[key] = end
            if not task.get("internal"):
                rows.append((key, start, active_end, end))
            for child in children[key]:
                pending[child] -= 1
                if not pending[child]:
                    enqueue(child)
        return rows, False

    best = None
    best_finish = float("inf")
    visited = set()
    truncated = False

    def search(ends, cook_free, rows, finish):
        nonlocal best, best_finish, truncated
        ends = advance_markers(ends)
        remaining_work = sum(task["active"] or 0 for key, task in tasks.items() if key not in ends)
        if max(finish, cook_free + remaining_work) >= best_finish:
            return
        state = (frozenset(ends.items()), cook_free)
        if state in visited:
            return
        if len(visited) >= 100000:
            truncated = True
            return
        visited.add(state)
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
    return best, not truncated


def _duration_lower_bound(tasks):
    """Minimum required time from cook workload and dependency paths."""
    pending = {key: len(task["dependencies"]) for key, task in tasks.items()}
    children = defaultdict(list)
    for key, task in tasks.items():
        for dependency in task["dependencies"]:
            children[dependency].append(key)
    ready = deque(key for key in tasks if not pending[key])
    ends = {}
    while ready:
        key = ready.popleft()
        task = tasks[key]
        ends[key] = max((ends[d] for d in task["dependencies"]), default=0) + (task["active"] or 0) + (task["passive"] or 0)
        for child in children[key]:
            pending[child] -= 1
            if not pending[child]:
                ready.append(child)
    return max(max(ends.values(), default=0), sum(task["active"] or 0 for task in tasks.values()))


def plan_schedule(dishes, request, prepared_lines=None):
    if not request:
        return None
    anchor = datetime.fromisoformat(request["anchor"])
    target = datetime.fromisoformat(request["target"]) if request.get("target") else None
    tasks = _tasks(dishes, request.get("component_consumers", {}), prepared_lines)
    invalid = tasks is None
    tasks = tasks or {}
    missing = any(
        t["active"] is None or t["passive"] is None for t in tasks.values()
    )
    dependents = defaultdict(list)
    unavailable = deque()
    for key, task in tasks.items():
        if task["active"] is None or task["passive"] is None:
            unavailable.append(key)
        for dependency in task["dependencies"]:
            dependents[dependency].append(key)
            if dependency not in tasks:
                unavailable.append(key)
    excluded = set()
    while unavailable:
        key = unavailable.popleft()
        if key not in excluded:
            excluded.add(key)
            unavailable.extend(dependents[key])
    known = {key: task for key, task in tasks.items() if key not in excluded}
    order, optimal = _order_tasks(known) if not invalid else (None, False)
    incomplete = invalid or missing or len(known) != len(tasks) or order is None
    duration = max((row[3] for row in order), default=0) if order else 0
    # Keep datetime arithmetic bounded for malformed or impractically long plans.
    incomplete |= duration > 525600 * 10
    lower_finish = (anchor + timedelta(minutes=min(_duration_lower_bound(tasks), 525600 * 10))
                    if order is not None else None)
    if incomplete:
        rows = [(key, None, None, None) for key in tasks]
        start_at = finish = earliest = None
        if request["mode"] == "start_now" and order is not None and duration <= 525600 * 10:
            start_at = anchor
            rows = [*order, *((key, None, None, None) for key in tasks if key not in known)]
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
        "earliest_finish": earliest.isoformat() if earliest and optimal else None,
        "incomplete": incomplete,
        "optimal": optimal and not incomplete,
        "delay_minutes": max(0, ceil(((earliest if optimal and not incomplete else
                                       lower_finish if incomplete else finish) - target).total_seconds() / 60))
        if target and (earliest or lower_finish or finish) else 0,
        "tasks": [{
            "dish_index": key[0], "step_id": key[1], "dish": tasks[key]["dish"],
            "label": tasks[key]["label"], "active_minutes": tasks[key]["active"],
            "passive_minutes": tasks[key]["passive"],
            "start": instant(start), "active_end": instant(active_end), "end": instant(end),
        } for key, start, active_end, end in rows if not tasks[key].get("internal")],
    }
