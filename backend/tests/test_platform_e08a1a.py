"""E08A1a: a one-cook schedule from a frozen cook session."""
from fractions import Fraction
from itertools import permutations
import random

import pytest

from platform_app import component_batches
from platform_app.schedule import ScheduleError, solve
from tests.platform_fixtures import cook_session, dish_of, platform, recipe  # noqa: F401
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, quantity_mode
from tests.test_platform_e05a import everything
from tests.test_platform_e05b import BUTTER, butter, choice, linked, picked
from tests.test_platform_e07a import opened


def action(name, active="0", passive="0", after=(), **fields):
    """A recorded action. None leaves its minutes out, as a saved graph does."""
    minutes = {"active_minutes": active, "passive_minutes": passive}
    return {"id": name, "step_id": f"temp:{name}-step", "label": name.capitalize(), "prerequisites": list(after),
            "inputs": [], "outputs": [], "optional": False,
            **{field: value for field, value in minutes.items() if value is not None}, **fields}


def method(*actions, complete=True, steps=(), components=()):
    """A recipe with one written step per action, then the steps that have none."""
    return {"title": "Fixture", "ingredients": [], "components": list(components),
            "steps": [{"id": a["step_id"], "text": a["label"] + "."} for a in actions]
            + [{"id": name, "text": name.capitalize() + "."} for name in steps],
            "engineering": {"complete": complete, "totals": [], "actions": list(actions)} if actions else None}


def dish(name, *actions, uses=(), batches=(), document=None, **fields):
    return {"dish_id": name, "recipe_id": name + "-recipe", "title": name.capitalize(), "scale": "1",
            "document": document or method(*actions, **fields), "uses": list(uses), "batches": list(batches)}


def dinner(*dishes, problem=None):
    return {"schema_version": 1, "preview_digest": "fixture-digest", "dishes": list(dishes),
            "expansion": {"complete": problem is None, "problem": problem}}


def four_dishes():
    return [dish("mash", action("boil", "5", "30"), action("mash", "5", after=["boil"])),
            dish("asparagus", action("roast", "5", "15")),
            dish("sauce", action("simmer", "5", "10")),
            dish("steak", action("sear", "10", "5"))]


def planned(*dishes, plating_minutes="0", **options):
    return solve(dinner(*dishes), plating_minutes=plating_minutes, **options)


def times(result):
    """Each task's start and finish, by its scope and line."""
    return {(task["scope_id"], task["line_id"]): (task["start"], task["finish"]) for task in result["tasks"]}


def hands_on(result):
    """When the cook is busy, in order. Overlaps fail here."""
    busy = sorted((Fraction(t["start"]), Fraction(t["start"]) + Fraction(t["active_minutes"])) for t in result["tasks"]
                  if t["start"] is not None and Fraction(t["active_minutes"]))
    assert all(earlier[1] <= later[0] for earlier, later in zip(busy, busy[1:]))
    return busy


def test_four_dishes_share_one_finish():
    plan = planned(*four_dishes(), plating_minutes="5")
    assert (plan["start"], plan["finish"], plan["total_minutes"], plan["lower_bound"]) == ("0", "45", "45", "45")
    assert not plan["estimate"]
    at = times(plan)
    assert at["mash", "boil"] == ("0", "35")  # 5 active, then 30 while the cook does the rest.
    assert at["mash", "mash"] == ("35", "40")
    for name in (("asparagus", "roast"), ("sauce", "simmer")):
        assert 5 <= Fraction(at[name][0]) and Fraction(at[name][1]) <= 35
    start, finish = map(Fraction, at["steak", "sear"])
    assert finish - start == 15 and finish <= 40
    assert at[None, None] == ("40", "45")
    assert sum(end - start for start, end in hands_on(plan)) == 35
    ready = {row["dish_id"]: (Fraction(row["ready"]), Fraction(row["hold_minutes"])) for row in plan["dishes"]}
    assert ready["mash"] == (40, 0)
    assert all(done + hold == 40 for done, hold in ready.values()) and ready["asparagus"][1] > 0

    unplated = planned(*four_dishes())
    assert unplated["finish"] == "40" and {t["kind"] for t in unplated["tasks"]} == {"action"}


def pair():
    """A takes 20 active minutes. B takes 1, then 18 on its own."""
    return dish("a", action("cook", "20")), dish("b", action("cook", "1", "18"))


