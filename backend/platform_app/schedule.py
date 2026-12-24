"""Work out when one cook starts each task of a frozen cook session, in minutes from the start.

Pure: `solve` reads a snapshot and returns a reply that `cook_sessions` can store. No clock, stock or
database. A task is active first, when it needs the cook, and passive after that, when it does not.
Missing minutes are never guessed. They count as nothing in the lower bound only, and nothing that
waits for them gets a time.

Tasks can be kept `apart`, because they need the same tool. Each then holds it from start to finish. Which of
them goes first is part of the search, also for a task that needs no hands.

What the cook reported is `Progress`. A task that was started or done keeps its times and leaves the search. The
rest works around it: around the hands and the tool it still takes, and what must be done after it. One that runs
past its recorded minutes is taken to end now. A later plan keeps the `former` starts, see `_Kitchen.keep`.
"""
from dataclasses import dataclass, field
from fractions import Fraction
import math
from urllib.parse import quote, unquote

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


def scope_of(name):
    """The dish or batch in a task's name."""
    return unquote(name.partition(":")[0])


@dataclass(frozen=True)
class Progress:
    """What the cook reported about one task. The moments are in minutes from the earliest one work can start."""

    started: Fraction | None = None
    completed: Fraction | None = None
    not_before: Fraction | None = None
    added_active: Fraction = Fraction()
    added_passive: Fraction = Fraction()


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
    # The written step that an action belongs to.
    step_id: str | None = None
    # Made for this dinner, while no action says when it is needed.
    unplaced: bool = False
    # A written step beside timed actions, which its recipe's links leave out. It withholds no time from
    # what follows, but marks it, so that nobody reads an earliest time as a firm one.
    loose: bool = False
    after_untimed: bool = False
    # Set once everything before it is known.
    starts: bool = False
    progress: Progress = Progress()
    # `waits_for`, and whatever is still open before those of them that the cook already started or did.
    needs: set = field(default_factory=set)

    @property
    def done(self):
        return self.progress.completed is not None

    @property
    def fixed(self):
        """Whether the cook started or did it, so nothing can move it."""
        return self.done or self.progress.started is not None

    @property
    def timed(self):
        return self.active is not None and self.passive is not None

    @property
    def finishes(self):
        return self.done or (self.starts and self.timed)

    @property
    def takes_time(self):
        """Whether it may. One without any time, left out or done holds no tool."""
        return not self.left_out and not self.done and (self.active != 0 or self.passive != 0)

    def report(self, progress):
        """Take over what the cook said. Once started, neither its links nor a missing order matter to it."""
        self.progress = progress
        if self.active is not None:
            self.active += progress.added_active
        if self.passive is not None:
            self.passive += progress.added_passive
        if self.fixed:
            self.settled = True
            if self.done or self.timed:
                self.reason = None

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

    def unsettle(self):
        """Withhold the times that a joined part leaves open, until it is done."""
        if all(task.done for part in self.within()[1:] for task in part.tasks):
            return
        for part in self.within()[1:]:
            for task in part.tasks:
                task.unplaced = True
        for task in self.tasks:
            if not task.fixed:
                task.settled = False
                task.reason = task.reason or "no_consuming_action"

    def within(self):
        """This part and every one that joined it, directly or not."""
        found = [self]
        for part in found:
            found += [other for other in part.joined if other not in found]
        return found

    def ends(self):
        """The tasks after which this part is done. Nothing else in it waits for them."""
        found = []
        for part in self.within():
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


def _part(scope_id, dish_id, document, selections, progress, problem=None):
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
        made.report(progress.get(made.id, Progress()))
        return made

    actions = {a["id"]: task("action", a["id"], a["label"], active=_recorded(a.get("active_minutes")),
                             passive=_recorded(a.get("passive_minutes")), cue=a.get("cue"), step_id=a["step_id"],
                             optional=bool(a.get("optional"))) for a in recorded}
    makers = {output["id"]: actions[a["id"]] for a in recorded for output in a.get("outputs", [])}
    for a in recorded:
        actions[a["id"]].waits_for = {
            *(actions[prior] for prior in a.get("prerequisites", []) if prior in actions),
            *(makers[item["source_id"]] for item in a.get("inputs", [])
              if item["source"] == "output" and item["source_id"] in makers)}
    linked = {a["step_id"] for a in recorded}
    steps = {name: task("step", name, written[name]) for name in written if name not in linked}
    # A step that is done holds nothing up any more.
    first = next((name for name, step in steps.items() if not step.done), None)
    if first is not None:
        order = list(written)
        later = set(order[order.index(first):])
        for a in recorded:
            actions[a["id"]].after_untimed = a["step_id"] in later and not actions[a["id"]].fixed
    for name in _left_out(recorded, document, selections):
        if actions[name].fixed:
            continue
        actions[name].left_out = True
        if problem or not graph.get("complete"):
            continue  # Nothing here gets a time, so the whole list stays.
        gone = actions.pop(name)
        for other in actions.values():
            if gone in other.waits_for:
                other.waits_for = other.waits_for - {gone} | gone.waits_for
    for step in steps.values():
        step.loose = step.settled and bool(actions) and not step.done
    tasks = [*actions.values(), *steps.values()]
    return _Part(tasks or [task("recipe", None, document["title"])], actions, document.get("components", []))


