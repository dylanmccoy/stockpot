"""Platform SQLite backup, status, validation and staged restore.

Uses SQLite's online backup API via hidden temp files, verifies the complete definitions of the file's
version, integrity, foreign keys and every compressed source_blobs SHA-256 digest before publishing or
staging a restore. Never restores over an existing/live database path. Takes this version and earlier ones.
Automated retention expiry is intentionally deferred to P31 (policy is indefinite).
"""

from __future__ import annotations

from contextlib import contextmanager, suppress
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import time
from typing import Any
import zlib

from platform_app import build
from platform_app.capture import MAX_BYTES
from platform_app.database import is_other_version, open_known, overwrite_deleted
from platform_app.schema import SchemaError, discard, helper_tables, side_files

MANIFEST_SCHEMA_VERSION = 1
RETENTION_POLICY = "indefinite"
WAIT_FOR_ANOTHER = 30


class BackupError(Exception):
    """A backup failed; no new archive was published and existing snapshots are untouched."""


class RestoreError(Exception):
    """A validation or staged restore failed; target was not modified."""


class FolderInUse(BackupError):
    """Another backup or restore is still writing to the folder."""


class TargetInUse(RestoreError):
    """The path to restore to holds something already."""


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


def _open_compatible(db_path: Path) -> sqlite3.Connection:
    """Open a file of a known version read-only, naming the file and next step when it is incompatible."""
    try:
        return open_known(db_path)[0]
    except SchemaError as exc:
        raise RestoreError(
            f"Incompatible platform schema in {db_path.name}: {exc}. Use the build that created it."
        ) from exc
    except sqlite3.Error as exc:
        raise RestoreError(f"Cannot open SQLite snapshot {db_path.name}: {exc}") from exc


