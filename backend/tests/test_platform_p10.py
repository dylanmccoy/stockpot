"""P10 reviewed interpretations, identity, and HTTP boundaries."""
from fractions import Fraction
import json
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from platform_app.ingredient_benchmark import replay
from platform_app.ingredient_parser import interpret
from platform_app.interchange import export_document, parse_interchange, remap_for_import, validate_for_edit
from platform_app.main import create_app


def test_reviewed_fixture_replay():
    corpus = json.loads((Path(__file__).parent / "fixtures" / "ingredient_p10.json").read_text())
    first = replay(corpus)
    assert first == replay(corpus)
    assert first["rules_correct"] == first["total"], [c for c in first["cases"] if not c["rules_match"]]
    assert first["specialist_correct"] < first["total"]


@pytest.mark.parametrize("wording", ["salt or " * 31 + "pepper", "1 tsp " + "a" * 350,
                                     "1 tsp each " + "salt and " * 31 + "pepper"])
def test_bounded_abstention(wording):
    result = interpret(wording)
    assert result.unresolved
    assert not result.requirements


def test_partial_and_unknown():
    assert interpret("2 cloves garlic, for garnish").unresolved == ["for garnish"]
    assert interpret("Salt to taste").requirements[0].choices[0].amount.kind == "to_taste"
    assert interpret("Oil as needed").requirements[0].choices[0].amount.kind == "as_needed"
    assert interpret("Oil").requirements[0].choices[0].amount.kind == "unspecified"


def test_review_save_roundtrip_and_isolation(tmp_path):
    app = create_app(tmp_path / "p10.sqlite", "fixture")
    with TestClient(app) as client:
        def register(name):
            r = client.post("/api/register", json={"username": name, "password": "password123"},
                            headers={"X-Registration-Code": "fixture"})
            return {"Authorization": "Bearer " + r.json()["token"]}
        auth, other = register("alice"), register("other")
        wording = "100 g butter, divided"
        assert client.post("/api/ingredients/interpret", json={"text": wording}).status_code == 401
        parsed = client.post("/api/ingredients/interpret", headers=auth, json={"text": wording}).json()
        parsed["requirements"][0]["choices"][0]["food"] = "Unsalted butter"
        document = {"title": "Toast", "ingredients": [{"text": wording, "interpretation": parsed}]}
        response = client.post("/api/recipes", headers=auth, json={"operation_id": "create", "document": document})
        assert response.status_code == 201, response.text
        recipe = response.json()
        line = recipe["document"]["ingredients"][0]
        saved = line["interpretation"]
        assert saved["requirements"][0]["id"] and saved["requirements"][0]["choices"][0]["id"]
        assert client.get("/api/recipes/" + recipe["id"], headers=other).status_code == 404
        assert client.post("/api/recipes", headers=auth, json={"operation_id": "create", "document": document}).json() == recipe
        for fmt in ("yaml", "json"):
            portable = export_document(recipe["document"], fmt)
            doc = parse_interchange(fmt, portable)
            normalized, _ = validate_for_edit(doc, recipe["document"])
            assert normalized["ingredients"][0]["interpretation"] == saved
            copied, _ = remap_for_import(doc)
            assert copied["ingredients"][0]["interpretation"]["requirements"][0]["id"] != saved["requirements"][0]["id"]
        exported = client.get(f"/api/recipes/{recipe['id']}/export?format=json", headers=auth).json()["content"]
        unchanged = client.put(f"/api/recipes/{recipe['id']}/interchange", headers=auth, json={
            "operation_id": "unchanged", "format": "json", "content": exported, "base_revision": recipe["revision_id"]})
        assert unchanged.status_code == 200 and unchanged.json()["revision_id"] == recipe["revision_id"]
        copied = client.post(f"/api/recipes/{recipe['id']}/variants", headers=auth, json={
            "operation_id": "fork", "revision_id": recipe["revision_id"], "base_revision": recipe["revision_id"], "title": "Toast variant"})
        assert copied.status_code == 201, copied.text
        assert copied.json()["document"]["ingredients"][0]["interpretation"]["requirements"][0]["id"] != saved["requirements"][0]["id"]
        changed = recipe["document"]
        changed["ingredients"][0]["text"] = "200 g butter"
        changed["ingredients"][0]["interpretation"].pop("source_text", None)
        result = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
            "operation_id": "edit", "base_revision": recipe["revision_id"], "document": changed})
        assert result.status_code == 200
        assert result.json()["document"]["ingredients"][0]["interpretation"]["needs_review"]
        assert client.put("/api/recipes/" + recipe["id"], headers=auth, json={
            "operation_id": "stale", "base_revision": recipe["revision_id"], "document": changed}).status_code == 409
    app.state.engine.dispose()


