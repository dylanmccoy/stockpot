"""P13A2a: live work follows a household's food redirects, and what was saved keeps its own IDs.

Every test stores the redirects itself, because no route does. A redirects to C unless a test says otherwise.
"""
import json
from pathlib import Path
import re

import pytest

from platform_app import food_redirects, merge_preview
from platform_app.database import read_transaction
from platform_app.preference_subjects import subject_key
from tests.food_references import LOOKUP
from tests.platform_fixtures import (cook_session, dish_of, installation, meal, measurement, platform,
                                     previewed, recipe, redirect, restore_backup, unread_lines)
from tests.test_platform_e04b import use
from tests.test_platform_e07a import member
from tests.test_platform_e09b import split
from tests.test_platform_p13a1a import HERBS, only
from tests.test_platform_p13a1b import URL as MERGES, Kitchen as Records, rows
from tests.test_platform_persistence_contract import dump


class Kitchen(Records):
    """The foods, recipes and plans of P13A1b, with redirects between them."""

    def merge(self, source, target, version=1):
        redirect(self.engine, self.actor["household_id"], source, target, version)

    def get(self, url, **params):
        response = self.client.get("/api" + url, params=params or None)
        assert response.status_code == 200, response.text
        return response.json()

    def listed(self, food, view="all"):
        """The stock list's entries of one food."""
        return [each for each in self.get("/stock", view=view)["foods"] if each["id"] == food]

    def held(self, food, unit="g"):
        """The one balance of a food in a unit, or None when it has none."""
        found = [row for row in only(self.listed(food))["balances"] if row["unit"] == unit]
        return only(found) if found else None

    def on_hand(self, food, unit="g"):
        found = self.held(food, unit)
        return found and found["value"]

    def stored(self, food, unit="g"):
        """The value in this food's own row, whatever it is merged into."""
        found = self.query("SELECT value FROM stock_balances WHERE food_id=? AND unit=?", food, unit)
        return only(found)[0] if found else None

    def ask_change(self, food, action, amount=None, version=None, key=None, **changes):
        if version is None:
            held = self.held(changes.pop("live", food), "presence" if amount is None and action != "reverse" else "g")
            version = held["version"] if held else 0
        body = {"operation_id": key or next(self.keys), "food_id": food, "action": action, "version": version,
                "amount": amount, "unit": "g", "reason": "Kitchen", **changes}
        return self.client.post("/api/stock/change", json=body)

    def change(self, food, action, amount=None, **changes):
        response = self.ask_change(food, action, amount, **changes)
        assert response.status_code == 200, response.text
        return response.json()

    def ledger(self, food):
        """This food's own entries, oldest first."""
        return self.query("""SELECT action,before_value,after_value FROM stock_changes WHERE food_id=? AND action!='mode'
            ORDER BY sequence""", food)

    def cook(self, title, *foods, **changes):
        """A recipe with these (food, grams) lines. Its wording is each food's own name."""
        return self.recipe(title, *({"food": self.name(food), "food_id": food, "amount": {"value": grams, "unit": "g"}}
                                    for food, grams in foods), **changes)

    def name(self, food):
        return self.query("SELECT name FROM foods WHERE id=?", food)[0][0]

    def checked(self, made):
        return self.get(f"/recipes/{made['id']}/cooking-plan")

    def confirmed(self, made):
        """A saved plan of this recipe with nothing chosen."""
        shown = self.checked(made)
        return self.put(f"/recipes/{made['id']}/cooking-plan", {
            "base_revision": made["revision_id"], "version": shown["version"], "scale": "1", "checked": [],
            "component_choices": [], "selections": shown["selections"]})

    def select(self, shopping, **planned):
        """The list with every line checked and planned the same way."""
        blank = {"package_size": None, "packages": None, "purchase_amount": None, "unit": None}
        return self.put(f"/groceries/{shopping['id']}", {"version": shopping["version"], "lines": [
            {"id": line["id"], "selected": True, "remember_size": False, "default_version": None,
             **{**blank, **planned}} for line in shopping["lines"]]})

    def explain(self, capability, subject, **params):
        return self.get("/learning/explain", capability=capability, subject=subject, **params)

    def taught(self, capability, subject):
        """What was observed about a subject."""
        return self.get("/learning/export", capability=capability, subject=subject)["observations"]

    def dump(self):
        return dump(self.path)


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


@pytest.fixture
def pair(kitchen):
    """A and C, each counted in grams."""
    a, c = kitchen.food("Roma tomatoes"), kitchen.food("Tomatoes")
    for food in (a, c):
        kitchen.track(food, "quantity")
    return a, c


def both(kitchen, a, c, old="100", own="150"):
    """The usual two balances and their redirect."""
    kitchen.stock(a, old)
    kitchen.stock(c, own)
    kitchen.merge(a, c)


# Identity


def test_without_redirects_an_id_is_its_own(kitchen, pair):
    a, c = pair
    with read_transaction(kitchen.engine) as connection:
        redirects = food_redirects.saved(connection, kitchen.actor["household_id"])
    assert redirects == {}
    assert [food_redirects.resolve(redirects, food) for food in (a, c)] == [a, c]
    assert food_redirects.alike(redirects, a) == [a]


def test_a_chain_reads_as_one_food(kitchen, pair):
    a, c = pair
    b = kitchen.food("Beefsteak tomatoes")
    kitchen.stock(a, "100")
    kitchen.stock(c, "150")
    kitchen.merge(a, b)
    kitchen.merge(b, c)
    with read_transaction(kitchen.engine) as connection:
        redirects = food_redirects.saved(connection, kitchen.actor["household_id"])
    assert [food_redirects.resolve(redirects, food) for food in (a, b, c)] == [c, c, c]
    assert kitchen.on_hand(c) == "250"
    assert not kitchen.listed(a) and not kitchen.listed(b)
    found = [food["id"] for food in kitchen.get("/catalog/search", q="tomatoes")["foods"]]
    assert found.count(c) == 1 and not {a, b} & set(found)
    assert [food["id"] for food in kitchen.get("/stock", q="Roma tomatoes", view="all")["foods"]] == [c]


def test_every_reader_sees_one_balance(kitchen, pair):
    a, c = pair
    soup = kitchen.cook("Soup", (a, "1000"))
    both(kitchen, a, c)
    row = only(kitchen.checked(soup)["stock_check"]["rows"])
    assert (row["food_id"], row["food"], row["allocated"], row["shortfall"]) == (c, "Tomatoes", "250", "750")
    assert [(option["food_id"], option["available"]) for option in row["options"]] == [(c, True)]
    assert only(row["stock_detail"])["value"] == "250"
    plan = kitchen.confirmed(soup)
    line = only(kitchen.shop(soup, plan)["lines"])
    assert (line["food_id"], line["shortfall"]) == (c, "750")
    shown = previewed(kitchen.client, [dish_of(soup, id="soup")])
    need = only(kitchen.client.post("/api/meals/preview", json={
        name: shown[name] for name in ("multiplier", "dishes")}).json()["plan"]["needs"])
    assert (need["food_id"], need["food"], need["allocated"], need["shortfall"]) == (c, "Tomatoes", "250", "750")
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    reviewed = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    line = only(only(reviewed["scopes"])["lines"])
    assert (line["available"], line["actual"]) == ("250", "250")
    assert kitchen.on_hand(c) == "250"


