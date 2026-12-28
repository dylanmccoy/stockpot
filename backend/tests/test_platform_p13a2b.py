"""P13A2b: a reviewed merge moves stock and saved values, stores the redirect and keeps a journal, all or nothing.

A merges into C unless a test says otherwise.
"""
from collections import Counter
import json
import sqlite3
from contextlib import closing

import pytest

from platform_app import food_redirects, merge_preview
from platform_app.database import read_transaction
from platform_app.preference_subjects import subject_key
from tests import test_platform_cook_prepared as cook_prepared, test_platform_e04c as prepared
from tests.food_references import FOOD_ID
from tests.platform_fixtures import (cook_session, discard_success, dish_of, installation, meal, measurement,
                                     platform, previewed, purge_preview, race_writes, restore_backup)
from tests.test_platform_e07a import member
from tests.test_platform_p13a1a import HERBS, only
from tests.test_platform_p13a1b import rows
from tests.test_platform_p13a2a import Kitchen as Reader

MERGE = "/api/foods/merges"
PANTRY = "category:pantry"


class Kitchen(Reader):
    """The foods, recipes and readers of P13A2a, merged through the route."""

    def reviewed(self, source, survivor, choice="keep", **decisions):
        """The body of a merge as this member would confirm it. An unnamed conflict takes `choice` where it can."""
        for conflict in self.preview(source, survivor, **decisions)["conflicts"]:
            if not conflict["decision"]:
                decisions[conflict["id"]] = choice if choice in conflict["allowed"] else conflict["allowed"][0]
        shown = self.preview(source, survivor, **decisions)
        assert shown["confirmable"]
        return {"operation_id": next(self.keys), "source_id": source, "survivor_id": survivor, "decisions": decisions,
                "preview_digest": shown["preview_digest"]}

    def confirm(self, body):
        return self.client.post(MERGE, json=body)

    def merge(self, source, survivor, choice="keep", **decisions):
        body = self.reviewed(source, survivor, choice, **decisions)
        shown = self.preview(source, survivor, **body["decisions"])
        response = self.confirm(body)
        assert response.status_code == 201, response.text
        # The survivor now holds what each bucket said, and needs a count only where that was said.
        assert {(row["unit"], row["state"], row["basis"]): (row["value"], bool(row["stale"]), bool(row["estimated"])) for row in
                map(dict, self.rows_of(shown["survivor"]["id"]))} == {
            (each["unit"], each["state"], each["basis"]): (each["total"] or "unknown", each["needs_count"], each["estimated"])
            for each in shown["buckets"]}
        return response.json()

    def rows_of(self, food):
        with self.engine.connect() as connection:
            return connection.exec_driver_sql("SELECT * FROM stock_balances WHERE food_id=? AND household_id=?",
                                              (food, self.actor["household_id"])).mappings().all()

    def refused(self, body, status, code):
        """This merge is refused with this code and nothing changes. Returns the message."""
        before = self.dump()
        response = self.confirm(body)
        assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
        assert self.dump() == before
        return response.json()["detail"]["message"]

    def journal(self, merge=None):
        found = only(self.query("""SELECT m.id,m.actor_id,m.created_at,m.source_id,m.survivor_id,m.decisions,m.effects,
            m.redirect_version,m.stock_sequence FROM food_merges m WHERE :id IS NULL OR m.id=:id""".replace(":id", "?"), merge, merge))
        names = "id actor_id created_at source_id survivor_id decisions effects redirect_version stock_sequence".split()
        found = dict(zip(names, found))
        return {**found, "decisions": json.loads(found["decisions"]), "effects": json.loads(found["effects"])}

    def row(self, food, unit="g"):
        """This food's own stored balance."""
        found = self.query("SELECT value,estimated,stale,version FROM stock_balances WHERE food_id=? AND unit=?", food, unit)
        return tuple(only(found)) if found else None

    def undo(self, food, change, version):
        return self.client.post("/api/stock/change", json={
            "operation_id": next(self.keys), "food_id": food, "action": "reverse", "reverse_id": change, "version": version,
            "reason": "Undo"})

    def like(self, client, name):
        """The same kitchen, as another member of the household sees it."""
        other = object.__new__(Kitchen)
        other.client, other.engine, other.path = client, self.engine, self.path
        me = self.query("SELECT id,household_id FROM users WHERE username=?", name)[0]
        other.actor, other.keys = {"id": me[0], "household_id": me[1]}, (f"{name}-{n}" for n in range(10_000))
        return other


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


@pytest.fixture
def mia(platform, kitchen):
    """Another member of the same household."""
    return kitchen.like(member(platform), "mia")


@pytest.fixture
def pair(kitchen):
    """A and C, each counted in grams."""
    a, c = kitchen.food("Garden scallions"), kitchen.food("Market scallions")
    for food in (a, c):
        kitchen.track(food, "quantity")
    return a, c


@pytest.fixture
def stocked(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "100")
    kitchen.stock(c, "150")
    return pair


def saved_under(kitchen, *foods):
    """Every setting, size, unit and manual choice still kept under one of these foods, for any member."""
    marks = ",".join("?" * len(foods))
    found = [*kitchen.query(f"SELECT target FROM stock_settings WHERE target IN ({marks})", *foods),
             *kitchen.query(f"SELECT food_id FROM purchase_defaults WHERE food_id IN ({marks})", *foods),
             *kitchen.query(f"SELECT food_key FROM measurement_preferences WHERE substr(food_key,4) IN ({marks})", *foods)]
    found += [row for row in kitchen.query("SELECT owner_id,capability,subject FROM learning_overrides")
              if any(food in row[2] for food in foods)]
    return found


# Stock


def test_a_merge_moves_stock_in_pairs(kitchen, stocked):
    a, c = stocked
    done = kitchen.merge(a, c)
    assert (done["source_id"], done["survivor_id"], done["version"], done["transfer_count"]) == (a, c, 1, 1)
    assert (kitchen.on_hand(c), kitchen.stored(c), kitchen.stored(a)) == ("250", "250", "0")
    assert kitchen.ledger(a)[-1] == ("transfer", "100", "0") and kitchen.ledger(c)[-1] == ("transfer", "150", "250")
    out, into = kitchen.query("SELECT id,first_id,merge_id,food_id FROM stock_changes WHERE action='transfer' ORDER BY sequence")
    assert (out[1], into[1], out[2], into[2], out[3], into[3]) == (None, out[0], done["id"], done["id"], a, c)


