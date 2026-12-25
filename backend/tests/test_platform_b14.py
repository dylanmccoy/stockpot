"""B14: what real pages do wrong, on made-up pages. Each example is one of the ticket's criteria."""
from html import escape
import json
from pathlib import Path
import re
import time
from urllib.parse import urlsplit

import pytest

from platform_app import capture, card_lines, cards, import_doubts, page_lines, text_repair
from platform_app.imports import extract_document
from tests.platform_fixtures import platform
from tests.test_platform_b03b import OPEN, opened, paste, read as stored, words

FLOUR, SALT = "200 g flour", "1 tsp salt"
FOODS = [FLOUR, SALT]
MIX, BAKE = STEPS = ["Mix the flour and salt.", "Bake the bun for 20 minutes."]
STORED = json.loads((Path(__file__).parent / "fixtures" / "stored_imports_b14.json").read_text())


def data(foods=FOODS, steps=STEPS, name="Bun"):
    """A page's recipe data. A step is its text or a whole object, and one string is the whole method."""
    method = steps if isinstance(steps, str) else [
        {"@type": "HowToStep", "text": each} if isinstance(each, str) else each for each in steps]
    block = {"@context": "https://schema.org", "@type": "Recipe", "name": name, "recipeIngredient": foods, "recipeInstructions": method}
    return f'<script type="application/ld+json">{json.dumps(block)}</script>'


def items(lines, tag="ul"):
    """A list. A line that starts with a tag is markup already."""
    return f"<{tag}>" + "".join(f"<li>{each if each.startswith('<') else escape(each)}</li>" for each in lines) + f"</{tag}>"


def page(told, foods=FOODS, steps=STEPS, *, heads=("Ingredients", "Directions"), title="Bun", after=""):
    return (f"<html>{told}<h1>{title}</h1><h2>{heads[0]}</h2>{foods if isinstance(foods, str) else items(foods)}"
            f"<h2>{heads[1]}</h2>{steps if isinstance(steps, str) else items(steps, 'ol')}{after}</html>")


class Import:
    """One page as the importer reads it."""

    def __init__(self, html, origin=None, media="text/html"):
        self.document, self.evidence = extract_document(html.encode(), media, origin)
        self.card = self.evidence["candidates"][self.evidence["selected"]]
        found = import_doubts.doubts(self.document, self.document, self.card, None)
        self.doubts = [(each.rule, each.page and " ".join(each.page), each.data and " ".join(each.data)) for each in found]
        self.differ = [each for each in self.doubts if each[0] == "texts_differ"]
        self.reasons = import_doubts.reasons(self.document, self.evidence, media, earlier=False)
        self.foods, self.steps = words(self.document, "ingredients"), words(self.document, "steps")

    @property
    def clear(self):
        return not self.doubts and not self.reasons

    def sections(self, field="ingredients"):
        names = {group["id"]: group["title"] for group in
                 self.document["ingredient_groups"] + self.document["instruction_groups"]}
        return [(names.get(line["group"]), line["text"]) for line in self.document[field]]


# --- One line stays one line --------------------------------------------------

def test_an_amount_stays_with_its_food():
    split = [FLOUR, " 2", "5 tsp salt"]
    whole = Import(page(data(split), [FLOUR, "2,5 tsp salt"]))
    assert whole.foods == [FLOUR, "2,5 tsp salt"]
    assert whole.clear
    assert not Import(f"<html>{data(split)}<h1>Bun</h1></html>").clear

    apart = "<div>200 g</div><div>flour</div>"
    behind = "<div>flour</div><div>200 g</div>"
    for told, first in ((data(), apart), (data(), behind), ("", apart)):
        read = Import(page(told, [first, SALT]))
        assert read.foods == FOODS
        assert read.doubts == []
    assert Import(page(data(), [behind, SALT])).clear
    # The unit can stand on its own too.
    assert Import(page(data(), ["<div>200</div><div>g</div><div>flour</div>", SALT])).foods == FOODS

    alone = Import(page("", ["200 g", "flour", SALT]))
    assert alone.foods == ["200 g", "flour", SALT]
    assert "line_without_words" in alone.reasons


# --- Nothing is lost ----------------------------------------------------------

DUTCH = ("Ingrediënten", "Bereiding")


def test_a_page_that_lists_more_than_its_data():
    amount = Import(page(data([FLOUR, "salt"]), heads=DUTCH))
    assert SALT in amount.foods or not amount.clear
    step = Import(page(data(steps=[MIX]), heads=DUTCH))
    assert step.steps == STEPS or not step.clear
    food = Import(page(data([FLOUR]), heads=DUTCH))
    assert food.foods == FOODS or not food.clear
    same = Import(page(data(), heads=DUTCH))
    assert (same.foods, same.steps, same.clear) == (FOODS, STEPS, True)


def test_two_recipes_in_one_list_are_two_choices():
    foods, more = FOODS, ["400 g flour", "2 tsp salt"]
    steps, others = STEPS, ["Mix both again.", "Bake the large bun for 40 minutes."]
    told = data(foods + more, steps + others)
    numbered = items([f"{n}. {each}" for run in (steps, others) for n, each in enumerate(run, 1)])
    for method in (items(steps, "ol") + items(others, "ol"), numbered):
        two = Import(page(told, items(foods) + items(more), method))
        assert "several_recipes" in two.reasons
        assert [(words(each["document"], "ingredients"), words(each["document"], "steps"))
                for each in two.evidence["candidates"]] == [(foods, steps), (more, others)]
        assert (two.foods, two.steps) == (foods, steps)
    one = Import(page(told, items(foods) + items(more), steps + others))
    assert len(one.evidence["candidates"]) == 1
    assert (one.foods, one.steps) == (foods + more, steps + others)


