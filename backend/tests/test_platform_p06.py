"""P06 revision lifecycle, isolation and transactional removal."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app.database import write_transaction
from tests.test_platform_p01 import app, client, register, save
from tests.platform_fixtures import as_saved, purge_preview


def action(client, auth, recipe, name, key, **fields):
    return client.post(f"/api/recipes/{recipe['id']}/{name}", headers=auth,
        json={"operation_id": key, "base_revision": recipe["revision_id"], **fields})


def test_compare_restore_and_fork(client, app):
    auth = register(client)
    first = save(client, auth, document={"title": "Soup", "ingredients": [
        {"text": "1 cup salt"}, {"text": "Salt"}, {"text": "Salt"}]}).json()
    doc = first["document"]
    doc["ingredients"].reverse()
    doc["ingredients"][2]["text"] = "2 cup salt"
    second = save(client, auth, "edit", doc, first["id"], first["revision_id"]).json()
    doc = second["document"]
    doc["ingredients"][0]["text"] = "Pepper"
    third = save(client, auth, "edit2", doc, first["id"], second["revision_id"]).json()
    base = "/api/recipes/" + first["id"]
    history = client.get(base + "/history", headers=auth).json()
    assert [r["number"] for r in history["revisions"]] == [3, 2, 1]
    diff = client.get(base + "/compare", headers=auth, params={
        "before": first["revision_id"], "after": third["revision_id"]}).json()["changes"]
    assert {"moved", "quantity", "replaced"} <= {d["kind"] for d in diff}
    restored = action(client, auth, third, "restore", "restore",
        revision_id=first["revision_id"], reason="Original").json()
    assert restored["number"] == 4
    assert restored["document"]["ingredients"][0]["text"] == "1 cup salt"
    fork_response = action(client, auth, restored, "variants", "fork", revision_id=second["revision_id"], title="New soup")
    assert fork_response.status_code == 201
    fork = fork_response.json()
    assert fork["source_revision_id"] == second["revision_id"]
    assert fork["id"] != first["id"]
    assert {l["id"] for l in fork["document"]["ingredients"]}.isdisjoint(
        l["id"] for l in second["document"]["ingredients"])
    assert action(client, auth, restored, "variants", "fork", revision_id=second["revision_id"], title="New soup").json() == fork
    fork["document"]["title"] = "Edited variant"
    assert save(client, auth, "fork-edit", fork["document"], fork["id"], fork["revision_id"]).status_code == 200
    assert as_saved(client.get(base, headers=auth).json()) == restored
    assert len(client.get(base + "/history", headers=auth).json()["related"]) == 2
    assert client.get(base + "/history", headers=auth).json()["revisions"][-1]["document"]["title"] == "Soup"
    assert action(client, auth, third, "restore", "stale", revision_id=first["revision_id"]).status_code == 409
    assert action(client, auth, restored, "restore", "foreign-rev", revision_id=fork["revision_id"]).status_code == 404


def test_archive_purge_dependencies_and_isolation(client):
    alice, bob = register(client), register(client, "bob")
    first = save(client, alice).json()
    variant = action(client, alice, first, "variants", "fork", revision_id=first["revision_id"]).json()
    assert action(client, bob, first, "archive", "foreign").status_code == 404
    assert client.get("/api/recipes/" + first["id"] + "/history", headers=bob).status_code == 404
    archived = action(client, alice, first, "archive", "archive").json()
    assert archived["archived"]
    assert [r["id"] for r in client.get("/api/recipes", headers=alice).json()["recipes"]] == [variant["id"]]
    assert len(client.get("/api/recipes?include_archived=true", headers=alice).json()["recipes"]) == 2
    assert save(client, alice, "edit-archived", first["document"], first["id"], first["revision_id"]).status_code == 409
    preview = purge_preview(client, "/api/recipes/" + first["id"], headers=alice)
    assert preview["variants"] == [variant["id"]]
    assert action(client, alice, archived, "purge", "blocked", preview_digest=preview["preview_digest"]).status_code == 409
    restored = action(client, alice, archived, "unarchive", "unarchive").json()
    assert restored["id"] == first["id"] and not restored.get("archived")
    archived_variant = action(client, alice, variant, "archive", "av").json()
    vpreview = purge_preview(client, "/api/recipes/" + variant["id"], headers=alice)
    assert action(client, alice, archived_variant, "purge", "wrong", preview_digest="wrong").status_code == 409
    removed = action(client, alice, archived_variant, "purge", "purge", preview_digest=vpreview["preview_digest"])
    assert removed.json() == {"removed": variant["id"]}
    assert action(client, alice, archived_variant, "purge", "purge", preview_digest=vpreview["preview_digest"]).json() == removed.json()
    assert client.get("/api/recipes/" + variant["id"], headers=alice).status_code == 404
    assert client.get("/api/recipes/" + first["id"], headers=alice).status_code == 200


def test_purge_rollback_and_concurrent_stale_head(client, app):
    auth = register(client)
    first = save(client, auth).json()
    def edit(i):
        with TestClient(app) as other:
            return save(other, auth, f"edit-{i}", {"title": f"Soup {i}"}, first["id"], first["revision_id"]).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(edit, range(2))) == [200, 409]
    current = client.get("/api/recipes/" + first["id"], headers=auth).json()
    assert action(client, auth, first, "archive", "stale-archive").status_code == 409
    archived = action(client, auth, current, "archive", "archive").json()
    preview = purge_preview(client, "/api/recipes/" + first["id"], headers=auth)
    with write_transaction(app.state.engine) as c:
        c.exec_driver_sql("CREATE TRIGGER fail_purge BEFORE DELETE ON recipes BEGIN SELECT RAISE(ABORT, 'fixture'); END")
    with pytest.raises(IntegrityError):
        action(client, auth, archived, "purge", "purge-fail", preview_digest=preview["preview_digest"])
    assert client.get("/api/recipes/" + first["id"] + "/history", headers=auth).status_code == 200
    with app.state.engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM purge_authorizations")).scalar_one() == 0


def test_purge_preserves_source_and_prevents_retry_resurrection(client, app):
    from tests.test_platform_p02 import capture, decision
    auth = register(client)
    draft = capture(client, auth).json()
    approved = decision(client, auth, draft, "approve", "approve").json()
    recipe = client.get("/api/recipes/" + approved["recipe_id"], headers=auth).json()
    second = capture(client, auth, key="capture-again").json()
    archived = action(client, auth, recipe, "archive", "archive").json()
    preview = purge_preview(client, "/api/recipes/" + recipe["id"], headers=auth)
    assert preview["preserved_imports"] == [draft["id"]]
    assert action(client, auth, archived, "purge", "remove", preview_digest=preview["preview_digest"]).status_code == 200
    assert action(client, auth, recipe, "archive", "archive").status_code == 410
    assert client.get("/api/imports/" + draft["id"] + "/source", headers=auth).status_code == 200
    assert client.get("/api/imports/" + second["id"] + "/source", headers=auth).status_code == 200
    created = save(client, auth, "manual").json()
    archived = action(client, auth, created, "archive", "archive-manual").json()
    preview = purge_preview(client, "/api/recipes/" + created["id"], headers=auth)
    assert action(client, auth, archived, "purge", "remove-manual", preview_digest=preview["preview_digest"]).status_code == 200
    assert save(client, auth, "manual").status_code == 410
    with app.state.engine.connect() as c:
        assert c.execute(text("SELECT count(*) FROM source_blobs")).scalar_one() == 1

def test_family_reason_observations_and_key_collisions(client, app):
    import json
    auth = register(client)
    first = save(client, auth).json()
    edited = save(client, auth, "edit", {"title": "New soup"}, first["id"], first["revision_id"]).json()
    assert action(client, auth, edited, "archive", "edit").status_code == 409
    variant = action(client, auth, edited, "variants", "fork-reason",
                     revision_id=first["revision_id"], reason="Try the original").json()
    assert action(client, auth, edited, "variants", "fork-reason",
                  revision_id=first["revision_id"], reason="Try the original").json() == variant
    assert save(client, auth, "fork-reason").status_code == 409
    family = client.get("/api/recipes", headers=auth).json()["recipes"]
    assert {r["family_id"] for r in family} == {first["id"]}
    history = client.get("/api/recipes/" + variant["id"] + "/history", headers=auth).json()
    assert history["revisions"][0]["reason"] == "Try the original"
    with app.state.engine.connect() as c:
        events = [json.loads(x) for x in c.execute(text("SELECT envelope FROM observations WHERE event_key='recipe.fork'")).scalars()]
    assert len(events) == 1
    assert events[0]["revision"] == first["revision_id"]
    assert events[0]["result"] == "variant:" + variant["id"]


def test_removed_import_approval_replay(client):
    from tests.test_platform_p02 import capture, decision
    auth = register(client)
    draft = capture(client, auth).json()
    approved = decision(client, auth, draft, "approve", "approve").json()
    recipe = client.get("/api/recipes/" + approved["recipe_id"], headers=auth).json()
    archived = action(client, auth, recipe, "archive", "archive").json()
    preview = purge_preview(client, "/api/recipes/" + recipe["id"], headers=auth)
    assert action(client, auth, archived, "purge", "remove", preview_digest=preview["preview_digest"]).status_code == 200
    replay = decision(client, auth, draft, "approve", "approve").json()
    assert replay["recipe_id"] is None and replay["recipe_removed"]
    assert client.get("/api/imports/" + draft["id"] + "/source", headers=auth).status_code == 200


def test_quantity_and_step_comparison():
    from platform_app.history import compare
    before = {"title": "Soup", "ingredients": [{"id": "a", "text": "½ cup salt"}],
              "steps": [{"id": "b", "text": "1 minute simmer"}]}
    after = {"title": "Soup", "ingredients": [{"id": "a", "text": "1 cup salt"}],
             "steps": [{"id": "b", "text": "2 minute simmer"}]}
    assert [c["kind"] for c in compare(before, after)] == ["quantity", "replaced"]

def test_quantity_ranges_and_reserved_keys(client):
    from platform_app.history import quantity_parts
    assert quantity_parts("1–2 cups salt") == ("1–2", "cups salt")
    assert quantity_parts("1–3 cups salt") == ("1–3", "cups salt")
    assert quantity_parts("1½ cups salt") == ("1½", "cups salt")
    assert quantity_parts("1 ½ cups salt") == ("1 ½", "cups salt")
    assert quantity_parts("1¾ cups salt") == ("1¾", "cups salt")
    assert quantity_parts("1g") == ("1", "g")
    auth = register(client)
    assert save(client, auth, "internal:forged").status_code == 422
    first = save(client, auth).json()
    assert action(client, auth, first, "archive", "internal:forged").status_code == 422


def test_read_snapshot_survives_concurrent_purge(client, app):
    from platform_app.database import read_transaction
    auth = register(client)
    first = save(client, auth).json()
    archived = action(client, auth, first, "archive", "archive").json()
    preview = purge_preview(client, "/api/recipes/" + first["id"], headers=auth)
    with app.state.engine.connect() as c:
        c.exec_driver_sql("PRAGMA journal_mode=WAL")
    with read_transaction(app.state.engine) as c:
        assert c.execute(text("SELECT count(*) FROM recipes")).scalar_one() == 1
        assert action(client, auth, archived, "purge", "purge", preview_digest=preview["preview_digest"]).status_code == 200
        assert c.execute(text("SELECT count(*) FROM recipes")).scalar_one() == 1
    assert client.get("/api/recipes", headers=auth).json()["recipes"] == []

def test_grouped_fork_restore_and_interchange_archive(client):
    auth = register(client)
    doc = {"title": "Bread", "ingredient_groups": [{"id": "temp:dough", "title": "Dough"}],
           "ingredients": [{"text": "Flour", "group": "temp:dough", "unresolved": True}],
           "instruction_groups": [{"id": "temp:bake", "title": "Bake"}],
           "steps": [{"text": "Bake", "group": "temp:bake", "optional": True}]}
    first = save(client, auth, document=doc).json()
    fork = action(client, auth, first, "variants", "fork", revision_id=first["revision_id"]).json()
    for groups, lines in (("ingredient_groups", "ingredients"), ("instruction_groups", "steps")):
        old_id = first["document"][groups][0]["id"]
        new_id = fork["document"][groups][0]["id"]
        assert new_id != old_id
        assert fork["document"][lines][0]["group"] == new_id
    edited = save(client, auth, "edit", {"title": "Plain bread"}, first["id"], first["revision_id"]).json()
    restored = action(client, auth, edited, "restore", "restore", revision_id=first["revision_id"]).json()
    assert restored["document"] == first["document"]
    archived = action(client, auth, restored, "archive", "archive").json()
    response = client.put("/api/recipes/" + first["id"] + "/interchange", headers=auth, json={
        "operation_id": "edit-yaml", "base_revision": archived["revision_id"],
        "format": "json", "content": '{"version":1,"title":"Changed"}'})
    assert response.status_code == 409

def test_semantic_history_comparison():
    from platform_app.history import compare
    old = {"version": 1, "title": "Soup", "ingredients": [{"id": "a", "text": "Salt"}], "steps": []}
    new = {"version": 1, "title": "Soup two",
           "ingredients": [{"id": "a", "text": "Salt", "group": None, "unresolved": False}],
           "steps": [], "ingredient_groups": [], "instruction_groups": []}
    assert [c["kind"] for c in compare(old, new)] == ["title"]
    groups = [{"id": "a", "title": "Dough"}, {"id": "b", "title": "Sauce"}]
    old["ingredient_groups"] = groups
    old["ingredients"][0]["group"] = "a"
    new["title"] = "Soup"
    new["ingredient_groups"] = [{"id": "c", "title": "Other"}, *groups]
    new["ingredients"][0]["group"] = "a"
    new["ingredients"][0]["unresolved"] = True
    changes = compare(old, new)
    assert [c["kind"] for c in changes] == ["added", "replaced"]
    assert changes[1]["before"]["group"] == "Dough"
    assert changes[1]["after"]["unresolved"] is True
    new["ingredient_groups"] = [{"id": "b", "title": "New sauce"}, groups[0]]
    assert {"moved", "replaced"} <= {c["kind"] for c in compare(old, new) if c.get("field") == "ingredient_groups"}


def test_backup_restores_archived_family(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore
    from platform_app.main import create_app
    app = create_app(tmp_path / "original.sqlite", "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        first = save(client, auth).json()
        fork = action(client, auth, first, "variants", "fork", revision_id=first["revision_id"]).json()
        action(client, auth, first, "archive", "archive")
    app.state.engine.dispose()
    backup = create_platform_backup(tmp_path / "original.sqlite", tmp_path / "backups")
    restored = stage_restore(backup["manifest_path"], tmp_path / "restored.sqlite")
    assert restored["platform_db_version"] == backup["manifest"]["platform_db_version"]
    copy = create_app(tmp_path / "restored.sqlite")
    with TestClient(copy) as client:
        assert client.get("/api/recipes", headers=auth).status_code == 401
        token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        auth = {"Authorization": "Bearer " + token}
        assert client.get("/api/recipes", headers=auth).json()["recipes"][0]["id"] == fork["id"]
        assert client.get("/api/recipes/" + first["id"] + "/history", headers=auth).status_code == 200
    copy.state.engine.dispose()

def test_legacy_group_promotion_is_not_a_content_change():
    from platform_app.history import compare
    old = {"title": "Bread", "ingredients": [{"id": "line", "text": "Flour", "group": "Dough"}], "steps": []}
    new = {"title": "Bread", "ingredient_groups": [{"id": "group", "title": "Dough"}],
           "ingredients": [{"id": "line", "text": "Flour", "group": "group", "unresolved": False}], "steps": []}
    assert compare(old, new) == []
    assert compare(new, old) == []


def test_prompt_exchange_dependencies_and_archived_edit_guard(client):
    auth = register(client)
    recipe = save(client, auth).json()
    base = "/api/recipes/" + recipe["id"]
    before = purge_preview(client, base, headers=auth)
    exchange = client.post(base + "/prompt-exchanges", headers=auth,
        json={"operation_id": "export-prompt"}).json()
    archived = action(client, auth, recipe, "archive", "archive").json()
    preview = purge_preview(client, base, headers=auth)
    assert preview["dependent_prompt_exchanges"] == [{"id": exchange["id"], "state": "exported"}]
    assert action(client, auth, archived, "purge", "old-confirm", preview_digest=before["preview_digest"]).status_code == 409
    assert action(client, auth, archived, "purge", "blocked-prompt", preview_digest=preview["preview_digest"]).status_code == 409
    assert client.post(base + "/prompt-exchanges/preview", headers=auth, json={}).status_code == 409
    assert client.post(base + "/prompt-exchanges", headers=auth, json={"operation_id": "new-export"}).status_code == 409
    exchange_base = "/api/prompt-exchanges/" + exchange["id"]
    assert client.post(exchange_base + "/validate", headers=auth,
        json={"format": "json", "response": "{}"}).status_code == 409
    assert client.post(exchange_base + "/approve", headers=auth,
        json={"operation_id": "approve-archived"}).status_code == 409
    assert client.get(exchange_base, headers=auth).json()["state"] == "exported"
    assert client.post(exchange_base + "/cancel", headers=auth,
        json={"operation_id": "cancel-archived"}).status_code == 200
    assert client.get(base, headers=auth).json()["revision_id"] == recipe["revision_id"]
    assert client.post(base + "/prompt-exchanges", headers=auth,
        json={"operation_id": "internal:reserved"}).status_code == 422


def test_backup_preserves_an_exported_prompt_exchange(tmp_path):
    from platform_app.backup import create_platform_backup, stage_restore
    from platform_app.main import create_app
    app = create_app(tmp_path / "original.sqlite", "fixture-code")
    with TestClient(app) as client:
        auth = register(client)
        recipe = save(client, auth).json()
        exchange = client.post("/api/recipes/" + recipe["id"] + "/prompt-exchanges", headers=auth,
                               json={"operation_id": "export"}).json()
        exchange = client.get("/api/prompt-exchanges/" + exchange["id"], headers=auth).json()
        assert (exchange["state"], exchange["base_revision"]) == ("exported", recipe["revision_id"])
    app.state.engine.dispose()
    backup = create_platform_backup(tmp_path / "original.sqlite", tmp_path / "backups")
    stage_restore(backup["manifest_path"], tmp_path / "restored.sqlite")
    copy = create_app(tmp_path / "restored.sqlite")
    with TestClient(copy) as client:
        token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        auth = {"Authorization": "Bearer " + token}
        assert client.get("/api/prompt-exchanges/" + exchange["id"], headers=auth).json() == exchange
        assert [r["id"] for r in client.get("/api/recipes", headers=auth).json()["recipes"]] == [recipe["id"]]  # not archived
    copy.state.engine.dispose()




def test_removal_preview_agrees_with_the_removal(client):
    auth = register(client)
    recipe = save(client, auth).json()
    base = "/api/recipes/" + recipe["id"]
    stale = client.post(base + "/purge/preview", headers=auth, json={"base_revision": "earlier"})
    assert (stale.status_code, stale.json()["detail"]["code"]) == (409, "recipe_changed")
    kept = purge_preview(client, base, headers=auth)
    refused = action(client, auth, recipe, "purge", "early", preview_digest=kept["preview_digest"])
    assert (refused.status_code, refused.json()["detail"]["message"]) == (409, kept["blocked_reason"])
    archived = action(client, auth, recipe, "archive", "archive").json()
    ready = purge_preview(client, base, headers=auth)
    assert ready["blocked_reason"] is None
    assert action(client, auth, archived, "purge", "gone", preview_digest=ready["preview_digest"]).status_code == 200
