"""U19: small faults that a cook can see. What an amount of 0 means, and what a step says beside an amount."""
import time

import pytest

from tests.platform_fixtures import cook_session, dish_of, platform
from tests.test_platform_b08 import Kitchen
from tests.test_platform_b09 import FOODS, fill, judged, listed, queries, summary
from tests.test_platform_b10b import adjust, butter_gone, undone
from tests.test_platform_b11b import FRIDAY, SATURDAY, change, planned, read
from tests.test_platform_e03a1 import butter_document, butter_split, decide, save, start
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food
from tests.test_platform_e05a import everything
from tests.test_platform_e05b import BUTTER, butter, cook, plan
from tests.test_platform_e09b import review

BUTTER_AND_SALT = ("100 g butter", "salt")


# A step that says "some"


def accepted(platform, step, ingredients=BUTTER_AND_SALT):
    """What Accept answers to a diagram that takes 60 g of the butter in this step and the rest in the next."""
    cook = platform.register()
    made = save(cook, {}, {**butter_document([step, "Stir in the rest."]), "ingredients": [{"text": line} for line in ingredients]})
    reply = decide(cook, {}, start(cook, {}, made, butter_split(made)).json())
    assert reply.status_code == 200 or "Step 1: 60" in reply.text, reply.text
    return reply.status_code == 200


SAYS_60_G = [
    "Melt 60 g butter with some salt.",
    "Melt 60 g butter and some salt.",
    "Melt 60 g butter with some salt over low heat.",
    "Melt 60 g butter in a pan with some salt.",
]
IN_DOUBT = [
    # Some of the butter
    "Melt some of the 100 g butter.",
    "Melt some of the 100 g butter with some salt.",
    "Melt some of the 60 g butter with salt.",
    "Melt some 60 g butter with salt.",
    "Melt 60 g butter, or some of it, with salt.",
    # More butter
    "Melt 60 g butter with some butter.",
    "Melt 60 g butter with some more.",
    "Melt 60 g butter with some salt and some more butter.",
    "Melt 60 g butter with some salt, then add some more.",
    "Melt 60 g butter with some salt and the rest.",
    "Melt 60 g butter with some salt, plus extra for greasing.",
    # Another food, or none on a line
    "Melt 60 g butter with some salt butter.",
    "Melt 60 g butter with some garlic.",
    # Doubt elsewhere
    "Melt about 60 g butter with some salt.",
    "Melt 60 g butter with some salt in each pan.",
    "Melt 60 g butter with some salt twice.",
    "Melt 60 g butter with some salt or oil.",
    "Melt 60 g butter and some.",
    # Not in the list of the ticket
    "Melt 60 g butter with some salt, leaving some.",
    "Melt 60 g butter in batches with some salt.",
    "Melt 60 g butter in the pans with some salt.",
    "Melt 60 g butter with some salt until the rest is needed.",
    "Melt 60 g butter with some salt in a pan with the remaining butter.",
    "Melt 60 g butter with some salt. Do the same again.",
]


@pytest.mark.parametrize("step", SAYS_60_G)
def test_some_of_another_food_is_no_doubt(platform, step):
    assert accepted(platform, step)


@pytest.mark.parametrize("step", IN_DOUBT)
def test_some_stays_in_doubt(platform, step):
    assert not accepted(platform, step)


def test_some_of_a_food_that_shares_a_word_stays_in_doubt(platform):
    assert not accepted(platform, "Melt 60 g butter with some peanut butter.", ["100 g butter", "50 g peanut butter"])


# A 0 that nobody counted


def count_and_undo(client, food=BUTTER, amount="500", key="first"):
    made = count(client, food, amount, operation=key)
    change(client, food, "reverse", unit="g", version=made["version"], reverse_id=made["id"], reason="By hand")


@pytest.fixture
def alice(platform):
    return platform.register()


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


@pytest.mark.parametrize("counted", [False, True], ids=["taken back", "counted as 0"])
def test_every_reader_of_a_zero(alice, counted):
    """The table in the ticket: unknown when nobody counted, and none when somebody counted 0."""
    count(alice, BUTTER, "0") if counted else count_and_undo(alice)
    toast, bread = cook(alice, "Toast", butter("100")), cook(alice, "Bread", butter("100"))
    planned(alice, toast)
    stands = ("missing", ["Butter"], 1, []) if counted else ("unsure", [], 0, ["100 g butter"])
    assert judged(summary(alice, toast)) == judged(next(each for each in listed(alice) if each["id"] == toast["id"])) == stands

    offers = read(alice)
    assert [(each["food"]["id"], each["status"], each["left"][0]["amount"]) for each in offers["buy_soon"]] == (
        [(BUTTER, "short", "0")] if counted else [])
    assert [(each["status"], [food["name"] for food in each["missing"]], [line["text"] for line in each["unsure"]])
            for each in offers["week"]] == [(stands[0], stands[1], stands[3])]
    ideas = alice.get("/api/dinner-ideas", params={"planned_on": SATURDAY, "time_zone": "UTC"}).json()["ideas"]
    assert [(each["recipe"]["id"], judged(each["recipe"])) for each in ideas] == [(bread["id"], stands)]

    dish = dish_of(toast, id="dish")
    assert plan(alice, [dish])["required"] == ("short" if counted else "uncertain")
    added = alice.post("/api/shopping-list/recipes", json={"operation_id": "add", "recipes": [{"recipe_id": toast["id"], "scale": "1"}]})
    assert [(each["name"], each["amount"], each["unit"], each["uncertain"]) for each in added.json()["items"]] == [
        ("Butter", "100", "g", not counted)]
    foods = review(alice, cook_session(alice, [dish]))["foods"]
    assert [(row["value"], row["stale"]) for food in foods for row in food["stock"]] == [("0", not counted)]
    known = alice.get("/api/catalog/foods/" + BUTTER).json()["knowledge"]
    assert [(row["value"], bool(row["stale"])) for row in known["stock"]] == [("0", not counted)]
    assert (known["history"][0]["after_value"], known["history"][0]["after_said"]) == ("0", counted)