def test_a_bunch_moves_on_its_own(kitchen, stocked):
    a, c = stocked
    kitchen.stock(a, "1", "bunch")
    kitchen.stock(c, "3", state="frozen")
    done = kitchen.merge(a, c)
    held = {(row["unit"], row["state"]): row["value"] for row in only(kitchen.listed(c))["balances"]}
    assert held == {("g", ""): "250", ("bunch", ""): "1", ("g", "frozen"): "3"}
    assert done["transfer_count"] == 2
    assert (kitchen.stored(a, "bunch"), kitchen.stored(c, "bunch")) == ("0", "1")


def test_every_reader_sees_one_food_after_a_merge(kitchen, stocked):
    a, c = stocked
    soup = kitchen.cook("Soup", (a, "1000"))
    kitchen.merge(a, c)
    for food in (a, c):
        assert kitchen.get(f"/catalog/foods/{food}")["id"] == c
    found = [food["id"] for food in kitchen.get("/catalog/search", q="scallions")["foods"]]
    assert found.count(c) == 1 and a not in found
    assert [food["id"] for food in kitchen.get("/stock", q="scallions", view="all")["foods"]] == [c]
    row = only(kitchen.checked(soup)["stock_check"]["rows"])
    assert (row["food_id"], row["allocated"], row["shortfall"]) == (c, "250", "750")
    line = only(kitchen.shop(soup, kitchen.confirmed(soup))["lines"])
    assert (line["food_id"], line["shortfall"]) == (c, "750")
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    reviewed = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    assert only(only(reviewed["scopes"])["lines"])["available"] == "250"
    assert kitchen.on_hand(c) == "250"


def test_a_purchase_for_the_retired_food_reaches_the_survivor(kitchen, stocked):
    a, c = stocked
    soup = kitchen.cook("Soup", (a, "150"))
    shopping = kitchen.select(kitchen.shop(soup, kitchen.confirmed(soup)), purchase_amount="50")
    kitchen.merge(a, c)
    kitchen.send(f"/groceries/{shopping['id']}/receive", {
        "version": shopping["version"], "lines": [{"id": only(shopping["lines"])["id"], "amount": "50"}]})
    assert (kitchen.on_hand(c), kitchen.stored(a)) == ("300", "0")


def test_a_later_count_adds_one_line(kitchen, stocked):
    a, c = stocked
    kitchen.merge(a, c)

    def lines():
        return [change["action"] for change in kitchen.get(f"/stock/history/{c}")["changes"]]
    before = lines()
    kitchen.change(c, "recalibrate", "180")
    assert lines() == ["recalibrate", *before]
    kitchen.track(c, "presence")
    kitchen.change(c, "recalibrate", presence="low")
    kitchen.track(c, "quantity")
    assert kitchen.held(c)["stale"] and kitchen.row(a)[2] == 0
    kitchen.change(c, "recalibrate", "90")
    assert lines() == ["recalibrate", "mode", "recalibrate", "mode", "recalibrate", *before]
    assert (kitchen.on_hand(c), kitchen.held(c)["stale"]) == ("90", 0)


def test_an_emptied_food_without_stock_of_the_survivor_still_needs_a_count(kitchen, pair):
    """A counted 0 moves too. Left alone, it would answer for a survivor that was never counted."""
    a, c = pair
    kitchen.stock(a, "0")
    kitchen.merge(a, c)
    assert kitchen.row(c)[0] == "0"
    kitchen.track(c, "presence")
    kitchen.track(c, "quantity")
    assert kitchen.held(c)["stale"]
    kitchen.change(c, "recalibrate", "10")
    assert kitchen.on_hand(c) == "10"


@pytest.mark.parametrize("uncounted", ["a", "c"])
def test_a_needed_count_or_estimate_covers_the_total(kitchen, pair, uncounted):
    a, c = pair
    old = a if uncounted == "a" else c
    kitchen.stock(old, "100", estimated=True)
    kitchen.track(old, "presence")
    kitchen.track(old, "quantity")
    kitchen.stock(c if old == a else a, "150")
    assert only(kitchen.preview(a, c)["buckets"])["needs_count"]
    kitchen.merge(a, c)
    held = kitchen.held(c)
    assert (held["value"], held["stale"], held["estimated"]) == ("250", 1, 1)
    assert kitchen.row(a)[:3] == ("0", 0, 0)
    assert kitchen.ask_change(c, "remove", "10").status_code == 409


def test_differing_words_need_a_check_after_a_merge(kitchen):
    a, c = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", HERBS)
    kitchen.present(a, "low")
    kitchen.present(c, "available")
    kitchen.merge(a, c)
    shown = only(kitchen.listed(c))
    assert (shown["states"], only(shown["balances"])["value"], only(shown["balances"])["stale"]) == (["unknown"], "unknown", 1)
    assert kitchen.row(a, "presence") is None
    kitchen.change(c, "recalibrate", presence="low")
    assert only(kitchen.listed(c))["states"] == ["low"]
    assert [entry[0] for entry in kitchen.ledger(a)] == ["recalibrate", "transfer"]


def test_equal_words_stay_counted(kitchen):
    a, c, d = (kitchen.food(name, HERBS) for name in ("Garden thyme", "Thyme sprigs", "Lemon thyme"))
    kitchen.present(a, "low")
    kitchen.present(c, "low")
    kitchen.merge(a, c)
    assert only(kitchen.listed(c))["states"] == ["low"]
    kitchen.merge(c, d)
    assert only(kitchen.listed(d))["states"] == ["low"]
    assert kitchen.query("SELECT food_id FROM stock_balances") == [(d,)]


def test_an_untracked_unit_moves_too(kitchen):
    a, c = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", HERBS)
    kitchen.track(a, "quantity")
    kitchen.stock(a, "100")
    kitchen.present(c, "low")
    kitchen.merge(a, c)
    assert only(only(kitchen.listed(c))["balances"])["value"] == "low"
    assert kitchen.row(c) is not None and kitchen.row(c)[:3] == ("100", 0, 1)
    assert kitchen.row(a) is not None and kitchen.row(a)[0] == "0"
    kitchen.track(c, "quantity")
    assert kitchen.held(c)["stale"], "An amount that was not tracked needs a count first"


def test_an_older_change_cannot_be_undone_after_a_transfer(kitchen, stocked):
    a, c = stocked
    older = [kitchen.change(food, "add", "10")["id"] for food in (a, c)]
    kitchen.merge(a, c)
    moved = kitchen.query("SELECT id FROM stock_changes WHERE action='transfer'")
    before = kitchen.dump()
    for change in [*older, *(each for each, in moved)]:
        for food in (a, c):
            refused = kitchen.undo(food, change, kitchen.held(c)["version"])
            assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "blocked"), refused.text
    assert kitchen.dump() == before
    assert kitchen.undo(c, kitchen.change(c, "add", "5")["id"], kitchen.held(c)["version"]).status_code == 200
    assert kitchen.on_hand(c) == "270"


