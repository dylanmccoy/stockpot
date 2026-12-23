"""E08B: actual starts, delays and finished tasks in a cook session's schedule, and the guidance mode.

The solver's part is told in minutes from now. The rest runs on E08A1b's clock, at 17:45 in New York.
"""
from fractions import Fraction
from itertools import permutations
import random

from platform_app.schedule import Progress
from tests.test_platform_e08a1a import action, dish, planned as solved, times


# The solver, against every order

def cooked(pick):
    """Up to 5 tasks in the middle of cooking: some done, started, overdue or delayed, and some kept apart."""
    names = [f"t{n}" for n in range(pick.randint(2, 5))]
    actions = [action(name, pick.choice(["0", "0", "1", "3/2", "5", "8"]), pick.choice(["0", "1", "4", "9", "5/2"]),
                      after=[prior for prior in names[:n] if pick.random() < .3]) for n, name in enumerate(names)]
    groups = [pick.sample(names, pick.randint(2, min(3, len(names)))) for _ in range(pick.randint(0, 2))]
    progress = {}
    for name in names:
        kind, early = pick.random(), Fraction(-pick.randint(0, 12))
        if kind < .2:
            progress[name] = Progress(started=pick.choice([None, early - 3]), completed=early)
        elif kind < .5:
            progress[name] = Progress(started=early)
        elif kind < .7:
            progress[name] = Progress(not_before=Fraction(pick.randint(-3, 15)), added_passive=Fraction(pick.choice([0, 2])))
    return actions, groups, progress


def rules(actions, groups, progress):
    """What is fixed, and what each other task must wait for, worked out apart from the solver."""
    told = {a["id"]: progress.get(a["id"], Progress()) for a in actions}
    active = {a["id"]: Fraction(a["active_minutes"]) + told[a["id"]].added_active for a in actions}
    span = {a["id"]: active[a["id"]] + Fraction(a["passive_minutes"]) + told[a["id"]].added_passive for a in actions}
    fixed = {name: said.completed if said.completed is not None else max(Fraction(), said.started + span[name])
             for name, said in told.items() if said.completed is not None or said.started is not None}
    needs = {}
    for a in actions:
        # A task that the cook started early hands on what is still open before it.
        needs[a["id"]] = set(a["prerequisites"]).union(*(needs[prior] for prior in a["prerequisites"] if prior in fixed))
    running = {name for name in fixed if told[name].completed is None}
    kept = {pair for group in groups for pair in permutations(group, 2) if span[pair[0]] and span[pair[1]]}
    open_from, hands = {}, max([Fraction(), *(told[name].started + active[name] for name in running if active[name])])
    for name in span.keys() - fixed.keys():
        open_from[name] = max([Fraction(), told[name].not_before or Fraction(), *(fixed[prior] for prior in needs[name] if prior in fixed),
                               *(fixed[other] for other in running if (other, name) in kept)])
    return active, span, fixed, needs, kept, open_from, hands


def best_of_every_order(actions, groups, progress):
    active, span, fixed, needs, kept, open_from, hands = rules(actions, groups, progress)
    best = None
    for order in permutations(open_from):
        start = {}
        for name in order:
            if not all(prior in start or prior in fixed for prior in needs[name]):
                break
            start[name] = max([open_from[name], *(start[prior] + span[prior] for prior in needs[name] if prior in start),
                               *([hands, *(start[one] + active[one] for one in start if active[one])] if active[name] else []),
                               *(start[one] + span[one] for one in start if (one, name) in kept)])
        else:
            finish = max([*fixed.values(), *(start[name] + span[name] for name in start)])
            best = finish if best is None else min(best, finish)
    return best


def check_allowed(plan, actions, groups, progress, only=None):
    """Nothing that is fixed moved, and nothing else breaks a rule. `only` limits it to the tasks with a time."""
    active, span, fixed, needs, kept, open_from, hands = rules(actions, groups, progress)
    at = {line: (start and Fraction(start), finish and Fraction(finish)) for (_, line), (start, finish) in times(plan).items()}
    for name, end in fixed.items():
        assert at[name][1] == end or only is not None
        assert at[name][0] == (progress[name].started)
    left = [name for name in open_from if only is None or name in only]
    for name in left:
        start, finish = at[name]
        assert finish - start == span[name] and start >= open_from[name]
        assert not active[name] or start >= hands
        assert all(at[prior][1] <= start for prior in needs[name] if prior in open_from)
    for one, other in permutations(left, 2):
        first, second = sorted((one, other), key=lambda name: (at[name][0], at[name][1]))
        if active[one] and active[other]:
            assert at[first][0] + active[first] <= at[second][0]
        if (one, other) in kept:
            assert at[first][1] <= at[second][0]


def reported(progress):
    return {f"d:action:{name}": said for name, said in progress.items()}


def ids(groups):
    return [[f"d:action:{name}" for name in group] for group in groups]


def test_progress_matches_every_order():
    pick = random.Random(31)
    better = 0
    for _ in range(500):
        actions, groups, progress = cooked(pick)
        best = best_of_every_order(actions, groups, progress)
        options = {"apart": ids(groups), "progress": reported(progress)}
        plan = solved(dish("d", *actions), **options)
        case = actions, groups, progress
        assert not plan["estimate"] and Fraction(plan["finish"]) == Fraction(plan["proven_minutes"]) == best, case
        assert Fraction(plan["lower_bound"]) <= best, case
        check_allowed(plan, *case)
        first = solved(dish("d", *actions), node_limit=0, **options)
        check_allowed(first, *case)
        assert max(Fraction(first["proven_minutes"]), Fraction(first["lower_bound"])) <= best <= Fraction(first["finish"]), case
        better += Fraction(first["finish"]) > best
        for target, outcome in ((best + 7, "met"), (best, "met"), (best - Fraction(1, 2), "impossible")):
            aimed = solved(dish("d", *actions), target=str(target), **options)
            assert aimed["outcome"] == outcome, case
            if outcome == "met":
                check_allowed(aimed, *case)
                assert Fraction(aimed["finish"]) <= target
    assert better > 5


