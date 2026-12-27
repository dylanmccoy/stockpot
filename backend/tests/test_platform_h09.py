"""H09: one press puts the ticked items in stock, and one press takes that back."""
from fractions import Fraction
import json
from typing import get_args

import pytest

from platform_app import stock
from platform_app.database import read_transaction
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform
from tests.test_platform_e03b1 import lifecycle, purge, rows
from tests.test_platform_e07a import member
from tests.test_platform_h07 import URL, add, change, done, failing, kitchen, listed, needs, pair, put, refused, remove, tick
from tests.test_platform_p13a1a import only

BUTTER = "food:butter"
RECEIVED = ("received_purchase_id", "received_by", "received_at", "received_amount", "received_unit")


def receive(client, *items, key="receive"):
    """Ask to put these in stock. Each is an item, or an item with what was bought of it."""
    wanted = [each if isinstance(each, tuple) else (each, {}) for each in items]
    return client.post(URL + "/receive", json={"operation_id": key, "items": [
        {"id": item["id"], "version": item["version"], **bought} for item, bought in wanted]})


def undo(client, purchase, key="undo"):
    return client.post(f"{URL}/received-purchases/{purchase}/undo", json={"operation_id": key})


def buy(client, *items, key="receive"):
    """Put these in stock, all of them. Returns the purchase ID."""
    reply = done(receive(client, *items, key=key))
    assert reply["left_items"] == []
    return reply["received_purchase_id"]


def on_hand(client, food):
    """Every balance of a food, by unit, state and basis."""
    found = done(client.get("/api/stock", params={"view": "all"}))["foods"]
    return {(row["unit"], row["state"], row["basis"]): row["value"] for each in found if each["id"] == food for row in each["balances"]}


def grams(client, food):
    return on_hand(client, food).get(("g", "", ""))


def history(client, food):
    """What happened to a food, oldest first."""
    return done(client.get(f"/api/stock/history/{food}"))["changes"][::-1]


def protected(kitchen, purchase, food, problem):
    """The undo is refused for this food and problem, and nothing changes."""
    before = kitchen.dump()
    found = refused(undo(kitchen.client, purchase, next(kitchen.keys)), 409, "purchase_protected")
    assert (found["food"], found["problem"]) == ({"id": food, "name": kitchen.name(food)}, problem)
    assert found["message"].startswith(("Less ", "A change of ", kitchen.name(food)))
    assert kitchen.dump() == before


def wanted(food, amount="500", unit="g", name="Something", **fields):
    return {"name": name, "food_id": food, "amount": amount, "unit": unit, **fields}


@pytest.fixture
def mia(platform, kitchen):
    """Another member of the same household."""
    return member(platform)


@pytest.fixture
def salt(kitchen):
    """A food that is only marked present."""
    food = kitchen.food("Smoked salt")
    kitchen.track(food, "presence")
    return food


# Putting items in stock


def test_ticked_items_are_credited_once(platform):
    alice = platform.register()
    [butter] = add(alice, wanted(BUTTER))
    butter = done(tick(alice, butter))
    first = done(receive(alice, butter))
    assert grams(alice, BUTTER) == "500"
    assert first["left_items"] == [] and only(first["bought_items"])["received_purchase_id"] == first["received_purchase_id"]
    assert done(receive(alice, butter)) == first
    refused(receive(alice, butter, key="again"), 409, "shopping_item_changed")
    entry = only(history(alice, BUTTER))
    assert (entry["action"], entry["before_value"], entry["after_value"]) == ("add", "0", "500") and grams(alice, BUTTER) == "500"


def test_an_item_that_cannot_be_credited_stays(kitchen, salt):
    alice, food = kitchen.client, kitchen.named("Plain", "Tubs", "Cups", "Uncounted")
    kitchen.present(salt, "low")
    kitchen.stock(food[3], "5")
    for uncounted in (salt, food[3]):
        mode = "presence" if uncounted == salt else "quantity"
        kitchen.track(uncounted, "always")
        kitchen.track(uncounted, mode)
    items = add(alice, wanted(BUTTER), wanted(food[0], None, "g"), wanted(food[0], "3", None), wanted(food[1], "2", "tubs"),
                wanted(food[2], "2", "cup"), wanted(food[3]), wanted(food[3], None, "g"), wanted(food[3], None, None), wanted(salt))
    items[1] = done(tick(alice, items[1]))
    reply = done(receive(alice, *items[::-1]))
    assert only(reply["bought_items"])["id"] == items[0]["id"] and grams(alice, BUTTER) == "500"
    assert [(left["id"], left["problem"]) for left in reply["left_items"]] == [(item["id"], problem) for item, problem in zip(
        items[:0:-1], ("needs_count", "needs_amount", "needs_count", "needs_count", *["needs_amount"] * 4))]
    assert {left["problem"]: left["reason"] for left in reply["left_items"]} == {
        "needs_amount": "Say how much you bought, with a unit such as g or lb.", "needs_count": "Count this stock before receiving it"}
    assert listed(alice)["items"] == items[1:], "With the version, tick and values they had"
    assert kitchen.held(food[3])["value"] == "5" and all(on_hand(alice, each) == {} for each in food[:3])


