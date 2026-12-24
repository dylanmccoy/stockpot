"""B08: stock levels in one tap, a reason only when the cook has one, and how full a counted balance is.

In the tests of merged foods, A merges into B. A had 1,000 g and 750 g were used. B had 600 g.
"""
import json

import pytest
from sqlalchemy import event

from tests.platform_fixtures import (discard_success, dish_of, fail_after_write, installation, platform, race_writes,
                                     redirect, restore_backup)
from tests.test_platform_p13a1a import only
from tests.test_platform_p13b2 import Kitchen as Splitting

SALT, FLOUR = "food:salt", "food:flour"
ON_HAND = ("half", "available", "full")
LEVELS = ("out", "low", *ON_HAND)
WORDS = [*LEVELS, "unknown"]


class Kitchen(Splitting):
    """The foods, merges and splits of P13B2, with levels. Salt is tracked by presence and flour is counted."""

    def tap(self, food, action, **changes):
        """One change as a screen sends it, against the balance as it is now and without a reason."""
        food_shown = only(self.listed(changes.pop("live", food)))
        unit = "presence" if food_shown["mode"] == "presence" else "g"
        version = next((row["version"] for row in food_shown["balances"] if row["unit"] == unit), 0)
        body = {"operation_id": next(self.keys), "food_id": food, "action": action, "version": version, "unit": unit, **changes}
        return self.client.post("/api/stock/change", json=body)

    def do(self, food, action, **changes):
        response = self.tap(food, action, **changes)
        assert response.status_code == 200, response.text
        return response.json()

    def set(self, word, food=SALT):
        return self.do(food, "recalibrate", presence=word)

    def count(self, food, amount):
        return self.do(food, "recalibrate", amount=amount)

    def reverse(self, food, change, **changes):
        return self.do(food, "reverse", reverse_id=change["id"], **changes)

    def word(self, food=SALT):
        return self.on_hand(food, "presence")

    def level(self, food, unit="g"):
        return self.held(food, unit)["level"]

    def changes(self, food):
        """The stock history of a food, latest first."""
        return self.get(f"/stock/history/{food}")["changes"]

    def refused_change(self, status, food, action, **changes):
        """This change is refused and nothing at all is saved. Returns the reason."""
        body = {"operation_id": next(self.keys), "food_id": food, "action": action, "version": 0, **changes}
        before = self.dump()
        response = self.client.post("/api/stock/change", json=body)
        assert response.status_code == status, response.text
        assert self.dump() == before
        return response.json()["detail"]

    def observed(self):
        found = self.query("SELECT envelope FROM observations ORDER BY rowid")
        return [each for each in (json.loads(row[0]) for row in found) if each["action"].startswith("stock.")]


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


@pytest.fixture
def pair(kitchen):
    return tuple(kitchen.named("Garden scallions", "Market scallions"))


@pytest.fixture
def herbs(kitchen):
    found = kitchen.food("Garden dill"), kitchen.food("Market dill")
    for food in found:
        kitchen.track(food, "presence")
    return found


def use_most(kitchen, pair, last="b"):
    """The two balances, with either food counted last."""
    a, b = pair
    if last == "a":
        kitchen.count(b, "600")
    kitchen.count(a, "1000")
    kitchen.do(a, "remove", amount="750")
    if last == "b":
        kitchen.count(b, "600")


# Levels in words


@pytest.mark.parametrize("word", WORDS)
def test_each_level_saves_and_reads_back(kitchen, word):
    saved = kitchen.set(word)
    assert (saved["value"], saved["alternatives"]) == (word, WORDS)
    shown = only(kitchen.listed(SALT))
    assert (only(shown["balances"])["value"], shown["states"]) == (word, [word])
    observed = only(kitchen.observed())
    assert (observed["action"], observed["alternatives"]) == ("stock.recalibrate", WORDS)


def test_the_available_view_lists_half_and_full(kitchen):
    views = ("available", "low", "out", "unknown")
    for word in LEVELS:
        kitchen.set(word)
        found = [view for view in views if kitchen.listed(SALT, view)]
        assert found == {"out": ["out"], "low": ["available", "low"]}.get(word, ["available"])
        assert only(kitchen.listed(SALT))["states"] == [word]
    assert kitchen.client.get("/api/stock?view=half").status_code == 422


