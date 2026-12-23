"""E08A2: shared tools and oven temperatures in a cook session's schedule.

The solver's part is told in minutes from the start. The rest runs on E08A1b's clock, at 17:45 in New York.
"""
from fractions import Fraction
from itertools import combinations, permutations
import random

from tests.test_platform_e08a1a import action, dish, pair, planned as solved, times

BAKES = [dish("pie", action("bake", "0", "20")), dish("roast", action("bake", "0", "20"))]
TWO = ("pie:action:bake", "roast:action:bake")


# Solving with tasks kept apart


def test_exclusive_bakes_take_turns():
    plan = solved(*BAKES, apart=[TWO])
    assert (plan["finish"], plan["lower_bound"], plan["proven_minutes"], plan["estimate"]) == ("40", "20", "40", False)
    assert times(plan) == {("pie", "bake"): ("0", "20"), ("roast", "bake"): ("20", "40")}


def test_a_target_keeps_exclusive_tasks_apart():
    plan = solved(*BAKES, apart=[TWO], target="45")
    assert (plan["start"], plan["finish"], plan["outcome"]) == ("5", "45", "met")
    assert times(plan) == {("pie", "bake"): ("5", "25"), ("roast", "bake"): ("25", "45")}


def drawn(pick):
    """Up to 6 tasks, half of them without hands-on time, and the groups that need one tool each."""
    names = [f"t{n}" for n in range(pick.randint(2, 6))]
    actions = [action(name, pick.choice(["0", "0", "0", "1", "3/2", "5"]), pick.choice(["0", "1", "4", "9", "5/2"]),
                      after=[prior for prior in names[:n] if pick.random() < .2]) for n, name in enumerate(names)]
    return actions, [pick.sample(names, pick.randint(2, min(4, len(names)))) for _ in range(pick.randint(1, 3))]


def spans(actions):
    return {a["id"]: Fraction(a["active_minutes"]) + Fraction(a["passive_minutes"]) for a in actions}


def best_of_every_order(actions, groups):
    """The earliest finish, found without the solver.

    Every order of all tasks says who goes first wherever two need the same hands or tool. The rest is the
    longest path through what follows from that.
    """
    active, span = {a["id"]: Fraction(a["active_minutes"]) for a in actions}, spans(actions)
    before = {a["id"]: a["prerequisites"] for a in actions}
    kept = {pair for group in groups for pair in permutations(group, 2)}
    best = None
    for order in permutations(span):
        start = {}
        for name in order:
            if not all(prior in start for prior in before[name]):
                break
            start[name] = max([Fraction(), *(start[prior] + span[prior] for prior in before[name]),
                               *(start[one] + active[one] for one in start if active[one] and active[name]),
                               *(start[one] + span[one] for one in start if (one, name) in kept and span[name])])
        else:
            finish = max(start[name] + span[name] for name in span)
            best = finish if best is None else min(best, finish)
    return best


def check_allowed(plan, actions, groups):
    """Nothing starts before what it waits for, and nobody shares hands or a tool."""
    at = {line: (Fraction(start), Fraction(finish)) for (_, line), (start, finish) in times(plan).items()}
    active, span = {a["id"]: Fraction(a["active_minutes"]) for a in actions}, spans(actions)
    assert all(finish - start == span[name] for name, (start, finish) in at.items())
    assert all(at[prior][1] <= at[a["id"]][0] for a in actions for prior in a["prerequisites"])

    def apart(one, other):
        return one[0] >= other[1] or other[0] >= one[1] or one[0] == one[1] or other[0] == other[1]
    assert all(apart(at[one], at[other]) for group in groups for one, other in combinations(group, 2))
    busy = [(start, start + active[name]) for name, (start, _) in at.items()]
    assert all(apart(one, other) for one, other in combinations(busy, 2))


def ids(groups):
    return [[f"d:action:{name}" for name in group] for group in groups]