def test_search_finds_known_best_orders():
    plan = planned(*pair())
    assert (plan["finish"], plan["lower_bound"], plan["estimate"]) == ("21", "20", False)
    assert times(plan) == {("b", "cook"): ("0", "19"), ("a", "cook"): ("1", "21")}

    waits = planned(dish("l", action("rest", "0", "1"), action("bake", "1", "20", after=["rest"])),
                    dish("k", action("knead", "10")))
    assert waits["finish"] == "22" and not waits["estimate"]
    assert (times(waits)["l", "bake"], times(waits)["k", "knead"]) == (("1", "22"), ("2", "12"))

    alone = planned(dish("a", action("mix", "5", "5"), action("rise", "0", "10", after=["mix"])),
                    dish("k", action("knead", "20")))
    assert times(alone)["k", "knead"] == ("5", "25")
    assert times(alone)["a", "rise"] == ("10", "20")


def test_equal_paths_and_repeats_are_stable():
    dishes = [dish("b", action("stir", "5")), dish("a", action("stir", "5"), action("chop", "5"))]
    plan = planned(*dishes)
    assert times(plan) == {("a", "chop"): ("0", "5"), ("a", "stir"): ("5", "10"), ("b", "stir"): ("10", "15")}
    assert times(planned(*reversed(dishes))) == times(plan)
    crowded = [dish("crowd", *crowd())]
    assert planned(*crowded, node_limit=500) == planned(*crowded, node_limit=500)


def crowd():
    """Work the default search cannot settle: it finds 63, and 62 is possible."""
    return [made for n in range(8) for k in [n * 5 % 19] for made in (
        action(f"p{n}", str(1 + k % 5), str(k * 7 % 23)),
        action(f"q{n}", str(1 + k * 5 % 7), str(k * 5 % 31), after=[f"p{n}"]),
        action(f"r{n}", str(1 + k % 3), str(k * 5 % 13), after=[f"q{n}"]))]


# An order that finishes at 62.
BETTER = "p6 p5 p1 p7 p3 p2 p0 q6 q1 q2 q5 p4 q3 q7 q4 r2 r1 r3 r4 r6 q0 r5 r7 r0"


def test_the_node_limit_stops_the_search():
    first = planned(dish("crowd", *crowd()), node_limit=0)
    assert (first["finish"], first["estimate"], first["nodes"]) == ("65", True, 0)
    default = planned(dish("crowd", *crowd()))
    assert (default["finish"], default["estimate"], default["nodes"]) == ("63", True, 10_000)
    assert planned(dish("crowd", *crowd()), node_limit=700)["nodes"] == 700
    assert finish_of(crowd(), BETTER.split()) == 62


def drawn_graph(pick):
    """Up to 6 tasks. Each waits for some of the earlier ones."""
    names = [f"t{n}" for n in range(pick.randint(2, 6))]
    return [action(name, pick.choice(["0", "1", "2", "3/2", "5", "8"]), pick.choice(["0", "0", "1", "4", "9", "5/2"]),
                   after=[prior for prior in names[:n] if pick.random() < .3])
            for n, name in enumerate(names)]


def finish_of(actions, order):
    """When this hands-on order finishes, found without the solver. None if the links forbid it."""
    minutes = {a["id"]: (Fraction(a["active_minutes"]), Fraction(a["passive_minutes"])) for a in actions}
    waits = [(prior, a["id"], sum(minutes[prior])) for a in actions for prior in a["prerequisites"]]
    waits += [(one, other, minutes[one][0]) for one, other in zip(order, order[1:])]
    start = dict.fromkeys(minutes, Fraction())
    for _ in range(len(minutes) + 1):
        late = [(b, start[a] + gap) for a, b, gap in waits if start[a] + gap > start[b]]
        if not late:
            return max(start[name] + sum(minutes[name]) for name in minutes)
        for name, at in late:
            start[name] = max(start[name], at)
    return None


def best_of_every_order(actions):
    hands = [a["id"] for a in actions if Fraction(a["active_minutes"])]
    finishes = [finish_of(actions, order) for order in permutations(hands)]
    return min(finish for finish in finishes if finish is not None)


def check_possible(plan, actions):
    hands_on(plan)
    at = {line: (Fraction(start), Fraction(finish)) for (_, line), (start, finish) in times(plan).items()}
    for a in actions:
        assert at[a["id"]][1] - at[a["id"]][0] == Fraction(a["active_minutes"]) + Fraction(a["passive_minutes"])
        assert all(at[prior][1] <= at[a["id"]][0] for prior in a["prerequisites"])


