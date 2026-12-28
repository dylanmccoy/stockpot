"""B13: the rules read a line first, and a checked library reads some of what they leave."""
import ast
from concurrent.futures import ThreadPoolExecutor
import json
import logging
import os
from pathlib import Path
import subprocess
import sys

import pytest

from platform_app import food_matching, food_resolution, ingredient_backup, review_records, span_resolution
from platform_app.catalog_values import key
from platform_app.database import one, read_transaction
from platform_app.ingredient_backup import read_line
from platform_app.ingredient_benchmark import compare
from platform_app.ingredient_parser import VERSION, interpret
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform, unread_lines

BACKEND = Path(__file__).parents[1]
CORPORA = [json.loads((BACKEND / "tests/fixtures" / name).read_text(encoding="utf-8"))
           for name in ("ingredient_lines.json", "ingredient_lines_held_out.json")]
LINES = [case["line"] for corpus in CORPORA for case in corpus["cases"]]
READER = VERSION + "+ingredient-parser-2.11.0"


BUTTER = {"id": "food:butter", "name": "butter"}


def only(reading):
    [requirement] = reading.requirements
    [choice] = requirement.choices
    return choice


def said(line):
    """The one choice of a reading in plain values, with the words nothing explained."""
    reading = read_line(line)
    choice = only(reading)
    amount = choice.amount
    return (amount.value or f"{amount.min}-{amount.max}", amount.unit, choice.food,
            [(other.amount.value, other.amount.unit) for other in choice.equivalents],
            choice.preparation, reading.unresolved)


@pytest.mark.parametrize("line,expected", [
    ("1 cup flour (120 g)", ("1", "cup", "flour", [("120", "g")], [], [])),
    ("juice of 1 lemon", ("1", None, "lemon", [], ["juice"], [])),
    ("Finely grated zest of 2 limes", ("2", None, "limes", [], ["finely grated zest"], [])),
    ("a dollop of milk", ("1", "dollop", "milk", [], [], [])),
    ("4 boneless, skinless chicken breasts", ("4", None, "boneless skinless chicken breasts", [], [], [])),
    ("1 whole chicken (about 4 lb)", ("1", None, "whole chicken", [("4", "lb")], [], [])),
    ("1 cup (2 sticks) unsalted butter, softened", ("1", "cup", "unsalted butter", [("2", "stick")], ["softened"], [])),
    ("6 bone-in, skin-on chicken thighs", ("6", None, "bone-in skin-on chicken thighs", [], [], [])),
    # A second measure of the same kind says nothing new to stock, which would take it for a conflict.
    ("2 cups water (about 480 ml)", ("2", "cup", "water", [], [], [])),
    ("200 g (7 oz) dark chocolate", ("200", "g", "dark chocolate", [], [], [])),
    ("2-3 tbsp soy sauce (30-45 ml)", ("2-3", "tbsp", "soy sauce", [], [], [])),
    ("2 cups water (about 480 ml).", ("2", "cup", "water", [], [], [])),
    ("1 cup flour (120 g) *", ("1", "cup", "flour", [("120", "g")], [], [])),
    ("1 cup pecans (4 oz)", ("1", "cup", "pecans", [("4", "oz")], [], [])),
    # Words that are no preparation stay in sight.
    ("2 cups spinach (see note)", ("2", "cup", "spinach", [], [], ["see note"])),
])
def test_another_measure_and_a_measure_in_words(line, expected):
    assert said(line) == expected
    assert read_line(line).parser_version == READER


@pytest.mark.parametrize("line,preparation,left", [
    ("1/2 cup butter, melted and cooled", ["melted and cooled"], []),
    ("1 onion, peeled and cut into 1/2-inch cubes", ["peeled and cut into 1/2-inch cubes"], []),
    ("2 (15-ounce) cans black beans, drained and rinsed", ["drained and rinsed"], []),
    ("4 chicken legs, trimmed", ["trimmed"], []),
    ("10 cherry tomatoes, quartered", ["quartered"], []), ("2 jalapeños, seeded", ["seeded"], []),
    ("1/2 cup butter, melted, plus more for the pan", ["melted"], ["plus more for the pan"]),
])
def test_leftover_words_become_a_preparation(line, preparation, left):
    rules, both = interpret(line), read_line(line)
    before, after = only(rules), only(both)
    assert (after.preparation, both.unresolved, after.state) == (preparation, left, "")
    assert (after.amount, after.food, after.package) == (before.amount, before.food, before.package)


