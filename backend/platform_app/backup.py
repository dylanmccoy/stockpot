"""Platform SQLite backup, status, validation, staged restore, and migration rehearsal.

Uses SQLite's online backup API via hidden temp files, verifies integrity, foreign keys,
schema version, and every compressed source_blobs SHA-256 digest before publishing or
staging a restore. Never restores over an existing/live database path.
Automated retention expiry is intentionally deferred to P31 (policy is indefinite).
"""

from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sqlite3
from typing import Any, Sequence
import zlib

from platform_app.capture import MAX_BYTES
from platform_app.database import CURRENT_SCHEMA_VERSION, SCHEMA_TABLES

SCHEMA_V2_VERSION = 2
SCHEMA_CURRENT_VERSION = CURRENT_SCHEMA_VERSION
MANIFEST_SCHEMA_VERSION = 1
RETENTION_POLICY = "indefinite"
from platform_app.catalog_schema import CATALOG_TABLES
from platform_app.stock_schema import STOCK_TABLES
from platform_app.grocery_schema import GROCERY_TABLES
from platform_app.stage_schema import STAGE_TABLES

from platform_app.learning_schema import LEARNING_TABLES

from platform_app.view_schema import VIEW_TABLES

SCHEMA_V16_TABLES = SCHEMA_TABLES - VIEW_TABLES
SCHEMA_V15_TABLES = SCHEMA_V16_TABLES - {"conversions"}
SCHEMA_V14_TABLES = SCHEMA_V15_TABLES - {"owned_jobs", "owned_job_grants"}
SCHEMA_V13_TABLES = SCHEMA_V14_TABLES - {"household_measurement_settings"}
SCHEMA_V12_TABLES = SCHEMA_V13_TABLES - LEARNING_TABLES
SCHEMA_V11_TABLES = SCHEMA_V12_TABLES - STAGE_TABLES
SCHEMA_V10_TABLES = SCHEMA_V11_TABLES - {"cook_reviews", "cook_records"}
SCHEMA_V9_TABLES = SCHEMA_V10_TABLES - GROCERY_TABLES
SCHEMA_V8_TABLES = SCHEMA_V9_TABLES - STOCK_TABLES
SCHEMA_V7_TABLES = SCHEMA_V8_TABLES - {"cook_plans"}
SCHEMA_V6_TABLES = SCHEMA_V7_TABLES - {"measurement_evidence", "measurement_preferences"}
SCHEMA_V5_TABLES = SCHEMA_V6_TABLES - {"personal_display_preferences"}
SCHEMA_V4_TABLES = SCHEMA_V5_TABLES - CATALOG_TABLES
SCHEMA_V3_TABLES = SCHEMA_V4_TABLES - {"purge_authorizations", "lifecycle_operations"}
SCHEMA_V2_TABLES = SCHEMA_V3_TABLES - {"prompt_exchanges"}
SCHEMA_V1_TABLES = SCHEMA_V2_TABLES - {"source_blobs", "import_sources", "imports",
    "import_drafts", "import_runs", "import_operations"}


class BackupError(Exception):
    """A backup failed; no new archive was published and existing snapshots are untouched."""


class RestoreError(Exception):
    """A validation, staged restore, or migration rehearsal failed; target was not modified."""