@pytest.mark.parametrize("typed, unit", [("bunches", "bunch"), ("Boxes", "box"), ("pieces", "unit"), ("piece", "unit")])
def test_a_plural_that_a_cook_types_goes_in_stock(kitchen, typed, unit):
    alice, [kale] = kitchen.client, kitchen.named("Lacinato kale")
    [item] = add(alice, wanted(kale, "2", "bunch"))
    buy(alice, done(change(alice, item, amount="3", unit=typed)))
    assert on_hand(alice, kale) == {(unit, "", ""): "3"}


@pytest.mark.parametrize("removed", [False, True])
def test_a_piece_from_a_recipe_can_be_a_part_so_it_is_asked_about(kitchen, removed):
    alice, [root] = kitchen.client, kitchen.named("Garden galangal")
    # An item of a recipe that was removed for good only says that it came from one.
    link = {"added_from": "recipe"} if removed else needs(kitchen.cook("Tea", (root, "2")))
    put(kitchen.instance, "Galangal", food_id=root, amount="2", unit="piece", **link)
    [item] = listed(alice)["items"]
    reply = done(receive(alice, item))
    assert [left["problem"] for left in reply["left_items"]] == ["needs_amount"] and on_hand(alice, root) == {}
    assert done(receive(alice, (item, {"amount": "1", "unit": "pieces"}), key="said"))["left_items"] == []
    assert on_hand(alice, root) == {("unit", "", ""): "1"}


def test_tracking_now_decides_what_is_credited(kitchen, salt):
    alice = kitchen.client
    always, untracked, later = kitchen.named("Always", "Untracked", "Later")
    items = add(alice, "Candles", wanted(always), wanted(untracked, None, None), wanted(later), wanted(salt, "2", "tubs"))
    put(kitchen.instance, "Salt flakes", food_id=salt, state="ground", basis="jar", unit="pinch")
    items.append(only([item for item in listed(alice)["items"] if item["name"] == "Salt flakes"]))
    for food, mode in ((always, "always"), (untracked, "untracked"), (later, "presence")):
        kitchen.track(food, mode)
    entries = len(kitchen.query("SELECT id FROM stock_changes"))
    reply = done(receive(alice, *items))
    assert len(reply["bought_items"]) == 6 and reply["left_items"] == [] and listed(alice)["items"] == []
    assert len(kitchen.query("SELECT id FROM stock_changes")) == entries + 2
    assert on_hand(alice, always) == on_hand(alice, untracked) == {}
    assert on_hand(alice, later) == on_hand(alice, salt) == {("presence", "", ""): "available"}
    changes = {item["name"]: item for item in reply["bought_items"]}
    assert (changes["Candles"]["received_amount"], changes["Candles"]["received_by"]) == (None, "alice")
    tubs = only([item for item in reply["bought_items"] if item["unit"] == "tubs"])
    assert (tubs["received_amount"], tubs["received_unit"]) == ("2", "tubs"), "Kept, although stock ignores it"


