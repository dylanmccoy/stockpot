"""P13B2: a merge that cannot be undone is split, once the member says what belongs to which food.

A merges into B. A had 100 g and one bunch and B had 150 g. Then 50 g was bought and 40 g used, unless a test
says otherwise.
"""
from contextlib import closing
import json
import sqlite3

import pytest

from platform_app.preference_subjects import subject_key
from tests.platform_fixtures import (cook_session, discard_success, dish_of, installation, meal, measurement,  # noqa: F401
                                     platform, previewed, purge_preview, race_writes, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e07a import member
from tests.test_platform_p13a1a import HERBS, only
from tests.test_platform_p13a2b import full_kitchen
from tests.test_platform_p13b1 import Kitchen as Parting


class Kitchen(Parting):
    """The foods and merges of P13B1, which can be split through the route."""

    def asked(self, merge, *assignments):
        """The preview of a split with these answers."""
        response = self.client.post(f"/api/foods/merges/{merge['id']}/split/preview", json={"assignments": list(assignments)})
        assert response.status_code == 200, response.text
        return response.json()

    def questions(self, merge, kind=None):
        return [each for each in self.asked(merge)["questions"] if kind in (None, each["kind"])]

    def shares(self, merge, a="100", b="160", unit="g"):
        """The answer that gives A and B these amounts, or words, of one shared balance."""
        question = only([each for each in self.questions(merge, "balance") if each["unit"] == unit])
        source, survivor = question["foods"]
        return {"id": question["id"], "shares": {source: a, survivor: b}}

    def name_food(self, merge, food, kind, **wanted):
        """The answers that give one food to every question of this kind."""
        found = [each for each in self.questions(merge, kind) if all(each.get(name) == value for name, value in wanted.items())]
        assert found, kind
        return [{"id": each["id"], "food_id": food} for each in found]

    def split_body(self, merge, *assignments):
        return {"operation_id": next(self.keys), "assignments": list(assignments),
                "preview_digest": self.asked(merge, *assignments)["preview_digest"]}

    def ask_split(self, merge, body):
        return self.client.post(f"/api/foods/merges/{merge['id']}/split", json=body)

    def split(self, merge, *assignments):
        """Split the merge, and check that both foods then hold what the preview said."""
        shown = self.asked(merge, *assignments)
        assert shown["confirmable"], shown["missing"]
        response = self.ask_split(merge, self.split_body(merge, *assignments))
        assert response.status_code == 200, response.text
        for balance in shown["balances"]:
            for side in ("source", "survivor"):
                held = [row for row in self.rows_of(shown[side]["id"])
                        if all(row[name] == balance[name] for name in ("unit", "state", "basis"))]
                assert [(row["value"], bool(row["estimated"]), bool(row["stale"])) for row in held] == (
                    [tuple(balance[side].values())] if balance[side] else []), (side, balance)
        return response.json()

    def refused_split(self, merge, status, code, *assignments, **changes):
        """This split is refused with this code and nothing changes. Returns the reason."""
        body, before = {**self.split_body(merge), "assignments": list(assignments), **changes}, self.dump()
        response = self.ask_split(merge, body)
        assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
        assert self.dump() == before
        return response.json()["detail"]

    def use_up(self, food, amount="40", title="Soup"):
        """Cook this much of a food and record it."""
        soup = self.cook(title, (food, amount))
        return self.send("/cook-records", {"review_id": self.review(soup, self.confirmed(soup))["id"]})

    def like(self, client, name):
        other = super().like(client, name)
        other.__class__ = Kitchen
        return other


@pytest.fixture
def kitchen(platform):  # noqa: F811
    return Kitchen(platform)


@pytest.fixture
def mia(platform, kitchen):  # noqa: F811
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


@pytest.fixture
def changed(kitchen, stocked, merged):
    """The merge, after 50 g were bought and 40 g used."""
    kitchen.buy(stocked[1])
    kitchen.use_up(stocked[1])
    return merged


# Amounts


@pytest.mark.parametrize(("shares", "estimated"), [(("100", "160"), False), (("260/3", "520/3"), False), (("0", "260"), False),
                                                   (("260", "0"), False), (("100", "160"), True)])
def test_a_split_gives_each_food_its_share(kitchen, stocked, merged, shares, estimated):
    a, b = stocked
    kitchen.buy(b, estimated=estimated)
    kitchen.change(b, "remove", "40") if estimated else kitchen.use_up(b)
    question = only(kitchen.questions(merged, "balance"))
    assert (question["now"], question["had"], question["left"], question["shares"], question["required"]) == (
        "260", {a: "100", b: "150"}, "260", None, True)
    answer = kitchen.shares(merged, *shares)
    shown = kitchen.asked(merged, answer)
    assert (shown["confirmable"], shown["missing"], only([each for each in shown["questions"] if each["kind"] == "balance"])["left"]) == (True, [], "0")
    done = kitchen.split(merged, answer)
    assert (done["id"], done["source_id"], done["survivor_id"]) == (merged["id"], a, b)
    assert (kitchen.grams(a), kitchen.grams(b)) == shares
    assert (kitchen.held(a)["estimated"], kitchen.held(b)["estimated"]) == (estimated, estimated)
    assert kitchen.on_hand(a, "bunch") == "1" and kitchen.query("SELECT * FROM food_redirects") == []


def test_a_balance_of_one_splits_into_thirds(kitchen, pair):
    a, b = pair
    kitchen.stock(a, "1/2")
    merged = kitchen.merge(a, b)
    kitchen.buy(b, "1/2")
    kitchen.split(merged, kitchen.shares(merged, "1/3", "2/3"))
    assert (kitchen.grams(a), kitchen.grams(b)) == ("1/3", "2/3")


def test_what_an_undo_settles_is_not_asked(kitchen, stocked):
    a, b = stocked
    kitchen.default(a, "50")
    kitchen.default(b, "75")
    kitchen.relate(a, kitchen.food("Leek"))
    merged = kitchen.merge(a, b)
    kitchen.buy(b, "2", "can")
    kitchen.buy(b)
    kitchen.use_up(b)
    undone, shown = kitchen.undoable(merged), kitchen.asked(merged)
    assert [(each["kind"], each["unit"]) for each in shown["questions"]] == [("balance", "g")]
    assert shown["bindings"] == undone["bindings"]
    assert {row["unit"]: row["label"] for row in shown["balances"]} == {"g": "shared", "bunch": "separable", "can": "independent"}
    assert shown["balances"] == undone["balances"] and shown["blockers"] == [] and not shown["separable"]
    kitchen.split(merged, kitchen.shares(merged))
    assert [(kitchen.on_hand(food, unit)) for food in (a, b) for unit in ("bunch", "can")] == ["1", None, "0", "2"]
    assert sorted(kitchen.query("SELECT food_id,size FROM purchase_defaults")) == sorted([(a, "50"), (b, "75")])


def test_two_purchases_on_one_day_differ(kitchen, stocked, merged):
    a, b = stocked
    first, second = kitchen.buy(b, "50"), kitchen.buy(b, "20")
    kitchen.change(b, "remove", "30")
    kitchen.change(b, "recalibrate", "280")
    later = only(kitchen.questions(merged, "balance"))["later"]
    assert [(row["ref"], row["action"], row["amount"], row["unit"]) for row in later][:2] == [
        (first["id"], "add", "50", "g"), (second["id"], "add", "20", "g")]
    assert [(row["action"], row["amount"]) for row in later][2:] == [("remove", "30"), ("recalibrate", "280")]
    assert [row["at"] for row in later] == [at for at, in kitchen.query(
        "SELECT created_at FROM stock_changes WHERE action IN ('add','remove','recalibrate') ORDER BY sequence DESC LIMIT 4")][::-1]
    blockers = kitchen.undoable(merged)["blockers"]
    assert [{name: row[name] for name in ("ref", "action", "amount", "unit", "at", "name")} for row in blockers] == later
    kitchen.buy(b, "3", "can")
    cans = only([row for row in kitchen.undoable(merged)["balances"] if row["unit"] == "can"])
    assert (only(cans["later"])["amount"], only(cans["later"])["action"]) == ("3", "add")


def test_empty_balances_and_words(kitchen):
    a, b = kitchen.named("Garden scallions", "Market scallions")
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    merged = kitchen.merge(a, b)
    kitchen.use_up(b, "250")
    assert kitchen.questions(merged, "balance") == []
    kitchen.split(merged)
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("0", "0")
    c, d = kitchen.food("Garden thyme", HERBS), kitchen.food("Thyme sprigs", HERBS)
    kitchen.present(c, "low")
    kitchen.present(d, "low")
    merged = kitchen.merge(c, d)
    kitchen.change(d, "recalibrate", presence="available")
    question = only(kitchen.questions(merged, "balance"))
    assert (question["now"], question["had"], question["left"]) == ("available", {c: "low", d: "low"}, None)
    half = {"id": question["id"], "shares": {c: "out"}}
    assert kitchen.asked(merged, half)["missing"] == [question["id"]]
    for shares in ({c: "1", d: "2"}, {c: "out", d: "3"}):
        assert kitchen.refused_split(merged, 422, "invalid_request", {**half, "shares": shares})
    kitchen.split(merged, {**half, "shares": {c: "out", d: "available"}})
    assert [only(kitchen.listed(food))["states"] for food in (c, d)] == [["out"], ["available"]]


@pytest.mark.parametrize("shared", ["estimated", "uncounted"])
def test_a_share_is_as_sure_as_the_balance_was(kitchen, stocked, merged, shared):
    a, b = stocked
    if shared == "estimated":
        kitchen.buy(b, estimated=True)
    else:
        kitchen.buy(b)
        kitchen.track(b, "presence")
        kitchen.track(b, "quantity")
    question = only(kitchen.questions(merged, "balance"))
    assert (question["estimated"], question["needs_count"]) == (shared == "estimated", shared == "uncounted")
    kitchen.split(merged, kitchen.shares(merged, "100", "200"), *(
        kitchen.name_food(merged, b, "setting") if shared == "uncounted" else ()))
    for food in (a, b):
        held = kitchen.held(food)
        assert (bool(held["estimated"]), bool(held["stale"])) == (shared == "estimated", shared == "uncounted")


def test_a_share_tracked_another_way_needs_a_count(kitchen):
    a, b = kitchen.food("Garden scallions", HERBS), kitchen.food("Market scallions")
    kitchen.track(b, "quantity")
    kitchen.track(a, "quantity")
    kitchen.stock(a, "100")
    kitchen.track(a, "presence")
    kitchen.present(a, "low")
    kitchen.stock(b, "150")
    merged = kitchen.merge(a, b)
    kitchen.change(b, "recalibrate", "260")
    shown = kitchen.asked(merged, kitchen.shares(merged))
    row = only([row for row in shown["balances"] if row["unit"] == "g"])
    assert (row["source"]["needs_count"], row["survivor"]["needs_count"]) == (True, False)
    kitchen.split(merged, kitchen.shares(merged))
    assert kitchen.query("SELECT stale FROM stock_balances WHERE unit='g' AND food_id=?", a) == [(1,)]
    assert (kitchen.on_hand(b), bool(kitchen.held(b)["stale"])) == ("160", False)


def test_stock_history_names_the_split(kitchen, stocked, changed):
    a, b = stocked
    kitchen.split(changed, kitchen.shares(changed))
    ours, theirs = (kitchen.get(f"/stock/history/{food}")["changes"] for food in (b, a))
    out, into = ([row for row in rows if row["action"] == "split"] for rows in (ours, theirs))
    assert [(row["unit"], row["before_value"], row["after_value"], row["reason"]) for row in out] == [
        ("g", "260", "160", "Split off Garden scallions"), ("bunch", "1", "0", "Split off Garden scallions")]
    assert [(row["unit"], row["before_value"], row["after_value"], row["reason"]) for row in into] == [
        ("g", "0", "100", "Split from Market scallions"), ("bunch", "0", "1", "Split from Market scallions")]
    before = kitchen.dump()
    for food, row in ((b, out[0]), (a, into[0])):
        assert kitchen.undo(food, row["id"], kitchen.held(food)["version"]).status_code == 409
    bought = next(row for row in ours if row["action"] == "add")
    assert kitchen.undo(b, bought["id"], kitchen.held(b)["version"]).status_code == 409
    assert kitchen.dump() == before


# Saved values


@pytest.mark.parametrize("kind", ["default", "accounting_unit", "setting"])
@pytest.mark.parametrize("named", ["a", "b"])
@pytest.mark.parametrize("both", [True, False])
def test_a_changed_value_goes_to_the_named_food(kitchen, kind, named, both):
    a, b = kitchen.food("Garden scallions"), kitchen.food("Market scallions")

    def change(food, value):
        if kind == "default":
            row = kitchen.query("SELECT version FROM purchase_defaults WHERE food_id=?", food)
            kitchen.default(food, value, version=row[0][0] if row else 0)
        elif kind == "accounting_unit":
            kitchen.count_in(food, kitchen.name(food), {"50": "g", "75": "kg", "60": "oz"}[value])
        else:
            kitchen.track(food, {"50": "quantity", "75": "always", "60": "untracked"}[value])

    def current(food):
        if kind == "default":
            return kitchen.query("SELECT size FROM purchase_defaults WHERE food_id=?", food)
        if kind == "accounting_unit":
            return [({"g": "50", "kg": "75", "oz": "60"}[unit],) for unit, in kitchen.query(
                "SELECT unit FROM measurement_preferences WHERE food_key=?", "id:" + food)]
        return [({"quantity": "50", "always": "75", "untracked": "60"}[mode],) for mode, in kitchen.query(
            "SELECT mode FROM stock_settings WHERE target=?", food)]
    change(a, "50")
    if both:
        change(b, "75")
    merged = kitchen.merge(a, b)
    change(b, "60")
    question = only(kitchen.questions(merged, kind))
    assert question["now"].startswith({"default": "60 g", "accounting_unit": "oz", "setting": "untracked"}[kind])
    assert (question["had"][a] is None, question["had"][b] is None) == (False, not both)
    food, other = (a, b) if named == "a" else (b, a)
    kitchen.split(merged, *kitchen.name_food(merged, food, kind))
    own = {a: [("50",)], b: [("75",)] if both else []}
    assert (current(food), current(other)) == ([("60",)], own[other])


def test_a_manual_choice_of_the_surviving_food(kitchen, stocked):
    a, b = stocked
    leek, chive, shallot = (kitchen.food(name) for name in ("Leek", "Chives", "Shallots"))
    for food, others in ((leek, (a, b)), (chive, (b,))):
        for each in others:
            kitchen.relate(each, food)
    kitchen.relate(a, shallot)
    merged = kitchen.merge(a, b)
    for food in (leek, chive, shallot):
        kitchen.send("/learning/override", {"capability": "food.choice", "subject": food, "value": b})
    listed = {row["name"]: (row["label"], row["survivor"]) for row in kitchen.undoable(merged)["bindings"]
              if row["kind"] == "manual_preference"}
    assert listed == {name: ("independent", "Market scallions") for name in ("Leek", "Chives", "Shallots")}
    assert kitchen.undoable(merged)["separable"]
    shown = kitchen.asked(merged)
    asked = {each["name"]: (each["foods"], each["proposed"]) for each in shown["questions"] if each["kind"] == "manual_preference"}
    assert asked == {"Leek": ([a, b], None), "Shallots": ([a], a)}
    assert [row["name"] for row in shown["bindings"] if row["kind"] == "manual_preference"] == ["Chives"]
    kitchen.split(merged, *kitchen.name_food(merged, a, "manual_preference"))
    assert dict(kitchen.query("SELECT subject,value FROM learning_overrides")) == {leek: a, chive: b, shallot: a}


# Relationships


def test_a_relationship_that_would_loop_stays_unused(kitchen):
    s, t, l, q = (kitchen.food(name) for name in ("Shallots", "Topping onions", "Leeks", "Quick onions"))
    first = kitchen.relate(s, t)
    kitchen.relate(l, s)
    kitchen.relate(t, q)
    merged = kitchen.merge(t, l)
    kitchen.relate(q, s)
    kitchen.blocked(merged, "relationship")
    shown = kitchen.asked(merged)
    assert shown["confirmable"] and shown["questions"] == []
    assert {row["ref"]: row["label"] for row in shown["bindings"] if row["kind"] == "relationship"} == {first: "unused"}
    kitchen.split(merged)

    def counts():
        return {each["id"] for each in kitchen.get(f"/catalog/foods/{t}")["relations"]}
    assert first not in counts()
    body = {"target_id": t, "kind": "satisfies", "note": "again"}
    refused = kitchen.client.post(f"/api/catalog/foods/{s}/relations", json={"operation_id": "loop", **body})
    assert refused.status_code == 422 and "cycle" in refused.text
    # Merging Q into a food that can stand in for T retires the step from T to Q.
    other = kitchen.food("Other onions")
    kitchen.relate(other, t)
    kitchen.merge(q, other, "retire")
    assert kitchen.send(f"/catalog/foods/{s}/relations", body)["id"] == first
    assert first in counts()
    again = kitchen.client.post(f"/api/catalog/foods/{s}/relations", json={"operation_id": "twice", **body})
    assert (again.status_code, again.json()["detail"]["code"]) == (409, "already_exists")


def test_a_retired_substitution_returns_only_as_it_was(kitchen):
    a, b = kitchen.food("Butter A"), kitchen.food("Butter B")
    amounts = {"kind": "substitute", "quantity_factor": "2", "requested_unit": "g", "substitute_unit": "g"}
    first = kitchen.relate(a, b, **amounts)
    merged = kitchen.merge(a, b)
    kitchen.part(merged)
    with kitchen.engine.begin() as db:
        db.exec_driver_sql("INSERT INTO retired_relations VALUES (?,?,?)", (kitchen.actor["household_id"], first, merged["id"]))
    url = f"/api/catalog/foods/{a}/relations"
    other = kitchen.client.post(url, json={"operation_id": "other", "target_id": b, "note": "x", **amounts, "quantity_factor": "3"})
    assert (other.status_code, other.json()["detail"]["code"]) == (409, "already_exists")
    same = kitchen.client.post(url, json={"operation_id": "same", "target_id": b, "note": "x", **amounts})
    assert (same.status_code, same.json()["id"]) == (201, first)
