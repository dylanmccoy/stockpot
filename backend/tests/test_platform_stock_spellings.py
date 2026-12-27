"""One balance for each food state and package, however it is spelled. Also for stock that was saved under two spellings."""
from datetime import datetime, timezone

import pytest

from platform_app import stock
from platform_app.database import one, write_transaction
from tests.platform_fixtures import platform, recipe
from tests.test_platform_b10b import butter_gone, undone
from tests.test_platform_e05b import BUTTER
from tests.test_platform_h07 import add, done
from tests.test_platform_h09 import buy, on_hand, receive
from tests.test_platform_h09 import undo as undo_purchase
from tests.test_platform_p13b2 import Kitchen

SPELLINGS = ["melted ", " Melted", "MELTED", "ｍelted"]


@pytest.fixture
def client(platform):
    return platform.register()


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


def held(client, food=BUTTER):
    """The balances of a food, as the Stock page reads them."""
    [found] = [each for each in client.get("/api/stock?view=all").json()["foods"] if each["id"] == food]
    return found["balances"]


def told(client, food=BUTTER):
    return [(row["value"], row["state"], row["basis"], bool(row["stale"])) for row in held(client, food)]


def change(client, action="recalibrate", amount=None, version=0, key=None, food=BUTTER, **fields):
    return client.post("/api/stock/change", json={
        "operation_id": key or f"{action} {amount} {version} {fields}"[:128], "food_id": food, "action": action, "version": version,
        "unit": "g", **({"amount": amount} if amount else {}), **fields})


def undo(client, entry, version, key="undo", food=BUTTER):
    return change(client, "reverse", version=version, key=key, reverse_id=entry["id"], food=food)


def status(client, amount, state="melted"):
    """What the recipe list says of a recipe that needs this much."""
    made = recipe(client, "needs " + amount, {"title": "Needs " + amount, "ingredients": [
        {"text": amount + " g butter", "interpretation": {"requirements": [{"choices": [
            {"food": "Butter", "food_id": BUTTER, "amount": {"value": amount, "unit": "g"}, "state": state}]}]}}]})
    return client.get(f"/api/recipe-summaries/{made['id']}").json()["status"]


def saved_apart(platform, amount, food=BUTTER, action="recalibrate", **place):
    """Save an amount as a balance of its own, as every spelling once was. Returns its entry."""
    with write_transaction(platform.app.state.engine) as connection:
        actor = one(connection, "SELECT id, household_id FROM users ORDER BY rowid LIMIT 1")
        assert actor
        identity = stock._enter(connection, actor, {"unit": "g", "state": "", "basis": "", **place}, dict(
            f=food, before="0", be=0, after=amount, e=0, v=1, rev=None), mode="quantity", action=action,
            time=datetime.now(timezone.utc).isoformat(), reason="Counted", first=None)
    return {"id": identity}


# A typed change


@pytest.mark.parametrize("spelled", SPELLINGS)
def test_a_state_spelled_another_way_is_the_same_stock(client, spelled):
    assert change(client, amount="500", state="melted").status_code == 200
    unseen = change(client, amount="300", state=spelled)
    assert (unseen.status_code, unseen.json()["detail"]["version"]) == (409, 1)
    counted = change(client, amount="300", version=1, state=spelled)
    assert (counted.status_code, counted.json()["state"], counted.json()["version"]) == (200, "melted", 2)
    assert told(client) == [("300", "melted", "", False)]
    assert (status(client, "300"), status(client, "301")) == ("ready", "missing")


def test_a_package_spelled_another_way_is_the_same_stock(client):
    assert change(client, amount="2", unit="can", basis="400 g can").status_code == 200
    for version, (action, spelled) in enumerate([("add", "400  g  Can"), ("remove", " 400 G CAN")], start=1):
        assert change(client, action, "1", version, unit="can", basis=spelled).status_code == 200
    assert told(client) == [("2", "", "400 g can", False)]


