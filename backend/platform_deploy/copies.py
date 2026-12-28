"""Keeps a copy of each backup in a second folder, on another disk.

This is a process of its own, because a drive that is gone can hold up whoever touches it. `supervise`, `status` and a
night only read what it noted in `run/copies.json`.
"""
from datetime import datetime, timedelta, timezone
import errno
import fcntl
import hashlib
import json
import os
import time

from platform_deploy import processes
from platform_deploy.installation import now, read_json, write
from platform_deploy.problems import DONE, FAILED, IN_USE, Problem
from platform_deploy.settings import clean_environment

MANIFEST, UNFINISHED = ".manifest.json", ".stockpot-unfinished"
FRESH = timedelta(hours=26)  # A day can have 25.
SILENT = timedelta(minutes=10)  # After this long the folder counts as one that does not answer.
CHUNK = 1024 * 1024


def noted(installation):
    """What the last look at the folder found. Nothing if another folder is set now."""
    found = read_json(installation.run / "copies.json") or {}
    return found if found.get("folder") == str(installation.settings.copies) else {}


def problem(installation):
    """What is wrong with the second folder, or None."""
    folder, found = installation.settings.copies, noted(installation)
    if not found:
        return f"nothing was copied to {folder} yet"
    began = found.get("began")
    if began and datetime.now().astimezone() - datetime.fromisoformat(began) > SILENT:
        return f"{folder} does not answer: copying there has not gone on since {began}"
    return found.get("problem")


def freshness_problem(installation):
    """Why the copies are not enough to risk an update, or None."""
    if wrong := problem(installation):
        return wrong
    newest = noted(installation).get("newest")
    if not newest or not timedelta(0) <= datetime.now(timezone.utc) - datetime.fromisoformat(newest["created_at"]) <= FRESH:
        return f"{installation.settings.copies} has no good copy of a backup from the last {FRESH.total_seconds() / 3600:g} hours"
    return None


def start(installation, launcher, log):
    return processes.start(installation.home, "copy", [launcher, installation.settings.file, "copy"], folder="/",
                           environment=clean_environment(), log=log)


def run(installation):
    """Copy what is missing. Exits 0 when each good backup has a good copy."""
    folder = installation.settings.copies
    if not folder:
        return [], DONE
    with open(installation.run / "copies.lock", "a", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Problem("the backups are being copied already", IN_USE) from None
        before = noted(installation)
        _note(installation, {**before, "folder": str(folder), "began": now()})
        found = {"folder": str(folder), "began": None, "tried": now(), "problem": None,
                 "checked": before.get("checked", {}), "newest": before.get("newest")}
        try:
            for _ in _bring_up_to_date(installation, folder, found):
                _note(installation, {**before, "folder": str(folder), "began": now()})  # It goes on.
        except OSError as exc:
            found["problem"] = _told(folder, exc)
        _note(installation, found)
    return [("copies", folder)], FAILED if found["problem"] else DONE


def _note(installation, found):
    write(installation.run / "copies.json", json.dumps(found) + "\n")


def _told(folder, exc):
    reasons = {errno.ENOENT: "is missing. Nothing creates it, because its drive may be away",
               errno.ENOTDIR: "is no folder", errno.ENOSPC: "is full", errno.EDQUOT: "is full",
               errno.EFBIG: "takes no file of this size", errno.EROFS: "is read-only", errno.EACCES: "is read-only",
               errno.EPERM: "is read-only"}
    return f"{folder} {reasons.get(exc.errno, f'cannot be used: {exc.strerror or type(exc).__name__}')}"


def _bring_up_to_date(installation, folder, found):
    """Yields before each backup, the newest first."""
    names = {entry.name for entry in os.scandir(folder)}
    found["same_disk"] = os.stat(folder).st_dev == os.stat(installation.home).st_dev
    for name in names:
        if name.startswith(".platform-") and name.endswith(UNFINISHED):
            (folder / name).unlink()
    _try_to_write(folder)
    found["newest"], checked = None, {}
    for manifest in sorted(installation.archives.glob("platform-*" + MANIFEST), reverse=True):
        archive = _described(manifest)
        if not archive:
            continue
        yield
        seen = _has(folder, manifest, archive, found["checked"].get(manifest.name))
        if not seen and _copy(folder, manifest, archive):
            seen = _has(folder, manifest, archive, None)
        if seen:
            checked[manifest.name] = seen
            found["newest"] = found["newest"] or {"name": manifest.name, "created_at": archive["created_at"]}
    found["checked"] = checked


def _try_to_write(folder):
    """Notice a full or read-only folder before there is something to copy."""
    probe = folder / f".platform-probe{UNFINISHED}"
    try:
        _put(probe, b"x" * 4096)
    finally:
        probe.unlink(missing_ok=True)


def _described(manifest):
    """What a backup says of itself, or None for one that cannot be used. `status` names a damaged backup."""
    try:
        found = json.loads(manifest.read_text(encoding="utf-8"))
        datetime.fromisoformat(found["created_at"])
        wanted = {name: found[name] for name in ("snapshot_file", "snapshot_sha256", "created_at")}
        return wanted if wanted["snapshot_file"] == manifest.name.removesuffix(MANIFEST) + ".sqlite" else None
    except (ValueError, KeyError, TypeError):
        return None


def _has(folder, manifest, archive, checked):
    """What identifies a good copy, or None. One that is as it was when it was checked is not read again."""
    try:
        if (folder / manifest.name).read_bytes() != manifest.read_bytes():
            return None
        found = (folder / archive["snapshot_file"]).stat()
        seen = [found.st_size, found.st_mtime_ns]
        return seen if seen == checked or _digest(folder / archive["snapshot_file"]) == archive["snapshot_sha256"] else None
    except FileNotFoundError:
        return None


def _digest(path):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        os.posix_fadvise(file.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)  # What the disk has, not what was just written.
        while chunk := file.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def _copy(folder, manifest, archive):
    """Copy a backup, its manifest last, because that vouches for the other. False if the backup itself is damaged."""
    snapshot = manifest.with_name(archive["snapshot_file"])
    if not snapshot.is_file():
        return False
    unfinished = folder / f".{snapshot.name}{UNFINISHED}"
    digest = hashlib.sha256()
    try:
        with open(snapshot, "rb") as source, open(unfinished, "wb") as target:
            while chunk := source.read(CHUNK):
                digest.update(chunk)
                target.write(chunk)
            _finish(target)
        if digest.hexdigest() != archive["snapshot_sha256"]:
            return False
        os.replace(unfinished, folder / snapshot.name)
    finally:
        unfinished.unlink(missing_ok=True)  # Give the room back.
    noted_name = folder / f".{manifest.name}{UNFINISHED}"
    try:
        _put(noted_name, manifest.read_bytes())
        os.replace(noted_name, folder / manifest.name)
    finally:
        noted_name.unlink(missing_ok=True)
    return True


def _put(path, content):
    with open(path, "wb") as file:
        file.write(content)
        _finish(file)


def _finish(file):
    file.flush()
    os.fsync(file.fileno())


def bring_up(installation, launcher, seconds):
    """Copy now and wait for it, but no longer than this. For a night, which needs a good copy."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        with open(installation.run / "copies.log", "wb") as log:
            process = start(installation, launcher, log)
        while (code := process.poll()) is None:
            if time.monotonic() > deadline:
                process.terminate()  # It may not end while the folder does not answer, so nobody waits for it.
                return
            time.sleep(0.1)
        if code != IN_USE:
            return
        time.sleep(1)