def test_small_graphs_match_every_order():
    pick = random.Random(8)
    improved = 0
    for _ in range(300):
        actions = drawn_graph(pick)
        best = best_of_every_order(actions)
        plan = planned(dish("d", *actions))
        assert not plan["estimate"] and Fraction(plan["finish"]) == best, actions
        assert Fraction(plan["lower_bound"]) <= best
        check_possible(plan, actions)
        improved += Fraction(planned(dish("d", *actions), node_limit=0)["finish"]) > best
    assert improved > 5  # Some of these need the search, not only the first order.


def test_a_target_schedules_backward():
    forward, plan = (planned(*four_dishes(), plating_minutes="5", target=target) for target in (None, "15"))
    assert (plan["start"], plan["finish"], plan["total_minutes"], plan["outcome"]) == ("-30", "15", "45", "impossible")
    order = [[(t["scope_id"], t["line_id"]) for t in sorted(p["tasks"], key=lambda t: Fraction(t["start"]))]
             for p in (forward, plan)]
    assert order[0] == order[1] == [("mash", "boil"), ("asparagus", "roast"), ("sauce", "simmer"), ("steak", "sear"),
                                    ("mash", "mash"), (None, None)]
    hands_on(plan)
    assert times(plan)["asparagus", "roast"] == ("-15", "5")
    assert {row["dish_id"]: (row["ready"], row["hold_minutes"]) for row in plan["dishes"]} == {
        "mash": ("10", "0"), "asparagus": ("5", "5"), "sauce": ("5", "5"), "steak": ("10", "0")}


def test_only_proof_makes_a_target_impossible():
    def outcome(target, **options):
        plan = planned(*pair(), target=target, **options)
        return plan["total_minutes"], plan["estimate"], plan["outcome"]
    assert [outcome(target, node_limit=0) for target in ("39", "21", "20", "19")] == [
        ("39", True, "met"), ("39", True, "unproven"), ("39", True, "unproven"), ("39", True, "impossible")]
    assert [outcome(target) for target in ("21", "20")] == [("21", False, "met"), ("21", False, "impossible")]
    # 62 is possible, so the search that stopped at 63 must not deny it.
    assert planned(dish("crowd", *crowd()), target="62")["outcome"] == "unproven"
    assert planned(*pair())["outcome"] is None


def told(plan, scope_id, line_id):
    return next(t for t in plan["tasks"] if (t["scope_id"], t["line_id"]) == (scope_id, line_id))


def test_an_action_waits_for_the_result_it_uses():
    plan = planned(dish("eggs", action("fold", "2", inputs=[{"source": "output", "source_id": "foam"}]),
                        action("beat", "5", "5", outputs=[{"id": "foam", "label": "Foam"}])))
    assert times(plan) == {("eggs", "beat"): ("0", "10"), ("eggs", "fold"): ("10", "12")}


def test_a_recorded_preheat_comes_first():
    plan = planned(dish("bread", action("bake", "0", "30", after=["preheat"]), action("preheat", "0", "15")))
    assert times(plan) == {("bread", "preheat"): ("0", "15"), ("bread", "bake"): ("15", "45")}


@pytest.mark.parametrize("plan", [
    [dish("d", action("a", after=["b"]), action("b", after=["a"]))],
    [dish("d", action("a", "5", inputs=[{"source": "output", "source_id": "made"}],
                      outputs=[{"id": "made", "label": "Made"}]))],
    # Two batches that each need the other, which no plan can hold.
    [dish("d", action("cook"), batches=[
        {"batch_id": name, "paths": [[name]], "problem": None,
         "document": method(action("mix"), components=[{"id": other, "label": other, "action_id": "mix"}])}
        for name, other in (("one", "two"), ("two", "one"))], uses=[
        {"path": path, "batch_id": path[-1], "supply": {"made": "1", "unresolved": "0"}}
        for path in (["one", "two"], ["two", "one"])])]])
def test_cycles_are_refused(plan):
    with pytest.raises(ScheduleError) as refusal:
        planned(*plan)
    assert refusal.value.code == "cycle"


def test_minutes_stay_exact():
    plan = planned(dish("d", action("whisk", "1/3", "1/2")))
    assert (plan["finish"], told(plan, "d", "whisk")["finish"]) == ("5/6", "5/6")
    zero = planned(dish("d", action("season", "0", "0", after=["whisk"]), action("whisk", "5")), plating_minutes="1/2")
    assert (times(zero)["d", "season"], zero["finish"]) == (("5", "5"), "11/2")
    nothing = planned(dish("d", action("season")), target="0")
    assert (nothing["start"], nothing["finish"], nothing["lower_bound"], nothing["outcome"]) == ("0", "0", "0", "met")