@pytest.mark.parametrize("amount", [{"value": "5", "unit": "g"}, {"kind": "to_taste"}])
def test_half_and_full_plan_like_available(kitchen, amount):
    made = kitchen.recipe("Soup", {"food": "Salt", "food_id": SALT, "amount": amount})
    checks, totals = {}, {}
    for word in ON_HAND:
        kitchen.set(word)
        check = kitchen.checked(made)["stock_check"]
        row = only(check["rows"])
        assert row["status"] == "available"
        assert only(row.pop("stock_detail"))["value"] == word
        checks[word] = check
        shown = kitchen.client.post("/api/meals/preview", json={"multiplier": "1", "dishes": [dish_of(made, id="soup")]}).json()
        assert only(only(shown["plan"]["rows"]).pop("stock_detail"))["value"] == word
        assert all(need["status"] == "available" for need in shown["plan"]["needs"])
        totals[word] = {name: value for name, value in shown.items() if name != "preview_digest"}
    assert checks["half"] == checks["full"] == checks["available"]
    assert totals["half"] == totals["full"] == totals["available"]
    # They are not simply ignored.
    kitchen.set("low")
    assert only(kitchen.checked(made)["stock_check"]["rows"])["status"] == "low"


@pytest.mark.parametrize("before", [None, *WORDS])
def test_adding_at_every_level(kitchen, before):
    if before:
        kitchen.set(before)
    added = kitchen.do(SALT, "add")
    assert added["value"] == ("full" if before == "full" else "available")
    entry = kitchen.changes(SALT)[0]
    assert (entry["before_value"], entry["after_value"]) == (before or "unknown", added["value"])
    kitchen.reverse(SALT, added)
    assert kitchen.word() == (before or "unknown")


def test_receiving_keeps_full_and_makes_half_plenty(kitchen):
    for before, after in (("full", "full"), ("half", "available")):
        kitchen.set("out")
        made = kitchen.recipe("Soup " + before, {"food": "Salt", "food_id": SALT, "amount": {"kind": "to_taste"}})
        plan = kitchen.confirmed(made)
        shopping = kitchen.send(f"/recipes/{made['id']}/cooking-plan/groceries", {"version": plan["version"]})
        shopping = kitchen.select(shopping)
        # Someone looked at the shelf while the other was at the shop.
        kitchen.set(before)
        kitchen.send(f"/groceries/{shopping['id']}/receive", {
            "version": shopping["version"], "lines": [{"id": only(shopping["lines"])["id"]}]})
        assert kitchen.word() == after
        assert kitchen.changes(SALT)[0]["reason"].startswith("Received purchase")


@pytest.mark.parametrize(("ours", "theirs", "together"), [
    ("half", "full", "full"), ("full", "half", "full"), ("half", "available", "available"), ("available", "full", "full"),
    ("half", "half", "half"), ("low", "low", "low"), ("low", "full", None), ("half", "out", None), ("unknown", "half", None)])
def test_words_after_a_merge_and_its_undo(kitchen, herbs, ours, theirs, together):
    a, b = herbs
    kitchen.set(ours, a)
    kitchen.set(theirs, b)
    bucket = only(kitchen.preview(a, b)["buckets"])
    assert (bucket["total"], bucket["needs_count"]) == (together, together is None)
    merged = kitchen.merge(a, b)
    assert (kitchen.word(b), bool(kitchen.held(b, "presence")["stale"])) == (together or "unknown", together is None)
    kitchen.part(merged)
    assert (kitchen.word(a), kitchen.word(b)) == (ours, theirs)
    assert not kitchen.held(a, "presence")["stale"] and not kitchen.held(b, "presence")["stale"]


def test_foods_that_only_read_as_one_use_the_same_rule(kitchen, herbs):
    """A redirect without a move of stock, as P13A2a allows."""
    a, b = herbs
    kitchen.set("half", a)
    kitchen.set("full", b)
    redirect(kitchen.engine, kitchen.actor["household_id"], a, b)
    assert (kitchen.word(b), kitchen.held(b, "presence")["stale"]) == ("full", 0)
    added = kitchen.do(b, "add")
    assert (kitchen.stored(a, "presence"), kitchen.stored(b, "presence")) == ("full", "full")
    kitchen.reverse(b, added)
    assert kitchen.word(b) == "full"