def test_a_line_for_a_retired_food_credits_the_survivor(kitchen, pair):
    a, c = pair
    soup = kitchen.cook("Soup", (a, "250"))
    shopping = kitchen.shop(soup, kitchen.confirmed(soup))
    assert only(shopping["lines"])["food_id"] == a
    kitchen.merge(a, c)
    line = only(kitchen.get(f"/groceries/{shopping['id']}")["lines"])
    assert (line["food_id"], line["food"], line["tracking"]) == (c, "Tomatoes", "quantity")
    shopping = kitchen.select(shopping, purchase_amount="250")
    body = {"operation_id": "receive", "version": shopping["version"],
            "lines": [{"id": line["id"], "amount": "250"}]}
    first = kitchen.client.post(f"/api/groceries/{shopping['id']}/receive", json=body)
    assert first.status_code == 200, first.text
    assert (kitchen.on_hand(c), kitchen.stored(c), kitchen.stored(a)) == ("250", "250", None)
    again = kitchen.client.post(f"/api/groceries/{shopping['id']}/receive", json=body)
    assert again.json() == first.json()
    assert kitchen.on_hand(c) == "250"


def test_a_retry_across_a_redirect_returns_the_first_reply(kitchen, pair):
    a, c = pair
    added = {"operation_id": "added", "food_id": a, "action": "recalibrate", "version": 0, "amount": "500", "unit": "g",
             "reason": "Count"}
    changed = kitchen.client.post("/api/stock/change", json=added)
    soup = kitchen.cook("Soup", (a, "700"))
    shopping = kitchen.select(kitchen.shop(soup, kitchen.confirmed(soup)), purchase_amount="200")
    receipt = {"operation_id": "receipt", "version": shopping["version"],
               "lines": [{"id": only(shopping["lines"])["id"], "amount": "200"}]}
    url = f"/api/groceries/{shopping['id']}/receive"
    received = kitchen.client.post(url, json=receipt)
    reviewed = kitchen.review(soup, kitchen.checked(soup))
    record = {"operation_id": "record", "review_id": reviewed["id"]}
    recorded = kitchen.client.post("/api/cook-records", json=record)
    assert [each.is_success for each in (changed, received, recorded)] == [True] * 3
    assert recorded.json()["effects"][0]["food_id"] == only(received.json()["lines"])["food_id"] == a
    kitchen.merge(a, c)
    before = kitchen.dump()
    assert kitchen.client.post("/api/stock/change", json=added).json() == changed.json()
    assert kitchen.client.post(url, json=receipt).json() == received.json()
    assert kitchen.client.post("/api/cook-records", json=record).json() == recorded.json()
    reused = kitchen.client.post("/api/stock/change", json={**added, "food_id": c})
    assert (reused.status_code, reused.json()["detail"]["code"]) == (409, "key_reused")
    assert kitchen.dump() == before


def test_a_pinned_cook_takes_from_the_survivor(kitchen, pair):
    a, c = pair
    b = kitchen.food("Beefsteak tomatoes")
    kitchen.track(b, "quantity")
    kitchen.stock(b, "300")
    soup = kitchen.cook("Soup", (b, "100"))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    single = kitchen.review(soup, kitchen.checked(soup))
    with kitchen.engine.begin() as db:
        db.exec_driver_sql("DELETE FROM stock_balances WHERE food_id=?", (b,))
    kitchen.stock(c, "500")
    kitchen.merge(b, c)
    url = f"/cook-sessions/{session['id']}"
    reviewed = kitchen.send(url + "/cook-reviews", {"version": 1})
    line = only(only(reviewed["scopes"])["lines"])
    assert only(line["changes"])["food_id"] == c
    kitchen.send(url + "/complete", {"version": 1, "review_id": reviewed["id"], "deduct": True, "edits": []})
    assert (kitchen.stored(c), kitchen.stored(b)) == ("400", None)
    snapshot = kitchen.get(url)["snapshot"]
    asked = only(only(snapshot["dishes"])["requirements"])
    assert (asked["food"], asked["choice"]["food_id"], only(snapshot["rows"])["food_id"]) == ("Beefsteak tomatoes", b, b)
    assert asked["original"] == "100 g Beefsteak tomatoes"
    # A review of one recipe keeps its food and label too, and can still be recorded.
    effect = only(kitchen.send("/cook-records", {"review_id": single["id"]})["effects"])
    assert (effect["food_id"], effect["food"], effect["actual"]) == (b, "Beefsteak tomatoes", "100")
    assert kitchen.stored(c) == "300"


def test_a_bunch_stays_apart_from_grams(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "2", "bunch")
    kitchen.stock(c, "150")
    kitchen.merge(a, c)
    assert {row["unit"]: row["value"] for row in only(kitchen.listed(c))["balances"]} == {"bunch": "2", "g": "150"}
    kitchen.change(c, "remove", "50")
    assert (kitchen.on_hand(c, "bunch"), kitchen.on_hand(c)) == ("2", "100")


def test_a_loop_is_refused_before_any_effect(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "100")
    kitchen.merge(a, c)
    kitchen.merge(c, a)
    before = kitchen.dump()
    asked = [kitchen.ask_change(a, "add", "50", version=1), kitchen.client.get("/api/stock"),
             kitchen.client.get("/api/catalog/search", params={"q": "tomatoes"}),
             kitchen.client.get(f"/api/catalog/foods/{a}")]
    assert [(each.status_code, each.json()["detail"]["message"]) for each in asked] == [
        (409, "These food redirects form a loop")] * len(asked)
    assert kitchen.dump() == before


def test_a_foreign_redirect_shows_nothing(kitchen, pair, platform):
    a, _ = pair
    other = Kitchen(platform, "bob")
    secret, survivor = other.food("Secret spice"), other.food("Hidden herb")
    soup = kitchen.cook("Soup", (a, "100"))
    plan = kitchen.confirmed(soup)
    shopping = kitchen.shop(soup, plan)
    other.merge(secret, survivor)
    kitchen.stock(a, "100")
    before = kitchen.dump()
    picked = kitchen.selections(soup, secret)
    asked = [
        kitchen.ask_change(secret, "add", "50", version=0),
        kitchen.client.post("/api/groceries/purchase-defaults", json={
            "operation_id": "default", "food_id": secret, "unit": "g", "state": "", "basis": "", "size": "5", "version": 0}),
        kitchen.client.post("/api/meals", json={"operation_id": "meal", "name": "Dinner", "multiplier": "1", "dishes": [
            dish_of(soup, selections=picked)]}),
        kitchen.client.get(f"/api/catalog/foods/{secret}")]
    for refused in asked:
        assert refused.status_code == 404
        assert not any(word in refused.text for word in ("Secret", "Hidden", secret, survivor))
    assert kitchen.dump() == before
    # A redirect to a food the household cannot see stops the work that would follow it.
    kitchen.merge(a, survivor)
    before = kitchen.dump()
    for refused in (kitchen.ask_change(a, "add", "50", version=1), kitchen.client.get(f"/api/groceries/{shopping['id']}")):
        assert refused.status_code == 404
        assert "Hidden" not in refused.text and survivor not in refused.text
    assert kitchen.dump() == before


def test_redirects_survive_restart_and_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    with installation(path) as instance:
        k = Kitchen(instance)
        a, b, c = (k.food(name) for name in ("Roma tomatoes", "Beefsteak tomatoes", "Tomatoes"))
        k.track(c, "quantity")
        k.stock(a, "100")
        k.merge(a, b, version=3)
        k.merge(b, c, version=2)
        chain = k.query("SELECT source_id,target_id,version FROM food_redirects ORDER BY source_id")
        assert sorted(chain) == sorted([(a, b, 3), (b, c, 2)])
        shown = k.held(c)
    with installation(path) as instance:
        again = Kitchen(instance, client=instance.login())
        assert again.query("SELECT source_id,target_id,version FROM food_redirects ORDER BY source_id") == chain
        assert again.held(c) == shown
    restored = tmp_path / "restored.sqlite"
    restore_backup(path, restored)
    with installation(restored) as instance:
        copy = Kitchen(instance, client=instance.login())
        assert copy.query("SELECT source_id,target_id,version FROM food_redirects ORDER BY source_id") == chain
        assert copy.held(c) == shown
        assert copy.get(f"/catalog/foods/{a}")["id"] == c


