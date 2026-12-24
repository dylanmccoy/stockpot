"""recipe-scrapers and the page's data decide a recipe's lines. The visible card adds headings and wording."""

import json
import time

import pytest

from platform_app import cards
from platform_app.card_lines import closest
from platform_app.import_decisions import match_card
from platform_app.cards import extract_cards


def site(ingredients, steps, visible, directions=("Stir",), title="Stew", name="Stew", after=""):
    data = json.dumps({"@type": "Recipe", "name": name, "recipeIngredient": ingredients, "recipeInstructions": steps})
    listed = "<ul>" + "".join(f"</ul>{x}<ul>" if x.startswith("<") else f"<li>{x}</li>" for x in visible) + "</ul>"
    return (f'<script type="application/ld+json">{data}</script><h1>{title}</h1><h2>Ingredients</h2>{listed}'
            f"<h2>Directions</h2><ol>{''.join(f'<li>{x}</li>' for x in directions)}</ol>{after}").encode()


def read(raw, origin=None):
    doc, evidence = extract_cards(raw, "text/html", origin)
    return doc, evidence["candidates"][evidence["selected"]]


def texts(lines):
    return [line["text"] for line in lines]


STIR = [{"@type": "HowToStep", "text": "Stir"}]


def test_page_furniture_is_no_ingredient_and_no_conflict():
    doc, card = read(site(["1 cup rice", "Salt"], STIR, ["US CustomaryMetric", "1x2x3x", "<p></p>", "1 cup rice", "Salt"],
                          after="<ol><li>I love this!</li><li>Reply</li></ol>"))
    assert texts(doc["ingredients"]) == ["1 cup rice", "Salt"]
    assert texts(doc["steps"]) == ["Stir"]
    assert card["conflicts"] == []


@pytest.mark.parametrize("visible", [
    ["1 cup rice", "2 carrots", "Salt"], ["1 cup rice", "Salt", "Parsley"], ["2 carrots", "1 cup rice", "Salt"],
    ["1 cup rice", "Salt", "Parsley", "Basil", "Thyme"], ["Olive oil", "Butter", "1 cup rice", "Salt"],
    ["1 cup rice", "1 Ei", "Salt"], ["1 cup rice", "卵 2個", "Salt"]])
def test_a_recipe_line_that_only_the_page_shows_is_reported(visible):
    doc, card = read(site(["1 cup rice", "Salt"], STIR, visible))
    assert texts(doc["ingredients"]) == ["1 cup rice", "Salt"]
    assert card["conflicts"] == [{"field": "ingredients", "visible": visible, "structured": ["1 cup rice", "Salt"]}]


@pytest.mark.parametrize(("data", "visible"), [
    ("1/2 tsp salt", "½ teaspoon salt"), ("1 1/2 cups flour (sifted)", "1½ cups flour, sifted"),
    ("2 tbsp oil", "2  Tablespoons oil"), ("9x13 inch crust", "9×13 inch crust")])
def test_other_formatting_is_no_conflict(data, visible):
    doc, card = read(site([data, "Pepper"], STIR, [visible, "Pepper"]))
    assert texts(doc["ingredients"]) == [data, "Pepper"]
    assert card["conflicts"] == []


@pytest.mark.parametrize(("data", "visible", "used"), [
    ("2 cups flour", "3 cups flour", "3 cups flour"),
    ("1 1/2 cups flour", "11/2 cups flour", "11/2 cups flour"),
    ("1 red onion", "1 onion", "1 onion"),
    ("0.75 cup (60 g) leek", "0.75 leek", "0.75 cup (60 g) leek"),
    ("1 tbsp olive oil", "1 olive oil", "1 tbsp olive oil")])
def test_the_page_wins_a_conflict_unless_it_lost_an_amount(data, visible, used):
    doc, card = read(site([data, "Pepper"], STIR, [visible, "Pepper"]))
    assert texts(doc["ingredients"]) == [used, "Pepper"]
    assert card["conflicts"] == [
        {"field": "ingredients", "visible": [visible, "Pepper"], "structured": [data, "Pepper"]}]


def test_groups_come_from_the_page_and_equal_lines_stay():
    doc, card = read(site(["1 cup flour", "Salt", "2 tomatoes", "Salt"], STIR,
                          ["<h3>Dough</h3>", "1 cup flour", "Salt", "<h3>Sauce</h3>", "2 tomatoes", "Salt"]))
    assert [(x["text"], x["group"]) for x in doc["ingredients"]] == [
        ("1 cup flour", "Dough"), ("Salt", "Dough"), ("2 tomatoes", "Sauce"), ("Salt", "Sauce")]
    assert card["conflicts"] == []