@pytest.mark.parametrize("word", WORDS)
def test_a_split_takes_every_word(kitchen, herbs, word):
    a, b = herbs
    kitchen.set("half", a)
    kitchen.set("full", b)
    merged = kitchen.merge(a, b)
    kitchen.set("low", b)
    kitchen.split(merged, kitchen.shares(merged, word, "full", unit="presence"))
    assert (kitchen.word(a), kitchen.word(b)) == (word, "full")


# Reasons


def test_history_says_what_happened_without_a_reason(kitchen):
    for word in WORDS:
        kitchen.set(word)
    added = kitchen.do(SALT, "add")
    kitchen.reverse(SALT, added)
    kitchen.do(SALT, "remove")
    assert [each["reason"] for each in reversed(kitchen.changes(SALT))] == [
        "Set to Out", "Set to A little", "Set to Half", "Set to Plenty", "Set to Full", "Set to Unknown",
        "Added", "Undone", "Removed"]
    kitchen.count(FLOUR, "600")
    kitchen.do(FLOUR, "add", amount="100")
    used = kitchen.do(FLOUR, "remove", amount="50")
    kitchen.reverse(FLOUR, used)
    assert [each["reason"] for each in reversed(kitchen.changes(FLOUR))] == ["Counted", "Added", "Removed", "Undone"]


def test_blank_reasons_count_as_none(kitchen):
    for reason, saved in ((None, "Set to Half"), ("", "Set to Half"), ("  \t", "Set to Half"), (" Shelf check ", " Shelf check ")):
        kitchen.do(SALT, "recalibrate", presence="half", reason=reason)
        assert kitchen.changes(SALT)[0]["reason"] == saved


def test_undo_returns_the_level_once(kitchen):
    kitchen.set("half")
    changed = kitchen.set("full")
    kitchen.reverse(SALT, changed)
    assert kitchen.word() == "half"
    before = kitchen.dump()
    again = kitchen.tap(SALT, "reverse", reverse_id=changed["id"])
    assert (again.status_code, again.json()["detail"]["code"]) == (409, "blocked")
    assert kitchen.dump() == before


def test_a_refused_undo_changes_nothing(kitchen):
    first = kitchen.set("half")
    kitchen.set("full")
    used = kitchen.count(FLOUR, "600"), kitchen.do(FLOUR, "remove", amount="100")
    kitchen.count(FLOUR, "450")
    before = kitchen.dump()
    for food, change in ((SALT, first), (FLOUR, used[1])):
        response = kitchen.tap(food, "reverse", reverse_id=change["id"])
        assert response.status_code == 409 and "present-day" in response.text
    assert kitchen.dump() == before


# A counted food


def test_a_counted_food_refuses_a_level(kitchen):
    added = kitchen.count(FLOUR, "600")
    for action in ("recalibrate", "add", "remove"):
        for amount in (None, "5"):
            for word in WORDS:
                detail = kitchen.refused_change(422, FLOUR, action, version=1, presence=word, amount=amount)
                assert detail["message"] == "Quantity cannot include a presence state"
    kitchen.refused_change(422, FLOUR, "reverse", version=1, presence="half", reverse_id=added["id"])


def test_level_at_zero_and_after(kitchen):
    kitchen.count(FLOUR, "0")
    shown = only(kitchen.listed(FLOUR))
    assert (only(shown["balances"])["value"], shown["states"], kitchen.level(FLOUR)) == ("0", ["out"], 0)
    kitchen.count(FLOUR, "1000")
    kitchen.do(FLOUR, "remove", amount="1000")
    assert kitchen.level(FLOUR) == 0
    kitchen.do(FLOUR, "add", amount="400")
    assert kitchen.level(FLOUR) == 1
    kitchen.do(FLOUR, "remove", amount="100")
    assert kitchen.level(FLOUR) == 0.75


def test_level_follows_use_purchase_and_undo(kitchen):
    kitchen.count(FLOUR, "1000")
    kitchen.do(FLOUR, "remove", amount="750")
    assert kitchen.level(FLOUR) == 0.25
    bought = kitchen.do(FLOUR, "add", amount="1000")
    assert kitchen.level(FLOUR) == 1
    kitchen.reverse(FLOUR, bought)
    assert kitchen.level(FLOUR) == 0.25


