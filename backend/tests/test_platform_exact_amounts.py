"""Ordinary conversions give long exact fractions. An amount the app worked out is used and can be sent back; a typed one is still checked.

Flour is counted as 1 lb, 1 US cup of it is 120 g and most cooks take 300 ml.
"""
from fractions import Fraction
from itertools import count as counter

from hypothesis import settings, strategies as st
from hypothesis.stateful import RuleBasedStateMachine, invariant, precondition, rule, run_state_machine_as_test
import pytest

from tests.platform_fixtures import (cook_session, dish_of, installation, measurement, platform, recipe,
                                     restore_backup, stock)
from tests.test_platform_cook_prepared import record, review, sauced
from tests.test_platform_cook_prepared import taken as effects
from tests.test_platform_e04b import use
from tests.test_platform_e04c import prepared_food
from tests.test_platform_e05b import choice, line
from tests.test_platform_e09a import change, lines, recorded
from tests.test_platform_e09a import review as review_meal
from tests.test_platform_e09b import part, split
from tests.test_platform_p13b1 import Kitchen as Foods

FLOUR = "food:flour"
CUP = Fraction("236.5882365")
POUND = Fraction("453.59237")
EACH = 300 * 120 / CUP
LEFT = str(POUND - 2 * EACH)
STOCK, GROCERY = "Enter a bounded nonnegative quantity", "Enter a positive bounded quantity"
TOO_PRECISE = "Too precise an amount for a stock record, so nothing is taken"
TYPED = ("1/1000000000001", "1000000000001", "1/0", "x")
keys = (f"exact-{number}" for number in counter())


def done(response):
    assert response.status_code < 300, response.text
    return response.json()


def why(response):
    return response.status_code, response.json()["detail"]["message"]


def made_with(client, *ingredients, **document):
    return recipe(client, next(keys), {"title": "Flatbread", "ingredients": list(ingredients), "steps": [{"text": "Cook."}], **document})


def flour(amount, unit="ml", food=FLOUR, name="wheat flour"):
    return line(f"{amount} {unit} flour", choice(name, food, amount, unit))


def pound(client, food=FLOUR, name="wheat flour"):
    stock(client, food, "1", "lb", next(keys))
    measurement(client, {"id": food, "name": name}, next(keys), convention="us_customary")


def saved(client, made):
    url = f"/api/recipes/{made['id']}/cooking-plan"
    plan = client.get(url).json()
    return done(client.put(url, json={
        "operation_id": next(keys), "base_revision": plan["revision_id"], "version": plan["version"], "scale": "1", "checked": [],
        "component_choices": [], "selections": {name: {**each, "measurement_context": "level"} for name, each in plan["selections"].items()}}))


def cooked(client, made, **changes):
    return effects(record(client, review(client, made, next(keys)), next(keys), **changes))


def session_of(client, made):
    asked = made["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    return cook_session(client, [dish_of(made, id="dish", selections={asked["id"]: {
        "choice_id": asked["choices"][0]["id"], "measurement_context": "level"}})], next(keys))


def held(client, food=FLOUR):
    # Listing every starter food takes ten times as long.
    listed = client.get("/api/stock", params={"view": "all", "q": "flour" if food == FLOUR else ""}).json()["foods"]
    only, = [each for shown in listed if shown["id"] == food for each in shown["balances"]]
    return only


def ask(client, action, amount=None, food=FLOUR, **changes):
    return client.post("/api/stock/change", json={
        "operation_id": next(keys), "food_id": food, "action": action, "version": held(client, food)["version"],
        "amount": amount, "unit": "g", "reason": "Kitchen", **changes})


def cooked_twice(client):
    """The flour after two cooks holds an exact amount that nobody could type."""
    pound(client)
    made = made_with(client, flour("300"))
    saved(client, made)
    for _ in range(2):
        assert cooked(client, made)[0][3] == "Deducted"
    assert held(client)["value"] == LEFT and Fraction(LEFT).denominator > 10**12
    return made