def test_too_precise_minutes_are_refused():
    def dinner_of(count):
        return dish("d", *(action(f"t{n}", f"1/{10**9 - n}") for n in range(count)))
    assert not planned(dinner_of(100))["estimate"]
    with pytest.raises(ScheduleError) as refusal:
        planned(dinner_of(300))
    assert refusal.value.code == "too_precise"


@pytest.mark.parametrize("options", [
    {"plating_minutes": None}, {"plating_minutes": "-5"}, {"plating_minutes": "five"}, {"target": "--5"},
    {"target": 45}, {"target": "1/0"}, {"target": ""}])
def test_unreadable_minutes_are_refused(options):
    with pytest.raises(ScheduleError) as refusal:
        planned(*four_dishes(), **options)
    assert refusal.value.code == "invalid_minutes"


def test_plain_recipes_stay_untimed():
    plan = planned(dish("soup", steps=["simmer", "serve"]), dish("toast", document=method()),
                   dish("eggs", action("boil", None, None, cue="Until the whites are firm")))
    assert plan["finish"] is None and plan["total_minutes"] is None
    assert [(t["kind"], t["line_id"], t["label"], t["start"], t["finish"], t["reason"]) for t in plan["tasks"]] == [
        ("step", "simmer", "Simmer.", None, None, "no_time"), ("step", "serve", "Serve.", None, None, "no_time"),
        ("recipe", None, "Fixture", None, None, "no_time"), ("action", "boil", "Boil", None, None, "no_time")]
    assert told(plan, "eggs", "boil")["cue"] == "Until the whites are firm"
    assert all(row["ready"] is None and row["hold_minutes"] is None for row in plan["dishes"])


def test_equipment_changes_nothing():
    crowded = [dish(name, action("bake", "5", "20", equipment="The only oven", temperature=heat))
               for name, heat in (("a", "180 °C"), ("b", "220 °C"))]
    free = [dish(name, action("bake", "5", "20")) for name in ("a", "b")]
    assert planned(*crowded) == planned(*free)


def test_only_recorded_intervals_count():
    rests = dish("steak", action("sear", "10", "5"), action("carve", "2", after=["sear"], label="Carve after a 10 minute rest"))
    plan = planned(rests, dish("salad", action("toss", "5", label="Toss the rest")))
    assert times(plan) == {("steak", "sear"): ("0", "15"), ("salad", "toss"): ("10", "15"), ("steak", "carve"): ("15", "17")}
    assert len(plan["tasks"]) == 3


def test_an_unknown_time_leaves_no_firm_finish():
    for cooked in (four_dishes(), [*pair()]):
        plan = planned(*cooked, plating_minutes="5")
        more = planned(*cooked, dish("rice", action("cook", None, "15")), plating_minutes="5")
        assert {key: at for key, at in times(more).items() if key[0] not in ("rice", None)} == {
            key: at for key, at in times(plan).items() if key[0]}
        assert (more["finish"], more["total_minutes"], more["lower_bound"]) == (None, None, plan["lower_bound"])
        assert times(more)["rice", "cook"] == times(more)[None, None] == (None, None)

    rested = planned(dish("steak", action("sear", "10"), action("rest", "0", None, after=["sear"]),
                          action("carve", "2", after=["rest"])), dish("salad", action("toss", "5")))
    assert times(rested) == {("steak", "sear"): ("0", "10"), ("salad", "toss"): ("10", "15"),
                             ("steak", "rest"): ("10", None), ("steak", "carve"): (None, None)}
    assert {row["dish_id"]: row["ready"] for row in rested["dishes"]} == {"steak": None, "salad": "15"}

    remark = planned(dish("steak", action("sear", "10"), action("carve", "2", after=["sear"]), steps=["serve"]))
    assert times(remark) == {("steak", "sear"): ("0", "10"), ("steak", "carve"): ("10", "12"), ("steak", "serve"): (None, None)}
    assert remark["finish"] is None


def test_times_after_an_untimed_step_are_only_the_earliest(platform):
    client = platform.register()
    document = method(action("knead", "10"), action("shape", "2", after=["knead"]), action("bake", "1", "30", after=["shape"]))
    document["steps"].insert(1, {"id": "temp:rise", "text": "Cover and let rise for 1 hour."})
    plan = solve(frozen(client, recipe(client, "bread", document)), plating_minutes="0")
    assert [(t["label"], t["start"], t["reason"]) for t in sorted(plan["tasks"], key=lambda t: t["label"])] == [
        ("Bake", "12", "after_untimed_step"), ("Cover and let rise for 1 hour.", None, "no_time"),
        ("Knead", "0", None), ("Shape", "10", "after_untimed_step")]
    assert plan["finish"] is None and plan["dishes"][0]["ready"] is None


