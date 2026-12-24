"""B10B: one undo returns stock, plans and the list to before Done, and the cook can be finished again."""
import pytest

from tests.platform_fixtures import cook_session, dish_of, platform, stock
from tests.test_platform_b10a import (DAY, FLOUR, Dinner, finish, finished, history, on_list, ranged, rest, said, saved_meal, spoken, summary)
from tests.test_platform_e04c import count, presence, quantity_mode, recount, track
from tests.test_platform_e05a import everything, rows
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, line
from tests.test_platform_e07a import member, opened
from tests.test_platform_e09a import RECORDS, URL, balance, refused, toast
from tests.test_platform_e09b import Kitchen, review
from tests.test_platform_exact_amounts import flour, measurement, session_of
from tests.test_platform_h06 import listed as planned
from tests.test_platform_h07 import listed as shopping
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


@pytest.mark.parametrize("how", ["part", "split"])
def test_the_end_of_an_earlier_merge_refuses(splitting, how):
    a, b = splitting.named("Garden scallions", "Market scallions")
    splitting.stock(a, "100")
    splitting.stock(b, "150")
    merge = splitting.merge(a, b)
    record = pressed(splitting, (b, "20"))
    if how == "part":
        # Without lowering stock nothing keeps the merge from being undone, and nothing of the cook has to come back.
        undone(splitting.client, record, "first")
        record = pressed(splitting, (b, "20"), key="again")
    splitting.split(merge, splitting.shares(merge, "100", "130"))
    protected(splitting, record, "merged", b)
