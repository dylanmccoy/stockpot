"""Offline card extraction and authenticated candidate review."""

import json

from fastapi.testclient import TestClient
import pytest

from platform_app.cards import extract_cards
from platform_app.main import create_app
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
    assert [v["text"] for v in doc["ingredients"]] == ["1 cup flour", "Salt", "Salt", "Tomato"]
    assert [v["group"] for v in doc["ingredients"]] == ["Dough", "Dough", "Dough", "Sauce"]
    assert [v["title"] for v in evidence["candidates"]] == ["Bread", "Soup"]
    conflict = evidence["candidates"][0]["conflicts"]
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