def why(plan):
    return {task["label"]: (task["start"], task["finish"], task["reason"]) for task in plan["tasks"]}


def test_an_untimed_step_of_a_batch_marks_all_that_waits_for_it(platform):
    client = platform.register()
    red = child(client, action("simmer", "10", "20"), steps=["temp:blend"])
    pasta = recipe(client, "pasta", method(action("mix", "5"), components=[use(red, "200", action_id="mix")]))
    salad = recipe(client, "salad", method(action("toss", "4")))
    plan = solve(frozen(client, pasta, salad), plating_minutes="5")
    marked = "after_untimed_step"
    assert why(plan) == {"Simmer": ("0", "30", None), "Toss": ("10", "14", None), "Mix": ("30", "35", marked),
                         "Temp:blend.": (None, None, "no_time"), "Plating": (None, None, "waits")}
    blend = next(t["id"] for t in plan["tasks"] if t["kind"] == "step")
    assert blend in told(plan, "d1", "mix")["depends_on"] and len(told(plan, "d1", "mix")["depends_on"]) == 2
    assert (plan["finish"], plan["total_minutes"]) == (None, None)
    assert plan["dishes"] == [{"dish_id": "d1", "ready": None, "hold_minutes": None},
                              {"dish_id": "d2", "ready": "14", "hold_minutes": None}]

    middle = child(client, action("stir", "5"), name="middle", components=[use(red, "400", action_id="stir")])
    pie = recipe(client, "pie", method(action("fill", "5"), action("bake", "0", "40", after=["fill"]),
                                       components=[use(middle, "200", action_id="fill")]))
    found = why(solve(frozen(client, pie, operation="nested"), plating_minutes="0"))
    assert (found["Stir"], found["Fill"], found["Bake"]) == (
        ("30", "35", marked), ("35", "40", marked), ("40", "80", marked))

    written = child(client, name="written", steps=["temp:blend"])
    plain = recipe(client, "plain", method(action("mix", "5"), components=[use(written, "200", action_id="mix")]))
    assert why(solve(frozen(client, plain, operation="plain"), plating_minutes="0"))["Mix"] == (None, None, "waits")


def test_an_optional_action_goes_with_its_omitted_ingredients(platform):
    client = platform.register()
    nuts = {"source": "ingredient", "source_id": "temp:nuts"}
    toasted = [{"source": "output", "source_id": "toasted"}]
    document = method(action("wash", "5"),
                      action("toast", "10", after=["wash"], optional=True, inputs=[{**nuts, "quantity": "3"}],
                             outputs=[{"id": "toasted", "label": "Toasted nuts"}]),
                      action("chop", "2", optional=True, inputs=toasted),
                      action("toss", "3", after=["chop"], inputs=[{**nuts, "remainder": True}]),
                      action("dress", "1", after=["toss"], optional=True))
    document["engineering"]["totals"] = [{"ingredient_id": "temp:nuts", "quantity": "5", "unit": "g"}]
    salad = recipe(client, "salad", {**document, "ingredients": [{"id": "temp:nuts", **butter("5"), "optional": True}]})

    def solved(included):
        choices = picked(salad, 0, 0, included=included, inclusion_explicit=True)
        return solve(frozen(client, dish_of(salad, id="d1", selections=choices), operation=str(included)),
                     plating_minutes="0", target="9")
    without, whole = solved(False), solved(True)
    assert (whole["total_minutes"], whole["outcome"]) == ("21", "impossible")
    # Toss is not optional, and nothing says that the dressing was left out.
    assert by_label(without) == {"Wash": ("0", "5"), "Toss": ("5", "8"), "Dress": ("8", "9")}
    assert (without["total_minutes"], without["lower_bound"], without["outcome"]) == ("9", "9", "met")
    assert told(without, "d1", "toss")["depends_on"] == ["d1:action:wash"]


def nutty(*nuts, **fields):
    """Mix, then toast the optional nuts: one line, with one requirement each."""
    made = method(action("mix", "5"), action("toast", "10", optional=True, inputs=[
        {"source": "ingredient", "source_id": "temp:nuts"}]), **fields)
    words = " and ".join(f"5 g {nut}" for nut in nuts)
    return {**made, "ingredients": [{"id": "temp:nuts", "optional": True, "text": words, "interpretation": {
        "requirements": [{"choices": [choice(nut, None, "5")]} for nut in nuts]}}]}