def shopping(client, made):
    plan = saved(client, made)
    return done(client.post(f"/api/recipes/{made['id']}/cooking-plan/groceries",
                            json={"operation_id": next(keys), "version": plan["version"]}))


def edited(client, listed, **changes):
    """Send the list back as it was shown, all lines checked, with these changes to its flour."""
    return client.put("/api/groceries/" + listed["id"], json={"operation_id": next(keys), "version": listed["version"], "lines": [
        {"id": each["id"], "selected": True, "package_size": None, "packages": None, "unit": each["unit"],
         "purchase_amount": each["purchase_amount"], **(changes if each["food_id"] == FLOUR else {})} for each in listed["lines"]]})


def receive(client, listed, amount):
    return client.post(f"/api/groceries/{listed['id']}/receive", json={
        "operation_id": next(keys), "version": listed["version"], "lines": [{"id": of_flour(listed)["id"], "amount": amount}]})


def of_flour(listed):
    only, = [each for each in listed["lines"] if each["food_id"] == FLOUR]
    return only


# Cooking


def test_a_recipe_can_be_cooked_until_nothing_is_left(platform):
    client = platform.register()
    made = cooked_twice(client)
    assert cooked(client, made) == [("Wheat flour", str(EACH), LEFT, "Current stock limited deduction")]
    assert held(client)["value"] == "0"
    assert cooked(client, made)[0][2] == "0"


def test_a_meal_can_be_cooked_until_nothing_is_left(platform):
    client = platform.register()
    pound(client)
    made, actual = made_with(client, flour("300")), []
    for _ in range(4):
        session = session_of(client, made)
        shown = review_meal(client, session, operation=next(keys))
        actual.append(lines(recorded(client, session, shown, operation=next(keys)))[0]["actual"])
    assert actual == [str(EACH), str(EACH), LEFT, "0"] and held(client)["value"] == "0"


def test_a_typed_cook_amount_is_still_checked(platform):
    client = platform.register()
    made = cooked_twice(client)
    reviewed, session = review(client, made, "single"), session_of(client, made)
    shown = review_meal(client, session, operation=next(keys))
    before = held(client)
    for typed in TYPED:
        assert why(client.post("/api/cook-records", json={"operation_id": next(keys), "review_id": reviewed["id"], "edits": [
            {"requirement_id": reviewed["rows"][0]["requirement_id"], "amount": typed}]})) == (422, STOCK)
        assert why(client.post(f"/api/cook-sessions/{session['id']}/complete", json={
            "operation_id": next(keys), "version": 1, "review_id": shown["id"], "deduct": True,
            "edits": [change(shown, amount=typed)]})) == (422, STOCK)
    assert held(client) == before


@pytest.mark.parametrize("sent_back", [False, True])
def test_the_rest_of_a_prepared_food_is_used(platform, sent_back):
    client = platform.register()
    food_id, _, dinner, _ = sauced(client, amount="1", unit="lb")
    measurement(client, {"id": food_id, "name": "Red sauce"}, next(keys), convention="us_customary")
    soup = made_with(client, flour("700", food=food_id, name="Red sauce"))
    saved(client, soup)
    cooked(client, soup)
    rest = held(client, food_id)["value"]
    assert 0 < Fraction(rest) < 120 and Fraction(rest).denominator > 10**12

    session = cook_session(client, [dish_of(dinner, id="dish")], next(keys))
    shown = review_meal(client, session, operation=next(keys))
    assert [(each["requested"], each["actual"]) for each in lines(shown) if each["available"]] == [(rest, rest)]
    if sent_back:
        recorded(client, session, shown, edits=[change(shown, amount=rest, note="All of it")])
    else:
        reviewed = review(client, dinner)
        only, = reviewed["rows"]
        assert (only["requested"], reviewed["not_taken"][0]["reason"][:10]) == (rest, "Planned to")
        cook = record(client, reviewed, edits=[{"requirement_id": only["requirement_id"], "amount": rest}])
        assert effects(cook) == [("Red sauce", rest, rest, "Deducted")]
    assert held(client, food_id)["value"] == "0"


