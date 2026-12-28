"""P13B2: a merge that cannot be undone is split, once the member says what belongs to which food.

A merges into B. A had 100 g and one bunch and B had 150 g. Then 50 g was bought and 40 g used, unless a test
says otherwise.
"""
from contextlib import closing
import json
import sqlite3

import pytest

from platform_app.preference_subjects import subject_key
from tests.platform_fixtures import (cook_session, discard_success, dish_of, installation, meal, measurement,
                                     platform, previewed, purge_preview, race_writes, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e07a import member
from tests.test_platform_p13a1a import HERBS, only
from tests.test_platform_p13a2a import teach
from tests.test_platform_p13a2b import full_kitchen
from tests.test_platform_p13b1 import Kitchen as Parting, values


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
    kitchen.relate(a, kitchen.food("Wild leek"))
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
    leek, chive, shallot = (kitchen.food(name) for name in ("Wild leek", "Wild chives", "Shallots"))
    for food, others in ((leek, (a, b)), (chive, (b,))):
        for each in others:
            kitchen.relate(each, food)
    kitchen.relate(a, shallot)
    merged = kitchen.merge(a, b)
    for food in (leek, chive, shallot):
        kitchen.send("/learning/override", {"capability": "food.choice", "subject": food, "value": b})
    listed = {row["name"]: (row["label"], row["survivor"]) for row in kitchen.undoable(merged)["bindings"]
              if row["kind"] == "manual_preference"}
    assert listed == {name: ("independent", "Market scallions") for name in ("Wild leek", "Wild chives", "Shallots")}
    assert kitchen.undoable(merged)["separable"]
    shown = kitchen.asked(merged)
    asked = {each["name"]: (each["foods"], each["proposed"]) for each in shown["questions"] if each["kind"] == "manual_preference"}
    assert asked == {"Wild leek": ([a, b], None), "Shallots": ([a], a)}
    assert [row["name"] for row in shown["bindings"] if row["kind"] == "manual_preference"] == ["Wild chives"]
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


# Lists, plans, meals and recipes


def receive(kitchen, shopping, amount, line=None):
    return kitchen.send(f"/groceries/{shopping['id']}/receive", {"version": shopping["version"], "lines": [
        {"id": (line or only(shopping["lines"]))["id"], "amount": amount}]})


def test_the_preview_asks_about_every_blocker(kitchen, stocked):
    """Everything that blocks an undo is a question of a split, with where it came from and where it would go."""
    a, b = stocked
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    for food, size in ((a, "50"), (b, "75")):
        kitchen.default(food, size)
    merged = kitchen.merge(a, b)
    bought = kitchen.buy(b)
    kitchen.default(b, "60", version=kitchen.query("SELECT version FROM purchase_defaults")[0][0])
    soup, stew = kitchen.cook("Soup", (a, "30")), kitchen.cook("Stew", (leek, "10"))
    kitchen.plan(stew, b)
    dinner = meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, b), id=None)], multiplier="1")
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    pie = kitchen.recipe("Pie", {"food": "Garden scallions", "food_id": b, "amount": {"value": "10", "unit": "g"}})
    blockers = {(row["kind"], row["ref"]) for row in kitchen.undoable(merged)["blockers"]}
    shown = kitchen.asked(merged)
    asked = {(each["kind"], each["ref"]): each for each in shown["questions"]}
    assert blockers == {place for place, each in asked.items() if each["required"] and place[0] != "balance"} | {("stock_change", bought["id"])}
    assert {kind for (kind, _), each in asked.items() if each["required"]} == {"balance", "default", "cooking_plan", "meal", "cook_review", "cook_session", "recipe_revision"}
    assert {row["ref"] for row in asked["balance", json.dumps(["g", "", ""], separators=(",", ":"))]["later"]} == {bought["id"]}
    for place, foods in ((("meal", dinner["id"]), [a]), (("cook_review", reviewed["id"]), [a]), (("cook_session", session["id"]), [a]),
                         (("recipe_revision", pie["revision_id"]), [a, b])):
        each = asked[place]
        assert (each["foods"], each["proposed"], each["food_id"], each["required"]) == (foods, a, None, True), place
        assert each["line"] == ("100 g Garden scallions")
    assert shown["blockers"] == [] and not shown["confirmable"]
    assert set(shown["missing"]) == {each["id"] for each in shown["questions"] if each["required"]}


def test_each_line_of_a_list_gets_its_food(kitchen, stocked):
    a, b = stocked
    soup = kitchen.recipe("Soup", *({"food": kitchen.name(food), "food_id": food, "amount": {"value": grams, "unit": "g"}, **more}
                                    for food, grams, more in ((a, "1000", {}), (b, "2", {"amount": {"value": "2", "unit": "bag"}}),
                                                              (b, "3", {"amount": {"value": "3", "unit": "can"}}))))
    shopping = kitchen.shop(soup, kitchen.confirmed(soup))
    merged = kitchen.merge(a, b)
    shopping = kitchen.select(shopping, purchase_amount="50")
    grams, bags, cans = shopping["lines"]
    shopping = receive(kitchen, shopping, "20", grams)
    shopping = receive(kitchen, shopping, "50", bags)
    before = {line["id"]: line["received_purchases"] for line in kitchen.get(f"/groceries/{shopping['id']}")["lines"]}
    asked = kitchen.questions(merged, "grocery_list")
    # The bags were all received, and still say B.
    assert [each["foods"] for each in asked] == [[a], [b], [b]]
    assert {each["ref"] for each in asked} == {shopping["id"]} and len({each["id"] for each in asked}) == 3
    kitchen.split(merged, kitchen.shares(merged, "100", "170"), *(
        {"id": each["id"], "food_id": only(each["foods"])} for each in asked))
    shown = kitchen.get(f"/groceries/{shopping['id']}")
    assert [(line["food_id"], line["food"]) for line in shown["lines"]] == [
        (a, "Garden scallions"), (b, "Market scallions"), (b, "Market scallions")]
    assert {line["id"]: line["received_purchases"] for line in shown["lines"]} == before
    receive(kitchen, kitchen.select(shown, purchase_amount="50"), "30", shown["lines"][0])
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("130", "170")


def test_each_line_of_a_list_made_since_gets_its_food(kitchen, pair):
    a, b = pair
    leek = kitchen.food("Wild leek")
    for food in pair:
        kitchen.relate(food, leek)
    merged = kitchen.merge(a, b)
    soup = kitchen.recipe("Soup", *({"food": kitchen.name(food), "food_id": food, "amount": {"value": "3", "unit": unit}}
                                    for food, unit in ((a, "can"), (b, "bag"), (leek, "bunch"))))
    selections = {line: {**chosen, "explicit": True, "stock_food_id": b} for line, chosen in kitchen.checked(soup)["selections"].items()}
    shopping = kitchen.shop(soup, kitchen.put(f"/recipes/{soup['id']}/cooking-plan", {
        "base_revision": soup["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [], "selections": selections}))
    assert [line["food_id"] for line in shopping["lines"]] == [b, b, b]
    asked = kitchen.questions(merged, "grocery_list")
    assert [each["foods"] for each in asked] == [[a], [b], [a, b]] and not any("covers_both" in each for each in asked)
    kitchen.split(merged, *({"id": each["id"], "food_id": each["foods"][0]} for each in asked), *kitchen.name_food(merged, a, "cooking_plan"))
    assert [line["food_id"] for line in kitchen.get(f"/groceries/{shopping['id']}")["lines"]] == [a, b, a]


@pytest.mark.parametrize("chosen", ["a", "b"])
def test_a_line_that_covers_both_foods_can_become_either(kitchen, mia, pair, chosen):
    a, b = pair
    soup = kitchen.recipe("Soup", *({"food": kitchen.name(food), "food_id": food, "amount": {"value": grams, "unit": "g"}} for food, grams in ((a, "100"), (b, "50"))))
    merged = kitchen.merge(a, b)
    shopping, hers = (cook.shop(soup, cook.confirmed(soup)) for cook in (kitchen, mia))
    assert only(shopping["lines"])["shortfall"] == "150"
    question = only(kitchen.questions(merged, "grocery_list"))
    assert (question["foods"], question["proposed"], question["covers_both"]) == ([a, b], None, True)
    assert question["line"] == "100 g Garden scallions + 100 g Market scallions"
    named = {"a": a, "b": b}[chosen]
    kitchen.split(merged, {"id": question["id"], "food_id": named})
    assert only(kitchen.get(f"/groceries/{shopping['id']}")["lines"])["food_id"] == named
    # The surviving food fits a part of the other member's line, so it stays.
    assert only(mia.get(f"/groceries/{hers['id']}")["lines"])["food_id"] == b


@pytest.mark.parametrize("asks", ["a", "leek", "chives"])
def test_picks_become_a_food_their_ingredient_accepts(kitchen, stocked, asks):
    """Leeks are satisfied by A alone. Wild chives satisfy only A, so they fit a line for B while both are one."""
    a, b = stocked
    leek, chives = kitchen.food("Wild leek"), kitchen.food("Wild chives")
    kitchen.relate(a, leek)
    kitchen.relate(chives, a)
    merged = kitchen.merge(a, b)
    wanted, picked, offered = {"a": (a, b, a), "leek": (leek, b, a), "chives": (b, chives, b)}[asks]
    soup = kitchen.cook("Soup", (wanted, "10"))
    plan = kitchen.plan(soup, picked)
    dinner = meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, picked), id=None)], multiplier="1")
    asked = [each for each in kitchen.questions(merged) if each["kind"] in ("cooking_plan", "meal")]
    assert [(each["kind"], each["foods"], each["proposed"]) for each in asked] == [("cooking_plan", [offered], offered), ("meal", [offered], offered)]
    kitchen.refused_split(merged, 422, "invalid_request", {"id": asked[0]["id"], "food_id": b if offered == a else a})
    kitchen.split(merged, *({"id": each["id"], "food_id": offered} for each in asked))
    shown = kitchen.checked(soup)
    assert only(shown["stock_check"]["rows"])["food_id"] == offered and shown["version"] != plan["version"]
    dish = only(kitchen.get(f"/meals/{dinner['id']}")["dishes"])
    assert {each["stock_food_id"] for each in dish["selections"].values()} == {offered}
    kitchen.undoable(kitchen.merge(a, b))


