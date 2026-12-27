"""Engineering conversion reviews stay apart from the recipe until approved."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json
from pathlib import Path
import sqlite3

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app.backup import create_platform_backup, stage_restore
from platform_app.conversion_benchmark import replay
from platform_app import owned_jobs as jobs
from platform_app.database import open_database, read_transaction, write_transaction
from platform_app.main import create_app
from tests.test_platform_p01 import register
from tests.test_platform_p20 import PAGE, capture
from tests.platform_fixtures import as_saved, purge_preview, recipe_of


@pytest.fixture
def app(tmp_path):
    application = create_app(tmp_path / "platform.sqlite", "fixture-code")
    yield application
    application.state.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as test_client:
        yield test_client


def save(client, auth, document, key="seed"):
    response = client.post("/api/recipes", headers=auth, json={"operation_id": key, "document": document})
    assert response.status_code == 201, response.text
    return recipe_of(response.json())


def butter_document(steps=("Melt 60 g butter.", "Stir in the rest.")):
    return {"title": "Butter sauce", "ingredients": [{"text": "100 g butter"}],
            "steps": [{"text": step} for step in steps]}


def draft(recipe):
    """A manual draft: the saved document with an empty graph."""
    return {**copy.deepcopy(recipe["document"]),
            "engineering": {"complete": False, "totals": [], "actions": []}}


def butter_split(recipe, first="60", second=None, total="100"):
    """Two actions sharing one butter total. `second` None means an explicit remainder."""
    document = draft(recipe)
    butter = document["ingredients"][0]["id"]
    one, two = (step["id"] for step in document["steps"][:2])
    rest = {"remainder": True} if second is None else {"quantity": second}
    head = {} if first is None else {"quantity": first}
    document["engineering"] = {
        "complete": True,
        "totals": [{"ingredient_id": butter, "quantity": total, "unit": "g"}] if total else [],
        "actions": [
            {"id": "melt", "step_id": one, "label": "Melt",
             "inputs": [{"source": "ingredient", "source_id": butter, **head}],
             "outputs": [{"id": "melted", "label": "Melted butter"}]},
            {"id": "stir", "step_id": two, "label": "Stir", "prerequisites": ["melt"],
             "inputs": [{"source": "ingredient", "source_id": butter, **rest}]},
        ],
    }
    return document


def start(client, auth, recipe, document=None, key="open"):
    return client.post(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth, json={
        "operation_id": key, "base_revision": recipe["revision_id"],
        "document": document or draft(recipe)})


def change(client, auth, conversion, document, key="edit", version=None):
    return client.patch(f"/api/engineering-conversions/{conversion['id']}", headers=auth, json={
        "operation_id": key, "version": version or conversion["version"], "document": document})


def decide(client, auth, conversion, decision="approve", key="decide", version=None):
    return client.post(f"/api/engineering-conversions/{conversion['id']}/{decision}", headers=auth, json={
        "operation_id": key, "version": version or conversion["version"]})


def recipe_now(client, auth, recipe):
    return as_saved(client.get("/api/recipes/" + recipe["id"], headers=auth).json())


def test_conversion_is_explicit_and_pinned(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    url = f"/api/recipes/{recipe['id']}/engineering-conversions"
    recipe_now(client, auth, recipe)
    assert client.get(url, headers=auth).json()["engineering_conversions"] == []

    response = start(client, auth, recipe)
    assert response.status_code == 201, response.text
    conversion = response.json()
    assert conversion["state"] == "review"
    assert conversion["version"] == 1
    assert conversion["base_revision"] == recipe["revision_id"]
    assert conversion["stale"] is False
    assert conversion["source"] == recipe["document"]
    assert conversion["document"]["engineering"] == {"complete": False, "totals": [], "actions": []}
    assert conversion["provenance"]["source_revision_id"] == recipe["revision_id"]
    assert conversion["provenance"]["revision_number"] == 1
    assert conversion["provenance"]["method"] == "manual"
    assert isinstance(conversion["warnings"], list)
    assert recipe_now(client, auth, recipe) == recipe
    assert start(client, auth, recipe).json() == conversion
    assert [item["id"] for item in client.get(url, headers=auth).json()["engineering_conversions"]] == [conversion["id"]]
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json() == conversion


def test_provenance_from_paste_and_url(client, monkeypatch):
    auth = register(client)
    html = (b"<html><h1>Soup</h1><h2>Ingredients</h2><ul><li>100 g butter</li></ul>"
            b"<h2>Directions</h2><ol><li>Melt.</li></ol></html>")
    pasted = client.post("/api/imports", content=html, headers={
        **auth, "Content-Type": "text/html", "X-Operation-Key": "paste",
        "X-Source-Origin": "https://example.org/paste?token=private"}).json()
    monkeypatch.setattr("platform_app.import_routes.destination", lambda url: (url, None, None))
    monkeypatch.setattr("platform_app.import_routes.fetch_public",
                        lambda url: (html.replace(b"Soup", b"Fetched soup"), "text/html", url))
    fetched = client.post("/api/imports/url", headers=auth, json={
        "operation_id": "url", "url": "https://example.net/soup"}).json()
    for index, (imported, method, origin) in enumerate(
            [(pasted, "paste", "https://example.org/paste"), (fetched, "url", "https://example.net/soup")]):
        approved = client.post(f"/api/imports/{imported['id']}/approve", headers=auth, json={
            "operation_id": f"approve-{index}", "draft_id": imported["draft_id"]}).json()
        recipe = client.get("/api/recipes/" + approved["recipe_id"], headers=auth).json()
        provenance = start(client, auth, recipe, key=f"open-{index}").json()["provenance"]
        assert provenance["source_import_id"] == imported["id"]
        assert provenance["import_method"] == method
        assert provenance["origin"] == origin


def remainder_of(conversion):
    return [item["quantity"] for item in conversion["allocations"] if item["remainder"]]


def test_butter_split_and_unresolved(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe, butter_split(recipe)).json()
    assert conversion["blockers"] == []
    assert remainder_of(conversion) == ["40"]

    vague = save(client, auth, butter_document(("Add some butter.", "Then add the rest.")), key="vague")
    unresolved = start(client, auth, vague, butter_split(vague, first=None), key="open-vague").json()
    assert unresolved["allocations"] == []
    assert any(w["kind"] == "allocation" and w["field"] == "actions.melt.inputs.0" for w in unresolved["warnings"])
    refused = decide(client, auth, unresolved, key="refused")
    assert refused.status_code == 422, refused.text
    assert "quantities or an explicit remainder" in " ".join(refused.json()["detail"]["blockers"])
    assert recipe_now(client, auth, vague)["number"] == 1

    for index, document in enumerate([
        butter_split(recipe, first="101"),                       # more than the total
        butter_split(recipe, first="60", second="60"),           # split that does not conserve
        butter_split(recipe, total="200"),                       # total the source never gave
        butter_split(recipe, total=None),                        # remainder of nothing
    ]):
        saved = change(client, auth, conversion, document, key=f"split-{index}")
        assert saved.status_code == 200, saved.text
        conversion = saved.json()
        assert conversion["blockers"], document["engineering"]
        assert decide(client, auth, conversion, key=f"no-{index}").status_code == 422
    outside = butter_split(recipe)
    outside["engineering"]["actions"][1]["step_id"] = "missing"  # not a line of this recipe
    assert change(client, auth, conversion, outside, key="broken-step").status_code == 404
    dangling = butter_split(recipe)
    dangling["engineering"]["actions"][1]["prerequisites"] = ["missing"]
    conversion = change(client, auth, conversion, dangling, key="broken-link").json()
    assert decide(client, auth, conversion, key="no-broken").status_code == 422
    assert recipe_now(client, auth, recipe)["number"] == 1

    conversion = change(client, auth, conversion, butter_split(recipe), key="fixed").json()
    first = decide(client, auth, conversion)
    assert first.status_code == 200, first.text
    assert decide(client, auth, conversion).json() == first.json()
    again = decide(client, auth, conversion, key="second-approval")
    assert again.status_code == 200
    assert again.json()["applied_revision"] == first.json()["applied_revision"]
    reopened = recipe_now(client, auth, recipe)
    assert reopened["number"] == 2
    assert reopened["revision_id"] == first.json()["applied_revision"]
    assert reopened["document"]["engineering"] == first.json()["document"]["engineering"]
    assert reopened["document"]["engineering"]["complete"] is True


def test_approval_validation(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Melt 60 g butter.", "Stir in the rest [Z].")))
    conversion = start(client, auth, recipe).json()
    assert conversion["blockers"] == ["Add at least one action."]

    for index, edit in enumerate([
        lambda d: d.update(title="Other"),
        lambda d: d["steps"][0].update(text="Melt 70 g butter."),
        lambda d: d["ingredients"][0].update(text="200 g butter"),
        lambda d: d["steps"].pop(),
        lambda d: d["steps"][1].update(text="Stir in the rest."),     # drops the source's own marker
        lambda d: d["steps"].append({"id": None, "text": "Serve."}),
    ]):
        document = butter_split(recipe)
        edit(document)
        response = change(client, auth, conversion, document, key=f"prose-{index}")
        assert response.status_code == 422, response.text

    cyclic = butter_split(recipe)
    cyclic["engineering"]["actions"][0]["prerequisites"] = ["stir"]
    assert change(client, auth, conversion, cyclic, key="cycle").status_code == 422

    unused = butter_split(recipe)
    for action in unused["engineering"]["actions"]:
        action["inputs"] = []
    conversion = change(client, auth, conversion, unused, key="unused").json()
    assert any("not used by any action" in reason for reason in conversion["blockers"])

    orphan = butter_split(recipe)
    orphan["steps"][0]["text"] += " [B]"
    conversion = change(client, auth, conversion, orphan, key="orphan").json()
    assert any("[B]" in reason for reason in conversion["blockers"])

    linked = butter_split(recipe)
    linked["engineering"]["actions"][0]["outputs"][0]["reference"] = "A"
    linked["engineering"]["actions"][1]["inputs"].append(
        {"source": "output", "source_id": "melted", "reference": "A"})
    linked["steps"][0]["text"] += " [A]"
    linked["steps"][1]["text"] += " [A]"
    conversion = change(client, auth, conversion, linked, key="linked").json()
    assert conversion["blockers"] == []
    assert decide(client, auth, conversion).status_code == 200


def test_warnings_by_field(client):
    auth = register(client)
    recipe = save(client, auth, {"title": "Stock", "ingredients": [{"text": "a glug of oil"}, {"text": "salt"}],
                                 "steps": [{"text": "Fry for 5 minutes."}, {"text": "Simmer gently."}, {"text": "Serve."}]})
    document = draft(recipe)
    oil, salt = (line["id"] for line in document["ingredients"])
    fry, simmer, serve = (line["id"] for line in document["steps"])
    document["engineering"] = {"complete": False, "totals": [], "actions": [
        {"id": "fry", "step_id": fry, "label": "Fry", "active_minutes": "5",
         "inputs": [{"source": "ingredient", "source_id": oil}], "outputs": [{"id": "base", "label": "Base"}]},
        {"id": "simmer", "step_id": simmer, "label": "Simmer"},
    ]}
    conversion = start(client, auth, recipe, document).json()
    found = {(w["kind"], w["field"]) for w in conversion["warnings"]}
    assert found == {
        ("reading", "ingredients." + oil), ("reading", "ingredients." + salt),
        ("allocation", "ingredients." + salt),
        ("dependency", "steps." + serve), ("dependency", "actions.simmer.prerequisites"),
        ("duration", "actions.simmer.active_minutes"),
        ("yield", "actions.fry.outputs.base"),
    }
    assert "active_minutes" not in conversion["document"]["engineering"]["actions"][1]
    assert "passive_minutes" not in conversion["document"]["engineering"]["actions"][1]
    document["engineering"]["actions"][0]["active_minutes"] = "9"
    changed = change(client, auth, conversion, document).json()
    assert ("duration", "actions.fry.active_minutes") in {(w["kind"], w["field"]) for w in changed["warnings"]}


def test_incomplete_draft_stays_editable(client, tmp_path):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    document = butter_split(recipe)
    document["engineering"]["actions"][1]["inputs"].append({"source": "output", "source_id": "gone"})
    conversion = start(client, auth, recipe, document).json()
    assert conversion["document"]["engineering"]["complete"] is True
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json() == conversion
    document["engineering"]["complete"] = False
    changed = change(client, auth, conversion, document).json()
    assert changed["version"] == 2
    assert changed["document"]["engineering"]["actions"][1]["inputs"][-1]["source_id"] == "gone"


def test_patch_versions_and_retry(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe).json()
    document = butter_split(recipe)
    first = change(client, auth, conversion, document)
    assert first.status_code == 200
    assert first.json()["version"] == 2
    assert change(client, auth, conversion, document).json() == first.json()
    assert change(client, auth, conversion, butter_split(recipe, "50")).status_code == 409   # reused key
    assert change(client, auth, conversion, butter_split(recipe, "50"), key="late").status_code == 409
    assert decide(client, auth, conversion, key="late-decision").status_code == 409
    with app.state.engine.connect() as connection:
        events = connection.execute(text("""SELECT json_extract(envelope, '$.action') FROM observations
            WHERE json_extract(envelope, '$.source') = :id ORDER BY rowid"""), {"id": conversion["id"]}).scalars().all()
    assert events == ["conversion.opened", "conversion.corrected"]


@pytest.mark.parametrize("decision", ["reject", "cancel"])
def test_decisions(client, app, decision):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe, butter_split(recipe)).json()
    first = decide(client, auth, conversion, decision)
    assert first.status_code == 200
    assert first.json()["state"] == {"reject": "rejected", "cancel": "cancelled"}[decision]
    assert first.json()["document"] == conversion["document"]
    assert decide(client, auth, conversion, decision).json() == first.json()
    assert decide(client, auth, conversion, key="other").status_code == 409
    assert change(client, auth, conversion, butter_split(recipe, "50")).status_code == 409
    assert recipe_now(client, auth, recipe) == recipe
    with app.state.engine.connect() as connection:
        count = connection.execute(text("""SELECT count(*) FROM observations
            WHERE json_extract(envelope, '$.source') = :id"""), {"id": conversion["id"]}).scalar_one()
    assert count == 2


def test_stale_source_keeps_edits(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe, butter_split(recipe)).json()
    edited = {**recipe["document"], "title": "Brown butter sauce"}
    response = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": "source-edit", "base_revision": recipe["revision_id"], "document": edited})
    assert response.status_code == 200
    stale = decide(client, auth, conversion)
    assert stale.status_code == 409
    assert stale.json()["detail"]["current_revision"] == response.json()["revision_id"]
    kept = client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json()
    assert kept["state"] == "review"
    assert kept["stale"] is True
    assert kept["document"] == conversion["document"]
    assert kept["source"] == recipe["document"]
    assert start(client, auth, recipe, key="stale-open").status_code == 409
    assert recipe_now(client, auth, recipe)["number"] == 2


def test_purge_blocked_by_open_review(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    url = "/api/recipes/" + recipe["id"]
    conversion = start(client, auth, recipe).json()

    def lifecycle(action, key, **fields):
        return client.post(f"{url}/{action}", headers=auth, json={
            "operation_id": key, "base_revision": recipe["revision_id"], **fields})

    assert lifecycle("archive", "archive").status_code == 200
    preview = purge_preview(client, url, headers=auth)
    assert preview["dependent_engineering_conversion_count"] == 1
    blocked = lifecycle("purge", "purge", preview_digest=preview["preview_digest"])
    assert blocked.status_code == 409
    assert "conversion" in blocked.json()["detail"]["message"]
    assert decide(client, auth, conversion, "cancel").status_code == 200
    preview = purge_preview(client, url, headers=auth)
    assert "dependent_engineering_conversion_count" not in preview
    removed = lifecycle("purge", "purge-again", preview_digest=preview["preview_digest"])
    assert removed.status_code == 200, removed.text
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).status_code == 404
    assert start(client, auth, recipe).status_code == 410


def test_auth_and_ownership(client):
    auth = register(client)
    other = register(client, "bob")
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe).json()
    url = f"/api/recipes/{recipe['id']}/engineering-conversions"
    assert client.get(url).status_code == 401
    assert client.get("/api/engineering-conversions/" + conversion["id"]).status_code == 401
    assert client.get(url, headers=other).status_code == 404
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=other).status_code == 404
    assert change(client, other, conversion, butter_split(recipe)).status_code == 404
    assert decide(client, other, conversion).status_code == 404
    assert start(client, other, recipe, key="foreign").status_code == 404
    assert decide(client, auth, conversion, key="internal:x").status_code == 422
    foreign = save(client, other, butter_document(), key="foreign-seed")
    assert change(client, auth, conversion, butter_split(foreign)).status_code == 422


def test_an_open_review_reopens_unchanged_on_a_fresh_database(tmp_path):
    """An open review keeps its document, warnings and provenance."""
    path = tmp_path / "fresh" / "platform.sqlite"
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        recipe = save(client, auth, butter_document())
        opened = start(client, auth, recipe, butter_split(recipe)).json()
    app.state.engine.dispose()
    with sqlite3.connect(path) as raw:
        assert raw.execute("SELECT count(*) FROM conversions").fetchone()[0] == 1
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        kept = client.get("/api/engineering-conversions/" + opened["id"], headers={"Authorization": "Bearer " + token}).json()
        assert kept == opened
        assert kept["document"] and "warnings" in kept and kept["provenance"]
    app.state.engine.dispose()


def dump_tables(path, skip=()):
    """Every row of every table, as sorted tuples, keyed by table name."""
    with sqlite3.connect(path) as raw:
        names = [name for (name,) in raw.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        return {name: sorted(raw.execute(f'SELECT * FROM "{name}"').fetchall(), key=repr)
                for name in names if name not in skip}


def test_restart_keeps_every_existing_record(tmp_path):
    """Reopening a file with domain rows and P22A1a's jobs changes none of them."""
    path = tmp_path / "live" / "platform.sqlite"
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        save(client, auth, butter_document())
        capture(client, auth, key="cap-1", body=PAGE)
    app.state.engine.dispose()
    engine = open_database(path)
    with read_transaction(engine) as conn:
        household = conn.execute(text("SELECT household_id FROM users")).scalar_one()
    with write_transaction(engine) as conn:
        for owner in ("O1", "O2"):
            jobs.enqueue(conn, household_id=household, owner_kind="synthetic-owner", owner_id=owner,
                         input_version=1, input_digest="d", task="draft.check", frozen_input="{}",
                         attempt=1, now=1_000_000.0)
    engine.dispose()
    before = dump_tables(path)
    assert before["owned_jobs"] and before["recipes"] and before["revisions"] and "owned_job_grants" in before
    assert before["imports"] and before["users"] and len(before["owned_jobs"]) == 2

    engine = open_database(path)
    engine.dispose()
    assert dump_tables(path) == before


