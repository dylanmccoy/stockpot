"""B03A: a saved recipe knows its foods without anyone choosing them."""
import pytest

from platform_app.ingredient_backup import read_line
from platform_app.ingredient_parser import interpret


def shown(line):
    """What the reader makes of a line: amount, unit, food and preparation of each choice, and the words left over."""
    reading = read_line(line)
    return [[(c.amount.value, c.amount.unit, c.food, c.preparation, c.state) for c in need.choices]
            for need in reading.requirements], reading.unresolved


# --- What the rules read ------------------------------------------------------

@pytest.mark.parametrize("line", [
    "11/2 cups buttermilk", "21/2 cups whole milk", "13/4 cups flour", "1-11/2 cups flour", "1 11/2 cups flour",
    "1 (141/2 oz) can diced tomatoes", "1 cup + 11/2 tbsp milk",
    "1.000 g flour", "1.500 ml milk", "1 cup flour (1.000 g)"])
def test_an_unproven_amount_stays_unread(line):
    assert (interpret(line).requirements, read_line(line).requirements) == ([], [])


@pytest.mark.parametrize("line,value,unit", [
    ("3/2 cups milk", "3/2", "cup"), ("11/16 oz yeast", "11/16", "oz"), ("1 1/2 cups milk", "3/2", "cup"),
    ("1.125 cups milk", "9/8", "cup"), ("2.205 lb ground beef", "441/200", "lb"), ("0.125 g saffron", "1/8", "g")])
def test_a_proven_amount_reads_as_before(line, value, unit):
    [[(amount, measure, *_)]], left = shown(line)
    assert (amount, measure, left) == (value, unit, [])


@pytest.mark.parametrize("line,amount,food,preparation", [
    ("1 cup finely chopped onion", ("1", "cup"), "onion", "finely chopped"),
    ("1 cup peeled and diced carrots", ("1", "cup"), "carrots", "peeled and diced"),
    ("2 tbsp very finely chopped fresh parsley", ("2", "tbsp"), "fresh parsley", "very finely chopped"),
    ("1 cup freshly grated Parmesan", ("1", "cup"), "Parmesan", "freshly grated"),
    ("2 thinly sliced green onions", ("2", None), "green onions", "thinly sliced"),
    ("1 can drained and rinsed chickpeas", ("1", "can"), "chickpeas", "drained and rinsed"),
])
def test_a_preparation_of_several_words(line, amount, food, preparation):
    assert shown(line) == ([[(*amount, food, [preparation], preparation + " before measuring")]], [])


@pytest.mark.parametrize("line,food", [
    ("1 cup roasted and chopped peanuts", "roasted and chopped peanuts"),
    ("1 cup dried and chopped apricots", "dried and chopped apricots"),
    ("1 cup peeled carrots", "peeled carrots"),
    ("1 cup finely ground coffee", "finely ground coffee")])
def test_words_that_may_make_another_food_stay_in_its_name(line, food):
    assert shown(line) == ([[("1", "cup", food, [], "")]], [])


@pytest.mark.parametrize("line,first,left", [
    ("8 cups water, or enough to cover", ("8", "cup", "water", [], ""), ["or enough to cover"]),
    ("1 tsp salt, or to taste", ("1", "tsp", "salt", [], ""), ["or to taste"]),
    ("1 tsp salt or more to taste", ("1", "tsp", "salt", [], ""), ["or more to taste"])])
def test_words_after_or_that_name_no_food(line, first, left):
    assert shown(line) == ([[first]], left)