def test_a_line_shown_once_is_there_once():
    three = [*FOODS, "1 egg"]
    once = Import(page(data(three * 2, ["Mix it all.", BAKE]), three, ["Mix it all.", BAKE]))
    assert once.foods == three
    assert once.clear
    twice = Import(page(data([*FOODS, SALT]), items(FOODS) + "<h3>Top</h3>" + items([SALT])))
    assert twice.sections() == [(None, FLOUR), (None, SALT), ("Top", SALT)]
    # The second copy can have two steps in one.
    steps = [MIX, "Shape the dough.", "Let it rest.", BAKE]
    parts = Import(page(data(steps=[*steps, *steps[:2], " ".join(steps[2:])]), steps=steps))
    assert parts.steps == steps and parts.clear
    other = [*steps[:3], "Bake the bun for 9 minutes."]
    assert len(Import(page(data(steps=[*steps, *other]), steps=steps)).steps) == 8
    # One line that the data has twice can be a real one, so it stays and waits.
    single = Import(page(data([SALT, FLOUR, SALT]), [SALT, FLOUR]))
    assert single.foods == [SALT, FLOUR, SALT]
    assert not single.clear


# --- Nothing is added ---------------------------------------------------------

def test_what_is_around_a_recipe_is_no_line_of_it():
    cups = ["2 cups flour", SALT]
    again = Import(page(data(cups), ["2 cups 2 flour", SALT]))
    assert again.foods == cups and again.clear
    assert Import(page(data(cups), ["2 cups 3 flour", SALT])).differ == [("texts_differ", "2 cups 3 flour", "2 cups flour")]
    sticks = ["2 2-inch sticks cinnamon", SALT]
    assert Import(page(data(sticks), sticks)).foods == sticks
    assert Import(page("", ["2 cups 2 flour", SALT])).foods == ["2 cups 2 flour", SALT]

    for told in (data(), ""):
        button = Import(page(told, ["<span>200 g flour</span> <button>Add to list</button>", SALT]))
        assert button.foods == FOODS and button.doubts == []
        assert Import(page(told, ['<span>200 g</span> <a href="/f">flour</a>', SALT])).foods == FOODS
        assert Import(page(told, ["<span>200 g</span> <button>flour</button>", SALT])).foods == FOODS
    heading = Import(f"<html><h1>Bun</h1><button>Ingredients</button>{items(FOODS)}<h2>Directions</h2>{items(STEPS)}</html>")
    assert (heading.foods, heading.steps) == (FOODS, STEPS)

    tools = f"<h2>Equipment</h2>{items(['Baking tray'])}"
    assert Import(page(data([*FOODS, "Baking tray"]), after=tools)).foods == FOODS
    assert Import(page(data([*FOODS, "Baking tray"]), [*FOODS, "Baking tray"], after=tools)).foods == [*FOODS, "Baking tray"]


def test_what_stands_beside_one_text_of_steps():
    method = " ".join(STEPS)

    def shown(after):
        return Import(f"<html>{data(steps=method)}<h1>Bun</h1><h2>Ingredients</h2>{items(FOODS)}<h2>Directions</h2>"
                      f"<p>Keep the screen on</p><p>{method}</p>{after}</html>")
    more = shown("<h3>More bun recipes</h3><p>Cheese bun</p><p>Soft bun</p><p>Seed bun</p>")
    assert more.steps == [method] and more.differ == []
    comment = shown("<h3>Leave a comment</h3><p>This site counts its visitors.</p>")
    assert comment.steps == [method] and comment.differ == []
    icing = shown("<h3>Make the icing</h3><p>Beat the sugar with the milk.</p>")
    assert "Beat the sugar with the milk." in icing.steps or not icing.clear


def test_text_behind_the_list_is_not_quietly_part_of_the_last_step():
    links = "Links: Our other buns and breads."
    for after in ("<p>Links:</p><p>Our other buns and breads.</p>", f"<div>{links}</div>"):
        read = Import(page(data(steps=[MIX, f"{BAKE} {links}"]), after=after))
        assert not read.clear
    # Text that the page shows nowhere is the data's own.
    assert Import(page(data(steps=[MIX, f"{BAKE} Then let it cool on a rack."]))).steps[0] == MIX


# --- Steps --------------------------------------------------------------------

@pytest.mark.parametrize("method", [
    f"1.{MIX} 2.{BAKE}", f"1. {MIX}\n2. {BAKE}", f"<p>{MIX}</p><p>{BAKE}</p>", f"<ol><li>{MIX}</li><li>{BAKE}</li></ol>"])
def test_steps_stand_apart_and_keep_their_words(method):
    for told in (data(steps=method), data(steps=[method])):
        assert Import(f"<html>{told}<h1>Bun</h1></html>").steps == STEPS


@pytest.mark.parametrize("method", [
    "Mix 1. Then add 2 eggs.", "Add 1.5 cups milk and 2.5 tsp salt.", f"<p>{MIX} {BAKE}</p>"])