def test_small_graphs_with_tools_match_every_order():
    pick = random.Random(12)
    moved = improved = 0
    for _ in range(300):
        actions, groups = drawn(pick)
        best = best_of_every_order(actions, groups)
        plan = solved(dish("d", *actions), apart=ids(groups))
        assert not plan["estimate"] and Fraction(plan["finish"]) == Fraction(plan["proven_minutes"]) == best, (actions, groups)
        check_allowed(plan, actions, groups)
        first = solved(dish("d", *actions), apart=ids(groups), node_limit=0)
        check_allowed(first, actions, groups)
        assert Fraction(first["proven_minutes"]) <= best <= Fraction(first["finish"])
        assert first["estimate"] or Fraction(first["finish"]) == best
        # A target is met exactly when the best order meets it, and then keeps every rule too.
        for target, outcome in ((best, "met"), (best - Fraction(1, 2), "impossible")):
            back = solved(dish("d", *actions), apart=ids(groups), target=str(target))
            check_allowed(back, actions, groups)
            assert (Fraction(back["finish"]), back["outcome"]) == (target, outcome)
        moved += best > Fraction(solved(dish("d", *actions))["finish"])
        improved += Fraction(first["finish"]) > best
    assert moved > 50 and improved > 10


def test_a_missing_time_never_proves_too_much():
    """Take one time out. What the schedule then calls certain must hold for the real one."""
    pick = random.Random(13)
    for _ in range(300):
        actions, groups = drawn(pick)
        best = best_of_every_order(actions, groups)
        unknown = pick.choice(actions)
        name = pick.choice(["active_minutes", "passive_minutes"])
        partly = [{field: value for field, value in a.items() if a is not unknown or field != name} for a in actions]
        for limit in (0, 10_000):
            plan = solved(dish("d", *partly), apart=ids(groups), node_limit=limit)
            assert plan["finish"] is None and Fraction(plan["proven_minutes"]) <= best, (partly, groups)
            timed = [a for a in partly if times(plan)["d", a["id"]][1] is not None]
            held = [[each for each in group if each in {a["id"] for a in timed}] for group in groups]
            at = {line: found for (_, line), found in times(plan).items()}
            assert all(at[prior][1] is not None for a in timed for prior in a["prerequisites"])
            if timed:
                check_allowed({"tasks": [t for t in plan["tasks"] if t["finish"] is not None]}, timed, held)


def test_exclusive_minutes_are_a_proven_bound():
    late = solved(*BAKES, apart=[TWO], target="39")
    assert (late["outcome"], late["proven_minutes"], late["lower_bound"]) == ("impossible", "40", "20")
    assert solved(*BAKES, target="39")["outcome"] == "met"
    # The search stops at 39 minutes. 21 is possible, and the bakes alone take 20 and a half.
    short = [dish("pie", action("bake", "0", "10")), dish("roast", action("bake", "0", "21/2"))]
    stopped = solved(*pair(), *short, apart=[TWO], node_limit=0)
    assert (stopped["finish"], stopped["estimate"], stopped["lower_bound"], stopped["proven_minutes"]) == ("39", True, "20", "41/2")
    # With a time missing, what is recorded still counts.
    open_ended = dish("stew", action("braise", "5", None))
    names = [*TWO, "stew:action:braise"]
    for limit in (0, 10_000):
        assert solved(*BAKES, open_ended, apart=[names], node_limit=limit)["proven_minutes"] == "45"
        assert solved(*BAKES, open_ended, apart=[names], node_limit=limit, target="44")["outcome"] == "impossible"
        assert solved(*BAKES, open_ended, apart=[names], node_limit=limit, target="45")["outcome"] == "unproven"
    # What is recorded by now holds nothing.
    done = solved(*BAKES, apart=[TWO], recorded={"pie"}, target="20")
    assert (done["proven_minutes"], done["outcome"]) == ("20", "met")


def test_a_task_without_a_finish_gets_no_turn():
    for minutes in (("0", None), ("5", None), (None, "20")):
        open_ended = dish("stew", action("braise", *minutes), action("serve", "1", after=["braise"]))
        plan = solved(BAKES[0], open_ended, apart=[("pie:action:bake", "stew:action:braise")])
        assert times(plan) == {("pie", "bake"): ("0", "20"), ("stew", "braise"): (None, None), ("stew", "serve"): (None, None)}
        assert (plan["finish"], plan["total_minutes"]) == (None, None)
        assert {t["reason"] for t in plan["tasks"]} == {None, "no_time", "waits"}
    # On its own it starts as it always did.
    alone = solved(BAKES[0], dish("stew", action("braise", "0", None)))
    assert times(alone)["stew", "braise"] == ("0", None)
