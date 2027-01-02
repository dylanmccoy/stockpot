"""B12: the starter foods. Everyday lines find the food they name, and no line finds another one."""
from collections import Counter
from itertools import combinations
import json
from pathlib import Path
import statistics
import time

import pytest

from platform_app import catalog, food_matching, food_resolution, learning_evidence
from platform_app.catalog_seed import CATEGORIES, FOODS, RELATIONS
from platform_app.catalog_values import key, same_but_for_number
from platform_app.database import read_transaction
from platform_app.ingredient_backup import read_line
from platform_app.ingredient_parser import interpret
from platform_app.learning_scoring import Rule
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform, restore_backup, temporary_platform, unread_lines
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
    "black pepper": "pepper", "canned chickpeas": "chickpeas", "crushed red pepper": "red-pepper-flakes",
    "crushed red pepper flakes": "red-pepper-flakes",
    "jalapeños": "jalapeno", "toasted sesame oil": "sesame-oil",
    "bouillon cubes": "bouillon-cube", "chicken stock": "chicken-broth",
    "chicken thighs": "chicken-thigh", "chili flakes": "red-pepper-flakes",
    "chopped tomatoes": "canned-diced-tomatoes", "cinnamon": "cinnamon-sticks", "corn tortillas": "corn-tortilla",
    "diced tomatoes": "canned-diced-tomatoes", "extra virgin olive oil": "olive-oil",
    "five spice powder": "five-spice-powder", "ginger": "fresh-ginger", "mushrooms": "mushroom", "potatoes": "potato",
    "pumpkin": "canned-pumpkin", "salmon fillet": "salmon", "thyme": "fresh-thyme", "two percent milk": "milk",
    "vegetable stock": "vegetable-broth", "water": "tap-water", "chicken": None, "pound cake": None, "pretzel": None, "seven grain crackers": None,
    "squash": None, "strawberries": "strawberry",
}
# Lines that find no food, though a cook would name one. The first eight keep words the reader could not take off.
MISSED = {
    "1 lb potatoes peeled and cut into chunks",
    "2 lb bone-in and skin-on chicken thighs", "1 lb mushrooms cleaned and thickly sliced",
    "1 lb shrimp peeled and tails removed", "1 cup roasted and chopped peanuts",
    "100 g / 3.5 oz dark chocolate", "1 lb 16/20 head-on shrimp", "1 [unreadable] cup milk",
    "[unreadable] cup milk", "Seven grain crackers", "2 cups squash cubes", "1 jar garlic cloves",
    "1 fl. oz. rum", "1 jar tomatoes", "1 cup apple or orange juice", "1 tsp dried basil or oregano",
    "1 lemon, juiced (about 3 tbsp)", "2 cups spinach (see note)", "1 cup beef stock, cubes", "1 cup ground almonds, sifted",
    "1 cup tomatoes, canned", "4 chicken legs, trimmed", "2 cans (14 oz) hominy", "1 can (14 oz) hominy",
    # A remark with "or" or with examples may say which food it has to be, so the cook picks (B19).
    "6 carrots - peeled or scrubbed", "5 tbsp neutral oil such as canola or peanut", "4 cups pasta like penne or fusilli", "2 cups crackers, e.g. rye or spelt",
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
    "red pepper", "chips", "cornflour", "chorizo", "tuna", "squash", "noodles", "beans", "oil", "cheese", "stock", "mince",
    "beef", "pork", "lamb", "chicken", "steak", "sausage", "sirloin", "fennel", "light soy sauce", "chocolate", "soda",
    "coconut", "chilli powder", "pimento", "whole plum tomatoes", "canned tomatoes", "canned peas", "canned green beans",
    "egg yolks", "rice wine", "vanilla yogurt", "split peas", "wild rice", "butter lettuce", "peanut butter chips",
]
# Dylan's answers of 2026-12-23: what each line finds, read with the words around the name.
LINES_TO_FOODS = {
    # "pepper" by the spoon, to taste or without an amount
    "1 tsp pepper": "pepper", "1 tbsp pepper": "pepper", "1 pinch pepper": "pepper", "a dash of pepper": "pepper",
    "5 grinds pepper": "pepper", "a few grinds of black pepper": "pepper", "pepper to taste": "pepper",
    "Pepper, to taste": "pepper", "pepper": "pepper", "1 tsp pepper, freshly ground": "pepper",
    # counted
    "1 pepper, diced": "bell-pepper", "2 large peppers": "bell-pepper", "1 pepper": "bell-pepper",
    "1 pepper, seeded and chopped": "bell-pepper", "peppers": "bell-pepper",
    # by cup or weight
    "1 cup chopped pepper": "bell-pepper", "8 oz peppers, sliced": "bell-pepper", "200 g diced pepper": "bell-pepper",
    "1 cup peppers, seeded": "bell-pepper", "1 cup pepper, cored and sliced": "bell-pepper",
    "1 cup pepper": None, "1 lb peppers": None, "1 cup chopped pepper or 1 pepper": "bell-pepper",
    # signs that disagree, and containers that change the food
    "1 tbsp diced pepper": None, "1 jar sliced peppers": None, "1 can peppers": None, "peppers to taste": None,
    "red pepper": None, "1 cup red pepper": None, "1 tsp red pepper": None, "a pinch of red pepper": None,
    "1 tbsp chopped red pepper": None,
    "1 red pepper": "red-bell-pepper", "2 red peppers, sliced": "red-bell-pepper",
    "1 cup diced red pepper": "red-bell-pepper",
    # with its own name
    "1 jalapeño, minced": "jalapeno", "2 poblano peppers": "poblano-pepper", "1 tsp cayenne pepper": "cayenne-pepper",
    "1 tsp white pepper": "white-pepper", "1 green pepper, chopped": "green-bell-pepper",
    # cans and tins
    "1 can black beans": "black-beans", "2 (15-ounce) cans black beans": "black-beans", "1 tin chickpeas": "chickpeas",
    "1 can kidney beans": "kidney-beans", "1 can lentils": "lentils", "1 can corn": "corn", "2 cups canned corn": "corn",
    "1 can diced tomatoes": "canned-diced-tomatoes", "1 tin of chopped tomatoes": "canned-diced-tomatoes",
    "1 can petite diced tomatoes": "canned-diced-tomatoes", "1 can tomatoes, diced": "canned-diced-tomatoes",
    "1 can crushed tomatoes": "crushed-tomatoes", "1 can whole peeled tomatoes": "whole-peeled-tomatoes",
    "1 can plum tomatoes": "whole-peeled-tomatoes", "1 can tomato sauce": "tomato-sauce",
    "1 can salmon": "canned-salmon", "1 tin tuna": "canned-tuna", "1 can pumpkin": "canned-pumpkin",
    "1 can sliced pineapple": "canned-pineapple", "1 can coconut milk": "coconut-milk",
    "1 can chicken stock": "chicken-broth", "1 can peas": None, "1 can green beans": None, "1 can tomatoes": None,
    "1 can peaches": None, "1 can mushrooms": None, "1 can Roma tomatoes": None,
    "1 cup diced tomatoes": "tomato", "2 plum tomatoes": "roma-tomato",
    # sticks and cloves
    "1 stick cinnamon": "cinnamon-sticks", "2 sticks of cinnamon": "cinnamon-sticks", "2 cinnamon sticks": "cinnamon-sticks",
    "1 stick butter": "butter", "1 tsp cinnamon": "cinnamon", "1/2 tsp cloves": "ground-cloves",
    "3 cloves garlic": "garlic", "4 whole cloves": "whole-cloves", "3 cloves": (),
    "1 tbsp cloves, minced": None, "1 jar minced garlic": "jarred-garlic", "1 jar honey": "honey",
    "1 jar marinara sauce": "marinara-sauce", "1 jar jalapenos": None, "1 jar tomatoes": None, "1 jar salmon": None,
    # a kind after a comma
    "1 tsp pepper, white": "white-pepper", "1 tsp pepper, cayenne": "cayenne-pepper", "1 pepper, jalapeno": "jalapeno",
    "1 pepper, red": "red-bell-pepper", "1 cup sugar, brown": "brown-sugar", "2 potatoes, sweet": "sweet-potato",
    "2 cups flour, almond": "almond-flour", "1 cup milk, coconut": "coconut-milk", "1 cup cream, sour": "sour-cream",
    "1 can beans, black": "black-beans", "1 tsp pepper, white, ground": "white-pepper",
    "2 cups flour, rice": None, "1 cup rice, wild": None, "1 tsp pepper, red": None, "2 peppers, hot": None,
    "2 cups flour, gluten-free": None, "1 cup flour, gluten free blend": None, "1 cup flour, sifted gluten-free": None,
    "1 cup milk, full fat coconut": None, "1 cup milk, dairy-free": None, "1 cup peas, black-eyed": None,
    "1 tsp salt, seasoned": None, "1 cup corn, creamed": None, "2 apples, green": None,
    "1 cup peas, split": None, "1 tsp mustard, seeds": "mustard-seeds", "1 tsp cumin, seeds": "cumin-seeds",
    "1 cup milk, if possible oat": None, "1 tsp cumin, seeds removed": "cumin", "4 large tomatoes, crushed": "tomato",
    "1 cup tomatoes, crushed": "crushed-tomatoes", "1 tbsp lemon, juice": "lemon-juice", "1 lemon, zest and juice": "lemon",
    "Salt, pepper to taste": "salt", "1/2 tsp pepper, ground red": None, "1/2 cup coriander": None, "1 can beans, kidney, drained and rinsed": "kidney-beans",
    # words after a comma that leave the food as it is
    "1 onion, finely chopped": "onion", "2 eggs, room temperature": "egg", "1 cup flour, plus more for dusting": "flour",
    "1 cup butter, cold, cut into cubes": "butter", "1 cup butter, unsalted, softened": "unsalted-butter",
    "1 lb shrimp, tails on": "shrimp", "1 lb ground beef, 80/20": "ground-beef", "1 lb salmon, skin on": "salmon", "1/4 cup parsley, leaves only": "parsley", "1 pepper, seeds and ribs removed": "bell-pepper",
    "2 lb chicken thighs, bone-in, skin-on": "chicken-thigh", "1 cup butter, softened": "butter",
    # a form after a comma
    "1 tsp oregano, dried": "dried-oregano", "1/2 tsp ginger, ground": "ground-ginger", "1 tsp cloves, whole": "whole-cloves",
    "1 cup black beans, dried": "dried-black-beans", "1 cup milk, evaporated": "evaporated-milk",
    "1 lb beef, ground": "ground-beef", "1 cup basil, fresh": "fresh-basil", "1 lb mozzarella, fresh": "fresh-mozzarella",
    "6 oz salmon, canned": "canned-salmon", "1 cup tomatoes, tinned, diced": "canned-diced-tomatoes",
    "tomatoes, 2 cans": None, "black beans, 1 can": "black-beans", "cinnamon, 2 sticks": "cinnamon-sticks",
    "1 cup tomatoes, canned": None, "1 cup walnuts, ground": None, "1 tsp oregano, dried and crumbled": None,
    "1 cup parsley, washed and dried": None, "1 tsp basil or oregano, dried": None, "pepper, 1 cup": None,
    "1 lb chicken thighs, patted dry": "chicken-thigh", "1 lb shrimp, thawed if frozen": "shrimp",
    # leaves, not the ground spice
    "1 bunch coriander": "cilantro", "1/2 cup chopped coriander": "cilantro", "1 tsp coriander": "coriander",
    # a name inside a longer one
    "1 can tuna in water": None, "1 can water chestnuts": None, "1 cup coconut water": None,
    "1 cup pepper jack cheese": None, "2 serrano peppers": None, "1 can chicken": None,
    # what Dylan and an American kitchen mean
    "1 cup basil": "fresh-basil", "1 tsp dried basil": "dried-basil", "1 tbsp dill": "fresh-dill",
    "1 tbsp ginger": "fresh-ginger", "1 tsp ground ginger": "ground-ginger", "1 tbsp chili powder": "chili-powder",
    "2 yams": "yam", "2 sweet potatoes": "sweet-potato", "2 cups 10x sugar": "powdered-sugar",
    "1/2 cup corn flour": "corn-flour", "1 cup cornflour": None, "1 cup cider": "apple-cider",
}