def test_versions_from_before_a_merge_are_old(kitchen, stocked):
    a, c = stocked
    alone, empty = kitchen.food("Spring onions A"), kitchen.food("Spring onions C")
    for food in (alone, empty):
        kitchen.track(food, "quantity")
    kitchen.stock(alone, "10")
    kitchen.default(a, "50")
    kitchen.default(c, "75")
    kitchen.default(alone, "20")
    kitchen.merge(a, c)
    kitchen.merge(alone, empty)
    for old, new, versions in ((a, c, (1,)), (alone, empty, (0, 1))):
        for food in (old, new):
            for version in versions:
                refused = kitchen.ask_change(food, "add", "5", version=version)
                assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "stock_changed")
                refused = kitchen.client.post("/api/groceries/purchase-defaults", json={
                    "operation_id": next(kitchen.keys), "food_id": food, "unit": "g", "state": "", "basis": "", "size": "60",
                    "version": version})
                assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "package_size_changed")


# Saved values


def test_the_chosen_size_is_the_survivors(kitchen, pair):
    a, c = pair
    kitchen.default(a, "75")
    kitchen.default(c, "50")
    asked = only(kitchen.preview(a, c)["conflicts"])["id"]
    kitchen.merge(a, c, **{asked: "redirect"})
    assert only(kitchen.get(f"/catalog/foods/{c}")["knowledge"]["purchase_defaults"])["size"] == "75"
    assert only(only(kitchen.listed(c))["package_sizes"])["size"] == "75"
    assert kitchen.query("SELECT food_id,size FROM purchase_defaults") == [(c, "75")]


@pytest.mark.parametrize("choice", ["keep", "redirect"])
def test_every_members_values_end_up_as_previewed(kitchen, mia, choice):
    """A and B are merged before, in an order that IDs alone would not give. Then both go into C."""
    a, b, c, leek, onion = (kitchen.food(name) for name in ("Scallions A", "Scallions B", "Scallions C", "Wild leek", "Onion"))
    for food in (a, b, c):
        kitchen.relate(food, leek)
        kitchen.relate(food, onion)
    kitchen.track(a, "quantity")
    kitchen.track(b, "presence")
    kitchen.default(a, "50")
    kitchen.default(b, "60", state="cut")
    kitchen.default(c, "70")
    kitchen.count_in(a, "Scallions A", "kg")
    kitchen.count_in(c, "Scallions C", "g")
    kitchen.pack(a, "10")
    kitchen.pack(c, "30")
    kitchen.prefer("food.choice", a, a)
    kitchen.prefer("food.choice", leek, a)
    mia.units(a, "oz")
    mia.units(b, "kg")
    mia.units(c, "g", "shopping")
    mia.units(a, "lb", "shopping")
    mia.units(a, "lb", "inventory")
    mia.prefer("food.choice", a, a)
    kitchen.merge(b, a, choice)
    assert saved_under(kitchen, b) == []
    body = kitchen.reviewed(a, c, choice)
    shown = kitchen.preview(a, c, **body["decisions"])
    assert kitchen.confirm(body).status_code == 201
    assert saved_under(kitchen, a, b) == []
    assert kitchen.query("SELECT value FROM learning_overrides WHERE subject=?", leek) == [(a,)], "A pick stays as saved"
    assert kitchen.explain("food.choice", leek)["value"] == c
    took = choice == "redirect"
    # What the preview says counts is what is read.
    for kind, stored in (("default", "SELECT size FROM purchase_defaults WHERE food_id=? ORDER BY size"),
                         ("accounting_unit", "SELECT unit FROM measurement_preferences WHERE food_key='id:'||?")):
        counts = [row["record"].get("size") or row["record"]["unit"] for row in rows(shown, kind) if row["treatment"] in ("keep", "move")]
        assert sorted(value for value, in kitchen.query(stored, c)) == sorted(counts), kind
    assert {row["size"] for row in only(kitchen.listed(c))["package_sizes"]} == {"50" if took else "70", "60"}
    assert only(kitchen.get(f"/catalog/foods/{c}")["knowledge"]["accounting"])["unit"] == ("kg" if took else "g")
    assert kitchen.query("SELECT value FROM learning_overrides WHERE capability='purchase.size'") == [("10" if took else "30",)]
    # Mia is not asked. Her own choice for a survivor stays, and one that only another food had carries over.
    read = {activity: mia.explain("display.personal_units", subject_key("display", activity, "food", c))["value"]
            for activity in ("cooking", "shopping", "inventory")}
    assert read == {"cooking": "oz", "shopping": "g", "inventory": "lb"}
    assert mia.explain("food.choice", c)["value"] == c


def test_a_carried_size_beats_a_manual_one(kitchen, pair):
    a, c = pair
    kitchen.default(a, "50")
    kitchen.pack(c, "75")
    assert only(rows(kitchen.preview(a, c), "manual_preference"))["treatment"] == "outranked"
    kitchen.merge(a, c)
    read = kitchen.explain("purchase.size", subject_key("purchase", c, "g", "", ""))
    assert (read["value"], read["origin"]) == ("50", "explicit_household")
    assert only(only(kitchen.listed(c))["package_sizes"])["size"] == "50"


@pytest.mark.parametrize("choice, by_hand, mode", [
    ("keep", None, "presence"), ("redirect", None, "quantity"), ("keep", "always", "always"), ("redirect", "always", "quantity")])
def test_the_survivor_is_tracked_as_proposed(kitchen, choice, by_hand, mode):
    a, c = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", HERBS)
    kitchen.track(a, "quantity")
    kitchen.stock(a, "100")
    kitchen.present(c, "low")
    if by_hand:
        kitchen.prefer("stock.tracking", HERBS, by_hand)
    body = kitchen.reviewed(a, c, choice)
    assert kitchen.preview(a, c, **body["decisions"])["tracking"]["proposed"] == mode
    kitchen.merge(a, c, **body["decisions"])
    shown = only(kitchen.listed(c))
    assert (shown["mode"], shown["origin"]) == (mode, "food" if choice == "redirect" else "manual_category" if by_hand else "curated")
    assert kitchen.query("SELECT target,mode FROM stock_settings") == ([(c, "quantity")] if choice == "redirect" else [])
    assert kitchen.journal()["effects"]["mode"] == {"source": "quantity", "survivor": by_hand or "presence", "after": mode}
    if choice == "redirect":
        assert kitchen.on_hand(c) == "100", "It was counted as this mode does, so it needs no new count"
        assert kitchen.query("SELECT before_value,after_value FROM stock_changes WHERE action='mode' AND food_id=? ORDER BY sequence",
                             c)[-1] == (by_hand or "presence", "quantity")