def test_reviews_survive_restart_and_restore(tmp_path):
    """One closed and one open review survive restart and staged restore."""
    path = tmp_path / "live" / "platform.sqlite"
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        recipe = save(client, auth, butter_document())
    app.state.engine.dispose()
    app = create_app(path, "fixture-code")
    with TestClient(app) as client:
        assert recipe_now(client, auth, recipe) == recipe
        first = start(client, auth, recipe, butter_split(recipe), key="first").json()
        closed = decide(client, auth, first).json()
        recipe = recipe_now(client, auth, recipe)
        opened = start(client, auth, recipe, butter_split(recipe)).json()
        conversion = marked(client, auth, opened, butter_split(recipe), [passage(opened, "Melt 60 g butter")]).json()
    app.state.engine.dispose()
    backup = create_platform_backup(path, tmp_path / "archive")
    assert backup["manifest"]["table_counts"]["conversions"] == 2
    restored = tmp_path / "restored.sqlite"
    assert stage_restore(backup["manifest_path"], restored)["platform_db_version"] == backup["manifest"]["platform_db_version"]
    app = create_app(restored, "fixture-code")
    with TestClient(app) as client:
        token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        auth = {"Authorization": "Bearer " + token}
        kept = client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json()
        assert kept == conversion
        assert client.get("/api/engineering-conversions/" + closed["id"], headers=auth).json() == {
            **closed, "current_revision": recipe["revision_id"], "stale": True}
        assert recipe_now(client, auth, recipe) == recipe
    app.state.engine.dispose()