def test_what_a_plan_keeps_of_a_linked_recipe_gets_its_food(kitchen):
    a, b = kitchen.named("Garden sauce", "Market sauce")
    sauce = kitchen.recipe("Sauce", outputs=[{"label": "Sauce", "food_id": a, "yield": {"amount": "400", "unit": "g"}}])
    pasta = kitchen.recipe("Pasta", components=[use(sauce, "50", "g")])
    merged = kitchen.merge(a, b)
    choice = {"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
              "output_id": sauce["document"]["outputs"][0]["id"], "extra_amount": "100", "retained_food_id": b}
    kitchen.put(f"/recipes/{pasta['id']}/cooking-plan", {
        "base_revision": pasta["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [choice], "selections": {}})
    question = only(kitchen.questions(merged))
    assert (question["kind"], question["line"], question["foods"]) == ("cooking_plan", "Sauce", [a])
    kitchen.split(merged, {"id": question["id"], "food_id": a})
    assert only(kitchen.checked(pasta)["component_choices"])["retained_food_id"] == a


@pytest.mark.parametrize("archived", [False, True])
def test_a_recipe_gets_a_revision_with_the_assigned_food(kitchen, stocked, archived):
    a, b = stocked
    leek, chives = kitchen.food("Wild leek"), kitchen.food("Wild chives")
    satisfies = kitchen.relate(a, leek)
    merged = kitchen.merge(a, b)
    stands_in = kitchen.relate(chives, b)

    def line(**choice):
        return {"food_id": b, "amount": {"value": "10", "unit": "g"}, **choice}
    soup = kitchen.recipe("Soup", line(food="Garden scallions"), line(food="Market scallions"),
                          line(food="Market scallions", satisfaction={"requested_food": "Wild leek", "relation_id": satisfies}),
                          line(food="Wild chives", food_id=chives, satisfaction={"requested_food": "Garden scallions", "relation_id": stands_in}))
    if archived:
        assert kitchen.client.post(f"/api/recipes/{soup['id']}/archive", json={"operation_id": "away", "base_revision": soup["revision_id"]}).is_success
    asked = kitchen.questions(merged, "recipe_revision")
    assert [(each["foods"], each["proposed"], each["line"]) for each in asked] == [
        ([a, b], a, "100 g Garden scallions"), ([a], a, "100 g Market scallions"), ([b], b, "100 g Wild chives")]
    kitchen.split(merged, *({"id": each["id"], "food_id": each["proposed"]} for each in asked))
    shown = kitchen.get(f"/recipes/{soup['id']}")
    choices = [only(only(each["interpretation"]["requirements"])["choices"]) for each in shown["document"]["ingredients"]]
    assert [(each["food_id"], each["food"]) for each in choices] == [
        (a, "Garden scallions"), (b, "Market scallions"), (a, "Garden scallions"), (chives, "Wild chives")]
    assert choices[3]["satisfaction"]["requested_food"] == "Market scallions"
    assert (shown["number"], bool(shown.get("archived"))) == (2, archived) and shown["revision_id"] != soup["revision_id"]
    old, = kitchen.query("SELECT document FROM revisions WHERE id=?", soup["revision_id"])
    assert json.loads(old[0]) == soup["document"]
    if archived:
        kitchen.client.post(f"/api/recipes/{soup['id']}/unarchive", json={"operation_id": "back", "base_revision": shown["revision_id"]})
    changed = {**shown["document"], "title": "Better soup"}
    kitchen.put(f"/recipes/{soup['id']}", {"base_revision": shown["revision_id"], "document": changed})


# Cooking in progress


def test_an_outstanding_line_takes_from_its_assigned_food(kitchen, stocked):
    a, b = stocked
    merged = kitchen.merge(a, b)
    soup = kitchen.cook("Soup", (a, "30"), (b, "5"))
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    assert only(kitchen.blocked(merged, "cook_review"))["ref"] == reviewed["id"]
    question = only(kitchen.questions(merged))
    assert (question["kind"], question["ref"], question["line"], question["foods"]) == ("cook_review", reviewed["id"], "100 g Garden scallions", [a])
    assert kitchen.refused_split(merged, 422, "review_required")["missing"] == [question["id"]]
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_review"))
    record = kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    assert [(effect["food_id"], effect["food"], effect["actual"]) for effect in record["effects"]] == [
        (a, "Garden scallions", "30"), (b, "Market scallions", "5")]
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("70", "145")


def test_a_line_for_a_third_food_takes_from_its_assigned_food(kitchen, stocked):
    a, b = stocked
    chives, = kitchen.named("Wild chives")
    kitchen.stock(chives, "500")
    kitchen.relate(chives, a)
    merged = kitchen.merge(a, b)
    soup = kitchen.cook("Soup", (b, "30"))
    kitchen.plan(soup, chives)
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup", selections=kitchen.selections(soup, chives))])
    assert only(reviewed["rows"])["food_id"] == chives
    kitchen.split(merged, *(answer for kind in ("cook_review", "cook_session", "cooking_plan") for answer in kitchen.name_food(merged, b, kind)))
    kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    assert (kitchen.on_hand(b), kitchen.on_hand(chives)) == ("120", "500")
    shown = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    assert only(only(only(shown["scopes"])["lines"])["changes"])["food_id"] == b


def test_resuming_a_meal_repeats_no_recorded_charge(kitchen, stocked):
    a, b = stocked
    merged = kitchen.merge(a, b)
    kitchen.buy(b)
    soup, stew = kitchen.cook("Soup", (a, "40")), kitchen.cook("Stew", (a, "30"), (b, "5"))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup"), dish_of(stew, id="stew")])
    url = f"/cook-sessions/{session['id']}"

    def record(version, **scopes):
        reviewed = kitchen.send(url + "/cook-reviews", {"version": version, **scopes})
        kitchen.send(url + "/complete", {"version": version, "review_id": reviewed["id"], "deduct": True, "edits": []})
        return reviewed
    record(1, scope_ids=["soup"])
    pending = kitchen.send(url + "/cook-reviews", {"version": 2})
    snapshot = kitchen.query("SELECT snapshot FROM cook_sessions")
    # Only what is left of the meal is asked about, and only the line that B would not fit.
    question = only(kitchen.questions(merged, "cook_session"))
    assert (question["foods"], question["line"]) == ([a], "100 g Garden scallions")
    assert only(kitchen.questions(merged, "balance"))["now"] == "260"
    kitchen.split(merged, kitchen.shares(merged), {"id": question["id"], "food_id": a})
    old = kitchen.client.post(f"/api{url}/complete", json={
        "operation_id": "old", "version": 2, "review_id": pending["id"], "deduct": True, "edits": []})
    assert old.status_code == 404 and "Review the meal again" in old.text
    shown = record(2)
    assert [(line["food"], only(line["changes"])["food_id"]) for line in only(shown["scopes"])["lines"]] == [
        ("Garden scallions", a), ("Market scallions", b)]
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("70", "155")
    assert kitchen.query("SELECT snapshot FROM cook_sessions") == snapshot


def linked_sauce(kitchen, stock_amount=None):
    """A recipe that takes 60 g of a linked sauce made as A and 300 g of A itself, planned while A is B."""
    a, b = kitchen.named("Garden sauce", "Market sauce")
    kitchen.stock(a, "100")
    kitchen.stock(b, "150")
    sauce = kitchen.recipe("Sauce", outputs=[{"label": "Sauce", "food_id": a, "yield": {"amount": "400", "unit": "g"}}])
    pasta = kitchen.recipe("Pasta", {"food": "Garden sauce", "food_id": a, "amount": {"value": "300", "unit": "g"}},
                           components=[use(sauce, "60", "g")])
    merged = kitchen.merge(a, b)
    choice = {"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
              "output_id": sauce["document"]["outputs"][0]["id"], **({"stock_amount": stock_amount} if stock_amount else {})}
    kitchen.put(f"/recipes/{pasta['id']}/cooking-plan", {
        "base_revision": pasta["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [choice], "selections": {}})
    return a, b, pasta, merged


def test_held_stock_stays_held_for_its_use(kitchen):
    a, b, pasta, merged = linked_sauce(kitchen, "90")
    reviewed = kitchen.review(pasta, kitchen.checked(pasta))
    asked = kitchen.questions(merged, "cook_review")
    assert sorted((each["line"], tuple(each["foods"])) for each in asked) == [("100 g Garden sauce", (a,)), ("Sauce", (a,))]
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_review"))
    record = kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    # 30 g of the 90 g stay for the linked sauce, so the other line gets the 10 g that are left.
    assert [(effect["food_id"], effect["actual"]) for effect in record["effects"]] == [(a, "60"), (a, "10")]
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("30", "150")


def test_a_prepared_portion_of_a_meal_takes_from_its_assigned_food(kitchen):
    a, b, pasta, merged = linked_sauce(kitchen)
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta")])
    asked = kitchen.questions(merged, "cook_session")
    assert sorted(each["line"] for each in asked) == ["100 g Garden sauce", "Sauce"]
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_session"))
    reviewed = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    lines = only(reviewed["scopes"])["lines"]
    assert [(line["kind"], line["food"], line["actual"], only(line["changes"])["food_id"]) for line in lines] == [
        ("prepared", "Garden sauce", "60", a), ("raw", "Garden sauce", "40", a)]


def test_what_a_batch_makes_is_kept_as_its_assigned_food(kitchen):
    a, b = kitchen.named("Garden sauce", "Market sauce")
    sauce = kitchen.recipe("Sauce", outputs=[{"label": "Sauce", "food_id": a, "yield": {"amount": "400", "unit": "g"}}])
    pasta = kitchen.recipe("Pasta", components=[use(sauce, "60", "g")])
    merged = kitchen.merge(a, b)
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta")])
    asked = kitchen.questions(merged, "cook_session")
    assert [(each["line"], each["foods"]) for each in asked] == [("Sauce", [a])]
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_session"))
    reviewed = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    output = only([scope["output"] for scope in reviewed["scopes"] if scope["output"]])
    assert [(food["id"], food["linked"]) for food in output["foods"] if food["linked"]] == [(a, True)]


def review_by_the_cup(kitchen, soup):
    """A review whose lines are worked out with the measurements of a level cup."""
    planned = {line: {**chosen, "measurement_context": "level"} for line, chosen in kitchen.checked(soup)["selections"].items()}
    return kitchen.review(soup, kitchen.put(f"/recipes/{soup['id']}/cooking-plan", {
        "base_revision": soup["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [], "selections": planned}))


@pytest.mark.parametrize("measured", ["b", "a", "assigned"])
def test_a_routed_line_uses_no_measurement_of_the_other_food(kitchen, pair, measured):
    """B weighs 80 g a cup. The review was worked out with that while the foods were one."""
    a, b = pair
    kitchen.stock(a, "500")
    if measured != "assigned":
        entry(kitchen, {"a": a, "b": b}[measured], "80", "before")
    merged = kitchen.merge(a, b)
    if measured == "assigned":
        entry(kitchen, b, "80", "later")
    soup = kitchen.recipe("Soup", {"food": "Garden scallions", "food_id": a, "amount": {"value": "2", "unit": "cup"}}, convention="metric")
    reviewed = review_by_the_cup(kitchen, soup)
    assert only(reviewed["rows"])["requested"] == "160"
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_review"), *(
        kitchen.name_food(merged, a, "evidence") if measured == "assigned" else ()))
    row = only(only(kitchen.get(f"/recipes/{soup['id']}/cook-reviews")["cook_reviews"])["rows"])
    known = measured != "b"
    assert (row["food_id"], row["requested"], row["default_skip"]) == (a, "160" if known else "500", False)
    assert (row["unit"], row["status"], row["allocated"]) == (("g", "sufficient", "160") if known else ("ml", "unknown", "0"))
    kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    assert kitchen.on_hand(a) == ("340" if known else "500")


@pytest.mark.parametrize("measured", ["a", "assigned", "open"])
def test_a_line_that_stays_uses_no_measurement_of_the_other_food(kitchen, pair, measured):
    """Nobody is asked about a line that says B, but the cup it was worked out with is not B's."""
    a, b = pair
    kitchen.stock(b, "500")
    if measured == "a":
        entry(kitchen, a, "80", "before")
    merged = kitchen.merge(a, b)
    if measured != "a":
        entry(kitchen, b, "80", "later")
    reviewed = review_by_the_cup(kitchen, kitchen.recipe(
        "Soup", {"food": "Market scallions", "food_id": b, "amount": {"value": "2", "unit": "cup"}}, convention="metric"))
    assert only(reviewed["rows"])["requested"] == "160"
    assert not kitchen.questions(merged, "cook_review")
    kitchen.split(merged, *(kitchen.name_food(merged, a, "evidence") if measured == "assigned" else ()))
    row = only(only(kitchen.get(f"/recipes/{reviewed['recipe_id']}/cook-reviews")["cook_reviews"])["rows"])
    assert (row["food_id"], row["status"], row["unit"], row["allocated"]) == (b, "unknown", "ml", "0")
    assert only(kitchen.send("/cook-records", {"review_id": reviewed["id"]})["effects"])["actual"] == "0"
    assert kitchen.on_hand(b) == "500"


@pytest.mark.parametrize("measured", ["a", "b"])
@pytest.mark.parametrize("made_as", ["a", "b"])
def test_a_prepared_portion_uses_the_measurement_of_its_food(kitchen, measured, made_as):
    """A quarter cup of a linked sauce, worked out while one food had the measurement for both."""
    a, b = foods = kitchen.named("Garden sauce", "Market sauce")
    own, other = (a, b) if made_as == "a" else (b, a)
    for food in foods:
        kitchen.stock(food, "300")
    entry(kitchen, a if measured == "a" else b, "240", "before")
    sauce = kitchen.recipe("Sauce", convention="metric", outputs=[{"label": "Sauce", "food_id": own, "yield": {"amount": "4", "unit": "cup"}}])
    pasta = kitchen.recipe("Pasta", convention="metric", components=[use(sauce, "1/4", "cup")])
    merged = kitchen.merge(a, b)
    choice = {"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
              "output_id": sauce["document"]["outputs"][0]["id"], "measurement_context": "level", "stock_amount": "125"}
    kitchen.put(f"/recipes/{pasta['id']}/cooking-plan", {
        "base_revision": pasta["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [choice], "selections": {}})
    reviewed = kitchen.review(pasta, kitchen.checked(pasta))
    assert only(reviewed["rows"])["requested"] == "125/2"
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta", component_choices=[choice])])
    kitchen.split(merged, *(answer for kind in ("cook_review", "cook_session") if made_as == "a" for answer in kitchen.name_food(merged, a, kind)))
    known = measured == made_as
    shown = only(kitchen.get(f"/recipes/{pasta['id']}/cook-reviews")["cook_reviews"])
    line = only(shown["rows"] if known else shown["not_taken"])
    assert (line["food"], line["requested"], line["unit"]) == (kitchen.name(own), "125/2", "ml")
    if known:
        assert line["requirement_id"] == only(reviewed["rows"])["requirement_id"]
    else:
        assert line["reason"] == "Its amount was worked out with a measurement of another food, so nothing is taken"
    meal_line = only(only(kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})["scopes"])["lines"])
    assert (meal_line["food"], [change["food_id"] for change in meal_line["changes"]]) == (kitchen.name(own), [own] if known else [])
    kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    assert (kitchen.on_hand(own), kitchen.on_hand(other)) == ("240" if known else "300", "300")


def test_a_reopened_review_says_what_its_food_has(kitchen, stocked):
    a, b = stocked
    merged = kitchen.merge(a, b)
    soup = kitchen.cook("Soup", (a, "101"), (b, "150"))
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_review"))
    shown = only(kitchen.get(f"/recipes/{soup['id']}/cook-reviews")["cook_reviews"])["rows"]
    # A also has a bunch, which nobody can weigh.
    assert [(row["food_id"], row["requested"], row["allocated"], row["shortfall"], row["status"]) for row in shown] == [
        (a, "101", "100", "1", "unknown"), (b, "150", "150", "0", "sufficient")]
    record = kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    assert [effect["actual"] for effect in record["effects"]] == ["100", "150"]


def test_an_assigned_line_takes_the_form_it_asks_for(kitchen, pair):
    """The review planned chives. B is on hand as it is and chopped, and the recipe asks for chopped."""
    a, b = pair
    chives = kitchen.food("Wild chives", form="chopped")
    kitchen.track(chives, "quantity")
    kitchen.relate(chives, a)
    kitchen.stock(b, "100")
    kitchen.stock(b, "70", state="chopped")
    kitchen.stock(chives, "500")
    merged = kitchen.merge(a, b)
    soup = kitchen.recipe("Soup", {"food": "Market scallions", "food_id": b, "state": "chopped", "amount": {"value": "30", "unit": "g"}})
    kitchen.plan(soup, chives)
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    kitchen.split(merged, *(answer for kind in ("cook_review", "cooking_plan") for answer in kitchen.name_food(merged, b, kind)))
    kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    assert sorted(kitchen.query("SELECT state,value FROM stock_balances WHERE food_id=?", b)) == [("", "100"), ("chopped", "40")]


def cook_by_the_cup(kitchen, made_as, **choice):
    """A recipe that takes a quarter cup of a linked sauce made as this food, planned, reviewed and in a cook session."""
    sauce = kitchen.recipe("Sauce", convention="metric", outputs=[{"label": "Sauce", "food_id": made_as, "yield": {"amount": "4", "unit": "cup"}}])
    pasta = kitchen.recipe("Pasta", convention="metric", components=[use(sauce, "1/4", "cup")])
    choice = {"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
              "output_id": sauce["document"]["outputs"][0]["id"], "measurement_context": "level", **choice}

    def start():
        kitchen.put(f"/recipes/{pasta['id']}/cooking-plan", {
            "base_revision": pasta["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [choice], "selections": {}})
        return (kitchen.review(pasta, kitchen.checked(pasta)),
                cook_session(kitchen.client, [dish_of(pasta, id="pasta", component_choices=[choice])]))
    return start


def open_review(kitchen, reviewed):
    return only(kitchen.get(f"/recipes/{reviewed['recipe_id']}/cook-reviews")["cook_reviews"])


def meal_line(kitchen, session):
    return only(only(kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})["scopes"])["lines"])


def assign_cooking(kitchen, merged, food):
    """Give this food to every line of a review, plan or session that asks, and split."""
    kitchen.split(merged, *({"id": each["id"], "food_id": food if food in each["foods"] else each["foods"][0]}
                            for each in kitchen.questions(merged) if each["required"]))


@pytest.mark.parametrize("whose", ["mine", "hers"])
def test_a_line_can_have_an_alternative_without_a_food(kitchen, mia, stocked, whose):
    a, b = stocked
    merged = kitchen.merge(a, b)
    amount = {"value": "30", "unit": "g"}
    soup = kitchen.send("/recipes", {"document": {"title": "Soup", "steps": [], "ingredients": [
        {"text": "30 g garden scallions or leeks", "interpretation": {"requirements": [{"choices": [
            {"food": "Garden scallions", "food_id": a, "amount": amount}, {"food": "leeks", "amount": amount}]}]}}]}})
    cook = {"mine": kitchen, "hers": mia}[whose]
    reviewed = cook.review(soup, cook.checked(soup))
    assign_cooking(kitchen, merged, a)
    assert only(cook.send("/cook-records", {"review_id": reviewed["id"]})["effects"])["food_id"] == a
    assert (kitchen.on_hand(a), kitchen.on_hand(b)) == ("70", "150")


@pytest.mark.parametrize("into", ["b", "c"])
def test_a_portion_keeps_its_measurement_when_its_food_is_merged_again(kitchen, into):
    a, b, c = kitchen.named("Garden sauce", "Market sauce", "Corner sauce")
    for food in (a, b, c):
        kitchen.stock(food, "300")
    entry(kitchen, a, "240", "before")
    start = cook_by_the_cup(kitchen, a)
    merged = kitchen.merge(a, b)
    reviewed, session = start()
    assign_cooking(kitchen, merged, a)
    again = kitchen.merge(a, {"b": b, "c": c}[into])
    line = meal_line(kitchen, session)
    assert (line["actual"], line["reason"], only(line["changes"])["amount"]) == ("125/2", "Deducted", "60")
    assign_cooking(kitchen, again, a)
    assert only(meal_line(kitchen, session)["changes"])["food_id"] == a
    assert only(kitchen.send("/cook-records", {"review_id": reviewed["id"]})["effects"])["changes"][0]["amount"] == "60"
    assert kitchen.on_hand(a) == "240"


def test_a_portion_is_worked_out_again_from_what_was_reviewed(kitchen):
    """Only B had a measurement at the first split. A was measured before the second."""
    a, b = kitchen.named("Garden sauce", "Market sauce")
    for food in (a, b):
        kitchen.stock(food, "300")
    entry(kitchen, b, "240", "before")
    start = cook_by_the_cup(kitchen, a)
    merged = kitchen.merge(a, b)
    reviewed, session = start()
    assign_cooking(kitchen, merged, a)
    assert open_review(kitchen, reviewed)["rows"] == []
    entry(kitchen, a, "240", "since")
    assign_cooking(kitchen, kitchen.merge(a, b), a)
    shown = open_review(kitchen, reviewed)
    assert shown["not_taken"] == [] and (only(shown["rows"])["food_id"], only(shown["rows"])["requested"]) == (a, "125/2")
    assert meal_line(kitchen, session)["actual"] == "125/2"


@pytest.mark.parametrize("second", ["ab", "ba", "ac", "ca"])
def test_a_second_split_remembers_the_first_answer(kitchen, pair, second):
    """A satisfies B and has the only measurement. A line for B was planned with chives and assigned to A."""
    foods = dict(zip("abc", (*pair, *kitchen.named("Corner scallions"))))
    a, b, _ = foods.values()
    chives, = kitchen.named("Wild chives")
    for food in (*foods.values(), chives):
        kitchen.stock(food, "500")
    entry(kitchen, a, "80", "before")
    kitchen.relate(a, b)
    kitchen.relate(chives, a)
    soup = kitchen.recipe("Soup", {"food": "Market scallions", "food_id": b, "amount": {"value": "2", "unit": "cup"}}, convention="metric")
    merged = kitchen.merge(a, b)
    selections = {line: {**chosen, "measurement_context": "level"} for line, chosen in kitchen.selections(soup, chives).items()}
    reviewed = kitchen.review(soup, kitchen.put(f"/recipes/{soup['id']}/cooking-plan", {
        "base_revision": soup["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [], "selections": selections}))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup", selections=selections)])

    def check():
        row = only(open_review(kitchen, reviewed)["rows"])
        assert (row["food_id"], row["requested"], row["unit"], row["status"]) == (a, "160", "g", "sufficient") and "asks" not in row
        line = meal_line(kitchen, session)
        assert (line["actual"], only(line["changes"])["food_id"]) == ("160", a)
    assign_cooking(kitchen, merged, a)
    check()
    assign_cooking(kitchen, kitchen.merge(*(foods[name] for name in second), "retire"), a)
    check()
    kitchen.send("/cook-records", {"review_id": reviewed["id"]})
    assert kitchen.on_hand(a) == "340"


@pytest.mark.parametrize("mode", ["always", "untracked"])
def test_a_line_that_takes_nothing_names_its_assigned_food(kitchen, pair, mode):
    a, b = pair
    chives, = kitchen.named("Wild chives")
    kitchen.stock(chives, "90")
    kitchen.track(a, mode)
    kitchen.track(b, "quantity")
    kitchen.relate(chives, b)
    soup = kitchen.cook("Soup", (a, "30"))
    merged = kitchen.merge(a, b)
    kitchen.plan(soup, chives)
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup", selections=kitchen.selections(soup, chives))])
    assign_cooking(kitchen, merged, a)
    line = meal_line(kitchen, session)
    assert (line["food"], line["changes"]) == ("Garden scallions", [])
    assert only(open_review(kitchen, reviewed)["rows"])["food"] == "Garden scallions"


@pytest.mark.parametrize("bought", [True, False])
def test_a_portion_that_takes_nothing_asks_for_its_food_too(kitchen, bought):
    a, b = kitchen.named("Garden sauce", "Market sauce")
    kitchen.stock(a, "300")
    kitchen.track(b, "quantity" if bought else "always")
    start = cook_by_the_cup(kitchen, a, **({"sourcing": "buy"} if bought else {}))
    merged = kitchen.merge(a, b)
    reviewed, session = start()
    assert only(open_review(kitchen, reviewed)["not_taken"])["food"] == "Market sauce"
    kitchen.blocked(merged, "cook_review", "cook_session")
    reason = "Planned to be bought, so nothing is taken" if bought else "This food was not counted when this was planned, so nothing is taken"
    assign_cooking(kitchen, merged, a)
    for line in (only(open_review(kitchen, reviewed)["not_taken"]), meal_line(kitchen, session)):
        assert (line["food"], line["reason"]) == ("Garden sauce", reason)


@pytest.mark.parametrize("known", [True, False])
def test_a_portion_that_is_cooked_first_asks_for_its_food_too(kitchen, known):
    """Nothing is in stock, so the linked recipe is made. Without a yield, nobody knows how much of it."""
    a, b = kitchen.named("Garden sauce", "Market sauce")
    sauce = kitchen.recipe("Sauce", outputs=[{"label": "Sauce", "food_id": a, **({"yield": {"amount": "400", "unit": "g"}} if known else {})}])
    pasta = kitchen.recipe("Pasta", components=[use(sauce, "60", "g")])
    merged = kitchen.merge(a, b)
    choice = {"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"], "output_id": sauce["document"]["outputs"][0]["id"]}
    kitchen.put(f"/recipes/{pasta['id']}/cooking-plan", {
        "base_revision": pasta["revision_id"], "version": 0, "scale": "1", "checked": [], "component_choices": [choice], "selections": {}})
    reviewed = kitchen.review(pasta, kitchen.checked(pasta))
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta", component_choices=[choice])])
    assert only(open_review(kitchen, reviewed)["not_taken"])["food"] == "Market sauce"
    kitchen.blocked(merged, "cook_review", "cook_session")
    only([each for each in kitchen.questions(merged) if each["kind"] == "cook_session"])
    assign_cooking(kitchen, merged, a)
    assert only(open_review(kitchen, reviewed)["not_taken"])["food"] == "Garden sauce"
    lines = [line for scope in kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})["scopes"] for line in scope["lines"]]
    assert {line["food"] for line in lines} == (set() if known else {"Garden sauce"})


def test_a_pending_meal_review_of_a_routed_line_is_replaced(kitchen, stocked):
    a, b = stocked
    merged = kitchen.merge(a, b)
    session = cook_session(kitchen.client, [dish_of(kitchen.cook("Soup", (a, "40")), id="soup")])
    url = f"/cook-sessions/{session['id']}"
    pending = kitchen.send(url + "/cook-reviews", {"version": 1})
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_session"))
    assert kitchen.get(url + "/cook-reviews")["cook_reviews"] == []
    refused = kitchen.client.post(f"/api{url}/complete", json={
        "operation_id": "old", "version": 1, "review_id": pending["id"], "deduct": False, "edits": []})
    assert (refused.status_code, refused.json()["detail"]["message"]) == (404, "This cook review was replaced or discarded. Review the meal again.")
    again = kitchen.send(url + "/cook-reviews", {"version": 1})
    done = kitchen.send(url + "/complete", {"version": 1, "review_id": again["id"], "deduct": False, "edits": []})
    assert "Garden scallions" in json.dumps(done["cook_record"]) and b not in json.dumps(done["cook_record"]["scopes"])


def test_a_routed_line_shows_its_food(kitchen, stocked):
    a, b = stocked
    merged = kitchen.merge(a, b)
    soup = kitchen.cook("Soup", (a, "30"))
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    stored = kitchen.query("SELECT snapshot FROM cook_reviews")
    kitchen.split(merged, *kitchen.name_food(merged, a, "cook_review"))
    again = kitchen.get(f"/recipes/{soup['id']}/cook-reviews")
    row = only(only(again["cook_reviews"])["rows"])
    assert (row["food_id"], row["food"]) == (a, "Garden scallions") and {each["food_id"] for each in row["options"]} == {a}
    assert only(reviewed["rows"])["food_id"] == b and kitchen.query("SELECT snapshot FROM cook_reviews") == stored


def test_the_newest_split_answers_a_line(kitchen, stocked):
    """A stands in for B and chives for A. A line for B planned with chives may become either, until A cannot stand in."""
    a, b = stocked
    chives = kitchen.food("Wild chives")
    kitchen.relate(a, b)
    kitchen.relate(chives, a)
    soup = kitchen.cook("Soup", (b, "30"))
    merged = kitchen.merge(a, b)
    kitchen.plan(soup, chives)
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup", selections=kitchen.selections(soup, chives))])
    question = only(kitchen.questions(merged, "cook_review"))
    assert (question["foods"], question["proposed"]) == ([a, b], b)
    kitchen.split(merged, *(answer for kind in ("cook_review", "cook_session", "cooking_plan") for answer in kitchen.name_food(merged, a, kind)))
    again = kitchen.merge(a, b, "retire")
    assert kitchen.questions(again, "cook_review") == kitchen.questions(again, "cook_session") == []
    shown = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    assert only(only(only(shown["scopes"])["lines"])["changes"])["food_id"] == b  # And no longer the chives.
    with kitchen.engine.begin() as db:  # The same line, answered again by the later split.
        db.exec_driver_sql("INSERT INTO food_split_routes VALUES (?,?,'cook_session',?,'soup',?,?,NULL)", (
            again["id"], kitchen.actor["household_id"], session["id"], only(reviewed["rows"])["requirement_id"], b))
    kitchen.split(again)
    shown = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    assert only(only(only(shown["scopes"])["lines"])["changes"])["food_id"] == b
    # The review keeps its one answer, checked again with what A has since the later split.
    assert only(only(kitchen.get(f"/recipes/{soup['id']}/cook-reviews")["cook_reviews"])["rows"])["food_id"] == a
    assert only(kitchen.send("/cook-records", {"review_id": reviewed["id"]})["effects"])["food_id"] == a


def test_a_routed_recipe_can_still_be_removed(kitchen, stocked):
    a, b = stocked
    merged = kitchen.merge(a, b)
    soup, stew = kitchen.cook("Soup", (a, "30")), kitchen.cook("Stew", (a, "30"))
    kitchen.review(soup, kitchen.checked(soup))
    session = cook_session(kitchen.client, [dish_of(stew, id="stew")])
    url = {title: f"/api/recipes/{made['id']}" for title, made in (("Soup", soup), ("Stew", stew))}
    before = {title: {**purge_preview(kitchen.client, url[title]), "preview_digest": None} for title in url}
    kitchen.split(merged, *(answer for kind in ("cook_review", "cook_session") for answer in kitchen.name_food(merged, a, kind)))
    assert {title: {**purge_preview(kitchen.client, url[title]), "preview_digest": None} for title in url} == before
    kitchen.send(f"/cook-sessions/{session['id']}/abandon", {"version": 1})
    assert len(kitchen.query("SELECT * FROM food_split_routes")) == 1


# Measurements and learning


def size_of(food):
    return subject_key("purchase", food, "g", "", "")


def sizes(kitchen, *foods):
    """The learned package size of each food and how many choices taught it."""
    found = [kitchen.explain("purchase.size", size_of(food)) for food in foods]
    return [(each["value"] if each["origin"] == "learned" else None, each["counts"]["deliberate"]) for each in found]


def test_a_routed_choice_counts_for_its_food_only(kitchen, pair):
    a, b = pair
    teach(kitchen, b, "50", 1)
    merged = kitchen.merge(a, b)
    teach(kitchen, b, "75")
    teach(kitchen, b, "60", 1)
    kitchen.units(b, "oz")
    # One question for each thing that was taught since, and none about what B taught before.
    asked = kitchen.questions(merged, "learned_preference")
    assert sorted((each["capability"], each["name"].split(" · ")[-1], each["count"]) for each in asked) == [
        ("display.personal_units", "oz", 1), ("purchase.size", "60", 1), ("purchase.size", "75", 3)]
    assert all((each["foods"], each["required"], each["proposed"]) == ([a, b], False, None) for each in asked)
    first = next(each["id"] for each in asked if each["count"] == 3)
    kitchen.split(merged, {"id": first, "food_id": a})
    assert sizes(kitchen, a, b) == [("75", 3), (None, 1)]
    exported = {json.loads(event["result"])["size"] for event in kitchen.taught("purchase.size", size_of(a))}
    assert exported == {"75"}


@pytest.mark.parametrize("answer", ["a", None])
def test_a_routed_substitution_counts_for_its_food(kitchen, pair, answer):
    a, b = pair
    leek = kitchen.food("Wild leek")
    relation = kitchen.relate(a, leek, kind="substitute", quantity_factor="1", requested_unit="g", substitute_unit="g")
    merged = kitchen.merge(a, b)
    kitchen.recipe("Soup", {"food": "Market scallions", "food_id": b, "amount": {"value": "10", "unit": "g"}, "substitution": {
        "requested_food": "Wild leek", "relation_id": relation, "quantity_factor": "1", "requested_amount": {"value": "10", "unit": "g"}},
        "selection_evidence": {"suggestion": None, "alternatives": [b, "food:garlic"]}})
    question = only(kitchen.questions(merged, "learned_preference"))
    assert question["capability"] == "food.substitution"
    kitchen.split(merged, *kitchen.name_food(merged, a, "recipe_revision"), {"id": question["id"], "food_id": answer and a})
    learned = kitchen.explain("food.substitution", leek)
    assert learned["counts"]["deliberate"] == (1 if answer else 0)
    assert learned["value"] is None or learned["value"] == a
    # Also one that counts for neither food can be exported and deleted.
    assert len(kitchen.taught("food.substitution", leek)) == 1
    assert kitchen.send("/learning/delete", {"capability": "food.substitution", "subject": leek})["deleted_count"] == 1


def entry(kitchen, food, grams, key, **changes):
    return measurement(kitchen.client, {"id": food, "name": kitchen.name(food)}, key, to_amount={"value": grams, "unit": "g"}, **changes)


def cup_of(kitchen, food):
    """How many grams a cup of this food is in a recipe, or what stops the conversion."""
    made = kitchen.recipe(next(kitchen.keys), {"food": kitchen.name(food), "food_id": food, "amount": {"value": "1", "unit": "cup"}}, convention="metric")
    identity = only(only(made["document"]["ingredients"])["interpretation"]["requirements"])["choices"][0]["id"]
    shown = kitchen.client.post(f"/api/recipes/{made['id']}/measurements", json={"units": {identity: "g"}, "context": "level"}).json()
    found = only(only(list(shown["lines"].values())))["resolution"]
    return found["amount"]["value"] if found.get("amount") else found["status"]


@pytest.mark.parametrize("answer", ["a", "b", None, "open"])
def test_a_measurement_applies_where_it_was_assigned(kitchen, pair, answer):
    a, b = pair
    entry(kitchen, b, "9", "earlier", from_amount={"value": "1", "unit": "clove"})
    merged = kitchen.merge(a, b)
    saved = entry(kitchen, b, "120", "later")
    question = only(kitchen.questions(merged, "evidence"))
    assert (question["ref"], question["foods"], question["proposed"], question["required"], question["line"]) == (
        saved["id"], [a, b], b, False, "1 cup = 120 g")
    kitchen.split(merged, *([] if answer == "open" else [{"id": question["id"], "food_id": {"a": a, "b": b}.get(answer)}]))
    listed = {food: [each["id"] for each in kitchen.get(f"/catalog/foods/{food}")["knowledge"]["evidence"]] for food in (a, b)}
    grams = {food: cup_of(kitchen, food) for food in (a, b)}
    assert [grams[food] == "120" for food in (a, b)] == [answer == "a", answer == "b"]
    assert [saved["id"] in listed[food] for food in (a, b)] == [answer == "a", answer == "b"]
    # The list of measurements names the food that each is about, so it can be corrected as that one.
    shown = next(each for each in kitchen.get("/measurements/evidence")["evidence"] if each["id"] == saved["id"])
    named = a if answer == "a" else b
    assert (shown["food"], shown["food_id"], shown.get("unassigned", False)) == (kitchen.name(named), named, answer in (None, "open"))
    corrected = entry(kitchen, named, "125", "corrected", supersedes=saved["id"])
    assert (cup_of(kitchen, named), corrected["food_id"]) == ("125", named)
    # What was saved still says B.
    assert json.loads(only(kitchen.query("SELECT payload FROM measurement_evidence WHERE id=?", saved["id"]))[0])["food_id"] == b


def test_a_replaced_measurement_counts_again(kitchen, pair):
    a, b = pair
    first = entry(kitchen, b, "110", "first")
    merged = kitchen.merge(a, b)
    second = entry(kitchen, b, "120", "second", supersedes=first["id"])
    question = only(kitchen.questions(merged, "evidence"))
    kitchen.split(merged, {"id": question["id"], "food_id": a})
    assert (cup_of(kitchen, a), cup_of(kitchen, b)) == ("120", "110")
    again = kitchen.merge(a, b)
    entry(kitchen, b, "130", "third", supersedes=second["id"])
    question = only(kitchen.questions(again, "evidence"))
    kitchen.split(again, {"id": question["id"], "food_id": b})
    # The second one, which the third corrected, was about A. For B the third corrects the first.
    assert (cup_of(kitchen, a), cup_of(kitchen, b)) == ("120", "130")


@pytest.mark.parametrize("meant", ["a", "b"])
def test_an_open_measurement_can_be_corrected_for_either_food(kitchen, pair, meant):
    """It replaced one of A while the foods were one. Corrected as A, that one is replaced again."""
    a, b = pair
    first = entry(kitchen, a, "80", "first")
    merged = kitchen.merge(a, b)
    second = entry(kitchen, b, "90", "second", supersedes=first["id"])
    kitchen.split(merged)
    assert cup_of(kitchen, a) == "80"
    third = entry(kitchen, {"a": a, "b": b}[meant], "95", "third", supersedes=second["id"])
    assert (cup_of(kitchen, a), cup_of(kitchen, b)) == (("95", "unavailable") if meant == "a" else ("80", "95"))
    assert {each["id"] for each in kitchen.get("/measurements/evidence")["evidence"]} == {third["id"], *([first["id"]] if meant == "b" else [])}


def test_only_the_newest_open_measurement_is_listed(kitchen, pair):
    """A split leaves one open. It is corrected in the next merge, and that one is left open as well."""
    a, b = pair
    merged = kitchen.merge(a, b)
    first = entry(kitchen, b, "85", "first")
    kitchen.split(merged)
    again = kitchen.merge(a, b)
    second = entry(kitchen, b, "90", "second", supersedes=first["id"])
    kitchen.split(again)
    assert only(kitchen.get("/measurements/evidence")["evidence"])["id"] == second["id"]
    entry(kitchen, a, "95", "third", supersedes=second["id"])
    assert (cup_of(kitchen, a), cup_of(kitchen, b)) == ("95", "unavailable")


def test_unclear_observations_stay_out_after_replay(kitchen, pair):
    a, b = pair
    teach(kitchen, a, "40")
    merged = kitchen.merge(a, b)
    teach(kitchen, b, "75", 4)
    run = kitchen.send("/learning/replay", {"capability": "purchase.size", "version": 1})
    kitchen.split(merged)
    refused = kitchen.client.post("/api/learning/activate", json={"operation_id": "activate", "run_id": run["id"]})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "learning_evidence_changed")
    assert sizes(kitchen, a, b) == [("40", 3), (None, 0)]
    kitchen.send("/learning/activate", {"run_id": kitchen.send("/learning/replay", {"capability": "purchase.size", "version": 1})["id"]})
    assert sizes(kitchen, a, b) == [("40", 3), (None, 0)]


def test_unclear_observations_can_be_exported_and_deleted(kitchen, pair):
    a, b = pair
    merged = kitchen.merge(a, b)
    teach(kitchen, b, "75")
    kitchen.split(merged)
    assert len(kitchen.taught("purchase.size", size_of(b))) == 3 and kitchen.taught("purchase.size", size_of(a)) == []
    deleted = kitchen.send("/learning/delete", {"capability": "purchase.size", "subject": size_of(b)})
    assert deleted["deleted_count"] == 3 and kitchen.taught("purchase.size", size_of(b)) == []


def test_an_open_link_blocks_but_open_evidence_does_not(kitchen, stocked, merged):
    a, b = stocked
    entry(kitchen, b, "120", "later")
    teach(kitchen, b, "75", 1)
    assert {each["kind"] for each in kitchen.questions(merged)} == {"evidence", "learned_preference"}
    assert kitchen.asked(merged)["confirmable"]
    kitchen.plan(kitchen.cook("Soup", (a, "10")), b)
    question = only(kitchen.questions(merged, "cooking_plan"))
    shown = kitchen.asked(merged)
    assert (shown["confirmable"], shown["missing"]) == (False, [question["id"]])
    assert kitchen.refused_split(merged, 422, "review_required") == {
        "code": "review_required", "message": "Answer every open question before splitting these foods.", "missing": [question["id"]]}
    kitchen.split(merged, {"id": question["id"], "food_id": a})


# Other members


def test_another_members_work_follows_its_ingredients(kitchen, mia, stocked):
    a, b = stocked
    shallot = kitchen.food("Shallots")
    kitchen.relate(a, shallot)
    merged = kitchen.merge(a, b)
    stew = kitchen.cook("Secret stew", (a, "300"))
    plan = mia.plan(stew, b)
    hers = mia.shop(stew, plan)
    reviewed = mia.review(stew, mia.checked(stew))
    mia.prefer("food.choice", shallot, b)
    before = kitchen.asked(merged)
    assert before["confirmable"] and {each["kind"] for each in before["questions"]} <= {"recipe_revision"}
    hidden = [row for row in before["bindings"] if row["label"] == "follows"]
    assert sorted(row["kind"] for row in hidden) == ["cook_review", "cooking_plan", "grocery_list", "manual_preference"]
    assert all(row.keys() == {"kind", "label", "ref", "private"} for row in hidden)
    for word in ("Secret", "Shallots", "mia", mia.actor["id"], hers["id"], stew["id"], reviewed["id"]):
        assert word not in json.dumps(before), word
    done = kitchen.split(merged)
    assert "mia" not in json.dumps(done)
    assert only(mia.get(f"/groceries/{hers['id']}")["lines"])["food_id"] == a
    assert only(mia.checked(stew)["stock_check"]["rows"])["food_id"] == a
    record = mia.send("/cook-records", {"review_id": reviewed["id"]})
    assert only(record["effects"])["food_id"] == a
    assert mia.explain("food.choice", shallot)["value"] == a


def test_another_members_learning_counts_for_neither(kitchen, mia, stocked, merged):
    a, b = stocked
    without = kitchen.asked(merged)
    subject = subject_key("display", "cooking", "food", b)
    for unit in ("oz", "lb"):
        mia.units(b, unit)
    mia.forget("display.personal_units", subject)
    shown = kitchen.asked(merged)
    assert [each["kind"] for each in shown["questions"]] == [each["kind"] for each in without["questions"]] == []
    assert {**shown, "preview_digest": None} == {**without, "preview_digest": None}
    kitchen.split(merged)
    routes = kitchen.query("SELECT kind,food_id FROM food_split_routes")
    assert routes == [("observation", None)] * 2
    for food in (a, b):
        assert mia.explain("display.personal_units", subject_key("display", "cooking", "food", food))["counts"]["deliberate"] == 0


# Several merges


def test_a_later_merge_is_ended_first(kitchen, stocked, changed):
    a, b = stocked
    leek, = kitchen.named("Wild leek")
    body = kitchen.split_body(changed, kitchen.shares(changed))
    later = kitchen.merge(b, leek)
    shown = kitchen.asked(changed)
    assert (only(shown["blockers"])["ref"], shown["confirmable"], shown["questions"]) == (later["id"], False, [])
    before = kitchen.dump()
    assert kitchen.ask_split(changed, body).json()["detail"]["code"] == "preview_changed"
    refused = kitchen.ask_split(changed, kitchen.split_body(changed))
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "blocked")
    assert "Market scallions → Wild leek" in refused.json()["detail"]["message"]
    assert kitchen.dump() == before
    kitchen.part(later)
    kitchen.split(changed, kitchen.shares(changed))
    assert (kitchen.grams(a), kitchen.grams(b)) == ("100", "160")


def test_a_split_merge_is_closed(kitchen, stocked, changed):
    a, b = stocked
    body = kitchen.split_body(changed, kitchen.shares(changed))
    kitchen.split(changed, kitchen.shares(changed))
    before, url = kitchen.dump(), f"/api/foods/merges/{changed['id']}"
    for refused in (kitchen.client.post(url + "/split/preview", json={"assignments": []}), kitchen.ask_split(changed, body),
                    kitchen.client.post(url + "/undo/preview", json={}),
                    kitchen.ask_part(changed, {"operation_id": "undo", "preview_digest": body["preview_digest"]})):
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "already_closed")
    assert kitchen.dump() == before
    listed = only(kitchen.get("/foods/merges", food_id=a)["merges"])
    assert listed["split"] and listed["undone_at"]
    again = kitchen.merge(a, b)
    kitchen.part(again)
    assert [row["split"] for row in kitchen.get("/foods/merges", food_id=a)["merges"]] == [False, True]


@pytest.mark.parametrize("key", ["same", "own"])
def test_two_splits_at_once_make_one(kitchen, mia, stocked, changed, key):
    a, b = stocked
    mine = kitchen.split_body(changed, kitchen.shares(changed))
    other, hers = (kitchen, mine) if key == "same" else (mia, mia.split_body(changed, mia.shares(changed, "60", "200")))
    replies = race_writes(kitchen.engine, lambda: kitchen.ask_split(changed, mine), lambda: other.ask_split(changed, hers))
    if key == "same":
        assert [reply.status_code for reply in replies] == [200, 200] and replies[0].json() == replies[1].json()
    else:
        assert sorted(reply.status_code for reply in replies) == [200, 409]
        assert next(reply for reply in replies if reply.status_code == 409).json()["detail"]["code"] == "already_closed"
    assert (kitchen.grams(a), kitchen.grams(b)) in ([("100", "160")] if key == "same" else [("100", "160"), ("60", "200")])
    assert len(kitchen.query("SELECT * FROM stock_changes WHERE action='split'")) == 4


@pytest.mark.parametrize("shares", [("100", "150"), ("50", "200")])
def test_an_older_merge_sees_the_assigned_shares(kitchen, stocked, shares):
    """A and C become B. The second merge is split, also with the amounts that A and B had, so what B has is not what the first left."""
    a, b = stocked
    c, = kitchen.named("Wild leek")
    kitchen.stock(c, "0")
    first = kitchen.merge(a, b)
    second = kitchen.merge(c, b)
    kitchen.buy(b, "0.5")
    kitchen.change(b, "remove", "0.5")
    kitchen.split(second, kitchen.shares(second, "0", "250") if shares == ("100", "150") else kitchen.shares(second, "50", "200"))
    row = only(kitchen.blocked(first, *["stock_change"] * 3)[-1:])
    assert (row["ref"], row["action"]) == (second["id"], "split")
    now = "250" if shares == ("100", "150") else "200"
    question = only(kitchen.questions(first, "balance"))
    assert question["now"] == now
    kitchen.split(first, kitchen.shares(first, "100", str(int(now) - 100)))
    assert kitchen.grams(a) == "100"


# Requests, retries and recovery


def test_answers_that_do_not_fit_are_refused(kitchen, stocked, changed):
    a, b = stocked
    question = only(kitchen.questions(changed))["id"]
    third = kitchen.food("Wild leek")
    # Numbers that leave something over or go beyond what is there keep the question open.
    for shares, left in (((  "101", "160"), "-1"), (("100", "100"), "60")):
        answer = kitchen.shares(changed, *shares)
        shown = kitchen.asked(changed, answer)
        assert (only(shown["questions"])["left"], shown["confirmable"], shown["missing"]) == (left, False, [question])
        assert kitchen.refused_split(changed, 422, "review_required", answer)["missing"] == [question]
    wrong = [{"id": question, "shares": shares} for shares in (
        {a: "-1", b: "261"}, {a: "100", third: "160"}, {a: "1e2", b: "160"}, {a: "low", b: "160"}, {a: "", b: "260"}, {a: 100, b: 160},
        {a: "100/0", b: "160"}, {a: "100", b: "160", third: "0"})]
    wrong += [{"id": question, "food_id": a}, {"id": question}, {"id": "0" * 64, "food_id": a}, {"id": question, "shares": {}, "food_id": a},
              {"id": question, "shares": {a: "100", b: "160"}, "extra": 1}]
    for answer in wrong:
        kitchen.refused_split(changed, 422, "invalid_request", answer)
        refused = kitchen.client.post(f"/api/foods/merges/{changed['id']}/split/preview", json={"assignments": [answer]})
        assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "invalid_request"), answer
    kitchen.refused_split(changed, 422, "invalid_request", kitchen.shares(changed), kitchen.shares(changed))
    kitchen.refused_split(changed, 422, "invalid_request", kitchen.shares(changed), extra=1)
    kitchen.split(changed, kitchen.shares(changed))


def test_a_foreign_merge_or_food_is_not_found(platform, kitchen, stocked, changed):
    a, b = stocked
    bob = Kitchen(platform, "bob")
    theirs = bob.food("Bob's secret leek")
    question = only(kitchen.questions(changed))["id"]
    body, url = kitchen.split_body(changed, kitchen.shares(changed)), f"/api/foods/merges/{changed['id']}/split"
    refused = kitchen.refused_split(changed, 404, "not_found", {"id": question, "shares": {a: "100", theirs: "160"}})
    assert "secret" not in json.dumps(refused)
    before = kitchen.dump()
    for client, status, code in ((bob.client, 404, "not_found"), (platform.client(), 401, "sign_in_required")):
        for reply in (client.post(url + "/preview", json={"assignments": []}), client.post(url, json=body)):
            assert (reply.status_code, reply.json()["detail"]["code"]) == (status, code)
            assert "scallions" not in reply.text and a not in reply.text
    assert kitchen.dump() == before


def test_a_later_purchase_needs_a_new_preview(kitchen, stocked, changed):
    a, b = stocked
    answer = kitchen.shares(changed)
    old = kitchen.split_body(changed, answer)["preview_digest"]
    kitchen.buy(b, "10")
    assert kitchen.refused_split(changed, 409, "preview_changed", answer, preview_digest=old) == {
        "code": "preview_changed", "message": "These foods changed. Preview the split again."}
    # The question is still the same one, with more to share out.
    assert only(kitchen.asked(changed, answer)["questions"])["left"] == "10"


def test_a_repeated_split_returns_its_first_reply(kitchen, stocked, merged):
    a, b = stocked
    kitchen.buy(b)
    kitchen.recipe("Pie", {"food": "Garden scallions", "food_id": b, "amount": {"value": "10", "unit": "g"}})
    answers = [kitchen.shares(merged, "100", "200"), *kitchen.name_food(merged, a, "recipe_revision")]
    body = kitchen.split_body(merged, *answers)
    last = kitchen.query("SELECT MAX(rowid) FROM observations")[0][0]
    discard_success(lambda: kitchen.ask_split(merged, body))
    first = kitchen.ask_split(merged, body)
    assert first.status_code == 200 and first.json()["transfer_count"] == 2
    observed = "SELECT json_extract(envelope,'$.action') FROM observations WHERE rowid>? ORDER BY 1"
    assert kitchen.query(observed, last) == [("catalog.food.merge_split",), ("recipe.saved",)]
    again = kitchen.merge(a, b)
    before = kitchen.dump()
    assert kitchen.ask_split(merged, body).json() == first.json()
    for refused in (kitchen.ask_split(again, body), kitchen.ask_split(merged, {**body, "preview_digest": "1" * 64}),
                    kitchen.ask_split(merged, {**body, "assignments": answers[:1]})):
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "key_reused")
    assert kitchen.dump() == before


def everything_open(kitchen, mia):
    """A merge whose split writes to every table that one can write to, and its answers."""
    a, b = full_kitchen(kitchen, mia)
    kitchen.track(a, "quantity")
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    merged = kitchen.merge(a, b, "redirect")
    kitchen.track(b, "quantity")
    kitchen.change(b, "recalibrate", "260")
    kitchen.default(b, "60", version=kitchen.query("SELECT version FROM purchase_defaults WHERE food_id=?", b)[0][0])
    entry(kitchen, b, "120", "later")
    stew = kitchen.cook("Stew", (a, "300"))
    kitchen.shop(stew, kitchen.plan(stew, b))
    kitchen.review(stew, kitchen.checked(stew))
    cook_session(kitchen.client, [dish_of(stew, id="stew")])
    meal(kitchen.client, [dish_of(stew, selections=kitchen.selections(stew, b), id=None)], multiplier="1")
    kitchen.recipe("Pie", {"food": kitchen.name(a), "food_id": b, "amount": {"value": "10", "unit": "g"}})
    kitchen.prefer("food.choice", leek, b)
    answers = [{"id": each["id"], "shares": {a: "100", b: "160"} if each["unit"] != "presence" else {a: "low", b: "available"}}
               if each["kind"] == "balance" else {"id": each["id"], "food_id": each["foods"][0]} for each in kitchen.questions(merged)]
    return a, b, merged, answers


@pytest.mark.long
def test_a_failure_at_any_write_keeps_the_merge(kitchen, mia, tmp_path):
    """Each statement that the split runs is made to fail once, from the first transfer to the saved reply."""
    _, _, merged, answers = everything_open(kitchen, mia)
    body = kitchen.split_body(merged, *answers)
    with closing(sqlite3.connect(kitchen.path)) as db:  # SQLite takes no trigger on a full-text table and can crash with one beside it.
        tables = [name for name, in db.execute(
            "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' AND name<>'platform_version'")]
    shown = kitchen.asked(merged, *answers)
    before, saved = kitchen.dump(), tmp_path / "start.sqlite"
    with closing(sqlite3.connect(kitchen.path)) as live, closing(sqlite3.connect(saved)) as start:
        live.backup(start)
    failed = set()
    for table in tables:
        for event in ("INSERT", "UPDATE", "DELETE"):
            with kitchen.engine.begin() as db:
                db.exec_driver_sql(f"CREATE TRIGGER fixture_failure AFTER {event} ON {table} BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
            try:
                response = kitchen.ask_split(merged, body)
                assert response.status_code == 200, response.text
            except Exception as error:
                assert "fixture failure" in str(error)
                failed.add((table, event))
            finally:
                with kitchen.engine.begin() as db:
                    db.exec_driver_sql("DROP TRIGGER fixture_failure")
            if (table, event) in failed:
                assert kitchen.dump() == before, (table, event)
                assert kitchen.asked(merged, *answers) == shown
            else:
                with closing(sqlite3.connect(saved)) as start, closing(sqlite3.connect(kitchen.path)) as live:
                    start.backup(live)
                assert kitchen.dump() == before
    assert {table for table, _ in failed} == {
        "stock_balances", "stock_changes", "purchase_defaults", "measurement_preferences", "learning_overrides", "stock_settings",
        "retired_relations", "food_redirects", "food_merge_undos", "food_split_routes", "cook_reviews", "grocery_lists", "cook_plans", "meals", "meal_dishes", "foods",
        "revisions", "revision_foods", "recipes", "operations", "observations", "learning_observation_order"}
    assert kitchen.ask_split(merged, body).status_code == 200


def test_versions_from_before_a_split_are_old(kitchen, stocked):
    a, b = stocked
    kitchen.default(a, "50")
    apart = {food: kitchen.row_version(food) for food in (a, b)}
    merged = kitchen.merge(a, b)
    kitchen.buy(b)
    size = kitchen.query("SELECT version FROM purchase_defaults")[0][0]
    kitchen.default(b, "60", version=size)
    soup = kitchen.cook("Soup", (a, "1000"))
    plan = kitchen.plan(soup, b)
    shopping = kitchen.shop(soup, plan)
    dinner = meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, b), id=None)], multiplier="1")
    together = kitchen.row_version(b)
    kitchen.split(merged, kitchen.shares(merged, "100", "200"), *(
        {"id": each["id"], "food_id": a} for each in kitchen.questions(merged) if each["required"] and each["kind"] != "balance"))

    def old(method, url, body, code):
        refused = getattr(kitchen.client, method)("/api" + url, json={"operation_id": next(kitchen.keys), **body})
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, code), refused.text
    for food in (a, b):
        for version in {apart[food], together}:
            refused = kitchen.ask_change(food, "add", "5", version=version)
            assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "stock_changed")
        for version in (1, size, size + 1):
            old("post", "/groceries/purchase-defaults", {"food_id": food, "unit": "g", "state": "", "basis": "", "size": "9", "version": version},
                "package_size_changed")
    old("post", f"/groceries/{shopping['id']}/receive", {"version": shopping["version"], "lines": [
        {"id": only(shopping["lines"])["id"], "amount": "1"}]}, "grocery_list_changed")
    old("put", f"/recipes/{soup['id']}/cooking-plan", {
        "base_revision": soup["revision_id"], "version": plan["version"], "scale": "2", "checked": [], "component_choices": [],
        "selections": plan["selections"]}, "cooking_plan_changed")
    old("put", f"/meals/{dinner['id']}", {"version": dinner["version"], "name": "Late", "multiplier": "1", "dishes": dinner["dishes"]}, "meal_changed")


