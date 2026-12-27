"""Five faults before the candidate: a raised fraction after a space, and checking a web page again."""

import json

import pytest
from sqlalchemy import text

from platform_app import kept_lines
from platform_app.cards import extract_cards
from tests import test_platform_p07 as p07
from tests.test_platform_p07 import (CAKE, LONGER, METRIC, SOUP, URL, card, checked, household_edit, merge, observations,
                                     refresh, saved_card)

world = p07.world


def page_data(*lines, step="Bake", shown=""):
    recipe = {"@type": "Recipe", "name": "Cake", "recipeIngredient": lines, "recipeInstructions": step}
    return f'<script type="application/ld+json">{json.dumps(recipe)}</script>{shown}'.encode()


HALF = "<sup>1</sup>/<sub>2</sub>"


@pytest.mark.parametrize("written, read", [
    (f"1 {HALF} cups milk", "1 1/2 cups milk"),
    (f"1&nbsp;{HALF} cups milk", "1 1/2 cups milk"),
    (f"1&#160;{HALF} cups milk", "1 1/2 cups milk"),
    (f"1\u00a0{HALF} cups milk", "1 1/2 cups milk"),
    ("1 <sup>1</sup>&frasl;<sub>2</sub> cups milk", "1 1/2 cups milk"),
    (f"1{HALF} cups milk", "1 1/2 cups milk"),
    # No fraction, or none that a whole number stands before. As before B17.
    ("1 <sup>1</sup> egg", "1 1 egg"),
    ("2 <sup>1</sup>/<sub>100</sub> cups milk", "2 1 / 100 cups milk"),
    (f"{HALF} cup milk", "1 / 2 cup milk"),
    (f"Serves 4\n{HALF} cup milk", "Serves 4 1 / 2 cup milk"),
])
def test_a_raised_fraction_after_a_space(written, read):
    """In the data of a page, both in an ingredient and in a step."""
    document, _ = extract_cards(page_data(written, step=f"Pour in {written}"), "text/html")
    assert [line["text"] for line in document["ingredients"]] == [read]
    assert [line["text"] for line in document["steps"]] == [f"Pour in {read}"]


def test_page_data_with_escaped_slashes_reads_the_same():
    """As WordPress writes it."""
    page = page_data(f"1 {HALF} cups milk").replace(b"/s", b"\\/s").replace(b"<\\/script", b"</script")
    assert b"<\\/sup>" in page
    document, _ = extract_cards(page, "text/html")
    assert [line["text"] for line in document["ingredients"]] == ["1 1/2 cups milk"]


def test_a_number_in_one_table_cell_is_no_part_of_the_fraction_in_the_next():
    cells = f"<td>4</td> <td>{HALF} cup milk</td>"
    document, _ = extract_cards(page_data(cells), "text/html")
    assert [line["text"] for line in document["ingredients"]] == ["4 1 / 2 cup milk"]


def current(client, auth, recipe):
    return client.get("/api/recipes/" + recipe["id"], headers=auth).json()


def chosen_card(client, auth, imported, index, key):
    reply = client.post(f"/api/imports/{imported['id']}/candidate", headers=auth, json={
        "operation_id": key, "draft_id": imported["draft_id"], "index": index})
    assert reply.status_code == 200, reply.text
    return reply.json()


def test_another_recipe_of_the_page_is_no_new_version(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, CAKE, SOUP)
    check, _ = checked(client, alice, remote, recipe, LONGER, SOUP)
    soup = chosen_card(client, alice, check["import"], 1, "soup")
    assert soup["document"]["title"] == "Soup" and "refresh_of" not in soup["evidence"]
    # Nothing changed on Cake's page, and Soup cannot be applied to it.
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json()["proposal"] == {
        "import": check["import"], "preview": check["preview"]}
    refused = merge(client, alice, {"import": soup, "preview": check["preview"]}, key="soup-over-cake")
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "already_closed")
    assert current(client, alice, recipe) == recipe

    # Cake is still in that import, and choosing it goes on with the check.
    assert chosen_card(client, alice, soup, 0, "cake")["id"] == check["import"]["id"]
    saved = client.post(f"/api/imports/{soup['id']}/approve", headers=alice, json={
        "operation_id": "save-soup", "draft_id": soup["draft_id"]}).json()
    assert saved["recipe_id"] != recipe["id"]
    assert current(client, alice, {"id": saved["recipe_id"]})["document"]["title"] == "Soup"
    assert current(client, alice, recipe) == recipe
    assert merge(client, alice, check).json()["recipe"]["document"]["steps"][0]["text"] == "Bake for 40 minutes"


