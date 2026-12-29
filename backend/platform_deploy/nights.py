"""When a night is, and what is kept of it: how the last one ended and which commits no night tries again.

`run/nightly.json` is written by the night itself and read by `status`. Its `state` is `running`, `later` or `ended`,
`outcome` is one word for a program, and `message` tells a person. `waits` names an update that waits for a person.
"""
from contextlib import contextmanager
from datetime import datetime, time, timedelta
import fcntl
import json
import secrets
import shutil

from platform_deploy.installation import holder, now, read_json, write
from platform_deploy.problems import Problem

LENGTH = timedelta(hours=3)
AGAIN = timedelta(minutes=30)
LEFT = "a rollback left it"
LITTLE_ROOM = 1024**3  # Below this a failure can come from the disk, so no commit is blamed.


def wall():
    """What the clock on the wall shows, because a night is named by its day and hour. Tests replace it."""
    return datetime.now()


def _begins(day, minute):
    return datetime.combine(day, time(minute // 60, minute % 60))


def night_at(moment, minute):
    """The day whose night this moment is in, or None. A night can go on after midnight.

    It goes by the wall clock. When that skips the hour, the night begins right after. When it shows the hour twice,
    both are the same night.
    """
    for day in (moment.date(), moment.date() - timedelta(days=1)):
        if _begins(day, minute) <= moment < _begins(day, minute) + LENGTH:
            return day.isoformat()
    return None


def last_over(moment, minute):
    """The day of the last night that is over."""
    day = moment.date()
    while moment < _begins(day, minute) + LENGTH:
        day -= timedelta(days=1)
    return day.isoformat()


def is_due(state, moment, minute):
    """Whether to start a night now, or to go on with one that was cut off."""
    night = night_at(moment, minute)
    if not night:
        return False
    if state.get("night") != night:  # Never by which is later, since the clock can have been wrong once.
        return True
    if state["state"] == "ended":
        return False
    return state["state"] == "running" or not _still_ahead(state.get("next"))


def _still_ahead(text):
    """Whether this time is yet to come. One that is too far ahead is of a clock that was set back."""
    return bool(text) and timedelta(0) < datetime.fromisoformat(text) - datetime.now().astimezone() <= AGAIN


# --- What is kept ---------------------------------------------------------------------

def read(installation):
    return read_json(installation.run / "nightly.json") or {}


def save(installation, state):
    write(installation.run / "nightly.json", json.dumps(state, indent=1) + "\n")


def lock_file(installation):
    return installation.run / "night.lock"


def runs(installation):
    return holder(lock_file(installation)) is not None


def change(installation):
    """What stands for the last change of the release. An offer from before it is over, also once a rollback undid it."""
    return read_json(installation.run / "change.json")


def note_change(installation):
    write(installation.run / "change.json", json.dumps(secrets.token_hex(8)) + "\n")


def note_switch(installation, on, minute):
    """Remember since when nights are on at this hour, or `status` would miss one from before."""
    path = installation.run / "nightly-on.json"
    found = read_json(path)
    if on and (not found or found["minute"] != minute):
        write(path, json.dumps({"since": wall().isoformat(timespec="seconds"), "minute": minute}) + "\n")
    elif not on and found:
        path.unlink()


def was_expected(installation, day, minute):
    """Whether nights were on already when the night of this day began."""
    found = read_json(installation.run / "nightly-on.json")
    return bool(found) and found["minute"] == minute and (
        datetime.fromisoformat(found["since"]) < _begins(datetime.fromisoformat(day).date(), minute))


# --- Commits that no night tries again ---------------------------------------------------

@contextmanager
def _refusals(installation):
    with open(installation.run / "refused.lock", "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            found = refused(installation)
        except ValueError:
            raise Problem(f"{installation.run / 'refused.json'} cannot be read. Move it away") from None
        yield found


def refused(installation):
    """Each commit that failed here, or that `rollback` left, with the reason."""
    return read_json(installation.run / "refused.json") or {}


def has_room(installation):
    return shutil.disk_usage(installation.home).free >= LITTLE_ROOM


def refuse(installation, commit, reason, *, open=False):
    """While it is `open`, nobody has seen yet that the release from before works better. One that is not stays as it is."""
    with _refusals(installation) as found:
        if commit not in found or "open" in found[commit]:
            found[commit] = {"at": now(), "reason": reason, **({"open": True} if open else {})}
        write(installation.run / "refused.json", json.dumps(found, indent=1) + "\n")


def allow(installation, commit):
    """The household went on from this release, so a rollback that would have left it never happened or was taken back."""
    with _refusals(installation) as found:
        if found.get(commit, {}).get("reason") == LEFT:
            del found[commit]
            write(installation.run / "refused.json", json.dumps(found, indent=1) + "\n")


def is_open(installation):
    return any("open" in each for each in refused(installation).values())


def judge(installation, answers):
    """The release from before answers, so the commits that it replaced are at fault. If not, something else is."""
    with _refusals(installation) as found:
        kept = {commit: {name: value for name, value in each.items() if name != "open"}
                for commit, each in found.items() if answers or "open" not in each}
        write(installation.run / "refused.json", json.dumps(kept, indent=1) + "\n")
