"""B19: notes after a dash or a star, and examples of a food, from the line to stock and a finished diagram.

The lines are invented or are examples of the ticket. None was taken from the 75,678 real lines that the rules are
measured on.
"""
from collections import Counter
from contextlib import contextmanager
from copy import deepcopy
import re

import pytest

from platform_app import automatic_foods, engineering, ingredient_backup, readings
from platform_app.ingredient_backup import read_line
from platform_app.ingredient_models import Amount, Choice, Interpretation, Requirement
from platform_app.ingredient_parser import VERSION, interpret, with_notes_apart
from platform_deploy import compare
from tests import platform_fixtures as fixtures
from tests import test_platform_b13 as b13, test_platform_b15 as b15
from tests.platform_fixtures import platform
from tests.test_platform_b03a import alice, counts, create, diagram, envelopes, foods, now, put, reading, saved
from tests.test_platform_b09 import count, judged, of, track, written
from tests.test_platform_h07 import add
from tests.test_platform_ingredient_lines import CASES
from tests.test_platform_u07 import INTERPRET, read

POTATO, RICE = "food:potato", "food:basmati-rice"
PEELED, RINSED = "2 lbs potatoes - peeled and cubed", "1 cup basmati rice* rinsed until water runs clear"
EXAMPLES = "2 tablespoons neutral oil such as canola or vegetable"
# The lines that this ticket added to `ingredient_lines.json`, one for each rule.
ADDED = {"3 lb potatoes - peeled and diced", "300 g basmati rice* rinsed until the water is clear", "5 tbsp neutral oil such as canola or peanut",
         "4 cups pasta like penne or fusilli", "2 cups crackers, e.g. rye or spelt", "6 carrots - peeled or scrubbed"}
WAYS = [" - ", " – ", " — ", "* ", " *", " * "]


def told(line, reader=read_line):
    """Every choice of each need as amount, unit, food and preparation, and the remarks."""
    found = reader(line)
    return [[(b15.amount(each.amount), each.amount.unit, each.food, *each.preparation) for each in need.choices]
            for need in found.requirements], found.unresolved


def only(*food, left=()):
    return [[food]], list(left)


# --- What a line says ------------------------------------------------------------

@pytest.mark.parametrize("way", WAYS)
def test_a_note_after_a_dash_or_a_star(way):
    assert told(f"2 lbs potatoes{way}peeled and cubed") == only("2", "lb", "potatoes", "peeled and cubed")
    assert told(f"1 cup basmati rice{way}rinsed until water runs clear") == only(
        "1", "cup", "basmati rice", left=["rinsed until water runs clear"])