def untitled(text, title="Cake"):
    return text.replace(f"<h1>{title}</h1>", "")


def refused_as_unsure(client, auth, remote, recipe, *cards, key="another"):
    imports = client.get("/api/imports", headers=auth).json()
    remote.body = "".join(cards).encode()
    refused = refresh(client, auth, recipe, key=key)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "blocked"), refused.text
    assert "not clear which of its recipes is this one" in refused.json()["detail"]["message"]
    assert client.get("/api/imports", headers=auth).json() == imports
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=auth).json() == {"proposal": None}
    return True


@pytest.mark.parametrize("url", [URL, URL + "?id=5"])
@pytest.mark.parametrize("before, after", [
    (CAKE, SOUP),
    (untitled(CAKE), untitled(SOUP, "Soup")),
    (untitled(CAKE), SOUP),
    (CAKE, untitled(SOUP, "Soup")),
])
def test_another_recipe_at_the_address_is_not_offered(world, monkeypatch, url, before, after):
    client, _, remote, people = world
    alice = people["alice"]
    monkeypatch.setattr(p07, "URL", url)
    recipe = saved_card(client, alice, remote, 0, before)
    assert refused_as_unsure(client, alice, remote, recipe, after)
    assert current(client, alice, recipe) == recipe


def test_an_import_from_before_the_address_was_kept_is_protected_too(world):
    client, app, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, CAKE)
    with app.state.engine.begin() as connection:
        connection.execute(text("UPDATE import_runs SET evidence = json_remove(evidence, '$.url_identity')"))
    assert refused_as_unsure(client, alice, remote, recipe, SOUP)
    assert checked(client, alice, remote, recipe, LONGER)[1] == "Cake"


TEN = tuple(f"{n} g part {n}" for n in range(1, 10))  # And one step.


@pytest.mark.parametrize("before, after, title", [
    (CAKE, METRIC, "Cake"),  # Every line changed under the same title.
    (card("Cake", *TEN), card("Classic cake", "20 g part 1", "30 g part 2", *TEN[2:]), "Classic cake"),
    (untitled(CAKE), untitled(LONGER), "Untitled import"),
    (CAKE, untitled(LONGER), "Untitled import"),
])
def test_the_same_recipe_is_still_offered(world, before, after, title):
    client, _, remote, people = world
    recipe = saved_card(client, people["alice"], remote, 0, before)
    found, compared = checked(client, people["alice"], remote, recipe, after)
    assert (found["outcome"], compared) == ("proposed", title)


def test_the_protection_survives_an_applied_check(world, monkeypatch):
    """The check itself read the address without its “?” part, so by then nothing tells that one was lost."""
    client, _, remote, people = world
    alice = people["alice"]
    monkeypatch.setattr(p07, "URL", URL + "?id=5")
    recipe = saved_card(client, alice, remote, 0, CAKE)
    found, _ = checked(client, alice, remote, recipe, LONGER)
    assert merge(client, alice, found).status_code == 200
    recipe = current(client, alice, recipe)
    assert refused_as_unsure(client, alice, remote, recipe, SOUP)
    assert current(client, alice, recipe) == recipe


def draws(*, complete=True, totals=()):
    """A diagram that puts every ingredient into the first step and ends with the last one."""
    def draw(document):
        ingredients, steps = document["ingredients"], document["steps"]
        actions = [{"id": f"do-{n}", "step_id": step["id"], "label": f"Do {n}",
                    "inputs": [{"source": "ingredient", "source_id": line["id"]} for line in ingredients] if n == 0 else
                    [{"source": "output", "source_id": f"made-{n - 1}"}],
                    "outputs": [{"id": f"made-{n}", "label": f"Made {n}"}]} for n, step in enumerate(steps)]
        document["engineering"] = {"complete": complete, "actions": actions, "totals": [
            {"ingredient_id": ingredients[place]["id"], "quantity": amount, "unit": unit} for place, amount, unit in totals]}
    return draw


