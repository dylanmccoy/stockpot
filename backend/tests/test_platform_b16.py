"""B16: the recipe list keeps what each recipe lacks, and every kept answer is the one that a fresh read gives.

`fresh` is the judge of that. It opens each recipe by itself, which keeps nothing and shares nothing with the list.
"""
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
import gc
import sqlite3
from threading import Event
import time
import tracemalloc

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError

from platform_app import kept_results, recipe_summaries
from platform_app.main import create_app
from tests.platform_fixtures import dish_of, fail_after_write, measurement, platform, temporary_platform
from tests.test_platform_b09 import FOODS, URL, eggs, fill, listed, sauce, summary, written
from tests.test_platform_cook_prepared import record, review
from tests.test_platform_e03b1 import purge
from tests.test_platform_e04b import edit, use
from tests.test_platform_e04c import count, quantity_mode, track
from tests.test_platform_e05a import archive
from tests.test_platform_e05b import BUTTER, butter, choice, cook, line, requirement
from tests.test_platform_e07a import member, usually
from tests.test_platform_e09a import RECORDS, recorded, review as review_meal
from tests.test_platform_h05 import done, draw, send as send_photo
from tests.test_platform_p13a2a import teach
from tests.test_platform_p13b2 import Kitchen as Splitting, kitchen, mia, pair
from tests.test_platform_p25 import historical_choice
from tests.test_platform_t01 import model_of
from tests import platform_fixtures as fixtures, test_platform_b09 as b09

LEMON, CREAM, HEAVY_CREAM, GARLIC = "food:lemon", "food:cream", "food:heavy-cream", "food:garlic"
FLOUR, WHEAT = "food:all-purpose-flour", "food:whole-wheat-flour"
SCALED = {"scale", "plan_version"}  # What one recipe says and the list does not.


def fresh(client):
    """The list as it is when every recipe is worked out from nothing."""
    recipes = client.get("/api/recipes").json()["recipes"]
    alone = [{name: value for name, value in summary(client, each).items() if name not in SCALED} for each in recipes]
    # Only one recipe says why something is unsure.
    return [{**each, "unsure": [{name: value for name, value in line.items() if name != "causes"} for line in each["unsure"]]} for each in alone]


