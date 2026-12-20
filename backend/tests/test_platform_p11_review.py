from fractions import Fraction
import json
import sqlite3

from fastapi.testclient import TestClient
import pytest

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.database import BASELINE, MIGRATION_2, MIGRATION_3, MIGRATION_4, open_database
from platform_app.catalog_schema import MIGRATION_5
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
            json={"mode": "metric", "revision_id": recipe["revision_id"]})
        assert stale.status_code == 409
        fresh = client.post("/api/recipes/" + recipe["id"] + "/measurements", headers=auth,
            json={"mode": "metric", "revision_id": updated.json()["revision_id"]})
        assert fresh.status_code == 200
        assert next(iter(fresh.json()["lines"].values()))[0]["text"] == "280 ml"
    app.state.engine.dispose()


def test_v5_preference_migration_and_backup(tmp_path):
    db = tmp_path / "v5.sqlite"
    with sqlite3.connect(db) as c:
        for sql in (*BASELINE, *MIGRATION_2, *MIGRATION_3, *MIGRATION_4, *MIGRATION_5):
            c.execute(sql)
        c.execute("INSERT INTO households VALUES ('h')")
        c.execute("INSERT INTO users VALUES ('u','h','alice','hash')")
        for i, mode in enumerate(("metric", "us")):
            envelope = json.dumps({"action": "display.personal_units", "result": mode})
            c.execute("INSERT INTO observations VALUES (?,?,?,?,?,?)", (str(i), "h", "u", str(i), "display", envelope))
    engine = open_database(db)
    with engine.connect() as c:
        assert c.exec_driver_sql("SELECT mode FROM personal_display_preferences WHERE user_id='u'").scalar_one() == "us"
        assert c.exec_driver_sql("SELECT version FROM platform_version").scalar_one() == 15
    engine.dispose()
    backup = create_platform_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    assert stage_restore(backup["manifest_path"], restored)["platform_db_version"] == 15
    with sqlite3.connect(restored) as c:
        assert c.execute("SELECT mode FROM personal_display_preferences").fetchone()[0] == "us"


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
    from platform_app.measurements import convert_amount, sum_amounts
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
