"""Servings and total time that a page prints as text beside its recipe, on made-up pages."""
import json

import pytest

from platform_app import import_doubts, page_facts, recipe_facts
from tests.test_platform_b14 import Import, data, items

CARROTS = ["2 lb carrots", "1 tbsp olive oil", "1 tsp salt"]
STEPS = ["Roast the carrots in the oil until they are soft.", "Sprinkle them with the salt."]
TOLD = data(CARROTS, STEPS, "Carrots")
BOTH = {"servings": 4, "total_minutes": 95}


def page(top="", *, told="", under="", method="", behind="", bottom=""):
    return (f"<html>{told}<h1>Carrots</h1>{top}<h2>Ingredients</h2>{under}{items(CARROTS)}{behind}"
            f"<h2>Method</h2>{method}{items(STEPS, 'ol')}{bottom}</html>")


def facts(html):
    return recipe_facts.stated(Import(html).evidence["candidates"][0]["document"])


@pytest.mark.parametrize("told", ["", TOLD])
@pytest.mark.parametrize("text", [
    "<div>Total Time:</div><div>1 hr 35 mins</div><div>Serves</div><div>4 to 6 servings</div>",
    "<dl><dt>Prep Time:</dt><dd>15 mins</dd><dt>Total Time:</dt><dd>1 hr 35 mins</dd><dt>Yield:</dt><dd>4 to 6 servings</dd></dl>",
    "<p><span>Total Time:</span><span>1 hr 35 mins</span><span>Servings:</span><span>4</span></p>",
    "<p>Prep time: 15 mins | Total time: 1 hr 35 mins | 4 to 6 servings</p>",
    "<ul><li>Total time: 95 minutes</li><li>Serves 4</li></ul>",
    "<h3>Serves 4</h3><h3>Total time: 1 hr 35 mins</h3>",
    "<p>By Sam Green</p><p>May 4, 2024</p><p>12 Comments</p><p>Jump to Recipe</p><p>Yield: 4 servings 1x</p><p>Total time: 1 hr 35 mins</p>",
    "<div>By</div><div><a href='/x'>Sam Lee</a></div><div>Course</div><div><a href='/x'>Side Dish</a></div><div>Total Time</div><div>95 mins</div><div>Servings</div><div>4</div>",
    "<a href='/x'>Save to Favourites</a><p>For busy weeknights</p><div>Kcal:</div><div>250</div><div>servings:</div><div>4</div><div>total time:</div><div>95 mins</div>",
    "<p>Serves well as a side dish.</p><p>Total time: 95 mins</p><p>Serves 4</p><p>you will love these</p>",
    "<a name='top'><p>A bright dish.</p><ul><li>Serves 4</li><li>95 mins</li></ul><p>Total time: 95 mins</p>",
    "<a href='/x'>★★★★★ (12)</a><div>Occasion</div><a href='/x'>Christmas</a><p>Serves 4</p><p>Total time: 95 mins</p>",
    "<div><a href='/x'>Carrots</a></div><div><a href='/x'>Continue to Content</a></div><p>Serves 4</p><p>Total time: 95 mins</p>",
    "<div>Cuisine:</div><div>Danish</div><div>Total time:</div><div>95 mins</div><div>Servings:</div><div>4</div><div>Calories:</div><div>250 kcal</div>"])
def test_a_label_or_unit_beside_the_recipe_gives_its_number(told, text):
    assert facts(page(text, told=told)) == BOTH


@pytest.mark.parametrize("told", ["", TOLD])
@pytest.mark.parametrize("place", ["top", "under", "method"])
def test_it_can_stand_straight_beside_the_lists(told, place):
    read = Import(page(told=told, **{place: "<p>Serves 4 to 6</p>"}))
    assert recipe_facts.stated(read.evidence["candidates"][0]["document"]) == {"servings": 4}
    assert [text for _, text in read.sections()] == CARROTS
    assert "Serves 4 to 6" not in import_doubts.left_out_lines(read.evidence, "text/html")