def linked(document):
    """The words of the ingredients and steps that the diagram names, and None for one that is gone."""
    words = {line["id"]: line["text"] for line in document["ingredients"] + document["steps"]}
    graph = document["engineering"]
    return ([words.get(total["ingredient_id"]) for total in graph["totals"]]
            + [words.get(item["source_id"]) for action in graph["actions"] for item in action["inputs"]
               if item["source"] == "ingredient"] + [words.get(action["step_id"]) for action in graph["actions"]])


def method(*lines, steps):
    items, does = ("".join(f"<li>{each}</li>" for each in part) for part in (lines, steps))
    return f"<h1>Cake</h1><h2>Ingredients</h2><ul>{items}</ul><h2>Steps</h2><ol>{does}</ol>"


def by_words(document, field="ingredients"):
    return {line["text"]: line for line in document[field]}


def foods(document):
    return {line["text"]: line["interpretation"] for line in document["ingredients"] if line.get("interpretation")}


WORDS = ("200 g sugar", "2 eggs", "100 g butter")
STEPS = ("Beat it", "Bake for 30 minutes")


@pytest.mark.parametrize("complete", [True, False])
def test_a_diagram_keeps_the_lines_with_the_same_words(world, complete):
    """New lines from the page, in another order, beside the ones that the diagram uses."""
    client, app, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, steps=STEPS))
    recipe = household_edit(client, alice, recipe, draws(complete=complete, totals=[(0, "200", "g")]))
    before = recipe["document"]
    check, _ = checked(client, alice, remote, recipe, method(
        "1 tsp salt", *reversed(WORDS), steps=("Heat the oven", *STEPS, "Let it cool")))
    applied = merge(client, alice, check)
    assert applied.status_code == 200, applied.text
    after = applied.json()["recipe"]["document"]
    assert [line["text"] for line in after["ingredients"]] == ["1 tsp salt", *reversed(WORDS)]
    assert [line["text"] for line in after["steps"]] == ["Heat the oven", *STEPS, "Let it cool"]
    assert after["engineering"] == before["engineering"]
    assert linked(after) == ["200 g sugar", *WORDS, *STEPS]
    assert observations(app, "recipe.refresh_merged") == 1
    # The same press again after a lost reply.
    again = merge(client, alice, check)
    assert (again.status_code, again.json()) == (200, applied.json())
    now = current(client, alice, recipe)
    assert now["revision_id"] == applied.json()["recipe"]["revision_id"] and now["document"] == after


@pytest.mark.parametrize("taken", ["ingredients", "steps"])
def test_a_diagram_keeps_its_lines_when_one_side_is_taken(world, taken):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, steps=STEPS))
    recipe = household_edit(client, alice, recipe, draws())
    check, _ = checked(client, alice, remote, recipe, method("1 tsp salt", *WORDS, steps=(*STEPS, "Let it cool")))
    kept, = {"ingredients", "steps"} - {taken}
    applied = merge(client, alice, check, {taken: "incoming", kept: "household"})
    after = applied.json()["recipe"]["document"]
    assert (len(after["ingredients"]), len(after["steps"])) == ((4, 2) if taken == "ingredients" else (3, 3))
    assert linked(after) == [*WORDS, *STEPS]


def test_a_kept_line_keeps_its_food(world):
    client, app, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, "1 tsp salt", steps=STEPS))
    before = foods(recipe["document"])
    assert set(before) == {*WORDS, "1 tsp salt"}
    check, _ = checked(client, alice, remote, recipe, method(*WORDS, "2 tsp salt", steps=STEPS))
    done = merge(client, alice, check).json()
    after = foods(done["recipe"]["document"])
    assert {words: after[words] for words in WORDS} == {words: before[words] for words in WORDS}
    food, = (choice["food_id"] for need in after["2 tsp salt"]["requirements"] for choice in need["choices"])
    assert food == before["1 tsp salt"]["requirements"][0]["choices"][0]["food_id"]
    assert done["unmatched_food_count"] == 0
    with app.state.engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM observations WHERE event_key LIKE 'food.%'")).scalar_one() == 0


