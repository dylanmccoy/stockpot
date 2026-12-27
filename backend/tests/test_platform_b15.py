"""B15: units, lengths, further amounts and the words around a food, from the line to the shopping list.

The lines are invented or are examples of the ticket. None was taken from the 75,678 real lines that the rules are
measured on.
"""
from copy import deepcopy
import json
from pathlib import Path

import pytest

from platform_app import step_details
from platform_app.ingredient_benchmark import compare
from platform_app.ingredient_backup import read_line
from platform_app.ingredient_models import Interpretation
from platform_app.ingredient_parser import VERSION, interpret
from platform_app.text_repair import repaired
from tests.platform_fixtures import food, platform, recipe
from tests.test_platform_b03a import alice, create, diagram, envelopes, foods, now, put, reading, saved
from tests.test_platform_b03b import card, done, opened, recipe_of, save
from tests.test_platform_b06 import shown, written as written_in
from tests.test_platform_b09 import BUTTER, count, judged, of, quantity_mode, written
from tests.test_platform_e04c import presence
from tests.test_platform_ingredient_lines import CASES
from tests.test_platform_u07 import read, without_ids

SUM, TWO = "100 g butter, plus 200 g butter", "1 lb chicken breast, plus 2 cups chicken broth"
CHICKEN, BROTH = "food:chicken-breast", "food:chicken-broth"
CORPORA = [json.loads((Path(__file__).parent / "fixtures" / name).read_text(encoding="utf-8"))
           for name in ("ingredient_lines.json", "ingredient_lines_held_out.json")]


def said(line, reader=interpret):
    """Each food with its amount and unit, and the words that nobody read."""
    found = reader(line)
    return [[(each.food, amount(each.amount), each.amount.unit) for each in need.choices] for need in found.requirements], found.unresolved


def amount(value):
    return " + ".join(f"{term.value} {term.unit}" for term in value.sum) if value.sum else (
        value.value or value.min and f"{value.min}-{value.max}")


def one(food, value=None, unit=None):
    """What a line says that was read as this food and nothing else."""
    return [[(food, value, unit)]], []


def matched(client, line):
    """The foods of each choice of a new recipe's line."""
    return foods(create(client, line, key=line))[0]


# --- Units and lengths --------------------------------------------------------

UNITS = {
    "2 c flour": one("flour", "2", "cup"), "2 doz eggs": one("eggs", "2", "dozen"),
    "4 drops vanilla extract": one("vanilla extract", "4", "drop"), "3 rosemary sprigs": one("rosemary", "3", "sprig"),
    "400 g tin chickpeas": one("chickpeas", "400", "g")}
MORE_UNITS = {
    "2 C flour": one("flour", "2", "cup"), "1 c. sugar": one("sugar", "1", "cup"), "2 sheets nori": one("nori", "2", "sheet"),
    "2 dessertspoons honey": one("honey", "2", "dessertspoon"), "1 dash moon sauce": one("moon sauce", "1", "dash"),
    "1 bag 10x sugar": one("10x sugar", "1", "bag"), "2 jars five-spice powder": one("five-spice powder", "2", "jar")}
ALONE = {"Dash of hot sauce": one("hot sauce", "1", "dash"), "Bunch of parsley": one("parsley", "1", "bunch")}
MORE_ALONE = {"Sprig thyme": one("thyme", "1", "sprig"), "Small bunch parsley": one("parsley", "1", "bunch"),
              "Splash of milk": one("milk", "1", "splash"), "Dash of pepper": one("pepper", "1", "dash")}
LENGTHS = {
    "9-inch pie crust": ([[("pie crust", "1", None)]], ["9-inch"]), "1 1/2-inch piece ginger": ([[("ginger", "1", "piece")]], ["1 1/2-inch"]),
    "1-inch piece fresh ginger, grated": ([[("fresh ginger", "1", "piece")]], ["1-inch"]),
    "8-inch flour tortillas": ([[("flour tortillas", None, None)]], ["8-inch"])}


@pytest.mark.parametrize("line", UNITS)
def test_a_unit_is_read_beside_its_food(line):
    assert said(line) == UNITS[line]


@pytest.mark.parametrize("line", MORE_UNITS)
def test_more_ways_to_write_a_unit(line):
    assert said(line) == MORE_UNITS[line]


@pytest.mark.parametrize("line", ALONE)
def test_a_measure_without_a_number_is_one(line):
    assert said(line) == ALONE[line]


@pytest.mark.parametrize("line", MORE_ALONE)
def test_more_measures_without_a_number(line):
    assert said(line) == MORE_ALONE[line]


def test_a_measure_without_a_number_keeps_its_size_and_food(alice):
    assert interpret("Small bunch parsley").requirements[0].choices[0].size == "small"
    assert matched(alice, "Dash of pepper") == [["food:pepper"]]


@pytest.mark.parametrize("line", LENGTHS)
def test_a_length_leaves_one_piece(line):
    assert said(line) == LENGTHS[line]


