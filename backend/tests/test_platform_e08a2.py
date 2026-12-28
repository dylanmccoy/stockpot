"""E08A2: shared tools and oven temperatures in a cook session's schedule.

The solver's part is told in minutes from the start. The rest runs on E08A1b's clock, at 17:45 in New York.
"""
from fractions import Fraction
from itertools import combinations, permutations
import random

import pytest

from platform_app import equipment
from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write, installation, race_writes,
                                     recipe, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e05a import everything
from tests.test_platform_e07a import abandon, check, member, opened, step
from tests.test_platform_e07b import refusal, saved, start as start_timer, write
from tests.test_platform_e08a1a import action, dish, four_dishes, method, pair, planned as solved, times
from tests.test_platform_e08a1b import (URL, cooking, dusk, instant, kitchen, lines, planned, put, set_clock,
                                        shared_sauce, told, utc)
from tests.test_platform_e09b import done, review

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
            unlinked = solved(dish("d", *actions, steps=["extra"]), apart=ids(groups), node_limit=limit)
            assert Fraction(unlinked["proven_minutes"]) <= best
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
    # Its hands-on minutes still count: the cook bakes and fills for 20 minutes, after 30 that nobody can shorten.
    dishes = [dish("rolls", action("proof", "0", "30"), action("bake", "10", None, after=["proof"])),
              dish("tart", action("chill", "0", "30"), action("fill", "10", after=["chill"])), BAKES[1]]
    for apart in ((), [("rolls:action:bake", "roast:action:bake")]):
        assert solved(*dishes, apart=apart, target="45")["outcome"] == "impossible"
        assert solved(*dishes, apart=apart)["proven_minutes"] == "50"
    # On its own it starts as it always did.
    alone = solved(BAKES[0], dish("stew", action("braise", "0", None)))
    assert times(alone)["stew", "braise"] == ("0", None)


# Reading equipment and temperature


@pytest.mark.parametrize("text, oven", [
    *((text, True) for text in ("Oven", " oven ", "Preheated oven", "the oven", "oven, sheet pan", "Sheet pan; hot oven",
                                "convection oven", "oven and roasting tin", "roasting tin + oven", "gas oven with a rack")),
    *((text, False) for text in ("Dutch oven", "toaster oven", "oven-safe skillet", "microwave oven", "oven mitts", "oven rack",
                                 "oven or grill", "no oven", "not the oven", "pizza oven", "ovenproof dish", "two ovens",
                                 "cast iron or Dutch oven", "Dutch  oven", "sheet pan", "oven?", "ovens", "")),
])
def test_only_a_plain_oven_is_an_oven(text, oven):
    assert equipment.names_oven(text) is oven


@pytest.mark.parametrize("text, value", [
    ("180 °C", (180, "C")), ("180C", (180, "C")), ("356 degrees F", (356, "F")), (" 350 °F ", (350, "F")), ("180º c", (180, "C")),
    ("177.5 degrees Celsius", (Fraction(355, 2), "C")), ("350 Fahrenheit", (350, "F")), ("1 degree C", (1, "C")), ("180 ℃", (180, "C")),
    *((text, None) for text in (
        "180–200 °C", "180-200 C", "hot", "180", "180°", "about 180 °C", "180 °C fan", "350 °F (180 °C)", None, "", "low, 90 °C",
        "180 °C or 350 °F", "180 °C then 200 °C", "Gas mark 4", "4", "180 °C.", "-5 °C", "1/2 C", "18O °C", "medium-high", "180 K",
        "at least 180 °C", "up to 180 °C", "1,80 °C", "١٨٠ °C", "180 °C\n200 °C")),
])
def test_temperatures_are_read_only_when_clear(text, value):
    assert equipment.heat(text) == value


# Overlaps on the clock. The dishes are named mash, asparagus, sauce, steak and untimed, whatever they are.


def baked(heat="180 °C", active="0", passive="20", tool="Oven", **fields):
    """A dish of one task that needs a tool."""
    return method(action("bake", active, passive, **{name: value for name, value in
                                                     (("equipment", tool), ("temperature", heat)) if value}, **fields))


def answer(*dishes, use="exclusive", heat=None, tool="Oven", line="bake"):
    return {"task_ids": [f"{name}:action:{line}" for name in dishes], "tool": tool, "use": use, "temperature": heat}