def test_previewing_a_split_writes_nothing(kitchen, mia):
    a, b, merged, answers = everything_open(kitchen, mia)
    before = kitchen.dump()
    shown = kitchen.asked(merged)
    # What is proposed is not an answer.
    assert any(each.get("proposed") for each in shown["questions"]) and not shown["confirmable"]
    assert all(each.get("food_id") is None and each.get("shares") is None for each in shown["questions"])
    answered = kitchen.asked(merged, *answers)
    assert answered["confirmable"] and answered["preview_digest"] == shown["preview_digest"]
    assert kitchen.dump() == before


def test_history_reads_the_same_after_a_split(kitchen, mia):
    a, b, merged, answers = everything_open(kitchen, mia)
    kept = {"revisions": "document", "measurement_evidence": "payload", "observations": "envelope", "cook_sessions": "snapshot", "cook_reviews": "snapshot",
            "stock_changes": "reason", "food_merges": "effects"}
    earlier = {table: kitchen.query(f"SELECT id,{column} FROM {table} ORDER BY rowid") for table, column in kept.items()}
    history = kitchen.get(f"/stock/history/{b}")["changes"]
    kitchen.split(merged, *answers)
    for table, column in kept.items():
        assert kitchen.query(f"SELECT id,{column} FROM {table} ORDER BY rowid")[:len(earlier[table])] == earlier[table], table
    after = {change["id"]: change for food in (a, b) for change in kitchen.get(f"/stock/history/{food}")["changes"]}
    assert [after[change["id"]] for change in history] == history


