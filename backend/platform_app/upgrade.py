"""Move a database file to the version this build uses. Only the `migrate` command does this.

The file itself is never changed, except that SQLite finishes a write that a crash interrupted. A copy of a
checked backup goes through the steps and then takes its place in one rename. Until then the original stays
where it is, so a failure or a kill at any step leaves it in use.
"""
from contextlib import closing, contextmanager, suppress
from datetime import datetime, timezone
import fcntl
import hashlib
import os
from pathlib import Path
import shutil
import signal
import sqlite3

from platform_app import backup, migrations
from platform_app.database import current_version, open_known, overwrite_deleted
from platform_app.schema import discard, side_files


class UpgradeError(Exception):
    """The file was not moved and is as it was."""


class InUse(UpgradeError):
    """Another process has the file open, or used it while the copy was made."""


def migrate(path: Path, archives: Path):
    """Bring a file to this build's version. Returns its version and, after a move, what it was and where that is.

    Raises schema.SchemaError for a file of no known version.
    """
    path, target = path.resolve(), current_version()
    connection, source = open_known(path)
    connection.close()
    if source.number == target.number:
        return {"version": target.label}
    if target.number is None or source.number is None:
        raise UpgradeError("this build's schema has no version file yet. Run `python -m scripts.freeze_schema`")
    # Someone who opens the file while it is held sends this signal, which would end the process.
    before = signal.signal(signal.SIGIO, signal.SIG_IGN)
    try:
        with path.open("rb") as original:
            return _move(path, original, Path(archives), source, target)
    except (OSError, sqlite3.Error, backup.RestoreError) as exc:
        raise UpgradeError(f"{path} was not changed: {exc}") from exc
    finally:
        signal.signal(signal.SIGIO, before)


def _move(path, original, archives, source, target):
    with _claimed(path, original):
        _delete_unfinished(path, original)
    _settle(path)
    with _claimed(path, original):
        content = _digest(original)

    made = backup.create_platform_backup(path, archives)
    archive = backup.validate_backup_archive(made["manifest_path"])
    copy = _unfinished(path)
    try:
        # Private from the start. The copy gets the permissions of the original when it is complete.
        os.close(os.open(copy, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        shutil.copyfile(archive["snapshot_path"], copy)
        _advance(copy, source, target)
        _give_owner(path, copy)
        backup.sync(copy)

        _settle(path)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        kept = path.with_name(f"{path.name}.version-{source.label}-{stamp}")
        with _claimed(path, original):
            if _digest(original) != content:
                raise InUse(f"in use: {path}. It changed while it was copied")
            if leftovers := side_files(path):
                raise UpgradeError(f"{leftovers[0]} is beside the database and would be applied to the "
                                   "new file. SQLite did not remove it, so find out what made it")
            if not _is_held(original):
                raise InUse(f"in use: {path}. Something opened it")
            os.link(path, kept)
            try:
                os.replace(copy, path)
            except OSError:
                if path.samefile(kept):
                    kept.unlink()
                raise
    finally:
        discard(copy)
    with suppress(OSError):  # The file has moved, whatever this says.
        backup.sync(path.parent)
    return {"version": target.label, "from": source.label, "archive": made["manifest_path"], "kept": str(kept)}


def _advance(copy, source, target):
    try:
        with closing(sqlite3.connect(copy, isolation_level=None)) as connection:
            overwrite_deleted(connection)
            migrations.advance(connection, source, target)
        backup.inspect(copy)
    except Exception as exc:  # A step is ordinary code and can fail in any way.
        raise UpgradeError(f"the step from version {source.label} to {target.label} failed: {exc}. "
                           "The database was not changed") from exc


def _give_owner(path, copy):
    """Let the same people use the new file, also when root runs the command."""
    wanted, found = path.stat(), copy.stat()
    if (wanted.st_uid, wanted.st_gid) != (found.st_uid, found.st_gid):
        os.chown(copy, wanted.st_uid, wanted.st_gid)
    shutil.copymode(path, copy)


@contextmanager
def _claimed(path, original):
    """Go on only while nobody else has the file open. Until the end, an attempt to open it waits.

    Linux gives a write lease only for a file that is open nowhere else, in this process or another.
    """
    try:
        fcntl.flock(original, fcntl.LOCK_EX | fcntl.LOCK_NB)  # Kept until the file is closed, for one move at a time.
        fcntl.fcntl(original, fcntl.F_SETLEASE, fcntl.F_WRLCK)
    except BlockingIOError as exc:
        raise InUse(f"in use: {path}. Stop the app and its worker, then run this again") from exc
    except PermissionError as exc:
        raise UpgradeError(f"only the owner of {path} can move it to a newer version") from exc
    except OSError as exc:
        raise UpgradeError(f"cannot tell whether {path} is in use, because this file system has no leases: "
                           f"{exc}") from exc
    try:
        if not os.path.samestat(os.fstat(original.fileno()), path.stat()):
            raise InUse(f"in use: {path}. Another file took its place")
        yield
    finally:
        fcntl.fcntl(original, fcntl.F_SETLEASE, fcntl.F_UNLCK)


def _is_held(original):
    """Whether nobody has tried to open the file since it was claimed. Linux ends a claim after 45 s."""
    return fcntl.fcntl(original, fcntl.F_GETLEASE) == fcntl.F_WRLCK


def _settle(path):
    """Let SQLite put what it left beside the file back into it and remove that. `open_known` checked the file."""
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("SELECT count(*) FROM sqlite_schema").fetchone()
        if connection.execute("PRAGMA journal_mode").fetchone() == ("delete",):
            # A write that was killed early leaves a journal with nothing to undo, which no read removes.
            # Going back to this mode does, and changes nothing in the file.
            connection.execute("PRAGMA journal_mode=PERSIST").fetchone()
            connection.execute("PRAGMA journal_mode=DELETE").fetchone()


def _digest(original):
    original.seek(0)
    return hashlib.file_digest(original, "sha256").hexdigest()


def _unfinished(path):
    return path.with_name(f".{path.name}.migrating")


def _delete_unfinished(path, original):
    """Remove what a killed run left: its copy, and a second name for the original."""
    discard(_unfinished(path))
    for name in path.parent.glob("*.version-*"):
        if name.name.startswith(f"{path.name}.version-") and os.path.samestat(name.stat(), os.fstat(original.fileno())):
            name.unlink()
