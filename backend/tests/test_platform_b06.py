"""B06 reads the times and amounts in each step. A wrong amount is worse than none."""
from fractions import Fraction
import json
from pathlib import Path
import sqlite3
import time

import pytest

from platform_app import step_details
from platform_app.ingredient_backup import read_line
from platform_app.plan_lines import resolve_plan
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform
from tests.test_platform_e07a import dish_of, opened, previewed, send

EXAMPLES = json.loads((Path(__file__).parent / "fixtures" / "step_details_b06.json").read_text(encoding="utf-8"))["cases"]


def document(lines, steps, **fields):
    """Ingredient lines `i0`, `i1`, … and steps `s0`, `s1`, … A line can be its text or its fields."""
    return {"ingredients": [{"id": f"i{n}", **(line if isinstance(line, dict) else {"text": line})} for n, line in enumerate(lines)],
            "steps": [{"id": f"s{n}", "text": text} for n, text in enumerate(steps)], **fields}


def graph(*shares, total="100", unit="g", complete=True):
    """A diagram of `i0`, with a (step, input) for each share."""
    return {"complete": complete, "totals": [{"ingredient_id": "i0", "quantity": total, "unit": unit}] if total else [],
            "actions": [{"id": f"a{n}", "step_id": step, "label": "Do", "prerequisites": [], "outputs": [],
                         "inputs": [{"source": "ingredient", "source_id": "i0", **share}]} for n, (step, share) in enumerate(shares)]}


BUTTER = graph(("s0", {"quantity": "30", "scale_mode": "fixed"}), ("s1", {"remainder": True}))


def shown(amount):
    """An amount as short text: "2 tbsp", "4-6 tbsp", "2 cup + 4 tbsp"."""
    if amount is None:
        return None
    return " + ".join(f"{term['value'] or term['min'] + '-' + term['max']} {term['unit'] or ''}".strip()
                      for term in amount.get("sum") or [amount])


def own(lines, steps, scale="1", **fields):
    """The amounts each step takes, by ingredient. A step lists only what it names for certain or draws."""
    return [{each["ingredient_id"]: shown(each["amount"]) for each in step["ingredients"]}
            for step in step_details.read(document(lines, steps, **fields), scale)]


def written(lines, text, scale="2", **fields):
    """The amounts written in the first step: (words, ingredient, scaled amount), or the words alone where as written."""
    found = step_details.read(document(lines, [text], **fields), scale)[0]["written_amounts"]
    for each in found:
        assert each["as_written"] == (each["amount"] is None) == (each["ingredient_id"] is None)
    return [text[each["start"]:each["end"]] if each["as_written"] else
            (text[each["start"]:each["end"]], each["ingredient_id"], shown(each["amount"])) for each in found]


def seconds(text):
    return [(each["min_seconds"], each["max_seconds"]) for each in step_details.read(document([], [text]))[0]["times"]]


# Times


@pytest.mark.parametrize("text,low,high", [
    ("Bake for 25-30 minutes", 1500, 1800), ("Bake 1 hour 10 minutes", 4200, 4200), ("Wait a minute", 60, 60),
    ("Add 1 more minute", 60, 60), ("Rest half an hour", 1800, 1800), ("an hour and a half", 5400, 5400), ("1½ hours", 5400, 5400),
    ("1.5 hours", 5400, 5400), ("1-1/2 hours", 5400, 5400), ("1 hour and 10 minutes", 4200, 4200), ("twenty-five minutes", 1500, 1500),
    ("45 seconds to 1 minute", 45, 60), ("1 to 1 1/2 hours", 3600, 5400), ("5 or 6 minutes", 300, 360),
    ("1 hour to 1 hour 30 minutes", 3600, 5400), ("cook 1 hr. 20 min.", 4800, 4800), ("1 hour 10-15 minutes", 4200, 4500),
    ("Bake at 350 degrees for 25 minutes", 1500, 1500), ("Bake at 350, 25 minutes", 1500, 1500), ("between 5 and 7 minutes", 300, 420),
    ("three quarters of an hour", 2700, 2700), ("a half hour", 1800, 1800), ("two and a half hours", 9000, 9000),
    ("5 to 10 more minutes", 300, 600), ("another 5 minutes, stirring", 300, 300), ("10min", 600, 600), ("1 h 30 min", 5400, 5400),
    ("at least 4 hours or overnight", 14400, 14400), ("20 minutes or until golden", 1200, 1200), ("a 10-minute rest", 600, 600),
    ("Let rest for 10 minutes before slicing", 600, 600), ("5 minutes per side", 300, 300), ("after 10 minutes reduce to 350°F", 600, 600),
    ("Cook 10 minutes and add 2 cups stock", 600, 600), ("1 minute and a half", 90, 90), ("⅓ hour", 1200, 1200), ("7 minutes; 2 eggs", 420, 420),
    ("Cook for 3/4 of an hour", 2700, 2700), ("Cook 45 min. to 1 hr.", 2700, 3600), ("Bake 20 min. Cool.", 1200, 1200), ("WAIT FİVE MINUTES.", 300, 300),
    ("Simmer 1/2 hour", 1800, 1800), ("Simmer 1/2 minute", 30, 30), ("Bake 1 1/2 to 2 hours", 5400, 7200), ("Bake at 400° 20 minutes", 1200, 1200),
    ("Simmer 1 hour, stirring every 5 minutes", 3600, 3600), ("168 hours", 604800, 604800), ("1 second", 1, 1),
])
def test_times_are_read_whole(text, low, high):
    assert seconds(text) == [(low, high)]


@pytest.mark.parametrize("text", [
    "Heat to 350 degrees", "1:30 hours", "an hour or two", "a minute or two", "2 x 5 minutes", "30-25 minutes", "15-20 to 25 minutes",
    "5, 10 or 15 minutes", "10 minutes or 15", "10 minutes (or 15)", "one hundred and twenty minutes", "11⁄2 hours", "1,5 hours", "1 hour 90 minutes",
    "1 hour, 10 minutes", "a few minutes", "a couple of minutes", "overnight", "every 5 minutes", "every 10 to 15 minutes", "30-second intervals",
    "10 minutes per pound", "10 minutes for each pound", "10 minutes a pound", "10 minutes/lb", "up to 10 minutes", "less than 5 minutes",
    "10 minutes or less", "no more than 5 minutes", "within 2 hours", "the last 5 minutes", "with 5 minutes left", "5 minutes before serving",
    "Take it out 30 minutes before serving", "2 hours in advance", "increase the time by 5 minutes", "twice an hour", "2 minute steaks",
    "Roast 20 min. per lb.", "30 min./lb", "Take out 30 min. before serving", "10 min. or less", "2 hrs. ahead", "Transfer to a second bowl",
    "Heat another second skillet", "Cook 1 hour + 15 minutes", "Cook 1 hour plus 20 minutes", "Roast 20 minutes per 500 g plus 20 minutes",
    "Bake 1 & 1/2 hours", "1 & ½ hours", "Simmer 2 &1/2 hours", "a 15- to 20-minute simmer", "Bake 10- to 12-minutes", "15~20 minutes", "15 / 20 minutes",
    "15 & 20 minutes", "15to 20 minutes", "15 thru 20 minutes", "Bake for 20/25 minutes", "Bake 25/30 mins", "Fry for 3/4 minutes", "1/2 minutes per side",
    "45/60 min", "Braise 3/4 hours", "13-15 minutes to the pound", "BAKE SıX hundred MINUTES",
    "three-fifths of an hour", "1-minute oats", "2 days", "1 day 12 hours", "0.5 seconds", "169 hours", "Rest [unreadable] minutes, then 5 minutes",
])
def test_times_that_prove_no_wait_are_left_out(text):
    assert seconds(text) == []


