"""B03B: an import without doubts saves itself, one request saves the rest, and undo takes it back."""
from html import escape
import json
from pathlib import Path
import random

import pytest

from platform_app import card_lines, import_doubts
from platform_app.imports import extract_document
from platform_app.main import create_app
from platform_app.queue_client import Provider
from platform_app.worker_ticks import Worker
from tests.platform_fixtures import clock, installation, platform, queue  # noqa: F401  Fixtures.

FIXTURES = Path(__file__).parent / "fixtures" / "p09"
OPEN = {"doubts": [], "review_reasons": []}


def card(ingredients, steps, *, title="Bread", data=None, extra="", name=None):
    """A page with a visible card and its data. `data` is what the data says instead, as (ingredients, steps)."""
    told, done = data or (ingredients, steps)
    block = json.dumps({"@context": "https://schema.org", "@type": "Recipe", "name": name or title,
                        "recipeIngredient": told, "recipeInstructions": [{"@type": "HowToStep", "text": each} for each in done]})
    items = ["".join(f"<li>{escape(each)}</li>" for each in lines) for lines in (ingredients, steps)]
    return (f'<html><script type="application/ld+json">{block}</script><h1>{title}</h1><h2>Ingredients</h2><ul>{items[0]}</ul>'
            f"<h2>Directions</h2><ol>{items[1]}</ol>{extra}</html>").encode()


CLEAR = card(["2 cups flour", "1 tsp salt"], ["Mix the flour and salt.", "Bake for 30 minutes."])


def paste(client, body=CLEAR, key="paste", *, save=None, media="text/html", **headers):
    if save is not None:
        headers["X-Save-When-Clear"] = save if isinstance(save, str) else "true" if save else "false"
    return client.post("/api/imports", content=body if isinstance(body, bytes) else body.encode(),
                       headers={"Content-Type": media, "X-Operation-Key": key, **headers})


def opened(client, body=CLEAR, key="paste", **options):
    response = paste(client, body, key, **options)
    assert response.status_code == 201, response.text
    return response.json()


def read(client, draft):
    response = client.get(f"/api/imports/{draft['id']}")
    assert response.status_code == 200, response.text
    return response.json()


def put(client, draft, document, key="put"):
    response = client.put(f"/api/imports/{draft['id']}", json={
        "operation_id": key, "draft_id": draft["draft_id"], "document": document})
    assert response.status_code == 200, response.text
    return response.json()


def words(document, field):
    return [line["text"] for line in document[field]]


def line(document, text, field="ingredients"):
    return next(each for each in document[field] if each["text"] == text)


def told(draft):
    """Each doubt as its rule, the words of its lines and its two texts."""
    texts = {each["id"]: each["text"] for field in ("ingredients", "steps") for each in draft["document"][field]}
    return [(doubt["rule"], [texts[identity] for identity in filter(None, [doubt["line_id"], *doubt["more_line_ids"]])],
             doubt["page_text"], doubt["data_text"]) for doubt in draft["doubts"]]


def of_rule(draft, rule):
    return [each for each in told(draft) if each[0] == rule]


# --- What a doubt says --------------------------------------------------------

def test_a_doubt_names_its_line_and_both_texts(platform):
    alice = platform.register()
    draft = opened(alice, (FIXTURES / "chal_temp_conflict.html").read_bytes())
    [doubt] = draft["doubts"]
    assert doubt == {
        "id": doubt["id"], "rule": "texts_differ", "field": "steps", "line_id": draft["document"]["steps"][1]["id"],
        "more_line_ids": [], "after_line_id": None, "page_text": "Bake at 350 degrees for 25 minutes.",
        "data_text": "Bake at 375 degrees for 25 minutes.", "answers": ["page", "data"]}
    assert draft["review_reasons"] == []
    assert read(alice, draft) == draft


