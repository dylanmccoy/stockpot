"""One night: move the household app to the newest green commit of main, or note why not. `Steps` are what an update that
somebody asked for takes too (`asked.py`).

`supervise` starts this and does not end it, because the update replaces `supervise`. It runs the code of the release
in use when the night began. Killed, it is started again and goes on: nothing it does before the switch changes what
runs, and `settle` finishes a switch.
"""
from datetime import datetime, timezone
import fcntl
import os
import secrets
import shutil
import sqlite3
import time

from platform_deploy import app, change, copies, nights, offers, settings as operator, webkit
from platform_deploy.problems import DONE, FAILED, IN_USE, NO_WAY_BACK, NotNow, Problem, Unfit
from platform_deploy.releases import SOURCE, admin, key_of, say
from platform_deploy.upstream import NoAnswer, Upstream

ROOM = 5 * 1024**3
MOST_NIGHTS = 3  # That a commit is begun on without an end.
COUNTED = {"not_done", "over_limit"}  # What can be the commit's fault. So can a kill, as nothing uncounts that night.
MOST_STARTS = 20  # Of one night. It is started again when it is cut off.
SETTLE_SECONDS = 300
START_SECONDS = 60  # A night can begin right after the PC started, before the app answers.
COPY_SECONDS = 900
COOK_HOURS = 3


class Later(NotNow):
    """Something is in the way that can be gone in half an hour."""

    def __init__(self, outcome, message):
        super().__init__(message, IN_USE)
        self.outcome = outcome


class Ended(NotNow):
    """The night is over."""

    def __init__(self, outcome, message):
        super().__init__(message, FAILED)
        self.outcome = outcome


