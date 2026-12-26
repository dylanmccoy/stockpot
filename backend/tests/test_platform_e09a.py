"""E09A: review and record a whole meal through the public API."""
from contextlib import closing, contextmanager
from fractions import Fraction
import json
import sqlite3

import pytest

from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write, food, installation, meal,
                                     platform, race_writes, recipe, restore_backup)
from tests.test_platform_e04b import sauce as plain_sauce, use
from tests.test_platform_e04c import count, prepared_food, presence, quantity_mode, recount, stocked, track
from tests.test_platform_e05a import archive, edit, everything, purge, removal, rows
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, competing, cook, either, line, linked, picked
from tests.test_platform_e07a import abandon, as_checks, check, member, opened, step
from tests.test_platform_e07b import kitchen, noon, on, start as start_timer, write

URL = "/api/cook-sessions"
RECORDS = "/api/cook-records/meals"


def ask_review(client, session, operation="review", version=1):
    return client.post(f"{URL}/{session['id']}/cook-reviews", json={"operation_id": operation, "version": version})


def review(client, session, operation="review", version=1):
    response = ask_review(client, session, operation, version)
    assert response.status_code == 201, response.text
    return response.json()


def complete(client, session, reviewed, operation="complete", version=1, deduct=True, edits=()):
    return client.post(f"{URL}/{session['id']}/complete", json={
        "operation_id": operation, "version": version, "review_id": reviewed["id"], "deduct": deduct,
        "edits": list(edits)})


def recorded(client, session, reviewed, **changes):
    response = complete(client, session, reviewed, **changes)
    assert response.status_code == 200, response.text
    return response.json()["cook_record"]


def refused(response, status, code):
    assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
    return response.json()["detail"]


def pending(client, session):
    response = client.get(f"{URL}/{session['id']}/cook-reviews")
    assert response.status_code == 200, response.text
    return response.json()["cook_reviews"]


def discard(client, session, reviewed):
    return client.delete(f"{URL}/{session['id']}/cook-reviews/{reviewed['id']}")


def lines(shown, scope="dish"):
    part, = [each for each in shown["scopes"] if each["scope_id"] == scope]
    return part["lines"]


def told(shown, scope="dish"):
    return [(each["food"], each["requested"], each["actual"]) for each in lines(shown, scope)]


def change(reviewed, index=0, scope="dish", **fields):
    return {"scope_id": scope, "line_id": lines(reviewed, scope)[index]["line_id"], **fields}


def balance(client, food=BUTTER):
    """Every counted balance of one food, as its amount and how sure it is."""
    response = client.get("/api/stock?view=all")
    assert response.status_code == 200, response.text
    return [(each["value"], bool(each["estimated"])) for shown in response.json()["foods"] if shown["id"] == food
            for each in shown["balances"]]


def oil(client, amount):
    quantity_mode(client, OIL)
    count(client, OIL, amount)


def toast(client, amount="100", stocked="100", **balance):
    """A cook session of one dish `dish` that needs butter."""
    if stocked is not None:
        count(client, BUTTER, stocked, **balance)
    made = cook(client, "Toast", butter(amount), steps=[{"text": "Toast it."}])
    return cook_session(client, [dish_of(made, id="dish")]), made


def events(platform, action="cook."):
    return [(key, json.loads(envelope)) for key, envelope in
            rows(platform, "SELECT event_key, envelope FROM observations ORDER BY rowid")
            if json.loads(envelope)["action"].startswith(action)]


# Review


def test_a_single_dish_is_reviewed_and_completed(platform):
    client = platform.register()
    session, made = toast(client, stocked="250")
    shown = review(client, session)
    assert set(shown) >= {"id", "cook_session_id", "scopes", "warnings"} and shown["cook_session_id"] == session["id"]
    assert opened(client, session["id"])["version"] == 1
    part, = shown["scopes"]
    assert (part["scope_id"], part["batch_id"], part["title"], part["recipe_id"], part["revision_id"]) == (
        "dish", None, "Toast", made["id"], made["revision_id"])
    only, = part["lines"]
    assert only.pop("line_id")
    assert only == {
        "kind": "raw", "original": "100 g butter", "food": "Butter", "food_id": BUTTER, "unit": "g", "requested": "100",
        "available": "250", "actual": "100", "taken": "100", "optional": False, "estimated": False, "needs_approval": False,
        "on_hand": [{"unit": "g", "state": "", "basis": "", "value": "250", "estimated": False}], "reason": "Deducted",
        "unused": [],
        "changes": [{"food_id": BUTTER, "unit": "g", "state": "", "basis": "", "before": "250", "after": "150",
                     "amount": "100", "estimated": False}]}

    response = complete(client, session, shown)
    assert response.status_code == 200, response.text
    done = response.json()
    assert (done["id"], done["state"], done["version"]) == (session["id"], "completed", 2)
    record = done["cook_record"]
    assert (told(record), balance(client)) == ([("Butter", "100", "100")], [("150", False)])
    assert client.get(f"{RECORDS}/{record['id']}").json() == record


def test_a_review_changes_nothing_else(platform):
    client = platform.register()
    session, _ = toast(client)
    before = everything(platform)
    shown = review(client, session)
    after = everything(platform)
    assert {name for name in before if before[name] != after[name]} == {"meal_cook_reviews", "operations"}
    refused(complete(client, session, shown, edits=[change(shown, amount="0.0.1")]), 422, "invalid_request")
    assert everything(platform) == after and pending(client, session) == [shown]