def test_documented_portable_requirements():
    doc = parse_interchange("yaml", """
version: 1
title: Garlic
ingredients:
  - id: i1
    original: 2 cloves garlic
    requirements:
      - id: r1
        choices:
          - id: c1
            food: Garlic
            amount: {value: 2, unit: clove}
""")
    copied, _ = remap_for_import(doc)
    requirement = copied["ingredients"][0]["interpretation"]["requirements"][0]
    assert requirement["id"] != "r1" and requirement["choices"][0]["id"] != "c1"


def test_typed_backup_restore(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore
    path = tmp_path / "source.sqlite"
    app = create_app(path, "fixture")
    with TestClient(app) as client:
        registered = client.post("/api/register", headers={"X-Registration-Code": "fixture"},
                                 json={"username": "alice", "password": "password123"})
        auth = {"Authorization": "Bearer " + registered.json()["token"]}
        interpretation = client.post("/api/ingredients/interpret", headers=auth, json={"text": "2 cloves garlic"}).json()
        created = client.post("/api/recipes", headers=auth, json={"operation_id": "create",
            "document": {"title": "Soup", "ingredients": [{"text": "2 cloves garlic", "interpretation": interpretation}]}}).json()
    app.state.engine.dispose()
    backup = create_platform_backup(path, tmp_path / "backups")
    restored_path = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored_path)
    restored = create_app(restored_path, "fixture")
    with TestClient(restored) as client:
        login = client.post("/api/login", json={"username": "alice", "password": "password123"})
        auth = {"Authorization": "Bearer " + login.json()["token"]}
        actual = client.get("/api/recipes/" + created["id"], headers=auth).json()
        assert actual["document"]["ingredients"] == created["document"]["ingredients"]
    restored.state.engine.dispose()


@pytest.mark.parametrize("wording", ["pinch of salt to taste", "handful of herbs as needed", "small wineglass of stock"])
def test_preview_is_valid_for_saving(wording):
    from platform_app.ingredient_models import Interpretation
    result = interpret(wording)
    assert Interpretation.model_validate(result.model_dump()) == result


@pytest.mark.parametrize("line,food", [
    ("2 lemons, 1 juiced and 1 cut into wedges", "lemons"),
    ("2 onions, 1 chopped and 1 thinly sliced", "onions"),
    ("4 tbsp butter, 2 tbsp melted and 2 tbsp softened", "butter"),
    ("1 whole chicken, cut into 2 breasts and 2 thighs", "whole chicken"),
    ("1 cup flour, 2 eggs and 1 cup milk", "flour"),
])
def test_preparation_wording_is_not_a_second_food(line, food):
    result = interpret(line)
    assert [[choice.food for choice in requirement.choices] for requirement in result.requirements] == [[food]]
    assert result.unresolved


@pytest.mark.parametrize("line", [
    "2 cups flour and 1/4 cup set aside", "2 cups flour and 1/4 cup reserved", "1 cup oil and 1 for greasing",
    "1 can chickpeas and 1/4 cup liquid reserved", "4 tbsp butter and 2 tbsp at room temperature",
    "2 cups flour and 1/4 cup additional", "2 cups flour and 2 tbsp on the side", "1 lb pasta and 1/4 cup reserved water",
])
def test_a_kept_back_amount_is_not_a_second_food(line):
    assert len(interpret(line).requirements) == 1