def test_a_length_is_no_number_of_pieces():
    for line in ("9-inch pie crust", "1 1/2-inch piece ginger", "5cm/2in piece fresh ginger", "4 1/2\" thick pork chops", "1 in. piece ginger"):
        [[(_, value, _)]], left = said(line)
        assert value in (None, "1") and left, line
    for line in ("5-centimeter piece ginger", "5 centimetre piece ginger", "9-by-13-inch pie crust",
                 "9- to 10-inch pie crust", "9\N{NON-BREAKING HYPHEN}inch pie crust", "9\N{EN DASH}inch pie crust"):
        [[(_, value, _)]], left = said(line)
        assert value == "1" and len(left) == 1, line
    # "2 1/2-inch pieces" may be two pieces or pieces of 2½ inches.
    assert said("2 1/2-inch pieces ginger") == ([[("ginger", None, None)]], ["2 1/2-inch pieces"])
    # A word that only begins like a length is none.
    assert said("12 in-shell clams") == one("in-shell clams", "12")


@pytest.mark.parametrize("line", ["3 x 12-inch flour tortillas", "2 x 5cm piece moonroot", "2x9-inch pie crust", "9 x 13-inch pie crust",
                                  "4 1/2-inch thick moonroot", "3 - 9-inch flour tortillas"])
def test_a_number_before_a_length_may_be_how_many(line):
    [[(_, value, _)]], left = said(line)
    assert value is None and left


def test_a_length_after_or_takes_no_amount_of_another_food(alice):
    count(alice, "food:fresh-ginger", "200")
    assert said("100 g galangal or 5cm ginger") == ([[("galangal", "100", "g"), ("ginger", None, None)]], ["5cm"])
    assert judged(of(alice, written(alice, "Dish", "100 g galangal or 5cm ginger")))[0] == "unsure"
    assert matched(alice, "1 tbsp fresh ginger or 1-inch turmeric") == [["food:fresh-ginger", None]]
    assert said("1 tbsp honey or 1-inch piece ginger") == ([[("honey", "1", "tbsp"), ("ginger", "1", "piece")]], ["1-inch"])
    assert said("1 cup buttermilk or plain yogurt")[0] == [[("buttermilk", "1", "cup"), ("plain yogurt", "1", "cup")]]


def test_what_may_be_how_many_is_a_doubt(alice):
    presence(alice, "food:fresh-ginger", "available")
    sure, doubt = written(alice, "Sure", "2-by-3-inch piece ginger"), written(alice, "Doubt", "2 x 5cm piece ginger")
    assert [judged(of(alice, made))[0] for made in (sure, doubt)] == ["ready", "unsure"]


def test_no_plan_or_list_counts_nine_crusts(alice):
    crust = food(alice, "Pie crust")["id"]
    saved(alice.post(f"/api/catalog/foods/{crust}/approve", json={"operation_id": "approve"}))
    quantity_mode(alice, crust)
    count(alice, crust, "1", "unit")
    made = written(alice, "Pie", "9-inch pie crust")
    assert reading(made)["requirements"][0]["choices"][0]["food_id"] == crust
    assert reading(made)["requirements"][0]["choices"][0]["amount"]["value"] == "1"
    assert judged(of(alice, made))[:3] == ("ready", [], 1)
    planned = plan(alice, made, "2")["requirements"][0]["choice"]["amount"]
    assert planned["value"] == "2"
    assert [(each["name"], each["amount"], each["unit"]) for each in listed(alice, made, "2")] == [("Pie crust", "1", "unit")]


def test_a_temperature_is_no_amount():
    """"C" is a cup on a line, and a degree in a step."""
    assert written_in([], "Bake at 180 C for 20 minutes.") == []
    line = {"id": "a", "text": "2 C flour"}
    assert written_in([line], "Bake at 180 C for 20 minutes.") == []


# --- Words around a food ------------------------------------------------------

def test_two_ways_to_prepare_one_food():
    [[carrots]] = [each.choices for each in interpret("1 lb shredded or julienned carrots").requirements]
    assert (carrots.food, carrots.amount.value, carrots.amount.unit) == ("carrots", "1", "lb")


AROUND = {
    "1 lb shredded or julienned carrots": ("food:carrot", ["shredded or julienned"], None),
    "2 cups packed spinach": ("food:spinach", ["packed"], None),
    "2 cups strawberries for the topping": ("food:strawberry", [], "for the topping"),
    "2 cups flour and more for dusting": ("food:flour", [], "and more for dusting"),
    "2 cups milk and a little for brushing": ("food:milk", [], "and a little for brushing")}


def test_words_around_a_food_find_it(alice):
    assert {line: matched(alice, line) for line in AROUND} == {line: [[identity]] for line, (identity, _, _) in AROUND.items()}


@pytest.mark.parametrize("line", AROUND)
def test_words_taken_off_have_a_place(alice, line):
    made = reading(create(alice, line))
    [[choice]] = [need["choices"] for need in made["requirements"]]
    assert (choice["food_id"], choice["preparation"], choice["purpose"]) == AROUND[line]
    assert made["unresolved"] == [] and not choice.get("state") and made["source_text"] == line


@pytest.mark.parametrize("line", list(AROUND)[1:])
def test_a_complete_diagram_still_saves(alice, line):
    made = saved(diagram(alice, line, "2"), 201)
    assert foods(made) == [[[AROUND[line][0]]]]
    assert saved(put(alice, made))["revision_id"] == made["revision_id"]