@pytest.mark.parametrize("change", ["setting", "category"])
def test_a_mode_change_asks_for_a_count_only_where_the_preview_does(kitchen, change):
    """C goes from words to grams. A was counted in grams all along, and C's own old grams were not read."""
    a, c, d = kitchen.food("Garden thyme", PANTRY), kitchen.food("Thyme sprigs", HERBS), kitchen.food("Dill pollen", HERBS)
    if change == "setting":
        kitchen.track(a, "quantity")
    kitchen.stock(a, "100")
    for food in (c, d):
        kitchen.present(food, "low")
    chosen = {"category": "redirect"} if change == "category" else {}
    kitchen.merge(a, c, "redirect", **chosen)
    assert only(kitchen.listed(c))["mode"] == "quantity"
    assert (kitchen.on_hand(c), kitchen.row(c, "presence")[2]) == ("100", 1)
    kitchen.track(d, "quantity")
    kitchen.stock(d, "50")
    kitchen.track(d, "presence")
    kitchen.merge(c, d, "redirect")
    assert kitchen.row(d)[:3] == ("150", 0, 1)


def test_a_changed_category_mode_needs_a_new_review(kitchen):
    a, c = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", HERBS)
    kitchen.track(a, "quantity")
    body = kitchen.reviewed(a, c)
    kitchen.prefer("stock.tracking", HERBS, "always")
    kitchen.refused(body, 409, "preview_changed")
    assert kitchen.preview(a, c, **body["decisions"])["tracking"]["kept"] == "always"


def test_a_chosen_category_moves_only_the_survivor(kitchen):
    a, c, other = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", PANTRY), kitchen.food("Wild rice", PANTRY)
    kitchen.track(HERBS, "always", "category")
    kitchen.track(PANTRY, "untracked", "category")
    settings = kitchen.query("SELECT * FROM stock_settings ORDER BY target")
    kitchen.merge(a, c, category="redirect")
    assert dict(kitchen.query("SELECT id,category_id FROM foods WHERE id IN (?,?,?)", a, c, other)) == {
        a: HERBS, c: HERBS, other: PANTRY}
    assert kitchen.query("SELECT * FROM stock_settings ORDER BY target") == settings
    assert (only(kitchen.listed(c))["mode"], only(kitchen.listed(other))["mode"]) == ("always", "untracked")
    moved = only([row for row in kitchen.journal()["effects"]["rows"] if row["table"] == "foods"])
    assert (moved["key"], moved["before"], moved["after"]) == ({"id": c}, {"category_id": PANTRY}, {"category_id": HERBS})


# Relationships


def test_a_retired_relationship_stops_here_only(platform):
    """Green onion can satisfy scallions out of the box, for every household."""
    alice, bob = Kitchen(platform), Kitchen(platform, "bob")
    shared = alice.query("SELECT id,source_id,target_id FROM food_relations WHERE household_id IS NULL AND kind='satisfies' ORDER BY id")
    relation, source, target = shared[0]
    leek = alice.food("Wild leek")
    alice.relate(leek, source)
    # Wild leek stands in for the source, and the source for the target. With the target merged into leek, that leads back.
    alice.merge(target, leek)
    assert alice.query("SELECT relation_id FROM retired_relations") == [(relation,)]
    for kitchen, food, counts in ((alice, leek, False), (bob, target, True)):
        relations = {each["id"] for each in kitchen.get(f"/catalog/foods/{food}")["relations"]}
        assert (relation in relations) is counts
        offered = [entry["relationships"] for entry in kitchen.get("/catalog/search", q=kitchen.name(food))["foods"]
                   if entry["id"] == source and entry.get("relationships")]
        assert (relation in {each["id"] for found in offered for each in found}) is counts
        allowed = kitchen.client.post("/api/learning/override", json={
            "operation_id": "allow", "capability": "food.choice", "subject": food, "value": source})
        assert allowed.status_code == (200 if counts else 422), allowed.text


def test_a_recipe_with_a_retired_relationship_saves(kitchen, pair):
    a, c = pair
    relation = kitchen.relate(a, c)
    made = kitchen.recipe("Soup", {"food": kitchen.name(a), "food_id": a, "amount": {"value": "100", "unit": "g"},
                                   "satisfaction": {"requested_food": kitchen.name(c), "relation_id": relation}})
    kitchen.merge(a, c)
    assert kitchen.query("SELECT relation_id FROM retired_relations") == [(relation,)]
    again = kitchen.put(f"/recipes/{made['id']}", {
        "base_revision": made["revision_id"], "document": {**made["document"], "title": "Better soup"}})
    assert again["document"]["ingredients"] == made["document"]["ingredients"]


def test_a_later_merge_asks_only_what_is_new(kitchen, pair):
    a, c = pair
    leek, d = kitchen.food("Wild leek"), kitchen.food("Spring onions")
    twice = [kitchen.relate(food, leek) for food in (a, c)]
    loop = kitchen.relate(a, c)
    kitchen.default(a, "50")
    kitchen.default(c, "75")
    assert Counter(conflict["kind"] for conflict in kitchen.preview(a, c)["conflicts"]) == {"duplicate": 1, "self_link": 1, "default": 1}
    kitchen.merge(a, c)
    for pair_of in ((c, d), (d, c), (a, leek)):
        shown = kitchen.preview(*pair_of)
        asked = [conflict for conflict in shown["conflicts"] if {row["ref"] for row in conflict["rows"]} & {twice[0], loop}]
        assert asked == [], pair_of
        gone = {row["id"]: row["treatment"] for row in rows(shown, "relationship") if row["id"] in (twice[0], loop)}
        assert set(gone.values()) == {"retire"}
    assert kitchen.preview(c, d)["conflicts"] == []
    kitchen.merge(c, d)
    assert len(kitchen.query("SELECT * FROM retired_relations")) == 2


@pytest.mark.parametrize("choice", ["keep", "redirect"])
def test_the_chosen_duplicate_counts(kitchen, pair, choice):
    a, c = pair
    leek = kitchen.food("Wild leek")
    ratio = {"requested_unit": "g", "substitute_unit": "g"}
    theirs = kitchen.relate(a, leek, "substitute", quantity_factor="2", **ratio)
    ours = kitchen.relate(c, leek, "substitute", quantity_factor="1", **ratio)
    kitchen.merge(a, c, choice)
    relation = only(kitchen.get(f"/catalog/foods/{c}")["relations"])
    assert (relation["id"], relation["quantity_factor"], relation["source_id"]) == (
        (theirs, "2", c) if choice == "redirect" else (ours, "1", c))


# What stays


