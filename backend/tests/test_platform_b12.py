"""B12: the starter foods. Everyday lines find the food they name, and no line finds another one."""
from collections import Counter
from itertools import combinations
import json
from pathlib import Path
import statistics
import time

import pytest

from platform_app import catalog, food_resolution, learning_evidence
from platform_app.catalog_seed import CATEGORIES, FOODS, RELATIONS
from platform_app.catalog_values import key, same_but_for_number
from platform_app.database import read_transaction
from platform_app.ingredient_parser import interpret
from platform_app.learning_scoring import Rule
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform, restore_backup
from tests.test_platform_p13a1a import HERBS, only
from tests.test_platform_p13a2b import Kitchen
from tests.test_platform_persistence_contract import dump

FIXTURES = Path(__file__).parent / "fixtures"
LINES = [(case["line"], case["result"], [option["food"] for need in case["needs"] for option in [need, *need.get("or", [])]])
         for case in json.loads((FIXTURES / "ingredient_lines.json").read_text(encoding="utf-8"))["cases"]]
# The lines of the reviewed `p09` pages, with the food a cook would take for each. Written by hand.
PAGES = [("2 cups flour", ["flour"]), ("1 tsp salt", ["salt"]), ("1 tsp salt", ["salt"]),
         ("1 cup crushed tomatoes", ["crushed tomatoes"]), ("1 cup red lentils", ["red lentils"]),
         ("4 cups water", ["water"]), ("1/2 tsp salt", ["salt"]), ("1 tbsp olive oil", ["olive oil"]),
         ("2 cups squash cubes", ["squash"]), ("2 slices bread", ["bread"]), ("1 tbsp butter", ["butter"]),
         ("1 egg", ["egg"]), ("1 egg", ["egg"]), ("1 cup milk", ["milk"]), ("200 g pasta", ["pasta"]),
         ("2 cloves garlic", ["garlic"]), ("1 pinch salt", ["salt"])]
# The starter food each name in those cases means, where its ID is not simply the name. None has no starter food.
MEANT = {
    "black pepper": "pepper", "bouillon cubes": "bouillon-cube", "chicken stock": "chicken-broth",
    "chicken thighs": "chicken-thigh", "chili flakes": "red-pepper-flakes", "chopped tomatoes": "tomato",
    "corn tortillas": "corn-tortilla", "diced tomatoes": "tomato", "extra virgin olive oil": "olive-oil",
    "five spice powder": "five-spice-powder", "mushrooms": "mushroom", "potatoes": "potato", "salmon fillet": "salmon",
    "thyme": "fresh-thyme", "two percent milk": "milk", "water": "tap-water", "chicken": None, "ginger": None,
    "pound cake": None, "pretzel": None, "seven grain crackers": None, "squash": None,
}
# Lines that find no food, though a cook would name one. The first eleven keep words the reader could not take off.
MISSED = {
    "2 cups flour and more for dusting", "1 lb potatoes peeled and cut into chunks",
    "2 lb bone-in and skin-on chicken thighs", "1 lb mushrooms cleaned and thickly sliced",
    "1 lb shrimp peeled and tails removed", "1 cup peeled and diced carrots", "Flour for dusting",
    "100 g / 3.5 oz dark chocolate", "Butter for greasing a pan", "1 lb 16/20 head-on shrimp", "1 [unreadable] cup milk",
    "[unreadable] cup milk", "Seven grain crackers", "Cinnamon sticks", "2 cups squash cubes",
}
# What F01 to P12 shipped: name, form, category and starting tracking.
FIRST = {
    "garlic": ("Garlic", "fresh", "produce", "quantity"),
    "garlic-powder": ("Garlic powder", "dried ground", "herbs", "presence"),
    "jarred-garlic": ("Jarred minced garlic", "preserved minced", "produce", "quantity"),
    "onion": ("Onion", "fresh", "produce", "quantity"), "yellow-onion": ("Yellow onion", "fresh", "produce", "quantity"),
    "red-onion": ("Red onion", "fresh", "produce", "quantity"),
    "green-onion": ("Green onion", "fresh", "produce", "quantity"),
    "butter": ("Butter", "", "dairy", "quantity"), "unsalted-butter": ("Unsalted butter", "", "dairy", "quantity"),
    "salt": ("Salt", "", "pantry", "presence"), "pepper": ("Black pepper", "ground", "herbs", "presence"),
    "cream": ("Cream", "", "dairy", "quantity"), "heavy-cream": ("Heavy cream", "", "dairy", "quantity"),
    "flour": ("Wheat flour", "", "pantry", "quantity"), "milk": ("Milk", "", "dairy", "quantity"),
    "all-purpose-flour": ("All-purpose flour", "", "pantry", "quantity"),
    "olive-oil": ("Olive oil", "", "oils", "presence"), "cumin": ("Cumin", "", "herbs", "presence"),
    "coriander": ("Coriander", "", "herbs", "presence"),
}
# Names that mean two things, or another food in Britain or America. Not one may find a food by itself.
UNSURE = [
    "red pepper", "chips", "biscuits", "jelly", "cider", "cornflour", "corn flour", "tomato puree", "plum tomatoes",
    "yams", "turnip", "chorizo", "tuna", "squash", "noodles", "beans", "cloves", "oil", "cheese", "stock", "mince", "beef",
    "pork", "lamb", "chicken", "fennel", "light soy sauce", "whipping cream", "sultanas", "chocolate", "soda", "coconut",
    "ginger", "basil", "dill", "oregano", "rosemary", "sage", "thyme", "chili powder", "tomato sauce", "cinnamon stick",
    "egg yolks", "rice wine", "vanilla yogurt", "split peas", "wild rice", "butter lettuce", "peanut butter chips",
]


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