def test_two_sizes_are_one_food(alice):
    made = reading(create(alice, "7 extra-large or jumbo eggs"))
    [[eggs]] = [need["choices"] for need in made["requirements"]]
    assert (eggs["food_id"], eggs["amount"]["value"], eggs["size"], made["unresolved"]) == ("food:egg", "7", "extra-large or jumbo", [])


def test_a_word_that_points_to_another_food(alice):
    assert matched(alice, "1 cup drained tomatoes") in (None, [[None]])
    assert matched(alice, "1 cup breadcrumbs, very fresh") in (None, [[None]])
    assert matched(alice, "400 g carton chopped tomatoes") in (None, [[None]])


def test_a_whole_spice_is_no_powder(alice):
    """With ground cinnamon in the cupboard, nobody has a piece of it."""
    whole = ("2-inch piece of cinnamon", "1 piece cinnamon", "1-inch piece turmeric", "2 pods vanilla", "1 pod of vanilla",
             "1-inch cinnamon", "1 inch turmeric", "1-inch chunk turmeric", "1 cinnamon, 2 inches long", "1-inch vanilla",
             "4 leaves lime", "6 sheets rice", "3 drops mint")
    assert [matched(alice, line) for line in whole if matched(alice, line) not in (None, [[None]])] == []
    assert matched(alice, "1-inch piece ginger") == [["food:fresh-ginger"]]
    assert matched(alice, "17 ears corn") == [["food:corn"]]


@pytest.mark.parametrize("line,name", [
    ("2 leaves basil", "fresh-basil"), ("3 stems parsley", "parsley"), ("3 leaves coriander", "cilantro"), ("4 pieces star anise", "star-anise"),
    ("2 pieces bread", "bread"), ("3 pods cardamom", "cardamom-pods"), ("1 dash cinnamon", "cinnamon"), ("1 packet cinnamon", "cinnamon")])
def test_a_food_that_comes_in_pieces_is_found(alice, line, name):
    assert matched(alice, line) == [["food:" + name]]


def test_drained_beans_are_beans(alice):
    assert matched(alice, "2 cups kidney beans, drained and rinsed") == [["food:kidney-beans"]]
    assert matched(alice, "1 cup lentils, drained") == [["food:lentils"]]


def test_drained_and_fresh_after_a_comma(alice):
    assert matched(alice, "1 cup tomatoes, drained") in (None, [[None]])
    assert matched(alice, "1 cup flour or breadcrumbs, fresh") == [["food:flour", None]]
    # Drained by itself says no more of a food that is not sold in cans as well as fresh.
    assert matched(alice, "4 tomatoes, drained") == [["food:tomato"]] and matched(alice, "1 cup drained chickpeas") == [["food:chickpeas"]]


# --- A further amount or food -------------------------------------------------

def plan(client, made, scale="1"):
    return saved(client.post(f"/api/recipes/{made['id']}/cooking-plan/preview", json={
        "base_revision": made["revision_id"], "version": 0, "scale": scale, "selections": {}, "checked": [], "component_choices": []}))


def listed(client, made, scale="1"):
    """One press on the recipe page, with what each item says."""
    return saved(client.post("/api/shopping-list/recipes", json={
        "operation_id": "press", "recipes": [{"recipe_id": made["id"], "scale": scale}]}))["items"]


def items(client, made, scale="1"):
    return [(each["name"], each["amount"], each["unit"], each["status"]) for each in listed(client, made, scale)]


def test_what_a_remark_becomes():
    assert said(SUM) == ([[("butter", "100 g + 200 g", None)]], [])
    assert said(TWO) == ([[("chicken breast", "1", "lb")], [("chicken broth", "2", "cup")]], [])


@pytest.mark.parametrize("line,food,left", [
    ("1 cup pasta, plus 1 cup cooking water", ("pasta", "1", "cup"), "plus 1 cup cooking water"),
    ("1 cup flour, plus 1/4 cup kneading", ("flour", "1", "cup"), "plus 1/4 cup kneading"),
    ("1 cup parsley, plus 2 sprigs garnish", ("parsley", "1", "cup"), "plus 2 sprigs garnish"),
    ("1 cup oat milk, and a little for brushing", ("oat milk", "1", "cup"), "and a little for brushing"),
    ("1 cup oat milk, plus 2 tbsp lukewarm", ("oat milk", "1", "cup"), "plus 2 tbsp lukewarm"),
    ("1 cup moonroot, and a small piece for garnishing", ("moonroot", "1", "cup"), "and a small piece for garnishing"),
    ("100 g butter, plus 2 knobs of it", ("butter", "100", "g"), "plus 2 knobs of it"),
    ("1 lemon, plus 1 tbsp zest", ("lemon", "1", None), "plus 1 tbsp zest")])
def test_what_is_no_food_of_its_own_stays_unread(line, food, left):
    assert said(line) == ([[food]], [left])


@pytest.mark.parametrize("line,unit", [
    ("1 cup moonroot and 2 sprigs for garnish", "cup"), ("100 g butter and 1 knob for the pan", "g"),
    ("100 g butter and 1 small knob for the pan", "g"), ("500 g moonroot and 1-inch piece", "g")])
def test_a_bare_measure_after_and_is_no_second_food(alice, line, unit):
    [[(food, total, was)]], _ = said(line)
    assert was == unit and " and " in food  # All of it stays in the name, so the line is in doubt.
    assert saved(diagram(alice, line, total, unit), 201)
    assert matched(alice, line) in (None, [[None]])