def test_the_review_keeps_the_pinned_recipe(platform):
    client = platform.register()
    oil(client, "500")
    made = cook(client, "Toast", either("100"), butter("50"))
    selections = {**picked(made, 0, 1), **picked(made, 1, 0, substitute="ghee")}
    session = cook_session(client, [dish_of(made, id="dish", selections=selections)])
    head = edit(client, made, title="Other toast", ingredients=[])
    archive(client, head)
    shown = review(client, session)
    assert (shown["scopes"][0]["title"], shown["scopes"][0]["revision_id"]) == ("Toast", made["revision_id"])
    assert told(shown) == [("Olive oil", "100", "100"), ("ghee", "50", "0")]
    assert lines(shown)[1]["reason"] == "A substitute has no stock of its own, so nothing is taken"
    assert told(recorded(client, session, shown)) == told(shown)


def test_changed_stock_needs_a_fresh_review(platform):
    client = platform.register()
    session, _ = toast(client)
    shown = review(client, session)
    count(client, BUTTER, "60", operation="recount", version=1)
    before = everything(platform)
    refused(complete(client, session, shown), 409, "stock_changed")
    assert everything(platform) == before
    fresh = review(client, session, "again")
    only, = lines(fresh)
    assert (only["requested"], only["available"], only["actual"]) == ("100", "60", "60")
    assert only["reason"] == "Current stock limited deduction"
    assert told(recorded(client, session, fresh, operation="now")) == [("Butter", "100", "60")]
    assert balance(client) == [("0", False)]


@pytest.mark.parametrize("arrange", [
    lambda c: track(c, BUTTER, "untracked"),
    lambda c: count(c, BUTTER, "100", operation="unsure", version=1, estimated=True),
    lambda c: count(c, BUTTER, "50", basis="50 g", unit="package", operation="pack"),
])
def test_whatever_moves_a_reviewed_line_refuses(platform, arrange):
    client = platform.register()
    session, _ = toast(client)
    shown = review(client, session)
    oil(client, "5")
    if arrange:
        arrange(client)
    refused(complete(client, session, shown), 409, "stock_changed")


def test_other_stock_and_trust_refuse_only_what_they_move(platform):
    client = platform.register()

    def trust(enabled, operation):
        response = client.post("/api/preferences/trusted-estimates", json={"operation_id": operation, "enabled": enabled})
        assert response.status_code == 200, response.text
    session, made = toast(client, estimated=True)
    shown = review(client, session)
    assert told(shown) == [("Butter", "100", "0")]
    trust(True, "trust")
    refused(complete(client, session, shown), 409, "stock_changed")
    trust(False, "doubt")
    # The same stock again, and food nobody cooks with.
    oil(client, "5")
    assert told(recorded(client, session, shown, operation="now")) == [("Butter", "100", "100")]


def test_edits_decide_what_is_taken(platform):
    client = platform.register()
    session, made = toast(client, stocked="300")
    shown = review(client, session)
    less = recorded(client, session, shown, edits=[change(shown, amount="80", note="Thin slices")])
    assert (told(less), lines(less)[0]["note"]) == ([("Butter", "80", "80")], "Thin slices")
    assert balance(client) == [("220", False)]

    count(client, BUTTER, "100", operation="recount", version=2)
    again = cook_session(client, [dish_of(made, id="dish")], "cook-second")
    shown = review(client, again, "second")
    more = recorded(client, again, shown, operation="more", edits=[change(shown, amount="120")])
    assert (told(more), balance(client)) == ([("Butter", "120", "100")], [("0", False)])

    third = cook_session(client, [dish_of(made, id="dish")], "cook-third")
    count(client, BUTTER, "100", operation="full", version=4)
    shown = review(client, third, "third")
    skipped = recorded(client, third, shown, operation="skip", edits=[change(shown, skip=True)])
    assert (told(skipped), lines(skipped)[0]["reason"]) == ([("Butter", "100", "0")], "Skipped by the cook")
    assert balance(client) == [("100", False)]


def tomatoes(client):
    """A meal of two dishes that need other foods with one name. The canned ones are left."""
    canned, fresh = (food(client, "Tomatoes", form, form=form)["id"] for form in ("canned", "fresh"))
    for each, amount in ((canned, "60"), (fresh, "50")):
        quantity_mode(client, each)
        count(client, each, amount)
    made = [cook(client, title, line(f"{amount} g tomatoes", choice("tomatoes", each, amount)))
            for title, each, amount in (("Stew", canned, "50"), ("Salad", fresh, "80"))]
    return cook_session(client, [dish_of(dish, id=name) for dish, name in zip(made, ("stew", "salad"))]), canned, fresh


@pytest.mark.parametrize("deduct, taken", [(True, "50"), (False, "0")])
def test_a_review_tells_two_foods_of_one_name_apart(platform, deduct, taken):
    client = platform.register()
    session, canned, fresh = tomatoes(client)
    shown = review(client, session)
    assert [(each["food"], each["food_id"], each["available"]) for name in ("stew", "salad") for each in lines(shown, name)] == [
        ("Tomatoes", canned, "60"), ("Tomatoes", fresh, "50")]
    record = recorded(client, session, shown, deduct=deduct, edits=[change(shown, 0, "stew", skip=True)])
    # What the stew leaves is another food, so the salad gets no more.
    assert (told(record, "stew"), told(record, "salad")) == ([("Tomatoes", "50", "0")], [("Tomatoes", "80", taken)])
    # A record says the food only in what was taken, also in the saved reply and what was observed.
    assert not any("food_id" in each for name in ("stew", "salad") for each in lines(record, name))
    for kept, in rows(platform, "SELECT result FROM meal_cook_records"):
        assert not any("food_id" in each for scope in json.loads(kept)["scopes"] for each in scope["lines"])
    seen = [json.loads(each["result"]) for name, each in events(platform) if name.startswith("cook.consume:")]
    assert len(seen) == 2 and not any("food_id" in each for each in seen)


def merge(platform, source, target):
    with sqlite3.connect(platform.path) as db:
        household, = db.execute("SELECT household_id FROM foods WHERE id = ?", (source,)).fetchone()
        db.execute("INSERT INTO food_redirects(household_id,source_id,target_id,version) VALUES (?,?,?,1)", (household, source, target))