def run(installation):
    """Go through tonight as far as it goes now. Returns nothing to print, because `status` tells it."""
    with open(nights.lock_file(installation), "a", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Problem("a night runs already", IN_USE) from None
        Night(installation).run()
    return [], DONE


class Steps:
    """What an update that no person watches goes through. The app is told how far it is."""

    changes_database = False  # Whether the update may do that.

    def __init__(self, installation):
        self.installation = installation
        self.pair: dict = {}
        self.commit = ""
        self.state = nights.read(installation)  # Of the nights, also for an update that somebody asked for.

    def _progress(self, message, step="checking"):
        raise NotImplementedError

    def _passed(self, key):
        """The tests passed for this code."""
        raise NotImplementedError

    def _check_it_may_go_on(self):
        """The setting, the hour and the release can have changed during the tests, and the PC can have slept."""
        raise NotImplementedError

    def _in_use(self):
        return {"change": nights.change(self.installation), "release": self.installation.pair()["release"]}

    def _check_nobody_changed_it(self):
        if self.installation.pair() != self.pair:
            raise Ended("by_hand", "the release or its database was changed by hand meanwhile")
        if self.commit in nights.refused(self.installation):
            raise Ended("by_hand", f"commit {self.commit} was tried by hand meanwhile and left again")

    def _check_the_cooks(self, found):
        if found["cooking"] != "no":
            raise Later("cooking", f"somebody cooks: {found['cooking']}")

    def _wait_for_a_change(self):
        """After a restart, `run` first finishes a change that was cut off."""
        deadline = time.monotonic() + SETTLE_SECONDS
        while "before" in self.installation.record():
            if time.monotonic() > deadline:
                raise Later("busy", "the last change is still unconfirmed")
            time.sleep(0.5)

    def _judge_what_was_cut_off(self):
        """A kill during a way back leaves open whether the release from before works."""
        if nights.is_open(self.installation) and self.installation.should_run():
            nights.judge(self.installation, not self._problem_of_the_app(START_SECONDS))

    def _problem_of_the_app(self, seconds):
        deadline = time.monotonic() + seconds
        while (problem := app.health(self.installation, self.pair, self.installation.settings.port)[1]) and time.monotonic() < deadline:
            time.sleep(0.2)
        return problem

    def _find_tools(self, tools=offers.TOOLS):
        os.environ["PATH"] = ":".join([*self.installation.settings.nightly_path, os.environ.get("PATH", os.defpath)])
        if missing := offers.missing_tools(self.installation.settings, tools):
            raise Ended("no_tools", f"cannot find {', '.join(missing)}. Name the folders in {operator.NIGHTLY_PATH}")

    def _upstream(self):
        return Upstream(self.installation.settings.nightly_source, self.installation.home / "nightly" / "checkout",
                        self.installation.home, self.state.get("marks", []), self._keys_of_failed_code())

    def _keys_of_failed_code(self):
        """By commit, because main need not contain it, as after a squash."""
        found = {commit: key_of(self.installation.releases / commit) for commit in nights.refused(self.installation)}
        if begun := self.state.get("begun"):
            found[begun["commit"]] = begun["key"]
        return {commit: key for commit, key in found.items() if key}

    def _test(self, upstream):
        key = upstream.key(self.commit)
        upstream.check_out(self.commit)
        if self.state.get("tested") == key:
            return
        if webkit.free_memory() < webkit.FREE_MEMORY:
            raise Later("busy", f"less than {webkit.FREE_MEMORY / 1024**3:g} GB of memory is free for the tests")
        say("running the tests in WebKit")
        self._progress(f"it tests commit {self.commit}")
        webkit.test(self.installation, upstream.folder)
        self._passed(key)

    def _translate(self, step):
        try:
            step()
        except NotNow:
            raise
        except Unfit as exc:
            if not nights.has_room(self.installation):
                raise Later("no_room", f"the disk filled up: {exc}") from exc
            nights.refuse(self.installation, self.commit, str(exc))
            raise Ended("failed", f"commit {self.commit} does not work here: {exc}") from exc
        except webkit.NoBrowser as exc:
            raise Ended("no_browser", str(exc)) from exc
        except webkit.OverLimit as exc:
            raise Ended("over_limit", str(exc)) from exc
        except NoAnswer as exc:
            raise Later("no_answer", str(exc)) from exc
        except Problem as exc:
            if isinstance(exc.__context__, KeyboardInterrupt):  # `update` went back first. It stays a night that was cut off.
                raise exc.__context__ from None
            if exc.code == NO_WAY_BACK:
                raise Ended("broken", f"commit {self.commit}: {exc}") from exc
            if self.commit in nights.refused(self.installation):
                raise Ended("failed", str(exc)) from exc  # Names the release, which is the commit.
            self._check_the_room()  # What was built is gone again, so this can miss it.
            raise Later("busy" if exc.code == IN_USE else "not_done", str(exc)) from exc
        except (OSError, RuntimeError, ValueError, sqlite3.Error) as exc:
            raise Later("not_done", f"commit {self.commit} could not be installed: {exc}") from exc

    # --- What has to hold -----------------------------------------------------

    def before_build(self):
        """`update` asks this once it has the lock."""
        self._check_it_may_go_on()
        self._check_the_room()

    def before_stop(self):
        """`update` asks this at the last moment before it stops the app."""
        self._check_it_may_go_on()
        self._check_the_app()
        self._progress(f"it puts commit {self.commit} in use", "installing")

    def _check_the_app(self, seconds=0):
        installation = self.installation
        if not installation.should_run():
            raise Later("stopped", "the app was stopped by hand")
        if problem := self._problem_of_the_app(seconds):
            raise Later("down", f"the app is down already: {problem}")
        code, found = admin(installation, self.pair["release"], "cooking", "--database", installation.database(self.pair),
                            "--hours", COOK_HOURS)
        if code != DONE or "cooking" not in found:
            raise Later("unclear", "cannot tell whether somebody cooks")
        self._check_the_cooks(found)

    def _check_the_backups(self):
        if not self.installation.settings.copies:
            raise Ended("no_copies", f"no second folder for the backups is set. Name one in {operator.COPIES}")
        copies.bring_up(self.installation, SOURCE / "deploy" / "platform.sh", COPY_SECONDS)
        if problem := copies.freshness_problem(self.installation):
            raise Later("no_copies", problem)

    def _check_the_room(self):
        if shutil.disk_usage(self.installation.home).free < ROOM:
            raise Later("no_room", f"less than {ROOM / 1024**3:g} GB is free in {self.installation.home}")


class Night(Steps):
    def __init__(self, installation):
        super().__init__(installation)
        self.day: str | None = None

    def run(self):
        self.day = nights.night_at(nights.wall(), self.installation.settings.nightly_minute)
        if not self.installation.settings.nightly or not self.day:
            return
        if self.state.get("night") != self.day:
            kept = {name: self.state[name] for name in ("waits", "marks", "begun", "tested", "looked_at") if name in self.state}
            self.state = {**kept, "night": self.day, "starts": 0}
        elif self.state["state"] == "ended":
            return
        # On disk before anything begins, so a full disk or a kill cannot make this go on forever.
        began = datetime.now().astimezone().isoformat(timespec="seconds")
        self._note("running", "running", "it runs", starts=self.state["starts"] + 1, step="checking", began=began)
        try:
            if self.state["starts"] > MOST_STARTS:
                raise Ended("cut_off", f"it was cut off {MOST_STARTS} times")
            message = self._go()
        except Later as exc:
            self._put_off(exc.outcome, str(exc))
        except Ended as exc:
            say(f"ended: {exc}")
            self._note("ended", exc.outcome, str(exc))
        except (OSError, RuntimeError, ValueError, sqlite3.Error) as exc:  # Not foreseen, so it may pass.
            self._put_off("not_done", f"something went wrong: {exc}")
        else:
            say(message)
            self._note("ended", "installed", message, waits=self._offered(self.state.get("waits"), self._in_use()))

    def _put_off(self, outcome, message):
        say(f"later: {message}")
        if nights.night_at(nights.wall() + nights.AGAIN, self.installation.settings.nightly_minute) != self.day:
            return self._note("ended", outcome, f"{message}. The night is over")
        again = (datetime.now().astimezone() + nights.AGAIN).isoformat(timespec="seconds")
        self._note("later", outcome, message, next=again)

    def _note(self, state, outcome, message, **values):
        self.state = {**self.state, "next": None, **values, "state": state, "outcome": outcome, "message": message,
                      "at": datetime.now().astimezone().isoformat(timespec="seconds")}
        nights.save(self.installation, self.state)

    def _progress(self, message, step="checking"):
        self._note("running", "running", message, step=step)

    def _passed(self, key):
        self._note("running", "running", f"it tested commit {self.commit}", tested=key)

    # --- The steps ------------------------------------------------------------

    def _go(self):
        installation = self.installation
        self._wait_for_a_change()
        self.pair = installation.pair()
        if (commit := self.state.get("installing")) is not None:  # It was cut off during the update.
            if commit == self.pair["release"]:
                return f"release {commit} was installed"
            if commit in nights.refused(installation):
                raise Ended("failed", f"commit {commit} did not work: {nights.refused(installation)[commit]['reason']}")
        self._judge_what_was_cut_off()
        self._find_tools(("git",) if installation.settings.looks_only else offers.TOOLS)
        upstream = self._upstream()
        self.commit = self._choose(upstream)
        self._check_the_app(START_SECONDS)
        self._check_the_backups()
        self._check_the_room()
        self._count_this_night(upstream.key(self.commit))
        self._try(lambda: self._test(upstream))
        self._note("running", "running", f"it installs commit {self.commit}", installing=self.commit)
        self._try(lambda: change.update(installation, upstream.folder, self.commit, self))
        if "before" in installation.record():
            raise Ended("unconfirmed", f"release {self.commit} is in place, but the installation was stopped before it "
                                       "answered. The next start confirms it or goes back")
        return f"release {self.commit} was installed"

    def _choose(self, upstream):
        refused = {commit: found["reason"] for commit, found in nights.refused(self.installation).items()}
        begun, in_use = self.state.get("begun") or {}, self._in_use()
        if len(set(begun.get("nights", ())) - {self.day}) >= MOST_NIGHTS:
            refused.setdefault(begun["commit"], f"it was begun on {MOST_NIGHTS} nights and never came to an end")
        try:
            upstream.fetch()
            choice = upstream.choose(self.pair["release"], refused)
        except NoAnswer as exc:
            raise Later("no_answer", str(exc)) from None
        finally:
            self.state["marks"] = upstream.marks[-50:]  # The next try need not ask for these again.
        self.state["looked_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        old, looks_only = self.state.get("waits"), self.installation.settings.looks_only
        if not choice.waits and old and self._still_waits(upstream, old, choice.commit, refused):
            choice.waits = old  # GitHub deletes the mark of its code after a week. It waits all the same.
        if not choice.waits and choice.commit and looks_only:
            choice.waits = {"commit": choice.commit, "changes_database": False}
        self.state["waits"] = self._offered(choice.waits, in_use)
        if looks_only and choice.waits and choice.outcome != "unfinished":
            raise Ended("waits", f"commit {choice.waits['commit']} waits, because nights only look")
        if choice.commit:
            say(f"commit {choice.commit} is next")
            return choice.commit
        raise (Later if choice.outcome == "unfinished" else Ended)(choice.outcome, choice.reason)

    def _still_waits(self, upstream, old, commit, refused):
        """Whether main still has the update that waited, newer than what is in use and what this look found, and it did not fail."""
        return (not upstream.went_back(old["commit"], self.pair["release"])
                and not (commit and upstream.contains(commit, old["commit"]))
                and not upstream.failed_code(refused, old["commit"])
                and (old.get("changes_database", True) or self.installation.settings.looks_only))

    def _offered(self, waits, in_use):
        """Name the update that waits for the app, which never hears of a commit. A change of the release makes another offer."""
        if not waits:
            return None
        old, now = self.state.get("waits") or {}, {"changes_database": True, **waits, **in_use}
        same = all(old.get(name) == now[name] for name in ("commit", "changes_database", "release", "change")) and "offer" in old
        return {**now, "offer": old["offer"] if same else secrets.token_hex(16)}

    def _try(self, step):
        """Take a step with the commit, and tell apart what is wrong with it from what is wrong here."""
        try:
            self._translate(step)
        except (Later, Ended) as exc:
            if exc.outcome not in COUNTED:
                self._uncount_this_night()
            raise
        except KeyboardInterrupt:  # By `stop --all` or a shutdown.
            self._uncount_this_night()
            raise

    def _check_it_may_go_on(self):
        settings = operator.load(str(self.installation.settings.file))
        if not settings.nightly or settings.looks_only:
            raise Ended("turned_off", f"{operator.NIGHTLY} was turned off")
        if nights.night_at(nights.wall(), settings.nightly_minute) != self.day:
            raise Ended("too_late", "the night was over before the update could begin")
        self._check_nobody_changed_it()

    def _count_this_night(self, key):
        """By its code, because a commit on top can change only docs."""
        begun = self.state.get("begun") or {}
        before = begun.get("nights", []) if begun.get("key") == key else []
        self.state["begun"] = {"commit": self.commit, "key": key, "nights": [*(day for day in before if day != self.day), self.day]}
        nights.save(self.installation, self.state)

    def _uncount_this_night(self):
        self.state["begun"]["nights"].remove(self.day)
        nights.save(self.installation, self.state)
