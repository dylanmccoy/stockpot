"""What the app is told about updates, and the request that it may leave.

They meet in `run/updates`. `supervise` writes `shown.json` there and never reads it back. The app leaves `request.json`,
which is not trusted: it can name only an offer that this installation made, and which commit that is stays here. The
request that was taken, and how it ended, is in `run/asked.json`.
"""
from contextlib import suppress
from datetime import datetime, timedelta, timezone
import json
import os
import re
import shutil
import stat
import time

from platform_deploy import nights, processes
from platform_deploy.installation import now, read_json, write
from platform_deploy.releases import SOURCE, is_complete
from platform_deploy.settings import NIGHTLY_PATH, clean_environment

TOOLS = ("git", "uv", "node", "npm")
FIELDS = {"offer", "cooks", "accepted_at"}
LONGEST_REQUEST = 4096
MOST_COOKS = 100
TAKEN_WITHIN = timedelta(minutes=1)
HOLDS_FOR = timedelta(hours=2)
NEWS = "backend/platform_app/whats_new.txt"
LOOK_EVERY = 1  # Seconds.


def folder(installation):
    return installation.run / "updates"


def asked(installation):
    """The request that was taken last. `state` is `running` or `ended`, and `outcome` one word for the app."""
    with suppress(ValueError):  # A damaged one tells nothing.
        if isinstance(found := read_json(installation.run / "asked.json"), dict):
            return found
    return {}


def note(installation, found, **values):
    found = {**found, **values}
    write(installation.run / "asked.json", json.dumps(found, indent=1) + "\n")
    return found


def is_offered(installation, settings, waits, record):
    """Whether this update can still be offered. A change by hand, a failure or a rollback takes the offer away."""
    pair = record["pairs"][-1]
    if not waits or not settings.nightly or "offer" not in waits or "before" in record:
        return False
    if waits["commit"] == pair["release"] or waits.get("by_hand") != nights.by_hand(pair):
        return False
    if not settings.looks_only and not waits["changes_database"]:
        return False  # A night installs it by itself.
    return waits["commit"] not in nights.refused(installation)


def missing_tools(settings, tools=TOOLS):
    places = ":".join([*settings.nightly_path, os.environ.get("PATH", os.defpath)])
    return [tool for tool in tools if not shutil.which(tool, path=places)]


def lacks(installation):
    """What an update from Settings lacks on this PC, in words for `status`."""
    settings, found = installation.settings, []
    if not settings.copies:
        found.append("no second folder for the backups is set, so no update is installed")
    try:  # As `supervise` sees it, whose places to look can differ from those of a terminal.
        tools = json.loads((folder(installation) / "shown.json").read_text(encoding="utf-8"))["missing_tools"]
    except (OSError, ValueError, KeyError, TypeError):
        tools = missing_tools(settings)
    if tools:
        found.append(f"cannot find {', '.join(tools)}, so no update is installed. Name the folders in {NIGHTLY_PATH}")
    return found


def _utc(text):
    return datetime.fromisoformat(text).astimezone(timezone.utc).isoformat(timespec="seconds")


def news(installation, record):
    """The lines that the newest update brought which brought any, newest first. A file names its newest at the end."""
    pairs = record["pairs"]
    for before, pair in zip(pairs[-2::-1], pairs[:0:-1], strict=True):
        known, found = _lines(installation, before), _lines(installation, pair)
        if known is None or found is None:
            return None
        if fresh := [line for line in found if line not in known]:
            return {"came_at": _utc(pair["since"]), "lines": fresh[::-1]}
    return None


def _lines(installation, pair):
    """None if the release is gone. One from before there were news has no lines."""
    if not is_complete(installation.release(pair)):
        return None
    try:
        return (installation.release(pair) / NEWS).read_text(encoding="utf-8", errors="replace").splitlines()
    except FileNotFoundError:
        return []


def holds_writes(record):
    """Whether a way back would leave what is saved now in a database that nobody uses any more."""
    before = record.get("before")
    return bool(before) and before["pairs"][-1]["database"] != record["pairs"][-1]["database"]