def overlaps(shown):
    """Each conflict's cause, dishes, start and finish."""
    return [(each["cause"], *each["dish_ids"], each["start_at"], each["finish_at"]) for each in shown["conflicts"]]


def plan(client, *dishes, answers=(), version=1, **options):
    identity, _ = cooking(client, *dishes)
    return planned(client, identity, version, **{"plating_minutes": "0", "equipment_answers": list(answers), **options})


def test_a_confirmed_oven_is_shared(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked())
    asked = planned(client, identity, plating_minutes="0")
    assert overlaps(asked) == [("capacity", "asparagus", "mash", utc("17:45"), utc("18:05"))]
    assert (asked["finish_at"], asked["equipment_answers"]) == (utc("18:05"), [])
    room = [answer("mash", "asparagus", use="shared", tool=" The big oven ")]
    reply = saved(put(client, identity, 2, plating_minutes="0", equipment_answers=room), 3)
    shown = reply["schedule"]
    assert shown["finish_at"] == utc("18:05") and shown["conflicts"] == []
    assert shown["equipment_answers"] == room and opened(client, identity)["schedule"] == shown
    assert {(t["equipment"], t["temperature"]) for t in shown["tasks"]} == {("Oven", "180 °C")}


def test_a_conflict_names_dishes_times_and_temperatures(kitchen):
    client = kitchen.register()
    # The second bake waits 5 minutes for its own work.
    late = method(action("mix", "5"), action("bake", "0", "20", after=["mix"], equipment="Preheated oven", temperature="220 °C"))
    shown = plan(client, baked(), late)
    assert shown["conflicts"] == [{
        "cause": "temperature", "task_ids": ["mash:action:bake", "asparagus:action:bake"], "dish_ids": ["mash", "asparagus"],
        "start_at": utc("17:50"), "finish_at": utc("18:05")}]
    assert {t["id"]: (t["label"], t["equipment"], t["temperature"]) for t in shown["tasks"]} == {
        "mash:action:bake": ("Bake", "Oven", "180 °C"), "asparagus:action:mix": ("Mix", None, None),
        "asparagus:action:bake": ("Bake", "Preheated oven", "220 °C")}
    # Every largest set is one conflict: two that only the first task joins, and none for its parts.
    three = method(action("wait", "0", "10"), action("bake", "0", "20", after=["wait"], equipment="Oven", temperature="180 °C"))
    early = method(action("bake", "0", "10", equipment="Oven", temperature="180 °C"))
    identity = cook_session(client, [dish_of(recipe(client, f"set-{n}", {**document, "title": name}), id=name) for n, (name, document) in
                                     enumerate((("a", baked()), ("b", early), ("c", three)))], operation="sets")["id"]
    assert overlaps(planned(client, identity, operation="sets-1")) == [
        ("capacity", "a", "b", utc("17:45"), utc("17:55")), ("capacity", "a", "c", utc("17:55"), utc("18:05"))]


def test_incompatible_bakes_take_turns(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked("220 °C"))
    for version, use in enumerate(("shared", "exclusive"), 1):
        shown = planned(client, identity, version, plating_minutes="0", equipment_answers=[answer("mash", "asparagus", use=use)])
        assert (shown["finish_at"], shown["conflicts"]) == (utc("18:25"), [])
    preheat = method(action("preheat", "0", "10", equipment="Oven", temperature="180 °C"),
                     action("bake", "0", "20", after=["preheat"], equipment="Oven", temperature="180 °C"))
    session = cook_session(client, [dish_of(recipe(client, f"pre-{n}", {**document, "title": name}), id=name) for n, (name, document) in
                                    enumerate((("a", preheat), ("b", baked("220 °C"))))], operation="preheat")["id"]
    apart = {**answer("a", "b", use="shared"), "task_ids": ["a:action:preheat", "a:action:bake", "b:action:bake"]}
    shown = planned(client, session, operation="preheat-1", plating_minutes="0", equipment_answers=[apart])
    assert (shown["finish_at"], shown["conflicts"]) == (utc("18:35"), [])