def test_a_line_the_rules_read_is_unchanged():
    whole = [line for line in LINES if not ingredient_backup.left_unread(interpret(line))]
    assert len(whole) > 100
    for line in whole:
        assert read_line(line) == interpret(line)


@pytest.mark.parametrize("line", [
    "1 cup sugar, plus 2 tbsp for dusting", "2 carrots, 1 diced and 1 sliced", "1 large egg plus 1 yolk",
    "11⁄2 cups flour", "1 [unreadable] cup milk",
    # A number or a measure that belongs to the name.
    "Five spice powder", "Seven grain crackers", "Two percent milk", "One pound cake, cut into cubes", "1 cup 2% milk",
    # The size of one, or a measure of what is left after a preparation.
    "4 (6 oz) salmon fillets", "2 cans (14 oz) tomatoes", "1 can (14 oz) tomatoes", "4 chicken breasts (6 oz each)",
    "1 dozen eggs (2 oz)", "2 onions (1 lb), chopped", "1 onion (about 1 cup), chopped", "juice of 1 lemon (3 tbsp)",
    "1 lemon, juiced (about 3 tbsp)", "1 cup dried chickpeas (about 3 cups cooked)", "8 oz (1 cup) milk",
    "200 g (12 oz) dark chocolate", "2-3 cups spinach (100 g)",
    # Words that can change the food, or that only say what it is for.
    "1 cup tomatoes, canned", "2 tbsp ginger, ground", "1 cup basil, dried", "1 tsp pepper, white", "Olive oil, for frying",
    "2 tablespoons butter, plus more for greasing",
    # A measure of what is left after a preparation, without a comma to say so, and words that follow the food.
    "1 cup dried chickpeas cooked (500 g)", "1 lemon juiced (45 g)", "1 lemon (45 g) juiced",
    "1 cup flour (120 g) with butter",
    "1 drop cookie dough (8 oz)", "1 cup beef stock, cubes", "2 cups flour (240 g), and then half",
    "1.000 g flour (8 cups)", "1 cup rice (200 g) for every person", 
    # A word that is no part of the food's name, so it may be a unit.
    "2 bowls strawberries, washed", "2 portions potatoes, peeled", "2 legs duck, trimmed", "1 score eggs, separated",
    "2 bun scallions, trimmed", "2 plates pasta, cooled", "1 rack lamb, trimmed", "2 rolls butter, softened",
    "1 cut beef, trimmed", "1 bed lettuce, washed",
    "2 doz eggs, separated", "500 gr potatoes, peeled", "2 pkgs cream cheese, softened", "2 msk butter, melted", "2 nos onions, peeled",
    "1 pkt yeast (7 g)", "1 TL Salz (6 g)", "1 Teelöffel Salz (6 g)",
    # Another product, and ounces that may be fluid.
    "1/2 tsp red pepper, crushed", "2 tbsp sesame oil, toasted", "1/4 cup lemon, juiced", "1/4 cup lime, squeezed",
    "1 cup honey (8 oz)", "2 cups (16 oz) pasta",
    # A second food or amount, or an amount for each.
    "1 cup flour (120 g) and 2 eggs", "1 cup chicken broth (homemade or canned)", "1 cup flour (120 g) per loaf",
    "1 cup sugar (plus 2 tbsp)", "4 to 2 cups flour (240 g)", "1 lb 2 oz pork shoulder", "1 cup milk (2%)",
    # What the library cannot take: an error, a number it writes out in full, and nothing at all.
    "1/0 cup flour", "1e9999999999 g flour, sifted", "   ", "1 cup flour (120 g) " + "sifted " * 500,
])
def test_the_backup_leaves_these_lines_alone(line):
    assert read_line(line) == interpret(line)
    assert read_line(line).parser_version == VERSION


