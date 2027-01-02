"""U40: why a food is “Not sure”, and a count from before its food was tracked by level."""
import typing

import pytest

from platform_app import recipe_summaries
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import dish_of, platform, recipe
from tests.test_platform_b09 import EGG, READY, SALT, URL, around, cup, eggs, judged, kitchen, listed, of, queries, sauce, summary, unmatched, written
from tests.test_platform_b11a import read as read_ideas
from tests.test_platform_b11b import entry_of, planned, week
from tests.test_platform_e04b import reyield
from tests.test_platform_e04c import count, prepared_food, presence, quantity_mode, recount, track
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, either, line, picked, plan
from tests.test_platform_e09a import lines as lines_of, review
from tests.test_platform_p13b1 import Kitchen as Merging
from tests.test_platform_u11a import save

UNSALTED, PEPPER = "food:unsalted-butter", "food:pepper"
NEVER, WAITS, MISSING = ("never_checked", "Olive oil"), ("needs_count", "Olive oil"), ("missing", ["Olive oil"], 1, [])


def causes(shown):
    """What is unsure, each with the words and the name of the food of its reasons."""
    return {each["text"]: [(why["cause"], why["food"] and why["food"]["name"]) for why in each["causes"]] for each in shown["unsure"]}


def why(client, *lines, **document):
    return [*causes(summary(client, cook(client, f"Dish {len(listed(client))}", *lines, **document))).values()]


def oil(amount="10", text=None):
    return line(text or f"{amount} g olive oil", choice("olive oil", OIL, amount))


def smoked(food, name):
    return line(f"100 g smoked {name}", choice(name, food, "100", state="smoked"))


@pytest.mark.parametrize("arrange, needed, expected", [
    (lambda c: None, oil(), [("never_checked", "Olive oil")]),
    (lambda c: presence(c, OIL, "unknown"), oil(), [("never_checked", "Olive oil")]),
    (lambda c: (presence(c, BUTTER, "full"), track(c, BUTTER, "always"), restore(c, BUTTER)), butter("100"), [("needs_count", "Butter")]),
    (lambda c: count(c, BUTTER, "500") and recount(c, BUTTER), butter("100"), [("needs_count", "Butter")]),
    (lambda c: track(c, BUTTER, "untracked"), butter("100"), [("untracked", "Butter")]),
    (lambda c: count(c, BUTTER, "500"), line("1 bunch butter", choice("butter", BUTTER, "1", "bunch")), [("not_converted", "Butter")]),
    (lambda c: count(c, BUTTER, "2", "box"), butter("100"), [("not_converted", "Butter")]),
    (lambda c: count(c, BUTTER, "500", state="cooked"), butter("100"), [("other_kind", "Butter")]),
    (lambda c: presence(c, BUTTER, "full"), smoked(BUTTER, "butter"), [("other_kind", "Butter")]),
    (lambda c: presence(c, BUTTER, "out"), smoked(BUTTER, "butter"), [("cannot_tell", "Butter")]),
    (lambda c: count(c, BUTTER, "230"), cup(BUTTER, "butter"), [("too_close", "Butter")]),
    (lambda c: count(c, BUTTER, "10") and count(c, BUTTER, "5", "box"), cup(BUTTER, "butter"), [("not_converted", "Butter")]),
    (lambda c: None, {"text": "a little something"}, [("unread_line", None)]),
    (lambda c: None, {**butter("100"), "unresolved": True}, [("unread_line", None)]),
    (lambda c: None, {"text": "100 g margarine", "interpretation": {**butter("100")["interpretation"], "source_text": "100 g butter"}},
     [("unread_line", None)]),
    (lambda c: None, unmatched(), [("no_food", None)])])
def test_each_cause_is_named(platform, arrange, needed, expected):
    alice = platform.register()
    arrange(alice)
    shown = summary(alice, cook(alice, "Dish", needed))
    assert shown["status"] == "unsure" and list(causes(shown).values()) == [expected]