def test_a_step_can_hold_several_times():
    assert seconds("Cook 5 minutes, or 8 minutes for well done") == []
    assert seconds("Boil 10 minutes, then bake 20 to 25 minutes and rest 5 minutes") == [(600, 600), (1200, 1500), (300, 300)]


@pytest.mark.parametrize("case", EXAMPLES, ids=[case["text"] for case in EXAMPLES])
def test_places_count_code_points(case):
    """The same file is cut by `stepDetails.test.ts` in the browser's own string type."""
    step, = step_details.read(document(case["ingredients"], [case["text"]]), "2")
    assert [{**each, "said": case["text"][each["start"]:each["end"]]} for each in step["times"]] == case["times"]
    assert [{"start": each["start"], "end": each["end"], "said": case["text"][each["start"]:each["end"]], "doubled": shown(each["amount"])}
            for each in step["written_amounts"]] == case["written_amounts"]


# Which step uses an ingredient


PANTRY = ["1 cup flour", "2 tbsp butter", "1 cup heavy cream", "1 lb pasta"]


@pytest.mark.parametrize("lines,text,sure,maybe", [
    (["2 tomatoes"], "Chop the tomatoes", "i0", ""), (["1 tomato"], "Chop the tomatoes", "i0", ""), (["1 cup berries"], "Add a berry", "i0", ""),
    (["2 tbsp olive oil", "1 onion"], "Heat the oil", "i0", ""), (["2 eggs"], "Slice the eggplant", "", ""),
    (["1 chicken", "2 cups chicken broth"], "Add the chicken broth", "i1", ""), (["1 chicken", "2 cups chicken broth"], "Add the chicken", "i0", ""),
    # A name inside other wording.
    (PANTRY, "Boil the pasta water", "", "i3"), (PANTRY, "Stir in the flour mixture", "", "i0"), (PANTRY, "Add the peanut butter", "", "i1"),
    (PANTRY, "Butter the pan", "", "i1"), (PANTRY, "Grease and flour a pan", "", "i0"), (PANTRY, "Lightly butter and flour the pan", "", "i0 i1"),
    (PANTRY, "Whip the cream", "i2", ""), (PANTRY, "Add the sour cream", "", "i2"), (PANTRY, "Heat a heavy pan", "", ""),
    (PANTRY, "Add the cream cheese", "", "i2"), (PANTRY, "Add butter-flavoured oil", "", "i1"),
    (["1 cup sugar"], "Add the brown sugar", "", "i0"), (["1 tsp red pepper"], "Add black pepper", "", "i0"),
    (["1 tsp dried basil"], "Add the fresh basil", "", "i0"), (["2 tbsp soy sauce"], "Pour the sauce over", "", "i0"),
    (["2 tbsp soy sauce"], "Add the soy sauce", "i0", ""),
    # A name that fits two.
    (["1 cup sugar", "2 tbsp sugar"], "Add the sugar", "", "i0 i1"), (["1 tbsp olive oil", "1 cup vegetable oil"], "Heat the oil", "", "i0 i1"),
    (["1 tbsp olive oil", "1 cup vegetable oil"], "Heat the olive oil", "i0", ""), (["1 cup sugar", "1 cup brown sugar"], "Add the sugar", "", "i0 i1"),
    (["1 cup sugar", "1 cup sugar (200 g)"], "Add the sugar", "", "i0 i1"),
    (["8 tbsp unsalted butter", "1 tbsp salted butter"], "Melt the unsalted butter", "i0", ""),
    (["8 tbsp unsalted butter", "1 tbsp salted butter"], "Melt the butter", "", "i0 i1"),
])
def test_a_step_uses_what_it_names(lines, text, sure, maybe):
    step, = step_details.read(document(lines, [text]))
    assert " ".join(each["ingredient_id"] for each in step["ingredients"]) == sure
    found = step_details.uses(document(lines, [text]))
    assert " ".join(name for name, steps in found.items() if (steps or steps is None) and name not in sure.split()) == maybe


def test_an_ingredient_goes_by_its_food_and_its_own_words():
    line = {"text": "8 oz spaghetti", "interpretation": {"source_text": "8 oz spaghetti", "requirements": [
        {"id": "r", "choices": [{"id": "c", "food": "Pasta", "food_id": "food:pasta", "amount": {"kind": "measured", "value": "8", "unit": "oz"}}]}]}}
    assert own([line], ["Boil the spaghetti"]) == [{"i0": "8 oz"}]
    assert own([line], ["Drain the pasta"]) == [{"i0": "8 oz"}]
    assert own([line], ["Boil the spaghetti", "Drain the pasta"]) == [{"i0": None}, {"i0": None}]


def test_another_word_of_the_name_may_be_the_ingredient():
    lines = ["1 cup parmesan cheese"]
    assert own(lines, ["Stir in the parmesan cheese"]) == [{"i0": "1 cup"}]
    assert own(lines, ["Stir in the parmesan cheese", "Top with the parmesan"]) == [{"i0": None}, {}]


def test_a_step_that_names_nothing_may_use_anything():
    lines = ["1 cup flour", "2 eggs", "1 cup sugar"]
    assert own(lines, ["Beat the eggs", "Whisk the dry ingredients"]) == [{"i1": None}, {}]
    assert own(lines, ["Beat the eggs", "Add everything"]) == [{"i1": None}, {}]
    assert own(lines, ["Beat the eggs", "Add the remaining ingredients", "Add the sugar"]) == [{"i1": "2"}, {}, {"i2": None}]
    assert own(lines, ["Beat the eggs", "Bake [unreadable]"]) == [{"i1": None}, {}]
    step = step_details.read(document(lines, ["Add 2 eggs [unreadable] for 5 minutes"]))[0]
    assert step == {"step_id": "s0", "times": [], "written_amounts": [], "ingredients": []}