def without(made, *kept):
    """The selections that leave out every optional nut but the kept ones, by position."""
    asked = made["document"]["ingredients"][0]["interpretation"]["requirements"]
    return {each["id"]: {"choice_id": each["choices"][0]["id"], "explicit": True, "included": n in kept,
                         "inclusion_explicit": True} for n, each in enumerate(asked)}


@pytest.mark.parametrize("nuts, kept, complete, bound, outcome, listed", [
    (["walnuts"], [], True, "5", "met", False),
    (["walnuts", "pecans"], [], True, "5", "met", False),
    (["walnuts", "pecans"], [1], True, "10", "impossible", True),
    (["walnuts", "pecans"], [], False, "5", "unproven", True)])
def test_omitted_work_proves_nothing_impossible(platform, nuts, kept, complete, bound, outcome, listed):
    client = platform.register()
    made = recipe(client, "cake", nutty(*nuts, complete=complete))
    plan = solve(frozen(client, dish_of(made, id="d", selections=without(made, *kept))), plating_minutes="0", target="5")
    assert (plan["lower_bound"], plan["outcome"]) == (bound, outcome)
    assert [t["active_minutes"] for t in plan["tasks"] if t["line_id"] == "toast"] == (["10"] if listed else [])


@pytest.mark.parametrize("amount, unit, size, problem, outcome", [
    ("200", "g", "400", None, "met"), ("200", "cup", "400", "incompatible", "unproven"),
    ("200", "g", "1/10", "scale_limit", "unproven")])
def test_omitted_work_of_a_batch_proves_nothing_impossible(platform, amount, unit, size, problem, outcome):
    client = platform.register()
    red = recipe(client, "red", {**nutty("walnuts", "pecans"), "title": "Red", "outputs": [
        {"id": "temp:red", "label": "Red", "yield": {"amount": size, "unit": "g"}}]})
    pie = recipe(client, "pie", method(action("fill", "5"), components=[use(red, amount, unit, action_id="fill")]))
    snapshot = frozen(client, linked(dish_of(pie, id="pie"), red, client, selections=without(red)))
    assert snapshot["dishes"][0]["batches"][0]["problem"] == problem
    plan = solve(snapshot, plating_minutes="0", target="10")
    assert (plan["lower_bound"], plan["outcome"]) == ("10", outcome)
    assert ("Toast" in by_label(plan)) == bool(problem)


def test_an_optional_action_that_takes_a_linked_recipe_stays(platform):
    client = platform.register()
    pesto = {"id": "temp:pesto", "label": "Pesto", "amount": "100", "unit": "g", "action_id": "toast"}
    made = recipe(client, "cake", nutty("walnuts", components=[pesto]))
    plan = solve(frozen(client, dish_of(made, id="d", selections=without(made))), plating_minutes="0", target="5")
    assert plan["outcome"] == "impossible" and by_label(plan)["Toast"] == (None, None)


def test_a_target_with_missing_times():
    dishes = [dish("stew", action("chop", "10", "20")), dish("rice", action("cook", None))]
    plan, late, never = (planned(*dishes, target=target) for target in (None, "40", "20"))
    assert (plan["start"], plan["outcome"]) == ("0", None)
    assert (late["start"], late["finish"], late["outcome"]) == (None, None, "unproven")
    assert never["outcome"] == "impossible" and never["start"] is None
    assert late["tasks"] == never["tasks"] == plan["tasks"]


def test_every_untimed_task_says_why():
    broken = {"batch_id": "b", "paths": [["x"]], "problem": "incompatible", "document": method(action("stir", "5"))}
    plan = planned(
        dish("stew", action("chop", "5", None), action("cook", "5", after=["chop"]), steps=["serve"]),
        dish("draft", action("mix", "5", "5"), action("bake", None), complete=False),
        dish("pie", action("fill", "5"), components=[{"id": "x", "label": "Filling", "action_id": "fill"}],
             batches=[broken], uses=[{"path": ["x"], "batch_id": "b", "supply": {"made": "0", "unresolved": "9"}}]),
        dish("ok", action("fry", "5")))
    why = {(t["scope_id"], t["line_id"]): t["reason"] for t in plan["tasks"]}
    assert why == {("stew", "chop"): "no_time", ("stew", "cook"): "waits", ("stew", "serve"): "no_time",
                   ("draft", "mix"): "incomplete_graph", ("draft", "bake"): "no_time",
                   ("b", "stir"): "not_worked_out", ("pie", "fill"): "waits", ("ok", "fry"): None}