@pytest.mark.parametrize("line,first,second", [
    ("3 eggs and 2 yolks", ("eggs", "3", None), ("yolks", "2", None)), ("3 eggs and 2 yolks for brushing", ("eggs", "3", None), ("yolks", "2", None)), ("1 lemon and 1 tbsp zest", ("lemon", "1", None), ("zest", "1", "tbsp"))])
def test_a_part_after_and_is_still_a_second_food(line, first, second):
    assert said(line) == ([[first], [second]], [])


def test_a_further_amount_is_added_up(alice):
    count(alice, BUTTER, "100")
    made = written(alice, "Dish", SUM)
    assert judged(of(alice, made)) == ("missing", ["Butter"], 1, [])
    [row] = plan(alice, made)["stock_check"]["rows"]
    assert (row["needed"], row["allocated"], row["shortfall"]) == (["300", "300"], "100", "200")
    assert items(alice, made) == [("Butter", "200", "g", "missing")]


def test_a_second_food_is_needed_and_listed(alice):
    made = written(alice, "Dish", TWO)
    assert judged(of(alice, made)) == ("missing", ["Chicken breast", "Chicken broth"], 2, [])
    assert [(name, unit, status) for name, _, unit, status in items(alice, made)] == [
        ("Chicken breast", "g", "missing"), ("Chicken broth", "ml", "missing")]


def test_a_remark_counts_once_at_twice_the_size(alice):
    count(alice, BUTTER, "100")
    made = written(alice, "Dish", SUM)
    planned = plan(alice, made, "2")
    assert [(term["value"], term["unit"]) for term in planned["requirements"][0]["choice"]["amount"]["sum"]] == [("200", "g"), ("400", "g")]
    assert planned["requirements"][0]["display"] == "200 g + 400 g"  # As the print has it.
    assert items(alice, made, "2") == [("Butter", "500", "g", "missing")]
    other = recipe(alice, "Two foods", {"title": "Two foods", "ingredients": [{"text": TWO}]})
    needs = plan(alice, other, "2")["requirements"]
    chosen = [each["choice"]["amount"] for each in needs]
    assert [each["display"] for each in needs] == ["2 lb", "4 cups"]
    assert [(each["value"], each["unit"]) for each in chosen] == [("2", "lb"), ("4", "cup")]
    assert len(plan(alice, other, "2")["stock_check"]["rows"]) == 2


def test_an_unknown_second_food_is_unsure(alice):
    line = "100 g butter, plus 2 cups dashi"
    made = written(alice, "Dish", line)
    assert judged(of(alice, made)) == ("missing", ["Butter"], 1, [line])
    assert [(name, status) for name, _, _, status in items(alice, made)] == [("Butter", "missing"), ("dashi", "unsure")]
    count(alice, BUTTER, "500")
    assert judged(of(alice, made)) == ("unsure", [], 1, [line])


def test_another_household_names_no_second_food(platform, alice):
    bob = platform.register("bob")
    theirs = food(bob, "Dashi")
    saved(bob.post(f"/api/catalog/foods/{theirs['id']}/approve", json={"operation_id": "approve"}))
    line = "100 g butter, plus 2 cups dashi"
    assert foods(create(alice, line))[0] == [[BUTTER], [None]] and theirs["id"] not in read(alice, line, match=True).text
    assert foods(create(bob, line))[0] == [[BUTTER], [theirs["id"]]]


def test_a_second_food_is_no_choice_of_the_cook(platform, alice):
    assert foods(create(alice, TWO))[0] == [[CHICKEN], [BROTH]]
    assert envelopes(platform, "food.selected") == []


# --- Doubts -------------------------------------------------------------------

# What each line read as at 3a5b1b99, before this ticket.
AS_BEFORE = {
    # The word belongs to the name, or nobody can count it.
    "2 stick pretzels": one("stick pretzels", "2"), "4 bay leaves": one("bay leaves", "4"),
    "1 drop cookie dough": one("drop cookie dough", "1"), "Drop biscuits": one("Drop biscuits"), "4 tea bags": one("tea bags", "4"),
    "6 fish sticks": one("fish sticks", "6"), "2 cinnamon sticks": one("cinnamon sticks", "2"),
    "2 glugs milk": one("glugs milk", "2"), "2 bowls strawberries": one("bowls strawberries", "2"),
    # A tin makes it another food.
    "400 g tin tomatoes": one("tin tomatoes", "400", "g"),
    # Two foods, or a unit that may cover one of them.
    "2 sprigs thyme and rosemary": one("sprigs thyme and rosemary", "2"),
    "1 bag potatoes and 2 onions": ([[("potatoes", "1", "bag")], [("onions", "2", None)]], []),
    "Dash of salt and pepper": ([], ["Dash of salt and pepper"]),
    "1 cup red or yellow onion": ([[("red", "1", "cup"), ("yellow onion", "1", "cup")]], []),
    "1 cup dried or fresh cranberries": ([[("dried", "1", "cup"), ("fresh cranberries", None, None)]], []),
    "1 lb smoked or unsmoked bacon": ([[("smoked", "1", "lb"), ("unsmoked bacon", "1", "lb")]], []),
    # Drained or not, it is one food.
    "1 cup drained chickpeas": one("chickpeas", "1", "cup"), "1 cup drained spinach": one("spinach", "1", "cup"),
    # The remark proves neither a sum nor a food with an amount.
    "1 cup sugar, plus 2 tbsp for dusting": ([[("sugar", "1", "cup")]], ["plus 2 tbsp for dusting"]),
    "100 g butter, plus 2 tbsp butter": ([[("butter", "100", "g")]], ["plus 2 tbsp butter"]),
    "2 eggs, plus 1 egg": ([[("eggs", "2", None)]], ["plus 1 egg"]),
    "1 cup milk or cream, plus 1 cup sugar": ([[("milk", "1", "cup"), ("cream", "1", "cup")]], ["plus 1 cup sugar"]),
    "2 cups flour, plus more for dusting": ([[("flour", "2", "cup")]], ["plus more for dusting"]),
    # Not a purpose in the kitchen.
    "2 lemons for Friday": one("lemons for Friday", "2")}
