"""B03A: a saved recipe knows its foods without anyone choosing them."""
from copy import deepcopy
import json
from threading import Event, Thread

import pytest
from sqlalchemy.exc import IntegrityError
import yaml

from platform_app import automatic_foods
from platform_app.database import write_transaction
from platform_app.ingredient_backup import read_line
from platform_app.ingredient_models import Interpretation
from platform_app.ingredient_parser import interpret
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, platform, recipe_of, whole
from tests.test_platform_b02 import approved, imported, merge, page, refreshed, remote, saved
from tests.test_platform_e03b1 import approve as approve_image, edit as edit_image, upload
from tests.test_platform_e04a2 import lasagna, promote
from tests.test_platform_p13b2 import Kitchen


def shown(line):
    """What the reader makes of a line: amount, unit, food and preparation of each choice, and the words left over."""
    reading = read_line(line)
    return [[(c.amount.value, c.amount.unit, c.food, c.preparation, c.state) for c in need.choices]
            for need in reading.requirements], reading.unresolved


# --- What the rules read ------------------------------------------------------

@pytest.mark.parametrize("line", [
    "11/2 cups buttermilk", "21/2 cups whole milk", "13/4 cups flour", "1-11/2 cups flour", "1 11/2 cups flour",
    "1 (141/2 oz) can diced tomatoes", "1 cup + 11/2 tbsp milk",
    "1.000 g flour", "1.500 ml milk", "1 cup flour (1.000 g)"])
def test_an_unproven_amount_stays_unread(line):
    assert (interpret(line).requirements, read_line(line).requirements) == ([], [])


@pytest.mark.parametrize("line,value,unit", [
    ("3/2 cups milk", "3/2", "cup"), ("11/16 oz yeast", "11/16", "oz"), ("1 1/2 cups milk", "3/2", "cup"),
    ("1.125 cups milk", "9/8", "cup"), ("2.205 lb ground beef", "441/200", "lb"), ("0.125 g saffron", "1/8", "g")])
def test_a_proven_amount_reads_as_before(line, value, unit):
    [[(amount, measure, *_)]], left = shown(line)
    assert (amount, measure, left) == (value, unit, [])


@pytest.mark.parametrize("line,amount,food,preparation", [
    ("1 cup finely chopped onion", ("1", "cup"), "onion", "finely chopped"),
    ("1 cup peeled and diced carrots", ("1", "cup"), "carrots", "peeled and diced"),
    ("2 tbsp very finely chopped fresh parsley", ("2", "tbsp"), "fresh parsley", "very finely chopped"),
    ("1 cup freshly grated Parmesan", ("1", "cup"), "Parmesan", "freshly grated"),
    ("2 thinly sliced green onions", ("2", None), "green onions", "thinly sliced"),
    ("1 can drained and rinsed chickpeas", ("1", "can"), "chickpeas", "drained and rinsed"),
    ("3 finely chopped garlic cloves", ("3", "clove"), "garlic", "finely chopped"),
    ("2 peeled and chopped garlic cloves", ("2", "clove"), "garlic", "peeled and chopped"),
])
def test_a_preparation_of_several_words(line, amount, food, preparation):
    assert shown(line) == ([[(*amount, food, [preparation], preparation + " before measuring")]], [])


@pytest.mark.parametrize("line,food", [
    ("1 cup roasted and chopped peanuts", "roasted and chopped peanuts"),
    ("1 cup dried and chopped apricots", "dried and chopped apricots"),
    ("1 cup peeled carrots", "peeled carrots"),
    ("1 cup finely ground coffee", "finely ground coffee"),
    ("1 cup and chopped onion", "and chopped onion")])
def test_words_that_may_make_another_food_stay_in_its_name(line, food):
    assert shown(line) == ([[("1", "cup", food, [], "")]], [])


@pytest.mark.parametrize("line,food,amount,left", [
    ("2 celery stalks", "food:celery", "2", []), ("2 celery ribs, chopped", "food:celery", "2", []),
    ("2 rosemary sprigs", "food:fresh-rosemary", "2", []),
    ("4 basil leaves", "food:fresh-basil", None, ["4 basil leaves"]),
    ("2 salmon fillets", "food:salmon", None, ["2 salmon fillets"]),
    ("2 stalks celery", "food:celery", "2", []), ("1 cup basil leaves", "food:fresh-basil", "1", []),
    ("2 bay leaves", "food:bay-leaf", "2", []), ("2 cinnamon sticks", "food:cinnamon-sticks", "2", []),
    ("3 whole cloves", "food:whole-cloves", "3", [])])
def test_pieces_are_not_counted_as_whole_foods(platform, line, food, amount, left):
    reading = create(platform.register(), line)["document"]["ingredients"][0]["interpretation"]
    [[choice]] = [need["choices"] for need in reading["requirements"]]
    assert (choice["food_id"], choice["amount"].get("value"), reading["unresolved"]) == (food, amount, left)