def test_items_of_one_balance_are_one_change(kitchen, pair):
    alice, (food, other) = kitchen.client, pair
    items = add(alice, wanted(food, "1", "lb"), wanted(food, "200"), wanted(food, "2", "l"), wanted(other, "7"))
    for state in ("frozen", "frozen", ""):
        put(kitchen.instance, state or "can", food_id=food, amount="10", unit="g", state=state, basis="" if state else "400 g can")
    reply = done(receive(alice, *items, *[item for item in listed(alice)["items"] if item["amount"] == "10"]))
    assert on_hand(alice, food) == {("g", "", ""): "65359237/100000", ("ml", "", ""): "2000", ("g", "frozen", ""): "20",
                                    ("g", "", "400 g can"): "10"}
    adds = [entry for entry in history(alice, food) if entry["action"] == "add"]
    assert len(adds) == 4
    found = {item["id"]: (item["received_amount"], item["received_unit"]) for item in reply["bought_items"]}
    assert [found[item["id"]] for item in items] == [("1", "lb"), ("200", "g"), ("2", "l"), ("7", "g")]
    done(undo(alice, reply["received_purchase_id"]))
    assert set(on_hand(alice, food).values()) == {"0"} and len(listed(alice)["items"]) == 7
    assert sum(entry["action"] == "reverse" for entry in history(alice, food)) == 4


def test_the_bought_amount_is_kept_beside_the_wanted_one(kitchen, pair):
    alice, (food, _) = kitchen.client, pair
    packs = {"package_size": "250", "packages": 2}
    for number, (fields, sent, credit, received) in enumerate((
            (packs, {}, "500", ("500", "g")), (packs, {"amount": "750"}, "750", ("750", "g")),
            ({"package_size": "250"}, {}, "400", ("400", "g")), ({}, {"amount": "0.5", "unit": " kg "}, "500", ("1/2", "kg")))):
        [item] = add(alice, wanted(food, "400", **fields), key=f"add {number}")
        before = Fraction(grams(alice, food) or 0)
        bought = only(done(receive(alice, (item, sent), key=f"buy {number}"))["bought_items"])
        assert Fraction(grams(alice, food)) - before == Fraction(credit), number
        assert (bought["received_amount"], bought["received_unit"]) == received
        assert {name: value for name, value in bought.items() if name not in (*RECEIVED, "version")} == {
            name: value for name, value in item.items() if name not in (*RECEIVED, "version")}


@pytest.mark.parametrize("level", get_args(stock.Presence))
def test_a_level_follows_the_rule_of_stock(kitchen, salt, level):
    """Whatever adding by hand does to a level, buying does too. So this ticket has no rule of its own."""
    twin = kitchen.food("Other salt")
    kitchen.track(twin, "presence")
    for food in (salt, twin):
        kitchen.present(food, level)
    kitchen.change(twin, "add")
    [first, second] = add(kitchen.client, wanted(salt, None, None), wanted(salt))
    purchase = buy(kitchen.client, first, second)
    assert on_hand(kitchen.client, salt) == on_hand(kitchen.client, twin)
    done(undo(kitchen.client, purchase))
    assert on_hand(kitchen.client, salt) == {("presence", "", ""): level}
    assert [entry["action"] for entry in history(kitchen.client, salt)][-3:] == ["recalibrate", "add", "reverse"]


def test_nothing_to_credit_is_no_error(kitchen, pair):
    alice = kitchen.client
    [item] = add(alice, wanted(pair[0], None, None))
    before = kitchen.dump()
    reply = done(receive(alice, item))
    assert (reply["received_purchase_id"], reply["bought_items"], only(reply["left_items"])["id"]) == (None, [], item["id"])
    after = kitchen.dump()
    assert {name for name in after if after[name] != before[name]} == {"operations"}


def test_a_left_item_is_received_with_an_amount(kitchen, pair):
    alice, (food, _) = kitchen.client, pair
    [plain, tubs] = add(alice, wanted(food, None, None), wanted(food, "2", "tubs"))
    assert len(done(receive(alice, plain, tubs))["left_items"]) == 2
    refused(receive(alice, (plain, {"amount": "300", "unit": "g"}), tubs), 409, "key_reused")
    # A unit that stock cannot use is no better when it is sent.
    assert only(done(receive(alice, (tubs, {"amount": "2", "unit": "glugs"}), key="glugs"))["left_items"])["problem"] == "needs_amount"
    reply = done(receive(alice, (plain, {"amount": "300", "unit": "g"}), (tubs, {"amount": "1", "unit": "kg"}), key="again"))
    assert [(item["amount"], item["unit"], item["received_amount"], item["received_unit"]) for item in reply["bought_items"]] == [
        (None, None, "300", "g"), ("2", "tubs", "1", "kg")]
    assert grams(alice, food) == "1300"