def test_one_step_stays_one_step(method):
    assert len(Import(f"<html>{data(steps=method)}<h1>Bun</h1></html>").steps) == 1


def test_a_method_whose_sentences_run_together():
    told = data(steps=f"Werkwijze: {MIX}{BAKE}")
    shown = Import(page(told, steps=f"<p>{MIX}</p><p>{BAKE}</p>", heads=("Ingrediënten", "Werkwijze")))
    assert shown.steps == STEPS
    assert shown.clear
    alone = Import(f"<html>{told}<h1>Bun</h1></html>")
    assert len(alone.steps) == 1
    assert alone.reasons == ["steps_run_together"]


def test_a_time_or_an_amount_never_replaces_a_step():
    rice = "Boil the rice for 5 min, then let it rest."
    timed = Import(page(data(["200 g rice"], [rice]), ["200 g rice"], [rice, "20 min"]))
    assert timed.steps == [rice] and timed.differ == []
    stir = "Stir in 2 eggs, sugar and milk."
    foods = ["2 eggs", "50 g sugar", "1 cup milk"]
    food = Import(page(data(foods, [stir]), foods, [stir, "50 g sugar"]))
    assert food.steps == [stir] and food.differ == []


def test_a_page_without_data_or_title():
    unseen = Import(f"<html><h1>Bun</h1><p>Ingredients</p>{items(FOODS)}<p>Method\u200b</p>{items(STEPS)}</html>")
    assert (unseen.foods, unseen.steps) == (FOODS, STEPS)
    untitled = Import(f"<html><h2>Ingredients</h2>{items([FLOUR])}<h3>Top</h3>{items([SALT])}<h2>Directions</h2>{items(STEPS)}</html>")
    assert len(untitled.evidence["candidates"]) == 1
    assert untitled.sections() == [(None, FLOUR), ("Top", SALT)]
    assert untitled.steps == STEPS


# --- No line goes missing -----------------------------------------------------

def paragraphs(lines):
    return "".join(f"<p>{each}</p>" for each in lines)


@pytest.mark.parametrize("heads", [("Ingredients", "Directions"), ("Ingrediënten", "Bereiding"), ("Zutaten", "Zubereitung")])
def test_what_the_page_has_and_the_import_lacks_makes_it_wait(heads):
    def reads(told, foods=FOODS, steps=STEPS):
        return Import(page(told, foods, steps, heads=heads))
    assert reads(data(), paragraphs(FOODS), paragraphs(STEPS)).clear
    assert not reads(data(steps=[MIX]), steps=paragraphs(STEPS)).clear
    assert not reads(data(), paragraphs([*FOODS, "2 eggs"])).clear
    assert not reads(data(), paragraphs([*FOODS, "Check that you have:", "Olive oil (1 tbsp)"])).clear
    for told, shown in (("Bake for 20 minutes.", "Bake for 20 minutes at 180°C."), ("Open the oven door.", "Do not open the oven door.")):
        assert not reads(data(steps=[MIX, told]), steps=[MIX, shown]).clear
    numbered = f"<p>1. {MIX}</p><p>For the icing:</p><p>1. Whisk the sugar with the warm milk.</p>"
    assert not reads(data(steps=[MIX]), steps=items([MIX]) + numbered).clear
    between = items([MIX]) + "<p>Bake the bun until it is brown, then turn it.</p>" + items([BAKE])
    assert not reads(data(), steps=between).clear
    for named in (items([FLOUR]) + "<p>For the icing:</p>" + items([SALT]), paragraphs([FLOUR, "For the icing:", SALT])):
        icing = reads(data(), named)
        assert icing.sections() == [(None, FLOUR), ("For the icing:", SALT)] or not icing.clear


MORE = [*FOODS, "50 g sugar"]
METHOD = ["Mix the flour, salt and sugar with 2 eggs.", "Knead the dough well for a while.", "Let it rest under a cloth."]


@pytest.mark.parametrize("tag", ["p", "div", "br"])
@pytest.mark.parametrize("extra", ["Bake the bun.", "Bake the bun for 20 minutes", "2 eggs", "Butter",
                                   "100 g dark chocolate, chopped and melted in a bowl"])
def test_the_place_of_a_line_makes_the_import_wait_and_not_its_words(tag, extra):
    def loose(lines):
        return "<div>" + "<br>".join(lines) + "</div>" if tag == "br" else "".join(f"<{tag}>{each}</{tag}>" for each in lines)

    def reads(foods, steps):
        return Import(page(data(MORE, METHOD), loose(foods), loose(steps), heads=("Zutaten", "Zubereitung")))
    assert reads(MORE, METHOD).clear
    for at in range(len(MORE) + 1):
        assert not reads([*MORE[:at], extra, *MORE[at:]], METHOD).clear
        assert not reads(MORE, [*METHOD[:at], extra, *METHOD[at:]]).clear
    assert not reads(MORE, [*METHOD, "Shape the bun.", BAKE]).clear
    for foods, steps in (([*MORE], [*METHOD, "<blockquote>Let the bun cool on a rack.</blockquote>"]), ([*MORE, "<blockquote>2 eggs</blockquote>"], METHOD)):
        assert not reads(foods, steps).clear
    caption = "<figure><figcaption>Shape the bun.</figcaption></figure>"
    assert not reads(MORE, [METHOD[0], caption, *METHOD[1:]]).clear and reads(MORE, [*METHOD, caption]).clear