def test_approval_rolls_back(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe, butter_split(recipe)).json()
    counts = lambda c: [c.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()
                        for table in ("revisions", "observations", "operations")]
    with write_transaction(app.state.engine) as connection:
        before = counts(connection)
        connection.exec_driver_sql("""CREATE TRIGGER fail_approval BEFORE INSERT ON observations
            WHEN json_extract(NEW.envelope, '$.action') = 'conversion.approved'
            BEGIN SELECT RAISE(ABORT, 'injected'); END""")
    with pytest.raises(IntegrityError):
        decide(client, auth, conversion)
    with write_transaction(app.state.engine) as connection:
        assert counts(connection) == before
        connection.exec_driver_sql("DROP TRIGGER fail_approval")
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json() == conversion
    assert decide(client, auth, conversion).status_code == 200


def test_no_exchange_or_inference(tmp_path, monkeypatch):
    called = []

    class Provider:
        verification = "always"
        description = "fixture"
        url = "http://127.0.0.1:1"  # Configuration shown beside the request button. Reading it contacts nothing.

        def __getattr__(self, name):
            called.append(name)
            raise AssertionError("conversion must not reach a provider: " + name)

    app = create_app(tmp_path / "p.sqlite", "fixture-code", inference=Provider())
    with TestClient(app) as client:
        auth = register(client)
        recipe = save(client, auth, butter_document())
        conversion = start(client, auth, recipe).json()
        conversion = change(client, auth, conversion, butter_split(recipe)).json()
        assert decide(client, auth, conversion).status_code == 200
        with app.state.engine.connect() as connection:
            tables = [row[0] for row in connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%stage%' OR name = 'prompt_exchanges')")]
            assert tables and all(connection.exec_driver_sql(f'SELECT count(*) FROM "{t}"').scalar_one() == 0 for t in tables)
    app.state.engine.dispose()
    assert called == []


def test_interchange_preview_names_the_fault_of_a_diagram_as_the_import_does(client):
    auth = register(client)
    content = json.dumps({"version": 1, "title": "Broth", "ingredients": [{"id": "water", "original": "2 cups water"}],
        "steps": [{"id": "boil", "text": "Boil."}], "engineering": {"complete": True, "totals": [], "actions": [
            {"id": "a", "step_id": "nowhere", "label": "Boil", "inputs": [], "outputs": []}]}})
    body = {"format": "json", "content": content}
    refused = client.post("/api/interchange/import", headers=auth, json={"operation_id": "one", **body})
    assert refused.status_code == 422
    shown = client.post("/api/interchange/preview", headers=auth, json={"mode": "import", **body})
    assert shown.status_code == 200, shown.text
    assert shown.json() == {"valid": False, "mode": "import", "conflict": False, "errors": refused.json()["detail"]["errors"]}
    assert "Unknown prose step" in shown.json()["errors"][0]["message"]


def test_interchange_preview_names_broken_links(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe, butter_split(recipe)).json()
    assert decide(client, auth, conversion).status_code == 200
    reopened = recipe_now(client, auth, recipe)
    url = "/api/recipes/" + recipe["id"]
    content = json.loads(client.get(url + "/export?format=json", headers=auth).json()["content"])

    def preview(document):
        return client.post("/api/interchange/preview", headers=auth, json={
            "format": "json", "content": json.dumps(document), "mode": "edit",
            "recipe_id": recipe["id"], "base_revision": reopened["revision_id"]}).json()

    assert preview(content)["broken_links"] == []
    no_butter = copy.deepcopy(content)
    no_butter["ingredients"] = []
    result = preview(no_butter)
    assert result["valid"] is False
    assert "Melt loses its allocation of 100 g butter" in result["broken_links"]
    assert "Stir loses its allocation of 100 g butter" in result["broken_links"]
    no_melt = copy.deepcopy(content)
    no_melt["engineering"]["complete"] = False
    no_melt["engineering"]["actions"].pop(0)
    result = preview(no_melt)
    assert result["valid"] is True
    assert "Stir loses its prerequisite Melt" in result["broken_links"]
    assert "Output Melted butter is removed" in result["broken_links"]


CORPUS = Path(__file__).parent / "fixtures" / "conversion_e03a1.json"


def test_scorer_cases():
    report = replay(json.loads(CORPUS.read_text(encoding="utf-8")))
    cases = {case["id"]: case for case in report["cases"]}
    assert {name for name, case in cases.items() if case["passed"]} == {
        "butter-split", "unknown-split-stays-unresolved"}
    assert cases["butter-split"]["references"] == {"valid": 7, "total": 7}
    assert cases["butter-split"]["repairs"] == 0
    assert cases["fabricated-split"]["invented_amounts"] == 2
    assert cases["broken-reference"]["references"] == {"valid": 6, "total": 7}
    assert cases["cycle"]["acyclic"] is False
    assert cases["changed-prose"]["prose_preserved"] is False
    assert cases["invented-timing"]["timing"] == {"expected": 1, "matched": 0, "invented": 2}
    assert cases["omitted-ingredient"]["omissions"] == 1
    assert cases["excess-allocation"]["conservation_violations"] == 1
    assert report["passed"] == 2
    assert report["total"] == 9


def test_replay():
    corpus = json.loads(CORPUS.read_text(encoding="utf-8"))
    first = replay(corpus)
    print(json.dumps(first, indent=2, sort_keys=True))
    assert first == replay(corpus)
    assert first["dataset"] == "e03a1-1"


def test_unstated_split_is_rejected(client):
    """A conserving split is still fabricated when the source gives no amount."""
    auth = register(client)
    recipe = save(client, auth, butter_document(("Add some butter.", "Then add the rest.")))
    for index, document in enumerate([butter_split(recipe, "50"), butter_split(recipe, "50", second="50")]):
        conversion = start(client, auth, recipe, document, key=f"open-{index}").json()
        assert conversion["allocations"] == []
        assert any("50 is not stated" in reason for reason in conversion["blockers"])
        assert decide(client, auth, conversion, key=f"no-{index}").status_code == 422
    assert recipe_now(client, auth, recipe) == recipe


@pytest.mark.parametrize("step,amount", [
    ("Melt a quarter of the butter.", {"fraction": "1/4"}),
    ("Melt two thirds of the butter.", {"fraction": "2/3"}),
    ("Melt half the butter.", {"fraction": "1/2"}),
])
def test_amounts_written_in_words(client, step, amount):
    auth = register(client)
    recipe = save(client, auth, butter_document((step, "Stir in the rest.")))
    document = butter_split(recipe, first=None)
    document["engineering"]["actions"][0]["inputs"][0].update(amount)
    assert start(client, auth, recipe, document).json()["blockers"] == []


def test_saved_allocations_count_as_stated(client):
    """A graph already in the source revision is not treated as invented."""
    auth = register(client)
    recipe = save(client, auth, butter_document(("Add some butter.", "Then add the rest.")))
    authored = client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": "authored", "base_revision": recipe["revision_id"],
        "document": butter_split(recipe, "50")}).json()
    conversion = start(client, auth, authored, authored["document"]).json()
    assert conversion["blockers"] == []


def test_word_durations_and_stale_readings(client):
    auth = register(client)
    recipe = save(client, auth, {"title": "Stew", "ingredients": [{"text": "100 g butter", "interpretation": {
        "source_text": "200 g butter", "requirements": [{"choices": [{"food": "butter", "amount": {"value": "200", "unit": "g"}}]}]}}],
        "steps": [{"text": "Simmer for half an hour."}, {"text": "Rest for an hour."}]})
    document = draft(recipe)
    simmer, rest = (line["id"] for line in document["steps"])
    document["engineering"]["actions"] = [
        {"id": "s", "step_id": simmer, "label": "Simmer", "passive_minutes": "30"},
        {"id": "r", "step_id": rest, "label": "Rest", "passive_minutes": "60", "prerequisites": ["s"]}]
    warnings = start(client, auth, recipe, document).json()["warnings"]
    assert [w for w in warnings if w["kind"] == "duration"] == []
    assert [w["field"] for w in warnings if w["kind"] == "reading"] == [
        "ingredients." + recipe["document"]["ingredients"][0]["id"]]


def test_a_line_with_two_ingredients_is_flagged_before_completion(client):
    auth = register(client)
    recipe = save(client, auth, {"title": "Dough", "ingredients": [{"text": "1 cup flour and 2 eggs"}],
                                 "steps": [{"text": "Mix."}]})
    document = draft(recipe)
    document["engineering"]["actions"] = [{"id": "m", "step_id": document["steps"][0]["id"], "label": "Mix"}]
    warnings = start(client, auth, recipe, document).json()["warnings"]
    assert [w["message"] for w in warnings if w["kind"] == "reading"] == [
        "This line has more than one ingredient. Split it before completing the graph."]


def test_source_markers_stay_in_place(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Melt 60 g butter.", "Stir in the rest [Z].")))
    conversion = start(client, auth, recipe).json()
    moved = butter_split(recipe)
    moved["steps"][1]["text"] = "Stir [Z] in the rest."
    assert change(client, auth, conversion, moved, key="moved").status_code == 422
    appended = butter_split(recipe)
    appended["steps"][1]["text"] += " [A]"
    assert change(client, auth, conversion, appended, key="appended").status_code == 200


def test_concurrent_decisions_append_once(client, app):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe, butter_split(recipe)).json()
    with ThreadPoolExecutor(max_workers=4) as pool:
        approvals = list(pool.map(lambda n: decide(client, auth, conversion, key=f"approve-{n % 2}"), range(4)))
    assert [response.status_code for response in approvals] == [200] * 4
    assert len({response.json()["applied_revision"] for response in approvals}) == 1
    assert recipe_now(client, auth, recipe)["number"] == 2
    with app.state.engine.connect() as connection:
        events = connection.execute(text("""SELECT count(*) FROM observations
            WHERE json_extract(envelope, '$.action') = 'conversion.approved'""")).scalar_one()
    assert events == 1