def test_uses_lists_every_step_that_may_use_an_ingredient():
    lines = ["100 g butter", "2 eggs", "1 cup flour (120 g)", "1 lemon", {"text": "1 cup milk", "unresolved": True}]
    drawn = graph(("s2", {}), total=None, complete=False)
    assert step_details.uses(document(lines, ["Butter the pan", "Beat the eggs", "Bake", "Beat the egg mixture"], engineering=drawn)) == {
        "i0": ["s0", "s2"], "i1": ["s1", "s3"], "i2": None, "i3": [], "i4": None}
    assert step_details.uses(document(lines[1:2], ["Whisk all the ingredients", "Bake"])) == {"i0": ["s0"]}
    assert step_details.uses({}) == {}


@pytest.mark.parametrize("line,text", [
    ("3 eggs", "Whisk the yolks"), ("3 eggs", "Beat the whites until stiff"), ("4 cloves garlic", "Add the cloves"), ("1 cup yogurt", "Add the yoghurt"),
    ("2 chiles", "Slice the chillies"), ("1 cup bread crumbs", "Add the breadcrumbs"), ("1 cup breadcrumbs", "Add the bread crumbs"),
])
def test_uses_knows_other_words_for_the_same_thing(line, text):
    assert step_details.uses(document([line], [text])) == {"i0": ["s0"]}


# An ingredient that one step uses


def test_one_step_gets_the_whole_amount():
    assert own(["2 onions"], ["Chop the onions", "Fry the onions"]) == [{"i0": None}, {"i0": None}]
    lines = ["2-3 tbsp olive oil", "3 eggs", "1 cup plus 2 tbsp flour"]
    text = "Heat the olive oil. Beat in the eggs, one at a time, then the flour."
    assert own(lines, [text], "2") == [{"i0": "4-6 tbsp", "i1": "6", "i2": "2 cup + 4 tbsp"}]
    # A line that was read before gives what the cooking plan gives it.
    amount = {"kind": "measured", "value": "3", "unit": "cup"}
    line = {"text": "3 cups flour", "interpretation": {"source_text": "3 cups flour", "requirements": [
        {"id": "r", "choices": [{"id": "c", "food": "flour", "amount": amount}]}]}}
    read = document([line], ["Sift the flour"])
    planned, = resolve_plan(read, "3/2")["requirements"]
    found = step_details.read(read, "3/2")[0]["ingredients"][0]["amount"]
    assert found["value"] == planned["amount"]["value"] == "9/2" and found["unit"] == planned["amount"]["unit"] == "cup"


@pytest.mark.parametrize("text", [
    "Melt half the butter", "Melt 1/2 the butter", "Add some of the butter", "Add the remaining butter", "Add the butter. Reserve half.",
    "Add the butter, reserving 2 tbsp for the top", "Add the butter, setting some aside", "Add all but 2 tbsp of the butter", "Serve without the butter",
    "If using butter, add it", "Add more butter", "Add butter to taste", "Add the butter or some oil", "Use 50% of the butter",
    "Add two thirds of the butter", "Don't add the butter", "Add the butter (2 tbsp)", "Add butter as needed", "Add a little butter",
    "Add two-thirds of the butter", "Add three-quarters of the butter", "Add 2/3rds of the butter", "Add two-thirds the butter", "Add three fourths of the butter",
    "Add one-fifth of the butter", "Add an eighth of the butter", "Add 2 spoonfuls of butter", "Add a ladleful of the butter", "Add a small amount of butter",
    "Add a swirl of melted butter", "Add 3/4 of a cup of butter", "Add three-fifths of a cup of butter", "Spread with butter jelly",
    "Add double the butter", "Add another cup of butter",
    "Add the butter, keeping back a spoonful", "Add the butter, saving a handful for the top", "Add the butter, holding back a handful",
    "Add the butter, keeping a small handful", "Add the butter, setting aside a handful", "Mix in the butter. Keep a few leaves for garnish.",
    "Add the butter, but keep back some leaves", "Add the butter. Save a handful for sprinkling.", "Add the butter (reserve a handful for the top)",
    "Add the butter (saving a pinch for garnish)", "Add the butter, setting a spoonful aside", "Add the butter, saving a few sprigs for garnish",
    "Add the butter, saving 2 spoonfuls for the sauce", "Add a half-cup of butter", "Add 1/2-cup butter", "Add half the butter",
    "Add the butter, setting a spoonful to one side", "Add the butter, leaving a spoonful in the bag", "Add the butter, holding on to a cupful",
    "Add the butter, less a spoonful", "Add the butter (a scoop stays in the bag)", "Add the butter, with a spoonful held back",
    "Setting a spoonful to one side, add the butter", "Add the butter; you may not need all of it", "Add the butter, leaving what you need for the pan",
    "Butter the pan. Melt the butter.", "Add a knob of the good butter", "Add just enough butter to coat", "Add the butter and the rest later",
])
def test_a_part_or_a_condition_gives_no_amount(text):
    assert own(["100 g butter"], [text])[0].get("i0") is None


@pytest.mark.parametrize("text", [
    "Cut the butter in half and melt it", "Melt the butter, then cook for half an hour", "Add the butter, 1 tbsp at a time",
    "Melt all the butter until cool enough to handle", "Add the butter for the last 5 minutes", "Add the butter and pour in half the batter",
    "Melt the butter. Reserve 1 cup of the liquid.", "Melt the butter and set aside", "Set a skillet over medium heat and melt the butter",
    "Melt the butter, saving a little of the water", "Rub in the butter and make a well", "Add the butter and form a mound", "Add the butter and 7 g yeast to one side",
    "Melt the butter in a 9x13 pan", "Slice the butter 1/4 inch thick", "Shape the butter into 20 balls, 1 1/2 inches wide", "Melt the butter and stir with a wooden spoon", "Melt the butter at 350°F for a minute", "Melt the softened butter",
])
def test_other_parts_leave_the_whole_amount(text):
    assert own(["100 g butter"], [text]) == [{"i0": "100 g"}]


@pytest.mark.parametrize("later", [
    "Drizzle the rest over the top", "Drizzle the other half over", "Serve with the remaining", "Sprinkle some on top", "Add a little to each bowl",
    "Scatter the remaining herbs over", "Add everything",
])
def test_a_later_step_that_takes_what_is_left_makes_this_one_a_part(later):
    assert own(["2 tbsp olive oil"], ["Toss with the olive oil", later]) == [{"i0": None}, {}]