@pytest.mark.parametrize("line", [
    "1 cup broth or a splash of wine", "1/4 cup lemon juice or juice of 2 lemons", "1 tsp thyme or a few sprigs rosemary", "1 tbsp butter or a drizzle of olive oil",
    "2 lb potatoes and 1 lb carrots or parsnips", "1 cup white wine or none", "1 cup milk or a little more", "1/2 cup water or thereabouts",
    "1 tsp garlic powder or several cloves garlic", "1 tbsp fresh thyme or dried thyme", "1 tbsp vegetable oil or cooking spray", "1 cup rice per person or quinoa",
    "1 tsp dried thyme or fresh thyme", "1 tsp ground ginger or fresh ginger", "1 tsp garlic powder or garlic",
    "1 cup milk powder or milk", "2 tbsp tomato paste or tomatoes", "1 tbsp fresh ginger or ground ginger",
    "1/4 cup fresh parsley or parsley flakes", "1 cup coffee or instant coffee", "1 lb dried beans or canned beans",
    "1 tbsp minced garlic or granulated garlic", "2 cups chicken broth or chicken base", "1/2 cup sugar or stevia",
])
def test_an_alternative_with_its_own_amount_does_not_take_the_first(line):
    first, second = interpret(line).requirements[0].choices
    assert (first.amount.kind, second.amount.kind) == ("measured", "unspecified")


@pytest.mark.parametrize("line", [
    "1 cup buttermilk or plain yogurt", "1 lb ground beef or turkey", "2 cups chicken stock or vegetable stock",
    "1 cup red or white wine", "1 tsp lemon extract or vanilla extract", "2 tbsp extra virgin olive oil or butter",
])
def test_an_alternative_of_the_same_kind_takes_the_amount(line):
    first, second = interpret(line).requirements[0].choices
    assert first.amount == second.amount and first.amount.kind == "measured"


def amounts(line):
    result = interpret(line)
    assert result.source_text == line
    choices = [choice for requirement in result.requirements for choice in requirement.choices]
    return [(choice.amount.value or f"{choice.amount.min}-{choice.amount.max}", choice.amount.unit, choice.food)
            for choice in choices], result.unresolved


@pytest.mark.parametrize("glyph,value", [
    ("½", "1/2"), ("⅓", "1/3"), ("⅔", "2/3"), ("¼", "1/4"), ("¾", "3/4"), ("⅕", "1/5"), ("⅖", "2/5"), ("⅗", "3/5"), ("⅘", "4/5"),
    ("⅙", "1/6"), ("⅚", "5/6"), ("⅐", "1/7"), ("⅛", "1/8"), ("⅜", "3/8"), ("⅝", "5/8"), ("⅞", "7/8"), ("⅑", "1/9"), ("⅒", "1/10"),
])
def test_every_fraction_character_is_read(glyph, value):
    assert amounts(f"{glyph} cup flour") == ([(value, "cup", "flour")], [])
    assert amounts(f"2{glyph} cups flour") == ([(str(2 + Fraction(value)), "cup", "flour")], [])


@pytest.mark.parametrize("line,value,unit,food", [
    ("1⁄2 cup sugar", "1/2", "cup", "sugar"), ("1 1⁄2 cups flour", "3/2", "cup", "flour"), (".5 cup milk", "1/2", "cup", "milk"),
    ("1 and 1/2 cups milk", "3/2", "cup", "milk"), ("1 & ½ cups milk", "3/2", "cup", "milk"), ("2 and 1⁄2 onions", "5/2", None, "onions"),
    ("about 1 and 1/2 cups milk", "3/2", "cup", "milk"), ("1 and 1/2 to 2 cups milk", "3/2-2", "cup", "milk"),
    ("1‑2 cups flour", "1-2", "cup", "flour"), ("1 −2 cups flour", "1-2", "cup", "flour"), ("⅓ – ⅜ cup oil", "1/3-3/8", "cup", "oil"),
    ("1 fl. oz. rum", "1", "fl oz", "rum"), ("2 Fl. Oz. rum", "2", "fl oz", "rum"),
])
def test_page_wording_of_a_number_is_read_whole(line, value, unit, food):
    result = interpret(line)
    assert amounts(line) == ([(value, unit, food)], [])
    assert type(result).model_validate(result.model_dump()) == result, "It cannot be saved"