def test_edit_racing_approval(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe, butter_split(recipe)).json()
    relabelled = butter_split(recipe)
    relabelled["engineering"]["actions"][0]["label"] = "Melt gently"
    with ThreadPoolExecutor(max_workers=2) as pool:
        edit = pool.submit(change, client, auth, conversion, relabelled)
        approval = pool.submit(decide, client, auth, conversion)
    assert sorted([edit.result().status_code, approval.result().status_code]) == [200, 409]
    number = recipe_now(client, auth, recipe)["number"]
    assert number == (2 if approval.result().status_code == 200 else 1)


@pytest.mark.parametrize("step", ["Melt the butter for half an hour.", "Melt the butter for an hour and a half.",
                                  "Add the butter one at a time."])
def test_times_and_idioms_do_not_state_a_split(client, step):
    auth = register(client)
    recipe = save(client, auth, butter_document((step, "Then add the rest.")))
    document = butter_split(recipe, first=None)
    stated = {"quantity": "1"} if "one at" in step else {"fraction": "1/2"}
    document["engineering"]["actions"][0]["inputs"][0].update(stated)
    assert any("is not stated" in reason for reason in start(client, auth, recipe, document).json()["blockers"])


def test_spelled_mixed_number_is_stated_and_reasons_are_unique(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Melt one and a half g butter.", "Stir in the rest.")))
    assert start(client, auth, recipe, butter_split(recipe, "1.5")).json()["blockers"] == []
    doubled = butter_split(recipe, "7", second="7")
    doubled["engineering"]["actions"][1]["step_id"] = recipe["document"]["steps"][0]["id"]
    reasons = start(client, auth, recipe, doubled, key="doubled").json()["blockers"]
    assert len(reasons) == len(set(reasons))


@pytest.mark.parametrize("step", ["Melt butter for 60 seconds.", "Melt butter at 60 °C.",
                                  "Melt butter for 60-90 minutes.", "Melt butter in one go."])
def test_times_and_temperatures_are_not_amounts(client, step):
    auth = register(client)
    recipe = save(client, auth, butter_document((step, "Stir in the rest.")))
    document = butter_split(recipe, "1" if "one go" in step else "60")
    assert any("is not stated" in reason for reason in start(client, auth, recipe, document).json()["blockers"])


def test_half_states_the_matching_quantity(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Add half the butter.", "Stir in the rest.")))
    assert start(client, auth, recipe, butter_split(recipe, "50")).json()["blockers"] == []


@pytest.mark.parametrize("step,typed", [
    ("Add 50 g sugar and some of the butter.", {"quantity": "50"}),
    ("Beat in 2 eggs and some of the butter.", {"quantity": "2"}),
    ("Add 1/2 tsp salt and some of the butter.", {"fraction": "1/2"}),
    ("Add 1/4 tsp salt and some of the butter.", {"quantity": "25"}),
    ("Cut the onion in half and fry in some of the butter.", {"quantity": "50"}),
    ("Stir in the half-and-half and some butter.", {"quantity": "50"}),
    ("Melt some butter in a 10-inch skillet.", {"quantity": "10"}),
    ("Rub some butter into the 2 cups flour.", {"quantity": "2"}),
    ("Melt 50 g peanut butter.", {"quantity": "50"}),
    ("Melt 2 tbsp butter.", {"quantity": "2"}),
    ("Melt 1/2 cup butter.", {"quantity": "50"}),
])
def test_another_amount_in_the_step_does_not_state_a_split(client, step, typed):
    auth = register(client)
    recipe = save(client, auth, butter_document((step, "Then add the rest.")))
    document = butter_split(recipe, first=None)
    document["engineering"]["actions"][0]["inputs"][0].update(typed)
    assert any("is not stated" in reason for reason in start(client, auth, recipe, document).json()["blockers"])


@pytest.mark.parametrize("line,step,total,unit,split", [
    ("200 g unsalted butter", "Melt 60g of the butter.", "200", "g", "60"),
    ("200 g unsalted butter", "Melt 60 grams unsalted butter.", "200", "g", "60"),
    ("3 tablespoons butter", "Melt 2 tbsp of the butter.", "3", "tbsp", "2"),
])
def test_an_amount_written_before_the_ingredient_is_stated(client, line, step, total, unit, split):
    auth = register(client)
    recipe = save(client, auth, {"title": "Split", "ingredients": [{"text": line}],
                                 "steps": [{"text": step}, {"text": "Use the rest."}]})
    document = butter_split(recipe, split, total=total)
    document["engineering"]["totals"][0]["unit"] = unit
    assert start(client, auth, recipe, document).json()["blockers"] == []


def test_counted_ingredient_amounts_are_read_for_warnings(client):
    """Counts cannot be totalled yet, so this only shapes the draft's field flags."""
    auth = register(client)
    recipe = save(client, auth, {"title": "Garlic", "ingredients": [{"text": "4 cloves garlic"}],
                                 "steps": [{"text": "Mince 2 cloves of the garlic."}, {"text": "Use the rest."}]})
    document = butter_split(recipe, "2", total="4")
    document["engineering"]["totals"][0]["unit"] = "clove"
    warnings = start(client, auth, recipe, document).json()["warnings"]
    assert not [w for w in warnings if "is not stated" in w["message"]]


@pytest.mark.parametrize("lines,step,typed", [
    (("200 g sugar", "50 g brown sugar"), "Beat 25 g sugar with some of the brown sugar.", ("brown sugar", "25")),
    (("100 g butter", "50 g butter beans"), "Fry 50 g butter beans in some of the butter.", ("100 g butter", "50")),
    (("100 g butter", "50 g butter"), "Grease with 50 g butter, then rub in some butter.", ("100 g butter", "50")),
    (("200 g white sugar", "50 g brown sugar"), "Cream 25 g sugar.", ("brown sugar", "25")),
    (("3 tbsp butter",), "Melt 1 to 2 tbsp butter.", ("butter", "2")),
])
def test_a_neighbouring_ingredients_amount_does_not_state_a_split(client, lines, step, typed):
    auth = register(client)
    recipe = save(client, auth, {"title": "Neighbours", "ingredients": [{"text": line} for line in lines],
                                 "steps": [{"text": step}, {"text": "Then add the rest."}]})
    reasons = _split_reasons(client, auth, recipe, *typed)
    assert any("is not stated" in reason for reason in reasons)


@pytest.mark.parametrize("lines,step,typed", [
    (("200 g sugar", "50 g brown sugar"), "Beat 25 g brown sugar.", ("brown sugar", "25")),
    (("200 g sugar", "50 g brown sugar"), "Beat 25 g sugar.", ("200 g sugar", "25")),
    (("100 g butter",), "Pour over 60 g melted butter.", ("butter", "60")),
])
def test_the_named_ingredient_gets_its_own_amount(client, lines, step, typed):
    auth = register(client)
    recipe = save(client, auth, {"title": "Named", "ingredients": [{"text": line} for line in lines],
                                 "steps": [{"text": step}, {"text": "Then add the rest."}]})
    assert not any("is not stated" in reason for reason in _split_reasons(client, auth, recipe, *typed))


def _split_reasons(client, auth, recipe, ending, amount):
    """Split one ingredient: the typed amount in the first step, the remainder in the second."""
    line = next(item for item in recipe["document"]["ingredients"] if item["text"].endswith(ending))
    value, unit = line["text"].split()[:2]
    first, second = (step["id"] for step in recipe["document"]["steps"])
    use = {"source": "ingredient", "source_id": line["id"]}
    document = draft(recipe)
    document["engineering"] = {"complete": True,
        "totals": [{"ingredient_id": line["id"], "quantity": value, "unit": unit}],
        "actions": [{"id": "a", "step_id": first, "label": "First", "inputs": [{**use, "quantity": amount}]},
                    {"id": "b", "step_id": second, "label": "Rest", "prerequisites": ["a"],
                     "inputs": [{**use, "remainder": True}]}]}
    return start(client, auth, recipe, document).json()["blockers"]


def split_one(client, line, step, total, unit, amount, key="split"):
    """One ingredient used twice by one step: the typed amount, then the remainder."""
    auth = register(client, key)
    recipe = save(client, auth, {"title": "Split", "ingredients": [{"text": line}], "steps": [{"text": step}]},
                  key=key + "-seed")
    ingredient, step_id = recipe["document"]["ingredients"][0]["id"], recipe["document"]["steps"][0]["id"]
    use = {"source": "ingredient", "source_id": ingredient}
    document = draft(recipe)
    document["engineering"] = {"complete": True,
        "totals": [{"ingredient_id": ingredient, "quantity": total, "unit": unit}],
        "actions": [{"id": "a", "step_id": step_id, "label": "First", "inputs": [{**use, "quantity": amount}]},
                    {"id": "b", "step_id": step_id, "label": "Rest", "prerequisites": ["a"],
                     "inputs": [{**use, "remainder": True}]}]}
    return auth, recipe, start(client, auth, recipe, document, key=key + "-open").json()


@pytest.mark.parametrize("line,step,total,unit,amount,remainder", [
    ("100 g butter", "Use the butter (60 g), then the rest.", "100", "g", "60", "40"),           # A3
    ("2 tbsp oil", "Heat a tablespoon of the oil, then the rest.", "2", "tbsp", "1", "1"),       # A4
    ("1 kg flour", "Use 500 g flour, then the rest.", "1", "kg", "0.5", "1/2"),                  # A5
    ("1 kg flour", "Use 500 g flour, then the rest.", "1000", "g", "500", "500"),                # A5
    ("100 g butter", "Use the melted butter (60g), then the rest.", "100", "g", "60", "40"),
])
def test_honest_wording_permits_approval(client, line, step, total, unit, amount, remainder):
    auth, recipe, conversion = split_one(client, line, step, total, unit, amount)
    assert conversion["blockers"] == []
    assert [item["quantity"] for item in conversion["allocations"] if item["remainder"]] == [remainder]
    assert decide(client, auth, conversion).status_code == 200


@pytest.mark.parametrize("line,step,total,unit,amount", [
    ("100 g butter", "Crush 50 g butter cookies, then melt some butter.", "100", "g", "50"),    # A6
    ("100 g butter", "Spread the peanut butter (50 g), then some butter.", "100", "g", "50"),
    ("100 g butter", "Add 20–30 g butter, then the rest.", "100", "g", "30"),                   # A7
    ("100 g butter", "Add 20–30 g butter, then the rest.", "100", "g", "20"),
    ("100 g butter", "Add 20 to 30 g butter, then the rest.", "100", "g", "20"),
    ("100 g butter", "Add the butter (20-30 g), then the rest.", "100", "g", "30"),
    ("200 g flour", "Use 1 cup flour, then the rest.", "200", "g", "1"),                        # A8
    ("200 g flour", "Use 1 cup flour, then the rest.", "200", "g", "120"),
])
def test_false_evidence_stays_blocked(client, line, step, total, unit, amount):
    auth, recipe, conversion = split_one(client, line, step, total, unit, amount)
    assert any("is not stated" in reason for reason in conversion["blockers"])
    assert conversion["allocations"] == []
    assert decide(client, auth, conversion).status_code == 422


def test_one_written_amount_supports_one_use(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Melt 20 g butter.", "Stir in the rest.")))
    document = butter_split(recipe, "20")
    document["engineering"]["actions"].insert(1, {
        "id": "again", "step_id": recipe["document"]["steps"][0]["id"], "label": "Again", "prerequisites": ["melt"],
        "inputs": [{"source": "ingredient", "source_id": recipe["document"]["ingredients"][0]["id"],
                    "quantity": "20"}]})
    assert any("20 is not stated" in reason for reason in start(client, auth, recipe, document).json()["blockers"])


def marked(client, auth, conversion, document, passages, key="mark"):
    return client.patch(f"/api/engineering-conversions/{conversion['id']}", headers=auth, json={
        "operation_id": key, "version": conversion["version"], "document": document, "passages": passages})


def passage(conversion, text, ingredient=0, line=None):
    """Mark words from a source step, or from the ingredient line when line is "ingredient"."""
    source = conversion["source"]
    lines = source["ingredients"] if line == "ingredient" else source["steps"]
    found = next(item for item in lines if text in item["text"])
    return {"ingredient_id": source["ingredients"][ingredient]["id"], "line_id": found["id"], "text": text}


@pytest.mark.parametrize("step,text,amount", [
    ("Twenty grams of butter goes in, then the rest.", "Twenty grams of butter", "20"),          # A10
    ("Add a hundred and twenty grams of butter.", "a hundred and twenty grams of butter", "120"),
    ("Butter: 20 g now, the rest later.", "Butter: 20 g", "20"),
    ("Cut the butter and use 20 g of it.", "Cut the butter and use 20 g of it", "20"),
])
def test_marked_passage_supports_the_amount(client, step, text, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    assert conversion["blockers"], "the automatic reading should not manage this wording"
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, text)]).json()
    assert saved["blockers"] == []
    assert saved["version"] == 2
    assert saved["passages"] == [passage(conversion, text)]
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json() == saved          # A13
    assert not [w for w in saved["warnings"] if "is not stated" in w["message"]]
    assert recipe_now(client, auth, recipe) == recipe
    approved = decide(client, auth, saved)
    assert approved.status_code == 200
    assert approved.json()["passages"] == saved["passages"]


@pytest.mark.parametrize("step,text,amount", [
    ("Use some butter, then the rest.", "Use some butter", "20"),
    ("Toast 50 g butter cookies in some of the butter.", "Toast 50 g butter cookies in some of the butter", "50"),
    ("Toast 50 g butter cookies.", "50 g butter cookies", "50"),
    ("Add 50 g sugar with the butter.", "50 g sugar with the butter", "50"),
    ("Add 20–30 g butter.", "20–30 g butter", "20"),
    ("Twenty grams of butter goes in.", "Twenty grams of butter", "30"),
    ("Twenty grams of butter goes in.", "grams of butter", "20"),
    ("Toast 50 g butter cookies.", "50 g butter", "50"),           # cut short of the other food
    ("Add 120 g butter.", "20 g butter", "20"),                    # cut into a number
    ("Add 20–30 g butter.", "30 g butter", "30"),
    ("Twenty grams of sugar goes in.", "Twenty grams of sugar", "20"),
])
def test_passage_without_the_amount_stays_blocked(client, step, text, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, text)]).json()
    assert any("is not stated" in reason for reason in saved["blockers"])
    assert saved["allocations"] == []
    assert decide(client, auth, saved).status_code == 422