def _dish_tasks(dish, recorded, progress):
    """The tasks of a dish and its batches that are not `recorded` yet.

    Each batch is done before the action that uses it. Nothing waits for a recorded one, because it is made.
    """
    own = _part(dish["dish_id"], dish["dish_id"], dish["document"], dish.get("selections", {}), progress)
    # A batch with a problem has no planned lines, only what the cook chose for the uses it serves.
    chosen = {tuple(entry["path"]): entry["selections"] for entry in dish.get("component_choices", [])}
    batches = {batch["batch_id"]: _part(
        batch["batch_id"], dish["dish_id"], batch["document"],
        batch.get("selections") or next((chosen[path] for path in map(tuple, batch["paths"]) if path in chosen), {}),
        progress, batch["problem"]) for batch in dish["batches"]}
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
                unmade.report(progress.get(unmade.id, Progress()))
                tasks.append(unmade)
                sources.add(_Part([unmade]))
            action = part.actions.get(component.get("action_id"))
            if sources and action:
                waits.append((action, sources))
            elif sources:
                part.join(sources)
    # Every use has joined its recipe by now, so the end of each batch is known.
    for _, part in left:
        part.unsettle()
    for action, sources in waits:
        action.waits_for.update(task for source in sources for task in source.ends())
    return tasks


def _tasks(snapshot, plating, recorded, progress):
    """Every task left in the cook session, with plating after all the others."""
    tasks = [task for dish in snapshot["dishes"] for task in _dish_tasks(dish, recorded, progress)]
    if plating:
        waited_for = set().union(*(task.waits_for for task in tasks))
        last = _Task(None, None, "plating", None, "Plating", plating, Fraction(),
                     waits_for={task for task in tasks if task not in waited_for})
        last.report(progress.get(last.id, Progress()))
        tasks.append(last)
    return tasks


def _drawn(document):
    graph = document.get("engineering") or {}
    return bool(graph.get("complete") and graph.get("actions"))


def remaining(snapshot, recorded, progress, counted, waits):
    """The minutes left without a schedule, or None when the diagrams cannot tell, and those that timers hold dinner up.
    Quick enough for each read.

    The first is the longest chain of what is left, or all of its hands-on time if that is more: one cook has one pair of
    hands. `counted` holds the minutes that a timer has already counted for a step, by scope and step. They come off
    the action it times, so only when one action of the step is left. `waits` holds the minutes that a timer of a step
    still has to go. Nothing after that step starts sooner, even if the cook has checked it, and dinner is not ready
    sooner, even if no action belongs to the step.
    """
    held = max((minutes for (scope_id, _), minutes in waits.items() if scope_id not in recorded), default=Fraction())
    unknown = None, math.ceil(held)
    if not all(_drawn(part["document"]) for dish in snapshot["dishes"] for name, part in (
            (dish["dish_id"], dish), *((batch["batch_id"], batch) for batch in dish["batches"])) if name not in recorded):
        return unknown
    try:
        tasks = [task for dish in snapshot["dishes"] for task in _dish_tasks(dish, recorded, progress)]
    except ScheduleError:
        return unknown
    left, steps = {}, {}
    for task in tasks:
        if task.done or task.left_out:
            continue
        if task.kind != "action" or task.active is None or task.passive is None or task.reason or task.unplaced:
            return unknown
        left[task] = (task.active, task.passive)
        steps.setdefault((task.scope_id, task.step_id), []).append(task)
    for step, minutes in counted.items():
        if len(steps.get(step, ())) == 1:
            task, = steps[step]
            active, passive = left[task]
            left[task] = (active - min(active, max(minutes - passive, Fraction())), passive - min(passive, minutes))
    chains = _longest(tasks, {task: sum(minutes) for task, minutes in left.items()}, waits)
    if chains is None:
        return unknown
    held = max(held, chains[1])
    return math.ceil(max(chains[0], held, sum(active for active, _ in left.values()))), math.ceil(held)