# A recipe amount that is itself too precise, as when a batch is scaled from millilitres to pounds, takes nothing.
@pytest.mark.parametrize("yielded, unit, extra, reason, left", [
    ("500", "g", "200", "Current stock limited deduction", "0"), ("1", "lb", "1/2", TOO_PRECISE, LEFT)])
def test_a_batch_uses_up_a_long_balance_and_its_output_adds_up(platform, yielded, unit, extra, reason, left):
    """The dish uses millilitres of a dough that is made by weight."""
    client = platform.register()
    cooked_twice(client)
    dough = prepared_food(client, "Dough")
    measurement(client, {"id": dough, "name": "Dough"}, next(keys), convention="us_customary")
    batch = made_with(client, flour("500", "g"), outputs=[
        {"id": "temp:dough", "label": "Dough", "food_id": dough, "yield": {"amount": yielded, "unit": unit}}])
    pizza = made_with(client, components=[use(batch, "300", "ml")])
    path = [pizza["document"]["components"][0]["id"]]
    session = cook_session(client, [dish_of(pizza, id="dish", component_choices=[{
        "path": path, "revision_id": batch["revision_id"], "output_id": batch["document"]["outputs"][0]["id"],
        "measurement_context": "level", "extra_amount": extra}])], next(keys))
    shown = review_meal(client, session, operation=next(keys))
    scope, = [each["scope_id"] for each in shown["scopes"] if each["output"]]
    output, line_ = part(shown, scope)["output"], part(shown, scope)["lines"][0]
    made, used = Fraction(output["planned_amount"]), Fraction(output["needed_amount"])
    assert made > used and (used.denominator > 10**12) == (unit == "lb")
    assert line_["reason"] == reason

    body = split(scope, made=str(made), used=str(used), kept=str(made - used), credit={"food_id": dough})
    sent = {"operation_id": next(keys), "version": 1, "review_id": shown["id"], "deduct": True, "edits": []}
    url = f"/api/cook-sessions/{session['id']}/complete"
    for name in ("actual_amount", "used_amount", "retained_amount", "discarded_amount"):
        assert why(client.post(url, json={**sent, "outputs": [{**body, name: "1/1000000000001"}]})) == (422, STOCK)
    assert why(client.post(url, json={**sent, "outputs": [{**body, "discarded_amount": "1"}]}))[0] == 422
    done(client.post(url, json={**sent, "outputs": [body]}))
    assert held(client)["value"] == left
    assert Fraction(held(client, dough)["value"]) == (made - used) * (POUND if unit == "lb" else 1)


# Shopping


def test_a_grocery_list_is_saved_received_and_reversed_as_shown(platform):
    client = platform.register()
    pound(client)
    listed = shopping(client, made_with(client, flour("1000"), line("100 g butter", choice("butter", "food:butter", "100"))))
    short = of_flour(listed)["purchase_amount"]
    assert Fraction(short) == 1000 * 120 / CUP - POUND and Fraction(short).denominator > 10**12
    for typed in (*TYPED, "0"):
        assert why(edited(client, listed, purchase_amount=typed)) == (422, GROCERY)
        assert why(edited(client, listed, purchase_amount=None, package_size=typed)) == (422, GROCERY)
    kept = done(edited(client, listed))
    assert [each["purchase_amount"] for each in kept["lines"]] == [each["purchase_amount"] for each in listed["lines"]]

    for typed in TYPED:
        assert why(receive(client, kept, typed)) == (422, GROCERY)
    first = done(receive(client, kept, "20"))
    rest = of_flour(first)["outstanding_amount"]
    assert Fraction(rest) == Fraction(short) - 20 and Fraction(rest).denominator > 10**12
    # The whole purchase is more than what is still to come. A receipt clears the check mark.
    first = done(edited(client, first))
    assert why(receive(client, first, short)) == (422, GROCERY)
    last = done(receive(client, first, rest))
    assert not last["skipped"] and not of_flour(last)["outstanding"]
    assert Fraction(held(client)["value"]) == 1000 * 120 / CUP
    bought = client.get("/api/stock/history/" + FLOUR).json()["changes"][0]
    done(ask(client, "reverse", reverse_id=bought["id"]))
    assert Fraction(held(client)["value"]) == POUND + 20


