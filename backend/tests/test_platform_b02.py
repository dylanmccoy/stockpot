"""B02: how many a recipe serves and how long it takes, from the page to the saved recipe and back out."""

import hashlib
import json
from pathlib import Path

import pytest
import yaml

from platform_app import cards as card_reader
from platform_app.cards import extract_cards
from platform_app.interchange import export_document
from platform_app.persistence import encode
from platform_app.recipes import canonical_document
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, clock, platform, queue, recipe, whole
from tests.test_platform_e03a3 import bench, graph
from tests.test_platform_e04a2 import lasagna, preview, promote
from tests.test_platform_p07 import Remote

BREAD = {"@type": "Recipe", "name": "Bread", "recipeIngredient": ["1 cup flour"], "recipeInstructions": "Bake"}
MISSING = object()


def card_html(title="Bread", line="1 cup flour", step="Bake"):
    return (f"<h1>{title}</h1><h2>Ingredients</h2><ul><li>{line}</li></ul>"
            f"<h2>Steps</h2><ol><li>{step}</li></ol>")


def page(*recipes, visible=""):
    """A page whose data holds these recipes, each given as the fields that differ from the bread."""
    data = {"@context": "https://schema.org", "@graph": [{**BREAD, **fields} for fields in recipes]}
    return f'<script type="application/ld+json">{json.dumps(data)}</script>{visible}'.encode()


def facts(document):
    return document.get("servings"), document.get("total_minutes")


def cards(raw):
    return [candidate["document"] for candidate in extract_cards(raw, "text/html")[1]["candidates"]]


def read(**fields):
    document, = cards(page({name: value for name, value in fields.items() if value is not MISSING}))
    return facts(document)


# --- Reading a page ----------------------------------------------------------

@pytest.mark.parametrize("said, servings", [
    ("4 servings", 4), (4, 4), (["4"], 4), ("4-6 servings", 4), ("24 cookies", None),
    ("Serves 4", 4), ("4 people", 4), ("4 portions", 4), ("Serves 4 to 6", 4), (["4", "4 servings"], 4),
    ("Servings: 4", 4), ("Yield: 4 servings", 4), ("Makes 4 servings", 4), ("SERVES 4 PEOPLE", 4), ("4 – 6", 4),
    ("1 serving", 1), (4.0, 4), (" 4 \u00a0servings. ", 4), ("<b>4</b> servings", 4), (["4 servings", ""], 4),
    (["24", "24 cookies"], None), ("Makes 24", None), ("1 loaf", None),
    (["4 servings", "6 servings"], None), ("Serves 4 (makes 12 rolls)", None),
    (["4 servings", "1 loaf"], None),
    (1, 1), ("1,000 servings", 1000), ("1000", 1000), (0, None), ("0 servings", None), (1001, None),
    ("1001 servings", None), ("4-2000 servings", None), ("2.5 servings", None), (2.5, None), (-4, None),
    ("6-4 servings", None), ("4 dozen servings", None), ("about 4 servings", None), ("4 servings per batch", None),
    ("four servings", None), ("Serving size: 4 cookies", None), ("¼ serving", None), ("4\u00bd servings", None),
    (True, None), (None, None), ("", None), ([], None), ({"@type": "QuantitativeValue", "value": 4}, None),
    ([["4"]], None), (10 ** 400, None), ("9" * 5000, None), (MISSING, None),
])
def test_page_yields_give_servings(said, servings):
    assert read(recipeYield=said) == (servings, None)


@pytest.mark.parametrize("total, prep, cook, minutes", [
    ("PT1H30M", MISSING, MISSING, 90), ("PT90M", MISSING, MISSING, 90), ("P0DT1H30M", MISSING, MISSING, 90),
    ("P0Y0M0DT0H35M0.000S", MISSING, MISSING, 35), (" pt45m ", MISSING, MISSING, 45), ("PT1.5H", MISSING, MISSING, 90),
    ("P1W", MISSING, MISSING, 10_080), ("PT30S", MISSING, MISSING, 1), ("PT10M1S", MISSING, MISSING, 11),
    ("soon", MISSING, MISSING, None), ("1 hour", MISSING, MISSING, None), ("PT", MISSING, MISSING, None),
    ("P", MISSING, MISSING, None), ("P1DT", MISSING, MISSING, None), ("30", MISSING, MISSING, None),
    ("1:30", MISSING, MISSING, None), ("P1M", MISSING, MISSING, None), ("P1Y", MISSING, MISSING, None),
    ("-PT30M", MISSING, MISSING, None), (90, MISSING, MISSING, None), (["PT1H", "PT2H"], MISSING, MISSING, None),
    ({"@type": "Duration"}, MISSING, MISSING, None), ("PT" + "9" * 5000 + "M", MISSING, MISSING, None),
    ("PT1H", "PT10M", "PT20M", 60),
    (MISSING, "PT15M", "PT30M", 45), ("PT0M", "PT15M", "PT30M", 45), (None, "PT15M", "PT30M", 45),
    ("", "PT15M", "PT30M", 45), (MISSING, "PT30S", "PT30S", 1),
    (MISSING, "PT15M", MISSING, None), (MISSING, "PT15M", "soon", None), (MISSING, "PT15M", "PT0M", None),
    (MISSING, "PT0M", "PT15M", None), (MISSING, MISSING, "PT15M", None), ("PT0M", MISSING, MISSING, None),
    ("about an hour", "PT15M", "PT30M", None), ("P8D", "PT15M", "PT30M", None),
    ("P7D", MISSING, MISSING, 10_080), ("P7DT1M", MISSING, MISSING, None), ("P7DT1S", MISSING, MISSING, None),
    (MISSING, "P6D", "P1DT1M", None),
])
def test_page_times_give_minutes(total, prep, cook, minutes):
    assert read(totalTime=total, prepTime=prep, cookTime=cook) == (None, minutes)