def test_a_new_state_keeps_its_capitals_and_loses_its_spaces(client):
    reply = change(client, amount="2", unit="jar", state=" Extra   ripe ", basis=" 400 g  Jar ").json()
    assert (reply["state"], reply["basis"]) == ("Extra ripe", "400 g Jar")
    assert told(client) == [("2", "Extra ripe", "400 g Jar", False)]
    assert change(client, amount="1", state="  ").status_code == 200
    assert ("1", "", "", False) in told(client)


def test_a_retry_is_answered_as_before_and_an_undo_finds_its_balance(client):
    change(client, amount="500", state="melted")
    added = change(client, "add", "50", 1, key="add", state="Melted ")
    assert change(client, "add", "50", 1, key="add", state="Melted ").json() == added.json()
    assert told(client) == [("550", "melted", "", False)]
    counted = change(client, amount="100", version=2, state="MELTED").json()
    # The count protects what was added under another spelling.
    assert undo(client, added.json(), 3, "too late").status_code == 409
    assert undo(client, counted, 3, "count").status_code == 200
    assert undo(client, added.json(), 4, "add back").status_code == 200
    assert told(client) == [("500", "melted", "", False)]


def test_a_part_of_a_package_finds_the_saved_size(client):
    client.post("/api/groceries/purchase-defaults", json={
        "operation_id": "size", "food_id": BUTTER, "unit": "g", "state": "Melted", "basis": "", "size": "400", "version": 0})
    change(client, amount="300", state="melted")
    assert held(client)[0]["level"] == 0.75
    half = client.post("/api/stock/recalibrate-package", json={
        "operation_id": "half", "food_id": BUTTER, "unit": "g", "state": "melted ", "fraction": "1/2", "version": 1})
    assert half.status_code == 200, half.text
    assert told(client) == [("200", "melted", "", False)]


# What is bought or cooked


def bought(platform, client, *wanted):
    """Shopping items for butter in these amounts and states. Only a recipe can give an item a state."""
    items = add(client, *({"name": "Butter", "food_id": BUTTER, "amount": amount, "unit": "g"} for amount, _ in wanted))
    with platform.app.state.engine.begin() as db:
        for each, (_, state) in zip(items, wanted):
            db.exec_driver_sql("UPDATE shopping_items SET state=? WHERE id=?", (state, each["id"]))
    return items


def test_a_purchase_goes_to_the_same_stock_and_comes_back_out(platform, client):
    change(client, amount="100", state="melted")
    purchase = buy(client, *bought(platform, client, ("200", "Melted"), ("50", "MELTED")))
    assert on_hand(client, BUTTER) == {("g", "melted", ""): "350"}
    [added] = [each for each in client.get(f"/api/stock/history/{BUTTER}").json()["changes"] if each["action"] == "add"]
    assert added["after_value"] == "350"
    done(undo_purchase(client, purchase))
    assert on_hand(client, BUTTER) == {("g", "melted", ""): "100"}


def test_a_purchase_waits_while_the_same_stock_needs_a_count(platform, client):
    change(client, amount="100", state="melted")
    with platform.app.state.engine.begin() as db:
        db.exec_driver_sql("UPDATE stock_balances SET stale=1")
    reply = done(receive(client, *bought(platform, client, ("200", "Melted"))))
    assert [left["problem"] for left in reply["left_items"]] == ["needs_count"]


def test_leftovers_and_a_cook_find_stock_that_was_saved_with_a_space(platform, client):
    saved_apart(platform, "100", state=" ")
    record = butter_gone(client, "40")
    assert told(client) == [("60", "", "", False)]
    undone(client, record)
    assert told(client) == [("100", "", "", False)]


# Stock that has two amounts for one thing already


@pytest.fixture
def twice(platform, client):
    """500 g, and then 300 g under another spelling, which could be a new count or more of it."""
    return saved_apart(platform, "500", state="melted"), saved_apart(platform, "300", state="Melted ")


