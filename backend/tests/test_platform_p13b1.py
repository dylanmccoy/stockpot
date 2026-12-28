"""P13B1: undoing a merge gives each food back what it had, unless a later change could belong to either.

A merges into B. A has 100 g and one bunch, and B has 150 g, unless a test says otherwise.
"""
from contextlib import closing
import json
import sqlite3

import pytest

from platform_app import food_redirects
from platform_app.database import read_transaction
from platform_app.preference_subjects import subject_key
from tests.platform_fixtures import (cook_session, discard_success, dish_of, installation, meal, measurement,
                                     platform, race_writes, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e07a import member
from tests.test_platform_p13a1a import HERBS, only
from tests.test_platform_p13a2b import PANTRY, Kitchen as Merging, full_kitchen, saved_under


class Kitchen(Merging):
    """The foods and merges of P13A2b, which can be undone through the route."""

    def undoable(self, merge):
        """What undoing this merge would do, as the member sees it."""
        response = self.client.post(f"/api/foods/merges/{merge['id']}/undo/preview", json={})
        assert response.status_code == 200, response.text
        return response.json()

    def part_body(self, merge):
        return {"operation_id": next(self.keys), "preview_digest": self.undoable(merge)["preview_digest"]}

    def ask_part(self, merge, body=None):
        return self.client.post(f"/api/foods/merges/{merge['id']}/undo", json=body or self.part_body(merge))

    def part(self, merge):
        """Undo the merge, and check that both foods then have what the preview said."""
        shown = self.undoable(merge)
        assert shown["separable"], shown["blockers"]
        response = self.ask_part(merge)
        assert response.status_code == 200, response.text
        for balance in shown["balances"]:
            for side in ("source", "survivor"):
                # The survivor of an earlier merge can hold an emptied row for each food that became it.
                held = [row for row in self.rows_of(shown[side]["id"])
                        if all(row[name] == balance[name] for name in ("unit", "state", "basis"))]
                assert [(row["value"], bool(row["estimated"]), bool(row["stale"])) for row in held] == (
                    [tuple(balance[side].values())] if balance[side] else []), (side, balance)
        return response.json()

    def blocked(self, merge, *kinds):
        """The undo is refused for records of exactly these kinds, and nothing changes. Returns them."""
        shown, before = self.undoable(merge), self.dump()
        assert not shown["separable"]
        assert sorted(row["kind"] for row in shown["blockers"]) == sorted(kinds), shown["blockers"]
        assert shown["blocker_count"] == len(kinds)
        response = self.ask_part(merge, {"operation_id": "blocked", "preview_digest": shown["preview_digest"]})
        assert (response.status_code, response.json()["detail"]) == (409, {
            "code": "blocked", "message": "Later changes belong to both foods. This merge cannot be undone."})
        assert self.dump() == before
        return shown["blockers"]

    def label(self, merge, unit="g", state=""):
        return only([row for row in self.undoable(merge)["balances"] if (row["unit"], row["state"]) == (unit, state)])["label"]

    def bound(self, merge, kind):
        return [row for row in self.undoable(merge)["bindings"] if row["kind"] == kind]

    def buy(self, food, amount="50", unit="g", **changes):
        """An addition from the stock screen, against the balance as it is now."""
        held = [row["version"] for row in only(self.listed(food))["balances"] if (row["unit"], row["state"]) == (unit, "")]
        return self.change(food, "add", amount, unit=unit, version=only(held) if held else 0, **changes)

    def grams(self, food):
        """The plain grams in the food's own row."""
        return only(self.query("SELECT value FROM stock_balances WHERE food_id=? AND unit='g' AND state=''", food))[0]

    def row_version(self, food):
        return only(self.query("SELECT version FROM stock_balances WHERE food_id=? AND unit='g' AND state=''", food))[0]

    def entries(self):
        return self.query("SELECT action,food_id,before_value,after_value,merge_id FROM stock_changes ORDER BY sequence")

    def like(self, client, name):
        other = super().like(client, name)
        other.__class__ = Kitchen
        return other

    def named(self, *names, category="category:produce"):
        """Foods with these names, each counted in grams."""
        found = [self.food(name, category) for name in names]
        for food in found:
            self.track(food, "quantity")
        return found


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


@pytest.fixture
def mia(platform, kitchen):
    """Another member of the same household."""
    return kitchen.like(member(platform), "mia")


@pytest.fixture
def pair(kitchen):
    return tuple(kitchen.named("Garden scallions", "Market scallions"))


@pytest.fixture
def stocked(kitchen, pair):
    a, b = pair
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    kitchen.stock(a, "1", "bunch")
    return pair


@pytest.fixture
def merged(kitchen, stocked):
    return kitchen.merge(*stocked)


# What returns


def test_an_undo_moves_each_amount_back(kitchen, stocked, merged):
    a, b = stocked
    earlier = kitchen.entries()
    shown = kitchen.undoable(merged)
    assert (shown["separable"], shown["blockers"], shown["blocker_count"]) == (True, [], 0)
    assert (shown["source"], shown["survivor"]) == ({"id": a, "name": "Garden scallions"}, {"id": b, "name": "Market scallions"})
    sure = {"estimated": False, "needs_count": False}
    assert {row["unit"]: (row["label"], row["now"], row["source"], row["survivor"]) for row in shown["balances"]} == {
        "g": ("separable", "250", {"value": "100", **sure}, {"value": "150", **sure}),
        "bunch": ("separable", "1", {"value": "1", **sure}, {"value": "0", **sure})}
    done = kitchen.part(merged)
    assert (done["id"], done["source_id"], done["survivor_id"], done["transfer_count"]) == (merged["id"], a, b, 2)
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("100", "150")
    assert (kitchen.on_hand(a, "bunch"), kitchen.on_hand(b, "bunch")) == ("1", "0")
    assert not kitchen.query("SELECT * FROM food_redirects")
    for food in (a, b):
        assert kitchen.get(f"/catalog/foods/{food}")["id"] == food
    # Both halves of each amount name the merge, and what was there before is still there.
    after = kitchen.entries()
    assert after[:len(earlier)] == earlier
    assert sorted(after[len(earlier):]) == sorted([
        ("transfer_back", b, "250", "150", merged["id"]), ("transfer_back", a, "0", "100", merged["id"]),
        ("transfer_back", b, "1", "0", merged["id"]), ("transfer_back", a, "0", "1", merged["id"])])
    pairs = kitchen.query("SELECT id,first_id FROM stock_changes WHERE action='transfer_back' ORDER BY sequence")
    assert [first for _, first in pairs] == [None, pairs[0][0], None, pairs[2][0]]
    assert len(kitchen.query("SELECT * FROM food_merges")) == len(kitchen.query("SELECT * FROM food_merge_undos")) == 1


def test_an_unrelated_purchase_leaves_the_undo_open(kitchen, stocked, merged):
    a, b = stocked
    rice, = kitchen.named("Wild rice")
    shown = kitchen.undoable(merged)
    kitchen.stock(rice, "500")
    kitchen.buy(rice)
    assert kitchen.undoable(merged) == shown
    kitchen.part(merged)
    assert [kitchen.on_hand(food) for food in (a, b, rice)] == ["100", "150", "550"]


def test_a_later_change_only_the_survivor_had_stays_with_it(kitchen, stocked, merged):
    a, b = stocked
    kitchen.buy(b, "2", "can")
    kitchen.buy(b, "1", "can")
    kitchen.stock(b, "40", state="frozen")
    kitchen.default(b, "25")
    kitchen.count_in(b, "Market scallions", "kg")
    kitchen.units(b, "oz")
    shown = kitchen.undoable(merged)
    cans, frozen, grams = (only([row for row in shown["balances"] if (row["unit"], row["state"]) == place])
                           for place in (("can", ""), ("g", "frozen"), ("g", "")))
    assert (cans["label"], cans["now"], cans["source"], cans["survivor"]["value"]) == ("independent", "3", None, "3")
    assert [each["name"].split(" · ")[0] for each in cans["later"]] == ["add", "add"]
    assert (frozen["label"], frozen["survivor"]["value"], grams["label"]) == ("independent", "40", "separable")
    assert {row["kind"]: (row["label"], row["source"], row["survivor"]) for row in shown["bindings"]
            if row["label"] == "independent"} == {
        "default": ("independent", None, "25 g"), "accounting_unit": ("independent", None, "kg"),
        "manual_preference": ("independent", None, "oz")}
    kitchen.part(merged)
    assert (kitchen.on_hand(b, "can"), kitchen.held(a, "can"), kitchen.grams(b), kitchen.grams(a)) == ("3", None, "150", "100")
    assert kitchen.query("SELECT food_id,size FROM purchase_defaults") == [(b, "25")]
    assert kitchen.query("SELECT food_key,unit FROM measurement_preferences") == [("id:" + b, "kg")]
    assert kitchen.explain("display.personal_units", subject_key("display", "cooking", "food", b))["value"] == "oz"


def values(kitchen):
    """Every saved size, unit, setting and manual choice without its version, and each food's category."""
    return [sorted(kitchen.query(sql)) for sql in (
        "SELECT target,scope,mode FROM stock_settings", "SELECT food_id,unit,state,basis,size FROM purchase_defaults",
        "SELECT food_key,state,basis,unit FROM measurement_preferences",
        "SELECT owner_id,capability,subject,value FROM learning_overrides",
        "SELECT id,category_id FROM foods WHERE household_id IS NOT NULL")]


@pytest.mark.parametrize("choice", ["keep", "redirect"])
def test_every_members_values_return(kitchen, mia, choice):
    """An earlier merge into A is in between, so three foods compete."""
    a, b = full_kitchen(kitchen, mia)
    older = kitchen.food("Old scallions")
    kitchen.default(older, "7", state="cut")
    mia.units(older, "lb", "shopping")
    mia.units(a, "g", "inventory")
    kitchen.units(a, "g")
    kitchen.prefer("food.choice", a, a)
    kitchen.merge(older, a)
    before, tracked = values(kitchen), [only(kitchen.listed(food))["mode"] for food in (a, b)]
    merged = kitchen.merge(a, b, choice)
    assert values(kitchen) != before and saved_under(kitchen, a, older) == []
    shown = kitchen.undoable(merged)
    assert {row["label"] for row in shown["bindings"]} == {"separable"}
    assert [row for row in shown["bindings"] if row["kind"] == "default" and row["source"] == "100 g"][0]["survivor"] == "150 g"
    kitchen.part(merged)
    assert values(kitchen) == before
    assert [only(kitchen.listed(food))["mode"] for food in (a, b)] == tracked
    assert mia.explain("display.personal_units", subject_key("display", "shopping", "food", a))["value"] == "lb"


def test_a_food_without_a_category_loses_it_again(kitchen):
    a, b = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", None)
    merged = kitchen.merge(a, b, category="redirect")
    assert kitchen.bound(merged, "category") == [{
        "kind": "category", "ref": b, "name": "Thyme sprigs", "label": "separable", "source": None, "survivor": None}]
    kitchen.part(merged)
    assert dict(kitchen.query("SELECT id,category_id FROM foods WHERE id IN (?,?)", a, b)) == {a: HERBS, b: None}


@pytest.mark.parametrize("since", ["merge", "later"])
def test_a_food_tracked_another_way_needs_a_count(kitchen, since):
    if since == "merge":
        # B is tracked by presence and stays so, so nobody kept A's grams.
        a, b = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", HERBS)
        kitchen.track(a, "quantity")
        kitchen.stock(a, "100")
        kitchen.present(b, "low")
        merged = kitchen.merge(a, b)
    else:
        a, b = kitchen.named("Garden thyme", "Thyme sprigs")
        kitchen.stock(a, "100")
        kitchen.stock(b, "150")
        merged = kitchen.merge(a, b)
        # There and back again. The merge kept a setting for both, so it blocks until it is as it was.
        kitchen.prefer("stock.tracking", "category:produce", "presence")
        with kitchen.engine.begin() as db:
            db.exec_driver_sql("""INSERT INTO stock_changes(id,household_id,food_id,unit,state,basis,mode,action,before_value,after_value,
                before_estimated,estimated,version,actor_id,created_at,reason) SELECT hex(randomblob(8)),household_id,?,'mode','','',
                'presence','mode','quantity','presence',0,0,0,actor_id,created_at,'Tracking mode changed' FROM food_merges""", (b,))
    shown = kitchen.undoable(merged)
    grams = only([row for row in shown["balances"] if row["unit"] == "g"])
    assert grams["source"] == {"value": "100", "estimated": False, "needs_count": True}
    kitchen.part(merged)
    assert kitchen.held(a)["stale"] and kitchen.ask_change(a, "remove", "10").status_code == 409
    if since == "later":
        assert kitchen.held(b)["stale"]
    else:
        assert not kitchen.held(b, "presence")["stale"] and only(kitchen.listed(a))["mode"] == "quantity"
        assert kitchen.query("SELECT before_value,after_value FROM stock_changes WHERE action='mode' AND food_id=?", b) == []


def test_an_uncounted_or_estimated_amount_returns_as_it_was(kitchen, pair):
    a, b = pair
    kitchen.stock(a, "100", estimated=True)
    kitchen.track(a, "presence")
    kitchen.track(a, "quantity")
    kitchen.stock(b, "150")
    merged = kitchen.merge(a, b)
    assert kitchen.held(b)["stale"] and kitchen.held(b)["estimated"]
    kitchen.part(merged)
    assert (kitchen.row(a)[:3], kitchen.row(b)[:3]) == (("100", 1, 1), ("150", 0, 0))


def test_a_mode_that_returns_asks_for_a_count_of_what_stays(kitchen):
    """B takes A's grams setting. Undone, it goes back to words, and grams bought meanwhile were never its own mode's."""
    a, b = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", HERBS)
    kitchen.track(a, "quantity")
    kitchen.stock(a, "100")
    kitchen.present(b, "low")
    merged = kitchen.merge(a, b, "redirect")
    kitchen.buy(b, "3", "can")
    kitchen.part(merged)
    assert [only(kitchen.listed(food))["mode"] for food in (a, b)] == ["quantity", "presence"]
    assert kitchen.row(b, "can")[2] == 1 and kitchen.row(a)[:3] == ("100", 0, 0)
    assert kitchen.query("SELECT before_value,after_value FROM stock_changes WHERE action='mode' AND food_id=? ORDER BY sequence",
                         b)[-1] == ("quantity", "presence")


def test_words_and_missing_balances_return(kitchen):
    a, b, c = (kitchen.food(name, HERBS) for name in ("Garden thyme", "Thyme sprigs", "Lemon thyme"))
    kitchen.present(a, "low")
    kitchen.present(b, "available")
    first = kitchen.merge(a, b)
    assert kitchen.held(b, "presence")["value"] == "unknown"
    kitchen.part(first)
    assert (kitchen.on_hand(a, "presence"), kitchen.on_hand(b, "presence")) == ("low", "available")
    assert not kitchen.held(a, "presence")["stale"] and not kitchen.held(b, "presence")["stale"]
    second = kitchen.merge(a, c)
    kitchen.part(second)
    assert (kitchen.on_hand(a, "presence"), kitchen.on_hand(c, "presence")) == ("low", "unknown")


# What blocks


@pytest.mark.parametrize("later", ["purchase", "use", "removal", "count", "same count", "bunch"])
def test_a_later_change_to_shared_stock_blocks(kitchen, stocked, merged, later):
    a, b = stocked
    if later == "use":
        soup = kitchen.cook("Soup", (b, "30"))
        kitchen.send("/cook-records", {"review_id": kitchen.review(soup, kitchen.confirmed(soup))["id"]})
    else:
        action, amount, unit = {"purchase": ("add", "50", "g"), "removal": ("remove", "50", "g"), "count": ("recalibrate", "90", "g"),
                                "same count": ("recalibrate", "250", "g"), "bunch": ("remove", "1", "bunch")}[later]
        kitchen.change(b, action, amount, unit=unit, version=kitchen.held(b, unit)["version"])
    now = kitchen.on_hand(b)
    blocker = only(kitchen.blocked(merged, "stock_change"))
    entry, action, day = kitchen.query("SELECT id,action,substr(created_at,1,10) FROM stock_changes ORDER BY sequence DESC LIMIT 1")[0]
    assert (blocker["ref"], blocker["name"]) == (entry, f"{action} · {day}") and blocker["reason"]
    unit = "bunch" if later == "bunch" else "g"
    assert kitchen.label(merged, unit) == "shared" and kitchen.label(merged, "g" if unit == "bunch" else "bunch") == "separable"
    assert kitchen.on_hand(b) == now and kitchen.query("SELECT source_id FROM food_redirects") == [(a,)]


def test_a_later_change_blocks_where_the_retired_food_had_zero(kitchen, pair):
    a, b = pair
    kitchen.stock(a, "0")
    kitchen.stock(b, "150")
    merged = kitchen.merge(a, b)
    assert merged["transfer_count"] == 0 and kitchen.label(merged) == "separable"
    kitchen.buy(b)
    kitchen.blocked(merged, "stock_change")


def test_a_purchase_undone_since_does_not_block(kitchen, stocked, merged):
    a, b = stocked
    bought = kitchen.buy(b)
    kitchen.blocked(merged, "stock_change")
    assert kitchen.undo(b, bought["id"], kitchen.held(b)["version"]).status_code == 200
    kitchen.part(merged)
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("100", "150")


def test_undoing_a_change_from_before_the_merge_blocks(kitchen, pair):
    """Nothing moved, so the older purchase can still be undone. That is a later change of what both had."""
    a, b = pair
    kitchen.stock(a, "0")
    kitchen.stock(b, "150")
    bought = kitchen.buy(b)
    merged = kitchen.merge(a, b)
    assert kitchen.undo(b, bought["id"], kitchen.held(b)["version"]).status_code == 200
    kitchen.blocked(merged, "stock_change")


@pytest.mark.parametrize("kind", ["default", "accounting_unit", "setting"])
def test_a_settled_value_changed_since_blocks(kitchen, pair, kind):
    a, b = pair

    def change(food, value):
        if kind == "default":
            row = kitchen.query("SELECT version FROM purchase_defaults WHERE food_id=?", food)
            kitchen.default(food, value, version=row[0][0] if row else 0)
        elif kind == "accounting_unit":
            kitchen.count_in(food, kitchen.name(food), {"50": "g", "75": "kg", "60": "oz"}[value])
        else:
            kitchen.track(food, "presence")
    if kind != "setting":
        change(a, "50")
        change(b, "75")
    merged = kitchen.merge(a, b)
    change(b, "60")
    blocker = only(kitchen.blocked(merged, kind))
    assert "Market scallions" in blocker["name"]
    assert only(kitchen.bound(merged, kind))["label"] == "shared"


def test_a_unit_the_merge_left_alone_still_counts_as_shared(kitchen, pair):
    """The survivor's unit wins, so the merge does not touch its row. A later change shows all the same."""
    a, b = pair
    kitchen.count_in(a, kitchen.name(a), "g")
    kitchen.count_in(b, kitchen.name(b), "kg")
    merged = kitchen.merge(a, b)
    kitchen.count_in(b, kitchen.name(b), "oz")
    kitchen.blocked(merged, "accounting_unit")


@pytest.mark.parametrize("change", ["changed", "cleared"])
def test_a_manual_choice_its_owner_changed_is_left_alone(kitchen, mia, stocked, change):
    a, b = stocked
    for cook in (kitchen, mia):
        cook.units(a, "oz")
    merged = kitchen.merge(a, b)
    subject = subject_key("display", "cooking", "food", b)
    if change == "changed":
        mia.units(b, "lb")
    else:
        mia.send("/learning/reset", {"capability": "display.personal_units", "subject": subject})
    hers = kitchen.query("SELECT subject,value FROM learning_overrides WHERE owner_id=?", mia.actor["id"])
    # She is told that what she chose for A does not return. Nobody else is.
    seen, = [row for row in mia.bound(merged, "manual_preference") if not row.get("private")]
    assert (seen["label"], seen["source"], seen["lost"]) == ("independent", None, "oz")
    assert not any("lost" in row for row in kitchen.bound(merged, "manual_preference"))
    kitchen.part(merged)
    assert kitchen.query("SELECT subject,value FROM learning_overrides WHERE owner_id=?", mia.actor["id"]) == hers
    assert kitchen.query("SELECT subject,value FROM learning_overrides WHERE owner_id=?", kitchen.actor["id"]) == [
        (subject_key("display", "cooking", "food", a), "oz")]


# Relationships and knowledge


def test_retired_relationships_return_without_a_loop(kitchen):
    """S can stand in for T, T for Q, and L for S. With T merged into L, the first would lead back."""
    s, t, l, q = (kitchen.food(name) for name in ("Shallots", "Topping onions", "Leeks", "Quick onions"))
    first = kitchen.relate(s, t)
    kitchen.relate(l, s)
    kitchen.relate(t, q)

    def counts():
        return first in {each["id"] for each in kitchen.get(f"/catalog/foods/{t}")["relations"]}
    merged = kitchen.merge(t, l)
    assert not counts()
    assert only(kitchen.bound(merged, "relationship"))["label"] == "separable"
    kitchen.part(merged)
    assert counts() and not kitchen.query("SELECT * FROM retired_relations")
    again = kitchen.merge(t, l)
    kitchen.relate(q, s)
    blocker = only(kitchen.blocked(again, "relationship"))
    assert (blocker["ref"], blocker["name"]) == (first, "Shallots satisfies Topping onions")


def test_later_knowledge_stays_with_the_food_it_names(kitchen, stocked):
    a, b = stocked
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    merged = kitchen.merge(a, b)
    alias = kitchen.send(f"/catalog/foods/{a}/aliases", {"name": "Spring greens"})
    relation = kitchen.relate(leek, kitchen.food("Onion")) and kitchen.relate(b, kitchen.food("Wild chives"))
    entry = measurement(kitchen.client, {"id": b, "name": "Market scallions"}, "later", source="kitchen scale")
    listed = {row["kind"]: (row["ref"], row["name"], row["label"]) for row in kitchen.undoable(merged)["bindings"]
              if row["kind"] in ("alias", "relationship", "evidence")}
    assert listed == {"alias": (alias["id"], "Spring greens", "independent"),
                      "relationship": (relation, "Market scallions satisfies Wild chives", "independent"),
                      "evidence": (entry["id"], "Market scallions · kitchen scale", "independent")}
    kitchen.part(merged)
    ours, theirs = (kitchen.get(f"/catalog/foods/{food}") for food in (b, a))
    assert [each["name"] for each in ours["aliases"]] == ["Spring greens"] and theirs["aliases"] == []
    assert [each["id"] for each in ours["relations"]] == [relation]
    assert [each["target_name"] for each in theirs["relations"]] == ["Wild leek"]
    assert only(ours["knowledge"]["evidence"])["id"] == entry["id"] and theirs["knowledge"]["evidence"] == []


# Records


def test_records_left_alone_read_their_own_food_again(kitchen, stocked):
    a, b = stocked
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    measurement(kitchen.client, {"id": a, "name": "Garden scallions"}, "early", source="kitchen scale")
    soup, stew = kitchen.cook("Soup", (leek, "1000")), kitchen.cook("Stew", (a, "40"))
    shopping = kitchen.shop(soup, kitchen.plan(soup, a))
    dinner = meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, a), id=None)], multiplier="1")
    kitchen.send("/cook-records", {"review_id": kitchen.review(stew, kitchen.confirmed(stew))["id"]})
    kept = ("grocery_lists", "cook_plans", "meals", "meal_dishes", "revisions", "measurement_evidence", "cook_records", "cook_reviews")
    before = kitchen.dump()
    merged = kitchen.merge(a, b)
    journal, entries = kitchen.dump()["food_merges"], kitchen.dump()["stock_changes"]
    assert only(kitchen.get(f"/groceries/{shopping['id']}")["lines"])["food_id"] == b
    kitchen.part(merged)
    after = kitchen.dump()
    assert {table: after[table] for table in kept} == {table: before[table] for table in kept}
    assert after["food_merges"] == journal and set(entries) <= set(after["stock_changes"])
    assert only(kitchen.get(f"/groceries/{shopping['id']}")["lines"])["food_id"] == a
    assert only(kitchen.checked(soup)["stock_check"]["rows"])["food_id"] == a
    dish = only(kitchen.get(f"/meals/{dinner['id']}")["dishes"])
    assert {each["stock_food_id"] for each in dish["selections"].values()} == {a}