def foods_of(kitchen):
    with read_transaction(kitchen.engine) as connection:
        return food_resolution.Foods(connection, kitchen.actor["household_id"])


def exact(kitchen, *names):
    """The IDs of the foods that each name finds."""
    foods = foods_of(kitchen)
    return [foods.exact(key(name)) for name in names]


def found(kitchen, query):
    return [food["id"] for food in kitchen.get("/catalog/search", q=query)["foods"]]


def meant(name):
    slug = MEANT.get(name, name.replace(" ", "-"))
    return slug and "food:" + slug


def starting(kitchen):
    """How each food is tracked before anyone chose."""
    return {food["id"]: (food["mode"], food["origin"]) for food in kitchen.get("/stock", view="all")["foods"]}


# --- The list ----------------------------------------------------------------

def test_no_name_belongs_to_two_foods(kitchen):
    names = kitchen.query("SELECT normalized, id FROM foods UNION ALL SELECT normalized, food_id FROM food_aliases")
    clashes = {frozenset((one, other)) for (one, food), (other, second) in combinations(names, 2)
               if food != second and same_but_for_number(one, other)}
    assert clashes == {frozenset(("pepper", "peppers"))}
    assert Counter(name for name, _ in names).most_common(1)[0][1] == 1
    assert exact(kitchen, "pepper", "peppers") == [{"food:pepper"}, {"food:bell-pepper"}]


def test_everyday_lines_match_the_food_they_name(kitchen):
    foods, matched, missed = foods_of(kitchen), [], []
    for line, result, needs in [*LINES, *((line, "read", needs) for line, needs in PAGES)]:
        named = [foods.exact(key(choice.food)) for need in interpret(line).requirements for choice in need.choices]
        wanted = [{meant(need)} for need in needs]
        assert all(each in wanted for each in named if each), f"{line} finds {named}"
        if result == "read":
            (matched if named == wanted else missed).append(line)
    assert set(missed) == MISSED
    assert len(matched) / (len(matched) + len(missed)) >= 0.85


@pytest.mark.parametrize("name", UNSURE)
def test_a_name_with_two_meanings_finds_nothing(kitchen, name):
    assert exact(kitchen, name) == [set()]