def test_items_of_a_merged_food_are_one_change_and_keep_their_food(kitchen, pair):
    alice, (a, b) = kitchen.client, pair
    first, second = add(alice, wanted(a, "100", name="a"), wanted(b, "200", name="b"))
    merged = kitchen.merge(a, b)
    purchase = buy(alice, first, second)
    assert grams(alice, b) == "300" and [entry[0] for entry in kitchen.ledger(b)] == ["add"] and kitchen.ledger(a) == []
    foods = dict(kitchen.query("SELECT name,food_id FROM shopping_items"))
    assert foods == {"a": a, "b": b}
    done(undo(alice, purchase))
    assert dict(kitchen.query("SELECT name,food_id FROM shopping_items")) == foods and grams(alice, b) == "0"
    kitchen.part(merged)
    assert [item["food"]["id"] for item in listed(alice)["items"]] == [a, b]


def test_an_exact_amount_is_credited_in_full(kitchen, pair):
    """A shortage that the app worked out can be longer than anything a person may type."""
    alice, (food, _) = kitchen.client, pair
    exact = f"{10**40 + 1}/{3 * 10**39}"
    for name, columns in (("whole", {"amount": exact}), ("pack", {"package_size": exact, "packages": 3})):
        put(kitchen.instance, name, food_id=food, unit="g", **columns)
    whole, pack = sorted(listed(alice)["items"], key=lambda item: item["name"], reverse=True)
    refused(receive(alice, (whole, {"amount": exact + "1"})), 422, "invalid_request")
    # The screen can send back what it was shown.
    buy(alice, (whole, {"amount": exact}), pack)
    assert Fraction(grams(alice, food)) == Fraction(exact) * 4
    put(kitchen.instance, "both", food_id=food, unit="g", amount=exact, package_size="250", packages=2)
    buy(alice, (only(listed(alice)["items"]), {"amount": exact}), key="both")
    assert Fraction(grams(alice, food)) == Fraction(exact) * 5


def test_a_changed_item_refuses_the_whole_purchase(kitchen, mia, pair):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), wanted(pair[1]), "Tea")
    done(tick(mia, items[2]))
    done(change(mia, items[0], amount="1"))
    before = kitchen.dump()
    found = refused(receive(alice, *items[::-1]), 409, "shopping_item_changed")
    assert found["items"] == [{"id": items[0]["id"], "version": 2}, {"id": items[2]["id"], "version": 2}]
    assert kitchen.dump() == before


def test_a_removed_or_bought_item_refuses_the_whole_purchase(kitchen, pair):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), "Tea", "Soap")
    done(remove(alice, items[1]))
    buy(alice, items[2], key="soap")
    [soap] = listed(alice)["bought_items"]
    before = kitchen.dump()
    refused(receive(alice, items[0], items[1]), 404, "not_found")
    refused(receive(alice, items[0], {"id": "missing", "version": 1}), 404, "not_found")
    assert refused(receive(alice, items[0], soap), 409, "already_bought")["items"] == [{"id": soap["id"], "version": soap["version"]}]
    assert kitchen.dump() == before


def test_a_purchase_reads_back_as_bought(kitchen, mia, pair):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), "Tea")
    reply = done(receive(mia, *items[::-1]))
    assert [item["id"] for item in reply["bought_items"]] == [item["id"] for item in items], "In the order of the list"
    found = listed(alice)
    assert found["items"] == [] and found["bought_items"] == reply["bought_items"][::-1]
    assert {(item["received_purchase_id"], item["received_by"], item["received_at"]) for item in found["bought_items"]} == {
        (reply["received_purchase_id"], "mia", reply["bought_items"][0]["received_at"])}
    assert [(item["received_amount"], item["received_unit"]) for item in reply["bought_items"]] == [("500", "g"), (None, None)]


# Taking it back


def test_undo_puts_stock_and_items_back(kitchen, mia, pair, salt):
    alice, (a, b) = kitchen.client, pair
    kitchen.stock(a, "40", estimated=True)
    kitchen.present(salt, "low")
    items = add(alice, wanted(a), wanted(b, "1", "kg"), wanted(a, "60"), wanted(salt), "Tea")
    items[0] = done(tick(mia, items[0]))
    purchase = buy(alice, *items)
    assert (grams(alice, a), grams(alice, b), on_hand(alice, salt)) == ("600", "1000", {("presence", "", ""): "available"})
    back = done(undo(mia, purchase))["items"]
    assert back == listed(alice)["items"] == [{**item, "version": item["version"] + 2} for item in items]
    assert listed(alice)["bought_items"] == []
    assert (grams(alice, a), grams(alice, b), on_hand(alice, salt)) == ("40", "0", {("presence", "", ""): "low"})
    assert kitchen.held(a)["estimated"]
    for food in (a, b, salt):
        credit, reversal = history(alice, food)[-2:]
        assert (credit["action"], reversal["action"], reversal["reverses_id"], reversal["actor"]) == ("add", "reverse", credit["id"], "mia")


