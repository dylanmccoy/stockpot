"""H07: one shopping list for the household, with a version for each item.

No route fills a recipe or received column yet, so `put` inserts the rows that H08 and H09 will write.
"""

import inspect
import json
import re
from uuid import uuid4

from fastapi import HTTPException
import pytest
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError

from platform_app import (
    conversion, food_merge_undo, food_resolution, food_split, grocery_meals, imports, meal_completion, merge_preview,
    prompt_exchange, shopping, stock)
from platform_app.database import read_transaction, write_transaction
from platform_app.food_uses import IMMUTABLE
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform, purge_preview
from tests.test_platform_e03b1 import lifecycle, purge, rows
from tests.test_platform_e04b import use
from tests.test_platform_e07a import member
from tests.test_platform_p13a1a import only
from tests.test_platform_p13a1b import category, everything
from tests.test_platform_p13b2 import Kitchen as Splitting

URL = "/api/shopping-list"
ITEMS = URL + "/items"
SCALLIONS = "food:green-onion"


def done(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def refused(response, status, code):
    assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
    return response.json()["detail"]


def post(client, *items, key="add"):
    return client.post(ITEMS, json={"operation_id": key, "items": [
        {"name": item} if isinstance(item, str) else item for item in items]})


def add(client, *items, key="add"):
    return done(post(client, *items, key=key), 201)["items"]


def change(client, item, key="change", **fields):
    return client.patch(f"{ITEMS}/{item['id']}", json={"operation_id": key, "version": item["version"], **fields})


def tick(client, item, key="tick", action="tick"):
    return client.post(f"{ITEMS}/{item['id']}/{action}", json={"operation_id": key, "version": item["version"]})


def untick(client, item, key="untick"):
    return tick(client, item, key, "untick")


def remove(client, item, key="remove"):
    return client.request("DELETE", f"{ITEMS}/{item['id']}", json={"operation_id": key, "version": item["version"]})


def listed(client):
    return done(client.get(URL))


def put(instance, name="Milk", person="alice", **columns):
    """Insert an item as H08 or H09 will store it. Returns its ID."""
    with write_transaction(instance.app.state.engine) as c:
        me, household = c.exec_driver_sql("SELECT id,household_id FROM users WHERE username=?", (person,)).one()
        row = {"id": str(uuid4()), "household_id": household, "version": 1, "added_by": me, "added_at": "2026-12-23T09:00:00+00:00",
               "added_from": "recipe" if columns.get("recipe_id") else "typed", "name": name, **columns}
        c.exec_driver_sql(f"INSERT INTO shopping_items({','.join(row)}) VALUES ({','.join('?' * len(row))})", tuple(row.values()))
    return row["id"]


def bought(instance, person="alice", at="2026-12-23T10:00:00+00:00", **columns):
    """The columns of a ticked item that was bought."""
    with read_transaction(instance.app.state.engine) as c:
        me = c.exec_driver_sql("SELECT id FROM users WHERE username=?", (person,)).scalar_one()
    return {"ticked_by": me, "ticked_at": at, "received_purchase_id": "purchase", "received_by": me, "received_at": at, **columns}


def needs(recipe, *paths, line=0):
    """The columns of an item for an ingredient of this recipe. Each path leads to the recipe it is in."""
    need = recipe["document"]["ingredients"][line]["interpretation"]["requirements"][0]["id"]
    return {"recipe_id": recipe["id"], "revision_id": recipe["revision_id"], "requirement_ids": json.dumps(
        [{"path": list(path), "requirement_id": need} for path in paths or [()]])}


# The list


def test_a_typed_item_reads_back_for_the_household(platform):
    alice = platform.register()
    mia = member(platform)
    [item] = add(alice, "  something for Friday ")
    assert item == {
        "id": item["id"], "version": 1, "name": "something for Friday", "food": None, "amount": None, "unit": None, "state": "",
        "basis": "", "package_size": None, "packages": None, "amount_edited": False, "food_edited": False, "uncertain": False, "optional": False,
        "recipe": None, "recipe_lines": [], "added_from": "typed", "added_by": "alice", "added_at": item["added_at"], "ticked_by": None, "ticked_at": None,
        "received_purchase_id": None, "received_by": None, "received_at": None, "received_amount": None, "received_unit": None}
    assert item["added_at"].endswith("+00:00")
    assert listed(mia) == listed(alice) == {"items": [item], "bought_items": [], "bought_items_truncated": False}
    ticked = done(tick(mia, item))
    assert (ticked["ticked_by"], ticked["added_by"], ticked["version"]) == ("mia", "alice", 2)
    renamed = done(change(mia, ticked, name="Cake"))
    assert (renamed["name"], renamed["ticked_by"], renamed["ticked_at"]) == ("Cake", "mia", ticked["ticked_at"])
    back = done(untick(alice, renamed))
    assert (back["ticked_by"], back["ticked_at"]) == (None, None) and listed(mia)["items"] == [back]
    assert done(remove(mia, back)) == {"id": item["id"], "deleted": True}
    assert listed(alice)["items"] == []


def test_an_item_shows_its_food_and_category(platform):
    alice = platform.register()
    plain = fixtures.food(alice, "Odd food")
    items = add(alice, {"name": "scallions for Friday", "food_id": SCALLIONS, "amount": "1.50", "unit": " lb "},
                {"name": "odd", "food_id": plain["id"], "unit": "tubs", "package_size": "2/4", "packages": 3}, {"name": "eggs", "amount": "3"})
    assert [(item["amount"], item["unit"], item["package_size"], item["packages"]) for item in items] == [
        ("3/2", "lb", None, None), (None, "tubs", "1/2", 3), ("3", None, None, None)]
    curated = done(alice.get(f"/api/catalog/foods/{SCALLIONS}"))
    assert items[0]["food"]["id"] == SCALLIONS and items[0]["food"]["name"] == curated["name"]
    assert items[0]["food"]["category"] == {"id": "category:produce", "name": "Produce"}
    assert items[1]["food"] == {"id": plain["id"], "name": "Odd food", "category": None}
    assert listed(alice)["items"] == items, "In the order sent"


def test_a_read_returns_open_items_and_the_latest_bought(platform):
    alice = platform.register()
    later = put(platform, "Later", added_at="2026-12-23T11:00:00+00:00")
    first = put(platform, "First", added_at="2026-12-23T08:00:00+00:00")
    ids = [put(platform, f"Bought {n}", **bought(platform, at=f"2026-12-22T{n // 60:02}:{n % 60:02}:00+00:00")) for n in range(100)]
    found = listed(alice)
    assert [item["id"] for item in found["items"]] == [first, later]
    assert [item["id"] for item in found["bought_items"]] == ids[::-1] and found["bought_items_truncated"] is False
    newest = put(platform, "Newest", **bought(platform))
    found = listed(alice)
    assert [item["id"] for item in found["bought_items"]] == [newest, *ids[:0:-1]] and found["bought_items_truncated"] is True


def test_only_a_change_of_what_to_buy_counts_as_edited(platform):
    alice = platform.register()
    [item] = add(alice, {"name": "Milk", "food_id": None, "amount": "2", "unit": "l"})
    item = done(tick(alice, item))
    item = done(change(alice, item, "rename", name="Oat milk"))
    assert item["amount_edited"] is False
    # Nothing really changes, so nobody else's version goes out of date.
    same = done(change(alice, item, "same", name="Oat milk", amount="2.0", unit="l", food_id=None))
    assert same == item and done(tick(alice, item, "again")) == item and done(change(alice, item, "nothing")) == item
    for number, fields in enumerate(({"amount": "3"}, {"unit": "bottle"}, {"food_id": SCALLIONS}, {"package_size": "1"},
                                     {"package_size": "1", "packages": 2})):
        [fresh] = add(alice, {"name": "Milk", "amount": "2", "unit": "l"}, key=f"add {number}")
        edited = done(change(alice, fresh, f"edit {number}", **fields))
        assert (edited["amount_edited"], edited["food_edited"], edited["version"]) == (True, "food_id" in fields, 2), fields
        assert done(change(alice, edited, f"rename {number}", name="M"))["amount_edited"] is True


def test_an_exact_amount_can_be_sent_back(platform):
    """A shortage that the app worked out can be longer than anything a person may type."""
    alice = platform.register()
    exact = f"{10**40 + 1}/{3 * 10**39}"
    put(platform, "Rice", amount=exact, unit="g")
    [item] = listed(alice)["items"]
    renamed = done(change(alice, item, "name", name="Brown rice"))
    sent = done(change(alice, renamed, "all", name="Rice", amount=exact, unit="g"))
    assert (sent["amount"], sent["amount_edited"], sent["version"]) == (exact, False, 3)
    refused(change(alice, sent, "other", amount=f"{10**40 + 3}/{3 * 10**39}"), 422, "invalid_request")
    refused(post(alice, {"name": "Rice", "amount": exact}, key="typed"), 422, "invalid_request")


def test_another_food_drops_what_was_said_of_the_old_one(platform):
    alice = platform.register()
    put(platform, "Onions", food_id=SCALLIONS, state="chopped", basis="400 g can")
    [item] = listed(alice)["items"]
    same = done(change(alice, item, "amount", amount="2", food_id=SCALLIONS))
    assert (same["state"], same["basis"]) == ("chopped", "400 g can")
    other = done(change(alice, same, "food", food_id="food:butter"))
    assert (other["food"]["id"], other["state"], other["basis"], other["amount"]) == ("food:butter", "", "", "2")
    assert done(change(alice, other, "none", food_id=None))["food"] is None


def test_two_items_for_one_food_keep_their_reasons(platform):
    alice = platform.register()
    soup, stew = fixtures.recipe(alice, "soup", {"title": "Soup", "ingredients": [{"text": "x"}]}), fixtures.recipe(alice, "stew")
    for recipe in (soup, stew):
        put(platform, "scallions, sliced", food_id=SCALLIONS, recipe_id=recipe["id"], revision_id=recipe["revision_id"],
            requirement_ids='[{"path":[],"ingredient_id":"i"}]')
    [typed] = add(alice, {"name": "Scallions", "food_id": SCALLIONS})
    items = listed(alice)["items"]
    assert {item["food"]["id"] for item in items} == {SCALLIONS}
    assert [item["recipe"] for item in items] == [
        {"id": soup["id"], "revision_id": soup["revision_id"], "title": "Soup"},
        {"id": stew["id"], "revision_id": stew["revision_id"], "title": stew["document"]["title"]}, None]
    done(remove(alice, items[0]))
    assert listed(alice)["items"] == [items[1], typed]


def test_an_item_keeps_why_it_was_added(platform):
    alice = platform.register()
    [item] = add(alice, "Milk")
    # A request can only name an offer of B11B, and no change can.
    refused(post(alice, {"name": "Tea", "added_from": "recipe"}, key="reason"), 422, "invalid_request")
    refused(change(alice, item, added_from="usual"), 422, "invalid_request")
    engine = platform.app.state.engine
    with read_transaction(engine) as c:
        actor = dict(c.exec_driver_sql("SELECT id,household_id FROM users").mappings().one())
    wanted = [{"name": "Tea", **dict.fromkeys(shopping.WANTED)}]
    before = rows(platform)
    with pytest.raises(HTTPException) as unknown, write_transaction(engine) as c:
        shopping.add(c, actor, wanted, "later", added_from="because")
    assert unknown.value.status_code == 422 and rows(platform) == before
    for reason in ("recipe", "ran_out", "buy_soon", "usual", "buy_too"):
        with write_transaction(engine) as c:
            shopping.add(c, actor, wanted, reason, added_from=reason)
    done(change(alice, done(tick(alice, item)), name="Oat milk"))
    assert [found["added_from"] for found in listed(alice)["items"]] == ["typed", "recipe", "ran_out", "buy_soon", "usual", "buy_too"]


# Two people


def test_two_people_tick_different_items_at_once(platform):
    alice = platform.register()
    mia = member(platform)
    milk, tea = add(alice, "Milk", "Tea")
    replies = fixtures.race_writes(platform.app.state.engine, lambda: tick(alice, milk), lambda: tick(mia, tea))
    assert [done(reply)["ticked_by"] for reply in replies] == ["alice", "mia"]
    assert [item["ticked_by"] for item in listed(alice)["items"]] == ["alice", "mia"]


def test_an_old_version_saves_nothing(platform):
    alice = platform.register()
    mia = member(platform)
    [read] = add(alice, {"name": "Milk", "amount": "1"})
    now = done(tick(mia, read))
    before = rows(platform)
    for number, late in enumerate((lambda key: change(alice, read, key, amount="2"), lambda key: tick(alice, read, key),
                                   lambda key: untick(alice, read, key), lambda key: remove(alice, read, key))):
        detail = refused(late(f"late {number}"), 409, "shopping_item_changed")
        assert detail["version"] == now["version"] == 2 and "Reload" in detail["message"]
    assert rows(platform) == before and listed(alice)["items"] == [now]


def test_one_of_two_changes_at_once_is_told(platform):
    alice = platform.register()
    mia = member(platform)
    [item] = add(alice, {"name": "Milk", "amount": "1"})
    replies = fixtures.race_writes(platform.app.state.engine, lambda: change(alice, item, amount="2"), lambda: change(mia, item, amount="3"))
    kept, lost = sorted(replies, key=lambda reply: reply.status_code)
    assert refused(lost, 409, "shopping_item_changed")["version"] == 2
    assert listed(alice)["items"] == [done(kept)]


def test_a_retry_returns_the_first_reply(platform):
    alice = platform.register()
    sent = [{"name": "Milk", "amount": "1"}, {"name": "Tea"}]
    first = done(post(alice, *sent), 201)
    [milk, tea] = first["items"]
    edited = done(change(alice, milk, amount="2"))
    ticked = done(tick(alice, edited))
    gone = done(remove(alice, ticked))
    assert done(post(alice, *sent), 201) == first
    assert done(change(alice, milk, amount="2")) == edited and done(tick(alice, edited)) == ticked
    assert done(remove(alice, ticked)) == gone
    assert listed(alice)["items"] == [tea]
    before = rows(platform)
    for other in (change(alice, tea, amount="2"), change(alice, milk, amount="3"), change(alice, edited, amount="2"),
                  tick(alice, tea), remove(alice, tea), untick(alice, tea, "tick"), post(alice, "Milk")):
        refused(other, 409, "key_reused")
    refused(tick(alice, milk, "gone"), 404, "not_found")
    assert rows(platform) == before


def test_two_devices_add_the_same_items_once(platform):
    alice = platform.register()
    phone = platform.login()
    replies = fixtures.race_writes(platform.app.state.engine, *(
        lambda client=client: post(client, "Milk", "Tea", "Rice") for client in (alice, phone)))
    first, second = (done(reply, 201)["items"] for reply in replies)
    assert first == second == listed(alice)["items"] and len(first) == 3


# Refusals


def test_an_invalid_request_changes_nothing(platform):
    alice = platform.register()
    [item] = add(alice, {"name": "Milk", "amount": "1", "unit": "l", "package_size": "1", "packages": 2})
    before = rows(platform)
    wrong = [{"name": " "}, {"name": "x" * 301}, {"name": None}, {"amount": "0"}, {"amount": "-1"}, {"amount": "two"}, {"amount": 2},
             {"amount": "1/0"}, {"unit": " "}, {"unit": "u" * 81}, {"packages": 0}, {"packages": 1000001}, {"ticked": True},
             {"food_id": ""}, {"version": 2}, {"packages": 2, "package_size": None}, {"package_size": "1", "unit": None}]
    for number, fields in enumerate(wrong):
        refused(post(alice, "Tea", {"name": "Eggs", **fields}, key=f"add {number}"), 422, "invalid_request")
        if "version" not in fields:
            refused(change(alice, item, f"change {number}", **fields), 422, "invalid_request")
    refused(change(alice, item, "unit gone", unit=None), 422, "invalid_request")
    refused(change(alice, item, "size gone", package_size=None), 422, "invalid_request")
    refused(post(alice, {"amount": "1"}, key="no name"), 422, "invalid_request")
    refused(post(alice, key="none"), 422, "invalid_request")
    refused(post(alice, *["Milk"] * 101, key="many"), 422, "invalid_request")
    for method, url, body in (("POST", ITEMS, {"items": [{"name": "Tea"}]}), ("PATCH", f"{ITEMS}/{item['id']}", {"version": 1, "name": "x"}),
                              ("POST", f"{ITEMS}/{item['id']}/tick", {"version": 1}), ("POST", f"{ITEMS}/{item['id']}/untick", {"version": 1}),
                              ("DELETE", f"{ITEMS}/{item['id']}", {"version": 1})):
        for key in ({}, {"operation_id": ""}, {"operation_id": "internal:x"}):
            refused(alice.request(method, url, json={**body, **key}), 422, "invalid_request")
        for version in (0, None):
            if "version" in body:
                refused(alice.request(method, url, json={**body, "operation_id": "v", "version": version}), 422, "invalid_request")
    assert rows(platform) == before
    assert len(add(alice, *["Milk"] * 100, key="most")) == 100


def test_only_the_household_reaches_the_list(platform):
    alice, bob, guest = platform.register(), platform.register("bob"), platform.client()
    own = fixtures.food(alice, "Secret truffle")
    [item] = add(alice, {"name": "Truffle", "food_id": own["id"]})
    before = rows(platform)

    def writes(client):
        return [change(client, item, name="x"), tick(client, item), untick(client, item), remove(client, item)]
    for response in [guest.get(URL), post(guest, "Milk"), *writes(guest)]:
        refused(response, 401, "sign_in_required")
    for response in writes(bob):
        assert refused(response, 404, "not_found").keys() == {"code", "message"}
    assert listed(bob) == {"items": [], "bought_items": [], "bought_items_truncated": False}
    for food in (own["id"], "food:missing"):
        refused(post(bob, "Milk", {"name": "Truffle", "food_id": food}), 404, "not_found")
    assert rows(platform) == before
    [milk] = add(bob, "Milk", key="mine")
    refused(change(bob, milk, food_id=own["id"]), 404, "not_found")
    assert listed(bob)["items"] == [milk] and listed(alice)["items"] == [item]


def test_a_bought_item_cannot_change(platform):
    alice = platform.register()
    put(platform, "Milk", **bought(platform, received_amount="2", received_unit="l"))
    [item] = listed(alice)["bought_items"]
    assert (item["received_by"], item["received_amount"], item["received_unit"], item["ticked_by"]) == ("alice", "2", "l", "alice")
    before = rows(platform)
    for response in (change(alice, item, name="Tea"), change(alice, item, "same", name="Milk"), tick(alice, item), untick(alice, item),
                     remove(alice, item)):
        refused(response, 409, "already_bought")
    refused(tick(alice, {**item, "version": 5}, "old"), 409, "shopping_item_changed")
    assert rows(platform) == before


def failing(instance, act):
    """Fail `act` at its first write, then its second and so on. Each time nothing may change. Returns how many it has."""
    before, failures, engine = rows(instance), 0, instance.app.state.engine
    while True:
        left = [failures]

        def fail(connection, cursor, statement, *_):
            if statement.lstrip().startswith(("INSERT", "UPDATE", "DELETE")):
                if not left[0]:
                    raise RuntimeError("fixture failure")
                left[0] -= 1
        event.listen(engine, "before_cursor_execute", fail)
        try:
            response = act()
        except RuntimeError:
            response = None
        finally:
            event.remove(engine, "before_cursor_execute", fail)
        if response is not None:
            assert response.is_success, response.text
            return failures
        assert rows(instance) == before, failures
        failures += 1


def test_a_failure_at_any_write_changes_nothing(platform):
    alice = platform.register()
    soup = fixtures.recipe(alice)

    def item():
        return listed(alice)["items"][0]
    # Two items with an event each, and the saved reply. Every other write is one row, its event and the reply.
    assert failing(platform, lambda: post(alice, "Milk", "Tea")) == 5
    assert [failing(platform, act) for act in (
        lambda: change(alice, item(), amount="2"), lambda: tick(alice, item()), lambda: untick(alice, item()),
        lambda: remove(alice, item()))] == [3, 3, 3, 3]
    put(platform, recipe_id=soup["id"], revision_id=soup["revision_id"], requirement_ids='[{"path":[],"ingredient_id":"i"}]')
    done(lifecycle(alice, soup["id"], "archive"))
    seen = purge_preview(alice, f"/api/recipes/{soup['id']}")
    assert failing(platform, lambda: lifecycle(alice, soup["id"], "purge", preview_digest=seen["preview_digest"])) > 5
    assert [found["recipe"] for found in listed(alice)["items"]] == [None, None]


# What the list leaves alone


def test_the_list_never_changes_stock(platform):
    alice = platform.register()
    fixtures.stock(alice, "food:butter", "500")

    def held():
        found = rows(platform)
        return {name: found[name] for name in ("stock_balances", "stock_changes", "stock_settings", "purchase_defaults")}
    before = held()
    [item] = add(alice, {"name": "Butter", "food_id": "food:butter", "amount": "250", "unit": "g", "package_size": "250", "packages": 1})
    item = done(change(alice, done(tick(alice, item)), amount="500"))
    done(remove(alice, done(untick(alice, item))))
    assert held() == before and before["stock_balances"]


def test_grocery_lists_are_left_alone(platform):
    kitchen = Splitting(platform)
    a, b = kitchen.named("Garden scallions", "Market scallions")
    soup = kitchen.cook("Soup", (a, "150"))
    groceries = kitchen.select(kitchen.shop(soup, kitchen.confirmed(soup)), purchase_amount="50")
    before = kitchen.dump()["grocery_lists"]
    [item] = add(kitchen.client, {"name": "Scallions", "food_id": a})
    done(tick(kitchen.client, item))
    assert kitchen.dump()["grocery_lists"] == before
    done(kitchen.client.post(f"/api/groceries/{groceries['id']}/receive", json={
        "operation_id": "receive", "version": groceries["version"], "lines": [{"id": only(groceries["lines"])["id"], "amount": "50"}]}))
    assert only(listed(kitchen.client)["items"])["received_at"] is None and kitchen.on_hand(a) == "50"


def test_each_write_records_one_observation(platform):
    alice = platform.register()
    capabilities = "food.choice", "purchase.size", "food.identity", "stock.tracking"

    def learned():
        return [done(alice.get(f"/api/learning/preferences?capability={name}")) for name in capabilities]
    before = learned()
    sent = [{"name": "Grandma's butter", "food_id": "food:butter", "amount": "250", "unit": "g", "package_size": "250", "packages": 1}, "Tea"]
    milk, _ = add(alice, *sent)
    done(post(alice, *sent), 201)
    edited = done(change(alice, milk, name="Butter", amount="500"))
    done(change(alice, milk, name="Butter", amount="500"))
    done(change(alice, edited, "same", amount="500"))
    ticked = done(tick(alice, edited))
    done(tick(alice, edited))
    unticked = done(untick(alice, ticked))
    done(remove(alice, unticked))
    done(remove(alice, unticked))
    with read_transaction(platform.app.state.engine) as c:
        found = [json.loads(text) for text, in c.exec_driver_sql("SELECT envelope FROM observations ORDER BY rowid")]
    assert [event["action"] for event in found] == ["shopping.item_" + what for what in (
        "added", "added", "changed", "ticked", "unticked", "removed")]
    assert {event["source"] for event in found if event["action"] != "shopping.item_added"} == {milk["id"]}
    assert json.loads(found[2]["result"]) == {"food_id": "food:butter", "amount": "500", "unit": "g", "package_size": "250",
                                              "packages": 1, "added_from": "typed"}
    assert found[2]["context"] == {"changed": '["name","amount"]'} and {event["choice"] for event in found} == {"deliberate"}
    # An event outlives the recipe an item came from, so it holds none of its words.
    assert "Grandma" not in json.dumps(found)
    assert learned() == before


# Removing a recipe


def test_removing_a_recipe_keeps_its_items(platform):
    alice = platform.register()
    soup, stew = fixtures.recipe(alice, "soup"), fixtures.recipe(alice, "stew")

    def link(made):
        return {"recipe_id": made["id"], "revision_id": made["revision_id"], "requirement_ids": '[{"path":[],"ingredient_id":"i"}]'}
    put(platform, "2 scallions, sliced", food_id=SCALLIONS, amount="2", **link(soup))
    put(platform, "Other", **link(stew))
    put(platform, "Bought", **link(soup), **bought(platform))
    first = listed(alice)
    ticked = done(tick(alice, first["items"][0]))
    done(lifecycle(alice, soup["id"], "archive"))
    seen = purge_preview(alice, f"/api/recipes/{soup['id']}")
    assert seen["shopping_item_count"] == 2 and seen["blocked_reason"] is None
    done(purge(alice, soup["id"]))
    after = listed(alice)
    assert after["items"] == [{**ticked, "recipe": None, "version": 3}, first["items"][1]]
    assert after["items"][0]["added_from"] == "recipe"
    assert after["bought_items"] == [{**first["bought_items"][0], "recipe": None, "version": 2}]
    refused(tick(alice, first["items"][0]), 410, "removed")
    pie = fixtures.recipe(alice, "pie")
    assert "shopping_item_count" not in done(alice.get(f"/api/recipes/{pie['id']}/dependencies"))
    with read_transaction(platform.app.state.engine) as c:
        assert c.exec_driver_sql("PRAGMA foreign_key_check").all() == []
        assert c.exec_driver_sql("SELECT count(*) FROM shopping_items WHERE requirement_ids IS NOT NULL").scalar_one() == 1


@pytest.mark.parametrize("change_list", ["added", "removed", "swapped"])
def test_an_item_changed_after_the_preview_stops_removal(platform, change_list):
    alice = platform.register()
    soup = fixtures.recipe(alice)
    link = {"recipe_id": soup["id"], "revision_id": soup["revision_id"], "requirement_ids": '[{"path":[],"ingredient_id":"i"}]'}
    put(platform, **link)
    done(lifecycle(alice, soup["id"], "archive"))
    seen = purge_preview(alice, f"/api/recipes/{soup['id']}")
    if change_list != "added":
        done(remove(alice, listed(alice)["items"][0]))
    if change_list != "removed":
        put(platform, "Tea", **link)
    before = rows(platform)
    refused(lifecycle(alice, soup["id"], "purge", preview_digest=seen["preview_digest"]), 409, "preview_changed")
    assert rows(platform) == before
    done(purge(alice, soup["id"], "again"))


# Food merges


@pytest.fixture
def kitchen(platform):
    made = Splitting(platform)
    made.instance = platform
    return made


@pytest.fixture
def pair(kitchen):
    return tuple(kitchen.named("Garden scallions", "Market scallions"))


def stored(kitchen):
    """The food each item is stored with, by its name."""
    return dict(kitchen.query("SELECT name,food_id FROM shopping_items"))


def shown(kitchen):
    found = listed(kitchen.client)
    return {item["name"]: item["food"]["id"] for item in [*found["items"], *found["bought_items"]]}


def test_a_merged_food_shows_as_the_food_in_use(kitchen, pair):
    a, b = pair
    first, _, _ = add(kitchen.client, {"name": "for me", "food_id": a}, {"name": "for you", "food_id": b}, {"name": "Milk", "food_id": None})
    before = kitchen.preview(a, b)
    row = only(category(before, "shopping_item")["rows"])
    assert (row["id"], row["name"], row["version"], row["group"], row["treatment"]) == (first["id"], "for me", 1, "editable", "resolve")
    assert row["uses"] == [{"field": "food_id", "wording": "for me", "id": a}]
    done(change(kitchen.client, first, name="for us"))
    assert kitchen.preview(a, b)["preview_digest"] != before["preview_digest"]
    kitchen.merge(a, b)
    item = listed(kitchen.client)["items"][0]
    assert item["food"] == {"id": b, "name": "Market scallions", "category": {"id": "category:produce", "name": "Produce"}}
    assert stored(kitchen) == {"for us": a, "for you": b, "Milk": None}


def test_saving_after_a_merge_keeps_the_stored_food(kitchen, pair):
    a, b = pair
    [item] = add(kitchen.client, {"name": "Scallions", "food_id": a})
    merged = kitchen.merge(a, b)
    item = done(change(kitchen.client, item, amount="2", food_id=b))
    assert (item["food"]["id"], stored(kitchen)) == (b, {"Scallions": a})
    item = done(change(kitchen.client, item, "retired", food_id=a))
    assert (item["version"], item["food"]["id"], stored(kitchen)) == (2, b, {"Scallions": a})
    add(kitchen.client, {"name": "New", "food_id": a}, key="new")
    assert stored(kitchen)["New"] == b, "A new item gets the food in use, as every new pick does"
    kitchen.part(merged)
    assert shown(kitchen) == {"Scallions": a, "New": b}


def test_ending_a_merge_gives_each_item_its_food(kitchen, pair):
    """An undo gives every item the food it was stored with. One that this no longer fits stops the undo."""
    a, b = pair
    soup, stew = kitchen.cook("Soup", (a, "100")), kitchen.cook("Stew", (b, "100"))
    put(kitchen.instance, "before", food_id=a, **needs(soup))
    merged = kitchen.merge(a, b)
    put(kitchen.instance, "typed since", food_id=b)
    put(kitchen.instance, "for the stew", food_id=b, **needs(stew))
    assert kitchen.undoable(merged)["separable"]
    late = put(kitchen.instance, "for the soup", food_id=b, **needs(soup))
    blocker = only(kitchen.blocked(merged, "shopping_item"))
    assert (blocker["ref"], blocker["name"], blocker["reason"]) == (late, "for the soup", food_merge_undo.MISFIT)
    late = next(item for item in listed(kitchen.client)["items"] if item["id"] == late)
    done(remove(kitchen.client, late))
    kitchen.part(merged)
    assert shown(kitchen) == stored(kitchen) == {"before": a, "typed since": b, "for the stew": b}


def test_a_split_asks_about_an_item_that_no_longer_fits(kitchen, pair):
    a, b = pair
    sauce = kitchen.recipe("Sauce", a, outputs=[{"label": "Sauce", "food_id": a, "yield": {"amount": "400", "unit": "g"}}])
    pasta = kitchen.recipe("Pasta", a, b, components=[use(sauce, "50", "g")])
    path = [pasta["document"]["components"][0]["id"]]
    inner = needs(sauce)["requirement_ids"].replace('"path": []', f'"path": {json.dumps(path)}')
    link = needs(pasta)
    merged = kitchen.merge(a, b)
    put(kitchen.instance, "garden", food_id=b, **link)
    put(kitchen.instance, "market", food_id=b, **needs(pasta, line=1))
    put(kitchen.instance, "both", food_id=b, **{**link, "requirement_ids": json.dumps(
        json.loads(link["requirement_ids"]) + json.loads(needs(pasta, line=1)["requirement_ids"]))})
    put(kitchen.instance, "in the sauce", food_id=b, **{**link, "requirement_ids": inner})
    put(kitchen.instance, "the sauce", food_id=b, **{**link, "requirement_ids": json.dumps([{"path": path}])})
    put(kitchen.instance, "unread", food_id=b, **{**link, "requirement_ids": '[{"path":[],"ingredient_id":"i"}]'})
    put(kitchen.instance, "typed", food_id=b)
    asked = {question["name"]: question for question in kitchen.questions(merged, "shopping_item")}
    assert {name: (question["foods"], question["proposed"], "covers_both" in question) for name, question in asked.items()} == {
        "garden": ([a], a, False), "both": ([a, b], None, True), "in the sauce": ([a], a, False), "the sauce": ([a], a, False)}
    assert asked["garden"]["line"] == "100 g Garden scallions"
    versions = {item["name"]: item["version"] for item in listed(kitchen.client)["items"]}
    kitchen.refused_split(merged, 422, "review_required")
    kitchen.split(merged, *({"id": question["id"], "food_id": a} for question in asked.values()))
    assert shown(kitchen) == stored(kitchen) == {
        "garden": a, "market": b, "both": a, "in the sauce": a, "the sauce": a, "unread": b, "typed": b}
    assert {item["name"]: item["version"] - versions[item["name"]] for item in listed(kitchen.client)["items"]} == {
        name: int(name in asked) for name in versions}


@pytest.mark.parametrize("picked", ["before the merge", "after the merge"])
def test_a_food_chosen_by_hand_stays_through_a_merge(kitchen, pair, picked):
    """The recipe asks for A, and someone wants B instead. A recipe's own pick of B would be asked about."""
    a, b = pair
    soup = kitchen.cook("Soup", (a, "100"))
    put(kitchen.instance, "for the soup", food_id="food:butter" if picked == "after the merge" else a, **needs(soup))
    [item] = listed(kitchen.client)["items"]
    if picked == "before the merge":
        item = done(change(kitchen.client, item, food_id=b))
    merged = kitchen.merge(a, b)
    if picked == "after the merge":
        item = done(change(kitchen.client, item, food_id=b))
    assert (item["food_edited"], item["amount_edited"], item["recipe"]["id"]) == (True, True, soup["id"])
    assert kitchen.undoable(merged)["separable"] and kitchen.questions(merged) == []
    kitchen.part(merged)
    assert listed(kitchen.client)["items"] == [item] and stored(kitchen) == {"for the soup": b}


def test_a_page_from_before_an_undo_cannot_change_the_food(kitchen, pair):
    """The page shows B, for an item that is A again. Sending what it shows must not make it B."""
    a, b = pair
    add(kitchen.client, {"name": "typed", "food_id": a}, {"name": "other", "food_id": b}, {"name": "Milk"})
    merged = kitchen.merge(a, b)
    typed, other, milk = listed(kitchen.client)["items"]
    kitchen.part(merged)
    assert refused(change(kitchen.client, typed, amount="2", food_id=b), 409, "shopping_item_changed")["version"] == 2
    assert stored(kitchen)["typed"] == a
    # What still shows the same can be saved as before.
    done(change(kitchen.client, other, "other", amount="2", food_id=b))
    done(change(kitchen.client, milk, "milk", amount="2"))


def test_a_bought_item_never_holds_up_a_merge(kitchen, pair):
    a, b = pair
    soup = kitchen.cook("Soup", (a, "100"))
    put(kitchen.instance, "early", food_id=a, **bought(kitchen.instance))
    row = only(category(kitchen.preview(a, b), "shopping_item")["rows"])
    assert (row["name"], row["group"], row["treatment"]) == ("early", "pinned", "resolve")
    merged = kitchen.merge(a, b)
    late = put(kitchen.instance, "late", food_id=b, **needs(soup), **bought(kitchen.instance))
    assert shown(kitchen) == {"early": b, "late": b}
    assert kitchen.undoable(merged)["separable"] and kitchen.questions(merged) == []
    # The same item asks as long as it is open.
    with write_transaction(kitchen.engine) as c:
        c.exec_driver_sql("UPDATE shopping_items SET received_at=NULL,received_by=NULL,received_purchase_id=NULL WHERE id=?", (late,))
    assert only(kitchen.questions(merged, "shopping_item"))["name"] == "late"
    with write_transaction(kitchen.engine) as c:
        c.exec_driver_sql("UPDATE shopping_items SET received_at='x',received_by=added_by,received_purchase_id='p' WHERE id=?", (late,))
    kitchen.part(merged)
    assert shown(kitchen) == stored(kitchen) == {"early": a, "late": b}


# The modules with records of a food that an undo and a split need not look at.
NOT_OPEN_WORK = {
    grocery_meals: "what a list was made for. The list itself is asked about",
    imports: "a draft is checked again when it is approved",
    conversion: "a draft is checked again when it is approved",
    prompt_exchange: "an answer is checked again when it is approved",
    food_resolution: "a proposal is checked again when it is approved",
    meal_completion: "a review follows its cook session",
    stock: "the journal of the merge covers it",
}


def test_every_table_that_names_a_food_is_followed(everything):
    """The persistence contract lists each table with a food, and P13A1b gives each a kind. This is the rest of the way.

    `everything` holds a record of each kind, so a module left out of the undo, or a kind that a split cannot
    write, fails here.
    """
    kitchen, a, _ = everything
    assert set(merge_preview.OWNERS) - set(food_merge_undo.OPEN_WORK) == NOT_OPEN_WORK.keys(), "Say why an undo can ignore it"
    with read_transaction(kitchen.engine) as c:
        found = {use.kind for module in food_merge_undo.OPEN_WORK for use in module.naming(c, kitchen.actor["household_id"], {a})
                 if use.group != IMMUTABLE}
    written = set(re.findall(r'case "(\w+)"', inspect.getsource(food_split._Split._assign)))
    assert found == written | {"cook_review"}, "`save_split` gives the answers about a cook review to `check_again`"


# Storage


def test_the_table_refuses_half_records(platform):
    alice = platform.register()
    soup, stew = fixtures.recipe(alice, "soup"), fixtures.recipe(alice, "stew")
    held = fixtures.stock(alice, "food:butter", "500")["id"]
    whole = bought(platform)
    link = {"recipe_id": soup["id"], "revision_id": soup["revision_id"], "requirement_ids": '[{"path":[],"ingredient_id":"i"}]'}
    wrong = [
        *({name: value} for name, value in link.items()), *({**link, name: None} for name in link), {**link, "requirement_ids": "[]"},
        {**link, "requirement_ids": '{"path":[]}'}, {"ticked_by": whole["ticked_by"]}, {"ticked_at": whole["ticked_at"]},
        *({name: whole[name]} for name in ("received_purchase_id", "received_by", "received_at")),
        *({**whole, name: None} for name in ("received_purchase_id", "received_by", "received_at")),
        {"received_amount": "1"}, {"received_unit": "g"}, {**whole, "received_unit": "g"}, {"stock_change_id": held},
        {**whole, "stock_change_id": "missing"}, {"packages": 1}, {"packages": 0, "package_size": "1"}, {"version": 0}, {"name": " "},
        {"added_from": None}, {"food_id": "food:missing"}, {"added_by": "nobody"}, {"household_id": "nobody"}, {"uncertain": 2},
        {"optional": 2}, {"amount_edited": 2}, {"food_edited": 2}, {"recipe_id": "missing", **{name: link[name] for name in ("revision_id", "requirement_ids")}}]
    for columns in wrong:
        with pytest.raises(IntegrityError):
            put(platform, **columns)
    assert listed(alice) == {"items": [], "bought_items": [], "bought_items_truncated": False}
    for recipe in (link, link, {**link, "recipe_id": stew["id"], "revision_id": stew["revision_id"]}):
        put(platform, food_id=SCALLIONS, amount="2", unit="g", **recipe)
    for _ in range(2):
        put(platform, food_id="food:butter", **{**whole, "stock_change_id": held, "received_amount": "250", "received_unit": "g"})
    put(platform, **{**whole, "ticked_by": None, "ticked_at": None})
    put(platform, unit="g", package_size="250")
    put(platform, **{**whole, "received_amount": "3"})
    found = listed(alice)
    assert (len(found["items"]), len(found["bought_items"])) == (4, 4)


def test_items_survive_restart_and_restore(tmp_path):
    path, target = tmp_path / "platform.sqlite", tmp_path / "restored" / "platform.sqlite"
    typed = {"name": "Butter", "food_id": "food:butter", "amount": "1/3", "unit": "kg", "package_size": "250", "packages": 2}
    with fixtures.installation(path) as instance:
        alice = instance.register()
        soup = fixtures.recipe(alice)
        held = fixtures.stock(alice, "food:butter", "500")["id"]
        first, tea = add(alice, typed, "Tea")
        ticked = done(tick(alice, tea))
        put(instance, "sliced", state="sliced", basis="400 g can", uncertain=1, optional=1, recipe_id=soup["id"],
            revision_id=soup["revision_id"], requirement_ids='[{"path":[],"ingredient_id":"i"}]')
        put(instance, "Bought", food_id="food:butter", **bought(instance, received_amount="500", received_unit="g", stock_change_id=held))
        before, saved = listed(alice), rows(instance, "sessions")
        assert {name: before["items"][1][name] for name in typed if name != "food_id"} == {
            name: value for name, value in typed.items() if name != "food_id"} and before["items"][1]["food"]["id"] == "food:butter"
        assert before["items"][1:] == [first, ticked] and before["items"][0]["recipe"]["id"] == soup["id"]
    with fixtures.installation(path) as instance:
        assert listed(instance.login()) == before and rows(instance, "sessions") == saved
    manifest, _ = fixtures.restore_backup(path, target)
    assert manifest["table_counts"]["shopping_items"] == 4
    with fixtures.installation(target) as instance:
        alice = instance.login()
        assert listed(alice) == before and rows(instance, "sessions") == saved
        assert done(post(alice, typed, "Tea"), 201)["items"] == [first, tea], "A retry still finds its reply"
        done(remove(alice, ticked))