STILL_UNSURE = {
    "A pound and a half of beef": one("A pound and a half of beef"), "1 bag of 6 lemons": one("bag of 6 lemons", "1"),
    "1 large egg plus 1 yolk": ([], ["1 large egg plus 1 yolk"]), "five spice powder": one("five spice powder"),
    "two percent milk": one("two percent milk")}
BEFORE_FOODS = {
    "4 bay leaves": [["food:bay-leaf"]], "2 cinnamon sticks": [["food:cinnamon-sticks"]], "1 cup drained chickpeas": [["food:chickpeas"]],
    "1 cup drained spinach": [["food:spinach"]], "1 bag potatoes and 2 onions": [["food:potato"], ["food:onion"]],
    "1 cup sugar, plus 2 tbsp for dusting": [["food:sugar"]], "2 cups flour, plus more for dusting": [["food:flour"]],
    "1 cup red or yellow onion": [[None, "food:yellow-onion"]], "1 cup milk or cream, plus 1 cup sugar": [["food:milk", "food:cream"]],
    "100 g butter, plus 2 tbsp butter": [[BUTTER]], "2 eggs, plus 1 egg": [["food:egg"]]}


@pytest.mark.parametrize("line", AS_BEFORE)
def test_these_lines_read_as_before(line):
    assert said(line) == AS_BEFORE[line]


@pytest.mark.parametrize("line", STILL_UNSURE)
def test_a_doubt_stays_a_doubt(line):
    assert said(line) == STILL_UNSURE[line]


def test_these_lines_save_the_foods_of_before(alice):
    assert {line: matched(alice, line) for line in BEFORE_FOODS} == BEFORE_FOODS


def test_no_line_that_reads_right_changed():
    """Every line that the app reads, as many foods and choices as a cook would read in it."""
    lines = {case["line"]: case["needs"] for case in CASES if case["result"] == "read"}
    assert len(lines) > 190
    for line, needs in lines.items():
        found = read_line(line)
        assert len(found.requirements) == len(needs), line
        assert [len(need.choices) for need in found.requirements] == [1 + len(need.get("or", [])) for need in needs], line


# The lines that the benchmark finds wrong, as it did before the ticket. A new one is a mistake.
WRONG = [{"1 pepper, diced", "1 stick cinnamon", "1 can tuna or salmon", "1 cup apple or orange juice", "1 tsp dried basil or oregano",
          "2 bun scallions, trimmed", "1 rack lamb, trimmed", "1 cut beef, trimmed", "1 bed lettuce, washed"},
         {"1 cup granulated sugar, plus 2 tablespoons for sprinkling", "4 boneless, skinless chicken breasts (about 2 lbs total)",
          "1 tsp each ground cumin, ground coriander and turmeric", "2 cups cooked, shredded chicken (from about 1 lb boneless breasts)",
          "1 tbsp fresh oregano or 1 tsp dried", "3 lb bone-in pork shoulder or 2 1/2 lb boneless", "1 dozen littleneck clams, scrubbed",
          "1 lb hot or sweet Italian sausage, casings removed", "1 large leek, white and light green parts only (or 2 small)"}]


# So many of them the app read right when the ticket was done. All that it read before are among them.
SURE = [{"rules": 103, "with_backup": 144}, {"rules": 44, "with_backup": 63}]


@pytest.mark.parametrize("corpus,wrong,sure", zip(CORPORA, WRONG, SURE), ids=[corpus["version"] for corpus in CORPORA])
def test_no_unsure_line_becomes_wrong(corpus, wrong, sure):
    cases = compare(corpus)["cases"]
    for reader in ("rules", "with_backup"):
        assert {case["line"] for case in cases if case[reader] == "wrong"} <= wrong
        assert sum(case[reader] == "read" for case in cases) >= sure[reader]


# --- The size of a container behind it -------------------------------------------

BEHIND = {  # The size of each one, and the same line with that size before its container.
    "1 can (15 oz) black beans": "1 (15 oz) can black beans", "1 can (14.5 ounces) diced tomatoes, drained": "1 (14.5 ounces) can diced tomatoes, drained",
    "1 package (8 oz) cream cheese, softened": "1 (8 oz) package cream cheese, softened", "1 jar (24-ounce) marinara sauce": "1 (24-ounce) jar marinara sauce",
    "1 can (14½ oz) of corn": "1 (14½ oz) can of corn", "2 cans (14 oz) tomatoes": "2 (14 oz) cans tomatoes",
    "2 cans (400 g) chickpeas": "2 (400 g) cans chickpeas", "3 packages (8 oz each) cream cheese": "3 (8 oz) packages cream cheese",
    "2 cups corn or 1 can (15 oz) peas": "2 cups corn or 1 (15 oz) can peas"}


