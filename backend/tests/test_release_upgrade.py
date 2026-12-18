"""Release acceptance for a populated pre-engineering household database.

The SQL fixture was generated from commit 720c4cd using the old app's HTTP
registration, recipe, inventory, grocery and cook endpoints. Its session tokens
were removed. The synthetic login is legacy-test / correct horse battery.
"""
import sqlite3
from contextlib import closing
from pathlib import Path

from fastapi.testclient import TestClient

from app.backup import create_backup
from app.config import Settings
from app.database import make_engine
from app.main import create_app
from app.restore import recover_snapshot


def _verify_household(db_path: Path, *, create_meal: bool = False) -> None:
    settings = Settings(database_url=f"sqlite:///{db_path}", allow_registration=False)
    engine = make_engine(settings.database_url)
    try:
        with TestClient(create_app(settings, engine)) as client:
            login = client.post("/api/auth/login", json={
                "username": "legacy-test", "password": "correct horse battery",
            })
            assert login.status_code == 200, login.text
            client.headers["Authorization"] = "Bearer " + login.json()["token"]
            recipes = client.get("/api/recipes")
            assert recipes.status_code == 200, recipes.text
            pancake = next(r for r in recipes.json() if r["title"] == "Legacy pancakes")
            assert pancake["servings"] == 2
            assert pancake["ingredients"][0]["item"] == "Flour"
            assert pancake["ingredients"][0]["quantity"] == 200
            inventory = client.get("/api/inventory")
            assert inventory.status_code == 200
            assert any(r["item"] == "Flour" and r["quantity_base"] == 800 for r in inventory.json())
            groceries = client.get("/api/grocery")
            assert groceries.status_code == 200
            grocery = next(r for r in groceries.json() if 1 in r["source_recipe_ids"])
            assert any(
                row["item"] == "Butter" and row["quantity"] == 250
                and row["unit"] == "g" and row["checked"]
                for row in grocery["items"]
            )
            history = client.get("/api/cook-logs")
            assert history.status_code == 200
            audit = next(r for r in history.json()["items"] if r["deducted"])
            assert audit["recipe_title"] == "Legacy pancakes"
            assert audit["deductions"][0]["deducted"] == 200
            assert audit["deductions"][0]["after"] == 800
            if create_meal:
                created = client.post("/api/meals", json={
                    "name": "Saved breakfast",
                    "dishes": [{"recipe_id": pancake["id"], "recipe_created_at": pancake["created_at"],
                                "portions": 4}],
                })
                assert created.status_code == 201, created.text
            meals = client.get("/api/meals")
            assert meals.status_code == 200, meals.text
            meal = next(r for r in meals.json() if r["name"] == "Saved breakfast")
            assert meal["dishes"][0]["recipe_id"] == pancake["id"]
            assert meal["dishes"][0]["portions"] == 4
    finally:
        engine.dispose()


def test_upgrade_restart_backup_and_restore_populated_legacy_household(tmp_path: Path) -> None:
    db = tmp_path / "household.db"
    fixture = Path(__file__).parent / "fixtures" / "pre_engineering_household.sql"
    with closing(sqlite3.connect(db)) as connection:
        connection.executescript(fixture.read_text(encoding="utf-8"))
    # Opening the new app creates the additive tables against the old schema.
    _verify_household(db, create_meal=True)
    _verify_household(db)  # A fresh app and connection simulate a restart.
    snapshot = create_backup(db, tmp_path / "backups")
    restored = tmp_path / "restored.db"
    recover_snapshot(snapshot, restored)
    _verify_household(restored)
