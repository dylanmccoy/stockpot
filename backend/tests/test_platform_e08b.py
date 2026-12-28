"""E08B: actual starts, delays and finished tasks in a cook session's schedule, and the guidance mode.

The solver's part is told in minutes from now. The rest runs on E08A1b's clock, at 17:45 in New York.
"""
import asyncio
from fractions import Fraction
from itertools import permutations
import random
from urllib.parse import quote

import httpx
import pytest

from platform_app.schedule import Progress
from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write, installation, race_writes,
                                     recipe, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e05a import everything, rows
from tests.test_platform_e07a import abandon, check, member, opened, step
from tests.test_platform_e07b import refusal, saved, start as start_timer, write
from tests.test_platform_e08a1a import action, dish, four_dishes, method, planned as solved, times
from tests.test_platform_e08a1b import (UNTIMED, URL, cooking, dusk, four, kitchen, planned, put, set_clock,
                                        shared_sauce, step_only, utc)
from tests.test_platform_e08a2 import answer, baked, overlaps
from tests.test_platform_e09b import done, review

BOIL, ROAST, SIMMER, SEAR, MASH = (f"{scope}:action:{line}" for scope, line in (
    ("mash", "boil"), ("asparagus", "roast"), ("sauce", "simmer"), ("steak", "sear"), ("mash", "mash")))
PLATING = "plating"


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


def test_any_former_plan_can_be_followed():
    """After an undo or a new order, the former starts can break every rule. What is planned from them breaks none."""
    pick = random.Random(34)
    for _ in range(500):
        actions, groups, progress = cooked(pick)
        former = {f"d:action:{a['id']}": None if pick.random() < .2 else Fraction(pick.randint(-5, 30)) for a in actions}
        best, case = best_of_every_order(actions, groups, progress), (actions, groups, progress, former)
        for target in (None, best + pick.randint(-2, 20)):
            for limit in (10_000, 0):
                plan = solved(dish("d", *actions), target=None if target is None else str(target), node_limit=limit, former=former,
                              apart=ids(groups), progress=reported(progress))
                check_allowed(plan, actions, groups, progress)
                assert not limit or Fraction(plan["finish"]) <= max(best, best if target is None else target), case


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


def test_a_task_that_may_take_no_time_waits_for_no_tool():
    maybe = [dish("pie", action("rest", None, "0")), dish("roast", action("bake", "0", "10"))]
    plan = solved(*maybe, apart=[["pie:action:rest", "roast:action:bake"]], target="8",
                  progress={"roast:action:bake": Progress(started=Fraction(-8))})
    assert (plan["proven_minutes"], plan["outcome"]) == ("2", "unproven")


# On the clock


class Cook:
    """One cook session with a schedule, and the version it has by now."""

    def __init__(self, client, clock, identity, version=1, **request):
        self.client, self.clock, self.identity, self.version = client, clock, identity, version
        self.plan(**request)

    def plan(self, at=None, **request):
        if at:
            set_clock(self.clock, at)
        return self.keep(put(self.client, self.identity, self.version, **{"operation": f"schedule-{self.identity}-{self.version}", **request}))

    def keep(self, response):
        self.reply = saved(response, self.version + 1)
        self.version += 1
        self.shown = self.reply.get("schedule")
        return self.shown

    def send(self, name, what, at=None, client=None, version=None, operation=None, **fields):
        if at:
            set_clock(self.clock, at)
        return task(client or self.client, self.identity, name, what, version or self.version,
                    operation or f"{what}-{self.identity}-{version or self.version}", **fields)

    def do(self, name, what, at=None, **fields):
        return self.keep(self.send(name, what, at, **fields))

    def delay(self, name, minutes="0", active="0", passive="0", at=None):
        return self.do(name, "delay", at, **amounts(minutes, active, passive))

    def write(self, path, at=None):
        if at:
            set_clock(self.clock, at)
        return self.keep(write(self.client, self.identity, path, self.version))

    def read(self):
        return opened(self.client, self.identity)

    def progress(self):
        return {said["task_id"]: said for said in self.read()["task_progress"]}


def task(client, identity, name, what, version, operation=None, **fields):
    # The test client decodes a path twice.
    return client.post(f"{URL}/{identity}/tasks/{quote(quote(name, safe=''), safe='')}/{what}", json={
        "operation_id": operation or f"{what}-{version}", "version": version, **fields})


def amounts(minutes="0", active="0", passive="0"):
    return {"delay_minutes": minutes, "added_active_minutes": active, "added_passive_minutes": passive}


def guide(client, identity, version, guidance, operation=None, **fields):
    return client.patch(f"{URL}/{identity}", json={
        "operation_id": operation or f"guide-{version}", "version": version, "guidance": guidance, **fields})


def said(name, **changes):
    return {"task_id": name, "started_at": None, "completed_at": None, **amounts(), **changes}


@pytest.fixture
def dinner(kitchen, dusk):
    """The four dishes with 5 minutes of plating, saved at 17:45 for 18:30, at version 2."""
    client = kitchen.register()
    identity, made = four(client)
    cook = Cook(client, dusk, identity, ready_by_at=utc("18:30"))
    cook.made = made
    return cook


def clock_of(shown):
    """Each task's start and finish in New York, by its ID."""
    return {each["id"]: tuple(local(each[name]) for name in ("start_at", "finish_at")) for each in shown["tasks"]}


def clock_at(shown, name):
    return next(each["finish_at"] for each in shown["tasks"] if each["id"] == name)


def local(at):
    return at and next(f"{hour:02}:{minute:02}" for hour in range(24) for minute in range(60) if utc(f"{hour:02}:{minute:02}") == at)


def behind(shown):
    return {**{each["id"]: each["behind_minutes"] for each in shown["tasks"]},
            **{each["dish_id"]: each["behind_minutes"] for each in shown["dishes"]}}


PLANNED = {BOIL: ("17:45", "18:20"), ROAST: ("18:00", "18:20"), SIMMER: ("18:05", "18:20"), SEAR: ("18:10", "18:25"),
           MASH: ("18:20", "18:25"), PLATING: ("18:25", "18:30")}


def on_time(cook, until):
    """Start and finish everything as it is planned, up to and including this time."""
    events = sorted((at, what == "start", what, name) for name, (start, finish) in PLANNED.items()
                    for what, at in (("start", start), ("complete", finish)) if at <= until)
    for at, _, what, name in events:
        cook.do(name, what, at)


# Delays


