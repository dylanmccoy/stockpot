"""U14: what the Shopping page needs of the server. Ticking a whole line at once, one need on two items, and models for its replies."""
import json
from pathlib import Path

from fastapi import HTTPException
import pytest

from platform_app import stock

from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform
from tests.test_platform_b11b import FRIDAY, RICE, SATURDAY, THURSDAY, URL as OFFERS, planned
from tests.test_platform_e04c import count, prepared_food, presence
from tests.test_platform_e05b import BUTTER, butter, choice, cook, line
from tests.test_platform_e07a import member
from tests.test_platform_h07 import URL, add, change, done, failing, listed, refused, remove
from tests.test_platform_h08 import URL as RECIPES, add as add_recipes, asked, undo as undo_add
from tests.test_platform_h09 import buy, undo as take_back, wanted
from tests.test_platform_t01 import model_of

SIZES = "/api/groceries/purchase-defaults"
# The page reads the same file, in `sizes.test.ts`.
UNITS = json.loads((Path(__file__).parent / "fixtures" / "stock_units.json").read_text(encoding="utf-8"))["units"]


def press(client, *items, key="tick", action="tick", **more):
    return client.post(f"{URL}/{action}", json={
        "operation_id": key, "items": [{"id": item["id"], "version": item["version"]} for item in items], **more})


def ticks(client):
    return [(item["name"], item["ticked_by"], item["version"]) for item in listed(client)["items"]]


def events(instance):
    with instance.app.state.engine.connect() as c:
        found = [json.loads(row[0]) for row in c.exec_driver_sql("SELECT envelope FROM observations ORDER BY rowid")]
    return [(each["action"].removeprefix("shopping.item_"), each["source"]) for each in found if "tick" in each["action"]]


def test_items_are_ticked_together(platform):
    alice = platform.register()
    mia = member(platform)
    eggs, milk, tea = add(alice, "Eggs", "Milk", "Tea")
    reply = done(press(alice, tea, eggs))
    assert [(item["name"], item["ticked_by"], item["version"]) for item in reply["items"]] == [("Eggs", "alice", 2), ("Tea", "alice", 2)]
    assert ticks(mia) == [("Eggs", "alice", 2), ("Milk", None, 1), ("Tea", "alice", 2)]
    # One that is ticked already keeps its version, its person and its time.
    again = done(press(mia, reply["items"][0], milk, key="rest"))["items"]
    assert again[0] == reply["items"][0] and (again[1]["ticked_by"], again[1]["version"]) == ("mia", 2)
    off = done(press(mia, *again, key="off", action="untick"))["items"]
    assert [(item["ticked_by"], item["ticked_at"], item["version"]) for item in off] == [(None, None, 3)] * 2
    assert events(platform) == [("ticked", eggs["id"]), ("ticked", tea["id"]), ("ticked", milk["id"]),
                                ("unticked", eggs["id"]), ("unticked", milk["id"])]


def test_one_changed_item_leaves_the_others_unticked(platform):
    alice = platform.register()
    eggs, milk, tea = add(alice, "Eggs", "Milk", "Tea")
    now = done(change(alice, milk, amount="2", unit="l"))
    before = ticks(alice)
    found = refused(press(alice, eggs, milk, tea), 409, "shopping_item_changed")
    assert found["items"] == [{"id": milk["id"], "version": now["version"]}] and ticks(alice) == before
    buy(alice, tea)
    [bought] = listed(alice)["bought_items"]
    assert refused(press(alice, eggs, bought, key="bought"), 409, "already_bought")["items"] == [{"id": tea["id"], "version": bought["version"]}]
    done(remove(alice, now))
    refused(press(alice, eggs, now, key="removed"), 404, "not_found")
    assert ticks(alice) == before[:1] and events(platform) == []