def test_each_item_gets_back_the_tick_it_had(kitchen, mia):
    first, second = add(kitchen.client, "Tea", "Soap")
    first = done(tick(mia, first))
    back = done(undo(kitchen.client, buy(kitchen.client, first, second)))["items"]
    assert [(item["ticked_by"], item["ticked_at"]) for item in back] == [("mia", first["ticked_at"]), (None, None)]


def test_what_does_not_stop_an_undo(kitchen, pair):
    alice, (a, b) = kitchen.client, pair
    kitchen.merge(a, b)
    kitchen.track(b, "always")
    kitchen.track(b, "quantity")
    kitchen.stock(b, "30")
    [item, tea] = add(alice, wanted(b), "Tea")
    purchase = buy(alice, item, tea)
    kitchen.stock(b, "4", "bunch")
    kitchen.change(b, "remove", "130")
    kitchen.change(b, "add", "100")
    done(undo(alice, purchase))
    assert (grams(alice, b), on_hand(alice, b)[("bunch", "", "")]) == ("0", "4")


def use_most(kitchen, food, other, purchase):
    kitchen.change(food, "remove", "101")


def count_the_same(kitchen, food, other, purchase):
    kitchen.change(food, "recalibrate", "600")


def undo_by_hand(kitchen, food, other, purchase):
    [entry] = [entry for entry in history(kitchen.client, food) if purchase in entry["reason"]]
    done(kitchen.undo(food, entry["id"], kitchen.held(food)["version"]))


def undo_another(kitchen, food, other, purchase):
    added = kitchen.change(food, "add", "5")
    done(kitchen.undo(food, added["id"], added["version"]))


def merge_with_stock(kitchen, food, other, purchase):
    kitchen.stock(other, "50")
    kitchen.merge(other, food)


def merge_without_stock(kitchen, food, other, purchase):
    kitchen.merge(other, food)
    assert kitchen.query("SELECT id FROM stock_changes WHERE merge_id IS NOT NULL") == []


def merge_and_part(kitchen, food, other, purchase):
    kitchen.part(kitchen.merge(other, food))


def track_and_back(kitchen, food, other, purchase):
    kitchen.track(food, "untracked")
    kitchen.track(food, "quantity")


@pytest.mark.parametrize("since, problem", [
    (use_most, "used"), (count_the_same, "counted"), (undo_by_hand, "reversed"), (undo_another, "reversed"), (merge_with_stock, "merged"),
    (merge_without_stock, "merged"), (merge_and_part, "merged"), (track_and_back, "tracking_changed")])
def test_a_later_change_of_counted_stock_refuses_the_undo(kitchen, pair, since, problem):
    food, other = pair
    kitchen.stock(food, "100")
    purchase = buy(kitchen.client, *add(kitchen.client, wanted(food), "Tea"))
    since(kitchen, food, other, purchase)
    protected(kitchen, purchase, food, problem)


@pytest.mark.parametrize("stored", ["retired", "in use"])
@pytest.mark.parametrize("ended", ["undone", "split"])
def test_ending_an_earlier_merge_refuses_the_undo(kitchen, pair, ended, stored):
    """The stock went to the food that was in use, and the item can be about the other one again."""
    a, b = pair
    if ended == "split":
        kitchen.stock(a, "100")
    [item] = add(kitchen.client, wanted(a if stored == "retired" else b))
    merged = kitchen.merge(a, b)
    purchase = buy(kitchen.client, item)
    if ended == "split":
        kitchen.split(merged, kitchen.shares(merged, "100", "500"))
    else:
        kitchen.part(merged)
    protected(kitchen, purchase, a if stored == "retired" else b, "merged")


def test_a_food_merged_away_refuses_the_undo(kitchen, pair):
    a, b = pair
    purchase = buy(kitchen.client, *add(kitchen.client, wanted(a)))
    kitchen.merge(a, b)
    protected(kitchen, purchase, b, "merged")