def test_a_review_names_the_food_that_stands_for_a_merged_one(platform):
    client = platform.register()
    session, canned, fresh = tomatoes(client)
    merge(platform, canned, fresh)
    shown = review(client, session)
    assert [each["food_id"] for name in ("stew", "salad") for each in lines(shown, name)] == [fresh, fresh]


@pytest.mark.parametrize("mode", ["untracked", "always"])
def test_a_merge_that_moves_no_stock_keeps_the_review(platform, mode):
    client = platform.register()
    canned, fresh = (food(client, "Tomatoes", form, form=form)["id"] for form in ("canned", "fresh"))
    for each in (canned, fresh):
        track(client, each, mode)
    made = cook(client, "Stew", line("50 g tomatoes", choice("tomatoes", canned, "50")))
    session = cook_session(client, [dish_of(made, id="dish")])
    shown = review(client, session)
    merge(platform, canned, fresh)
    recorded(client, session, shown)


def test_a_merge_that_moves_stock_needs_a_fresh_review(platform):
    client = platform.register()
    session, canned, fresh = tomatoes(client)
    shown = review(client, session)
    merge(platform, canned, fresh)
    refused(complete(client, session, shown), 409, "stock_changed")


def test_a_review_from_before_its_lines_named_a_food_still_counts(platform):
    client = platform.register()
    session, _ = toast(client)
    shown = review(client, session)
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE meal_cook_reviews SET review = json_remove(review, '$.scopes[0].lines[0].food_id')")
    recorded(client, session, shown)


def test_a_declined_estimate_is_skipped(platform):
    client = platform.register()
    session, made = toast(client, estimated=True)
    shown = review(client, session)
    only, = lines(shown)
    assert (only["available"], only["actual"], only["needs_approval"], only["reason"]) == (
        "100", "0", True, "Estimate not approved")
    recorded(client, session, shown, edits=[change(shown, accept_estimate=False)])
    assert balance(client) == [("100", True)]
    again = cook_session(client, [dish_of(made, id="dish")], "cook-second")
    shown = review(client, again, "second")
    record = recorded(client, again, shown, operation="accept", edits=[change(shown, accept_estimate=True)])
    assert (told(record), lines(record)[0]["estimate_accepted"]) == ([("Butter", "100", "100")], True)
    assert balance(client) == [("0", True)]


def test_accepting_one_estimate_still_takes_the_exact_lines(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    ranged = cook(client, "Range", line("40-60 g butter", {
        "food": "butter", "food_id": BUTTER, "amount": {"min": "40", "max": "60", "unit": "g"}}))
    exact = cook(client, "Exact", butter("50"))
    session = cook_session(client, [dish_of(ranged, id="range"), dish_of(exact, id="exact")])
    shown = review(client, session)
    assert (lines(shown, "range")[0]["needs_approval"], lines(shown, "exact")[0]["needs_approval"]) == (True, False)
    record = recorded(client, session, shown, edits=[change(shown, 0, "range", accept_estimate=True)])
    assert (told(record, "range"), told(record, "exact")) == ([("Butter", "60", "60")], [("Butter", "50", "50")])
    # What the range left is a guess from here on.
    assert (lines(record, "exact")[0]["estimated"], balance(client)) == (True, [("390", True)])


def test_an_emptied_estimate_asks_for_no_approval(platform):
    client = platform.register()
    red_food = stocked(client, "500", estimated=True)
    red = recipe(client, "red", {**plain_sauce(), "outputs": [
        {"id": "temp:red", "label": "Sauce", "food_id": red_food, "yield": {"amount": "400", "unit": "g"}}]})
    pasta = cook(client, "Pasta", components=[use(red, "200")])
    session = cook_session(client, [dish_of(pasta, id="dish")])
    count(client, red_food, "0", operation="empty", version=1, estimated=True)
    only, = lines(review(client, session))
    assert (only["needs_approval"], only["reason"]) == (False, "Current stock limited deduction")


NOT_USED = "Not enough stock that this line can use. It could not use other stock of this food"


def test_stock_a_line_cannot_use_is_not_called_none(platform):
    client = platform.register()
    session, _ = toast(client, stocked="300", state="frozen")
    count(client, BUTTER, "2", "package", operation="packs")
    count(client, BUTTER, "60", operation="loose")
    shown = review(client, session)
    only, = lines(shown)
    assert (only["available"], only["actual"], only["reason"]) == ("60", "60", NOT_USED)
    assert [(each["value"], each["unit"], each["state"], each["stale"]) for each in only["unused"]] == [
        ("300", "g", "frozen", False), ("2", "package", "", False)]
    kept, = lines(recorded(client, session, shown))
    assert (kept["actual"], kept["reason"], kept["unused"]) == ("60", NOT_USED, only["unused"])


def test_stock_waiting_for_a_count_is_not_called_none(platform):
    client = platform.register()
    session, _ = toast(client, stocked="500")
    recount(client, BUTTER)
    only, = lines(review(client, session))
    assert (only["available"], only["reason"]) == ("0", NOT_USED)
    assert [(each["value"], each["stale"]) for each in only["unused"]] == [("500", True)]


def test_lines_that_take_nothing_say_why(platform):
    client = platform.register()
    tracked = {name: prepared_food(client, name) for name in ("Parsley root", "Red sauce", "Rock salt", "Pink peppercorns", "Spring water")}
    for name in ("Parsley root", "Red sauce", "Rock salt", "Spring water"):
        count(client, tracked[name], "500")
    track(client, tracked["Spring water"], "always")
    track(client, tracked["Rock salt"], "untracked")
    presence(client, tracked["Pink peppercorns"], "available")
    red = recipe(client, "red", {**plain_sauce(), "outputs": [
        {"id": "temp:red", "label": "Sauce", "food_id": tracked["Red sauce"], "yield": {"amount": "400", "unit": "g"}}]})
    made = cook(client, "Stew",
                line("5 g parsley", choice("parsley root", tracked["Parsley root"], "5"), optional=True),
                line("5 g rock salt", choice("rock salt", tracked["Rock salt"], "5")),
                line("5 g peppercorns", choice("pink peppercorns", tracked["Pink peppercorns"], "5")),
                line("5 g spring water", choice("spring water", tracked["Spring water"], "5")),
                line("5 g saffron", choice("saffron", None, "5")),
                {"text": "Something nice"},
                components=[use(red, "600"), {"id": "temp:loose", "label": "Stock cubes", "amount": "2", "unit": "unit"}])
    parsley = made["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    dish = dish_of(made, id="dish", selections={parsley["id"]: {
        "choice_id": parsley["choices"][0]["id"], "included": False, "inclusion_explicit": True}})
    session = cook_session(client, [linked(dish, red, client, sourcing="buy")])
    shown = review(client, session)
    assert {each["original"]: each["reason"] for each in lines(shown) if each["actual"] == "0"} == {
        "Sauce": "Planned to be bought, so nothing is taken",
        "Stock cubes": "Its recipe could not be worked out, so nothing is taken",
        "5 g parsley": "Left out of this meal", "5 g rock salt": "Not tracked in stock",
        "5 g peppercorns": "Stock has no amount for this", "5 g spring water": "Always on hand, so nothing is taken",
        "5 g saffron": "Not matched to a food, so nothing is taken", "Something nice": "Not read, so nothing is taken"}
    assert [(each["kind"], each["requested"], each["actual"]) for each in lines(shown)][:2] == [
        ("prepared", "500", "500"), ("prepared", "100", "0")]
    recorded(client, session, shown)
    assert (balance(client, tracked["Parsley root"]), balance(client, tracked["Red sauce"])) == ([("500", False)], [("0", False)])