def test_a_further_section_that_the_data_lacks_makes_the_import_wait():
    for heading in ("Belag", "Extra nodig"):
        foods = f"{items(MORE)}<h3>{heading}</h3>{items(['2 eggs'])}"
        assert not Import(page(data(MORE, METHOD), foods, METHOD, heads=("Zutaten", "Zubereitung"))).clear


def test_a_sentence_that_starts_like_a_button_is_a_step():
    for extra in ("Print the template and cut it out.", "Jump to the next bowl.", "Cook mode for the oven on."):
        for steps in (items([METHOD[0], extra, *METHOD[1:]]), "".join(f"<p>{each}</p>" for each in [METHOD[0], extra, *METHOD[1:]])):
            assert not Import(page(data(MORE, METHOD), MORE, steps)).clear
    for button in ("Print", "Print recipe", "Jump to recipe", "Cook Mode Prevent your screen from going dark"):
        assert Import(page(data(MORE, METHOD), MORE, "".join(f"<p>{each}</p>" for each in [METHOD[0], button, *METHOD[1:]]))).clear


def test_a_button_or_an_earlier_section_with_an_amount_makes_the_import_wait():
    def reads(foods):
        return Import(page(data(MORE, METHOD), foods, METHOD, heads=("Zutaten", "Zubereitung")))
    loose = [f"<p>{each}</p>" for each in MORE]
    assert not reads(loose[0] + items(["<button>2 eggs</button>"]) + "".join(loose[1:])).clear
    assert reads(f"<h3>Teig</h3>{items(MORE)}").clear
    assert not reads(f"<h3>Teig</h3>{items(['2 eggs'])}<h3>Belag</h3>{items(MORE)}").clear
    assert reads(f"<h3>Equipment</h3>{items(['2 bowls'])}<h3>Belag</h3>{items(MORE)}").clear


def test_a_line_before_the_list_or_below_a_smaller_heading_makes_the_import_wait():
    def reads(foods, steps):
        return Import(page(data(MORE, METHOD), foods, steps, heads=("Zutaten", "Zubereitung")))
    assert not reads("<p>2 eggs</p>" + items(MORE), METHOD).clear
    loose = "".join(f"<p>{each}</p>" for each in METHOD)
    assert reads(MORE, loose).clear
    assert not reads(MORE, f"{loose}<h3>Then</h3><p>Bake the bun.</p>").clear


def test_a_second_amount_on_the_page_is_not_lost():
    for line in ("200 g flour, plus 20 g for dusting", "20 g butter and 200 g flour"):
        for foods in ([line, *MORE[1:]], "".join(f"<p>{each}</p>" for each in [line, *MORE[1:]])):
            assert not Import(page(data(MORE, METHOD), foods, METHOD, heads=DUTCH)).clear


@pytest.mark.parametrize("foods,steps", [
    (["1 egg", "2 cups flour", "3 spoons sugar"], ["1 egg goes in first.", "2 cups of flour go in next.", "3 spoons of sugar go in last."]),
    (["1 Ei", "2 Becher Mehl", "3 Löffel Zucker"], ["1 Ei kommt zuerst.", "2 Becher Mehl kommen dazu.", "3 Löffel Zucker kommen zuletzt."])])
def test_amounts_that_count_up_are_no_step_numbers(foods, steps):
    for more in ([], [BAKE]):
        assert Import(page(data(foods, [*steps, *more]), foods, [*steps, *more])).steps == [*steps, *more]


def test_numbers_that_may_be_amounts_stay_and_make_the_import_wait():
    for steps in ([f"{n} {each}" for n, each in enumerate(METHOD, 1)], ["1 Ei kommt zuerst.", "2 Becher Mehl kommen dazu.", "3 Löffel Zucker kommen zuletzt."]):
        read = Import(page(data(MORE, steps), MORE, steps))
        assert read.steps == steps and "numbers_before_steps" in read.reasons
    for steps in ([f"{n}. {each}" for n, each in enumerate(METHOD, 1)], [f"{n}) {each}" for n, each in enumerate(METHOD, 1)]):
        read = Import(page(data(MORE, steps), MORE, steps))
        assert read.steps == METHOD and read.clear
    small = ["1 mix the flour and salt.", "2 add the sugar.", "3 bake the bun."]
    assert "numbers_before_steps" in Import(page(data(MORE, small), MORE, small)).reasons
    amounts = ["1 egg goes in first.", "2 cups of flour go in next.", "3 spoons of sugar go in last."]
    foods = ["1 egg", "2 cups flour", "3 spoons sugar"]
    assert Import(page(data(foods, amounts), foods, amounts)).clear


def test_counting_words_between_steps_are_not_lost():
    steps = [MIX, "Repeat 1.", "Knead the dough well for a while.", "Repeat 2.", BAKE]
    read = Import(page(data(FOODS, steps), FOODS, steps))
    assert read.steps == steps or not read.clear