@pytest.mark.parametrize("action, level, problem", [
    ("add", None, "changed"), ("remove", None, "changed"), ("recalibrate", "available", "counted"), ("recalibrate", "low", "counted")])
def test_any_later_change_of_a_level_refuses_the_undo(kitchen, salt, action, level, problem):
    purchase = buy(kitchen.client, *add(kitchen.client, wanted(salt)))
    kitchen.change(salt, action, presence=level)
    protected(kitchen, purchase, salt, problem)


@pytest.mark.parametrize("mode", ["untracked", "always"])
@pytest.mark.parametrize("since, problem", [("merge", "merged"), ("part", "merged"), ("part an earlier one", "merged"),
                                            ("split", "merged"), ("track", "tracking_changed")])
def test_a_food_without_stock_changes_is_protected_too(kitchen, mode, since, problem):
    a, b = kitchen.food("Garden scallions"), kitchen.food("Market scallions")
    if since == "split":
        kitchen.stock(a, "100")
        kitchen.stock(b, "100")
    for food in (a, b):
        kitchen.track(food, mode)
    earlier = kitchen.merge(a, b) if since in ("part an earlier one", "split") else None
    purchase = buy(kitchen.client, *add(kitchen.client, wanted(b), "Tea"))
    tea = buy(kitchen.client, *add(kitchen.client, "Tea", key="tea"), key="tea first")
    assert not [row for row in kitchen.query("SELECT stock_change_id FROM shopping_items") if row[0]]
    if since == "track":
        kitchen.track(b, "quantity")
    elif since == "split":
        kitchen.split(earlier, *({**kitchen.shares(earlier, "100", "100")} for _ in kitchen.questions(earlier, "balance")))
    else:
        merged = earlier or kitchen.merge(a, b)
        if since != "merge":
            kitchen.part(merged)
    protected(kitchen, purchase, b, problem)
    done(undo(kitchen.client, tea))


def test_one_protected_food_keeps_the_whole_purchase(kitchen, pair):
    """The first food of the list is named, with the first reason that applies to it."""
    a, b = pair
    c = only(kitchen.named("Third"))
    purchase = buy(kitchen.client, *add(kitchen.client, "Tea", wanted(c), wanted(b), wanted(a), wanted(b, "1", "l")))
    kitchen.change(a, "recalibrate", "5")
    protected(kitchen, purchase, a, "counted")
    kitchen.change(b, "remove", "1")
    protected(kitchen, purchase, b, "used")
    kitchen.stock(b, "1000", "ml", version=1)
    protected(kitchen, purchase, b, "counted")
    assert grams(kitchen.client, c) == "500"


def test_a_food_without_a_balance_then_reads_empty(kitchen, pair, salt):
    alice = kitchen.client
    purchase = buy(alice, *add(alice, wanted(pair[0]), wanted(salt)))
    done(undo(alice, purchase))
    assert (on_hand(alice, pair[0]), on_hand(alice, salt)) == ({("g", "", ""): "0"}, {("presence", "", ""): "unknown"})


def test_a_purchase_is_undone_once(kitchen, pair):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), "Tea")
    purchase = buy(alice, *items)
    back = done(undo(alice, purchase))["items"]
    before = kitchen.dump()
    refused(undo(alice, purchase, "twice"), 404, "not_found")
    refused(undo(alice, "missing", "missing"), 404, "not_found")
    assert kitchen.dump() == before
    again = buy(alice, *back, key="once more")
    assert again != purchase and grams(alice, pair[0]) == "500"
    refused(undo(alice, purchase, "old"), 404, "not_found")
    done(undo(alice, again, "new"))
    assert grams(alice, pair[0]) == "0"


def test_a_purchase_outlives_its_recipe(kitchen, pair):
    alice = kitchen.client
    soup = kitchen.cook("Soup", (pair[0], "100"))
    put(kitchen.instance, "for the soup", food_id=pair[0], amount="100", unit="g", recipe_id=soup["id"], revision_id=soup["revision_id"],
        requirement_ids='[{"path":[],"ingredient_id":"i"}]')
    [item] = listed(alice)["items"]
    purchase = buy(alice, item)
    done(lifecycle(alice, soup["id"], "archive"))
    done(purge(alice, soup["id"]))
    refused(receive(alice, item), 410, "removed")
    [back] = done(undo(alice, purchase))["items"]
    assert (back["name"], back["recipe"], back["added_from"], grams(alice, pair[0])) == ("for the soup", None, "recipe", "0")