def test_a_line_that_only_one_side_has(platform):
    alice = platform.register()
    draft = opened(alice, card(["2 cups flour", "3 cups milk", "1 tsp salt"], ["Mix the flour, milk, honey and salt."],
                               data=(["2 cups flour", "1 tsp salt", "4 tbsp honey"], ["Mix the flour, milk, honey and salt."])))
    lines = draft["document"]["ingredients"]
    assert words(draft["document"], "ingredients") == ["2 cups flour", "1 tsp salt", "4 tbsp honey"]
    missing, only_data = draft["doubts"]
    assert (missing["line_id"], missing["after_line_id"], missing["page_text"], missing["data_text"], missing["answers"]) == (
        None, lines[0]["id"], "3 cups milk", None, ["add", "leave_out"])
    assert (only_data["line_id"], only_data["after_line_id"], only_data["page_text"], only_data["data_text"], only_data["answers"]) == (
        lines[2]["id"], None, None, "4 tbsp honey", ["keep", "remove"])
    first = opened(alice, card(["3 cups milk", "2 cups flour"], ["Mix the flour and milk."],
                               data=(["2 cups flour"], ["Mix the flour and milk."])), "first")
    assert [(doubt["line_id"], doubt["after_line_id"]) for doubt in first["doubts"]] == [(None, None)]


def test_a_doubt_finds_the_right_one_of_two_equal_lines(platform):
    alice = platform.register()
    steps = ["Mix the flour, salt and milk."]
    draft = opened(alice, card(["1 tsp salt", "2 cups flour", "2 tsp salt", "1 cup milk"], steps,
                               data=(["1 tsp salt", "2 cups flour", "1 tsp salt", "1 cup milk"], steps)))
    [doubt] = draft["doubts"]
    assert (doubt["page_text"], doubt["data_text"]) == ("2 tsp salt", "1 tsp salt")
    assert doubt["line_id"] == draft["document"]["ingredients"][2]["id"]
    twice = opened(alice, card(["1 tsp salt", "2 cups flour", "1 cup milk"], steps,
                               data=(["1 tsp salt", "2 cups flour", "1 tsp salt", "1 cup milk"], steps)), "twice")
    [doubt] = twice["doubts"]
    assert doubt["line_id"] == twice["document"]["ingredients"][2]["id"]


@pytest.mark.parametrize("page,data", [
    ((["½ cup milk"], ["Warm the milk."]), (["1/2 cup milk"], ["Warm  the milk"])),
    ((["1 cup milk"], ["1. Warm the milk."]), (["1 cup milk"], ["Warm the milk."])),
    ((["1 cup milk"], ["Warm it: Heat the milk."]), (["1 cup milk"], ["Heat the milk."])),
    ((["1 cup milk"], ["Warm the milk.", "Serve it."]), (["1 cup milk"], ["Warm the milk. Serve it."])),
])
def test_formatting_gives_no_doubt(page, data):
    document, evidence = extract_document(card(*page, data=data), "text/html", None)
    assert import_doubts.doubts(document, document, evidence["candidates"][0], None) == []


def test_every_conflict_gives_a_doubt():
    pool = ["1 cup milk", "2 cups milk", "1 tsp salt", "1 tsp salt", "Salt", "2 eggs", "½ cup sugar", "1/2 cup sugar", "3 tbsp oil"]
    actions = ["Mix it all.", "Bake at 350 degrees.", "Bake at 375 degrees.", "Mix it all. Bake at 350 degrees.", "Serve.", "Rest."]
    chance, conflicts = random.Random(3), 0
    for _ in range(400):
        page, data = ([chance.sample(lines, chance.randint(1, 5)) for lines in (pool, actions)] for _ in range(2))
        document, evidence = extract_document(card(*page, data=data), "text/html", None)
        [candidate] = evidence["candidates"]
        found = import_doubts.doubts(document, document, candidate, None)
        assert len({doubt.identity for doubt in found}) == len(found)
        for conflict in candidate["conflicts"]:
            conflicts += 1
            field = conflict["field"]
            assert any(doubt.rule == "texts_differ" and doubt.field == field for doubt in found), (page, data)
            texts, _ = card_lines.differences(conflict["structured"], conflict["visible"], steps=field == "steps")
            assert texts == words(document, field), (page, data)
    assert conflicts > 300


def test_lines_that_differ_together_give_one_doubt(platform):
    alice = platform.register()
    whole = "Whisk the eggs with sugar until pale and thick, then fold in the sifted flour gently."
    parts = ["Whisk the eggs with sugar until pale and thick", "then fold in the sifted flour gently for 2 minutes."]
    ingredients = ["2 eggs", "1 cup sugar", "1 cup flour"]
    draft = opened(alice, card(ingredients, parts, data=(ingredients, [whole])))
    assert words(draft["document"], "steps") == parts
    [doubt] = draft["doubts"]
    first, second = draft["document"]["steps"]
    assert (doubt["line_id"], doubt["more_line_ids"]) == (first["id"], [second["id"]])
    assert (doubt["page_text"], doubt["data_text"]) == (" ".join(parts), whole)