def microdata(yields="4-6 servings", **times):
    tags = "".join(f'<meta itemprop="{name}" content="{value}">' for name, value in times.items())
    return (f'<div itemscope itemtype="https://schema.org/Recipe"><span itemprop="name">Bread</span>'
            f'<span itemprop="recipeYield">{yields}</span>{tags}<span itemprop="recipeIngredient">1 cup flour</span>'
            f'<div itemprop="recipeInstructions">Bake</div></div>').encode()


@pytest.mark.parametrize("raw, expected", [
    (microdata(prepTime="PT10M", cookTime="soon"), (4, None)),
    (microdata(prepTime="PT10M", cookTime="PT20M"), (4, 30)),
    (microdata("24 cookies", totalTime="PT1H", cookTime="PT20M"), (None, 60)),
    (microdata(totalTime="PT0M"), (4, None)),
])
def test_microdata_follows_the_same_rules(raw, expected):
    document, = cards(raw)
    assert document["title"] == "Bread"
    assert facts(document) == expected


def test_each_card_takes_its_own_values():
    soup = {"name": "Soup", "recipeIngredient": ["Water"], "recipeInstructions": "Simmer"}
    raw = page({**soup, "recipeYield": "2 servings", "totalTime": "PT20M"},
               {"recipeYield": "6 servings", "totalTime": "PT3H"},
               visible=card_html() + card_html("Pie", "1 apple", "Fold") + card_html("Soup", "Water", "Simmer"))
    assert [(card["title"], *facts(card)) for card in cards(raw)] == [
        ("Bread", 6, 180), ("Pie", None, None), ("Soup", 2, 20)]


def test_a_card_with_a_similar_name_takes_nothing_from_its_neighbour():
    cupcakes = {"name": "Vanilla cupcakes", "recipeIngredient": ["1 cup flour"], "recipeYield": "12 servings"}
    raw = page(cupcakes, visible=card_html("Mini vanilla cupcakes") + card_html("Vanilla cupcakes"))
    assert [(card["title"], *facts(card)) for card in cards(raw)] == [
        ("Mini vanilla cupcakes", None, None), ("Vanilla cupcakes", 12, None)]


@pytest.mark.parametrize("visible", ["", card_html(), card_html(step="Bake at 350 degrees")])
@pytest.mark.parametrize("copies", [
    [{"recipeYield": 4}, {}], [{}, {"recipeYield": 4}], [{"recipeYield": 4}, {"recipeYield": "Serves 4"}]])
def test_repeated_page_data_gives_one_card(visible, copies):
    document, = cards(page(*copies, visible=visible))
    assert facts(document) == (4, None)


def test_copies_that_disagree_give_no_value():
    document, = cards(page({"recipeYield": 4, "totalTime": "PT1H"}, {"recipeYield": 6, "totalTime": "PT1H"}))
    assert facts(document) == (None, 60)


@pytest.mark.parametrize("one, other", [
    ({"recipeYield": 24}, {"recipeYield": ["24", "24 cookies"]}), ({"recipeYield": 24}, {"recipeYield": "Makes 24"}),
    ({"prepTime": "PT5M", "cookTime": "PT15M"}, {"totalTime": "about 2 hours"}),
    ({"totalTime": "PT1H"}, {"prepTime": "PT5M", "cookTime": "soon"})])
def test_a_copy_that_says_something_else_gives_no_value(one, other):
    for copies in ((one, other), (other, one)):
        document, = cards(page(*copies))
        assert facts(document) == (None, None)


@pytest.mark.parametrize("own_first", [True, False])
def test_of_two_cards_with_one_title_the_closest_takes_the_data(own_first):
    own, other = card_html(), card_html(step="Bake at 350 degrees")
    raw = page({"recipeYield": 4}, visible=own + other if own_first else other + own)
    assert {card["steps"][0]["text"]: facts(card) for card in cards(raw)} == {
        "Bake at 350 degrees": (None, None), "Bake": (4, None)}


def test_a_recipe_shown_twice_still_takes_its_values():
    document, = cards(page({"recipeYield": 4}, visible=card_html(step="Bake hot") * 2))
    assert facts(document) == (4, None)


def test_two_cards_as_close_to_the_data_take_nothing():
    raw = page({"recipeYield": 4}, visible=card_html(step="Bake hot") + card_html(step="Bake cool"))
    assert [facts(card) for card in cards(raw)] == [(None, None), (None, None)]


LOAF = {"recipeYield": "4 servings", "totalTime": "PT30M", "recipeInstructions": ["Mix", "Bake"]}
CHILLED = {"recipeYield": "8 servings", "totalTime": "PT2H", "recipeInstructions": ["Mix", "Chill"]}


def shown_card(title, lines, *steps):
    listed = ("".join(f"<li>{text}</li>" for text in texts) for texts in (lines, steps))
    return "<h1>{}</h1><h2>Ingredients</h2><ul>{}</ul><h2>Steps</h2><ol>{}</ol>".format(title, *listed)


