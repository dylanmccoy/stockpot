"""Foods: amounts too long to type in a cook and in a split, and what the list "Needs attention" holds.

Flour is counted as 3,000 ml or 1 lb, and 1 US cup of it is 120 g.
"""
from fractions import Fraction
import json
from pathlib import Path

from fastapi import HTTPException
from hypothesis import assume, given, strategies as st
import pytest
from sqlalchemy import event, text

from platform_app.draw_down import shares_of
from tests.platform_fixtures import as_saved, food, measurement, platform, recipe, stock
from tests.test_platform_e09a import change, lines, recorded
from tests.test_platform_e09a import review as review_meal
from tests.test_platform_exact_amounts import (CUP, EACH, FLOUR, POUND, STOCK, TYPED, cooked, done, flour, held, keys, made_with, pound,
                                               saved, session_of, why)
from tests.test_platform_cook_prepared import ask_record, edit, record, review, taken
from tests.test_platform_p13a1a import only
from tests.test_platform_p13b2 import Kitchen

# What the page makes of a line. `Foods.test.tsx` and `IngredientReview.test.tsx` read the same file.
FIRST_FOOD = json.loads((Path(__file__).parent / "fixtures" / "first_food.json").read_text(encoding="utf-8"))
TAKEN = "7154307927210367/8000000000000"
KEPT = "16845692072789633/8000000000000"


# A cook


def by_volume(client):
    """3,000 ml of flour and a flatbread that asks for 1 lb of it."""
    stock(client, FLOUR, "3000", "ml", next(keys))
    measurement(client, {"id": FLOUR, "name": "wheat flour"}, next(keys), convention="us_customary")
    made = made_with(client, flour("1", "lb"))
    saved(client, made)
    return made


def test_a_recipe_amount_can_be_long(platform):
    client = platform.register()
    made = by_volume(client)
    assert Fraction(TAKEN) == POUND / 120 * CUP and Fraction(TAKEN) + Fraction(KEPT) == 3000

    skipped = review(client, made, "skipped")
    assert only(taken(record(client, skipped, "skip", edits=[edit(skipped, skip=True)])))[1:3] == (TAKEN, "0")
    record(client, review(client, made, "left alone"), "leave", deduct=False)
    assert held(client)["value"] == "3000"

    reviewed = review(client, made, "taken")
    for typed in TYPED:
        assert why(ask_record(client, reviewed, next(keys), edits=[edit(reviewed, amount=typed)])) == (422, STOCK)
    first = record(client, reviewed, "take")
    assert taken(first) == [("Wheat flour", TAKEN, TAKEN, "Deducted")]
    assert record(client, reviewed, "take") == first
    assert held(client)["value"] == KEPT
    # The screen can send the amount back as it was shown.
    again = review(client, made, "again")
    assert only(taken(record(client, again, "sent back", edits=[edit(again, amount=TAKEN)])))[2] == TAKEN


def test_a_meal_takes_a_long_recipe_amount(platform):
    client = platform.register()
    session = session_of(client, by_volume(client))
    shown = review_meal(client, session, operation=next(keys))
    assert [(each["requested"], each["actual"], each["reason"]) for each in lines(shown)] == [(TAKEN, TAKEN, "Deducted")]
    record_ = recorded(client, session, shown, operation=next(keys), edits=[change(shown, amount=TAKEN)])
    assert only(lines(record_))["actual"] == TAKEN
    assert held(client)["value"] == KEPT


# A split


REST = "4754307927210367/15772549100000"


def long_balance(platform):
    """1 lb of one flour, merged into another. Then a cook takes 300 ml of it."""
    kitchen = Kitchen(platform)
    a, b = kitchen.named("Garden flour", "Market flour")
    pound(kitchen.client, a, "Garden flour")
    merge = kitchen.merge(a, b)
    made = made_with(kitchen.client, flour("300", food=a, name="Garden flour"))
    saved(kitchen.client, made)
    cooked(kitchen.client, made)
    assert Fraction(REST) == POUND - EACH and kitchen.grams(b) == REST
    return kitchen, merge, a, b


def test_a_long_balance_can_be_split(platform):
    kitchen, merge, a, b = long_balance(platform)
    before = kitchen.dump()
    shown = kitchen.asked(merge, kitchen.shares(merge, REST, "0"))
    assert shown["confirmable"] and kitchen.dump() == before
    left = "3177053017210367/15772549100000"
    offered, = [each["left"] for each in kitchen.asked(merge, {**kitchen.shares(merge), "shares": {b: "100"}})["questions"]]
    assert offered == left and Fraction(left) == Fraction(REST) - 100

    body = kitchen.split_body(merge, kitchen.shares(merge, left, "100"))
    first = done(kitchen.ask_split(merge, body))
    assert (kitchen.grams(a), kitchen.grams(b)) == (left, "100")
    assert done(kitchen.ask_split(merge, body)) == first