def test_a_joined_fraction_stays_apart_from_the_next_food():
    assert amounts("2 eggs and 1 and 1/2 cups flour") == ([("2", None, "eggs"), ("3/2", "cup", "flour")], [])
    assert amounts("500 g flour type 55 and 1/2 tsp salt") == ([("500", "g", "flour type 55 and 1/2 tsp salt")], [])


@pytest.mark.parametrize("line", [
    "1 / 2 cups flour", "11⁄2 cups flour", "1¹⁄₂ cups flour", "1. 2 cups flour", "1‑1/2 cups flour",
    "1 and a half cups milk", "1 and 3/2 cups milk", "1 and 1/2-inch piece ginger", "1 pound and a half of beef",
    "1 cup and a tablespoon flour", "1 cup and 2 tbsp flour", "2 large and 3 small eggs",
    "1 lb 4 oz beef", "2 lbs. 8 oz. pork", "1 kg 200 g beef", "1 lb 4oz beef", "1 lb four ounces beef", "1 cup 2 tbsp flour",
    "1 pint 5 fl. oz. cream", "1 cup - 2 cups flour", "1 cup to 2 cups flour", "3 to 4-pound chicken", "1 to two cups flour",
    "12-ounce bag chips", "12‑ounce bag chips", "2 1/2-inch cinnamon sticks", "3-4-pound chicken", "2% milk", "2 percent milk",
    "2 cups whole or 2% milk",
])
def test_part_of_an_amount_is_never_the_whole(line):
    assert amounts(line) == ([], [line])


@pytest.mark.parametrize("line,value,unit,food", [
    ("1 cup 2% milk", "1", "cup", "2% milk"), ("1 2-inch piece ginger", "1", None, "2-inch piece ginger"),
    ("4 6-oz salmon fillets", "4", None, "6-oz salmon fillets"), ("4 6 oz salmon fillets", "4", None, "6 oz salmon fillets"),
    ("1 14-ounce can beans", "1", "can", "beans"), ("2 (15-ounce) cans beans", "2", "can", "beans"),
    ("2 cans 7-up", "2", "can", "7-up"), ("1 7-up", "1", None, "7-up"),
    ("1 cup 1/2-inch diced carrots", "1", "cup", "1/2-inch diced carrots"), ("1 lb 16/20 shrimp", "1", "lb", "16/20 shrimp"),
    ("6 slices 1 oz cheddar", "6", "slice", "1 oz cheddar"), ("1 dozen 2 oz eggs", "1", "dozen", "2 oz eggs"),
    ("100 g / 3.5 oz chocolate", "100", "g", "/ 3.5 oz chocolate"), ("1 lb 2 t-bone steaks", "1", "lb", "2 t-bone steaks"),
    ("1 lb - 85% lean beef", "1", "lb", "- 85% lean beef"), ("2 lb 3-4 oz fillets", "2", "lb", "3-4 oz fillets"),
    ("1 cup all‑purpose flour", "1", "cup", "all‑purpose flour"), ("2 - 3 cups flour", "2-3", "cup", "flour"),
])
def test_a_size_or_a_name_with_a_number_is_not_part_of_the_amount(line, value, unit, food):
    assert amounts(line) == ([(value, unit, food)], [])


@pytest.mark.parametrize("line,value,unit,food,unresolved", [
    ("1 lb potatoes, peeled and 1/2-inch diced", "1", "lb", "potatoes", ["peeled and 1/2-inch diced"]),
    ("3 sweet potatoes, peeled and 1/2-inch diced", "3", None, "sweet potatoes", ["peeled and 1/2-inch diced"]),
    ("2 onions, halved and 1/4-inch sliced", "2", None, "onions", ["halved and 1/4-inch sliced"]),
    ("1 pound asparagus, trimmed and 2-inch lengths", "1", "lb", "asparagus", ["trimmed and 2-inch lengths"]),
    ("1 lb chicken, trimmed and 6-ounce portions", "1", "lb", "chicken", ["trimmed and 6-ounce portions"]),
    ("2 cups milk, skim and 1% mixed", "2", "cup", "milk", ["skim and 1% mixed"]),
    ("1 cup rice, rinsed and 1 lb 4 oz beef", "1", "cup", "rice", ["rinsed and 1 lb 4 oz beef"]),
    ("1 cup mix of whole and 2% milk", "1", "cup", "mix of whole and 2% milk", []),
    ("8 oz equal parts whole and 2% milk", "8", "oz", "equal parts whole and 2% milk", []),
    ("1 lb potatoes peeled and 1/2-inch diced", "1", "lb", "potatoes peeled and 1/2-inch diced", []),
    ("1 lb beef trimmed and 1 to 2-inch cubes", "1", "lb", "beef trimmed and 1 to 2-inch cubes", []),
])
def test_a_size_in_the_preparation_keeps_the_amount(line, value, unit, food, unresolved):
    assert amounts(line) == ([(value, unit, food)], unresolved)