def test_two_amounts_for_one_thing_need_a_count(client, twice):
    assert told(client) == [("800", "Melted", "", True)]
    assert status(client, "100") == "unsure"
    for action in ("add", "remove"):
        assert change(client, action, "10", 2, state="melted").status_code == 409
    counted = change(client, amount="300", version=2, state="melted")
    assert counted.status_code == 200, counted.text
    assert told(client) == [("300", "Melted", "", False)]
    assert (status(client, "300"), status(client, "301")) == ("ready", "missing")
    # From here on it is like any other stock.
    version = held(client)[0]["version"]
    assert change(client, "add", "50", version, state="melted").status_code == 200
    assert change(client, "remove", "350", version + 1, state="melted").status_code == 200
    assert change(client, "add", "20", version + 2, state="melted").status_code == 200
    assert told(client) == [("20", "Melted", "", False)]


def test_undoing_that_count_asks_for_it_again(client, twice):
    counted = change(client, amount="300", version=2, state="melted").json()
    reply = undo(client, counted, held(client)[0]["version"])
    assert reply.status_code == 200, reply.text
    assert reply.json()["needs_count"] is True
    assert told(client) == [("800", "Melted", "", True)]


def test_an_undo_of_the_second_amount_leaves_the_first(client, twice):
    first, second = twice
    assert undo(client, first, 2, "first").status_code == 409
    reply = undo(client, second, 2, "second")
    assert reply.status_code == 200, reply.text
    assert "needs_count" not in reply.json()
    assert told(client) == [("500", "melted", "", False)]


def test_an_empty_balance_of_another_spelling_changes_nothing(platform, client):
    saved_apart(platform, "0", state="Melted")
    saved_apart(platform, "300", state="melted")
    assert told(client) == [("300", "melted", "", False)]
    assert change(client, "add", "50", 2, state="Melted").status_code == 200
    assert told(client) == [("350", "melted", "", False)]


def test_a_cook_that_ran_out_empties_both_and_its_undo_asks_for_a_count(platform, client):
    for amount, state in (("500", ""), ("300", " ")):
        saved_apart(platform, amount, state=state)
    record = butter_gone(client, "40", ran_out=[BUTTER])
    assert told(client) == [("0", "", "", False)]
    undone(client, record)
    assert told(client) == [("800", "", "", True)]


def test_an_undo_of_that_count_works_after_some_was_used(platform, client):
    for amount, state in (("100", "Melted"), ("150", "melted")):
        saved_apart(platform, amount, state=state)
    counted = change(client, amount="240", version=2, state="melted").json()
    assert change(client, "remove", "150", held(client)[0]["version"], state="melted").status_code == 200
    reply = undo(client, counted, held(client)[0]["version"])
    assert reply.status_code == 200, reply.text
    assert told(client) == [("100", "melted", "", True)]


@pytest.fixture
def emptied(platform, client):
    """A balance with an old empty row before the one in use."""
    saved_apart(platform, "0", state="Melted")
    saved_apart(platform, "100", state="melted")


def test_a_purchase_comes_out_of_what_came_after_it(platform, client, emptied):
    purchase = buy(client, *bought(platform, client, ("50", "melted")))
    for action, amount in (("remove", "150"), ("add", "80")):
        assert change(client, action, amount, held(client)[0]["version"], state="melted").status_code == 200
    done(undo_purchase(client, purchase))
    assert told(client) == [("30", "melted", "", False)]


def test_what_comes_back_joins_what_was_added_since(client, emptied):
    taken = change(client, "remove", "100", held(client)[0]["version"], state="melted").json()
    assert change(client, "add", "80", held(client)[0]["version"], state="melted").status_code == 200
    assert undo(client, taken, held(client)[0]["version"]).status_code == 200
    assert told(client) == [("180", "melted", "", False)]
    assert change(client, "remove", "180", held(client)[0]["version"], state="melted").status_code == 200


# Merged foods


@pytest.fixture(params=[("Chopped", "chopped"), ("chopped", "Chopped")], ids=["capital first", "capital last"])
def merged(kitchen, request):
    """Two foods that became one, with the same state spelled in two ways."""
    a, b = kitchen.named("Garden scallions", "Market scallions")
    for food, amount, state in zip((a, b), ("100", "150"), request.param):
        kitchen.stock(food, amount, state=state)
    return a, b, kitchen.merge(a, b)