def test_a_short_step_or_a_name_with_a_colon_stays():
    for short in ("Repeat 3.", "Bake 20.", "Gas 6.", "Makes 12."):
        steps = [MIX, short, BAKE]
        assert Import(page(data(steps=steps), steps=steps)).steps == steps
    counted = [MIX, "Fase 1", BAKE, "Fase 2", "Let it cool."]
    assert Import(page(data(steps=counted), steps=counted)).steps == [MIX, BAKE, "Let it cool."]
    first = ["Mix the dough:", "Flour first, then salt.", BAKE]
    assert Import(page(data(steps=first), steps=first)).reasons == ["heading_as_line"]
    after = "<h2>Nutrition</h2><ul><li>Fat 3 g</li></ul><h2>Share</h2><ul><li>Mail</li></ul>"
    icing = Import(page(data(steps=[MIX, "For the icing:", BAKE]), steps=[MIX, "For the icing:", BAKE], after=after))
    assert icing.sections("steps") == [(None, MIX), ("For the icing:", BAKE)]
    foods = Import(page(data([FLOUR, "For the icing:", SALT]), [FLOUR, "For the icing:", SALT], after=after))
    assert foods.sections() == [(None, FLOUR), ("For the icing:", SALT)]


@pytest.mark.parametrize("text,waits", [("0 as needed oil", True), ("0.0 oil", True), ("0.5 cup oil", False), ("0,5 dl oil", False), ("00 flour", False)])
def test_an_ingredient_with_an_amount_of_nothing(text, waits):
    read = Import(page(data([*FOODS, text], [MIX, f"{BAKE} Brush it with oil and more flour."]), [*FOODS, text], [MIX, f"{BAKE} Brush it with oil and more flour."]))
    assert ("line_without_words" in read.reasons) is waits


def test_food_in_a_second_list_below_the_tools_is_no_tool():
    for between in ("", "<h3>For the topping</h3>"):
        read = Import(page(data(), items(FOODS) + "<h3>Tools</h3>" + items(["Bowl"]) + between + items(["50 g sugar", "2 eggs"])))
        assert not read.clear and "Bowl" not in read.foods


def test_numbers_that_count_the_steps_are_no_part_of_them():
    steps = [MIX, "Shape the dough.", "Let it rest.", BAKE]
    for end in ("Enjoy it warm.", None):
        numbered = [f"{n}. {each}" for n, each in enumerate(steps, 1)] + ([end] if end else [])
        assert Import(f"<html>{data(steps=numbered)}<h1>Bun</h1></html>").steps == steps + ([end] if end else [])
    amounts = ["1 egg goes in first.", "3 eggs go in next.", BAKE]
    assert Import(f"<html>{data(steps=amounts)}<h1>Bun</h1></html>").steps == amounts


def test_a_line_that_points_to_another_page_makes_the_import_wait():
    for foods, steps in ((FOODS, [*STEPS, "For a softer bun, click here."]), ([FLOUR, "1 tsp salt (find it here)"], STEPS)):
        assert Import(page(data(foods, steps), foods, steps)).reasons == ["heading_as_line"]
    here = [MIX, "Fold it here and there.", BAKE]
    assert Import(page(data(steps=here), steps=here)).clear


# --- The words that a rule knows ----------------------------------------------

@pytest.mark.parametrize("name,sure", [
    ("Equipment", True), ("Kitchen tools", True), ("Special equipment needed", True), ("Küchengeräte", True), ("Zubehör", True),
    ("Ustensiles", True), ("Utensilios de cocina", True), ("Attrezzatura", True), ("Keukengerei", True), ("Köksredskap", True),
    ("Benodigdheden", None), ("Extra nodig", None), ("Ook nodig", None),
    ("Extra", False), ("Toolbox cookies", False), ("Bowl", False), ("For the pan sauce", False), ("Matériel cake", False)])
def test_headings_of_tools(name, sure):
    assert bool(page_lines.TOOLS.fullmatch(name)) is bool(sure)
    assert page_lines.names_tools(name) is (sure is not False)


@pytest.mark.parametrize("pattern,text,holds", [
    ("OF_THE_LIST", "Ingredients for 6 cakes", True), ("OF_THE_LIST", "Zutaten für 2 Personen", True),
    ("OF_THE_LIST", "Ingredients of the first bowl", False), ("OF_THE_LIST", "2 cups flour for 6 cakes", False),
    ("METHOD", "Method", True), ("METHOD", "Zubereitung", True), ("METHOD", "Bereidingswijze", True), ("METHOD", "Préparation", True),
    ("METHOD", "Mix the dough", False), ("METHOD", "Icing", False), ("METHOD", "Preparation of the dough", False),
    ("ADVERTISEMENT", "Advertisement", True), ("ADVERTISEMENT", "Werbung", True), ("ADVERTISEMENT", "Annonce", True),
    ("ADVERTISEMENT", "Advertisement cookies", False), ("ADVERTISEMENT", "Bake it.", False),
    ("FOOD", "2 eggs", True), ("FOOD", "150 g cream", True), ("FOOD", "olive oil (1 tbsp)", True),
    ("FOOD", "serves 4", False), ("FOOD", "calories 193", False), ("FOOD", "900 (215)", False)])
def test_what_a_whole_text_has_to_be(pattern, text, holds):
    assert bool(getattr(page_lines, pattern).fullmatch(text)) is holds


@pytest.mark.parametrize("text,left", [
    ("Step 2Meanwhile, heat the oven.", "Meanwhile, heat the oven."), ("Schritt 1: Mix it.", "Mix it."),
    ("Step 25 eggs go in.", "Step 25 eggs go in."), ("Stir 2 eggs in.", "Stir 2 eggs in.")])