def test_reviewer_chooses_between_identical_names(client):
    auth = register(client)
    recipe = save(client, auth, {"title": "Two butters",
        "ingredients": [{"text": "100 g butter"}, {"text": "80 g butter"}],
        "steps": [{"text": "Grease with 20 g butter."}, {"text": "Use the rest."}]})
    reasons = _split_reasons(client, auth, recipe, "100 g butter", "20")
    assert any("20 is not stated" in reason for reason in reasons)      # neither line owns it
    [listed] = client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"]
    conversion = client.get("/api/engineering-conversions/" + listed["id"], headers=auth).json()
    words = "20 g butter"
    other = marked(client, auth, conversion, conversion["document"], [passage(conversion, words, ingredient=1)]).json()
    assert other["blockers"]
    chosen = marked(client, auth, other, other["document"], [passage(conversion, words)], key="right").json()
    assert chosen["blockers"] == []


def test_one_marked_amount_supports_one_use(client):
    auth = register(client)
    recipe = save(client, auth, butter_document(("Twenty grams of butter goes in.", "Stir in the rest.")))
    document = butter_split(recipe, "20")
    again = copy.deepcopy(document["engineering"]["actions"][0])
    again.update(id="again", label="Again", prerequisites=["melt"], outputs=[])
    document["engineering"]["actions"].insert(1, again)
    conversion = start(client, auth, recipe, document).json()
    mark = passage(conversion, "Twenty grams of butter")
    saved = marked(client, auth, conversion, document, [mark, mark]).json()
    assert len([reason for reason in saved["blockers"] if "is not stated" in reason]) == 1


def test_marked_passage_must_come_from_this_source(client):
    auth, recipe, conversion = split_one(client, "200 g butter", "Twenty grams of butter goes in.", "200", "g", "20")
    good = passage(conversion, "Twenty grams of butter")
    foreign_auth = register(client, "bob")
    foreign = save(client, foreign_auth, butter_document(), key="foreign")
    for index, (bad, status) in enumerate([
        ({**good, "text": "Thirty grams of butter"}, 422),
        ({**good, "line_id": foreign["document"]["steps"][0]["id"]}, 404),
        ({**good, "ingredient_id": foreign["document"]["ingredients"][0]["id"]}, 404),
    ]):
        response = marked(client, auth, conversion, conversion["document"], [bad], key=f"bad-{index}")
        assert response.status_code == status, response.text
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json() == conversion


def test_a_whole_step_of_any_length_can_be_marked(client):
    """The page fills in the whole step, and a step holds up to 4,000 characters."""
    words = "Twenty grams of butter goes in. "
    step = words + "x" * (4000 - len(words))
    auth, _, conversion = split_one(client, "200 g butter", step, "200", "g", "20")
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, step)])
    assert saved.status_code == 200, saved.text
    assert saved.json()["passages"] == [passage(conversion, step)]
    assert saved.json()["blockers"] == []
    longer = {**passage(conversion, step), "text": step + "x"}
    assert marked(client, auth, saved.json(), conversion["document"], [longer], key="longer").status_code == 422


def test_passage_survives_an_edit_that_does_not_send_it(client):
    auth, recipe, conversion = split_one(client, "200 g butter", "Twenty grams of butter goes in.", "200", "g", "20")
    saved = marked(client, auth, conversion, conversion["document"],
                   [passage(conversion, "Twenty grams of butter")]).json()
    relabelled = copy.deepcopy(saved["document"])
    relabelled["engineering"]["actions"][0]["label"] = "Melt"
    again = change(client, auth, saved, relabelled, key="relabel").json()
    assert again["passages"] == saved["passages"]


def counts(app):
    with app.state.engine.connect() as connection:
        return {table: connection.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()
                for table in ("recipes", "revisions", "conversions", "observations", "operations")}


def events(app, conversion):
    with app.state.engine.connect() as connection:
        return connection.execute(text("""SELECT json_extract(envelope, '$.action') FROM observations
            WHERE json_extract(envelope, '$.source') = :id ORDER BY rowid"""), {"id": conversion["id"]}).scalars().all()


def test_every_conversion_route_needs_sign_in(client):
    """S1"""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe).json()
    listing, item = f"/api/recipes/{recipe['id']}/engineering-conversions", "/api/engineering-conversions/" + conversion["id"]
    body = {"operation_id": "out", "version": 1, "base_revision": recipe["revision_id"], "document": draft(recipe)}
    for response in (client.get(listing), client.post(listing, json=body), client.get(item),
                     client.patch(item, json=body), client.post(item + "/approve", json=body),
                     client.post(item + "/reject", json=body), client.post(item + "/cancel", json=body)):
        assert response.status_code == 401


@pytest.mark.parametrize("edit", [
    lambda d, other: d["engineering"]["actions"][0].update(step_id=other["steps"][0]["id"]),
    lambda d, other: d["engineering"]["totals"][0].update(ingredient_id=other["ingredients"][0]["id"]),
    lambda d, other: d["engineering"]["actions"][0]["inputs"][0].update(source_id=other["ingredients"][0]["id"]),
])
def test_foreign_nested_references_are_not_found(client, edit):
    """S2"""
    auth, stranger = register(client), register(client, "bob")
    recipe = save(client, auth, butter_document())
    foreign = save(client, stranger, butter_document(), key="foreign")["document"]
    conversion = start(client, auth, recipe).json()
    document = butter_split(recipe)
    edit(document, foreign)
    for response in (start(client, auth, recipe, document, key="create"),
                     change(client, auth, conversion, document)):
        assert response.status_code == 404
        assert "butter" not in response.text.lower()


def test_invalid_writes_have_no_effect(client, app):
    """S3"""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    conversion = start(client, auth, recipe).json()
    before = counts(app)
    reworded = butter_split(recipe)
    reworded["title"] = "Other"
    assert change(client, auth, conversion, reworded).status_code == 422
    assert change(client, auth, conversion, butter_split(recipe), key="internal:x").status_code == 422
    assert counts(app) == before
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json() == conversion
    assert recipe_now(client, auth, recipe) == recipe


