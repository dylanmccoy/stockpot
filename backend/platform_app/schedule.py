"""Work out when one cook starts each task of a frozen cook session, in minutes from the start.

Pure: `solve` reads a snapshot and returns a reply that `cook_sessions` can store. No clock, stock or
database. A task is active first, when it needs the cook, and passive after that, when it does not.
Missing minutes are never guessed. They count as nothing in the lower bound only, and nothing that
waits for them gets a time.

Tasks can be kept `apart`, because they need the same tool. Each then holds it from start to finish. Which of
them goes first is part of the search, also for a task that needs no hands.
"""
from dataclasses import dataclass, field
from fractions import Fraction
import math
from urllib.parse import quote

from platform_app.component_batches import MAX_BITS
from platform_app.engineering import normalize_quantity
from platform_app.ingredient_models import requirements


class ScheduleError(ValueError):
    """Why this cook session cannot be scheduled: `cycle`, `too_precise`, `invalid_minutes` or `too_far`."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def task_id(scope_id, kind, line_id):
    """What names one task of a cook session, also after it is recorded."""
    return ":".join(quote(part, safe="") for part in (scope_id, kind, line_id) if part is not None)


@dataclass(eq=False)
class _Task:
    scope_id: str | None
    dish_id: str | None
    kind: str
    line_id: str | None
    label: str
    active: Fraction | None = None
    passive: Fraction | None = None
    cue: str | None = None
    optional: bool = False
    # Whether its links leave a time that the cook can rely on.
    settled: bool = True
    # Why it has no firm finish.
    reason: str | None = None
    waits_for: set = field(default_factory=set)
    # Whether the cook left it out. Its minutes then prove nothing.
    left_out: bool = False
    # A written step beside timed actions, which its recipe's links leave out. It withholds no time from
    # what follows, but marks it, so that nobody reads an earliest time as a firm one.
    loose: bool = False
    after_untimed: bool = False
    # Set once everything before it is known.
    starts: bool = False

    @property
    def finishes(self):
        return self.starts and self.passive is not None

    @property
    def takes_time(self):
        """Whether it may. One without any time, or left out, holds no tool."""
        return not self.left_out and (self.active != 0 or self.passive != 0)

    @property
    def id(self):
        return task_id(self.scope_id, self.kind, self.line_id)


@dataclass(eq=False)
class _Part:
    """One dish, one batch or one linked use without a method: its tasks, and what must be done with it."""

    tasks: list
    actions: dict = field(default_factory=dict)
    components: list = field(default_factory=list)
    joined: list = field(default_factory=list)

    def join(self, others):
        """Finish these before this part ends. No recorded step says when it needs them, so none has a time."""
        self.joined += others
        for task in self.tasks:
            task.settled = False
            task.reason = task.reason or "no_consuming_action"

    def ends(self):
        """The tasks after which this part is done. Nothing else in it waits for them."""
        found, seen, ahead = [], [], [self]
        while ahead:
            part = ahead.pop()
            if part in seen:
                continue
            seen.append(part)
            ahead += part.joined
            waited_for = set().union(*(task.waits_for for task in part.tasks))
            found += [task for task in part.tasks if task not in waited_for]
        return found


def _minutes(value):
    try:
        text = normalize_quantity(value)
    except ValueError:
        text = None
    if text is None:
        raise ScheduleError("invalid_minutes", "Use nonnegative minutes, such as 5 or 1/2")
    return Fraction(text)


def _recorded(value):
    return None if value is None else _minutes(value)


def _left_out(recorded, document, selections):
    """The optional actions that only handle ingredients the cook omitted, or what such an action makes."""
    kept, omitted = set(), set()
    for line, requirement in requirements(document):
        included = selections.get(requirement["id"], {}).get("included", True)
        (kept if included else omitted).add(line["id"])
    omitted -= kept
    fed = {component.get("action_id") for component in document.get("components", [])}
    makers = {output["id"]: a["id"] for a in recorded for output in a.get("outputs", [])}
    found, before = set(), None
    while found != before:
        before = found
        found = {a["id"] for a in recorded if a.get("optional") and a.get("inputs") and a["id"] not in fed and all(
            makers.get(item["source_id"]) in before if item["source"] == "output"
            else item["source_id"] in omitted for item in a["inputs"])}
    return found


def _part(scope_id, dish_id, document, selections, problem=None):
    """The tasks of one dish or batch and the links recorded between them."""
    graph = document.get("engineering") or {}
    recorded = graph.get("actions", [])
    written = {step["id"]: step["text"] for step in document.get("steps", [])}

    def task(kind, line_id, label, **about):
        made = _Task(scope_id, dish_id, kind, line_id, label, **about)
        made.reason = ("not_worked_out" if problem else
                       "no_time" if made.active is None or made.passive is None else
                       "incomplete_graph" if not graph.get("complete") else None)
        made.settled = not problem and bool(graph.get("complete"))
        return made

    actions = {a["id"]: task("action", a["id"], a["label"], active=_recorded(a.get("active_minutes")),
                             passive=_recorded(a.get("passive_minutes")), cue=a.get("cue"),
                             optional=bool(a.get("optional"))) for a in recorded}
    makers = {output["id"]: actions[a["id"]] for a in recorded for output in a.get("outputs", [])}
    for a in recorded:
        actions[a["id"]].waits_for = {
            *(actions[prior] for prior in a.get("prerequisites", []) if prior in actions),
            *(makers[item["source_id"]] for item in a.get("inputs", [])
              if item["source"] == "output" and item["source_id"] in makers)}
    linked = {a["step_id"] for a in recorded}
    unlinked = [name for name in written if name not in linked]
    if unlinked:
        order = list(written)
        later = set(order[order.index(unlinked[0]):])
        for a in recorded:
            actions[a["id"]].after_untimed = a["step_id"] in later
    for name in _left_out(recorded, document, selections):
        actions[name].left_out = True
        if problem or not graph.get("complete"):
            continue  # Nothing here gets a time, so the whole list stays.
        gone = actions.pop(name)
        for other in actions.values():
            if gone in other.waits_for:
                other.waits_for = other.waits_for - {gone} | gone.waits_for
    steps = [task("step", name, written[name]) for name in unlinked]
    for step in steps:
        step.loose = step.settled and bool(actions)
    tasks = [*actions.values(), *steps]
    return _Part(tasks or [task("recipe", None, document["title"])], actions, document.get("components", []))


def _dish_tasks(dish, recorded):
    """The tasks of a dish and its batches that are not `recorded` yet.

    Each batch is done before the action that uses it. Nothing waits for a recorded one, because it is made.
    """
    own = _part(dish["dish_id"], dish["dish_id"], dish["document"], dish.get("selections", {}))
    # A batch with a problem has no planned lines, only what the cook chose for the uses it serves.
    chosen = {tuple(entry["path"]): entry["selections"] for entry in dish.get("component_choices", [])}
    batches = {batch["batch_id"]: _part(
        batch["batch_id"], dish["dish_id"], batch["document"],
        batch.get("selections") or next((chosen[path] for path in map(tuple, batch["paths"]) if path in chosen), {}),
        batch["problem"]) for batch in dish["batches"]}
    parts = {(): own, **{tuple(path): batches[batch["batch_id"]] for batch in dish["batches"] for path in batch["paths"]}}
    uses = {}
    for use in dish["uses"]:
        *above, name = use["path"]
        uses.setdefault((parts.get(tuple(above)), name), []).append(use)
    left = [(name, part) for name, part in (*batches.items(), (dish["dish_id"], own)) if name not in recorded]
    tasks = [task for _, part in left for task in part.tasks]
    waits = []
    for scope_id, part in left:
        for component in part.components:
            # A plan too large to expand lists no uses, and neither does a batch with a problem.
            listed = uses.get((part, component["id"]))
            to_make = [use["batch_id"] for use in listed or () if use["batch_id"] not in recorded
                       and (use["supply"]["made"] != "0" or use["supply"]["unresolved"] != "0")]
            sources = {batches[batch_id] for batch_id in to_make if batch_id}
            if listed is None or None in to_make:
                unmade = _Task(scope_id, dish["dish_id"], "component", component["id"], component["label"],
                               settled=False, reason="not_worked_out")
                tasks.append(unmade)
                sources.add(_Part([unmade]))
            action = part.actions.get(component.get("action_id"))
            if sources and action:
                waits.append((action, sources))
            elif sources:
                part.join(sources)
    # Every use has joined its recipe by now, so the end of each batch is known.
    for action, sources in waits:
        action.waits_for.update(task for source in sources for task in source.ends())
    return tasks


def _tasks(snapshot, plating, recorded):
    """Every task left in the cook session, with plating after all the others."""
    tasks = [task for dish in snapshot["dishes"] for task in _dish_tasks(dish, recorded)]
    if plating:
        waited_for = set().union(*(task.waits_for for task in tasks))
        tasks.append(_Task(None, None, "plating", None, "Plating", plating, Fraction(),
                           waits_for={task for task in tasks if task not in waited_for}))
    return tasks


class _Kitchen:
    """What the cook has started, in whole units of time, with one pair of hands and one of each tool.

    A task with hands-on time, or one that is kept apart from another, waits for its turn. Any other
    starts by itself.
    """

    def __init__(self, tasks, unit, groups):
        def units(task, minutes):
            return 0 if task.left_out or minutes is None else int(minutes * unit)

        self.active = [units(task, task.active) for task in tasks]
        self.span = [active + units(task, task.passive) for task, active in zip(tasks, self.active)]
        place = {task: index for index, task in enumerate(tasks)}
        self.after = [[] for _ in tasks]
        # A task without a start counts one more, so it never becomes ready.
        self.waiting = [int(not task.starts) for task in tasks]
        for task in tasks:
            for prior in task.waits_for:
                if not prior.loose:
                    self.after[place[prior]].append(place[task])
                    self.waiting[place[task]] += 1
        # The longest path from the start of each task to the end of everything that follows it.
        self.path = self.span[:]
        for index in reversed(range(len(tasks))):
            self.path[index] += max((self.path[later] for later in self.after[index]), default=0)
        self.rank = {index: n for n, index in enumerate(sorted(place.values(), key=lambda i: tasks[i].id))}
        self.hands_on = sorted((i for i, task in enumerate(tasks) if task.starts and task.active),
                               key=lambda i: self.active[i] - self.path[i])
        self.apart = [set() for _ in tasks]
        for group in groups:
            members = {place[task] for task in group if task.starts}
            for index in members:
                self.apart[index] |= members - {index}
        # How long starting a task keeps something from the others.
        self.held = [span if apart else active for span, apart, active in zip(self.span, self.apart, self.active)]
        # Each of these tools takes one task at a time. No task is in two of them, which keeps `bound` quick.
        self.tools = []
        for index in sorted((i for i, apart in enumerate(self.apart) if apart), key=lambda i: self.span[i] - self.path[i]):
            tool = next((tool for tool in self.tools if self.apart[index].issuperset(tool)), None)
            if tool is None:
                self.tools.append([index])
            else:
                tool.append(index)
        self.start = [0] * len(tasks)
        self.free = self.reach = 0
        self.ready, self.log = set(), []
        for index in [index for index, count in enumerate(self.waiting) if not count]:
            self._open(index)

    def _open(self, index):
        """Everything before this task is done. If it takes nothing from the others, it starts by itself."""
        if self.held[index]:
            self.ready.add(index)
        else:
            self._begin(index)

    def _begin(self, first):
        """Start a task and all that then starts by itself. Returns the starts this moved."""
        moved, ahead = [], [first]
        for index in ahead:
            self.log.append(index)
            self.reach = max(self.reach, self.start[index] + self.path[index])
            done = self.start[index] + self.span[index]
            for later in self.after[index]:
                if done > self.start[later]:
                    moved.append((later, self.start[later]))
                    self.start[later] = done
                self.waiting[later] -= 1
                if not self.waiting[later]:
                    if self.held[later]:
                        self.ready.add(later)
                    else:
                        ahead.append(later)
        return moved

    def begin(self, index):
        """The cook starts this ready task next. Returns what `undo` needs."""
        before = (len(self.log), self.free, self.reach, (index, self.start[index]))
        self.ready.remove(index)
        self.start[index] = self._soonest(index)
        if self.active[index]:
            self.free = self.start[index] + self.active[index]
        done, moved = self.start[index] + self.span[index], []
        for other in self.apart[index]:
            if done > self.start[other] and self._left(other):
                moved.append((other, self.start[other]))
                self.start[other] = done
        return before, moved + self._begin(index)

    def _soonest(self, index):
        """When a ready task can start. `start` already waits for what comes before it and for its tools."""
        return max(self.start[index], self.free) if self.active[index] else self.start[index]

    def _left(self, index):
        return bool(self.waiting[index]) or index in self.ready

    def undo(self, begun):
        (count, self.free, self.reach, own), moved = begun
        while len(self.log) > count:
            index = self.log.pop()
            for later in self.after[index]:
                self.ready.discard(later)
                self.waiting[later] += 1
        for index, start in [own, *moved][::-1]:
            self.start[index] = start
        self.ready.add(own[0])

    def choices(self):
        """The ready tasks worth starting next, best first: the soonest, then the longest path, then the lowest ID.

        One that starts only after another could be over is left out. That other one fits before it for free.
        """
        soonest = {index: self._soonest(index) for index in self.ready}
        over = min(start + self.held[index] for index, start in soonest.items())
        return sorted((index for index, start in soonest.items() if start < over),
                      key=lambda i: (soonest[i], -self.path[i], self.rank[i]))

    def bound(self):
        """No order that goes on from here finishes sooner than this."""
        least = self.reach
        if self.ready:
            work = max(self.free, min(self.start[index] for index in self.ready))
            for index in self.hands_on:
                if self.waiting[index] or index in self.ready:
                    work += self.active[index]
                    least = max(least, work + self.path[index] - self.active[index])
        for tool in self.tools:
            left = [index for index in tool if self._left(index)]
            work = min((self.start[index] for index in left), default=0)
            for index in left:
                work += self.span[index]
                least = max(least, work + self.path[index] - self.span[index])
        return least

    def _repeats(self, seen):
        """Whether the same tasks were begun in another order that left everything at least as early."""
        left = [i for i in range(len(self.waiting)) if self._left(i)]
        now = [self.free, self.reach, *(self.start[i] for i in left)]
        others = seen.setdefault(tuple(left), [])
        if any(all(a <= b for a, b in zip(other, now)) for other in others):
            return True
        others.append(now)
        return False

    def arrange(self, node_limit):
        """Start everything in the best order found.

        Returns how many tasks the search placed and whether it stopped before that order was proven best.
        """
        least, begun = self.bound(), []
        while self.ready:
            begun.append(self.begin(self.choices()[0]))
        best, order = self.reach, [index for index in self.log if self.held[index]]
        while begun:
            self.undo(begun.pop())
        nodes, stopped, seen = 0, False, {}
        levels = [iter(self.choices())] if best > least else []
        while levels:
            index = next(levels[-1], None)
            if index is None:
                levels.pop()
                if begun:
                    self.undo(begun.pop())
                continue
            if nodes >= node_limit:
                stopped = True
                break
            nodes += 1
            begun.append(self.begin(index))
            if self.ready:
                worth = self.bound() < best and not self._repeats(seen)
                levels.append(iter(self.choices() if worth else ()))
                continue
            if self.reach < best:
                best, order = self.reach, [index for index in self.log if self.held[index]]
            self.undo(begun.pop())
            if best == least:
                break
        while begun:
            self.undo(begun.pop())
        for index in order:
            self.begin(index)
        return nodes, stopped

    def latest(self, finish):
        """The latest start of every task in the same order that still ends at `finish`."""
        starts, hands_from, placed = self.start[:], finish, set()
        for index in reversed(self.log):
            followed = {*self.after[index], *(self.apart[index] & placed)}
            starts[index] = min((starts[later] for later in followed), default=finish) - self.span[index]
            if self.active[index]:
                hands_from = starts[index] = min(starts[index], hands_from - self.active[index])
            placed.add(index)
        return starts


def _in_order(tasks):
    """The tasks with each one after everything it waits for."""
    waiting = {task: len(task.waits_for) for task in tasks}
    after = {task: [] for task in tasks}
    for task in tasks:
        for prior in task.waits_for:
            after[prior].append(task)
    ordered = [task for task in tasks if not waiting[task]]
    for task in ordered:
        for later in after[task]:
            waiting[later] -= 1
            if not waiting[later]:
                ordered.append(later)
    if len(ordered) != len(tasks):
        raise ScheduleError("cycle", "These tasks wait for each other")
    return ordered


def _find_times(ordered):
    """Decide which tasks can have a start and a finish. Returns whether all of them can."""
    for task in ordered:
        task.after_untimed |= any(prior.loose or prior.after_untimed for prior in task.waits_for)
        task.starts = (task.settled and task.active is not None
                       and all(prior.finishes or prior.loose for prior in task.waits_for)
                       # The end of plating is the finish, which an earliest time would give away.
                       and not (task.kind == "plating" and task.after_untimed))
        if not task.finishes:
            task.reason = task.reason or "waits"
        elif task.after_untimed:
            task.reason = "after_untimed_step"
    return all(task.finishes for task in ordered)


def _signed(value):
    if not isinstance(value, str):
        raise ScheduleError("invalid_minutes", "Send a target as text, such as 45 or -5")
    size = _minutes(value.removeprefix("-"))
    return -size if value.startswith("-") else size


def _unit(values):
    """The parts of a minute that make every value a whole number."""
    unit = 1
    for value in values:
        unit = math.lcm(unit, value.denominator)
        if unit.bit_length() > MAX_BITS:
            raise ScheduleError("too_precise", "These minutes are too precise to add up")
    return unit


def solve(snapshot, *, plating_minutes, target=None, node_limit=10_000, recorded=frozenset(), apart=()):
    """Schedule one frozen cook session. See the module and E08A1a for what each field promises.

    `plating_minutes` and `target` are texts such as "5", "1/2" or "-30". Times count from the
    earliest moment work can start, and `target` is when plating should be over. At most
    `node_limit` tasks are placed while looking for a better order than the first, and as many again for the
    least that any order takes when a task in `apart` has no firm finish. `recorded` holds
    the scope IDs of the dishes and batches that are done. They get no tasks. `apart` holds groups of
    task IDs, and no two tasks of one group ever overlap. An ID that is no task here holds nothing.
    """
    plating, aim = _minutes(plating_minutes), None if target is None else _signed(target)
    tasks = _in_order(_tasks(snapshot, plating, recorded))
    named = {task.id: task for task in tasks if task.takes_time}
    groups = [group for group in ({named[name] for name in names if name in named} for names in apart) if len(group) > 1]
    firm = _find_times(tasks)
    unit = _unit([minutes for task in tasks for minutes in (task.active, task.passive) if minutes]
                 + ([aim] if aim else []))
    # Without a firm finish nobody knows until when a task holds its tool, so it gets no turn, and no start.
    # What its recorded minutes take is certain all the same. A first search counts that.
    turnless, with_turnless = {task for group in groups for task in group if task.starts and task.reason}, 0
    if turnless:
        trial = _Kitchen(tasks, unit, [{task for task in group if task.finishes} for group in groups])
        _, stopped = trial.arrange(node_limit)
        with_turnless = 0 if stopped else trial.reach
        for task in tasks:
            if task in turnless or not all(prior.finishes or prior.loose for prior in task.waits_for):
                task.starts = False
    kitchen = _Kitchen(tasks, unit, groups)
    nodes, stopped = kitchen.arrange(node_limit)
    starts, least, total = kitchen.start, max(kitchen.path), kitchen.reach if firm else None
    # No order is over sooner, whatever the missing minutes are. The cook has one pair of hands for all of them,
    # and each group has one tool.
    spans = dict(zip(tasks, kitchen.span))
    in_turn = max((sum(spans[task] for task in group) for group in groups), default=0)
    proven = (max(least, in_turn, with_turnless, sum(kitchen.active), 0 if stopped else kitchen.reach) if total is None else
              max(least, in_turn) if stopped else total)
    begin, outcome = 0, None
    if aim is not None:
        wanted = int(aim * unit)
        outcome = ("impossible" if wanted < proven else "met" if total is not None and total <= wanted else "unproven")
        begin, starts = (None, starts) if total is None else (wanted - total, kitchen.latest(wanted))

    def told(value):
        return None if value is None else str(Fraction(value, unit))

    ends = [start + span if task.finishes else None for (task, span), start in zip(spans.items(), starts)]
    # Ready is when the dish itself is done. A batch that is only a planned extra still delays serving.
    late = {task.dish_id for task in tasks if not task.finishes}
    ready = {dish["dish_id"]: None if dish["dish_id"] in late else
             max(end for task, end in zip(tasks, ends) if task.scope_id == dish["dish_id"] and end is not None)
             for dish in snapshot["dishes"] if dish["dish_id"] not in recorded}
    serving = max(end for task, end in zip(tasks, ends) if task.dish_id and end is not None) if firm else None
    return {"schema_version": 1, "preview_digest": snapshot["preview_digest"], "plating_minutes": str(plating),
            "target": None if aim is None else str(aim), "node_limit": node_limit, "start": told(begin),
            "finish": None if total is None or begin is None else told(begin + total), "total_minutes": told(total),
            "lower_bound": told(least), "proven_minutes": told(proven), "estimate": stopped, "nodes": nodes, "outcome": outcome,
            "dishes": [{"dish_id": name, "ready": told(done),
                        "hold_minutes": None if serving is None or done is None else told(serving - done)}
                       for name, done in ready.items()],
            "tasks": [{"id": task.id, "scope_id": task.scope_id, "kind": task.kind, "line_id": task.line_id,
                       "label": task.label, "cue": task.cue, "optional": task.optional,
                       "depends_on": sorted(prior.id for prior in task.waits_for),
                       "active_minutes": None if task.active is None else str(task.active),
                       "passive_minutes": None if task.passive is None else str(task.passive),
                       "start": told(start) if task.starts else None, "finish": told(end), "reason": task.reason}
                      for task, start, end in zip(tasks, starts, ends)]}
