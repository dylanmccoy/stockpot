"""Conventional presentation preserves source values and recipe revisions."""
from fractions import Fraction as F

from fastapi.testclient import TestClient
import pytest

from platform_app.ingredient_models import Amount
from platform_app.main import create_app
from platform_app.measurements import (
    Presentation, convert_amount, present, present_temperature, scale_factor,
    Temperature,
)
from platform_app.units import sum_amounts, unit_info
from platform_app.interchange import export_document, parse_interchange, remap_for_import
from tests.platform_fixtures import as_saved, recipe_of


def measured(value=None, unit=None, **kwargs):
    return Amount(value=value, unit=unit, **kwargs).model_dump()


def test_regional_definitions_and_mass_volume_separation():
    assert unit_info("cup", "us_customary")[2] == F("236.5882365")
    assert unit_info("cup", "metric")[2] == 250
    assert unit_info("tbsp", "us_customary")[2] != unit_info("tbsp", "metric")[2]
    assert unit_info("tbsp", "uk")[2] != unit_info("tbsp", "metric")[2]
    assert unit_info("oz", "us_customary")[1] == "mass"
    assert unit_info("fl oz", "us_customary")[1] == "volume"
    with pytest.raises(ValueError):
        convert_amount(measured("1", "oz"), "us_customary", "metric", target="ml")
    opaque = convert_amount(measured("1", "small wineglass"), "us_customary", "metric", F(2))
    assert opaque == {"text": "2 small wineglass", "units": [], "estimated": False}


def test_exact_scaling_ranges_sums_and_temperature():
    assert convert_amount(measured("1/3", "cup"), "us_customary", "original", F(2))["text"] == "2/3 cup"
    r = convert_amount(measured(unit="clove", min="2", max="3"), "metric", "metric", F(2))
    assert r["text"] == "4–6 clove"
    total = sum_amounts([Amount(value="1", unit="cup"), Amount(value="2", unit="tbsp")], "us_customary", "ml")
    assert F(total["min"]) == F("236.5882365") + 2 * F("14.78676478125")
    with pytest.raises(ValueError):
        sum_amounts([Amount(value="1", unit="g"), Amount(value="1", unit="cup")], "metric", "g")
    assert present_temperature(Temperature.model_validate({"value": "350", "from": "F", "to": "C"}))["text"] == "176.6667 °C"
    assert present_temperature(Temperature.model_validate({"value": "0", "from": "C", "to": "F"}))["text"] == "32 °F"
    for bad in ("0", "-1", "1e9999999999", "1/0", "1001"):
        with pytest.raises(ValueError):
            scale_factor(bad)


def test_presentation_switches_do_not_mutate():
    doc = {"convention": "metric", "ingredients": [{"id": "i", "text": "1 cup milk",
           "interpretation": {"requirements": [{"choices": [{"id": "c", "food": "Milk", "amount": measured("1", "cup")}]}]}}]}
    original = present(doc, Presentation())
    metric = present(doc, Presentation(mode="metric"))
    us = present(doc, Presentation(mode="us"))
    assert original["lines"]["i"][0]["text"] == "1 cup"
    assert metric["lines"]["i"][0]["text"] == "250 ml"
    assert us["lines"]["i"][0]["estimated"]
    assert present(doc, Presentation()) == original
    assert present(doc, Presentation(override="us_customary", mode="metric"))["basis"] == "override"
    assert doc["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0]["amount"]["value"] == "1"


def test_authenticated_read_only_conversion_and_portable_convention(tmp_path):
    app = create_app(tmp_path / "measurements.sqlite", "fixture")
    with TestClient(app) as client:
        def register(name):
            r = client.post("/api/register", json={"username": name, "password": "password123"},
                            headers={"X-Registration-Code": "fixture"})
            return {"Authorization": "Bearer " + r.json()["token"]}
        auth, other = register("alice"), register("other")
        parsed = client.post("/api/ingredients/interpret", headers=auth, json={"text": "1 cup milk"}).json()
        r = client.post("/api/recipes", headers=auth, json={"operation_id": "create",
            "document": {"title": "Milk", "convention": "metric",
                         "ingredients": [{"text": "1 cup milk", "interpretation": parsed}],
                         "steps": [{"text": "Bake at 350 °F"}]}})
        assert r.status_code == 201, r.text
        recipe = r.json()
        url = "/api/recipes/" + recipe["id"] + "/measurements"
        assert client.post(url, json={}).status_code == 401
        assert client.post(url, headers=other, json={}).status_code == 404
        for mode in ("metric", "us", "personal", "original"):
            result = client.post(url, headers=auth, json={"mode": mode, "scale": "2"})
            assert result.status_code == 200
            assert result.json()["basis"] == "source"
        assert client.post("/api/preferences/display", headers=auth, json={
            "operation_id": "personal", "mode": "metric"}).status_code == 200
        personal = client.post(url, headers=auth, json={"mode": "personal"}).json()
        assert personal["lines"][recipe["document"]["ingredients"][0]["id"]][0]["text"] == "250 ml"
        assert client.post(url, headers=auth, json={"scale": "1/0"}).status_code == 422
        assert as_saved(client.get("/api/recipes/" + recipe["id"], headers=auth).json()) == recipe_of(recipe)
        for fmt in ("yaml", "json"):
            document = parse_interchange(fmt, export_document(recipe["document"], fmt))
            imported, _ = remap_for_import(document)
            assert imported["convention"] == "metric"
            assert imported["steps"][0]["text"] == "Bake at 350 °F"
    app.state.engine.dispose()


def test_personal_display_is_scoped_and_retry_safe(tmp_path):
    app = create_app(tmp_path / "preferences.sqlite", "fixture")
    with TestClient(app) as client:
        def register(name):
            r = client.post("/api/register", json={"username": name, "password": "password123"},
                            headers={"X-Registration-Code": "fixture"})
            return {"Authorization": "Bearer " + r.json()["token"]}
        alice, other = register("alice"), register("other")
        url = "/api/preferences/display"
        payload = {"operation_id": "remember", "mode": "metric"}
        assert client.get(url).status_code == 401
        assert client.get(url, headers=alice).json() == {"mode": "original"}
        assert client.post(url, headers=alice, json=payload).json() == {"mode": "metric"}
        assert client.post(url, headers=alice, json=payload).json() == {"mode": "metric"}
        assert client.post(url, headers=alice, json={**payload, "mode": "us"}).status_code == 409
        assert client.get(url, headers=alice).json() == {"mode": "metric"}
        assert client.get(url, headers=other).json() == {"mode": "original"}
        with app.state.engine.connect() as conn:
            assert conn.exec_driver_sql("""SELECT count(*) FROM observations
                WHERE json_extract(envelope, '$.action') = 'display.personal_units'""").scalar_one() == 1
    app.state.engine.dispose()