@pytest.mark.parametrize("later", [
    "Bake for the remaining 5 minutes", "Pour in the rest of the batter", "Turn half the pancakes", "Cook until thickened a little", "Cut in half and serve",
    "Serve with some bread", "Whisk in half a cup of water", "Pour in a third of a cup of water",
])
def test_a_later_step_about_something_else_leaves_the_whole_amount(later):
    assert own(["2 tbsp olive oil"], ["Toss with the olive oil", later]) == [{"i0": "2 tbsp"}, {}]


@pytest.mark.parametrize("line,first,later", [
    ("2 cups shredded mozzarella", "Layer the noodles and mozzarella", "Sprinkle with the cheese"), ("1/2 cup Parmesan", "Stir in the Parmesan", "Top with the cheeses"),
    ("4 scallions", "Stir in the scallions", "Garnish with green onions"), ("1/4 cup basil", "Add the basil", "Scatter the herbs over"),
    ("2 carrots", "Add the carrots", "Drain the vegetables"), ("1 lb penne", "Boil the penne", "Toss the pasta with the sauce"),
    ("1 cup vegetable stock", "Add the stock", "Pour in the broth"), ("1 cup samphire", "Add the samphire", "Add the vegetables"),
])
def test_an_everyday_name_may_be_the_ingredient(line, first, later):
    assert own([line, "1 cup flour"], [first, later]) == [{"i0": None}, {}]
    assert own([line, "1 cup flour"], [first, "Add the flour"])[0]["i0"]
    # A step that names one food clearly does not mean its namesake.
    assert own(["1 onion", "4 scallions"], ["Fry the onion", "Garnish with scallions"]) == [{"i0": "1"}, {"i1": "4"}]
    # "The remaining cheese" is about the cheese alone.
    assert own(["1 cup flour", "2 cups mozzarella", "1 cup ricotta"], ["Sift the flour", "Add the mozzarella", "Top with the remaining cheese"]) == [
        {"i0": "1 cup"}, {"i1": None}, {}]


def test_one_of_several_gives_no_amount():
    assert own(["3 eggs"], ["Crack an egg into the pan"]) == [{"i0": None}]
    assert own(["3 eggs"], ["Add the egg"]) == [{"i0": None}]
    assert own(["1 egg"], ["Add the egg"]) == [{"i0": "1"}]
    assert own(["2 tbsp oil, divided", "1 onion"], ["Heat 1 tbsp oil", "Add the remaining 1 tbsp oil and the onion"]) == [{"i0": None}, {"i0": None, "i1": "1"}]


@pytest.mark.parametrize("line,amount", [
    ("salt, to taste", None), ("1 tsp salt and 2 tsp pepper", None), ("1 cup milk or 2 cups cream", None), ("1 cup flour, divided", None),
    ("2 tbsp butter, plus more for the pan", None), ("2 cups flour and more for dusting", None), ({"text": "1 cup milk", "unresolved": True}, None),
    ({"text": "1 cup milk", "interpretation": {"needs_review": True, "source_text": "2 cups milk", "requirements": [
        {"choices": [{"food": "milk", "amount": {"value": "2", "unit": "cup"}}]}]}}, None),
    ({"text": "1 cup milk", "interpretation": {"needs_review": True, "source_text": "1 cup milk", "requirements": [
        {"choices": [{"food": "milk", "amount": {"value": "1", "unit": "cup"}}]}]}}, None),
    ("1 cup sugar (200 g)", None), ("2 cups flour, half for topping", None), ("1 cup flour, some for dusting", None), ("1 cup half-and-half", None), ("1 cup butter [unreadable]", None),
    ("1 lb potatoes, peeled and cut into chunks", "1 lb"), ("1 cup milk or cream", "1 cup"), ("1 tbsp extra virgin oil", "1 tbsp"),
])
def test_an_uncertain_line_gives_no_amount(line, amount):
    found = own([line], ["Add the salt, pepper, milk, flour, butter, sugar, oil and potatoes."])
    assert found[0].get("i0") == amount


# With an approved diagram


@pytest.mark.parametrize("scale", ["1", "2", "3/2", "7"])
@pytest.mark.parametrize("shares", [
    [("s0", {"quantity": "30", "scale_mode": "fixed"}), ("s1", {"remainder": True})],
    [("s0", {"quantity": "20", "scale_mode": "custom", "custom_factor": "3/2"}), ("s1", {"remainder": True})],
    [("s0", {"fraction": "1/4"}), ("s0", {"quantity": "10"}), ("s1", {"remainder": True})],
    [("s0", {"quantity": "30", "scale_mode": "fixed"}), ("s1", {"remainder": True, "scale_mode": "fixed"})],
    [("s0", {"quantity": "40"}), ("s1", {"quantity": "60"})],
    [("s0", {"quantity": "40", "scale_mode": "custom", "custom_factor": "2"}), ("s1", {"quantity": "60", "scale_mode": "custom", "custom_factor": "2"})],
])
def test_a_diagram_gives_each_step_its_share(shares, scale):
    line = {"text": "100 g butter, divided", "interpretation": {"source_text": "100 g butter, divided", "requirements": [
        {"id": "r", "divided": True, "choices": [{"id": "c", "food": "butter", "amount": {"kind": "measured", "value": "100", "unit": "g"}}]}]}}
    made = document([line], ["Melt some", "Add the rest"], engineering=graph(*shares))
    planned = {"s0": Fraction(), "s1": Fraction()}
    steps = {action["id"]: action["step_id"] for action in made["engineering"]["actions"]}
    for each in resolve_plan(made, scale)["engineering_inputs"]:
        planned[steps[each["action_id"]]] += Fraction(each["resolved_quantity"])
    found = step_details.read(made, scale)
    assert [(Fraction(step["ingredients"][0]["amount"]["value"]), step["ingredients"][0]["amount"]["unit"]) for step in found] == [
        (planned["s0"], "g"), (planned["s1"], "g")]


def test_what_a_diagram_holds_does_not_scale():
    lines, steps = ["100 g butter"], ["Melt some", "Add the rest"]
    assert own(lines, steps, "2", engineering=BUTTER) == [{"i0": "30 g"}, {"i0": "170 g"}]
    fixed = graph(("s0", {"quantity": "30", "scale_mode": "fixed"}), ("s1", {"remainder": True, "scale_mode": "fixed"}))
    assert own(lines, steps, "2", engineering=fixed) == [{"i0": "30 g"}, {"i0": "70 g"}]
    custom = graph(("s0", {"quantity": "20", "scale_mode": "custom", "custom_factor": "3/2"}), ("s1", {"remainder": True}))
    assert [own(lines, steps, scale, engineering=custom)[0] for scale in ("1", "2")] == [{"i0": "30 g"}] * 2
    alone = graph(("s0", {"scale_mode": "fixed"}), total=None)
    assert own(lines, ["Melt the butter"], "2", engineering=alone) == [{"i0": "100 g"}]