@pytest.mark.parametrize("line", BEHIND)
def test_a_size_behind_its_container_is_that_of_one(line):
    behind, before = ({**without_ids(read_line(text).model_dump()), "source_text": None} for text in (line, BEHIND[line]))
    assert behind == before and behind["requirements"]


@pytest.mark.parametrize("line", [
    # Maybe the size of all of them together.
    "2 cans (28 oz total) tomatoes", "2 cans (14 oz) total tomatoes", "2 cans (14 oz) in total tomatoes", "2 cans (28 oz) tomatoes", "3 cans (15 oz) tuna", "2 packages (16 oz) cream cheese", "1/2 package (4 oz) cream cheese",
    "1 1/2 packages (12 oz) cream cheese", "2 sticks (1 cup) butter", "2 sticks (1/2 cup) butter",
    # A stick may be measured chopped, and one name may have an "or" in it.
    "1 stick (1/4 cup) celery", "1 package (3 oz) shrimp or crab boil", "1 can (15 oz) white or yellow hominy", "1 can (15 oz) beans or 1 1/2 cups cooked",
    "1 can (15 oz) coconut milk and 1 cup water", "1 can (15 oz) + 1 can (8 oz) tomatoes",
    "1 stick (1/2 cup) butter and 1 cup sugar", "1 stick (1/2 cup) butter & 2 eggs", "1 stick (1/2 cup) butter / margarine", "1 stick (1/2 cup) butter 4 oz"])
def test_a_size_that_may_mean_more_is_left_unread(line):
    assert said(line, read_line) == ([], [line])


def test_a_stick_of_butter_is_one_amount(alice):
    [need] = reading(create(alice, "1 stick (1/2 cup) butter"))["requirements"]
    [choice] = need["choices"]
    assert (choice["food_id"], choice["amount"]["value"], choice["amount"]["unit"], choice["amount"].get("sum")) == ("food:butter", "1", "stick", None)
    assert (choice["package"]["value"], choice["package"]["unit"], choice.get("equivalents")) == ("1/2", "cup", None)


# --- "Or" with a last word for both ---------------------------------------------

@pytest.mark.parametrize("line,first,second", [
    ("1 tbsp vegetable or canola oil", "vegetable-oil", "canola-oil"), ("olive or vegetable oil", "olive-oil", "vegetable-oil"),
    ("2 cups chicken or vegetable stock", "chicken-broth", "vegetable-broth"), ("1/4 cup lime or lemon juice", "lime-juice", "lemon-juice"),
    ("1 tbsp red or white wine vinegar", "red-wine-vinegar", "white-wine-vinegar"), ("2 tbsp olive or walnut oil, divided", "olive-oil", None),
    ("1 tbsp canola or peanut oil or butter", "canola-oil", "peanut-oil")])
def test_a_last_word_counts_for_both(alice, line, first, second):
    [[found]] = foods(create(alice, line))
    assert found[:2] == ["food:" + first, second and "food:" + second]


@pytest.mark.parametrize("line,names", [
    ("2 tbsp butter or olive oil", ["butter", "olive oil"]), ("1 cup milk or heavy cream", ["milk", "heavy cream"]),
    ("salt or soy sauce", ["salt", "soy sauce"]), ("1 cup white wine or chicken broth", ["white wine", "chicken broth"]),
    # A drink, a whole fruit, a weight of meat, two kinds of vinegar, and one food named twice.
    ("1 tbsp white wine or cider vinegar", ["white wine", "cider vinegar"]), ("1 lemon or lime juice", ["lemon", "lime juice"]),
    ("1 lb chicken or beef broth", ["chicken", "beef broth"]), ("1 tbsp white or red wine vinegar", ["white", "red wine vinegar"]),
    ("1 cup lemon or lemon juice", ["lemon", "lemon juice"]), ("2 tbsp chopped chicken or beef broth", ["chicken", "beef broth"]),
    ("2 lemons or 1/4 cup lime juice", ["lemons", "lime juice"]), ("1 cup almond or soy milk", ["almond", "soy milk"]),
    ("1 tsp orange or lemon zest or lemon juice", ["orange", "lemon zest", "lemon juice"]),
    # The remark has the size, not the food.
    ("1 tbsp butter or oil, plus more for the can (see note)", ["butter", "oil"])])
def test_other_last_words_stay_with_their_food(line, names):
    [need] = interpret(line).requirements
    assert [choice.food for choice in need.choices] == names


# --- Notes in brackets with a comma that stands there by mistake ----------------

