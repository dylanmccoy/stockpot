"""Five faults before the candidate: a raised fraction after a space, and checking a web page again."""

import json

import pytest
from sqlalchemy import text

from platform_app.cards import extract_cards
from tests import test_platform_p07 as p07
from tests.test_platform_p07 import CAKE, LONGER, METRIC, SOUP, URL, card, checked, merge, refresh, saved_card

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