def test_unlinked_or_unsettled_work_keeps_its_minutes():
    broken = {"batch_id": "b", "paths": [["x"]], "problem": "scale_limit", "document": method(
        action("stir", "5", "10", cue="Thick"), steps=["taste"],
        components=[{"id": "stock", "label": "Stock", "action_id": "stir"}])}
    plan = planned(
        dish("draft", action("mix", "5", "5", cue="Smooth"), complete=False, steps=["rest"]),
        dish("pie", action("fill", "5"), components=[{"id": "x", "label": "Filling", "action_id": "fill"}],
             batches=[broken], uses=[{"path": ["x"], "batch_id": "b", "supply": {"made": "0", "unresolved": "9"}}]))
    for scope, line, active, passive, cue in (("draft", "mix", "5", "5", "Smooth"), ("b", "stir", "5", "10", "Thick")):
        task = told(plan, scope, line)
        assert (task["active_minutes"], task["passive_minutes"], task["cue"]) == (active, passive, cue)
    assert set(times(plan).values()) == {(None, None)} and len(plan["tasks"]) == 6
    # The batch's own linked use is named nowhere else in the snapshot.
    assert told(plan, "b", "stock")["kind"] == "component"
    assert told(plan, "b", "stir")["depends_on"] == ["b:component:stock"]


def test_the_result_names_its_tasks_and_inputs():
    plan = planned(*four_dishes(), dish("a/b: c", action("été")), plating_minutes="5.0", target="-7.5", node_limit=9)
    assert {"mash:action:boil", "a%2Fb%3A%20c:action:%C3%A9t%C3%A9", "plating"} <= {t["id"] for t in plan["tasks"]}
    assert told(plan, "mash", "mash")["depends_on"] == ["mash:action:boil"]
    assert [plan[name] for name in ("schema_version", "preview_digest", "plating_minutes", "target", "node_limit")] == [
        1, "fixture-digest", "5", "-15/2", 9]
    assert planned(dish("d", steps=["s"]))["tasks"][0]["id"] == "d:step:s"
    assert planned(dish("d"))["tasks"][0]["id"] == "d:recipe"


# The rest reads cook sessions that the server froze.


def child(client, *actions, name="sauce", **fields):
    """A recipe that makes 400 g for others to use."""
    made = method(*actions, **fields)
    return recipe(client, name, {**made, "title": name.capitalize(), "outputs": [
        {"id": "temp:red", "label": "Sauce", "food_id": BUTTER, "yield": {"amount": "400", "unit": "g"}}]})


def frozen(client, *dishes, operation="cook"):
    """The snapshot of a new cook session. A dish is a recipe or its whole entry."""
    started = cook_session(client, [made if "recipe_id" in made else dish_of(made, id=f"d{n}")
                                    for n, made in enumerate(dishes, 1)], "cook-" + operation)
    return opened(client, started["id"])["snapshot"]


def by_label(plan):
    return {task["label"]: (task["start"], task["finish"]) for task in plan["tasks"]}


def test_batches_finish_before_their_uses(platform):
    client = platform.register()
    red = child(client, action("simmer", "10", "20"))
    lasagna = recipe(client, "lasagna", method(action("fill", "5"), action("top", "5"), components=[
        use(red, "200", identity=f"temp:{name}", action_id=name) for name in ("fill", "top")]))
    plan = solve(frozen(client, lasagna), plating_minutes="0")
    assert by_label(plan) == {"Simmer": ("0", "30"), "Fill": ("30", "35"), "Top": ("35", "40")}
    assert plan["dishes"] == [{"dish_id": "d1", "ready": "40", "hold_minutes": "0"}]

    two = child(client, action("chop", "5"), action("grate", "10"), name="two")
    pasta = recipe(client, "pasta", method(action("mix", "5"), components=[use(two, "200", action_id="mix")]))
    plan = solve(frozen(client, pasta, operation="two"), plating_minutes="0")
    assert by_label(plan)["Mix"] == ("15", "20") and len(told(plan, "d1", "mix")["depends_on"]) == 2

    middle = child(client, action("stir", "5"), name="middle", components=[use(red, "400", action_id="stir")])
    pie = recipe(client, "pie", method(action("bake", "5"), components=[use(middle, "200", action_id="bake")]))
    plan = solve(frozen(client, pie, operation="nested"), plating_minutes="0")
    assert by_label(plan) == {"Simmer": ("0", "30"), "Stir": ("30", "35"), "Bake": ("35", "40")}