def test_received_purchases_still_open_their_lists(kitchen, stocked):
    a, b = stocked
    soup = kitchen.cook("Soup", (a, "150"))
    shopping = kitchen.select(kitchen.shop(soup, kitchen.confirmed(soup)), purchase_amount="50")
    line = only(shopping["lines"])
    kitchen.send(f"/groceries/{shopping['id']}/receive", {"version": shopping["version"], "lines": [{"id": line["id"], "amount": "20"}]})
    merged = kitchen.merge(a, b)
    kitchen.part(merged)
    shown = kitchen.get(f"/groceries/{shopping['id']}")
    line = only(shown["lines"])
    assert (line["food_id"], line["received_amount"], line["outstanding_amount"]) == (a, "20", "30")
    purchase = only(line["received_purchases"])
    assert purchase["stock_change_id"] in {change["id"] for change in kitchen.get(f"/stock/history/{a}")["changes"]}
    shown = kitchen.select(shown, purchase_amount="50")
    kitchen.send(f"/groceries/{shopping['id']}/receive", {"version": shown["version"], "lines": [{"id": line["id"], "amount": "30"}]})
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("150", "150")


def open_work(kitchen, record, a, leek):
    """Save one kind of open record after the merge, for a recipe that asks for A or for what only A can replace."""
    soup = kitchen.cook("Soup", (a, "1000"))
    if record == "new list":
        kitchen.shop(soup, kitchen.confirmed(soup))
        return "grocery_list"
    if record == "meal list":
        dishes = [dish_of(soup, id="soup")]
        shown = kitchen.client.post("/api/meals/preview", json={"multiplier": "1", "dishes": dishes}).json()
        kitchen.send("/meals/groceries", {"multiplier": "1", "dishes": dishes, "preview_digest": shown["preview_digest"]})
        return "grocery_list"
    if record == "plan":
        kitchen.plan(soup, only(kitchen.checked(soup)["stock_check"]["rows"])["food_id"])
        return "cooking_plan"
    if record == "related plan":
        stew = kitchen.cook("Stew", (leek, "10"))
        kitchen.plan(stew, only(kitchen.listed(kitchen.merged_into))["id"])
        return "cooking_plan"
    if record == "meal":
        meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, kitchen.merged_into), id=None)], multiplier="1")
        return "meal"
    if record == "review":
        kitchen.review(soup, kitchen.checked(soup))
        return "cook_review"
    cook_session(kitchen.client, [dish_of(soup, id="soup")])
    return "cook_session"


