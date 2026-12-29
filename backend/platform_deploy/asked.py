"""The update that somebody asked for in Settings. It takes the steps of a night, at any hour, for the one commit that was
offered.

`supervise` starts this after it took the request, and does not end it, because the update replaces `supervise`. Nothing
starts it again. If it is cut off, `offers.py` tells the app what became of it.
"""
from datetime import datetime, timezone
import fcntl
import sqlite3

from platform_deploy import change, nights, offers, settings as operator
from platform_deploy.installation import now
from platform_deploy.nightly import START_SECONDS, Ended, Later, Steps
from platform_deploy.problems import DONE, IN_USE, Problem
from platform_deploy.releases import say

# What the app is told. Everything else is a fault of the PC.
TOLD = {"cooking": "cooking", "failed": "did_not_work", "broken": "did_not_work",
        **dict.fromkeys(("turned_off", "too_late", "by_hand", "stopped", "changed"), "cut_off")}


def run(installation):
    with open(nights.lock_file(installation), "a", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Problem("a night runs already", IN_USE) from None
        request = offers.asked(installation)
        if request.get("state") == "running":
            Asked(installation, request).run()
    return [], DONE


class Asked(Steps):
    def __init__(self, installation, request):
        super().__init__(installation)
        self.request, self.commit = request, request["commit"]
        self.changes_database = request["changes_database"]

    def run(self):
        try:
            self._go()
        except (Later, Ended) as exc:
            self._end(TOLD.get(exc.outcome, "not_possible"), str(exc))
        except (OSError, RuntimeError, ValueError, sqlite3.Error, Problem) as exc:
            self._end("not_possible", f"something went wrong: {exc}")
        else:
            self._end("done", f"release {self.commit} was installed")

    def _end(self, outcome, message):
        say(f"ended: {message}")
        if "before" in self.installation.record():
            return  # In place, but not seen to work yet. `run` confirms it or goes back, and `offers.py` tells which.
        waits = self.state.get("waits")
        if outcome == "not_possible" and waits and self.installation.pair() == self.pair:
            self.state = {**self.state, "waits": {**waits, **self._in_use()}}  # It went back by itself, so the offer stays.
            nights.save(self.installation, self.state)
        self.request = offers.note(self.installation, self.request, state="ended", outcome=outcome, message=message,
                                   ended_at=now(), **({"release": self.commit} if outcome == "done" else {}))

    def _progress(self, message, step="checking"):
        self.request = offers.note(self.installation, self.request, message=message, step=step)

    def _passed(self, key):
        self.state = {**self.state, "tested": key}
        nights.save(self.installation, self.state)
        self._progress(f"it tested commit {self.commit}")

    def _go(self):
        installation = self.installation
        self.pair = installation.pair()
        self._check_it_may_go_on()
        self._judge_what_was_cut_off()
        self._find_tools()
        self._check_the_app(START_SECONDS)
        self._check_the_backups()
        self._check_the_room()
        upstream = self._upstream()
        upstream.fetch()
        if upstream.went_back(self.commit, self.pair["release"]):
            self.state = {**self.state, "waits": None}
            nights.save(self.installation, self.state)
            raise Ended("changed", f"main took commit {self.commit} back")
        self._translate(lambda: self._test(upstream))
        self._progress(f"it builds commit {self.commit}")
        self._translate(lambda: change.update(installation, upstream.folder, self.commit, self))

    def _check_it_may_go_on(self):
        if not operator.load(str(self.installation.settings.file)).nightly:
            raise Ended("turned_off", f"{operator.NIGHTLY} was turned off")
        since = datetime.now(timezone.utc) - datetime.fromisoformat(self.request["accepted_at"])
        if since > offers.HOLDS_FOR:
            raise Ended("too_late", f"over {offers.HOLDS_FOR.total_seconds() / 3600:g} hours have passed since somebody asked")
        if "before" in self.installation.record() or self.request["release"] != self.pair["release"]:
            raise Ended("by_hand", "the release was changed by hand meanwhile")
        self._check_nobody_changed_it()

    def _check_the_cooks(self, found):
        """Whoever asked agreed to interrupt the cooks that were shown, and no other."""
        others = set(found["cooks"].split()) - {"none", *self.request["cooks"]}
        if others:
            raise Later("cooking", "somebody began to cook after the update was asked for")
