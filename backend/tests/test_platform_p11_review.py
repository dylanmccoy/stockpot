from fractions import Fraction
import sqlite3

from fastapi.testclient import TestClient
import pytest

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.ingredient_models import Amount
from platform_app.ingredient_parser import interpret
from platform_app.main import create_app
from platform_app.measurements import Presentation, present


@pytest.mark.parametrize("text,unit", [
    ("2 liters milk", "l"), ("5 milligrams salt", "mg"), ("1 pint milk", "pint"),
    ("2 quarts water", "quart"), ("1 US cup milk", "us cup"),
    ("1 UK fluid ounces water", "uk fluid ounces"), ("1 fluid ounce oil", "fluid ounce"),
])
def test_conventional_parser_units(text, unit):
    parsed = interpret(text)
    choice = parsed.requirements[0].choices[0]
    assert choice.amount.unit == unit
    assert not parsed.unresolved


def test_sums_size_and_incompatible_terms():
    parsed = interpret("1 cup + 2 tbsp milk")
    amount = parsed.requirements[0].choices[0].amount
    assert [t.unit for t in amount.sum] == ["cup", "tbsp"]
    doc = {"convention": "metric", "ingredients": [{"id": "i", "text": "1 cup + 2 tbsp milk",
        "interpretation": {"requirements": [{"id": "r", "choices": [{"id": "c", "food": "milk", "amount": amount.model_dump()}]}]}}]}
    original = present(doc, Presentation())
    assert original["lines"]["i"][0]["text"] == "1 cup + 2 tbsp"
    assert present(doc, Presentation(mode="metric", scale="2"))["lines"]["i"][0]["text"] == "560 ml"
    assert present(doc, Presentation(mode="metric", units={"c": "ml"}))["lines"]["i"][0]["text"] == "280 ml"
    with pytest.raises(ValueError):
        Amount(sum=[Amount(value="1", unit="g"), Amount(value="2", unit="cup")])
    assert interpret("1 cup + 2 g milk").unresolved
    choice = interpret("1 small wineglass of wine").requirements[0].choices[0]
    assert choice.size == "small" and choice.amount.unit == "wineglass"
    doc["ingredients"][0]["text"] = "1 small wineglass of wine"
    doc["ingredients"][0]["interpretation"]["requirements"][0]["choices"][0] = {
        **choice.model_dump(), "id": "c"}
    assert present(doc, Presentation(mode="metric"))["lines"]["i"][0]["text"] == "1 small wineglass"


def test_sum_roundtrip_and_stale_revision(tmp_path):
    app = create_app(tmp_path / "p11.sqlite", "fixture")
    with TestClient(app) as client:
        registration = client.post("/api/register", json={"username": "alice", "password": "password123"},
            headers={"X-Registration-Code": "fixture"})
        auth = {"Authorization": "Bearer " + registration.json()["token"]}
        parsed = client.post("/api/ingredients/interpret", headers=auth, json={"text": "1 cup + 2 tbsp milk"}).json()
        created = client.post("/api/recipes", headers=auth, json={"operation_id": "create",
            "document": {"title": "Milk", "convention": "metric", "ingredients": [
                {"text": "1 cup + 2 tbsp milk", "interpretation": parsed}]}})
        assert created.status_code == 201, created.text
        recipe = created.json()
        for fmt in ("yaml", "json"):
            exported = client.get("/api/recipes/" + recipe["id"] + "/export?format=" + fmt, headers=auth).json()
            preview = client.post("/api/interchange/preview", headers=auth, json={"format": fmt, "content": exported["content"]})
            assert preview.status_code == 200, preview.text
            assert preview.json()["valid"]
        document = recipe["document"]
        document["title"] = "New milk"
        updated = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
            "operation_id": "edit", "base_revision": recipe["revision_id"], "document": document})
        assert updated.status_code == 200, updated.text
        stale = client.post("/api/recipes/" + recipe["id"] + "/measurements", headers=auth,
            json={"mode": "metric", "base_revision": recipe["revision_id"]})
        assert stale.status_code == 409
        fresh = client.post("/api/recipes/" + recipe["id"] + "/measurements", headers=auth,
            json={"mode": "metric", "base_revision": updated.json()["revision_id"]})
        assert fresh.status_code == 200
        assert next(iter(fresh.json()["lines"].values()))[0]["text"] == "280 ml"
    app.state.engine.dispose()


def test_last_display_mode_survives_restore(tmp_path):
    db = tmp_path / "platform.sqlite"
    app = create_app(db, "fixture")
    with TestClient(app) as client:
        response = client.post("/api/register", headers={"X-Registration-Code": "fixture"},
                               json={"username": "alice", "password": "password123"})
        auth = {"Authorization": "Bearer " + response.json()["token"]}
        for mode in ("metric", "us"):
            saved = client.post("/api/preferences/display", headers=auth, json={"operation_id": mode, "mode": mode})
            assert saved.status_code == 200, saved.text
    app.state.engine.dispose()
    backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    with sqlite3.connect(restored) as c:
        assert c.execute("SELECT mode FROM personal_display_preferences").fetchall() == [("us",)]


@pytest.mark.parametrize("wording", ["1 cup plus 2 tbsp milk", "1 cup+2 tbsp milk"])
def test_sum_wording_and_original_unit_tokens(wording):
    choice = interpret(wording).requirements[0].choices[0]
    assert choice.food == "milk"
    assert [a.unit for a in choice.amount.sum] == ["cup", "tbsp"]
    choice = interpret("2 tablespoons milk").requirements[0].choices[0]
    assert choice.amount.unit == "tbsp" and choice.amount.source_unit == "tablespoons"
    from platform_app.measurements import convert_amount
    assert convert_amount(choice.amount.model_dump(), "metric", "original")["text"] == "2 tablespoons"
    with pytest.raises(ValueError):
        Amount(value="1", unit="cup", source_unit="US cup")
    with pytest.raises(ValueError):
        Amount(value="1", unit="g", source_unit="tablespoons")


def test_parent_sum_approximation():
    from platform_app.measurements import convert_amount
    from platform_app.units import sum_amounts
    amount = Amount(sum=[Amount(value="1", unit="cup"), Amount(value="2", unit="tbsp")], approximate=True)
    assert convert_amount(amount.model_dump(), "metric", "metric")["estimated"]
    assert sum_amounts([amount], "metric", "ml")["estimated"]


def test_portable_substitution_cannot_bypass_factor_with_sums(tmp_path):
    app = create_app(tmp_path / "substitution.sqlite", "fixture")
    with TestClient(app) as client:
        r = client.post("/api/register", json={"username": "alice", "password": "password123"},
            headers={"X-Registration-Code": "fixture"})
        auth = {"Authorization": "Bearer " + r.json()["token"]}
        summed = {"sum": [{"value": "1", "unit": "cup"}, {"value": "2", "unit": "tbsp"}]}
        choice = {"food": "Milk", "amount": summed, "substitution": {
            "requested_food": "Water", "requested_amount": summed, "quantity_factor": "9"}}
        result = client.post("/api/recipes", headers=auth, json={"operation_id": "create",
            "document": {"title": "Bad substitution", "ingredients": [{"text": "Milk",
                "interpretation": {"requirements": [{"choices": [choice]}]}}]}})
        assert result.status_code == 422, result.text
    app.state.engine.dispose()