def test_all_of_a_long_balance_can_go_to_one_food(platform):
    kitchen, merge, a, b = long_balance(platform)
    kitchen.split(merge, kitchen.shares(merge, REST, "0"))
    assert (kitchen.grams(a), kitchen.grams(b)) == (REST, "0")


def test_only_the_rest_of_a_balance_can_be_long(platform):
    kitchen, merge, a, b = long_balance(platform)
    third = str(Fraction(REST) / 3)
    question = kitchen.shares(merge)["id"]
    before = kitchen.dump()
    for shares in ({a: third, b: str(Fraction(REST) - Fraction(third))}, {a: third}, {a: str(Fraction(REST) - 100), b: "50"},
                   *({a: typed, b: "0"} for typed in TYPED)):
        response = kitchen.client.post(f"/api/foods/merges/{merge['id']}/split/preview",
                                       json={"assignments": [{"id": question, "shares": shares}]})
        assert response.status_code == 422, shares
        kitchen.refused_split(merge, 422, "invalid_request", {"id": question, "shares": shares})
    assert kitchen.dump() == before


typed_shares = st.builds(Fraction, st.integers(0, 10**12), st.integers(1, 10**12))
# Nobody could type these: each has more than a trillion parts.
long_amounts = st.builds(Fraction, st.integers(1, 10**30), st.integers(10**12 + 1, 10**18)).filter(
    lambda amount: amount.denominator > 10**12)


@given(long_amounts, typed_shares, long_amounts)
def test_any_balance_is_shared_to_the_last_part(balance, typed, other):
    """All of it or the exact rest is accepted, whatever its length. Any other long share is refused."""
    assume(typed <= balance)
    for a, b in ((balance, Fraction()), (balance - typed, typed)):
        shared = shares_of(str(balance), {"a": str(a), "b": str(b)})
        assert (Fraction(shared["a"]), Fraction(shared["b"])) == (a, b)
        assert a + b == balance
    assume(other != balance - typed)
    with pytest.raises(HTTPException):
        shares_of(str(balance), {"a": str(other), "b": str(typed)})


# Needs attention


def listed(client):
    """The lines of each recipe that need attention, by its title."""
    found = done(client.get("/api/catalog/attention"))["recipes"]
    assert all(set(each) == {"id", "title", "lines"} for each in found)
    return {each["title"]: {line["text"]: line["foods"] for line in each["lines"]} for each in found}


def at(food, requirement=0, choice=0):
    return {"food": food, "requirement": requirement, "choice": choice}


def test_each_choice_without_a_food_is_listed(platform):
    client = platform.register()
    made = made_with(client, {"text": "1 tbsp zaatar"}, {"text": "1/2 cup amchur or zaatar"}, {"text": "2 eggs or 1 dragon fruit"},
                     {"text": "2 eggs"})
    # Egg was found when it was saved, and the other lines have no reading.
    assert [bool(each.get("interpretation")) for each in made["document"]["ingredients"]] == [False, False, True, True]
    assert listed(client) == {"Flatbread": {
        "1 tbsp zaatar": [at("zaatar")],
        "1/2 cup amchur or zaatar": [at("amchur"), at("zaatar", choice=1)],
        "2 eggs or 1 dragon fruit": [at("dragon fruit", choice=1)]}}


def test_reading_a_line_for_the_list_saves_nothing(platform):
    client = platform.register()
    made = made_with(client, {"text": "1 tbsp zaatar"}, {"text": "2 cups chopped emmer flour"})
    for words, foods in listed(client)["Flatbread"].items():
        read = done(client.post("/api/ingredients/interpret", json={"text": words}))
        assert [each["food"] for each in foods] == [choice["food"] for need in read["requirements"] for choice in need["choices"]]
    assert as_saved(done(client.get("/api/recipes/" + made["id"]))) == made


def test_lines_to_check_in_the_recipe_have_no_foods(platform):
    client = platform.register()
    made = made_with(client, {"text": "11/2 cups buttermilk"}, {"text": "1 tsp salt, or to taste"},
                     {"text": "1 tbsp zaatar", "unresolved": True}, {"text": "1 tbsp zaatar", "interpretation": done(
                         client.post("/api/ingredients/interpret", json={"text": "1 tbsp zaatar"}))})
    document = made["document"]
    document["ingredients"][3]["text"] = "1 tbsp sumac"
    done(client.put("/api/recipes/" + made["id"], json={
        "operation_id": next(keys), "base_revision": made["revision_id"], "document": document}))
    assert listed(client) == {"Flatbread": {
        "11/2 cups buttermilk": [], "1 tsp salt, or to taste": [], "1 tbsp zaatar": [], "1 tbsp sumac": []}}


def test_more_recipes_need_no_more_statements(platform):
    client = platform.register()

    def statements():
        seen = []

        def heard(connection, cursor, statement, *rest):
            seen.append(statement)

        event.listen(platform.app.state.engine, "before_cursor_execute", heard)
        assert listed(client)
        event.remove(platform.app.state.engine, "before_cursor_execute", heard)
        return len(seen)

    made_with(client, {"text": "1 tbsp zaatar"})
    one = statements()
    for _ in range(19):
        made_with(client, {"text": "1 cup emmer flour"})
    assert statements() == one