def test_a_number_glued_to_its_step(text, left):
    assert page_lines.GLUED_NUMBER.sub("", text) == left


@pytest.mark.parametrize("text,left", [
    ("Bake it. Advertisement", "Bake it."), ("Bake it. Advertisement Then cool it.", "Bake it. Then cool it."),
    ("Read the advertisement on the pack.", "Read the advertisement on the pack.")])
def test_an_advertisement_within_a_step(text, left):
    assert page_lines.ADVERTISEMENT.sub("", text) == left


@pytest.mark.parametrize("text,is_time", [
    ("20 min", True), ("Prep: 15 min.", True), ("Total time: 1 hour", True), ("1 Std. 20 Min.", True),
    ("Rest 1 hour.", False), ("Cook 10 minutes.", False), ("Bake 20.", False), ("2 eggs, beaten", False)])
def test_a_time_beside_the_steps(text, is_time):
    assert page_lines._is_time(text) is is_time


@pytest.mark.parametrize("text,is_amount", [
    ("200 g", True), ("1 1/2 cups", True), ("about 3", True), ("2 (400 g)", True), ("2 x 400 g", True), ("1–2 tbsp", True),
    ("flour", False), ("200 g plain white flour", False), ("a pinch", False)])
def test_an_amount_alone(text, is_amount):
    assert page_lines._is_amount(text) is is_amount


# --- Sections -----------------------------------------------------------------

def test_section_names_stay_on_their_lines():
    above = Import(page(data(), items([FLOUR]) + "<h3>Boven</h3>" + items([SALT]), heads=DUTCH))
    assert above.sections() == [(None, FLOUR), ("Boven", SALT)]
    assert above.clear

    named = Import(f"<html>{data(steps=[{'@type': 'HowToStep', 'name': 'Make the dough', 'text': MIX}, BAKE])}<h1>Bun</h1></html>")
    assert named.sections("steps") == [("Make the dough", MIX), (None, BAKE)]
    for name in ("Step 1", "Mix the flour"):
        plain = Import(f"<html>{data(steps=[{'@type': 'HowToStep', 'name': name, 'text': MIX}])}<h1>Bun</h1></html>")
        assert plain.sections("steps") == [(None, MIX)]
    inside = {"@type": "HowToSection", "name": "Dough", "itemListElement": [
        {"@type": "HowToStep", "name": "Make the dough", "text": MIX}]}
    assert Import(f"<html>{data(steps=[inside])}<h1>Bun</h1></html>").sections("steps") == [("Dough", MIX)]

    told = data(["For the dough:", FLOUR, "Fresh herbs", "For the top:", SALT])
    for html in (f"<html>{told}<h1>Bun</h1></html>", page(told, ["For the dough:", FLOUR, "Fresh herbs", "For the top:", SALT])):
        assert Import(html).sections() == [
            ("For the dough:", FLOUR), ("For the dough:", "Fresh herbs"), ("For the top:", SALT)]


def test_a_line_that_is_none_makes_the_import_wait():
    for last, code in (("Looking for more buns?", "heading_as_line"), ("To make the icing", "heading_as_line"), ("3-4 hours.", "line_without_words")):
        read = Import(page(data(steps=[MIX, BAKE, last]), steps=[MIX, BAKE, last]))
        assert code in read.reasons, last
        assert MIX in read.steps
        assert BAKE in read.steps
    for tools in ("Equipment", "Extra nodig"):
        read = Import(page(data([FLOUR, SALT, "Baking tray"]), items(FOODS) + f"<h3>{tools}</h3>" + items(["Baking tray"]), heads=DUTCH))
        assert "Baking tray" not in read.foods or "tools_among_ingredients" in read.reasons
    assert Import(page(data(steps=[MIX, "Is it brown? Then take it out."]), steps=[MIX, "Is it brown? Then take it out."])).clear


def test_a_word_for_tools_never_takes_food_away():
    foods, steps = [FLOUR, "2 eggs", SALT, "50 g sugar"], ["Mix the flour and eggs.", "Top with salt and sugar, then bake."]
    told = data(foods, steps)
    for between in ("<p>Equipment</p><p>You need a bowl.</p><p>For the topping</p>", "<div>Tools</div><p>A bowl.</p>"):
        read = Import(page(told, items(foods[:2]) + between + items(foods[2:]), steps))
        assert read.foods == foods and "tools_among_ingredients" in read.reasons
    needed = Import(page(told, items(foods[:2]) + "<h3>Voor de saus</h3>" + items(foods[2:]), steps, heads=("Benodigdheden", "Bereiding")))
    assert needed.foods == foods


def test_what_the_page_says_differently_is_a_doubt():
    steps = ["Mix the flour, milk and salt.", BAKE]
    for told, shown in ((["1 cup milk plus 2 tbsp cream"], ["2 cup milk plus 1 tbsp cream"]), (["2 eggs, 1 yolk"], ["1 eggs, 2 yolk"]),
                        (["1 cup milk"], ["1 cup 1% milk"]), (["milk"], ["<button>1 cup</button> milk"]),
                        (["1 cup milk"], ["1 cup milk <button>or oat milk</button>"])):
        read = Import(page(data([FLOUR, *told], steps), [FLOUR, *[each if "<" not in each else f"<span>{each}</span>" for each in shown]], steps))
        assert not read.clear, shown
    rest = Import(page(data(steps=[MIX, BAKE]), steps=[MIX, "Rest 1 hour.", BAKE]))
    assert not rest.clear
    prefix = Import(page(data(steps=[MIX, "Air fryer: bake the bun for 9 minutes."]), steps=[MIX, "Bake the bun for 9 minutes."]))
    assert not prefix.clear