def test_a_delay_moves_the_finish(dinner):
    assert clock_of(dinner.shown) == PLANNED and set(behind(dinner.shown).values()) == {"0"}
    shown = dinner.delay(MASH, "10")
    assert (shown["finish_at"], shown["ready_by_at"]) == (utc("18:40"), utc("18:30"))
    assert (shown["outcome"], shown["late_minutes"]) == ("impossible", "10")
    assert clock_of(shown) == {**PLANNED, MASH: ("18:30", "18:35"), PLATING: ("18:35", "18:40")}
    assert behind(shown) == {BOIL: "0", ROAST: "0", SIMMER: "0", SEAR: "0", MASH: "10", PLATING: "10",
                             "mash": "10", "asparagus": "0", "sauce": "0", "steak": "0"}
    assert dinner.progress() == {MASH: said(MASH, delay_minutes="10")}
    assert dinner.read()["schedule"] == shown


def test_added_time_within_slack_moves_nothing_else(dinner):
    shown = dinner.delay(ROAST, passive="3")
    assert clock_of(shown) == {**PLANNED, ROAST: ("18:00", "18:23")}
    assert (shown["finish_at"], shown["outcome"]) == (utc("18:30"), "met")
    assert {each["id"]: each["passive_minutes"] for each in shown["tasks"]}[ROAST] == "18"
    assert behind(shown)[ROAST] == behind(shown)["asparagus"] == "3" and behind(shown)[PLATING] == "0"


def test_a_late_start_moves_only_what_waits(dinner):
    shown = dinner.do(BOIL, "start", "17:50")
    late = {**PLANNED, BOIL: ("17:50", "18:25"), MASH: ("18:25", "18:30"), PLATING: ("18:30", "18:35")}
    assert clock_of(shown) == late
    assert (shown["start_at"], shown["finish_at"], shown["late_minutes"]) == (utc("17:50"), utc("18:35"), "5")
    # Nothing more is reported for a while. What should have started counts from the next report.
    shown = dinner.do(ROAST, "start", "18:12")
    assert clock_of(shown) == {**late, ROAST: ("18:12", "18:32"), SIMMER: ("18:17", "18:32"), SEAR: ("18:22", "18:37"),
                               MASH: ("18:32", "18:37"), PLATING: ("18:37", "18:42")}


def test_actual_times_are_kept(dinner):
    reply = dinner.do(BOIL, "start", "17:46") and dinner.reply
    assert (reply["version"], reply["schedule_version"], reply["schedule"]["version"]) == (3, 3, 3)
    assert reply["task_progress"] == [said(BOIL, started_at=utc("17:46"))]
    assert dinner.read()["schedule"] == reply["schedule"]
    dinner.do(BOIL, "complete", "18:22")
    for at in ("18:23", "18:40"):
        shown = dinner.plan(at, ready_by_at=utc("19:30"))
        boil = next(each for each in shown["tasks"] if each["id"] == BOIL)
        assert [boil[name] for name in ("started_at", "completed_at", "start_at", "finish_at")] == [
            utc("17:46"), utc("18:22"), utc("17:46"), utc("18:22")]
        assert (shown["saved_at"], shown["preview_digest"]) == (utc(at), dinner.read()["snapshot"]["preview_digest"])
        assert shown["ready_by_at"] == utc("19:30")


def test_an_overlap_with_a_running_pan_is_named_and_resolved(kitchen, dusk):
    client = kitchen.register()
    pan = {"equipment": "Pan"}
    identity, _ = cooking(client, method(action("boil", "5", "15"), action("fry", "5", after=["boil"], **pan)),
                          method(action("simmer", "5", "10", **pan)))
    cook = Cook(client, dusk, identity, plating_minutes="0")
    boil, fry, stew = "mash:action:boil", "mash:action:fry", "asparagus:action:simmer"
    assert clock_of(cook.shown) == {boil: ("17:45", "18:05"), stew: ("17:50", "18:05"), fry: ("18:05", "18:10")}
    cook.do(boil, "start")
    cook.do(stew, "start", "17:50")
    shown = cook.delay(stew, passive="5", at="18:00")
    assert overlaps(shown) == [("same_tool", "asparagus", "mash", utc("18:05"), utc("18:10"))]
    assert shown["finish_at"] == utc("18:10")
    names = {**answer(tool="Pan"), "task_ids": [stew, fry]}
    shown = cook.plan(plating_minutes="0", equipment_answers=[names])
    assert (shown["conflicts"], shown["finish_at"]) == ([], utc("18:15"))
    assert clock_of(shown)[fry] == ("18:10", "18:15") and clock_of(shown)[stew] == ("17:50", "18:10")
    # Once the stew is done, it holds no pan, and the answer stays.
    shown = cook.do(stew, "complete", "18:03")
    assert (shown["conflicts"], shown["equipment_answers"], clock_of(shown)[fry]) == ([], [names], ("18:05", "18:10"))


@pytest.mark.parametrize("heat, given, cause", [
    ("220 °C", None, "temperature"), ("Hot", "220 °C", "unclear_temperature"), ("Hot", "180 °C", None)])
def test_room_for_all_hides_no_two_temperatures(kitchen, dusk, heat, given, cause):
    """The plan keeps them apart, but the cook can start both all the same."""
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked(heat))
    room = answer("mash", "asparagus", use="shared", heat=given)
    cook = Cook(client, dusk, identity, plating_minutes="0", equipment_answers=[room])
    assert cook.do("mash:action:bake", "start")["conflicts"] == []
    shown = cook.do("asparagus:action:bake", "start", "17:50")
    assert overlaps(shown) == ([(cause, "mash", "asparagus", utc("17:50"), utc("18:05"))] if cause else [])


def test_room_for_all_hides_no_stricter_answer(kitchen, dusk):
    client = kitchen.register()
    identity, _ = cooking(client, baked(), baked(), baked())
    answers = [answer("mash", "asparagus", "sauce", use="shared"), answer("mash", "asparagus")]
    cook = Cook(client, dusk, identity, plating_minutes="0", equipment_answers=answers)
    cook.do("sauce:action:bake", "complete")
    assert cook.do("mash:action:bake", "start")["conflicts"] == []
    shown = cook.do("asparagus:action:bake", "start", "17:50")
    assert overlaps(shown) == [("capacity", "mash", "asparagus", utc("17:50"), utc("18:05"))]


def test_another_order_only_when_it_helps(dinner):
    shown = dinner.delay(ROAST, passive="6")
    assert clock_of(shown) == {**PLANNED, ROAST: ("17:59", "18:25")} and shown["finish_at"] == utc("18:30")
    minutes = {each["id"]: (each["active_minutes"], each["passive_minutes"]) for each in shown["tasks"]}
    assert minutes == {BOIL: ("5", "30"), ROAST: ("5", "21"), SIMMER: ("5", "10"), SEAR: ("10", "5"), MASH: ("5", "0"),
                       PLATING: ("5", "0")}


