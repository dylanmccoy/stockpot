"""Recording a single recipe takes the prepared stock that its plan took for linked recipes (E04C-G1)."""
from fractions import Fraction
import json

import pytest
from sqlalchemy import text

from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write,
                                     platform, race_writes, recipe, redirect)
from tests.test_platform_e04b import line, plan_url, rows, saved, use, view
from tests.test_platform_e04c import (chosen, count, direct, nested, prepared_food, presence, recount,
                                      sauce_of, stocked, track)
from tests.test_platform_e09a import events, review as review_meal, recorded as record_meal

LIMITED = "Current stock limited deduction"
FRESH = "Planned to use it from the Sauce batch, whose ingredients are not taken either"
BOUGHT = "Planned to be bought, so nothing is taken"
UNMADE = "Its recipe could not be worked out, so nothing is taken"
ALWAYS = "Always on hand, so nothing is taken"


def ask_review(client, made, operation="review"):
    plan = view(client, made)
    return client.post(f"/api/recipes/{made['id']}/cook-reviews", json={
        "operation_id": operation, "version": plan["version"], "base_revision": plan["revision_id"],
        "choices": {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in plan["stock_check"]["rows"]}})


def review(client, made, operation="review"):
    response = ask_review(client, made, operation)
    assert response.status_code == 201, response.text
    return response.json()


def ask_record(client, reviewed, operation="cook", **changes):
    return client.post("/api/cook-records", json={"operation_id": operation, "review_id": reviewed["id"], **changes})


def recorded(client, made):
    """The records of a recipe as they were made, without who and when."""
    listed = client.get(f"/api/recipes/{made['id']}/cook-records").json()["cook_records"]
    return [{name: value for name, value in each.items() if name not in ("created_at", "recorded_by")} for each in listed]


def record(client, reviewed, operation="cook", **changes):
    response = ask_record(client, reviewed, operation, **changes)
    assert response.status_code == 201, response.text
    return response.json()


def prepared(reviewed):
    return [row for row in reviewed["rows"] if row.get("prepared")]


def edit(reviewed, index=0, **changes):
    return {"requirement_id": reviewed["rows"][index]["requirement_id"], **changes}


def taken(cook):
    return [(effect["food"], effect["requested"], effect["actual"], effect["reason"]) for effect in cook["effects"]]


def untaken(reviewed):
    return [(entry["recipe"], entry["requested"], entry["reason"]) for entry in reviewed["not_taken"]]


def on_hand(client, food_id):
    """Every balance of one food, as its amount and unit."""
    response = client.get("/api/stock?view=all")
    assert response.status_code == 200, response.text
    return [(each["value"], each["unit"]) for food in response.json()["foods"] if food["id"] == food_id
            for each in food["balances"]]


def ledger(client, food_id):
    return client.get("/api/stock/history/" + food_id).json()["changes"]


def reading(text, food_id):
    """An ingredient line matched to a food."""
    found = line(text, "temp:line")
    found["interpretation"]["requirements"][0]["choices"][0]["food_id"] = food_id
    return found


def sauced(client, amount="250", need="120", ingredients=(), **balance):
    food_id = stocked(client, amount, **balance)
    red, dinner, uses = direct(client, food_id, (need,), ingredients=ingredients)
    return food_id, red, dinner, uses[0]


# The gap


