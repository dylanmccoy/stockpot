"""E09B: record some of a meal, credit what was kept once and finish the rest, through the public API."""
from contextlib import closing
import json
import sqlite3

import pytest

from tests.platform_fixtures import (cook_session, discard_success, dish_of, installation, platform,
                                     race_writes, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food, presence, quantity_mode, recount, track
from tests.test_platform_e05a import archive, everything, purge, removal, rows
from tests.test_platform_e05b import BUTTER, butter, choice, cook, line
from tests.test_platform_e07a import abandon, check, member, opened, step
from tests.test_platform_e07b import kitchen, noon, on, start as start_timer, write
from tests.test_platform_e09a import (RECORDS, URL, balance, change, discard, events, failing, pending, refused, told)

WATER = "food:tap-water"


def ask_review(client, session, *scopes, operation="review", version=1):
    return client.post(f"{URL}/{session['id']}/cook-reviews", json={
        "operation_id": operation, "version": version, **({"scope_ids": list(scopes)} if scopes else {})})


def review(client, session, *scopes, **changes):
    response = ask_review(client, session, *scopes, **changes)
    assert response.status_code == 201, response.text
    return response.json()


def complete(client, session, reviewed, *outputs, operation="complete", version=1, deduct=True, edits=()):
    return client.post(f"{URL}/{session['id']}/complete", json={
        "operation_id": operation, "version": version, "review_id": reviewed["id"], "deduct": deduct,
        "edits": list(edits), **({"outputs": list(outputs)} if outputs else {})})


def done(client, session, reviewed, *outputs, **changes):
    response = complete(client, session, reviewed, *outputs, **changes)
    assert response.status_code == 200, response.text
    return response.json()


def split(scope, made="1000", used="400", kept="600", discarded="0", credit=None):
    return {"scope_id": scope, "actual_amount": made, "used_amount": used, "retained_amount": kept,
            "discarded_amount": discarded, "credit": credit}


def part(shown, scope):
    found, = [each for each in shown["scopes"] if each["scope_id"] == scope]
    return found


def scopes(shown):
    return [each["scope_id"] for each in shown["scopes"]]


def named(name, mode="quantity"):
    return {"new_food": {"name": name, "mode": mode}}


class Kitchen:
    """1 kg of dough planned from 700 g flour and 300 g water. Pizza uses 400 g and 600 g is extra."""

    def __init__(self, client, *others, linked=True, extra="600", stored=None, unit="g", yield_="500", amount="400",
                 lines=(), convention=None, uses=None):
        self.client = client
        self.flour = prepared_food(client, "Pizza flour")
        count(client, self.flour, "1000")
        self.food = prepared_food(client, "Dough")
        if stored:
            count(client, self.food, stored)
        output = {"id": "temp:dough", "label": "Dough", "yield": {"amount": yield_, "unit": unit},
                  **({"food_id": self.food} if linked else {})}
        self.dough = cook(client, "Dough", line("350 g flour", choice("pizza flour", self.flour, "350")),
                          line("150 g water", choice("tap water", WATER, "150")), outputs=[output],
                          steps=[{"text": "Knead."}], **({"convention": convention} if convention else {}))
        components = uses or [use(self.dough, amount, unit)]
        self.pizza = cook(client, "Pizza", *lines, components=components, steps=[{"text": "Bake."}])
        first = self.pizza["document"]["components"][0]["id"]
        choices = [{"path": [first], "revision_id": self.dough["revision_id"],
                    "output_id": self.dough["document"]["outputs"][0]["id"], "extra_amount": extra}] if extra else []
        self.dishes = [dish_of(self.pizza, id="pizza", component_choices=choices), *others]
        self.session = cook_session(client, self.dishes)
        self.batch = next(each["scope_id"] for each in self.now()["snapshot"]["scopes"] if each["batch_id"])

    def now(self):
        return opened(self.client, self.session["id"])

    def keep(self, **changes):
        return split(self.batch, **{"credit": {"food_id": self.food}, **changes})

    def record(self, *outputs, scope=None, operation="dough", version=1, client=None, **changes):
        """Review and record one part, the batch unless another is named."""
        client = client or self.client
        shown = review(client, self.session, scope or self.batch, operation="review-" + operation, version=version)
        return done(client, self.session, shown, *outputs, operation=operation, version=version, **changes)

    def stock(self):
        return amount(self.client, self.flour), amount(self.client, self.food)


def amount(client, food):
    """The one counted balance of a food, or None."""
    found = balance(client, food)
    assert len(found) <= 1, found
    return found[0][0] if found else None


@pytest.fixture
def pizza(platform):
    return Kitchen(platform.register())


# Partial review


def test_a_finished_batch_is_recorded_alone(pizza):
    client, batch = pizza.client, pizza.batch
    shown = review(client, pizza.session, batch)
    assert scopes(shown) == [batch]
    assert scopes(review(client, pizza.session, operation="all")) == ["pizza", batch]
    shown = review(client, pizza.session, batch, operation="again")
    made = done(client, pizza.session, shown, pizza.keep())
    assert (made["state"], made["version"], scopes(made["cook_record"])) == ("active", 2, [batch])
    recorded = [{"id": made["cook_record"]["id"], "scope_ids": [batch]}]
    assert made["cook_records"] == recorded and pizza.stock() == ("300", "600")
    now = pizza.now()
    assert (now["state"], now["cook_records"], now["cook_record_id"]) == ("active", recorded, None)
    assert [each["id"] for each in client.get(URL).json()["cook_sessions"]] == [pizza.session["id"]]
    assert scopes(review(client, pizza.session, operation="rest", version=2)) == ["pizza"]
    stale = refused(ask_review(client, pizza.session, operation="old", version=1), 409, "cook_session_changed")
    assert (stale["version"], stale["cook_records"]) == (2, recorded)
    assert check(client, pizza.session["id"], 2, ("pizza", "step", step(pizza.pizza))).json()["cook_records"] == recorded


def test_the_review_shows_a_batch_as_made(pizza):
    client = pizza.client
    shown = review(client, pizza.session)
    dough = part(shown, pizza.batch)
    assert told(shown, pizza.batch) == [("Pizza flour", "700", "700"), ("tap water", "300", "0")]
    water = dough["lines"][1]
    assert (water["unit"], water["original"], water["reason"]) == (
        "g", "150 g water", "Always on hand, so nothing is taken")
    assert dough["scale"] == "2" and part(shown, "pizza")["output"] is None
    output = dough["output"]
    foods = {food["id"]: food for food in output.pop("foods")}
    assert output == {"unit": "g", "stock_unit": "g", "planned_amount": "1000", "needed_amount": "400"}
    assert foods[pizza.food] == {"id": pizza.food, "name": "Dough", "mode": "quantity", "needs_count": False,
                                 "linked": True, "planned": False, "counted_in": []}
    assert foods[pizza.flour]["counted_in"] == ["g"] and WATER not in foods
    # A curated food can take a first balance, and comes after what the household counts.
    assert list(foods)[:2] == [pizza.food, pizza.flour] and foods["food:butter"]["counted_in"] == []


def test_one_batch_with_two_uses_has_one_split(platform):
    client = platform.register()
    flour = prepared_food(client, "Pizza flour")
    count(client, flour, "1000")
    dough = cook(client, "Dough", line("350 g flour", choice("pizza flour", flour, "350")),
                 outputs=[{"id": "temp:dough", "label": "Dough", "yield": {"amount": "500", "unit": "g"}}])
    both = cook(client, "Two pies", components=[use(dough, "120", identity="temp:base", label="Base"),
                                                use(dough, "80", identity="temp:lid", label="Lid")])
    session = cook_session(client, [dish_of(both, id="pies")])
    shown = review(client, session)
    batch, = [scope for scope in shown["scopes"] if scope["batch_id"]]
    assert (batch["output"]["planned_amount"], batch["output"]["needed_amount"]) == ("200", "200")
    assert [(each["label"], each["amount"], each["unit"], each["batch_id"]) for each in part(shown, "pies")["fresh"]] == [
        ("Base", "120", "g", batch["scope_id"]), ("Lid", "80", "g", batch["scope_id"])]
    twice = split(batch["scope_id"], "200", "200", "0")
    refused(complete(client, session, shown, twice, twice), 422, "invalid_request")
    record = done(client, session, shown, twice)["cook_record"]
    assert part(record, batch["scope_id"])["output"]["used_amount"] == "200"


def test_a_recorded_part_is_not_reviewed_again(platform, pizza):
    pizza.record(pizza.keep())
    before = everything(platform)
    for asked in ((pizza.batch,), ("pizza", pizza.batch)):
        detail = refused(ask_review(pizza.client, pizza.session, *asked, version=2), 409, "wrong_state")
        assert detail["scope_ids"] == [pizza.batch]
    assert everything(platform) == before


def test_parts_are_recorded_in_any_order(pizza):
    baked = pizza.record(scope="pizza", operation="pizza")
    assert (baked["state"], pizza.stock()) == ("active", ("1000", None))
    closed = pizza.record(operation="dough", version=2)
    assert (closed["state"], pizza.stock()) == ("completed", ("300", None))
    refused(ask_review(pizza.client, pizza.session, operation="late", version=3), 409, "already_closed")


def test_a_partial_record_takes_live_stock(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    first = cook(client, "First", {**butter("100"), "optional": True})
    second = cook(client, "Second", butter("100"))
    session = cook_session(client, [dish_of(first, id="first"), dish_of(second, id="second")])
    # Together the required butter comes first. Alone, the first dish takes what is there.
    assert told(review(client, session), "first") == [("Butter", "100", "0")]
    shown = review(client, session, "first", operation="one")
    assert told(shown, "first") == [("Butter", "100", "100")]
    done(client, session, shown)
    left = review(client, session, operation="rest", version=2)
    assert scopes(left) == ["second"] and part(left, "second")["lines"][0]["available"] == "0"
    assert balance(client) == [("0", False)]


# Splits and credits


def test_nothing_is_credited_unless_chosen(platform, pizza):
    client = pizza.client
    shown = review(client, pizza.session, pizza.batch)
    note = change(shown, scope=pizza.batch, note="Kept 600 g in the fridge as Dough")
    made = done(client, pizza.session, shown, edits=[note])
    assert part(made["cook_record"], pizza.batch)["output"] is None
    assert pizza.stock() == ("300", None)
    assert rows(platform, "SELECT credit_change_id FROM meal_cook_scopes") == [(None,)]


def test_a_split_without_a_credit_is_kept_as_told(pizza):
    output = part(pizza.record(split(pizza.batch))["cook_record"], pizza.batch)["output"]
    assert (output["retained_amount"], output["credit"], pizza.stock()) == ("600", None, ("300", None))


def test_a_credit_reaches_the_loose_balance(platform, pizza):
    client = pizza.client
    count(client, pizza.food, "200", state="frozen")
    made = pizza.record(pizza.keep(kept="3/5", made="1", used="2/5") | {
        "actual_amount": "1000", "used_amount": "400", "retained_amount": "1200/2"})
    output = part(made["cook_record"], pizza.batch)["output"]
    entry = output["credit"]
    changed, = rows(platform, f"SELECT id FROM stock_changes WHERE action='add' AND food_id='{pizza.food}'")
    assert entry == {"food_id": pizza.food, "food": "Dough", "new_food": False, "unit": "g", "amount": "600",
                     "before": "0", "after": "600", "stock_change_id": changed[0]}
    assert output == {"unit": "g", "planned_amount": "1000", "needed_amount": "400", "actual_amount": "1000",
                      "used_amount": "400", "retained_amount": "600", "discarded_amount": "0", "credit": entry}
    assert rows(platform, "SELECT scope_id, credit_change_id FROM meal_cook_scopes") == [(pizza.batch, changed[0])]
    held = rows(platform, f"""SELECT state, basis, value FROM stock_balances WHERE food_id='{pizza.food}'
        ORDER BY state""")
    assert held == [("", "", "600"), ("frozen", "", "200")]
    # The Stock screen shows the same change.
    listed = client.get("/api/stock/history/" + pizza.food).json()["changes"][0]
    assert (listed["id"], listed["action"], listed["after_value"]) == (changed[0], "add", "600")


def test_a_credit_keeps_a_fraction_of_a_kilogram(platform):
    pizza = Kitchen(platform.register(), unit="kg", yield_="1/2", amount="2/5", extra="3/5")
    pizza.record(pizza.keep(made="1", used="2/5", kept="3/5"))
    assert pizza.stock() == ("300", "600")


def test_a_new_food_is_created_with_its_credit(platform, pizza):
    client = pizza.client
    shown = review(client, pizza.session, pizza.batch)
    before = everything(platform)
    refused(complete(client, pizza.session, shown, pizza.keep(credit={"new_food": {"name": "Pizza dough"}})),
            422, "invalid_request")
    refused(complete(client, pizza.session, shown, pizza.keep(credit=named("Pizza dough", "presence"))), 422, "invalid_request")
    taken = refused(complete(client, pizza.session, shown, pizza.keep(credit=named(" bread FLOUR "))), 409, "already_exists")
    assert taken["name"] == "bread FLOUR"
    assert everything(platform) == before and pizza.stock() == ("1000", None)
    made = done(client, pizza.session, shown, pizza.keep(credit=named("Pizza dough")))
    entry = part(made["cook_record"], pizza.batch)["output"]["credit"]
    assert (entry["food"], entry["new_food"], entry["before"], entry["after"]) == ("Pizza dough", True, "0", "600")
    found, = client.get("/api/stock?q=Pizza dough").json()["foods"]
    assert (found["id"], found["mode"], [each["value"] for each in found["balances"]]) == (
        entry["food_id"], "quantity", ["600"])
    assert pizza.stock() == ("300", None)


def test_two_batches_can_be_kept_as_one_new_food(platform):
    client = platform.register()
    pizza = Kitchen(client)
    twice = [{**pizza.dishes[0], "id": name} for name in ("left", "right")]
    session = cook_session(client, twice, "cook-twice")
    shown = review(client, session, operation="both")
    batches = [scope["scope_id"] for scope in shown["scopes"] if scope["batch_id"]]
    count(client, pizza.flour, "2000", operation="more", version=1)
    shown = review(client, session, operation="fresh")
    record = done(client, session, shown, *(split(batch, credit=named("Spare dough")) for batch in batches))["cook_record"]
    credits = [part(record, batch)["output"]["credit"] for batch in batches]
    assert len({entry["food_id"] for entry in credits}) == 1
    assert [(entry["before"], entry["after"]) for entry in credits] == [("0", "600"), ("600", "1200")]
    assert amount(client, credits[0]["food_id"]) == "1200" and pizza.stock() == ("600", None)


def test_two_batches_cannot_share_a_food_in_two_units(platform):
    client = platform.register()
    outputs = [{"id": "temp:out", "label": "Out", "yield": {"amount": "500", "unit": unit}} for unit in ("g", "ml")]
    made = [cook(client, name, outputs=[output]) for name, output in zip(("Dough", "Broth"), outputs)]
    dishes = [dish_of(cook(client, "Dish " + unit, components=[use(each, "100", unit)]), id=unit)
              for each, unit in zip(made, ("g", "ml"))]
    session = cook_session(client, dishes)
    shown = review(client, session)
    batches = [scope["scope_id"] for scope in shown["scopes"] if scope["batch_id"]]
    before = everything(platform)
    detail = refused(complete(client, session, shown, *(
        split(batch, "100", "40", "60", credit=named(name)) for batch, name in zip(batches, ("Leftovers", " leftovers ")))),
        422, "other_unit")
    assert detail["name"].strip().lower() == "leftovers" and "food_id" not in detail
    assert everything(platform) == before


INVALID_SPLITS = [
    {"discarded": "-50", "made": "950"}, {"kept": "601"}, {"kept": "599"}, {"used": None}, {"made": None}, {"kept": None},
    {"discarded": None}, {"made": "1/0"}, {"made": "lots"}, {"kept": "0", "used": "1000"}, {"scope": "pizza"},
    {"scope": "other"}]


def test_a_split_must_add_up(platform, pizza):
    client = pizza.client
    names = {"made": "actual_amount", "used": "used_amount", "kept": "retained_amount", "discarded": "discarded_amount"}
    shown = review(client, pizza.session, pizza.batch)
    before = everything(platform)
    for changes in INVALID_SPLITS:
        amounts = {name: value for name, value in changes.items() if name != "scope"}
        sent = split(changes.get("scope", pizza.batch), credit={"food_id": pizza.food},
                     **{name: value or "0" for name, value in amounts.items()})
        for name, value in amounts.items():
            if value is None:
                del sent[names[name]]
        response = complete(client, pizza.session, shown, sent)
        assert response.status_code == 422, (changes, response.text)
        refused(response, 422, "invalid_request")
        assert everything(platform) == before, changes


def test_only_parts_of_this_review_are_taken(platform, pizza):
    client = pizza.client
    before = everything(platform)
    for asked in ({"scope_ids": []}, {"scope_ids": ["other"]}, {"scope_ids": ["pizza", "pizza"]}):
        refused(client.post(f"{URL}/{pizza.session['id']}/cook-reviews",
                            json={"operation_id": "bad", "version": 1, **asked}), 422, "invalid_request")
    assert everything(platform) == before
    shown = review(client, pizza.session, "pizza")
    before = everything(platform)
    refused(complete(client, pizza.session, shown, pizza.keep()), 422, "invalid_request")
    for credit in ({}, {"food_id": pizza.food, **named("Both")}):
        refused(complete(client, pizza.session, shown, pizza.keep(credit=credit)), 422, "invalid_request")
    assert everything(platform) == before


def test_amounts_are_exact(platform):
    client = platform.register()
    pizza = Kitchen(client, unit="kg", yield_="1/2", amount="1/3", extra="2/3")
    shown = review(client, pizza.session, pizza.batch)
    refused(complete(client, pizza.session, shown, split(pizza.batch, "1", "0.33", "0.33", "0.33")), 422, "invalid_request")
    third = split(pizza.batch, "1", "1/3", "1/3", "1/3", {"food_id": pizza.food})
    output = part(done(client, pizza.session, shown, third)["cook_record"], pizza.batch)["output"]
    assert (output["retained_amount"], pizza.stock()) == ("1/3", ("300", "1000/3"))


def test_actual_yield_can_differ_from_the_plan(pizza):
    output = part(pizza.record(pizza.keep(made="950", kept="500", discarded="50"))["cook_record"], pizza.batch)["output"]
    assert [output[name] for name in ("actual_amount", "used_amount", "retained_amount", "discarded_amount")] == [
        "950", "400", "500", "50"]
    assert pizza.stock() == ("300", "500")


def test_a_credit_is_in_a_unit_stock_can_hold(platform):
    client = platform.register()
    cups = Kitchen(client, unit="cup", yield_="2", amount="3", extra="1", convention="us_customary")
    cups.record(cups.keep(made="4", used="3", kept="1"))
    assert rows(platform, f"SELECT unit, value FROM stock_balances WHERE food_id='{cups.food}'") == [
        ("ml", "473176473/2000000")]


@pytest.mark.parametrize("unit, counted", [("loaf", False), ("ml", True)])
def test_a_unit_stock_cannot_hold_blocks_the_credit(platform, unit, counted):
    client = platform.register()
    loaves = Kitchen(client, unit=unit, yield_="2", amount="3", extra="1", linked=False)
    if counted:
        count(client, loaves.food, "50")
    shown = review(client, loaves.session, loaves.batch)
    offered = {food["id"] for food in part(shown, loaves.batch)["output"]["foods"]}
    assert loaves.flour not in offered and (loaves.food in offered) is False
    before = everything(platform)
    detail = refused(complete(client, loaves.session, shown, loaves.keep(made="4", used="3", kept="1")), 422,
                     "other_unit" if counted else "invalid_request")
    assert detail.get("food_id") == (loaves.food if counted else None)
    assert everything(platform) == before
    made = done(client, loaves.session, shown, split(loaves.batch, "4", "3", "1"))
    assert part(made["cook_record"], loaves.batch)["output"]["unit"] == unit


def test_a_credit_needs_a_counted_food(platform, pizza):
    client = pizza.client
    shown = review(client, pizza.session, pizza.batch)
    count(client, pizza.food, "50")
    pepper = prepared_food(client, "Pink peppercorns")
    presence(client, pepper, "available")

    def nothing(credit):
        before = everything(platform)
        detail = refused(complete(client, pizza.session, shown, pizza.keep(credit=credit)), 409, "stock_changed")
        assert everything(platform) == before
        return detail["food_id"]
    assert nothing({"food_id": pepper}) == pepper
    track(client, pizza.food, "untracked")
    assert nothing({"food_id": pizza.food}) == pizza.food
    quantity_mode_again(client, pizza.food)
    assert nothing({"food_id": pizza.food}) == pizza.food  # Its count is old now.
    shown = review(client, pizza.session, pizza.batch, operation="renewed")
    food, = [each for each in part(shown, pizza.batch)["output"]["foods"] if each["id"] == pizza.food]
    assert (food["mode"], food["needs_count"]) == ("quantity", True)
    count(client, pizza.food, "50", operation="counted", version=3)
    done(client, pizza.session, shown, pizza.keep())
    assert pizza.stock() == ("300", "650")


def quantity_mode_again(client, food_id):
    body = {"scope": "food", "target": food_id, "mode": "quantity"}
    token = client.post("/api/stock/settings/preview", json=body).json()["preview_digest"]
    response = client.post("/api/stock/settings", json={**body, "operation_id": "again-" + food_id, "preview_digest": token})
    assert response.status_code == 200, response.text


def test_changed_tracking_of_an_input_needs_a_new_review(platform, pizza):
    client = pizza.client
    shown = review(client, pizza.session, pizza.batch)
    recount(client, pizza.flour)
    before = everything(platform)
    refused(complete(client, pizza.session, shown, pizza.keep()), 409, "stock_changed")
    assert everything(platform) == before
    count(client, pizza.flour, "1000", operation="counted", version=3)
    done(client, pizza.session, review(client, pizza.session, pizza.batch, operation="renewed"), pizza.keep())
    assert pizza.stock() == ("300", "600")


def test_a_credit_comes_after_every_deduction(platform):
    client = platform.register()
    pizza = Kitchen(client, linked=False)
    # A dish that takes dough from stock as an ingredient, recorded with the batch that makes dough.
    scraps = cook(client, "Scraps", line("100 g dough", choice("dough", pizza.food, "100")))
    session = cook_session(client, [*pizza.dishes, dish_of(scraps, id="scraps")], "cook-more")
    shown = review(client, session, operation="more")
    batch, = [scope["scope_id"] for scope in shown["scopes"] if scope["batch_id"]]
    record = done(client, session, shown, split(batch, credit={"food_id": pizza.food}))["cook_record"]
    assert told(record, "scraps") == [("Dough", "100", "0")]
    assert pizza.stock() == ("300", "600")


def test_a_credit_follows_a_deduction_of_the_same_food(platform):
    client = platform.register()
    pizza = Kitchen(client, linked=False, stored="150")
    scraps = cook(client, "Scraps", line("100 g dough", choice("dough", pizza.food, "100")))
    session = cook_session(client, [*pizza.dishes, dish_of(scraps, id="scraps")], "cook-more")
    shown = review(client, session, operation="more")
    batch, = [scope["scope_id"] for scope in shown["scopes"] if scope["batch_id"]]
    record = done(client, session, shown, split(batch, credit={"food_id": pizza.food}))["cook_record"]
    entry = part(record, batch)["output"]["credit"]
    assert (told(record, "scraps"), entry["before"], entry["after"]) == ([("Dough", "100", "100")], "50", "650")
    assert pizza.stock() == ("300", "650")


def test_a_credit_without_deduction(pizza):
    made = pizza.record(pizza.keep(), deduct=False)
    assert (made["cook_record"]["deducted"], pizza.stock()) == (False, ("1000", "600"))


# Finishing the rest


def test_finishing_leaves_out_what_was_recorded(platform, pizza):
    client = pizza.client
    first = pizza.record(pizza.keep())["cook_record"]
    shown = review(client, pizza.session, operation="final", version=2)
    assert scopes(shown) == ["pizza"]
    baked = part(shown, "pizza")
    assert baked["fresh"] == [{"batch_id": pizza.batch, "label": "Dough", "amount": "400", "unit": "g"}]
    assert baked["lines"] == []
    last = done(client, pizza.session, shown, operation="final-done", version=2)
    assert (last["state"], part(last["cook_record"], "pizza")["fresh"]) == ("completed", baked["fresh"])
    now = pizza.now()
    assert (now["state"], now["cook_record_id"]) == ("completed", last["cook_record"]["id"])
    assert [each["id"] for each in now["cook_records"]] == [first["id"], last["cook_record"]["id"]]
    assert pizza.stock() == ("300", "600")
    assert rows(platform, "SELECT COUNT(*) FROM stock_changes WHERE action='add'") == [(1,)]


def test_stored_dough_is_used_without_flour(pizza):
    client = pizza.client
    pizza.record(pizza.keep())
    pizza.record(scope="pizza", operation="final", version=2)
    calzone = cook(client, "Calzone", components=[use(pizza.dough, "100")])
    later = cook_session(client, [dish_of(calzone, id="calzone")], "cook-later")
    shown = review(client, later, operation="later")
    assert scopes(shown) == ["calzone"] and part(shown, "calzone")["fresh"] == []
    assert [(each["kind"], each["food"], each["actual"]) for each in part(shown, "calzone")["lines"]] == [
        ("prepared", "Dough", "100")]
    done(client, later, shown, operation="later-done")
    assert pizza.stock() == ("300", "500")


def test_stored_and_fresh_portions_stay_apart(platform):
    pizza = Kitchen(platform.register(), stored="100")
    shown = review(pizza.client, pizza.session)
    baked = part(shown, "pizza")
    assert [(each["kind"], each["actual"]) for each in baked["lines"]] == [("prepared", "100")]
    assert [each["amount"] for each in baked["fresh"]] == ["300"]
    pizza.record(pizza.keep(made="900", used="300"))
    assert pizza.stock() == ("370", "700")  # 900 g of dough took 630 g flour.
    pizza.record(scope="pizza", operation="final", version=2)
    assert pizza.stock() == ("370", "600")


# Retries, races and failures


def test_partial_replies_replay_after_later_changes(platform, pizza):
    client, phone = pizza.client, platform.login()
    dropped = review(client, pizza.session, operation="dropped")
    shown = review(client, pizza.session, pizza.batch)
    discard_success(lambda: complete(client, pizza.session, shown, pizza.keep(), operation="dough"))
    first = complete(phone, pizza.session, shown, pizza.keep(), operation="dough")
    assert first.status_code == 200 and pizza.stock() == ("300", "600")
    recount(client, pizza.food)
    count(client, pizza.food, "550", operation="later", version=3)
    pizza.record(scope="pizza", operation="final", version=2)
    again = complete(client, pizza.session, shown, pizza.keep(), operation="dough")
    assert (again.status_code, again.json()) == (200, first.json())
    assert first.json()["state"] == "active" and pizza.stock() == ("300", "550")
    refused(ask_review(client, pizza.session, operation="dropped"), 410, "removed")
    refused(ask_review(client, pizza.session, pizza.batch), 410, "removed")
    refused(complete(client, pizza.session, shown, pizza.keep(kept="599", discarded="1"), operation="dough"), 409, "key_reused")
    refused(complete(client, pizza.session, shown, pizza.keep(credit=None), operation="dough"), 409, "key_reused")
    assert dropped["id"] != shown["id"]


@pytest.mark.parametrize("everything_first", [False, True])
def test_a_partial_and_a_final_request_race(platform, pizza, everything_first):
    client, other = pizza.client, member(platform)
    some, whole = review(client, pizza.session, pizza.batch), review(other, pizza.session)

    def partial():
        return complete(client, pizza.session, some, pizza.keep(), operation="some")

    def final():
        return complete(other, pizza.session, whole, pizza.keep(), operation="whole")
    left, right = race_writes(platform.app.state.engine, *((final, partial) if everything_first else (partial, final)))
    left, right = (right, left) if everything_first else (left, right)
    assert sorted((left.status_code, right.status_code)) in ([200, 404], [200, 409])
    assert pizza.stock() == ("300", "600")
    now = pizza.now()
    assert [each for made in now["cook_records"] for each in made["scope_ids"]].count(pizza.batch) == 1
    if right.is_success:
        assert refused(left, 409, "already_closed")["state"] == now["state"] == "completed"
        return
    # The batch is recorded, so the review that still had it is gone.
    refused(right, 404, "not_found")
    refused(complete(other, pizza.session, whole, pizza.keep(), operation="whole-2", version=2), 404, "not_found")
    rest = review(other, pizza.session, operation="rest", version=2)
    assert scopes(rest) == ["pizza"]
    assert done(other, pizza.session, rest, operation="rest-done", version=2)["state"] == "completed"
    assert pizza.stock() == ("300", "600")


def test_two_devices_credit_once(platform, pizza):
    client, phone = pizza.client, platform.login()
    shown = review(client, pizza.session, pizza.batch)
    left, right = race_writes(platform.app.state.engine, *(
        lambda caller=caller: complete(caller, pizza.session, shown, pizza.keep()) for caller in (client, phone)))
    assert left.status_code == right.status_code == 200 and left.json() == right.json()
    assert pizza.stock() == ("300", "600")


@pytest.mark.parametrize("table, when", [
    ("stock_changes", "WHEN NEW.action='remove' AND NEW.reason LIKE 'Cook %' AND NEW.reason != 'Cook review'"),
    ("foods", ""), ("stock_settings", ""), ("stock_changes", "WHEN NEW.action='mode'"),
    ("stock_changes", "WHEN NEW.action='add'"), ("meal_cook_records", ""), ("meal_cook_scopes", ""),
    ("observations", "WHEN NEW.event_key LIKE 'cook.output%'"), ("observations", "WHEN NEW.event_key='cook.complete'"),
    ("operations", "")])
def test_a_failed_credit_leaves_nothing(platform, pizza, table, when):
    client = pizza.client
    shown = review(client, pizza.session, pizza.batch)
    kept = pizza.keep(credit=named("Pizza dough"))
    before = everything(platform)
    with failing(platform, table, when), pytest.raises(Exception, match="fixture failure"):
        complete(client, pizza.session, shown, kept)
    assert everything(platform) == before
    assert (client.get(RECORDS).json(), pending(client, pizza.session)) == ({"cook_records": []}, [shown])
    assert pizza.now()["cook_records"] == [] and pizza.stock() == ("1000", None)
    made = done(client, pizza.session, shown, kept)
    assert part(made["cook_record"], pizza.batch)["output"]["credit"]["after"] == "600"
    assert pizza.stock() == ("300", None)


def test_recording_drops_overlapping_reviews(platform, pizza):
    client, other, third = pizza.client, member(platform), member(platform, "noa")
    mine = review(client, pizza.session, pizza.batch)
    theirs = review(other, pizza.session, "pizza")
    whole = review(third, pizza.session)
    assert done(third, pizza.session, mine, pizza.keep())["version"] == 2
    assert pending(client, pizza.session) == [theirs]
    for gone in (mine, whole):
        refused(complete(client, pizza.session, gone, operation="late", version=2), 404, "not_found")
    refused(ask_review(third, pizza.session), 410, "removed")
    assert pizza.stock() == ("300", "600")
    assert done(client, pizza.session, theirs, operation="rest", version=2)["state"] == "completed"
    assert pending(client, pizza.session) == []


def test_cooking_goes_on_after_a_partial_record(kitchen, noon):
    pizza = Kitchen(kitchen.register())
    client, identity = pizza.client, pizza.session["id"]
    kneaded = (pizza.batch, "step", step(pizza.dough))
    check(client, identity, 1, kneaded)
    prove = start_timer(client, identity, 2, "Prove").json()["timer_id"]
    write(client, identity, "pause", 3)
    before = pizza.now()
    pizza.record(pizza.keep(), version=4)
    after = pizza.now()
    kept = ("checks", "checks_version", "paused_at", "timers")
    assert [after[name] for name in kept] == [before[name] for name in kept] and after["version"] == 5
    assert write(client, identity, "resume", 5).json()["paused_at"] is None
    assert check(client, identity, 6, kneaded, checked=False).json()["checks"] == []
    assert check(client, identity, 7, ("pizza", "step", step(pizza.pizza))).status_code == 200
    assert on(client, identity, prove, "pause", 8).json()["timers"][0]["state"] == "paused"
    bake = start_timer(client, identity, 9, "Bake").json()["timer_id"]
    assert on(client, identity, bake, "cancel", 10).status_code == 200
    assert pizza.record(scope="pizza", operation="final", version=11)["timers"] == []


def test_abandoning_keeps_a_partial_record(platform, pizza):
    client = pizza.client
    record = pizza.record(pizza.keep())["cook_record"]
    review(client, pizza.session, operation="waiting", version=2)
    for made in (pizza.pizza, pizza.dough):
        archive(client, made)
    before = everything(platform)
    closed = abandon(client, pizza.session["id"], 2).json()
    after = everything(platform)
    assert (closed["state"], closed["cook_records"]) == ("abandoned", [{"id": record["id"], "scope_ids": [pizza.batch]}])
    assert {name for name in before if before[name] != after[name]} == {"cook_sessions", "meal_cook_reviews", "operations"}
    assert pizza.stock() == ("300", "600") and pizza.now()["cook_record_id"] is None
    for made in (pizza.pizza, pizza.dough):
        seen = removal(client, made)
        assert seen["dependent_cook_record_count"] == 1 and "abandoned_cook_session_count" not in seen
        assert purge(client, made, seen["preview_digest"], "gone" + made["id"]).status_code == 409
        assert client.get("/api/recipes/" + made["id"]).status_code == 200
    assert client.get(f"{RECORDS}/{record['id']}").json() == record


def test_a_record_after_the_removal_preview_stops_it(pizza):
    client = pizza.client
    plain = cook(client, "Plain")
    session = cook_session(client, [dish_of(plain, id="plain"), dish_of(cook(client, "Side"), id="side")], "cook-plain")
    archive(client, plain)
    # The preview of a cook session that was abandoned with nothing recorded.
    other = cook_session_abandoned(client, plain)
    seen = removal(client, plain)
    assert seen["abandoned_cook_session_count"] == 1 and other
    done(client, session, review(client, session, "plain", operation="plain"), operation="plain-done")
    abandon(client, session["id"], 2, "abandon-plain")
    refused(purge(client, plain, seen["preview_digest"], "gone"), 409, "preview_changed")
    assert purge(client, plain, removal(client, plain)["preview_digest"], "blocked").status_code == 409
    assert client.get("/api/recipes/" + plain["id"]).status_code == 200


def cook_session_abandoned(client, made):
    other = cook(client, "Other")
    archive(client, made, "unarchive")
    session = cook_session(client, [dish_of(made, id="plain"), dish_of(other, id="other")], "cook-gone")
    response = client.post(f"/api/recipes/{made['id']}/archive", json={
        "operation_id": "archive-again", "base_revision": made["revision_id"]})
    assert response.status_code == 200, response.text
    return abandon(client, session["id"], 1, "abandon-gone").status_code == 200


# Shared rules


def test_history_names_what_each_record_holds(pizza):
    client = pizza.client
    dough = pizza.record(pizza.keep())["cook_record"]
    baked = pizza.record(scope="pizza", operation="final", version=2)["cook_record"]
    for query in ("", "?recipe_id=" + pizza.pizza["id"], "?recipe_id=" + pizza.dough["id"]):
        listed = client.get(RECORDS + query).json()["cook_records"]
        assert [(each["id"], each["dish_titles"], each["batch_titles"], each["partial"]) for each in listed] == [
            (baked["id"], ["Pizza"], [], True), (dough["id"], [], ["Dough"], True)]
    only, = client.get(f"{RECORDS}/{dough['id']}").json()["scopes"]
    assert (only["title"], only["dish_title"], only["dish_number"]) == ("Dough", "Pizza", 1)


def test_partial_records_stay_in_their_household(platform, pizza):
    client, bob = pizza.client, platform.register("bob")
    shown = review(client, pizza.session, pizza.batch)
    theirs = prepared_food(bob, "Their dough")
    before = everything(platform)
    refused(complete(client, pizza.session, shown, pizza.keep(credit={"food_id": theirs})), 404, "not_found")

    def every(caller):
        yield ask_review(caller, pizza.session, pizza.batch, operation="theirs")
        yield complete(caller, pizza.session, shown, pizza.keep(), operation="theirs")
        yield discard(caller, pizza.session, shown)
    assert {response.status_code for response in every(platform.client())} == {401}
    assert {response.status_code for response in every(bob)} == {404}
    for url in (RECORDS, RECORDS + "/any", f"{URL}/{pizza.session['id']}/cook-reviews"):
        assert platform.client().get(url).status_code == 401
    # A batch of another household's cook session is no part of theirs.
    own = cook_session(bob, [dish_of(cook(bob, "Toast"), id="dish")], "cook-bob")
    before = everything(platform)
    refused(ask_review(bob, own, pizza.batch, operation="foreign"), 422, "invalid_request")
    mine = review(bob, own, operation="mine")
    refused(complete(bob, own, mine, split(pizza.batch, credit={"food_id": theirs}), operation="foreign"), 422, "invalid_request")
    after = everything(platform)
    assert {name for name in before if before[name] != after[name]} == {"meal_cook_reviews", "operations"}
    record = done(client, pizza.session, shown, pizza.keep())["cook_record"]
    assert bob.get(f"{RECORDS}/{record['id']}").status_code == 404 and bob.get(RECORDS).json() == {"cook_records": []}


def test_a_partial_record_is_observed_once(platform, pizza):
    client = pizza.client
    shown = review(client, pizza.session, pizza.batch)
    kept = pizza.keep(credit=named("Pizza dough"))
    record = [done(client, pizza.session, shown, kept) for _ in range(2)][0]["cook_record"]
    pizza.record(scope="pizza", operation="final", version=2)
    found = events(platform)
    assert sorted((event["action"], event["choice"]) for _, event in found) == [
        ("cook.complete", "deliberate"), ("cook.complete", "deliberate"), ("cook.consume", "passive"),
        ("cook.consume", "passive"), ("cook.output", "deliberate")]
    output, = [event for _, event in found if event["action"] == "cook.output"]
    assert json.loads(output["result"]) == part(record, pizza.batch)["output"]
    assert (output["source"], output["revision"]) == (pizza.dough["id"], pizza.dough["revision_id"])
    entry = json.loads(output["result"])["credit"]
    for action in ("catalog.food.drafted", "stock.setting"):
        assert len([event for _, event in events(platform, action) if event["source"] == entry["food_id"]]) == 1


def test_a_partial_review_changes_nothing_else(platform, pizza):
    before = everything(platform)
    review(pizza.client, pizza.session, pizza.batch)
    after = everything(platform)
    assert {name for name in before if before[name] != after[name]} == {"meal_cook_reviews", "operations"}


def test_partial_records_are_immutable(platform, pizza):
    record = pizza.record(pizza.keep())["cook_record"]
    assert record["cook_session_id"] == pizza.session["id"]
    assert sorted((pin["recipe_id"], pin["revision_id"]) for pin in record["pins"]) == sorted(
        (made["id"], made["revision_id"]) for made in (pizza.pizza, pizza.dough))
    with closing(sqlite3.connect(platform.path)) as db:
        for sql in ("DELETE FROM meal_cook_scopes", "UPDATE meal_cook_scopes SET credit_change_id = NULL",
                    "DELETE FROM meal_cook_records", "UPDATE meal_cook_records SET result = '{}'"):
            with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                db.execute(sql)


def test_partial_records_survive_restart_and_restore(tmp_path):
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path) as instance:
        pizza = Kitchen(instance.register())
        first = pizza.record(pizza.keep())
        before = everything(instance)
    restore_backup(path, restored)
    for place in (path, restored):
        with installation(place) as instance:
            found = everything(instance)
            assert {name for name in before if before[name] != found[name]} <= {"sessions"}
            pizza.client = client = instance.login()
            assert client.get(f"{RECORDS}/{first['cook_record']['id']}").json() == first["cook_record"]
            assert pizza.now()["cook_records"] == first["cook_records"] and pizza.stock() == ("300", "600")
            last = pizza.record(scope="pizza", operation="final", version=2)
            assert last["state"] == "completed" and pizza.stock() == ("300", "600")
            for made in last["cook_records"]:
                assert client.get(f"{RECORDS}/{made['id']}").status_code == 200