def test_a_missing_time_with_progress_proves_too_little():
    """Take one time out of a task that is not done. What is then called certain must hold for the real one."""
    pick = random.Random(32)
    seen = 0
    for _ in range(500):
        actions, groups, progress = cooked(pick)
        open_ones = [a for a in actions if progress.get(a["id"], Progress()).completed is None]
        if not open_ones:
            continue
        seen += 1
        best = best_of_every_order(actions, groups, progress)
        unknown, name = pick.choice(open_ones), pick.choice(["active_minutes", "passive_minutes"])
        partly = [{field: value for field, value in a.items() if a is not unknown or field != name} for a in actions]
        # Nobody knows how long a started one takes hands, so it takes none.
        assumed = [{**a, name: "0"} if a is unknown else a for a in actions]
        case = partly, groups, progress
        for limit in (0, 10_000):
            options = {"apart": ids(groups), "progress": reported(progress), "node_limit": limit}
            plan = solved(dish("d", *partly), **options)
            assert plan["finish"] is None and Fraction(plan["proven_minutes"]) <= best, case
            assert Fraction(plan["lower_bound"]) <= best, case
            timed = {line for (_, line), (_, finish) in times(plan).items() if finish is not None}
            check_allowed(plan, assumed, groups, progress, only=timed)
            if progress.get(unknown["id"], Progress()).started is not None:
                # It holds its tool until nobody knows when.
                _, _, fixed, _, kept, open_from, _ = rules(actions, groups, progress)
                assert all(times(plan)["d", name][0] is None for name in open_from if (unknown["id"], name) in kept), case
    assert seen > 200


def test_a_kept_plan_moves_only_what_must():
    """Cook on for a while after a plan. Every task keeps its start unless something at its new start forces it."""
    pick = random.Random(33)
    moved = other_order = 0
    for _ in range(500):
        actions, groups, progress = cooked(pick)
        before = solved(dish("d", *actions), apart=ids(groups))
        later = pick.randint(0, 6)
        former = {task["id"]: Fraction(task["start"]) - later for task in before["tasks"]}
        options = {"apart": ids(groups), "progress": reported(progress), "former": former}
        case = actions, groups, progress, former
        active, span, fixed, needs, kept, open_from, hands = rules(actions, groups, progress)
        plan = solved(dish("d", *actions), target="100000", **options)
        assert plan["outcome"] == "met" and plan["nodes"] == 0
        check_allowed(plan, actions, groups, progress)
        at = {line: (start and Fraction(start), Fraction(finish)) for (_, line), (start, finish) in times(plan).items()}
        for name in open_from:
            start, wanted = at[name][0], former[f"d:action:{name}"]
            assert start >= wanted, case
            if start > wanted:
                moved += 1
                ends = {open_from[name], *(at[prior][1] for prior in needs[name])}
                if active[name]:
                    ends |= {hands, *(at[one][0] + active[one] for one in open_from if active[one])}
                ends |= {at[one][1] for one in open_from if (one, name) in kept}
                assert start in ends, case
        # Without a target, or past it, the best order is used, but only if it is over sooner.
        best, finish = best_of_every_order(actions, groups, progress), Fraction(plan["finish"])
        free = solved(dish("d", *actions), **options)
        check_allowed(free, actions, groups, progress)
        assert Fraction(free["finish"]) == best and not free["estimate"], case
        assert times(free) == times(plan) or finish > best, case
        for target in (finish, finish - Fraction(1, 2)):
            aimed = solved(dish("d", *actions), target=str(target), **options)
            check_allowed(aimed, actions, groups, progress)
            assert aimed["outcome"] == ("met" if best <= target else "impossible"), case
            assert best <= Fraction(aimed["finish"]) <= max(target, best), case
            if finish <= target or finish == best:
                assert times(aimed) == times(plan), case
            other_order += times(aimed) != times(plan)
    assert moved > 100 and other_order > 50


def test_a_running_bake_counts_only_what_is_left():
    bakes = [dish("pie", action("bake", "0", "20")), dish("roast", action("bake", "0", "20"))]
    names = ["pie:action:bake", "roast:action:bake"]
    under_way = {names[0]: Progress(started=Fraction(-15))}
    plan = solved(*bakes, apart=[names], progress=under_way, target="30")
    assert (plan["proven_minutes"], plan["outcome"]) == ("25", "met")
    assert times(plan) == {("pie", "bake"): ("-15", "5"), ("roast", "bake"): ("10", "30")}
    assert solved(*bakes, apart=[names], progress=under_way, target="24")["outcome"] == "impossible"


def test_nothing_left_to_plan_is_no_error():
    bake = dish("pie", action("bake", "0", "20"))
    assert solved(bake, recorded={"pie"})["tasks"] == []
    over = solved(bake, progress={"pie:action:bake": Progress(completed=Fraction(-3))}, target="-5")
    assert (over["finish"], over["outcome"], over["start"]) == ("-3", "impossible", None)