def test_a_correction_settles_a_doubt(platform):
    alice = platform.register()
    steps = ["Mix the flour, milk, honey and salt.", "Bake at 350 degrees."]
    draft = opened(alice, card(["2 cups flour", "3 cups milk", "1 tsp salt"], steps, data=(
        ["2 cups flour", "1 tsp salt", "4 tbsp honey"], [steps[0], "Bake at 375 degrees."])))
    assert len(draft["doubts"]) == 3
    kept = [doubt["id"] for doubt in draft["doubts"]]
    document = draft["document"]
    document["title"] = "Better bread"
    draft = put(alice, draft, document)
    assert [doubt["id"] for doubt in draft["doubts"]] == kept
    # The missing line typed in, the line of the data removed and the step reworded.
    document["ingredients"] = [document["ingredients"][0], {"text": "3 cups milk"}, document["ingredients"][1]]
    draft = put(alice, draft, document, "milk")
    assert told(draft) == [("texts_differ", ["Bake at 350 degrees."], "Bake at 350 degrees.", "Bake at 375 degrees.")]
    draft["document"]["steps"][1]["text"] = "Bake at 360 degrees."
    draft = put(alice, draft, draft["document"], "bake")
    assert draft["doubts"] == []
    # The other rules read the draft as it is now.
    draft["document"]["ingredients"].append({"text": "1 cup raisins"})
    assert of_rule(put(alice, draft, draft["document"], "raisins"), "no_step_uses") == [
        ("no_step_uses", ["1 cup raisins"], None, None)]


def test_a_missing_line_follows_the_nearest_one_that_was_kept(platform):
    alice = platform.register()
    draft = opened(alice, card(["2 cups flour", "1 tsp salt", "3 cups milk"], ["Mix the flour, milk and salt."],
                               data=(["2 cups flour", "1 tsp salt"], ["Mix the flour, milk and salt."])))
    [doubt] = draft["doubts"]
    flour, salt = draft["document"]["ingredients"]
    assert doubt["after_line_id"] == salt["id"]
    draft["document"]["ingredients"] = [flour]
    [moved] = put(alice, draft, draft["document"])["doubts"]
    assert moved == {**doubt, "after_line_id": flour["id"]}


def test_the_lines_of_the_design_give_their_doubts(platform):
    alice = platform.register()
    draft = opened(alice, card(
        ["2 cups flour", "1 lb chicken", "1 cup water", "Salt and pepper, to taste"],
        ["Brown the chicken in a pan.", "Add the water and simmer for 20 minutes.", "Season with salt and pepper."]))
    flour, _, _, seasoning = draft["document"]["ingredients"]
    assert [(doubt["rule"], doubt["line_id"], doubt["answers"], doubt["page_text"], doubt["data_text"]) for doubt in draft["doubts"]] == [
        ("no_step_uses", flour["id"], ["remove", "keep"], None, None), ("two_foods", seasoning["id"], ["split", "keep"], None, None)]
    rest = opened(alice, card(["2 cups flour", "1 lb chicken", "1 cup sugar"],
                              ["Brown the chicken.", "Stir in the remaining ingredients."]), "rest")
    assert rest["doubts"] == []


@pytest.mark.parametrize("text,doubted", [
    ("2 cups flour", True), ("1 cup water chestnuts", True), ("1 cup rose water", True), ("1 can tuna in water", True),
    ("8 cups cold water", False), ("Boiling water", False), ("Parsley for garnish", False), ("bread, for serving", False),
    ("salt to taste", False), ("1 can (14 oz) crushed tomatoes", False),
])
def test_lines_that_no_step_has_to_name(text, doubted):
    def found(step):
        document, evidence = extract_document(card(["1 lb chicken", text], [step]), "text/html", None)
        return [doubt.about for doubt in import_doubts.doubts(document, document, evidence["candidates"][0], None)
                if doubt.rule == "no_step_uses"]
    assert found("Brown the chicken.") == ([(text,)] if doubted else [])
    assert found("Brown the chicken in all-purpose oil.") == ([(text,)] if doubted else [])
    assert found("Brown the chicken and add all of it.") == found("Brown the chicken with the remaining ingredients.") == []


# --- The local AI check -------------------------------------------------------