@pytest.fixture
def kitchen(platform):
    return Kitchen(platform)


@pytest.fixture(scope="module")
def starter_foods(tmp_path_factory):
    """The foods of a new household, for tests that only look names up."""
    with temporary_platform(tmp_path_factory.mktemp("starter")) as platform:
        yield foods_of(Kitchen(platform))


def foods_of(kitchen):
    with read_transaction(kitchen.engine) as connection:
        return food_matching.Foods(connection, kitchen.actor["household_id"])


def exact(kitchen, *names):
    """The IDs of the foods that each name finds."""
    foods = foods_of(kitchen)
    return [foods.exact(key(name)) for name in names]


def on_line(foods, line):
    """The IDs of the foods that each choice of a line finds, in order."""
    reading = read_line(line).model_dump()
    return [foods.on_line(food_resolution.asks_for(reading, r, c)) for r, need in enumerate(reading["requirements"])
            for c in range(len(need["choices"]))]


def plain(name):
    """What a line asks for that says only this name."""
    reading = {"requirements": [{"choices": [{"food": name, "amount": {"kind": "unspecified"}}]}]}
    return food_resolution.asks_for(reading, 0, 0)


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


def test_everyday_lines_match_the_food_they_name(starter_foods):
    foods, matched, missed = starter_foods, [], []
    for line, result, needs in [*LINES, *((line, "read", needs) for line, needs in PAGES)]:
        named = on_line(foods, line)
        wanted = [{meant(need)} for need in needs]
        assert all(each in wanted for each in named if each), f"{line} finds {named}"
        if result == "read":
            (matched if named == wanted else missed).append(line)
    assert set(missed) == MISSED
    assert len(matched) / (len(matched) + len(missed)) >= 0.85