@pytest.mark.parametrize("told", ["", TOLD])
@pytest.mark.parametrize("text", [
    # Part of the time is no total, and neither is their sum.
    "<p>Cook time: 1 hr</p>", "<p>Prep time: 15 mins</p><p>Cook time: 20 mins</p>", "<p>Ready in 35 minutes</p>", "<p>1 hr 35 mins</p>",
    # A number without a unit, or of something else.
    "<p>4</p>", "<p>Makes 24</p>", "<p>Yield: 24 cookies</p>", "<p>Servings: 24 cookies</p>", "<p>4 stars</p>", "<p>Serves 4 of my friends well</p>",
    # A value that is no single time, or whose rest stands in the next element.
    "<p>Total time: 35 mins</p><p>+ chilling</p>", "<p>Total time: 35 mins</p><p>(excluding chilling)</p>", "<div>Total time</div><div>1 hr</div><div>+ overnight</div>",
    "<div>Servings:</div><div>12</div><div>cookies</div>", "<div>Servings:</div><div>2</div><div>9-inch pizzas</div>",
    "<div>Servings:</div><div>12</div><div>Mini Muffins</div>", "<div>Servings:</div><div>12</div><div>Dumplings</div>",
    "<p>At a glance:</p><div>35 mins</div><div>Total time</div><div>20 mins</div><div>Rest time</div>", "<p>Total time: 35 mins</p><p>*plus overnight chilling</p>",
    "<ul><li>Total time: 1 hr</li><li>35 mins</li></ul>", "<p>Serves well as a side dish.</p>",
    "<div>Serves</div><div>4</div><div>or 6 as a starter</div>", "<p>Serves 4</p><p>* or 6 as a side</p>", "<p>Total time: overnight</p><p>Total time: 35 mins</p>",
    "<p>Total time: 30-40 mins</p>", "<div>Total Time</div><div>1 hr</div><div>35 mins</div>", "<div>Total time:</div><div>overnight</div>",
    # The value before its label.
    "<div>1 hr 35 mins</div><div>Total time</div><div>20 mins</div><div>Rest time</div>",
    # Two places that disagree.
    "<p>Serves 4</p><p>Servings: 6</p>", "<p>Total time: 1 hr</p><p>Total time: 2 hrs</p>"])
def test_what_proves_no_number_gives_none(told, text):
    assert facts(page(text, told=told)) == {}


@pytest.mark.parametrize("told", ["", TOLD])
@pytest.mark.parametrize("parts", [
    dict(top="<h3>Lemon tart</h3><p>Serves 8</p>"), dict(top="<p>You may also like</p><p>Lemon tart</p><p>Serves 8</p>"),
    dict(bottom="<h2>Related recipes</h2><h3>Lemon tart</h3><p>Serves 8</p>"), dict(bottom="<h2>Comments</h2><p>Serves 8</p>"),
    dict(bottom="<h3>Nutrition</h3><p>Servings: 8</p><p>Calories: 200</p>"), dict(top="<p>Serving size: 1 bowl</p><p>Servings: 8</p><p>Calories: 200</p>"),
    dict(top="<p>Don't miss:</p><p>Lemon tart</p><p>Serves 8</p>"), dict(top="<p>Our favourites:</p><p>Lemon tart</p><p>Serves 8</p>"),
    dict(top="<p>For the sauce:</p><p>Serves 8</p>"), dict(top="<p>Sauce:</p><p>Total time: 10 mins</p>"),
    dict(bottom="<div>Serving: 1</div><div>Calories: 250</div>"), dict(bottom="<div>1 serving</div><div>Calories: 250</div>"),
    dict(top="<div><a href='/x'>Lemon tart</a></div><div>Total time: 20 mins</div>"),
    dict(top="<div><a href='/x'>Brownies</a></div><p>Rich and dark.</p><p>Serves 8</p>"), dict(top="<div><a href='/x'>Vegan Chocolate Cake</a></div><p>Serves 8</p>"),
    dict(top="<div><a href='/x'>Lemon Tart Recipe</a></div><p>Serves 8</p>"),
    dict(top="<div><a href='/x'>Go-To Éclairs</a></div><p>Serves 8</p>"), dict(top="<div><a href='/x'>lemon tart</a></div><p>Serves 8</p>"),
    dict(top="<p>Read more:</p><div><a href='/x'>Lemon tart</a></div><p>Serves 8</p>"), dict(top="<div><a href='/x'>Dinner Rolls</a></div><p>Serves 8</p>"), dict(top="<div>Try: <a href='/x'>Lemon tart</a></div><p>Serves 8</p>"),
    dict(top="<ul><li><a href='/x'>5-Ingredient Tart</a></li><li>Serves 8</li></ul>"), dict(bottom="<p>Serves 8</p><p>Lemon tart</p>"),
    dict(behind="<p>Serves 8</p>"), dict(under="<h3>Sauce</h3><p>Serves 8</p>")])