def _longest(tasks, minutes, waits):
    """The length of the longest chain and of the longest that a timer starts, or None for a cycle.

    What is done takes no time but keeps the order. The last actions of a step end no sooner than its `waits`.
    """
    after = {task: [] for task in tasks}
    waiting = {task: 0 for task in tasks}
    for task in tasks:
        for prior in task.waits_for & after.keys():
            after[prior].append(task)
            waiting[task] += 1
    timed = {task: waits.get((task.scope_id, task.step_id), 0) for task in tasks
             if not any(later.step_id == task.step_id and later.scope_id == task.scope_id for later in after[task])}
    ends, held = dict.fromkeys(tasks, Fraction()), dict.fromkeys(tasks, Fraction())
    ready, placed = [task for task in tasks if not waiting[task]], 0
    while ready:
        task = ready.pop()
        placed += 1
        ends[task] = max(ends[task] + minutes.get(task, 0), timed.get(task, 0))
        held[task] = max(held[task] and held[task] + minutes.get(task, 0), timed.get(task, 0))
        for later in after[task]:
            ends[later], held[later] = max(ends[later], ends[task]), max(held[later], held[task])
            waiting[later] -= 1
            if not waiting[later]:
                ready.append(later)
    return (max(ends.values(), default=0), max(held.values(), default=0)) if placed == len(tasks) else None


@dataclass(frozen=True)
class _Around:
    """What the cook already started leaves for the rest: when each task can start at the soonest, until when hands are
    taken, and when dinner is ready at the soonest."""

    opens: dict
    free: int
    reach: int


class _Kitchen:
    """What the cook has started, in whole units of time, with one pair of hands and one of each tool.

    A task with hands-on time, or one that is kept apart from another, waits for its turn. Any other
    starts by itself. `tasks` are those that nobody started yet, `around` the others.
    """

    def __init__(self, tasks, unit, groups, around):
        def units(task, minutes):
            return 0 if task.left_out or minutes is None else int(minutes * unit)

        self.active = [units(task, task.active) for task in tasks]
        self.span = [active + units(task, task.passive) for task, active in zip(tasks, self.active)]
        place = {task: index for index, task in enumerate(tasks)}
        self.after = [[] for _ in tasks]
        # A task without a start counts one more, so it never becomes ready.
        self.waiting = [int(not task.starts) for task in tasks]
        for task in tasks:
            for prior in task.needs:
                if not prior.loose and not prior.fixed:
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
        self.start = [around.opens[task] for task in tasks]
        # As it was before anything started, for `keep` and `near`.
        self.opens, self.counts, self.around = self.start[:], self.waiting[:], around
        self.free, self.reach = around.free, around.reach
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
            # What never gets a start still takes its own path after this.
            followed = [starts[later] if later in placed else finish - self.path[later]
                        for later in {*self.after[index], *(self.apart[index] & placed)}]
            starts[index] = min(followed, default=finish) - self.span[index]
            if self.active[index]:
                hands_from = starts[index] = min(starts[index], hands_from - self.active[index])
            placed.add(index)
        return starts

    def keep(self, former):
        """Every task at its former start, moved later only as far as something forces it. Returns the starts and the end.

        Hands and tools go to whoever had them first, but a task that moved leaves its old place to the others.
        One without a former start comes last.
        """
        starts, waiting, end = self.opens[:], self.counts[:], self.around.reach
        placed, ready = [], {index for index, count in enumerate(waiting) if not count}
        while ready:
            index = min(ready, key=lambda i: (former[i] is None, former[i] or 0, i))
            ready.remove(index)
            at = starts[index] if former[index] is None else max(starts[index], former[index])
            if self.active[index]:
                at = max(at, self.around.free)
            while True:
                taken = [starts[other] + held for other in placed for held, own in (
                    (self.active[other], self.active[index]),
                    (self.span[other], self.span[index]) if other in self.apart[index] else (0, 0))
                    if held and own and starts[other] < at + own and at < starts[other] + held]
                if not taken:
                    break
                at = min(taken)
            starts[index] = at
            placed.append(index)
            end = max(end, at + self.path[index])
            for later in self.after[index]:
                starts[later] = max(starts[later], at + self.span[index])
                waiting[later] -= 1
                if not waiting[later]:
                    ready.add(later)
        return starts, end

    def near(self, former, finish):
        """The order found, still over at `finish`, with every task as close to its former start as that allows."""
        latest, starts, free, placed = self.latest(finish), self.opens[:], self.around.free, set()
        for index in self.log:
            wanted = starts[index] if former[index] is None else min(former[index], latest[index])
            starts[index] = max(starts[index], wanted, free if self.active[index] else wanted)
            if self.active[index]:
                free = starts[index] + self.active[index]
            for later in {*self.after[index], *(self.apart[index] - placed)}:
                starts[later] = max(starts[later], starts[index] + self.span[index])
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