def test_a_repeat_that_the_author_wrote_stays():
    base, top = [*FOODS, "2 tbsp sugar", "1 tsp cinnamon"], ["2 tbsp sugar", "1 tsp cinnamon"]
    foods = Import(page(data(base + top), items(base) + "<p><b>For the topping</b></p><p>2 tbsp sugar</p><p>1 tsp cinnamon</p>"))
    assert foods.foods == base + top
    fold = [MIX, "Fold the dough.", "Let it rest.", "Fold the dough.", "Let it rest.", BAKE]
    steps = Import(page(data(steps=fold), steps=items(fold[:3], "ol") + "<p>Repeat both.</p>" + items(fold[5:], "ol")))
    assert steps.steps == fold


def test_the_name_of_an_icon_is_no_word_of_a_line():
    icon = "<svg><title>Info</title><path d='M1'/></svg>"
    food = lambda text: f'<li itemprop="recipeIngredient">{icon} {text}</li>'
    html = ("<html><head><title>Bun</title></head><body itemscope itemtype='https://schema.org/Recipe'><h1 itemprop='name'>Bun</h1>"
            f"<h2>Ingredients</h2><ul>{food(FLOUR)}{food(SALT)}</ul><h2>Directions</h2><ol itemprop='recipeInstructions'>"
            f"<li>{MIX}</li><li>{BAKE}</li></ol></body></html>")
    assert Import(html).foods == FOODS


# --- Codes and brackets -------------------------------------------------------

def test_codes_and_doubled_brackets():
    for wrong, right in (("half &amp;amp; half", "half & half"), ("200&amp;deg;C", "200°C"), ("1Â¼ cups", "1¼ cups"),
                         ("Purée", "Purée"), ("São", "São"), ("B&B sauce", "B&B sauce")):
        read = Import(f"<html>{data([f'{wrong} milk'], [f'Stir {wrong} well.'], name=f'Bun {wrong}')}</html>")
        assert (read.document["title"], read.foods, read.steps) == (f"Bun {right}", [f"{right} milk"], [f"Stir {right} well."])
    markup = Import(f"<html>{data(['&amp;lt;b&amp;gt; flour'])}</html>")
    assert "<b>" not in markup.foods[0]
    for wrong, right in (("2 cups flour ((white))", "2 cups flour (white)"), ("1 tsp salt (fine (sea))", "1 tsp salt (fine (sea))"),
                         ("2 cups flour ((white) or (brown))", "2 cups flour ((white) or (brown))")):
        assert Import(f"<html>{data([wrong])}</html>").foods == [right]


@pytest.mark.alone
def test_a_hostile_page_is_read_in_time():
    started = time.monotonic()
    Import(page("", [f"1{'x' * 3900}_1"]))
    assert time.monotonic() - started < 3
    long = [f"{'a b ' * 900}{n}" for n in range(100)]
    started = time.monotonic()
    extract_document(page(data(long, long), long, long).encode(), "text/html", None)
    assert time.monotonic() - started < 10
    start = time.monotonic()
    extract_document(f'<html>{data(["(" * 4000] * 500, ["&" * 4000] * 500)}<h1>Bun</h1></html>'.encode(), "text/html", None)
    assert time.monotonic() - start < 10


# --- Credentials --------------------------------------------------------------

@pytest.mark.parametrize("body", ['{content:"hunter2hunter2"}', "{hunter2hunter2", "{color:red;hunter2hunter2}", "{content:hunter2hunter2}"])
def test_a_value_in_a_style_is_no_selector(body):
    with pytest.raises(ValueError, match="credential"):
        capture.check_secrets(f"<style>.show-password::after{body}</style>", "text/html")


def uploaded(extra):
    return page(data(), after=extra)


ALLOWED = ['<script>show({mailApiKey:"plainText"})</script>',
           '<style>.show-password::after{content:"Show"}</style>', '<style>.show-password:before{color:red}</style>']
REFUSED = [
    '<script>show({mailApiKey:"plainText9x"})</script>', '<script>show({apiKey:"abcdefgh"})</script>',
    '<script>show({password:"plainText"})</script>', "<style>password::after9x</style>", "<p>password::after9x</p>",
    '<meta name="csrf-token" content="x">', '<input type="hidden" name="_token" value="x">',
    "<script>'https://0123456789abcdef0123456789abcdef@logs.example/1'</script>",
    '<script>show({mailApiKey:"plainText",webApiKey:"0123456789abcdef"})</script>',
    # What the two exceptions must not let through beside them.
    '<script>show({mailApiKey:"plainText"+"0123456789"})</script>', "<p>.show-password::after{hunter2hunter2</p>",
    "<style>.show-password::after{}</style><script>password:hunter2hunter2</script>",
    "<style>.show-password::after{} .x{password:hunter2hunter2}</style>"]


@pytest.mark.parametrize("extra", ALLOWED)
def test_what_cannot_be_a_credential_is_read(platform, extra):
    assert words(opened(platform.register(), uploaded(extra))["document"], "ingredients") == FOODS