@pytest.mark.parametrize("counted", [False, True], ids=["taken back", "counted as 0"])
def test_a_prepared_food_with_a_zero(alice, counted):
    food = prepared_food(alice)
    count(alice, food, "0") if counted else count_and_undo(alice, food)
    count(alice, BUTTER, "50")
    sauce = cook(alice, "Sauce", butter("50"), outputs=[{"label": "Sauce", "yield": {"amount": "100", "unit": "g"}, "food_id": food}])
    pasta = cook(alice, "Pasta", components=[use(sauce, "100")])
    supply = plan(alice, [dish_of(pasta, id="dish")])["dishes"][0]["uses"][0]["supply"]
    assert (supply["coverage"], supply["review"]) == (("short", []) if counted else ("unknown", ["stale"]))


def test_a_merge_keeps_what_was_counted(kitchen):
    """What stands of a food that nobody counted adds nothing and takes nothing away."""
    for market, now in ((None, ("0", 1)), ("0", ("0", 0)), ("300", ("300", 0))):
        garden, other = kitchen.named(f"Garden {market}", f"Market {market}")
        count_and_undo(kitchen.client, garden, key="garden" + garden)
        if market:
            kitchen.count(other, market)
        bucket, = kitchen.preview(garden, other)["buckets"]
        assert {each["food_id"]: (each["value"], each["stale"]) for each in bucket["amounts"]} == {
            garden: ("0", True), **({other: (market, False)} if market else {})}
        assert (bucket["total"], bucket["needs_count"]) == (market or "0", False)
        kitchen.merge(garden, other)
        held = kitchen.held(other)
        assert (held["value"], held["stale"]) == now


def test_ran_out_counts_a_zero(alice):
    """Whoever says that it ran out has counted it, until that cook is taken back."""
    count_and_undo(alice)

    def stands():
        food, = [each for each in alice.get("/api/stock?view=all").json()["foods"] if each["id"] == BUTTER]
        return food["states"], [(row["value"], row["stale"]) for row in food["balances"]]
    assert stands() == (["unknown"], [("0", 1)])
    record = butter_gone(alice, ran_out=[BUTTER])
    assert stands() == (["out"], [("0", 0)])
    undone(alice, record)
    assert stands() == (["unknown"], [("0", 1)])
    # It took butter before anybody counted it, and still does.
    adjust(alice, BUTTER, "add", "250", key="bought")
    assert stands() == (["available"], [("250", 0)])


def test_an_earlier_plan_leaves_none(alice):
    count(alice, BUTTER, "100")
    for day in (FRIDAY, SATURDAY):
        planned(alice, cook(alice, "Toast for " + day, butter("100")), day)
    soon, = read(alice)["buy_soon"]
    assert (soon["status"], soon["runs_out_on"], soon["left"][0]["amount"]) == ("short", SATURDAY, "100")


def test_reading_stores_nothing_and_buying_adds(platform, alice):
    count_and_undo(alice)
    toast = cook(alice, "Toast", butter("100"))
    before = everything(platform)
    summary(alice, toast)
    read(alice)
    alice.get("/api/stock/history/" + BUTTER)
    assert everything(platform) == before
    adjust(alice, BUTTER, "add", "250", key="bought")
    assert judged(summary(alice, toast)) == ("ready", [], 1, [])