@pytest.mark.parametrize("scale", ["1/4", "3/10"])
def test_fixed_shares_above_the_total_do_not_fail_the_read(scale):
    lines, steps = ["100 g butter", "10 g salt"], ["Melt 30 g butter with the salt", "Add the rest of the butter"]
    first, second = own(lines, steps, scale, engineering=BUTTER)
    assert first == {"i0": None, "i1": shown({"value": str(10 * Fraction(scale)), "unit": "g"})} and second == {"i0": None}
    assert written(lines, "Melt 30 g butter", scale, engineering=graph(("s0", {"quantity": "30", "scale_mode": "fixed"}), ("s0", {"remainder": True}))) == ["30 g"]


def test_a_diagram_and_the_text_disagree():
    lines = ["100 g butter", "2 eggs"]
    # The text names the butter in a step that the diagram does not draw.
    assert own(lines, ["Melt it", "Add it", "Add the butter and eggs"], engineering=BUTTER) == [
        {"i0": "30 g"}, {"i0": "70 g"}, {"i0": None, "i1": "2"}]
    unstated = graph(("s0", {}), total=None)
    assert own(lines[:1], ["Melt the butter", "Serve"], "2", engineering=unstated) == [{"i0": "200 g"}, {}]
    assert own(lines[:1], ["Melt it", "Serve"], engineering=unstated) == [{"i0": None}, {}]
    assert own(lines[:1], ["Melt the butter", "Add butter"], engineering=unstated) == [{"i0": None}, {"i0": None}]
    twice = graph(("s0", {}), ("s1", {}), total=None, complete=False)
    assert own(lines[:1], ["Melt the butter", "Serve"], engineering=twice) == [{"i0": None}, {"i0": None}]


def test_an_unfinished_diagram_gives_only_stated_shares():
    lines, steps = ["100 g butter"], ["Melt some", "Add some", "Bake"]
    shares = ("s0", {"quantity": "30"}), ("s1", {"quantity": "40"})
    assert own(lines, steps, "2", engineering=graph(*shares, complete=False)) == [{"i0": "60 g"}, {"i0": "80 g"}, {}]
    for wrong in (None, "90", "60"):
        assert own(lines, steps, "2", engineering=graph(*shares, total=wrong, complete=False)) == [{"i0": None}, {"i0": None}, {}]
    assert own(["60 g butter"], steps, engineering=graph(*shares, total="60", complete=False)) == [{"i0": None}, {"i0": None}, {}]
    assert own(lines, steps, engineering=graph(*shares, ("s2", {}), complete=False)) == [{"i0": "30 g"}, {"i0": "40 g"}, {"i0": None}]
    unknown = graph(("s0", {"quantity": "30"}), ("gone", {"quantity": "40"}), complete=False)
    assert own(lines, steps[:1], engineering=unknown) == [{"i0": "30 g"}]


# Amounts written in a step


def test_a_written_amount_scales_in_its_place():
    assert written(["3 tbsp olive oil"], "Heat 1 tbsp olive oil") == [("1 tbsp", "i0", "2 tbsp")]
    assert written(["3 tbsp olive oil"], "Add 1 more minute") == []
    step = step_details.read(document(["2 eggs"], ["Whisk 2 eggs"]), "2")[0]["written_amounts"]
    assert step == [{"start": 6, "end": 7, "as_written": False, "ingredient_id": "i0", "amount": {
        "kind": "measured", "value": "4", "min": None, "max": None, "unit": None, "approximate": False}}]
    assert written(["1 cup milk"], "Add a cup of milk") == [("a cup", "i0", "2 cup")]
    assert written(["3 cups flour"], "Add 1 cup plus 2 tbsp flour") == [("1 cup plus 2 tbsp", "i0", "2 cup + 4 tbsp")]
    assert written(["4 tbsp oil"], "Heat 2 to 3 tbsp of the oil") == [("2 to 3 tbsp", "i0", "4-6 tbsp")]
    assert written(["1 cup sugar", "2 eggs"], "Beat 1 cup sugar with 2 large eggs") == [("1 cup", "i0", "2 cup"), ("2", "i1", "4")]


@pytest.mark.parametrize("text", [
    "Cut into 2-inch pieces", "Heat to 350°F", "Use a 2 quart dish", "Use a 9x13 pan", "Cut into 8 slices", "Add in 3 additions",
    "Heat a 12-inch skillet", "Buy a 3-lb chicken", "Go back to step 2", "Use a 4 quart Dutch oven", "Use a stick blender",
])
def test_sizes_and_pieces_are_no_amounts(text):
    assert written(["1 chicken", "3 eggs"], text) == []


@pytest.mark.parametrize("text,said", [
    ("Add 1 cup water", ["1 cup"]), ("Simmer until reduced to 1 cup", ["1 cup"]), ("Add 2 tbsp sugar", ["2 tbsp"]),
    ("Add 1 cup chicken broth", ["1 cup"]), ("Beat in 1 egg at a time", ["1"]), ("Melt 2 tbsp butter in each pan", ["2 tbsp"]),
    ("Add the flour (2 cups)", ["2 cups"]), ("Add 1 (14-ounce) can tomatoes", ["1 (14-ounce) can"]), ("Add 1-1/2 cups flour", ["1-1/2 cups"]),
    ("Add 60 g (2 oz) butter", ["60 g", "2 oz"]), ("Add 1 cup and 2 tbsp flour", ["1 cup", "2 tbsp"]), ("Add 1 lb 4 oz butter", ["1 lb", "4 oz"]),
    ("Add 1 cup flour plus 2 tbsp", ["1 cup", "2 tbsp"]), ("Add 11⁄2 cups flour", ["11⁄2 cups"]), ("Add 1 heaping tsp flour", ["1 heaping tsp"]),
    ("Fry in 1 tbsp butter. Repeat with the rest.", ["1 tbsp"]), ("Add 2 egg yolks", ["2"]), ("Add 1 cup to 2 cups flour", ["1 cup", "2 cups"]),
])
def test_other_amounts_never_scale(text, said):
    lines = ["1 chicken", "3 eggs", "4 cups flour", "1 can tomatoes", "200 g butter", "1 cup sugar", "2 tbsp sugar"]
    for scale in ("1", "2"):
        assert written(lines, text, scale) == said
    # Nobody knows whether such an amount is the whole of its ingredient.
    assert not any(amount for amount in own(lines, [text])[0].values())