def test_a_fresh_food_is_not_the_one_from_the_cupboard(platform):
    alice = platform.register()
    found = {line: foods(create(alice, line, key=line)) for line in (
        "1 cup breadcrumbs, fresh", "1 cup fresh breadcrumbs", "1 tsp turmeric, fresh", "1 cup breadcrumbs, dried",
        "2 tomatoes, fresh", "1 cup basil, fresh", "1 lb mozzarella, fresh")}
    assert found == {
        "1 cup breadcrumbs, fresh": [None], "1 cup fresh breadcrumbs": [None], "1 tsp turmeric, fresh": [None],
        "1 cup breadcrumbs, dried": [[["food:breadcrumbs"]]], "2 tomatoes, fresh": [[["food:tomato"]]],
        "1 cup basil, fresh": [[["food:fresh-basil"]]], "1 lb mozzarella, fresh": [[["food:fresh-mozzarella"]]]}


@pytest.mark.parametrize("line,first,left", [
    ("8 cups water, or enough to cover", ("8", "cup", "water", [], ""), ["or enough to cover"]),
    ("1 tsp salt, or to taste", ("1", "tsp", "salt", [], ""), ["or to taste"]),
    ("1 tsp salt or more to taste", ("1", "tsp", "salt", [], ""), ["or more to taste"])])
def test_words_after_or_that_name_no_food(line, first, left):
    assert shown(line) == ([[first]], left)


@pytest.mark.parametrize("line", [
    "2 tbsp soy sauce or less-sodium tamari", "1 cup milk or less fat cream", "1 cup butter or as substitute margarine",
    "1 cup water or enough milk to cover", "2 cups basil or more ripe tomatoes"])
def test_a_second_food_after_or_stays_a_choice(line):
    [need] = interpret(line).requirements
    assert len(need.choices) == 2


# --- A new recipe -------------------------------------------------------------

EGG = {"food": "Egg", "food_id": "food:egg"}


@pytest.fixture
def alice(platform):
    return platform.register()


def supper(*lines, **fields):
    return {"title": "Supper", "ingredients": [{"text": line} if isinstance(line, str) else line for line in lines],
            "steps": [{"text": "Cook"}], **fields}


def create(client, *lines, key="create", **fields):
    """The whole reply of saving these lines as a new recipe."""
    return saved(client.post("/api/recipes", json={"operation_id": key, "document": supper(*lines, **fields)}), 201)


def create_document(client, document, key="create"):
    return saved(client.post("/api/recipes", json={"operation_id": key, "document": document}), 201)


def put(client, recipe, document=None, key="edit", **changes):
    return client.put("/api/recipes/" + recipe["id"], json={
        "operation_id": key, "base_revision": recipe["revision_id"],
        "document": whole({**(document or recipe["document"]), **changes})})


def now(client, recipe):
    return as_saved(saved(client.get("/api/recipes/" + recipe["id"])))


def reading(recipe, line=0):
    return recipe["document"]["ingredients"][line].get("interpretation")


def foods(recipe):
    """The foods of each line, or None for a line without a reading."""
    return [[[choice.get("food_id") for choice in need["choices"]] for need in line["interpretation"]["requirements"]]
            if line.get("interpretation") else None for line in recipe["document"]["ingredients"]]


def marks(recipe):
    return [(line.get("interpretation") or {}).get("automatic") for line in recipe["document"]["ingredients"]]


def envelopes(platform, action):
    with platform.app.state.engine.connect() as db:
        rows = db.exec_driver_sql("SELECT envelope FROM observations ORDER BY rowid").scalars().all()
    return [each for each in map(json.loads, rows) if each["action"] == action]


def counts(platform):
    with platform.app.state.engine.connect() as db:
        return {table: db.exec_driver_sql("SELECT count(*) FROM " + table).scalar_one()
                for table in ("recipes", "revisions", "operations", "observations", "imports")}


def chosen(line, food="Shallot", food_id="food:shallot", **changes):
    """A line whose food a cook chose."""
    found = interpret(line).model_dump(exclude_none=True)
    found["requirements"][0]["choices"][0].update(food=food, food_id=food_id)
    return {"text": line, "interpretation": {**found, **changes}}


def test_a_new_line_gets_its_food(alice):
    made = create(alice, "2 eggs", "1 dragon fruit", "2 whatsits")
    line, *others = made["document"]["ingredients"]
    assert line["text"] == "2 eggs" and [each["text"] for each in others] == ["1 dragon fruit", "2 whatsits"]
    found = line["interpretation"]
    assert (found["automatic"], found["source_text"], found["unresolved"]) == (True, "2 eggs", [])
    [[choice]] = [need["choices"] for need in found["requirements"]]
    assert (choice["food"], choice["food_id"], choice["amount"]["value"]) == ("Egg", "food:egg", "2")
    assert all("interpretation" not in each for each in others)
    assert now(alice, made) == recipe_of(made)
    # Two foods share this name.
    fixtures.food(alice, "Fixture leek")
    assert foods(create(alice, "2 leeks", key="one")) == [[["food:leek"]]]