def test_which_balances_have_a_level(kitchen):
    kitchen.set("half")
    kitchen.count(FLOUR, "3")
    kitchen.do(FLOUR, "remove", amount="1")
    kitchen.do(FLOUR, "recalibrate", amount="2", unit="bag", version=0)
    kitchen.do(FLOUR, "remove", amount="1", unit="bag", version=1)
    assert kitchen.held(SALT, "presence")["level"] is None
    # A plain number for each balance of its own, as exact as JSON allows.
    assert (kitchen.level(FLOUR), kitchen.level(FLOUR, "bag")) == (2 / 3, 0.5)
    kitchen.track(FLOUR, "presence")
    kitchen.track(FLOUR, "quantity")
    assert [each["level"] for each in only(kitchen.listed(FLOUR))["balances"]] == [None, None]
    # Another way of tracking is not running out, so the highest of 3 g stays.
    kitchen.count(FLOUR, "2")
    assert (kitchen.level(FLOUR), kitchen.level(FLOUR, "bag")) == (2 / 3, None)
    # Nothing else in the reply speaks of a level, and nor does a saved change.
    assert "level" not in only(kitchen.listed(FLOUR))
    assert "level" not in kitchen.do(FLOUR, "add", amount="1")


def test_a_lower_count_keeps_the_highest(kitchen):
    kitchen.count(FLOUR, "1000")
    lower = kitchen.count(FLOUR, "200")
    assert kitchen.level(FLOUR) == 0.2
    kitchen.reverse(FLOUR, lower)
    assert kitchen.level(FLOUR) == 1
    kitchen.do(FLOUR, "remove", amount="750")
    counted = kitchen.count(FLOUR, "500")
    assert kitchen.level(FLOUR) == 0.5
    kitchen.reverse(FLOUR, counted)
    assert (kitchen.on_hand(FLOUR), kitchen.level(FLOUR)) == ("250", 0.25)


def test_a_higher_count_becomes_the_highest(kitchen):
    kitchen.count(FLOUR, "200")
    kitchen.count(FLOUR, "1000")
    assert kitchen.level(FLOUR) == 1
    kitchen.do(FLOUR, "remove", amount="500")
    assert kitchen.level(FLOUR) == 0.5


def test_an_undone_count_is_not_the_highest(kitchen):
    kitchen.count(FLOUR, "200")
    kitchen.reverse(FLOUR, kitchen.count(FLOUR, "1000"))
    assert kitchen.level(FLOUR) == 1


@pytest.mark.parametrize("emptied", ["remove", "recalibrate"])
def test_a_count_after_nothing_was_left_starts_again(kitchen, emptied):
    kitchen.count(FLOUR, "1000")
    kitchen.do(FLOUR, emptied, amount={"remove": "1000", "recalibrate": "0"}[emptied])
    assert kitchen.level(FLOUR) == 0
    kitchen.count(FLOUR, "100")
    assert kitchen.level(FLOUR) == 1


def test_a_first_count_is_compared_with_the_package(kitchen):
    kitchen.count(FLOUR, "250")
    assert kitchen.level(FLOUR) == 1
    kitchen.default(FLOUR, "500")
    assert kitchen.level(FLOUR) == 0.5
    kitchen.count(FLOUR, "0")
    kitchen.count(FLOUR, "100")
    assert kitchen.level(FLOUR) == 0.2


def test_a_new_package_size_counts_at_once(kitchen):
    kitchen.default(FLOUR, "500")
    kitchen.count(FLOUR, "250")
    kitchen.default(FLOUR, "1", "kg", version=1)
    assert kitchen.level(FLOUR) == 0.25
    kitchen.default(FLOUR, "200", version=2)
    assert kitchen.level(FLOUR) == 1


def test_an_addition_before_the_first_count(kitchen):
    kitchen.do(FLOUR, "add", amount="400")
    counted = kitchen.count(FLOUR, "300")
    assert kitchen.level(FLOUR) == 0.75
    kitchen.default(FLOUR, "500")
    assert kitchen.level(FLOUR) == 0.6
    # An addition alone is not compared with the package.
    kitchen.reverse(FLOUR, counted)
    assert kitchen.level(FLOUR) == 1


