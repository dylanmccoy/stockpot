"""Offline card extraction and authenticated candidate review."""

import json

from fastapi.testclient import TestClient
import pytest

from platform_app.capture import extract
from platform_app.cards import extract_cards
from platform_app.ingredient_parser import interpret
from platform_app.main import create_app
from platform_app.text_repair import without_half_emoji
from tests.test_platform_p01 import register
from tests.test_platform_p02 import capture, decision


def page():
    data = {"@context": "https://schema.org", "@graph": [
        {"@type": "Recipe", "name": "Bread", "recipeIngredient": ["1 cup flour", "Salt", "Salt"],
         "recipeInstructions": [{"@type": "HowToSection", "name": "Bake",
           "itemListElement": [{"@type": "HowToStep", "text": "Bake at 375 degrees"}]}]},
        {"@type": "Recipe", "name": "Soup", "recipeIngredient": ["Water"],
         "recipeInstructions": [{"@type": "HowToStep", "text": "Simmer"}]}]}
    return ("""<html><nav>Menu</nav><script type="application/ld+json">""" + json.dumps(data) +
        """</script><h1>Bread</h1><h2>Ingredients</h2><h3>Dough</h3>
        <ul><li>1 cup flour</li><li>Salt</li><li>Salt</li></ul>
        <h3>Sauce</h3><ul><li>Tomato</li></ul><h2>Directions</h2>
        <ol><li>Bake at 350 degrees</li></ol>
        <h1>Soup</h1><h2>Ingredients</h2><ul><li>Water</li></ul>
        <h2>Directions</h2><ol><li>Simmer</li></ol></html>""").encode()


def test_cards_groups_conflict_and_order():
    doc, evidence = extract_cards(page(), "text/html")
    assert doc["title"] == "Bread"
    assert [v["text"] for v in doc["ingredients"]] == ["1 cup flour", "Salt", "Salt"]
    assert [v["group"] for v in doc["ingredients"]] == ["Dough", "Dough", "Dough"]
    assert [v["title"] for v in evidence["candidates"]] == ["Bread", "Soup"]
    conflict = evidence["candidates"][0]["conflicts"]
    # The page's data decides the lines. One that only the page shows stays in the conflict.
    assert conflict[0]["visible"] == ["1 cup flour", "Salt", "Salt", "Tomato"]
    assert conflict[0]["structured"] == ["1 cup flour", "Salt", "Salt"]
    assert [v["text"] for v in doc["steps"]] == ["Bake at 350 degrees"]
    assert conflict[1]["visible"] == ["Bake at 350 degrees"]
    assert conflict[1]["structured"] == ["Bake at 375 degrees"]
    assert all(evidence["spans"][v["locator"]]["text"] for v in evidence["candidates"][0]["locators"])
    assert extract_cards(page(), "text/html") == (doc, evidence)


def test_duplicate_layout_and_unsupported_site():
    card = b"<h1>Pie</h1><h2>Ingredients</h2><ul><li>Salt</li><li>Salt</li></ul><h2>Steps</h2><p>Bake</p>"
    doc, evidence = extract_cards(card + card + b"<aside>Related</aside>", "text/html")
    assert len(evidence["candidates"]) == 1
    assert len(doc["ingredients"]) == 2
    assert doc["steps"][0]["text"] == "Bake"


def test_jsonld_graph_nested_steps_without_visible():
    data = {"@graph": [{"@type": "Recipe", "name": "Cake", "recipeIngredient": ["Egg"],
        "recipeInstructions": [{"@type": "HowToSection", "name": "Mix",
          "itemListElement": [{"@type": "HowToStep", "text": "Stir"},
             {"@type": "HowToSection", "name": "Bake",
              "itemListElement": [{"text": "Heat"}]}]}]}]}
    raw = ('<script type="application/ld+json">' + json.dumps(data) + '</script>').encode()
    doc, evidence = extract_cards(raw, "text/html")
    assert [s["text"] for s in doc["steps"]] == ["Stir", "Heat"]
    assert [s["group"] for s in doc["steps"]] == ["Mix", "Bake"]
    assert len(evidence["candidates"]) == 1