def test_added_time_too_late_to_catch_up(dinner):
    on_time(dinner, "18:10")
    shown = dinner.delay(ROAST, passive="6")
    assert clock_of(shown) == {**PLANNED, ROAST: ("18:00", "18:26"), PLATING: ("18:26", "18:31")}
    assert shown["late_minutes"] == "1"


def test_delays_count_from_the_current_plan(dinner):
    on_time(dinner, "18:20")
    dinner.do(SEAR, "complete", "18:25")
    dinner.do(MASH, "undo", action="start")
    shown = dinner.delay(MASH, "10")
    assert clock_of(shown)[MASH] == ("18:35", "18:40") and shown["finish_at"] == utc("18:45")
    shown = dinner.delay(MASH, "5")
    assert clock_of(shown)[MASH] == ("18:40", "18:45") and dinner.progress()[MASH]["delay_minutes"] == "15"
    shown = dinner.delay(MASH, "1/3")
    assert shown["late_minutes"] == "61/3" and dinner.progress()[MASH]["delay_minutes"] == "46/3"


def test_a_running_task_ends_later(dinner):
    on_time(dinner, "18:20")
    shown = dinner.delay(MASH, active="4")
    assert clock_of(shown)[MASH] == ("18:20", "18:29") and shown["finish_at"] == utc("18:34")
    dinner.do(MASH, "undo", action="delay")
    assert dinner.shown["finish_at"] == utc("18:30")


def test_an_overdue_task_ends_now(dinner):
    on_time(dinner, "18:10")
    dinner.do(ROAST, "complete", "18:20")
    shown = dinner.do(SIMMER, "complete", "18:24")
    assert clock_of(shown) == {**PLANNED, SIMMER: ("18:05", "18:24"), BOIL: ("17:45", "18:24"), MASH: ("18:24", "18:29"),
                               PLATING: ("18:29", "18:34")}


def test_a_new_schedule_keeps_progress(dinner):
    dinner.do(BOIL, "start")
    dinner.delay(ROAST, passive="3", at="17:50")
    before = dinner.progress()
    shown = dinner.plan(ready_by_at=utc("19:15"))
    assert clock_of(shown)[BOIL] == ("17:45", "18:20") and clock_of(shown)[ROAST] == ("18:45", "19:08")
    assert shown["finish_at"] == utc("19:15") and dinner.progress() == before
    assert set(behind(shown).values()) == {"0"}


# Recomputing


def test_seconds_make_no_dinner_late(dinner):
    on_time(dinner, "18:10")
    for name in (ROAST, SIMMER):
        dinner.do(name, "complete", "18:20:10")
    shown = dinner.do(BOIL, "complete", "18:20:40")
    assert clock_of(shown)[MASH] == ("18:20", "18:25") and shown["finish_at"] == utc("18:30")
    assert (shown["from_at"], shown["saved_at"]) == (utc("18:20"), utc("18:20:40"))
    assert dinner.progress()[BOIL]["completed_at"] == utc("18:20:40")
    assert dinner.plan(ready_by_at=utc("18:30"))["from_at"] == utc("18:21")


def test_kept_plans_move_only_what_must(kitchen, dusk):
    client = kitchen.register()
    identity, _ = cooking(client, method(action("roll", "5")), method(action("chop", "5", "10")), method(action("bake", "0", "60")))
    cook = Cook(client, dusk, identity, plating_minutes="0")
    roll, chop, bake = "mash:action:roll", "asparagus:action:chop", "sauce:action:bake"
    assert clock_of(cook.shown) == {bake: ("17:45", "18:45"), chop: ("17:45", "18:00"), roll: ("17:50", "17:55")}
    # Chopping comes first, but once it is delayed there is time to roll before it.
    shown = cook.delay(chop, "20")
    assert clock_of(shown) == {bake: ("17:45", "18:45"), chop: ("18:05", "18:20"), roll: ("17:50", "17:55")}
    # Without a target too, nothing starts earlier when dinner would not be ready sooner.
    cook.do(bake, "start")
    cook.do(chop, "undo", action="delay")
    shown = cook.do(chop, "complete", "17:46")
    assert clock_of(shown)[roll] == ("17:50", "17:55") and shown["finish_at"] == utc("18:45")


def test_running_tasks_hold_hands_and_tools(kitchen, dusk):
    client = kitchen.register()
    identity, _ = cooking(client, method(action("mix", "5")), method(action("chop", "10")), method(action("fold", "5")))
    cook = Cook(client, dusk, identity, plating_minutes="0")
    mix, chop, fold = "mash:action:mix", "asparagus:action:chop", "sauce:action:fold"
    cook.do(mix, "start")
    shown = cook.do(chop, "start")
    assert clock_of(shown) == {mix: ("17:45", "17:50"), chop: ("17:45", "17:55"), fold: ("17:55", "18:00")}

    pan = {"equipment": "Pan"}
    rice = method(action("boil", "5", "15"), action("fry", "5", after=["boil"], **pan))
    stew = method(action("simmer", "5", "10", **pan))
    made = [dish_of(recipe(client, f"pan-{name}", {**document, "title": name}), id=name) for name, document in (("rice", rice), ("stew", stew))]
    session = cook_session(client, made, operation="pan")["id"]
    apart = {**answer(tool="Pan"), "task_ids": ["rice:action:fry", "stew:action:simmer"]}
    cook = Cook(client, dusk, session, plating_minutes="0", equipment_answers=[apart], operation="pan-1")
    cook.keep(cook.send("rice:action:boil", "start", operation="pan-2"))
    shown = cook.keep(cook.send("stew:action:simmer", "start", "17:52", operation="pan-3"))
    assert clock_of(shown) == {"rice:action:boil": ("17:45", "18:05"), "stew:action:simmer": ("17:52", "18:07"),
                               "rice:action:fry": ("18:07", "18:12")}
    assert (shown["finish_at"], shown["conflicts"]) == (utc("18:12"), [])


