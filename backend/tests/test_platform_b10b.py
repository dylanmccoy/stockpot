"""B10B: one undo returns stock, plans and the list to before Done, and the cook can be finished again."""
from fractions import Fraction
import json
import sqlite3

import pytest

from tests.platform_fixtures import (cook_session, discard_success, dish_of, installation, platform, race_writes, restore_backup,
                                     stock)
from tests.test_platform_b07 import kitchen, noon
from tests.test_platform_b10a import (DAY, FLOUR, Dinner, finish, finished, history, on_list, ranged, rest, said, saved_meal, spoken, summary)
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, presence, quantity_mode, recount, track
from tests.test_platform_e05a import archive, everything, purge, removal, rows
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, line
from tests.test_platform_e07a import abandon, as_checks, check, member, opened, step
from tests.test_platform_e07b import start as start_timer, write
from tests.test_platform_e09a import RECORDS, URL, balance, change, events, refused, toast
from tests.test_platform_e09b import Kitchen, review, split
from tests.test_platform_exact_amounts import flour, measurement, session_of
from tests.test_platform_h06 import change as change_plan, changed, drop, from_meal, link, listed as planned, plan, shown as shown_plan
from tests.test_platform_h07 import add, change as change_item, failing, listed as shopping, remove, tick, untick
from tests.test_platform_h09 import buy, undo as take_back
from tests.test_platform_p13b2 import Kitchen as Splitting


@pytest.fixture
def splitting(platform):
    """A kitchen whose foods can be merged and split."""
    return Splitting(platform)


def undo(client, record, key="undo"):
    return client.post(f"{RECORDS}/{record['id']}/undo", json={"operation_id": key})


def undone(client, record, key="undo"):
    response = undo(client, record, key)
    assert response.status_code == 200, response.text
    return response.json()


def stock_changes(platform):
    return rows(platform, "SELECT id, action, first_id, reverses_id FROM stock_changes ORDER BY sequence")


# Stock comes back


def test_what_was_taken_and_ran_out_comes_back(platform):
    client = platform.register()
    session, _ = toast(client, amount="60", stocked="100")
    record = finished(client, session, review(client, session), ran_out=[BUTTER])
    assert balance(client) == [("0", False)]
    _, took, emptied = stock_changes(platform)
    copy = undone(client, record)
    assert balance(client) == [("100", False)]
    back = stock_changes(platform)[3:]
    assert {(action, first, reverses) for _, action, first, reverses in back} == {
        ("reverse", None, took[0]), ("reverse", None, emptied[0])}
    assert (copy["state"], copy["version"], copy["undone_record_id"]) == ("active", 1, record["id"])
    assert copy["id"] != session["id"] and opened(client, copy["id"])["state"] == "active"

def grams(client, food, unit="g"):
    """What there is of a food in a unit, whether that is an estimate, and whether it waits for a count."""
    found = [each for shown in client.get("/api/stock?view=all").json()["foods"] if shown["id"] == food for each in shown["balances"]]
    value, = [(each["value"], bool(each["estimated"]), bool(each["stale"])) for each in found if each["unit"] == unit]
    return value


def adjust(client, food, action, amount=None, key="adjust", unit="g", **fields):
    """Change stock by hand, from the balance as it is now."""
    found = [each for shown in client.get("/api/stock?view=all").json()["foods"] if shown["id"] == food for each in shown["balances"]
             if each["unit"] == unit]
    response = client.post("/api/stock/change", json={
        "operation_id": key, "food_id": food, "action": action, "version": found[0]["version"] if found else 0, "amount": amount,
        "reason": "By hand", **({} if unit == "presence" else {"unit": unit}), **fields})
    assert response.status_code == 200, response.text
    return response.json()


def butter_gone(client, amount="60", **answers):
    """A cook that took this much butter, and what Done saved of it."""
    session = cook_session(client, [dish_of(cook(client, "Toast", butter(amount)), id="dish")])
    return finished(client, session, review(client, session), **answers)