def test_stale_versions_and_reused_keys(client, app):
    """S4, S5, S6"""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    opened = start(client, auth, recipe)
    first = change(client, auth, opened.json(), butter_split(recipe), key="one").json()
    second = change(client, auth, first, butter_split(recipe, "50"), key="two").json()
    before = counts(app)
    for response in (change(client, auth, first, butter_split(recipe), key="stale"),
                     decide(client, auth, first, "cancel", key="stale-decision")):
        assert response.status_code == 409
        assert response.json()["detail"]["version"] == second["version"]
    # A lost reply is replayed even though the version has moved on.
    assert start(client, auth, recipe).json() == opened.json()
    assert change(client, auth, opened.json(), butter_split(recipe), key="one").json() == first
    assert start(client, auth, recipe, butter_split(recipe)).status_code == 409
    assert change(client, auth, opened.json(), butter_split(recipe, "40"), key="one").status_code == 409
    assert counts(app) == before
    cancelled = decide(client, auth, second, "cancel", key="end")
    assert decide(client, auth, second, "reject", key="end").status_code == 409
    assert decide(client, auth, second, "cancel", key="end").json() == cancelled.json()


@pytest.mark.parametrize("decision,event", [("approve", "approved"), ("reject", "rejected"), ("cancel", "cancelled")])
def test_one_event_per_deliberate_action(client, app, decision, event):
    """S9, S33"""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    for _ in range(2):
        conversion = start(client, auth, recipe).json()
    for _ in range(2):
        changed = change(client, auth, conversion, butter_split(recipe)).json()
    change(client, auth, changed, butter_split(recipe), key="unchanged")
    before = counts(app)["observations"]
    for _ in range(2):  # reading derives warnings, blockers and allocations, and records nothing
        client.get("/api/engineering-conversions/" + conversion["id"], headers=auth)
        client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth)
    assert counts(app)["observations"] == before
    for _ in range(2):
        assert decide(client, auth, changed, decision).status_code == 200
    assert events(app, conversion) == ["conversion.opened", "conversion.corrected", "conversion." + event]


def test_review_work_leaves_the_recipe_alone(client):
    """S10, S11"""
    auth = register(client)
    recipe = save(client, auth, butter_document(("Twenty grams of butter goes in.", "Stir in the rest.")))
    url = "/api/recipes/" + recipe["id"]
    history = client.get(url + "/revisions", headers=auth).json()
    conversion = start(client, auth, recipe, butter_split(recipe, "20")).json()
    saved = marked(client, auth, conversion, butter_split(recipe, "20"),
                   [passage(conversion, "Twenty grams of butter")]).json()
    preview = client.post("/api/interchange/preview", headers=auth, json={
        "format": "json", "content": json.dumps(butter_split(recipe)), "mode": "edit",
        "recipe_id": recipe["id"], "base_revision": recipe["revision_id"]})
    assert preview.status_code == 200, preview.text
    rejected = decide(client, auth, saved, "reject").json()
    assert recipe_now(client, auth, recipe) == recipe
    assert client.get(url + "/revisions", headers=auth).json() == history
    assert rejected["base_revision"] == rejected["provenance"]["source_revision_id"] == recipe["revision_id"]
    assert (rejected["version"], rejected["applied_revision"]) == (2, None)


def test_pinned_source_and_passage_outlive_later_edits(client):
    """S15"""
    auth = register(client)
    recipe = save(client, auth, butter_document(("Twenty grams of butter goes in.", "Stir in the rest.")))
    conversion = start(client, auth, recipe, butter_split(recipe, "20")).json()
    saved = marked(client, auth, conversion, butter_split(recipe, "20"),
                   [passage(conversion, "Twenty grams of butter")]).json()
    edited = copy.deepcopy(recipe["document"])
    edited["steps"][0]["text"] = "Melt it all."
    assert client.put("/api/recipes/" + recipe["id"], headers=auth, json={
        "operation_id": "later", "base_revision": recipe["revision_id"], "document": edited}).status_code == 200
    reopened = client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).json()
    assert reopened["source"] == saved["source"]
    assert reopened["passages"] == saved["passages"]
    assert reopened["stale"] is True


def test_scoring_touches_no_household_data(client, app):
    """S17"""
    register(client)
    before = counts(app)
    replay(json.loads((Path(__file__).parent / "fixtures" / "conversion_e03a1.json").read_text()))
    assert counts(app) == before


def test_purge_rechecks_reviews_opened_after_the_preview(client, app):
    """S21"""
    auth = register(client)
    recipe = save(client, auth, butter_document())
    url = "/api/recipes/" + recipe["id"]
    preview = purge_preview(client, url, headers=auth)
    conversion = start(client, auth, recipe).json()

    def lifecycle(action, key, **fields):
        return client.post(f"{url}/{action}", headers=auth, json={
            "operation_id": key, "base_revision": recipe["revision_id"], **fields})

    assert lifecycle("archive", "archive").status_code == 200
    before = counts(app)
    assert lifecycle("purge", "purge", preview_digest=preview["preview_digest"]).status_code == 409
    assert counts(app) == before
    assert client.get("/api/engineering-conversions/" + conversion["id"], headers=auth).status_code == 200


@pytest.mark.parametrize("step,amount", [
    ("Melt 50 g to 60 g butter.", "60"), ("Melt 50 g or 60 g butter.", "60"),
    ("Add 20g–30g butter.", "30"), ("Add between 20 and 30 g butter.", "30"),
    ("Add between 20 g and 30 g butter.", "30"), ("Add up to 60 g butter.", "60"),
    ("Add about 60 g butter.", "60"), ("Add 60 g butter per person.", "60"),
    ("Add 2 x 30 g butter.", "30"), ("Add twenty five grams of butter.", "5"),
    ("Add one hundred and five grams of butter.", "5"),
])
def test_an_inexact_or_compound_number_is_not_read(client, step, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    assert any("is not stated" in reason for reason in conversion["blockers"])


@pytest.mark.parametrize("step,text,amount", [
    ("Melt the butter, then add 60 g of the cooking liquid.", None, "60"),
    ("Divide the dough into pieces of 50 g, then brush with butter.", None, "50"),
    ("Melt the butter, weigh the sugar and add 20 g of it.", None, "20"),
    ("Melt the butter, 50 g to 60 g of it.", None, "60"),
    ("Add 20 g to 30 g of the butter.", "30 g of the butter", "30"),
    ("Add twenty five grams of butter.", "five grams of butter", "5"),
    ("Add two hundred and fifty grams of butter.", "fifty grams of butter", "50"),
    ("Add one and a half grams of butter.", "a half grams of butter", "0.5"),
])
def test_passage_beside_the_amount_stays_blocked(client, step, text, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    mark = passage(conversion, text or step.rstrip("."))
    saved = marked(client, auth, conversion, conversion["document"], [mark]).json()
    assert any("is not stated" in reason for reason in saved["blockers"]), saved["blockers"]
    assert decide(client, auth, saved).status_code == 422


def test_an_ingredient_line_speaks_only_for_itself(client):
    auth = register(client)
    recipe = save(client, auth, {"title": "Two butters",
        "ingredients": [{"text": "100 g butter"}, {"text": "60 g butter"}],
        "steps": [{"text": "Add some butter."}, {"text": "Then add the rest."}]})
    _split_reasons(client, auth, recipe, "100 g butter", "60")
    [listed] = client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"]
    conversion = client.get("/api/engineering-conversions/" + listed["id"], headers=auth).json()
    other = passage(conversion, "60 g butter", line="ingredient")
    saved = marked(client, auth, conversion, conversion["document"], [other]).json()
    assert any("60 is not stated" in reason for reason in saved["blockers"])
    # Nor does a line's own total state how much one step takes.
    whole = copy.deepcopy(saved["document"])
    whole["engineering"]["actions"][0]["inputs"][0]["quantity"] = "100"
    total = passage(conversion, "100 g butter", line="ingredient")
    again = marked(client, auth, saved, whole, [total], key="total").json()
    assert any("100 is not stated" in reason for reason in again["blockers"])


@pytest.mark.parametrize("step,amount", [
    ("Use the butter (20 g for the sauce), then the rest.", "20"),
    ("Cut the butter and use 20 g of it.", "20"),
    ("Divide the butter: 20 g for each tin.", "20"),
])
def test_marked_passage_keeps_its_plain_shapes(client, step, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, step.rstrip("."))]).json()
    assert saved["blockers"] == []


@pytest.mark.parametrize("step,amount", [
    ("Add over 60 g butter.", "60"), ("Add under 60 g butter.", "60"), ("Over 60 g butter goes in.", "60"),
    ("Add 2 lots of 30 g butter.", "30"), ("Add twice 30 g butter.", "30"),
    ("Add 60 g butter, or more.", "60"), ("Add 60 g butter for each cake.", "60"),
    ("Add 20 grams or even 30 grams butter.", "30"), ("Put 30 g butter in each tin.", "30"),
    ("Rub 30 g butter into every 100 g flour.", "30"), ("Use 30 g butter for every 100 g of flour.", "30"),
    ("Add 20 g butter at a time.", "20"), ("Add 60 g butter, in two batches.", "60"),
    ("For each tin, add 30 g butter.", "30"), ("Add 60 g butter (30 g per tin).", "60"),
    ("Add 60 g butter. Repeat for the other tin.", "60"), ("Use 30 g butter for 100 g flour.", "30"),
    ("For 100 g flour, use 30 g butter.", "30"), ("Add 60 g butter and 20 g more.", "60"),
    ("Add 60 g butter, if needed.", "60"), ("Add 60 g butter, more or less.", "60"),
])
def test_a_hedged_or_repeated_amount_is_not_read(client, step, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    assert any("is not stated" in reason for reason in conversion["blockers"])


@pytest.mark.parametrize("step,text", [("Add over twenty grams of butter.", "twenty grams of butter")])
def test_a_passage_cannot_drop_the_words_that_change_it(client, step, text):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", "20")
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, text)]).json()
    assert any("is not stated" in reason for reason in saved["blockers"])