ODD_NOTES = {  # What a site or a cook wrote, and the plain line that it is read as.
    "1 onion (, chopped)": "1 onion, chopped", "2 cloves garlic (,minced)": "2 cloves garlic, minced",
    "1 onion ( , chopped)": "1 onion, chopped", "1 onion (; chopped)": "1 onion, chopped", "1 onion, (, chopped)": "1 onion, chopped",
    "1/4 cup fresh basil (, chopped (about 6 leaves))": "1/4 cup fresh basil, chopped (about 6 leaves)",
    "red pepper flakes (, to taste)": "red pepper flakes, to taste", "rice noodles (, for serving)": "rice noodles, for serving",
    "salt and black pepper (, to taste)": "salt and black pepper, to taste",
    "1 onion (chopped, )": "1 onion (chopped)", "1 onion ((chopped))": "1 onion (chopped)", "2 tbsp honey ()": "2 tbsp honey"}


@pytest.mark.parametrize("line", ODD_NOTES)
def test_an_odd_comma_in_a_note_hides_no_food(alice, line):
    typed, plain = (saved(alice.post("/api/ingredients/interpret", json={"text": text, "match": True})) for text in (line, ODD_NOTES[line]))
    assert typed["source_text"] == line and without_ids({**typed, "source_text": ODD_NOTES[line]}) == without_ids(plain)
    made = create(alice, line)
    assert made["document"]["ingredients"][0]["text"] == line  # A typed line stays as it was typed.
    assert foods(made) == foods(create(alice, ODD_NOTES[line], key="plain"))


@pytest.mark.parametrize("line,way", [
    ("2 cloves garlic, minced or pressed", "minced or pressed"), ("2 cloves garlic (, minced or pressed)", "minced or pressed"),
    ("2 cloves garlic, pressed or minced", "pressed or minced"), ("2 cloves pressed or minced garlic", "pressed or minced")])
def test_pressed_is_a_way_to_cut_garlic(alice, line, way):
    made = create(alice, line)
    assert foods(made) == [[["food:garlic"]]]
    assert reading(made)["requirements"][0]["choices"][0]["preparation"] == [way]


def test_pressed_tofu_reads_as_before():
    assert said("8 oz pressed tofu") == one("pressed tofu", "8", "oz")
    assert said("pressed or silken tofu") == ([[("pressed", None, None), ("silken tofu", None, None)]], [])


@pytest.mark.parametrize("line", ["flour (1,5 kg)", "milk (,5 l)", "milk (, 5 l)", "milk (, ½ l)", "2 cups milk (warm)", "(, chopped)", "Bake.\n( ) Cool."])
def test_other_brackets_stay(line):
    assert repaired(line) == line


# --- Recipes from before, and the other readers -------------------------------

def as_yesterday(line):
    """The reading that the app saved for this line before the ticket: the first food alone, and the rest unread."""
    head, remark = line.split(", plus ")
    found = interpret(head).model_dump(exclude_none=True)
    return {**found, "source_text": line, "parser_version": "ingredient-rules-9", "unresolved": ["plus " + remark]}


def test_a_saved_recipe_keeps_its_readings(alice):
    old = {**as_yesterday(TWO), "automatic": None}
    old["requirements"][0]["choices"][0]["food_id"] = CHICKEN
    made = create(alice, {"text": TWO, "interpretation": old})
    kept = reading(made)
    assert kept["parser_version"] == "ingredient-rules-9" and foods(made) == [[[CHICKEN]]]
    # Read again and saved with the same words, nobody's choice is replaced.
    again = saved(put(alice, made, title="Dinner"))
    assert reading(again) == reading(now(alice, made)) == kept
    document = deepcopy(again["document"])
    document["ingredients"].append({"text": SUM})
    more = saved(put(alice, again, document, "more"))
    assert reading(more) == kept and reading(more, 1)["parser_version"].startswith(VERSION)
    # Other words are read by the rules of now.
    document = deepcopy(more["document"])
    document["ingredients"][0] = {"text": "2 lb chicken breast, plus 2 cups chicken broth"}
    assert foods(saved(put(alice, more, document, "words")))[0] == [[CHICKEN], [BROTH]]


def test_a_repeated_save_keeps_its_first_reading(alice, monkeypatch):
    first = {"operation_id": "one", "document": {"title": "Dish", "ingredients": [{"text": TWO}]}}
    with monkeypatch.context() as patch:
        # As a save from before the rules changed.
        patch.setattr("platform_app.automatic_foods.read_line", lambda text: Interpretation.model_validate(as_yesterday(text)))
        made = saved(alice.post("/api/recipes", json=first), 201)
    assert foods(made) == [[[CHICKEN]]] and reading(made)["parser_version"] == "ingredient-rules-9"
    assert saved(alice.post("/api/recipes", json=first), 201) == made


def test_a_step_follows_the_saved_reading():
    line = {"id": "a", "text": TWO, "interpretation": as_yesterday(TWO)}
    step = "Add 2 cups chicken broth."
    assert written_in([line], step) == ["2 cups"]
    # With today's reading both foods are the line's, and the amount is one of them.
    current = {**line, "interpretation": interpret(TWO).model_dump(exclude_none=True)}
    assert written_in([current], step) == [("2 cups", "a", "4 cup")]


@pytest.mark.parametrize("line,step,scaled,takes", [
    ("2 rosemary sprigs", "Add 2 rosemary sprigs.", "4", "4 sprig"), ("2 celery stalks", "Chop the celery stalks.", None, "4 stalk"),
    ("4 rashers bacon", "Fry 4 rashers bacon.", "8", "8 rasher"), ("2 c flour", "Add 2 c flour.", "4", "4 cup"),
    ("4 drops vanilla extract", "Add 4 drops vanilla extract.", "8 drop", "8 drop"),
    ("dash of hot sauce", "Add a dash of hot sauce.", "2 dash", "2 dash")])