OIL, CHEESE = ("2", "tbsp", "neutral oil"), ("1", "cup", "cheese")
EXAMPLE_LINES = {
    **{f"2 tablespoons neutral oil{way}such as canola or vegetable": only(*OIL, left=["such as canola or vegetable"])
       for way in (" ", ", ", " - ", "* ")},
    "1 cup cheese like cheddar or gouda": only(*CHEESE, left=["like cheddar or gouda"]),
    "1 cup cheese e.g. cheddar": only(*CHEESE, left=["e.g. cheddar"]),
    "1 cup cheese, e.g., cheddar": only(*CHEESE, left=["e.g., cheddar"]),
    "1 cup nuts such as walnuts or pecans, chopped": only("1", "cup", "nuts", "chop", left=["such as walnuts or pecans"]),
    "1 cup nuts such as walnuts, pecans, or almonds, chopped": only("1", "cup", "nuts", "chop", left=["such as walnuts, pecans, or almonds"]),
    "2 lbs potatoes such as gold, peeled and cubed (any kind)": only("2", "lb", "potatoes", left=["such as gold", "peeled and cubed (any kind)"]),
    "1 cup nuts such as walnuts, toasted or salted": only("1", "cup", "nuts", left=["such as walnuts", "toasted or salted"]),
    "1 cup butter or oil such as canola or vegetable": (
        [[("1", "cup", "butter"), ("1", "cup", "oil")]], ["such as canola or vegetable"]),
    # Examples in a remark stay in it, as before.
    "100 g rice, plus garnish such as nori": only("100", "g", "rice", left=["plus garnish such as nori"]),
    "100 g rice, with garnish like nori or shiso": only("100", "g", "rice", left=["with garnish like nori or shiso"]),
    # A food with an amount of its own is no example.
    **{f"1 cup milk such as whole{joined} and {said}": ([[("1", "cup", "milk")], [(amount, unit, food, *done)]], ["such as whole"])
       for joined, said, amount, unit, food, *done in (
           ("", "2 eggs", "2", None, "eggs"), ("", "one egg", "1", None, "egg"), ("", "an egg", "1", None, "egg"),
           ("", "a pinch of salt", "1", "pinch", "salt"), ("", "3 garlic cloves", "3", "clove", "garlic"), (",", "2 eggs, beaten", "2", None, "eggs", "beat"))},
    "1 cup chicken stock such as canned or 1 bouillon cube": (
        [[("1", "cup", "chicken stock"), ("1", None, "bouillon cube")]], ["such as canned"]),
    "1 cup milk such as 2% or 1%": only("1", "cup", "milk", left=["such as 2% or 1%"]),
    "1 cup cheese like cheddar or a mild gouda": only(*CHEESE, left=["like cheddar or a mild gouda"]),
    "1 cup salt, such as coarse, or more to taste": only("1", "cup", "salt", left=["such as coarse", "or more to taste"]),
    "1 cup oil such as canola or 2 tbsp butter": ([[("1", "cup", "oil"), ("2", "tbsp", "butter")]], ["such as canola"]),
}


@pytest.mark.parametrize("line", EXAMPLE_LINES)
def test_examples_are_no_second_food(line):
    assert told(line) == EXAMPLE_LINES[line]


@pytest.mark.parametrize("line", ["1 cup basmati rice*", "1 cup basmati rice *", "1 cup basmati rice**", "1 cup *basmati rice", "1 cup *basmati rice*"])
def test_a_star_alone_leaves_nothing(line):
    assert told(line) == only("1", "cup", "basmati rice")


FLOUR, MILK, CREAM = ("1", "cup", "flour"), ("1", "cup", "milk"), ("1", "cup", "cream")
AS_A_COMMA = {
    "2 eggs - beaten": only("2", None, "eggs", "beat"),
    "1 - 2 cups rice - rinsed": only("1-2", "cup", "rice", "rinsed"),
    "1 cup flour (120 g) - sifted": only(*FLOUR, "sifted"),
    "1 cup walnuts - toasted": only("1", "cup", "walnuts", left=["toasted"]),
    "1 cup spinach* see note": only("1", "cup", "spinach", left=["see note"]),
    "1 cup cream - optional": only(*CREAM),
    "1 cup cream - optional garnish": only(*CREAM, left=["optional garnish"]),
    "Salt - to taste": only(None, None, "Salt"),
    "1 cup milk - or cream": ([[MILK, CREAM]], []),
    "1 cup milk or cream - cold": ([[MILK, CREAM]], ["cold"]),
    "1 cup flour and 2 eggs - beaten": ([[FLOUR], [("2", None, "eggs", "beat")]], []),
    "100 g butter - plus 200 g butter": only("100 g + 200 g", None, "butter"),
    "1 cup flour - 120 g": only(*FLOUR, left=["120 g"]),
    "Butter - 2 tbsp": only(None, None, "Butter", left=["2 tbsp"]),
    "2 carrots - diced or sliced": only("2", None, "carrots", "diced or sliced"),
    "2 cups flour*, sifted": only("2", "cup", "flour", "sifted"),
}


@pytest.mark.parametrize("line", AS_A_COMMA)
def test_a_dash_reads_as_a_comma(line):
    assert told(line) == AS_A_COMMA[line]