def test_a_cause_of_a_remark_a_substitute_and_a_recipe_that_fails(platform):
    alice = platform.register()
    count(alice, BUTTER, "500")
    made = written(alice, "Dish", "100 g butter, then 2 cups chicken broth")
    assert [*causes(summary(alice, made)).values()] == [[("remark", None)]]
    toast = cook(alice, "Toast", butter("100"))
    save(alice, toast, picked(toast, 0, 0, substitute="margarine"))
    shown = alice.get(f"{URL}/{toast['id']}", params={"plan": True}).json()
    assert causes(shown) == {"margarine": [("typed", None)]}
    long = summary(alice, cook(alice, "Long", butter("100.123456789")), "0.000000000000000001")
    assert [*causes(long).values()] in ([], [[("not_worked_out", None)]])


def test_a_cause_in_a_linked_recipe(platform):
    alice = platform.register()
    count(alice, EGG, "10", "unit")
    child = sauce(alice, None, "Sauce", oil("200"))
    pasta = around(alice, child, "Pasta", "100", "g", eggs())
    party = around(alice, pasta, "Party", "1", "unit")
    for made in (pasta, party):
        [found] = summary(alice, made)["unsure"]
        assert found["causes"] == [{"cause": "never_checked", "food": {"id": OIL, "name": "Olive oil"}}]
        assert found["lines"][0]["ingredient_id"] == child["document"]["ingredients"][0]["id"]
    reyield(alice, child, "500")
    assert causes(summary(alice, pasta)) == {"Sauce": [("linked_recipe", None)]}
    dough = recipe(alice, "Dough", {"title": "Dough", "outputs": [{"label": "Dough", "yield": {"amount": "400", "unit": "g"}}]})
    assert causes(summary(alice, around(alice, dough, "Pizza", label="Dough"))) == {"Dough": [("asks_for_nothing", None)]}


def test_a_recipe_that_may_be_there_is_named(platform):
    alice = platform.register()
    red = prepared_food(alice, "Red sauce")
    pasta = around(alice, sauce(alice, red), "Pasta")
    track(alice, red, "presence")
    assert causes(summary(alice, pasta)) == {"200 g butter": [("maybe_made", "Red sauce")]}
    # Its own doubt comes first, because that stays whether or not the sauce is made.
    track(alice, BUTTER, "untracked")
    assert causes(summary(alice, pasta)) == {"200 g butter": [("untracked", "Butter")]}


def test_an_amount_that_waits_is_named(platform):
    alice = platform.register()
    count(alice, BUTTER, "1000")
    child = recipe(alice, "Sauce", {"title": "Sauce", "outputs": [{"label": "Sauce", "yield": {"amount": "400", "unit": "g"}}],
        "ingredients": [{**butter("200"), "id": "temp:butter"}], "steps": [{"id": "temp:stir", "text": "Stir."}],
        "engineering": {"complete": False, "totals": [], "actions": [{"id": "mix", "step_id": "temp:stir", "label": "Stir", "inputs": [
            {"source": "ingredient", "source_id": "temp:butter", "scale_mode": "custom", "custom_factor": "3"}]}]}})
    assert causes(summary(alice, around(alice, child, "Pasta"))) == {"200 g butter": [("waits_for_amount", "Butter")]}


def test_every_doubt_has_a_cause(platform):
    alice = platform.register()
    made = kitchen(alice)
    for scale in ("1", "2", "7/2"):
        shown = summary(alice, made, scale)
        assert shown["unsure"]
        for each in shown["unsure"]:
            found = [(why["cause"], why["food"] and why["food"]["id"]) for why in each["causes"]]
            assert found and len(found) == len({*found}) and {cause for cause, _ in found} <= {*typing.get_args(recipe_summaries.Cause)}


def test_two_causes_are_both_named(platform):
    alice = platform.register()
    text = "2 tbsp olive oil, for the rice"
    made = written(alice, "Rice", text)
    assert causes(summary(alice, made)) == {text: [NEVER, ("remark", None)]}
    presence(alice, OIL, "available")
    shown = summary(alice, made)
    assert causes(shown) == {text: [("remark", None)]} and shown["unsure"][0]["remarks"] == ["for the rice"]