def scoped(shown):
    """Each dish or batch by title, as (kind, food, requested, actual) per line."""
    return {scope["title"] + (" batch" if scope["batch_id"] else ""): [
        (each["kind"], each["food"], each["requested"], each["actual"]) for each in scope["lines"]]
        for scope in shown["scopes"]}


def test_prepared_portions_belong_to_the_scope_that_uses_them(platform):
    client = platform.register()
    red_food = stocked(client, "50")
    tomatoes = prepared_food(client, "Tomatoes")
    count(client, tomatoes, "1000")
    red = cook(client, "Sauce", line("200 g tomatoes", choice("tomatoes", tomatoes, "200")), outputs=[
        {"id": "temp:red", "label": "Sauce", "food_id": red_food, "yield": {"amount": "400", "unit": "g"}}])
    pie = cook(client, "Pie", components=[use(red, "150")], outputs=[
        {"id": "temp:pie", "label": "Pie", "yield": {"amount": "1", "unit": "unit"}}])
    dinner = cook(client, "Dinner", components=[use(pie, "1", "unit")])
    session = cook_session(client, [dish_of(dinner, id="dish")])
    shown = review(client, session)
    # The pie uses 50 g of stored sauce, and its own sauce batch makes the other 100 g from 50 g tomatoes.
    assert scoped(shown) == {"Dinner": [], "Pie batch": [("prepared", "Red sauce", "50", "50")],
                             "Sauce batch": [("raw", "Tomatoes", "50", "50")]}
    record = recorded(client, session, shown)
    assert scoped(record) == scoped(shown)
    assert (balance(client, red_food), balance(client, tomatoes)) == ([("0", False)], [("950", False)])


def test_prepared_portions_come_before_lines(platform):
    client = platform.register()
    red, _, dishes = competing(client, "400")
    dip = cook(client, "Dip", line("60 g red sauce", choice("red sauce", red, "60")))
    session = cook_session(client, [dish_of(dip, id="Dip"), *dishes])
    shown = review(client, session)
    assert told(shown, "Dip") == [("Red sauce", "60", "50")] and lines(shown, "Dip")[0]["available"] == "50"
    assert [told(shown, name)[0] for name in ("Pasta", "Pizza")] == [
        ("Red sauce", "200", "200"), ("Red sauce", "150", "150")]
    recorded(client, session, shown)
    assert balance(client, red) == [("0", False)]


def test_each_use_keeps_its_share(platform):
    client = platform.register()
    red_food = stocked(client, "130")
    count(client, red_food, "1", "jar", basis="50 g")
    red = recipe(client, "red", {**plain_sauce(), "outputs": [
        {"id": "temp:red", "label": "Sauce", "food_id": red_food, "yield": {"amount": "400", "unit": "g"}}]})
    first, second = cook(client, "First", components=[use(red, "150")]), cook(client, "Second", components=[use(red, "30")])
    session = cook_session(client, [
        dish_of(first, id="First"), linked(dish_of(second, id="Second"), red, client, stock_amount="30")])
    shown = review(client, session)
    taken = {name: [(each["unit"], each["basis"], each["amount"]) for part in lines(shown, name) for each in part["changes"]]
             for name in ("First", "Second")}
    assert taken == {"First": [("g", "", "100"), ("jar", "50 g", "1")], "Second": [("g", "", "30")]}
    assert told(recorded(client, session, shown), "First") == [("Red sauce", "100", "100"), ("Red sauce", "50", "50")]
    assert sorted(balance(client, red_food)) == [("0", False), ("0", False)]