@pytest.mark.parametrize("text,said", [
    ("Whisk 1 & 1/2 cups flour", ["1/2 cups"]), ("Add one and three-quarter cups flour", [("one and three-quarter cups", "i0", "7/2 cup")]),
    ("Add three quarter cup flour", [("three quarter cup", "i0", "3/2 cup")]), ("Add 2~3 tbsp flour", ["3 tbsp"]), ("Add 2 / 3 cups flour", ["3 cups"]),
    ("Add 1/ 2 cup flour", ["2 cup"]), ("Add 2/3 cup flour", [("2/3 cup", "i0", "4/3 cup")]), ("Add 2/3 tbsp flour", ["2/3 tbsp"]),
    ("Add 1 tbsp. flour", [("1 tbsp", "i0", "2 tbsp")]),
    # Only a part of it, with no measure.
    ("Add 1/3 flour and mix", []), ("Add half flour", []), ("Add three quarters flour", []), ("Add 1/2 onion", [("1/2", "i1", "1")]),
])
def test_a_number_is_read_whole_or_as_written(text, said):
    assert written(["9 cups flour", "1 onion"], text) == said


@pytest.mark.parametrize("text", [
    "Spoon 1/4 cup beef onto the center of a tortilla. Roll up.", "Fill the taco shells with 1/4 cup beef", "Shape 1/4 cup beef into a ball",
    "Scoop 1/4 cup beef and shape into a patty", "To serve, place 1/4 cup beef on a plate", "For one serving, use 1/4 cup beef",
    "For the omelette, whisk 1/4 cup beef", "Heat 1/4 cup beef in a tortilla",
])
def test_an_amount_for_one_piece_never_scales(text):
    lines = ["2 cups beef", "8 tortillas"]
    assert written(lines, text) == ["1/4 cup"]
    # Written out in full, the amount is for the whole batch.
    assert written(["1/4 cup beef", "8 tortillas"], text) == [("1/4 cup", "i0", "1/2 cup")]


MELT = "Melt 1 tbsp butter in a skillet. Add 2 eggs and cook until set."


@pytest.mark.parametrize("steps", [
    ["For each cocktail, fill a shaker with ice. Add 1 tbsp butter and 2 eggs."], ["Make one omelet at a time. " + MELT], ["Make one omelet at a time.", MELT],
    ["To make each sandwich, layer 1 slice of cheese. " + MELT], ["For each serving, beat 2 eggs.", "Melt 1 tbsp butter in a skillet."],
    ["Melt 1 tbsp butter. Add 1 tortilla and cook; keep warm while you cook the others."], [MELT, "Make the rest of the sandwiches."],
    [MELT, "Make 3 more omelets."], [MELT, "Continue until the batter is gone."], [MELT, "Melt it while you make the next omelet."],
    [MELT, "Do this four times."], [MELT, "Carry on with the others."], [MELT, "Now cook the other three."], [MELT, "You should get 4 omelets."],
    ["Each person gets an omelet.", MELT], ["Work with a single tortilla.", MELT], ["Cook in four rounds.", MELT],
    ["Heat 1 tbsp butter in a nonstick skillet. Pour in 1/4 cup batter and swirl. Cook until golden."],
    # Nothing says how often, and two lines are used only in part.
    [MELT],
])
def test_a_part_of_a_line_scales_only_where_it_is_taken_once(steps):
    found = step_details.read(document(["4 tbsp butter", "8 eggs", "8 tortillas"], steps), "2")
    assert not [each for step in found for each in step["written_amounts"] if not each["as_written"]]


def test_most_of_a_line_is_taken_once():
    # The salt goes in with most of the flour, and the butter does not.
    lines = ["2 cups flour", "2 tsp salt", "4 tbsp butter", "8 eggs", "2 cups spinach"]
    assert written(lines, "Whisk 2 cups flour, 1 tsp salt. Rest a dough. Melt 1 tbsp butter in a skillet for each.") == [
        ("2 cups", "i0", "4 cup"), ("1 tsp", "i1", "2 tsp"), "1 tbsp"]
    assert written(lines, "Beat 8 eggs, heat 1 tbsp butter and add 1/2 cup spinach. Finish the other three.") == [("8", "i3", "16"), "1 tbsp", "1/2 cup"]
    assert written(["4 cups cheddar"], "Scatter 3 cups cheddar over the slices") == [("3 cups", "i0", "6 cup")]


@pytest.mark.parametrize("later", ["Repeat with the remaining dough", "Make three more the same way", "Do the same with the others", "Repeat to make 8"])
def test_a_later_step_that_repeats_an_earlier_one(later):
    def amounts(line):
        first = step_details.read(document([line, "2 eggs"], ["Melt 1 tbsp butter with 2 eggs", "Fold", later, "Melt 1 tbsp butter"]), "2")[0]
        return [shown(each["amount"]) for each in first["written_amounts"]]
    assert amounts("8 tbsp butter") == [None, "4"]
    assert amounts("2 tbsp butter") == ["2 tbsp", "4"]


@pytest.mark.parametrize("line,text", [
    ("2 tbsp butter", "Melt 2 tbsp butter in each pan"), ("3 tbsp butter", "Melt 2 tbsp butter in each pan"), ("1 egg", "Beat in 1 egg at a time"),
])
def test_each_is_as_written_even_for_the_whole_line(line, text):
    assert len(written([line], text)) == 1 and isinstance(written([line], text)[0], str)


@pytest.mark.parametrize("line", ["1 tbsp butter, and extra", "1 tbsp butter, plus more for the skillet", "1 tbsp butter, plus extra", "1 tbsp butter and additional for the pan",
                                  *(f"1 tbsp butter, {more}" for more in (
                                      "plus some for the pan", "plus a little for the skillet", "plus a knob for frying", "as needed", "plus butter for frying",
                                      "at least", "to start", "for the first batch", "plus 1 tsp for the pan", "with a little for the pan"))])
def test_a_line_with_more_of_it_has_no_total(line):
    found = step_details.read(document([line, "2 eggs"], ["Melt 1 tbsp butter in a large skillet. Add a few dumplings.", "Cook the rest, adding more butter."]), "2")
    assert [shown(each["amount"]) for each in found[0]["written_amounts"]] == [None]


@pytest.mark.parametrize("line,text", [
    ("2 tbsp butter, softened", "Beat 2 tbsp butter with zest"), ("2 tbsp oil, divided", "Whisk 2 tbsp oil with zest"),
    ("1 lb potatoes, peeled and cut into 1-inch chunks", "Boil 1 lb potatoes until a knife slides in"),
    ("1 cup walnuts, toasted and chopped", "Fold 1 cup walnuts into the batter with zest"),
])
def test_a_line_that_says_how_it_is_prepared_has_a_total(line, text):
    assert [amount for _, _, amount in written([line], text)] == [{"2": "4 tbsp", "1": "2 lb" if "lb" in line else "2 cup"}[line[0]]]