def _find_needs(ordered):
    """What each task waits for by now. One that the cook started early passes on what is still open before it."""
    for task in ordered:
        task.needs = set(task.waits_for).union(*(prior.needs for prior in task.waits_for if prior.fixed))


def _find_times(ordered, blocked):
    """Decide which tasks can have a start and a finish. Returns whether all of them can."""
    for task in ordered:
        if task.fixed:
            task.starts = True
            continue
        task.after_untimed |= any(prior.loose or prior.after_untimed for prior in task.needs)
        task.starts = (task.settled and task.active is not None and task not in blocked
                       and all(prior.finishes or prior.loose for prior in task.needs)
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


def _least(left, spans, around, groups, units):
    """What no order can beat, whatever the missing minutes are: the longest path, one tool for each group and one
    pair of hands."""
    soonest, longest = {}, around.reach
    for task in left:
        soonest[task] = max([around.opens[task], *(soonest[prior] + spans[prior] for prior in task.needs
                                                   if prior in soonest and not prior.loose)])
        longest = max(longest, soonest[task] + spans[task])
    in_turn = [min(around.opens[task] for task in group) + sum(spans[task] for task in group) for group in groups if group]
    hands = [task for task in left if task.active and not task.left_out]
    in_hand = [max(around.free, min(around.opens[task] for task in hands)) + sum(units(task.active) for task in hands)] if hands else []
    return longest, max(in_turn, default=longest), max(in_hand, default=longest)


def solve(snapshot, *, plating_minutes, target=None, node_limit=10_000, recorded=frozenset(), apart=(), progress=None,
          former=None):
    """Schedule one frozen cook session. See the module and E08A1a for what each field promises.

    `plating_minutes` and `target` are texts such as "5", "1/2" or "-30". Times count from the
    earliest moment work can start, and `target` is when plating should be over. At most
    `node_limit` tasks are placed while looking for a better order than the first, and as many again for the
    least that any order takes when a task in `apart` has no firm finish. `recorded` holds
    the scope IDs of the dishes and batches that are done. They get no tasks. `apart` holds groups of
    task IDs, and no two tasks of one group ever overlap, unless the cook started both. An ID that is no task here
    holds nothing. `progress` maps task IDs to what the cook reported.

    `former` maps task IDs to the starts of the plan in force, or None. That plan is then kept, and tasks move later
    only as far as they must. Another order is searched for only if that misses the target or there is none, and taken
    only if it is over sooner. Such a plan is never dated back from a target.
    """
    plating, aim = _minutes(plating_minutes), None if target is None else _signed(target)
    progress = progress or {}
    tasks = _in_order(_tasks(snapshot, plating, recorded, progress))
    _find_needs(tasks)
    named = {task.id: task for task in tasks if task.takes_time}
    groups = [group for group in ({named[name] for name in names if name in named} for names in apart) if len(group) > 1]
    # Nobody knows until when these hold their tool, so nothing kept apart from them has a turn.
    blocked = {task for group in groups if any(other.fixed and not other.timed for other in group) for task in group}
    firm = _find_times(tasks, blocked)
    unit = _unit([minutes for task in tasks for minutes in (
        task.active, task.passive, task.progress.started, task.progress.completed, task.progress.not_before) if minutes]
                 + ([aim] if aim else []) + [start for start in (former or {}).values() if start])

    def units(minutes) -> int:
        return int(minutes * unit) if minutes else 0

    left = [task for task in tasks if not task.fixed]
    spans = {task: 0 if task.left_out else units(task.active) + units(task.passive) for task in tasks}
    # When each started task is over at the soonest. Its recorded minutes can have run out.
    over: dict[_Task, int] = {task: units(task.progress.completed) if task.done else max(0, units(task.progress.started) + spans[task])
            for task in tasks if task.fixed}
    opens = {task: max(0, units(task.progress.not_before),
                       *(over[prior] for prior in task.needs if prior.fixed and not prior.loose),
                       # One whose recorded minutes are none may need no tool at all.
                       *(over[other] for group in groups if task in group and spans[task] for other in group if other.fixed))
             for task in left}
    free = max((units(task.progress.started) + units(task.active) for task in over if task.active and not task.done), default=0)
    around = _Around(opens, max(0, free), max((*over.values(), 0) if left else over.values(), default=0))
    waiting = [{task for task in group if not task.fixed} for group in groups]
    # Without a firm finish nobody knows until when a task holds its tool, so it gets no turn, and no start.
    # What its recorded minutes take is certain all the same. A first search counts that.
    turnless, with_turnless = {task for group in waiting for task in group if len(group) > 1 and task.starts and task.reason}, 0
    if turnless:
        trial = _Kitchen(left, unit, [{task for task in group if task.finishes} for group in waiting], around)
        _, stopped = trial.arrange(node_limit)
        with_turnless = 0 if stopped else trial.reach
        for task in left:
            if task in turnless or not all(prior.finishes or prior.loose for prior in task.needs):
                task.starts = False
    kitchen = _Kitchen(left, unit, waiting, around)
    least, in_turn, in_hand = _least(left, spans, around, waiting, units)
    wanted = None if aim is None else int(aim * unit)
    places, kept = [], None
    if former is not None:
        places = [None if former.get(task.id) is None else units(former[task.id]) for task in left]
        kept = kitchen.keep(places)
    if kept and firm and wanted is not None and kept[1] <= wanted:
        (starts, reach), proven, nodes, stopped = kept, max(least, in_turn), 0, False
    else:
        nodes, stopped = kitchen.arrange(node_limit)
        reach = kitchen.reach
        proven = (max(least, in_turn, in_hand, with_turnless, 0 if stopped else reach) if not firm else
                  max(least, in_turn) if stopped else reach)
        if kept and kept[1] <= reach:
            starts, reach = kept
        elif kept:
            starts = kitchen.near(places, reach if wanted is None else max(reach, wanted))
        elif wanted is not None and firm and (reach <= wanted or not over):
            starts = kitchen.latest(wanted)
        else:
            starts = kitchen.start
    total = reach if firm else None
    outcome = None if wanted is None else (
        "impossible" if wanted < proven else "met" if total is not None and total <= wanted else "unproven")

    def told(value):
        return None if value is None else str(Fraction(value, unit))

    # The start and finish of each task, as far as they are known.
    span_of = {}
    for task, start in [*zip(left, starts), *((task, units(task.progress.started)) for task in over)]:
        known = task.starts and (not task.fixed or task.progress.started is not None)
        span_of[task] = (start if known else None,
                         None if not task.finishes else over[task] if task.fixed else start + spans[task])
    ends = {task: finish for task, (_, finish) in span_of.items() if finish is not None}
    first = min((units(each.started) for each in progress.values() if each.started is not None), default=None)
    if first is None and (firm or over):
        first = min((start for start, _ in span_of.values() if start is not None), default=None)
    elif first is None:
        first = 0 if wanted is None else None
    # Ready is when the dish itself is done. A batch that is only a planned extra still delays serving.
    late = {task.dish_id for task in tasks if not task.finishes}
    ready = {dish["dish_id"]: None if dish["dish_id"] in late else
             max(end for task, end in ends.items() if task.scope_id == dish["dish_id"])
             for dish in snapshot["dishes"] if dish["dish_id"] not in recorded}
    serving = max((end for task, end in ends.items() if task.dish_id), default=None) if firm else None
    return {"schema_version": 1, "preview_digest": snapshot["preview_digest"], "plating_minutes": str(plating),
            "target": None if aim is None else str(aim), "node_limit": node_limit, "start": told(first),
            "finish": told(max(ends.values(), default=None)) if firm else None, "total_minutes": told(total),
            "lower_bound": told(least), "proven_minutes": told(proven), "estimate": stopped, "nodes": nodes, "outcome": outcome,
            "dishes": [{"dish_id": name, "ready": told(done),
                        "hold_minutes": None if serving is None or done is None else told(serving - done)}
                       for name, done in ready.items()],
            "tasks": [{"id": task.id, "scope_id": task.scope_id, "kind": task.kind, "line_id": task.line_id,
                       "label": task.label, "cue": task.cue, "optional": task.optional,
                       "depends_on": sorted(prior.id for prior in task.waits_for),
                       "active_minutes": None if task.active is None else str(task.active),
                       "passive_minutes": None if task.passive is None else str(task.passive),
                       "start": told(span_of[task][0]), "finish": told(ends.get(task)), "reason": task.reason}
                      for task in tasks]}