def test_only_a_package_of_the_same_kind_is_compared(kitchen):
    kitchen.default(FLOUR, "500", state="sifted")
    kitchen.default(FLOUR, "500", basis="edible")
    kitchen.default(FLOUR, "8", "bag")
    kitchen.default(SALT, "500")
    kitchen.count(FLOUR, "250")
    assert kitchen.level(FLOUR) == 1
    kitchen.do(FLOUR, "recalibrate", amount="2", unit="bag", version=0)
    assert kitchen.level(FLOUR, "bag") == 0.25


def test_a_package_check_of_a_new_food_is_that_part(kitchen):
    kitchen.default(FLOUR, "500")
    kitchen.send("/stock/recalibrate-package", {"food_id": FLOUR, "unit": "g", "fraction": "1/2", "version": 0})
    assert (kitchen.on_hand(FLOUR), kitchen.level(FLOUR)) == ("250", 0.5)


def test_an_undone_addition_is_not_the_highest(kitchen):
    kitchen.count(FLOUR, "100")
    added = kitchen.do(FLOUR, "add", amount="500")
    kitchen.do(FLOUR, "remove", amount="50")
    kitchen.reverse(FLOUR, added)
    assert (kitchen.on_hand(FLOUR), kitchen.level(FLOUR)) == ("50", 0.5)


# Merged foods


@pytest.mark.parametrize("last", ["a", "b"])
def test_level_of_merged_foods(kitchen, pair, last):
    a, b = pair
    use_most(kitchen, pair, last)
    merged = kitchen.merge(a, b)
    assert (kitchen.on_hand(b), kitchen.level(b)) == ("850", 0.53125)
    bought = kitchen.do(b, "add", amount="1000")
    assert kitchen.level(b) == 1
    kitchen.reverse(b, bought)
    assert kitchen.level(b) == 0.53125
    kitchen.part(merged)
    assert (kitchen.level(a), kitchen.level(b)) == (0.25, 1)
    # And again, so that the first merge leaves no trace in the second.
    kitchen.merge(a, b)
    assert kitchen.level(b) == 0.53125


def test_a_count_after_a_merge_keeps_the_highest(kitchen, pair):
    a, b = pair
    use_most(kitchen, pair)
    kitchen.merge(a, b)
    counted = kitchen.count(b, "400")
    assert kitchen.level(b) == 0.25
    kitchen.reverse(b, counted)
    assert kitchen.level(b) == 0.53125


@pytest.mark.parametrize("onward", [False, True])
@pytest.mark.parametrize("lower", ["recalibrate", "remove"])
def test_a_merged_food_that_never_ran_out_does_not_start_again(kitchen, pair, lower, onward):
    a, b = pair
    kitchen.count(a, "250")
    kitchen.count(b, "600")
    merged = kitchen.merge(a, b)
    # Less than A brought is left, but not nothing.
    kitchen.do(b, lower, amount={"recalibrate": "200", "remove": "650"}[lower])
    if onward:
        # Moving on to a third food and back is not running out either.
        c = kitchen.food("Spring onions")
        kitchen.count(c, "400")
        kitchen.part(kitchen.merge(b, c))
    kitchen.do(b, "add", amount="300")
    kitchen.split(merged, kitchen.shares(merged, "250", "250"))
    assert (kitchen.level(a), kitchen.level(b)) == (1, 250 / 600)


def test_package_sizes_of_merged_foods(kitchen, pair):
    a, b = pair
    kitchen.default(a, "500")
    kitchen.count(a, "250")
    kitchen.count(b, "600")
    assert (kitchen.level(a), kitchen.level(b)) == (0.5, 1)
    kitchen.merge(a, b)
    assert kitchen.level(b) == 850 / 1100
    # The size of the merged food counts for the survivor, which has none.
    kitchen.count(b, "0")
    kitchen.count(b, "100")
    assert kitchen.level(b) == 0.2


def test_only_the_first_count_is_compared_with_the_package(kitchen, pair):
    a, b = pair
    kitchen.default(b, "500")
    kitchen.count(b, "600")
    kitchen.count(a, "600")
    merged = kitchen.merge(a, b)
    kitchen.do(b, "remove", amount="600")
    # B keeps 200 g of the highest, which is less than its package.
    kitchen.split(merged, kitchen.shares(merged, "500", "100"))
    assert kitchen.level(b) == 0.5
    kitchen.count(b, "110")
    assert kitchen.level(b) == 0.55