def test_no_merge_route_exists(platform):
    merges = [(route.path, sorted(route.methods)) for route in platform.app.routes
              if ("merge" in route.path and route.path != "/api/imports/{import_id}/merge")
              or ("/food" in route.path and "redirect" in route.path)]
    # Only a reviewed merge stores one (P13A2b), and only undoing (P13B1) or splitting (P13B2) that merge ends it.
    assert sorted(merges) == [
        ("/api/foods/merges", ["GET"]), ("/api/foods/merges", ["POST"]), (MERGES, ["POST"]),
        *((f"/api/foods/merges/{{merge_id}}/{how}{end}", ["POST"]) for how in ("split", "undo") for end in ("", "/preview"))]
    assert not [name for name in vars(food_redirects) if "merge" in name or name.startswith(("save_", "write", "create"))]


# History


def test_history_never_changes(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "500")
    kitchen.stock(c, "150")
    measurement(kitchen.client, {"id": a, "name": "Roma tomatoes"})
    soup = kitchen.cook("Soup", (a, "700"))
    shopping = kitchen.select(kitchen.shop(soup, kitchen.confirmed(soup)), purchase_amount="200")
    kitchen.send(f"/groceries/{shopping['id']}/receive", {
        "version": shopping["version"], "lines": [{"id": only(shopping["lines"])["id"], "amount": "120"}]})
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    saved = meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, a))])
    reading = {"revisions": f"/recipes/{soup['id']}/history", "recipe": f"/recipes/{soup['id']}",
               "evidence": "/measurements/evidence", "session": f"/cook-sessions/{session['id']}"}

    def seen():
        found = {name: kitchen.get(url) for name, url in reading.items()}
        found["session"].pop("read_at")
        return found
    before = seen()
    history = kitchen.get(f"/stock/history/{a}")["changes"]
    kitchen.merge(a, c)
    stored = kitchen.dump()
    assert seen() == before
    # The ledger of both foods is read together, each entry with the food it was made for.
    merged = kitchen.get(f"/stock/history/{c}")["changes"]
    assert [change for change in merged if change["food_id"] == a] == history
    received = next(change for change in merged if change["reason"].startswith("Received purchase"))
    assert (received["food_id"], received["before_value"], received["after_value"]) == (a, "500", "620")
    # Reading every live screen writes nothing.
    for url in ("/stock?view=all", f"/groceries/{shopping['id']}", f"/recipes/{soup['id']}/cooking-plan",
                f"/meals/{saved['id']}", "/learning/preferences?capability=purchase.size",
                "/measurements/accounting", "/catalog/attention", f"/catalog/foods/{a}", "/catalog/search?q=roma"):
        kitchen.get(url)
    assert kitchen.dump() == stored


@pytest.mark.docs
def test_every_preview_category_has_a_lookup_outcome():
    """The list in the tests, the one in the ticket and the preview's own kinds agree."""
    listed = [kind for kinds in LOOKUP.values() for kind in kinds]
    assert sorted(listed) == sorted([*merge_preview.KINDS, *merge_preview.NOT_LISTED])
    ticket = Path(__file__).parents[2] / "docs/platform/tickets/P13A1a.md"
    section = ticket.read_text(encoding="utf-8").split("**Lookup outcome**")[1].split("**No food ID**")[0]
    found = {cells[1].strip().lower(): re.findall(r"`(\w+)`", cells[2]) for line in section.splitlines()
             if len(cells := line.split("|")) > 3 and cells[2].strip().startswith("`")}
    assert found == LOOKUP


def test_an_old_partial_credit_keeps_its_food(kitchen, pair):
    a, c = pair
    sauce, pasta = sauce_dinner(kitchen, a)
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta")])
    url = f"/cook-sessions/{session['id']}"
    batch = next(scope["scope_id"] for scope in kitchen.get(url)["snapshot"]["scopes"] if scope["batch_id"])
    reviewed = kitchen.send(url + "/cook-reviews", {"version": 1, "scope_ids": [batch]})
    kitchen.send(url + "/complete", {"version": 1, "review_id": reviewed["id"], "deduct": True, "edits": [], "outputs": [
        split(batch, made="400", used="100", kept="300", credit={"food_id": a})]})
    record = only(kitchen.get(url)["cook_records"])["id"]
    before = kitchen.get(f"/cook-records/meals/{record}")
    kitchen.merge(a, c)
    assert kitchen.get(f"/cook-records/meals/{record}") == before
    credit = only(before["scopes"])["output"]["credit"]
    entry = only([each for each in kitchen.get(f"/stock/history/{c}")["changes"] if each["id"] == credit["stock_change_id"]])
    assert (credit["food_id"], entry["food_id"], entry["after_value"]) == (a, a, "300")
    assert kitchen.on_hand(c) == "300"
    # What is left to cook sees that credit as the survivor's prepared stock.
    rest = kitchen.send(url + "/cook-reviews", {"version": 2})
    kitchen.send(url + "/complete", {"version": 2, "review_id": rest["id"], "deduct": True, "edits": []})
    assert kitchen.on_hand(c) == "300"


# Balances


def test_new_stock_lands_on_the_survivor(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "300")
    kitchen.merge(a, c)
    reply = kitchen.change(a, "add", "50", live=c)
    assert (reply["value"], reply["version"], kitchen.on_hand(c)) == ("350", 2, "350")
    assert (kitchen.stored(a), kitchen.stored(c)) == ("300", "50")


def test_a_removal_takes_the_survivors_row_first(kitchen, pair):
    a, c = pair
    both(kitchen, a, c)
    events = kitchen.query("SELECT COUNT(*) FROM observations")[0][0]
    body = dict(version=kitchen.held(c)["version"], key="taken")
    reply = kitchen.change(c, "remove", "200", **body)
    assert (reply["value"], reply["version"], kitchen.on_hand(c)) == ("50", 4, "50")
    assert (kitchen.stored(c), kitchen.stored(a)) == ("0", "50")
    assert kitchen.ledger(c)[-1] == ("remove", "150", "0") and kitchen.ledger(a)[-1] == ("remove", "100", "50")
    assert len(kitchen.ledger(c)) == len(kitchen.ledger(a)) == 2
    assert kitchen.change(c, "remove", "200", **body) == reply
    assert kitchen.query("SELECT COUNT(*) FROM observations")[0][0] == events + 1
    # Undoing it once puts back all of it.
    kitchen.change(c, "reverse", reverse_id=reply["id"], version=4)
    assert kitchen.on_hand(c) == "250"
    history = kitchen.get(f"/stock/history/{c}")["changes"]
    assert all(change["reversed_by"] for change in history if change["action"] == "remove")
    for change in history:
        if change["action"] == "remove":
            assert kitchen.ask_change(c, "reverse", reverse_id=change["id"], version=6).status_code == 409


def test_a_removal_beyond_both_rows_changes_nothing(kitchen, pair):
    a, c = pair
    both(kitchen, a, c)
    before = kitchen.dump()
    assert kitchen.ask_change(c, "remove", "300").status_code == 422
    assert kitchen.dump() == before


def test_a_failed_removal_restores_both_rows(kitchen, pair):
    a, c = pair
    both(kitchen, a, c)
    before = kitchen.dump()
    with kitchen.engine.begin() as db:
        db.exec_driver_sql(f"""CREATE TRIGGER second_row BEFORE INSERT ON stock_changes WHEN NEW.food_id='{a}'
            BEGIN SELECT RAISE(ABORT, 'second row'); END""")
    with pytest.raises(Exception, match="second row"):
        kitchen.ask_change(c, "remove", "200")
    with kitchen.engine.begin() as db:
        db.exec_driver_sql("DROP TRIGGER second_row")
    assert kitchen.dump() == before
    assert kitchen.on_hand(c) == "250"


def test_a_count_settles_every_row(kitchen, pair):
    a, c = pair
    both(kitchen, a, c)
    kitchen.change(c, "recalibrate", "180")
    assert (kitchen.on_hand(c), kitchen.stored(c), kitchen.stored(a)) == ("180", "180", "0")