def test_what_else_these_lines_say():
    """The facts that `told` leaves out."""
    [[cream]], [[salt]], [[flour]] = ([need.choices for need in read_line(line).requirements] for line in (
        "1 cup cream - optional", "Salt - to taste", "1 cup flour (120 g) - sifted"))
    assert read_line("1 cup cream - optional").requirements[0].optional and cream.food == "cream"
    assert salt.amount.kind == "to_taste"
    assert [(each.amount.value, each.amount.unit) for each in flour.equivalents] == [("120", "g")]
    # Behind a preparation a measure may be of what is left, as after a comma, so nobody reads it.
    assert told("2 lbs potatoes - peeled (4 cups)") == told("2 lbs potatoes, peeled (4 cups)") == only("2", "lb", "potatoes", left=["peeled (4 cups)"])


@pytest.mark.parametrize("line,food,left", [
    ("2 lbs potatoes - peeled or scrubbed", ("2", "lb", "potatoes"), "peeled or scrubbed"),
    ("2 lbs potatoes - waxy ones, or floury", ("2", "lb", "potatoes"), "waxy ones, or floury"),
    ("1 cup rice* white or brown", ("1", "cup", "rice"), "white or brown")])
def test_or_in_a_note_is_no_second_food(line, food, left):
    assert told(line) == only(*food, left=left.split(", "))


NO_NOTE = {  # What each line read as at a3e231da, before this ticket.
    # In an amount.
    **{f"1 {dash} 2 cups rice": only("1-2", "cup", "rice") for dash in "-–—"},
    # In a name, or without a space on both sides.
    "7 cups low-fat milk": only("7", "cup", "low-fat milk"), "low-fat milk": only(None, None, "low-fat milk"),
    "half-and-half": only(None, None, "half-and-half"), "half - and - half": only(None, None, "half - and - half"),
    "1 cup half - and - half": only("1", "cup", "half - and - half"), "7 - Up": only("7", None, "- Up"), "1 cup 7 - Up": only("1", "cup", "7 - Up"),
    "2 cups all - purpose flour": only("2", "cup", "all - purpose flour"), "2 cups low - fat milk": only("2", "cup", "low - fat milk"),
    "1 cup mac - and - cheese": only("1", "cup", "mac - and - cheese"), "1 cup sugar - free syrup": only("1", "cup", "sugar - free syrup"),
    **{f"7 cups {name}": only("7", "cup", name) for name in (
        "salt - reduced soy sauce", "oil - packed tuna", "sugar - snap peas", "Pepper - Jack cheese", "ice - cold water", "flat - leaf parsley", "light - brown sugar",
        "apple - cider vinegar", "heavy - whipping cream", "peel - on shrimp", "Ro*Tel tomatoes", "extra*virgin olive oil")},
    "1 generous pinch - salt": only("1", None, "generous pinch - salt"),
    "1 chicken thigh, bone - in": only("1", None, "chicken thigh", left=["bone - in"]),
    "1 box Acme® Rice Sides™ - Beef": only("1", "box", "Acme® Rice Sides™ - Beef"),
    "1 onion- chopped": only("1", None, "onion- chopped"), "1 onion -chopped": only("1", None, "onion -chopped"),
    # The mark of a list, or "times".
    "* 2 eggs": only(None, None, "* 2 eggs"), "*2 eggs": only(None, None, "*2 eggs"), "- 2 eggs": only(None, None, "- 2 eggs"),
    "2 * 400 g cans tomatoes": only("2", None, "* 400 g cans tomatoes"),
    # "Like" names no example, and "or" after a comma is for another food.
    "1 tsp chili flakes if you like it hot": only("1", "tsp", "chili flakes if you like it hot"),
    "1 tbsp honey, as much as you like": only("1", "tbsp", "honey", left=["as much as you like"]),
    "1 carrot, cut like matchsticks": only("1", None, "carrot", left=["cut like matchsticks"]),
    "1 cup rice, white or brown": ([[("1", "cup", "rice"), (None, None, "brown")]], ["white"]),
    # Brackets and adjectives are for B20.
    "2 cups spinach (see note)": only("2", "cup", "spinach", left=["see note"]),
    **{line: ([], [line]) for line in ("1/2 cup heavy cream (cold)", "2 tablespoons neutral oil (such as canola or vegetable)",
                                       "1 cup rice (white - or brown)", "2 large, ripe tomatoes, chopped")},
}