def test_section_and_step_names_are_no_steps():
    steps = [{"@type": "HowToSection", "name": "Make the sauce", "itemListElement": [
        {"@type": "HowToStep", "name": "Chop", "text": "Chop the tomatoes"},
        {"@type": "HowToStep", "name": "Boil", "text": "Boil for 5 minutes"}]}]
    doc, card = read(site(["2 tomatoes"], steps, ["2 tomatoes"], ["Chop the tomatoes", "Boil for 5 minutes"]))
    assert [(x["text"], x["group"]) for x in doc["steps"]] == [
        ("Chop the tomatoes", "Make the sauce"), ("Boil for 5 minutes", "Make the sauce")]
    assert card["conflicts"] == []


def test_one_common_line_does_not_join_two_recipes():
    tea = b"<h1>Tea</h1><h2>Ingredients</h2><li>Salt</li><h2>Directions</h2><li>Stir</li>"
    _, evidence = extract_cards(tea + site(["1 cup rice", "Salt"], STIR, []), "text/html")
    assert sorted(x["title"] for x in evidence["candidates"]) == ["Stew", "Tea"]
    assert all(not x.get("conflicts") for x in evidence["candidates"])


def test_a_card_without_a_title_joins_its_page_data():
    lines = ["200 g sugar", "2 eggs", "100 g butter"]
    raw = site(lines, STIR, lines, name="Cake").replace(b"<h1>Stew</h1>", b"")
    doc, evidence = extract_cards(raw, "text/html")
    assert (doc["title"], len(evidence["candidates"]), texts(doc["ingredients"])) == ("Cake", 1, lines)


def test_page_splits_steps_that_the_data_has_as_one():
    doc, card = read(site(["Rice"], "Wash the rice. Boil it. Serve.", ["Rice"],
                          ["Wash the rice.", "Boil it.", "Serve."]))
    assert texts(doc["steps"]) == ["Wash the rice.", "Boil it.", "Serve."]
    assert card["conflicts"] == []


def test_page_numbers_and_names_its_steps():
    doc, card = read(site(["Rice"], [{"text": "Wash the rice"}, {"text": "Boil it well"}], ["Rice"],
                          ["1. Wash the rice", "Cook: Boil it well"]))
    assert texts(doc["steps"]) == ["Wash the rice", "Cook: Boil it well"]
    assert card["conflicts"] == []


def test_one_line_of_data_for_a_whole_list_is_a_summary():
    doc, card = read(site(["Rice, carrots, salt"], STIR, ["1 cup rice", "2 carrots", "Salt"]))
    assert texts(doc["ingredients"]) == ["1 cup rice", "2 carrots", "Salt"]
    assert [x["field"] for x in card["conflicts"]] == ["ingredients"]


class Library:
    """What recipe-scrapers gives for a site it has its own rules for."""

    def __init__(self, ingredients, steps=("Stir",), title="Stew", groups=()):
        self.lines, self.steps, self.name, self.groups = ingredients, steps, title, groups

    def title(self):
        return self.name

    def ingredients(self):
        if self.lines is None:
            raise AttributeError("The page changed.")
        return list(self.lines)

    def instructions(self):
        return "\n".join(self.steps)

    def ingredient_groups(self):
        return self.groups


def test_library_lines_replace_poorer_page_data(monkeypatch):
    monkeypatch.setattr(cards, "scrape_html", lambda *_, **__: Library(["1 cup rice", "2 carrots"]))
    doc, card = read(site(["rice", "carrots"], STIR, []))
    assert texts(doc["ingredients"]) == ["1 cup rice", "2 carrots"]
    assert card["structured_source"]["adapter"] == "recipe-scrapers"
    assert card["structured_source"]["fields"]["ingredients"] == "ingredients"


@pytest.mark.parametrize("library", [
    Library(None), Library([]), Library(["1 cup rice"]), Library(["Tea", "Milk", "Ice"], title="Another recipe")])
def test_a_library_that_misreads_the_page_changes_nothing(monkeypatch, library):
    """It fails, finds nothing, finds a few lines, or read another of the page's recipes."""
    lines = ["1 cup rice", "2 carrots", "Salt"]
    other = json.dumps({"@type": "Recipe", "name": "Another", "recipeIngredient": ["Tea"], "recipeInstructions": STIR})
    raw = site(lines, STIR, []) + f'<script type="application/ld+json">{other}</script>'.encode()
    monkeypatch.setattr(cards, "scrape_html", lambda *_, **__: library)
    doc, _ = read(raw)
    assert (doc["title"], texts(doc["ingredients"]), texts(doc["steps"])) == ("Stew", lines, ["Stir"])