def test_resume_plans_from_now(dinner, dusk):
    client, other = dinner.client, dinner.client
    set_clock(dusk, "17:00")
    early = dinner.plan(ready_by_at=utc("18:30"))
    dinner.write("pause")
    shown = dinner.write("resume", "17:20")
    assert clock_of(shown) == clock_of(early) == PLANNED and shown["slack_minutes"] == "25"
    # The recipe changes, and the pinned one is cooked on.
    made = dinner.made[0]
    changed = {**made["document"], "title": "Quick mash"}
    changed["engineering"]["actions"][0]["passive_minutes"] = "1"
    edited = client.put(f"/api/recipes/{made['id']}", json={
        "operation_id": "edit", "base_revision": made["revision_id"], "document": changed})
    assert edited.status_code == 200, edited.text
    dinner.do(BOIL, "start", "17:45")
    dinner.write("pause", "17:46")
    assert dinner.shown is None and dinner.read()["schedule"]["version"] == dinner.version - 1
    set_clock(dusk, "18:15")
    shown = dinner.keep(write(other, dinner.identity, "resume", dinner.version))
    assert clock_of(shown) == {BOIL: ("17:45", "18:20"), ROAST: ("18:15", "18:35"), SIMMER: ("18:20", "18:35"),
                               SEAR: ("18:25", "18:40"), MASH: ("18:35", "18:40"), PLATING: ("18:40", "18:45")}
    assert shown["late_minutes"] == "15"


def test_resume_without_a_schedule_plans_nothing(kitchen):
    client = kitchen.register()
    identity, _ = four(client)
    saved(write(client, identity, "pause", 1), 2)
    reply = saved(write(client, identity, "resume", 2), 3)
    assert "schedule" not in reply and reply["schedule_version"] is None


# Missing times


def fifth(kitchen, dusk, at, **request):
    """The dinner with a fifth dish of one task without a time, saved at this time."""
    client = kitchen.register()
    identity, _ = four(client, UNTIMED)
    set_clock(dusk, at)
    return Cook(client, dusk, identity, **request)


SALAD = "untimed:action:salad"


def test_an_undated_plan_shows_only_actual_times(kitchen, dusk):
    cook = fifth(kitchen, dusk, "17:40", ready_by_at=utc("18:30"))
    assert set(clock_of(cook.shown).values()) == {(None, None)} and cook.shown["latest_start_at"] == utc("17:45")
    shown = cook.do(BOIL, "start", "17:45")
    assert {name: at for name, at in clock_of(shown).items() if at != (None, None)} == {BOIL: ("17:45", "18:20")}
    assert (shown["start_at"], shown["latest_start_at"], shown["slack_minutes"]) == (utc("17:45"), None, None)
    assert (shown["finish_at"], shown["earliest_finish_at"], shown["outcome"]) == (None, utc("18:30"), "unproven")
    assert set(behind(shown).values()) == {None}


def test_untimed_tasks_block_until_done(kitchen, dusk):
    cook = fifth(kitchen, dusk, "17:45", ready_by_at=utc("18:30"))
    refused = refusal(cook.send(MASH, "delay", **amounts("10")), "wrong_state")
    assert refused["task_id"] == MASH
    shown = cook.do(SALAD, "complete")
    assert clock_of(shown) == {**PLANNED, SALAD: (None, "17:45")}
    assert (shown["finish_at"], shown["outcome"], shown["start_at"]) == (utc("18:30"), "met", utc("17:45"))

    client = cook.client
    grill = method(action("grill", None, None, equipment="Grill"))
    toast = method(action("toast", "0", "5", equipment="Grill"), action("chop", "5"))
    made = [dish_of(recipe(client, f"grill-{name}", {**document, "title": name}), id=name) for name, document in (("a", grill), ("b", toast))]
    session = cook_session(client, made, operation="grill")["id"]
    apart = {**answer(tool="Grill"), "task_ids": ["a:action:grill", "b:action:toast"]}
    cook = Cook(client, dusk, session, plating_minutes="0", equipment_answers=[apart], operation="grill-1")
    shown = cook.keep(cook.send("a:action:grill", "start", operation="grill-2"))
    # It takes no hands, but nobody knows until when it needs the grill.
    assert clock_of(shown) == {"a:action:grill": ("17:45", None), "b:action:toast": (None, None), "b:action:chop": ("17:45", "17:50")}
    assert {each["id"]: each["reason"] for each in shown["tasks"]}["b:action:toast"] == "waits"
    shown = cook.keep(cook.send("a:action:grill", "complete", "17:55", operation="grill-3"))
    assert clock_of(shown)["b:action:toast"] == ("17:55", "18:00") and shown["finish_at"] == utc("18:00")


def test_a_written_step_that_is_done_holds_nothing_up(kitchen, dusk):
    client = kitchen.register()
    identity, made = cooking(client, method(action("cut", "5"), steps=["temp:admire"]), step_only("Set the table."))
    cook = Cook(client, dusk, identity)
    admire, table = (f"{scope}:step:{step(made[n], index)}" for n, (scope, index) in enumerate((("mash", 1), ("asparagus", 0))))
    assert cook.shown["finish_at"] is None
    cook.do(admire, "start")
    shown = cook.do(admire, "complete")
    assert shown["finish_at"] is None
    shown = cook.do(table, "complete")
    assert shown["finish_at"] == utc("17:55") and {each["reason"] for each in shown["tasks"]} == {None}


def test_a_batch_without_a_step_holds_nothing_up_once_done(kitchen, dusk):
    client = kitchen.register()
    red = recipe(client, "red", {**method(action("simmer", "10", "20")), "title": "Red", "outputs": [
        {"id": "temp:red", "label": "Red", "yield": {"amount": "400", "unit": "g"}}]})
    bake = recipe(client, "bake", {**method(action("fold", "5"), components=[use(red, "200", identity="temp:any")]), "title": "Bake"})
    session = cook_session(client, [dish_of(bake, id="bake")])["id"]
    cook = Cook(client, dusk, session, plating_minutes="0")
    simmer = next(each["id"] for each in cook.shown["tasks"] if each["label"] == "Simmer")
    assert {each["reason"] for each in cook.shown["tasks"]} == {None, "no_consuming_action"}
    shown = cook.do(simmer, "complete", "18:00")
    assert clock_of(shown)["bake:action:fold"] == ("18:00", "18:05") and shown["finish_at"] == utc("18:05")


def test_a_latest_start_is_never_too_early(kitchen, dusk):
    cook = fifth(kitchen, dusk, "17:45")
    assert clock_of(cook.shown)[MASH] == ("18:20", "18:25")
    cook.delay(MASH, "60")
    shown = cook.plan(ready_by_at=utc("20:00"))
    assert (shown["latest_start_at"], shown["outcome"]) == (utc("19:15"), "unproven")
    assert cook.plan(ready_by_at=utc("19:29"))["outcome"] == "impossible"