# Two people at once


def test_two_people_receive_or_undo_at_once(kitchen, mia, pair):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), "Tea")
    replies = fixtures.race_writes(kitchen.engine, lambda: receive(alice, *items, key="a"), lambda: receive(mia, *items, key="m"))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    lost, won = sorted(replies, key=lambda reply: reply.is_success)
    assert len(refused(lost, 409, "shopping_item_changed")["items"]) == 2 and grams(alice, pair[0]) == "500"
    purchase = done(won)["received_purchase_id"]
    replies = fixtures.race_writes(kitchen.engine, lambda: undo(alice, purchase, "ua"), lambda: undo(mia, purchase, "um"))
    assert sorted(reply.status_code for reply in replies) == [200, 404]
    assert [entry["action"] for entry in history(alice, pair[0])[-2:]] == ["add", "reverse"] and grams(alice, pair[0]) == "0"


@pytest.mark.parametrize("attempt", range(3))
def test_a_purchase_and_an_undo_at_once(kitchen, mia, pair, salt, attempt):
    alice = kitchen.client
    for food in (pair[0], salt):
        first, second = add(alice, wanted(food), wanted(food, "70"), key=next(kitchen.keys))
        purchase = buy(alice, first, key=next(kitchen.keys))
        keys = next(kitchen.keys), next(kitchen.keys)
        received, undone = fixtures.race_writes(
            kitchen.engine, lambda: receive(mia, second, key=keys[0]), lambda: undo(alice, purchase, keys[1]))
        done(received)
        if food == salt:
            assert undone.is_success or refused(undone, 409, "purchase_protected")["problem"] == "changed"
            assert on_hand(alice, salt) == {("presence", "", ""): "available"}
        else:
            done(undone)
            assert grams(alice, food) == "70"


def test_two_devices_send_the_same_request_once(kitchen, pair, salt):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), wanted(salt), "Tea")
    first, second = fixtures.race_writes(kitchen.engine, *[lambda: receive(alice, *items)] * 2)
    assert done(first) == done(second) and grams(alice, pair[0]) == "500"
    purchase = done(first)["received_purchase_id"]
    first, second = fixtures.race_writes(kitchen.engine, *[lambda: undo(alice, purchase)] * 2)
    assert done(first) == done(second) and [entry["action"] for entry in history(alice, pair[0])[-2:]] == ["add", "reverse"]


# What every write keeps


def test_only_the_household_receives_and_undoes(platform):
    alice, bob = platform.register(), platform.register("bob")
    guest = platform.client()
    [butter, tea] = add(alice, wanted(BUTTER), "Tea")
    [own] = add(bob, "Soap")
    purchase = buy(alice, tea)
    before = rows(platform)
    for response in (receive(guest, butter), undo(guest, purchase)):
        refused(response, 401, "sign_in_required")
    refused(receive(bob, own, butter), 404, "not_found")
    refused(undo(bob, purchase), 404, "not_found")
    assert rows(platform) == before


def test_an_invalid_request_changes_nothing(platform):
    alice = platform.register()
    items = add(alice, wanted(BUTTER), "Tea")
    before = rows(platform)
    many = [{"id": f"item {number}", "version": 1} for number in range(501)]
    for sent in ([], many, [items[1], items[0], items[1]], *([items[1], (items[0], wrong)] for wrong in (
            {"amount": "0"}, {"amount": "some"}, {"amount": ""}, {"amount": "-1"}, {"unit": "g"}, {"amount": "1", "unit": " "}, {"packages": 2},
            {"version": 0}))):
        refused(receive(alice, *sent), 422, "invalid_request")
    refused(receive(alice, *many[1:]), 404, "not_found")
    for key in ("", "internal:x"):
        refused(receive(alice, items[0], key=key), 422, "invalid_request")
        refused(undo(alice, "purchase", key), 422, "invalid_request")
    refused(alice.post(f"{URL}/received-purchases/purchase/undo", json={"operation_id": "undo", "version": 1}), 422, "invalid_request")
    refused(alice.post(URL + "/receive", json={"operation_id": "one", "items": [
        {"id": items[0]["id"], "version": 1}], "note": "x"}), 422, "invalid_request")
    assert rows(platform) == before