def test_a_food_that_the_cook_chose_goes_only_where_the_comparison_says_so(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, steps=STEPS))

    def choose(document):
        document["ingredients"][0]["interpretation"].pop("automatic")
    recipe = household_edit(client, alice, recipe, choose)
    check, _ = checked(client, alice, remote, recipe, method(*WORDS, "1 tsp salt", steps=STEPS))
    sides = next(field for field in check["preview"]["fields"] if field["field"] == "ingredients")
    assert sides["status"] == "conflict" and "200 g sugar (no food chosen)" in sides["incoming"]
    after = merge(client, alice, check, {"ingredients": "incoming"}).json()["recipe"]["document"]
    assert "interpretation" not in by_words(after)["200 g sugar"]
    assert foods(after)["2 eggs"] == foods(recipe["document"])["2 eggs"]


def two_parts(dough, filling, names=("Dough", "Filling")):
    parts = "".join(f"<h3>{name}</h3><ul>{''.join(f'<li>{line}</li>' for line in lines)}</ul>"
                    for name, lines in zip(names, (dough, filling), strict=True) if lines)
    return f"<h1>Cake</h1><h2>Ingredients</h2>{parts}<h2>Steps</h2><ol><li>Bake</li></ol>"


def headed(document):
    titles = {group["id"]: group["title"] for group in document["ingredient_groups"]}
    return {line["id"]: (titles.get(line["group"]), line["text"]) for line in document["ingredients"]}


SALT = "1 tsp salt"


def parts(written):
    """“Dough: 1 tsp salt, flour | : milk” as a document. Nothing before the colon is no heading."""
    document = {"ingredient_groups": [], "ingredients": []}
    for part in written.split(" | "):
        title, lines = part.split(":")
        if title:
            document["ingredient_groups"].append({"id": title, "title": title})
        document["ingredients"] += [{"id": f"{title or '-'}/{text}", "text": text, "group": title or None}
                                    for text in lines.strip().split(", ")]
    return document


@pytest.mark.parametrize("before, after, gone", [
    # Nothing on the page is new, so every line is the old one.
    (": sugar, eggs, lemon", ": sugar, eggs | Serve: lemon", []),
    ("Cake: sugar, eggs, lemon", "Cake: sugar, eggs | Serve: lemon", []),
    (": sugar, eggs | Serve: lemon", ": sugar, eggs, lemon", []),
    ("Dough: 1 salt, flour | Filling: eggs", "Dough: flour | Filling: eggs, 1 salt", []),
    ("Dough: 1 salt, flour | Filling: 1 salt, eggs", "Base: 1 salt, flour | Filling: 1 salt, eggs", []),
    # What is new stands in a part that the line did not come from.
    (": sugar, eggs, 1 salt", "Cake: sugar, eggs, 1 salt | Frosting: icing, cream", []),
    ("Dough: 1 salt, flour | Filling: eggs", "Base: 1 salt, flour | Filling: eggs, vanilla", []),
    (": sugar, eggs, butter, lemon", "Cake: sugar, eggs, butter | Serve: lemon, cream", []),
    ("Dough: 1 salt, flour | Filling: eggs | Top: cream", "Dough: flour | Filling: eggs, 1 salt | Top: cream, sugar", []),
    # The part that it came from has a line too many. That can be the old one in other words.
    ("Dough: 1 salt, flour | Filling: eggs", "Dough: 2 salt, flour | Filling: eggs, 1 salt", ["Dough/1 salt"]),
    ("Dough: sugar, eggs, butter, 1 salt", "Base: sugar, eggs, butter, 2 salt | Filling: 1 salt, milk", ["Dough/1 salt"]),
    ("Dough: 2 flour, 1 salt", "Base: 3 flour, 2 salt | Filling: 1 salt, milk", ["Dough/2 flour", "Dough/1 salt"]),
    ("Dough: 1 salt", "Base: 2 salt | Filling: 1 salt, milk", ["Dough/1 salt"]),
    ("Dough: 1 salt, flour | Filling: 2 salt, eggs", "Dough: 2 salt, flour | Filling: 2 salt, eggs, 1 salt", ["Dough/1 salt"]),
    ("Dough: 1 salt, flour | Filling: 1 salt, eggs", "Dough: 2 salt, flour | Filling: 1 salt, eggs | Top: 1 salt, cream",
     ["Dough/1 salt"]),
    (": sugar, 1 salt, butter", "Dough: sugar, 2 salt | Filling: butter, 1 salt", ["-/1 salt", "-/butter"]),
])
def test_which_lines_are_still_the_old_ones(before, after, gone):
    own, new = parts(before), parts(after)
    for line in new["ingredients"]:
        line["id"] = "temp:" + line["id"]
    kept_lines.keep(own, new)
    kept = [line["id"] for line in new["ingredients"] if not line["id"].startswith("temp:")]
    assert len(set(kept)) == len(kept)
    words = {line["id"]: line["text"] for line in own["ingredients"]}
    assert all(words[line["id"]] == line["text"] for line in new["ingredients"] if line["id"] in words)
    assert [line["id"] for line in own["ingredients"] if line["id"] not in kept] == gone