def test_a_recorded_cook_takes_the_sauce_its_plan_took(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    saved(client, dinner, 0, [])
    reviewed = review(client, dinner)

    only, = reviewed["rows"]
    assert {name: only[name] for name in ("prepared", "recipe", "original", "food_id", "food", "unit", "requested",
                                          "default_skip", "estimated", "estimated_stock")} == {
        "prepared": True, "recipe": "Sauce", "original": "Use 120", "food_id": food_id, "food": "Red sauce",
        "unit": "g", "requested": "120", "default_skip": False, "estimated": False, "estimated_stock": False}
    assert reviewed["not_taken"] == [] and on_hand(client, food_id) == [("250", "g")]

    cook = record(client, reviewed)

    assert taken(cook) == [("Red sauce", "120", "120", "Deducted")]
    assert (cook["effects"][0]["prepared"], cook["effects"][0]["recipe"]) == (True, "Sauce")
    assert on_hand(client, food_id) == [("130", "g")]
    entry = ledger(client, food_id)[0]
    assert (entry["action"], entry["before_value"], entry["after_value"], entry["reason"]) == (
        "remove", "250", "130", "Cook " + cook["id"])
    undone = client.post("/api/stock/change", json={
        "operation_id": "undo", "food_id": food_id, "action": "reverse", "version": 2,
        "reverse_id": cook["effects"][0]["changes"][0]["id"], "reason": "Undo"})
    assert undone.status_code == 200, undone.text
    assert on_hand(client, food_id) == [("250", "g")]
    assert recorded(client, dinner) == [cook]


def test_the_cook_changes_skips_or_notes_a_portion(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    first, second, third = (review(client, dinner, name) for name in ("one", "two", "three"))
    less = record(client, first, "less", edits=[edit(first, amount="100", note="Kept some")])
    assert (taken(less), less["effects"][0]["note"]) == ([("Red sauce", "100", "100", "Deducted")], "Kept some")
    skipped = record(client, second, "skip", edits=[edit(second, skip=True)])
    assert taken(skipped) == [("Red sauce", "120", "0", "Skipped by the cook")]
    assert on_hand(client, food_id) == [("150", "g")]
    more = record(client, third, "more", edits=[edit(third, amount="200")])
    assert taken(more) == [("Red sauce", "200", "150", LIMITED)]


# The same food as an ingredient


@pytest.mark.parametrize("stock, need, wanted, explicit, expected", [
    # The portion first, then what is left. Together that is what the plan showed.
    ("150", "120", "100", None, [("120", "Deducted"), ("30", LIMITED)]),
    ("250", "120", "100", None, [("120", "Deducted"), ("100", "Deducted")]),
    # The plan keeps an explicit amount away from ingredient lines, also what its use does not need.
    ("150", "80", "100", "200", [("80", "Deducted"), ("0", LIMITED)]),
    ("250", "80", "100", "120", [("80", "Deducted"), ("100", "Deducted")]),
    ("200", "80", "100", "120", [("80", "Deducted"), ("80", LIMITED)]),
])
def test_a_food_that_is_also_an_ingredient_is_taken_once(platform, stock, need, wanted, explicit, expected):
    client = platform.register()
    food_id = stocked(client, stock)
    red, dinner, (path,) = direct(client, food_id, (need,), ingredients=[reading(wanted + " g red sauce", food_id)])
    plan = saved(client, dinner, 0, [chosen(path, red, stock_amount=explicit)] if explicit else [])
    reviewed = review(client, dinner)
    assert [bool(row.get("prepared")) for row in reviewed["rows"]] == [True, False]

    cook = record(client, reviewed)

    assert [(effect["actual"], effect["reason"]) for effect in cook["effects"]] == expected
    shown = Fraction(plan["uses"][0]["supply"]["stored"]) + Fraction(plan["stock_check"]["rows"][0]["allocated"])
    left, = on_hand(client, food_id)
    assert Fraction(stock) - Fraction(left[0]) == shown == sum(Fraction(actual) for actual, _ in expected)


def test_using_more_of_a_portion_uses_what_was_held_for_it(platform):
    client = platform.register()
    food_id = stocked(client, "200")
    red, dinner, (path,) = direct(client, food_id, ("80",), ingredients=[reading("100 g red sauce", food_id)])
    saved(client, dinner, 0, [chosen(path, red, stock_amount="120")])
    reviewed = review(client, dinner)
    cook = record(client, reviewed, edits=[edit(reviewed, amount="110")])
    # 10 g of the 40 g held is still held.
    assert [effect["actual"] for effect in cook["effects"]] == ["110", "80"]
    assert on_hand(client, food_id) == [("10", "g")]


# Where a portion comes from


def test_only_the_stored_part_of_a_portion_is_taken(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client, "80")
    reviewed = review(client, dinner)
    assert [row["requested"] for row in prepared(reviewed)] == ["80"]
    assert untaken(reviewed) == [("Sauce", "40", FRESH)]
    assert taken(record(client, reviewed)) == [("Red sauce", "80", "80", "Deducted")]
    assert on_hand(client, food_id) == [("0", "g")]


@pytest.mark.parametrize("stock, choice, portions, reasons, left", [
    ("80", {"sourcing": "buy"}, ["80"], [("Sauce", "40", BOUGHT)], "0"),
    ("250", {"sourcing": "buy", "stock_amount": "0"}, [], [("Sauce", "120", BOUGHT)], "250"),
    ("250", {"sourcing": "make_all"}, [], [("Sauce", "120", FRESH)], "250"),
    ("250", {"stock_amount": "50"}, ["50"], [("Sauce", "70", FRESH)], "200"),
    ("250", {"extra_amount": "30"}, ["120"], [], "130"),
])
def test_a_portion_from_elsewhere_takes_nothing_and_says_why(platform, stock, choice, portions, reasons, left):
    client = platform.register()
    food_id, red, dinner, path = sauced(client, stock)
    saved(client, dinner, 0, [chosen(path, red, **choice)])
    reviewed = review(client, dinner)
    assert ([row["requested"] for row in prepared(reviewed)], untaken(reviewed)) == (portions, reasons)
    record(client, reviewed)
    assert on_hand(client, food_id) == [(left, "g")]


@pytest.mark.parametrize("arrange, reason", [
    (lambda c, f: track(c, f, "always"), ALWAYS),
    (lambda c, f: track(c, f, "untracked"), FRESH),
    (lambda c, f: recount(c, f), FRESH),
    (lambda c, f: count(c, f, "0", version=1, operation="none"), FRESH),
    (lambda c, f: presence(c, f, "available"), FRESH),
])
def test_stock_without_a_usable_count_gives_nothing(platform, arrange, reason):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    arrange(client, food_id)
    before = on_hand(client, food_id)
    reviewed = review(client, dinner)
    assert (reviewed["rows"], untaken(reviewed)) == ([], [("Sauce", "120", reason)])
    assert record(client, reviewed)["effects"] == []
    assert on_hand(client, food_id) == before


@pytest.mark.parametrize("arrange", [lambda c, f: recount(c, f), lambda c, f: track(c, f, "always"),
                                     lambda c, f: track(c, f, "untracked"), lambda c, f: presence(c, f, "available")])
def test_stock_that_loses_its_count_after_the_review_gives_nothing(platform, arrange):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    reviewed = review(client, dinner)
    arrange(client, food_id)
    before = on_hand(client, food_id)
    assert record(client, reviewed)["effects"][0]["actual"] == "0"
    assert on_hand(client, food_id) == before


def test_a_batch_with_a_problem_still_takes_its_stored_part(platform):
    client = platform.register()
    food_id = stocked(client, "80")
    # 1 kg from a 0.5 g yield is more than 1000 batches.
    red, dinner, _ = direct(client, food_id, ("1000",), yield_={"amount": "0.5", "unit": "g"})
    assert view(client, dinner)["batches"][0]["problem"] == "scale_limit"
    reviewed = review(client, dinner)
    assert [row["requested"] for row in prepared(reviewed)] == ["80"]
    assert untaken(reviewed) == [("Sauce", "920", UNMADE)]
    record(client, reviewed)
    assert on_hand(client, food_id) == [("0", "g")]


def test_a_use_without_a_recipe_says_why(platform):
    client = platform.register()
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [
        {"id": "temp:loose", "label": "Stock cubes", "amount": "2", "unit": "unit"}]})
    reviewed = review(client, dinner)
    assert (reviewed["rows"], untaken(reviewed)) == ([], [("Stock cubes", "2", UNMADE)])