def test_a_retry_returns_the_first_reply(kitchen, pair):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), "Tea")
    first = done(receive(alice, *items))
    purchase = first["received_purchase_id"]
    undone = done(undo(alice, purchase))
    assert done(receive(alice, *items)) == first and grams(alice, pair[0]) == "0"
    again = buy(alice, *undone["items"], key="again")
    before = kitchen.dump()
    assert done(undo(alice, purchase)) == undone and grams(alice, pair[0]) == "500"
    for sent in ([items[0]], [(items[0], {"amount": "500"}), items[1]], [{**items[0], "version": 2}, items[1]]):
        refused(receive(alice, *sent), 409, "key_reused")
    refused(undo(alice, again), 409, "key_reused")
    refused(undo(alice, again, "receive"), 409, "key_reused")
    assert kitchen.dump() == before


def test_a_failure_at_any_write_changes_nothing(kitchen, pair, salt):
    alice = kitchen.client
    items = add(alice, wanted(pair[0]), wanted(pair[1]), wanted(pair[0], "1", "kg"), wanted(salt), "Tea")
    # Three balances with an entry each, five items with an event each, and the saved reply.
    assert failing(kitchen.instance, lambda: receive(alice, *items)) == 3 * 2 + 5 * 2 + 1
    purchase = listed(alice)["bought_items"][0]["received_purchase_id"]
    assert failing(kitchen.instance, lambda: undo(alice, purchase)) == 3 * 2 + 5 * 2 + 1
    assert grams(alice, pair[0]) == "0"


def test_each_item_records_one_observation(kitchen, pair, salt):
    alice = kitchen.client

    def learned():
        return [done(alice.get(f"/api/learning/preferences?capability={name}")) for name in ("food.choice", "purchase.size", "stock.tracking")]

    def events():
        with read_transaction(kitchen.engine) as c:
            return [json.loads(text) for text, in c.exec_driver_sql("SELECT envelope FROM observations ORDER BY rowid")]
    items = add(alice, *(dict(each, name="Grandma's") for each in (
        wanted(pair[0], None, package_size="250", packages=2), wanted(pair[0], "1", "kg"), wanted(salt, None, None), wanted(None, None, None), wanted(pair[1], "2", "tubs"))))
    before, told = learned(), len(events())
    sent = [items[0], (items[1], {"amount": "2"}), *items[2:4], (items[4], {"amount": "1", "unit": "kg"})]
    purchase = buy(alice, *sent)
    assert buy(alice, *sent) == purchase
    found = events()[told:]
    assert [(event["action"], event["choice"], event["suggestion"]) for event in found] == [
        ("purchase.receive", "passive", "500"), ("purchase.receive", "deliberate", "1"), ("purchase.receive", "passive", None),
        ("shopping.item_bought", "passive", None), ("purchase.receive", "deliberate", None)]
    assert [event["source"] for event in found] == [pair[0], pair[0], salt, items[3]["id"], pair[1]]
    results = [json.loads(event["result"]) for event in found[:3]]
    assert [(each["package_size"], each["packages"], each["amount"], each["unit"]) for each in results] == [
        ("250", 2, "500", "g"), (None, None, "2", "kg"), (None, None, None, None)]
    assert results[0]["stock_change_id"] == results[1]["stock_change_id"] != results[2]["stock_change_id"]
    assert {each["received_purchase_id"] for each in results} == {purchase}
    done(undo(alice, purchase))
    done(undo(alice, purchase))
    assert [(event["action"], event["source"]) for event in events()[told + 5:]] == [("shopping.item_unbought", item["id"]) for item in items]
    assert learned() == before and "Grandma" not in json.dumps(events())


def test_a_restored_purchase_can_be_undone(tmp_path):
    path, target = tmp_path / "platform.sqlite", tmp_path / "restored" / "platform.sqlite"
    with fixtures.installation(path) as instance:
        alice = instance.register()
        items = add(alice, wanted(BUTTER), "Tea")
        items[0] = done(tick(alice, items[0]))
        purchase = buy(alice, *items)
        before, saved = listed(alice), rows(instance, "sessions")
    with fixtures.installation(path) as instance:
        assert listed(instance.login()) == before and rows(instance, "sessions") == saved
    fixtures.restore_backup(path, target)
    with fixtures.installation(target) as instance:
        alice = instance.login()
        assert listed(alice) == before and rows(instance, "sessions") == saved
        assert done(undo(alice, purchase))["items"] == [{**item, "version": item["version"] + 2} for item in items]
        assert grams(alice, BUTTER) == "0"