@pytest.mark.parametrize("record", ["new list", "meal list", "plan", "related plan", "meal", "review", "session"])
def test_open_work_that_names_the_survivor_for_the_other_food_blocks(kitchen, stocked, record):
    a, b = stocked
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    kitchen.merged_into = b
    merged = kitchen.merge(a, b)
    # The same work for a recipe that asks for B itself does not block.
    broth = kitchen.cook("Broth", (b, "1000"))
    kitchen.shop(broth, kitchen.plan(broth, b))
    kitchen.review(broth, kitchen.checked(broth))
    cook_session(kitchen.client, [dish_of(broth, id="broth", selections=kitchen.selections(broth, b))], operation="broth")
    assert kitchen.undoable(merged)["separable"]
    kind = open_work(kitchen, record, a, leek)
    blockers = kitchen.blocked(merged, *({"cooking_plan": ["cooking_plan"], "grocery_list": ["grocery_list"]}.get(kind, [kind])))
    assert only(blockers)["name"] in ("Soup", "Stew", "Meal", "Steak dinner")


def test_a_closed_record_does_not_block(kitchen, stocked):
    a, b = stocked
    merged = kitchen.merge(a, b)
    soup = kitchen.cook("Soup", (a, "10"))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    kitchen.blocked(merged, "cook_session")
    kitchen.send(f"/cook-sessions/{session['id']}/abandon", {"version": 1})
    kitchen.part(merged)