def test_the_words_around_a_name_decide_its_food(starter_foods):
    finds = {line: on_line(starter_foods, line) for line in LINES_TO_FOODS}
    assert finds == {line: [] if food == () else [{"food:" + food} if food else set()] * (1 + (" or " in line))
                     for line, food in LINES_TO_FOODS.items()}


@pytest.mark.parametrize("line,first,second", [
    ("1 can tuna or salmon", "canned-tuna", "canned-salmon"), ("1 can corn or peas", "corn", None),
    # the first word may count for both
    ("1 tsp dried basil or oregano", "dried-basil", None), ("1 tsp each dried oregano and basil", "dried-oregano", None),
    ("1 tsp ground cloves or ginger", "ground-cloves", None), ("1 cup canned tuna or salmon", "canned-tuna", None),
    ("1 cup dried cranberries or blueberries", "dried-cranberries", None),
    ("1 tsp ground cumin or coriander", "cumin", "coriander"), ("1 tsp dried basil or 1 tbsp basil", "dried-basil", "fresh-basil"),
    # the last word may count for both
    ("1 cup cherry or grape tomatoes", None, None), ("1 cup almond or soy milk", None, None),
    ("8 corn or flour tortillas", None, "flour-tortilla"), ("2 tbsp lemon or lime juice", "lemon-juice", "lime-juice"),
    ("1 cup apple or orange juice", None, "orange-juice"), ("2 cups butter or romaine lettuce", None, "romaine-lettuce"),
    ("1 tbsp white wine or cider vinegar", None, "apple-cider-vinegar"), ("1/4 cup each lemon and lime juice", None, "lime-juice"),
    ("1 cup milk or heavy cream", None, "heavy-cream"),  # A miss: nothing proves that milk stands by itself.
    # whole names
    ("2 tbsp olive oil or butter", "olive-oil", "butter"), ("1 onion or 2 shallots", "onion", "shallot"),
    # The unit and the preparation of the first choice count for both.
    ("1/4 cup chopped parsley or coriander", "parsley", "cilantro"), ("1/4 cup parsley or coriander", "parsley", None),
    ("1 tbsp finely chopped cilantro or coriander", "cilantro", "cilantro"), ("1 cup finely chopped onion or cloves", "onion", None),
    ("1 tsp cumin or coriander", "cumin", "coriander"), ("1 cup chopped onion or cloves", "onion", None),
    ("1 jar salsa or tomatoes", "salsa", None), ("1 jar peaches or pears", None, None), ("1 bunch parsley or coriander", "parsley", "cilantro"),
    ("1 cup flour or cornmeal, gluten-free", None, None), ("1 cup flour or cornmeal, sifted", "flour", "cornmeal"),
    ("1 cup garlic powder or salt", "garlic-powder", "salt"), ("1 tbsp white wine or vinegar", "white-wine", None),
    ("1 cup walnuts or pecan halves", "walnuts", "pecans"), ("1 tsp each salt and black pepper", "salt", "pepper"),
    ("1 cup water or chicken broth", "tap-water", "chicken-broth"),
    # pepper takes its count from the first choice
    ("1 onion or pepper", "onion", "bell-pepper"), ("1 clove garlic or pepper", "garlic", None),
    ("salt or pepper", "salt", "pepper"),
])
def test_choices_that_share_words_find_only_what_is_proven(starter_foods, line, first, second):
    assert on_line(starter_foods, line) == [{"food:" + food} if food else set() for food in (first, second)]


