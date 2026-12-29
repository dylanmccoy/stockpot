"""What runs all the time: `run` holds Linux up for Windows, and `supervise` keeps the app and worker going.

`run` does little and starts the `supervise` of the release in use, so an update or a broken release never ends the
process that Windows started.
"""
from contextlib import suppress
from datetime import datetime, timedelta
import fcntl
import json
import os
import select
import signal
import subprocess
import time

from platform_deploy import app, certificates, copies, nights, offers, processes, proxy, settings as operator
from platform_deploy.guard import tie_to_parent
from platform_deploy.installation import UNKNOWN, holder, now, read_json, write
from platform_deploy.problems import DONE, FAILED, IN_USE, Problem
from platform_deploy.releases import RELEASE, SOURCE, python

POLL = 0.2
LONGEST_DELAY = 60
STEADY = 60  # Seconds that a program must hold before its delay starts again.
STOP_SECONDS = 60
BACKUP_SECONDS = 1800
RETRY_BACKUP = timedelta(minutes=30)
LOOK_AT_COPIES = 600  # Seconds. A new backup is copied at once.
RETRY_NIGHT = 60  # Seconds.
LONGEST_LOG = 10_000_000
FINAL_WORKER = 4  # Waiting changes nothing.
OTHER_DATABASE = "it ended with 4: the database belongs to another version. Run start to try again"


class Stop:
    requested = False

    def __init__(self):
        for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(signum, self._set)

    def _set(self, *_):
        self.requested = True


def next_delay(delay, held_for):
    return 1 if held_for >= STEADY else min(max(delay * 2, 1), LONGEST_DELAY)


def open_log(path):
    if path.exists() and path.stat().st_size > LONGEST_LOG:
        os.replace(path, path.with_name(path.name + ".1"))
    return open(os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600), "ab")


def say(message):
    with suppress(OSError):  # The disk of the log can be full. That must not end what keeps the app running.
        print(f"{now()} {message}", flush=True)


def run(installation):
    """Stay until stopped. Windows starts this, and Linux ends when it does."""
    installation.record()
    lock = open(installation.run / "keeper.lock", "a", encoding="utf-8")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise Problem("this installation is running already", IN_USE) from None
    with lock, open_log(installation.run / "keeper.log") as log:
        os.dup2(log.fileno(), 1)
        os.dup2(log.fileno(), 2)
        Keeper(installation, Stop()).loop()
    return DONE


def end(installation):
    """End `run` and all that it started."""
    if (pid := holder(installation.run / "keeper.lock")) is None:
        return
    if pid == UNKNOWN:
        raise Problem("cannot tell which process keeps this installation running, so nothing was ended")
    handle = os.pidfd_open(pid)
    try:
        if holder(installation.run / "keeper.lock") == pid:
            signal.pidfd_send_signal(handle, signal.SIGTERM)
        if not select.select([handle], [], [], STOP_SECONDS + 15)[0]:
            raise Problem(f"process {pid} keeps running")
    finally:
        os.close(handle)