def inspect(db_path: Path) -> dict[str, Any]:
    """Validate the schema, integrity, foreign keys, and every source blob digest read-only."""
    conn = _open_compatible(db_path)
    try:
        integrity = conn.execute("PRAGMA integrity_check").fetchall()
        if integrity != [("ok",)]:
            raise RestoreError(f"SQLite integrity check failed: {integrity!r}")

        schema_identity = conn.execute("SELECT version FROM platform_version").fetchone()[0]

        fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk_errors:
            raise RestoreError(f"Foreign key check failed: {fk_errors[:5]!r}")

        # Verify every stored source_blobs row decompresses (bounded) and matches its SHA-256 and byte_size
        artifact_digests: list[str] = []
        for household_id, digest, compressed, byte_size in conn.execute(
            "SELECT household_id, digest, compressed, byte_size FROM source_blobs ORDER BY household_id, digest"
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

        helpers = helper_tables(conn)
        table_counts = {
            table: conn.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
            for (table,) in conn.execute(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name"
            ).fetchall() if table not in helpers
        }
        categories = {
            category: count
            for category, count in conn.execute(
                """SELECT category, count(*) FROM (SELECT category FROM import_sources
                   UNION ALL SELECT category FROM image_sources
                   UNION ALL SELECT 'recipe-picture' FROM recipe_pictures WHERE digest IS NOT NULL) GROUP BY category ORDER BY category"""
            ).fetchall()
        }
        pending_imports = conn.execute(
            "SELECT count(*) FROM imports WHERE state = 'review'"
        ).fetchone()[0]
        approved_imports = conn.execute(
            "SELECT count(*) FROM imports WHERE state = 'approved'"
        ).fetchone()[0]
        rejected_imports = conn.execute(
            "SELECT count(*) FROM imports WHERE state = 'rejected'"
        ).fetchone()[0]
    except sqlite3.Error as exc:
        raise RestoreError(f"SQLite validation failed for {db_path.name}: {exc}") from exc
    finally:
        conn.close()

    return {
        "platform_db_version": schema_identity,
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
    src_conn = _open_compatible(source)
    try:
        dst_conn = sqlite3.connect(dest, timeout=30)
        try:
            src_conn.backup(dst_conn)
            # The copy inherits write-ahead mode, which would leave side files beside the archive.
            dst_conn.execute("PRAGMA journal_mode=DELETE").fetchone()
        finally:
            dst_conn.close()
    finally:
        src_conn.close()


def _create_private_temp(path: Path) -> None:
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)


def sync(path: Path) -> None:
    """Wait until a file, or the names in a folder, are on the disk."""
    handle = os.open(path, os.O_RDONLY)
    try:
        os.fsync(handle)
    finally:
        os.close(handle)


def _publish_no_replace(tmp_path: Path, final_path: Path) -> None:
    """Atomically publish tmp_path at final_path without overwriting any existing file or symlink."""
    os.link(tmp_path, final_path)
    tmp_path.unlink(missing_ok=True)


@contextmanager
def _only_writer(folder: Path):
    """Hold the folder, so that every unfinished file in it was left by a run that is gone."""
    handle = os.open(folder, os.O_RDONLY)
    try:
        deadline = time.monotonic() + WAIT_FOR_ANOTHER
        while True:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError as exc:
                if time.monotonic() > deadline:
                    raise FolderInUse(f"in use: {folder}. Another backup or restore is still writing to it") from exc
                time.sleep(0.1)
        yield
    finally:
        os.close(handle)


def _delete_unfinished(folder: Path) -> None:
    """Remove what killed backups left. Only for the one that holds the folder."""
    for left in folder.glob(".platform-*.manifest.json.tmp"):
        manifest = folder / left.name.removeprefix(".").removesuffix(".tmp")
        if not manifest.exists():
            manifest.with_name(manifest.name.replace(".manifest.json", ".sqlite")).unlink(missing_ok=True)
        left.unlink()
    for left in folder.glob(".platform-*.sqlite.tmp*"):
        left.unlink()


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
        made_by = build.current()
        _open_compatible(source_db).close()  # Before the folder is made.
    except (build.UnknownBuild, RestoreError) as exc:
        raise BackupError(f"Backup of {source_db} failed: {exc}") from exc

    try:
        if not dest_dir.is_dir():
            dest_dir.mkdir(parents=True)
            os.chmod(dest_dir, 0o700)
        with _only_writer(dest_dir):
            _delete_unfinished(dest_dir)
            return _create(source_db, dest_dir, made_by, now)
    except OSError as exc:
        raise BackupError(f"Cannot prepare backup directory {dest_dir}: {exc}") from exc


def _create(source_db: Path, dest_dir: Path, made_by: str, now: datetime | None) -> dict[str, Any]:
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

    try:
        tmp_snapshot.unlink(missing_ok=True)
        tmp_manifest.unlink(missing_ok=True)
        _create_private_temp(tmp_snapshot)
        _online_copy(source_db, tmp_snapshot)
        metadata = inspect(tmp_snapshot)
        snap_sha256, snap_size = _sha256_file(tmp_snapshot)
        manifest = {
            "schema_version": MANIFEST_SCHEMA_VERSION,
            "build": made_by,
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
        sync(tmp_manifest)
        # Publish snapshot first without overwriting, then manifest.
        _publish_no_replace(tmp_snapshot, final_snapshot)
        _publish_no_replace(tmp_manifest, final_manifest)
        sync(dest_dir)
    except (OSError, sqlite3.Error, RestoreError) as exc:
        # Nobody else writes here meanwhile, and neither name existed. The manifest goes first, as it vouches for the other.
        for left in (final_manifest, final_snapshot, tmp_manifest):
            left.unlink(missing_ok=True)
        discard(tmp_snapshot)
        raise BackupError(f"Backup of {source_db} failed: {exc}") from exc

    return {
        "snapshot_path": str(final_snapshot),
        "manifest_path": str(final_manifest),
        "manifest": manifest,
    }


def validate_backup_archive(manifest_path: Path | str) -> dict[str, Any]:
    """Validate a backup manifest, snapshot checksum/size, schema, integrity, and blob digests."""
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

    made_by = manifest.get("build", "")
    if not isinstance(made_by, str) or not made_by.isprintable():
        raise RestoreError("Manifest build is not one line of text.")
    snapshot_path = _safe_snapshot_path(manifest_path.parent, manifest.get("snapshot_file", ""))
    try:
        actual_sha, actual_size = _sha256_file(snapshot_path)
    except OSError as exc:
        raise RestoreError(f"Cannot read {snapshot_path.name}: {exc}") from exc
    if actual_sha != manifest.get("snapshot_sha256") or actual_size != manifest.get("byte_size"):
        raise RestoreError(
            f"Snapshot digest/size mismatch for {snapshot_path.name}"
        )

    metadata = inspect(snapshot_path)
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


def newest_good_archive(folder: Path, now: datetime):
    """The newest archive that can be restored and its age, with why each newer one cannot.

    Nothing expires, so it reads no further than the first good one. Each problem is the manifest, whether the
    archive is damaged, and the reason. The other ones are of an unknown version or dated in the future.
    """
    problems = []
    for manifest_path in sorted(folder.glob("platform-*.manifest.json"), reverse=True):
        try:
            archive = validate_backup_archive(manifest_path)
            age = now - datetime.fromisoformat(archive["manifest"]["created_at"])
        except RestoreError as exc:
            unknown = isinstance(exc.__cause__, SchemaError) and is_other_version(exc.__cause__)
            problems.append((manifest_path, not unknown, str(exc)))
        except (KeyError, TypeError, ValueError):
            problems.append((manifest_path, True, "Backup manifest has no usable created_at."))
        else:
            if age.total_seconds() >= 0:
                return archive, age, problems
            problems.append((manifest_path, False, "It is dated in the future, so its age is unknown."))
    return None, None, problems


def _refuse_used(target_path: Path) -> None:
    if target_path.exists() or target_path.is_symlink():
        raise TargetInUse(
            f"Refusing to restore over existing path {target_path}; choose a new staged path."
        )
    if leftovers := side_files(target_path):
        raise TargetInUse(f"Refusing to restore beside {leftovers[0]}, which belongs to an earlier file and would "
                          "damage the restored one. Move it away or choose another path.")


def stage_restore(manifest_path: Path | str, target_path: Path | str) -> dict[str, Any]:
    """Validate and restore a backup into a NEW staged path (never over an existing/live DB).

    Clears all `sessions` rows in the staged copy so captured or revoked tokens cannot replay, and
    cancels open join codes, because one may have been used since the backup.
    """
    target_path = Path(target_path)
    _refuse_used(target_path)

    validated = validate_backup_archive(manifest_path)
    snapshot_path: Path = validated["snapshot_path"]
    try:
        target_path.parent.mkdir(parents=True, exist_ok=True)
        with _only_writer(target_path.parent):
            _refuse_used(target_path)
            cleared_sessions = _stage(snapshot_path, target_path)
    except OSError as exc:
        raise RestoreError(f"Cannot create staged restore directory {target_path.parent}: {exc}") from exc

    return {
        "target_path": str(target_path),
        "manifest": validated["manifest"],
        "cleared_sessions": cleared_sessions,
        "platform_db_version": validated["metadata"]["platform_db_version"],
        "table_counts": validated["metadata"]["table_counts"],
        "categories": validated["metadata"]["categories"],
        "unique_artifact_count": validated["metadata"]["unique_artifact_count"],
    }


def _stage(snapshot_path: Path, target_path: Path) -> int:
    """Put a copy that nobody is signed in to at an unused path. Returns how many sessions it ended."""
    tmp_path = target_path.parent / f".{target_path.name}.tmp"
    try:
        discard(tmp_path)
        _create_private_temp(tmp_path)
        _online_copy(snapshot_path, tmp_path)
        conn = sqlite3.connect(tmp_path, timeout=30)
        try:
            conn.execute("PRAGMA foreign_keys=ON")
            overwrite_deleted(conn)
            conn.execute("BEGIN IMMEDIATE")
            cleared_sessions = conn.execute("DELETE FROM sessions").rowcount
            conn.execute("UPDATE join_codes SET state = 'cancelled' WHERE state = 'open'")
            conn.commit()
        finally:
            conn.close()
        inspect(tmp_path)
        _publish_no_replace(tmp_path, target_path)
        with suppress(OSError):  # The file is there, whatever this says.
            sync(target_path.parent)
    except (OSError, sqlite3.Error, RestoreError) as exc:
        discard(tmp_path)
        raise RestoreError(f"Staged restore failed: {exc}") from exc

    return cleared_sessions