def test_an_answer_makes_the_dinner_late(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked("220 °C"))
    asked = planned(client, identity, plating_minutes="0", ready_by_at=utc("18:10"))
    assert (asked["outcome"], asked["late_minutes"], len(asked["conflicts"])) == ("met", None, 1)
    shown = planned(client, identity, 2, plating_minutes="0", ready_by_at=utc("18:10"),
                    equipment_answers=[answer("mash", "asparagus")])
    assert (shown["outcome"], shown["late_minutes"], shown["finish_at"]) == ("impossible", "15", utc("18:25"))
    assert sorted(lines(shown).values()) == [(utc("17:45"), utc("18:05")), (utc("18:05"), utc("18:25"))]
    # Backward from a target that is met, the two still take turns.
    met = planned(client, identity, 3, plating_minutes="0", ready_by_at=utc("18:30"),
                  equipment_answers=[answer("mash", "asparagus")])
    assert (met["outcome"], met["slack_minutes"], met["conflicts"]) == ("met", "5", [])
    assert sorted(lines(met).values()) == [(utc("17:50"), utc("18:10")), (utc("18:10"), utc("18:30"))]


def test_an_exclusive_pan_is_held_to_the_end(kitchen):
    client = kitchen.register()
    first = baked(None, "5", "5", "Large pan")
    second = method(action("bake", "5", "5", equipment=" large PAN"))
    identity, _ = cooking(client, first, second)
    asked = planned(client, identity, plating_minutes="0")
    assert lines(asked) == {("asparagus", "bake"): (utc("17:45"), utc("17:55")), ("mash", "bake"): (utc("17:50"), utc("18:00"))}
    assert overlaps(asked) == [("same_tool", "asparagus", "mash", utc("17:50"), utc("17:55"))]
    shown = planned(client, identity, 2, plating_minutes="0", equipment_answers=[answer("mash", "asparagus", tool="Pan")])
    assert lines(shown) == {("asparagus", "bake"): (utc("17:45"), utc("17:55")), ("mash", "bake"): (utc("17:55"), utc("18:05"))}
    # They touch at 17:55, which is no conflict. Both are served when the later one is done.
    assert shown["conflicts"] == [] and shown["finish_at"] == utc("18:05")
    assert {row["dish_id"]: row["hold_minutes"] for row in shown["dishes"]} == {"mash": "0", "asparagus": "10"}


def test_only_like_labels_and_ovens_are_compared(kitchen):
    client = kitchen.register()
    shown = plan(client, baked(tool="Dutch oven"), baked(tool="oven, sheet pan"), baked(tool="Skillet"),
                 baked(tool="skillet "), baked(tool="Toaster oven"))
    assert overlaps(shown) == [("same_tool", "sauce", "steak", utc("17:45"), utc("18:05"))]
    assert [t["equipment"] for t in shown["tasks"]] == ["Dutch oven", "oven, sheet pan", "Skillet", "skillet ", "Toaster oven"]


def test_an_unclear_temperature_needs_the_cook(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked("hot"), baked())

    def asked(version, heat, use="shared"):
        return planned(client, identity, version, plating_minutes="0",
                       equipment_answers=[answer("mash", "asparagus", use=use, heat=heat)])
    unclear = [("unclear_temperature", "asparagus", "mash", utc("17:45"), utc("18:05"))]
    open_question = planned(client, identity, plating_minutes="0")
    assert overlaps(open_question) == unclear and open_question["unclear_task_ids"] == ["mash:action:bake"]
    assert overlaps(asked(2, None)) == unclear
    assert overlaps(asked(3, "180 °C")) == [] and asked(4, "180 °C")["finish_at"] == utc("18:05")
    # What the cook says of the unclear one does not match the other, so they cannot share.
    apart = asked(5, "220 °C")
    assert (apart["conflicts"], apart["finish_at"]) == ([], utc("18:25"))


def test_enough_tools_keep_the_dinner_on_time(kitchen):
    client = kitchen.register()
    dishes = [each["document"] for each in four_dishes()]
    for document in dishes:
        document["engineering"]["actions"][0].update(equipment="Oven", temperature="180 °C")
    identity, _ = cooking(client, *dishes)
    names = ["mash:action:boil", "asparagus:action:roast", "sauce:action:simmer", "steak:action:sear"]
    room = {**answer(use="shared"), "task_ids": names}
    shown = planned(client, identity, ready_by_at=utc("18:30"), equipment_answers=[room])
    assert (shown["start_at"], shown["finish_at"], shown["outcome"], shown["conflicts"]) == (
        utc("17:45"), utc("18:30"), "met", [])