@dataclass
class Library:
    """A household with two members and a recipe for each way that a result can depend on something."""

    alice: Splitting
    mia: Splitting
    path: object
    made: dict = field(default_factory=dict)
    foods: dict = field(default_factory=dict)
    merged: dict = field(default_factory=dict)

    @property
    def clients(self):
        return self.alice.client, self.mia.client

    def lists(self):
        return [{each["title"]: each for each in listed(client)} for client in self.clients]

    def rows(self):
        """Every row of every table."""
        with sqlite3.connect(self.path) as db:
            names = [name for name, in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")]
            return {name: sorted(map(repr, db.execute(f'SELECT * FROM "{name}"'))) for name in names}


@pytest.fixture
def library(platform, kitchen, mia, pair):
    client, (garden, market) = kitchen.client, pair
    found = Library(kitchen, mia, platform.path)
    rye = kitchen.food("Rye flour", "category:pantry")
    kitchen.track(rye, "quantity")
    found.foods = {"garden": garden, "market": market, "rye": rye}
    for food, amount in ((BUTTER, "600"), (garden, "100"), (rye, "500")):
        count(client, food, amount)
    count(client, LEMON, "1", "unit")
    made = found.made
    made["Lemon"] = written(client, "Lemon", "1 lemon, plus wedges for serving")
    made["Toast"] = cook(client, "Toast", butter("100"))
    made["Soup"] = kitchen.cook("Soup", (garden, "100"))
    made["Salad"] = kitchen.cook("Salad", (market, "100"))
    made["Sauce"] = sauce(client, None, "Sauce", butter("50"), line("50 g scallions", choice("Garden scallions", garden, "50")))
    made["Pasta"] = linking(client, "Pasta", made["Sauce"])
    made["Party"] = linking(client, "Party", made["Pasta"], "1", "unit")
    made["Bread"] = cook(client, "Bread", line("1 cup rye flour", choice("rye flour", rye, "1", "cup")), convention="metric")
    made["Dessert"] = cook(client, "Dessert", line("100 ml cream", choice("cream", CREAM, "100", "ml")))
    # Fried in lard, so that the ghee is enough for the last line too. A cook who leaves that out fries in ghee, and one food will do.
    ghee, lard = kitchen.named("Clear ghee", "Leaf lard", category="category:pantry")
    kitchen.stock(ghee, "110")
    kitchen.stock(lard, "100")
    made["Fritters"] = cook(client, "Fritters", line("10 g ghee", choice("Clear ghee", ghee, "10")),
                            line("100 g ghee or lard", choice("Clear ghee", ghee, "100"), choice("Leaf lard", lard, "100")),
                            {**line("50 g ghee", choice("Clear ghee", ghee, "50")), "optional": True})
    made["Plain"] = cook(client, "Plain", line("1 clove garlic", choice("garlic", GARLIC, "1", "clove")))
    return found


def linking(client, title, child, amount="100", unit="g"):
    return cook(client, title, components=[use(child, amount, unit)], outputs=[{"label": title, "yield": {"amount": "1", "unit": "unit"}}])


@dataclass(frozen=True)
class Change:
    """One kind of change, the tables it writes and the recipes whose answer it changes, for one member or for both."""

    make: Callable
    tables: str
    changes: str = ""
    before: Callable | None = None  # What has to be there first.
    only_alice: bool = False

    def __repr__(self):
        return self.make.__name__


CHANGES = []


def change(tables, changes="", **more):
    def add(make):
        CHANGES.append(Change(make, tables, changes, **more))
        return make
    return add


# Foods, their names and relationships


@change("foods", "Lemon")
def a_new_food_that_a_remark_names(library):
    library.alice.food("Wedges")


@change("food_aliases", "Lemon")
def an_alias_that_a_remark_names(library):
    library.alice.send(f"/catalog/foods/{GARLIC}/aliases", {"name": "Wedges"})


def an_unsure_remark(library):
    """Whether wedges are something else than the lemon."""
    written(library.alice.client, "Tart", "1 lemon, plus more wedges for serving")
    library.wedges = library.alice.food("Wedges")


@change("food_relations", "Tart", before=an_unsure_remark)
def a_relationship_that_a_remark_names(library):
    library.alice.relate(LEMON, library.wedges)


@change("food_relations", "Salad")
def a_relationship(library):
    library.alice.relate(library.foods["garden"], library.foods["market"])


def merge(library):
    library.merged = library.alice.merge(library.foods["garden"], library.foods["market"])


@change("food_redirects food_merges", "Salad")
def a_merge(library):
    merge(library)


@change("food_redirects", "Salad", before=merge)
def an_undo_of_a_merge(library):
    library.alice.part(library.merged)


@change("retired_relations food_redirects", before=a_relationship)
def a_merge_that_retires_a_relationship(library):
    merge(library)


def merge_and_buy(library):
    merge(library)
    library.alice.buy(library.foods["market"])
    measurement(library.alice.client, {"id": library.foods["market"], "name": "Market scallions"}, "later")


@change("food_split_routes stock_balances food_redirects", "Soup Sauce Pasta Party", before=merge_and_buy)
def a_split(library):
    library.alice.split(library.merged, library.alice.shares(library.merged, "0", "150"),
                        *library.alice.name_food(library.merged, library.foods["garden"], "evidence"))


# Stock


@change("stock_balances", "Soup Sauce Pasta Party")
def a_balance_that_runs_low(library):
    library.alice.change(library.foods["garden"], "remove", "90")


@change("stock_balances", "Salad")
def a_purchase_of_a_food_that_there_was_none_of(library):
    library.mia.buy(library.foods["market"], "200")


@change("stock_settings", "Toast Sauce Pasta Party")
def the_tracking_of_a_food(library):
    track(library.alice.client, BUTTER, "untracked")


@change("stock_settings", "Plain")
def the_tracking_of_a_category(library):
    library.alice.track("category:produce", "always", scope="category")


@change("stock_balances stock_settings", "Plain")
def food_by_a_word(library):
    library.alice.track(GARLIC, "presence")
    library.alice.present(GARLIC, "available")


@change("purchase_defaults")
def a_usual_package_size(library):
    library.alice.default(library.foods["garden"], "75")


def a_zero_that_nobody_counted(library):
    """Its only purchase is taken back, so the 0 that is left says nothing."""
    [cookies] = library.alice.named("Shortbread", category="category:pantry")
    assert library.alice.undo(cookies, library.alice.buy(cookies)["id"], 1).status_code == 200
    library.foods["cookies"] = cookies


@change("stock_balances stock_changes", "Snack", before=lambda library: (a_zero_that_nobody_counted(library), cook(
    library.alice.client, "Snack", line("10 g shortbread", choice("Shortbread", library.foods["cookies"], "10")))))
def a_zero_that_somebody_counts(library):
    count(library.alice.client, library.foods["cookies"], "0", version=2)


def a_cake(library, held="313"):
    """A recipe that a typical weight answers, and one that another food than it names answers."""
    count(library.alice.client, FLOUR, held)
    written(library.alice.client, "Cake", "2 cups all-purpose flour")
    written(library.alice.client, "Pancakes", "2 cups flour")


@change("stock_balances stock_changes", "Cake Pancakes", before=a_cake)
def a_balance_that_gets_too_close_to_a_typical_weight(library):
    library.alice.change(FLOUR, "remove", "1")


@change("measurement_evidence", "Cake Pancakes", before=lambda library: a_cake(library, "250"))
def a_measurement_for_every_recipe(library):
    """Of the food at home, which only satisfies the line of the pancakes."""
    measurement(library.alice.client, {"id": FLOUR, "name": "All-purpose flour"}, context="", to_amount={"value": "100", "unit": "g"})


def a_merged_flour(library):
    a_cake(library, "0")
    [library.foods["bag"]] = library.alice.named("Bag of flour", category="category:pantry")
    library.merged = library.alice.merge(FLOUR, library.foods["bag"])
    library.alice.buy(library.foods["bag"], "313")


@change("food_redirects food_merges", "Cake Pancakes", before=a_cake)
def a_merge_of_two_foods_with_other_weights(library):
    library.alice.merge(WHEAT, FLOUR)


@change("stock_balances food_redirects", "Cake Pancakes", before=a_merged_flour)
def a_split_of_a_food_with_a_typical_weight(library):
    library.alice.split(library.merged, library.alice.shares(library.merged, "0", "313"))


# Measurements


@change("measurement_evidence")
def a_measurement(library):
    library.merged = measurement(library.alice.client, {"id": library.foods["rye"], "name": "Rye flour"})


@change("measurement_evidence", before=a_measurement)
def a_corrected_measurement(library):
    measurement(library.alice.client, {"id": library.foods["rye"], "name": "Rye flour"}, "again",
                to_amount={"value": "600", "unit": "g"}, supersedes=library.merged["id"])


@change("measurement_evidence", "Bread")
def a_measurement_without_a_context(library):
    """A recipe as it is written names none, so this is the only kind that changes the list."""
    measurement(library.alice.client, {"id": library.foods["rye"], "name": "Rye flour"}, context="")


@change("measurement_preferences")
def an_accounting_unit(library):
    library.alice.count_in(library.foods["garden"], "Garden scallions", "kg", basis="consumption")


@change("learning_state learning_disabled")
def trust_in_an_estimate(library):
    library.alice.send("/learning/control", {"capability": "measurement.estimate", "enabled": False})


# Recipes


@change("recipes revisions", "Toast")
def another_revision(library):
    edit(library.alice.client, library.made["Toast"], "more", lambda document: document.update(ingredients=[butter("5000")]))


@change("recipes revisions", "Sauce Pasta Party")
def a_linked_recipe_that_changed(library):
    made = edit(library.alice.client, library.made["Sauce"], "sauce", lambda document: document["ingredients"].append(eggs()))
    pasta = edit(library.alice.client, library.made["Pasta"], "pasta", lambda document: document["components"][0].update(
        revision_id=made["revision_id"]))
    edit(library.alice.client, library.made["Party"], "party", lambda document: document["components"][0].update(
        revision_id=pasta["revision_id"]))


@change("recipes revisions", "Sauce Pasta Party")
def a_linked_recipe_without_its_output_amount(library):
    edit(library.alice.client, library.made["Sauce"], "sauce", lambda document: document["outputs"][0].update({"yield": None}))


@change("recipes", "Sauce Pasta Party")
def a_linked_recipe_that_is_archived(library):
    archive(library.alice.client, library.made["Sauce"])


@change("recipes", "Sauce Pasta Party", before=lambda library: archive(library.alice.client, library.made["Sauce"]))
def a_linked_recipe_that_is_back(library):
    archive(library.alice.client, library.made["Sauce"], "unarchive")


@change("recipes revisions", "Plain")
def a_recipe_that_is_removed_for_good(library):
    archive(library.alice.client, library.made["Plain"])
    assert purge(library.alice.client, library.made["Plain"]["id"]).status_code == 200


@change("recipes revisions", "New")
def a_new_recipe(library):
    cook(library.alice.client, "New", butter("10"))


@change("recipe_pictures", "Toast")
def a_drawing(library):
    done(draw(library.alice.client, library.made["Toast"]))


@change("recipe_pictures", "Toast", before=a_drawing)
def a_photo(library):
    [shown] = [each for each in listed(library.alice.client) if each["title"] == "Toast"]
    done(send_photo(library.alice.client, library.made["Toast"], version=shown["picture"]["version"]))


def put_on(library, name, title):
    return ok(library.alice.client.post(f"/api/recipes/{library.made[title]['id']}/tags", json={"operation_id": f"{name} on {title}", "name": name}))["tags"]


@change("recipe_tags tagged_recipes", "Toast")
def a_new_tag(library):
    put_on(library, "Weeknight", "Toast")


@change("recipe_tags", "Toast", before=a_new_tag)
def a_tag_with_a_new_name(library):
    [tag] = ok(library.alice.client.get("/api/tags"))["tags"]
    ok(library.alice.client.patch(f"/api/tags/{tag['id']}", json={"operation_id": "rename", "version": tag["version"], "name": "Quick"}))


# Cooks


@change("cook_records", "Toast")
def a_cook(library):
    record(library.alice.client, review(library.alice.client, library.made["Toast"], "one"), "cook", rating=5, deduct=False)


def cook_together(library):
    session = fixtures.cook_session(library.alice.client, [dish_of(library.made["Toast"], id="dish")])
    library.merged = recorded(library.alice.client, session, review_meal(library.alice.client, session), deduct=False)


@change("cook_sessions meal_cook_records", "Toast")
def a_cook_of_a_meal(library):
    cook_together(library)


@change("meal_cook_undos", "Toast", before=cook_together)
def a_cook_that_is_taken_back(library):
    assert library.alice.client.post(f"{RECORDS}/{library.merged['id']}/undo", json={"operation_id": "undo"}).status_code == 200


# What a member prefers, and what learning adds


@change("learning_overrides", "Fritters", only_alice=True)
def an_optional_line_that_one_member_leaves_out(library):
    usually(library.alice.client, library.made["Fritters"], 2, "omit", "omit")


def prefer_heavy_cream(library):
    library.alice.prefer("food.choice", CREAM, HEAVY_CREAM)


@change("learning_overrides", "Dessert", only_alice=True)
def a_food_that_one_member_prefers(library):
    prefer_heavy_cream(library)


@change("learning_resets learning_overrides", "Dessert", before=prefer_heavy_cream, only_alice=True)
def a_preference_that_is_forgotten(library):
    library.alice.forget("food.choice", CREAM)


def choose_heavy_cream(library, times=3):
    for _ in range(times):
        historical_choice(library.path, "alice", library.made["Dessert"], HEAVY_CREAM, [CREAM, HEAVY_CREAM])


@change("observations learning_observation_order", "Dessert", only_alice=True)
def choices_that_teach(library):
    choose_heavy_cream(library)


@change("learning_disabled learning_state", "Dessert", before=choose_heavy_cream, only_alice=True)
def learning_that_is_switched_off(library):
    library.alice.send("/learning/control", {"capability": "food.choice", "enabled": False})


def activate_strict_rule(library):
    rule = library.alice.send("/learning/rules", {"capability": "food.choice", "rule": {"minimum_deliberate": 50}})
    run = library.alice.send("/learning/replay", {"capability": "food.choice", "version": rule["version"]})
    library.alice.send("/learning/activate", {"run_id": run["id"]})


@change("learning_rules learning_state", "Dessert", before=choose_heavy_cream, only_alice=True)
def another_learning_rule(library):
    activate_strict_rule(library)


@change("observations learning_observation_order learning_resets", "Dessert", before=choose_heavy_cream, only_alice=True)
def evidence_that_is_deleted(library):
    assert library.alice.send("/learning/delete", {"capability": "food.choice", "subject": CREAM})["deleted_count"] == 3


@change("food_categories stock_settings observations")
def a_category_that_is_tracked(library):
    own = library.alice.send("/catalog/categories", {"name": "Fresh things"})["id"]
    library.alice.track(own, "always", scope="category")


@pytest.mark.parametrize("change", CHANGES, ids=repr)
def test_a_kept_result_equals_a_fresh_one(library, change):
    """B16-A5. Both members read first, so there is something kept to be wrong."""
    if change.before:
        change.before(library)
    assert [listed(client) for client in library.clients] == [fresh(client) for client in library.clients]
    before, rows = library.lists(), library.rows()
    change.make(library)
    now = library.rows()
    assert [name for name in change.tables.split() if now[name] == rows[name]] == []
    assert [listed(client) for client in library.clients] == [fresh(client) for client in library.clients]
    after = library.lists()
    changed = [{title for title in old.keys() | new.keys() if old.get(title) != new.get(title)} for old, new in zip(before, after)]
    expected = set(change.changes.split())
    assert changed == [expected, set() if change.only_alice else expected]
    # Nothing is stored for it.
    assert library.rows() == now


def test_every_table_that_is_read_has_a_change(library):
    """B16-A6. A table that the list reads and no change above writes would be one that nobody compared."""
    choose_heavy_cream(library)
    activate_strict_rule(library)
    a_drawing(library)
    a_cook(library)
    a_merge(library)
    a_measurement(library)
    a_zero_that_nobody_counted(library)
    read = set()

    def note(action, table, *_):
        if action == sqlite3.SQLITE_READ and table:
            read.add(table)
        return sqlite3.SQLITE_OK

    def watch(connection, record, proxy):
        connection.set_authorizer(note)

    def leave(connection, record):
        connection.set_authorizer(None)
    engine = library.alice.engine
    event.listen(engine, "checkout", watch)
    event.listen(engine, "checkin", leave)
    try:
        listed(library.alice.client)
    finally:
        event.remove(engine, "checkout", watch)
        event.remove(engine, "checkin", leave)
    # Who asks is read by the sign-in and changes no recipe. The other names are of SQLite's own functions.
    read -= {"users", "sessions", "json_each", "sqlite_master", "sqlite_schema"}
    compared = {table for change in CHANGES for table in change.tables.split()}
    assert {"learning_rules", "stock_changes", "recipes"} <= read
    assert sorted(read - compared) == []


# Members, writes that fail and reads beside a write


@pytest.mark.parametrize("first", ["alice", "mia"])
def test_each_member_has_their_own_results(library, first):
    """B16-A7. Each leaves out another optional line and prefers another food. Whoever reads first teaches the other nothing."""
    an_optional_line_that_one_member_leaves_out(library)
    library.mia.prefer("food.choice", CREAM, HEAVY_CREAM)
    clients = library.clients if first == "alice" else library.clients[::-1]
    for _ in range(2):
        assert [listed(client) for client in clients] == [fresh(client) for client in clients]
    alices, mias = library.lists()
    assert {title for title in alices if alices[title] != mias[title]} == {"Fritters", "Dessert"}
    assert (alices["Fritters"]["food_count"], mias["Fritters"]["food_count"]) == (1, 2)
    # What one of them changes later changes nothing for the other.
    usually(library.mia.client, library.made["Fritters"], 2, "omit", "mia-omits")
    assert [listed(client) for client in clients] == [fresh(client) for client in clients]
    assert library.lists()[1]["Fritters"] == alices["Fritters"]


def test_a_write_that_fails_changes_no_result(library):
    """B16-A8. One write is refused, and one is rolled back after all its rows were written."""
    before, client = library.lists(), library.alice.client
    stale = client.post("/api/stock/change", json={"operation_id": "stale", "food_id": BUTTER, "action": "remove", "version": 7,
                                                   "amount": "600", "unit": "g", "reason": "Old page"})
    assert stale.status_code == 409
    with fail_after_write(library.alice.engine), pytest.raises(IntegrityError, match="fixture failure"):
        client.post("/api/stock/change", json={"operation_id": "lost", "food_id": BUTTER, "action": "remove", "version": 1,
                                               "amount": "600", "unit": "g", "reason": "Lost"})
    assert library.lists() == before == [{each["title"]: each for each in fresh(client)} for client in library.clients]


def test_a_read_beside_a_save_has_one_state(library, monkeypatch):
    """B16-A9. All the butter goes while half of the recipes are worked out. The reply is of before, and the next one of after."""
    client = library.alice.client
    before = fresh(client)
    check, seen = recipe_summaries.check, []

    def beside(*args):
        seen.append(args[3]["id"])
        if len(seen) == len(before) // 2:
            library.mia.change(BUTTER, "remove", "600")
        return check(*args)
    monkeypatch.setattr(recipe_summaries, "check", beside)
    assert listed(client) == before
    assert len(seen) == len(before)
    monkeypatch.undo()
    after = listed(client)
    assert after == fresh(client) != before
    assert judged_by_title(after)["Toast"] == ("missing", ["Butter"])


def judged_by_title(recipes):
    return {each["title"]: (each["status"], [food["name"] for food in each["missing"]]) for each in recipes}


def test_only_what_changed_is_worked_out_again(library, monkeypatch):
    """What this ticket is about. Without it every test above would hold for a list that keeps nothing."""
    client, check, seen = library.alice.client, recipe_summaries.check, []

    def counted(*args):
        seen.append(args[4]["title"])
        return check(*args)
    monkeypatch.setattr(recipe_summaries, "check", counted)
    listed(client)
    assert sorted(seen) == sorted(library.made)
    seen.clear()
    listed(client)
    ideas(client)
    offers(client)
    assert seen == []
    library.alice.change(library.foods["garden"], "remove", "90")
    listed(client)
    assert sorted(seen) == ["Party", "Pasta", "Sauce", "Soup"]


# Dinner ideas and shopping offers


def ideas(client):
    return ok(client.get("/api/dinner-ideas", params={"planned_on": "2026-12-28", "time_zone": "UTC"}))


def offers(client):
    return ok(client.get("/api/shopping-offers", params={"today": "2026-12-28", "time_zone": "UTC"}))


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("change", [a_balance_that_runs_low, a_merge, another_revision, an_optional_line_that_one_member_leaves_out, a_cook], ids=lambda each: each.__name__)
def test_ideas_and_offers_equal_fresh_ones(library, change):
    """B16-A10. A server that just started on the same file has kept nothing."""
    def asked(clients):
        return [(ideas(client), offers(client)) for client in clients]

    def just_started():
        with TestClient(create_app(library.path, "fixture-code")) as other:
            answers = []
            for client in library.clients:
                other.headers["Authorization"] = client.headers["Authorization"]
                answers += asked([other])
            return answers
    before = asked(library.clients)
    assert before == just_started()
    change(library)
    assert asked(library.clients) == just_started()
    assert (asked(library.clients)[0] != before[0]) == (change in (a_balance_that_runs_low, an_optional_line_that_one_member_leaves_out))


# The two replies


CARD = ["id", "revision_id", "title", "servings", "total_minutes", "picture", "drawing", "cooked_count", "last_cooked_at", "last_rating", "clean_plates_count", "tags"]


def cards(client):
    return ok(client.get("/api/recipe-cards"))["recipes"]


@pytest.mark.parametrize("cards_first", [True, False])
def test_cards_equal_the_summaries(library, cards_first):
    """B16-A16, before and after the results are kept, whichever is read first."""
    client = library.alice.client
    cook(client, "Tomato soup", butter("10"), servings=4, total_minutes=25)
    done(send_photo(client, library.made["Toast"]))
    a_cook(library)
    a_merge(library)
    archive(client, library.made["Lemon"])
    for _ in range(2):
        shown = [read(client) for read in ((cards, listed) if cards_first else (listed, cards))]
        found, summaries = shown if cards_first else shown[::-1]
        assert found == [{name: each[name] for name in CARD} for each in summaries]
        assert all([*each] == CARD for each in found)
        assert {each["title"] for each in found} == {*library.made, "Tomato soup"} - {"Lemon"}


def test_a_drawing_follows_the_name_of_its_food(library):
    """The food of the soup becomes tomatoes, and nothing else about the recipe changes."""
    client = library.alice.client
    before = {each["title"]: each["drawing"] for each in cards(client)}
    library.alice.merge(library.foods["garden"], library.alice.food("Tomatoes for soup"))
    after = {each["title"]: each["drawing"] for each in cards(client)}
    assert before["Soup"] != after["Soup"] and after["Soup"]["ingredients"] == ["tomato"]
    assert after == {each["title"]: each["drawing"] for each in fresh(client)}


def test_real_replies_fit_the_model_of_the_cards(library):
    client = library.alice.client
    done(send_photo(client, library.made["Toast"]))
    a_cook(library)
    reply = ok(client.get("/api/recipe-cards"))
    model_of(client.app, "GET", "/api/recipe-cards").validate_python(reply, strict=True, extra="forbid")
    assert reply["recipes"]


def test_an_empty_household_gets_empty_lists(platform):
    alice = platform.register()
    for _ in range(2):
        assert cards(alice) == listed(alice) == []


def test_replies_keep_their_fields(library):
    """B16-A17, with the order in which they are written."""
    client = library.alice.client
    for _ in range(2):
        for each in listed(client):
            assert [*each] == [*CARD, "status", "food_count", "missing_count", "unsure_count", "missing", "unsure"]
        titles = [each["id"] for each in listed(client)]
        assert titles == sorted(titles) == [each["id"] for each in client.get("/api/recipes").json()["recipes"]]
    missing = summary(client, library.made["Pasta"])
    assert [*missing] == [*CARD, "status", "food_count", "missing_count", "unsure_count", "missing", "unsure", "plan_version", "scale"]
    assert client.get(URL + "/nothing").status_code == 404


def test_cards_need_a_sign_in(library):
    """B16-S1, also when everything is kept."""
    listed(library.alice.client), cards(library.alice.client)
    with TestClient(library.alice.client.app) as nobody:
        assert [nobody.get(url).status_code for url in ("/api/recipe-cards", URL)] == [401, 401]


def test_households_share_no_results(platform, library):
    """B16-S2. Bob has a recipe and foods of the same names, and nothing in stock."""
    bob = Splitting(platform, "bob")
    before = [(listed(client), cards(client)) for client in library.clients]
    assert (listed(bob.client), cards(bob.client)) == ([], [])
    cook(bob.client, "Toast", butter("100"))
    count(bob.client, BUTTER, "0")
    bob.food("Wedges")
    assert judged_by_title(listed(bob.client)) == {"Toast": ("missing", ["Butter"])}
    assert [each["title"] for each in cards(bob.client)] == ["Toast"]
    assert [(listed(client), cards(client)) for client in library.clients] == before
    assert listed(bob.client) == fresh(bob.client)


# A start of the server


@pytest.fixture
def restarted(platform):
    """The same file in a server that just started, for each request on one event loop as in the real one."""
    @contextmanager
    def start(client):
        with TestClient(create_app(platform.path, "fixture-code"), headers=dict(client.headers), raise_server_exceptions=False) as served:
            yield served
    return start


def test_the_first_read_after_a_restart_is_right(library, restarted):
    """B16-A4. What was kept before the server stopped is gone with it."""
    listed(library.alice.client)
    with restarted(library.alice.client) as served:
        library.alice.change(library.foods["garden"], "remove", "90")
        assert listed(served) == fresh(served) == fresh(library.alice.client)
        assert cards(served) == cards(library.alice.client)


FIRST_READS = {"list": URL, "ideas": "/api/dinner-ideas?planned_on=2026-12-28&time_zone=UTC", "offers": "/api/shopping-offers?today=2026-12-28&time_zone=UTC"}


@pytest.mark.alone
@pytest.mark.parametrize("url", FIRST_READS.values(), ids=[*FIRST_READS])
def test_nobody_waits_for_the_first_read(library, restarted, monkeypatch, url):
    """B16-A4 and A18. Each recipe takes half a second here, so all of them take longer than the others may wait."""
    begun, check = Event(), recipe_summaries.check

    def slow(*args):
        begun.set()
        time.sleep(0.5)
        return check(*args)
    monkeypatch.setattr(recipe_summaries, "check", slow)
    took = {}
    with restarted(library.alice.client) as served, ThreadPoolExecutor(1) as pool:
        first = pool.submit(served.get, url)
        assert begun.wait(30)
        for name, ask in {
                "cards": lambda: served.get("/api/recipe-cards"), "plan": lambda: served.get(f"/api/recipes/{library.made['Soup']['id']}/cooking-plan"),
                "save": lambda: served.post("/api/stock/change", json={
                    "operation_id": "beside", "food_id": BUTTER, "action": "remove", "version": 1, "amount": "10", "unit": "g", "reason": "Used"})}.items():
            started = time.perf_counter()
            ok(ask())
            took[name] = time.perf_counter() - started
        assert not first.done(), took
        ok(first.result(60))
        monkeypatch.undo()
        assert listed(served) == fresh(served)
    assert max(took.values()) < 2, took


# How much is kept


def test_kept_results_stay_small(platform):
    """B16-A11 and A19. What is kept is counted, and never as less than it takes. New revisions and changes replace, and add nothing."""
    alice, kept = platform.register(), platform.app.state.kept
    mia = member(platform)
    fill(platform, 0, 40)
    for client in (alice, mia):
        listed(client)
    tracemalloc.start()
    try:
        kept.clear()
        for client in (alice, mia):
            assert len(listed(client)) == 40
        size, held = kept.size(), traced()
        kept.clear()
        assert held - traced() <= size
    finally:
        tracemalloc.stop()
    for client in (alice, mia):
        listed(client)
    with sqlite3.connect(platform.path) as db:
        for recipe_id, head in db.execute("SELECT id, head_id FROM recipes").fetchall():
            db.execute("""INSERT INTO revisions(id, recipe_id, number, parent_id, actor_id, created_at, document)
                SELECT id || '-2', recipe_id, 2, id, actor_id, created_at, document FROM revisions WHERE id = ?""", (head,))
            db.execute("UPDATE recipes SET head_id = head_id || '-2' WHERE id = ?", (recipe_id,))
    for number in range(200):
        food = FOODS[number % 100][0]
        if number < 100:
            quantity_mode(alice, food)
        count(alice, food, str(500 + number), operation=f"count {number}", version=number // 100)
        listed((alice, mia)[number % 2])
    for client in (alice, mia):
        assert listed(client) == fresh(client)
    # The balances themselves take some more now.
    assert size <= kept.size() < 1.2 * size
    # So no library takes more than this, and the measured one fits for two members.
    assert kept.limit <= 100_000_000


def traced():
    gc.collect()
    return tracemalloc.get_traced_memory()[0]


def test_what_was_used_longest_ago_goes_first():
    kept = kept_results.KeptResults(limit=100)
    for name in ("one", "two", "three"):
        kept.put(name, value=name, size=40)
    assert [kept.get(name) for name in ("one", "two", "three")] == [None, "two", "three"]
    kept.get("two")
    kept.put("four", value="four", size=40)
    assert kept.places() == [("two",), ("four",)] and kept.size() == 80
    kept.put("two", value="too much", size=101)
    assert kept.places() == [("four",)] and kept.size() == 40


def test_a_limit_changes_no_answer(library):
    """What does not fit is worked out each time."""
    library.alice.client.app.state.kept.limit = 1
    for _ in range(2):
        assert [listed(client) for client in library.clients] == [fresh(client) for client in library.clients]
    assert library.alice.client.app.state.kept.size() == 0


def test_a_removed_recipe_is_forgotten(library):
    """B16-A19, for both members once one of them reads."""
    kept, plain = library.alice.client.app.state.kept, library.made["Plain"]

    def mentions():
        found = {}
        for place in kept.places():
            value = kept.get(*place)
            found[place[0], place[-1]] = [name for name in (plain["id"], plain["revision_id"]) if name in getattr(value, "results", value if place[0] == "cards" else ())]
        return found
    library.lists()
    alice, mia = (kitchen.actor["id"] for kitchen in (library.alice, library.mia))
    assert mentions()["results", alice] == mentions()["results", mia] == [plain["id"]]
    a_recipe_that_is_removed_for_good(library)
    listed(library.alice.client)
    assert mentions()["results", mia] == [] and not any(mentions().values())


def test_a_recipe_that_the_reader_never_saw_is_forgotten_too(library):
    """Alice's own results never had it, so nothing of hers changes."""
    alice, mia = library.clients
    listed(alice)
    made = cook(alice, "Brief", butter("10"))
    listed(mia)
    archive(alice, made)
    assert purge(alice, made["id"]).status_code == 200
    listed(alice)
    kept = alice.app.state.kept
    assert not any(made["id"] in kept.get(*place).results for place in kept.places("results"))


# Times


@pytest.fixture(scope="module")
def large(tmp_path_factory):
    """2,500 recipes of 12 ingredients and 10,000 foods, one of them in 100 recipes."""
    with temporary_platform(tmp_path_factory.mktemp("large")) as platform:
        alice = platform.register()
        with sqlite3.connect(platform.path) as db:
            [household] = db.execute("SELECT household_id FROM users").fetchone()
            for number in range(10_000 - len(FOODS)):
                db.execute("INSERT INTO foods VALUES (?,?,?,?,'','category:pantry','approved')", (f"own-{number}", household, f"Own food {number}", f"own food {number}"))
                db.execute("INSERT INTO food_aliases VALUES (?,?,?,?,?)", (f"alias-{number}", household, f"own-{number}", f"Other name {number}", f"other name {number}"))
        others = iter([*FOODS[1:], *((f"own-{number}", f"Own food {number}") for number in range(9_000))])
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(b09, "FOODS", [(BUTTER, "Butter") if place % 300 == 0 else next(others) for place in range(9_000)])
            fill(platform, 0, 2500)
        count(alice, BUTTER, "50")
        listed(alice), cards(alice)
        yield platform, alice


def best(read, times=3, before=lambda number: None):
    """The fastest of three, since other work runs beside this."""
    took = []
    for number in range(times):
        before(number)
        started = time.perf_counter()
        read()
        took.append(time.perf_counter() - started)
    print(*(f"{each:.2f} s" for each in took))
    return min(took)


@pytest.mark.alone
def test_an_unchanged_library_answers_in_time(large):
    """B16-A1 and A2, with twice the time that they give."""
    _, alice = large
    assert len(listed(alice)) == len(cards(alice)) == 2500
    assert best(lambda: alice.get("/api/recipe-cards")) < 1
    assert best(lambda: alice.get(URL)) < 2


@pytest.mark.alone
def test_a_change_to_one_food_answers_in_time(large, monkeypatch):
    """B16-A3. A purchase changes 100 recipes and none of the others."""
    _, alice = large
    judged, check = [], recipe_summaries.check
    monkeypatch.setattr(recipe_summaries, "check", lambda *args: judged.append(args[3]["id"]) or check(*args))
    changes = {
        "a purchase": lambda number: count(alice, BUTTER, str(500 - number), operation=f"count {number}", version=number + 1),
        "its tracking": lambda number: retrack(alice, number),
        "a measurement": lambda number: measurement(alice, {"id": BUTTER, "name": "Butter"}, f"measure {number}", context=f"level {number}"),
        "an alias": lambda number: ok_or_made(alice.post(f"/api/catalog/foods/{BUTTER}/aliases", json={"operation_id": f"alias {number}", "name": f"Zz {number}"})),
    }
    for name, change in changes.items():
        judged.clear()
        assert best(lambda: alice.get(URL), before=change) < 2, name
        # Three times the recipes with butter, and the few whose food butter can stand in for.
        assert len(judged) == 0 if name == "an alias" else 300 <= len(judged) < 330, name


def retrack(client, number):
    mode = ("untracked", "quantity")[number % 2]
    body = {"scope": "food", "target": BUTTER, "mode": mode}
    seen = ok(client.post("/api/stock/settings/preview", json=body))["preview_digest"]
    ok(client.post("/api/stock/settings", json={**body, "operation_id": f"track {number}", "preview_digest": seen}))


def ok_or_made(response):
    assert response.is_success, response.text


@pytest.mark.alone
def test_ideas_and_offers_answer_in_time(large):
    """B16-A10."""
    _, alice = large
    assert best(lambda: ideas(alice)) < 2
    assert best(lambda: offers(alice)) < 2