def test_a_list_saved_since_blocks(kitchen, stocked):
    a, b = stocked
    soup = kitchen.cook("Soup", (a, "1000"))
    shopping = kitchen.shop(soup, kitchen.confirmed(soup))
    merged = kitchen.merge(a, b)
    assert kitchen.undoable(merged)["separable"]
    kitchen.select(shopping, purchase_amount="50")
    blocker = only(kitchen.blocked(merged, "grocery_list"))
    assert (blocker["ref"], blocker["name"]) == (shopping["id"], "Soup")
    gone = kitchen.client.request("DELETE", f"/api/groceries/{shopping['id']}", json={"operation_id": "gone", "version": 2})
    assert gone.is_success, gone.text
    kitchen.part(merged)


def test_a_prepared_portion_from_the_other_food_blocks(kitchen):
    """A review takes sauce from B for a linked recipe whose output is A."""
    a, b = kitchen.named("Garden sauce", "Market sauce")
    kitchen.stock(a, "100")
    kitchen.stock(b, "300")
    sauce = kitchen.recipe("Sauce", outputs=[{"label": "Sauce", "food_id": a, "yield": {"amount": "400", "unit": "g"}}])
    pasta = kitchen.recipe("Pasta", components=[use(sauce, "50", "g")])
    earlier = kitchen.review(pasta, kitchen.checked(pasta))
    assert only(earlier["rows"])["prepared"]
    merged = kitchen.merge(a, b)
    assert kitchen.undoable(merged)["separable"]
    later = kitchen.review(pasta, kitchen.checked(pasta))
    kitchen.blocked(merged, "cook_review")
    assert kitchen.client.delete(f"/api/cook-reviews/{later['id']}").is_success
    kitchen.part(merged)