def test_the_list_is_the_households_own(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    made_with(alice, {"text": "1 tbsp zaatar"})
    archived = made_with(alice, {"text": "1 cup emmer flour"}, title="Pie")
    done(alice.post(f"/api/recipes/{archived['id']}/archive", json={
        "operation_id": next(keys), "base_revision": archived["revision_id"]}))
    assert set(listed(alice)) == {"Flatbread"} and listed(bob) == {}
    assert platform.client().get("/api/catalog/attention").status_code == 401


def test_a_food_for_one_line_changes_only_that_line(platform):
    """The save that the page sends, and its repeat after a lost reply."""
    client = platform.register()
    zaatar = food(client, "Zaatar")
    soup = made_with(client, {"text": "1 tbsp zaatar"}, {"text": "1 tsp zaatar"}, title="Soup")
    document = soup["document"]
    reading = done(client.post("/api/ingredients/interpret", json={"text": "1 tbsp zaatar"}))
    reading["requirements"][0]["choices"][0].update(food="Zaatar", food_id=zaatar["id"])
    document["ingredients"][0]["interpretation"] = reading
    sent = {"operation_id": next(keys), "base_revision": soup["revision_id"], "document": document}
    first = done(client.put("/api/recipes/" + soup["id"], json=sent))
    assert done(client.put("/api/recipes/" + soup["id"], json=sent)) == first
    after = done(client.get("/api/recipes/" + soup["id"]))
    assert after["number"] == 2 and after["document"]["ingredients"][1] == soup["document"]["ingredients"][1]
    assert listed(client) == {"Soup": {"1 tsp zaatar": [at("zaatar")]}}
    with platform.app.state.engine.connect() as connection:
        events = [json.loads(envelope) for envelope in connection.execute(text("SELECT envelope FROM observations")).scalars()]
    assert sum(each["action"] == "food.selected" for each in events) == 1


def test_a_first_food_keeps_what_the_line_says(platform):
    """Chosen under Foods or in the editor it saves the line that the recipe page saves, so its stock is known."""
    client, words = platform.register(), FIRST_FOOD["text"]
    beans = FIRST_FOOD["food"]["id"]
    stock(client, beans, "1000", "g", next(keys))
    read = done(client.post("/api/ingredients/interpret", json={"text": words}))
    parser = read.pop("parser_version")
    assert read == FIRST_FOOD["reading"]

    page, foods = (made_with(client, {"text": words}, title=title) for title in ("Page", "Foods"))
    body = {"operation_id": next(keys), "base_revision": page["revision_id"]}
    done(client.post(f"/api/recipes/{page['id']}/line-food", json={
        **body, "ingredient_id": page["document"]["ingredients"][0]["id"], "requirement": 0, "choice": 0, "food_id": beans}))
    document = foods["document"]
    document["ingredients"][0]["interpretation"] = {**FIRST_FOOD["saved"], "parser_version": parser}
    done(client.put("/api/recipes/" + foods["id"], json={
        "operation_id": next(keys), "base_revision": foods["revision_id"], "document": document}))

    def outcome(made):
        line = done(client.get("/api/recipes/" + made["id"]))["document"]["ingredients"][0]["interpretation"]
        choice = line["requirements"][0]["choices"][0]
        plan = done(client.get(f"/api/recipes/{made['id']}/cooking-plan"))
        return ({name: choice.get(name) for name in ("food", "food_id", "amount", "package", "preparation", "state")},
                [each["status"] for each in plan["stock_check"]["rows"]])

    assert outcome(foods) == outcome(page)
    choice, status = outcome(foods)
    assert (choice["package"]["value"], choice["preparation"], status) == ("15", ["drained and rinsed"], ["sufficient"])


# The address of a food


def test_a_merged_food_opens_as_the_one_that_was_kept(platform):
    kitchen = Kitchen(platform)
    a, b, c = kitchen.named("Garden flour", "Market flour", "Shop flour")

    def opened(identity):
        found = done(kitchen.client.get("/api/catalog/foods/" + identity))
        return found["id"], found["merged_from"]

    first = kitchen.merge(a, b)
    assert opened(a) == (b, {"id": a, "name": "Garden flour"}) and opened(b) == (b, None)
    kitchen.merge(b, c)
    assert opened(a) == (c, {"id": a, "name": "Garden flour"}) and opened(b) == (c, {"id": b, "name": "Market flour"})
    kitchen.part(only([each for each in kitchen.client.get(f"/api/foods/merges?food_id={c}").json()["merges"]
                       if each["source"]["id"] == b]))
    kitchen.part(first)
    assert opened(a) == (a, None) and opened(b) == (b, None)
    stranger = platform.register("stranger")
    assert [stranger.get("/api/catalog/foods/" + each).status_code for each in (a, "missing")] == [404, 404]