def test_packages_too_large_for_stock_are_still_refused(platform):
    client = platform.register()
    pound(client)
    listed = done(edited(client, shopping(client, made_with(client, flour("1000"))),
                         purchase_amount=None, package_size="1000000000000", packages=2))
    assert why(receive(client, listed, None)) == (422, STOCK)


# The stock screen


def test_what_is_on_hand_can_be_removed_as_shown(platform):
    client = platform.register()
    cooked_twice(client)
    for action in ("add", "remove", "recalibrate"):
        for typed in (*TYPED, "", None):
            assert why(ask(client, action, typed)) == (422, STOCK), (action, typed)
            assert why(ask(client, action, typed, version=1)) == (422, STOCK), (action, typed)
        if action != "remove":
            assert why(ask(client, action, LEFT)) == (422, STOCK)
    # An amount that was on hand before is checked like any other.
    assert why(ask(client, "remove", str(POUND - EACH))) == (422, STOCK)
    assert ask(client, "remove", LEFT, version=1).json()["detail"]["code"] == "stock_changed"
    added = done(ask(client, "add", "1/3"))
    assert Fraction(added["value"]) == Fraction(LEFT) + Fraction(1, 3)
    assert done(ask(client, "reverse", reverse_id=added["id"]))["value"] == LEFT
    gone = done(ask(client, "remove", LEFT))
    assert gone["value"] == "0"
    assert done(ask(client, "reverse", reverse_id=gone["id"]))["value"] == LEFT
    assert done(ask(client, "recalibrate", "5"))["value"] == "5"


def test_a_long_amount_survives_a_merge_its_undo_and_a_cook_from_both_rows(platform):
    foods = Foods(platform)
    a, b = foods.named("Garden flour", "Market flour")
    pound(foods.client, a, "Garden flour")
    made = made_with(foods.client, flour("700", food=a, name="Garden flour"))
    saved(foods.client, made)
    cooked(foods.client, made)
    foods.stock(b, "150")
    long = held(foods.client, a)["value"]
    assert Fraction(long).denominator > 10**12
    merge = foods.merge(a, b)
    assert Fraction(foods.grams(b)) == Fraction(long) + 150
    foods.part(merge)
    assert (foods.grams(a), foods.grams(b)) == (long, "150")
    foods.merge(a, b)
    taken = cooked(foods.client, made)
    assert Fraction(taken[0][2]) == Fraction(long) + 150 and Fraction(foods.grams(b)) == 0


def test_a_restored_household_goes_on_with_the_same_amount(platform, tmp_path):
    cooked_twice(platform.register())
    restore_backup(platform.path, tmp_path / "restored.sqlite")
    with installation(tmp_path / "restored.sqlite") as instance:
        client = instance.login()
        assert held(client)["value"] == LEFT
        assert done(ask(client, "remove", LEFT))["value"] == "0"


# Many cooks, purchases and undos in a row


AMOUNTS = [("1", "lb"), ("5", "oz"), ("1/3", "lb"), ("3/4", "cup"), ("5/3", "cup"), ("300", "ml"), ("2", "tbsp"), ("7", "tsp")]
BOUGHT = [("1", "lb"), ("5", "oz"), ("1/3", "lb"), ("2.5", "oz")]
GRAMS = {"lb": POUND, "oz": POUND / 16, "ml": 120 / CUP, "cup": Fraction(120), "tbsp": Fraction(120, 16), "tsp": Fraction(120, 48)}


