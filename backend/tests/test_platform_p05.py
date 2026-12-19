"""P05 backup, status, reference-aware deletion, interrupted capture, staged restore, and migration rehearsal."""

import hashlib
import json
from pathlib import Path
import sqlite3
import zlib

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app.backup import (
    BackupError,
    RestoreError,
    backup_status,
    create_platform_backup,
    rehearse_migration,
    stage_restore,
    validate_backup_archive,
)
from platform_app.database import write_transaction
from platform_app.main import create_app
from tests.test_platform_p01 import register
from tests.test_platform_p02 import capture, decision

SHARED_HTML = b"""<html><h1>Shared Bread</h1><h2>Ingredients</h2><h3>Dough</h3>
<ul><li>2 cups flour</li><li>1 tsp salt</li><li>1 tsp salt</li></ul>
<h2>Directions</h2><ol><li>Mix well.</li><li>Bake at 375 degrees.</li></ol></html>"""

UNIQUE_HTML = b"""<html><h1>Unique Soup</h1><h2>Ingredients</h2><ul><li>Water</li></ul>
<h2>Directions</h2><ol><li>Simmer.</li></ol></html>"""


def _seed_populated_installation(tmp_path: Path):
    """Build a populated disposable v2 installation with shared artifacts, pending import, and evidence."""
    db_path = tmp_path / "live" / "platform.sqlite"
    app = create_app(db_path, "fixture-code")
    with TestClient(app) as client:
        alice = register(client, "alice")
        bob = register(client, "bob")

        # Two recipes sharing the exact same artifact bytes (same source_blobs digest)
        imp1 = capture(client, alice, key="shared-1", body=SHARED_HTML, **{"X-Source-Origin": "https://example.org/bread"}).json()
        imp2 = capture(client, alice, key="shared-2", body=SHARED_HTML, **{"X-Source-Origin": "https://example.org/bread-copy"}).json()
        assert imp1["source"]["digest"] == imp2["source"]["digest"]

        app1 = decision(client, alice, imp1, "approve", "app-1").json()
        app2 = decision(client, alice, imp2, "approve", "app-2").json()

        # One pending import with a manual correction
        pending = capture(client, alice, key="pending-1", body=UNIQUE_HTML).json()
        corrected_doc = {**pending["document"], "title": "Pending Unique Soup"}
        pending = client.put(
            f"/api/imports/{pending['id']}",
            json={"operation_id": "corr-1", "revision": pending["revision"], "document": corrected_doc},
            headers=alice,
        ).json()

        # Record a P04-style URL failure observation (evidence added since P02)
        with write_transaction(app.state.engine) as conn:
            conn.execute(
                text(
                    "INSERT INTO observations VALUES (:id, :hh, :actor, :op, :key, :env)"
                ),
                {
                    "id": "obs-url-fail",
                    "hh": conn.execute(text("SELECT household_id FROM users WHERE username = 'alice'")).scalar_one(),
                    "actor": conn.execute(text("SELECT id FROM users WHERE username = 'alice'")).scalar_one(),
                    "op": "url-fail-1",
                    "key": "import.url_failed",
                    "env": json.dumps({"action": "import.url_failed", "result": "blocked", "choice": "automatic"}),
                },
            )

        # Capture a separate unreferenced import (for unique deletion testing)
        lone = capture(client, alice, key="lone-1", body=b"<html><h1>Lone Salad</h1><h2>Ingredients</h2><ul><li>Greens</li></ul></html>").json()

        # Edit recipe 1 via P08 interchange so multi-revision history exists too
        r1 = client.get(f"/api/recipes/{app1['recipe_id']}", headers=alice).json()
        exp_json = json.loads(client.get(f"/api/recipes/{app1['recipe_id']}/export?format=json", headers=alice).json()["content"])
        exp_json["title"] = "Shared Bread (v2)"
        edited = client.put(
            f"/api/recipes/{app1['recipe_id']}/interchange",
            json={"operation_id": "p08-edit-1", "format": "json", "content": json.dumps(exp_json), "base_revision": r1["revision_id"]},
            headers=alice,
        )
        assert edited.status_code == 200

    app.state.engine.dispose()
    return {
        "db_path": db_path,
        "alice": alice,
        "bob": bob,
        "imp1": imp1,
        "imp2": imp2,
        "app1": app1,
        "app2": app2,
        "pending": pending,
        "lone": lone,
    }


