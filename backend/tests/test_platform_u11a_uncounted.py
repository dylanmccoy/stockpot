"""U11A: prepared food that nobody can count may be there, so what making it takes is unsure and never missing (B09-G3)."""
import pytest

from tests.platform_fixtures import platform
from tests.test_platform_b09 import READY, around, eggs, judged, of, sauce, summary
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food, presence, quantity_mode, recount, track
from tests.test_platform_e05b import BUTTER, butter, recipe
from tests.test_platform_h08 import add, asked, chosen, flags, told

EGG = "food:egg"
UNSURE = ("unsure", [], 0, ["200 g butter"])
MISSING = ("missing", ["Butter"], 1, [])


def red_sauce(client):
    food_id = prepared_food(client, "Red sauce")
    return food_id, sauce(client, food_id, "Red sauce")


@pytest.mark.parametrize("arrange", [
    lambda c, f: track(c, f, "untracked"),
    lambda c, f: presence(c, f, "full"),
    lambda c, f: track(c, f, "presence"),
    lambda c, f: (count(c, f, "150"), recount(c, f)),
    lambda c, f: count(c, f, "150", state="frozen"),
    lambda c, f: count(c, f, "1", "jar"),
], ids=["untracked", "full", "never checked", "needs a count", "frozen", "another unit"])
def test_uncounted_prepared_food_makes_ingredients_unsure(platform, arrange):
    alice = platform.register()
    food_id, red = red_sauce(alice)
    pasta = around(alice, red, "Pasta")
    party = around(alice, pasta, "Party", "1", "unit")
    assert judged(of(alice, pasta)) == MISSING
    arrange(alice, food_id)
    assert [judged(of(alice, each)) for each in (pasta, party)] == [UNSURE, UNSURE]
    assert judged(summary(alice, pasta)) == UNSURE
    [item] = add(alice, pasta)
    assert told([item]) == [("Butter", "50", "g", "unsure", "added")] and flags(item) == (True, False)
    count(alice, BUTTER, "50")
    assert judged(of(alice, pasta)) == READY


@pytest.mark.parametrize("arrange", [
    lambda c, f: None,
    lambda c, f: (count(c, f, "10"), count(c, f, "0", operation="none left", version=1)),
    lambda c, f: presence(c, f, "out"),
], ids=["never counted", "counted as 0", "out"])
def test_prepared_food_that_is_gone_leaves_its_ingredients_missing(platform, arrange):
    alice = platform.register()
    food_id, red = red_sauce(alice)
    pasta = around(alice, red, "Pasta")
    arrange(alice, food_id)
    assert judged(of(alice, pasta)) == MISSING
    [item] = add(alice, pasta)
    assert told([item]) == [("Butter", "50", "g", "missing", "added")] and flags(item) == (False, False)


def test_a_sauce_without_a_food_changes_nothing(platform):
    alice = platform.register()
    assert judged(of(alice, around(alice, sauce(alice), "Pasta"))) == MISSING


@pytest.mark.parametrize("choices", [{"sourcing": "make_all"}, {"extra_amount": "100"}])
def test_what_has_to_be_made_anyway_is_missing(platform, choices):
    alice = platform.register()
    food_id, red = red_sauce(alice)
    pasta = around(alice, red, "Pasta")
    presence(alice, food_id, "full")
    [item] = add(alice, asked(pasta, component_choices=chosen(pasta, red, **choices)))
    assert (item["name"], item["status"]) == ("Butter", "missing")


def test_a_sauce_that_is_bought_is_missing_by_its_own_name(platform):
    alice = platform.register()
    food_id, red = red_sauce(alice)
    pasta = around(alice, red, "Pasta")
    count(alice, food_id, "40")
    shown = alice.get(f"/api/recipes/{pasta['id']}/cooking-plan").json()
    asking = {name: shown[name] for name in ("version", "scale", "checked", "selections")}
    reply = alice.post(f"/api/recipes/{pasta['id']}/cooking-plan/preview", json={
        "base_revision": shown["revision_id"], **asking, "component_choices": chosen(pasta, red, sourcing="buy")})
    assert reply.status_code == 200, reply.text
    said = reply.json()["summary"]
    path = [pasta["document"]["components"][0]["id"]]
    assert [(food["name"], food["lines"]) for food in said["missing"]] == [("Red sauce", [{"path": path, "ingredient_id": None}])]
    assert (said["status"], said["unsure"], said["food_count"]) == ("missing", [], 1)


def twice(client, red, other):
    """A dinner with two uses of one batch: 100 g of the sauce itself, and 100 g inside a pie of `other`'s kind."""
    return recipe(client, "Dinner", {"title": "Dinner", "components": [
        use(red, "100", identity="temp:one", label="Sauce"), use(other, "1", "unit", identity="temp:two", label="Pie")]})


def test_another_use_that_must_be_made_decides(platform):
    """The pie may be there as a whole. The sauce of the dinner itself is not."""
    alice = platform.register()
    red = sauce(alice)
    pie_food = prepared_food(alice, "Pie")
    pie = recipe(alice, "Pie", {"title": "Pie", "components": [use(red, "100")], "outputs": [
        {"label": "Pie", "food_id": pie_food, "yield": {"amount": "1", "unit": "unit"}}]})
    presence(alice, pie_food, "full")
    assert judged(of(alice, pie)) == MISSING
    assert judged(of(alice, twice(alice, red, pie))) == MISSING


def test_a_use_that_counted_stock_covers_decides_nothing(platform):
    alice = platform.register()
    red_food, red = red_sauce(alice)
    pie = around(alice, red, "Pie")
    dinner = twice(alice, red, pie)
    count(alice, red_food, "100")
    count(alice, red_food, "1", "jar")
    # The 100 g cover one of the two uses, and nobody knows what is in the jar.
    assert judged(of(alice, dinner)) == ("unsure", [], 1, ["200 g butter"])


def test_a_lack_of_its_own_stays_certain(platform):
    """Shopping has one item for both lines, and it is not in doubt."""
    alice = platform.register()
    food_id, red = red_sauce(alice)
    pasta = around(alice, red, "Pasta", "100", "g", butter("100"))
    presence(alice, food_id, "full")
    shown = judged(of(alice, pasta))
    assert shown[:2] == ("missing", ["Butter"])
    [item] = add(alice, pasta)
    assert told([item]) == [("Butter", "150", "g", "missing", "added")] and flags(item) == (False, False)


def test_other_ingredients_keep_their_answer(platform):
    alice = platform.register()
    food_id, red = red_sauce(alice)
    pasta = around(alice, red, "Pasta", "100", "g", eggs())
    presence(alice, food_id, "full")
    assert judged(of(alice, pasta)) == ("missing", ["Egg"], 1, ["200 g butter"])
    quantity_mode(alice, EGG)
    count(alice, EGG, "1", "unit")
    assert judged(of(alice, pasta)) == ("unsure", [], 1, ["200 g butter"])