class FlourKept(RuleBasedStateMachine):
    """One new household and the flour it must have after each action, worked out without the app."""

    def __init__(self, platform):
        super().__init__()
        self.client, self.dishes = platform.register(next(keys)), {}
        pound(self.client)
        # What there was before the last change that moved something, or None once that is undone.
        self.has, self.before = POUND, Fraction()

    def now(self, has):
        if has != self.has:
            self.before, self.has = self.has, has

    def dish(self, amount):
        if amount not in self.dishes:
            self.dishes[amount] = made_with(self.client, flour(*amount))
            saved(self.client, self.dishes[amount])
        return self.dishes[amount], Fraction(amount[0]) * GRAMS[amount[1]]

    @precondition(lambda self: self.has)
    @rule(amount=st.sampled_from(AMOUNTS))
    def cook(self, amount):
        made, need = self.dish(amount)
        assert [Fraction(each[2]) for each in cooked(self.client, made)] == [min(self.has, need)]
        self.now(self.has - min(self.has, need))

    @precondition(lambda self: self.has)
    @rule(amount=st.sampled_from(AMOUNTS))
    def cook_a_meal(self, amount):
        made, need = self.dish(amount)
        session = session_of(self.client, made)
        shown = review_meal(self.client, session, operation=next(keys))
        only, = lines(recorded(self.client, session, shown, operation=next(keys)))
        assert Fraction(only["actual"]) == min(self.has, need)
        self.now(self.has - min(self.has, need))

    @precondition(lambda self: self.has < POUND)
    @rule(amount=st.sampled_from(AMOUNTS))
    def shop(self, amount):
        made, need = self.dish(amount)
        listed = shopping(self.client, made)
        assert [Fraction(each["purchase_amount"]) for each in listed["lines"]] == ([need - self.has] if need > self.has else [])
        if listed["lines"]:
            listed = done(edited(self.client, listed))
            assert not done(receive(self.client, listed, of_flour(listed)["outstanding_amount"]))["skipped"]
            self.now(need)

    @rule(amount=st.sampled_from(BOUGHT))
    def buy(self, amount):
        done(ask(self.client, "add", amount[0], unit=amount[1]))
        self.now(self.has + Fraction(amount[0]) * GRAMS[amount[1]])

    @precondition(lambda self: self.before is not None)
    @rule()
    def undo(self):
        """An undo protects what came before it, so the next one needs a new change."""
        latest = self.client.get("/api/stock/history/" + FLOUR).json()["changes"][0]
        done(ask(self.client, "reverse", reverse_id=latest["id"]))
        self.has, self.before = self.before, None

    @invariant()
    def every_gram_is_there(self):
        value = held(self.client)["value"]
        assert Fraction(value) == self.has >= 0
        assert len(value) <= 200


def test_cooking_shopping_and_undo_conserve_every_gram(platform):
    run_state_machine_as_test(lambda: FlourKept(platform), settings=settings(max_examples=10, stateful_step_count=14))


def test_every_action_conserves_every_gram_of_every_amount(platform):
    """Ten generated cases miss some of these."""
    kitchen = FlourKept(platform)

    def then(action, *amount):
        before = kitchen.has
        action(*amount)
        kitchen.every_gram_is_there()
        assert kitchen.has != before

    kitchen.shop(("1", "lb"))
    for action in (kitchen.cook, kitchen.cook_a_meal):
        then(action, ("1", "lb"))
        then(kitchen.undo)
    then(kitchen.cook, ("1", "lb"))
    then(kitchen.shop, ("1", "lb"))
    then(kitchen.undo)
    for nothing_left in (kitchen.cook, kitchen.cook_a_meal):
        nothing_left(("1", "lb"))
        kitchen.every_gram_is_there()
    for bought in BOUGHT:
        then(kitchen.buy, bought)
        then(kitchen.undo)
    for amount in AMOUNTS:
        then(kitchen.shop, amount)
        then(kitchen.cook, amount)
        then(kitchen.undo)
        then(kitchen.cook_a_meal, amount)