def test_a_plan_that_keeps_the_extra_as_the_other_food_blocks(kitchen):
    a, b = kitchen.named("Garden sauce", "Market sauce")
    sauce = kitchen.recipe("Sauce", outputs=[{"label": "Sauce", "food_id": a, "yield": {"amount": "400", "unit": "g"}}])
    pasta = kitchen.recipe("Pasta", components=[use(sauce, "50", "g")])

    def keep(food, version):
        kept = {"extra_amount": "100", "retained_food_id": food} if food else {}
        choice = {"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
                  "output_id": sauce["document"]["outputs"][0]["id"], **kept}
        return kitchen.put(f"/recipes/{pasta['id']}/cooking-plan", {
            "base_revision": pasta["revision_id"], "version": version, "scale": "1", "checked": [], "component_choices": [choice],
            "selections": {}})["version"]
    version = keep(a, 0)
    merged = kitchen.merge(a, b)
    assert kitchen.undoable(merged)["separable"]
    # Chosen again after the merge, it is kept as B.
    version = keep(b, keep(None, version))
    kitchen.blocked(merged, "cooking_plan")
    keep(None, version)
    kitchen.part(merged)


def test_a_recipe_saved_with_the_other_foods_name_blocks(kitchen, stocked):
    a, b = stocked
    leek = kitchen.food("Wild leek")
    relation = kitchen.relate(a, leek)
    merged = kitchen.merge(a, b)

    def saved(title, **choice):
        return kitchen.recipe(title, {"food": "Garden scallions", "food_id": b, "amount": {"value": "10", "unit": "g"}, **choice})
    soup = saved("Soup")
    saved("Stew", food="Market scallions", satisfaction={"requested_food": "Wild leek", "relation_id": relation})
    assert {row["name"].split(" · ")[0] for row in kitchen.blocked(merged, "recipe_revision", "recipe_revision")} == {"Soup", "Stew"}
    stew = only(kitchen.query("SELECT id,head_id FROM recipes WHERE id<>?", soup["id"]))
    for recipe, base in ((soup["id"], soup["revision_id"]), stew):
        document = kitchen.get(f"/recipes/{recipe}")["document"]
        document["ingredients"] = [{"text": "Something else"}]
        kitchen.put(f"/recipes/{recipe}", {"base_revision": base, "document": document})
    kitchen.part(merged)


def test_a_cook_from_before_the_merge_takes_from_its_own_food(kitchen, stocked):
    a, b = stocked
    soup, stew = kitchen.cook("Soup", (a, "30")), kitchen.cook("Stew", (a, "20"))
    single = kitchen.review(soup, kitchen.checked(soup))
    session = cook_session(kitchen.client, [dish_of(stew, id="stew")])
    kitchen.part(kitchen.merge(a, b))
    kitchen.send("/cook-records", {"review_id": single["id"]})
    url = f"/cook-sessions/{session['id']}"
    reviewed = kitchen.send(url + "/cook-reviews", {"version": 1})
    assert only(only(only(reviewed["scopes"])["lines"])["changes"])["food_id"] == a
    kitchen.send(url + "/complete", {"version": 1, "review_id": reviewed["id"], "deduct": True, "edits": []})
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("50", "150")


# Several merges


@pytest.mark.parametrize("onward", [True, False])
def test_a_later_merge_is_undone_first(kitchen, stocked, onward):
    """B goes on into C, or C comes into B too."""
    a, b = stocked
    c, = kitchen.named("Spring onions")
    kitchen.stock(c, "5")
    for food, size in ((a, "50"), (b, "75"), (c, "20")):
        kitchen.default(food, size)
    before = values(kitchen)
    first = kitchen.merge(a, b)
    second = kitchen.merge(*((b, c) if onward else (c, b)))
    blocker = only(kitchen.blocked(first, "food_merge"))
    assert blocker["ref"] == second["id"]
    assert ("Market scallions → Spring onions" if onward else "Spring onions → Market scallions") in blocker["name"]
    kitchen.part(second)
    assert (kitchen.on_hand(b), kitchen.on_hand(c)) == ("250", "5")
    kitchen.part(first)
    assert [kitchen.on_hand(food) for food in (a, b, c)] == ["100", "150", "5"]
    assert values(kitchen) == before


