"""A saved measurement or unit counts for its food state, however that is spelled."""
import pytest

from platform_app.measurement_evidence import resolve
from tests.platform_fixtures import food, measurement, platform, recipe

SPELLINGS = ["sifted", "sifted ", "Sifted"]


def shown(client, flour, **asked):
    """How a recipe for 1 cup of sifted flour reads."""
    made = recipe(client, "flour", {"title": "Bread", "convention": "metric", "ingredients": [
        {"text": "1 cup sifted flour", "interpretation": {"requirements": [{"choices": [
            {"food": flour["name"], "food_id": flour["id"], "amount": {"value": "1", "unit": "cup"}, "state": "sifted"}]}]}}]})
    choice = made["document"]["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["id"]
    if asked.pop("grams", False):
        asked["units"] = {choice: "g"}
    lines = client.post(f"/api/recipes/{made['id']}/measurements", json={"context": "level", **asked}).json()["lines"]
    return [line["text"] for each in lines.values() for line in each]


def account(client, flour, unit, state, key):
    response = client.post("/api/measurements/accounting", json={"operation_id": key, "food": flour["name"], "food_id": flour["id"],
                                                                 "state": state, "basis": "consumption", "unit": unit})
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("spelled", SPELLINGS)
def test_a_measurement_counts_for_its_state(platform, spelled):
    client = platform.register()
    flour = food(client)
    measurement(client, flour, state=spelled)
    assert shown(client, flour, grams=True) == ["120 g"]


@pytest.mark.parametrize("spelled, grams", [(("Sifted", "sifted"), "125"), (("sifted", "Sifted"), "120")])
def test_the_spelling_of_the_recipe_goes_before_another(platform, spelled, grams):
    client = platform.register()
    flour = food(client)
    for state, amount in zip(spelled, ("120", "125")):
        measurement(client, flour, state, state=state, to_amount={"value": amount, "unit": "g"})
    assert shown(client, flour, grams=True) == [grams + " g"]


def test_a_line_that_gives_no_ratio_leaves_the_other_spelling(platform):
    """As in “1 to 2 cups sifted flour (240 g)”."""
    line = {"state": "sifted", "from_amount": {"min": "1", "max": "2", "unit": "cup"}, "to_amount": {"value": "240", "unit": "g"}}
    saved = {"state": "Sifted", "from_amount": {"value": "1", "unit": "cup"}, "to_amount": {"value": "120", "unit": "g"}}
    cup = {"value": "1", "unit": "cup"}
    alone, both = (resolve(cup, "g", "metric", evidence, state="sifted") for evidence in ([saved], [line, saved]))
    assert alone["status"] == both["status"] == "exact" and alone["amount"] == both["amount"]


def test_a_measurement_of_another_state_does_not_count(platform):
    client = platform.register()
    flour = food(client)
    measurement(client, flour, state="packed")
    assert shown(client, flour, grams=True) != ["120 g"]


@pytest.mark.parametrize("spelled", SPELLINGS)
def test_a_preferred_unit_counts_for_its_state(platform, spelled):
    client = platform.register()
    flour = food(client)
    account(client, flour, "ml", spelled, "ml")
    assert shown(client, flour, accounting=True) == ["250 ml"]


def test_the_last_preferred_unit_counts_however_it_is_spelled(platform):
    client = platform.register()
    flour = food(client)
    account(client, flour, "l", "sifted", "first")
    account(client, flour, "ml", "Sifted ", "second")
    assert shown(client, flour, accounting=True) == ["250 ml"]