def test_a_number_of_something_else_is_not_read(told, parts):
    assert facts(page(told=told, **parts)) == {}


def test_the_name_of_a_part_above_the_recipe():
    top = "<p>Sauce</p><p>Total time: 10 mins</p>"
    assert facts(page(top, under="<p>Sauce:</p>", behind=f"<p>For the sauce:</p>{items(['1 cup parsley', '2 tbsp capers'])}")) == {}


def recipe(name, lines, serves):
    return f"<h2>{name}</h2><p>Serves {serves}</p><h3>Ingredients</h3>{items(lines)}<h3>Method</h3>{items(STEPS, 'ol')}"


def test_each_of_several_recipes_has_its_own_number():
    read = Import(f"<html><h1>Two dinners</h1><p>Serves 12</p>{recipe('Carrots', CARROTS, 4)}{recipe('Beets', ['3 lb beets', '1 lemon'], 6)}</html>")
    assert [(each["document"]["title"], recipe_facts.stated(each["document"])) for each in read.evidence["candidates"]] == [
        ("Carrots", {"servings": 4}), ("Beets", {"servings": 6})]


@pytest.mark.parametrize("said, expected", [
    (6, {"servings": 6}), ("24 cookies", {}), (["4", "6"], {}), (4, {"servings": 4}), (None, {"servings": 4})])
def test_what_the_data_says_is_never_replaced(said, expected):
    recipe = {"@context": "https://schema.org", "@type": "Recipe", "name": "Carrots", "recipeIngredient": CARROTS, "recipeInstructions": STEPS,
              **({"recipeYield": said} if said else {})}
    told = f'<script type="application/ld+json">{json.dumps(recipe)}</script>'
    assert facts(page("<p>Serves 4</p>", told=told)) == expected


def test_a_line_that_gives_no_number_stays_where_it_was():
    read = Import(page(under="<p>Serves 4</p><p>Serves 6</p>"))
    kept = [text for _, text in read.sections()] + import_doubts.left_out_lines(read.evidence, "text/html")
    assert {"Serves 4", "Serves 6"} <= set(kept) and "servings" not in read.evidence["candidates"][0]["document"]


@pytest.mark.parametrize("text, found", [
    ("Total Time1 hr 35 mins", [("total_minutes", 95)]), ("Serves 4 • Total time: 20 min", [("servings", 4), ("total_minutes", 20)]),
    ("Prep: 10 mins, Total: 30 mins", [("total_minutes", 30)]), ("Serves 4 with rice", [("servings", 0)]), ("Cook time: 20 mins", []),
    ("The total time is short", None), ("Roast for 20 minutes", None)])
def test_facts_in_one_line(text, found):
    assert page_facts.facts_in(text) == found
