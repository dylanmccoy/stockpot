"""B16: the recipe list keeps what each recipe lacks, and every kept answer is the one that a fresh read gives.

`fresh` is the judge of that. It opens each recipe by itself, which keeps nothing and shares nothing with the list.
"""
from collections.abc import Callable
from dataclasses import dataclass, field
import sqlite3

import pytest

from platform_app.preference_subjects import subject_key
from tests.platform_fixtures import dish_of, measurement, platform
from tests.test_platform_b09 import URL, eggs, listed, sauce, summary, written
from tests.test_platform_cook_prepared import record, review
from tests.test_platform_e03b1 import purge
from tests.test_platform_e04b import edit, use
from tests.test_platform_e04c import count, track
from tests.test_platform_e05a import archive
from tests.test_platform_e05b import BUTTER, butter, choice, cook, line, requirement
from tests.test_platform_e07a import member, usually
from tests.test_platform_e09a import RECORDS, recorded, review as review_meal
from tests.test_platform_h05 import done, draw, send as send_photo
from tests.test_platform_p13a2a import teach
from tests.test_platform_p13b2 import Kitchen as Splitting, kitchen, mia, pair
from tests.test_platform_p25 import historical_choice
from tests import platform_fixtures as fixtures

LEMON, CREAM, HEAVY_CREAM, GARLIC = "food:lemon", "food:cream", "food:heavy-cream", "food:garlic"
SCALED = {"scale", "plan_version"}  # What one recipe says and the list does not.


def fresh(client):
    """The list as it is when every recipe is worked out from nothing."""
    recipes = client.get("/api/recipes").json()["recipes"]
    return [{name: value for name, value in summary(client, each).items() if name not in SCALED} for each in recipes]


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
    """The form asks for one, and a recipe as it is written gives none. So this is the only kind that changes the list."""
    a_measurement(library)
    with sqlite3.connect(library.path) as db:
        db.execute("""INSERT INTO measurement_evidence SELECT 'plain', household_id, actor_id, json_set(payload, '$.id', 'plain', '$.context', '')
            FROM measurement_evidence""")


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