def test_history_reads_the_same_after_a_merge(kitchen, stocked):
    a, c = stocked
    for food, source in ((a, "kitchen scale"), (c, "shop label")):
        measurement(kitchen.client, {"id": food, "name": kitchen.name(food)}, source, source=source)
    for _ in range(4):
        kitchen.count_in(a, kitchen.name(a), "oz", state="chopped")
    soup = kitchen.cook("Soup", (a, "10"))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    reviewed = kitchen.review(soup, kitchen.confirmed(soup))
    kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    tables = ("revisions", "measurement_evidence", "observations", "cook_records", "cook_sessions", "stock_changes",
              "learning_resets", "food_aliases", "food_relations")
    before = kitchen.dump()
    kitchen.merge(a, c)
    after = kitchen.dump()
    for table in tables:
        assert set(before[table]) <= set(after[table]), table
        added = 2 if table == "stock_changes" else 1 if table == "observations" else 0
        assert len(after[table]) == len(before[table]) + added, table
    assert only(only(kitchen.get(f"/cook-sessions/{session['id']}")["snapshot"]["dishes"])["requirements"])["food"] == "Garden scallions"
    evidence = {entry["source"]: entry["food_id"] for entry in kitchen.get(f"/catalog/foods/{c}")["knowledge"]["evidence"]}
    assert evidence == {"kitchen scale": a, "shop label": c}
    read = [each["unit"] for each in kitchen.get(f"/catalog/foods/{c}")["knowledge"]["accounting"] if each["state"] == "chopped"]
    assert read == ["oz"]
    assert set(before["observations"]) <= set(kitchen.dump()["observations"])


def test_saved_lists_plans_and_meals_are_not_rewritten(kitchen, stocked):
    a, c = stocked
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    soup = kitchen.cook("Soup", (leek, "1000"))
    kitchen.shop(soup, kitchen.plan(soup, a))
    dishes = [dish_of(soup, selections=kitchen.selections(soup, a), id=None)]
    meal(kitchen.client, dishes, multiplier="1")
    before = kitchen.dump()
    kitchen.merge(a, c)
    after = kitchen.dump()
    kept = ("grocery_lists", "cook_plans", "meals", "meal_dishes", "grocery_meals")
    assert before["grocery_lists"] and before["cook_plans"] and before["meal_dishes"]
    assert {table: after[table] for table in kept} == {table: before[table] for table in kept}
    assert only(kitchen.checked(soup)["stock_check"]["rows"])["food_id"] == c


def test_saved_meals_keep_their_batches(kitchen, stocked):
    from tests.test_platform_e04b import use
    a, c = stocked
    sauce = kitchen.cook("Sauce", (a, "50"), outputs=[{"label": "Sauce", "yield": {"amount": "400", "unit": "g"}}])
    pasta = kitchen.recipe("Pasta", components=[use(sauce, "100", "g")])
    choices = [{"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
                "output_id": sauce["document"]["outputs"][0]["id"], "sourcing": "make_all", "selections": kitchen.selections(sauce, a)}]
    dish = dish_of(pasta, id="pasta", component_choices=choices)

    def batches():
        shown = kitchen.client.post("/api/meals/preview", json={"multiplier": "1", "dishes": [dish]}).json()
        return [batch["batch_id"] for each in shown["plan"]["dishes"] for batch in each["batches"]]
    before = batches()
    kitchen.merge(a, c)
    assert before and batches() == before


@pytest.mark.parametrize("curated_side", ["source", "survivor"])
def test_curated_foods_stay_as_they_are(platform, curated_side):
    alice, bob = Kitchen(platform), Kitchen(platform, "bob")
    curated, mine = "food:green-onion", alice.food("Allotment onions")
    for kitchen in (alice, bob):
        kitchen.track(curated, "quantity")
        kitchen.stock(curated, "100")
        kitchen.default(curated, "50")
    alice.track(mine, "quantity")
    alice.stock(mine, "150")
    shared = """SELECT * FROM {} WHERE household_id IS NULL ORDER BY id"""
    before = [alice.query(shared.format(table)) for table in ("foods", "food_aliases", "food_relations", "food_categories")]
    theirs = [bob.get(url) for url in (f"/catalog/foods/{curated}", "/stock?view=all", "/catalog/search?q=onion")]
    pair_of = (curated, mine) if curated_side == "source" else (mine, curated)
    alice.merge(*pair_of)
    assert alice.on_hand(pair_of[1]) == "250"
    assert [alice.query(shared.format(table)) for table in ("foods", "food_aliases", "food_relations", "food_categories")] == before
    assert [bob.get(url) for url in (f"/catalog/foods/{curated}", "/stock?view=all", "/catalog/search?q=onion")] == theirs


# The journal


def test_the_journal_says_what_was_and_what_became_of_it(kitchen, mia, stocked):
    a, c = stocked
    kitchen.default(a, "50")
    kitchen.default(c, "75")
    mia.units(a, "oz")
    soup = kitchen.cook("Soup", (a, "1000"))
    plan = kitchen.plan(soup, a)
    hers = mia.plan(soup, a)
    shopping = mia.shop(soup, hers)
    dinner = meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, a))])
    review = kitchen.review(soup, plan)
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    asked = kitchen.reviewed(a, c)
    done = kitchen.confirm(asked).json()
    found = kitchen.journal(done["id"])
    assert (found["actor_id"], found["source_id"], found["survivor_id"], found["redirect_version"]) == (kitchen.actor["id"], a, c, 1)
    assert found["created_at"] == done["created_at"] and found["decisions"] == asked["decisions"] != {}
    assert found["stock_sequence"] == kitchen.query("SELECT MAX(sequence) FROM stock_changes")[0][0]
    assert found["effects"]["mode"] == {"source": "quantity", "survivor": "quantity", "after": "quantity"}
    place = {"unit": "g", "state": "", "basis": ""}
    changed = {(row["table"], json.dumps(row["key"], sort_keys=True)): (row["before"], row["after"]) for row in found["effects"]["rows"]}

    def at(table, **key):
        return changed.pop((table, json.dumps(key, sort_keys=True)))
    plain = {"estimated": 0, "stale": 0}
    assert at("stock_balances", food_id=a, **place) == ({"value": "100", "version": 1, **plain}, {"value": "0", "version": 2, **plain})
    assert at("stock_balances", food_id=c, **place) == ({"value": "150", "version": 1, **plain}, {"value": "250", "version": 2, **plain})
    assert at("purchase_defaults", food_id=a, **place) == ({"size": "50", "version": 1}, None)
    assert at("purchase_defaults", food_id=c, **place) == ({"size": "75", "version": 1}, {"size": "75", "version": 3})
    assert at("stock_settings", scope="food", target=a) == ({"mode": "quantity", "version": 1}, None)
    assert at("stock_settings", scope="food", target=c) == ({"mode": "quantity", "version": 1}, {"mode": "quantity", "version": 3})
    units = {"owner_id": mia.actor["id"], "capability": "display.personal_units"}
    assert at("learning_overrides", **units, subject=subject_key("display", "cooking", "food", a)) == ({"value": "oz"}, None)
    assert at("learning_overrides", **units, subject=subject_key("display", "cooking", "food", c)) == (None, {"value": "oz"})
    assert changed == {}
    # Every record that still names the retired food, also mia's, and none that never changes.
    open_ones = {(row["kind"], json.dumps(row["ref"]), row["owner_id"]): row.get("version") for row in found["effects"]["references"]}
    me, her = kitchen.actor["id"], mia.actor["id"]
    recipe = json.dumps({"recipe_id": soup["id"]})
    assert open_ones == {
        ("cooking_plan", recipe, me): plan["version"], ("cooking_plan", recipe, her): hers["version"], ("grocery_list", json.dumps(shopping["id"]), her): 1,
        ("meal", json.dumps(dinner["id"]), None): 1, ("cook_review", json.dumps(review["id"]), me): None,
        ("cook_session", json.dumps(session["id"]), None): 1}
    assert {row["group"] for row in found["effects"]["references"]} == {"editable", "pinned"}
    assert all(("hash" in row) != ("version" in row) for row in found["effects"]["references"])
    with pytest.raises(Exception, match="immutable"), kitchen.engine.begin() as db:
        db.exec_driver_sql("UPDATE food_merges SET effects='{}'")