def test_a_credential_is_still_refused(platform):
    alice = platform.register()
    for n, extra in enumerate(REFUSED):
        response = paste(alice, uploaded(extra), f"refused-{n}")
        assert response.status_code == 422, extra
        assert "credential" in response.text
    with platform.app.state.engine.connect() as database:
        for table in ("source_blobs", "import_sources", "import_drafts"):
            assert database.exec_driver_sql(f"SELECT count(*) FROM {table}").scalar() == 0


# --- What does not change -----------------------------------------------------

READER = (capture, card_lines, cards, page_lines, text_repair, import_doubts)


def test_no_rule_names_a_site():
    host = re.compile(r"\b(?:[a-z0-9-]+\.)+(?:com|net|org|de|nl|fr|it|es|se|no|dk|co|uk|au|ca|be|ch|at|eu|io|tv|app|recipes?)\b")
    for module in READER:
        source = Path(module.__file__).read_text()
        assert not host.findall(source.replace("schema.org", "")), module.__name__
        assert "netloc" not in source and "hostname" not in source, module.__name__
        # Only the library gets the address, and the source names it.
        used = re.findall(r"^.*\borigin\b.*$", source, re.M)
        assert all(any(part in line for part in ("def library_recipe", "def extract_cards", "library_recipe(html, origin)", '"origin": origin',
                                                 "scrape_html(")) for line in used), used
    html = page(data([FLOUR, " 2", "5 tsp salt"]), [FLOUR, "2,5 tsp salt"], heads=DUTCH)
    one, two = (Import(html, f"https://{host}/bun") for host in ("one.invalid", "two.invalid"))
    assert urlsplit(one.card["structured_source"].get("origin") or "").hostname is None
    assert (one.foods, one.steps, one.doubts, one.reasons) == (two.foods, two.steps, two.doubts, two.reasons)


PLAIN = "Bun\nIngredients\n200&deg;C water\n2 cups flour ((white))\n2 cups 2 rice\nMethod\nMix it at 200&deg;C.\nBake it."


def test_pasted_text_evidence_and_the_original_stay(platform):
    plain = Import(PLAIN, media="text/plain")
    lines = PLAIN.split("\n")
    assert (plain.document["title"], plain.foods, plain.steps) == ("Bun", lines[2:5], lines[6:])
    assert plain.evidence["spans"] == [{"locator": n, "kind": "text", "text": text} for n, text in enumerate(lines)]
    assert plain.doubts == [("no_step_uses", None, None)] and plain.reasons == []

    faults = page(data([FLOUR, " 2", "5 tsp salt", "1 cup oil ((mild))", "Baking tray"], f"1.{MIX} 2.{BAKE}"),
                  ["<div>200 g</div><div>flour</div>", "<span>2,5 tsp salt</span> <button>Add</button>", "1 cup oil (mild)"],
                  [*STEPS, "20 min"], after=f"<h2>Equipment</h2>{items(['Baking tray'])}")
    read = Import(faults)
    assert (read.foods, read.steps) == ([FLOUR, "2,5 tsp salt", "1 cup oil (mild)"], STEPS)
    assert set(read.evidence) >= {"version", "spans", "ingredients", "steps", "unassigned", "warnings", "candidates", "selected",
                                  "structured_sources", "snapshot"}
    spans = read.evidence["spans"]
    assert [span["locator"] for span in spans] == list(range(len(spans)))
    of_flour = [entry["locator"] for entry in read.card["locators"] if entry.get("role") == "line" and spans[entry["locator"]]["text"] in ("200 g", "flour")]
    assert [spans[n]["text"] for n in of_flour] == ["200 g", "flour"]

    alice = platform.register()
    draft = opened(alice, faults)
    assert alice.get(f"/api/imports/{draft['id']}/source").content == faults.encode()


@pytest.mark.parametrize("name", STORED)
def test_an_import_from_before_keeps_its_doubts(platform, monkeypatch, name):
    old = STORED[name]
    alice = platform.register()
    with monkeypatch.context() as before:
        before.setattr("platform_app.imports.extract_document", lambda *_, **__: (old["document"], old["evidence"]))
        before.setattr("platform_app.cards.VERSION", "recipe-cards/4")
        draft = opened(alice, old["page"])
    after = stored(alice, draft)
    assert after["document"] == old["document"]
    assert after["doubts"] == old["doubts"]
    assert after["review_reasons"] == old["review_reasons"]

    new = opened(alice, old["page"].replace("Bun", "New bun"), "new")

    def version(imported):
        response = alice.post(f"/api/imports/{imported['id']}/regenerate/preview", json={
            "draft_id": imported["draft_id"], "task": "extraction"})
        return response.json()["previous_version"]["extractor"], response.json()["current_version"]["extractor"]
    assert version(draft) == ("recipe-cards/4", "recipe-cards/5")
    assert version(new) == ("recipe-cards/5", "recipe-cards/5")


def test_a_clear_page_with_repaired_faults_saves_itself(platform):
    alice = platform.register()
    html = page(data([FLOUR, " 2", "5 tsp salt"], f"1.{MIX} 2.{BAKE}"), [FLOUR, "2,5 tsp salt"])
    draft = opened(alice, html, save=True)
    assert {name: draft[name] for name in OPEN} == OPEN
    assert draft["recipe_id"]