def test_independent_approval_and_privacy(tmp_path):
    app = create_app(tmp_path / "p03.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            alice, bob = register(client), register(client, "bob")
            draft = capture(client, alice, body=page()).json()
            assert decision(client, alice, draft, "approve", "no-confirm").status_code == 422
            path = f"/api/imports/{draft['id']}/candidate"
            payload = {"operation_id": "choose", "draft_id": draft["draft_id"], "index": 1}
            assert client.post(path, headers=bob, json=payload).status_code == 404
            chosen = client.post(path, headers=alice, json=payload).json()
            assert chosen["document"]["title"] == "Soup"
            assert chosen["source"]["source_id"] == draft["source"]["source_id"]
            assert client.post(path, headers=alice, json=payload).json() == chosen
            assert decision(client, alice, chosen, "approve", "approve-soup").status_code == 200
            response = client.post(f"/api/imports/{draft['id']}/approve", headers=alice,
                json={"operation_id": "approve-bread", "draft_id": draft["draft_id"],
                      "reviewed_conflicts": True})
            assert response.status_code == 200
            assert len(client.get("/api/recipes", headers=alice).json()["recipes"]) == 2
    finally:
        app.state.engine.dispose()




def test_nested_step_groups_and_trailing_prose():
    raw = b"<h1>Pie</h1><h2>Ingredients</h2><ul><li>Flour</li></ul><h2>Directions</h2><h3>Dough</h3><ol><li>Mix</li></ol><h3>Filling</h3><ol><li>Simmer</li></ol><p>Read our newsletter</p>"
    doc, evidence = extract_cards(raw, "text/html")
    assert [(s["group"], s["text"]) for s in doc["steps"]] == [("Dough", "Mix"), ("Filling", "Simmer")]
    assert len(evidence["candidates"]) == 1


def test_similar_title_conflict_and_structured_pointer():
    raw = b'<script type="application/ld+json">{"@graph":[{"@type":"Recipe","name":"Bread","recipeIngredient":["Flour"],"recipeInstructions":["Bake at 375 degrees"]}]}</script><h1>Easy Bread</h1><h2>Ingredients</h2><ul><li>Flour</li></ul><h2>Steps</h2><ol><li>Bake at 350 degrees</li></ol>'
    _, evidence = extract_cards(raw, "text/html")
    candidate = evidence["candidates"][0]
    assert candidate["conflicts"][0]["structured"] == ["Bake at 375 degrees"]
    assert candidate["structured_source"]["pointer"] == "/@graph/0"


def test_candidate_navigation_reuses_current_review(tmp_path):
    app = create_app(tmp_path / "navigation.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            auth = register(client)
            bread = capture(client, auth, body=page()).json()
            def choose(draft, index, key):
                return client.post(f"/api/imports/{draft['id']}/candidate", headers=auth,
                    json={"operation_id": key, "draft_id": draft["draft_id"], "index": index})
            soup = choose(bread, 1, "soup").json()
            back = choose(soup, 0, "back").json()
            assert back["id"] == bread["id"]
            assert choose(soup, 0, "soup").status_code == 409
            approved = client.post(f"/api/imports/{soup['id']}/approve", headers=auth,
                json={"operation_id": "approve", "draft_id": soup["draft_id"]}).json()
            assert choose(bread, 1, "again").json()["state"] == approved["state"]
    finally:
        app.state.engine.dispose()


def test_a_rejected_card_can_be_chosen_again(tmp_path):
    app = create_app(tmp_path / "rejected.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            auth = register(client)
            bread = capture(client, auth, body=page()).json()

            def choose(draft, index, key):
                return client.post(f"/api/imports/{draft['id']}/candidate", headers=auth,
                    json={"operation_id": key, "draft_id": draft["draft_id"], "index": index}).json()

            def close(draft, action, **fields):
                return client.post(f"/api/imports/{draft['id']}/{action}", headers=auth,
                    json={"operation_id": action + draft["id"], "draft_id": draft["draft_id"], **fields})

            first = choose(bread, 1, "one")
            assert close(first, "reject").status_code == 200
            again = choose(bread, 1, "two")
            assert (again["state"], again["document"]["title"]) == ("review", "Soup")
            assert again["id"] != first["id"]
            # The rejected import is older, but the open one is reused, as from a second tab.
            assert choose(bread, 1, "three")["id"] == again["id"]
            # A retry names the import its first reply named.
            retried = choose(bread, 1, "one")
            assert (retried["id"], retried["state"]) == (first["id"], "rejected")
            assert close(again, "approve").status_code == 200
            assert choose(bread, 1, "four")["id"] == again["id"]
            # The import that captured the page can be rejected too.
            assert close(bread, "reject").status_code == 200
            fresh = choose(again, 0, "bread")
            assert (fresh["state"], fresh["document"]["title"], fresh["id"] == bread["id"]) == ("review", "Bread", False)
            assert close(fresh, "approve", reviewed_conflicts=True).status_code == 200
    finally:
        app.state.engine.dispose()


def test_nested_list_markup_and_numbered_steps():
    raw = b"<h1>Pie</h1><h2>Ingredients</h2><ul><li><p>Flour</p></li></ul><h2>Steps</h2><ol><li><p>Mix</p></li><li><p>2. Bake</p></li></ol>"
    doc, evidence = extract_cards(raw, "text/html")
    assert [s["text"] for s in doc["steps"]] == ["Mix", "Bake"]
    assert [s["text"] for s in doc["ingredients"]] == ["Flour"]


def test_nested_structured_occurrence_pointers():
    _, evidence = extract_cards(b'<script type="application/ld+json">{"@graph":[{"@type":"Recipe","name":"Cake","recipeIngredient":["Egg","Egg"],"recipeInstructions":[{"@type":"HowToSection","itemListElement":[{"text":"Mix"},{"text":"Mix"}]}]}]}</script>', "text/html")
    fields = evidence["candidates"][0]["structured_source"]["fields"]
    assert fields["ingredients"] == ["/@graph/0/recipeIngredient/0", "/@graph/0/recipeIngredient/1"]
    assert fields["steps"] == ["/@graph/0/recipeInstructions/0/itemListElement/0/text",
                               "/@graph/0/recipeInstructions/0/itemListElement/1/text"]


def test_supported_origin_uses_offline_scraper():
    raw = b'<h1 class="bb-recipe-headline-title">Shake</h1><ul class="bb-recipe__ingredient-list"><li>Milk</li></ul><ol class="bb-recipe__directions-list"><li>Blend</li></ol>'
    doc, evidence = extract_cards(raw, "text/html", "https://bodybuilding.com/recipe/shake")
    assert [x["text"] for x in doc["ingredients"]] == ["Milk"]
    assert [x["text"] for x in doc["steps"]] == ["Blend"]
    assert evidence["candidates"][0]["structured_source"]["adapter"] == "recipe-scrapers"


def visible(ingredients, method="<ol><li>Mix</li></ol>"):
    return f"<h1>Cake</h1><h2>Ingredients</h2>{ingredients}<h2>Method</h2>{method}".encode()


def linked(steps, name="Cake"):
    recipe = {"@type": "Recipe", "name": name, "recipeIngredient": ["1 cup flour"], "recipeInstructions": steps}
    return ('<script type="application/ld+json">' + json.dumps(recipe) + "</script>").encode()


def words(raw, field="ingredients"):
    return [line["text"] for line in extract_cards(raw, "text/html")[0][field]]


def linked_steps(steps):
    """The step lines, once each has its own pointer."""
    doc, evidence = extract_cards(linked(steps), "text/html")
    pointers = evidence["candidates"][0]["structured_source"]["fields"]["steps"]
    assert len(pointers) == len(doc["steps"])
    return [line["text"] for line in doc["steps"]], [p.removeprefix("/recipeInstructions") for p in pointers]


HALF = "\ud83c"  # The first half of an emoji. JSON can hold it alone, and a file or database cannot.


def half_in(place):
    """The page data of a cake with half an emoji in one place, and a whole one in its name."""
    said = {name: f" {HALF}" if name == place else "" for name in ("name", "ingredient", "section", "step", "key")}
    recipe = {"@type": "Recipe", "name": "Cake \U0001f370" + said["name"], "recipeIngredient": ["1 cup flour" + said["ingredient"]],
              "recipeInstructions": [{"@type": "HowToSection", "name": "Dough" + said["section"], "itemListElement": [
                  {"@type": "HowToStep", "text": "Mix the flour" + said["step"]}]}]}
    return f'<script type="application/ld+json">{json.dumps({"main" + said["key"]: recipe})}</script>'


@pytest.mark.parametrize("place", ["name", "ingredient", "section", "step", "key"])
def test_half_an_emoji_in_page_data_is_a_question_mark(place):
    whole, _ = extract_cards(half_in(None).encode(), "text/html")
    doc, evidence = extract_cards(half_in(place).encode(), "text/html")
    mark = {name: " ?" if name == place else "" for name in ("name", "ingredient", "section", "step")}
    assert (whole["title"], doc["title"]) == ("Cake \U0001f370", "Cake \U0001f370" + mark["name"])
    assert doc["ingredients"] == [{"text": "1 cup flour" + mark["ingredient"]}]
    assert doc["steps"] == [{"text": "Mix the flour" + mark["step"], "group": "Dough" + mark["section"]}]
    assert evidence["candidates"][0]["document"] is doc
    json.dumps(evidence, ensure_ascii=False).encode()


@pytest.mark.parametrize("written, read", [
    (r"\ud83c", "?"), (r"\uDF70", "?"), (r"\ud83c\ud83c", "??"), (r"\ud83c\u0041", "?A"), (r"\ud83c\udf70\udf70", "\U0001f370?"),
    (r"\ud83c\ud83c\udf70", "?\U0001f370"), (r"\\\ud83c", "\\?"),
    # These are whole, or no code at all.
    (r"\ud83c\udf70", "\U0001f370"), (r"\\ud83c", r"\ud83c"), (r"\ud7ff\ue000", "\ud7ff\ue000"),
])
def test_only_half_an_emoji_is_a_question_mark(written, read):
    assert json.loads(without_half_emoji(f'"{written}"')) == read


def test_half_an_emoji_that_is_written_as_a_code_of_html_can_be_saved():
    page = """<div itemscope itemtype="https://schema.org/Recipe"><b itemprop="name">Cake</b>
        <i itemprop="recipeIngredient">1 cup flour &#55356;</i><p itemprop="recipeInstructions">Mix the flour &#xD83C;</p></div>"""
    for raw in (page.encode(), linked("<p>Mix the flour &#55356;</p>"), linked("Mix the flour &amp;#55356;")):
        doc, evidence = extract_cards(raw, "text/html")
        assert doc["steps"][0]["text"].startswith("Mix the flour")
        json.dumps(evidence, ensure_ascii=False).encode()


@pytest.mark.parametrize("markup, line", [
    ("1<sup>1</sup>/<sub>2</sub> cups flour", "1 1/2 cups flour"),
    ("1<sup>1/2</sup> cups flour", "1 1/2 cups flour"),
    ("1<sup>1</sup>&frasl;<sub>2</sub> cups flour", "1 1/2 cups flour"),
    ("1<sup>1</sup>⁄<sub>2</sub> cups flour", "1 1/2 cups flour"),
    ("1<sup>1</sup>/2 cups flour", "1 1/2 cups flour"),
    ('1<span class="f"><sup>1</sup><span>/</span><sub>2</sub></span> cups flour', "1 1/2 cups flour"),
    ("12<sup>11</sup>/<sub>16</sub> oz flour", "12 11/16 oz flour"),
    # Already apart, or no fraction at all.
    ("1 <sup>1</sup>/<sub>2</sub> cups flour", "1 1/2 cups flour"),
    ("<sup>1</sup>/<sub>2</sub> cup flour", "1/2 cup flour"),
    ("1<sup>½</sup> cups flour", "1½ cups flour"),
    ("Warm at 350<sup>o</sup>F", "Warm at 350oF"),
    ("Warm at 350<sup>0</sup>F", "Warm at 3500F"),
    ("Warm at 350<sup>0</sup>/180<sup>0</sup>", "Warm at 3500/1800"),
    ("10<sup>2</sup> g flour", "102 g flour"),
    ("1<sup>st</sup> flour", "1st flour"),
    ("flour<sup>1</sup>", "flour1"),
    ("flour<sup>1</sup>/<sub>2</sub>", "flour1/2"),
    ("Flour 00<sup>1</sup>, sifted", "Flour 001, sifted"),
    ("H<sub>2</sub>O", "H2O"),
])
def test_only_a_raised_fraction_leaves_its_whole_number(markup, line):
    assert words(visible(f"<ul><li>{markup}</li></ul>")) == [line]


@pytest.mark.parametrize("markup", [
    "1<sup>1</sup>/<sub>2</sub> cups flour", "1<sup>1/2</sup> cups flour", "1<sup>1</sup>&frasl;<sub>2</sub> cups flour",
    "1<sup><span>1</span>/<span>2</span></sup> cups flour"])
def test_every_reader_agrees_on_a_raised_fraction(markup):
    page = visible(f'<ul><li><span itemprop="recipeIngredient">{markup}</span></li></ul>').decode()
    micro = f'<div itemscope itemtype="https://schema.org/Recipe"><i itemprop="name">Cake</i>{page}</div>'
    linked_data = linked(["Mix"]).decode().replace("1 cup flour", markup)
    for raw, adapter in ((micro, "recipe-scrapers"), (linked_data + page, None)):
        doc, evidence = extract_cards(raw.encode(), "text/html")
        [card] = evidence["candidates"]
        assert card["structured_source"].get("adapter") == adapter
        assert not [conflict for conflict in card["conflicts"] if conflict["field"] == "ingredients"]
        [line] = doc["ingredients"]
        assert line["text"] == "1 1/2 cups flour"
        assert interpret(line["text"]).requirements[0].choices[0].amount.value == "3/2"


@pytest.mark.parametrize("heading", ["h2", "p"])
def test_a_list_item_may_leave_out_its_end(heading):
    def read(end):
        page = (
            f"<h1>Pie</h1><{heading}>Ingredients</{heading}><ul><li>Flour{end}<li>Salt{end}</ul>"
            f"<{heading}>Directions</{heading}><p>Mix.</p><p>Bake.</p>").encode()
        return words(page), words(page, "steps"), extract_cards(page, "text/html")[1]["spans"]

    assert read("")[:2] == (["Flour", "Salt"], ["Mix.", "Bake."])
    assert read("") == read("</li>")


@pytest.mark.parametrize("end", ["", "</li>"])
def test_a_list_of_buttons_is_not_the_list_of_the_recipe(end):
    share = f"<ul><li><button>Share</button>{end}</ul>"
    assert words(visible(f"{share}<p>1 cup flour</p><p>2 eggs</p>")) == ["Share", "1 cup flour", "2 eggs"]
    page = visible("<ul><li>Flour</li></ul>", f"{share}<p>Mix it all.</p><p>Bake it.</p>")
    assert words(page, "steps") == ["Share", "Mix it all.", "Bake it."]


@pytest.mark.parametrize("menu", ["", "<ul><li><a>Home</a></ul>"])
def test_ingredients_can_follow_a_list_of_choices(menu):
    """The menu's open item once made every paragraph a list item, which hid that these were dropped."""
    def read(listed, *paragraphs):
        lines = "".join(f"<li><a>{line}</a></li>" for line in listed) + "</ul>" + "".join(f"<p>{line}</p>" for line in paragraphs)
        return words(menu.encode() + visible(f"<ul>{lines}"))

    foods = ["200 g flour", "½ tsp salt", "Syrup, to serve"]
    for choices in (["US", "Metric"], ["US Customary", "Metric"], ["Imperial", "metric"], ["1x", "2x", "3x"], ["1x 2x 3x"]):
        assert read(choices, *foods) == [*choices, *foods]
    # What follows a list of ingredients is none, with or without amounts in it.
    for after in ("4 servings", "30 minutes", "4.5 stars", "$3.99 per serving", "250 kcal", "2 comments", "Share this"):
        assert read(["Salt", "Pepper", "Olive oil"], after, "Share this") == ["Salt", "Pepper", "Olive oil"]
        assert read(foods, after) == foods
    assert read(["US", "Salt"], "4 servings") == ["US", "Salt"]


@pytest.mark.parametrize("item, line", [
    ("<div>1</div></div><div>Mix the flour.</div>", ["1", "Mix the flour."]),
    ("<p>Mix the flour.</p></div><p>Rest for 1 hour.</p>", ["Mix the flour.", "Rest for 1 hour."]),
    ("<b>Step 1</b></div><p>Rest for 1 hour.</p>", ["Step 1", "Rest for 1 hour."]),
])
def test_a_step_goes_on_behind_a_stray_end_of_a_block(item, line):
    page = f"<div><div>{visible('<ul><li>Flour</li></ul>', f'<ol><li>{item}</li><li>Bake it.</li></ol>').decode()}</div></div>"
    assert words(page.encode(), "steps") == [*line, "Bake it."]


@pytest.mark.parametrize("item, line", [
    ("<div>1 cup</div></div><div>flour</div>", ["1 cup flour"]),
    ("<p>1 cup flour</p></div><p>Milk</p>", ["1 cup flour Milk"]),
    # The end of the button comes later, so the block that ended was none of its own.
    ("<button>Save</div>All</button><p>1 cup flour</p>", ["1 cup flour"]),
])
def test_an_ingredient_goes_on_behind_a_stray_end_of_a_block(item, line):
    page = f"<div><div>{visible(f'<ul><li>{item}</li><li>Salt</li></ul>').decode()}</div></div>"
    assert words(page.encode()) == [*line, "Salt"]


def test_an_unclosed_button_ends_with_its_block():
    row = "<li><div><button>Save</div><span>{}</span></li>"
    assert words(visible(f"<ul>{row.format('1 cup flour')}{row.format('Salt')}</ul>")) == ["1 cup flour", "Salt"]
    # Its item can end in the wrong order too.
    raw = b"<h2>Ingredients</h2><div><ul><li><button>Save</div></ul></li><ul><li>1 cup flour</li><li>Salt</li></ul>"
    assert [line["text"] for line in extract(raw, "text/html")[0]["ingredients"]] == ["1 cup flour", "Salt"]
    # A block or the end of a paragraph inside a button does not end it.
    for button in ("<p><button><div>Save</div><div>Share</div></button></p>", "<p><button>Save</p>Share</button>"):
        assert words(visible(f"<ul><li>{button}1 cup flour</li><li>Salt</li></ul>")) == ["1 cup flour", "Salt"]


def test_table_cells_stay_apart_on_one_line():
    table = ("<table><tr><th>Amount</th><th>Food</th></tr><tr><td>1 cup</td><td>flour</td></tr>"
             "<tr><td>1</td><td>1/2 cup</td><td>milk</td></tr><tr><td>2</td><td>50 g bars</td></tr></table>")
    assert words(visible(table)) == ["Amount Food", "1 cup flour", "1 1/2 cup milk", "2 50 g bars"]
    assert words(visible("<dl><dt>Flour</dt><dd>1 cup</dd></dl>")) == ["Flour 1 cup"]


@pytest.mark.parametrize("cells", [
    "<td><p>1 cup flour</p><p>Salt</p></td><td><p>Milk</p></td>",
    "<td><ul><li>1 cup flour</li><li>Salt</li></ul></td><td><ul><li>Milk</li></ul></td>",
    "<td><table><tr><td>1 cup flour</td></tr><tr><td>Salt</td></tr></table></td><td>Milk</td>",
    "<td>1 cup flour<br>Salt</td><td><div>Milk</div></td>",
])
def test_a_layout_table_keeps_its_lines(cells):
    assert words(visible(f"<table><tr>{cells}</tr></table>")) == ["1 cup flour", "Salt", "Milk"]


STEPS = [f"Step {i}: " + ("stir the pot gently and wait " * 7).strip() for i in range(1, 31)]


@pytest.mark.parametrize("method", [
    "\n".join(STEPS), "\r\n\r\n".join(STEPS), "<br>".join(STEPS), "<br/>\n".join(STEPS),
    "".join(f"<p>{step}</p>" for step in STEPS), "<ol>" + "".join(f"<li>{step}</li>" for step in STEPS) + "</ol>",
])
def test_a_long_method_becomes_lines(method):
    assert len(method) > 4000
    assert linked_steps(method) == (STEPS, [""] * 30)
    assert linked_steps([{"@type": "HowToStep", "text": method}, "Serve"]) == (
        [*STEPS, "Serve"], ["/0/text"] * 30 + ["/1"])


def test_a_long_method_without_breaks_loses_no_word():
    method = "stir-fry all of it " * 500
    lines, _ = linked_steps(method)
    assert len(lines) > 1 and max(map(len, lines)) <= 4000
    assert " ".join(lines) == method.strip()


@pytest.mark.parametrize("method, lines", [
    ("Mix\nBake", ["Mix\nBake"]), ("<b>Mix</b> well", ["Mix well"]),
    ("a" * 4000, ["a" * 4000]),
])
def test_a_method_that_fits_stays_one_line(method, lines):
    assert linked_steps(method) == (lines, [""])


def test_steps_past_the_limit_are_reported():
    _, evidence = extract_cards(linked("\n".join(f"Step number {i}" for i in range(600))), "text/html")
    assert len(evidence["candidates"][0]["document"]["steps"]) == 500
    assert evidence["warnings"] == ["Only the first 500 steps were read"]
    assert extract_cards(linked(["Mix"] * 500), "text/html")[1]["warnings"] == []


@pytest.mark.parametrize("steps, lines, pointers", [
    ([{"@type": "HowToStep", "name": "Boil"}, {"@type": "HowToStep", "text": "Drain"}],
     ["Boil", "Drain"], ["/0/name", "/1/text"]),
    ([{"@type": ["https://schema.org/HowToStep"], "name": "Boil", "text": " "}], ["Boil"], ["/0/name"]),
    ([{"@type": "HowToStep", "name": "Boil", "itemListElement": []}], ["Boil"], ["/0/name"]),
    ([{"@type": "HowToSection", "name": "Pasta", "itemListElement": [{"@type": "HowToStep", "name": "Boil"}]}],
     ["Boil"], ["/0/itemListElement/0/name"]),
    # The words of a step win over its name, and only a step can speak through its name.
    ([{"@type": "HowToStep", "name": "Boil", "text": "Boil for 8 minutes"}], ["Boil for 8 minutes"], ["/0/text"]),
    ([{"@type": "HowToStep", "name": "Boil", "text": "Salt it", "itemListElement": []}], ["Salt it"], ["/0/text"]),
    ([{"@type": "HowToStep", "name": "Boil", "itemListElement": [{"@type": "HowToDirection", "text": "Salt it"}]}],
     ["Salt it"], ["/0/itemListElement/0/text"]),
    ([{"@type": "HowToSection", "name": "Pasta", "itemListElement": []}, {"@type": "HowToSection", "name": "Sauce"},
      {"@type": "VideoObject", "name": "Watch me"}, {"name": "Untyped"}, "Serve"], ["Serve"], ["/4"]),
])
def test_a_step_without_text_is_its_name(steps, lines, pointers):
    assert linked_steps(steps) == (lines, pointers)


@pytest.mark.parametrize("name", ["Step 1", "step 2:", "STEP #3", "Step4.", "Direction 5", "2", "3.", "#4", "Dough", "dough:"])
@pytest.mark.parametrize("rest", [{"image": "x"}, {"text": ""}, {"itemListElement": []}])
def test_a_label_is_not_a_step(name, rest):
    section = {"@type": "HowToSection", "name": "Dough", "itemListElement": [
        {"@type": "HowToStep", "name": name, **rest}, {"@type": "HowToStep", "name": name, "text": "Knead"}]}
    assert linked_steps([section]) == (["Knead"], ["/0/itemListElement/1/text"])


@pytest.mark.parametrize("name", ["Boil", "Step 1: Boil the pasta", "Boil 2 eggs", "Step back", "Knead the dough"])
def test_a_name_with_words_is_a_step(name):
    section = {"@type": "HowToSection", "name": "Dough", "itemListElement": [{"@type": "HowToStep", "name": name}]}
    assert linked_steps([section]) == ([name], ["/0/itemListElement/0/name"])
    # A step under no section, or under another one, may be called Dough.
    assert linked_steps([{"@type": "HowToStep", "name": "Dough"}]) == (["Dough"], ["/0/name"])