def test_a_merge_leaves_one_package_size_for_both_foods(kitchen, pair):
    a, b = pair
    kitchen.default(b, "1000")
    kitchen.count(a, "250")
    kitchen.count(b, "500")
    merged = kitchen.merge(a, b)
    # 250 g and 500 g, each of 1,000 g.
    assert kitchen.level(b) == 0.375
    kitchen.part(merged)
    assert (kitchen.level(a), kitchen.level(b)) == (1, 0.5)


@pytest.mark.parametrize("estimated", [False, True])
@pytest.mark.parametrize(("shares", "levels"), [
    (("250", "300"), (0.25, 0.5)), (("100", "450"), (0.34375, 0.34375)), (("0", "550"), (0, 0.34375))])
def test_level_after_a_split(kitchen, pair, shares, levels, estimated):
    a, b = pair
    use_most(kitchen, pair)
    merged = kitchen.merge(a, b)
    kitchen.do(b, "remove", amount="300", estimated=estimated)
    assert kitchen.level(b) == 0.34375
    kitchen.split(merged, kitchen.shares(merged, *shares))
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == shares
    assert (kitchen.level(a), kitchen.level(b)) == levels


def test_level_of_foods_merged_twice(kitchen):
    a, b, c = kitchen.named("Garden scallions", "Market scallions", "Spring onions")
    use_most(kitchen, (a, b))
    kitchen.count(c, "400")
    kitchen.merge(a, b)
    later = kitchen.merge(b, c)
    assert (kitchen.on_hand(c), kitchen.level(c)) == ("1250", 0.625)
    kitchen.part(later)
    assert (kitchen.level(b), kitchen.level(c)) == (0.53125, 1)


@pytest.mark.parametrize(("most", "level"), [("100", 0.25), ("600", 0.171875)])
def test_an_undo_after_the_merge_brings_the_amount_to_the_survivor(kitchen, pair, most, level):
    a, b = pair
    kitchen.count(b, most)
    if most != "100":
        kitchen.do(b, "remove", amount="500")
    kitchen.count(a, "1000")
    used = kitchen.do(a, "remove", amount="1000")
    # Nothing is left to move, so the merge has no entry of its own.
    kitchen.merge(a, b)
    kitchen.reverse(b, used)
    assert kitchen.on_hand(b) == "1100"
    kitchen.do(b, "remove", amount="825")
    assert (kitchen.on_hand(b), kitchen.level(b)) == ("275", level)


def test_reading_levels_is_one_read(kitchen):
    def read():
        statements = []

        def note(connection, cursor, statement, parameters, context, executemany):
            statements.append(statement)

        event.listen(kitchen.engine, "before_cursor_execute", note)
        try:
            kitchen.get("/stock", view="available")
        finally:
            event.remove(kitchen.engine, "before_cursor_execute", note)
        return statements

    foods = kitchen.named(*(f"Food {number}" for number in range(30)))
    for food in foods[:2]:
        kitchen.default(food, "200")
        kitchen.count(food, "100")
    few = read()
    for food in foods[2:]:
        kitchen.default(food, "200")
        kitchen.count(food, "100")
        kitchen.do(food, "remove", amount="50")
    before = kitchen.dump()
    many = read()
    assert len(many) == len(few)
    assert not [each for each in many if each.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))]
    assert kitchen.dump() == before
    assert "level" not in {row[1] for row in kitchen.query("PRAGMA table_info(stock_balances)")}


# Shared rules


def test_stock_needs_a_sign_in(platform):
    out = platform.client()
    assert out.get("/api/stock").status_code == 401
    assert out.get("/api/stock/history/" + SALT).status_code == 401
    assert out.post("/api/stock/change", json={"operation_id": "x", "food_id": SALT, "action": "recalibrate",
                                               "version": 0, "presence": "half"}).status_code == 401


def test_another_household_is_not_seen(platform, kitchen):
    other = Kitchen(platform, "bob")
    theirs = other.food("Bob's salt")
    kept = other.set("half")
    kitchen.refused_change(404, theirs, "recalibrate", presence="half")
    kitchen.refused_change(404, SALT, "reverse", reverse_id=kept["id"])
    kitchen.count(FLOUR, "1000")
    kitchen.do(FLOUR, "remove", amount="750")
    other.count(FLOUR, "5000")
    other.do(FLOUR, "remove", amount="500")
    assert (kitchen.level(FLOUR), other.level(FLOUR)) == (0.25, 0.9)