# Which actions a task takes


def test_tasks_done_out_of_order(dinner):
    shown = dinner.do(MASH, "complete", "18:00")
    assert dinner.progress()[MASH] == said(MASH, completed_at=utc("18:00"))
    # The boil was not reported, so it is still to do, and plating waits for it.
    assert clock_of(shown)[MASH] == (None, "18:00") and clock_of(shown)[BOIL][0] >= "18:00"
    assert clock_of(shown)[PLATING][0] >= clock_of(shown)[BOIL][1]
    shown = dinner.do(PLATING, "start", "18:01")
    assert clock_of(shown)[PLATING] == ("18:01", "18:06") and shown["finish_at"] == clock_at(shown, BOIL) == utc("18:41")


def test_impossible_actions_are_refused(dinner, kitchen):
    client = dinner.client
    bare = cook_session(client, [dish_of(dinner.made[0], id="mash")], operation="bare")["id"]
    for what, fields in (("start", {}), ("complete", {}), ("delay", amounts("1")), ("undo", {"action": "start"})):
        found = refusal(task(client, bare, BOIL, what, 1, f"bare-{what}", **fields), "wrong_state")
        assert found["task_id"] == BOIL and "Save a schedule" in found["message"]

    def refused(name, what, **fields):
        before = everything(kitchen)
        assert refusal(dinner.send(name, what, operation="refused", **fields), "wrong_state")["task_id"] == name
        assert everything(kitchen) == before
    for undone in ("start", "complete", "delay"):
        refused(BOIL, "undo", action=undone)
    dinner.do(BOIL, "start")
    refused(BOIL, "start")
    refused(BOIL, "delay", **amounts("1"))
    refused(BOIL, "undo", action="delay")
    dinner.do(BOIL, "complete")
    for what, fields in (("start", {}), ("complete", {}), ("delay", amounts(passive="1")), ("undo", {"action": "start"}),
                         ("undo", {"action": "delay"})):
        refused(BOIL, what, **fields)
    session = {"id": dinner.identity}
    done(client, session, review(client, session, "asparagus", version=dinner.version), version=dinner.version)
    dinner.version += 1
    for what, fields in (("start", {}), ("complete", {}), ("delay", amounts("1")), ("undo", {"action": "start"})):
        refused(ROAST, what, **fields)


def test_a_task_is_named_in_the_path(kitchen, dusk):
    """The ID is percent-encoded already and is encoded once more in the path. A server decodes that once."""
    client = kitchen.register()
    made = recipe(client, "soup", {**method(action("boil", "5")), "title": "Soup"})
    identity = cook_session(client, [dish_of(made, id="half/half 50%")])["id"]
    cook = Cook(client, dusk, identity)
    name, plating = (each["id"] for each in cook.shown["tasks"])
    assert name == "half%2Fhalf%2050%25:action:boil"
    transport = httpx.ASGITransport(app=kitchen.app)

    async def send():
        async with httpx.AsyncClient(transport=transport, base_url="http://test", headers=client.headers) as real:
            return await real.post(f"{URL}/{identity}/tasks/{quote(name, safe='')}/start", json={"operation_id": "real", "version": 2})
    cook.keep(asyncio.run(send()))
    assert cook.progress().keys() == {name}
    before = everything(kitchen)
    for unknown in ("half:action:boil", "half%2Fhalf%2050%25:action:bake", "nothing"):
        assert cook.send(unknown, "start").status_code == 404
    assert everything(kitchen) == before
    cook.do(plating, "delay", **amounts("2"))


def test_undo_takes_back_one_action(dinner):
    dinner.delay(MASH, "10", active="1")
    shown = dinner.do(MASH, "undo", action="delay")
    assert (clock_of(shown), shown["finish_at"]) == (PLANNED, utc("18:30"))
    assert dinner.progress() == {}
    dinner.do(BOIL, "start")
    dinner.delay(BOIL, passive="2")
    dinner.do(BOIL, "complete", "17:50")
    dinner.do(BOIL, "undo", action="complete")
    assert dinner.progress() == {BOIL: said(BOIL, started_at=utc("17:45"), added_passive_minutes="2")}
    dinner.do(BOIL, "undo", action="start")
    assert dinner.progress() == {BOIL: said(BOIL, added_passive_minutes="2")}
    shown = dinner.do(BOIL, "undo", action="delay")
    assert dinner.progress() == {} and clock_of(shown)[BOIL] == ("17:50", "18:25")


def test_undo_gives_the_plan_back(dinner):
    dinner.plan("17:00", ready_by_at=utc("18:30"))
    for name in PLANNED:
        for what in ("start", "complete"):
            dinner.do(name, what)
            assert clock_of(dinner.do(name, "undo", action=what)) == PLANNED, (name, what)
    dinner.plan("17:45", ready_by_at=utc("18:30"))
    # Other tasks had to move for this, and one that went on since keeps its time.
    assert clock_of(dinner.delay(ROAST, passive="30"))[ROAST][0] < "18:00"
    dinner.delay(ROAST, passive="5")
    dinner.do(BOIL, "start")
    assert clock_of(dinner.do(ROAST, "undo", action="delay")) == PLANNED
    # A schedule saved since is what counts, and the undone task is new in it.
    dinner.do(SEAR, "complete")
    dinner.plan(ready_by_at=utc("18:40"))
    shown = dinner.do(SEAR, "undo", action="complete")
    assert shown["finish_at"] == utc("18:40") and clock_of(shown)[SEAR] == ("18:20", "18:35")


def test_an_undone_delay_does_not_come_back(dinner):
    late = clock_of(dinner.delay(ROAST, "3"))
    assert late[ROAST][0] == "18:05" and late != PLANNED
    dinner.do(BOIL, "start")
    dinner.do(ROAST, "undo", action="delay")
    shown = dinner.do(BOIL, "undo", action="start")
    assert clock_of(shown) == PLANNED and set(behind(shown).values()) == {"0"} and dinner.progress() == {}
    # The same with one task.
    dinner.delay(BOIL, "3")
    dinner.do(BOIL, "start")
    dinner.do(BOIL, "undo", action="start")
    dinner.do(BOIL, "start")
    dinner.delay(BOIL, active="2")
    dinner.do(BOIL, "undo", action="start")
    assert clock_of(dinner.do(BOIL, "undo", action="delay")) == PLANNED