@pytest.mark.parametrize("line", [
    "1 cup rice and 1 lb 4 oz beef", "1 lb beef and 1 / 2 cup water",
])
def test_a_second_ingredient_with_a_misread_amount_leaves_the_line_unread(line):
    assert amounts(line) == ([], [line])


@pytest.mark.parametrize("number", ["4 ⅜", "4 ½", "4⅜", "4 3/8", "1 and 1/2", "1 and ⅜", "2"])
@pytest.mark.parametrize("length", [" inch steaks", "-inch steaks", " inches thick steaks", '" thick steaks', "” thick steaks", "″ steaks",
                                    " in steaks", " in. steaks", "in steaks", " cm steaks", "-mm steaks"])
def test_a_length_is_never_an_amount(number, length):
    assert amounts(number + length) == ([], [number + length])


@pytest.mark.parametrize("line,value,unit,food", [
    ('2 "Granny Smith" apples', "2", None, '"Granny Smith" apples'), ("1 ½ cups peaches in syrup", "3/2", "cup", "peaches in syrup"),
    ("4 6 inch tortillas", "4", None, "6 inch tortillas"), ('2 9" pie crusts', "2", None, '9" pie crusts'),
    ("2 cups 1 inch pieces rhubarb", "2", "cup", "1 inch pieces rhubarb"), ("2 infused oils", "2", None, "infused oils"),
])
def test_a_length_inside_the_food_keeps_the_amount(line, value, unit, food):
    assert amounts(line) == ([(value, unit, food)], [])


@pytest.mark.parametrize("line,value,unit,food", [
    ("2 lb 1-lb lobsters", "2", "lb", "1-lb lobsters"), ("12 oz 1-oz slices", "12", "oz", "1-oz slices"),
    ("1 lb 3-lb chicken", "1", "lb", "3-lb chicken"), ("1 cup one pound cake", "1", "cup", "one pound cake"),
    ("2 cups 4 g carb tortilla", "2", "cup", "4 g carb tortilla"), ("1 cup 8 oz cream cheese", "1", "cup", "8 oz cream cheese"),
    ("200 g 7 oz butter", "200", "g", "7 oz butter"), ("1 cup 240 ml milk", "1", "cup", "240 ml milk"),
    ("1 cup – 240 ml milk", "1", "cup", "– 240 ml milk"), ("1 .25-ounce package yeast", "1", None, ".25-ounce package yeast"),
])
def test_a_second_measure_that_cannot_be_the_rest_of_the_first_keeps_the_amount(line, value, unit, food):
    assert amounts(line) == ([(value, unit, food)], [])


@pytest.mark.parametrize("line", ["1 cup 2 tablespoons flour", "1 lb 6-oz fillets", "2 cups - 3 cups flour", "1 gallon 2 quarts stock"])
def test_a_second_measure_that_may_be_the_rest_of_the_first_leaves_the_line_unread(line):
    assert amounts(line) == ([], [line])


@pytest.mark.parametrize("dash", ["-", "–", "—", "‐", "‑", "‒", "−", " - ", " – "])
def test_a_number_of_containers_is_not_the_start_of_a_range(dash):
    for line in (f"2{dash}15 oz cans beans", f"1{dash}14.5 ounce can tomatoes", f"1{dash}750 ml bottle wine"):
        assert amounts(line) == ([], [line])
    assert amounts(f"10{dash}12 oz bag spinach") == ([("10-12", "oz", "bag spinach")], [])
    assert amounts(f"2{dash}3 cans beans") == ([("2-3", "can", "beans")], [])