def test_a_journal_never_holds_a_recipe_back(kitchen, stocked):
    a, c = stocked
    made = kitchen.cook("Secret soup", (a, "100"))
    plan = kitchen.plan(made, a)
    kitchen.merge(a, c)
    held = json.dumps(kitchen.journal())
    assert made["id"] in held and "Secret" not in held and "scallions" not in held
    gone = kitchen.client.request("DELETE", f"/api/recipes/{made['id']}/cooking-plan", json={
        "operation_id": "gone", "version": plan["version"]})
    assert gone.is_success, gone.text
    kitchen.send(f"/recipes/{made['id']}/archive", {"base_revision": made["revision_id"]})
    seen = purge_preview(kitchen.client, f"/api/recipes/{made['id']}")
    purged = kitchen.client.post(f"/api/recipes/{made['id']}/purge", json={
        "operation_id": "purge", "base_revision": made["revision_id"], "preview_digest": seen["preview_digest"]})
    assert purged.status_code == 200, purged.text
    assert kitchen.query("SELECT id FROM recipes") == [] and kitchen.on_hand(c) == "250"


# Chains


def test_a_second_merge_extends_the_chain(kitchen, stocked):
    a, c = stocked
    d = kitchen.food("Spring onions")
    kitchen.track(d, "quantity")
    kitchen.stock(d, "5")
    first = kitchen.merge(a, c)
    # The retired food is named, and the food it stands for now is merged.
    second = kitchen.merge(a, d)
    assert (first["survivor_id"], second["source_id"], second["survivor_id"]) == (c, c, d)
    with read_transaction(kitchen.engine) as connection:
        assert food_redirects.saved(connection, kitchen.actor["household_id"]) == {a: c, c: d}
    assert {kitchen.get(f"/catalog/foods/{food}")["id"] for food in (a, c, d)} == {d}
    assert (kitchen.on_hand(d), kitchen.stored(a), kitchen.stored(c), second["transfer_count"]) == ("255", "0", "0", 1)
    assert saved_under(kitchen, a, c) == []


def test_a_merge_back_is_refused(kitchen, stocked):
    a, c = stocked
    d = kitchen.food("Spring onions")
    kitchen.merge(a, c)
    kitchen.merge(c, d)
    for source, survivor in ((d, a), (c, a), (d, c), (a, d)):
        body = {"operation_id": next(kitchen.keys), "source_id": source, "survivor_id": survivor, "decisions": {},
                "preview_digest": "0" * 64}
        assert "already the same one" in kitchen.refused(body, 422, "invalid_request")


# Revalidation and recovery


def test_an_open_conflict_is_refused(kitchen, stocked):
    a, c = stocked
    kitchen.default(a, "50")
    kitchen.default(c, "75")
    shown = kitchen.preview(a, c)
    assert not shown["confirmable"]
    body = {"operation_id": "open", "source_id": a, "survivor_id": c, "preview_digest": shown["preview_digest"]}
    assert "Decide every conflict" in kitchen.refused(body, 422, "invalid_request")
    fresh, dried = (kitchen.food("Dill pollen", form=form) for form in ("fresh", "dried"))
    shown = kitchen.preview(fresh, dried)
    body = {"operation_id": "forms", "source_id": fresh, "survivor_id": dried, "preview_digest": shown["preview_digest"]}
    kitchen.refused(body, 422, "invalid_request")


def test_a_decision_without_its_conflict_is_stale(kitchen, stocked):
    a, c = stocked
    kitchen.default(a, "50")
    kitchen.default(c, "75")
    body = kitchen.reviewed(a, c)
    kitchen.default(a, "75", version=1)
    assert kitchen.refused(body, 409, "preview_changed") == "These foods changed. Preview the merge again."


def test_a_purchase_racing_a_merge_wins_or_waits(kitchen, stocked):
    a, c = stocked
    body = kitchen.reviewed(a, c)
    bought = {"operation_id": "bought", "food_id": a, "action": "add", "version": 1, "amount": "50", "unit": "g", "reason": "Bought"}
    merged, purchase = race_writes(kitchen.engine, lambda: kitchen.confirm(body),
                                   lambda: kitchen.client.post("/api/stock/change", json=bought))
    assert sorted((merged.status_code, purchase.status_code)) in ([200, 409], [201, 409])
    if merged.status_code == 409:
        assert merged.json()["detail"]["code"] == "preview_changed"
        assert (kitchen.on_hand(a), kitchen.on_hand(c)) == ("150", "150")
        assert not kitchen.query("SELECT * FROM food_redirects")
    else:
        assert purchase.json()["detail"]["code"] == "stock_changed" and kitchen.on_hand(c) == "250"


def test_a_last_second_purchase_needs_a_new_review(kitchen, stocked):
    a, c = stocked
    body = kitchen.reviewed(a, c)
    kitchen.change(a, "add", "50")
    kitchen.refused(body, 409, "preview_changed")
    kitchen.merge(a, c)
    assert kitchen.on_hand(c) == "300"