@pytest.mark.parametrize("data", [(LOAF, CHILLED), (CHILLED, LOAF)])
@pytest.mark.parametrize("steps, expected", [
    (["Mix", "Bake"], (4, 30)), (["Mix", "Chill"], (8, 120)), (["Mix"], (None, None)), (["Fry", "Rest"], (None, None))])
def test_a_card_takes_the_values_of_the_recipe_with_its_steps(data, steps, expected):
    first = cards(page(*data, visible=shown_card("Bread", ["1 cup flour"], *steps)))[0]
    assert facts(first) == expected


def test_a_card_with_only_the_name_of_other_data_takes_nothing():
    raw = page(LOAF, CHILLED, visible=shown_card("Bread", ["1 cup flour"], "Mix", "Bake")
               + shown_card("Bread", ["2 cups rye"], "Fry"))
    assert [facts(card) for card in cards(raw)] == [(4, 30), (None, None)]


@pytest.mark.parametrize("easy_first", [True, False])
def test_of_two_similar_names_the_closest_takes_the_data(easy_first):
    lines = ["3 apples", "1 cup flour", "2 tbsp sugar"]
    easy = shown_card("Easy apple pie", [*lines[:2], "1 egg"], "Stir")
    best = shown_card("Best apple pie", lines, "Fold", "Bake")
    raw = page({"name": "Apple pie", "recipeIngredient": lines, "recipeInstructions": ["Fold", "Bake"], "recipeYield": 8},
               visible=easy + best if easy_first else best + easy)
    assert {card["title"]: facts(card) for card in cards(raw)} == {
        "Easy apple pie": (None, None), "Best apple pie": (8, None)}


@pytest.mark.parametrize("listed, whole_text, servings", [
    ("4 servings", "4", 4), ("4 servings", "24", None), (["24", "24 cookies"], "24", None)])
@pytest.mark.parametrize("visible", ["", shown_card("Bread", ["1 cup flour"], "Mix.", "Bake.")])
def test_copies_that_split_their_steps_differently_are_one_recipe(listed, whole_text, servings, visible):
    raw = page({"recipeYield": listed, "recipeInstructions": ["Mix.", "Bake."]},
               {"recipeYield": whole_text, "recipeInstructions": "Mix. Bake."}, visible=visible)
    assert {facts(card) for card in cards(raw)} == {(servings, None)}


def overview(title="Bread", *lines):
    return f"<h1>{title}</h1><h2>Ingredients</h2><ul>{''.join(f'<li>{line}</li>' for line in lines)}</ul>"


APPLE = {"name": "Apple pie", "recipeIngredient": ["3 apples", "1 cup flour", "2 tbsp sugar"]}


@pytest.mark.parametrize("fields, visible", [
    ({}, overview("Bread", "1 cup flour")), ({}, overview("Bread", "2 cups flour")),
    ({}, overview("Bread", "3 cups rye", "1 tsp salt")), ({}, card_html(step="Bake hot")),
    ({}, overview("Bread", "1 cup flour") + card_html()), ({}, card_html("Bread rolls") + card_html()),
    (APPLE, overview("Easy apple pie", "3 apples", "1 cup flour", "1 egg"))])
def test_a_page_that_repeats_its_data_reads_like_one_that_states_it_once(fields, visible):
    """The visible wording stays, and a conflict shows what the data words differently or has besides."""
    def read_cards(*copies):
        found = extract_cards(page(*({**fields, **copy} for copy in copies), visible=visible), "text/html")[1]["candidates"]
        return [(card["document"], card["locators"], card["conflicts"]) for card in found]

    once = read_cards({"recipeYield": 4})
    assert read_cards({"recipeYield": 4}, {}) == read_cards({}, {"recipeYield": 4}) == once
    assert len(once) == visible.count("<h1>")
    assert all(locators for _, locators, _ in once)


PANCAKES = {"name": "Pancakes", "recipeIngredient": ["1 cup flour", "1 egg", "1 cup milk"]}
COOKIES = {"name": "Chocolate chip cookies", "recipeIngredient": ["2 cups flour", "1 cup sugar", "1 cup chocolate chips"]}


@pytest.mark.parametrize("data, visible", [
    (PANCAKES, card_html("Pancakes", "2 cups flour</li><li>2 eggs</li><li>2 cups milk")),
    (PANCAKES, card_html("Pancakes", "3 potatoes</li><li>1 onion", "Grate")),
    (COOKIES, card_html("Chocolate cookies", "2 cups flour</li><li>1 cup sugar</li><li>1/2 cup cocoa</li><li>1 egg", "Roll")),
    (APPLE, card_html("Easy apple pie", "3 apples</li><li>1 cup flour</li><li>1 egg", "Stir"))])
@pytest.mark.parametrize("copies", [1, 2])
def test_a_card_with_other_amounts_takes_no_number(data, visible, copies):
    """Four servings of the page's recipe say nothing about a double batch or another recipe."""
    stated = {**data, "recipeYield": "4 servings", "totalTime": "PT30M"}
    card, = cards(page(*[stated] * copies, visible=visible))
    assert facts(card) == (None, None)