def test_one_uncounted_row_blocks_the_balance(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "100")
    kitchen.track(a, "presence")
    kitchen.track(a, "quantity")
    kitchen.stock(c, "150")
    kitchen.merge(a, c)
    held = kitchen.held(c)
    assert held["stale"] and only(kitchen.listed(c))["states"] == ["unknown"]
    assert kitchen.ask_change(c, "remove", "10").status_code == 409
    kitchen.change(c, "recalibrate", "220")
    assert (kitchen.on_hand(c), kitchen.held(c)["stale"]) == ("220", 0)


def test_differing_presence_needs_a_check(kitchen):
    a, c = kitchen.food("Parsley A"), kitchen.food("Parsley C")
    for food, word in ((a, "low"), (c, "available")):
        kitchen.track(food, "presence")
        kitchen.present(food, word)
    kitchen.merge(a, c)
    shown = only(kitchen.listed(c))
    assert (shown["states"], only(shown["balances"])["value"]) == (["unknown"], "unknown")
    kitchen.change(c, "recalibrate", presence="low")
    assert (kitchen.stored(a, "presence"), kitchen.stored(c, "presence")) == ("low", "low")
    assert only(kitchen.listed(c))["states"] == ["low"]


def test_an_older_change_can_be_undone_until_a_count(kitchen, pair):
    a, c = pair
    kitchen.stock(c, "150")
    kitchen.stock(a, "100")
    removed = [kitchen.change(a, "remove", grams)["id"] for grams in ("40", "10")]
    kitchen.merge(a, c)
    kitchen.change(c, "reverse", reverse_id=removed[0])
    assert (kitchen.stored(c), kitchen.stored(a), kitchen.on_hand(c)) == ("190", "50", "240")
    kitchen.change(c, "recalibrate", "200")
    before = kitchen.dump()
    assert kitchen.ask_change(c, "reverse", reverse_id=removed[1]).status_code == 409
    assert kitchen.dump() == before


def test_only_the_survivors_setting_decides(kitchen):
    a, c = kitchen.food("Dill A", HERBS), kitchen.food("Dill C", HERBS)
    kitchen.track(HERBS, "quantity", "category")
    kitchen.track(a, "presence")
    kitchen.present(a, "low")
    kitchen.merge(a, c)
    assert (only(kitchen.listed(c))["mode"], only(kitchen.listed(c))["origin"]) == ("quantity", "category")
    kitchen.track(a, "quantity")
    assert kitchen.query("SELECT target,mode FROM stock_settings WHERE scope='food' ORDER BY rowid") == [
        (a, "presence"), (c, "quantity")]
    for food, amount in ((a, "100"), (c, "150")):
        with kitchen.engine.begin() as db:
            db.exec_driver_sql("INSERT INTO stock_balances VALUES (?,?,'g','','',?,0,1,0)",
                               (kitchen.actor["household_id"], food, amount))
    kitchen.track(a, "presence")
    assert only(kitchen.listed(c))["mode"] == "presence"
    assert kitchen.query("SELECT stale FROM stock_balances WHERE unit='g'") == [(1,), (1,)]


def test_a_change_to_either_row_makes_a_version_old(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "100")
    kitchen.stock(c, "150")
    kitchen.change(c, "add", "10")
    kitchen.merge(a, c)
    assert kitchen.held(c)["version"] == 3
    with kitchen.engine.begin() as db:
        db.exec_driver_sql("UPDATE stock_balances SET version=2 WHERE food_id=?", (a,))
    refused = kitchen.ask_change(c, "recalibrate", "9", version=3)
    assert (refused.status_code, refused.json()["detail"]) == (409, {
        "code": "stock_changed", "version": 4, "message": "Stock changed. Reload the current balance."})


# Saved values


def test_the_nearest_saved_value_applies(kitchen, pair):
    a, c = pair
    kitchen.default(a, "75")
    kitchen.count_in(a, "Roma tomatoes", "kg", basis="consumption")
    kitchen.units(a, "lb")
    third = kitchen.food("Wild leek")
    kitchen.relate(a, third)
    kitchen.prefer("food.choice", third, a)
    kitchen.merge(a, c)
    assert [size["size"] for size in only(kitchen.listed(c))["package_sizes"]] == ["75"]
    assert [(entry["food_key"], entry["unit"]) for entry in kitchen.get("/measurements/accounting")["preferences"]] == [
        ("id:" + c, "kg")]
    assert kitchen.explain("display.personal_units", subject_key("display", "cooking", "food", c))["value"] == "lb"
    assert kitchen.explain("food.choice", third)["value"] == c
    soup = kitchen.cook("Soup", (c, "100"))
    line = only(kitchen.shop(soup, kitchen.confirmed(soup))["lines"])
    assert (line["package_size"], line["default_version"]) == ("75", 1)
    # Saving over a value that came from A gives C its own.
    kitchen.default(c, "50", version=1)
    assert [size["size"] for size in only(kitchen.listed(c))["package_sizes"]] == ["50"]
    assert kitchen.query("SELECT food_id,size FROM purchase_defaults ORDER BY size") == [(c, "50"), (a, "75")]


def test_a_manual_size_of_the_survivor_beats_a_saved_one_of_the_retired(kitchen, pair):
    a, c = pair
    kitchen.default(a, "75")
    kitchen.pack(c, "50")
    kitchen.merge(a, c)
    subject = subject_key("purchase", c, "g", "", "")
    assert kitchen.explain("purchase.size", subject)["value"] == "50"
    soup = kitchen.cook("Soup", (c, "100"))
    line = only(kitchen.shop(soup, kitchen.confirmed(soup))["lines"])
    assert line["package_size"] == "50"
    kitchen.default(c, "60", version=line["default_version"])
    assert kitchen.explain("purchase.size", subject)["value"] == "60"


def test_a_package_check_goes_by_the_survivors_own_size(kitchen, pair):
    """A size set by hand for C beats the one saved for A, on every screen that reads a size."""
    a, c = pair
    kitchen.default(a, "75")
    kitchen.pack(c, "40")
    kitchen.stock(c, "10")
    kitchen.merge(a, c)
    subject = subject_key("purchase", c, "g", "", "")
    soup = kitchen.cook("Soup", (c, "100"))
    line = only(kitchen.shop(soup, kitchen.confirmed(soup))["lines"])
    assert (line["package_size"], line["remembered_size"], line["default_version"]) == ("40", None, 0)
    assert only(kitchen.listed(c))["package_sizes"] == []
    half = {"operation_id": "half", "food_id": c, "unit": "g", "fraction": "1/2", "version": 1}
    assert kitchen.client.post("/api/stock/recalibrate-package", json=half).status_code == 422
    assert kitchen.on_hand(c) == "10"
    # Saving A's old size for C is a choice of its own.
    saved = kitchen.default(c, "75")
    assert kitchen.explain("purchase.size", subject)["value"] == "75"
    assert only(kitchen.listed(c))["package_sizes"][0]["version"] == saved["version"]
    assert kitchen.send("/stock/recalibrate-package", {**half, "default_version": saved["version"]})["value"] == "75/2"


def test_a_package_size_read_before_a_redirect_is_old(kitchen, pair):
    a, c = pair
    kitchen.default(a, "75")
    kitchen.default(c, "50")
    kitchen.stock(a, "100")
    kitchen.merge(a, c)
    refused = kitchen.client.post("/api/stock/recalibrate-package", json={
        "operation_id": "half", "food_id": a, "unit": "g", "fraction": "1/2", "version": 1, "default_version": 1})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "package_size_changed")
    size = only(only(kitchen.listed(c))["package_sizes"])
    assert (size["size"], size["version"], kitchen.on_hand(c)) == ("50", 2, "100")
    assert kitchen.default(c, "60", version=2)["version"] == 3