def test_a_shared_answer_covers_only_its_tasks_together(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked(), baked())
    pairs = [answer(*names, use="shared") for names in combinations(("mash", "asparagus", "sauce"), 2)]
    three = [("capacity", "asparagus", "mash", "sauce", utc("17:45"), utc("18:05"))]
    assert overlaps(planned(client, identity, plating_minutes="0", equipment_answers=pairs)) == three
    whole = planned(client, identity, 2, plating_minutes="0", equipment_answers=[answer("mash", "asparagus", "sauce", use="shared")])
    assert whole["conflicts"] == []
    # It says nothing about another cook session of the same recipes.
    dishes = [{"id": d["dish_id"], "recipe_id": d["recipe_id"], "revision_id": d["revision_id"]}
              for d in opened(client, identity)["snapshot"]["dishes"]]
    other = cook_session(client, [dish_of({"id": d["recipe_id"], "revision_id": d["revision_id"]}, id=d["id"]) for d in dishes],
                         operation="again")["id"]
    fresh = planned(client, other, operation="again-1", plating_minutes="0")
    assert overlaps(fresh) == three and fresh["equipment_answers"] == []


def test_matching_temperatures_overlap(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked("180C"), baked("220 °C"))
    asked = planned(client, identity, plating_minutes="0")
    assert overlaps(asked) == [("temperature", "asparagus", "mash", "sauce", utc("17:45"), utc("18:05"))]
    shown = planned(client, identity, 2, plating_minutes="0",
                    equipment_answers=[answer("mash", "asparagus", "sauce", use="shared")])
    at = lines(shown)
    assert at["mash", "bake"] == at["asparagus", "bake"] != at["sauce", "bake"]
    assert (shown["finish_at"], shown["conflicts"]) == (utc("18:25"), [])


@pytest.mark.parametrize("one, other, cause", [
    ("180 °C", "180 °C", "capacity"), ("180 °C", "350 °F", "capacity"), ("180 °C", "400 °F", "temperature"),
    ("180 °C", "185 °C", "temperature"), ("350 °F", "356 °F", "temperature"), ("185 °C", "356 °F", "capacity"),
    ("185.1 °C", "356 °F", "temperature"), ("180 °C", "180–200 °C", "unclear_temperature"), (None, None, "unclear_temperature"),
    ("hot", "hot", "unclear_temperature")])
def test_each_conflict_gives_its_cause(kitchen, one, other, cause):
    client = kitchen.register()
    assert [each["cause"] for each in plan(client, baked(one), baked(other))["conflicts"]] == [cause]
    if one is None:
        assert [each["cause"] for each in plan_more(client, baked("180 °C"), baked("hot"), baked("220 °C"))] == ["temperature"]


def plan_more(client, *dishes):
    """The conflicts of a second cook session, whose recipes have other names."""
    names = [f"extra{n}" for n in range(len(dishes))]
    made = [recipe(client, name, {**document, "title": name}) for name, document in zip(names, dishes)]
    identity = cook_session(client, [dish_of(each, id=name) for name, each in zip(names, made)], operation="more")["id"]
    return planned(client, identity, operation="more-1")["conflicts"]


def test_missing_times_claim_nothing_about_tools(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked(), baked(passive=None), baked(active=None))
    now = planned(client, identity, plating_minutes="0")
    assert overlaps(now) == [("capacity", "asparagus", "mash", utc("17:45"), utc("18:05"))]
    assert lines(now)["sauce", "bake"] == (utc("17:45"), None)
    evening = planned(client, identity, 2, plating_minutes="0", ready_by_at=utc("21:00"))
    assert (evening["outcome"], overlaps(evening)) == ("unproven", [("capacity", "asparagus", "mash", None, None)])
    assert set(lines(evening).values()) == {(None, None)} and told(evening) == {"latest_start_at": utc("20:40")}
    # Kept apart, the two without a finish get no start, and the timed ones keep theirs.
    turns = planned(client, identity, 3, plating_minutes="0", equipment_answers=[answer("mash", "asparagus", "sauce", "steak")])
    assert lines(turns) == {("asparagus", "bake"): (utc("17:45"), utc("18:05")), ("mash", "bake"): (utc("18:05"), utc("18:25")),
                            ("sauce", "bake"): (None, None), ("steak", "bake"): (None, None)}
    # The three recorded waits take 60 minutes one after the other.
    assert told(turns) == {"earliest_finish_at": utc("18:45")} and turns["conflicts"] == []