def test_only_the_foods_in_doubt_are_named(platform):
    alice = platform.register()
    count(alice, BUTTER, "0")
    assert why(alice, either("100")) == [[NEVER]]
    recount(alice, BUTTER)
    assert why(alice, either("100")) == [[("needs_count", "Butter"), NEVER]]
    track(alice, UNSALTED, "presence")
    assert why(alice, butter("100")) == [[("needs_count", "Butter")]]
    presence(alice, SALT, "out")
    track(alice, PEPPER, "presence")
    both = {"text": "salt and pepper", "interpretation": {"requirements": [
        {"choices": [{"food": name, "food_id": food, "amount": {"kind": "to_taste"}}]} for name, food in (("salt", SALT), ("pepper", PEPPER))]}}
    shown = summary(alice, cook(alice, "Steak", both))
    assert [each["name"] for each in shown["missing"]] == ["Salt"] and causes(shown) == {"salt and pepper": [("never_checked", "Black pepper")]}


def test_a_stand_in_counts_once_some_is_there(platform):
    alice = platform.register()
    count(alice, UNSALTED, "500")
    recount(alice, UNSALTED)
    assert why(alice, butter("100")) == [[("needs_count", "Unsalted butter")]]


def test_the_cause_is_that_of_the_plan_or_the_cook(platform):
    alice = platform.register()
    count(alice, BUTTER, "500")
    recount(alice, BUTTER)
    made = cook(alice, "Dish", either("100"))
    both = [("needs_count", "Butter"), NEVER]
    assert [*causes(summary(alice, made)).values()] == [both]
    save(alice, made, picked(made, 0, 0))
    assert [*causes(alice.get(f"{URL}/{made['id']}", params={"plan": True}).json()).values()] == [both[:1]]
    session = fixtures.cook_session(alice, [{**dish_of(made, id="dish"), "selections": picked(made, 0, 1)}])
    shown = alice.get(f"{URL}/{made['id']}", params={"cook_session_id": session["id"]}).json()
    assert [*causes(shown).values()] == [both[1:]]


def test_a_cause_names_nothing_of_another_household(platform):
    alice, bob = platform.register(), platform.register("bob")
    made = cook(alice, "Dish", oil())
    assert bob.get(f"{URL}/{made['id']}").status_code == 404
    presence(bob, OIL, "full")
    assert [*causes(summary(alice, made)).values()] == [[NEVER]]


def test_causes_change_no_answer(platform):
    """The list and the saved replies have no cause, and say otherwise the same as the one recipe."""
    alice = platform.register()
    made = kitchen(alice)
    one, all_ = summary(alice, made), of(alice, made)
    assert all("causes" not in each for each in all_["unsure"]) and judged(one) == judged(all_)
    assert [{**each, "causes": None} for each in all_["unsure"]] == [{**each, "causes": None} for each in one["unsure"]]


# A count from before the food was tracked by level


def ready(client, made):
    """What every reader says of one recipe, which has to be the same."""
    shown = judged(summary(client, made))
    assert shown == judged(of(client, made))
    return shown


@pytest.fixture
def alice(platform):
    client = platform.register()
    quantity_mode(client, OIL)
    return client


def by_level(client, food=OIL, operation="by-level"):
    _mode(client, food, "presence", operation)


def change(client, food, version, operation, **fields):
    response = client.post("/api/stock/change", json={"operation_id": operation, "food_id": food, "version": version, **fields})
    assert response.status_code == 200, response.text
    return response.json()


def test_a_count_from_before_it_was_tracked_by_level(alice):
    made = cook(alice, "Rice", oil())
    unsure = ("unsure", [], 0, ["10 g olive oil"])
    assert ready(alice, made) == MISSING
    count(alice, OIL, "500", "ml")
    by_level(alice)
    assert ready(alice, made) == READY
    # Counted again as 0, and then by level once more.
    quantity_again = lambda n: _mode(alice, OIL, "quantity", f"amount-{n}")
    quantity_again(1)
    count(alice, OIL, "0", "ml", operation="none", version=3)
    by_level(alice, operation="again")
    assert ready(alice, made) == MISSING
    # One of two balances is enough, in any unit.
    quantity_again(2)
    count(alice, OIL, "0", "ml", operation="none-2", version=6)
    count(alice, OIL, "1", "bottle")
    by_level(alice, operation="third")
    assert ready(alice, made) == READY
    # Another change of tracking since then tells nothing.
    _mode(alice, OIL, "untracked", "off")
    by_level(alice, operation="fourth")
    assert ready(alice, made) == unsure and causes(summary(alice, made)) == {"10 g olive oil": [WAITS]}


