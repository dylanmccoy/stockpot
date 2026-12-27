"""The folder of one installation: its releases, its databases, its locks and which pair is in use.

A pair is a release with its database file. `current.json` names it and is replaced in one step, so a power cut leaves
the pair from before or the new one. A new pair stays unconfirmed, with the whole record from before it, until it
answers.
"""
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil

from platform_deploy import processes
from platform_deploy.problems import IN_USE, UNUSABLE, Problem

OURS = "stockpot-platform.txt"  # Marks a folder that `install` made.
COMPLETE = "complete.json"  # The last file of a release.


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def sync_folder(folder):
    handle = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(handle)
    finally:
        os.close(handle)


def write(path, text):
    """Put a whole file in place, on disk before anything that follows."""
    unfinished = path.with_name(f".{path.name}.unfinished")
    with open(os.open(unfinished, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as file:
        file.write(text)
        file.flush()
        os.fsync(file.fileno())
    os.replace(unfinished, path)
    sync_folder(path.parent)


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None


def _takers(inode):
    """Who took a lock on a file with this number, which one on another file system can share."""
    locks = map(str.split, Path("/proc/locks").read_text(encoding="utf-8").splitlines())
    return [int(lock[4]) for lock in locks if lock[1] == "FLOCK" and lock[5].endswith(f":{inode}")]


def _has_lock(pid, file):
    """Whether this process has the lock on this file, itself or from the one that started it."""
    for handle in os.listdir(f"/proc/{pid}/fdinfo"):
        try:
            if ("FLOCK" in Path(f"/proc/{pid}/fdinfo/{handle}").read_text(encoding="utf-8")
                    and os.path.samestat(os.stat(f"/proc/{pid}/fd/{handle}"), file)):
                return True
        except FileNotFoundError:  # It was closed meanwhile.
            continue
    return False


UNKNOWN = 0


def holder(path):
    """The process that has this lock, UNKNOWN if one may that cannot be told, or None.

    It only looks, because trying the lock could make another fail. `/proc/locks` does not list a lock whose taker has
    ended, although a process that it started can still have it. So every process is asked, the likely ones first.
    """
    try:
        file = path.stat()
    except FileNotFoundError:
        return None
    unclear = []
    for pid in dict.fromkeys([*_takers(file.st_ino), *(int(entry) for entry in os.listdir("/proc") if entry.isdigit())]):
        try:
            if _has_lock(pid, file):
                return pid
        except (FileNotFoundError, ProcessLookupError, PermissionError):  # It ended, or is not ours to read.
            unclear.append(pid)
    return UNKNOWN if set(unclear) & set(_takers(file.st_ino)) else None


class Installation:
    def __init__(self, settings):
        self.settings = settings
        self.home = settings.home
        self.releases, self.data = self.home / "releases", self.home / "data"
        self.archives, self.run = self.home / "archives", self.home / "run"
        self.launcher = self.home / "platform.sh"

    # --- The pair in use ------------------------------------------------------

    def record(self):
        record = read_json(self.home / "current.json")
        if record is None:
            raise Problem(f"nothing is installed in {self.home}. Run install first", UNUSABLE)
        return record

    def save(self, record):
        write(self.home / "current.json", json.dumps(record, indent=1) + "\n")

    def pair(self):
        return self.record()["pairs"][-1]

    def release(self, pair):
        return self.releases / pair["release"]

    def database(self, pair):
        return self.data / pair["database"]

    # --- Locks ----------------------------------------------------------------

    @contextmanager
    def one_at_a_time(self):
        """For a command that needs the database to stay in use, while the app may be started."""
        with open(self.run / "command.lock", "a", encoding="utf-8") as command:
            try:
                fcntl.flock(command, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Problem("another command is running: update, rollback, restore, migrate, start, stop or "
                              "reset-password", IN_USE) from None
            yield command

    @contextmanager
    def lock(self):
        """One command at a time, and nobody else starts the app or worker meanwhile. Yields the hold on starting."""
        with self.one_at_a_time() as command, open(self.run / "start.lock", "a", encoding="utf-8") as start:
            hold = Hold(command, start)
            hold.take()
            self._sweep()
            yield hold

    def busy(self):
        return holder(self.run / "command.lock") is not None

    @contextmanager
    def starting(self):
        """For the supervisor: yields whether it may start something now. A command that comes waits for the end."""
        with open(self.run / "start.lock", "a", encoding="utf-8") as start:
            try:
                fcntl.flock(start, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError:
                yield False
            else:
                yield True

    def _sweep(self):
        """Remove what a killed command left behind."""
        processes.end(self.home, ("task",))
        for folder in self.data.glob(".trial-*"):
            shutil.rmtree(folder)
        named = self._named(read_json(self.home / "current.json"))
        for folder in self.releases.glob("*"):
            if re.fullmatch("[0-9a-f]{40,64}", folder.name) and folder.name not in named:
                self.remove_unfinished(folder)

    def _named(self, record):
        """Every release that the record names: the one in use and each way back."""
        if not record:
            return set()
        return {pair["release"] for pair in record["pairs"]} | self._named(record.get("before"))

    @staticmethod
    def remove_unfinished(release):
        """Give back the room of a build that did not finish. Whatever stays is no reason to stop a command."""
        if not (release / COMPLETE).exists():
            shutil.rmtree(release, ignore_errors=True)

    # --- Whether it should run --------------------------------------------------

    def stopped(self):
        """Whether `stop` ran since this Linux started. The next boot starts the app again."""
        try:
            return (self.run / "stopped").read_text(encoding="utf-8") == processes.boot()
        except FileNotFoundError:
            return False

    def set_stopped(self, stopped):
        if stopped:
            write(self.run / "stopped", processes.boot())
        else:
            (self.run / "stopped").unlink(missing_ok=True)

    def kept_running(self):
        """Whether the process that Windows starts is there."""
        return holder(self.run / "keeper.lock") is not None

    def should_run(self):
        return self.kept_running() and not self.stopped()


class Hold:
    """A command's hold on starting the app and worker. While it is lent, the supervisor may start them."""

    def __init__(self, command, start):
        self.command, self.start = command, start

    @property
    def files(self):
        return self.command.fileno(), self.start.fileno()

    def take(self):
        fcntl.flock(self.start, fcntl.LOCK_EX)

    def lend(self):
        fcntl.flock(self.start, fcntl.LOCK_SH)


def new_name():
    """An unused name for a database file."""
    return f"platform-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}.sqlite"


def is_ours(home):
    """Whether `install` can go on here. It made this folder, or nothing is there yet."""
    if not home.exists():
        return True
    return home.is_dir() and ((home / OURS).is_file() or not any(home.iterdir()))


def prepare(installation):
    """Create the folders of a new installation."""
    home = installation.home
    if not is_ours(home):
        raise Problem(f"{home} holds something else. Choose an unused folder", UNUSABLE)
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not (home / OURS).exists():
        os.chmod(home, 0o700)
        write(home / OURS, "deploy/platform.sh made this folder. See docs/platform/operations.md.\n")
    for folder in (installation.releases, installation.data, installation.archives, installation.run):
        folder.mkdir(mode=0o700, exist_ok=True)