def test_clearing_a_choice_clears_every_id(kitchen, pair):
    a, c = pair
    kitchen.pack(a, "75")
    kitchen.pack(c, "50")
    kitchen.merge(a, c)
    subject = subject_key("purchase", c, "g", "", "")
    assert kitchen.explain("purchase.size", subject)["value"] == "50"
    assert kitchen.prefer("purchase.size", subject_key("purchase", a, "g", "", ""), None)["subject"] == subject
    assert kitchen.explain("purchase.size", subject)["origin"] == "insufficient"
    assert kitchen.query("SELECT * FROM learning_overrides") == []


def teach(kitchen, food, size, times=3):
    """A learned package size: deliberate saves whose setting is then gone."""
    for number in range(times):
        with kitchen.engine.begin() as db:
            db.exec_driver_sql("DELETE FROM purchase_defaults WHERE food_id=?", (food,))
        kitchen.default(food, size)
    with kitchen.engine.begin() as db:
        db.exec_driver_sql("DELETE FROM purchase_defaults WHERE food_id=?", (food,))


def test_evidence_of_both_foods_counts_for_the_survivor(kitchen, pair):
    a, c = pair
    teach(kitchen, a, "75", 1)
    teach(kitchen, c, "75", 1)
    subject = subject_key("purchase", c, "g", "", "")
    observed = kitchen.query("SELECT * FROM observations ORDER BY rowid")
    assert kitchen.explain("purchase.size", subject)["origin"] == "insufficient"
    kitchen.merge(a, c)
    learned = kitchen.explain("purchase.size", subject)
    assert (learned["value"], learned["origin"], learned["counts"]["deliberate"]) == ("75", "learned", 2)
    assert [each["subject"] for each in kitchen.get("/learning/preferences", capability="purchase.size")["preferences"]] == [subject]
    exported = kitchen.taught("purchase.size", subject)
    assert {json.loads(event["result"])["food_id"] for event in exported} == {a, c}
    assert kitchen.query("SELECT * FROM observations ORDER BY rowid") == observed


def test_a_reset_covers_every_id(kitchen, pair):
    a, c = pair
    subject = subject_key("purchase", c, "g", "", "")
    teach(kitchen, a, "75")
    kitchen.forget("purchase.size", subject_key("purchase", a, "g", "", ""))
    kitchen.merge(a, c)
    assert kitchen.explain("purchase.size", subject)["origin"] == "insufficient"
    # What was forgotten about A says nothing about what C taught before.
    teach(kitchen, c, "50")
    assert kitchen.explain("purchase.size", subject)["value"] == "50"
    kitchen.forget("purchase.size", subject)
    assert kitchen.explain("purchase.size", subject)["origin"] == "insufficient"
    assert {row[0] for row in kitchen.query("SELECT subject FROM learning_resets")} == {
        subject, subject_key("purchase", a, "g", "", "")}


def test_deleting_what_was_learned_covers_every_id(kitchen, pair):
    a, c = pair
    teach(kitchen, a, "75")
    kitchen.merge(a, c)
    subject = subject_key("purchase", c, "g", "", "")
    body = {"operation_id": "delete", "capability": "purchase.size", "subject": subject}
    assert kitchen.client.post("/api/learning/delete", json=body).json()["deleted_count"] == 3
    assert kitchen.explain("purchase.size", subject)["counts"]["deliberate"] == 0


def test_differing_measurements_are_a_conflict(kitchen, pair):
    a, c = pair
    kitchen.stock(c, "5000")
    measurement(kitchen.client, {"id": a, "name": "Roma tomatoes"}, "a", to_amount={"value": "120", "unit": "g"})
    measurement(kitchen.client, {"id": c, "name": "Tomatoes"}, "c", to_amount={"value": "130", "unit": "g"})
    soup = kitchen.recipe("Soup", {"food": "Tomatoes", "food_id": c, "amount": {"value": "2", "unit": "cup"}},
                          convention="metric")
    identity = only(soup["document"]["ingredients"])["interpretation"]["requirements"][0]["choices"][0]["id"]

    def grams():
        shown = kitchen.client.post(f"/api/recipes/{soup['id']}/measurements", json={
            "units": {identity: "g"}, "context": "level"}).json()
        return only(only(list(shown["lines"].values())))["resolution"]
    assert (grams()["status"], grams()["amount"]["value"]) == ("exact", "260")
    kitchen.merge(a, c)
    assert grams()["status"] == "conflict"


def test_an_older_replay_cannot_be_activated(kitchen, pair):
    a, c = pair
    teach(kitchen, a, "75")
    run = kitchen.send("/learning/replay", {"capability": "purchase.size", "version": 1})
    kitchen.merge(a, c)
    refused = kitchen.client.post("/api/learning/activate", json={"operation_id": "activate", "run_id": run["id"]})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "learning_evidence_changed")


def test_a_ranking_makes_no_foods_equal(kitchen, pair):
    """Choosing between two foods, or using one for the other, never makes them the same."""
    a, c = pair
    kitchen.relate(a, c)
    kitchen.stock(a, "500")
    soup = kitchen.cook("Soup", (c, "100"))
    version = 0
    for scale in ("1", "2", "3"):  # No other food is on hand, so these choices have no alternative.
        version = kitchen.plan(soup, a, version, scale)["version"]
    assert kitchen.explain("food.choice", c)["value"] == c
    assert kitchen.query("SELECT COUNT(*) FROM food_redirects") == [(0,)]
    assert (kitchen.on_hand(a), kitchen.on_hand(c)) == ("500", None)


# Catalog and recipes


def test_a_retired_name_finds_the_survivor(kitchen, pair):
    a, c = pair
    kitchen.send(f"/catalog/foods/{a}/aliases", {"name": "Paste plum"})
    kitchen.merge(a, c)
    for wanted in ("Roma tomatoes", "Paste plum"):
        found = [food for food in kitchen.get("/catalog/search", q=wanted)["foods"] if food["score"] == 1]
        assert [(food["id"], food["name"]) for food in found] == [(c, "Tomatoes")]
    # A new name for A is one of C's.
    assert kitchen.send(f"/catalog/foods/{a}/aliases", {"name": "San Marzano"})["food_id"] == c


def test_details_of_a_retired_food_are_the_survivors(kitchen, pair):
    a, c = pair
    soup = kitchen.cook("Soup", (a, "100"))
    kitchen.default(a, "75")
    measured = measurement(kitchen.client, {"id": a, "name": "Roma tomatoes"})
    both(kitchen, a, c)
    detail = kitchen.get(f"/catalog/foods/{a}")
    assert (detail["id"], detail["name"]) == (c, "Tomatoes")
    assert detail == {**kitchen.get(f"/catalog/foods/{c}"), "merged_from": {"id": a, "name": "Roma tomatoes"}}
    known = detail["knowledge"]
    assert only(known["stock"])["value"] == "250"
    assert sorted(change["after_value"] for change in known["history"] if change["action"] == "recalibrate") == ["100", "150"]
    assert [entry["id"] for entry in known["evidence"]] == [measured["id"]]
    assert [entry["size"] for entry in known["purchase_defaults"]] == ["75"]
    assert detail["recipes"] == [{"id": soup["id"], "title": "Soup"}]
    assert "Roma tomatoes" in [alias["name"] for alias in detail["aliases"]]
    assert kitchen.send(f"/catalog/foods/{a}/approve", {})["id"] == c