def test_a_name_written_in_parts_finds_no_other_food(starter_foods):
    """"Milk, oat" and "oat or strange milk" may mean Oat milk, so they never find Milk or Oats. Every name is tried."""
    foods, wrong = starter_foods, []
    for name, food in {name: food for food, names in foods.names.items() for name in names}.items():
        words = name.split()
        for first, last in ((" ".join(words[:k]), " ".join(words[k:])) for k in range(1, len(words))):
            for line in (f"{last}, {first}", f"{first}, {last}", f"{first} or strange {last}", f"{first} strange or {last}"):
                wrong += [line for found in on_line(foods, f"1 cup {line}") if found - {food}]
    assert wrong == []


@pytest.mark.parametrize("unit", ["cans.", "Tin", "large can", "14.5 oz can"])
def test_a_can_typed_by_hand_is_a_can(starter_foods, unit):
    reading = interpret("1 cup diced tomatoes").model_dump()
    reading["requirements"][0]["choices"][0]["amount"]["unit"] = unit
    assert starter_foods.on_line(food_resolution.asks_for(reading, 0, 0)) == {"food:canned-diced-tomatoes"}


def test_what_a_household_named_or_chose_wins(kitchen):
    flakes = kitchen.food("Red pepper", HERBS)
    peaches, soup = kitchen.food("Canned peaches"), kitchen.food("Tomato soup")
    fresh = kitchen.food("Tomatoes")  # Beside the starter Tomato.
    foods = foods_of(kitchen)
    assert [on_line(foods, line) for line in ("1 red pepper", "1 tsp red pepper", "1 can peaches", "1 can tomato soup")] == [
        [{flakes}], [{flakes}], [{peaches}], [{soup}]]
    assert (on_line(foods, "2 tomatoes"), on_line(foods, "1 can tomatoes")) == ([{fresh}], [set()])

    diced, chicken, minced = map(kitchen.food, ("Diced tomatoes", "Tinned chicken", "Minced garlic"))
    foods = foods_of(kitchen)
    assert [on_line(foods, line) for line in (
        "1 can diced tomatoes", "2 cups diced tomatoes", "1 can chicken", "1 jar minced garlic")] == [
        [{diced}], [{diced}], [{chicken}], [{minced}]]
    assert on_line(foods, "2 tomatoes, diced") == [{fresh}]

    kampot = kitchen.food("Kampot pepper", HERBS)
    kitchen.merge("food:pepper", kampot)
    foods = foods_of(kitchen)
    assert [on_line(foods, line) for line in ("1 tsp pepper", "1 pepper")] == [[{kampot}], [{"food:bell-pepper"}]]