def test_library_failure_leaves_the_page_data(monkeypatch):
    def fail(*_, **__):
        raise TypeError("unexpected markup")
    monkeypatch.setattr(cards, "scrape_html", fail)
    assert texts(read(site(["Rice"], STIR, []))[0]["ingredients"]) == ["Rice"]


def test_complete_recipe_with_page_data_is_selected_first():
    notes = b"<h1>About rice</h1><h2>Ingredients</h2><li>Use long grain</li><h2>Directions</h2><li>Rinse</li>"
    doc, evidence = extract_cards(notes + site(["1 cup rice"], STIR, ["1 cup rice"]), "text/html")
    assert doc["title"] == "Stew"
    assert ([x["title"] for x in evidence["candidates"]], evidence["selected"]) == (["About rice", "Stew"], 1)


def test_a_whole_recipe_after_fifty_cards_is_still_offered():
    notes = b"".join(b"<h1>Note %d</h1><h2>Ingredients</h2><li>Use grain %d</li>" % (n, n) for n in range(60))
    doc, evidence = extract_cards(notes + site(["1 cup rice"], STIR, ["1 cup rice"]), "text/html")
    assert (doc["title"], len(evidence["candidates"]), evidence["selected"]) == ("Stew", 50, 49)


def test_only_data_of_the_same_recipe_fills_in_missing_steps():
    def steps(*visible):
        return read(site(["1 cup flour", "2 eggs"], STIR, visible, directions=[]))
    assert texts(steps("1 cup flour", "4 eggs")[0]["steps"]) == ["Stir"]
    doc, card = steps("2 cups flour", "4 eggs")
    assert doc["steps"] == [] and card["conflicts"][-1] == {"field": "steps", "visible": [], "structured": ["Stir"]}


def test_a_line_from_the_data_still_finds_what_the_page_said():
    shown = ["1 cup flour", "0.75 leek"]
    assert closest("0.75 cup (60 g) leek", shown) == "0.75 leek"
    assert closest("2 eggs", shown) is None


def test_a_section_that_only_the_page_shows_is_reported():
    lines = ["1 cup rice", "Salt", "<h3>Topping</h3>", "Parsley", "Basil", "Thyme", "<h3>Equipment</h3>", "Pan", "Pot"]
    _, card = read(site(["1 cup rice", "Salt"], STIR, lines))
    assert card["conflicts"][0]["visible"] == ["1 cup rice", "Salt", "Parsley", "Basil", "Thyme"]


@pytest.mark.parametrize("directions", [["Boil", "Drain", "Serve hot"], ["Soak", "Boil", "Drain"]])
def test_a_step_that_only_the_page_shows_is_reported(directions):
    _, card = read(site(["Rice"], [{"text": "Boil"}, {"text": "Drain"}], ["Rice"], directions))
    assert card["conflicts"] == [{"field": "steps", "visible": directions, "structured": ["Boil", "Drain"]}]


def test_a_block_of_steps_with_another_number_loses_no_step():
    page = ["Boil the rice for 12 minutes.", "Drain it."]
    doc, card = read(site(["Rice"], "Boil the rice for 10 minutes. Drain it.", ["Rice"], page))
    assert texts(doc["steps"]) == page
    assert card["conflicts"][0]["visible"] == page


def test_a_step_that_the_page_cuts_short_stays_whole():
    page = ["Wash the rice.", "Boil it for 10 minutes.", "Drain it.", "Serve."]
    doc, card = read(site(["Rice"], [{"text": "Wash the rice. Boil it."}, {"text": "Drain it. Serve."}], ["Rice"], page))
    assert texts(doc["steps"]) == ["Wash the rice. Boil it.", "Drain it.", "Serve."]
    assert card["conflicts"][0]["visible"] == page


def test_a_list_in_one_line_takes_the_amounts_from_the_page():
    doc, card = read(site(["Rice, salt"], STIR, ["1 cup rice", "1 tsp salt"]))
    assert texts(doc["ingredients"]) == ["1 cup rice", "1 tsp salt"]
    assert card["conflicts"]


@pytest.mark.parametrize(("data", "page"), [
    ("5 minutes before serving, add the peas", "15 minutes before serving, add the peas"),
    ("Bake at 35", "Bake at 350"), ("Bake for 10 minutes", "Do not bake for 10 minutes")])