def test_relationships_follow_the_survivor(kitchen, pair):
    a, c = pair
    leek, onion = kitchen.food("Wild leek"), kitchen.food("Onion")
    kitchen.relate(a, leek)
    kitchen.relate(onion, a)
    kitchen.relate(a, c)
    kitchen.stock(c, "500")
    kitchen.merge(a, c)
    relations = kitchen.get(f"/catalog/foods/{c}")["relations"]
    assert {(each["source_id"], each["target_id"]) for each in relations} == {(c, leek), (onion, c)}
    soup = kitchen.cook("Soup", (leek, "100"))
    row = only(kitchen.checked(soup)["stock_check"]["rows"])
    assert (row["food_id"], row["status"]) == (c, "sufficient")
    assert kitchen.prefer("food.choice", leek, a)["value"] == c
    asked = kitchen.client.post(f"/api/catalog/foods/{c}/relations", json={
        "operation_id": "self", "target_id": a, "kind": "satisfies", "note": "ok"})
    assert asked.status_code == 422
    again = kitchen.client.post(f"/api/catalog/foods/{c}/relations", json={
        "operation_id": "again", "target_id": leek, "kind": "satisfies", "note": "ok"})
    assert again.status_code == 409


def test_a_substitute_chosen_after_a_redirect_still_teaches(kitchen, pair):
    a, c = pair
    leek = kitchen.food("Wild leek")
    relation = kitchen.relate(a, leek, "substitute", quantity_factor="2", requested_unit="g", substitute_unit="g")
    kitchen.merge(a, c)
    kitchen.recipe("Soup", {
        "food": "Tomatoes", "food_id": c, "amount": {"value": "200", "unit": "g"},
        "substitution": {"requested_food": "Wild leek", "requested_amount": {"value": "100", "unit": "g"},
                         "quantity_factor": "2", "relation_id": relation}})
    assert only(kitchen.taught("food.substitution", leek))["result"] == c