def test_the_first_foods_stay_as_they_were(kitchen):
    rows = {food: tuple(rest) for food, *rest in kitchen.query("SELECT id, name, form, category_id FROM foods")}
    modes = starting(kitchen)
    assert {slug: (*rows["food:" + slug][:2], rows["food:" + slug][2].removeprefix("category:"), modes["food:" + slug][0])
            for slug in FIRST} == FIRST
    assert exact(kitchen, "scallions", "scallion", "spring onion", "garlic cloves") == [
        {"food:green-onion"}] * 3 + [{"food:garlic"}]


def test_flour_and_water_match(kitchen):
    assert exact(kitchen, "flour", "water", "Tap water") == [{"food:flour"}, {"food:tap-water"}, {"food:tap-water"}]


def test_each_category_has_its_starting_tracking(kitchen):
    by_level = {"herbs", "oils", "sauces", "baking"}
    assert {slug for slug, _ in CATEGORIES} == by_level | {"produce", "pantry", "dairy", "protein"}
    wanted = {"food:" + slug: "presence" if category in by_level or slug == "salt" else "quantity"
              for slug, _, _, category in FOODS} | {"food:tap-water": "always"}
    assert {food: mode for food, (mode, _) in starting(kitchen).items()} == wanted
    assert kitchen.query("SELECT id FROM foods WHERE category_id IS NULL") == [("food:tap-water",)]

    own = {kitchen.food("My " + category, "category:" + category): category for category in by_level}
    modes = starting(kitchen)
    assert {modes[food] for food in own} == {("presence", "curated")}


def test_a_starting_level_is_no_choice(kitchen):
    before = kitchen.query("SELECT count(*) FROM observations")
    kitchen.present("food:olive-oil", "available")
    assert starting(kitchen)["food:olive-oil"] == ("presence", "curated")
    assert kitchen.query("SELECT count(*) FROM observations WHERE envelope LIKE '%tracking%'") == [(0,)]
    assert kitchen.query("SELECT count(*) FROM observations")[0][0] - before[0][0] <= 1  # The stock change itself.
    assert kitchen.query("SELECT count(*) FROM stock_settings") == [(0,)]


@pytest.mark.parametrize("category", ["oils", "sauces", "baking"])
def test_learning_compares_new_categories_with_level(kitchen, category):
    for mode in ("quantity", "presence", "presence"):
        kitchen.track("category:" + category, mode, scope="category")
    with read_transaction(kitchen.engine) as connection:
        score = learning_evidence.calculate(connection, kitchen.actor, "stock.tracking", Rule())["score"]
    assert (score["baseline_scored"], score["baseline_correct"]) == (3, 2)


def test_counts_as_is_direct_and_never_circular():
    pairs = set(RELATIONS)
    for specific, general in pairs:
        reached, pending = set(), [general]
        while pending:
            food = pending.pop()
            assert food != specific, f"{specific} counts as itself"
            if food not in reached:
                reached.add(food)
                pending.extend(target for source, target in pairs if source == food)
        assert {(specific, food) for food in reached} <= pairs


# --- A household's own foods -------------------------------------------------

def test_own_foods_and_merges_work_beside_the_list(kitchen):
    mine, old = kitchen.food("Garden thyme", HERBS), kitchen.food("Balcony thyme", HERBS)
    kitchen.relate(mine, "food:fresh-thyme")
    assert exact(kitchen, "garden thyme", "fresh thyme") == [{mine}, {"food:fresh-thyme"}]
    assert found(kitchen, "fresh thyme")[:2] == ["food:fresh-thyme", mine]
    kitchen.present(old, "available")
    kitchen.merge(old, "food:fresh-thyme")
    assert exact(kitchen, "balcony thyme") == [{"food:fresh-thyme"}]
    assert kitchen.held("food:fresh-thyme", "presence")["value"] == "available"
    kitchen.merge("food:fresh-thyme", mine)
    assert exact(kitchen, "fresh thyme", "thyme sprigs", "balcony thyme", "garden thyme") == [{mine}] * 4