def test_an_undo_after_a_new_schedule_moves_nothing_else(dinner):
    dinner.do(MASH, "complete")
    dinner.plan("17:46", ready_by_at=utc("19:40"))
    before = clock_of(dinner.delay(ROAST, "8"))
    after = clock_of(dinner.do(MASH, "undo", action="complete"))
    others = [name for name in PLANNED if name not in (MASH, PLATING)]
    assert [after[name] for name in others] == [before[name] for name in others]
    assert (after[MASH], dinner.shown["finish_at"]) == (("19:33", "19:38"), utc("19:43"))
    # The saved schedule had it done at 17:45, so that is no plan to be later than.
    late = behind(dinner.shown)
    assert (late[MASH], late["mash"], late[PLATING]) == (None, None, "3")
    # One of a task that was reported before and after the schedule is taken back as a whole.
    dinner.delay(MASH, active="1")
    dinner.plan(ready_by_at=utc("19:40"))
    dinner.delay(MASH, active="2")
    dinner.do(MASH, "undo", action="delay")
    assert dinner.progress().get(MASH) is None and next(each["active_minutes"] for each in dinner.shown["tasks"] if each["id"] == MASH) == "5"


def reports_of(pick, cook, count):
    """Some valid reports, each with the plan from before it."""
    made = []
    for _ in range(count * 3):
        kind, name = pick.choice(["start", "complete", "delay"]), pick.choice(list(PLANNED))
        fields = amounts(*pick.choice([("3", "0", "0"), ("15", "0", "0"), ("0", "4", "0")])) if kind == "delay" else {}
        if len(made) == count or (name, kind) in [each[:2] for each in made]:
            continue
        before, response = clock_of(cook.shown), cook.send(name, kind, **fields)
        if response.status_code == 200:
            cook.keep(response)
            made.append((name, kind, fields, before))
    return made


@pytest.mark.parametrize("seed", range(8))
def test_undoing_all_in_any_order_gives_the_saved_plan(dinner, seed):
    pick = random.Random(seed)
    if seed % 2:
        dinner.plan(mode="start_now")
    saved_plan = clock_of(dinner.shown)
    # The last one first gives each plan from before.
    for name, kind, _, before in reversed(reports_of(pick, dinner, 5)):
        assert clock_of(dinner.do(name, "undo", action=kind)) == before
    left = [each[:2] for each in reports_of(pick, dinner, 5)]
    while left:
        name, kind = pick.choice([each for each in left if each[1] == "complete" or (each[0], "complete") not in left])
        left.remove((name, kind))
        dinner.do(name, "undo", action=kind)
    assert clock_of(dinner.shown) == saved_plan and dinner.progress() == {}


@pytest.mark.parametrize("seed", range(8))
def test_an_undone_report_leaves_no_trace(kitchen, dusk, seed):
    """The plan is the one of a cook who never reported it."""
    pick, clients = random.Random(seed), [kitchen.register(name) for name in ("alice", "bob")]
    cooks = [Cook(client, dusk, four(client)[0], ready_by_at=utc("18:35")) for client in clients]
    wrong = pick.choice([(ROAST, "delay", amounts("9")), (SEAR, "start", {}), (ROAST, "delay", amounts("0", "6"))])
    others = [each for each in [(BOIL, "start", {}), (SIMMER, "delay", amounts("4")), (MASH, "delay", amounts("2")),
                                (BOIL, "complete", {})] if each[:2] != wrong[:2]]
    place = pick.randint(0, 2)
    for count, (name, kind, fields) in enumerate([*others[:place], wrong, *others[place:]]):
        set_clock(dusk, f"17:{45 + count * 2}")
        for cook in cooks[:1] if count == place else cooks:
            cook.do(name, kind, **fields)
    first, second = cooks
    first.do(wrong[0], "undo", action=wrong[1])
    second.write("pause")
    second.write("resume")
    assert clock_of(first.shown) == clock_of(second.shown)
    assert first.progress() == second.progress()


def test_an_undo_plans_what_was_not_recorded_by_then(dinner):
    client, session = dinner.client, {"id": dinner.identity}
    dinner.do(BOIL, "start")
    dinner.delay(ROAST, "5")
    done(client, session, review(client, session, "steak", version=dinner.version), version=dinner.version)
    dinner.version += 1
    shown = dinner.do(ROAST, "undo", action="delay", at="17:47")
    assert SEAR not in clock_of(shown) and clock_of(shown)[ROAST] == PLANNED[ROAST]


def test_undoing_a_delay_of_a_task_without_a_time_is_no_error(kitchen, dusk):
    client = kitchen.register()
    identity, _ = cooking(client, method(action("rest", None, None), action("chop", "10")))
    cook = Cook(client, dusk, identity, mode="start_now")
    rest, chop = "mash:action:rest", "mash:action:chop"
    before = clock_of(cook.shown)
    cook.do(rest, "complete")
    cook.delay(chop, "7")
    cook.do(rest, "undo", action="complete")
    assert cook.progress()[chop]["delay_minutes"] == "7"
    assert clock_of(cook.do(chop, "undo", action="delay")) == before


def test_a_task_waits_for_all_before_it_after_an_undo(kitchen, dusk):
    client = kitchen.register()
    identity, _ = cooking(client, method(
        action("soak", "0", "20"), action("chop", "10", after=["soak"]), action("simmer", "0", "20", after=["soak", "chop"]),
        action("serve", "5", after=["soak", "simmer"])))
    cook = Cook(client, dusk, identity, ready_by_at=utc("18:45"), plating_minutes="0")
    chop, simmer, serve = (f"mash:action:{name}" for name in ("chop", "simmer", "serve"))
    cook.do(chop, "complete", "17:53")
    shown = clock_of(cook.do(chop, "undo", action="complete"))
    assert shown[chop][1] <= shown[simmer][0] and shown[simmer][1] <= shown[serve][0]
    assert (cook.shown["finish_at"], cook.shown["late_minutes"]) == (utc("18:48"), "3")


def test_everything_done_has_a_finish(dinner):
    on_time(dinner, "18:25")
    shown = dinner.do(PLATING, "complete", "18:33")
    assert (shown["finish_at"], shown["late_minutes"], shown["outcome"]) == (utc("18:33"), "3", "impossible")
    assert behind(shown)[PLATING] == "3" and shown["start_at"] == utc("17:45")
    shown = dinner.plan("18:50", ready_by_at=utc("18:40"))
    assert (shown["finish_at"], shown["outcome"], shown["slack_minutes"]) == (utc("18:33"), "met", None)