def test_shared_artifact_deletion_isolation_and_rollback(tmp_path):
    state = _seed_populated_installation(tmp_path)
    app = create_app(state["db_path"], "fixture-code")
    try:
        with TestClient(app) as client:
            alice, bob = state["alice"], state["bob"]
            imp1, imp2, lone = state["imp1"], state["imp2"], state["lone"]

            # Cross-household deletion is refused (404) and unauthenticated is refused (401)
            assert client.delete(
                f"/api/imports/{imp1['id']}",
                headers={"X-Operation-Key": "no-auth"},
            ).status_code == 401
            assert client.delete(
                f"/api/imports/{imp1['id']}",
                headers={**bob, "X-Operation-Key": "bob-del"},
            ).status_code == 404

            # Reusing a capture X-Operation-Key across DELETE returns 409 (unified import_operations)
            assert client.delete(
                f"/api/imports/{imp1['id']}",
                headers={**alice, "X-Operation-Key": "shared-1"},
            ).status_code == 409

            # Rollback when import.deleted observation fails
            with write_transaction(app.state.engine) as conn:
                conn.exec_driver_sql(
                    "CREATE TRIGGER fail_del_obs BEFORE INSERT ON observations "
                    "WHEN NEW.event_key = 'import.deleted' BEGIN SELECT RAISE(ABORT, 'fixture'); END"
                )
            with pytest.raises(IntegrityError):
                client.delete(
                    f"/api/imports/{imp1['id']}",
                    headers={**alice, "X-Operation-Key": "del-rollback"},
                )
            assert client.get(f"/api/imports/{imp1['id']}", headers=alice).status_code == 200
            with write_transaction(app.state.engine) as conn:
                conn.exec_driver_sql("DROP TRIGGER fail_del_obs")

            # Deleting one reference of a shared artifact preserves source_blobs and the other reference
            del1 = client.delete(
                f"/api/imports/{imp1['id']}",
                headers={**alice, "X-Operation-Key": "del-shared-1"},
            )
            assert del1.status_code == 200
            body1 = del1.json()
            assert body1["source_deleted"] is True
            assert body1["blob_deleted"] is False
            assert body1["remaining_blob_references"] == 1
            # Idempotent retry returns identical receipt
            retry = client.delete(
                f"/api/imports/{imp1['id']}",
                headers={**alice, "X-Operation-Key": "del-shared-1"},
            )
            assert retry.status_code == 200
            assert retry.json() == body1

            # Second import's source bytes and BOTH approved recipes remain intact
            assert client.get(f"/api/imports/{imp2['id']}/source", headers=alice).content == SHARED_HTML
            assert client.get(f"/api/recipes/{state['app1']['recipe_id']}", headers=alice).status_code == 200
            assert client.get(f"/api/recipes/{state['app2']['recipe_id']}", headers=alice).status_code == 200

            # Deleting the unreferenced lone import removes its unique blob cleanly
            del_lone = client.delete(
                f"/api/imports/{lone['id']}",
                headers={**alice, "X-Operation-Key": "del-lone"},
            )
            assert del_lone.status_code == 200
            assert del_lone.json()["blob_deleted"] is True
            assert del_lone.json()["remaining_blob_references"] == 0
            with app.state.engine.connect() as conn:
                # Shared blob + pending import's blob remain (lone's unique blob was pruned); retry recorded observation once
                assert conn.execute(text("SELECT count(*) FROM source_blobs")).scalar_one() == 2
                assert conn.execute(
                    text("SELECT count(*) FROM observations WHERE operation_id = 'del-shared-1' AND event_key = 'import.deleted'")
                ).scalar_one() == 1
    finally:
        app.state.engine.dispose()