def test_a_count_that_was_stale_before_says_nothing(alice):
    made = cook(alice, "Rice", oil())
    count(alice, OIL, "500", "ml")
    recount(alice, OIL)
    by_level(alice)
    assert ready(alice, made)[0] == "unsure" and causes(summary(alice, made)) == {"10 g olive oil": [WAITS]}


def test_a_zero_that_nobody_said_stays_unsure(alice):
    made = cook(alice, "Rice", oil())
    counted = count(alice, OIL, "500", "ml")
    change(alice, OIL, counted["version"], "back", action="reverse", reverse_id=counted["id"], unit="ml")
    by_level(alice)
    assert causes(summary(alice, made)) == {"10 g olive oil": [WAITS]}


def test_a_level_counts_before_an_older_count(alice):
    made = cook(alice, "Rice", oil())
    count(alice, OIL, "500", "ml")
    by_level(alice)
    out = change(alice, OIL, 0, "out", action="recalibrate", presence="out")
    assert ready(alice, made) == MISSING
    back = change(alice, OIL, out["version"], "undo", action="reverse", reverse_id=out["id"], unit="presence")
    assert ready(alice, made) == READY
    change(alice, OIL, back["version"], "unknown", action="recalibrate", presence="unknown")
    assert causes(summary(alice, made)) == {"10 g olive oil": [NEVER]}


@pytest.fixture
def oils(platform):
    """Olive oil that was counted and is tracked by level since, and the same oil under another name."""
    kitchen = Merging(platform)
    [other] = kitchen.named("Oil from the market", category="category:pantry")
    _mode(kitchen.client, OIL, "quantity", "by-amount")
    count(kitchen.client, OIL, "500", "ml")
    return kitchen, other


def test_a_merge_says_no_level(oils):
    kitchen, other = oils
    alice = kitchen.client
    made = cook(alice, "Rice", oil())
    by_level(alice)
    # Its level is from before its tracking changed twice, so nobody can rely on it.
    _mode(alice, other, "presence", "other-level")
    presence(alice, other, "full")
    _mode(alice, other, "quantity", "other-amount")
    _mode(alice, other, "presence", "other-level-again")
    merge = kitchen.merge(other, OIL)
    assert ready(alice, made) == READY
    kitchen.part(merge)
    assert ready(alice, made) == READY


def test_a_merge_brings_a_level_that_somebody_gave(oils):
    kitchen, other = oils
    alice = kitchen.client
    made = cook(alice, "Rice", oil())
    by_level(alice)
    _mode(alice, other, "presence", "other-level")
    presence(alice, other, "out")
    kitchen.merge(other, OIL)
    assert ready(alice, made) == MISSING


def test_how_a_merged_food_was_tracked_does_not_matter(oils):
    kitchen, other = oils
    alice = kitchen.client
    made = cook(alice, "Rice", oil())
    _mode(alice, other, "presence", "other-level")
    kitchen.merge(other, OIL)
    by_level(alice)
    assert ready(alice, made) == READY


def test_everything_that_judges_agrees_on_an_old_count(alice):
    made = cook(alice, "Rice", oil(), eggs())
    count(alice, EGG, "5", "unit")
    count(alice, OIL, "500", "ml")
    by_level(alice)
    assert ready(alice, made) == ("ready", [], 2, [])
    assert [row["status"] for row in plan(alice, [dish_of(made)])["rows"]] == ["available", "sufficient"]
    planned(alice, made)
    from_count = week(alice), read_ideas(alice)
    assert from_count[0] == [("Rice", "ready", [], [])]
    added = alice.post("/api/shopping-list/recipes", json={"operation_id": "add", "recipes": [{"recipe_id": made["id"], "scale": "1"}]})
    assert added.status_code == 200 and added.json()["items"] == []
    # Stock and what a cook takes know a food by level as before.
    [row] = [each for each in alice.get("/api/stock", params={"view": "all"}).json()["foods"] if each["id"] == OIL]
    assert row["mode"] == "presence" and not [each for each in row["balances"] if not each["stale"]]
    session = fixtures.cook_session(alice, [dish_of(made, id="dish")])
    lines = {each["food"]: each for each in lines_of(review(alice, session), "dish")}
    assert lines["olive oil"]["reason"] == "Stock has no amount for this"
    change(alice, OIL, 0, "half", action="recalibrate", presence="half")
    assert (week(alice), read_ideas(alice)) == from_count