class Keeper:
    def __init__(self, installation, stop):
        self.installation, self.stop = installation, stop
        self.supervisor = self.settling = self.release = None
        self.delay = self.failures = self.started = self.next_try = self.next_settling = 0

    def loop(self):
        say(f"keeping {self.installation.home} running")
        while not self.stop.requested:
            try:
                self._turn()
            except (OSError, ValueError, Problem) as exc:
                say(f"cannot go on yet: {exc}")
                time.sleep(1)
            time.sleep(POLL)
        if self.settling and self.settling.poll() is None:
            self.settling.kill()  # It ignores less than that, and nothing is lost: the next start goes on.
            self.settling.wait()
        self._end(self.supervisor)
        say("stopped")

    def _turn(self):
        record = self.installation.record()
        release = record["pairs"][-1]["release"]
        if release != self.release:
            self._end(self.supervisor)
            self.supervisor, self.release = None, release
            self.delay = self.failures = self.next_try = 0
            self._tell()
        if self.supervisor and self.supervisor.poll() is not None:
            say(f"the supervisor ended with {self.supervisor.returncode}")
            self.supervisor = None
            self.delay = next_delay(self.delay, time.monotonic() - self.started)
            self.failures = self.failures + 1 if self.delay > 1 else 1
            self.next_try = time.monotonic() + self.delay
            self._tell()
        if not self.supervisor and time.monotonic() >= self.next_try:
            self.started = time.monotonic()
            self.supervisor = self._start(self.installation.releases / release, "supervise")
        self._settle()

    def _settle(self):
        """Finish the change of a command that was cut off after the switch, or of one made while all was stopped."""
        if self.settling and (code := self.settling.poll()) is not None:
            self.settling, self.next_settling = None, time.monotonic() + (LONGEST_DELAY if code else 0)
        if self.settling or time.monotonic() < self.next_settling or self.installation.stopped():
            return
        if "before" not in self.installation.record() or self.installation.busy():  # The second one takes longer.
            return
        if "before" in self.installation.record():  # Read now, because a command may just have confirmed its own.
            say("the last change is unconfirmed")
            self.settling = self._start(self.installation.launcher.resolve().parent.parent, "settle")

    def _start(self, release, command):
        return subprocess.Popen([release / "deploy" / "platform.sh", self.installation.settings.file, command],
                                stdin=subprocess.DEVNULL, cwd="/")

    def _tell(self):
        write(self.installation.run / "keeper.json", json.dumps({"release": self.release, "failures": self.failures}))

    @staticmethod
    def _end(process):
        if not process or process.poll() is not None:
            return
        process.terminate()
        try:
            process.wait(STOP_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()  # Its guards end what it ran.
            process.wait()


# --- Supervision ------------------------------------------------------------------

def supervise(installation):
    """Keep the app and worker of this release running and make the daily backup, until stopped."""
    parent = os.getppid()
    stop = Stop()
    if not tie_to_parent(parent) or not installation.kept_running():
        return FAILED
    with open(installation.run / "supervisor.lock", "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)  # The one before may still be ending its programs.
        processes.end(installation.home, ("app", "worker", "backup", proxy.ROLE, certificates.ROLE))
        Supervisor(installation, stop).loop()
    return DONE


class Service:
    """The app or the worker."""

    def __init__(self, name, installation, supervisor):
        self.name, self.installation, self.supervisor = name, installation, supervisor
        self.process = self.reason = self.since = self.port = None
        self.delay = self.failures = self.started = self.next_try = 0

    def turn(self, wanted, pair, refused=None):
        if self.process and (code := self.process.poll()) is not None:
            self._ended(code)
        if refused or not wanted:
            self.end()
            self.reason = refused
        elif not self.process and time.monotonic() >= self.next_try:
            self._start(pair)

    def _ended(self, code):
        held_for = time.monotonic() - self.started
        self.process = self.since = None
        with self.installation.starting() as allowed:
            if not allowed:  # A command ended it.
                self.delay = self.failures = self.next_try = 0
                self.reason = "it waits for a command to finish"
                return
        self._try_later(code, held_for)

    def _try_later(self, code, held_for):
        self.delay = next_delay(self.delay, held_for)
        self.failures = self.failures + 1 if self.delay > 1 else 1
        self.next_try = time.monotonic() + self.delay
        self.reason = f"it ended with {code}"
        say(f"the {self.name} ended with {code}. Next start in {self.delay} s")
        if self.name == "worker" and code == FINAL_WORKER:
            self.supervisor.refuse_worker()

    def _start(self, pair):
        installation = self.installation
        with installation.starting() as allowed:
            if not allowed:
                self.reason = "it waits for a command to finish"
                return
            settings = operator.load(str(installation.settings.file))
            if installation.pair() != pair or installation.stopped():
                return  # A command changed that since this turn began.
            self.reason = app.obstacle(installation, pair)
            if self.name == "app" and not self.reason and not app.port_is_free(settings.port):
                self.reason = f"another program has port {settings.port}"
            if self.reason:
                self.next_try = time.monotonic() + 2
                return
            command = (app.app_command(installation, pair, settings.port) if self.name == "app"
                       else app.worker_command(installation, pair))
            with open_log(installation.run / f"{self.name}.log") as log:
                self.process = processes.start(
                    installation.home, self.name, command, log=log, folder=installation.release(pair) / "backend",
                    environment=app.environment(installation, pair, **settings.app, **(
                        {"STOCKPOT_PLATFORM_UPDATES": str(offers.folder(installation))} if self.name == "app" else {})))
        self.started, self.since, self.port = time.monotonic(), now(), settings.port
        say(f"started the {self.name}")

    def ask_to_end(self):
        """Tell its program to end. Only `end` waits for that."""
        if self.process:
            self.process.terminate()

    def end(self):
        self.ask_to_end()
        if self.process:
            self.process.wait()
            say(f"stopped the {self.name}")
        self.process = self.since = None
        self.delay = self.failures = self.next_try = 0

    def told(self):
        return {"since": self.since, "reason": self.reason, "failures": self.failures}


class Proxy(Service):
    """The proxy of the domain. It needs no database, so it stays up while a command changes the release."""

    def __init__(self, installation, supervisor):
        super().__init__(proxy.ROLE, installation, supervisor)
        self.plan = None

    def keep(self, wanted, settings, app_port):
        plan = proxy.plan(self.installation, settings, app_port) if wanted else None
        if plan != self.plan:
            self.end()
            self.plan = plan
        self.turn(plan is not None, None)

    def _ended(self, code):  # No command ends it alone, so this is a crash also while one runs.
        held_for = time.monotonic() - self.started
        self.process = None
        self._try_later(code, held_for)

    def _start(self, pair):
        with open_log(self.installation.run / "proxy.log") as log:
            self.process = proxy.start(self.installation, SOURCE / "deploy" / "platform.sh", self.plan, log)
        self.started = time.monotonic()
        say(f"started the {self.name}")


class Supervisor:
    def __init__(self, installation, stop):
        self.installation, self.stop = installation, stop
        self.app, self.worker = Service("app", installation, self), Service("worker", installation, self)
        self.backup = Backup(installation)
        self.copies, self.night = Copies(installation), Nights(installation)
        self.offers = offers.Offers(installation, say, open_log)
        self.proxy, self.certificates = Proxy(installation, self), Certificates(installation)
        self.pair = self.told = None

    def loop(self):
        while not self.stop.requested:
            try:
                self._turn()
            except (OSError, ValueError, Problem) as exc:
                say(f"cannot go on yet: {exc}")
                time.sleep(1)
            time.sleep(POLL)
        self.certificates.ask_to_end()
        parts = self.worker, self.app, self.backup, self.proxy
        for part in parts:
            part.ask_to_end()  # All at once, and then wait for each.
        for part in parts:
            part.end()
        self.copies.ask_to_end()
        self._tell()

    def _turn(self):
        installation = self.installation
        pair = installation.pair()
        if pair != self.pair:
            for service in (self.worker, self.app):
                service.end()
            self.pair = pair
        # Another release has its own supervisor, which `run` starts.
        wanted = pair["release"] == RELEASE and not installation.stopped()
        try:  # Before the app starts, because this says whether it may save yet.
            self.offers.turn(operator.load(str(installation.settings.file)), wanted)
        except Exception as exc:  # The app goes on, as below.
            say(f"nothing about updates for Settings: {exc!r}")
        self.app.turn(wanted, pair)
        settings = operator.load(str(installation.settings.file))
        self.worker.turn(wanted and settings.sends, pair, OTHER_DATABASE if self.worker_refused(pair) else None)
        self.backup.turn(wanted, pair)
        self._tell()
        try:
            self.proxy.keep(wanted, settings, self.app.port or settings.port)  # Where the app is, whatever the file says.
            self.certificates.turn(wanted, settings)
        except Exception as exc:  # The app goes on, whatever is wrong with the domain.
            say(f"no proxy and no certificates for now: {exc!r}")
            time.sleep(1)
        try:
            self.copies.turn(settings.copies)
            self.night.turn(wanted, settings)
        except Exception as exc:  # The app goes on, whatever is wrong with these two, such as an odd file in `run`.
            say(f"no copies and no night for now: {exc!r}")
            time.sleep(1)

    def refuse_worker(self):
        write(self.installation.run / "worker-refused.json", json.dumps(self._refusal(self.pair)))

    def _refusal(self, pair):
        return {"boot": processes.boot(), "release": pair["release"], "database": pair["database"]}

    def worker_refused(self, pair):
        """Whether the worker found another version. `start`, a boot or another pair makes it try again."""
        return read_json(self.installation.run / "worker-refused.json") == self._refusal(pair)

    def _tell(self):
        told = {"release": RELEASE, "app": self.app.told(), "worker": self.worker.told()}
        if told != self.told:
            write(self.installation.run / "supervisor.json", json.dumps(told))
            self.told = told


class Backup:
    """The daily backup. One that failed is tried again after half an hour, a missed one at once."""

    def __init__(self, installation):
        self.installation = installation
        self.process = self.database = None
        self.started = 0
        self.unwritten = self.beside = None  # A note that a full disk did not take, and what the file says instead.

    def turn(self, wanted, pair):
        self._write()
        if self.process:
            code = self.process.poll()
            if code is None and time.monotonic() - self.started > BACKUP_SECONDS:
                self.end()
                self._note(FAILED, "it took too long")
            elif code is not None:
                self.process = None
                self._note(code)
        elif wanted and self.is_due(pair["database"]) and not app.obstacle(self.installation, pair):
            self._start(pair)

    def noted(self):
        """The last try. One that is not in the file yet counts until another command writes there."""
        found = noted_backup(self.installation)
        if self.unwritten and found == self.beside:
            return self.unwritten
        self.unwritten = None
        return found

    def _note(self, code, problem=None):
        self.unwritten = _outcome(self.installation, self.noted(), self.database, code, problem)
        self.beside = noted_backup(self.installation)
        self._write()

    def _write(self):
        if self.unwritten and self.noted() is self.unwritten:
            with suppress(OSError):  # The next turn tries again. Until then this keeps the half hour.
                write(self.installation.run / "backup.json", json.dumps(self.unwritten))
                self.unwritten = None

    def is_due(self, database):
        found = self.noted()
        if found.get("database") != database:  # A rollback or restore put another file in use.
            return True
        moment = datetime.now().astimezone()
        minutes = operator.load(str(self.installation.settings.file)).backup_minute
        scheduled = moment.replace(hour=minutes // 60, minute=minutes % 60, second=0, microsecond=0)
        if scheduled > moment:
            scheduled -= timedelta(days=1)
        good, tried = (datetime.fromisoformat(found[name]) if found.get(name) else None for name in ("good", "tried"))
        if good and scheduled <= good <= moment:
            return False
        # A clock that was set back must not hold up the next one.
        return not tried or not timedelta(0) <= moment - tried < RETRY_BACKUP

    def _start(self, pair):
        with self.installation.starting() as allowed:
            if not allowed:
                return
            with open(self.installation.run / "backup.log", "wb") as log:
                release = self.installation.release(pair)
                self.process = processes.start(
                    self.installation.home, "backup", [
                        python(release), "-m", "platform_app.admin", "backup", "--database",
                        self.installation.database(pair), "--archives", self.installation.archives],
                    folder=release / "backend", environment=operator.clean_environment(), log=log)
        self.started, self.database = time.monotonic(), pair["database"]

    def ask_to_end(self):
        """Tell its program to end. Only `end` waits for that."""
        if self.process:
            self.process.terminate()

    def end(self):
        self.ask_to_end()
        if self.process:
            self.process.wait()
        self.process = None


class Copies:
    """Starts what copies the backups to the second folder. Nothing waits for it, as that folder may never answer."""

    def __init__(self, installation):
        self.installation = installation
        self.process = self.seen = self.folder = None
        self.next_look = 0

    def turn(self, folder):
        if not folder or (self.process and self.process.poll() is None):
            return
        newest = max((path.name for path in self.installation.archives.glob("*.manifest.json")), default=None)
        if (newest, folder) == (self.seen, self.folder) and time.monotonic() < self.next_look:
            return
        with open(self.installation.run / "copies.log", "wb") as log:
            self.process = copies.start(self.installation, SOURCE / "deploy" / "platform.sh", log)
        self.seen, self.folder, self.next_look = newest, folder, time.monotonic() + LOOK_AT_COPIES

    def ask_to_end(self):
        if self.process:
            self.process.terminate()


class Certificates:
    """Starts what renews the certificates of the proxy, at once after a start and then every few hours."""

    def __init__(self, installation):
        self.installation = installation
        self.process = self.seen = None
        self.started = self.next_look = 0

    def turn(self, wanted, settings):
        if self.process:
            code = self.process.poll()
            if code is None:
                if time.monotonic() - self.started > certificates.LONGEST:
                    self.process.terminate()
                return
            self.process = None
            self.next_look = time.monotonic() + (certificates.TRY_AGAIN if code else certificates.LOOK_AGAIN)
        if not wanted or not proxy.plan(self.installation, settings, settings.port):
            self.seen = None  # The next start looks at once.
            return
        seen = settings.domain, settings.dns_token_file, _changed(settings.dns_token_file)
        if seen == self.seen and time.monotonic() < self.next_look:
            return
        with open_log(self.installation.run / "certificates.log") as log:
            self.process = certificates.start(self.installation, SOURCE / "deploy" / "platform.sh", log)
        self.seen, self.started = seen, time.monotonic()

    def ask_to_end(self):
        if self.process:
            self.process.terminate()


def _changed(path):
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return None


class Nights:
    """Starts the update of a night, and starts it again if it was cut off. It outlives this supervisor."""

    def __init__(self, installation):
        self.installation = installation
        self.process = None
        self.next_try = 0

    def turn(self, wanted, settings):
        if self.process and self.process.poll() is not None:
            self.process = None
        if time.monotonic() < self.next_try:
            return
        self.next_try = time.monotonic() + 1
        nights.note_switch(self.installation, settings.nightly, settings.nightly_minute)
        if not wanted or not settings.nightly or not nights.is_due(
                nights.read(self.installation), nights.wall(), settings.nightly_minute) or nights.runs(self.installation):
            return
        self.next_try = time.monotonic() + RETRY_NIGHT
        with open_log(self.installation.run / "night.log") as log:
            self.process = processes.start_alone(
                self.installation.home, "night", [SOURCE / "deploy" / "platform.sh", settings.file, "night"],
                environment=operator.clean_environment(), log=log)
        say("started the night")


def _last_line(log):
    try:
        return log.read_text(encoding="utf-8", errors="replace").splitlines()[-1]
    except (OSError, IndexError):
        return None


def noted_backup(installation):
    return read_json(installation.run / "backup.json") or {}


def note_backup(installation, database, code, problem=None):
    """Record how a backup went, because the archives alone do not show one that failed."""
    found = _outcome(installation, noted_backup(installation), database, code, problem)
    write(installation.run / "backup.json", json.dumps(found))


def _outcome(installation, before, database, code, problem):
    # A good backup of another database file does not count for this one.
    good = before.get("good") if before.get("database") == database else None
    found = {"database": database, "tried": now(), "good": good}
    if code == DONE:
        found.update(good=found["tried"], problem=None)
    else:
        found["problem"] = problem or _last_line(installation.run / "backup.log") or f"it ended with {code}"
        say(f"the backup failed: {found['problem']}")
    return found