def test_a_recorded_dish_leaves_the_plan(dinner):
    client, session = dinner.client, {"id": dinner.identity}
    dinner.do(BOIL, "start")
    dinner.do(SEAR, "start")
    done(client, session, review(client, session, "steak", version=dinner.version), version=dinner.version)
    dinner.version += 1
    assert SEAR in clock_of(dinner.read()["schedule"])
    shown = dinner.do(ROAST, "start", "17:50")
    assert SEAR not in clock_of(shown) and [each["dish_id"] for each in shown["dishes"]] == ["mash", "asparagus", "sauce"]
    assert dinner.progress()[SEAR]["started_at"] == utc("17:45") and shown["finish_at"] == utc("18:30")


def test_a_recorded_batch_is_made(kitchen, dusk):
    client = kitchen.register()
    session, batch = shared_sauce(client)
    cook = Cook(client, dusk, session["id"], plating_minutes="0")
    cook.do(f"{batch}:action:simmer", "start")
    done(client, session, review(client, session, batch, version=cook.version), version=cook.version)
    cook.version += 1
    shown = cook.do("bake:action:fold", "start", "17:50")
    assert clock_of(shown) == {"bake:action:fold": ("17:50", "17:55"), "bake:action:glaze": ("17:55", "18:00")}


# What stays apart


def test_tasks_checks_and_timers_stay_apart(dinner, dusk):
    client, identity = dinner.client, dinner.identity
    timer = dinner.keep(start_timer(client, identity, dinner.version, "Boil", action={"scope_id": "mash", "action_id": "boil"}))
    timer = dinner.reply["timers"]
    dinner.keep(check(client, identity, dinner.version, ("mash", "step", step(dinner.made[0]))))
    assert dinner.reply["task_progress"] == [] and dinner.reply["schedule_version"] == 2
    checked = dinner.reply["checks"], dinner.reply["checks_version"]
    before = dinner.read()["schedule"]
    dinner.do(BOIL, "start", "17:46")
    dinner.delay(BOIL, passive="10")
    dinner.do(BOIL, "complete", "17:50")
    dinner.do(BOIL, "undo", action="complete")
    assert (dinner.reply["checks"], dinner.reply["checks_version"]) == checked and dinner.reply["timers"] == timer
    planned_then = dinner.shown
    dinner.write("pause")
    dinner.write("resume")
    assert dinner.reply["timers"] == timer and timer[0]["deadline_at"] == utc("17:55")
    # The timer ends, and is acknowledged. The boil is not done by that.
    dinner.write(f"timers/{timer[0]['id']}/acknowledge", "17:56")
    assert [said["completed_at"] for said in dinner.reply["task_progress"]] == [None]
    assert before["finish_at"] == utc("18:30") and planned_then["finish_at"] == utc("18:41")


def test_guidance_keeps_progress(dinner, kitchen):
    client, identity = dinner.client, dinner.identity
    dinner.keep(check(client, identity, dinner.version, ("mash", "step", step(dinner.made[0]))))
    dinner.do(BOIL, "start")
    before = dinner.read()
    assert before["guidance"] == "self_paced"
    for number, guidance in enumerate(("guided", "self_paced"), 1):
        dinner.keep(guide(client, identity, dinner.version, guidance))
        assert dinner.reply["guidance"] == guidance and "schedule" not in dinner.reply
        assert dinner.read() == {**before, "guidance": guidance, "version": before["version"] + number}
    dinner.write("pause")
    assert dinner.read()["schedule"] == before["schedule"]
    line = ("mash", "step", step(dinner.made[0], 1))
    both = guide(client, identity, dinner.version, "guided", checks=[
        {"scope_id": line[0], "kind": line[1], "line_id": line[2], "checked": True}])
    dinner.keep(both)
    assert dinner.reply["guidance"] == "guided" and dinner.reply["checks_version"] == dinner.version
    assert len(dinner.reply["checks"]) == 2


def test_progress_is_saved_while_paused_or_self_paced(dinner):
    dinner.write("pause")
    shown = dinner.do(BOIL, "start", "17:50")
    assert dinner.reply["paused_at"] == utc("17:45") and shown["finish_at"] == utc("18:35")
    dinner.keep(guide(dinner.client, dinner.identity, dinner.version, "guided"))
    dinner.do(BOIL, "complete", "18:20")
    assert dinner.progress()[BOIL]["completed_at"] == utc("18:20")


def test_progress_writes_nothing_else(dinner, kitchen):
    made = dinner.made[0]
    url = f"/api/recipes/{made['id']}/cooking-plan"
    plan = dinner.client.put(url, json={
        "operation_id": "plan", "version": 0, "base_revision": made["revision_id"], "scale": "1", "selections": {},
        "component_choices": [], "checked": []})
    assert plan.status_code == 200, plan.text
    before = everything(kitchen)
    dinner.do(BOIL, "start")
    dinner.delay(MASH, "10", active="1")
    dinner.do(BOIL, "complete", "18:20")
    dinner.do(MASH, "undo", action="delay")
    dinner.keep(guide(dinner.client, dinner.identity, dinner.version, "guided"))
    dinner.write("pause")
    dinner.write("resume")
    after = everything(kitchen)
    assert {name for name in after if after[name] != before[name]} == {
        "cook_sessions", "cook_session_schedules", "cook_session_reports", "operations"}


# Refusals, retries, devices and files


def test_invalid_progress_is_refused(dinner, kitchen):
    before = everything(kitchen)
    for fields in (amounts(), {"delay_minutes": "10"},
                   *(amounts(value) for value in ("-1", 5, None, "", "soon", "10081", "1/0", "9" * 33)),
                   amounts(active="-1"), amounts(passive="10081"), {**amounts("5"), "extra": 1}):
        response = dinner.send(MASH, "delay", **fields)
        assert response.status_code == 422, (fields, response.text)
        assert response.json()["detail"]["code"] == "invalid_request", fields
        assert everything(kitchen) == before, fields
    client, identity = dinner.client, dinner.identity
    for wrong in (guide(client, identity, 2, "expert"), guide(client, identity, 2, None),
                  guide(client, identity, 2, "guided", checks=None),
                  guide(client, identity, 2, None, checks=[
                      {"scope_id": "mash", "kind": "step", "line_id": step(dinner.made[0]), "checked": True}]), dinner.send(MASH, "undo", action="all"),
                  dinner.send(MASH, "undo"), client.patch(f"{URL}/{identity}", json={"operation_id": "none", "version": 2})):
        assert wrong.status_code == 422, wrong.text
    assert everything(kitchen) == before