@pytest.mark.parametrize("line,plain", [
    ("1 cup chopped walnuts (120 g)", "1 cup chopped walnuts"), ("1 cup canned chickpeas (240 g)", "1 cup canned chickpeas"),
    ("1 cup flour (120 g), optional", "1 cup flour, optional"), ("About 2 Tbsp. butter (30 g)", "About 2 Tbsp. butter"),
    ("1 can tomatoes, drained and rinsed", "1 can tomatoes"), ("1 cup ground almonds, sifted", "1 cup ground almonds"),
    ("1 tsp dried oregano, crumbled", "1 tsp dried oregano"),
])
def test_a_backup_reading_has_the_form_of_the_rules(line, plain):
    rules, both = interpret(plain), read_line(line)
    before, after = only(rules), only(both)
    assert both.parser_version == READER and both.unresolved == []
    assert both.requirements[0].optional == rules.requirements[0].optional
    for field in ("food", "amount", "package", "size", "state", "form_constraint"):
        assert getattr(after, field) == getattr(before, field), field
    assert after.preparation[:len(before.preparation)] == before.preparation


def test_optional_in_brackets_of_its_own():
    [requirement] = read_line("1 cup flour (120 g) (optional)").requirements
    assert requirement.optional and requirement.choices[0].equivalents[0].amount.value == "120"


def test_about_stays_approximate():
    [weight] = only(read_line("1 whole chicken (about 4 lb)")).equivalents
    assert weight.amount.approximate and (weight.source, weight.basis) == ("author", "consumption")


@pytest.mark.parametrize("corpus", CORPORA, ids=lambda corpus: corpus["version"])
def test_the_benchmark_has_no_wrong_reading(corpus):
    report = compare(corpus)
    assert report == compare(corpus)
    assert [case for case in report["cases"] if case["faults"]] == []
    assert not any(case["with_backup"] == "wrong" and case["rules"] != "wrong" for case in report["cases"])
    assert report["with_backup"]["read"] > report["rules"]["read"]
    assert report["asked"] == report["answered"] + len(report["refused"])


def test_the_second_set_is_apart():
    tuned, held_out = ({case["line"] for case in corpus["cases"]} for corpus in CORPORA)
    assert not tuned & held_out and len(held_out) >= 50
    assert sum(ingredient_backup.left_unread(interpret(line)) for line in held_out) >= 20


# --- The library --------------------------------------------------------------

@pytest.fixture
def no_library(monkeypatch):
    monkeypatch.setitem(sys.modules, "ingredient_parser", None)
    ingredient_backup.load.cache_clear()
    yield
    ingredient_backup.load.cache_clear()


def test_the_server_starts_without_the_library(no_library, platform, caplog):
    client = platform.register("alice")
    for line in LINES[:40]:
        assert client.post("/api/ingredients/interpret", json={"text": line}).json() == interpret(line).model_dump()


def test_a_failed_load_is_logged_once(no_library, caplog):
    with caplog.at_level(logging.INFO):
        for line in LINES:
            assert read_line(line) == interpret(line)
    assert len([record for record in caplog.records if record.name == "platform_app.ingredient_backup"]) == 1


def test_a_model_that_does_not_load_leaves_the_rules(monkeypatch, caplog):
    def broken(*_, **__):
        raise OSError("The model file is damaged")
    monkeypatch.setattr("ingredient_parser.parse_ingredient", broken)
    ingredient_backup.load.cache_clear()
    assert read_line("a dollop of milk") == interpret("a dollop of milk")
    assert len(caplog.records) == 1
    ingredient_backup.load.cache_clear()


def test_the_model_loads_at_the_start(tmp_path, monkeypatch):
    ingredient_backup.load.cache_clear()
    with fixtures.installation(tmp_path / "platform.sqlite") as instance:
        client = instance.register("alice")
        monkeypatch.setitem(sys.modules, "ingredient_parser", None)  # Too late to stop it.
        reply = client.post("/api/ingredients/interpret", json={"text": "1 cup flour, sifted"}).json()
        assert reply["parser_version"] == READER


def test_reading_needs_no_network(tmp_path):
    """In a new process with an empty home, so nothing that was downloaded before can help."""
    script = """
import sys
def refuse(event, args):
    if event.startswith(("socket.", "urllib.", "http.")):
        sys.exit("used the network: " + event)
sys.addaudithook(refuse)
from platform_app.ingredient_backup import read_line
print(read_line("1 cup flour (120 g)").parser_version)
"""
    done = subprocess.run([sys.executable, "-c", script], cwd=BACKEND, capture_output=True, text=True, timeout=120,
                          env={"HOME": str(tmp_path), "PATH": os.environ["PATH"]})
    assert (done.returncode, done.stdout.strip()) == (0, READER), done.stderr