@pytest.mark.parametrize("line,text,amount", [
    ("1 cup (240 ml) milk", "Whisk 3/4 cup milk into a dough", "3/2 cup"), ("2 cups (250 g) flour", "Whisk 2 cups flour into a dough", "4 cup"),
    ("1 cup (2 sticks) butter, softened", "Whisk 1 cup butter into a dough", "2 cup"), ("2 cups water (about 480 ml)", "Whisk 2 cups water into a dough", "4 cup"),
    ("1 (14 oz) can tomatoes", "Whisk 1 can tomatoes into a dough", "2 can"),
    ("1 cup butter (240 g), plus more for the pan", "Whisk 1 cup butter into a dough", None), ("2 cups (250 g) flour", "Whisk 1/2 cup flour into a dough", None),
])
def test_a_line_that_says_its_amount_twice_has_a_total(line, text, amount):
    saved = {"text": line, "interpretation": read_line(line).model_dump()}
    found = step_details.read(document([saved], [text, "Shape 8 rolls"]), "2")[0]["written_amounts"]
    assert [shown(each["amount"]) for each in found] == [amount]


def test_an_amount_that_ends_a_step_is_read():
    for text in ("Pour in 1 cup warm.", "Simmer until you have 1 cup cooked.", "Stir in 2 tbsp softened", "Top with 1 cup of the remaining"):
        assert len(written(["1 cup milk"], text)) == 1, text
    assert written(["4 apples"], "Brush with 2 tbsp apple jelly") == ["2 tbsp"]
    assert written(["2 cups milk"], "Add 3/4 of a cup of milk") == [("3/4 of a cup", "i0", "3/2 cup")]
    assert written(["2 cups milk"], "Add three-quarters of a cup of milk") == [("three-quarters of a cup", "i0", "3/2 cup")]


def in_a_diagram(steps, drawn, scale="2", line="100 g butter"):
    found = step_details.read(document([line, "8 eggs"], steps, engineering=drawn), scale)
    return [shown(each["amount"]) for step in found for each in step["written_amounts"]]


FIXED = graph(("s0", {"quantity": "30", "scale_mode": "fixed"}), ("s1", {"remainder": True, "scale_mode": "fixed"}))
EVEN = graph(("s0", {"quantity": "30"}), ("s1", {"remainder": True}))
CUSTOM = graph(("s0", {"scale_mode": "custom", "custom_factor": "3"}))


def test_a_written_amount_follows_the_diagram():
    assert in_a_diagram(["Melt 30 g butter", "Add 70 g butter"], BUTTER) == ["30 g", "170 g"]
    assert in_a_diagram(["Melt 30 g butter", "Add 70 g butter"], BUTTER, "1/4") == [None, None]
    # Its own share needs no more proof.
    assert in_a_diagram(["Melt 30 g butter", "Make the rest of the sandwiches"], EVEN) == ["60 g"]
    # These are no shares. They add up to the line, or are most of it.
    assert in_a_diagram(["Melt 20 g butter", "Add 80 g butter"], EVEN) == ["40 g", "160 g"]
    assert in_a_diagram(["Melt 20 g butter", "Add 80 g butter"], FIXED) == ["20 g", "80 g"]
    assert in_a_diagram(["Melt 60 g butter", "Bake"], EVEN) == ["120 g"]
    assert in_a_diagram(["Melt 60 g butter", "Bake"], CUSTOM) == ["180 g"]
    # The shares scale differently, so nobody can tell how 20 g or 60 g does.
    assert in_a_diagram(["Melt 20 g butter", "Add 80 g butter"], BUTTER) == [None, None]
    assert in_a_diagram(["Melt 60 g butter", "Bake"], BUTTER) == [None]
    # An ingredient that is not drawn follows the scale.
    assert in_a_diagram(["Beat 8 eggs for the first omelet", "Bake"], EVEN) == ["16"]


@pytest.mark.parametrize("drawn", [EVEN, FIXED, CUSTOM, BUTTER])
@pytest.mark.parametrize("steps", [
    ["Melt 10 g butter", "Make the rest of the sandwiches"],
    ["Melt 10 g butter", "Continue until batter is gone"],
    ["For each cocktail, chill a glass", "Stir in 10 g butter"],
    ["Melt 10 g butter", "Repeat with the others"],
    ["Melt 10 g butter", "Beat in the eggs, one at a time"],
    ["Spread 10 g butter on the toast", "Bake"],
    ["Roll out the dough with 10 g butter", "Bake"],
    ["Fill the shells with 10 g butter", "Bake"],
    ["Melt 10 g butter in each pan", "Bake"],
    ["For one serving, melt 10 g butter", "Bake"],
])
def test_a_diagram_does_not_prove_that_an_amount_is_used_once(steps, drawn):
    assert in_a_diagram(steps, drawn) == [None]


def test_only_a_saved_reading_comes_from_the_backup():
    """The diagram and its conversion read a line without one by the rules alone too (B13-A21)."""
    line = "2 cups water (about 480 ml)"
    assert own([line], ["Boil the water"], "2") == [{}]
    assert own([{"text": line, "interpretation": read_line(line).model_dump()}], ["Boil the water"], "2") == [{"i0": "4 cup"}]


def test_a_written_amount_that_differs_wins():
    lines = ["3 tbsp olive oil"]
    assert own(lines, ["Heat 1 tbsp olive oil"], "2") == [{"i0": None}]
    assert own(lines, ["Heat 9 tsp olive oil"]) == [{"i0": "3 tbsp"}]
    assert own(lines, ["Heat 3 tbsp olive oil, then 3 tbsp olive oil"]) == [{"i0": None}]
    assert own(["100 g butter"], ["Melt 20 g butter", "Add the rest"], engineering=BUTTER) == [{"i0": None}, {"i0": "70 g"}]


# The read


SOUP = {"title": "Soup", "ingredients": [{"text": "3 tbsp olive oil"}, {"text": "2 onions"}],
        "steps": [{"text": "Heat 1 tbsp olive oil for 5 to 7 minutes."}, {"text": "Fry the onions."}, {"text": "Serve."}]}


def rows(platform):
    with sqlite3.connect(platform.path) as db:
        return list(db.iterdump())