def test_one_level_and_its_undo_reach_the_dinner_ideas(alice):
    cook(alice, "Rice", oil())
    track(alice, OIL, "presence")
    here = lambda: [(each["kind"], each["recipe"]["status"]) for each in read_ideas(alice)]
    assert here() == [("never_cooked", "unsure")]
    plenty = change(alice, OIL, 0, "plenty", action="recalibrate", presence="available")
    assert here() == [("everything_here", "ready")]
    change(alice, OIL, plenty["version"], "undo", action="reverse", reverse_id=plenty["id"], unit="presence")
    assert here() == [("never_cooked", "unsure")]


def test_none_from_an_old_count_is_bought(alice):
    made = cook(alice, "Rice", oil())
    count(alice, OIL, "0", "ml")
    by_level(alice)
    planned(alice, made)
    assert week(alice) == [("Rice", "missing", ["Olive oil"], [])]
    entry = entry_of(alice, OIL)
    assert (entry["status"], entry["presence"]) == ("short", "unknown")
    added = alice.post("/api/shopping-list/recipes", json={"operation_id": "add", "recipes": [{"recipe_id": made["id"], "scale": "1"}]})
    [item] = added.json()["items"]
    assert item["food"]["id"] == OIL and not item["uncertain"]


def test_a_prepared_food_keeps_its_doubt(alice):
    red = prepared_food(alice, "Red sauce")
    pasta = around(alice, sauce(alice, red), "Pasta")
    count(alice, red, "400")
    assert ready(alice, pasta)[0] == "ready"
    by_level(alice, red)
    assert causes(summary(alice, pasta)) == {"200 g butter": [("maybe_made", "Red sauce")]}


def test_the_sheet_reads_an_old_count(alice):
    made = cook(alice, "Rice", oil())
    def held():
        shown = alice.get(f"/api/recipes/{made['id']}/line-food", params={"ingredient_id": made["document"]["ingredients"][0]["id"]}).json()
        return shown["choices"][0]["stock"]
    count(alice, OIL, "500", "ml")
    assert held()["counted"] == []
    by_level(alice)
    assert (held()["mode"], held()["stock"]) == ("presence", [])
    assert [(each["value"], each["unit"], each["stale"]) for each in held()["counted"]] == [("500", "ml", False)]
    change(alice, OIL, 0, "half", action="recalibrate", presence="half")
    assert held()["counted"] == [] and [each["value"] for each in held()["stock"]] == ["half"]


def test_the_list_asks_and_sends_no_more(alice, platform):
    """Old counts are read once for the household, and only when there are any."""
    for n in range(3):
        cook(alice, f"Rice {n}", oil())
    count(alice, OIL, "500", "ml")
    listed(alice)
    with queries(platform) as before:
        listed(alice)
    by_level(alice)
    listed(alice)
    with queries(platform) as after:
        listed(alice)
    assert len([sql for sql in before if "before_value,after_value FROM stock_changes" in str(sql)]) == 0
    assert len([sql for sql in after if "before_value,after_value FROM stock_changes" in str(sql)]) == 1


# Helpers


def restore(client, food):
    client.restored = getattr(client, "restored", 0) + 1
    _mode(client, food, "presence", f"back-{client.restored}-{food}")


def _mode(client, food, mode, operation):
    body = {"scope": "food", "target": food, "mode": mode}
    token = client.post("/api/stock/settings/preview", json=body).json()["preview_digest"]
    response = client.post("/api/stock/settings", json={**body, "operation_id": operation, "preview_digest": token})
    assert response.status_code == 200, response.text