def test_marks_around_an_ingredient_do_not_hide_its_recipe():
    raw = page({**PANCAKES, "recipeYield": 4}, visible=card_html(
        "Pancakes", "\u25a2 1 cup flour,</li><li>\u25a2  1 Egg.</li><li>\u25a2 1 cup milk"))
    assert facts(cards(raw)[0]) == (4, None)
    ranged = page({**PANCAKES, "recipeIngredient": ["1/2 cup flour"], "recipeYield": 4},
                  visible=card_html("Pancakes", "1-2 cup flour"))
    assert facts(cards(ranged)[0]) == (None, None)
    decimal = page({**PANCAKES, "recipeIngredient": ["5 cups flour"], "recipeYield": 4},
                   visible=card_html("Pancakes", ".5 cups flour"))
    assert facts(cards(decimal)[0]) == (None, None)


def test_a_visible_card_without_steps_shows_the_ones_in_repeated_data():
    raw = page({"recipeYield": 4}, {}, visible=overview("Bread", "2 cups flour"))
    card, = extract_cards(raw, "text/html")[1]["candidates"]
    assert (card["document"]["ingredients"], card["document"]["steps"]) == ([{"text": "2 cups flour"}], [])
    assert facts(card["document"]) == (None, None)  # The page gives the number for 1 cup.
    assert card["conflicts"] == [
        {"field": "ingredients", "visible": ["2 cups flour"], "structured": ["1 cup flour"]},
        {"field": "steps", "visible": [], "structured": ["Bake"]}]


def test_an_incomplete_copy_gives_no_number_to_two_recipes_of_its_name():
    raw = page({"recipeInstructions": "", "recipeYield": 4}, {"recipeInstructions": "Bake"}, {"recipeInstructions": "Fry"})
    assert [([line["text"] for line in card["steps"]], *facts(card)) for card in cards(raw)] == [
        ([], 4, None), (["Bake"], None, None), (["Fry"], None, None)]


@pytest.mark.parametrize("name", [
    "Bread", "Banana\nBread", "Banana <b>Bread</b>", "Banana&nbsp;Bread", "1<sup>1</sup>/<sub>2</sub> Loaf"])
def test_microdata_recipes_with_one_name_are_not_mixed(name):
    def named(raw):
        return raw.replace(b">Bread<", f">{name}<".encode())
    first = microdata().replace(b'<span itemprop="recipeYield">4-6 servings</span>', b"")
    second = microdata("8 servings").replace(b"flour", b"soy")
    assert facts(cards(named(first + second))[0]) == (None, None)
    assert facts(cards(microdata() + second.replace(b"Bread", b"Sauce"))[0]) == (4, None)


def loose_json(*recipes, visible=""):
    """Page data with a raw line break in a step, which strict JSON refuses and the scraper still reads."""
    scripts = b"".join(page({"recipeInstructions": "Mix\n and bake", **fields}) for fields in recipes)
    return scripts.replace(b"Mix\\n", b"Mix\n") + visible.encode()


SOY = {"recipeIngredient": ["1 cup soy"], "recipeYield": "8 servings", "totalTime": "PT2H"}
APART = (b'<div itemscope itemtype="https://schema.org/Recipe" itemref="%s"><span itemprop="recipeIngredient">1 cup %s</span>'
         b'<div itemprop="recipeInstructions">Bake</div>%s</div><p id="%s"><span itemprop="name">Bread</span></p>')


@pytest.mark.parametrize("raw", [
    loose_json({}, SOY), loose_json({}, SOY, visible=card_html()),
    APART % (b"a", b"flour", b"", b"a") + APART % (b"b", b"soy", b'<i itemprop="recipeYield">8 servings</i>', b"b"),
    b'<script type="application/ld+json">{"@context": "https://schema.org", "@type": "Recipe", "name": "Bread", '
    b'"recipeYield": 6}</script>' + microdata("4 servings")])
def test_no_value_comes_from_another_entry_of_the_name(raw):
    """The scraper fills the gaps of the first recipe from every later one with its name."""
    document = cards(raw)[0]
    assert (document["title"], document["ingredients"]) == ("Bread", [{"text": "1 cup flour"}])
    assert facts(document) == (None, None)


def test_loose_page_data_still_gives_its_values():
    assert facts(cards(loose_json({"recipeYield": 4, "totalTime": "PT1H"}))[0]) == (4, 60)


def test_visible_words_count_only_beside_the_recipe():
    """`test_platform_page_facts.py` has what is beside it."""
    document, = cards(("<p>Serves 4</p>" + card_html()).encode())
    assert facts(document) == (None, None)


# --- The saved recipe --------------------------------------------------------

BEFORE = json.loads((Path(__file__).parent / "fixtures" / "recipe_before_b02.json").read_text())
SOUP = {"title": "Soup", "servings": 4, "total_minutes": 90, "steps": [{"text": "Simmer"}]}
FIELDS = ("servings", "total_minutes")


def sha256(text):
    return hashlib.sha256(text.encode()).hexdigest()


def without_fields(app, table):
    """Rewrite stored documents as the app stored them before it had the two fields."""
    with app.state.engine.begin() as db:
        name, sql = db.exec_driver_sql(
            "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND name LIKE '%update'",
            (table,)).one()
        db.exec_driver_sql("DROP TRIGGER " + name)
        db.exec_driver_sql(f"UPDATE {table} SET document = json_remove(document, '$.servings', '$.total_minutes')")
        db.exec_driver_sql(sql)