@pytest.mark.parametrize("form,direct", [("dried", False), ("", True)], ids=["another form", "put in the file"])
def test_a_food_with_a_starter_name_keeps_its_records(kitchen, form, direct):
    if direct:  # As a list that grows later would find it. The route refuses the name today.
        refused = kitchen.client.post("/api/catalog/foods", json={"operation_id": "same", "name": "Leek", "form": form})
        assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "already_exists")
        mine = "my-leek"
        with kitchen.engine.begin() as connection:
            connection.exec_driver_sql("""INSERT INTO foods(id,household_id,name,normalized,form,category_id,state)
                VALUES (?,?,'Leek','leek',?,'category:produce','approved')""", (mine, kitchen.actor["household_id"], form))
    else:
        mine = kitchen.food("Leek", form=form)
    soup = kitchen.recipe("Soup", mine)
    kitchen.stock(mine, "300")
    assert [each["id"] for each in kitchen.get(f"/catalog/foods/{mine}")["recipes"]] == [soup["id"]]
    assert (kitchen.on_hand(mine), kitchen.get("/catalog/foods/food:leek")["recipes"]) == ("300", [])
    checked = only(kitchen.get(f"/recipes/{soup['id']}/cooking-plan")["stock_check"]["rows"])
    assert (checked["food_id"], checked["shortfall"]) == (mine, "0")

    assert exact(kitchen, "leek", "leeks") == [{mine, "food:leek"}] * 2
    line = kitchen.send("/recipes", {"document": {"title": "Pie", "ingredients": [{"text": "2 leeks"}]}})
    proposal = kitchen.send(f"/recipes/{line['id']}/food-proposals", {
        "base_revision": line["revision_id"], "ingredient_id": line["document"]["ingredients"][0]["id"], "rank": False})
    assert {food["food_id"] for food in proposal["frozen"]["candidates"] if food["match"] == "exact"} == {mine, "food:leek"}
    saved = kitchen.get(f"/recipes/{line['id']}")["document"]["ingredients"][0].get("interpretation") or {}
    assert not any(choice.get("food_id") for need in saved.get("requirements", []) for choice in need["choices"])


# --- Search ------------------------------------------------------------------

def test_equal_matches_show_own_then_stocked_foods(kitchen):
    # "chicken" starts each of these names, so all are equal.
    assert found(kitchen, "chicken")[:3] == ["food:chicken-breast", "food:chicken-broth", "food:chicken-drumstick"]
    kitchen.stock("food:chicken-wing", "500")
    kitchen.stock("food:chicken-thigh", "500")
    kitchen.change("food:chicken-thigh", "remove", "500", version=1)
    kitchen.track("food:chicken-drumstick", "quantity")  # Tracked, but never on hand.
    kitchen.stock("food:chicken-broth", "0", "ml")
    own = kitchen.food("Chicken zest")
    assert found(kitchen, "chicken")[:5] == [
        own, "food:chicken-thigh", "food:chicken-wing", "food:chicken-breast", "food:chicken-broth"]
    # A better match still comes first.
    assert found(kitchen, "chicken breast")[0] == "food:chicken-breast"
    assert found(kitchen, "cream")[:3] == ["food:cream", "food:double-cream", "food:heavy-cream"]


def test_stock_moved_by_a_merge_or_undone_counts_for_what_is_left(kitchen):
    old = kitchen.food("Freezer wings")
    kitchen.stock(old, "500")
    kitchen.merge(old, "food:chicken-wing")
    kitchen.stock("food:chicken-thigh", "0")
    slip = kitchen.change("food:chicken-thigh", "add", "500", version=1)
    kitchen.change("food:chicken-thigh", "reverse", version=2, reverse_id=slip["id"])
    kitchen.present("food:olive-oil", "out")
    assert found(kitchen, "chicken")[:2] == ["food:chicken-wing", "food:chicken-breast"]


def test_another_household_changes_no_order(platform, kitchen):
    before = kitchen.get("/catalog/search", q="chicken")
    bob = Kitchen(platform, "bob")
    theirs = bob.food("Chicken secret")
    bob.stock("food:chicken-wing", "500")
    assert found(bob, "chicken")[:2] == [theirs, "food:chicken-wing"]
    assert kitchen.get("/catalog/search", q="chicken") == before
    with read_transaction(kitchen.engine) as connection:
        shown = food_resolution._shortlist(connection, kitchen.actor["household_id"], "chicken", None)
    assert theirs not in {food["food_id"] for group in shown.values() for food in group}