@pytest.mark.parametrize("step", [
    "Melt 60 g butter.", "Pour over 60 g melted butter.", "Meanwhile, melt 60 g butter.",
    "In a small pan, melt 60 g butter over low heat for 2 minutes.",
    "Melt 60 g butter in a 20 cm pan for about 2 to 3 minutes.",
    "Melt 60 g butter and 25 g sugar.", "Melt 25 g sugar and 60 g butter.",
    "Rub 60 g butter into 100 g sugar.", "Melt 60 g butter. Bake at 180 degrees for half an hour.",
])
def test_ordinary_steps_still_state_their_amount(client, step):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", "60")
    assert conversion["blockers"] == []


@pytest.mark.parametrize("step,amount", [
    ("Melt 60 g butter, plus extra for greasing.", "60"), ("Melt 60 g butter, plus extra to serve.", "60"),
    ("Add 20 g butter as required.", "20"), ("Add 20 g butter as necessary.", "20"),
    ("Add 20 g butter as desired.", "20"), ("Use 30 g butter a tin.", "30"), ("Allow 30 g butter a person.", "30"),
    ("Add 20 g butter at 1-minute intervals.", "20"), ("Melt 60 g butter, minus a knob.", "60"),
    ("Put 30 g butter in a tin. Do the same with the other tin.", "30"),
    ("Put 30 g butter in the first pan. Same for the second pan.", "30"),
    ("Put 30 g butter in one tin. Likewise the other.", "30"),
])
def test_an_amount_taken_more_than_once_or_topped_up_is_not_read(client, step, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    assert any("is not stated" in reason for reason in conversion["blockers"])


@pytest.mark.parametrize("step,amount", [
    ("Melt 30 g butter, and the same in the second pan.", "30"),
    ("Melt 60 g butter. Do this with the other tin too.", "60"),
    ("Add 20 g butter from time to time.", "20"), ("Add 20 g butter now and then.", "20"),
    ("Add 20 g butter as you go.", "20"), ("Allow 30 g butter to a tin.", "30"),
    ("Allow 30 g butter for a person.", "30"),
])
def test_a_repeat_worded_loosely_is_not_read(client, step, amount):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", amount)
    assert any("is not stated" in reason for reason in conversion["blockers"])


@pytest.mark.parametrize("step", [
    "Melt 60 g butter. Stir again.",
    "Rub the flour and 60 g butter together.",
    "Preheat the oven to 180 C, then melt 60 g butter.",
    "Melt 60 g butter until golden, stirring every 2 minutes.",
    "Line a 20 cm tin and brush with 60 g butter.",
    "Beat the sugar with 60 g butter until pale.",
    "Melt 60 g butter in a pan with some salt.",
    "Gently melt 60 g butter over low heat.",
    "Toss the hot pasta with 60 g butter and season to taste.",
    "Fry the fish in 60 g butter, turning once, until crisp.",
    "Melt 60 g butter. Fry the pancakes in batches.",
    "Melt 60 g butter, add the flour and stir.", "Melt 60 g butter, season with salt and serve.",
    "Melt the 60 g butter.", "Rub 60 g butter into 100 g flour.", "Cream 60 g butter and 100 g sugar.",
    "Melt 60 g butter and set aside.", "Melt 60 g butter and set aside to cool.", "Melt 60 g butter, then set it aside.",
    "Brush 60 g butter all over.", "Melt 60 g butter and pour it over.", "Melt 60 g butter, turning it over.",
])
def test_a_marked_amount_is_judged_beside_itself_only(client, step):
    """E03A1-A9 and D5: the reviewer answers for the rest of the sentence and step."""
    auth, recipe, conversion = split_one(client, "100 g butter", step, "100", "g", "60")
    for key, text in (("phrase", "60 g butter"), ("step", step.rstrip("."))):
        saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, text)], key=key).json()
        assert saved["blockers"] == [], (text, saved["blockers"])
        conversion = saved


@pytest.mark.parametrize("step", [
    "Put 60 g butter in each tin.", "Use 60 g butter a tin.", "Melt 60 g butter, plus extra for greasing.",
    "Add 60 g butter each time.",
])
def test_the_reviewer_answers_for_wording_around_a_marked_amount(client, step):
    auth, recipe, conversion = split_one(client, "100 g butter", step, "100", "g", "60")
    assert any("is not stated" in reason for reason in conversion["blockers"])
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, step.rstrip("."))]).json()
    assert saved["blockers"] == [], saved["blockers"]


@pytest.mark.parametrize("step,text", [
    ("Add 50 to 60 g butter.", "60 g butter"), ("Add 50 g to 60 g butter.", "60 g butter"),
    ("Add 60 g to 70 g butter.", "60 g"), ("Add 60 g butter to 80 g.", "60 g butter"),
    ("Add 60 g butter or 80 g butter.", "60 g butter"), ("Add 2 x 60 g butter.", "60 g butter"),
    ("Add one hundred and 60 g butter.", "60 g butter"), ("Add 60 g butter cookies.", "60 g butter"),
    ("Add about 60 g butter.", "60 g butter"), ("Add up to 60 g butter.", "60 g butter"),
    ("Add over 60 g butter.", "60 g butter"), ("Under 60 g butter goes in.", "60 g butter"),
    ("Add approx. 60 g butter.", "60 g butter"), ("Add some 60 g butter.", "60 g butter"),
    ("Add 60 g butter or so.", "60 g butter"), ("Add 60 g butter, more or less.", "60 g butter"),
    ("Add 60 g butter, give or take.", "60 g butter"),
    ("Add half the 60 g butter.", "60 g butter"), ("Add half this 60 g butter.", "60 g butter"),
    ("Use a third of that 60 g butter.", "60 g butter"), ("Add a scant 60 g butter.", "60 g butter"),
    ("Add a generous 60 g butter.", "60 g butter"), ("Add a good 60 g butter.", "60 g butter"),
    ("Add as much as 60 g butter.", "60 g butter"), ("Add 60 g butter to 80 g of it.", "60 g butter"),
    ("Add 60 g butter to 80 g softened butter.", "60 g butter"), ("Add 60 g butter or up to 80 g.", "60 g butter"),
    ("Add 60 g butter, or even 80 g.", "60 g butter"), ("Add 60 g butter to 80 g flour.", "60 g butter"),
    ("Add a heaped 60 g butter.", "60 g butter"), ("Add 60 g butter, less 1 tbsp for greasing.", "60 g butter"),
    ("Add 60 g butter, or 80 g for a richer sauce.", "60 g butter"),
    ("Melt 1,060 g butter.", "060 g butter"), ("Melt 60,000 g butter.", "60"),
    ("Add 60 g butter (or 80 g).", "60 g butter"), ("Add 60 g butter / 80 g.", "60 g butter"),
    ("Add 60 g butter at most.", "60 g butter"), ("Add 60 g butter, max.", "60 g butter"),
    ("Add 60 g butter, if not more.", "60 g butter"), ("Add 60 g butter, possibly 80 g.", "60 g butter"),
    ("Add 60 g butter, at the very most.", "60 g butter"), ("Add 60 g butter, no more.", "60 g butter"),
    ("Add 60 g butter, give or take a knob.", "60 g butter"), ("Add 60 g butter, if that.", "60 g butter"),
    ("Add 60 g butter, tops.", "60 g butter"), ("Add 60 g butter, though 80 g also works.", "60 g butter"),
    ("Add 60 g butter, ideally 80 g.", "60 g butter"), ("Add 60 g butter, keeping back 20 g.", "60 g butter"),
    ("Add 60 g butter, but only half at first.", "60 g butter"), ("Add 60 g butter at a push.", "60 g butter"),
    ("Add 60 g butter, not quite.", "60 g butter"), ("Add a max of 60 g butter.", "60 g butter"),
    ("Add say 60 g butter.", "60 g butter"),
    ("Add 60 g butter, to taste.", "60 g butter"), ("Add 60 g butter to taste.", "60 g butter"),
    ("Add only 40 of the 60 g butter.", "60 g butter"), ("Add all but 10 g of the 60 g butter.", "60 g butter"),
    ("Add 60 g butter and another 20 g.", "60 g butter"), ("Add 60 g butter, then another 20 g once melted.", "60 g butter"),
    ("Add 60 g butter and a further 20 g.", "60 g butter"), ("Add 60 g butter and 20 g extra.", "60 g butter"),
    ("Add 60 g butter, at a pinch 80 g.", "60 g butter"), ("Add 60 g butter, a little under.", "60 g butter"),
    ("Add 60 g butter, a touch over.", "60 g butter"), ("Add 60 g butter, scant.", "60 g butter"),
    ("Add 60 g butter, generous.", "60 g butter"), ("Add 60 g butter, heaped.", "60 g butter"),
    ("Add 60 g butter at a stretch.", "60 g butter"), ("Add 60 g butter, bar a knob.", "60 g butter"),
    ("Add 60 g butter, keeping a knob back.", "60 g butter"),
    ("Add 60 g butter, a fraction under.", "60 g butter"), ("Add 60 g butter, a hair over.", "60 g butter"),
    ("Add 60 g butter, well under.", "60 g butter"), ("Add 60 g butter, a little shy.", "60 g butter"),
    ("Add 60 g butter, short of a knob.", "60 g butter"), ("Add 60 g butter, setting aside a knob.", "60 g butter"),
    ("Add 60 g butter, leaving a knob behind.", "60 g butter"), ("Add 60 g butter, holding a knob back.", "60 g butter"),
    ("Add 60 g butter, as you like.", "60 g butter"), ("Add 60 g butter, as much as needed.", "60 g butter"),
    ("Add 60 g butter, to your liking.", "60 g butter"), ("Add 60 g butter, as per taste.", "60 g butter"),
    ("Add 60 g butter (adjust to taste).", "60 g butter"), ("Add 60 g butter, adjusting as needed.", "60 g butter"),
    ("Add 60 g butter (as needed).", "60 g butter"), ("Add 60 g butter, as desired.", "60 g butter"), ("Add close to 60 g butter.", "60 g butter"),
    ("Add a healthy 60 g butter.", "60 g butter"), ("Add roughly 60 g butter.", "60 g butter"),
])
def test_a_marked_amount_hedged_or_cut_short_stays_blocked(client, step, text):
    auth, recipe, conversion = split_one(client, "100 g butter", step, "100", "g", "60")
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, text)]).json()
    assert any("is not stated" in reason for reason in saved["blockers"]), saved["blockers"]
    assert decide(client, auth, saved).status_code == 422