def test_an_older_merge_of_a_food_that_joined_later_is_not_in_the_way(kitchen, stocked):
    a, b = stocked
    c, d = kitchen.named("Spring onions", "Welsh onions")
    first, other, second = kitchen.merge(a, b), kitchen.merge(c, d), kitchen.merge(b, d)
    assert only(kitchen.blocked(first, "food_merge"))["ref"] == second["id"]
    kitchen.part(second)
    kitchen.part(first)
    assert kitchen.undoable(other)["separable"]


def test_a_merge_and_undo_onto_a_food_tracked_another_way_ask_for_no_count(kitchen):
    """C went from words to grams for B's stock, and back once that had left."""
    a, b, c = (kitchen.food(name, HERBS) for name in ("Garden thyme", "Thyme sprigs", "Wild thyme"))
    for food, amount in ((a, "100"), (b, "150")):
        kitchen.track(food, "quantity")
        kitchen.stock(food, amount)
    first, second = kitchen.merge(a, b), kitchen.merge(b, c, "redirect")
    assert only(kitchen.listed(c))["mode"] == "quantity"
    kitchen.part(second)
    assert only(kitchen.listed(c))["mode"] == "presence"
    kitchen.part(first)
    assert [(kitchen.on_hand(food), kitchen.held(food)["stale"]) for food in (a, b)] == [("100", 0), ("150", 0)]


def test_tracking_under_a_food_two_merges_on_asks_for_a_count(kitchen):
    kitchen.track(HERBS, "quantity", scope="category")
    a, b, c, d = (kitchen.food(name, HERBS) for name in ("Garden thyme", "Thyme sprigs", "Wild thyme", "Lemon thyme"))
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    merges = [kitchen.merge(*pair) for pair in ((a, b), (b, c), (c, d))]
    kitchen.track(d, "presence")
    kitchen.track(d, None)
    for merge in reversed(merges):
        kitchen.part(merge)
    assert [(kitchen.on_hand(food), kitchen.held(food)["stale"]) for food in (a, b)] == [("100", 1), ("150", 1)]


def test_a_change_during_a_later_merge_still_counts(kitchen, stocked):
    """While C was one with B, B's size changed. Undoing the later merge leaves that with B, where A had a size too."""
    a, b = stocked
    c, = kitchen.named("Spring onions")
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    first, second = kitchen.merge(a, b), kitchen.merge(c, b)
    kitchen.default(b, "60", version=kitchen.query("SELECT version FROM purchase_defaults")[0][0])
    kitchen.part(second)
    kitchen.blocked(first, "default")


def test_foods_can_merge_again_after_an_undo(kitchen, stocked):
    a, b = stocked
    kitchen.relate(a, b)
    for source, survivor in ((a, b), (b, a), (a, b)):
        merged = kitchen.merge(source, survivor)
        assert (kitchen.on_hand(survivor), kitchen.stored(source)) == ("250", "0")
        kitchen.part(merged)
        assert (kitchen.on_hand(a), kitchen.on_hand(b), kitchen.on_hand(a, "bunch")) == ("100", "150", "1")
    assert len(kitchen.query("SELECT * FROM food_merges")) == 3


# Who and when


def test_a_foreign_merge_is_not_found(platform, kitchen, stocked, merged):
    a, _ = stocked
    bob, before = Kitchen(platform, "bob"), kitchen.dump()
    asked = {"operation_id": "foreign", "preview_digest": kitchen.undoable(merged)["preview_digest"]}
    url = f"/api/foods/merges/{merged['id']}/undo"
    for refused in (bob.client.post(url + "/preview", json={}), bob.client.post(url, json=asked),
                    bob.client.get("/api/foods/merges", params={"food_id": a})):
        assert (refused.status_code, refused.json()["detail"]["code"]) == (404, "not_found")
        assert "scallions" not in refused.text and a not in refused.text
    assert bob.get("/foods/merges", food_id="food:green-onion")["merges"] == []
    nobody = platform.client()
    for refused in (nobody.post(url + "/preview", json={}), nobody.post(url, json=asked), nobody.get("/api/foods/merges?food_id=" + a)):
        assert (refused.status_code, refused.json()["detail"]["code"]) == (401, "sign_in_required")
    assert kitchen.query("SELECT * FROM food_redirects") and not kitchen.query("SELECT * FROM food_merge_undos")
    assert {name: rows for name, rows in kitchen.dump().items() if name.startswith(("food_", "stock_"))} == {
        name: rows for name, rows in before.items() if name.startswith(("food_", "stock_"))}


def test_every_later_change_counts_when_only_the_newest_are_listed(kitchen, stocked, merged):
    a, b = stocked
    for _ in range(50):
        kitchen.buy(b, "1", "can")
    cans = only([row for row in kitchen.undoable(merged)["balances"] if row["unit"] == "can"])
    assert (len(cans["later"]), cans["later_truncated"]) == (50, False)
    newest = kitchen.buy(b, "1", "can")
    cans = only([row for row in kitchen.undoable(merged)["balances"] if row["unit"] == "can"])
    assert (len(cans["later"]), cans["later_truncated"], cans["later"][-1]["ref"]) == (50, True, newest["id"])


def test_another_members_records_come_last_in_no_telling_order(kitchen, mia, stocked):
    """Plans are read by recipe title, so a place between two of them would name hers."""
    a, b = stocked
    merged = kitchen.merge(a, b)
    for title in ("Broth", "Pie", "Soup"):
        made = kitchen.cook(title, (a, "10"))
        kitchen.plan(made, b)
        if title != "Soup":
            mia.plan(made, b)
    blockers = kitchen.blocked(merged, *["cooking_plan"] * 5)
    assert [row.get("name") for row in blockers] == ["Broth", "Pie", "Soup", None, None]
    assert blockers[3]["ref"] < blockers[4]["ref"]


def test_blockers_name_records_but_not_another_members(kitchen, mia, stocked):
    a, b = stocked
    kitchen.units(a, "g")
    mia.units(a, "oz")
    merged = kitchen.merge(a, b)
    soup, stew = kitchen.cook("Soup", (a, "1000")), kitchen.cook("Secret stew", (a, "1000"))
    mine = kitchen.shop(soup, kitchen.confirmed(soup))
    hers = mia.shop(stew, mia.plan(stew, b))
    secret = mia.review(stew, mia.checked(stew))
    blockers = kitchen.blocked(merged, "grocery_list", "grocery_list", "cooking_plan", "cook_review")
    named, hidden = ([row for row in blockers if bool(row.get("private")) is private] for private in (False, True))
    assert (only(named)["ref"], only(named)["name"]) == (mine["id"], "Soup")
    assert all(row.keys() == {"kind", "ref", "private", "reason"} for row in hidden)
    # A reason of its own would say what she did.
    assert {row["reason"] for row in hidden} == {"It would be left with the wrong food."}
    choices = kitchen.bound(merged, "manual_preference")
    assert sorted(row.get("private", False) for row in choices) == [False, True]
    assert only([row for row in choices if row.get("private")]).keys() == {"kind", "label", "ref", "private"}
    shown = kitchen.undoable(merged)
    for word in ("Secret", "oz", "mia", mia.actor["id"], hers["id"], stew["id"], secret["id"]):
        assert word not in json.dumps(shown), word
    # Her change needs a new look, though it says nothing about what changed.
    mia.units(b, "lb")
    again = kitchen.undoable(merged)
    assert again["preview_digest"] != shown["preview_digest"]
    assert {**again, "preview_digest": None} == {**shown, "preview_digest": None}
    assert {row["name"] for row in mia.undoable(merged)["blockers"] if not row.get("private")} == {"Secret stew"}