def test_an_earliest_time_is_no_turn_at_a_tool(kitchen):
    client = kitchen.register()
    # The bake waits for a filling that has no time, so it starts at 17:45 at the earliest.
    pie = method(action("bake", "0", "20", equipment="Oven", temperature="220 °C"),
                 action("glaze", "5", after=["bake"], equipment="Brush"))
    pie["steps"].insert(0, {"id": "temp:filling", "text": "Make the filling."})
    rested = method(action("rest", "0", "20"), action("bake", "0", "20", after=["rest"], equipment="Oven", temperature="180 °C"))
    identity, _ = cooking(client, pie, baked(), rested)

    def told_of(shown):
        return {(t["scope_id"], t["line_id"]): (t["start_at"], t["finish_at"], t["reason"]) for t in shown["tasks"]}
    late = "after_untimed_step"
    asked = planned(client, identity, plating_minutes="0")
    assert told_of(asked)["mash", "bake"] == (utc("17:45"), utc("18:05"), late) and overlaps(asked) == []
    turns = planned(client, identity, 2, plating_minutes="0", equipment_answers=[answer("mash", "asparagus", "sauce")])
    found = told_of(turns)
    # Nobody can say when its turn is. The two with times keep them, and never wait for it.
    assert found["mash", "bake"] == found["mash", "glaze"] == (None, None, late)
    assert found["asparagus", "bake"] == (utc("17:45"), utc("18:05"), None)
    assert found["sauce", "bake"] == (utc("18:05"), utc("18:25"), None)
    # The three bakes still take an hour between them, and the glaze follows one of them.
    assert told(turns)["earliest_finish_at"] == utc("18:45")


def test_no_answers_change_no_schedule(kitchen):
    client = kitchen.register()
    plain = [each["document"] for each in four_dishes()]
    tooled = [method(*({**a, "equipment": "Oven", "temperature": heat} for a in document["engineering"]["actions"]))
              for document, heat in zip(plain, ("180 °C", "220 °C", "hot", "90 °C"))]
    dishes = {name: [dish_of(recipe(client, f"{name}-{n}", {**document, "title": f"Dish {n}"}), id=f"d{n}")
                     for n, document in enumerate(documents)] for name, documents in (("plain", plain), ("tooled", tooled))}
    shown = {}
    for name, chosen in dishes.items():
        identity = cook_session(client, chosen, operation=name)["id"]
        shown[name] = [planned(client, identity, version, operation=f"save-{name}-{version}", ready_by_at=target)
                       for version, target in enumerate((None, utc("18:30"), utc("18:29"), utc("22:00")), 1)]
    new = {"equipment", "temperature", "conflicts", "equipment_answers", "preview_digest",
           "unclear_task_ids"}
    without = [[{**{field: value for field, value in each.items() if field not in new},
                 "tasks": [{field: value for field, value in task.items() if field not in new} for task in each["tasks"]]}
                for each in shown[name]] for name in shown]
    assert without[0] == without[1]
    assert [each["outcome"] for each in shown["tooled"]] == [None, "met", "impossible", "met"]
    assert all(each["conflicts"] for each in shown["tooled"]) and not any(each["conflicts"] for each in shown["plain"])


def test_a_schedule_says_why_two_tasks_take_turns(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked("180 °C"), baked("220 °C"), baked("356 °F"))
    mash, asparagus, sauce = (f"{name}:action:bake" for name in ("mash", "asparagus", "sauce"))
    assert planned(client, identity)["takes_turns"] == []
    room = planned(client, identity, 2, equipment_answers=[answer("mash", "asparagus", "sauce", use="shared")])
    # 180 °C and 356 °F are one temperature.
    assert room["takes_turns"] == [{"task_ids": [asparagus, mash], "because": "temperature"},
                                   {"task_ids": [asparagus, sauce], "because": "temperature"}]
    said = planned(client, identity, 3, equipment_answers=[answer("sauce", "mash")])
    assert said["takes_turns"] == [{"task_ids": [mash, sauce], "because": "answer"}]