@pytest.fixture
def checking(tmp_path, queue, clock):
    """An installation with local AI, and `answer`, which finishes the latest check with these lines of the page."""
    with installation(tmp_path / "checking.sqlite", Provider(queue.url)) as instance:
        worker = Worker(instance.app.state.engine, Provider(queue.url), clock=clock)

        def answer(draft, *recipes, number=-1):
            spans = {span["text"]: span["locator"] for span in draft["evidence"]["spans"]}
            clock.advance(120)
            worker.tick()
            queue.complete({"recipes": [{"title": None, **{field: [spans[text] for text in lines] for field, lines in zip(
                ("ingredients", "steps"), recipe)}} for recipe in recipes]}, number)
            clock.advance(120)
            worker.tick()
        instance.answer = answer
        yield instance


def test_a_finished_check_adds_doubts(checking):
    alice = checking.register()
    ingredients, steps = ["2 cups flour", "1 tsp salt", "Baking Pan"], ["Mix the flour and salt in all the bowls.", "Bake."]
    draft = opened(alice, b"<ul><li>Use good flour.</li></ul>" + card(ingredients, steps, data=(ingredients, [steps[0], "Bake.", "Serve it."])))
    assert told(draft) == [("texts_differ", ["Serve it."], None, "Serve it.")]
    checking.answer(draft, (["2 cups flour", "1 tsp salt"], [*steps, "Use good flour."]))
    checked = read(alice, draft)
    assert [(doubt["rule"], doubt["page_text"], doubt["data_text"], doubt["answers"]) for doubt in checked["doubts"]] == [
        ("local_check", "Baking Pan", None, ["keep", "remove"]),
        ("local_check", "Use good flour.", None, ["add", "leave_out"]),
        # A line that already has a doubt gets no second one.
        ("texts_differ", None, "Serve it.", ["keep", "remove"])]
    assert checked["doubts"][0]["line_id"] == line(draft["document"], "Baking Pan")["id"]
    # The latest finished check counts, and a newer one that is still running does not.
    stage = alice.get(f"/api/imports/{draft['id']}/check").json()["check"]
    again = {"operation_id": "again", "job_id": stage["job_id"]}
    assert alice.post(f"/api/imports/{draft['id']}/check", json=again).status_code == 200
    assert read(alice, draft) == checked
    checking.answer(draft, (["2 cups flour", "1 tsp salt", "Baking Pan"], steps))
    assert [doubt["rule"] for doubt in read(alice, draft)["doubts"]] == ["texts_differ"]


def test_a_check_of_pasted_text_adds_only_what_differs(checking):
    alice = checking.register()
    text = "Bread\nIngredients\n2 cups flour\n1 tsp salt\nDirections\nMix the flour and salt.\nBake.\nMore from us"
    draft = opened(alice, text, media="text/plain")
    assert (draft["doubts"], draft["review_reasons"]) == ([], [])
    checking.answer(draft, (["2 cups flour", "1 tsp salt"], ["Mix the flour and salt.", "Bake."]))
    assert told(read(alice, draft)) == [("local_check", ["More from us"], "More from us", None)]


def test_a_check_says_nothing_about_other_recipes(checking):
    alice = checking.register()
    other = card(["1 cup rice", "2 cups stock"], ["Boil the rice in the stock."], title="Rice")
    draft = opened(alice, CLEAR + other)
    assert (draft["document"]["title"], draft["review_reasons"], draft["doubts"]) == ("Bread", ["several_recipes"], [])
    mine = (["2 cups flour", "1 tsp salt"], ["Mix the flour and salt.", "Bake for 30 minutes."])
    checking.answer(draft, (["1 cup rice", "2 cups stock"], ["Boil the rice in the stock."]), mine)
    assert read(alice, draft)["doubts"] == []
    both = {field: [{"text": text} for text in [*own, *theirs]] for field, own, theirs in zip(
        ("ingredients", "steps"), mine, (["1 cup rice"], ["Boil the rice in the stock."]))}
    assert import_doubts.recipe_checked({"recipes": [both]}, draft["evidence"]) == {
        field: [{"text": text} for text in own] for field, own in zip(("ingredients", "steps"), mine)}
    assert import_doubts.recipe_checked({"recipes": [], "abstained": True}, draft["evidence"]) is None


# --- What waits ---------------------------------------------------------------