@pytest.mark.parametrize("complete", [True, False])
@pytest.mark.parametrize("names", [("Dough", "Filling"), ("Base", "Filling"), ("Dough", "Top")])
def test_a_line_that_now_stands_in_another_part_is_no_proof(world, complete, names):
    """The dough got more salt, and the filling got as much as the dough had."""
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, two_parts([SALT, *WORDS], ["1 dl milk"]))
    recipe = household_edit(client, alice, recipe, draws(complete=complete))
    check, _ = checked(client, alice, remote, recipe, two_parts(["2 tsp salt", *WORDS], ["1 dl milk", SALT], names=names))
    refused = merge(client, alice, check)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "diagram_does_not_fit")
    assert f"“{SALT}”" in refused.json()["detail"]["message"]
    assert current(client, alice, recipe) == recipe


@pytest.mark.parametrize("before, after", [
    (two_parts([SALT, *WORDS], ["1 dl milk"]), two_parts([SALT, *WORDS], ["1 dl milk"], names=("Base", "Top"))),
    (method(*WORDS, steps=["Bake"]), two_parts(WORDS[:1], WORDS[1:])),
    (two_parts(WORDS[:1], WORDS[1:]), method(*WORDS, steps=["Bake"])),
])
def test_other_headings_over_the_same_lines_change_no_link(world, before, after):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, before)
    recipe = household_edit(client, alice, recipe, draws())
    check, _ = checked(client, alice, remote, recipe, after)
    document = merge(client, alice, check).json()["recipe"]["document"]
    assert document["ingredient_groups"] != recipe["document"]["ingredient_groups"]
    assert document["engineering"] == recipe["document"]["engineering"]
    assert linked(document) == linked(recipe["document"]) and None not in linked(document)


def test_lines_with_the_same_words_never_cross(world):
    """The page now has Filling first, and one more line in each part."""
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, two_parts([SALT, "2 eggs", SALT], [SALT, "100 g butter"]))
    recipe = household_edit(client, alice, recipe, draws())
    before = headed(recipe["document"])
    check, _ = checked(client, alice, remote, recipe, two_parts(
        [SALT, "100 g butter", "10 g sugar"], [SALT, "10 g yeast", "2 eggs", SALT], names=("Filling", "Dough")))
    after = merge(client, alice, check).json()["recipe"]["document"]
    assert {line: words for line, words in headed(after).items() if line in before} == before
    assert after["engineering"] == recipe["document"]["engineering"]
    salts = [line for line, words in headed(after).items() if words == ("Dough", SALT)]
    assert salts == [line for line, words in before.items() if words == ("Dough", SALT)]


@pytest.mark.parametrize("before, after", [
    (method(SALT, SALT, "2 eggs", steps=STEPS), method(SALT, "2 eggs", steps=STEPS)),
    (method(SALT, "2 eggs", steps=STEPS), method(SALT, SALT, "2 eggs", steps=STEPS)),
    (two_parts([SALT], [SALT, "2 eggs"]), two_parts([SALT], [SALT, "2 eggs"], names=("Base", "Top"))),
])
@pytest.mark.parametrize("complete", [True, False])
def test_equal_lines_that_nobody_can_tell_apart_are_lost(world, before, after, complete):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, before)
    recipe = household_edit(client, alice, recipe, draws(complete=complete))
    check, _ = checked(client, alice, remote, recipe, after)
    refused = merge(client, alice, check)
    assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "diagram_does_not_fit")
    assert f"“{SALT}”" in refused.json()["detail"]["message"]
    assert current(client, alice, recipe) == recipe