def test_the_read_keeps_every_field_it_had(platform):
    alice = platform.register()
    made = fixtures.recipe(alice, document=SOUP) | {"last_rating": None, "last_note": None, "tags": []}
    oil, onions = (line["id"] for line in made["document"]["ingredients"])
    steps = [line["id"] for line in made["document"]["steps"]]
    found = alice.get("/api/recipes/" + made["id"]).json()
    details = found.pop("step_details")
    assert found.pop("scale") == "1" and found == made
    assert alice.get("/api/recipes/" + made["id"], params={"scale": "1"}).json() == {**made, "scale": "1", "step_details": details}
    doubled = alice.get("/api/recipes/" + made["id"], params={"scale": "2"}).json()
    plain = {"kind": "measured", "min": None, "max": None, "approximate": False}
    assert doubled == {**made, "scale": "2", "step_details": [
        {"step_id": steps[0], "times": [{"start": 26, "end": 40, "min_seconds": 300, "max_seconds": 420}],
         "written_amounts": [{"start": 5, "end": 11, "as_written": False, "ingredient_id": oil, "amount": {**plain, "value": "2", "unit": "tbsp"}}],
         "ingredients": [{"ingredient_id": oil, "amount": None}]},
        {"step_id": steps[1], "times": [], "written_amounts": [],
         "ingredients": [{"ingredient_id": onions, "amount": {**plain, "value": "4", "unit": None}}]},
        {"step_id": steps[2], "times": [], "written_amounts": [], "ingredients": []}]}


def test_a_scale_is_checked(platform):
    alice = platform.register()
    url = "/api/recipes/" + fixtures.recipe(alice, document=SOUP)["id"]
    before = alice.get(url).json()
    for scale, onions in (("2", "4"), ("1.5", "3"), ("1/2", "1"), ("1000", "2000")):
        found = alice.get(url, params={"scale": scale}).json()
        assert found["scale"] == scale and found["step_details"][1]["ingredients"][0]["amount"]["value"] == onions
    for scale in ("0", "-1", "1001", "abc", "1/0", "1e3", "", "1.0000000000000000001"):
        refused = alice.get(url, params={"scale": scale})
        assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "invalid_request"), scale
    assert alice.get(url).json() == before


def test_saves_and_exports_stay_as_they_are(platform):
    alice = platform.register()
    made = fixtures.recipe(alice, document=SOUP)
    url, extra = "/api/recipes/" + made["id"], {"scale", "step_details"}
    body = {"operation_id": "edit", "base_revision": made["revision_id"], "document": {**made["document"], "title": "Stew"}}
    replies = [made, alice.put(url, json=body).json()]
    for action, path in (("archive", "/archive"), ("unarchive", "/unarchive")):
        replies.append(alice.post(url + path, json={"operation_id": action, "base_revision": replies[1]["revision_id"]}).json())
    replies.append(alice.post(url + "/restore", json={"operation_id": "restore", "base_revision": replies[1]["revision_id"],
                                                      "revision_id": made["revision_id"]}).json())
    replies.append(alice.post(url + "/variants", json={"operation_id": "fork", "base_revision": replies[-1]["revision_id"],
                                                       "revision_id": made["revision_id"]}).json())
    for reply in replies:
        assert reply["document"]["steps"] and not extra & reply.keys(), reply
    for kind in ("yaml", "json"):
        assert "step_details" not in json.dumps(alice.get(url + "/export", params={"format": kind}).json())


def test_reading_an_old_recipe_changes_nothing(platform):
    alice = platform.register()
    made = fixtures.recipe(alice, document=SOUP)
    old = {"version": 1, "title": "Old soup", "ingredients": [{"id": "a", "text": "2 onions"}], "steps": [{"id": "b", "text": "Fry the onions 5 minutes."}]}
    with sqlite3.connect(platform.path) as db:
        db.execute("DROP TRIGGER IF EXISTS revisions_immutable")
        triggers = [name for name, in db.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='revisions'")]
        for name in triggers:
            db.execute(f"DROP TRIGGER {name}")
        db.execute("UPDATE revisions SET document=? WHERE id=?", (json.dumps(old), made["revision_id"]))
    before = rows(platform)
    for scale in ("1", "2"):
        found = alice.get("/api/recipes/" + made["id"], params={"scale": scale}).json()
        assert found["document"] == old and found["revision_id"] == made["revision_id"] and found["number"] == 1
        assert shown(found["step_details"][0]["ingredients"][0]["amount"]) == str(2 * int(scale))
    assert rows(platform) == before
    assert len(alice.get(f"/api/recipes/{made['id']}/history").json()["revisions"]) == 1


def test_a_bare_document_is_read(platform):
    alice = platform.register()
    made = fixtures.recipe(alice)
    assert alice.get("/api/recipes/" + made["id"]).json() == {
        **made, "scale": "1", "step_details": [], "last_rating": None, "last_note": None, "tags": []}
    assert step_details.read({"title": "Soup"}) == []
    assert own(["2 onions"], ["Fry the onions"], engineering=None, convention=None) == [{"i0": "2"}]


def test_a_cook_snapshot_reads_as_it_started(platform):
    alice = platform.register()
    made = fixtures.recipe(alice, document=SOUP)
    started = send(alice, "start", previewed(alice, [dish_of(made, id="temp:1")]))
    assert started.status_code == 201, started.text
    before = alice.get("/api/recipes/" + made["id"], params={"scale": "2"}).json()["step_details"]
    changed = {**made["document"], "steps": [{**made["document"]["steps"][0], "text": "Boil 1 hour."}]}
    assert alice.put("/api/recipes/" + made["id"], json={
        "operation_id": "edit", "base_revision": made["revision_id"], "document": changed}).status_code == 200
    dish, = opened(alice, started.json()["id"])["snapshot"]["dishes"]
    assert step_details.read(dish["document"], "2") == before


@pytest.mark.parametrize("lines,steps", [
    ([f"{n + 1} cups flour{n}, chopped" for n in range(500)], [f"Add {n + 1} cups flour{n} and cook 5 to 10 minutes" for n in range(500)]),
    (["1 cup flour"] * 500, ["Add 2 cups flour and the remaining flour"] * 500),
    *((["1 cup flour"], [(words * 4000)[:4000]]) for words in ("1 ", "1 1/2 ", "1-", "a ", "half ", "1 cup flour ", "5 minutes to ", "1 (2 oz ")),
])
def test_a_large_recipe_is_read_in_time(lines, steps):
    made = document(lines, steps)
    started = time.process_time()
    step_details.read(made, "2")
    assert time.process_time() - started < 5


def test_the_read_stays_in_its_household(platform):
    alice, bob = platform.register(), platform.register("bob")
    url = "/api/recipes/" + fixtures.recipe(alice, document=SOUP)["id"]
    for query in ({}, {"scale": "2"}):
        assert platform.client().get(url, params=query).status_code == 401
        foreign = bob.get(url, params=query)
        assert foreign.status_code == 404 and foreign.json() == {"detail": {"code": "not_found", "message": "Recipe not found"}}