def test_the_stricter_answer_holds(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked(), baked())
    room, apart = answer("mash", "asparagus", "sauce", use="shared"), answer("mash", "asparagus")
    for version, answers in enumerate(([room, apart], [apart, room]), 1):
        shown = planned(client, identity, version, plating_minutes="0", equipment_answers=answers)
        at = lines(shown)
        assert (shown["finish_at"], shown["conflicts"], shown["equipment_answers"]) == (utc("18:25"), [], answers)
        assert at["mash", "bake"][0] != at["asparagus", "bake"][0]


def test_answers_outlive_a_recorded_dish(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked(), baked())
    answers = [answer("mash", "asparagus", "sauce")]
    assert planned(client, identity, plating_minutes="0", equipment_answers=answers)["finish_at"] == utc("18:45")
    session = {"id": identity}
    done(client, session, review(client, session, "mash", version=2), version=2)
    rest = planned(client, identity, 3, plating_minutes="0", equipment_answers=answers)
    assert (rest["finish_at"], rest["equipment_answers"], rest["conflicts"]) == (utc("18:25"), answers, [])
    done(client, session, review(client, session, "asparagus", version=4, operation="second-review"), version=4, operation="second")
    assert planned(client, identity, 5, plating_minutes="0", equipment_answers=answers)["finish_at"] == utc("18:05")


def test_an_answer_can_uncover_another_overlap(kitchen):
    client = kitchen.register()
    # Sauce rests first, so it only meets a bake that had to wait.
    later = method(action("rest", "0", "20"), action("bake", "0", "20", after=["rest"], equipment="Oven", temperature="180 °C"))
    identity, _ = cooking(client, baked(), baked(), later)
    asked = planned(client, identity, plating_minutes="0")
    assert overlaps(asked) == [("capacity", "asparagus", "mash", utc("17:45"), utc("18:05"))]
    apart = answer("asparagus", "mash")
    moved = planned(client, identity, 2, plating_minutes="0", equipment_answers=[apart])
    assert overlaps(moved) == [("capacity", "mash", "sauce", utc("18:05"), utc("18:25"))]
    both = [apart, answer("mash", "sauce")]
    last = planned(client, identity, 3, plating_minutes="0", equipment_answers=both)
    assert last["equipment_answers"] == both and lines(last)["mash", "bake"] != lines(last)["sauce", "bake"]


# Refusals


INVALID_ANSWERS = [
    None, [answer("mash")], [answer("mash", "mash")], [answer(*(f"d{n}" for n in range(101)))],
    [answer("mash", "asparagus", tool="")], [answer("mash", "asparagus", tool="  ")], [answer("mash", "asparagus", tool="x" * 301)],
    [answer("mash", "asparagus", use="maybe")], [answer("mash", "asparagus", use=None)],
    [answer("mash", "asparagus"), answer("asparagus", "mash", use="shared")],
    *([answer("mash", "asparagus", use="shared", heat=heat)] for heat in ("hot", "180", "180–200 °C", "", 180)),
    [answer("mash", "asparagus", heat="180 °C")], [answer("sauce", "steak", use="shared", heat="180 °C", tool="Pan")],
    [answer("mash", "sauce")], [answer("mash", "untimed")], [answer("mash", "nobody")], [answer("mash", "asparagus", line="none")],
    [{**answer("mash", "asparagus"), "task_ids": ["mash:action:bake", "plating"]}],
    [{**answer("mash", "asparagus"), "task_ids": ["mash:action:bake", "asparagus:step:bake"]}],
    [{**answer("mash", "asparagus"), "count": 2}],
    *([{field: value for field, value in answer("mash", "asparagus").items() if field != name}]
      for name in ("task_ids", "tool", "use", "temperature")),
    [{**answer("mash", "asparagus"), "task_ids": ["mash:action:bake", f"{'x' * 4001}"]}]]


def test_invalid_answers_are_refused(kitchen):
    client = kitchen.register()
    pans = [baked(None, tool="Pan") for _ in range(2)]
    identity, _ = cooking(client, baked(), baked(), *pans, baked(None, tool=None))
    kept = [answer("mash", "asparagus")]
    planned(client, identity, equipment_answers=kept)
    before = everything(kitchen)
    for answers in INVALID_ANSWERS:
        response = put(client, identity, 2, equipment_answers=answers)
        assert response.status_code == 422, (answers, response.text)
        assert response.json()["detail"]["code"] == "invalid_request", answers
        assert everything(kitchen) == before, answers
    assert opened(client, identity)["schedule"]["equipment_answers"] == kept