def test_only_the_backup_imports_the_library():
    found = set()
    for folder in ("app", "platform_app", "scripts"):
        for path in (BACKEND / folder).rglob("*.py"):
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
                names = [alias.name for alias in node.names] if isinstance(node, ast.Import) else (
                    [node.module or ""] if isinstance(node, ast.ImportFrom) and not node.level else [])
                if any(name.split(".")[0] == "ingredient_parser" for name in names):
                    found.add(path.relative_to(BACKEND).as_posix())
                if isinstance(node, ast.Constant) and node.value == "ingredient_parser":  # As for importlib.
                    found.add(path.relative_to(BACKEND).as_posix())
    assert found == {"platform_app/ingredient_backup.py"}


def test_readers_in_two_threads_do_not_mix():
    """The library keeps the confidence of the line it read last on a model that all threads share."""
    lines = ["1 cup flour (120 g)", "juice of 1 lemon", "one and a half cups milk", "two or three eggs"] * 40
    expected = [read_line(line) for line in lines]
    with ThreadPoolExecutor(8) as pool:
        assert list(pool.map(read_line, lines)) == expected


def test_the_rules_read_without_v1():
    imports = [node.module for node in ast.walk(ast.parse((BACKEND / "platform_app/ingredient_parser.py").read_text(encoding="utf-8")))
               if isinstance(node, ast.ImportFrom)]
    assert "platform_app.units" in imports and not any(name and name.startswith("app") for name in imports)


def test_the_rules_alone_judge_a_marked_line():
    """A part that a local model marks is read by the rules, so one model never approves another."""
    assert read_line("a dollop of milk").requirements[0].choices[0].amount.unit == "dollop"
    assert span_resolution._amount("a dollop of") is None
    assert span_resolution._read("1 cup flour (120 g)") is None


@pytest.fixture(scope="module")
def foods(tmp_path_factory):
    """The foods of a new household, for tests that only look names up."""
    with fixtures.temporary_platform(tmp_path_factory.mktemp("foods")) as platform:
        platform.register("alice")
        with read_transaction(platform.app.state.engine) as connection:
            yield food_matching.Foods(connection, one(connection, "SELECT household_id FROM users")["household_id"])


def looked_up(foods, reading):
    return foods.on_line(food_resolution.asks_for(reading.model_dump(), 0, 0))


def test_a_backup_reading_finds_its_food(foods):
    """The food that the line names, or none."""
    found = 0
    for corpus in CORPORA:
        for case in corpus["cases"]:
            both = read_line(case["line"])
            if both.parser_version != READER:
                continue
            [need] = case["needs"]
            named = [foods.exact(key(name)) for name in (need["food"], *need.get("also", []))]
            assert looked_up(foods, both) in (set(), *named), case["line"]
            if len(interpret(case["line"]).requirements) == 1:
                assert looked_up(foods, both) >= looked_up(foods, interpret(case["line"])), case["line"]
            found += bool(looked_up(foods, both))
    assert found > 40


@pytest.mark.parametrize("line,food", [
    ("1 can tomatoes, drained and rinsed", None), ("1 can diced tomatoes, drained and rinsed", "canned-diced-tomatoes"),
    ("a dash of pepper", "pepper"), ("1 pepper (150 g), seeded", "bell-pepper"), ("1 tsp oregano (1 g), dried", "dried-oregano"),
    # What the backup calls a preparation can still say which food it is.
    ("1 cup plum tomatoes, peeled", "whole-peeled-tomatoes"), ("1 cup beef stock, cubes", None),
])
def test_the_words_around_a_backup_reading_decide_its_food(foods, line, food):
    assert looked_up(foods, read_line(line)) == ({"food:" + food} if food else set())


# --- Where a cook meets it ----------------------------------------------------

@pytest.fixture
def alice(platform):
    return platform.register("alice")


def read(client, line):
    response = client.post("/api/ingredients/interpret", json={"text": line})
    assert response.status_code == 200, response.text
    return response.json()


def save(client, line, key="create", reading=None, food=None):
    ingredient = {"text": line}
    if reading:
        ingredient["interpretation"] = reading
        if food:  # As when a cook chooses it.
            reading["requirements"][0]["choices"][0].update(food_id=food["id"], food=food["name"])
    return fixtures.recipe(client, key, {"title": "Supper", "ingredients": [ingredient]})