def test_a_comparison_reads_the_words_around_the_name(kitchen, unread_lines):
    def compare(text):
        recipe = kitchen.send("/recipes", {"document": {"title": text, "ingredients": [{"text": text}]}})
        view = kitchen.send(f"/recipes/{recipe['id']}/food-proposals", {
            "base_revision": recipe["revision_id"], "ingredient_id": recipe["document"]["ingredients"][0]["id"], "rank": False})
        return recipe, view, {food["food_id"]: food["match"] for food in view["frozen"]["candidates"]}

    recipe, view, offered = compare("1 can diced tomatoes")
    assert offered == {"food:canned-diced-tomatoes": "exact"}
    assert "food:tomato" in {food["food_id"] for food in view["frozen"]["excluded"]}
    fresh = kitchen.client.post(f"/api/food-proposals/{view['id']}/approve", json={
        "operation_id": "fresh", "base_revision": recipe["revision_id"], "food_id": "food:tomato"})
    assert (fresh.status_code, fresh.json()["detail"]["message"]) == (
        422, "Tomato is a different food from the one this line names.")
    kitchen.send(f"/food-proposals/{view['id']}/approve", {
        "base_revision": recipe["revision_id"], "food_id": "food:canned-diced-tomatoes"})
    line = kitchen.get(f"/recipes/{recipe['id']}")["document"]["ingredients"][0]
    choice = line["interpretation"]["requirements"][0]["choices"][0]
    assert (line["text"], choice["food"], choice["food_id"], choice["amount"]["unit"]) == (
        "1 can diced tomatoes", "Canned diced tomatoes", "food:canned-diced-tomatoes", "can")

    assert compare("1 pepper, diced")[2]["food:bell-pepper"] == "exact"
    assert "food:pepper" not in compare("2 peppers")[2]
    # Nothing is exact here, so a person picks from what it may mean.
    assert {"food:pepper", "food:bell-pepper"} <= compare("1 cup pepper")[2].keys()
    assert {"food:red-bell-pepper", "food:red-pepper-flakes", "food:cayenne-pepper"} <= compare("1 tsp red pepper")[2].keys()
    assert "food:canned-tuna" in compare("2 cans tuna in water")[2]
    assert "exact" not in compare("1 cup flour, gluten-free")[2].values()
    marzano = kitchen.food("San Marzano tomatoes")
    assert compare("1 can tomatoes")[2].keys() == {
        marzano, "food:crushed-tomatoes", "food:canned-diced-tomatoes", "food:whole-peeled-tomatoes"}
    assert {"food:fresh-oregano", "food:dried-oregano"} <= compare("1 tsp oregano, dried and crumbled")[2].keys()
    # A name inside a longer one offers nothing.
    for text, wrong in (("1 can tuna in water", "food:tap-water"), ("1 cup coconut water", "food:tap-water"),
                        ("1 cup pepper jack cheese", "food:pepper"), ("2 serrano peppers", "food:pepper")):
        assert wrong not in compare(text)[2]