def test_a_step_knows_the_unit_of_its_line(line, step, scaled, takes):
    """A step has fewer units than a line. It still finds the amount that is the line's own."""
    document = {"ingredients": [{"id": "a", "text": line}], "steps": [{"id": "s", "text": step}]}
    [found] = step_details.read(document, "2")
    assert [shown(each["amount"]) for each in found["written_amounts"]] == ([scaled] if scaled else [])
    assert [shown(each["amount"]) for each in found["ingredients"]] == [takes]
    # A line from before counts the pieces without a unit, and its steps read as they did.
    old = {**interpret(line).model_dump(exclude_none=True), "source_text": line}
    old["requirements"][0]["choices"][0].update(food=" ".join(line.split()[1:]), amount={"value": "2"})
    before = {**document, "ingredients": [{"id": "a", "text": line, "interpretation": old}]}
    assert all("unit" not in (each["amount"] or {}) or each["amount"]["unit"] is None
               for each in step_details.read(before, "2")[0]["written_amounts"])


def test_an_informal_measure_needs_its_line():
    """"A splash of milk" beside a cup of it is no splash of the line's own."""
    [found] = step_details.read({"ingredients": [{"id": "a", "text": "750 ml milk"}], "steps": [{"id": "s", "text": "Add a splash of milk."}]}, "2")
    assert [each["as_written"] for each in found["written_amounts"]] == [True]


@pytest.mark.parametrize("line", [TWO, SUM, "2 c flour", "9-inch pie crust"])
def test_the_route_reads_what_a_save_stores(alice, line):
    shown = saved(read(alice, line, match=True))
    made = reading(create(alice, line))
    if made is None:  # No food was found, so nothing is stored.
        assert "automatic" not in shown or not shown["automatic"]
        return
    assert shown["automatic"] is True and without_ids(shown) == without_ids(made)


def test_the_route_reads_both_foods(alice):
    shown = saved(read(alice, TWO, match=True))
    assert [[each["food_id"] for each in need["choices"]] for need in shown["requirements"]] == [[CHICKEN], [BROTH]]
    assert shown["parser_version"].startswith(VERSION) and shown["automatic"] is True


@pytest.mark.parametrize("line", [*UNITS, *MORE_UNITS, *ALONE, *MORE_ALONE, *LENGTHS, *AROUND, SUM, TWO, "2 1/2-inch pieces ginger",
                                  "1 cup drained tomatoes", "1 cup breadcrumbs, very fresh", "1 bag half and half", "1 jar peas and carrots",
                                  "7 extra-large or jumbo eggs", "1 cup tomatoes, drained"])
def test_the_backup_decides_nothing_here(line):
    """These read the same on a server without the library."""
    assert said(line, read_line) == said(line)


def test_an_import_with_a_second_food_can_be_finished(alice):
    """It waits for a cook, who splits the line or keeps it as one (B03B). No doubt is left either way."""
    page = card([TWO, "5 lemons"], ["Brown the chicken breast, then add the chicken broth and the lemons."])
    for key, answer in (("keep", "keep"), ("split", "split")):
        draft = opened(alice, page, key=key)
        assert [doubt["rule"] for doubt in draft["doubts"]] == ["two_foods"]
        document = deepcopy(draft["document"])
        if answer == "split":
            document["ingredients"][:1] = [{"text": "1 lb chicken breast"}, {"text": "2 cups chicken broth"}]
        reply = done(save(alice, draft, answers={"two_foods": answer}, document=document, key="save " + key))
        assert (reply["state"], reply["doubts"], reply["unmatched_food_count"]) == ("approved", [], 0)
        made = recipe_of(alice, reply)
        assert [identity for line in foods(made) for need in line for identity in need] == [CHICKEN, BROTH, "food:lemon"]
        assert not any(line["unresolved"] for line in made["document"]["ingredients"])


@pytest.mark.parametrize("line,place,food_id", [(SUM, 0, "food:unsalted-butter"), ("100 g butter, plus 2 cups dashi", 1, None)])
def test_another_food_leaves_every_amount(alice, line, place, food_id):
    """The one press of the ingredient sheet (U06A), on a sum and on a second food."""
    food_id = food_id or food(alice, "Dashi powder")["id"]
    made = create(alice, line)
    item = made["document"]["ingredients"][0]
    listed = alice.get(f"/api/recipes/{made['id']}/line-food", params={"ingredient_id": item["id"]}).json()
    assert (listed["problem"], listed["unsure"], [each["unread_amount"] for each in listed["choices"]]) == (None, False, [None] * (place + 1))
    changed = saved(alice.post(f"/api/recipes/{made['id']}/line-food", json={
        "operation_id": "choose", "base_revision": made["revision_id"], "ingredient_id": item["id"], "requirement": place, "choice": 0,
        "food_id": food_id}))
    needs = [reading(each)["requirements"] for each in (made, changed)]
    assert [[need["choices"][0]["amount"] for need in each] for each in needs][0] == [need["choices"][0]["amount"] for need in needs[1]]
    assert needs[1][place]["choices"][0]["food_id"] == food_id and reading(changed)["unresolved"] == []