def everything(app):
    """Each table that a person's press can change."""
    with app.state.engine.connect() as connection:
        names = connection.execute(text("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).scalars().all()
        return {name: connection.execute(text(f'SELECT count(*) FROM "{name}"')).scalar_one() for name in names}


REST = ("150 g flour", "5 g yeast", "1 dl milk", "1 tsp salt")


@pytest.mark.parametrize("complete", [True, False])
@pytest.mark.parametrize("after, said", [
    (method("250 g sugar", *WORDS[1:], *REST, steps=STEPS),
     "Your diagram uses “200 g sugar”, and it is not clear which line that is after these changes. "
     "Nothing was saved. Keep your ingredients, or change the diagram first."),
    (method(*WORDS, *REST, steps=("Beat it", "Bake for 40 minutes")),
     "Your diagram uses “Bake for 30 minutes”, and it is not clear which line that is after these changes. "
     "Nothing was saved. Keep your steps, or change the diagram first."),
    (method("250 g sugar", "3 eggs", WORDS[2], *REST, steps=("Beat it", "Bake for 40 minutes")),
     "Your diagram uses “200 g sugar”, “2 eggs”, “Bake for 30 minutes”, and it is not clear which lines those are "
     "after these changes. Nothing was saved. Keep your ingredients and steps, or change the diagram first."),
])
def test_a_lost_link_saves_nothing(world, complete, after, said):
    client, app, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, *REST, steps=STEPS))
    recipe = household_edit(client, alice, recipe, draws(complete=complete))
    check, _ = checked(client, alice, remote, recipe, after.replace("<h1>Cake</h1>", "<h1>Better cake</h1>"))
    rows = everything(app)
    refused = merge(client, alice, check)
    assert (refused.status_code, refused.json()["detail"]) == (422, {"code": "diagram_does_not_fit", "message": said})
    assert everything(app) == rows and current(client, alice, recipe) == recipe
    # The check is still open, and the title can be taken without the rest.
    assert client.get(f"/api/recipes/{recipe['id']}/refresh", headers=alice).json()["proposal"]["import"] == check["import"]
    choices = {field["field"]: "household" for field in check["preview"]["fields"]} | {"title": "incoming"}
    document = merge(client, alice, check, choices, key="title").json()["recipe"]["document"]
    assert document == {**recipe["document"], "title": "Better cake"}


def read_as_200_g(document):
    """What the cook made of “a bag of sugar”, and a diagram that rests on it."""
    document["ingredients"][0]["interpretation"] = {"requirements": [{"choices": [{
        "food": "sugar", "amount": {"kind": "measured", "value": "200", "unit": "g"}}]}]}
    draws(totals=[(0, "200", "g")])(document)


@pytest.mark.parametrize("first, draw, after, field", [
    ("200 g sugar", draws(), method(*WORDS, steps=reversed(STEPS)), "steps"),
    ("a bag of sugar", read_as_200_g, method("a bag of sugar", *WORDS[1:], SALT, steps=STEPS), "ingredients"),
])
def test_a_finished_diagram_that_no_longer_fits_says_so_in_plain_words(world, first, draw, after, field):
    """Every line is still there. But the steps stand in another order, or the amount that the cook read is gone."""
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(first, *WORDS[1:], steps=STEPS))
    recipe = household_edit(client, alice, recipe, draw)
    check, _ = checked(client, alice, remote, recipe, after)
    refused = merge(client, alice, check, {field: "incoming" for field in check["preview"]["conflicts"]})
    assert (refused.status_code, refused.json()["detail"]) == (422, {"code": "diagram_does_not_fit", "message": (
        "The finished diagram does not fit the order of the steps or the amounts after these changes. "
        f"Nothing was saved. Keep your {field}, or change the diagram first.")})
    assert current(client, alice, recipe) == recipe