@pytest.mark.parametrize("name", UNSURE)
def test_a_name_with_two_meanings_finds_nothing(starter_foods, name):
    assert starter_foods.exact(key(name)) == set()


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
def test_a_food_with_a_starter_name_keeps_its_records(kitchen, unread_lines, form, direct):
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
    undone = kitchen.food("Freezer breasts")
    kitchen.stock(undone, "500")
    merge = kitchen.merge(undone, "food:chicken-breast")
    assert found(kitchen, "chicken")[0] == "food:chicken-breast"
    seen = kitchen.client.post(f"/api/foods/merges/{merge['id']}/undo/preview", json={}).json()["preview_digest"]
    kitchen.send(f"/foods/merges/{merge['id']}/undo", {"preview_digest": seen})
    assert found(kitchen, "chicken")[:3] == [
        "food:chicken-wing", "food:chicken-breast", "food:chicken-broth"]


def test_another_household_changes_no_order(platform, kitchen):
    before = kitchen.get("/catalog/search", q="chicken")
    bob = Kitchen(platform, "bob")
    theirs = bob.food("Chicken secret")
    bob.stock("food:chicken-wing", "500")
    assert found(bob, "chicken")[:2] == [theirs, "food:chicken-wing"]
    assert kitchen.get("/catalog/search", q="chicken") == before
    with read_transaction(kitchen.engine) as connection:
        shown = food_matching.shortlist(connection, kitchen.actor["household_id"], plain("chicken"))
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
        assert median(lambda query: food_matching.shortlist(connection, household, plain(query))) < 0.1
        assert median(lambda query: catalog.search(connection, household, query)) < 0.1


def test_a_wording_without_a_known_food_offers_only_near_names(kitchen):
    with read_transaction(kitchen.engine) as connection:
        def offered(wanted):
            shown = food_matching.shortlist(connection, kitchen.actor["household_id"], plain(wanted))
            return [food["name"] for food in shown["candidates"]]
        assert offered("dragon fruit") == offered("pound cake") == []
        assert offered("brocoli") == ["Broccoli"]
        assert offered("basil") == ["Fresh basil"]


def test_a_comparison_names_its_shortlist_version(kitchen, unread_lines):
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