def test_an_answer_from_another_cook_session_is_refused(kitchen):
    client = kitchen.register()
    identity, made = cooking(client, baked(), baked())
    other = cook_session(client, [dish_of(each, id=name) for name, each in zip(("lunch", "supper"), made)], operation="other")["id"]
    before = everything(kitchen)
    for asked in (["lunch:action:bake", "supper:action:bake"], ["mash:action:bake", "lunch:action:bake"]):
        response = put(client, identity, 1, "-".join(asked), equipment_answers=[{**answer("a", "b"), "task_ids": asked}])
        assert (response.status_code, response.json()["detail"]["code"]) == (422, "invalid_request")
    assert everything(kitchen) == before
    planned(client, other, equipment_answers=[answer("lunch", "supper")])


def test_at_most_500_answers(kitchen):
    client = kitchen.register()
    whole = method(*(action(f"a{n}", "0", "1", equipment="Oven", temperature="180 °C") for n in range(34)))
    identity, _ = cooking(client, whole)
    pairs = [{**answer(use="shared"), "task_ids": [f"mash:action:a{one}", f"mash:action:a{other}"]}
             for one, other in combinations(range(34), 2)]
    assert put(client, identity, 1, "over", equipment_answers=pairs[:501]).status_code == 422
    assert planned(client, identity, equipment_answers=pairs[:500])["equipment_answers"] == pairs[:500]


# What it leaves alone


def test_answers_write_nothing_else(kitchen):
    client = kitchen.register()
    identity, made = cooking(client, baked(), baked())
    before = everything(kitchen)
    planned(client, identity, equipment_answers=[answer("mash", "asparagus")])
    after = everything(kitchen)
    # No equipment list, no observation and no change to a recipe.
    assert {name for name in after if after[name] != before[name]} == {"cook_sessions", "cook_session_schedules", "operations"}
    assert "Oven" in "".join(map(str, after["cook_session_schedules"]))


def test_answers_move_no_timer(kitchen, dusk):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked())
    planned(client, identity)
    timers = saved(start_timer(client, identity, 2), 3)["timers"]
    set_clock(dusk, "17:47")
    reply = saved(put(client, identity, 3, equipment_answers=[answer("mash", "asparagus")]), 4)
    assert reply["timers"] == timers and reply["schedule"]["conflicts"] == []
    assert opened(client, identity)["timers"][0]["deadline_at"] == timers[0]["deadline_at"]


def test_a_shared_batch_names_its_dish(kitchen):
    client = kitchen.register()
    red = recipe(client, "red", {**baked(), "title": "Red", "outputs": [
        {"id": "temp:red", "label": "Red", "yield": {"amount": "400", "unit": "g"}}]})
    dish_made = recipe(client, "pie", {**method(action("fill", "5"), components=[use(red, "200", action_id="fill")]), "title": "Pie"})
    side = recipe(client, "side", {**baked("hot"), "title": "Side"})
    identity = cook_session(client, [dish_of(dish_made, id="pie"), dish_of(side, id="side")])["id"]
    found, = planned(client, identity, plating_minutes="0")["conflicts"]
    assert sorted(found["dish_ids"]) == ["pie", "side"] and found["cause"] == "unclear_temperature"
    turns = planned(client, identity, 2, plating_minutes="0", equipment_answers=[
        {**answer(), "task_ids": found["task_ids"]}])
    # The batch bakes first, so its dish can go on while the side bakes.
    assert (turns["finish_at"], turns["conflicts"]) == (utc("18:25"), [])


# Devices, failures and files


def test_answers_stay_in_their_household(kitchen):
    client, stranger, guest = kitchen.register(), kitchen.register("bob"), kitchen.client()
    identity, _ = cooking(client, baked(), baked())
    room = [answer("mash", "asparagus", use="shared")]
    planned(client, identity, equipment_answers=room)
    before = everything(kitchen)
    for who, status in ((stranger, 404), (guest, 401)):
        assert put(who, identity, 2, equipment_answers=[answer("mash", "asparagus")]).status_code == status
        response = who.get(f"{URL}/{identity}")
        assert response.status_code == status and "equipment_answers" not in response.text
    assert everything(kitchen) == before
    assert planned(member(kitchen), identity, 2, equipment_answers=room)["equipment_answers"] == room