class Offers:
    """The part of `supervise` that tells the app what it may know, and starts what somebody asked for."""

    def __init__(self, installation, say, open_log):
        self.installation, self.say, self.open_log = installation, say, open_log
        self.process = self.told = self.news = None
        self.record: dict = {}
        self.next_look = 0

    def turn(self, settings, ready):
        """`ready` is whether this supervisor's release is in use and may run."""
        record = self.installation.record()
        if record == self.record and time.monotonic() < self.next_look:
            return
        if record != self.record:
            self.news = news(self.installation, record)
        self.record, self.next_look = record, time.monotonic() + LOOK_EVERY
        done = ready and self._request(settings)
        try:
            found = self._found(record, settings)
        except Exception as exc:  # Such as an odd file in `run`. Whether the app may save has to be told all the same.
            self.say(f"cannot tell the app about updates: {exc!r}")
            found = {**dict.fromkeys(("looked_at", "update", "running", "problem", "whats_new")), "looks": settings.nightly, "missing_tools": []}
        self._tell({"holds_writes": holds_writes(record), "updated_at": _utc(record["pairs"][-1]["since"]), **found})
        if done:  # Only now, so that the app always sees the request or what became of it.
            self._remove_request()

    # --- What the app is told -----------------------------------------------------

    def _tell(self, found):
        if found != self.told:
            folder(self.installation).mkdir(mode=0o700, exist_ok=True)
            write(folder(self.installation) / "shown.json", json.dumps(found) + "\n")
            self.told = found

    def _found(self, record, settings):
        installation = self.installation
        night = nights.read(installation)
        waits, running, request = night.get("waits") or {}, self._running(night), asked(installation)
        tools = missing_tools(settings) if settings.nightly else []
        return {
            "looks": settings.nightly,
            "looked_at": night.get("looked_at"),
            "update": {"offer": waits["offer"], "changes_database": waits["changes_database"],
                       "can_install": bool(settings.copies) and not tools}
            if is_offered(installation, settings, waits, record) else None,
            "running": running,
            "problem": {"at": _utc(request["ended_at"]), "code": request["outcome"]}
            if not running and request.get("outcome") not in (None, "done") else None,
            "whats_new": self.news,
            "missing_tools": tools}  # For `status`. The app does not pass it on.

    def _running(self, night):
        """What runs now. One that was cut off is judged by what it left, so nothing is shown as running for days."""
        installation = self.installation
        request = asked(installation)
        if request.get("state") == "running":
            alive = self._runs()  # Asked first, because its last step is to note how it ended.
            request = asked(installation)
            if request["state"] == "running" and not alive:
                request = self._judge(request)
        if request.get("state") == "running":
            return {"by": "request", "state": request["step"], "started_at": _utc(request["accepted_at"])}
        pair = self.record["pairs"][-1]
        in_use = pair["release"], nights.by_hand(pair)
        if request and request["outcome"] and (request["release"], request.get("by_hand")) != in_use:
            note(installation, request, outcome=None)  # An update or rollback since then took it over.
        if night.get("state") == "running" and nights.runs(installation):
            return {"by": "night", "state": night.get("step", "checking"), "started_at": _utc(night.get("began", night["at"]))}
        return None

    def _runs(self):
        return bool(self.process and self.process.poll() is None) or nights.runs(self.installation)

    def _judge(self, request):
        installation, release = self.installation, self.record["pairs"][-1]["release"]
        if "before" in self.record:
            return request  # `run` confirms it or goes back.
        outcome, message = (
            ("done", "it was installed") if release == request["commit"] else
            ("did_not_work", nights.refused(installation)[request["commit"]]["reason"])
            if request["commit"] in nights.refused(installation) else
            ("cut_off", "it was cut off before the switch"))
        # It keeps the release that was in use when somebody asked, so that a later update by hand takes it over.
        return note(installation, request, state="ended", outcome=outcome, message=message, ended_at=now(),
                    **({"release": release} if outcome == "done" else {}))

    # --- What the app asks for ----------------------------------------------------

    def _request(self, settings):
        """Take a request. Returns whether there was one that is dealt with now."""
        path = folder(self.installation) / "request.json"
        if not os.path.lexists(path):
            return False
        found = read_request(path)
        if not found:
            self.say("dropped a request for an update that cannot be read")
            return True
        age = datetime.now(timezone.utc) - datetime.fromisoformat(found["accepted_at"])
        before = asked(self.installation)
        if (before.get("accepted_at"), before.get("offer")) == (found["accepted_at"], found["offer"]):
            return True  # It was taken already, and the file could not be removed then.
        waits, pair = nights.read(self.installation).get("waits") or {}, self.record["pairs"][-1]
        request = {"state": "ended", "outcome": "cut_off", "commit": None, "release": pair["release"], "by_hand": nights.by_hand(pair),
                   "ended_at": now(), "accepted_at": found["accepted_at"], "offer": found["offer"]}
        if not timedelta(0) <= age <= TAKEN_WITHIN:
            if before.get("state") != "running":  # The runner of that one still writes there.
                note(self.installation, request, message="nothing took the request within a minute")
            return True
        if self._runs():
            return False  # A look takes a few seconds.
        if not is_offered(self.installation, settings, waits, self.record) or waits["offer"] != found["offer"]:
            note(self.installation, request, message="another update waited by then")
            return True
        note(self.installation, request, state="running", step="checking", outcome=None, ended_at=None, message="it begins",
             commit=waits["commit"], changes_database=waits["changes_database"], cooks=found["cooks"])
        with self.open_log(self.installation.run / "night.log") as log:
            self.process = processes.start_alone(
                self.installation.home, "night", [SOURCE / "deploy" / "platform.sh", settings.file, "asked"],
                environment=clean_environment(), log=log)
        self.say("started an update that somebody asked for")
        return True

    def _remove_request(self):
        path = folder(self.installation) / "request.json"
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
        else:
            path.unlink(missing_ok=True)


def read_request(path):
    """What the app left, or None unless it is a small regular file with exactly the fields of a request."""
    try:
        handle = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with open(handle, "rb") as file:
            if not stat.S_ISREG(os.fstat(handle).st_mode):
                return None
            text = file.read(LONGEST_REQUEST + 1)
        found = json.loads(text) if len(text) <= LONGEST_REQUEST else None
        if not isinstance(found, dict) or found.keys() != FIELDS:
            return None
        cooks = found["cooks"]
        if not isinstance(cooks, list) or len(cooks) > MOST_COOKS or not all(_is_name(cook, 16) for cook in cooks):
            return None
        if not _is_name(found["offer"], 32) or not datetime.fromisoformat(found["accepted_at"]).tzinfo:
            return None
        return found
    except (OSError, ValueError, TypeError, RecursionError):
        return None


def _is_name(text, length):
    return isinstance(text, str) and bool(re.fullmatch(f"[0-9a-f]{{{length}}}", text))