def test_minutes_are_added_only_to_recorded_ones(kitchen, dusk):
    cook = fifth(kitchen, dusk, "17:45")
    before = everything(kitchen)
    for part in ({"active": "5"}, {"passive": "5"}):
        assert cook.send(SALAD, "delay", **amounts(**part)).status_code == 422
    assert everything(kitchen) == before


def test_a_stale_task_action_changes_nothing(dinner, kitchen):
    other = kitchen.login()
    dinner.do(BOIL, "start", "17:50")
    dinner.keep(guide(dinner.client, dinner.identity, dinner.version, "guided"))
    before = everything(kitchen)
    for response in (dinner.send(BOIL, "start", "18:00", client=other, version=2, operation="old"),
                     dinner.send(MASH, "delay", client=other, version=3, operation="old", **amounts("5")),
                     dinner.send(BOIL, "undo", client=other, version=3, operation="old", action="start"),
                     guide(other, dinner.identity, 3, "self_paced", "old"),
                     put(other, dinner.identity, 3, "old")):
        stale = refusal(response, "cook_session_changed")
        assert (stale["guidance"], stale["task_progress"]) == ("guided", [said(BOIL, started_at=utc("17:50"))])
    assert everything(kitchen) == before


def test_a_repeated_action_is_applied_once(dinner, kitchen):
    discard_success(lambda: dinner.send(BOIL, "start", operation="same"))
    first = dinner.read()
    again = saved(dinner.send(BOIL, "start", "18:05", operation="same"), 3)
    assert again["task_progress"] == first["task_progress"] == [said(BOIL, started_at=utc("17:45"))]
    assert again["schedule"] == first["schedule"]
    dinner.version = 3
    dinner.do(BOIL, "complete", "18:20")
    assert dinner.send(BOIL, "start", version=2, operation="same").json() == again
    late = dinner.send(MASH, "delay", operation="late", **amounts("10"))
    assert dinner.send(MASH, "delay", operation="late", **amounts("10")).json() == saved(late, 5)
    dinner.version = 5
    assert dinner.progress()[MASH]["delay_minutes"] == "10"
    saved(guide(dinner.client, dinner.identity, 5, "guided", "mode"), 6)
    before = everything(kitchen)
    for response in (dinner.send(ROAST, "start", version=2, operation="same"), dinner.send(BOIL, "complete", version=2, operation="same"),
                     dinner.send(MASH, "delay", version=4, operation="late", **amounts("11")),
                     dinner.send(MASH, "undo", version=4, operation="late", action="delay"),
                     guide(dinner.client, dinner.identity, 5, "self_paced", "mode")):
        refusal(response, "key_reused")
    assert everything(kitchen) == before


def test_task_progress_stays_in_its_household(dinner, kitchen):
    stranger, guest = kitchen.register("bob"), kitchen.client()
    before = everything(kitchen)
    for who, status in ((stranger, 404), (guest, 401)):
        for what, fields in (("start", {}), ("complete", {}), ("delay", amounts("1")), ("undo", {"action": "start"})):
            response = dinner.send(BOIL, what, client=who, **fields)
            assert response.status_code == status and "task_progress" not in response.text
        assert guide(who, dinner.identity, 2, "guided").status_code == status
    assert everything(kitchen) == before
    dinner.keep(dinner.send(BOIL, "start", client=member(kitchen)))


def test_two_devices_send_one_delay(dinner, kitchen):
    other, engine = kitchen.login(), kitchen.app.state.engine
    replies = race_writes(engine, *(lambda who=who: dinner.send(MASH, "delay", client=who, operation="one", **amounts("10"))
                                    for who in (dinner.client, other)))
    assert saved(replies[0], 3) == saved(replies[1], 3)
    dinner.version = 3
    assert dinner.progress()[MASH]["delay_minutes"] == "10" and dinner.read()["schedule"]["finish_at"] == utc("18:40")
    apart = race_writes(engine, lambda: dinner.send(BOIL, "start", operation="a"),
                        lambda: dinner.send(BOIL, "complete", client=other, operation="b"))
    assert sorted(reply.status_code for reply in apart) == [200, 409] and dinner.read()["version"] == 4


def test_a_failed_action_keeps_the_earlier_plan(dinner, kitchen):
    before = everything(kitchen)
    with fail_after_write(kitchen.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        dinner.send(BOIL, "start")
    assert everything(kitchen) == before
    dinner.do(BOIL, "start")


def test_an_action_that_cannot_be_planned_changes_nothing(dinner, kitchen):
    set_clock(dinner.clock, "9999-12-31 18:58")
    dinner.client = kitchen.login()  # The jump ended the first sign-in.
    before = everything(kitchen)
    response = dinner.send(BOIL, "start")
    assert response.status_code == 422, response.text
    assert everything(kitchen) == before


@pytest.mark.parametrize("state", ["abandoned", "completed"])
def test_a_closed_cook_session_takes_no_progress(dinner, kitchen, state):
    dinner.do(BOIL, "start")
    session = {"id": dinner.identity}
    if state == "abandoned":
        saved(abandon(dinner.client, dinner.identity, 3), 4)
    else:
        done(dinner.client, session, review(dinner.client, session, version=3), version=3)
    before = everything(kitchen)
    for what, fields in (("start", {}), ("complete", {}), ("delay", amounts("1")), ("undo", {"action": "start"})):
        assert refusal(dinner.send(BOIL, what, version=4, operation="closed", **fields), "already_closed")["state"] == state
    assert refusal(guide(dinner.client, dinner.identity, 4, "guided"), "already_closed")["state"] == state
    assert everything(kitchen) == before
    assert dinner.progress()[BOIL]["started_at"] == utc("17:45")


def test_task_progress_survives_restart_and_restore(tmp_path, dusk):
    path, copy = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path, clock=dusk) as instance:
        client = instance.register()
        identity, _ = four(client)
        cook = Cook(client, dusk, identity, ready_by_at=utc("18:30"))
        cook.do(BOIL, "start")
        cook.delay(MASH, "10", active="1/2")
        cook.do(BOIL, "complete", "18:21")
        cook.keep(guide(client, identity, cook.version, "guided"))
        before, stored = cook.read(), rows(instance, "SELECT * FROM cook_session_reports")
    restore_backup(path, copy)
    for file in (path, copy):
        with installation(file, clock=dusk) as instance:
            client = instance.login()
            assert opened(client, identity) == before and rows(instance, "SELECT * FROM cook_session_reports") == stored
            cook = Cook.__new__(Cook)
            cook.client, cook.clock, cook.identity, cook.version = client, dusk, identity, before["version"]
            cook.do(MASH, "undo", action="delay")
            assert cook.shown["finish_at"] == utc("18:51")