def test_search_and_shortlists_stay_quick(kitchen):
    """Wordings without a food of that exact name take longest."""
    queries = ["peeled and diced carrots", "thyme", "chicken", "shallot onion", "dragon fruit", "flour for dusting", "beef",
               "gravy", "chilli jam", "bay leaves and thyme", "coconut", "cheese", "pork ribs", "corn chips", "broth", "oil",
               "spice mix", "bone-in and skin-on chicken thighs", "onion", "olive oil"]

    def median(read):
        taken = []
        for query in queries:
            start = time.perf_counter()
            read(query)
            taken.append(time.perf_counter() - start)
        return statistics.median(taken)

    household = kitchen.actor["household_id"]
    with read_transaction(kitchen.engine) as connection:
        assert median(lambda query: food_resolution._shortlist(connection, household, query, None)) < 0.1
        assert median(lambda query: catalog.search(connection, household, query)) < 0.1


def test_a_wording_without_a_known_food_offers_only_near_names(kitchen):
    with read_transaction(kitchen.engine) as connection:
        def offered(wanted):
            shown = food_resolution._shortlist(connection, kitchen.actor["household_id"], wanted, None)
            return [food["name"] for food in shown["candidates"]]
        assert offered("dragon fruit") == offered("pound cake") == []
        assert offered("brocoli") == ["Broccoli"]
        assert {"Fresh basil", "Dried basil"} <= set(offered("basil"))


def test_a_comparison_names_its_shortlist_version(kitchen):
    line = kitchen.send("/recipes", {"document": {"title": "Pie", "ingredients": [{"text": "2 leeks"}]}})
    proposal = kitchen.send(f"/recipes/{line['id']}/food-proposals", {
        "base_revision": line["revision_id"], "ingredient_id": line["document"]["ingredients"][0]["id"], "rank": False})
    assert proposal["versions"]["shortlist"] == "2"
    # One that was opened before keeps what it recorded.
    with kitchen.engine.begin() as connection:
        connection.exec_driver_sql("UPDATE food_proposals SET frozen=json_set(frozen,'$.versions.shortlist','1')")
    again = kitchen.get(f"/food-proposals/{proposal['id']}")
    assert (again["versions"]["shortlist"], again["frozen"]["candidates"]) == ("1", proposal["frozen"]["candidates"])


# --- The file ----------------------------------------------------------------

SEEDED = ("food_categories", "foods", "food_aliases", "food_relations")


def test_a_fresh_file_holds_the_list_once(tmp_path):
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path):
        first = dump(path)
    with fixtures.installation(path):
        assert dump(path) == first
    assert [len(first[table]) for table in SEEDED[:2]] == [len(CATEGORIES), len(FOODS) + 1]
    assert all(len(set(first[table])) == len(first[table]) for table in SEEDED)


def test_starter_foods_survive_restart_and_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path) as instance:
        kitchen = Kitchen(instance)
        mine = kitchen.food("Garden thyme", HERBS)
        kitchen.relate(mine, "food:fresh-thyme")
        soup = kitchen.recipe("Soup", "food:leek", "food:olive-oil", mine)
        kitchen.stock("food:leek", "300")
        kitchen.present("food:olive-oil", "low")
        shown = kitchen.get("/stock", view="all"), kitchen.get(f"/recipes/{soup['id']}"), found(kitchen, "thyme")
        saved = {table: rows for table, rows in dump(path).items() if table != "sessions"}
    restored = tmp_path / "restored.sqlite"
    restore_backup(path, restored)
    for file in (path, restored):
        assert {table: rows for table, rows in dump(file).items() if table != "sessions"} == saved
        with fixtures.installation(file) as instance:
            kitchen.client = instance.login()
            assert (kitchen.get("/stock", view="all"), kitchen.get(f"/recipes/{soup['id']}"), found(kitchen, "thyme")) == shown