def propose(client, recipe, key="propose"):
    response = client.post(f"/api/recipes/{recipe['id']}/food-proposals", json={
        "operation_id": key, "base_revision": recipe["revision_id"], "rank": False,
        "ingredient_id": recipe["document"]["ingredients"][0]["id"]})
    assert response.status_code == 201, response.text
    return response.json()


def counted(client, name, amount, unit="g", food=None):
    """This food, or a new one of this name, with that much in stock."""
    food = food or fixtures.food(client, name, "food " + name)
    setting = {"scope": "food", "target": food["id"], "mode": "quantity"}
    token = client.post("/api/stock/settings/preview", json=setting).json()["preview_digest"]
    assert client.post("/api/stock/settings", json={**setting, "operation_id": "count " + name, "preview_digest": token}).status_code == 200
    fixtures.stock(client, food["id"], amount, unit, "stock " + name)
    return food


def rows(client, recipe):
    response = client.post(f"/api/recipes/{recipe['id']}/cooking-plan/preview", json={
        "base_revision": recipe["revision_id"], "version": 0, "scale": "1", "selections": {}, "checked": [],
        "component_choices": []})
    assert response.status_code == 200, response.text
    assert response.json()["unresolved"] == []
    return response.json()["stock_check"]["rows"]


def test_the_route_reads_and_writes_nothing(platform, alice):
    url, line = "/api/ingredients/interpret", " 1 cup flour (120 g) "
    dump = lambda: list(platform.app.state.engine.raw_connection().driver_connection.iterdump())
    before = dump()
    reply = read(alice, line)
    assert reply["source_text"] == line and reply["parser_version"] == READER
    [choice] = reply["requirements"][0]["choices"]
    [other] = choice["equivalents"]
    assert (other["amount"]["value"], other["amount"]["unit"], other["source"], other["basis"]) == (
        "120", "g", "author", "consumption")
    assert platform.client().post(url, json={"text": line}).status_code == 401
    for wrong in ("", "x" * 4001):
        assert alice.post(url, json={"text": wrong}).status_code == 422
    assert alice.post(url, json={"text": "1 cup flour, " + "x" * 3980}).status_code == 200
    assert dump() == before


@pytest.mark.parametrize("line", ["1 cup flour (120 g)", "juice of 1 lemon", "1/2 cup butter, melted and cooled", "2 cups flour"])
def test_every_reader_agrees(alice, unread_lines, line):
    shown = read(alice, line)
    view = propose(alice, save(alice, line))
    assert view["frozen"]["reading"] == shown
    assert view["versions"]["parser"] == shown["parser_version"]
    assert corrected(line, shown) == []
    other = json.loads(json.dumps(shown))
    other["requirements"][0]["choices"][0]["amount"]["value"] = "7"
    assert corrected(line, other) == ["amount"]


def corrected(line, interpretation):
    """The parts that the record of a corrected import names when this reading is saved on an unread line."""
    document = {"title": "Supper", "ingredients": [{"id": "a", "text": line}], "steps": []}
    after = {**document, "ingredients": [{**document["ingredients"][0], "interpretation": interpretation}]}
    return json.loads(review_records.corrected_import(document, after)["changed"])


def test_saving_a_reading_as_shown_is_no_correction(alice):
    for line in ("a dollop of milk", "1 cup (2 sticks) butter, softened", "2 cups spinach (see note)"):
        assert corrected(line, read(alice, line)) == []


def test_a_repeated_comparison_returns_the_first_reply(alice, monkeypatch, unread_lines):
    recipe = save(alice, "a dollop of milk")
    first = propose(alice, recipe)
    monkeypatch.setattr(ingredient_backup, "load", lambda: None)
    assert read(alice, "a dollop of milk")["parser_version"] == VERSION
    assert propose(alice, recipe) == first


def test_saved_readings_stay(alice, unread_lines):
    line = "1/2 cup butter, melted and cooled"
    recipe = save(alice, line, reading=interpret(line).model_dump(), food=BUTTER)
    url = f"/api/recipes/{recipe['id']}"
    saved = recipe["document"]["ingredients"][0]["interpretation"]
    assert saved["parser_version"] == VERSION and saved["unresolved"] == ["melted and cooled"]
    unchanged = alice.put(url, json={"operation_id": "again", "base_revision": recipe["revision_id"], "document": recipe["document"]})
    assert unchanged.status_code == 200 and unchanged.json()["revision_id"] == recipe["revision_id"]
    unread = save(alice, line, "unread")
    again = alice.put(f"/api/recipes/{unread['id']}", json={
        "operation_id": "same", "base_revision": unread["revision_id"], "document": unread["document"]})
    assert again.json()["revision_id"] == unread["revision_id"]
    assert "interpretation" not in again.json()["document"]["ingredients"][0]
    assert alice.get(url).json()["document"]["ingredients"][0]["interpretation"] == saved