def test_interrupted_capture_preserves_approved_content(tmp_path):
    db_path = tmp_path / "interrupt.sqlite"
    app = create_app(db_path, "fixture-code")
    try:
        with TestClient(app) as client:
            alice = register(client, "alice")
            ok = capture(client, alice, key="ok-1", body=SHARED_HTML).json()
            app_ok = decision(client, alice, ok, "approve", "app-ok").json()

            # Simulate interrupted capture during import_runs insert (after blob/source/import/draft writes)
            with write_transaction(app.state.engine) as conn:
                conn.exec_driver_sql(
                    "CREATE TRIGGER fail_run BEFORE INSERT ON import_runs "
                    "BEGIN SELECT RAISE(ABORT, 'interrupted'); END"
                )
            with pytest.raises(IntegrityError):
                capture(client, alice, key="interrupted-1", body=UNIQUE_HTML)

            # Approved recipe and original source remain untouched; zero partial blob/import persisted
            assert client.get(f"/api/recipes/{app_ok['recipe_id']}", headers=alice).status_code == 200
            assert client.get(f"/api/imports/{ok['id']}/source", headers=alice).content == SHARED_HTML
            with app.state.engine.connect() as conn:
                assert conn.execute(text("SELECT count(*) FROM imports")).scalar_one() == 1
                assert conn.execute(text("SELECT count(*) FROM source_blobs")).scalar_one() == 1
    finally:
        app.state.engine.dispose()


def test_backup_status_staged_restore_and_never_overwrites_live(tmp_path):
    state = _seed_populated_installation(tmp_path)
    backup_dir = tmp_path / "backups"

    # Delete one reference before backing up so backup contains both shared survival & deletion observation
    app = create_app(state["db_path"], "fixture-code")
    with TestClient(app) as client:
        assert client.delete(
            f"/api/imports/{state['imp1']['id']}",
            headers={**state["alice"], "X-Operation-Key": "pre-backup-del"},
        ).status_code == 200
    app.state.engine.dispose()

    created = create_platform_backup(state["db_path"], backup_dir)
    manifest = created["manifest"]
    assert manifest["retention_policy"] == "indefinite"
    assert manifest["automated_expiry"] is False
    assert manifest["platform_db_version"] == 11
    assert manifest["categories"] == {"recipe-source": 3}  # imp2, pending, lone
    assert manifest["pending_imports_count"] == 2  # pending + lone are both in 'review' state
    assert manifest["approved_imports_count"] == 1  # imp2 (imp1 was deleted)
    assert manifest["observations_count"] >= 4

    status = backup_status(backup_dir)
    assert status["snapshot_count"] == 1
    assert status["healthy_count"] == 1
    assert status["corrupt_archives"] == []
    assert status["retention_policy"] == "indefinite"
    assert status["automated_expiry"] is False

    # Never restore over an existing/live database path
    live_bytes_before = state["db_path"].read_bytes()
    with pytest.raises(RestoreError, match="existing path"):
        stage_restore(created["manifest_path"], state["db_path"])
    assert state["db_path"].read_bytes() == live_bytes_before

    # Dangling symlink must never be overwritten
    dangling = tmp_path / "dangling.sqlite"
    dangling.symlink_to(tmp_path / "nonexistent_target.sqlite")
    with pytest.raises(RestoreError, match="existing path"):
        stage_restore(created["manifest_path"], dangling)
    assert dangling.is_symlink()

    # Orphaned unmanifested snapshot is surfaced in backup_status
    (backup_dir / "platform-20990101T000000000000Z.sqlite").write_bytes(b"orphan")
    assert "platform-20990101T000000000000Z.sqlite" in backup_status(backup_dir)["orphaned_snapshot_files"]

    # Stage restore into a brand-new disposable installation
    staged_db = tmp_path / "staged" / "platform.sqlite"
    restored = stage_restore(created["manifest_path"], staged_db)
    assert restored["cleared_sessions"] >= 2  # alice + bob sessions cleared

    # Verify restored data through the real FastAPI app (fresh login required)
    reopened = create_app(staged_db, "fixture-code")
    try:
        with TestClient(reopened) as client:
            # Old token from snapshot is invalidated
            assert client.get("/api/recipes", headers=state["alice"]).status_code == 401
            login = client.post("/api/login", json={"username": "alice", "password": "password123"})
            assert login.status_code == 200
            fresh_auth = {"Authorization": "Bearer " + login.json()["token"]}

            recipes = client.get("/api/recipes", headers=fresh_auth).json()
            assert len(recipes) == 2
            # P03 groups and P08 revision 2 survive restore
            grouped = next(r for r in recipes if r["id"] == state["app1"]["recipe_id"])
            assert grouped["number"] == 2
            assert grouped["document"]["title"] == "Shared Bread (v2)"
            assert [g["title"] for g in grouped["document"]["ingredient_groups"]] == ["Dough"]
            assert any(r["id"] == state["app2"]["recipe_id"] for r in recipes)
            # Shared artifact survives deletion of imp1
            assert client.get(f"/api/imports/{state['imp2']['id']}/source", headers=fresh_auth).content == SHARED_HTML
            # Pending import and its manual correction survive restore
            pend = client.get(f"/api/imports/{state['pending']['id']}", headers=fresh_auth).json()
            assert pend["state"] == "review"
            assert pend["document"]["title"] == "Pending Unique Soup"
            # P04 URL failure observation survives restore
            with reopened.state.engine.connect() as conn:
                assert conn.execute(
                    text("SELECT count(*) FROM observations WHERE event_key = 'import.url_failed'")
                ).scalar_one() == 1
                assert conn.execute(
                    text("SELECT count(*) FROM observations WHERE event_key = 'import.deleted'")
                ).scalar_one() == 1
    finally:
        reopened.state.engine.dispose()