def test_a_changed_record_needs_a_new_review(kitchen, mia, stocked):
    a, c = stocked
    soup = kitchen.cook("Soup", (a, "1000"))
    shopping = mia.shop(soup, mia.confirmed(soup))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    changes = [
        lambda: mia.select(shopping, purchase_amount="50"),
        lambda: mia.units(a, "oz"),
        lambda: kitchen.pack(a, "60"),
        lambda: kitchen.pack(a, "61"),
        lambda: kitchen.review(soup, kitchen.confirmed(soup)),
        lambda: kitchen.send(f"/cook-sessions/{session['id']}/abandon", {"version": 1}),
        lambda: kitchen.count_in(c, kitchen.name(c), "oz")]
    for number, change in enumerate(changes):
        body = kitchen.reviewed(a, c)
        change()
        assert kitchen.refused(body, 409, "preview_changed") == "These foods changed. Preview the merge again.", number
    kitchen.merge(a, c)


def test_a_foreign_food_blocks_a_merge(platform):
    alice, bob = Kitchen(platform), Kitchen(platform, "bob")
    a, c = alice.pair()
    foreign = bob.food("Secret truffle")
    body = {"operation_id": "foreign", "source_id": a, "survivor_id": c, "decisions": {}, "preview_digest": "0" * 64}
    for changed in ({"source_id": foreign}, {"survivor_id": foreign}):
        assert alice.refused({**body, **changed}, 404, "not_found") == "Catalog item not found"
    good = alice.reviewed(a, c)
    # A redirect to another household's food, as no write can leave it.
    with alice.engine.begin() as db:
        db.exec_driver_sql("INSERT INTO food_redirects VALUES (?,?,?,1)", (alice.actor["household_id"], a, foreign))
    assert alice.refused(good, 404, "not_found") == "Catalog item not found"


def full_kitchen(kitchen, mia):
    """A pair whose merge writes to every table a merge can write to."""
    a, c = kitchen.food("Garden scallions", HERBS), kitchen.food("Market scallions")
    kitchen.track(a, "quantity")
    kitchen.track(c, "presence")
    kitchen.present(c, "low")
    for food, amount in ((a, "100"), (c, "150")):
        kitchen.track(food, "quantity")
        kitchen.stock(food, amount)
        kitchen.default(food, amount)
        kitchen.count_in(food, kitchen.name(food), "g" if food == a else "kg")
        kitchen.pack(food, amount)
        mia.units(food, "oz")
    kitchen.track(a, "presence")
    kitchen.present(a, "low")
    kitchen.relate(a, c)
    soup = kitchen.cook("Soup", (a, "100"))
    mia.shop(soup, mia.plan(soup, a, scale="100"))
    return a, c


def fail_every_write(kitchen, saved, act, look):
    """Make each kind of write that `act` runs fail once, and see that nothing of it stays. Returns the tables.

    The file at the start is copied to `saved`. A first run, with a trigger on every table, tells which writes there are.
    """
    shown, before = look(), kitchen.dump()
    with closing(sqlite3.connect(kitchen.path)) as live, closing(sqlite3.connect(saved)) as start:
        live.backup(start)
        # SQLite takes no trigger on a full-text table and can crash with one beside it.
        tables = [name for name, in live.execute(
            "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' AND name<>'platform_version'")]
        live.execute("CREATE TABLE fixture_writes (name TEXT, event TEXT)")
        for table in tables:
            for event in ("INSERT", "UPDATE", "DELETE"):
                live.execute(f"CREATE TRIGGER fixture_{event}_{table} AFTER {event} ON {table} "
                             f"BEGIN INSERT INTO fixture_writes VALUES ('{table}','{event}'); END")
        live.commit()
    response = act()
    assert response.is_success, response.text
    writes = kitchen.query("SELECT DISTINCT name, event FROM fixture_writes ORDER BY 1, 2")
    with closing(sqlite3.connect(saved)) as start, closing(sqlite3.connect(kitchen.path)) as live:
        start.backup(live)
    assert kitchen.dump() == before
    for table, event in writes:
        with kitchen.engine.begin() as db:
            db.exec_driver_sql(f"CREATE TRIGGER fixture_failure AFTER {event} ON {table} BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        with pytest.raises(Exception, match="fixture failure"):
            act()
        with kitchen.engine.begin() as db:
            db.exec_driver_sql("DROP TRIGGER fixture_failure")
        assert kitchen.dump() == before, (table, event)
        assert look() == shown
    return {table for table, _ in writes}


@pytest.mark.long
def test_a_failure_at_any_write_changes_nothing(kitchen, mia, tmp_path):
    """Each statement that the merge runs is made to fail once, from the first transfer to the saved reply."""
    a, c = full_kitchen(kitchen, mia)
    body = kitchen.reviewed(a, c, "redirect")
    assert fail_every_write(kitchen, tmp_path / "start.sqlite", lambda: kitchen.confirm(body),
                            lambda: kitchen.preview(a, c, **body["decisions"])) == {
        "stock_balances", "stock_changes", "stock_settings", "purchase_defaults", "measurement_preferences", "learning_overrides",
        "foods", "retired_relations", "food_redirects", "food_merges", "operations", "observations", "learning_observation_order"}
    assert kitchen.confirm(body).status_code == 201


def test_a_repeated_merge_returns_its_first_reply(kitchen, stocked):
    a, c = stocked
    d = kitchen.food("Spring onions")
    body = kitchen.reviewed(a, c)
    discard_success(lambda: kitchen.confirm(body))
    first = kitchen.confirm(body)
    assert first.status_code == 201 and first.json()["id"] == kitchen.journal()["id"]
    observed = "SELECT COUNT(*) FROM observations WHERE json_extract(envelope,'$.action')='catalog.food.merged'"
    assert kitchen.query(observed) == [(1,)]
    kitchen.merge(c, d)
    before = kitchen.dump()
    assert kitchen.confirm(body).json() == first.json()
    for changed in ({"survivor_id": d}, {"source_id": d}, {"decisions": {"form": "keep"}}, {"preview_digest": "1" * 64}):
        kitchen.refused({**body, **changed}, 409, "key_reused")
    assert kitchen.dump() == before and kitchen.query(observed) == [(2,)]


@pytest.mark.parametrize("direction", ["same", "opposite", "same key"])
def test_two_merges_at_once_make_one(kitchen, mia, stocked, direction):
    a, c = stocked
    mine = kitchen.reviewed(a, c)
    if direction == "same key":
        send, hers = kitchen.confirm, mine
    else:
        send, hers = mia.confirm, mia.reviewed(*((c, a) if direction == "opposite" else (a, c)))
    replies = race_writes(kitchen.engine, lambda: kitchen.confirm(mine), lambda: send(hers))
    if direction == "same key":
        assert [reply.status_code for reply in replies] == [201, 201] and replies[0].json() == replies[1].json()
    else:
        assert sorted(reply.status_code for reply in replies) == [201, 422]
        lost = next(reply for reply in replies if reply.status_code == 422)
        assert "already the same one" in lost.json()["detail"]["message"]
    assert len(kitchen.query("SELECT * FROM food_redirects")) == len(kitchen.query("SELECT * FROM food_merges")) == 1
    assert len(kitchen.query("SELECT * FROM stock_changes WHERE action='transfer'")) == 2
    assert kitchen.on_hand(kitchen.journal()["survivor_id"]) == "250"


def test_a_cook_reviewed_before_a_merge_takes_once(kitchen, stocked):
    a, c = stocked
    soup, stew = kitchen.cook("Soup", (a, "100")), kitchen.cook("Stew", (a, "30"))
    single = kitchen.review(soup, kitchen.confirmed(soup))
    session = cook_session(kitchen.client, [dish_of(stew, id="stew")])
    url = f"/cook-sessions/{session['id']}"
    old = kitchen.send(url + "/cook-reviews", {"version": 1})
    kitchen.merge(a, c)
    for _ in range(2):
        response = kitchen.client.post("/api/cook-records", json={"operation_id": "single", "review_id": single["id"]})
        assert response.is_success, response.text
    assert (kitchen.on_hand(c), kitchen.stored(a)) == ("150", "0")
    before = kitchen.dump()
    asked = {"operation_id": "old", "version": 1, "review_id": old["id"], "deduct": True, "edits": []}
    refused = kitchen.client.post("/api" + url + "/complete", json=asked)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "stock_changed")
    assert kitchen.dump() == before
    new = kitchen.send(url + "/cook-reviews", {"version": 1})
    kitchen.send(url + "/complete", {"version": 1, "review_id": new["id"], "deduct": True, "edits": []})
    assert (kitchen.on_hand(c), kitchen.stored(a)) == ("120", "0")