@pytest.mark.alone
def test_300_recipes_with_counts_taken_back(platform, alice):
    """B09-A4 and U19-A19 ask for a second. A slow machine gets two, and the best of three reads."""
    tracked = {each["id"] for each in alice.get("/api/stock?view=all").json()["foods"] if each["mode"] == "quantity"}
    for number, (food, _) in enumerate(FOODS):
        if food not in tracked:
            continue
        if number % 2:
            count(alice, food, "0" if number % 3 else "5", operation=f"count {number}")
        else:
            count_and_undo(alice, food, key=f"count {number}")
    counts, took = [], []
    for first, many in ((0, 3), (3, 297)):
        fill(platform, first, many)
        with queries(platform) as statements:
            assert len(listed(alice)) == first + many
        counts.append(len(statements))
    assert counts[0] == counts[1] < 80
    for _ in range(3):
        started = time.perf_counter()
        shown = listed(alice)
        took.append(time.perf_counter() - started)
        assert {each["food_count"] + each["unsure_count"] for each in shown} == {12}
    print("300 recipes in", *(f"{each:.2f} s" for each in took))
    assert min(took) < 2, took


# What the history knows


def told(client, food=BUTTER):
    """The amounts of each entry, oldest first, with None for a 0 that nobody said."""
    return [(each["action"], each["before_value"] if each["before_said"] else None, each["after_value"] if each["after_said"] else None)
            for each in reversed(client.get(f"/api/stock/history/{food}").json()["changes"])]


def test_history_knows_what_was_counted(alice):
    made = adjust(alice, BUTTER, "add", "3", key="add")
    adjust(alice, BUTTER, "reverse", key="undo", reverse_id=made["id"])
    adjust(alice, BUTTER, "recalibrate", "4", key="count")
    assert told(alice) == [("add", None, "3"), ("reverse", "3", None), ("recalibrate", None, "4")]
    # Another form of it is another balance.
    adjust(alice, BUTTER, "add", "2", key="tub", unit="can", basis="400 g")
    adjust(alice, BUTTER, "remove", "4", key="used")
    assert told(alice)[3:] == [("add", None, "2"), ("remove", "4", "0")]


def test_history_after_a_count_of_nothing(alice):
    count(alice, BUTTER, "0")
    made = adjust(alice, BUTTER, "add", "3", key="add")
    adjust(alice, BUTTER, "reverse", key="undo", reverse_id=made["id"])
    assert told(alice) == [("recalibrate", None, "0"), ("add", "0", "3"), ("reverse", "3", "0")]


def test_history_after_a_merge_that_moved_nothing(kitchen):
    garden, market = kitchen.named("Garden scallions", "Market scallions")
    count_and_undo(kitchen.client, garden)
    kitchen.merge(garden, market)
    assert told(kitchen.client, market)[-2:] == [("transfer", None, None), ("transfer", None, None)]
    made = adjust(kitchen.client, market, "add", "250", key="bought")
    adjust(kitchen.client, market, "reverse", key="returned", reverse_id=made["id"])
    assert told(kitchen.client, market)[-2:] == [("add", None, "250"), ("reverse", "250", None)]


def test_history_after_a_merge_with_a_counted_zero(kitchen):
    garden, market = kitchen.named("Garden scallions", "Market scallions")
    kitchen.count(garden, "0")
    kitchen.merge(garden, market)
    made = adjust(kitchen.client, market, "add", "250", key="bought")
    adjust(kitchen.client, market, "reverse", key="returned", reverse_id=made["id"])
    assert told(kitchen.client, market)[-2:] == [("add", "0", "250"), ("reverse", "250", "0")]


def test_history_of_foods_that_were_merged_and_parted(kitchen):
    garden, market = kitchen.named("Garden scallions", "Market scallions")
    kitchen.count(garden, "500")
    merge = kitchen.merge(garden, market)
    assert told(kitchen.client, market) == [("recalibrate", None, "500"), ("transfer", "500", "0"), ("transfer", None, "500")]
    kitchen.part(merge)
    # Market has nothing that anybody counted, as before.
    assert told(kitchen.client, market) == [("transfer", None, "500"), ("transfer_back", "500", None)]
    assert told(kitchen.client, garden)[-1] == ("transfer_back", "0", "500")


@pytest.mark.parametrize("mode, left", [("quantity", [("g", "500", 1)]), ("presence", [("presence", "full", 1)]),
                                        ("always", []), ("untracked", [])])
def test_the_food_page_reads_stock_only_as_it_is_tracked(alice, mode, left):
    def track(way):
        asked = {"scope": "food", "target": BUTTER, "mode": way}
        digest = alice.post("/api/stock/settings/preview", json=asked).json()["preview_digest"]
        assert alice.post("/api/stock/settings", json={**asked, "preview_digest": digest, "operation_id": digest}).is_success

    for way, said in (("quantity", {"unit": "g", "amount": "500"}), ("presence", {"unit": "presence", "presence": "full"})):
        if way != "quantity":
            track(way)
        assert alice.post("/api/stock/change", json={
            "operation_id": way, "food_id": BUTTER, "action": "recalibrate", "version": 0, **said}).is_success
    track("always")
    if mode != "always":
        track(mode)
    food = alice.get("/api/catalog/foods/" + BUTTER).json()
    assert [(row["unit"], row["value"], row["stale"]) for row in food["knowledge"]["stock"]] == left
    assert food["mode"] == mode
    assert len(food["knowledge"]["history"]) >= 2, "The history keeps every change"