def _sha256_file(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
            size += len(chunk)
    return digest.hexdigest(), size


def _safe_snapshot_path(manifest_dir: Path, filename: str) -> Path:
    if not isinstance(filename, str) or not filename.strip():
        raise RestoreError("Manifest snapshot_file must be a non-empty string.")
    base = manifest_dir.resolve()
    target = (base / filename).resolve()
    if target.parent != base or not target.is_file():
        raise RestoreError(f"Snapshot file missing or escapes archive directory: {filename!r}")
    return target


def _inspect_sqlite(
    db_path: Path,
    *,
    max_supported_version: int = SCHEMA_CURRENT_VERSION,
) -> dict[str, Any]:
    """Validate integrity, schema version, foreign keys, and every source blob digest read-only."""
    try:
        conn = sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=30)
    except sqlite3.Error as exc:
        raise RestoreError(f"Cannot open SQLite snapshot {db_path.name}: {exc}") from exc
    try:
        integrity = conn.execute("PRAGMA integrity_check").fetchall()
        if integrity != [("ok",)]:
            raise RestoreError(f"SQLite integrity check failed: {integrity!r}")

        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
        }
        versions = conn.execute("SELECT version FROM platform_version").fetchall()
        if len(versions) != 1 or type(versions[0][0]) is not int:
            raise RestoreError(f"Invalid platform_version rows: {versions!r}")
        db_version = versions[0][0]
        if db_version < 1 or db_version > max_supported_version:
            raise RestoreError(
                f"Unsupported platform schema version {db_version} (max supported: {max_supported_version})"
            )

        required_tables = {
            1: SCHEMA_V1_TABLES, 2: SCHEMA_V2_TABLES, 3: SCHEMA_V3_TABLES,
            4: SCHEMA_V4_TABLES, 5: SCHEMA_V5_TABLES, 6: SCHEMA_V6_TABLES,
            7: SCHEMA_V7_TABLES, 8: SCHEMA_V8_TABLES, 9: SCHEMA_V9_TABLES,
            10: SCHEMA_V10_TABLES, 11: SCHEMA_V11_TABLES, 12: SCHEMA_V12_TABLES,
            13: SCHEMA_V13_TABLES, 14: SCHEMA_V14_TABLES, 15: SCHEMA_V15_TABLES, 16: SCHEMA_V16_TABLES, 17: SCHEMA_TABLES,
        }.get(min(db_version, CURRENT_SCHEMA_VERSION))
        if required_tables is None:
            raise RestoreError(f"Unsupported platform schema version {db_version}")
        missing = sorted(required_tables - tables)
        if missing:
            raise RestoreError(f"Missing required platform tables: {missing}")

        fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk_errors:
            raise RestoreError(f"Foreign key check failed: {fk_errors[:5]!r}")

        # Verify every stored source_blobs row decompresses (bounded) and matches its SHA-256 and byte_size
        artifact_digests: list[str] = []
        for household_id, digest, compressed, byte_size in conn.execute(
            "SELECT household_id, digest, compressed, byte_size FROM source_blobs ORDER BY household_id, digest"
            if db_version >= 2 else "SELECT NULL, NULL, NULL, NULL WHERE 0"
        ):
            if not isinstance(compressed, (bytes, memoryview)):
                raise RestoreError(f"Invalid non-bytes blob payload for digest {digest!r}")
            if type(byte_size) is not int or byte_size < 0 or byte_size > MAX_BYTES:
                raise RestoreError(f"Invalid blob byte_size {byte_size!r} for digest {digest!r}")
            try:
                decompressor = zlib.decompressobj()
                raw = decompressor.decompress(bytes(compressed), max_length=byte_size + 1)
                if decompressor.unconsumed_tail or not decompressor.eof:
                    raise RestoreError(f"Blob exceeds declared byte_size or is truncated for digest {digest!r}")
                raw += decompressor.flush()
            except (zlib.error, TypeError) as exc:
                raise RestoreError(f"Corrupt compressed blob for digest {digest!r}: {exc}") from exc
            actual_digest = hashlib.sha256(raw).hexdigest()
            if actual_digest != digest or len(raw) != byte_size:
                raise RestoreError(
                    f"Blob digest/size mismatch for household {household_id!r}, digest {digest!r}"
                )
            artifact_digests.append(digest)

        table_counts = {
            table: conn.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
            for table in sorted(required_tables)
        }
        categories = {
            category: count
            for category, count in conn.execute(
                "SELECT category, count(*) FROM import_sources GROUP BY category ORDER BY category"
            ).fetchall()
        } if db_version >= 2 else {}
        pending_imports = conn.execute(
            "SELECT count(*) FROM imports WHERE state = 'review'"
        ).fetchone()[0] if db_version >= 2 else 0
        approved_imports = conn.execute(
            "SELECT count(*) FROM imports WHERE state = 'approved'"
        ).fetchone()[0] if db_version >= 2 else 0
        rejected_imports = conn.execute(
            "SELECT count(*) FROM imports WHERE state = 'rejected'"
        ).fetchone()[0] if db_version >= 2 else 0
    except sqlite3.Error as exc:
        raise RestoreError(f"SQLite validation failed for {db_path.name}: {exc}") from exc
    finally:
        conn.close()

    return {
        "platform_db_version": db_version,
        "table_counts": table_counts,
        "categories": categories,
        "artifact_digests": artifact_digests,
        "unique_artifact_count": len(set(artifact_digests)),
        "pending_imports_count": pending_imports,
        "approved_imports_count": approved_imports,
        "rejected_imports_count": rejected_imports,
        "observations_count": table_counts["observations"],
    }