def test_an_open_review_that_holds_prepared_stock_follows_a_merge(kitchen):
    """The plan takes 60 g of 100 g sauce and keeps 30 g more for it. Another line wants 300 g of the other sauce."""
    client = kitchen.client
    old = prepared.stocked(client, "100")
    kept = prepared.prepared_food(client, "Kitchen sauce")
    prepared.count(client, kept, "200")
    red, dinner, (path,) = prepared.direct(client, old, ("60",), ingredients=[cook_prepared.reading("300 g kitchen sauce", kept)])
    cook_prepared.saved(client, dinner, 0, [prepared.chosen(path, red, stock_amount="90")])
    reviewed = cook_prepared.review(client, dinner)
    kitchen.merge(old, kept)
    for _ in range(2):
        cook = cook_prepared.record(client, reviewed)
        assert [effect["actual"] for effect in cook["effects"]] == ["60", "210"]
        assert (kitchen.on_hand(kept), kitchen.stored(old)) == ("30", "0")


def test_a_merge_survives_restart_and_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    names = ("food_merges", "retired_relations", "food_redirects", "stock_changes", "stock_balances", "purchase_defaults")
    with installation(path) as instance:
        k = Kitchen(instance)
        a, c = k.food("Garden scallions"), k.food("Market scallions")
        for food, amount in ((a, "100"), (c, "150")):
            k.track(food, "quantity")
            k.stock(food, amount)
        k.stock(a, "1", "bunch")
        k.relate(a, c)
        done = k.merge(a, c)
        saved = {name: k.dump()[name] for name in names}
        assert all(saved[name] for name in names if name != "purchase_defaults") and done["transfer_count"] == 2
    restored = tmp_path / "restored.sqlite"

    def check(instance):
        again = Kitchen(instance, client=instance.login())
        assert {name: again.dump()[name] for name in names} == saved
        for food in (a, c):
            assert again.get(f"/catalog/foods/{food}")["id"] == c
        assert {row["unit"]: row["value"] for row in only(again.listed(c))["balances"]} == {"g": "250", "bunch": "1"}
        assert again.get(f"/catalog/foods/{c}")["relations"] == []
    with installation(path) as instance:
        check(instance)
    restore_backup(path, restored)
    with installation(restored) as instance:
        check(instance)


# Requests, privacy and learning


def test_an_invalid_merge_is_refused(kitchen, stocked):
    a, c = stocked
    body = kitchen.reviewed(a, c)
    for changed in ({"extra": 1}, {"decisions": {"form": "merge"}}, {"decisions": None}, {"source_id": ""}, {"preview_digest": ""}):
        kitchen.refused({**body, **changed}, 422, "invalid_request")
    for name in ("preview_digest", "source_id", "survivor_id", "operation_id"):
        kitchen.refused({key: value for key, value in body.items() if key != name}, 422, "invalid_request")


def test_deciding_writes_nothing(kitchen, mia):
    a, c = full_kitchen(kitchen, mia)
    before = kitchen.dump()
    for choice in ("keep", "redirect"):
        kitchen.reviewed(a, c, choice)
    assert kitchen.dump() == before


def test_a_merge_says_nothing_about_another_member(kitchen, mia, stocked):
    a, c = stocked
    soup = kitchen.cook("Soup", (a, "1000"))
    plan = mia.plan(soup, a)
    shopping = mia.shop(soup, plan)
    mia.units(a, "oz")
    mia.prefer("food.choice", a, a)
    private = (mia.actor["id"], "mia", shopping["id"], "display.personal_units", '"oz"', soup["id"], "Soup")
    body = kitchen.reviewed(a, c)
    mia.units(a, "lb")
    refused = kitchen.confirm(body)
    done = kitchen.merge(a, c)
    replayed = [refused.json(), done, kitchen.get(f"/stock/history/{c}")]
    saved = kitchen.query("SELECT envelope FROM observations WHERE json_extract(envelope,'$.action')='catalog.food.merged'")
    for told in [*replayed, *(json.loads(envelope) for envelope, in saved)]:
        assert not [word for word in private if word in json.dumps(told)]
    assert done.keys() == {"id", "created_at", "source_id", "survivor_id", "version", "transfer_count"}


def test_a_merge_teaches_nothing(kitchen, mia):
    a, c = full_kitchen(kitchen, mia)
    capabilities = ("food.choice", "food.identity", "food.substitution", "purchase.size", "measurement.accounting",
                    "measurement.estimate", "stock.tracking", "display.personal_units")

    def taught():
        # An export names the food as it reads now, so only what was observed is compared.
        return Counter(observed["id"] for capability in capabilities
                       for observed in kitchen.get("/learning/export", capability=capability)["observations"])
    before = taught()
    assert before
    kitchen.merge(a, c, "redirect")
    assert taught() == before


def test_the_journal_columns_can_name_foods():
    """Whatever follows a food through the tables also finds the journal."""
    assert set(FOOD_ID["food_merges"].split()) == {"source_id", "survivor_id", "decisions", "effects"}
    assert "food_merge" not in merge_preview.KINDS