@pytest.mark.parametrize("change", [
    {"presence": "plenty"}, {"presence": "Half"}, {}, {"presence": "half", "amount": "1"}, {"presence": "half", "reason": "x" * 501}])
def test_invalid_changes_save_nothing(kitchen, change):
    kitchen.refused_change(422, SALT, "recalibrate", **change)


def test_an_old_version_is_refused(kitchen):
    kitchen.set("half")
    detail = kitchen.refused_change(409, SALT, "recalibrate", presence="full")
    assert (detail["code"], detail["version"]) == ("stock_changed", 1)


def test_a_retry_without_a_reason(kitchen):
    body = {"operation_id": "tap", "food_id": SALT, "action": "recalibrate", "version": 0, "presence": "half"}

    def send(**changes):
        return kitchen.client.post("/api/stock/change", json={**body, **changes})

    discard_success(send)
    first = kitchen.changes(SALT)[0]
    kitchen.set("full")
    before = kitchen.dump()
    again = send()
    assert (again.status_code, again.json()["id"], again.json()["value"]) == (200, first["id"], "half")
    for changes in ({"presence": "low"}, {"reason": "Shelf check"}):
        refused = send(**changes)
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "key_reused")
    assert kitchen.dump() == before


def test_two_devices_save_one_change(platform, kitchen):
    body = {"operation_id": "tap", "food_id": SALT, "action": "recalibrate", "version": 0, "presence": "half"}
    clients = kitchen.client, platform.login("alice")
    left, right = race_writes(kitchen.engine, *(
        lambda client=client: client.post("/api/stock/change", json=body) for client in clients))
    assert left.status_code == right.status_code == 200 and left.json() == right.json()
    assert len(kitchen.changes(SALT)) == len(kitchen.observed()) == 1


def test_a_failed_change_leaves_nothing(kitchen):
    kitchen.set("half")
    before = kitchen.dump()
    with fail_after_write(kitchen.engine), pytest.raises(Exception, match="fixture failure"):
        kitchen.set("full")
    assert kitchen.dump() == before


def test_one_observation_for_each_change(kitchen):
    for number, change in enumerate(({"action": "recalibrate", "presence": "half"}, {"action": "add"}, {"action": "remove"})):
        body = {"operation_id": f"tap-{number}", "food_id": SALT, "version": number, **change}
        replies = [kitchen.client.post("/api/stock/change", json=body).json() for _ in range(2)]
        assert replies[0] == replies[1]
    undo = {"operation_id": "undo", "food_id": SALT, "version": 3, "action": "reverse", "reverse_id": replies[0]["id"], "unit": "presence"}
    replies = [kitchen.client.post("/api/stock/change", json=undo) for _ in range(2)]
    assert [reply.status_code for reply in replies] == [200, 200] and replies[0].json() == replies[1].json()
    assert [each["action"] for each in kitchen.observed()] == ["stock.recalibrate", "stock.add", "stock.remove", "stock.reverse"]


def test_levels_survive_a_restart_and_a_restore(tmp_path):
    source, target = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(source) as instance:
        kitchen = Kitchen(instance)
        kitchen.set("half")
        full = kitchen.set("full")
        kitchen.count(FLOUR, "1000")
        kitchen.do(FLOUR, "remove", amount="750")
        shown = [only(kitchen.listed(food)) for food in (SALT, FLOUR)], kitchen.changes(SALT), kitchen.changes(FLOUR)
        assert [only(each["balances"])["level"] for each in shown[0]] == [None, 0.25]
    restore_backup(source, target)
    for path in (source, target):
        with installation(path) as instance:
            again = object.__new__(Kitchen)
            again.client, again.engine, again.path = instance.login("alice"), instance.app.state.engine, path
            again.keys = (f"later-{number}" for number in range(100))
            assert ([only(again.listed(food)) for food in (SALT, FLOUR)], again.changes(SALT), again.changes(FLOUR)) == shown
            again.reverse(SALT, full)
            assert (again.word(), again.changes(SALT)[0]["reason"]) == ("half", "Undone")