def test_every_unit_comes_back(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    count(client, BUTTER, "2", "can", basis="400 g")
    record = butter_gone(client, ran_out=[BUTTER])
    assert (grams(client, BUTTER)[0], grams(client, BUTTER, "can")[0]) == ("0", "0")
    undone(client, record)
    assert (grams(client, BUTTER)[0], grams(client, BUTTER, "can")[0]) == ("100", "2")


@pytest.mark.parametrize(("level", "back"), [("low", "low"), ("available", "available"), (None, "unknown")])
def test_a_level_comes_back(platform, level, back):
    client = platform.register()
    presence(client, BUTTER, level) if level else track(client, BUTTER, "presence")
    record = butter_gone(client, ran_out=[BUTTER])
    assert balance(client) == [("out", False)]
    undone(client, record)
    assert balance(client) == [(back, False)]


def test_nothing_taken_writes_no_stock_change(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    record = butter_gone(client, deduct=False)
    before = stock_changes(platform)
    undone(client, record)
    assert stock_changes(platform) == before and balance(client) == [("100", False)]


def named(name):
    return {"new_food": {"name": name, "mode": "quantity"}}


def test_what_was_kept_as_a_new_food_is_taken_back(platform):
    evening = Kitchen(platform.register(), linked=False)
    client, flour = evening.client, evening.flour
    record = finished(client, evening.session, review(client, evening.session), outputs=[evening.keep(credit=named("Spare dough"))])
    spare = next(scope for scope in record["scopes"] if scope["output"])["output"]["credit"]["food_id"]
    assert (grams(client, flour)[0], grams(client, spare)[0]) == ("300", "600")
    undone(client, record)
    assert (grams(client, flour)[0], grams(client, spare)[0]) == ("1000", "0")
    assert "Spare dough" in [food["name"] for food in client.get("/api/stock?view=all").json()["foods"]]


def test_later_use_and_purchases_stay(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    record = butter_gone(client)
    adjust(client, BUTTER, "remove", "30")
    undone(client, record)
    assert grams(client, BUTTER) == ("70", False, False)


def test_a_purchase_after_running_out_stays(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    record = butter_gone(client, ran_out=[BUTTER])
    adjust(client, BUTTER, "add", "250")
    undone(client, record)
    assert grams(client, BUTTER) == ("350", False, False)


def test_a_food_is_judged_by_what_it_ends_at(platform):
    evening = Kitchen(platform.register())
    client, flour = evening.client, evening.flour
    record = finished(client, evening.session, review(client, evening.session), outputs=[evening.keep(credit={"food_id": flour})])
    assert grams(client, flour)[0] == "900"
    adjust(client, flour, "remove", "700")
    undone(client, record)
    assert grams(client, flour)[0] == "300"


# How sure an amount is


@pytest.mark.parametrize("estimated", [False, True])
@pytest.mark.parametrize("emptied", [False, True])
def test_an_untouched_balance_is_as_sure_as_before(platform, estimated, emptied):
    client = platform.register()
    count(client, BUTTER, "100", estimated=estimated)
    session = cook_session(client, [dish_of(cook(client, "Salad", ranged()), id="dish")])
    record = finished(client, session, review(client, session), ran_out=[BUTTER] if emptied else [])
    assert grams(client, BUTTER) == (("0", False, False) if emptied else ("40", True, False))
    undone(client, record)
    assert grams(client, BUTTER) == ("100", estimated, False)


def test_a_later_change_keeps_an_estimate(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    session = cook_session(client, [dish_of(cook(client, "Salad", ranged()), id="dish")])
    record = finished(client, session, review(client, session))
    adjust(client, BUTTER, "add", "50")
    undone(client, record)
    assert grams(client, BUTTER) == ("150", True, False)


@pytest.mark.parametrize("bought", [False, True])
def test_an_amount_that_waited_for_a_count_waits_again(platform, bought):
    client = platform.register()
    count(client, BUTTER, "100")
    recount(client, BUTTER)
    record = butter_gone(client, ran_out=[BUTTER])
    assert grams(client, BUTTER) == ("0", False, False)
    if bought:
        adjust(client, BUTTER, "add", "250")
    undone(client, record)
    assert grams(client, BUTTER) == ("350" if bought else "100", False, True)


def test_a_very_long_fraction_comes_back_exactly(platform):
    client = platform.register()
    stock(client, FLOUR, "3000", "ml", "flour")
    measurement(client, {"id": FLOUR, "name": "wheat flour"}, "cup", convention="us_customary")
    session = session_of(client, cook(client, "Bread", flour("1", "lb")))
    for number in range(2):
        record = finished(client, session, review(client, session, operation=f"review-{number}"), f"done-{number}")
        assert balance(client, FLOUR) == [("16845692072789633/8000000000000", False)]
        session = undone(client, record, f"undo-{number}")
        assert balance(client, FLOUR) == [("3000", False)]


def test_a_counted_food_has_its_level_again(platform):
    client = platform.register()
    count(client, BUTTER, "400")
    adjust(client, BUTTER, "remove", "100", "used")

    def level():
        shown, = [food for food in client.get("/api/stock?view=all").json()["foods"] if food["id"] == BUTTER]
        return shown["balances"][0]["level"]
    before = level()
    record = butter_gone(client, ran_out=[BUTTER])
    assert level() != before
    undone(client, record)
    assert level() == before


# When it is refused


def protected(kitchen, record, problem, food, name=None):
    """The undo is refused for this food and problem, the preview says so too, and nothing changes."""
    before, name = kitchen.dump(), name or kitchen.name(food)
    detail = refused(undo(kitchen.client, record, next(kitchen.keys)), 409, "undo_refused")
    assert (detail["problem"], detail["food"]) == (problem, {"id": food, "name": name}), detail
    assert name in detail["message"] and detail["message"].endswith(", so this cook cannot be taken back.")
    assert previewed(kitchen.client, record) == {"problem": problem, "reason": detail["message"], "food": detail["food"], "kept": []}
    assert kitchen.dump() == before


def previewed(client, record):
    response = client.post(f"{RECORDS}/{record['id']}/undo/preview", json={})
    assert response.status_code == 200, response.text
    return response.json()


def pressed(kitchen, *foods, key="cook", client=None, **answers):
    """Cook these (food, grams) as one dish and press Done."""
    client = client or kitchen.client
    session = cook_session(client, [dish_of(kitchen.cook(key, *foods), id="dish")], key)
    return finished(client, session, review(client, session, operation="review " + key), key, **answers)


@pytest.mark.parametrize(("problem", "since"), [
    ("counted", lambda k, a, b, record: k.change(a, "recalibrate", k.on_hand(a))),
    ("counted", lambda k, a, b, record: pressed(k, (a, "1"), key="other", ran_out=[a])),
    ("reversed", lambda k, a, b, record: k.change(a, "reverse", reverse_id=record["scopes"][0]["lines"][0]["changes"][0]["id"])),
    ("reversed", lambda k, a, b, record: k.change(a, "reverse", reverse_id=k.change(a, "add", "5")["id"])),
    ("merged", lambda k, a, b, record: k.merge(b, a)),
    ("merged", lambda k, a, b, record: k.part(k.merge(b, a))),
    ("tracking_changed", lambda k, a, b, record: (k.track(a, "untracked"), k.track(a, "quantity"))),
])
def test_a_later_change_of_a_counted_food_refuses(splitting, problem, since):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    record = pressed(splitting, (a, "20"))
    since(splitting, a, b, record)
    protected(splitting, record, problem, a)


def says_it_ran_out(client, key="later", amount="10"):
    session = cook_session(client, [dish_of(cook(client, "Eggs", butter(amount)), id="dish")], key)
    return finished(client, session, review(client, session, operation="review " + key), key, ran_out=[BUTTER])


@pytest.mark.parametrize(("start", "answers"), [
    ("counted", {"ran_out": [BUTTER]}), ("all taken", {}), ("level", {"ran_out": [BUTTER]})])
def test_a_later_cook_that_ran_out_refuses_without_a_stock_change(platform, start, answers):
    """The food was at 0 or Out already, so only that cook's record says it."""
    client = platform.register()
    presence(client, BUTTER, "available") if start == "level" else count(client, BUTTER, "60" if start == "all taken" else "100")
    record = butter_gone(client, **answers)
    later = says_it_ran_out(client)
    assert later["ran_out"][0]["stock_changes"] == []
    before = everything(platform)
    detail = refused(undo(client, record), 409, "undo_refused")
    assert (detail["problem"], detail["food"]["id"]) == ("counted", BUTTER) and previewed(client, record)["problem"] == "counted"
    assert everything(platform) == before
    # Nobody says it any more once that cook is taken back.
    undone(client, later, "first")
    undone(client, record)
    assert balance(client) == [({"all taken": "60", "level": "available"}.get(start, "100"), False)]


def test_a_merge_into_another_food_names_that_one(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    record = pressed(splitting, (a, "20"))
    splitting.merge(a, b)
    protected(splitting, record, "merged", b)


def test_a_merge_that_moves_nothing_refuses(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "0")
    record = pressed(splitting, (a, "20"))
    entries = splitting.entries()
    splitting.merge(b, a)
    assert splitting.entries() == entries
    protected(splitting, record, "merged", a)


def test_a_split_of_an_earlier_merge_refuses(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    merge = splitting.merge(a, b)
    record = pressed(splitting, (b, "20"))
    splitting.split(merge, splitting.shares(merge, "100", "130"))
    protected(splitting, record, "merged", b)


def test_undoing_an_earlier_merge_refuses(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(b, "150")
    merge = splitting.merge(a, b)
    record = pressed(splitting, (b, "20"))
    splitting.part(merge)
    protected(splitting, record, "merged", b)


def test_what_was_kept_and_used_since_refuses(platform):
    evening = Kitchen(platform.register())
    client = evening.client
    record = finished(client, evening.session, review(client, evening.session), outputs=[evening.keep()])
    adjust(client, evening.food, "remove", "1")
    before = everything(platform)
    detail = refused(undo(client, record), 409, "undo_refused")
    assert (detail["problem"], detail["food"]) == ("used", {"id": evening.food, "name": "Dough"})
    assert detail["message"] == "Less Dough is left than this cook added, so this cook cannot be taken back."
    assert previewed(client, record)["problem"] == "used" and everything(platform) == before


@pytest.mark.parametrize(("problem", "since"), [
    ("changed", [("add", {})]), ("counted", [("recalibrate", {"presence": "out"})]), ("changed", [("add", {}), ("remove", {})])])
def test_any_later_change_of_a_level_refuses(platform, problem, since):
    client = platform.register()
    presence(client, BUTTER, "low")
    record = butter_gone(client, ran_out=[BUTTER])
    for number, (action, fields) in enumerate(since):
        adjust(client, BUTTER, action, key=f"since-{number}", unit="presence", **fields)
    before = everything(platform)
    assert refused(undo(client, record), 409, "undo_refused")["problem"] == problem
    assert everything(platform) == before


def test_what_was_not_changed_by_the_cook_does_not_refuse(splitting):
    a, b, c, d = splitting.named("Garden scallions", "Market scallions", "Wild chives", "Wild leeks")
    for food, amount in ((a, "100"), (b, "150"), (c, "70"), (d, "10")):
        splitting.stock(food, amount)
    splitting.stock(a, "1", "bunch")
    splitting.track(b, "untracked")
    splitting.track(b, "quantity")
    splitting.change(b, "recalibrate", "150")
    splitting.merge(a, b)
    record = pressed(splitting, (b, "20"), ran_out=[])
    assert splitting.on_hand(b) == "230"
    held = splitting.held(b, "bunch")
    splitting.change(b, "recalibrate", "4", unit="bunch", version=held["version"])
    splitting.track(d, "untracked")
    splitting.change(c, "recalibrate", "1")
    splitting.change(c, "add", "5")
    undone(splitting.client, record)
    assert (splitting.on_hand(b), splitting.on_hand(b, "bunch"), splitting.on_hand(c)) == ("250", "4", "6")


@pytest.mark.parametrize("last", [0, 1])
def test_only_one_of_two_cooks_of_a_food_is_taken_back(splitting, last):
    butter, = splitting.named("Farm butter")
    splitting.stock(butter, "100")
    records = [pressed(splitting, (butter, "20"), key=key) for key in ("one", "two")]
    undone(splitting.client, records.pop(last), "first")
    assert splitting.on_hand(butter) == "80"
    protected(splitting, records[0], "reversed", butter)


def test_one_protected_food_keeps_everything(splitting):
    first, second, third = splitting.named("Wild leeks", "Wild chives", "Wild ramps")
    for food in (first, second, third):
        splitting.stock(food, "100")
    record = pressed(splitting, (first, "10"), (second, "10"), (third, "10"), ran_out=[third], leftovers=[rest()])
    splitting.change(third, "recalibrate", "7")
    splitting.track(second, "untracked")
    splitting.track(second, "quantity")
    splitting.change(second, "recalibrate", "7")
    with splitting.engine.begin() as db:
        db.exec_driver_sql("UPDATE foods SET name = 'Tame chives' WHERE id = ?", (second,))
    protected(splitting, record, "tracking_changed", second, "Tame chives")


def test_a_cook_recorded_in_parts_is_not_taken_back(platform):
    client = platform.register()
    curry, rice = cook(client, "Curry"), cook(client, "Rice")

    def refuses(record, problem):
        before = everything(platform)
        detail = refused(undo(client, record, "refused " + record["id"]), 409, "undo_refused")
        assert (detail["problem"], detail["food"]) == (problem, None) and detail["message"]
        assert previewed(client, record) == {"problem": problem, "reason": detail["message"], "food": None, "kept": []}
        assert everything(platform) == before
    session = cook_session(client, [dish_of(curry, id="curry"), dish_of(rice, id="rice")])
    first = finished(client, session, review(client, session, "curry"), "first")
    refuses(first, "partly_recorded")
    last = finished(client, session, review(client, session, operation="rest", version=2), "last")
    refuses(first, "several_records")
    refuses(last, "several_records")
    other = cook_session(client, [dish_of(curry, id="curry"), dish_of(rice, id="rice")], "other")
    part = finished(client, other, review(client, other, "curry", operation="part"), "part")
    assert abandon(client, other["id"], 2).status_code == 200
    refuses(part, "partly_recorded")


# Pressing Undo


def test_the_reply_is_the_copy(platform):
    evening = Dinner(platform.register())
    client, mia = evening.client, member(platform)
    ticked = ("pizza", "step", step(evening.pizza)), ("salad", "ingredient", evening.salad["document"]["ingredients"][0]["id"])
    assert check(client, evening.session["id"], 1, *ticked).status_code == 200
    record = evening.press(version=2).json()["cook_record"]
    looked = previewed(mia, record)
    copy = undone(mia, record)
    assert set(copy) == {"id", "state", "version", "checks", "checks_version", "paused_at", "guidance", "task_progress", "timers",
                         "cook_records", "schedule_version", "undone_record_id", "answers", "kept"}
    assert looked == {"problem": None, "reason": None, "food": None, "kept": copy["kept"]}
    assert (copy["state"], copy["version"], copy["cook_records"], copy["undone_record_id"]) == ("active", 1, [], record["id"])
    assert copy["checks"] == as_checks(*ticked)
    read = client.get(f"{RECORDS}/{record['id']}").json()
    told = read.pop("undone")
    assert read == record
    assert (told["undone_by"], told["cook_session_id"]) == ("mia", copy["id"]) and told["undone_at"].endswith("+00:00")


def test_a_cook_is_taken_back_once(platform):
    evening = Dinner(platform.register())
    client = evening.client
    first = evening.press().json()
    record = first["cook_record"]
    copy = undone(client, record)
    before = everything(platform)
    assert undone(client, record) == copy
    again = refused(undo(client, record, "again"), 409, "already_closed")
    assert again["cook_session_id"] == copy["id"] and "alice" in again["message"]
    look = client.post(f"{RECORDS}/{record['id']}/undo/preview", json={})
    assert refused(look, 409, "already_closed") == again
    repeated = evening.press()
    assert (repeated.status_code, repeated.json()) == (200, first)
    assert everything(platform) == before and evening.kitchen.stock() == ("1000", "0")


def test_the_preview_writes_nothing(platform):
    evening = Dinner(platform.register())
    record = evening.press().json()["cook_record"]
    before = everything(platform)
    assert previewed(evening.client, record) == {"problem": None, "reason": None, "food": None, "kept": []}
    assert everything(platform) == before


# Leftovers and the list


def leftovers_of(client, record):
    return client.get(f"/api/planned-meals/{record['leftovers'][0]['planned_meal_id']}").json()


def test_what_done_added_goes(platform):
    evening = Dinner(platform.register())
    client, mia = evening.client, member(platform)
    add(client, "butter")
    record = evening.press().json()["cook_record"]
    # Making room and losing the plan they came from is nobody's change of the leftovers.
    rice = cook(client, "Rice")
    plan(client, "room", recipe_id=rice["id"], planned_on=DAY, slot="lunch", position=0)
    assert drop(mia, evening.plan).is_success
    assert len(on_list(client)) == 2 and leftovers_of(client, record)["leftover_of_id"] is None
    assert undone(client, record)["kept"] == []
    assert [each["recipe_id"] for each in planned(client, DAY, "2026-12-26")] == [rice["id"]]
    assert [name for name, *_ in on_list(client)] == ["butter"]


@pytest.mark.parametrize("fields", [{"planned_on": "2026-12-27"}, {"slot": "dinner"}, {"position": 0}, {"portions": 2},
                                    {"leftover_of_id": None}])
def test_changed_leftovers_stay(platform, fields):
    evening = Dinner(platform.register())
    client = evening.client
    plan(client, "first", recipe_id=cook(client, "Rice")["id"], planned_on=DAY, slot="lunch")
    record = evening.press().json()["cook_record"]
    moved = change_plan(member(platform), leftovers_of(client, record), **fields)
    assert moved.status_code == 200, moved.text
    looked = previewed(client, record)["kept"]
    copy = undone(client, record)
    only, = copy["kept"]
    assert (only["kind"], only["id"], only["name"], only["problem"]) == ("planned_meal", moved.json()["id"], "Pizza", "changed")
    assert only["reason"] and looked == copy["kept"] and leftovers_of(client, record) == moved.json()
    # The next Done would plan them a second time.
    assert [each["scope_id"] for each in copy["answers"]["leftovers"]] == ["salad"]


def test_what_is_gone_stops_nothing(platform):
    evening = Dinner(platform.register())
    client = evening.client
    record = evening.press().json()["cook_record"]
    assert drop(client, leftovers_of(client, record)).is_success
    assert remove(client, shopping(client)["items"][0]).is_success
    copy = undone(client, record)
    assert copy["kept"] == [] and on_list(client) == [] and planned(client, DAY, "2026-12-26") == []
    # Someone removed the first, and it is offered again.
    assert [each["scope_id"] for each in copy["answers"]["leftovers"]] == ["pizza", "salad"]


def test_a_list_item_that_a_later_cook_needs_stays(platform):
    client = platform.register()
    quantity_mode(client, BUTTER)
    record = butter_gone(client, ran_out=[BUTTER])
    later = says_it_ran_out(client)
    assert later["ran_out"][0]["shopping_item_id"] is None
    copy = undone(client, record)
    only, = copy["kept"]
    assert (only["kind"], only["name"], only["problem"]) == ("shopping_item", "Butter", "ran_out") and only["reason"]
    assert [name for name, *_ in on_list(client)] == ["Butter"]


@pytest.mark.parametrize(("problem", "since"), [
    ("ticked", lambda client, item: tick(client, item)),
    ("changed", lambda client, item: change_item(client, item, name="Good butter")),
    ("changed", lambda client, item: untick(client, tick(client, item).json())),
    ("bought", lambda client, item: buy(client, (tick(client, item).json(), {"amount": "250", "unit": "g"})))])
def test_a_list_item_that_was_touched_stays(platform, problem, since):
    client = platform.register()
    count(client, BUTTER, "100")
    record = butter_gone(client, ran_out=[BUTTER])
    item, = shopping(client)["items"]
    since(client, item)
    looked, before = previewed(client, record)["kept"], shopping(client)
    copy = undone(client, record)
    only, = copy["kept"]
    assert (only["kind"], only["id"], only["problem"]) == ("shopping_item", item["id"], problem) and only["reason"]
    assert only["name"] == ("Good butter" if problem == "changed" and before["items"][0]["name"] == "Good butter" else "Butter")
    assert looked == copy["kept"] and shopping(client) == before
    assert balance(client) == [("350" if problem == "bought" else "100", False)]


# The planned meal


def test_every_plan_of_the_cook_follows_the_copy(platform):
    client = platform.register()
    curry, rice, soup = cook(client, "Curry"), cook(client, "Rice"), cook(client, "Soup")
    session = cook_session(client, [dish_of(each, id=each["id"]) for each in (curry, rice, soup)])
    plans = [link(client, plan(client, each["title"] if "title" in each else each["id"], recipe_id=each["id"]), each["id"],
                  session=session["id"]).json() for each in (curry, rice, soup)]
    record = finished(client, session, review(client, session))
    assert [shown_plan(client, each)["status"] for each in plans] == ["cooked"] * 3
    moved = change_plan(client, plans[1], planned_on="2026-12-28").json()
    assert drop(client, plans[2]).is_success
    copy = undone(client, record)
    assert shown_plan(client, plans[0]) == {**plans[0], "version": plans[0]["version"] + 1, "status": "cooking", "cook_session_id": copy["id"]}
    assert shown_plan(client, moved) == {**moved, "version": moved["version"] + 1, "status": "cooking", "cook_session_id": copy["id"]}


def test_a_plan_of_another_cook_is_left_alone(platform):
    client = platform.register()
    made = cook(client, "Curry")
    session = cook_session(client, [dish_of(made, id="dish")])
    saved = link(client, plan(client, recipe_id=made["id"]), session=session["id"]).json()
    record = finished(client, session, review(client, session))
    other = cook_session(client, [dish_of(made, id="dish")], "other")
    now = link(client, saved, "elsewhere", session=other["id"]).json()
    undone(client, record)
    assert shown_plan(client, saved) == now


def test_an_undone_cook_fulfils_no_plan(platform):
    client = platform.register()
    made = cook(client, "Curry")
    sunday = saved_meal(client, made)
    session = from_meal(client, sunday)
    record = finished(client, session, review(client, session))
    undone(client, record)
    for key, subject in (("dish", {"recipe_id": made["id"]}), ("whole", {"meal_id": sunday["id"]})):
        saved = plan(client, key, **subject)
        detail = refused(link(client, saved, key, session=session["id"]), 409, "already_closed")
        assert "taken back" in detail["message"]


# The copy


def strip(record):
    """A record without what differs between two of the same: its IDs and times, and whether a food was new."""
    def plain(value):
        if isinstance(value, dict):
            return {name: plain(each) for name, each in value.items() if name not in (
                "id", "cook_session_id", "created_at", "new_food", "stock_change_id", "shopping_item_id", "planned_meal_id", "answers",
                "undone")}
        return [plain(each) for each in value] if isinstance(value, list) else value
    return plain(record)


def again(client, copy, key="again", **changes):
    """Press Done on the copy with the answers it came with."""
    shown = review(client, copy, operation="review " + key, version=opened(client, copy["id"])["version"])
    return finished(client, copy, shown, key, **{**copy["answers"], **changes})


def test_the_copy_is_the_same_cook(kitchen, noon):
    client = kitchen.register()
    mia = member(kitchen)
    made = cook(client, "Toast", butter("10"), steps=[{"text": "Toast it."}])
    session = cook_session(client, [dish_of(made, id="dish")])
    identity = session["id"]
    assert client.patch(f"{URL}/{identity}", json={
        "operation_id": "guided", "version": 1, "guidance": "guided", "checks": as_checks(("dish", "step", step(made))) and [
            {**each, "checked": True} for each in as_checks(("dish", "step", step(made)))]}).status_code == 200
    assert start_timer(client, identity, 2, seconds=60).status_code == 201
    assert client.put(f"{URL}/{identity}/schedule", json={
        "operation_id": "plan", "version": 3, "mode": "start_now", "ready_by_at": None, "time_zone": "America/New_York",
        "plating_minutes": "0", "equipment_answers": []}).status_code == 200
    assert write(client, identity, "pause", 4).status_code == 200
    before = opened(client, identity)
    record = finished(client, session, review(client, session, version=5))
    noon.advance(13 * 60 * 60)
    copy = undone(mia, record)
    now = opened(client, copy["id"])
    assert {**now["snapshot"], "undone_record_id": None} == {**before["snapshot"], "undone_record_id": None}
    assert now["snapshot"]["undone_record_id"] == record["id"]
    for name in ("checks", "guidance", "started_at", "started_by"):
        assert now[name] == before[name] and before[name]
    assert (now["timers"], now["schedule"], now["paused_at"], now["task_progress"]) == ([], None, None, [])
    pins = rows(kitchen, "SELECT cook_session_id, recipe_id, revision_id FROM cook_session_pins")
    assert {pin[1:] for pin in pins if pin[0] == identity} == {pin[1:] for pin in pins if pin[0] == copy["id"]} != set()
    listed, = client.get(URL).json()["cook_sessions"]
    assert (listed["id"], listed["forgotten"]) == (copy["id"], False)
    was = opened(client, identity)
    assert (was["state"], was["answers"], was["cook_record_id"]) == ("completed", None, record["id"])
    assert was["undone"] == client.get(f"{RECORDS}/{record['id']}").json()["undone"] and now["undone"] is None


def test_the_answers_make_the_same_record(platform):
    evening = Dinner(platform.register())
    client = evening.client
    evening.body["outputs"] = [evening.kitchen.keep(credit=named("Spare dough"))]
    first = evening.press().json()["cook_record"]
    spare = next(scope for scope in first["scopes"] if scope["output"])["output"]["credit"]["food_id"]
    copy = undone(client, first)
    assert copy["answers"] == {**evening.body, "outputs": [{**evening.body["outputs"][0], "credit": {"food_id": spare}}]}
    before = everything(platform)
    assert opened(client, copy["id"])["answers"] == copy["answers"] and everything(platform) == before
    second = again(client, copy)
    assert strip(second) == strip(first) and second["answers"] == copy["answers"]
    assert [name for name, in rows(platform, "SELECT name FROM foods WHERE name LIKE 'Spare%'")] == ["Spare dough"]
    closed = opened(client, copy["id"])
    assert (closed["state"], closed["answers"], closed["undone"]) == ("completed", None, None)


def test_output_that_names_no_credit(platform):
    evening = Kitchen(platform.register())
    client, sent = evening.client, evening.keep()
    sent.pop("credit", None)
    record = finished(client, evening.session, review(client, evening.session), outputs=[sent])
    copy = undone(client, record)
    assert copy["answers"]["outputs"] == [{**sent, "credit": None}]
    assert strip(again(client, copy)) == strip(record)


def test_two_batches_kept_as_one_new_food_name_it(platform):
    client = platform.register()
    dough = cook(client, "Dough", line("350 g flour", choice("flour", FLOUR, "350")),
                 outputs=[{"id": "temp:dough", "label": "Dough", "yield": {"amount": "500", "unit": "g"}}])
    pizza = cook(client, "Pizza", components=[use(dough, "500", "g")])
    session = cook_session(client, [dish_of(pizza, id="one"), dish_of(pizza, id="two")])
    shown = review(client, session)
    batches = [scope["scope_id"] for scope in shown["scopes"] if scope["batch_id"]]
    record = finished(client, session, shown, outputs=[
        split(batch, made="500", used="400", kept="100", credit=named("Spare dough")) for batch in batches])
    food, = {scope["output"]["credit"]["food_id"] for scope in record["scopes"] if scope["output"]}
    assert grams(client, food)[0] == "200"
    copy = undone(client, record)
    assert [output["credit"] for output in copy["answers"]["outputs"]] == [{"food_id": food}] * 2
    assert grams(client, food)[0] == "0"
    again(client, copy)
    assert grams(client, food)[0] == "200" and len(rows(platform, "SELECT id FROM foods WHERE name = 'Spare dough'")) == 1


def flatbread(client, factor="1", *others, key="cook"):
    """A cook of 300 ml flour that is counted in ml. A cup of it is 120 g."""
    count(client, FLOUR, "2000", "ml")
    measurement(client, {"id": FLOUR, "name": "wheat flour"}, "cup", convention="us_customary")
    made = cook(client, "Flatbread", flour("300"), *others)
    asked = made["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    return cook_session(client, [dish_of(made, factor, id="dish", selections={asked["id"]: {
        "choice_id": asked["choices"][0]["id"], "measurement_context": "level"}})], key)


def line_for(shown, food):
    found, = [each for scope in shown["scopes"] for each in scope["lines"] if each["food"].lower() == food.lower()]
    return found


def typed(line, **changes):
    return {"scope_id": "dish", "line_id": line["line_id"], **changes}


def asks(line, unit, amount):
    return {"scope_id": "dish", "line_id": line["line_id"], "unit": unit, "amount": amount}


@pytest.mark.parametrize("factor", ["1", "2"])
def test_the_copy_says_what_the_recipe_asks_beside_a_typed_amount(platform, factor):
    client = platform.register()
    session = flatbread(client, factor)
    before = line_for(review(client, session), "wheat flour")
    assert (before["unit"], before["requested"]) == ("ml", str(300 * int(factor)))
    record = finished(client, session, review(client, session, operation="shown"), edits=[typed(before, amount="150")])
    assert line_for(record, "wheat flour")["requested"] == "150"
    copy = undone(client, record)
    assert opened(client, copy["id"])["asked"] == [asks(before, "ml", before["requested"])]

    # A bag that was bought by weight, so the next Done counts in grams.
    adjust(client, FLOUR, "add", "1000", key="bag")
    now = line_for(review(client, copy, operation="in grams"), "wheat flour")
    told = opened(client, copy["id"])
    assert now["unit"] == "g" and told["asked"] == [asks(before, "ml", before["requested"])]
    assert "asked" not in copy["answers"] and told["answers"] == copy["answers"]
    grams_now = f"{Fraction(150) / Fraction(before['requested']) * Fraction(now['requested']):.4f}"
    assert float(grams_now) == pytest.approx(76.0815, abs=0.001)
    second = again(client, copy, edits=[typed(before, amount=grams_now)])
    assert Fraction(line_for(second, "wheat flour")["actual"]) == Fraction(grams_now)
    assert Fraction(grams(client, FLOUR)[0]) == 1000 - Fraction(grams_now)

    # Taken back once more, the amount is in grams and so is what the recipe asks.
    last = undone(client, second, "undo again")
    assert opened(client, last["id"])["asked"] == [asks(before, "g", now["requested"])]


def test_only_a_typed_amount_needs_what_the_recipe_asks(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    quantity_mode(client, OIL)
    count(client, OIL, "100")
    session = flatbread(client, "1", butter("50"), line("20 g oil", choice("olive oil", OIL, "20")))
    shown = review(client, session)
    record = finished(client, session, shown, edits=[
        typed(line_for(shown, "wheat flour"), note="Sifted"), typed(line_for(shown, "butter"), skip=True),
        typed(line_for(shown, "olive oil"), amount="25")])
    copy = undone(client, record)
    assert opened(client, copy["id"])["asked"] == [asks(line_for(shown, "olive oil"), "g", "20")]
    again(client, copy)
    assert opened(client, copy["id"])["asked"] == [] == opened(client, session["id"])["asked"]


def test_an_amount_that_no_longer_converts_is_not_told(platform):
    client = platform.register()
    session = flatbread(client)
    adjust(client, FLOUR, "add", "1000", key="bag")
    shown = line_for(review(client, session), "wheat flour")
    record = finished(client, session, review(client, session, operation="shown"), edits=[typed(shown, amount="76")])
    copy = undone(client, record)
    known, = opened(client, copy["id"])["asked"]
    assert (known["unit"], known["amount"]) == ("g", shown["requested"])
    # A second measurement that disagrees, so no amount goes from ml to g any more.
    measurement(client, {"id": FLOUR, "name": "wheat flour"}, "other cup", convention="us_customary",
                to_amount={"value": "150", "unit": "g"})
    assert line_for(review(client, copy, operation="in ml"), "wheat flour")["unit"] == "ml"
    told = opened(client, copy["id"])
    assert (told["answers"]["edits"][0]["amount"], told["asked"]) == ("76", [])


def test_answers_name_the_food_in_use(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    client = splitting.client
    copy = undone(client, pressed(splitting, (a, "20"), ran_out=[a]))
    assert copy["answers"]["ran_out"] == [a]
    splitting.merge(a, b)
    copy["answers"] = opened(client, copy["id"])["answers"]
    assert copy["answers"]["ran_out"] == [b]
    record = again(client, copy)
    assert record["ran_out"][0]["food_id"] == b and splitting.on_hand(b) == "0"


def test_a_food_that_only_left_the_copy_did_not_run_out(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    merge = splitting.merge(a, b)
    copy = undone(splitting.client, pressed(splitting, (a, "20"), ran_out=[b]))
    assert (copy["answers"]["ran_out"], splitting.on_hand(b)) == ([b], "250")
    splitting.change(b, "add", "10")
    splitting.split(merge, splitting.shares(merge, "100", "160"), *splitting.name_food(merge, a, "cook_session"))
    copy["answers"] = opened(splitting.client, copy["id"])["answers"]
    assert copy["answers"]["ran_out"] == []
    again(splitting.client, copy)
    assert (splitting.on_hand(a), splitting.on_hand(b)) == ("80", "160")


def test_the_copy_keeps_the_food_of_a_split(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    merge, client = splitting.merge(a, b), splitting.client
    splitting.change(b, "add", "10")
    session = cook_session(client, [dish_of(splitting.cook("Soup", (a, "30")), id="dish")])
    splitting.split(merge, splitting.shares(merge, "100", "160"), *splitting.name_food(merge, a, "cook_session"))
    shown = review(client, session)
    record = finished(client, session, shown, edits=[change(shown, amount="25")])
    assert (splitting.on_hand(a), splitting.on_hand(b)) == ("75", "160")
    copy = undone(client, record)
    assert (splitting.on_hand(a), splitting.on_hand(b)) == ("100", "160")
    assert [each["line_id"] for each in review(client, copy, operation="ids")["scopes"][0]["lines"]] == [
        each["line_id"] for each in shown["scopes"][0]["lines"]]
    again(client, copy)
    assert (splitting.on_hand(a), splitting.on_hand(b)) == ("75", "160")


def test_a_food_merged_and_split_between_two_dones(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    client = splitting.client
    copy = undone(client, pressed(splitting, (a, "20")))
    merge = splitting.merge(a, b)
    splitting.change(b, "add", "10")
    splitting.split(merge, splitting.shares(merge, "100", "160"))
    record = again(client, copy)
    assert (splitting.on_hand(a), splitting.on_hand(b)) == ("80", "160")
    undone(client, record, "last")
    assert (splitting.on_hand(a), splitting.on_hand(b)) == ("100", "160")


def test_what_was_bought_since_done_is_not_emptied(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    record = butter_gone(client, ran_out=[BUTTER])
    adjust(client, BUTTER, "add", "250")
    copy = undone(client, record)
    assert copy["answers"]["ran_out"] == []
    again(client, copy)
    assert balance(client) == [("290", False)]


@pytest.mark.parametrize(("since", "stays"), [
    ([("add", "250")], False), ([("recalibrate", "40")], False), ([("recalibrate", "0")], True), ([("remove", "10")], True),
    ([("add", "250"), ("reverse", None)], True)])
def test_what_came_in_after_the_undo_is_not_emptied(platform, since, stays):
    client = platform.register()
    count(client, BUTTER, "100")
    copy, changed = undone(client, butter_gone(client, ran_out=[BUTTER])), {}
    assert copy["answers"]["ran_out"] == [BUTTER]
    for action, amount in since:
        changed = adjust(client, BUTTER, action, amount, key=action, reverse_id=changed.get("id"))
    assert opened(client, copy["id"])["answers"]["ran_out"] == ([BUTTER] if stays else [])


@pytest.mark.parametrize(("other", "stays"), [(None, True), ("0", True), ("150", False)])
def test_stock_of_another_food_is_not_emptied_by_a_merge(splitting, other, stays):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    if other:
        splitting.stock(b, other)
    copy = undone(splitting.client, pressed(splitting, (a, "20"), ran_out=[a]))
    splitting.merge(a, b)
    copy["answers"] = opened(splitting.client, copy["id"])["answers"]
    assert copy["answers"]["ran_out"] == ([b] if stays else [])
    again(splitting.client, copy)
    assert splitting.on_hand(b) == ("0" if stays else "230")


def test_a_merge_with_nothing_to_move_empties_no_other_food(splitting):
    """Done changed no stock, so the merge does not refuse the undo either."""
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.track(a, "quantity")
    splitting.stock(b, "150")
    record = pressed(splitting, (a, "20"), ran_out=[a])
    splitting.merge(a, b)
    copy = undone(splitting.client, record)
    assert copy["answers"]["ran_out"] == [] and splitting.on_hand(b) == "150"


def test_what_was_bought_while_merged_is_not_emptied(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    copy = undone(splitting.client, pressed(splitting, (a, "20"), ran_out=[a]))
    merge = splitting.merge(a, b)
    splitting.change(b, "add", "250")
    splitting.split(merge, splitting.shares(merge, "350", "150"))
    assert splitting.on_hand(a) == "350" and opened(splitting.client, copy["id"])["answers"]["ran_out"] == []


@pytest.mark.parametrize(("removed", "stays"), [("before", False), ("after", True)])
def test_only_stock_that_done_did_not_see_came_in(platform, removed, stays):
    """A removal taken back by hand brings in what was not there at Done, unless it was removed after it.

    With nothing left at Done, the cook changes no stock and so does not protect the removal.
    """
    client = platform.register()
    count(client, BUTTER, "300" if removed == "before" else "60")
    taken = adjust(client, BUTTER, "remove", "300", "oops") if removed == "before" else None
    copy = undone(client, butter_gone(client, ran_out=[BUTTER]))
    taken = taken or adjust(client, BUTTER, "remove", "30", "oops")
    adjust(client, BUTTER, "reverse", key="fixed", reverse_id=taken["id"])
    assert balance(client)[0][0] == ("300" if removed == "before" else "60")
    assert opened(client, copy["id"])["answers"]["ran_out"] == ([BUTTER] if stays else [])


@pytest.mark.parametrize("mode", ["untracked", "always"])
@pytest.mark.parametrize("when", ["before", "after"])
def test_a_food_without_stock_that_was_bought_is_not_listed_again(platform, mode, when):
    client = platform.register()
    track(client, BUTTER, mode)
    record = butter_gone(client, ran_out=[BUTTER])
    copy = undone(client, record) if when == "after" else None
    item, = add(client, {"name": "Butter", "food_id": BUTTER}) if when == "after" else shopping(client)["items"]
    buy(client, (tick(client, item).json(), {}))
    copy = copy or undone(client, record)
    copy["answers"] = opened(client, copy["id"])["answers"]
    assert copy["answers"]["ran_out"] == []
    again(client, copy)
    assert on_list(client) == []


def purchase(client, *names, key="receive"):
    """Buy these items of the list, by name, without an amount."""
    items = [item for item in shopping(client)["items"] if item["name"] in names]
    assert len(items) == len(names)
    return buy(client, *((tick(client, item, "tick " + item["id"]).json(), {}) for item in items), key=key)


def offered(client, copy):
    copy["answers"] = opened(client, copy["id"])["answers"]
    return copy["answers"]["ran_out"]


@pytest.mark.parametrize("mode", ["quantity", "presence", "untracked", "always"])
@pytest.mark.parametrize("when", ["before", "after"])
def test_an_item_that_done_took_by_its_name_was_bought(platform, mode, when):
    """Nobody chose a food for it, so nothing but its name says what it is."""
    client = platform.register()
    track(client, BUTTER, mode)
    add(client, {"name": " BUTTER ", "food_id": None})
    name, = [item["name"] for item in shopping(client)["items"]]
    record = butter_gone(client, ran_out=[BUTTER])
    assert record["ran_out"][0]["shopping_item_id"] is None
    copy = undone(client, record) if when == "after" else None
    purchase(client, name)
    copy = copy or undone(client, record)
    assert offered(client, copy) == []
    again(client, copy)
    assert on_list(client) == []


def test_only_the_food_that_was_bought_is_left_out(platform):
    client = platform.register()
    for food in (BUTTER, OIL):
        track(client, food, "untracked")
    session = cook_session(client, [dish_of(cook(client, "Toast", butter("5"), line("5 g olive oil", choice("olive oil", OIL, "5"))), id="dish")])
    copy = undone(client, finished(client, session, review(client, session), ran_out=[BUTTER, OIL]))
    add(client, "candles", "butter")
    purchase(client, "candles", key="candles")
    assert offered(client, copy) == [BUTTER, OIL]
    bought = purchase(client, "butter")
    assert offered(client, copy) == [OIL]
    assert take_back(client, bought, "returned").is_success and offered(client, copy) == [BUTTER, OIL]


def test_an_item_that_done_added_counts_whatever_it_says_now(platform):
    client = platform.register()
    track(client, BUTTER, "untracked")
    record = butter_gone(client, ran_out=[BUTTER])
    item, = shopping(client)["items"]
    assert change_item(client, item, name="Kerrygold", food_id=None).is_success
    purchase(client, "Kerrygold")
    copy = undone(client, record)
    assert [each["problem"] for each in copy["kept"]] == ["bought"] and copy["answers"]["ran_out"] == []


@pytest.mark.parametrize("name", ["Garden scallions", "Market scallions"])
def test_a_merged_food_is_bought_by_either_name(splitting, name):
    a, b = splitting.named("Garden scallions", "Market scallions")
    for food in (a, b):
        splitting.track(food, "untracked")
    client = splitting.client
    copy = undone(client, pressed(splitting, (a, "20"), ran_out=[a]))
    add(client, {"name": name, "food_id": None})
    splitting.merge(a, b)
    assert offered(client, copy) == [b]
    # The list has it already, so Done adds no second one.
    record = again(client, copy)
    assert record["ran_out"][0]["shopping_item_id"] is None and [each for each, *_ in on_list(client)] == [name]
    copy = undone(client, record, "undo again")
    purchase(client, name)
    assert offered(client, copy) == []


@pytest.mark.parametrize("bought", [0, 1])
@pytest.mark.parametrize("when", ["before", "after"])
def test_two_foods_that_are_one_by_now_are_judged_together(splitting, bought, when):
    a, b = splitting.named("Garden scallions", "Market scallions")
    for food in (a, b):
        splitting.track(food, "untracked")
    client = splitting.client
    record = pressed(splitting, (a, "20"), (b, "20"), ran_out=[a, b])
    item = next(each for each in shopping(client)["items"] if each["name"] == splitting.name((a, b)[bought]))
    assert change_item(client, item, name="Kerrygold", food_id=None).is_success
    copy = undone(client, record) if when == "after" else None
    purchase(client, "Kerrygold")
    splitting.merge(a, b)
    assert offered(client, copy or undone(client, record)) == []


def test_two_foods_that_ran_out_and_are_one_by_now_run_out_once(splitting):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    copy = undone(splitting.client, pressed(splitting, (a, "20"), (b, "20"), ran_out=[a, b]))
    splitting.merge(a, b)
    assert offered(splitting.client, copy) == [b]
    again(splitting.client, copy)
    assert splitting.on_hand(b) == "0"


def test_answers_shrink_with_each_part(platform):
    evening = Dinner(platform.register())
    client = evening.client
    copy = undone(client, evening.press().json()["cook_record"])
    whole = copy["answers"]
    finished(client, copy, review(client, copy, "salad", operation="salad"), "salad", dishes=[said("salad", 1)])
    left = opened(client, copy["id"])["answers"]
    assert (left["dishes"], left["edits"], left["outputs"], left["leftovers"]) == (
        [whole["dishes"][0]], [], whole["outputs"], [whole["leftovers"][0]])
    assert left["ran_out"] == [evening.kitchen.flour]
    last = again(client, {**copy, "answers": left}, "rest")
    assert [each["scope_id"] for each in last["scopes"] if not each["batch_id"]] == ["pizza"] and evening.kitchen.stock() == ("0", "600")


def test_done_and_undo_twice(platform):
    evening = Kitchen(platform.register(), linked=False)
    client, flour = evening.client, evening.flour
    session, answers, spare = evening.session, {
        "outputs": [evening.keep(credit=named("Spare dough"))], "dishes": [said("pizza", 5, "More lime")], "ran_out": [flour],
        "leftovers": [rest("pizza")]}, None

    def seen():
        kept = grams(client, spare)[0]
        return grams(client, flour)[0], kept, summary(client, evening.pizza)[0], len(on_list(client)), len(planned(client, DAY, DAY))
    for number in range(2):
        record = finished(client, session, review(client, session, operation=f"review-{number}"), f"done-{number}", **answers)
        spare = next(scope for scope in record["scopes"] if scope["output"])["output"]["credit"]["food_id"]
        assert seen() == ("0", "600", 1, 1, 1) and spoken(client, evening.pizza) == (5, "More lime")
        session = undone(client, record, f"undo-{number}")
        assert seen() == ("1000", "0", 0, 0, 0) and spoken(client, evening.pizza) == (None, None)
        answers = session["answers"]


@pytest.mark.parametrize("by_plan", [False, True])
def test_cook_goes_on_with_the_copy(platform, by_plan):
    client = platform.register()
    made = cook(client, "Curry", butter("10"))
    count(client, BUTTER, "100")
    saved = plan(client, recipe_id=made["id"])
    named_plan = {"planned_meal_id": saved["id"]} if by_plan else {}
    session = client.post(URL, json={"operation_id": "start", "recipe_id": made["id"], "planned_meal_id": saved["id"]}).json()
    copy = undone(client, finished(client, session, review(client, session)))
    pressed_again = client.post(URL, json={"operation_id": "press", "recipe_id": made["id"], **named_plan}).json()
    assert (pressed_again["id"], pressed_again["reused"]) == (copy["id"], True)
    assert abandon(client, copy["id"], pressed_again["version"]).status_code == 200
    assert balance(client) == [("100", False)] and shown_plan(client, saved)["status"] == "planned"


# Records from before B10A


def test_a_record_from_before_answers_were_kept(platform):
    evening = Kitchen(platform.register())
    client = evening.client
    record = finished(client, evening.session, review(client, evening.session), outputs=[evening.keep()])
    old = {name: value for name, value in record.items() if name not in ("ran_out", "leftovers", "answers")}
    old["scopes"] = [{name: value for name, value in scope.items() if name not in ("rating", "note")} for scope in old["scopes"]]
    with sqlite3.connect(platform.path) as db:
        name, trigger = db.execute("SELECT name, sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='meal_cook_records' AND sql LIKE '%UPDATE%'").fetchone()
        db.execute(f"DROP TRIGGER {name}")
        db.execute("UPDATE meal_cook_records SET result = ?", (json.dumps(old),))
        db.execute(trigger)
    assert previewed(client, record)["problem"] is None
    copy = undone(client, record)
    assert (copy["answers"], copy["kept"]) == (None, []) and evening.stock() == ("1000", "0")
    assert opened(client, copy["id"])["answers"] is None
    assert finished(client, copy, review(client, copy, operation="next"), "next")["id"] and evening.stock() == ("300", "0")


# What reads afterwards


def test_history_leaves_an_undone_cook_out(platform):
    client = platform.register()
    curry = cook(client, "Curry")
    sunday = saved_meal(client, curry)
    made = []
    for key in ("one", "two"):
        session = from_meal(client, sunday, key)
        made.append(finished(client, session, review(client, session, operation="review " + key), key))
    undone(client, made[1])
    for query in ({}, {"recipe_id": curry["id"]}, {"meal_id": sunday["id"]}):
        assert [each["id"] for each in history(client, **query)] == [made[0]["id"]]
    assert "undone" not in client.get(f"{RECORDS}/{made[0]['id']}").json()
    assert opened(client, made[0]["cook_session_id"])["undone"] is None


def test_a_recipe_reads_as_before_the_cook(platform):
    client = platform.register()
    made = cook(client, "Curry")

    def read():
        return client.get(f"/api/recipe-summaries/{made['id']}").json(), spoken(client, made)

    def press(key, *answer):
        session = cook_session(client, [dish_of(made, id="dish")], key)
        return finished(client, session, review(client, session, operation="review " + key), key, dishes=[said("dish", *answer)])
    press("one", 3, "Less salt")
    before = read()
    record = press("two", 5, "More lime")
    assert (summary(client, made), spoken(client, made)) == ((2, 1, 5), (5, "More lime"))
    undone(client, record)
    assert (summary(client, made), spoken(client, made)) == ((1, 0, 3), (3, "Less salt")) and read() == before


def delete_meal(client, saved, key="gone"):
    return client.request("DELETE", f"/api/meals/{saved['id']}", json={"operation_id": key, "version": saved["version"]})


def test_a_saved_meal_can_be_gone(platform):
    client = platform.register()
    curry = cook(client, "Curry", butter("10"))
    count(client, BUTTER, "100")
    sunday = saved_meal(client, curry)
    session = from_meal(client, sunday)
    shown = review(client, session)
    record = finished(client, session, shown, dishes=[said(shown["scopes"][0]["scope_id"], 5)], leftovers=[rest(None)])
    assert delete_meal(client, sunday).is_success and planned(client, DAY, DAY) == []
    copy = undone(client, record)
    assert copy["kept"] == [] and balance(client) == [("100", False)] and copy["answers"]["leftovers"] == [rest(None)]
    record = again(client, copy)
    assert record["scopes"][0]["rating"] == 5 and balance(client) == [("90", False)]
    assert (record["leftovers"][0]["planned_meal_id"], record["leftovers"][0]["problem"]) == (None, "meal_deleted")
    monday = saved_meal(client, curry, name="Monday", operation="monday")
    session = from_meal(client, monday, "monday cook")
    undone(client, finished(client, session, review(client, session, operation="monday review"), "monday"), "monday undo")
    assert delete_meal(client, monday, "too soon").status_code == 409


# Two at once


def in_order(platform, order, **calls):
    """Both writes, in this order or at once. Returns their replies by name."""
    if order == "race":
        return dict(zip(calls, race_writes(platform.app.state.engine, *calls.values())))
    return {name: calls[name]() for name in (order, *(calls.keys() - {order}))}


def test_two_people_undo_at_once(platform):
    evening = Dinner(platform.register())
    client, mia = evening.client, member(platform)
    record = evening.press().json()["cook_record"]
    replies = race_writes(platform.app.state.engine, lambda: undo(client, record, "mine"), lambda: undo(mia, record, "theirs"))
    won, lost = sorted(replies, key=lambda each: each.status_code)
    assert won.status_code == 200, won.text
    assert refused(lost, 409, "already_closed")["cook_session_id"] == won.json()["id"]
    assert len(client.get(URL).json()["cook_sessions"]) == 1 and evening.kitchen.stock() == ("1000", "0")


def test_two_devices_undo_once(platform):
    evening = Dinner(platform.register())
    phone = platform.login()
    record = evening.press().json()["cook_record"]
    left, right = race_writes(platform.app.state.engine, lambda: undo(evening.client, record), lambda: undo(phone, record))
    assert (left.status_code, right.status_code) == (200, 200) and left.json() == right.json()
    assert len(rows(platform, "SELECT 1 FROM cook_sessions")) == 2 and evening.kitchen.stock() == ("1000", "0")


ORDERS = pytest.mark.parametrize("order", ["undo", "other", "race"])


@ORDERS
@pytest.mark.parametrize("level", [False, True])
def test_undo_and_a_purchase(platform, order, level):
    client = platform.register()
    mia = member(platform)
    presence(client, BUTTER, "low") if level else count(client, BUTTER, "100")
    item, = add(mia, {"name": "Butter", "food_id": BUTTER, "amount": "250", "unit": "g"})
    ticked = tick(mia, item).json()
    record = butter_gone(client, ran_out=[BUTTER])
    replies = in_order(platform, order, undo=lambda: undo(client, record), other=lambda: mia.post("/api/shopping-list/receive", json={
        "operation_id": "buy", "items": [{"id": item["id"], "version": ticked["version"]}]}))
    assert replies["other"].is_success and replies["other"].json()["left_items"] == []
    if not level:
        assert replies["undo"].is_success and balance(client) == [("350", False)]
        return
    assert order == "race" or replies["undo"].is_success == (order == "undo")
    if not replies["undo"].is_success:
        assert refused(replies["undo"], 409, "undo_refused")["problem"] == "changed"
    assert balance(client) == [("available", False)]


@ORDERS
def test_undo_and_a_count(platform, order):
    client = platform.register()
    mia = member(platform)
    count(client, BUTTER, "100")
    record = butter_gone(client)
    replies = in_order(platform, order, undo=lambda: undo(client, record), other=lambda: mia.post("/api/stock/change", json={
        "operation_id": "count", "food_id": BUTTER, "action": "recalibrate", "version": 2, "amount": "55", "unit": "g", "reason": "Counted"}))
    assert order == "race" or replies[order].is_success
    if replies["undo"].is_success:
        refused(replies["other"], 409, "stock_changed")
        assert balance(client) == [("100", False)]
    else:
        assert refused(replies["undo"], 409, "undo_refused")["problem"] == "counted"
        assert replies["other"].is_success and balance(client) == [("55", False)]


@ORDERS
def test_undo_and_a_merge(platform, splitting, order):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    record = pressed(splitting, (a, "20"))
    body = splitting.reviewed(a, b)
    replies = in_order(platform, order, undo=lambda: undo(splitting.client, record), other=lambda: splitting.confirm(body))
    assert order == "race" or replies[order].is_success
    if replies["undo"].is_success:
        refused(replies["other"], 409, "preview_changed")
        assert (splitting.on_hand(a), splitting.on_hand(b)) == ("100", "150")
    else:
        assert refused(replies["undo"], 409, "undo_refused")["problem"] == "merged"
        assert replies["other"].is_success and splitting.on_hand(b) == "230"


@ORDERS
def test_undo_and_a_change_of_the_leftovers(platform, order):
    client = platform.register()
    mia = member(platform)
    session = cook_session(client, [dish_of(cook(client, "Curry"), id="dish")])
    record = finished(client, session, review(client, session), leftovers=[rest()])
    saved = leftovers_of(client, record)
    replies = in_order(platform, order, undo=lambda: undo(client, record), other=lambda: change_plan(mia, saved, portions=1))
    assert replies["undo"].is_success and (order == "race" or replies["other"].is_success == (order == "other"))
    kept = replies["undo"].json()["kept"]
    if replies["other"].is_success:
        assert [each["id"] for each in kept] == [saved["id"]] and leftovers_of(client, record)["portions"] == 1
    else:
        assert replies["other"].status_code == 404 and kept == [] and planned(client, DAY, DAY) == []


@ORDERS
def test_undo_and_another_done(platform, order):
    client = platform.register()
    mia = member(platform)
    count(client, BUTTER, "100")
    record = butter_gone(client)
    other = cook_session(mia, [dish_of(cook(mia, "Rice", butter("10")), id="dish")], "other")
    shown = review(mia, other, operation="other review")
    replies = in_order(platform, order, undo=lambda: undo(client, record), other=lambda: finish(mia, other, shown, "other"))
    assert replies["undo"].is_success and (order == "race" or replies["other"].is_success == (order == "other"))
    if replies["other"].is_success:
        assert balance(client) == [("90", False)]
    else:
        refused(replies["other"], 409, "stock_changed")
        assert balance(client) == [("100", False)]


# Shared criteria


def test_only_the_household_takes_a_cook_back(platform):
    evening = Dinner(platform.register())
    record = evening.press().json()["cook_record"]
    bob, guest = platform.register("bob"), platform.client()
    before = everything(platform)
    for client, status, code in ((guest, 401, "sign_in_required"), (bob, 404, "not_found")):
        refused(undo(client, record), status, code)
        refused(client.post(f"{RECORDS}/{record['id']}/undo/preview", json={}), status, code)
    refused(undo(evening.client, {"id": "unknown"}), 404, "not_found")
    refused(evening.client.post(f"{RECORDS}/unknown/undo/preview", json={}), 404, "not_found")
    assert everything(platform) == before


@pytest.mark.parametrize("body", [{}, {"operation_id": ""}, {"operation_id": "internal:undo"}, {"operation_id": "undo", "version": 1}])
def test_a_malformed_undo_changes_nothing(platform, body):
    client = platform.register()
    record = butter_gone(client)
    before = everything(platform)
    assert client.post(f"{RECORDS}/{record['id']}/undo", json=body).status_code == 422
    assert client.post(f"{RECORDS}/{record['id']}/undo/preview", json={"version": 1}).status_code == 422
    assert everything(platform) == before


@pytest.mark.parametrize("then", ["recorded", "abandoned"])
def test_a_repeated_undo_returns_the_first_answer(platform, then):
    evening = Dinner(platform.register())
    client = evening.client
    record = evening.press().json()["cook_record"]
    discard_success(lambda: undo(client, record))
    first = undone(client, record)
    if then == "recorded":
        refused(undo(client, again(client, first)), 409, "key_reused")
    else:
        assert abandon(client, first["id"], 1).status_code == 200
    before = everything(platform)
    assert undone(client, record) == first and everything(platform) == before


def crowded(platform):
    """A dinner whose undo writes one of everything: estimates and counts given back, two plans, two leftovers and two list items."""
    client = platform.register()
    quantity_mode(client, OIL)
    count(client, OIL, "100")
    recount(client, OIL)
    evening = Dinner(client, line("5 g olive oil", choice("olive oil", OIL, "5")))
    assert check(client, evening.session["id"], 1, ("pizza", "step", step(evening.pizza))).status_code == 200
    link(client, plan(client, "salad", recipe_id=evening.salad["id"]), "salad", session=evening.session["id"])
    evening.body["ran_out"].append(OIL)
    return evening, evening.press(version=2).json()["cook_record"]


def test_a_failed_undo_leaves_nothing(platform):
    evening, record = crowded(platform)
    client = evening.client
    before = everything(platform)
    assert failing(platform, lambda: undo(client, record)) > 25
    assert undo(client, record).is_success
    assert {"stock_balances", "stock_changes", "shopping_items", "planned_meals", "meal_cook_undos", "cook_sessions", "cook_session_pins",
            "cook_session_checks", "observations", "operations"} <= changed(before, everything(platform))
    assert evening.kitchen.stock() == ("1000", "0") and grams(client, BUTTER) == ("100", False, False)
    assert grams(client, OIL) == ("100", False, True)


def test_an_undo_is_observed_once(platform):
    evening, record = crowded(platform)
    client = evening.client
    taught = client.get("/api/learning").json()
    known = len(events(platform, ""))
    discard_success(lambda: undo(client, record))
    undone(client, record)
    found = events(platform, "")[known:]
    actions = sorted(event["action"] for _, event in found)
    assert actions == ["cook.undo", *["planned_meal.cook"] * 2, *["planned_meal.deleted"] * 2, *["shopping.item_removed"] * 3]
    assert all(event["choice"] == "deliberate" for _, event in found) and "More lime" not in json.dumps(found)
    assert client.get("/api/learning").json() == taught


def test_an_undone_cook_survives_restart_and_restore(tmp_path):
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path) as instance:
        evening = Dinner(instance.register())
        record = evening.press().json()["cook_record"]
        copy = undone(evening.client, record)
        before, kept = everything(instance), evening.client.get(f"{RECORDS}/{record['id']}").json()
    restore_backup(path, restored)
    for place in (path, restored):
        with installation(place) as instance:
            assert {name for name, found in everything(instance).items() if before[name] != found} <= {"sessions"}
            client = instance.login()
            assert client.get(f"{RECORDS}/{record['id']}").json() == kept
            now = opened(client, copy["id"])
            assert now["answers"] == copy["answers"] and now["snapshot"]["undone_record_id"] == record["id"]
            assert strip(again(client, copy)) == strip(record)


def test_the_recipe_of_an_undone_cook_is_not_removed(platform):
    client = platform.register()
    made = cook(client, "Curry")
    session = cook_session(client, [dish_of(made, id="dish")])
    copy = undone(client, finished(client, session, review(client, session)))
    assert abandon(client, copy["id"], 1).status_code == 200
    archive(client, made)
    look = removal(client, made)
    assert look["blocked_reason"]
    before = everything(platform)
    assert purge(client, made, look["preview_digest"], "purge").status_code == 409
    assert everything(platform) == before


def test_returned_stock_makes_a_recipe_ready_again(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    made = cook(client, "Toast", butter("60"))
    ready = client.get(f"/api/recipe-summaries/{made['id']}").json()
    assert ready["status"] == "ready"
    session = cook_session(client, [dish_of(made, id="dish")])
    record = finished(client, session, review(client, session), ran_out=[BUTTER])
    assert client.get(f"/api/recipe-summaries/{made['id']}").json()["status"] == "missing"
    undone(client, record)
    assert client.get(f"/api/recipe-summaries/{made['id']}").json() == ready