@pytest.mark.parametrize("line", NO_NOTE)
def test_these_lines_read_as_before(line):
    assert told(line) == NO_NOTE[line]


def test_a_star_inside_a_name_is_no_note():
    assert told("salt* and pepper*") == ([[(None, None, "salt")], [(None, None, "pepper")]], [])
    for line, food in (("2 cups soy* sauce", "soy sauce"), ("2 cups **all-purpose** flour", "all-purpose flour"), ("2 cups *heavy* cream", "heavy cream")):
        assert told(line) == only("2", "cup", food)


def test_a_star_behind_a_brand_is_no_note():
    assert told("2 cups ACME* rice puffs") == only("2", "cup", "ACME rice puffs")
    assert told("2 CUPS RICE* RINSED") == only("2", "cup", "RICE", left=["RINSED"])


# The only examples of before that have a dash, a star or an example. What each read as at a3e231da.
TOUCHED = {
    "1 cup flour (120 g) *": only(*FLOUR), "1/2 cup Greek yogurt, such as Fage": only("1/2", "cup", "Greek yogurt", left=["such as Fage"]),
    "1 750ml bottle dry red wine, such as Côtes du Rhône": only("1", None, "750ml bottle dry red wine", left=["such as Côtes du Rhône"]),
    "24-oz jar of marinara sauce – Rao's is our favourite": ([], ["24-oz jar of marinara sauce – Rao's is our favourite"])}


def test_every_example_of_before_reads_as_before():
    """The other rules see every line but these unchanged, and did not change. What each reads as, B13 and B15 test."""
    groups = [getattr(module, name) for module in (b13, b15) for name in dir(module) if name.isupper()]
    lines = {line for group in groups if isinstance(group, (dict, list, tuple, set)) for line in group if isinstance(line, str)}
    lines |= {case["line"] for corpus in b15.CORPORA for case in corpus["cases"]}
    lines -= ADDED
    assert len(lines) > 400
    assert {line: told(line) for line in lines if with_notes_apart(line) != line} == TOUCHED


# --- No word is lost --------------------------------------------------------------

def words(text):
    return Counter(re.findall(r"[^\W\d_]+", text.casefold()))


@pytest.mark.parametrize("line", [*(f"2 lbs potatoes{way}peeled and cubed" for way in WAYS), RINSED, *EXAMPLE_LINES, *AS_A_COMMA, *NO_NOTE,
                                  "2 lbs potatoes - peeled or scrubbed", "1 cup rice* white or brown",
                                  "1 cup (packed) dried beans, such as gold or red (rosa, lila, in the shop)",
                                  "1 cup (packed) dried beans such as gold, peeled and cubed (rosa, lila, in the shop)"])
def test_no_word_is_lost(line):
    for reader in (interpret, read_line):
        found = reader(line)
        assert found.source_text == line
        kept = words(" ".join(found.unresolved))
        for need in found.requirements:
            kept += words("optional" * need.optional)
            for each in need.choices:
                done = [{"beat": "beaten", "chop": "chopped"}.get(way, way) for way in each.preparation]
                terms = [*(each.amount.sum or [each.amount]), *(other.amount for other in each.equivalents)]
                kept += words(" ".join([each.food, *done, "to taste" * (each.amount.kind == "to_taste"),
                                        *(term.source_unit or term.unit or "" for term in terms)]))
        # Only what joins two needs or stands for an amount is in neither.
        assert set(words(line)) - set(kept) <= {"and", "or", "plus", "of", "a", "an", "one"}, line
        assert not any(sign in repr(found.model_dump()) for sign in (r"\x00", r"\x01", r"\x02"))


# --- Stock, and recipes from before -------------------------------------------------

def test_what_a_note_says_about_stock(alice):
    for food, unit in ((POTATO, "g"), (RICE, "g"), ("food:vegetable-oil", "ml")):
        track(alice, food, "quantity")
        count(alice, food, "5000", unit)
    rinsed, oil = "200 g basmati rice* rinsed until water runs clear", "2 tablespoons vegetable oil such as canola"
    for line, found, status in ((PEELED, [[[POTATO]]], "ready"), (rinsed, [[[RICE]]], "unsure"), (oil, [None], "unsure")):
        made = written(alice, line, line)
        assert foods(made) == found
        assert judged(of(alice, made)) == (status, [], int(found != [None]), [] if status == "ready" else [line])