def test_a_food_lists_its_merges(kitchen, mia, stocked):
    a, b = stocked
    first = kitchen.merge(a, b)
    kitchen.part(first)
    second = mia.merge(b, a)
    for food in (a, b):
        newest, oldest = kitchen.get("/foods/merges", food_id=food)["merges"]
        assert (newest["id"], newest["actor"], newest["undone_at"], newest["source"], newest["survivor"]) == (
            second["id"], "mia", None, {"id": b, "name": "Market scallions"}, {"id": a, "name": "Garden scallions"})
        assert (oldest["id"], oldest["actor"], oldest["created_at"]) == (first["id"], "alice", first["created_at"])
        assert oldest["undone_at"] == kitchen.query("SELECT created_at FROM food_merge_undos")[0][0]
    assert kitchen.get("/foods/merges", food_id=kitchen.food("Wild leek")) == {"merges": [], "merges_truncated": False}
    kitchen.part(second)
    for _ in range(18):
        kitchen.part(kitchen.merge(a, b))
    assert not kitchen.get("/foods/merges", food_id=a)["merges_truncated"]
    kitchen.merge(a, b)
    found = kitchen.get("/foods/merges", food_id=b)
    assert (len(found["merges"]), found["merges_truncated"], found["merges"][0]["undone_at"]) == (20, True, None)
    assert first["id"] not in {row["id"] for row in found["merges"]}


# Requests, retries and recovery


def test_an_undone_merge_is_closed(kitchen, merged):
    body = kitchen.part_body(merged)
    kitchen.part(merged)
    before = kitchen.dump()
    for refused in (kitchen.client.post(f"/api/foods/merges/{merged['id']}/undo/preview", json={}), kitchen.ask_part(merged, body)):
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "already_closed")
    assert kitchen.dump() == before


def test_an_invalid_undo_is_refused(kitchen, merged):
    body, before = kitchen.part_body(merged), kitchen.dump()
    url = f"/api/foods/merges/{merged['id']}/undo"
    asked = [(url, {**body, "extra": 1}), (url, {**body, "preview_digest": ""}), (url, {"operation_id": "a"}),
             (url, {"preview_digest": body["preview_digest"]}), (url + "/preview", {"extra": 1})]
    for place, sent in asked:
        refused = kitchen.client.post(place, json=sent)
        assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "invalid_request")
    assert kitchen.dump() == before


def test_a_repeated_undo_returns_its_first_reply(kitchen, stocked, merged):
    a, b = stocked
    body = kitchen.part_body(merged)
    discard_success(lambda: kitchen.ask_part(merged, body))
    first = kitchen.ask_part(merged, body)
    assert first.status_code == 200 and first.json()["transfer_count"] == 2
    observed = "SELECT COUNT(*) FROM observations WHERE json_extract(envelope,'$.action')='catalog.food.merge_undone'"
    assert kitchen.query(observed) == [(1,)]
    again = kitchen.merge(a, b)
    before = kitchen.dump()
    assert kitchen.ask_part(merged, body).json() == first.json()
    for refused in (kitchen.ask_part(again, body), kitchen.ask_part(merged, {**body, "preview_digest": "1" * 64})):
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "key_reused")
    assert kitchen.dump() == before


def test_a_purchase_racing_an_undo_wins_or_waits(kitchen, stocked, merged):
    a, b = stocked
    body = kitchen.part_body(merged)
    bought = {"operation_id": "bought", "food_id": b, "action": "add", "version": kitchen.held(b)["version"], "amount": "50",
              "unit": "g", "reason": "Bought"}
    undone, purchase = race_writes(kitchen.engine, lambda: kitchen.ask_part(merged, body),
                                   lambda: kitchen.client.post("/api/stock/change", json=bought))
    assert sorted((undone.status_code, purchase.status_code)) == [200, 409]
    if undone.status_code == 200:
        assert purchase.json()["detail"]["code"] == "stock_changed"
        assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("100", "150")
    else:
        assert undone.json()["detail"]["code"] == "preview_changed" and kitchen.on_hand(b) == "300"


def test_a_last_second_purchase_needs_a_new_preview(kitchen, stocked, merged):
    body = kitchen.part_body(merged)
    kitchen.buy(stocked[1])
    before, refused = kitchen.dump(), kitchen.ask_part(merged, body)
    assert (refused.status_code, refused.json()["detail"]) == (409, {
        "code": "preview_changed", "message": "These foods changed. Preview the undo again."})
    assert kitchen.dump() == before


@pytest.mark.parametrize("key", ["same", "own"])
def test_two_undos_at_once_make_one(kitchen, mia, stocked, merged, key):
    a, b = stocked
    mine = kitchen.part_body(merged)
    other, hers = (kitchen, mine) if key == "same" else (mia, mia.part_body(merged))
    replies = race_writes(kitchen.engine, lambda: kitchen.ask_part(merged, mine), lambda: other.ask_part(merged, hers))
    if key == "same":
        assert [reply.status_code for reply in replies] == [200, 200] and replies[0].json() == replies[1].json()
    else:
        assert sorted(reply.status_code for reply in replies) == [200, 409]
        assert next(reply for reply in replies if reply.status_code == 409).json()["detail"]["code"] == "already_closed"
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("100", "150")
    assert len(kitchen.query("SELECT * FROM stock_changes WHERE action='transfer_back'")) == 4