def test_a_stale_answer_changes_nothing(kitchen):
    client, other = kitchen.register(), kitchen.login()
    identity, made = cooking(client, baked(), baked())
    first = planned(client, identity, equipment_answers=[answer("mash", "asparagus", use="shared")])
    saved(check(other, identity, 2, ("mash", "step", step(made[0]))), 3)
    before = everything(kitchen)
    stale = refusal(put(client, identity, 2, "late", equipment_answers=[answer("mash", "asparagus")]), "cook_session_changed")
    assert (stale["version"], stale["schedule_version"]) == (3, 2) and everything(kitchen) == before
    assert opened(client, identity)["schedule"] == first


def test_a_repeated_answer_keeps_its_first_reply(kitchen, dusk):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked("hot"))
    answers = [answer("mash", "asparagus", use="shared")]
    discard_success(lambda: put(client, identity, 1, "same", equipment_answers=answers))
    first = opened(client, identity)["schedule"]
    assert overlaps(first) and first["equipment_answers"] == answers
    set_clock(dusk, "18:05")
    again = saved(put(client, identity, 1, "same", equipment_answers=answers), 2)
    assert again["schedule"] == first
    for changed in ([], [answer("mash", "asparagus")], [answer("mash", "asparagus", use="shared", heat="180 °C")],
                    [answer("asparagus", "mash", use="shared")]):
        refusal(put(client, identity, 1, "same", equipment_answers=changed), "key_reused")
    newer = planned(client, identity, 2, equipment_answers=[answer("mash", "asparagus")])
    assert put(client, identity, 1, "same", equipment_answers=answers).json() == again
    assert opened(client, identity)["schedule"] == newer


def test_two_devices_save_one_answer(kitchen):
    a, b = kitchen.register(), kitchen.login()
    identity, _ = cooking(a, baked(), baked())
    answers = [answer("mash", "asparagus")]
    replies = race_writes(kitchen.app.state.engine, *(
        lambda who=who: put(who, identity, 1, "same", equipment_answers=answers) for who in (a, b)))
    assert saved(replies[0], 2) == saved(replies[1], 2) and replies[0].json()["schedule"]["equipment_answers"] == answers
    assert opened(a, identity)["version"] == 2


def test_a_failed_answer_keeps_the_earlier_ones(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked())
    planned(client, identity, equipment_answers=[answer("mash", "asparagus", use="shared")])
    before = everything(kitchen)
    changes = {"equipment_answers": [answer("mash", "asparagus")]}
    with fail_after_write(kitchen.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        put(client, identity, 2, **changes)
    assert everything(kitchen) == before
    planned(client, identity, 2, **changes)


def test_answers_survive_restart_and_restore(tmp_path, dusk):
    path, copy = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path, clock=dusk) as instance:
        client = instance.register()
        identity, _ = cooking(client, baked(), baked(), baked("hot"))
        answers = [answer("mash", "asparagus", tool="Größer Ofen")]
        shown = planned(client, identity, equipment_answers=answers)
        assert shown["equipment_answers"] == answers and shown["conflicts"]
    restore_backup(path, copy)
    set_clock(dusk, "23:59")
    for file in (path, copy):
        with installation(file, clock=dusk) as instance:
            client = instance.login()
            assert opened(client, identity)["schedule"] == shown
            assert planned(client, identity, 2, equipment_answers=answers)["equipment_answers"] == answers


@pytest.mark.parametrize("state", ["abandoned", "completed"])
def test_a_closed_cook_session_takes_no_answer(kitchen, state):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked())
    shown = planned(client, identity)
    if state == "abandoned":
        saved(abandon(client, identity, 2), 3)
    else:
        session = {"id": identity}
        done(client, session, review(client, session, version=2), version=2)
    before = everything(kitchen)
    assert refusal(put(client, identity, 3, equipment_answers=[answer("mash", "asparagus")]), "already_closed")["state"] == state
    assert everything(kitchen) == before and opened(client, identity)["schedule"] == shown