def test_an_unset_mark_is_left_out(alice):
    made = create(alice, chosen("2 onions", automatic=False), chosen("1 onion"))
    assert marks(made) == [None, None] and "automatic" not in json.dumps(made)
    for fmt in ("yaml", "json"):
        assert "automatic" not in alice.get(f"/api/recipes/{made['id']}/export?format={fmt}").text


def test_each_choice_is_matched_by_itself(alice):
    made = create(alice, "1 cup milk or cream", "2 eggs or 1 dragon fruit")
    assert foods(made) == [[["food:milk", "food:cream"]], [["food:egg", None]]]
    assert made["unmatched_food_count"] == 1
    fruit = reading(made, 1)["requirements"][0]["choices"][1]
    assert (fruit["food"], fruit["amount"]["value"], reading(made, 1)["unresolved"]) == ("dragon fruit", "1", [])


def test_only_foods_in_use_match(platform, alice):
    bob = platform.register("bob")
    theirs = fixtures.food(bob, "Dragon fruit")
    saved(bob.post(f"/api/catalog/foods/{theirs['id']}/approve", json={"operation_id": "approve"}))
    assert foods(create(alice, "1 dragon fruit")) == [None]
    assert foods(create(bob, "1 dragon fruit")) == [[[theirs["id"]]]]

    draft = fixtures.food(alice, "Egg", form="large")
    assert foods(create(alice, "2 eggs", key="draft")) == [[["food:egg"]]]
    saved(alice.post(f"/api/catalog/foods/{draft['id']}/approve", json={"operation_id": "approve"}))
    both = create(alice, "2 eggs", key="both")
    assert (foods(both), both["unmatched_food_count"]) == ([None], 1)


def propose(client, recipe, line=0, choice=None, key="propose"):
    return client.post(f"/api/recipes/{recipe['id']}/food-proposals", json={
        "operation_id": key, "base_revision": recipe["revision_id"], "rank": False, "choice": choice,
        "ingredient_id": recipe["document"]["ingredients"][line]["id"]})


def choose(client, recipe, food_id, line=0, choice=None, key="choose"):
    """Choose a food in a comparison."""
    view = saved(propose(client, recipe, line, choice, key + "-propose"), 201)
    saved(client.post(f"/api/food-proposals/{view['id']}/approve", json={
        "operation_id": key, "base_revision": recipe["revision_id"], "food_id": food_id}))
    return now(client, recipe)


def without(value, *names):
    if isinstance(value, dict):
        return {name: without(each, *names) for name, each in value.items() if name not in names}
    return [without(each, *names) for each in value] if isinstance(value, list) else value


@pytest.mark.parametrize("line,food_id", [
    ("2 eggs", "food:egg"), ("1 clove garlic", "food:garlic"), ("5 grinds pepper", "food:pepper"),
    ("1 cup finely chopped onion", "food:onion"), ("8 cups water, or enough to cover", "food:tap-water"),
    ("1/2 cup butter, melted and cooled", "food:butter"), ("1 can chickpeas", "food:chickpeas")])
def test_a_match_equals_an_approval(alice, monkeypatch, line, food_id):
    made = create(alice, line)
    [[[found]]] = foods(made)
    assert found == food_id
    with monkeypatch.context() as before:
        before.setattr(automatic_foods, "read_line", lambda text: Interpretation(unresolved=[text]))
        unread = create(alice, line, key="unread")
    picked = choose(alice, unread, found)
    ignored = ("id", "selection_evidence", "automatic")
    assert without(reading(made), *ignored) == without(reading(picked), *ignored)


def test_a_match_keeps_what_the_reader_did_not_read(alice):
    made = create(alice, "1 clove garlic", "5 grinds pepper", "1 tsp salt, or to taste")
    garlic, pepper, salt = (reading(made, line) for line in range(3))
    assert garlic["requirements"][0]["choices"][0]["form_constraint"] == "fresh"
    [choice] = pepper["requirements"][0]["choices"]
    assert (choice["food_id"], choice["amount"]["kind"], pepper["unresolved"]) == (
        "food:pepper", "unspecified", ["5 grinds pepper"])
    [choice] = salt["requirements"][0]["choices"]
    assert (choice["food_id"], choice["amount"]["value"], choice["amount"]["unit"], salt["unresolved"]) == (
        "food:salt", "1", "tsp", ["or to taste"])


# --- Every way in -------------------------------------------------------------

LINES = ["2 eggs", "1 dragon fruit", "11/2 cups buttermilk"]