@pytest.mark.long
def test_a_failure_at_any_write_keeps_the_merge(kitchen, mia, tmp_path):
    """Each statement that the undo runs is made to fail once, from the first transfer to the saved reply."""
    merged = kitchen.merge(*full_kitchen(kitchen, mia), "redirect")
    body = kitchen.part_body(merged)
    with closing(sqlite3.connect(kitchen.path)) as db:  # SQLite takes no trigger on a full-text table and can crash with one beside it.
        tables = [name for name, in db.execute(
            "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' AND name<>'platform_version'")]
    shown = kitchen.undoable(merged)
    before, saved = kitchen.dump(), tmp_path / "start.sqlite"
    with closing(sqlite3.connect(kitchen.path)) as live, closing(sqlite3.connect(saved)) as start:
        live.backup(start)
    failed = set()
    for table in tables:
        for event in ("INSERT", "UPDATE", "DELETE"):
            with kitchen.engine.begin() as db:
                db.exec_driver_sql(f"CREATE TRIGGER fixture_failure AFTER {event} ON {table} BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
            try:
                response = kitchen.ask_part(merged, body)
                assert response.status_code == 200, response.text
            except Exception as error:
                assert "fixture failure" in str(error)
                failed.add((table, event))
            finally:
                with kitchen.engine.begin() as db:
                    db.exec_driver_sql("DROP TRIGGER fixture_failure")
            if (table, event) in failed:
                assert kitchen.dump() == before, (table, event)
                assert kitchen.undoable(merged) == shown
            else:
                with closing(sqlite3.connect(saved)) as start, closing(sqlite3.connect(kitchen.path)) as live:
                    start.backup(live)
                assert kitchen.dump() == before
    assert {table for table, _ in failed} == {
        "stock_balances", "stock_changes", "stock_settings", "purchase_defaults", "measurement_preferences", "learning_overrides",
        "foods", "retired_relations", "food_redirects", "food_merge_undos", "operations", "observations", "learning_observation_order"}
    assert kitchen.ask_part(merged, body).status_code == 200


def test_versions_from_before_an_undo_are_old(kitchen, stocked):
    a, b = stocked
    kitchen.stock(b, "0", state="frozen")
    kitchen.stock(a, "0", state="frozen")
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    apart = {food: kitchen.row_version(food) for food in (a, b)}
    merged = kitchen.merge(a, b)
    together = {(row["unit"], row["state"]): row["version"] for row in only(kitchen.listed(b))["balances"]}
    size = kitchen.query("SELECT version FROM purchase_defaults")[0][0]
    kitchen.part(merged)
    for food in (a, b):
        for unit, state in together:
            for version in {together[unit, state], *([apart[food]] if (unit, state) == ("g", "") else [])}:
                refused = kitchen.ask_change(food, "add", "5", version=version, unit=unit, state=state)
                assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "stock_changed"), (food, unit, state)
        for version in (1, size):
            refused = kitchen.client.post("/api/groceries/purchase-defaults", json={
                "operation_id": next(kitchen.keys), "food_id": food, "unit": "g", "state": "", "basis": "", "size": "60", "version": version})
            assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "package_size_changed")
    assert (kitchen.grams(a), kitchen.grams(b)) == ("100", "150")


def test_older_changes_stay_protected_after_an_undo(kitchen, stocked):
    a, b = stocked
    older = [(food, kitchen.buy(food, "10")["id"]) for food in (a, b)]
    merged = kitchen.merge(a, b)
    kitchen.part(merged)
    older += [(food, change) for change, food in kitchen.query("SELECT id,food_id FROM stock_changes WHERE merge_id IS NOT NULL")]
    before = kitchen.dump()
    for food, change in older:
        refused = kitchen.undo(food, change, (kitchen.held(food) or {"version": 0})["version"])
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "blocked"), refused.text
    assert kitchen.dump() == before
    new = kitchen.buy(a, "5")
    assert kitchen.undo(a, new["id"], kitchen.held(a)["version"]).status_code == 200


def test_previewing_an_undo_writes_nothing(kitchen, mia):
    a, b = full_kitchen(kitchen, mia)
    merged = kitchen.merge(a, b)
    before = kitchen.dump()
    kitchen.undoable(merged)
    kitchen.get("/foods/merges", food_id=a)
    assert kitchen.dump() == before


def test_an_undo_survives_restart_and_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    names = ("food_merges", "food_merge_undos", "retired_relations", "food_redirects", "stock_changes", "stock_balances", "purchase_defaults")
    with installation(path) as instance:
        k = Kitchen(instance)
        a, b = k.named("Garden scallions", "Market scallions")
        for food, amount in ((a, "100"), (b, "150")):
            k.stock(food, amount)
            k.default(food, amount)
        k.relate(a, b)
        merged = k.merge(a, b)
        k.part(merged)
        saved = {name: k.dump()[name] for name in names}
        assert len(saved["food_merges"]) == len(saved["food_merge_undos"]) == 1 and len(saved["purchase_defaults"]) == 2
    restored = tmp_path / "restored.sqlite"

    def check(instance):
        again = Kitchen(instance, client=instance.login())
        assert {name: again.dump()[name] for name in names} == saved
        assert [again.get(f"/catalog/foods/{food}")["id"] for food in (a, b)] == [a, b]
        assert [again.on_hand(food) for food in (a, b)] == ["100", "150"]
        assert again.get("/foods/merges", food_id=a)["merges"][0]["undone_at"]
    with installation(path) as instance:
        check(instance)
    restore_backup(path, restored)
    with installation(restored) as instance:
        check(instance)


# What reads the two foods again


def test_every_reader_sees_two_foods_after_an_undo(kitchen, stocked):
    a, b = stocked
    recipes = {food: kitchen.cook(f"Soup {food}", (food, "1000")) for food in (a, b)}
    kitchen.part(kitchen.merge(a, b))
    found = [food["id"] for food in kitchen.get("/catalog/search", q="scallions")["foods"]]
    assert found.count(a) == found.count(b) == 1
    for food, amount in ((a, "100"), (b, "150")):
        assert kitchen.on_hand(food) == amount
        soup, short = recipes[food], str(1000 - int(amount))
        row = only(kitchen.checked(soup)["stock_check"]["rows"])
        assert (row["food_id"], row["allocated"], row["shortfall"]) == (food, amount, short)
        line = only(kitchen.shop(soup, kitchen.confirmed(soup))["lines"])
        assert (line["food_id"], line["shortfall"]) == (food, short)
        session = cook_session(kitchen.client, [dish_of(soup, id="soup")], operation="cook-" + food)
        reviewed = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
        assert only(only(reviewed["scopes"])["lines"])["available"] == amount
    with read_transaction(kitchen.engine) as connection:
        assert food_redirects.saved(connection, kitchen.actor["household_id"]) == {}


def test_preferences_follow_the_restored_values(kitchen, stocked):
    a, b = stocked
    kitchen.default(a, "50")
    kitchen.pack(b, "75")
    sizes = {food: subject_key("purchase", food, "g", "", "") for food in (a, b)}
    before = {food: kitchen.explain("purchase.size", sizes[food]) for food in (a, b)}
    history = kitchen.dump()["observations"]
    merged = kitchen.merge(a, b)
    assert kitchen.explain("purchase.size", sizes[b])["value"] == "50"
    kitchen.part(merged)
    for food in (a, b):
        assert kitchen.explain("purchase.size", sizes[food]) == before[food]
    assert set(history) <= set(kitchen.dump()["observations"])


def test_an_undo_teaches_nothing(kitchen, mia):
    a, b = full_kitchen(kitchen, mia)
    capabilities = ("food.choice", "food.identity", "food.substitution", "purchase.size", "measurement.accounting",
                    "measurement.estimate", "stock.tracking", "display.personal_units")

    def taught():
        return sorted(observed["id"] for capability in capabilities
                      for observed in kitchen.get("/learning/export", capability=capability)["observations"])
    merged = kitchen.merge(a, b, "redirect")
    before = taught()
    assert before
    kitchen.part(merged)
    assert taught() == before