def test_a_step_inside_another_is_still_a_conflict(data, page):
    doc, card = read(site(["Peas"], [{"text": data}], ["Peas"], [page]))
    assert texts(doc["steps"]) == [page]
    assert card["conflicts"] == [{"field": "steps", "visible": [page], "structured": [data]}]


def test_each_line_takes_the_amount_from_its_own_place():
    page = ["2 tbsp extra virgin olive oil", "3 cloves garlic", "1 tsp salt", "1 tbsp olive oil", "2 tbsp parsley"]
    doc, card = read(site(["Olive oil", "Garlic", "Salt", "Parsley"], STIR, page))
    assert texts(doc["ingredients"]) == [page[0], page[1], page[2], page[4]]
    assert card["conflicts"][0]["visible"] == page


def test_page_headings_beat_one_section_around_all_steps():
    steps = [{"@type": "HowToSection", "name": "Instructions", "itemListElement": [{"text": "Knead"}, {"text": "Boil"}]}]
    raw = site(["Flour"], steps, ["Flour"], []).replace(
        b"<ol></ol>", b"<h3>Dough</h3><ol><li>Knead</li></ol><h3>Sauce</h3><ol><li>Boil</li></ol>")
    assert [(x["text"], x["group"]) for x in read(raw)[0]["steps"]] == [("Knead", "Dough"), ("Boil", "Sauce")]


def test_steps_that_the_page_joins_keep_their_own_section():
    steps = [{"@type": "HowToSection", "name": name, "itemListElement": [{"text": text}]}
             for name, text in (("Sauce", "Chop the tomatoes."), ("Pasta", "Boil the pasta."))]
    doc, _ = read(site(["Pasta"], steps, ["Pasta"], ["Chop the tomatoes. Boil the pasta."]))
    assert [x["group"] for x in doc["steps"]] == ["Sauce", "Pasta"]


def test_another_recipe_that_the_library_reads_changes_nothing(monkeypatch):
    monkeypatch.setattr(cards, "scrape_html", lambda *_, **__: Library(["4 tea bags", "Ice"], ["Chill"], "Iced tea"))
    doc, _ = read(site(["1 lb beef", "2 carrots"], STIR, []))
    assert (texts(doc["ingredients"]), texts(doc["steps"])) == (["1 lb beef", "2 carrots"], ["Stir"])


def test_library_that_misses_a_section_or_gives_code_changes_nothing(monkeypatch):
    lines = ["Flour", "Water", "Yeast", "Tomato", "Basil", "Salt"]
    for wrong in (lines[:3], lines[:5], ["{'name': 'Flour'}", *lines[1:]]):
        monkeypatch.setattr(cards, "scrape_html", lambda *_, wrong=wrong, **__: Library(wrong))
        assert texts(read(site(lines, STIR, []))[0]["ingredients"]) == lines


def test_wrapped_ingredient_is_read():
    doc, card = read(site([{"@type": "HowToSupply", "name": "1 lb beef"}, "2 carrots"], STIR, ["1 lb beef", "2 carrots"]))
    assert texts(doc["ingredients"]) == ["1 lb beef", "2 carrots"]
    assert card["conflicts"] == []


def test_equal_titles_beat_more_equal_lines():
    base = ["1 cup flour", "1 cup sugar", "2 eggs"]
    vanilla = site(base, STIR, [], title="Tips", name="Vanilla cupcakes").split(b"<h1>")[0]
    doc, evidence = extract_cards(vanilla + site([*base, "1/2 cup cocoa powder"], STIR, [*base, "3/4 cup cocoa powder"],
                                                 title="Chocolate cupcakes", name="Chocolate cupcakes"), "text/html")
    assert (doc["title"], texts(doc["ingredients"])[-1]) == ("Chocolate cupcakes", "3/4 cup cocoa powder")
    assert [x["title"] for x in evidence["candidates"]] == ["Chocolate cupcakes", "Vanilla cupcakes"]


def test_an_import_from_before_still_finds_its_card():
    """Page furniture is out of the draft but stays in the card's place on the page."""
    raw = site(["1 cup rice", "Salt"], STIR, ["1 cup rice", "Salt"], after="".join(f"<li>Nice {n}</li>" for n in range(16)))
    _, evidence = extract_cards(raw, "text/html")
    card = evidence["candidates"][0]
    assert sum(x.get("role") == "line" for x in card["locators"]) == 19
    assert match_card({**evidence, "candidates": [{**card, "document": {}}]}, evidence) == 0