def test_corrupt_digest_version_and_interrupted_backup_rejected(tmp_path, monkeypatch):
    state = _seed_populated_installation(tmp_path)
    backup_dir = tmp_path / "backups"
    good = create_platform_backup(state["db_path"], backup_dir)
    manifest_path = Path(good["manifest_path"])
    snapshot_path = Path(good["snapshot_path"])

    # Interrupted backup leaves no partial archive and preserves existing snapshot
    def boom(_src, dst):
        Path(dst).write_bytes(b"partial-garbage")
        raise sqlite3.OperationalError("simulated disk error")

    monkeypatch.setattr("platform_app.backup._online_copy", boom)
    with pytest.raises(BackupError, match="simulated disk error"):
        create_platform_backup(state["db_path"], backup_dir)
    assert list(backup_dir.glob(".*.tmp")) == []
    assert backup_status(backup_dir)["healthy_count"] == 1

    # Restore monkeypatch via context (revert directly)
    monkeypatch.undo()

    # Corrupt snapshot digest mismatch fails before creating target
    bad_dir = tmp_path / "bad_digest"
    bad_dir.mkdir()
    bad_snap = bad_dir / snapshot_path.name
    bad_snap.write_bytes(snapshot_path.read_bytes() + b"tampered")
    bad_manifest = bad_dir / manifest_path.name
    bad_manifest.write_text(manifest_path.read_text(encoding="utf-8"), encoding="utf-8")
    target = tmp_path / "never_created.sqlite"
    with pytest.raises(RestoreError, match="digest/size mismatch"):
        stage_restore(bad_manifest, target)
    assert not target.exists()

    # Corrupt inner blob digest (even with matching archive SHA-256!) fails before creating target
    blob_dir = tmp_path / "bad_blob"
    blob_dir.mkdir()
    blob_snap = blob_dir / snapshot_path.name
    blob_snap.write_bytes(snapshot_path.read_bytes())
    with sqlite3.connect(blob_snap) as conn:
        conn.execute("UPDATE source_blobs SET compressed = ?", (zlib.compress(b"WRONG BYTES"),))
        conn.commit()
    blob_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    blob_data["snapshot_sha256"] = hashlib.sha256(blob_snap.read_bytes()).hexdigest()
    blob_data["byte_size"] = blob_snap.stat().st_size
    blob_manifest = blob_dir / manifest_path.name
    blob_manifest.write_text(json.dumps(blob_data), encoding="utf-8")
    with pytest.raises(RestoreError, match="Blob digest/size mismatch"):
        stage_restore(blob_manifest, target)
    assert not target.exists()

    # Unsupported future platform schema version (99) rejected
    ver_dir = tmp_path / "bad_ver"
    ver_dir.mkdir()
    ver_snap = ver_dir / snapshot_path.name
    ver_snap.write_bytes(snapshot_path.read_bytes())
    with sqlite3.connect(ver_snap) as conn:
        conn.execute("UPDATE platform_version SET version = 99")
        conn.commit()
    ver_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    ver_data["platform_db_version"] = 99
    ver_data["snapshot_sha256"] = hashlib.sha256(ver_snap.read_bytes()).hexdigest()
    ver_data["byte_size"] = ver_snap.stat().st_size
    ver_manifest = ver_dir / manifest_path.name
    ver_manifest.write_text(json.dumps(ver_data), encoding="utf-8")
    with pytest.raises(RestoreError, match="Unsupported platform schema version"):
        validate_backup_archive(ver_manifest)
    with pytest.raises(RestoreError, match="Unsupported platform schema version"):
        stage_restore(ver_manifest, target)
    assert not target.exists()

    # Non-bytes compressed blob (e.g. text in BLOB column) raises RestoreError (not TypeError)
    null_dir = tmp_path / "null_blob"
    null_dir.mkdir()
    null_snap = null_dir / snapshot_path.name
    null_snap.write_bytes(snapshot_path.read_bytes())
    with sqlite3.connect(null_snap) as conn:
        conn.execute("UPDATE source_blobs SET compressed = 'not-bytes'")
        conn.commit()
    null_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    null_data["snapshot_sha256"] = hashlib.sha256(null_snap.read_bytes()).hexdigest()
    null_data["byte_size"] = null_snap.stat().st_size
    null_manifest = null_dir / manifest_path.name
    null_manifest.write_text(json.dumps(null_data), encoding="utf-8")
    with pytest.raises(RestoreError, match="non-bytes"):
        validate_backup_archive(null_manifest)

    # Tampered manifest summary field rejected even with valid snapshot SHA-256
    tamper_dir = tmp_path / "tamper_summary"
    tamper_dir.mkdir()
    (tamper_dir / snapshot_path.name).write_bytes(snapshot_path.read_bytes())
    t_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    t_data["pending_imports_count"] = 999
    t_manifest = tamper_dir / manifest_path.name
    t_manifest.write_text(json.dumps(t_data), encoding="utf-8")
    with pytest.raises(RestoreError, match="pending_imports_count"):
        validate_backup_archive(t_manifest)

    # Path traversal in manifest snapshot_file rejected
    trav_dir = tmp_path / "trav"
    trav_dir.mkdir()
    trav_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    trav_data["snapshot_file"] = "../" + snapshot_path.name
    trav_manifest = trav_dir / manifest_path.name
    trav_manifest.write_text(json.dumps(trav_data), encoding="utf-8")
    with pytest.raises(RestoreError, match="escapes"):
        validate_backup_archive(trav_manifest)