@pytest.mark.parametrize("retired,survivor", [("", "fresh"), ("dried", "")])
def test_a_relationship_can_be_used_under_either_form(kitchen, retired, survivor):
    mix, old, new = kitchen.food("Herb mix"), kitchen.food("Sweet basil leaves", form=retired), kitchen.food("Sweet basil", form=survivor)
    relation = kitchen.relate(mix, old)

    def choice(food, form):
        return {"food": "Herb mix", "food_id": mix, "amount": {"value": "1", "unit": "g"},
                "satisfaction": {"relation_id": relation, "requested_food": food, "requested_form": form or None}}

    def form(made):
        return made["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["satisfaction"]["requested_form"]
    before = kitchen.recipe("Soup", choice("Sweet basil leaves", retired))
    kitchen.merge(old, new)
    found = only([food for food in kitchen.get("/catalog/search", q="sweet basil")["foods"] if food["id"] == mix])
    offered = only(found["relationships"])
    assert (offered["target_name"], offered["target_form"]) == ("Sweet basil", survivor)
    assert form(kitchen.recipe("Stew", choice("Sweet basil", survivor))) == (survivor or None)
    again = kitchen.put(f"/recipes/{before['id']}", {
        "base_revision": before["revision_id"], "document": {**before["document"], "title": "Better soup"}})
    assert form(again) == (retired or None)
    refused = {"title": "Pie", "ingredients": [{"text": "1 g sweet basil", "interpretation": {
        "requirements": [{"choices": [choice("Sweet basil", "frozen")]}]}}]}
    assert kitchen.client.post("/api/recipes", json={"operation_id": "frozen", "document": refused}).status_code == 422


@pytest.mark.parametrize("retired,survivor", [("fresh", ""), ("", "fresh")])
def test_a_name_taught_under_either_form_can_be_forgotten(kitchen, retired, survivor):
    old, new = kitchen.food("Sweet basil leaves", form=retired), kitchen.food("Sweet basil", form=survivor)
    kitchen.send(f"/catalog/foods/{old}/aliases", {"name": "Green leafy"})
    kitchen.recipe("Soup", {"food": "Green leafy", "food_id": old})
    kitchen.merge(old, new)
    kitchen.recipe("Stew", {"food": "Green leafy", "food_id": new})
    for form in (retired, survivor):
        subject = subject_key("identity", "green leafy", form)
        assert len(kitchen.taught("food.identity", subject)) == 1
        kitchen.forget("food.identity", subject)
    unknown = subject_key("identity", "green leafy", "frozen")
    assert kitchen.client.get("/api/learning/explain", params={
        "capability": "food.identity", "subject": unknown}).status_code == 404


def test_a_name_taught_between_two_merges_can_be_forgotten(kitchen):
    a, b, c = (kitchen.food(name, form=form) for name, form in (("Sweet basil leaves", "fresh"), ("Sweet basil dust", "dried"), ("Sweet basil", "")))
    kitchen.send(f"/catalog/foods/{a}/aliases", {"name": "Green leafy"})
    kitchen.merge(a, b)
    kitchen.recipe("Soup", {"food": "Green leafy", "food_id": b})
    kitchen.merge(b, c)
    subject = subject_key("identity", "green leafy", "dried")
    assert only(kitchen.taught("food.identity", subject))["result"] == b
    kitchen.forget("food.identity", subject)


def test_an_old_recipe_saves_unchanged(kitchen, pair):
    a, c = pair
    leek = kitchen.food("Wild leek")
    relation = kitchen.relate(a, leek)
    soup = kitchen.recipe("Soup", {"food": "Roma tomatoes", "food_id": a, "amount": {"value": "100", "unit": "g"},
                                   "satisfaction": {"requested_food": "Wild leek", "relation_id": relation}})
    kitchen.merge(a, c)
    chosen = "SELECT COUNT(*) FROM observations WHERE json_extract(envelope,'$.action') LIKE 'food.%'"
    before = kitchen.query(chosen)
    saved = kitchen.put(f"/recipes/{soup['id']}", {
        "base_revision": soup["revision_id"], "document": {**soup["document"], "title": "Better soup"}})
    assert saved["document"]["ingredients"] == soup["document"]["ingredients"]
    assert saved["revision_id"] != soup["revision_id"]
    assert kitchen.query(chosen) == before


def test_a_retired_name_is_valid_wording(kitchen, pair):
    a, c = pair
    kitchen.send(f"/catalog/foods/{a}/aliases", {"name": "Paste plum"})
    kitchen.merge(a, c)
    made = kitchen.recipe("Soup", {"food": "Roma tomatoes", "food_id": c, "amount": {"value": "100", "unit": "g"}})
    choice = only(made["document"]["ingredients"])["interpretation"]["requirements"][0]["choices"][0]
    assert (choice["food"], choice["food_id"]) == ("Roma tomatoes", c)
    # So does choosing C for it.
    kitchen.recipe("Stew", {"food": "Paste plum", "food_id": c})
    assert only(kitchen.taught("food.identity", subject_key("identity", "paste plum", "")))["result"] == c
    # The same wording can be measured and counted for C.
    measurement(kitchen.client, {"id": c, "name": "Roma tomatoes"})
    kitchen.count_in(a, "Roma tomatoes", "kg")
    assert kitchen.query("SELECT food_key FROM measurement_preferences") == [("id:" + c,)]


def test_approving_a_retired_food_links_the_survivor(kitchen, pair, unread_lines):
    a, c = pair
    made = recipe(kitchen.client, "plain", {"title": "Salad", "ingredients": [{"text": "100 g roma tomatoes"}]})
    asked = {"base_revision": made["revision_id"], "ingredient_id": made["document"]["ingredients"][0]["id"],
             "choice": None, "rank": False}
    proposal = kitchen.send(f"/recipes/{made['id']}/food-proposals", asked)
    offered = [food["food_id"] for food in proposal["frozen"]["candidates"]]
    assert a in offered
    frozen = kitchen.query("SELECT frozen FROM food_proposals")
    kitchen.merge(a, c)
    seen = kitchen.get(f"/food-proposals/{proposal['id']}")
    assert a not in seen["unavailable"] and seen["frozen"] == proposal["frozen"]
    approved = kitchen.send(f"/food-proposals/{proposal['id']}/approve", {
        "base_revision": made["revision_id"], "food_id": a, "reviewed_conflict": False})
    assert (approved["decision"]["food_id"], approved["decision"]["match"]) == (c, "exact")
    head = kitchen.get(f"/recipes/{made['id']}")["document"]
    choice = only(only(head["ingredients"])["interpretation"]["requirements"])["choices"][0]
    assert (choice["food_id"], choice["food"].casefold()) == (c, "roma tomatoes")
    assert kitchen.query("SELECT frozen FROM food_proposals") == frozen


def test_a_line_of_two_foods_follows_both(kitchen, pair):
    """One line can name two foods, and each is read as its survivor."""
    a, c = pair
    leek, onion = kitchen.food("Wild leek"), kitchen.food("Onion")
    choices = [{"food": kitchen.name(food), "food_id": food, "amount": {"value": "100", "unit": "g"}} for food in (a, leek)]
    kitchen.track(onion, "quantity")
    soup = recipe(kitchen.client, "two", {"title": "Soup", "ingredients": [{
        "text": "100 g Roma tomatoes and 100 g Wild leek",
        "interpretation": {"requirements": [{"choices": [choice]} for choice in choices]}}]})
    kitchen.merge(a, c)
    kitchen.merge(leek, onion)
    assert [row["food_id"] for row in kitchen.checked(soup)["stock_check"]["rows"]] == [c, onion]
    assert [req["food"] for req in kitchen.checked(soup)["requirements"]] == ["Roma tomatoes", "Wild leek"]


# Plans, meals and shopping


def test_needs_of_both_foods_are_one_purchase(kitchen, pair):
    a, c = pair
    first, second = kitchen.cook("Soup", (a, "200")), kitchen.cook("Salad", (c, "100"))
    both(kitchen, a, c, "50", "100")
    body = {"multiplier": "1", "dishes": [dish_of(first, id="soup"), dish_of(second, id="salad")]}
    plan = kitchen.client.post("/api/meals/preview", json=body).json()["plan"]
    need, bought = only(plan["needs"]), only(plan["suggestions"])
    assert (need["food_id"], need["needed"], need["allocated"]) == (c, ["300", "300"], "150")
    assert (bought["food_id"], bought["food"], bought["shortfall"]) == (c, "Tomatoes", "150")
    shopping = kitchen.send("/meals/groceries", previewed(kitchen.client, body["dishes"]))
    assert (only(shopping["lines"])["food_id"], only(shopping["lines"])["shortfall"]) == (c, "150")


def test_a_saved_pick_opens_on_the_survivor(kitchen, pair):
    a, c = pair
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    kitchen.stock(a, "500")
    soup = kitchen.cook("Soup", (leek, "100"))
    plan = kitchen.plan(soup, a)
    dinner = meal(kitchen.client, [dish_of(soup, selections=kitchen.selections(soup, a))], multiplier="1")
    direct = kitchen.cook("Stew", (a, "100"))
    kitchen.plan(direct, a)
    kitchen.merge(a, c)
    shown = kitchen.checked(soup)
    assert only(list(shown["selections"].values()))["stock_food_id"] == c
    assert only(shown["stock_check"]["rows"])["food_id"] == c
    # Tomatoes stand in for leek here, so that note stays. Nothing says that Roma became Tomatoes.
    assert shown["adjustments"] == ["Use Tomatoes · 100 g"]
    stew = kitchen.checked(direct)
    assert (stew["adjustments"], only(stew["requirements"])["food"]) == ([], "Roma tomatoes")
    opened = kitchen.get(f"/meals/{dinner['id']}")
    assert only(list(only(opened["dishes"])["selections"].values()))["stock_food_id"] == c
    # Saving what was opened chooses nothing and does not touch the meal.
    chosen = "SELECT COUNT(*) FROM observations WHERE json_extract(envelope,'$.action')='cook.choice'"
    before = kitchen.query(chosen)
    kitchen.put(f"/recipes/{soup['id']}/cooking-plan", {
        "base_revision": soup["revision_id"], "version": plan["version"], "scale": "1", "checked": [], "component_choices": [],
        "selections": shown["selections"]})
    assert kitchen.query(chosen) == before
    dish = only(opened["dishes"])
    again = kitchen.put(f"/meals/{dinner['id']}", {
        "version": opened["version"], "name": opened["name"], "multiplier": opened["multiplier"], "dishes": [
            {name: dish[name] for name in ("id", "recipe_id", "revision_id", "included", "factor", "selections", "component_choices")}]})
    assert again["version"] == opened["version"]


def sauce_dinner(kitchen, output, line=None, *, unit="g", amount="100", total="400"):
    """A dish that uses some of a linked sauce whose output is this food, beside its own line."""
    pepper = kitchen.food("Pink pepper")
    sauce = kitchen.cook("Sauce", (pepper, "10"), outputs=[
        {"label": "Sauce", "yield": {"amount": total, "unit": unit}, "food_id": output}])
    lines = [line] if line else []
    return sauce, kitchen.recipe("Pasta", *lines, components=[use(sauce, amount, unit)])


def test_a_linked_output_matches_the_survivor(kitchen, pair):
    a, c = pair
    kitchen.stock(c, "300")
    sauce, pasta = sauce_dinner(kitchen, a)
    assert only(kitchen.checked(pasta)["uses"])["supply"]["stored"] == "0"
    kitchen.merge(a, c)
    shown = kitchen.checked(pasta)
    supply = only(shown["uses"])["supply"]
    assert (supply["food"], supply["stored"], supply["coverage"]) == ({"id": c, "name": "Tomatoes"}, "100", "covered")
    assert only(shown["prepared_stock"])["food_id"] == c
    link = only(kitchen.client.post("/api/components/review", json={"components": [
        {"id": "u", "recipe_id": sauce["id"], "revision_id": sauce["revision_id"],
         "output_id": sauce["document"]["outputs"][0]["id"], "unit": "g"}]}).json()["links"])
    assert link["current"]["output"]["food_id"] == c


def test_prepared_stock_is_promised_once(kitchen, pair):
    a, c = pair
    kitchen.stock(c, "300", "ml")
    own = {"food": "Tomatoes", "food_id": c, "amount": {"value": "250", "unit": "ml"}}
    _, pasta = sauce_dinner(kitchen, a, own, unit="ml", amount="200")
    kitchen.merge(a, c)
    row = only(kitchen.checked(pasta)["stock_check"]["rows"])
    assert (row["food_id"], row["allocated"], row["shortfall"]) == (c, "100", "150")
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta")])
    reviewed = kitchen.send(f"/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
    taken = {line["kind"]: line["actual"] for line in only(reviewed["scopes"])["lines"]}
    assert taken == {"prepared": "200", "raw": "100"}


def test_a_cook_started_before_the_redirect_promises_stock_once(kitchen, pair):
    """The snapshot names A for the prepared share and C for the line. They are one balance by now."""
    a, c = pair
    kitchen.stock(a, "200", "ml")
    kitchen.stock(c, "100", "ml")
    own = {"food": "Tomatoes", "food_id": c, "amount": {"value": "250", "unit": "ml"}}
    _, pasta = sauce_dinner(kitchen, a, own, unit="ml", amount="200")
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta")])
    kitchen.merge(a, c)
    url = f"/cook-sessions/{session['id']}"
    reviewed = kitchen.send(url + "/cook-reviews", {"version": 1})
    taken = {line["kind"]: line["actual"] for line in only(reviewed["scopes"])["lines"]}
    assert taken == {"prepared": "200", "raw": "100"}
    kitchen.send(url + "/complete", {"version": 1, "review_id": reviewed["id"], "deduct": True, "edits": []})
    assert kitchen.on_hand(c, "ml") == "0"


def test_batch_and_line_ids_are_stable(kitchen, pair):
    a, c = pair
    leek = kitchen.food("Wild leek")
    kitchen.relate(a, leek)
    kitchen.stock(a, "5000")
    sauce = kitchen.cook("Sauce", (leek, "50"), outputs=[{"label": "Sauce", "yield": {"amount": "400", "unit": "g"},
                                                          "food_id": a}])
    pasta = kitchen.recipe("Pasta", components=[use(sauce, "100", "g")])
    choices = [{"path": [pasta["document"]["components"][0]["id"]], "revision_id": sauce["revision_id"],
                "output_id": sauce["document"]["outputs"][0]["id"], "sourcing": "make_all",
                "selections": kitchen.selections(sauce, a)}]
    dinner = meal(kitchen.client, [dish_of(pasta, component_choices=choices)], multiplier="1")

    def batches():
        opened = kitchen.get(f"/meals/{dinner['id']}")
        names = ("id", "recipe_id", "revision_id", "included", "factor", "selections", "component_choices")
        dishes = [{name: dish[name] for name in names} for dish in opened["dishes"]]
        body = {"multiplier": "1", "meal_id": dinner["id"], "version": opened["version"], "dishes": dishes}
        shown = kitchen.client.post("/api/meals/preview", json=body).json()
        return [batch["batch_id"] for dish in shown["plan"]["dishes"] for batch in dish["batches"]], dishes, body
    before, dishes, _ = batches()
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta")])
    url = f"/cook-sessions/{session['id']}"

    def lines():
        shown = kitchen.send(url + "/cook-reviews", {"version": 1})
        return sorted(line["line_id"] for scope in shown["scopes"] for line in scope["lines"])
    told = lines()
    planned = only(kitchen.put(f"/recipes/{pasta['id']}/cooking-plan", {
        "base_revision": pasta["revision_id"], "version": 0, "scale": "1", "checked": [], "selections": {},
        "component_choices": choices})["batches"])["batch_id"]
    assert before and told
    kitchen.merge(a, c)
    after, reopened, _ = batches()
    assert only(only(reopened)["component_choices"])["selections"] != only(only(dishes)["component_choices"])["selections"]
    assert after == before
    assert lines() == told
    # The same plan for the recipe alone keeps its batch too, also once it is saved again.
    alone = f"/recipes/{pasta['id']}/cooking-plan"
    assert only(kitchen.get(alone)["component_choices"])["selections"] == only(only(reopened)["component_choices"])["selections"]
    for _ in range(2):
        opened = kitchen.get(alone)
        batch = only(opened["batches"])["batch_id"]
        kept = kitchen.put(alone, {
            "base_revision": pasta["revision_id"], "version": opened["version"], "scale": "1", "checked": [],
            **{name: opened[name] for name in ("selections", "component_choices")}})
        assert only(kept["batches"])["batch_id"] == only(kitchen.get(alone)["batches"])["batch_id"] == batch == planned
    # Changing something else in the meal keeps the pick, and its batch, as saved.
    opened = kitchen.get(f"/meals/{dinner['id']}")
    renamed = kitchen.put(f"/meals/{dinner['id']}", {
        "version": opened["version"], "name": "Renamed", "multiplier": "1", "dishes": reopened})
    assert only(only(renamed["dishes"])["component_choices"])["selections"] == only(only(reopened)["component_choices"])["selections"]
    assert batches()[0] == before


# Cooking


def test_an_older_meal_review_is_refused(kitchen, pair):
    a, c = pair
    kitchen.stock(a, "300")
    soup = kitchen.cook("Soup", (a, "100"))
    session = cook_session(kitchen.client, [dish_of(soup, id="soup")])
    url = f"/cook-sessions/{session['id']}"
    old = kitchen.send(url + "/cook-reviews", {"version": 1})
    kitchen.merge(a, c)
    before = kitchen.dump()
    asked = {"operation_id": "old", "version": 1, "review_id": old["id"], "deduct": True, "edits": []}
    refused = kitchen.client.post("/api" + url + "/complete", json=asked)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "stock_changed")
    assert kitchen.dump() == before
    new = kitchen.send(url + "/cook-reviews", {"version": 1})
    kitchen.send(url + "/complete", {"version": 1, "review_id": new["id"], "deduct": True, "edits": []})
    assert kitchen.on_hand(c) == "200"


def test_leftovers_land_on_the_survivor(kitchen, pair):
    a, c = pair
    kitchen.stock(c, "50")
    sauce, pasta = sauce_dinner(kitchen, a)
    session = cook_session(kitchen.client, [dish_of(pasta, id="pasta")])
    url = f"/cook-sessions/{session['id']}"
    batch = next(scope["scope_id"] for scope in kitchen.get(url)["snapshot"]["scopes"] if scope["batch_id"])
    kitchen.merge(a, c)
    reviewed = kitchen.send(url + "/cook-reviews", {"version": 1, "scope_ids": [batch]})
    foods = only(reviewed["scopes"])["output"]["foods"]
    assert (foods[0]["id"], foods[0]["linked"]) == (c, True)
    assert a not in [food["id"] for food in foods]
    kitchen.send(url + "/complete", {"version": 1, "review_id": reviewed["id"], "deduct": True, "edits": [], "outputs": [
        split(batch, made="400", used="100", kept="300", credit={"food_id": a})]})
    assert (kitchen.on_hand(c), kitchen.stored(c), kitchen.stored(a)) == ("350", "350", None)


# Households and the merge preview


def test_a_curated_redirect_stays_in_its_household(kitchen, platform):
    other = Kitchen(platform, "bob")
    onion, yellow = "food:onion", "food:yellow-onion"
    urls = ("/stock?view=all", "/catalog/search?q=onion", f"/catalog/foods/{yellow}", f"/catalog/foods/{onion}")
    for k in (kitchen, other):
        k.track(onion, "quantity")
        k.track(yellow, "quantity")
        k.stock(yellow, "300")
    soup = other.cook("Soup", (yellow, "100"))
    urls += (f"/recipes/{soup['id']}/cooking-plan",)
    before = [other.get(url) for url in urls]
    kitchen.merge(yellow, onion)
    assert [other.get(url) for url in urls] == before
    assert kitchen.on_hand(onion) == "300" and not kitchen.listed(yellow)


def test_the_preview_still_lists_retired_rows(kitchen, pair):
    a, c = pair
    d = kitchen.food("Red tomatoes")
    kitchen.stock(a, "100")
    kitchen.default(a, "75")
    kitchen.count_in(a, "Roma tomatoes", "kg")
    kitchen.pack(a, "60")
    kitchen.merge(a, c)
    result = kitchen.preview(c, d)
    assert [row["record"]["value"] for row in rows(result, "balance")] == ["100"]
    assert [row["record"]["size"] for row in rows(result, "default")] == ["75"]
    assert [row["record"]["unit"] for row in rows(result, "accounting_unit")] == ["kg"]
    assert [row["record"]["value"] for row in rows(result, "manual_preference")] == ["60"]
    assert a in {row["record"]["target"] for row in rows(result, "setting")}


def test_an_earlier_merge_is_not_retired_again(kitchen, pair):
    a, c = pair
    d, e = kitchen.food("Red tomatoes"), kitchen.food("Cherry tomatoes")
    kitchen.merge(a, c)
    kitchen.merge(e, d)
    assert {row["id"]: row["treatment"] for row in rows(kitchen.preview(c, d), "food")} == {
        a: "keep", c: "retire", d: "keep", e: "keep"}


def test_a_private_choice_for_an_older_food_is_not_called_the_survivors(platform):
    alice = Kitchen(platform)
    mia = Kitchen(platform, "mia", member(platform))
    c, d, e = (alice.food(name) for name in ("Roma tomatoes", "Red tomatoes", "Cherry tomatoes"))
    mia.units(c, "lb")
    assert only(rows(alice.preview(c, d), "manual_preference"))["treatment"] == "move"
    mia.units(e, "kg")
    alice.merge(e, d)
    hidden = rows(alice.preview(c, d), "manual_preference")
    assert [(row["private"], row["treatment"]) for row in hidden] == [(True, "outranked")]
    mia.units(d, "oz")
    assert [row["treatment"] for row in rows(alice.preview(c, d), "manual_preference")] == ["retire"]