def test_a_split_survives_restart_and_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    names = ("food_merges", "food_merge_undos", "food_split_routes", "food_redirects", "stock_changes", "stock_balances", "cook_reviews")
    with installation(path) as instance:
        k = Kitchen(instance)
        a, b = k.named("Garden scallions", "Market scallions")
        for food, amount in ((a, "100"), (b, "150")):
            k.stock(food, amount)
        merged = k.merge(a, b)
        k.buy(b)
        k.change(b, "remove", "40")
        soup = k.cook("Soup", (a, "30"))
        reviewed = k.review(soup, k.checked(soup))
        entry(k, b, "120", "later")
        k.split(merged, k.shares(merged), *k.name_food(merged, a, "cook_review"), *k.name_food(merged, a, "evidence"))
        saved = {name: k.dump()[name] for name in names}
        assert len(saved["food_split_routes"]) == len(saved["food_merge_undos"]) == 1 and a in k.query("SELECT checked_again FROM cook_reviews")[0][0]
    restored = tmp_path / "restored.sqlite"

    def check(instance):
        again = Kitchen(instance, client=instance.login())
        assert {name: again.dump()[name] for name in names} == saved
        assert [again.get(f"/catalog/foods/{food}")["id"] for food in (a, b)] == [a, b]
        assert [again.on_hand(food) for food in (a, b)] == ["100", "160"]
        assert only(again.get("/foods/merges", food_id=a)["merges"])["split"]
        assert only(only(again.get(f"/recipes/{soup['id']}/cook-reviews")["cook_reviews"])["rows"])["food_id"] == a
    with installation(path) as instance:
        check(instance)
    restore_backup(path, restored)
    with installation(restored) as instance:
        check(instance)
        again = Kitchen(instance, client=instance.login())
        again.send("/cook-records", {"operation_id": "after", "review_id": reviewed["id"]})
        assert [again.on_hand(food) for food in (a, b)] == ["70", "160"]