def test_ingredients_of_a_fresh_batch_are_still_not_taken(platform):
    client = platform.register()
    tomatoes = prepared_food(client, "Tomatoes")
    count(client, tomatoes, "500")
    document = sauce_of(None)
    document["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["food_id"] = tomatoes
    red = recipe(client, "sauce", document)
    dinner = recipe(client, "dinner", {"title": "Dinner", "components": [use(red, "200")]})
    reviewed = review(client, dinner)
    assert (reviewed["rows"], untaken(reviewed)) == ([], [("Sauce", "200", FRESH)])
    record(client, reviewed)
    assert on_hand(client, tomatoes) == [("500", "g")]


# Links, scale and units


def test_one_food_used_by_two_links(platform):
    client = platform.register()
    food_id = stocked(client, "150")
    _, dinner, _ = direct(client, food_id, ("120", "80"))
    reviewed = review(client, dinner)
    assert sum(Fraction(row["requested"]) for row in prepared(reviewed)) == 150
    assert len({row["requirement_id"] for row in reviewed["rows"]}) == 2
    assert sum(Fraction(entry["requested"]) for entry in reviewed["not_taken"]) == 50
    assert all(effect["reason"] == "Deducted" for effect in record(client, reviewed)["effects"])
    assert on_hand(client, food_id) == [("0", "g")]


def test_nested_links_take_from_one_balance(platform):
    client = platform.register()
    food_id = stocked(client, "250")
    _, _, _, dinner, _, _ = nested(client, food_id)
    reviewed = review(client, dinner)
    assert sorted((row["recipe"], row["original"], row["requested"]) for row in prepared(reviewed)) == [
        ("Bake › Sauce", "Bake sauce", "80"), ("Pie › Sauce", "Pie sauce", "120")]
    assert sorted(untaken(reviewed)) == [("Bake", "1", FRESH.replace("Sauce", "Bake")),
                                         ("Pie", "1", FRESH.replace("Sauce", "Pie"))]
    record(client, reviewed)
    assert on_hand(client, food_id) == [("50", "g")]


def test_a_stored_parent_leaves_its_parts_alone(platform):
    client = platform.register()
    pie_food = prepared_food(client, "Baked pie", operation="pie")
    count(client, pie_food, "2", "unit")
    food_id = stocked(client, "250")
    _, _, _, dinner, _, _ = nested(client, food_id, pie_food=pie_food)
    record(client, review(client, dinner))
    assert (on_hand(client, pie_food), on_hand(client, food_id)) == ([("1", "unit")], [("170", "g")])


def test_a_scaled_plan_takes_exact_fractions(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client, "250", "100")
    response = client.put(plan_url(dinner), json={
        "operation_id": "plan", "base_revision": dinner["revision_id"], "version": 0, "scale": "4/3",
        "checked": [], "component_choices": [], "selections": {}})
    assert response.status_code == 200, response.text
    cook = record(client, review(client, dinner))
    assert taken(cook) == [("Red sauce", "400/3", "400/3", "Deducted")]
    assert on_hand(client, food_id) == [("350/3", "g")]


def test_a_package_gives_part_of_itself(platform):
    client = platform.register()
    food_id = prepared_food(client)
    count(client, food_id, "2", "jar", basis="400 g")
    count(client, food_id, "50")
    _, dinner, _ = direct(client, food_id, ("120",))
    reviewed = review(client, dinner)
    assert [row["requested"] for row in prepared(reviewed)] == ["50", "70"]
    record(client, reviewed)
    assert sorted(on_hand(client, food_id)) == [("0", "g"), ("73/40", "jar")]


def test_an_amount_too_precise_for_stock_does_not_block_the_record(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client, "250", "1.000000001")
    response = client.put(plan_url(dinner), json={
        "operation_id": "plan", "base_revision": dinner["revision_id"], "version": 0, "scale": "1.00001",
        "checked": [], "component_choices": [], "selections": {}})
    assert response.status_code == 200, response.text
    reviewed = review(client, dinner)
    long = "100001000100001/100000000000000"
    assert taken(record(client, reviewed)) == [("Red sauce", long, long, "Deducted")]
    assert on_hand(client, food_id) == [(str(250 - Fraction(long)), "g")]


# Stock that changed, estimates and recording without deduction


def test_less_stock_than_reviewed_is_taken_and_reported(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    reviewed = review(client, dinner)
    count(client, food_id, "70", operation="eaten", version=1)
    assert taken(record(client, reviewed)) == [("Red sauce", "120", "70", LIMITED)]
    assert on_hand(client, food_id) == [("0", "g")]


def test_an_estimated_balance_needs_approval(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client, estimated=True)
    first, second, third = (review(client, dinner, name) for name in ("one", "two", "three"))
    assert (first["trusted_estimates"], first["rows"][0]["estimated_stock"]) == (False, True)
    refused = record(client, first, "refused")
    assert taken(refused) == [("Red sauce", "120", "0", "Current stock is estimated; approval required")]
    assert on_hand(client, food_id) == [("250", "g")]
    approved = record(client, second, "approved", edits=[edit(second, accept_estimate=True)])
    assert (approved["effects"][0]["actual"], approved["effects"][0]["changes"][0]["estimated"]) == ("120", True)
    # Once someone counts it, the portion itself is exact and needs no approval.
    count(client, food_id, "200", operation="counted", version=2)
    counted = record(client, third, "counted-cook")
    assert (taken(counted), counted["effects"][0]["changes"][0]["estimated"]) == (
        [("Red sauce", "120", "120", "Deducted")], False)


def test_recording_without_deduction_takes_no_prepared_stock(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    cook = record(client, review(client, dinner), deduct=False)
    assert taken(cook) == [("Red sauce", "120", "0", "Recorded without deduction")]
    assert on_hand(client, food_id) == [("250", "g")] and len(ledger(client, food_id)) == 2


# Retries, races, failures and households


def test_a_retry_deducts_once(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    reviewed = review(client, dinner)
    discard_success(lambda: ask_record(client, reviewed))
    again = record(client, reviewed)
    assert (on_hand(client, food_id), again["effects"][0]["actual"]) == ([("130", "g")], "120")
    assert ask_record(client, reviewed, "other").status_code == 409
    assert on_hand(client, food_id) == [("130", "g")]
    assert len(events(platform, "cook.consume")) == 1


def test_two_cooks_at_once_share_what_there_is(platform):
    client, phone = platform.register(), platform.login()
    food_id, _, dinner, _ = sauced(client, "200")
    first, second = review(client, dinner, "one"), review(client, dinner, "two")
    both = race_writes(platform.app.state.engine, lambda: record(client, first, "cook-one"),
                       lambda: record(phone, second, "cook-two"))
    assert sorted(cook["effects"][0]["actual"] for cook in both) == ["120", "80"]
    assert on_hand(client, food_id) == [("0", "g")]


def test_a_failure_midway_leaves_stock_alone(platform):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client)
    reviewed = review(client, dinner)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception):
        ask_record(client, reviewed)
    assert on_hand(client, food_id) == [("250", "g")] and len(ledger(client, food_id)) == 2
    record(client, reviewed)
    assert on_hand(client, food_id) == [("130", "g")]


def test_another_household_sees_and_takes_nothing(platform):
    client, bob = platform.register(), platform.register("bob")
    food_id, _, dinner, _ = sauced(client)
    reviewed = review(client, dinner)
    assert ask_record(bob, reviewed).status_code == 404
    assert bob.get(f"/api/recipes/{dinner['id']}/cook-reviews").status_code == 404
    assert on_hand(client, food_id) == [("250", "g")]
    record(client, reviewed)
    assert bob.get(f"/api/recipes/{dinner['id']}/cook-records").status_code == 404


# Older reviews, merged foods and what a cook teaches


def test_a_review_from_before_prepared_rows_records_as_it_did(platform):
    client = platform.register()
    food_id = stocked(client, "150")
    red, dinner, (path,) = direct(client, food_id, ("80",), ingredients=[reading("100 g red sauce", food_id)])
    saved(client, dinner, 0, [chosen(path, red, stock_amount="120")])
    reviewed = review(client, dinner)
    with platform.app.state.engine.begin() as connection:
        snapshot = json.loads(connection.execute(text("SELECT snapshot FROM cook_reviews")).scalar_one())
        old = snapshot["review"]
        old["rows"] = [row for row in old["rows"] if not row.get("prepared")]
        del old["not_taken"], old["expansion"]
        connection.execute(text("UPDATE cook_reviews SET snapshot=:s"), {"s": json.dumps(snapshot)})
    listed, = client.get(f"/api/recipes/{dinner['id']}/cook-reviews").json()["cook_reviews"]
    assert listed == old and listed["id"] == reviewed["id"]
    cook = record(client, listed)
    # The ingredient line takes all it asked for, as it did before.
    assert taken(cook) == [("Red sauce", "100", "100", "Deducted")] and "prepared" not in cook["effects"][0]
    assert on_hand(client, food_id) == [("50", "g")]
    assert recorded(client, dinner) == [cook]
    assert client.get(f"/api/cook-records/{cook['id']}/proposal").status_code == 200


def test_a_food_merged_since_the_review_gives_its_survivors_stock(platform):
    client = platform.register()
    old = stocked(client, "50")
    kept = prepared_food(client, "Kitchen sauce")
    count(client, kept, "200")
    red, dinner, (path,) = direct(client, old, ("50",), ingredients=[reading("300 g kitchen sauce", kept)])
    reviewed = review(client, dinner)
    assert [row["food_id"] for row in reviewed["rows"]] == [old, kept]
    household = rows(platform, "SELECT household_id FROM recipes LIMIT 1")[0][0]
    redirect(platform.app.state.engine, household, old, kept)
    cook = record(client, reviewed)
    assert taken(cook) == [("Red sauce", "50", "50", "Deducted"), ("Kitchen sauce", "300", "200", LIMITED)]
    assert on_hand(client, kept) == [("0", "g")]


def test_a_held_amount_follows_a_merge(platform):
    client = platform.register()
    old = stocked(client, "100")
    kept = prepared_food(client, "Kitchen sauce")
    count(client, kept, "200")
    red, dinner, (path,) = direct(client, old, ("60",), ingredients=[reading("300 g kitchen sauce", kept)])
    saved(client, dinner, 0, [chosen(path, red, stock_amount="90")])
    reviewed = review(client, dinner)
    household = rows(platform, "SELECT household_id FROM recipes LIMIT 1")[0][0]
    redirect(platform.app.state.engine, household, old, kept)
    assert [effect["actual"] for effect in record(client, reviewed)["effects"]] == ["60", "210"]
    assert on_hand(client, kept) == [("30", "g")]


@pytest.mark.parametrize("explicit, deduct, choice", [
    (None, True, "passive"), ("120", True, "deliberate"), (None, False, "deliberate")])
def test_a_portion_teaches_what_a_meals_portion_does(platform, explicit, deduct, choice):
    client = platform.register()
    food_id, red, dinner, path = sauced(client, "500")
    choices = [chosen(path, red, stock_amount=explicit)] if explicit else []
    plan = saved(client, dinner, 0, choices)
    record(client, review(client, dinner), "single", deduct=deduct)
    session = cook_session(client, [dish_of(dinner, id="dish", component_choices=plan["component_choices"])])
    record_meal(client, session, review_meal(client, session, "meal-review"), operation="meal", deduct=deduct)
    single, meal = (event for _, event in events(platform, "cook.consume"))
    fields = ("suggestion", "alternatives", "choice", "revision", "source")
    assert {name: single[name] for name in fields} == {name: meal[name] for name in fields}
    assert (single["suggestion"], single["alternatives"], single["choice"]) == (food_id, None, choice)


def test_a_portion_proposes_no_recipe_change(platform):
    client = platform.register()
    flour = reading("50 g wheat flour", "food:flour")
    _, _, dinner, _ = sauced(client, ingredients=[flour])
    reviewed = review(client, dinner)
    cook = record(client, reviewed, edits=[edit(reviewed, 0, proposed_text="Less sauce"),
                                           edit(reviewed, 1, proposed_text="40 g wheat flour")])
    proposal = client.get(f"/api/cook-records/{cook['id']}/proposal").json()
    assert [each["text"] for each in proposal["document"]["ingredients"]] == ["40 g wheat flour"]
    assert proposal["document"]["components"] == dinner["document"]["components"]