def test_every_reply_has_doubts_and_reasons_and_stores_none(platform):
    alice = platform.register()
    draft = opened(alice, card(["2 cups flour", "1 lb beef"], ["Brown the beef."]))
    [doubt] = draft["doubts"]
    assert (doubt["rule"], draft["review_reasons"]) == ("no_step_uses", [])
    engine = platform.app.state.engine

    def stored():
        with engine.connect() as db:
            return [db.exec_driver_sql(f"SELECT * FROM {table} ORDER BY rowid").all() for table in (
                "imports", "import_drafts", "import_runs", "operations", "observations")]
    before = stored()
    assert read(alice, draft) == draft and stored() == before
    assert doubt["id"] not in str(before) and "no_step_uses" not in str(before)
    edited = put(alice, draft, draft["document"])
    assert edited["doubts"] == draft["doubts"]
    rejected = alice.post(f"/api/imports/{draft['id']}/reject", json={
        "operation_id": "reject", "draft_id": draft["draft_id"], "reason": "other"}).json()
    assert {name: rejected[name] for name in OPEN} == OPEN == {name: read(alice, draft)[name] for name in OPEN}


def test_reading_writes_nothing(platform):
    alice = platform.register()
    draft = opened(alice, card(["2 cups flour", "1 lb beef"], ["Brown the beef."]))
    with platform.app.state.engine.connect() as db:
        before = db.exec_driver_sql("PRAGMA data_version").scalar_one()
        changes = db.exec_driver_sql("SELECT total_changes()").scalar_one()
        read(alice, draft)
        assert db.exec_driver_sql("PRAGMA data_version").scalar_one() == before
        assert db.exec_driver_sql("SELECT total_changes()").scalar_one() == changes


TWICE = [["1 egg", "2 cups flour", "1 cup milk"], ["Mix the egg, flour and milk."]]


@pytest.mark.parametrize("body,media,expected", [
    (CLEAR, "text/html", []),
    (CLEAR + card(["1 cup rice"], ["Boil the rice."], title="Rice"), "text/html", ["several_recipes"]),
    ("Egg\nIngredients\n1 egg\nMethod\nBoil the egg.", "text/plain", []),
    # The first ingredient became the name.
    ("Ingredients\n2 cups flour\n1 egg\nMethod\nMix the egg and flour.", "text/plain", ["title_missing"]),
    ("Bread\n1 egg\nIngredients\n1 egg\nMethod\nBoil the egg.", "text/plain", ["lines_left_out"]),
    ("Bread\nMethod\nBoil the egg.", "text/plain", ["ingredients_missing"]),
    (card(["1 egg"], []), "text/html", ["steps_missing"]),
    ("Untitled import\nIngredients\n1 egg\nMethod\nBoil the egg.", "text/plain", ["title_missing"]),
    ("<h1>Egg</h1><h2>Ingredients</h2><ul><li>1 egg</li></ul><h2>Method</h2><p>Boil the egg.</p>", "text/html", ["no_page_data"]),
    (card(["Some milk", "An egg"], ["Mix the milk and egg."]), "text/html", ["no_amounts"]),
    (card(["2 cups flour", "2"], ["Sift the flour."]), "text/html", ["line_without_words"]),
    (card(TWICE[0] + ["1 egg"], TWICE[1]), "text/html", []),
    (card(TWICE[0] + ["1 egg", "2 cups flour"], TWICE[1]), "text/html", ["repeated_lines"]),
    (card(["1 egg"] + [f"{n} g of thing {n}" for n in range(1, 500)], ["Mix all of it."]), "text/html", ["lines_cut"]),
])
def test_each_reason_to_wait(platform, body, media, expected):
    draft = opened(platform.register(), body, media=media)
    assert draft["review_reasons"] == expected


def test_equal_lines_of_two_sections_are_no_repeat():
    lines = [{"text": text, "group": group} for group in ("Cake", "Icing") for text in ("1 egg", "2 cups flour")]
    draft = {"title": "Cake", "ingredients": lines, "steps": [{"text": "Mix all of it.", "group": None}]}
    assert import_doubts.reasons(draft, {}, "text/plain", earlier=False) == []


def test_the_same_paste_again_waits(platform):
    alice, bob = platform.register(), platform.register("bob")
    first = opened(alice)
    assert first["review_reasons"] == [] == opened(bob)["review_reasons"]
    second = opened(alice, key="second")
    assert (second["review_reasons"], read(alice, first)["review_reasons"]) == (["imported_before"], [])
    assert alice.post(f"/api/imports/{first['id']}/reject", json={
        "operation_id": "reject", "draft_id": first["draft_id"]}).status_code == 200
    assert read(alice, second)["review_reasons"] == []