def test_a_huge_list_of_steps_is_cut_before_it_is_matched():
    steps = [{"text": f"Data {n} alpha"} for n in range(20000)]
    start = time.monotonic()
    doc, evidence = extract_cards(site(["Rice"], steps, ["Rice"], [f"Page {n} beta" for n in range(100)]), "text/html")
    assert len(doc["steps"]) == 500 and evidence["warnings"] == ["Only the first 500 steps were read"]
    assert time.monotonic() - start < 20


@pytest.mark.parametrize(("steps", "page"), [
    (["Wash the rice. Boil the rice in water. Drain the rice well.", "Serve hot."],
     ["Wash the rice.", "Taste", "Boil the rice in water.", "Drain the rice well.", "Serve hot."]),
    (["Boil the pasta for 10 minutes until tender. Drain the pasta well in a colander. Rest 5 minutes."],
     ["Boil the pasta for 10 minutes until tender.", "Drain the pasta well in a colander."]),
    (["Boil the pasta for 10 minutes", "Drain it"], ["Boil the pasta and drain it"])])
def test_steps_that_the_page_shows_in_part_stay_whole(steps, page):
    doc, card = read(site(["Rice"], [{"text": text} for text in steps], ["Rice"], page))
    assert texts(doc["steps"]) == steps
    assert card["conflicts"][0]["field"] == "steps"


def test_ingredients_that_the_page_shows_in_part_stay_whole():
    line = "Salt, pepper, cumin, oregano, paprika"
    doc, card = read(site([line, "Rice"], STIR, ["1 tsp salt", "1 tsp pepper", "1 tsp cumin", "Rice"]))
    assert texts(doc["ingredients"]) == [line, "Rice"]
    assert card["conflicts"]


@pytest.mark.parametrize("name", ["S'mores topping", "Plantain topping", "Step 2: topping", "For the shared plate"])
def test_a_section_with_an_unusual_name_is_reported(name):
    lines = ["1 cup rice", "Salt", f"<h3>{name}</h3>", "Graham crackers", "Marshmallows", "Chocolate", "Butter"]
    _, card = read(site(["1 cup rice", "Salt"], STIR, lines))
    assert "Marshmallows" in card["conflicts"][0]["visible"]


def test_lines_in_paragraphs_and_in_an_earlier_list_are_reported():
    raw = site(["1 cup rice", "Salt"], [{"text": "Boil"}, {"text": "Drain"}], [], [])
    raw = raw.replace(b"<ul></ul>", b"<ul><li>Olive oil</li></ul><ul><li>1 cup rice</li><li>Salt</li></ul>").replace(
        b"<ol></ol>", b"<p>Soak</p><p>Boil</p><p>Drain</p><p>Serve hot</p>")
    _, card = read(raw)
    assert [x["visible"] for x in card["conflicts"]] == [
        ["Olive oil", "1 cup rice", "Salt"], ["Soak", "Boil", "Drain", "Serve hot"]]


@pytest.mark.parametrize("wrong", [["flour", "sugar"], ["2 cups flour", "1 cup sugar", "4 tea bags"]])
def test_library_lines_without_amounts_or_from_another_recipe_change_nothing(monkeypatch, wrong):
    tea = json.dumps({"@type": "Recipe", "name": "Tea", "recipeIngredient": ["4 tea bags"], "recipeInstructions": "Brew"})
    raw = site(["2 cups flour", "1 cup sugar"], STIR, []) + f'<script type="application/ld+json">{tea}</script>'.encode()
    monkeypatch.setattr(cards, "scrape_html", lambda *_, **__: Library(wrong))
    assert texts(read(raw)[0]["ingredients"]) == ["2 cups flour", "1 cup sugar"]


def test_one_shared_line_does_not_make_the_library_right(monkeypatch):
    potatoes = Library(["1 kg potatoes", "Salt"], ["Boil the potatoes in salted water, then drain them."], "Potatoes")
    monkeypatch.setattr(cards, "scrape_html", lambda *_, **__: potatoes)
    assert texts(read(site(["1 lb beef", "Salt"], STIR, []))[0]["steps"]) == ["Stir"]


def test_many_gaps_of_unequal_lines_stay_fast():
    def lines(size, name):
        return [x for block in range(4) for x in [
            *(" ".join(f"{name}{chr(97 + n % 26)}{chr(97 + k % 26)}{chr(97 + k // 26)}" for k in range(size))
              for n in range(100)), f"Equal {'abcd'[block]}"]]
    start = time.monotonic()
    extract_cards(site(["Rice"], [{"text": x} for x in lines(150, "x")], ["Rice"], lines(2, "x")), "text/html")
    assert time.monotonic() - start < 20