def _online_copy(source: Path, dest: Path) -> None:
    src_conn = sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True, timeout=30)
    try:
        dst_conn = sqlite3.connect(dest, timeout=30)
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
    finally:
        src_conn.close()


def _create_private_temp(path: Path) -> None:
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)


def _publish_no_replace(tmp_path: Path, final_path: Path) -> None:
    """Atomically publish tmp_path at final_path without overwriting any existing file or symlink."""
    os.link(tmp_path, final_path)
    tmp_path.unlink(missing_ok=True)


def create_platform_backup(
    source_db: Path | str,
    dest_dir: Path | str,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Create a validated online SQLite backup and manifest in `dest_dir` atomically."""
    source_db = Path(source_db)
    dest_dir = Path(dest_dir)
    if not source_db.is_file():
        raise BackupError(f"Source database not found: {source_db}")

    try:
        dest_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(dest_dir, 0o700)
    except OSError as exc:
        raise BackupError(f"Cannot prepare backup directory {dest_dir}: {exc}") from exc

    ts = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    stamp = ts.strftime("%Y%m%dT%H%M%S%fZ")
    snapshot_name = f"platform-{stamp}.sqlite"
    manifest_name = f"platform-{stamp}.manifest.json"
    final_snapshot = dest_dir / snapshot_name
    final_manifest = dest_dir / manifest_name
    tmp_snapshot = dest_dir / f".{snapshot_name}.tmp"
    tmp_manifest = dest_dir / f".{manifest_name}.tmp"
    if final_snapshot.exists() or final_snapshot.is_symlink() or final_manifest.exists() or final_manifest.is_symlink():
        raise BackupError(f"Backup archive already exists for timestamp {stamp}")

    snapshot_published = False
    try:
        tmp_snapshot.unlink(missing_ok=True)
        tmp_manifest.unlink(missing_ok=True)
        _create_private_temp(tmp_snapshot)
        _online_copy(source_db, tmp_snapshot)
        metadata = _inspect_sqlite(tmp_snapshot)
        snap_sha256, snap_size = _sha256_file(tmp_snapshot)
        manifest = {
            "schema_version": MANIFEST_SCHEMA_VERSION,
            "created_at": ts.isoformat(),
            "retention_policy": RETENTION_POLICY,
            "automated_expiry": False,
            "snapshot_file": snapshot_name,
            "snapshot_sha256": snap_sha256,
            "byte_size": snap_size,
            **metadata,
        }
        _create_private_temp(tmp_manifest)
        tmp_manifest.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        # Publish snapshot first without overwriting, then manifest.
        _publish_no_replace(tmp_snapshot, final_snapshot)
        snapshot_published = True
        _publish_no_replace(tmp_manifest, final_manifest)
    except (OSError, sqlite3.Error, RestoreError) as exc:
        if snapshot_published:
            final_snapshot.unlink(missing_ok=True)
        tmp_snapshot.unlink(missing_ok=True)
        tmp_manifest.unlink(missing_ok=True)
        raise BackupError(f"Backup of {source_db} failed: {exc}") from exc

    return {
        "snapshot_path": str(final_snapshot),
        "manifest_path": str(final_manifest),
        "manifest": manifest,
    }


def validate_backup_archive(
    manifest_path: Path | str,
    *,
    max_supported_version: int = SCHEMA_CURRENT_VERSION,
) -> dict[str, Any]:
    """Validate a backup manifest, snapshot checksum/size, integrity, version, and blob digests."""
    manifest_path = Path(manifest_path)
    if not manifest_path.is_file():
        raise RestoreError(f"Backup manifest not found: {manifest_path}")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RestoreError(f"Corrupt backup manifest {manifest_path.name}: {exc}") from exc
    if not isinstance(manifest, dict):
        raise RestoreError("Backup manifest root must be a JSON object.")
    if manifest.get("schema_version") != MANIFEST_SCHEMA_VERSION:
        raise RestoreError(f"Unsupported backup manifest schema_version: {manifest.get('schema_version')!r}")

    snapshot_path = _safe_snapshot_path(manifest_path.parent, manifest.get("snapshot_file", ""))
    actual_sha, actual_size = _sha256_file(snapshot_path)
    if actual_sha != manifest.get("snapshot_sha256") or actual_size != manifest.get("byte_size"):
        raise RestoreError(
            f"Snapshot digest/size mismatch for {snapshot_path.name}"
        )

    metadata = _inspect_sqlite(snapshot_path, max_supported_version=max_supported_version)
    for key in (
        "platform_db_version",
        "table_counts",
        "categories",
        "artifact_digests",
        "pending_imports_count",
        "approved_imports_count",
        "rejected_imports_count",
        "observations_count",
    ):
        if metadata[key] != manifest.get(key):
            raise RestoreError(f"Manifest {key} does not match snapshot.")
    return {
        "valid": True,
        "snapshot_path": snapshot_path,
        "manifest_path": manifest_path,
        "manifest": manifest,
        "metadata": metadata,
    }


def backup_status(dest_dir: Path | str) -> dict[str, Any]:
    """Report backup inventory, retention policy, and archive health without mutating files."""
    dest_dir = Path(dest_dir)
    if not dest_dir.exists():
        return {
            "exists": False,
            "retention_policy": RETENTION_POLICY,
            "automated_expiry": False,
            "snapshot_count": 0,
            "healthy_count": 0,
            "corrupt_archives": [],
            "orphaned_temp_files": [],
            "latest": None,
        }

    manifests = sorted(dest_dir.glob("platform-*.manifest.json"), reverse=True)
    referenced_snapshots = set()
    orphaned_temps = sorted(p.name for p in dest_dir.glob(".*.tmp"))
    corrupt: list[dict[str, str]] = []
    healthy: list[dict[str, Any]] = []
    for m_path in manifests:
        try:
            validated = validate_backup_archive(m_path)
            referenced_snapshots.add(validated["snapshot_path"].name)
            healthy.append(
                {
                    "manifest_file": m_path.name,
                    "snapshot_file": validated["snapshot_path"].name,
                    "created_at": validated["manifest"].get("created_at"),
                    "snapshot_sha256": validated["manifest"].get("snapshot_sha256"),
                    "platform_db_version": validated["metadata"]["platform_db_version"],
                    "categories": validated["metadata"]["categories"],
                    "unique_artifact_count": validated["metadata"]["unique_artifact_count"],
                    "pending_imports_count": validated["metadata"]["pending_imports_count"],
                    "approved_imports_count": validated["metadata"]["approved_imports_count"],
                    "observations_count": validated["metadata"]["observations_count"],
                }
            )
        except RestoreError as exc:
            corrupt.append({"manifest_file": m_path.name, "error": str(exc)})

    orphaned_snapshots = sorted(
        p.name for p in dest_dir.glob("platform-*.sqlite") if p.name not in referenced_snapshots
    )
    return {
        "exists": True,
        "retention_policy": RETENTION_POLICY,
        "automated_expiry": False,
        "snapshot_count": len(manifests),
        "healthy_count": len(healthy),
        "corrupt_archives": corrupt,
        "orphaned_temp_files": orphaned_temps,
        "orphaned_snapshot_files": orphaned_snapshots,
        "latest": healthy[0] if healthy else None,
    }


def stage_restore(
    manifest_path: Path | str,
    target_path: Path | str,
    *,
    max_supported_version: int = SCHEMA_CURRENT_VERSION,
) -> dict[str, Any]:
    """Validate and restore a backup into a NEW staged path (never over an existing/live DB).

    Clears all `sessions` rows in the staged copy so captured or revoked tokens cannot replay.
    """
    target_path = Path(target_path)
    if target_path.exists() or target_path.is_symlink():
        raise RestoreError(
            f"Refusing to restore over existing path {target_path}; choose a new staged path."
        )

    validated = validate_backup_archive(
        manifest_path,
        max_supported_version=max_supported_version,
    )
    snapshot_path: Path = validated["snapshot_path"]
    try:
        target_path.parent.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise RestoreError(f"Cannot create staged restore directory {target_path.parent}: {exc}") from exc

    tmp_path = target_path.parent / f".{target_path.name}.tmp"
    try:
        tmp_path.unlink(missing_ok=True)
        _create_private_temp(tmp_path)
        _online_copy(snapshot_path, tmp_path)
        conn = sqlite3.connect(tmp_path, timeout=30)
        try:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("BEGIN IMMEDIATE")
            cleared_sessions = conn.execute("DELETE FROM sessions").rowcount
            conn.commit()
        finally:
            conn.close()
        _inspect_sqlite(tmp_path, max_supported_version=max_supported_version)
        _publish_no_replace(tmp_path, target_path)
    except (OSError, sqlite3.Error, RestoreError) as exc:
        tmp_path.unlink(missing_ok=True)
        raise RestoreError(f"Staged restore failed: {exc}") from exc

    return {
        "target_path": str(target_path),
        "cleared_sessions": cleared_sessions,
        "platform_db_version": validated["metadata"]["platform_db_version"],
        "table_counts": validated["metadata"]["table_counts"],
        "categories": validated["metadata"]["categories"],
        "unique_artifact_count": validated["metadata"]["unique_artifact_count"],
    }


def rehearse_migration(
    manifest_path: Path | str,
    target_path: Path | str,
    migration_sql: Sequence[str],
    *,
    target_version: int,
) -> dict[str, Any]:
    """Restore a backup into a disposable path and rehearse a forward migration atomically."""
    if not migration_sql:
        raise RestoreError("migration_sql must contain at least one statement.")
    staged = stage_restore(manifest_path, target_path)
    db_path = Path(staged["target_path"])
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("BEGIN IMMEDIATE")
        try:
            for statement in migration_sql:
                conn.execute(statement)
            versions = conn.execute("SELECT version FROM platform_version").fetchall()
            if versions != [(target_version,)]:
                raise RestoreError(
                    f"Migration did not set platform_version to {target_version}: got {versions!r}"
                )
            integrity = conn.execute("PRAGMA integrity_check").fetchall()
            if integrity != [("ok",)]:
                raise RestoreError(f"Post-migration integrity check failed: {integrity!r}")
            fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
            if fk_errors:
                raise RestoreError(f"Post-migration foreign key check failed: {fk_errors[:5]!r}")
            conn.commit()
        except BaseException as exc:
            conn.rollback()
            if not isinstance(exc, Exception):
                raise
            if isinstance(exc, RestoreError):
                raise
            raise RestoreError(f"Migration rehearsal rolled back: {exc}") from exc
    finally:
        conn.close()

    metadata = _inspect_sqlite(db_path, max_supported_version=target_version)
    return {
        "target_path": str(db_path),
        "from_version": staged["platform_db_version"],
        "to_version": metadata["platform_db_version"],
        "table_counts": metadata["table_counts"],
    }