def test_only_the_household_ticks_its_items(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    [eggs], [soap] = add(alice, "Eggs"), add(bob, "Soap")
    for action in ("tick", "untick"):
        assert press(platform.client(), eggs, action=action).status_code == 401
        refused(press(alice, eggs, soap, action=action), 404, "not_found")
    assert ticks(alice) == [("Eggs", None, 1)] and ticks(bob) == [("Soap", None, 1)]


def test_an_invalid_tick_changes_nothing(platform):
    alice = platform.register()
    [eggs] = add(alice, "Eggs")
    named = {"id": eggs["id"], "version": 1}
    for action in ("tick", "untick"):
        for items in ([], [named, named], [{"id": eggs["id"]}], [{**named, "amount": "2"}], [{**named, "version": 0}],
                      [{"id": str(each), "version": 1} for each in range(501)]):
            refused(alice.post(f"{URL}/{action}", json={"operation_id": "wrong", "items": items}), 422, "invalid_request")
        refused(press(alice, eggs, action=action, ticked=True), 422, "invalid_request")
    assert ticks(alice) == [("Eggs", None, 1)]


def test_a_repeated_tick_ticks_once(platform):
    alice = platform.register()
    phone = platform.login()
    eggs, milk = add(alice, "Eggs", "Milk")
    first, second = (done(reply) for reply in fixtures.race_writes(
        platform.app.state.engine, *(lambda client=client: press(client, eggs, milk) for client in (alice, phone))))
    assert first == second and ticks(alice) == [("Eggs", "alice", 2), ("Milk", "alice", 2)]
    done(press(alice, *first["items"], key="off", action="untick"))
    assert done(press(alice, eggs, milk)) == first and ticks(alice) == [("Eggs", None, 3), ("Milk", None, 3)]
    refused(press(alice, eggs), 409, "key_reused")
    refused(press(alice, eggs, milk, action="untick"), 409, "key_reused")
    assert len(events(platform)) == 4


def test_a_failure_while_ticking_leaves_every_row(platform):
    alice = platform.register()
    items = add(alice, "Eggs", "Milk")
    # Each item and its event, and the saved reply.
    assert failing(platform, lambda: press(alice, *items)) == 5


# One need on two items


def two_items(client):
    """A recipe with two open items for its butter, as a purchase that was taken back leaves them."""
    pie = cook(client, "Pie", butter("100"))
    purchase = buy(client, *add_recipes(client, pie))
    more = add_recipes(client, asked(pie, "3"), key="more")
    done(take_back(client, purchase, key="take back"))
    return pie, more


def amounts(items):
    return [item["amount"] for item in items]


@pytest.mark.parametrize("scale, expected, ticked", [
    ("3", ["100", "200"], True), ("6", ["200", "400"], False), ("3/2", ["50", "100"], True), ("1", ["100/3", "200/3"], True)])
def test_items_for_one_need_share_what_is_short(platform, scale, expected, ticked):
    alice = platform.register()
    pie, _ = two_items(alice)
    before = done(press(alice, *listed(alice)["items"]))["items"]
    assert amounts(before) == ["100", "200"]
    found = add_recipes(alice, asked(pie, scale), key="again")
    assert amounts(found) == expected == amounts(listed(alice)["items"])
    # The return leaves a 0 that nobody counted, so what they share is uncertain now, also where the amounts stay (U19-A13).
    assert {(item["uncertain"], item["result"]) for item in found} == {(True, "changed")}
    assert {item["ticked_by"] is not None for item in found} == {ticked}
    assert {item["result"] for item in add_recipes(alice, asked(pie, scale), key="same")} == {"kept"}
    done(undo_add(alice, add="again"))
    assert [(item["amount"], item["ticked_by"]) for item in listed(alice)["items"]] == [("100", "alice"), ("200", "alice")]


def test_an_edited_item_takes_no_share(platform):
    alice = platform.register()
    pie, [more] = two_items(alice)
    done(change(alice, more, amount="250"))
    assert [(item["amount"], item["result"]) for item in add_recipes(alice, asked(pie, "6"), key="again")] == [("250", "kept")]
    assert amounts(listed(alice)["items"]) == ["100", "250"]


def test_two_items_without_an_amount_stay(platform):
    alice = platform.register()
    pie = cook(alice, "Pie", {"text": "butter", "interpretation": {"requirements": [{"choices": [
        {"food": "butter", "food_id": BUTTER, "amount": {"kind": "to_taste"}}]}]}})
    [first] = add_recipes(alice, pie)
    purchase = buy(alice, (first, {"amount": "1", "unit": "g"}))
    count(alice, BUTTER, "0", version=1)
    [second] = add_recipes(alice, pie, key="more")
    assert first["amount"] is second["amount"] is None and first["id"] != second["id"]
    with platform.app.state.engine.begin() as c:  # As a purchase that nobody counted since would leave it.
        c.exec_driver_sql("UPDATE shopping_items SET received_at=NULL,received_by=NULL,received_purchase_id=NULL,received_amount=NULL,"
                          "received_unit=NULL,stock_change_id=NULL WHERE received_purchase_id=?", (purchase,))
    assert [item["result"] for item in add_recipes(alice, pie, key="same")] == ["kept", "kept"]


# What the page reads


def test_a_plan_does_not_add_a_second_food_for_one_line(platform):
    """`choicesOf` in `planView.ts` sends a food that stock picked as the first one, not chosen by the cook."""
    alice = platform.register()
    recipe = cook(alice, "Rice", line("100 g butter or rice", choice("butter", BUTTER, "100"), choice("rice", "food:rice", "100")))
    count(alice, BUTTER, "0", operation="no butter")
    count(alice, "food:rice", "80", operation="some rice")
    add_recipes(alice, asked(recipe), key="from the recipe page")
    # By the time the plan is opened, there is butter and no rice.
    count(alice, BUTTER, "80", version=1, operation="some butter")
    count(alice, "food:rice", "0", version=1, operation="no rice")
    plan = alice.get(f"/api/recipes/{recipe['id']}/cooking-plan").json()
    [need] = plan["requirements"]
    assert (need["food"], need["explicit"]) == ("butter", False)
    first = {"choice_id": need["choices"][0]["id"], "stock_food_id": None, "inclusion_explicit": True}
    shown = {key: {**chosen, **first} for key, chosen in plan["selections"].items()}
    add_recipes(alice, asked(recipe, selections=shown), key="from the plan")
    assert [(item["food"]["id"], item["amount"]) for item in listed(alice)["items"]] == [("food:rice", "100")]


def test_the_replies_are_described(platform):
    """Every reply of the list, its purchases, its recipes and what the details of a line read."""
    alice = platform.register()
    salt = prepared_food(alice, "Smoked salt")
    presence(alice, salt, "low")
    oats, jar = prepared_food(alice, "Granola"), prepared_food(alice, "Jam")
    count(alice, jar, "1", "jar")
    pie = cook(alice, "Pie", butter("100"), line("30 g jam", choice("Jam", jar, "30")), line("5 g salt", choice("Smoked salt", salt, "5")))
    seen, keys = [], iter(range(100))

    def fits(method, path, shape=None, *, status=200, **sent):
        key = f"key {next(keys)}"
        reply = alice.request(method, path, **({} if method == "GET" else {"json": {"operation_id": key, **sent}}))
        assert reply.status_code == status, reply.text
        shape = shape or path
        model_of(platform.app, method, shape, status).validate_python(reply.json(), strict=True, extra="forbid")
        seen.append((method, shape))
        return reply.json() | {"key": key}

    def bare(items):
        return [{"id": item["id"], "version": item["version"]} for item in items]

    item = URL + "/items/{item_id}"
    typed = fits("POST", URL + "/items", status=201, items=[
        {"name": "2 lemons"}, {"name": "2 14-oz cans diced tomatoes"}, {"name": "candles"}, wanted(oats, None, None)])["items"]
    assert [bool(each["food"]) for each in typed] == [True, True, False, True] and typed[1]["packages"] == 2
    typed[0] = fits("PATCH", f"{URL}/items/{typed[0]['id']}", item, version=1, amount="3")
    added = fits("POST", RECIPES, recipes=[asked(pie)])["items"]
    assert {each["status"] for each in added} == {"missing", "unsure", "low"}
    more = fits("POST", RECIPES, recipes=[asked(pie, "2")])
    assert "changed" in {each["result"] for each in more["items"]}
    assert fits("POST", RECIPES + "/undo", add_operation_id=more["key"])["items"]
    now = fits("GET", URL)["items"]
    now = fits("POST", URL + "/untick", items=bare(fits("POST", URL + "/tick", items=bare(now))["items"]))["items"]
    bought = fits("POST", URL + "/receive", items=bare(now))
    assert {each["problem"] for each in bought["left_items"]} == {"needs_amount"} and fits("GET", URL)["bought_items"]
    undo = URL + "/received-purchases/{}/undo"
    assert fits("POST", undo.format(bought["received_purchase_id"]), undo.format("{received_purchase_id}"))["items"]
    fits("DELETE", f"{URL}/items/{typed[2]['id']}", item, version=listed_version(alice, typed[2]))
    fits("POST", SIZES, food_id=BUTTER, unit="lb", size="1", version=0)
    fits("GET", "/api/catalog/foods/" + BUTTER, "/api/catalog/foods/{identity}")
    fits("GET", "/api/account")
    assert {shape for _, shape in seen} >= {URL, item, SIZES, RECIPES, RECIPES + "/undo", URL + "/receive"}


def listed_version(client, item):
    return next(each["version"] for each in listed(client)["items"] if each["id"] == item["id"])


def test_every_kind_of_offer_is_described(platform):
    alice = platform.register()

    def read():
        reply = done(alice.get(OFFERS, params={"today": THURSDAY, "time_zone": "UTC"}))
        model_of(platform.app, "GET", OFFERS).validate_python(reply, strict=True, extra="forbid")
        return reply
    assert not any(read().values())
    salt = prepared_food(alice, "Smoked salt")
    presence(alice, salt, "low")
    count(alice, RICE, "300")
    for day, title in ((FRIDAY, "Soup"), (SATURDAY, "Sauce")):
        planned(alice, cook(alice, title, butter("50"), line("300 g jasmine rice", choice("jasmine rice", RICE, "300"))), day)
    planned(alice, cook(alice, "Mystery", {"text": "a mystery"}), SATURDAY)
    found = read()
    assert {each["status"] for each in found["buy_soon"]} >= {"short", "low"} and found["week"] and found["buy_too"]


# A package size that the household usually buys


def test_the_page_and_stock_know_the_same_units():
    def counted(typed):
        try:
            return tuple(map(str, stock.canonical("1", typed)))
        except HTTPException:
            return None, None

    assert [(each["typed"], *counted(each["typed"])) for each in UNITS] == [
        (each["typed"], each["value"], each["unit"]) for each in UNITS]
    assert {each["unit"] for each in UNITS} == {"g", "ml", "unit", *stock.OPAQUE, None}


@pytest.mark.parametrize(("typed", "kept", "size"), [("cans", "can", "6"), ("Jar", "jar", "6"), ("US cup", "ml", "1419529419/1000000")])
def test_a_size_is_kept_in_the_unit_of_stock(platform, typed, kept, size):
    client = platform.register()

    def save(size, version):
        return client.post(SIZES, json={"operation_id": f"{size} {version}", "food_id": BUTTER, "unit": typed, "size": size,
                                        "version": version})

    first = done(save("6", 0))
    [known] = done(client.get("/api/catalog/foods/" + BUTTER))["knowledge"]["purchase_defaults"]
    assert (known["unit"], known["size"], known["version"]) == (first["unit"], first["size"], first["version"]) == (kept, size, 1)
    # Who does not find it under that unit is refused, each time.
    assert save("12", 0).status_code == 409
    assert done(save("12", known["version"]))["version"] == 2