def test_dishes_keep_their_own_tasks_and_minutes(platform):
    client = platform.register()
    made = recipe(client, "rice", method(action("cook", "5", "10", optional=True)))
    snapshot = frozen(client, dish_of(made, "2", id="one"), dish_of(made, id="two"))
    plan = solve(snapshot, plating_minutes="0")
    assert snapshot["dishes"][0]["scale"] == "2" and plan["finish"] == "20"
    assert times(plan) == {("one", "cook"): ("0", "15"), ("two", "cook"): ("5", "20")}
    assert all(t["optional"] and t["active_minutes"] == "5" for t in plan["tasks"])


def test_uses_that_need_no_making_add_no_wait(platform):
    client = platform.register()
    red = child(client, action("simmer", "10", "20"))
    pasta = recipe(client, "pasta", method(action("mix", "5"), components=[use(red, "200", action_id="mix")]))
    own = dish_of(pasta, id="pasta")
    alone = {"Mix": ("0", "5")}
    bought = frozen(client, linked(own, red, client, sourcing="buy"), operation="buy")
    assert by_label(solve(bought, plating_minutes="0")) == alone
    quantity_mode(client, BUTTER)
    count(client, BUTTER, "500")
    assert by_label(solve(frozen(client, own, operation="stored"), plating_minutes="0")) == alone

    extra = solve(frozen(client, linked(own, red, client, extra_amount="100"), operation="extra"), plating_minutes="5")
    assert told(extra, "pasta", "mix")["depends_on"] == []
    assert by_label(extra) == {"Simmer": ("0", "30"), "Mix": ("10", "15"), "Plating": ("30", "35")}
    # The pasta waits on the table for the extra sauce, which is no part of it.
    assert extra["dishes"] == [{"dish_id": "pasta", "ready": "15", "hold_minutes": "15"}]

    # Nothing of this use is needed.
    listed = {"path": ["x"], "batch_id": None, "supply": {"made": "0", "unresolved": "0"}}
    unneeded = dish("d", action("mix", "5"), components=[{"id": "x", "label": "X", "action_id": "mix"}], uses=[listed])
    assert by_label(planned(unneeded)) == alone


def test_uses_without_a_method_or_step(platform, monkeypatch):
    client = platform.register()
    pesto = {"id": "temp:pesto", "label": "Pesto", "amount": "100", "unit": "g", "action_id": "toss"}
    pasta = recipe(client, "pasta", method(action("boil", "1", "9"), action("toss", "2", after=["boil"]), components=[pesto]))
    plan = solve(frozen(client, pasta), plating_minutes="0")
    assert by_label(plan) == {"Boil": ("0", "10"), "Toss": (None, None), "Pesto": (None, None)}
    use_task = next(t for t in plan["tasks"] if t["kind"] == "component")
    assert use_task["reason"] == "not_worked_out" and use_task["id"] in told(plan, "d1", "toss")["depends_on"]
    assert plan["finish"] is None and plan["lower_bound"] == "12"

    red = child(client, action("simmer", "10", "20"))
    bare = recipe(client, "bare", method(action("mix", "5"), components=[use(red, "200")]))
    plan = solve(frozen(client, bare, operation="bare"), plating_minutes="0")
    assert by_label(plan) == {"Simmer": ("0", "30"), "Mix": (None, None)} and plan["finish"] is None
    assert told(plan, "d1", "mix")["reason"] == "no_consuming_action"

    linked_pasta = recipe(client, "red", method(action("mix", "5"), components=[use(red, "200", action_id="mix")]))
    monkeypatch.setattr(component_batches, "MAX_PATHS", 0)
    snapshot = frozen(client, linked_pasta, operation="large")
    assert snapshot["expansion"]["problem"] == "too_many_paths"
    assert by_label(solve(snapshot, plating_minutes="0")) == {"Sauce": (None, None), "Mix": (None, None)}


def test_solving_changes_no_cook_session(platform):
    client = platform.register()
    dishes = [recipe(client, name, document["document"]) for name, document in zip("abcd", four_dishes())]
    snapshot = frozen(client, *dishes)
    before, copy = everything(platform), repr(snapshot)
    plan = solve(snapshot, plating_minutes="5", target="15")
    assert (plan["total_minutes"], plan["preview_digest"]) == ("45", snapshot["preview_digest"])
    assert repr(snapshot) == copy and everything(platform) == before