def saved(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def opened(client, recipe):
    return as_saved(saved(client.get("/api/recipes/" + recipe["id"])))


def put(client, recipe, operation="edit", base=None, **changes):
    return client.put("/api/recipes/" + recipe["id"], json={
        "operation_id": operation, "base_revision": base or recipe["revision_id"],
        "document": {**whole(recipe["document"]), **changes}})


def revisions(client, recipe):
    return saved(client.get(f"/api/recipes/{recipe['id']}/history"))["revisions"]


def compared(client, recipe, before, after):
    return saved(client.get(f"/api/recipes/{recipe['id']}/compare", params={
        "before": before["revision_id"], "after": after["revision_id"]}))["changes"]


def exported(client, recipe, fmt="yaml"):
    return saved(client.get(f"/api/recipes/{recipe['id']}/export?format={fmt}"))["content"]


def everything(app):
    with app.state.engine.connect() as db:
        tables = db.exec_driver_sql("SELECT name FROM sqlite_master WHERE type = 'table'").scalars().all()
        return {name: [tuple(row) for row in db.exec_driver_sql("SELECT * FROM " + name)] for name in tables}


def test_a_recipe_from_before_keeps_its_digest_revisions_and_exports(platform):
    # Digests taken from the code at 2b0aad02, before the fields existed.
    empty = {**BEFORE, "servings": None, "total_minutes": None}
    for document in (BEFORE, empty):
        assert sha256(encode(canonical_document(document))) == \
            "13f0596398d69a4d621063d7a1767df0c7d68bd3504bb6887847521ca058a136"
        assert sha256(export_document(document, "yaml")) == \
            "81cbe29640475919b3c32f32c5858d86e45be614c3757093f2499be86dead187"
        assert sha256(export_document(document, "json")) == \
            "4aca9aa50aaba85bdb6cbc09d5181414abbb287fd9801d6d2458d61645ab6433"

    client = platform.register()
    old = recipe(client, document={"title": "Soup", "steps": [{"text": "Simmer"}]})
    without_fields(platform.app, "revisions")
    old, texts = opened(client, old), [exported(client, old, fmt) for fmt in ("yaml", "json")]
    assert not old["document"].keys() & set(FIELDS)

    reply = saved(put(client, old))

    assert reply["revision_id"] == old["revision_id"]
    assert len(revisions(client, old)) == 1
    assert [exported(client, old, fmt) for fmt in ("yaml", "json")] == texts
    assert "servings" not in texts[0] and "total_minutes" not in texts[0]


@pytest.mark.parametrize("field, value", [
    ("servings", 0), ("servings", 1001), ("servings", -4), ("servings", 2.5), ("servings", 4.0), ("servings", "4"),
    ("servings", True), ("total_minutes", 0), ("total_minutes", 10_081), ("total_minutes", "90"),
    ("servings", ...), ("total_minutes", ...),
])
def test_invalid_or_missing_values_change_nothing(platform, field, value):
    client = platform.register()
    soup = recipe(client, document=SOUP)
    draft = saved(client.post("/api/imports", content=page({"recipeYield": 4}), headers={
        "Content-Type": "text/html", "X-Operation-Key": "capture"}), 201)
    before = everything(platform.app)

    def bad(document):
        document = {**document, field: value}
        return {name: item for name, item in document.items() if item is not ...}

    for path, body in (("/api/recipes/" + soup["id"], {"base_revision": soup["revision_id"]}),
                       ("/api/imports/" + draft["id"], {"draft_id": draft["draft_id"]})):
        document = (soup if "base_revision" in body else draft)["document"]
        response = client.put(path, json={"operation_id": "bad", **body, "document": bad(document)})
        assert response.status_code == 422, response.text
        assert response.json()["detail"]["code"] == "invalid_request"
    assert everything(platform.app) == before


def test_the_limits_can_be_saved(platform):
    client = platform.register()
    for number, limits in enumerate([(1, 1), (1000, 10_080)]):
        kept = recipe(client, f"limit-{number}", {"title": "Limit", "servings": limits[0], "total_minutes": limits[1]})
        assert facts(opened(client, kept)["document"]) == limits


def test_a_cleared_value_is_one_revision(platform):
    client = platform.register()
    soup = recipe(client, document=SOUP)
    assert "servings: 4" in exported(client, soup)
    cleared = saved(put(client, soup, servings=None))
    assert facts(cleared["document"]) == (None, 90)
    assert len(revisions(client, soup)) == 2
    assert "servings" not in exported(client, soup) and "total_minutes: 90" in exported(client, soup)


@pytest.mark.parametrize("fmt", ["yaml", "json"])
def test_round_trip_variant_and_compare_keep_both(platform, fmt):
    client = platform.register()
    soup = recipe(client, document=SOUP)
    content = exported(client, soup, fmt)
    copy = saved(client.post("/api/interchange/import", json={
        "operation_id": "import", "format": fmt, "content": content}), 201)
    assert facts(opened(client, copy)["document"]) == (4, 90)
    assert {**yaml.safe_load(exported(client, copy, fmt)), "steps": None} == {**yaml.safe_load(content), "steps": None}
    variant = saved(client.post(f"/api/recipes/{soup['id']}/variants", json={
        "operation_id": "variant", "base_revision": soup["revision_id"], "revision_id": soup["revision_id"]}), 201)
    assert facts(variant["document"]) == (4, 90)

    edited = saved(client.put(f"/api/recipes/{soup['id']}/interchange", json={
        "operation_id": "edit", "base_revision": soup["revision_id"], "format": fmt,
        "content": json.dumps({**yaml.safe_load(content), "servings": 6})}))
    assert compared(client, soup, soup, edited) == [{"kind": "replaced", "field": "servings", "before": 4, "after": 6}]
    cleared = saved(put(client, edited, "clear", servings=None, total_minutes=None))
    assert compared(client, soup, edited, cleared) == [
        {"kind": "removed", "field": "servings", "before": 6},
        {"kind": "removed", "field": "total_minutes", "before": 90}]
    assert compared(client, soup, cleared, soup) == [
        {"kind": "added", "field": "servings", "after": 4},
        {"kind": "added", "field": "total_minutes", "after": 90}]


def test_restore_brings_both_back(platform):
    client = platform.register()
    soup = recipe(client, document=SOUP)
    cleared = saved(put(client, soup, servings=None, total_minutes=None))
    restored = saved(client.post(f"/api/recipes/{soup['id']}/restore", json={
        "operation_id": "restore", "base_revision": cleared["revision_id"], "revision_id": soup["revision_id"]}))
    assert facts(restored["document"]) == (4, 90)


@pytest.mark.parametrize("fmt", ["yaml", "json"])
@pytest.mark.parametrize("field, value", [
    ("servings", 0), ("servings", 1001), ("total_minutes", 0), ("total_minutes", 10_081),
    *((field, value) for field in FIELDS for value in (2.5, "4", True))])
def test_interchange_refuses_impossible_values(platform, field, value, fmt):
    client = platform.register()
    document = {"version": 1, "title": "Soup", field: value}
    content = json.dumps(document) if fmt == "json" else yaml.safe_dump(document)
    shown = saved(client.post("/api/interchange/preview", json={"format": fmt, "content": content}))
    assert [error["path"] for error in shown["errors"]] == [field]
    refused = client.post("/api/interchange/import", json={"operation_id": "import", "format": fmt, "content": content})
    assert refused.status_code == 422
    assert client.get("/api/recipes").json()["recipes"] == []


@pytest.mark.parametrize("change, named", [
    ({"servings": None}, [{"kind": "removed", "field": "servings", "before": 4}]),
    ({"total_minutes": 60}, [{"kind": "replaced", "field": "total_minutes", "before": 90, "after": 60}]), ({}, [])])
def test_an_edit_preview_names_what_happens_to_both(platform, change, named):
    client = platform.register()
    soup = recipe(client, document=SOUP)
    content = {**json.loads(exported(client, soup, "json")), **change}
    view = saved(client.post("/api/interchange/preview", json={
        "mode": "edit", "recipe_id": soup["id"], "format": "json",
        "content": json.dumps({key: value for key, value in content.items() if value is not None})}))
    assert view["summary"]["number_changes"] == named


def test_promotion_leaves_both_with_the_parent(platform):
    client = platform.register()
    parent = recipe(client, document={**lasagna(), "servings": 4, "total_minutes": 90})
    shown = saved(preview(client, parent))
    assert (facts(shown["parent_document"]), facts(shown["child_document"])) == ((4, 90), (None, None))
    done = saved(promote(client, parent), 201)
    assert facts(opened(client, parent)["document"]) == (4, 90)
    assert facts(opened(client, {"id": done["child_id"]})["document"]) == (None, None)


def test_accepting_a_diagram_keeps_both(bench):
    def approved(review):
        done = saved(bench.decide(review))
        assert done["state"] == "approved"
        return opened(bench.alice, {"id": review["recipe_id"]})["document"]

    local = bench.recipe()
    local = saved(put(bench.alice, local, "facts", servings=4, total_minutes=90))
    review = bench.ask(bench.open(local))
    bench.submit()
    bench.answer(graph(review))
    review = bench.view(review)
    review = bench.edit(review, {**review["document"], "engineering": {
        **review["document"]["engineering"], "complete": True}})
    kept = approved(review)
    assert kept["engineering"]["actions"] and facts(kept) == (4, 90)

    pasted = recipe(bench.alice, "pasted", {**SOUP, "title": "Pasted"})
    asked = {"purpose": "engineering", "instructions": ""}
    shown = saved(bench.alice.post(f"/api/recipes/{pasted['id']}/prompt-exchanges/preview", json=asked))
    exchange = saved(bench.alice.post(f"/api/recipes/{pasted['id']}/prompt-exchanges", json={
        "operation_id": "export", **asked, "base_revision": shown["base_revision"],
        "preview_digest": shown["preview_digest"]}), 201)
    step = pasted["document"]["steps"][0]["id"]
    answer = {**yaml.safe_load(exported(bench.alice, pasted)), "engineering": {"complete": True, "totals": [], "actions": [
        {"id": "simmer", "step_id": step, "label": "Simmer", "inputs": [], "outputs": []}]}}

    def check(document):
        return saved(bench.alice.post(f"/api/prompt-exchanges/{exchange['id']}/validate", json={
            "format": "json", "response": json.dumps(document), "prompt_sha256": exchange["prompt_sha256"]}))

    changed = check({**answer, "servings": 8})
    assert [error["path"] for error in changed["errors"]] == ["servings"]
    checked = check(answer)
    review = saved(bench.alice.post(f"/api/recipes/{pasted['id']}/engineering-conversions", json={
        "operation_id": "open", "base_revision": pasted["revision_id"], "exchange_id": exchange["id"],
        "response_digest": checked["exchange"]["response_digest"]}), 201)
    kept = approved(review)
    assert kept["engineering"]["actions"] and facts(kept) == (4, 90)


def test_saves_with_both_values_replay_and_conflict(platform):
    client = platform.register()
    soup = recipe(client, document=SOUP)
    first = saved(put(client, soup, "six", servings=6, total_minutes=60))
    later = saved(put(client, first, "eight", servings=8))
    assert saved(put(client, soup, "six", servings=6, total_minutes=60)) == first
    before = everything(platform.app)
    for changes in ({"servings": 7, "total_minutes": 60}, {"servings": 6, "total_minutes": 61}):
        reused = put(client, soup, "six", **changes)
        assert (reused.status_code, reused.json()["detail"]["code"]) == (409, "key_reused")
    stale = put(client, soup, "stale", servings=5)
    assert (stale.status_code, stale.json()["detail"]["code"]) == (409, "recipe_changed")
    assert everything(platform.app) == before
    assert facts(opened(client, soup)["document"]) == facts(later["document"]) == (8, 60)


# --- Imports and refresh -----------------------------------------------------

URL = "https://example.org/bread"
PLAIN, STATED = page({}), page({"recipeYield": "4 servings", "totalTime": "PT1H30M"})


@pytest.fixture
def remote(monkeypatch):
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    return remote


def imported(client, remote, body, key="first"):
    remote.body = body
    return saved(client.post("/api/imports/url", json={"operation_id": key, "url": URL}), 201)


def approved(client, draft, key="approve"):
    done = saved(client.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": key, "draft_id": draft["draft_id"]}))
    return opened(client, {"id": done["recipe_id"]})


def refreshed(client, recipe, key="refresh"):
    return saved(client.post(f"/api/recipes/{recipe['id']}/refresh", json={"operation_id": key}))


def merge(client, proposal, key="merge", **choices):
    return client.post(f"/api/imports/{proposal['import']['id']}/merge", json={
        "operation_id": key, "draft_id": proposal["import"]["draft_id"],
        "base_revision": proposal["preview"]["base_revision"], "choices": choices})


def shown(proposal):
    return {item["field"]: (item["status"], item["incoming"], item["household"])
            for item in proposal["preview"]["fields"] if item["status"] != "unchanged"}


BOTH_INCOMING = {"servings": ("incoming", ["4"], []), "total_minutes": ("incoming", ["90 min"], [])}


def test_approved_import_keeps_both_values(platform, remote):
    client = platform.register()
    draft = imported(client, remote, STATED)
    bread = approved(client, draft)
    assert facts(bread["document"]) == (4, 90)
    assert [facts(item["document"]) for item in revisions(client, bread)] == [(4, 90)]
    saved(put(client, bread, servings=6))
    kept = saved(client.get("/api/imports/" + draft["id"]))
    assert facts(kept["original_document"]) == (4, 90)


def test_an_unchanged_older_import_draft_records_no_correction(platform, remote):
    client = platform.register()
    imported(client, remote, PLAIN)
    without_fields(platform.app, "import_drafts")
    draft = client.get("/api/imports/" + client.get("/api/imports").json()["imports"][0]["id"]).json()
    assert not draft["document"].keys() & set(FIELDS)

    def edit(key, **changes):
        return saved(client.put("/api/imports/" + draft["id"], json={
            "operation_id": key, "draft_id": draft["draft_id"], "document": {**whole(draft["document"]), **changes}}))

    def corrections():
        with platform.app.state.engine.connect() as db:
            found = db.exec_driver_sql("SELECT envelope FROM observations WHERE event_key = 'import.corrected'")
            return [json.loads(json.loads(row)["context"]["changed"]) for row in found.scalars()]

    assert edit("same")["draft_id"] == draft["draft_id"]
    assert corrections() == []
    assert edit("real", servings=4)["draft_id"] != draft["draft_id"]
    assert corrections() == [["servings"]]


def test_an_unchanged_older_diagram_draft_keeps_its_version(bench):
    review = bench.open()
    with bench.engine.begin() as db:
        db.exec_driver_sql("UPDATE conversions SET document = json_remove(document, '$.servings', '$.total_minutes')")
    held = bench.view(review)
    assert not held["document"].keys() & set(FIELDS)
    assert bench.edit(held, {**held["document"], "servings": None, "total_minutes": None})["version"] == held["version"]


def test_refresh_offers_both_to_an_older_import(platform, remote):
    client = platform.register()
    bread = approved(client, imported(client, remote, PLAIN))
    without_fields(platform.app, "import_drafts")
    without_fields(platform.app, "revisions")
    remote.body = STATED
    proposal = refreshed(client, bread)
    assert shown(proposal) == BOTH_INCOMING
    assert not opened(client, bread)["document"].keys() & set(FIELDS)
    saved(merge(client, proposal))
    assert facts(opened(client, bread)["document"]) == (4, 90)
    assert len(revisions(client, bread)) == 2


def test_refresh_finds_an_older_card_that_only_gained_servings(platform, remote):
    """The two cakes share their title and every line, so only the exact card tells them apart."""
    client = platform.register()
    mix, bake = {"text": "Mix"}, {"text": "Bake"}
    first, second = ({"name": "Cake", "recipeInstructions": steps} for steps in ([mix, bake], [bake, mix]))
    cake = approved(client, imported(client, remote, page(first, second)))
    remote.body = page({**second, "recipeYield": 8}, {**first, "recipeYield": 4})
    proposal = refreshed(client, cake)
    assert shown(proposal) == {"servings": BOTH_INCOMING["servings"]}


def test_the_cooks_own_servings_are_a_conflict(platform, remote):
    client = platform.register()
    bread = saved(put(client, approved(client, imported(client, remote, PLAIN)), servings=6))
    remote.body = STATED
    proposal = refreshed(client, bread)
    assert shown(proposal) == {**BOTH_INCOMING, "servings": ("conflict", ["4"], ["6"])}
    assert merge(client, proposal, "unsettled").status_code == 422
    assert facts(opened(client, bread)["document"]) == (6, None)
    saved(merge(client, proposal, servings="household"))
    assert facts(opened(client, bread)["document"]) == (6, 90)


def test_an_unchanged_page_offers_both_only_when_regenerated(platform, remote):
    client = platform.register()
    draft = imported(client, remote, STATED)
    bread = saved(put(client, approved(client, draft), "clear", servings=None, total_minutes=None))
    # Approved from a draft that an earlier extractor read, over the same page.
    without_fields(platform.app, "import_drafts")
    without_fields(platform.app, "revisions")
    assert refreshed(client, bread) == {"outcome": "unchanged"}
    assert client.get(f"/api/recipes/{bread['id']}/refresh").json() == {"proposal": None}
    calls = remote.calls

    base = f"/api/imports/{draft['id']}/regenerate"
    asked = {"draft_id": draft["draft_id"], "task": "extraction"}
    view = saved(client.post(base + "/preview", json=asked))
    saved(client.post(base, json={"operation_id": "again", **asked, "preview_digest": view["preview_digest"]}))
    offered = client.get(f"/api/recipes/{bread['id']}/refresh").json()["regenerated"]
    assert shown(offered) == BOTH_INCOMING
    assert remote.calls == calls


def test_regenerating_never_offers_to_delete_the_steps_of_an_older_card(platform, remote):
    """An older reading offered repeated page data as a card of its own, next to a visible one without steps."""
    client = platform.register()
    lines = ["2 lb beef", "3 carrots", "1 onion"]
    stew = {"name": "Stew", "recipeIngredient": lines, "recipeInstructions": ["Brown", "Simmer"]}
    draft = imported(client, remote, page(stew, stew, visible=overview("Stew", *lines)))
    own = {"version": 1, "title": "Stew", "ingredients": [{"text": line} for line in lines],
           "steps": [{"text": "Brown"}, {"text": "Simmer"}]}
    with platform.app.state.engine.begin() as db:
        evidence = json.loads(db.exec_driver_sql("SELECT evidence FROM import_runs").scalar_one())
        evidence["candidates"][1:] = [{"title": "Stew", "document": own, "locators": [], "conflicts": [],
                                       "structured_source": evidence["structured_sources"][1]}]
        db.exec_driver_sql("UPDATE import_runs SET evidence = ?", (encode(evidence),))
    draft = saved(client.post(f"/api/imports/{draft['id']}/candidate", json={
        "operation_id": "pick", "draft_id": draft["draft_id"], "index": 1}))
    recipe = approved(client, draft)
    base = f"/api/imports/{draft['id']}/regenerate"
    asked = {"draft_id": draft["draft_id"], "task": "extraction"}
    view = saved(client.post(base + "/preview", json=asked))
    reply = client.post(base, json={"operation_id": "again", **asked, "preview_digest": view["preview_digest"]})
    assert reply.status_code == 409
    assert client.get(f"/api/recipes/{recipe['id']}/refresh").json() == {"proposal": None}
    assert [step["text"] for step in opened(client, recipe)["document"]["steps"]] == ["Brown", "Simmer"]


def test_previews_leave_both_values_alone(platform, remote):
    client = platform.register()
    bread = approved(client, imported(client, remote, STATED))
    remote.body = page({"recipeYield": 8, "totalTime": "PT2H"})
    refreshed(client, bread)
    content = exported(client, bread).replace("servings: 4", "servings: 12")
    view = saved(client.post("/api/interchange/preview", json={
        "format": "yaml", "content": content, "mode": "edit", "recipe_id": bread["id"]}))
    assert view["valid"] and view["summary"]["unchanged"] is False
    assert opened(client, bread) == bread


def test_extractor_version_tells_old_and_new_imports_apart(platform, remote, monkeypatch):
    client = platform.register()
    with monkeypatch.context() as before:
        before.setattr(card_reader, "VERSION", "recipe-cards/2")
        old = imported(client, remote, PLAIN)
    new = saved(client.post("/api/imports", content=STATED, headers={
        "Content-Type": "text/html", "X-Operation-Key": "new"}), 201)

    def version(draft):
        view = saved(client.post(f"/api/imports/{draft['id']}/regenerate/preview", json={
            "draft_id": draft["draft_id"], "task": "extraction"}))
        return view["previous_version"]["extractor"]

    assert (version(old), version(new)) == ("recipe-cards/2", "recipe-cards/8")


def test_both_values_survive_restart_and_restore(tmp_path, remote):
    source, target = tmp_path / "source.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(source) as original:
        client = original.register()
        draft = imported(client, remote, STATED)
        bread = fixtures.recipe_of(saved(put(client, approved(client, draft), servings=6)))
        history = revisions(client, bread)

    def check(instance):
        client = instance.login()
        assert opened(client, bread) == bread
        assert facts(bread["document"]) == (6, 90)
        assert revisions(client, bread) == history
        assert [facts(item["document"]) for item in history] == [(6, 90), (4, 90)]
        assert facts(client.get("/api/imports/" + draft["id"]).json()["original_document"]) == (4, 90)

    with fixtures.installation(source) as restarted:
        check(restarted)
        fixtures.restore_backup(source, target)
    with fixtures.installation(target) as recovered:
        check(recovered)