def as_yesterday(line):
    """The reading of before the ticket: the note is a part of the name, and nothing is in doubt."""
    amount, unit, food = re.fullmatch(r"(\S+) (lbs?|cups?|tablespoons) (.+)", line).groups()
    named = Choice(food=food, amount=Amount(value=amount, unit={"lbs": "lb", "cups": "cup", "tablespoons": "tbsp"}.get(unit, unit)))
    return Interpretation(requirements=[Requirement(choices=[named])], source_text=line, parser_version="ingredient-rules-12")


@contextmanager
def yesterday():
    """Runs what is inside with the rules of before."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(automatic_foods, "read_line", as_yesterday)
        patch.setattr(engineering, "interpret", as_yesterday)
        yield


NUMBERS = ["500 g", "six", "half", "half a pound", "quarter pound", "third cup", "dozen", "a dozen", "a couple", "few", "several", "⅜ lb", "2-3", "5 cm"]


@pytest.mark.parametrize("line", [
    *(f"Ricotta{mark}about {number}" for number in NUMBERS for mark in (" - ", "* ")), "Ricotta - ~500 g", "Ricotta - 5 cm", "Ricotta - to taste (500 g)",
    "Ricotta*, about 500 g", "Ricotta for a cake - about 500 g",
    "Ricotta - drained, about 500 g", "Ricotta - drained (about a couple)", "Ricotta (about a couple) - drained", "Ricotta - drained (5 cm)", "Ricotta, drained for 1 hour - about 500 g", "Ricotta, cut into 1-inch cubes - about 500 g",
    "1 egg or ricotta - about 500 g", "Eggs - about dozen", "Five-spice powder - about 20 g", "Half-and-half* about 1 cup"])
def test_an_amount_in_a_note_is_never_taken_as_had(alice, line):
    """The food would have no amount, and the recipe would be ready with too little in stock."""
    for food, amount, unit in (("food:ricotta", "10", "g"), ("food:five-spice-powder", "10", "g"), ("food:half-and-half", "10", "ml"), ("food:egg", "1", "unit")):
        track(alice, food, "quantity")
        count(alice, food, amount, unit)
    assert judged(of(alice, written(alice, line, line)))[0] == "unsure"


def test_a_saved_recipe_keeps_its_readings(alice):
    chosen = as_yesterday(RINSED).model_dump(exclude_none=True)
    chosen["requirements"][0]["choices"][0].update(food="Basmati rice", food_id=RICE)
    with yesterday():
        made = create(alice, PEELED, {"text": RINSED, "interpretation": chosen}, EXAMPLES)
    before = now(alice, made)["document"]
    assert foods(made) == [None, [[RICE]], None] and reading(made, 1)["parser_version"] == "ingredient-rules-12"
    named = saved(put(alice, made, title="Dinner"))
    assert named["document"]["ingredients"] == now(alice, made)["document"]["ingredients"] == before["ingredients"]
    # Other words are read by the rules of now. The line beside it is the cook's, and stays.
    document = deepcopy(named["document"])
    document["ingredients"][0]["text"] = "2 lbs potatoes - peeled and diced"
    more = saved(put(alice, named, document, "words"))
    assert foods(more) == [[[POTATO]], [[RICE]], None]
    assert reading(more)["parser_version"].startswith(VERSION) and reading(more, 1) == reading(made, 1)


@pytest.mark.parametrize("line,total,unit", [(PEELED, "2", "lb"), ("2 cups basmati rice* rinsed until water runs clear", "2", "cup"), (EXAMPLES, "2", "tbsp")])
def test_a_finished_diagram_still_saves(alice, line, total, unit):
    with yesterday():
        made = saved(diagram(alice, line, total, unit), 201)
    assert foods(made) == [None]
    assert saved(put(alice, made))["revision_id"] == made["revision_id"]
    named = saved(put(alice, made, key="title", title="Dinner"))
    assert named["number"] == 2 and foods(named) == [None]
    # A new one saves as it did, and a wrong total is still refused.
    saved(diagram(alice, line, total, unit, key="new"), 201)
    wrong = diagram(alice, line, "3", unit, key="wrong")
    assert (wrong.status_code, wrong.json()["detail"]["code"]) == (422, "diagram_does_not_fit")


@pytest.mark.parametrize("line", ["2 cups flour, as fine as you find", "2 cups flour - plus 1 cup for the pan", "2 cups flour - see note, or 3 cups rye",
                                  "2 cups flour - sifted and 2 cups rice - rinsed", "2 cups oil such as canola or 1 cup butter", "2 cups oil such as canola and 2 eggs"])
def test_a_line_that_may_ask_for_more_finishes_no_diagram(alice, line):
    """As before. Only a note that changes no amount is left out."""
    assert diagram(alice, line, "2").status_code == 422


def test_a_repeated_save_keeps_its_first_reading(alice):
    request = {"operation_id": "one", "document": {"title": "Dish", "ingredients": [{"text": PEELED}, {"text": "7 cups milk"}]}}
    with yesterday():
        made = saved(alice.post("/api/recipes", json=request), 201)
    assert foods(made) == [None, [["food:milk"]]] and reading(made, 1)["parser_version"] == "ingredient-rules-12"
    assert saved(alice.post("/api/recipes", json=request), 201) == made


def test_an_update_at_night_sees_no_difference(tmp_path):
    path = tmp_path / "platform.sqlite"

    def seen(copy):
        compare.snapshot(path, tmp_path / copy)
        return readings.read(tmp_path / copy)
    with yesterday(), fixtures.installation(path) as platform:
        client = platform.register()
        create(client, PEELED, RINSED, EXAMPLES)
        fixtures.stock(client)
        add(client, *({"name": line, "food_id": None} for line in (PEELED, RINSED, EXAMPLES)))
        before = seen("before.sqlite")
    assert before == seen("after.sqlite")
    assert dict(before)["shopping/1/1"].startswith("3 ") and {part.version for part in readings.PARTS.values()} == {1}


# --- Without the library, and the route -----------------------------------------------

@pytest.mark.parametrize("line", [*(f"2 lbs potatoes{way}peeled and cubed" for way in WAYS), RINSED, *EXAMPLE_LINES, "1 cup *basmati rice*"])
def test_the_rules_alone_find_the_food(monkeypatch, line):
    both = [[each[:3] for each in need] for need in told(line)[0]]
    monkeypatch.setattr(ingredient_backup, "load", lambda: None)
    alone, left = told(line)
    assert [[each[:3] for each in need] for need in alone] == both
    assert left in (told(line, interpret)[1], ["peeled and cubed"])


def test_each_rule_has_an_example():
    assert VERSION == "ingredient-rules-13"
    added = {case["line"]: case["result"] for case in CASES if case["line"] in ADDED}
    for rule in (r"\w - \w", r"\w\* ", "such as", r"\blike\b", r"e\.g\.", r" - .* or "):
        assert any(re.search(rule, line) for line in added), rule
    assert added == dict.fromkeys(ADDED, "read")


def test_the_route_reads_and_writes_nothing(platform, alice):
    before = counts(platform)
    shown = saved(read(alice, PEELED, match=True))
    assert shown["source_text"] == PEELED and shown["parser_version"].startswith(VERSION)
    assert shown["requirements"][0]["choices"][0]["food_id"] == POTATO
    for text in ("- " * 2000, "* " * 2000, "-" * 4000, "*" * 4000, "a - " * 1000, "rice* " * 666):
        assert saved(read(alice, text))["source_text"] == text
    assert [read(alice, text).status_code for text in ("", "a" * 4001)] == [422, 422]
    assert counts(platform) == before
    assert platform.client().post(INTERPRET, json={"text": PEELED}).status_code == 401


def test_a_found_food_is_no_choice_of_the_cook(platform, alice):
    assert foods(create(alice, PEELED)) == [[[POTATO]]]
    assert envelopes(platform, "food.selected") == []