def test_a_merge_of_two_spellings_needs_a_count_and_can_be_undone(kitchen, merged):
    a, b, merge = merged
    assert [(row["value"], bool(row["stale"])) for row in held(kitchen.client, b)] == [("250", True)]
    kitchen.part(merge)
    assert [(row["value"], bool(row["stale"])) for food in (a, b) for row in held(kitchen.client, food)] == [("100", False), ("150", False)]


def test_a_count_of_both_spellings_keeps_the_merge_from_being_undone(kitchen, merged):
    a, b, merge = merged
    version = held(kitchen.client, b)[0]["version"]
    assert change(kitchen.client, amount="240", version=version, state="chopped", food=b).status_code == 200
    assert told(kitchen.client, b)[0][0] == "240"
    kitchen.blocked(merge, "stock_change")


@pytest.mark.parametrize("states", [("Chopped", "chopped"), ("chopped", "Chopped")], ids=["capital first", "capital last"])
@pytest.mark.parametrize("amounts", [("100", "0"), ("100", "150"), ("0", "150")])
def test_what_was_taken_back_since_leaves_the_undo_of_a_merge_as_shown(kitchen, states, amounts):
    a, b = kitchen.named("Garden scallions", "Market scallions")
    for food, amount, state in zip((a, b), amounts, states):
        kitchen.stock(food, amount, state=state)
    merge = kitchen.merge(a, b)
    client = kitchen.client

    def version():
        return held(client, b)[0]["version"]

    total = str(sum(map(int, amounts)))
    counted = change(client, amount="90", version=version(), state="chopped", food=b).json()
    assert undo(client, counted, version(), "count", b).status_code == 200
    if "0" in amounts:
        taken = change(client, "remove", total, version(), state="chopped", food=b)
        assert taken.status_code == 200, taken.text
        assert undo(client, taken.json(), version(), "taken", b).status_code == 200
    assert sum(int(row["value"]) for row in held(client, b)) == int(total)
    kitchen.part(merge)
    assert [sum(int(value) for _, value in kitchen.query(
        "SELECT state,value FROM stock_balances WHERE food_id=?", food)) for food in (a, b)] == [int(each) for each in amounts]
    assert all(int(value) >= 0 for [value] in kitchen.query("SELECT value FROM stock_balances"))


@pytest.mark.parametrize("states", [("Chopped", "chopped"), ("chopped", "Chopped")], ids=["capital first", "capital last"])
def test_what_is_short_keeps_a_merge_from_being_undone(kitchen, states):
    """Neither food can have all of its amount back, though the row of one was only changed by a count and its undo."""
    a, b = kitchen.named("Garden scallions", "Market scallions")
    for food, amount, state in zip((a, b), ("150", "100"), states):
        kitchen.stock(food, amount, state=state)
    merge = kitchen.merge(a, b)

    def version():
        return held(kitchen.client, b)[0]["version"]

    counted = change(kitchen.client, amount="200", version=version(), state="chopped", food=b).json()
    assert change(kitchen.client, "remove", "180", version(), state="chopped", food=b).status_code == 200
    assert undo(kitchen.client, counted, version(), "count", b).status_code == 200
    assert held(kitchen.client, b)[0]["value"] == "70"
    kitchen.blocked(merge, "stock_change")


def test_the_same_spelling_in_two_forms_needs_no_count(kitchen):
    a, b = kitchen.food("Garden scallions"), kitchen.food("Market scallions", form="dried")
    kitchen.stock(a, "100", state="chopped")
    kitchen.stock(b, "150", state="chopped")
    assert not any(row["needs_count"] for row in kitchen.preview(a, b)["buckets"])


def test_the_preview_of_a_merge_says_that_two_spellings_need_a_count(kitchen):
    a, b = kitchen.named("Garden scallions", "Market scallions")
    kitchen.stock(a, "100", state="Chopped")
    kitchen.stock(b, "150", state="chopped")
    kitchen.stock(a, "5")
    buckets = kitchen.preview(a, b)["buckets"]
    assert {(row["state"], row["needs_count"]) for row in buckets} == {("Chopped", True), ("chopped", True), ("", False)}