def test_migration_rehearsal_succeeds_and_rolls_back_on_error(tmp_path):
    state = _seed_populated_installation(tmp_path)
    backup_dir = tmp_path / "backups"
    created = create_platform_backup(state["db_path"], backup_dir)

    # Successful rehearsal: version 11 -> 12 preserving all rows and blobs
    ok_target = tmp_path / "rehearse_ok" / "platform.sqlite"
    rehearsed = rehearse_migration(
        created["manifest_path"],
        ok_target,
        [
            "CREATE TABLE retention_notes (id TEXT PRIMARY KEY NOT NULL, note TEXT NOT NULL)",
            "UPDATE platform_version SET version = 12",
        ],
        target_version=12,
    )
    assert rehearsed["from_version"] == 11
    assert rehearsed["to_version"] == 12
    with sqlite3.connect(ok_target) as conn:
        assert conn.execute("SELECT version FROM platform_version").fetchone()[0] == 12
        assert conn.execute("SELECT count(*) FROM recipes").fetchone()[0] == 2

    # Failing migration rolls back atomically leaving staged DB at version 10
    fail_target = tmp_path / "rehearse_fail" / "platform.sqlite"
    with pytest.raises(RestoreError, match="rolled back"):
        rehearse_migration(
            created["manifest_path"],
            fail_target,
            [
                "UPDATE platform_version SET version = 12",
                "INVALID SQL STATEMENT",
            ],
            target_version=12,
        )
    with sqlite3.connect(fail_target) as conn:
        assert conn.execute("SELECT version FROM platform_version").fetchone()[0] == 11
