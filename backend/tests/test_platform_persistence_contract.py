"""Restart, restore and purge, checked against every table the schema defines.

One file holds the effects of every retryable write, each in its own household. A new table
that no write fills fails here, so its restart, restore and purge cannot go untested.
"""
from contextlib import closing
import shutil
import sqlite3

import pytest

from platform_app import database
from tests import platform_fixtures as fixtures
from tests.food_references import FOOD_ID, INDIRECT, NO_FOOD_ID, named
from tests.household import built_once
from tests.test_platform_p07 import Remote
from tests.test_platform_write_contract import PROVIDER, SAMPLES, Kitchen, waiting_update
from tests.platform_fixtures import purge_preview

# Tables these writes leave empty, with the reason or the suite that proves them.
UNFILLED = {
    "purge_authorizations": "holds a row only inside the purge transaction",
    "owned_job_grants": "filled by the worker's owners, covered by P22A1a",
    "import_stage_grants": "needs a used-up import limit, covered by P07B",
    "learning_invalidations": "filled when learning evidence is deleted, covered by P25",
}


def dump(path):
    """Every row of every table, without the helper tables of a full-text table, which it fills by itself."""
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as db:
        names = [name for name, in db.execute(
            "SELECT name FROM pragma_table_list WHERE schema='main' AND type<>'shadow' AND name NOT GLOB 'sqlite_*'")]
        return {name: sorted(map(repr, db.execute(f'SELECT * FROM "{name}"'))) for name in names}


def columns(path):
    """Every `table.column`, with its type and the table it references, if any."""
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as db:
        return {f"{table}.{name}": (kind, target) for table, name, kind, target in db.execute("""
            SELECT t.name, c.name, c.type, k."table" FROM pragma_table_list t JOIN pragma_table_info(t.name) c
            LEFT JOIN pragma_foreign_key_list(t.name) k ON k."from" = c.name
            WHERE t.schema = 'main' AND t.type <> 'shadow' AND t.name NOT GLOB 'sqlite_*'""")}


def holders(path, table):
    """Every column with the ID of a row of `table` somewhere in its text."""
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as db:
        wanted = {identity for identity, in db.execute(f'SELECT id FROM "{table}"')}
        assert wanted, table
        found = set()
        for place in columns(path):
            owner, column = place.split(".")
            text = "\n".join(str(value) for value, in db.execute(f'SELECT "{column}" FROM "{owner}"'))
            if any(identity in text for identity in wanted):
                found.add(place)
        return found


@pytest.fixture(scope="session")
def full(tmp_path_factory):
    """A file with the rows of every sample, and who made them. One for the whole run, so copy it to change it."""
    folder, tokens = built_once(tmp_path_factory, "full", fill_it)
    return folder / "platform.sqlite", tokens


def fill_it(folder):
    path, tokens = folder / "platform.sqlite", []
    with pytest.MonkeyPatch.context() as patch, fixtures.installation(
            path, PROVIDER, updates_folder=waiting_update(path.parent)) as instance:
        instance.app.state.import_links.threads.size = 0  # The file has to stay as the samples left it.
        for number, (route, build) in enumerate(SAMPLES.items()):
            remote = Remote()
            patch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
            client = instance.register(f"cook-{number}")
            tokens.append(client.headers["Authorization"])
            values, body, _ = build(Kitchen(client, remote))
            method, url = route.split(" ")
            response = client.request(method, url.format(**values), json={"operation_id": "key", **body})
            assert response.is_success, (route, response.text)
        # A drawing leaves the columns of a photo empty, and an upload is no sample.
        client = instance.register("photographer")
        tokens.append(client.headers["Authorization"])
        Kitchen(client, None).photo(fixtures.recipe(client))
    return tokens


def test_every_table_is_filled_or_explained(full):
    path, _ = full
    assert {name for name, rows in dump(path).items() if not rows} == UNFILLED.keys()


def test_restart_and_restore_keep_every_row(full, tmp_path):
    source, _ = full
    path, restored = tmp_path / "live" / "platform.sqlite", tmp_path / "restored.sqlite"
    path.parent.mkdir()
    shutil.copy(source, path)
    before = dump(path)
    with fixtures.installation(path, PROVIDER) as instance:
        assert instance.client().get("/api/recipes").status_code == 401
    assert dump(path) == before
    fixtures.restore_backup(path, restored)
    closed = sorted(row.replace("'open'", "'cancelled'") for row in before["join_codes"])
    assert closed != before["join_codes"]
    assert dump(restored) == {**before, "sessions": [], "join_codes": closed}, (
        "A restore signs everyone out, cancels open join codes and changes nothing else")


def test_purge_removes_or_refuses_every_recipe(full, tmp_path):
    """A table that references recipes must block a purge or be cleared by it.

    One that `history.dependencies` does not know about raises a foreign key error here.
    """
    source, tokens = full
    path = tmp_path / "platform.sqlite"
    shutil.copy(source, path)
    outcomes = set()
    with fixtures.installation(path, PROVIDER) as instance:
        client = instance.client()
        for token in tokens:
            client.headers["Authorization"] = token
            for recipe in client.get("/api/recipes?include_archived=true").json()["recipes"]:
                url, head = f"/api/recipes/{recipe['id']}", recipe["revision_id"]
                if not recipe.get("archived"):
                    archived = client.post(url + "/archive", json={"operation_id": "a" + recipe["id"], "base_revision": head})
                    assert archived.status_code == 200, archived.text
                seen = purge_preview(client, url)
                purged = client.post(url + "/purge", json={"operation_id": "p" + recipe["id"], "base_revision": head,
                                                           "preview_digest": seen["preview_digest"]})
                assert purged.status_code in (200, 409), purged.text
                assert client.get(url).status_code == (404 if purged.status_code == 200 else 200)
                outcomes.add(purged.status_code)
    assert outcomes == {200, 409}
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []


def test_every_text_column_is_classified(tmp_path):
    """A new column fails here until someone has read what is written to it."""
    path = tmp_path / "platform.sqlite"
    database.open_database(path).dispose()
    can_hold_a_food = {place for place, (kind, target) in columns(path).items()
                       if kind not in ("INTEGER", "REAL") and target in (None, "foods")}
    listed = named(FOOD_ID) + named(NO_FOOD_ID)
    assert len(listed) == len(set(listed)), "A column is listed twice"
    assert set(listed) == can_hold_a_food, "Classify new columns in tests/food_references.py, and remove old ones"


def test_no_food_reference_is_unlisted(full):
    """What the writes really stored agrees with the lists."""
    path, _ = full
    listed = set(named(FOOD_ID))
    found = holders(path, "foods")
    assert found - listed == set()
    assert {"stock_balances.food_id", "revisions.document", "cook_sessions.snapshot", "meal_cook_records.result",
            "grocery_meals.needs", "observations.event_key"} <= found, "The scan must be able to see a reference"
    for table, places in INDIRECT.items():
        assert holders(path, table) - places == set(), table


def test_what_belongs_to_a_food_is_listed_wherever_it_is_kept(tmp_path):
    """One recipe that uses a relationship and measured evidence, taken through every feature that copies it."""
    flour = "food:all-purpose-flour"
    choice = {"food": "All-purpose flour", "food_id": flour, "amount": {"value": "1", "unit": "cup"},
              "satisfaction": {"requested_food": "Wheat flour", "relation_id": "relation:all-purpose-flour"}}
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path, PROVIDER) as instance:
        client = instance.register()
        kitchen = Kitchen(client, Remote())
        first = fixtures.measurement(client, {"id": flour, "name": "All-purpose flour"})
        fixtures.measurement(client, {"id": flour, "name": "All-purpose flour"}, "again", supersedes=first["id"])
        counted = fixtures.stock(client, flour, "90", operation="counted")
        kitchen.send("POST", "/api/stock/change", {"food_id": flour, "action": "reverse", "reverse_id": counted["id"],
                                                   "version": 1, "reason": "Miscounted"})
        fixtures.stock(client, flour, "1000", version=2)
        recipe = kitchen.send("POST", "/api/recipes", {"document": {
            "title": "Bread", "convention": "metric", "steps": [{"text": "Mix."}], "ingredients": [
                {"text": "1 cup flour", "interpretation": {"requirements": [{"choices": [choice]}]}}]}})
        url = f"/api/recipes/{recipe['id']}"
        kitchen.send("POST", url + "/engineering-conversions",
                     {"base_revision": recipe["revision_id"], "document": recipe["document"]})
        selections = client.get(url + "/cooking-plan").json()["selections"]
        for selection in selections.values():
            selection["measurement_context"] = "level"
        plan = {"base_revision": recipe["revision_id"], "scale": "1", "checked": [], "component_choices": [],
                "selections": selections}
        saved = kitchen.send("PUT", url + "/cooking-plan", {**plan, "version": 0})
        shown = client.get(url + "/cooking-plan").json()["stock_check"]["rows"]
        choices = {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in shown}
        reviews = [kitchen.send("POST", url + "/cook-reviews", {
            "version": saved["version"], "base_revision": recipe["revision_id"], "choices": choices}) for _ in range(2)]
        kitchen.send("POST", "/api/cook-records", {"review_id": reviews[0]["id"]})
        for number in range(2):
            session = fixtures.cook_session(client, [
                fixtures.dish_of(recipe, id="dish", selections=selections)], f"cook-{number}")
            review = kitchen.send("POST", f"/api/cook-sessions/{session['id']}/cook-reviews", {"version": 1})
        kitchen.send("POST", f"/api/cook-sessions/{session['id']}/complete", {
            "version": 1, "review_id": review["id"], "deduct": True, "edits": []})
        larger = kitchen.send("PUT", url + "/cooking-plan", {**plan, "version": saved["version"], "scale": "50"})
        kitchen.send("POST", url + "/cooking-plan/groceries", {"version": larger["version"]})
    copied = {
        "food_relations": {"revisions.document", "conversions.document", "cook_reviews.snapshot", "cook_records.result",
                           "cook_sessions.snapshot", "operations.response"},
        "stock_changes": {"stock_changes.reverses_id", "cook_records.result", "meal_cook_records.result",
                          "observations.envelope", "operations.response"},
        "measurement_evidence": {"measurement_evidence.payload", "cook_reviews.snapshot", "cook_records.result",
                                 "cook_sessions.snapshot", "observations.envelope", "operations.response"},
    }
    for table, places in INDIRECT.items():
        found = holders(path, table)
        assert found - places == set(), table
        assert copied[table] <= found, table