def test_a_long_line_without_a_space_is_named_too(world):
    client, _, remote, people = world
    alice = people["alice"]
    step = "よく混ぜてから型に流し込みます" * 7
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, steps=[step]))
    recipe = household_edit(client, alice, recipe, draws())
    check, _ = checked(client, alice, remote, recipe, method(*WORDS, steps=[step + "。"]))
    assert f"“{step[:79]}…”" in merge(client, alice, check).json()["detail"]["message"]


def test_many_lost_lines_are_counted(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, *REST, steps=STEPS))
    recipe = household_edit(client, alice, recipe, draws())
    check, _ = checked(client, alice, remote, recipe, method(*(line + ", sifted" for line in (*WORDS, *REST)), steps=STEPS))
    said = merge(client, alice, check).json()["detail"]["message"]
    assert "“150 g flour”, “5 g yeast” and 2 more, and it is not clear which lines those are" in said


def test_a_link_lost_before_does_not_block(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, steps=STEPS))
    recipe = household_edit(client, alice, recipe, draws(complete=False))

    def remove(document):
        document["ingredients"].pop(0)
    recipe = household_edit(client, alice, recipe, remove, key="remove")
    assert linked(recipe["document"]) == [None, *WORDS[1:], *STEPS]
    check, _ = checked(client, alice, remote, recipe, method(*WORDS, SALT, steps=STEPS))
    after = merge(client, alice, check, {"ingredients": "incoming"}).json()["recipe"]["document"]
    assert linked(after) == [None, *WORDS[1:], *STEPS]


def drawn_in_the_check(client, auth, recipe, check, draw):
    """A diagram that somebody added to the import of an open check. No screen sends one."""
    imported = client.get(f"/api/imports/{check['import']['id']}", headers=auth).json()
    draw(imported["document"])
    corrected = client.put(f"/api/imports/{imported['id']}", headers=auth, json={
        "operation_id": "draw", "draft_id": imported["draft_id"], "document": imported["document"]})
    assert corrected.status_code == 200, corrected.text
    return client.get(f"/api/recipes/{recipe['id']}/refresh", headers=auth).json()["proposal"]


def test_a_new_diagram_that_does_not_fit_the_kept_steps_says_so(world):
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, steps=STEPS))
    recipe = household_edit(client, alice, recipe, lambda document: document["steps"].reverse())
    check, _ = checked(client, alice, remote, recipe, method(*WORDS, SALT, steps=STEPS))
    check = drawn_in_the_check(client, alice, recipe, check, draws())
    refused = merge(client, alice, check, {"steps": "household", "ingredients": "incoming", "engineering": "incoming"})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "diagram_does_not_fit")
    assert refused.json()["detail"]["message"].endswith("Nothing was saved. Keep your diagram.")


def test_a_new_diagram_whose_lines_are_not_taken_saves_nothing(world):
    """The diagram of an import that somebody corrected, with the ingredients of the household."""
    client, _, remote, people = world
    alice = people["alice"]
    recipe = saved_card(client, alice, remote, 0, method(*WORDS, steps=STEPS))
    check, _ = checked(client, alice, remote, recipe, method("250 g sugar", *WORDS[1:], steps=STEPS))
    check = drawn_in_the_check(client, alice, recipe, check, draws(complete=False))
    refused = merge(client, alice, check, {"ingredients": "household"})
    assert (refused.status_code, refused.json()["detail"]["message"]) == (422, (
        "The new diagram uses “250 g sugar”, and it is not clear which line that is after these changes. "
        "Nothing was saved. Keep your diagram."))
    after = merge(client, alice, check, key="both").json()["recipe"]["document"]
    assert linked(after) == ["250 g sugar", *WORDS[1:], *STEPS]


def test_the_server_accepts_what_the_page_says(world):
    """The rules under “New here” in SignIn.tsx. SignIn.test.tsx holds the page to the same words."""
    client, _, _, _ = world

    def register(name, password="password"):
        return client.post("/api/register", json={"username": name, "password": password},
                           headers={"X-Registration-Code": "fixture-code"}).status_code
    letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    for name in (letters, letters.lower() + "0", "0123456789", ".-_", "a" * 50):
        assert register(name) == 201, name
    for name in ("ab", "a" * 51, "Anna Maria", "anna@home", "zoë", "phone "):
        assert register(name) == 422, name
    assert [register(f"length-{size}", "x" * size) for size in (7, 8, 128, 129)] == [422, 201, 201, 422]