@pytest.mark.parametrize("step", ["Add some of the 60 g butter.", "Add half of the 60 g butter."])
def test_a_marked_amount_of_which_only_part_is_used_stays_blocked(client, step):
    auth, recipe, conversion = split_one(client, "100 g butter", step, "100", "g", "60")
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, step.rstrip("."))]).json()
    assert any("is not stated" in reason for reason in saved["blockers"]), saved["blockers"]


@pytest.mark.parametrize("step", [
    "Melt 60 g (2 oz) butter.", "Melt 60 g (about 2 oz) butter.", "Add 60 g diced butter.",
    "Add 60 g cubed cold butter.", "Use 60 g of room-temperature butter.",
])
def test_a_marked_amount_reads_past_a_second_measure_or_a_preparation(client, step):
    auth, recipe, conversion = split_one(client, "100 g butter", step, "100", "g", "60")
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, step.rstrip("."))]).json()
    assert saved["blockers"] == [], saved["blockers"]


@pytest.mark.parametrize("step", ["Add 60 g peanut butter.", "Add 60 g (or 80 g) butter."])
def test_a_marked_amount_of_another_food_or_an_alternative_stays_blocked(client, step):
    auth, recipe, conversion = split_one(client, "100 g butter", step, "100", "g", "60")
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, step.rstrip("."))]).json()
    assert any("is not stated" in reason for reason in saved["blockers"]), saved["blockers"]


def test_a_marked_amount_is_not_read_twice_from_one_name(client):
    auth, recipe, conversion = split_one(client, "100 g butter", "Add 60 g butter, 80 g now.", "100", "g", "80")
    saved = marked(client, auth, conversion, conversion["document"],
                   [passage(conversion, "Add 60 g butter, 80 g now")]).json()
    assert any("is not stated" in reason for reason in saved["blockers"]), saved["blockers"]


def test_a_change_keeps_what_it_leaves_out(client):
    auth = register(client)
    recipe = save(client, auth, butter_document())
    opened = start(client, auth, recipe).json()
    saved = change(client, auth, opened, butter_split(recipe)).json()
    url = "/api/engineering-conversions/" + opened["id"]
    kept = client.patch(url, headers=auth, json={"operation_id": "none", "version": saved["version"]})
    assert kept.status_code == 200 and kept.json()["document"] == saved["document"]
    for name in ("document", "passages", "resolutions", "drafted_from"):
        refused = client.patch(url, headers=auth, json={"operation_id": name, "version": saved["version"], name: None})
        assert refused.status_code == 422, name


@pytest.mark.parametrize("step", [
    # One amount for several places, or for another version of the recipe.
    "Put 60 g butter in all the tins.", "Put 60 g butter in the tins.",
    "For a larger cake, use 60 g butter.", "For a crisp crust, use 60 g butter.",
    "In a larger tin, use 60 g butter.", "Use 60 g butter for the larger cake.",
    # A second place that is only named.
    "Put 60 g butter in the first tin. Then the second tin.", "Put 60 g butter in a tin. Now the other one.",
    "Put 60 g butter in a tin, then another tin.",
    "Put 60 g butter in the first tin, then the next tin.", "Put 60 g butter in a tin. Then the last tin.",
    "Put 60 g butter in a tin. Then the remaining tins.", "Put 60 g butter in a tin. Then tin two.",
    "Put 60 g butter in a tin. Then the 2nd tin.", "Put 60 g butter in a tin. Then one more tin.",
    "Put 60 g butter in a tin. Then the other.", "Put 60 g butter in a tin, then in another tin.",
    "Put 60 g butter in a tin. Then the rest of the tins.", "Put 60 g butter in a tin, then your second tin.",
    # An amount without a food can be more of the same.
    "Melt 60 g butter and 20 g to finish.", "Melt 60 g butter. Add the remaining 60 g.",
    "Melt 60 g butter and 20 g before serving.", "Melt 60 g butter. Add the last 20 g gradually.",
    "Melt 60 g butter. Stir in another 20 g at the end.", "Melt 60 g butter, then 20 g for the top.",
    "Melt 60 g butter. Finish with 20 g of it.",
    "Melt 60 g butter. Add the remaining 1.",
])
def test_an_amount_the_step_may_mean_differently_is_not_read(client, step):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", "60")
    assert any("is not stated" in reason for reason in conversion["blockers"])


@pytest.mark.parametrize("step", [
    "In a pan, melt 60 g butter. Stir in 25 g sugar.", "Melt 60 g butter for 2 minutes, then the rest.",
    "Melt another 60 g butter.", "Melt 60 g butter for the next 5 minutes.",
    "For the sauce, melt 60 g butter.", "For your sauce, melt 60 g butter.", "For 2 minutes, whisk 60 g butter.", "Rub 60 g butter into the all-purpose flour.",
    "Melt 60 g butter. In another bowl, whisk the eggs.", "Melt 60 g butter. In a second bowl, whisk the eggs.",
    "Melt 60 g butter. Cook one side, then flip and cook the other side.", "Melt 60 g butter. Chill until the next day.",
    "Melt 60 g butter. Cook for another minute.", "Melt 60 g butter. Add the remaining butter.",
    "Melt 60 g butter, then the eggs.", "Melt 60 g butter. Add the other ingredients.",
    "Melt 60 g butter. Add the sugar (25 g).", "Melt 60 g butter. Add 2 cups of warm milk.",
    "Melt 60 g butter. Add 25 g (1 oz) sugar.", "Melt 60 g butter. Add 1 cup (about 250 ml) milk.",
    "Melt 60 g butter. Add 1 tsp. salt.", "Melt 60 g butter. Add 2 cups all-purpose flour.",
    "Melt 60 g butter. Add a 400 g can of tomatoes.", "Melt 60 g butter. Fry 100 g back bacon.",
    "Melt 60 g butter. Add the remaining 1/2 cup sugar.", "Melt 60 g butter. Add another 1 cup flour.", "Melt 60 g butter. Add the remaining 1.5 cups flour.",
    "Melt 60 g butter. Baste for the last 5 to 10 minutes.", "Melt 60 g butter. Whisk the eggs in another bowl.",
    "Melt 60 g butter. In another bowl whisk the eggs.", "Melt 60 g butter. Ladle into bowls.",
    "Melt 60 g butter. Leave to cool in the tins for 10 minutes.", "Melt 60 g butter. Fry on one side, then the other.",
    "Melt 60 g butter. Add 1 tbsp. Dijon mustard.", "Melt 60 g butter. Simmer until reduced to 1 cup.",
    "Melt 60 g butter. Add enough milk to make 300 ml.", "Melt 60 g butter. Cool in the pan 5 minutes.",
    "Melt 60 g butter. Grease one 8-inch square pan.", "Melt 60 g butter. Lay a second layer of pastry on top.",
    "Melt 60 g butter. Cook for 2 minutes on one side and 1 minute on the other.",
    "Melt 60 g butter. Grease another tin.", "Melt 60 g butter. Line a second tray with paper.",
    "Melt 60 g butter. Stir in vanilla extract, 1 tsp.", "Melt 60 g butter. Add 100 g cold, cubed cheese.",
    "Melt 60 g butter with the sugar until all the sugar has dissolved.",
])
def test_ordinary_wording_around_an_amount_does_not_block_it(client, step):
    auth, recipe, conversion = split_one(client, "200 g butter", step, "200", "g", "60")
    assert conversion["blockers"] == []


def marked_among_others(client, step, text):
    """Butter split 60 g and the rest, in a recipe that also has flour and eggs."""
    auth = register(client)
    recipe = save(client, auth, {"title": "Among others", "ingredients": [
        {"text": "200 g butter"}, {"text": "300 g flour"}, {"text": "3 eggs"}],
        "steps": [{"text": step}, {"text": "Then add the rest."}]})
    _split_reasons(client, auth, recipe, "200 g butter", "60")
    [listed] = client.get(f"/api/recipes/{recipe['id']}/engineering-conversions", headers=auth).json()["engineering_conversions"]
    conversion = client.get("/api/engineering-conversions/" + listed["id"], headers=auth).json()
    assert any("60 is not stated" in reason for reason in conversion["blockers"])
    saved = marked(client, auth, conversion, conversion["document"], [passage(conversion, text)]).json()
    return [reason for reason in saved["blockers"] if "60 is not stated" in reason]


@pytest.mark.parametrize("step,text", [
    ("Add 60 g butter, then the eggs, 1 at a time.", "60 g butter"),
    ("Add 60 g butter, then the eggs, one at a time.", "60 g butter"),
    ("Add 60 g firmly packed butter, then stir again.", "60 g firmly packed butter"),
])
def test_a_marked_amount_is_read_past_the_next_food(client, step, text):
    assert marked_among_others(client, step, text) == []


@pytest.mark.parametrize("step,text", [
    # A range, a ratio to scale, or food for the flour: the wording is the same.
    ("Add 60 g butter to 80 g.", "60 g butter"), ("Add 60 g butter to 80 g butter.", "60 g butter"),
    ("Allow 60 g butter to 100 g flour.", "60 g butter"), ("Add 60 g butter to 200 g flour.", "60 g butter"),
    ("Add 60 g butter, 1 at a time.", "60 g butter"), ("Add 60 g butter, then stir, 1 at a time.", "60 g butter"),
    ("Add 60 g butter, then the eggs, 1 more at a time.", "60 g butter"),
    ("Add 60 g butter, then the eggs, 1 at a time, or 80 g.", "60 g butter"),
    ("Add 60 g butter to the bowls of flour, 1 at a time.", "60 g butter"),
    # What comes from the butter can be its fat, or what is thrown away.
    ("Pour off 60 g from the butter.", "60 g from the butter"), ("Take 60 g from the butter.", "60 g from the butter"),
    ("Add 60 g of Irish butter.", "60 g of Irish butter"),
])
def test_a_marked_amount_with_two_meanings_stays_blocked(client, step, text):
    assert marked_among_others(client, step, text)