def by_link(platform, client, remote):
    draft = imported(client, remote, page({"recipeIngredient": LINES}))
    assert not any("interpretation" in line for line in draft["document"]["ingredients"])
    return saved(client.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": "approve", "draft_id": draft["draft_id"]}))


def by_text(platform, client, remote):
    text = "Bread\nIngredients\n" + "\n".join(LINES) + "\nSteps\nBake\n"
    draft = saved(client.post("/api/imports", content=text, headers={
        "Content-Type": "text/plain", "X-Operation-Key": "text"}), 201)
    return saved(client.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": "approve", "draft_id": draft["draft_id"]}))


def by_image(platform, client, remote):
    source = upload(client)
    text = "Bread\nIngredients\n" + "\n".join(LINES) + "\nSteps\nBake"
    return saved(approve_image(client, source, saved(edit_image(client, source, text, 1))["version"]))


def by_file(platform, client, remote):
    content = json.dumps({"version": 1, "title": "Bread", "ingredients": LINES, "steps": ["Bake"]})
    return saved(client.post("/api/interchange/import", json={
        "operation_id": "import", "format": "json", "content": content}), 201)


def by_editor(platform, client, remote):
    return create(client, *LINES)


def by_file_edit(platform, client, remote):
    empty = create(client)
    content = json.dumps({"version": 1, "title": "Bread", "ingredients": LINES, "steps": ["Bake"]})
    return saved(client.put(f"/api/recipes/{empty['id']}/interchange", json={
        "operation_id": "edit", "base_revision": empty["revision_id"], "format": "json", "content": content}))


def by_refresh(platform, client, remote):
    bread = approved(client, imported(client, remote, page({"recipeIngredient": ["1 cup flour"]})))
    remote.body = page({"recipeIngredient": LINES})
    return saved(merge(client, refreshed(client, bread)))


@pytest.mark.parametrize("way", [by_link, by_text, by_image, by_file, by_editor, by_file_edit, by_refresh])
def test_every_way_in_matches_alike(platform, alice, remote, way):
    reply = way(platform, alice, remote)
    made = now(alice, {"id": reply.get("recipe_id") or reply["id"]})
    assert [line["text"] for line in made["document"]["ingredients"]] == LINES
    assert (foods(made), marks(made)) == ([[["food:egg"]], None, None], [True, None, None])
    assert reply["unmatched_food_count"] == 2 and "unmatched_food_count" not in made


def test_the_reply_counts_foods_without_a_match(alice):
    made = create(alice, *LINES)
    assert made["unmatched_food_count"] == 2
    again = saved(put(alice, made))
    assert again["unmatched_food_count"] == 0 and recipe_of(again) == recipe_of(made)
    more = [*made["document"]["ingredients"], {"text": "2 whatsits"}, {"text": "3 carrots"}]
    assert saved(put(alice, made, key="more", ingredients=more))["unmatched_food_count"] == 1
    assert create(alice, chosen("1 onion"), key="cook")["unmatched_food_count"] == 0
    assert create(alice, key="none")["unmatched_food_count"] == 0


# --- What a match is not ------------------------------------------------------

def test_a_match_is_no_choice_of_the_cook(platform, alice):
    made = create(alice, "2 eggs", "1 onion")
    assert (len(envelopes(platform, "recipe.saved")), envelopes(platform, "food.selected")) == (1, [])

    # Confirming the food that is there clears the mark and records no choice of another food.
    kept = deepcopy(made["document"])
    del kept["ingredients"][0]["interpretation"]["automatic"]
    kept = saved(put(alice, made, kept, "confirm"))
    assert marks(kept) == [None, True] and envelopes(platform, "food.selected") == []

    other = deepcopy(kept["document"])
    other["ingredients"][1]["interpretation"]["requirements"][0]["choices"][0].update(food="Shallot", food_id="food:shallot")
    other = saved(put(alice, kept, other, "choose"))
    assert (marks(other), foods(other)) == ([None, None], [[["food:egg"]], [["food:shallot"]]])
    [event] = envelopes(platform, "food.selected")
    assert (event["result"], event["choice"]) == ("food:shallot", "deliberate")
    listed = saved(alice.get("/api/learning"))
    assert "food:egg" not in json.dumps(listed)


def test_a_reading_without_the_mark_is_never_touched(alice):
    made = create(alice, chosen("2 onions"))
    mine = deepcopy(made["document"])
    assert foods(made) == [[["food:shallot"]]] and marks(made) == [None]
    assert saved(put(alice, made))["revision_id"] == made["revision_id"]
    mine["ingredients"][0]["text"] = "3 carrots"
    changed = saved(put(alice, made, mine, "words"))
    assert (foods(changed), reading(changed)["source_text"]) == ([[["food:shallot"]]], "2 onions")


@pytest.mark.parametrize("removal", ["reading", "food"])
def test_a_removed_food_never_comes_back(alice, removal):
    made = create(alice, "2 eggs", "1 onion")
    document = deepcopy(made["document"])
    if removal == "reading":
        del document["ingredients"][0]["interpretation"]
    else:
        del document["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["food_id"]
    removed = saved(put(alice, made, document, "remove"))
    wanted = [None, [["food:onion"]]] if removal == "reading" else [[[None]], [["food:onion"]]]
    assert (foods(removed), marks(removed), removed["unmatched_food_count"]) == (wanted, [None, True], 0)
    for key, change in (("title", {"title": "Dinner"}), ("again", {"title": "Lunch"})):
        removed = saved(put(alice, removed, key=key, **change))
        assert foods(removed) == wanted


def test_a_sent_mark_is_checked(alice):
    def sent(line, key, **changes):
        copy = without(line, "id")
        copy["interpretation"].update(changes, automatic=True)
        return create(alice, copy, key=key)
    honest = create(alice, "2 eggs")["document"]["ingredients"][0]
    assert marks(sent(honest, "same")) == [True]
    assert marks(sent(honest, "older reader", parser_version="ingredient-rules-1")) == [True]
    wrong = sent(chosen("2 onions"), "wrong food")
    assert (marks(wrong), foods(wrong)) == ([None], [[["food:shallot"]]])
    amount = deepcopy(honest)
    amount["interpretation"]["requirements"][0]["choices"][0]["amount"]["value"] = "3"
    assert marks(sent(amount, "wrong amount")) == [None]
    assert marks(sent(honest, "wrong words", source_text="3 eggs")) == [None]


@pytest.mark.parametrize("value", ["yes", 1, "true", []])
def test_an_invalid_mark_is_refused(platform, alice, value):
    before = counts(platform)
    line = chosen("1 onion", automatic=value)
    assert alice.post("/api/recipes", json={"operation_id": "bad", "document": supper(line)}).status_code == 422
    assert counts(platform) == before


# --- Later saves --------------------------------------------------------------

@pytest.fixture
def old(alice, monkeypatch):
    """A recipe from before the matching."""
    def make(*lines, key="old", **fields):
        with monkeypatch.context() as before:
            before.setattr(automatic_foods, "read_line", lambda text: Interpretation(unresolved=[text]))
            return create(alice, *lines, key=key, **fields)
    return make


def test_an_old_recipe_is_not_matched(alice, old):
    made = old("2 eggs", "1 onion")
    assert foods(made) == [None, None]
    again = saved(put(alice, made))
    assert (again["revision_id"], again["unmatched_food_count"]) == (made["revision_id"], 0)
    document = deepcopy(made["document"])
    document["ingredients"][1]["text"] = "2 onions"
    changed = saved(put(alice, made, document, "one"))
    assert (foods(changed), changed["number"]) == ([None, [["food:onion"]]], 2)


def test_changed_words_are_read_again(alice):
    made = create(alice, "2 eggs", "1 onion")
    ids = [line["id"] for line in made["document"]["ingredients"]]

    def words(recipe, text, key):
        document = deepcopy(recipe["document"])
        document["ingredients"][0]["text"] = text
        return saved(put(alice, recipe, document, key))
    carrots = words(made, "3 carrots", "carrots")
    assert (foods(carrots), marks(carrots)) == ([[["food:carrot"]], [["food:onion"]]], [True, True])
    assert reading(carrots)["requirements"][0]["choices"][0]["amount"]["value"] == "3"
    assert reading(carrots)["source_text"] == "3 carrots" and carrots["unmatched_food_count"] == 0
    fruit = words(carrots, "2 dragon fruits", "fruit")
    assert (foods(fruit), fruit["unmatched_food_count"]) == ([None, [["food:onion"]]], 1)
    eggs = words(fruit, "4 eggs", "eggs")
    assert foods(eggs) == [[["food:egg"]], [["food:onion"]]]
    assert [line["id"] for line in eggs["document"]["ingredients"]] == ids


def test_a_line_with_known_words_is_not_matched(alice):
    """A line that comes in again, as from the page the recipe was made of, does not undo a removal."""
    made = create(alice, "2 eggs", "1 onion")
    document = deepcopy(made["document"])
    del document["ingredients"][0]["interpretation"]
    removed = saved(put(alice, made, document, "remove"))
    again = saved(put(alice, removed, key="again", ingredients=[{"text": "2 eggs"}, {"text": "1 onion"}, {"text": "3 carrots"}]))
    assert foods(again) == [None, [["food:onion"]], [["food:carrot"]]]


def test_a_refresh_counts_a_match_as_unread(platform, alice, remote):
    def state(proposal):
        return {field["field"]: field["status"] for field in proposal["preview"]["fields"]}
    lines = {"recipeIngredient": ["2 eggs", "1 onion"]}
    bread = approved(alice, imported(alice, remote, page(lines)))
    assert foods(bread) == [[["food:egg"]], [["food:onion"]]]
    remote.body = page({**lines, "name": "Better bread"})
    before = counts(platform)
    titled = refreshed(alice, bread)
    assert state(titled)["ingredients"] == "unchanged" and state(titled)["title"] == "incoming"
    assert "food:egg" not in json.dumps(titled)
    assert counts(platform)["revisions"] == before["revisions"]
    remote.body = page({"recipeIngredient": ["3 eggs", "1 onion"]})
    changed = refreshed(alice, bread, "again")
    assert state(changed)["ingredients"] == "incoming"

    # A cook's own food makes it a conflict that nobody settles for them.
    mine = deepcopy(bread["document"])
    mine["ingredients"][0] = {**chosen("2 eggs"), "id": mine["ingredients"][0]["id"]}
    mine = saved(put(alice, bread, mine, "mine"))
    remote.body = page({"recipeIngredient": ["4 eggs", "1 onion"]})
    conflict = refreshed(alice, mine, "third")
    assert state(conflict)["ingredients"] == "conflict"
    assert merge(alice, conflict).status_code == 422
    assert foods(now(alice, bread)) == [[["food:shallot"]], [["food:onion"]]]


@pytest.mark.parametrize("fmt", ["yaml", "json"])
def test_yaml_keeps_a_match(platform, alice, fmt):
    made = create(alice, "2 eggs", "1 cup milk or cream", "5 grinds pepper", chosen("1 onion"))
    content = saved(alice.get(f"/api/recipes/{made['id']}/export?format={fmt}"))["content"]
    edit = {"base_revision": made["revision_id"], "format": fmt}
    same = saved(alice.put(f"/api/recipes/{made['id']}/interchange", json={"operation_id": "same", "content": content, **edit}))
    assert (same["revision_id"], same["unmatched_food_count"]) == (made["revision_id"], 0)
    before = counts(platform)
    shown = saved(alice.post("/api/interchange/preview", json={"format": fmt, "content": content}))
    assert shown["valid"] and counts(platform) == before
    copy = saved(alice.post("/api/interchange/import", json={"operation_id": "import", "format": fmt, "content": content}), 201)
    assert marks(copy) == [True, True, True, None]
    assert foods(copy)[:3] == foods(made)[:3]
    assert "food:shallot" not in json.dumps(copy)  # An export never names a household's foods by ID.


def test_a_preview_matches_nothing(platform, alice):
    before = counts(platform)
    shown = saved(alice.post("/api/interchange/preview", json={
        "format": "json", "content": json.dumps({"version": 1, "title": "Bread", "ingredients": ["2 eggs"]})}))
    assert shown["valid"] and "food:egg" not in json.dumps(shown)
    assert counts(platform) == before


def graph(total, unit="cup", line="temp:line", **changes):
    return {"complete": True, "totals": [{"ingredient_id": line, "quantity": total, "unit": unit}], "actions": [
        {"id": "mix", "step_id": "temp:step", "label": "Mix", "inputs": [
            {"source": "ingredient", "source_id": line, "quantity": total}]}], **changes}


def diagram(client, line, total, unit="cup", key="diagram"):
    return client.post("/api/recipes", json={"operation_id": key, "document": {
        "title": "Supper", "ingredients": [{"id": "temp:line", "text": line}],
        "steps": [{"id": "temp:step", "text": "Mix."}], "engineering": graph(total, unit)}})


def test_a_match_never_blocks_a_graph(alice):
    assert diagram(alice, "1 cup flour (120 g)", "1").status_code == 422
    joined = saved(diagram(alice, "2 cups carrots and celery or 2 cups peas", "2", key="joined"), 201)
    assert foods(joined) == [None]
    assert saved(put(alice, joined))["revision_id"] == joined["revision_id"]
    assert saved(put(alice, joined, key="title", title="Dinner"))["number"] == 2

    milk = saved(diagram(alice, "1 cup milk", "1", key="milk"), 201)
    assert foods(milk) == [[["food:milk"]]]
    document = deepcopy(milk["document"])
    document["ingredients"][0]["text"] = "1 cup whole milk"
    whole_milk = saved(put(alice, milk, document, "whole"))
    assert foods(whole_milk) == [[["food:whole-milk"]]]
    document = deepcopy(whole_milk["document"])
    document["ingredients"][0]["text"] = "2 cups whole milk"
    assert put(alice, whole_milk, document, "total").status_code == 422
    assert foods(now(alice, milk)) == [[["food:whole-milk"]]]


# --- Copies, approved documents and splits ------------------------------------

def test_copies_and_approved_documents_match_nothing(alice, old):
    """Two lines: one matched, one from before the matching. Each copy keeps both as they are."""
    first = old("1 onion", key="first")
    made = saved(put(alice, first, ingredients=[*first["document"]["ingredients"], {"text": "1 cup milk"}]))
    assert foods(made) == [None, [["food:milk"]]]
    kept = ([None, [["food:milk"]]], [None, True])
    url = "/api/recipes/" + made["id"]

    variant = saved(alice.post(url + "/variants", json={
        "operation_id": "variant", "base_revision": made["revision_id"], "revision_id": made["revision_id"]}), 201)
    assert (foods(variant), marks(variant)) == kept
    restored = saved(alice.post(url + "/restore", json={
        "operation_id": "restore", "base_revision": made["revision_id"], "revision_id": made["revision_id"]}))
    assert (foods(restored), marks(restored)) == kept

    review = saved(alice.post(url + "/engineering-conversions", json={
        "operation_id": "open", "base_revision": restored["revision_id"], "document": {
            **restored["document"], "engineering": graph("1", "cup", restored["document"]["ingredients"][1]["id"])
            | {"actions": [{"id": "mix", "step_id": restored["document"]["steps"][0]["id"], "label": "Mix", "inputs": [
                {"source": "ingredient", "source_id": line["id"]} for line in restored["document"]["ingredients"]]}]}}}), 201)
    saved(alice.post(f"/api/engineering-conversions/{review['id']}/approve", json={
        "operation_id": "approve", "version": review["version"]}))
    converted = now(alice, made)
    assert converted["number"] == restored["number"] + 1 and (foods(converted), marks(converted)) == kept
    assert all("unmatched_food_count" not in reply for reply in (variant, restored))


@pytest.mark.parametrize("known", [True, False])
def test_a_promoted_group_keeps_its_matches(alice, monkeypatch, known):
    with monkeypatch.context() as before:
        if not known:
            before.setattr(automatic_foods, "read_line", lambda text: Interpretation(unresolved=[text]))
        parent = create_document(alice, lasagna())
    assert marks(parent) == [known or None] * 3
    reply = saved(promote(alice, parent), 201)
    child, kept = (now(alice, {"id": identity}) for identity in (reply["child_id"], parent["id"]))
    assert [marks(each) for each in (child, kept)] == [[known or None] * 2, [known or None]]
    assert [foods(each) for each in (child, kept)] == (
        [[[["food:butter"]], [["food:tomato"]]], [[["food:pasta"]]]] if known else [[None, None], [None]])


def test_an_approved_answer_keeps_a_match(platform, alice, old):
    first = old("1 onion", key="first")
    made = saved(put(alice, first, ingredients=[*first["document"]["ingredients"], {"text": "2 eggs"}]))
    asked = saved(alice.post(f"/api/recipes/{made['id']}/prompt-exchanges", json={"operation_id": "ask"}), 201)
    assert "automatic" not in asked["redacted_prompt"] and "food: Egg" not in asked["redacted_prompt"]
    lines = [{"id": line["id"], "original": line["text"]} for line in made["document"]["ingredients"]]
    answer = {"version": 1, "title": "Better supper", "ingredients": lines,
              "steps": [{"id": step["id"], "text": step["text"]} for step in made["document"]["steps"]]}
    url = "/api/prompt-exchanges/" + asked["id"]
    checked = saved(alice.post(url + "/validate", json={"format": "json", "response": json.dumps(answer)}))
    assert checked["valid"], checked
    saved(alice.post(url + "/approve", json={"operation_id": "approve"}))
    after = now(alice, made)
    assert (after["document"]["title"], foods(after), marks(after)) == ("Better supper", [None, [["food:egg"]]], [None, True])
    assert reading(after, 1) == reading(made, 1)
    assert envelopes(platform, "food.selected") == []


def test_a_split_clears_the_mark(platform):
    """A line matched after the merge, by a name that only one of the two foods has once they are apart again."""
    kitchen = Kitchen(platform)
    kitchen.track("food:leek", "quantity")
    [mine] = kitchen.named("Garden leek")
    kitchen.stock(mine, "100")
    kitchen.stock("food:leek", "150")
    merged = kitchen.merge(mine, "food:leek")
    made = create(kitchen.client, "1 garden leek", "1 onion")
    assert (foods(made), marks(made)) == ([[["food:leek"]], [["food:onion"]]], [True, True])
    kitchen.buy("food:leek")
    kitchen.split(merged, kitchen.shares(merged, "100", "200"), *kitchen.name_food(merged, mine, "recipe_revision"))
    after = now(kitchen.client, made)
    assert (foods(after), marks(after)) == ([[[mine]], [["food:onion"]]], [None, True])


def test_a_draft_that_took_over_a_food_is_found_by_its_names(platform):
    """The household's own food, still a draft, after Green onion was merged into it."""
    kitchen, starter = Kitchen(platform), "food:green-onion"
    [mine] = kitchen.named("Garden alliums")

    def found(key):
        """The food of a recipe line, of the same line in the editor, and of the words on the shopping list."""
        words = "4 green onions, sliced"
        read = saved(kitchen.client.post("/api/ingredients/interpret", json={"text": words, "match": True}))
        [item] = saved(kitchen.client.post("/api/shopping-list/items", json={
            "operation_id": "buy " + key, "items": [{"name": "green onions"}]}), 201)["items"]
        return (foods(create(kitchen.client, words, key=key)), read["requirements"][0]["choices"][0]["food_id"],
                (item["food"] or {}).get("id"))

    def own(key):
        return foods(create(kitchen.client, "4 garden alliums", key=key))

    assert (found("apart"), own("own")) == (([[[starter]]], starter, starter), [None])
    merged = kitchen.merge(starter, mine)
    assert saved(kitchen.client.get("/api/catalog/foods/" + mine))["state"] == "draft"
    # Nobody approved the draft, so its own name still proves nothing.
    assert (found("merged"), own("own merged")) == (([[[mine]]], mine, mine), [None])

    # The names go on with the food, but those of a draft on the way do not.
    [last] = kitchen.named("Balcony alliums")
    again = kitchen.merge(mine, last)
    assert (found("twice"), own("own twice")) == (([[[last]]], last, last), [None])
    kitchen.part(again)
    kitchen.part(merged)
    assert (found("undone"), own("own undone")) == (([[[starter]]], starter, starter), [None])


# --- Safe saves ---------------------------------------------------------------

def test_a_stale_or_repeated_save(platform, alice):
    made = create(alice, "2 eggs", "1 dragon fruit")
    edited = saved(put(alice, made, title="Dinner"))
    before = counts(platform)
    stale = put(alice, made, key="stale", ingredients=[{"text": "3 carrots"}])
    assert stale.status_code == 409 and counts(platform) == before

    # A food that would match now changes nothing about the save that was already made.
    fruit = fixtures.food(alice, "Dragon fruit")
    saved(alice.post(f"/api/catalog/foods/{fruit['id']}/approve", json={"operation_id": "approve"}))
    before = counts(platform)
    assert create(alice, "2 eggs", "1 dragon fruit") == made and made["unmatched_food_count"] == 1
    other = alice.post("/api/recipes", json={"operation_id": "create", "document": supper("3 eggs", "1 dragon fruit")})
    assert (other.status_code, other.json()["detail"]["code"]) == (409, "key_reused")
    assert counts(platform) == before and now(alice, made) == recipe_of(edited)


def test_two_devices_save_once(platform, alice):
    made, other = create(alice, "1 onion"), platform.login()
    def send(client):
        return put(client, made, key="both", ingredients=[*made["document"]["ingredients"], {"text": "2 eggs"}])
    left, right = fixtures.race_writes(platform.app.state.engine, lambda: send(alice), lambda: send(other))
    assert left.json() == right.json() and left.status_code == right.status_code == 200
    assert (now(alice, made)["number"], foods(now(alice, made))) == (2, [[["food:onion"]], [["food:egg"]]])


def test_a_failed_save_leaves_nothing(platform, alice):
    before = counts(platform)
    with fixtures.fail_after_write(platform.app.state.engine), pytest.raises(IntegrityError, match="fixture failure"):
        create(alice, "2 eggs")
    assert counts(platform) == before
    assert foods(create(alice, "2 eggs")) == [[["food:egg"]]]


def test_a_match_keeps_the_source_as_it_was(platform, alice, remote):
    def sources():
        with platform.app.state.engine.connect() as db:
            return [tuple(row) for table in ("import_drafts", "import_sources", "import_runs")
                    for row in db.exec_driver_sql("SELECT * FROM " + table)]
    draft = imported(alice, remote, page({"recipeIngredient": LINES}))
    before = sources()
    made = approved(alice, draft)
    assert foods(made)[0] == [["food:egg"]] and sources() == before
    assert not any("interpretation" in line for line in saved(alice.get("/api/imports/" + draft["id"]))["document"]["ingredients"])


def test_a_match_survives_a_restart_and_a_restore(tmp_path):
    source, target = tmp_path / "source.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(source) as original:
        made = create(original.register(), "2 eggs", "1/2 cup butter, melted and cooled", "1 dragon fruit")
    assert [reading(made, line)["parser_version"] for line in (0, 1)] == [
        read_line(line["text"]).parser_version for line in made["document"]["ingredients"][:2]]
    assert reading(made)["parser_version"] != reading(made, 1)["parser_version"]

    def check(instance):
        client = instance.login()
        assert now(client, made) == recipe_of(made)
        with instance.app.state.engine.connect() as db:
            assert db.exec_driver_sql("SELECT count(*) FROM revisions").scalar_one() == 1

    with fixtures.installation(source) as restarted:
        check(restarted)
        fixtures.restore_backup(source, target)
    with fixtures.installation(target) as recovered:
        check(recovered)


def test_lines_are_read_before_the_write(platform, alice, monkeypatch):
    """500 lines, each its own wording. While they are read, another save commits."""
    names = [("egg", "food:egg"), ("onion", "food:onion"), ("carrot", "food:carrot"), ("lemon", "food:lemon")]
    lines = [f"{number + 1} {names[number % 4][0]}s" if number else "1 egg" for number in range(500)]
    started, committed, read = Event(), Event(), []

    def slowly(text):
        read.append(text)
        if len(read) == 250:
            started.set()
            assert committed.wait(20), "The other save waited for the reading"
        return read_line(text)
    monkeypatch.setattr(automatic_foods, "read_line", slowly)
    replies = []
    long = Thread(target=lambda: replies.append(alice.post("/api/recipes", json={
        "operation_id": "long", "document": supper(*lines)})))
    other = platform.login()
    long.start()
    assert started.wait(20)
    try:
        create(other, key="short")
    finally:
        committed.set()
        long.join()
    made = saved(replies[0], 201)
    assert foods(made) == [[[names[number % 4][1]]] for number in range(500)]
    assert made["unmatched_food_count"] == 0 and len(read) == 500