def test_required_lines_come_first_across_dishes(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    extra = cook(client, "Extra", {**butter("100"), "optional": True})
    needed = cook(client, "Needed", butter("100"))
    session = cook_session(client, [dish_of(extra, id="first"), dish_of(needed, id="second")])
    shown = review(client, session)
    assert (told(shown, "first"), told(shown, "second")) == ([("Butter", "100", "0")], [("Butter", "100", "100")])
    record = recorded(client, session, shown)
    assert (told(record, "first"), told(record, "second")) == (told(shown, "first"), told(shown, "second"))


@pytest.mark.parametrize("stale", [False, True])
def test_stock_counted_after_start_is_deducted(platform, stale):
    client = platform.register()
    session, _ = toast(client, stocked="10" if stale else None)
    version = 0
    if stale:
        recount(client, BUTTER)
        version, = [version for version, in rows(platform, "SELECT version FROM stock_balances")]
        assert told(review(client, session, "early")) == [("Butter", "100", "0")]
    count(client, BUTTER, "500", operation="bought", version=version)
    record = recorded(client, session, review(client, session))
    assert (told(record), balance(client)) == ([("Butter", "100", "100")], [("400", False)])


# Recording


def butter_and_oil(client):
    count(client, BUTTER, "100")
    oil(client, "300")
    fixed, flexible = cook(client, "Pastry", butter("100")), cook(client, "Potatoes", either("100"))
    saved = meal(client, [dish_of(fixed), dish_of(flexible)], multiplier="1")
    names = [dish["id"] for dish in saved["dishes"]]
    return cook_session(client, saved["dishes"], meal_id=saved["id"], version=saved["version"]), names, (fixed, flexible)


def test_the_butter_and_oil_dinner(platform):
    client = platform.register()
    session, (fixed, flexible), _ = butter_and_oil(client)
    shown = review(client, session)
    record = recorded(client, session, shown)
    assert told(record, fixed) == [("Butter", "100", "100")] and told(record, flexible) == [("Olive oil", "100", "100")]
    taken, = lines(record, fixed)[0]["changes"]
    assert (taken["before"], taken["after"], taken["amount"], taken["unit"]) == ("100", "0", "100", "g")
    assert (balance(client), balance(client, OIL)) == ([("0", False)], [("200", False)])
    facts = ("requested", "actual", "unit", "reason")
    amounts = ("before", "after", "amount", "unit")
    for scope in (fixed, flexible):
        assert [[each[name] for name in facts] + [change[name] for change in each["changes"] for name in amounts]
                for each in lines(record, scope)] == [
            [each[name] for name in facts] + [change[name] for change in each["changes"] for name in amounts]
            for each in lines(shown, scope)]
    # The record names the changes that the Stock screen lists.
    ids = [row[0] for row in rows(platform, "SELECT id FROM stock_changes WHERE action='remove' ORDER BY sequence")]
    assert ids == [change["id"] for scope in (fixed, flexible) for change in lines(record, scope)[0]["changes"]]


def test_history_groups_dishes_under_one_meal(platform):
    client = platform.register()
    red_food = stocked(client, "200")
    red = recipe(client, "red", {**plain_sauce(), "title": "Red sauce", "outputs": [
        {"id": "temp:red", "label": "Sauce", "food_id": red_food, "yield": {"amount": "400", "unit": "g"}}]})
    pasta, bread = cook(client, "Pasta", components=[use(red, "200")]), cook(client, "Bread", butter("5"))
    first = cook_session(client, [dish_of(bread, id="only")], "cook-bread")
    alone = recorded(client, first, review(client, first, "bread"), operation="bread-done")
    saved = meal(client, [dish_of(pasta), dish_of(bread)], name="Sunday", multiplier="1")
    session = cook_session(client, saved["dishes"], meal_id=saved["id"], version=saved["version"])
    record = recorded(client, session, review(client, session))
    archive(client, red)

    def listed(query=""):
        response = client.get(RECORDS + query)
        assert response.status_code == 200, response.text
        return response.json()["cook_records"]
    assert [entry["id"] for entry in listed()] == [record["id"], alone["id"]]
    assert listed()[0] == {"id": record["id"], "cook_session_id": session["id"], "created_at": record["created_at"],
                           "recorded_by": "alice", "meal_name": "Sunday", "deducted": True,
                           "dish_titles": ["Pasta", "Bread"], "batch_titles": [], "partial": False, "dishes": [
                               {"scope_id": scope["scope_id"], "recipe_id": made["id"], "title": scope["title"], "rating": None, "note": None}
                               for scope, made in zip(record["scopes"], (pasta, bread))]}
    assert [entry["id"] for entry in listed("?recipe_id=" + red["id"])] == [record["id"]]
    assert len(listed("?recipe_id=" + bread["id"])) == 2
    found = client.get(f"{RECORDS}/{record['id']}").json()
    assert scoped(found) == {"Pasta": [("prepared", "Red sauce", "200", "200")], "Bread": [("raw", "Butter", "5", "0")]}
    assert {"recipe_id": red["id"], "revision_id": red["revision_id"]} in found["pins"]


def test_replies_replay_after_later_changes(platform):
    client = platform.register()
    phone = platform.login()
    session, _ = toast(client, stocked="500")
    dropped = review(client, session, "dropped")
    shown = review(client, session)
    refused(ask_review(client, session, "dropped"), 410, "removed")
    assert dropped["id"] != shown["id"]
    count(client, BUTTER, "400", operation="recount", version=1)
    version = check(client, session["id"], 1, ("dish", "step", step_of(client, session))).json()["version"]
    assert review(phone, session) == shown
    fresh = review(client, session, "fresh", version)
    discard_success(lambda: complete(client, session, fresh, version=version))
    count(client, BUTTER, "900", operation="later", version=3)
    again = complete(phone, session, fresh, version=version)
    assert (again.status_code, again.json()["version"]) == (200, version + 1)
    assert told(again.json()["cook_record"]) == [("Butter", "100", "100")] and balance(client) == [("900", False)]
    assert again.json()["cook_record"] == client.get(RECORDS + "/" + again.json()["cook_record"]["id"]).json()


def step_of(client, session):
    return opened(client, session["id"])["snapshot"]["dishes"][0]["document"]["steps"][0]["id"]


def closed_writes(client, session, reviewed, timer, version):
    """Every write a cook session takes."""
    identity = session["id"]
    yield check(client, identity, version, ("dish", "step", step_of(client, session)), operation="w1")
    yield start_timer(client, identity, version, operation="w2")
    for index, action in enumerate(("pause", "resume", "cancel", "acknowledge")):
        yield on(client, identity, timer, action, version, f"w3-{index}")
    yield write(client, identity, "pause", version, "w4")
    yield write(client, identity, "resume", version, "w5")
    yield abandon(client, identity, version, "w6")
    yield ask_review(client, session, "w7", version)
    yield complete(client, session, reviewed, "w8", version)
    yield discard(client, session, reviewed)


@pytest.mark.parametrize("version", [1, 3])
def test_a_completed_cook_session_stays_closed(platform, version):
    client = platform.register()
    other = member(platform)
    session, _ = toast(client)
    timer = start_timer(client, session["id"], 1).json()["timer_id"]
    shown = review(client, session, version=2)
    recorded(client, session, shown, version=2)
    before = everything(platform)
    for response in closed_writes(other, session, shown, timer, version):
        detail = refused(response, 409, "already_closed")
        assert (detail["state"], detail["message"]) == ("completed", "This cook session was already recorded.")
    assert everything(platform) == before


def test_an_abandoned_cook_session_still_says_so(platform):
    client = platform.register()
    session, _ = toast(client)
    timer = start_timer(client, session["id"], 1).json()["timer_id"]
    shown = review(client, session, version=2)
    abandon(client, session["id"], 2)
    for response in closed_writes(client, session, shown, timer, 3):
        detail = refused(response, 409, "already_closed")
        assert (detail["state"], detail["message"]) == ("abandoned", "This cook session was abandoned.")


def test_two_meals_race_for_the_last_butter(platform):
    client, other = platform.register(), member(platform)
    session, made = toast(client)
    second = cook_session(other, [dish_of(made, id="dish")], "cook-second")
    mine, theirs = review(client, session), review(other, second, "second")
    assert told(mine) == told(theirs) == [("Butter", "100", "100")]
    left, right = race_writes(platform.app.state.engine, lambda: complete(client, session, mine),
                              lambda: complete(other, second, theirs))
    assert sorted((left.status_code, right.status_code)) == [200, 409]
    assert balance(client) == [("0", False)]
    loser, cook_, lost = (other, second, right) if left.is_success else (client, session, left)
    refused(lost, 409, "stock_changed")
    assert opened(loser, cook_["id"])["state"] == "active"
    fresh = review(loser, cook_, "fresh")
    only, = lines(fresh)
    assert (only["requested"], only["available"], only["actual"]) == ("100", "0", "0")
    assert told(recorded(loser, cook_, fresh, operation="fresh-done")) == [("Butter", "100", "0")]
    assert balance(client) == [("0", False)]


@contextmanager
def failing(platform, table, when=""):
    with closing(sqlite3.connect(platform.path)) as db:
        db.execute(f"""CREATE TRIGGER fixture_failure AFTER INSERT ON {table} {when}
                       BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
        db.commit()
        try:
            yield
        finally:
            db.execute("DROP TRIGGER fixture_failure")
            db.commit()


@pytest.mark.parametrize("table, when", [
    ("stock_changes", "WHEN (SELECT COUNT(*) FROM stock_changes WHERE reason LIKE 'Cook %' AND reason != 'Cook review') = 2"),
    ("meal_cook_records", ""), ("meal_cook_scopes", ""),
    ("observations", "WHEN NEW.event_key='cook.complete'"), ("operations", "")])
def test_a_failure_after_the_first_deduction_leaves_nothing(platform, table, when):
    client = platform.register()
    session, _, _ = butter_and_oil(client)
    shown = review(client, session)
    before = everything(platform)
    with failing(platform, table, when), pytest.raises(Exception, match="fixture failure"):
        complete(client, session, shown)
    assert everything(platform) == before
    assert (opened(client, session["id"])["state"], pending(client, session)) == ("active", [shown])
    recorded(client, session, shown)
    assert (balance(client), balance(client, OIL)) == ([("0", False)], [("200", False)])
    assert rows(platform, "SELECT COUNT(*) FROM operations WHERE operation_id='complete'") == [(1,)]


def test_a_failed_review_leaves_nothing(platform):
    client = platform.register()
    session, _ = toast(client)
    review(client, session, "earlier")
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        ask_review(client, session)
    assert everything(platform) == before


def test_recording_without_deduction(platform):
    client = platform.register()
    session, _ = toast(client)
    shown = review(client, session)
    count(client, BUTTER, "30", operation="recount", version=1)
    first = complete(client, session, shown, deduct=False, edits=[change(shown, amount="90")])
    assert first.status_code == 200, first.text
    record = first.json()["cook_record"]
    assert (told(record), lines(record)[0]["reason"], record["deducted"]) == (
        [("Butter", "90", "0")], "Recorded without deduction", False)
    assert complete(client, session, shown, deduct=False, edits=[change(shown, amount="90")]).json() == first.json()
    assert (balance(client), len(client.get(RECORDS).json()["cook_records"])) == ([("30", False)], 1)


def test_recording_without_deduction_keeps_why_a_line_was_left_out(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    made = cook(client, "Toast", butter("10"), {"text": "Something nice"})
    session = cook_session(client, [dish_of(made, id="dish")])
    record = recorded(client, session, review(client, session), deduct=False)
    assert [each["reason"] for each in lines(record)] == ["Recorded without deduction", "Not read, so nothing is taken"]


def test_reviews_and_records_block_removal(platform):
    client = platform.register()
    red_food = stocked(client, "400")
    red = recipe(client, "red", {**plain_sauce(), "outputs": [
        {"id": "temp:red", "label": "Sauce", "food_id": red_food, "yield": {"amount": "400", "unit": "g"}}]})
    pasta = cook(client, "Pasta", components=[use(red, "200")])
    session = cook_session(client, [dish_of(pasta, id="dish")])
    # Stock covers the sauce, so nothing makes it. Its recipe is pinned all the same.
    archive(client, red)
    archive(client, pasta)
    shown = review(client, session)
    assert removal(client, red)["dependent_cook_review_count"] == removal(client, pasta)["dependent_cook_review_count"] == 1
    seen = removal(client, pasta)
    recorded(client, session, shown)
    refused(purge(client, pasta, seen["preview_digest"], "stale"), 409, "preview_changed")
    for made in (red, pasta):
        now = removal(client, made)
        assert "dependent_cook_review_count" not in now and "dependent_cook_session_count" not in now
        assert now["dependent_cook_record_count"] == 1
    assert removal(client, pasta)["blocked_reason"] == "Cook records retain this recipe and its revision"
    assert purge(client, pasta, removal(client, pasta)["preview_digest"], "blocked").status_code == 409
    assert client.get("/api/recipes/" + pasta["id"]).status_code == 200


def test_abandoning_drops_pending_reviews(platform):
    client = platform.register()
    session, made = toast(client)
    review(client, session)
    archive(client, made)
    stock = rows(platform, "SELECT * FROM stock_changes")
    abandon(client, session["id"], 1)
    refused(ask_review(client, session), 410, "removed")
    seen = removal(client, made)
    assert "dependent_cook_review_count" not in seen and seen["blocked_reason"] is None
    assert purge(client, made, seen["preview_digest"], "gone").status_code == 200
    assert rows(platform, "SELECT * FROM stock_changes") == stock
    assert rows(platform, "SELECT COUNT(*) FROM meal_cook_reviews") == [(0,)]


def test_the_household_shares_pending_reviews(platform):
    client, other = platform.register(), member(platform)
    session, _ = toast(client)
    first = review(client, session, "first")
    theirs = review(other, session)
    assert (theirs["reviewed_by"], pending(other, session)) == ("mia", [theirs, first])
    second = review(client, session, "second")
    assert pending(client, session) == [second, theirs]
    assert discard(client, session, theirs).json() == discard(client, session, theirs).json() == {"cancelled": True}
    refused(ask_review(other, session), 410, "removed")
    refused(complete(other, session, theirs), 404, "not_found")
    assert told(recorded(other, session, second)) == [("Butter", "100", "100")]


def test_two_keys_race_one_cook_session(platform):
    client, other = platform.register(), member(platform)
    session, _ = toast(client, stocked="500")
    mine, theirs = review(client, session), review(other, session)
    left, right = race_writes(platform.app.state.engine, lambda: complete(client, session, mine, "mine"),
                              lambda: complete(other, session, theirs, "theirs"))
    assert sorted((left.status_code, right.status_code)) == [200, 409]
    refused(right if left.is_success else left, 409, "already_closed")
    assert (balance(client), len(client.get(RECORDS).json()["cook_records"])) == ([("400", False)], 1)


def test_two_devices_complete_once(platform):
    client = platform.register()
    phone = platform.login()
    session, _ = toast(client, stocked="500")
    shown = review(client, session)
    left, right = race_writes(platform.app.state.engine, lambda: complete(client, session, shown),
                              lambda: complete(phone, session, shown))
    assert left.status_code == right.status_code == 200 and left.json() == right.json()
    assert balance(client) == [("400", False)]
    assert len(events(platform)) == 2


def test_completing_closes_timers_and_stays_readable(kitchen, noon):
    client = kitchen.register()
    session, _ = toast(client)
    line_id = step_of(client, session)
    check(client, session["id"], 1, ("dish", "step", line_id))
    for index, seconds in enumerate((60, 6000, 600)):
        timer = start_timer(client, session["id"], 2 + index, seconds=seconds).json()["timer_id"]
    on(client, session["id"], timer, "pause", 5)
    noon.advance(120)
    assert [each["status"] for each in opened(client, session["id"])["timers"]] == ["overdue", "running", "paused"]
    done = complete(client, session, review(client, session, version=6), version=6).json()
    assert (done["timers"], done["version"]) == ([], 7)
    found = opened(client, session["id"])
    assert (found["state"], found["timers"], found["cook_record_id"]) == ("completed", [], done["cook_record"]["id"])
    assert found["checks"] == as_checks(("dish", "step", line_id))
    assert client.get(URL).json()["cook_sessions"] == []


# Shared rules


def test_meal_records_stay_in_their_household(platform):
    client, bob = platform.register(), platform.register("bob")
    session, made = toast(client)
    shown = review(client, session)
    second = cook_session(client, [dish_of(made, id="dish")], "cook-second")
    refused(complete(client, second, shown), 404, "not_found")

    def every(caller, reviewed, record_id):
        yield ask_review(caller, session, "theirs")
        yield caller.get(f"{URL}/{session['id']}/cook-reviews")
        yield complete(caller, session, reviewed, "theirs")
        yield discard(caller, session, reviewed)
        yield caller.get(f"{RECORDS}/{record_id}")
        yield caller.get(f"{RECORDS}?recipe_id={made['id']}")
    before = everything(platform)
    assert {response.status_code for response in every(platform.client(), shown, "none")} == {401}
    assert {response.status_code for response in every(bob, shown, "none")} == {404}
    assert platform.client().get(RECORDS).status_code == 401
    assert everything(platform) == before
    record = recorded(client, session, shown)
    assert {response.status_code for response in every(bob, shown, record["id"])} == {404}
    assert bob.get(RECORDS).json() == {"cook_records": []}


def test_invalid_edits_change_nothing(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    made = cook(client, "Toast", butter("100"), {"text": "Something nice"})
    session = cook_session(client, [dish_of(made, id="dish")])
    shown = review(client, session)
    fine = change(shown, amount="50")
    before = everything(platform)
    for edits in ([{**fine, "scope_id": "other"}], [{**fine, "line_id": "other"}], [fine, {**fine, "amount": "60"}],
                  [{**fine, "amount": "-1"}], [{**fine, "amount": "lots"}], [{**fine, "amount": "1/0"}],
                  [{**fine, "amount": "9" * 20}], [change(shown, 1, amount="5")], [change(shown, 1, skip=True)]):
        refused(complete(client, session, shown, edits=edits), 422, "invalid_request")
    assert everything(platform) == before
    record = recorded(client, session, shown, edits=[change(shown, 1, note="Used a pinch of salt")])
    assert lines(record)[1]["note"] == "Used a pinch of salt"


def test_an_amount_too_precise_for_stock_blocks_nothing(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    made = cook(client, "Toast", butter("1"), {**butter("20"), "text": "20 g more"})
    session = cook_session(client, [dish_of(made, "1/999999937", id="dish")], multiplier="1/999999893")
    shown = review(client, session)
    tiny = "1/999999830000006741"
    assert [(each["actual"], each["reason"]) for each in lines(shown)][0] == (tiny, "Deducted")
    recorded(client, session, shown, edits=[change(shown, amount="10")])
    assert balance(client) == [(str(90 - 20 * Fraction(tiny)), False)]


def test_each_line_is_observed_once(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    oil(client, "500")
    made = cook(client, "Toast", butter("10"), either("20"), butter("30"), butter("40"))
    twice = [dish_of(made, id=name, selections=picked(made, 1, 1)) for name in ("one", "two")]
    session = cook_session(client, twice)
    shown = review(client, session)
    edits = [change(shown, 2, "one", amount="25"), change(shown, 3, "one", amount="40.0")]
    for _ in range(2):
        recorded(client, session, shown, edits=edits)
    consumed = events(platform, "cook.consume")
    assert len(consumed) == len({key for key, _ in consumed}) == 8
    assert {(event["source"], event["revision"]) for _, event in consumed} == {(made["id"], made["revision_id"])}
    # The oil was chosen by hand in both dishes. An amount sent back unchanged is no decision.
    keys = {json.dumps([dish, lines(shown, dish)[index]["line_id"]], separators=(",", ":"))
            for dish, index in (("one", 1), ("two", 1), ("one", 2))}
    assert {key for key, event in consumed if event["choice"] == "deliberate"} == {"cook.consume:" + key for key in keys}
    assert len(events(platform, "cook.complete")) == 1


def test_recording_without_deduction_is_deliberate(platform):
    client = platform.register()
    session, _ = toast(client)
    recorded(client, session, review(client, session), deduct=False)
    assert [event["choice"] for _, event in events(platform)] == ["deliberate", "deliberate"]


def test_records_are_immutable(platform):
    client = platform.register()
    session, made = toast(client)
    shown = review(client, session)
    record = recorded(client, session, shown)
    pins = [{"recipe_id": made["id"], "revision_id": made["revision_id"]}]
    assert (shown["cook_session_id"], shown["pins"], record["cook_session_id"], record["pins"]) == (
        session["id"], pins, session["id"], pins)
    with closing(sqlite3.connect(platform.path)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        for table in ("meal_cook_records", "meal_cook_scopes"):
            with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                db.execute(f"DELETE FROM {table}")
            with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                db.execute(f"UPDATE {table} SET cook_session_id = cook_session_id")
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("DELETE FROM cook_sessions")


def test_meal_records_survive_restart_and_restore(tmp_path):
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path) as instance:
        client = instance.register()
        session, made = toast(client, stocked="500")
        record = recorded(client, session, review(client, session))
        waiting = cook_session(client, [dish_of(made, id="dish")], "cook-waiting")
        shown = review(client, waiting, "waiting")
        before = everything(instance)
    restore_backup(path, restored)
    for place in (path, restored):
        with installation(place) as instance:
            client = instance.login()
            assert client.get(f"{RECORDS}/{record['id']}").json() == record
            assert pending(client, waiting) == [shown]
            found = everything(instance)
            assert {name for name in before if before[name] != found[name]} <= {"sessions"}
            replayed = complete(client, session, {"id": "gone"}, deduct=False)
            refused(replayed, 409, "key_reused")


def test_single_recipe_recording_is_untouched(platform):
    client = platform.register()
    count(client, BUTTER, "300")
    made = cook(client, "Toast", butter("100"))
    url = f"/api/recipes/{made['id']}"
    plan = client.get(url + "/cooking-plan").json()
    choices = {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in plan["stock_check"]["rows"]}
    shown = client.post(url + "/cook-reviews", json={"operation_id": "review", "version": plan["version"],
                                                    "base_revision": made["revision_id"], "choices": choices})
    assert shown.status_code == 201, shown.text
    done = client.post("/api/cook-records", json={"operation_id": "cook", "review_id": shown.json()["id"], "retained": "Two jars"})
    assert done.status_code == 201, done.text
    assert set(done.json()) == {"id", "review_id", "recipe_id", "revision_id", "effects", "discrepancies", "retained",
                                "rating", "feedback", "plan"}
    assert client.get(url + "/cook-records").json()["cook_records"][0]["retained"] == "Two jars"
    assert client.get(RECORDS).json() == {"cook_records": []} and balance(client) == [("200", False)]


def test_a_dish_with_nothing_to_take_is_recorded(platform):
    client = platform.register()
    session = cook_session(client, [dish_of(recipe(client), id="dish")])
    record = recorded(client, session, review(client, session))
    assert (record["scopes"][0]["lines"], opened(client, session["id"])["state"]) == ([], "completed")