@pytest.mark.parametrize("line", ["100 g butter", "100 g butter, melted and cooled"])
def test_a_preparation_keeps_the_stock_match(alice, line):
    fixtures.stock(alice, amount="1000")
    [row] = rows(alice, save(alice, line, reading=read(alice, line), food=BUTTER))
    assert (row["status"], row["needed"], row["unit"]) == ("sufficient", ["100", "100"], "g")


def test_two_measures_of_one_kind_are_no_conflict(alice):
    water, chocolate = counted(alice, "Spring water", "1000", "ml"), counted(alice, "Dark chocolate", "1000", food={"id": "food:dark-chocolate", "name": "Dark chocolate"})
    for number, (line, food) in enumerate([("2 cups water (about 480 ml)", water), ("200 g (7 oz) dark chocolate", chocolate)]):
        [row] = rows(alice, save(alice, line, f"r{number}", read(alice, line), food))
        assert row["status"] == "sufficient"


def test_another_measure_counts_once(alice):
    flour = counted(alice, "Fixture flour", "1000")
    line = "1 cup flour (120 g)"
    [row] = rows(alice, save(alice, line, reading=read(alice, line), food=flour))
    assert (row["status"], row["needed"], row["unit"]) == ("sufficient", ["120", "120"], "g")


def test_a_measure_that_disagrees_is_a_conflict(alice):
    flour = {"id": "food:flour", "name": "Wheat flour"}
    fixtures.measurement(alice, flour, convention="us_customary")
    results = {}
    for line in ("1 cup flour (120 g)", "1 cup flour (500 g)"):
        recipe = save(alice, line, line, read(alice, line), flour)
        [choice] = recipe["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"]
        response = alice.post(f"/api/recipes/{recipe['id']}/measurements", json={"context": "level", "units": {choice["id"]: "g"}})
        assert response.status_code == 200, response.text
        [shown] = [each for found in response.json()["lines"].values() for each in found]
        results[line] = shown["resolution"]["status"]
        assert [other["amount"]["value"] for other in choice["equivalents"]] == [line.split("(")[1].split()[0]]
    assert results == {"1 cup flour (120 g)": "exact", "1 cup flour (500 g)": "conflict"}


def test_an_unsaved_line_keeps_its_graph(alice):
    """A line without a saved reading cannot complete a cooking graph, whatever the backup reads in it."""
    document = {"title": "Bread", "ingredients": [{"id": "temp:line", "text": "1 cup flour (120 g)"}],
                "steps": [{"id": "temp:step", "text": "Mix."}], "engineering": {
                    "complete": True, "totals": [{"ingredient_id": "temp:line", "quantity": "1", "unit": "cup"}], "actions": [{
                        "id": "mix", "step_id": "temp:step", "label": "Mix", "inputs": [
                            {"source": "ingredient", "source_id": "temp:line", "quantity": "1"}]}]}}
    response = alice.post("/api/recipes", json={"operation_id": "graph", "document": document})
    assert response.status_code == 422 and "Review the ingredient amount" in response.text
    for module in ("engineering", "conversion", "amount_evidence", "span_resolution"):
        assert "ingredient_backup" not in (BACKEND / f"platform_app/{module}.py").read_text(encoding="utf-8")


def test_a_backup_reading_survives_a_restart_and_a_restore(tmp_path):
    source, target = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    line = "1 cup flour (120 g)"
    with fixtures.installation(source) as instance:
        client = instance.register("alice")
        recipe = save(client, line, reading=read(client, line))
    saved = recipe["document"]["ingredients"][0]["interpretation"]
    assert saved["parser_version"] == READER and saved["requirements"][0]["choices"][0]["equivalents"]
    fixtures.restore_backup(source, target)
    for path in (source, target):
        with fixtures.installation(path) as instance:
            shown = instance.login("alice").get(f"/api/recipes/{recipe['id']}").json()
            assert shown["revision_id"] == recipe["revision_id"]
            assert shown["document"]["ingredients"][0]["interpretation"] == saved