def test_every_reader_sees_both_shares(kitchen, stocked, changed):
    a, b = stocked
    kitchen.split(changed, kitchen.shares(changed))
    for food, amount in ((a, "100"), (b, "160")):
        assert kitchen.on_hand(food) == amount
        soup, short = kitchen.cook(f"Soup {food}", (food, "1000")), str(1000 - int(amount))
        row = only(kitchen.checked(soup)["stock_check"]["rows"])
        assert (row["food_id"], row["allocated"], row["shortfall"]) == (food, amount, short)
        line = only(kitchen.shop(soup, kitchen.confirmed(soup))["lines"])
        assert (line["food_id"], line["shortfall"]) == (food, short)
        session = cook_session(kitchen.client, [dish_of(soup, id="soup")], operation="cook-" + food)
        reviewed = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
        assert only(only(reviewed["scopes"])["lines"])["available"] == amount


def test_a_split_teaches_nothing(kitchen, mia):
    a, b, merged, answers = everything_open(kitchen, mia)
    capabilities = ("food.choice", "food.identity", "food.substitution", "purchase.size", "measurement.accounting",
                    "measurement.estimate", "stock.tracking", "display.personal_units")

    def taught():
        return sorted(observed["id"] for capability in capabilities
                      for observed in kitchen.get("/learning/export", capability=capability)["observations"])
    before = taught()
    kitchen.split(merged, *answers)
    assert before and taught() == before
    assert values(kitchen)
