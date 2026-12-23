"""Keep one platform worker running for an isolated installation: `deploy/platform-worker.sh`.

The supervisor restarts the worker parent (`platform_app.worker`), which restarts its own child. Each parent
leads its own process group, so a child that outlives it is found and ended before a replacement starts.
A worker group is signalled only after /proc shows that every member is this installation's supervised worker,
and a supervisor only when its PID and start time match the state file. Every file is beside the database,
inside `--root`. Linux only.
"""

import argparse
import fcntl
import json
import logging
import os
import signal
import subprocess
import sys
import time
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from platform_app import queue_client, worker

log = logging.getLogger("stockpot.supervisor")

BACKEND = Path(__file__).resolve().parent.parent
FAILED, REFUSED, NOT_RUNNING = 1, 2, 3
# Set on every worker a supervisor launches, and inherited by its child. A hand-run worker never has it.
SUPERVISED = "STOCKPOT_PLATFORM_SUPERVISED"
START_SECONDS = 30
STOP_SECONDS = 30
TERM_SECONDS = 15  # One queue call can take 10 s.
KILL_SECONDS = 5
LOCK_SECONDS = 10
UNRECORDED_SECONDS = 5
NOT_SENDING = "inference disabled; no worker started"
# Waiting changes neither, so `worker.supervise` returns on them.
FINAL = {worker.ALREADY_RUNNING: "another worker or supervisor already has this database",
         worker.INCOMPATIBLE: "the database is incompatible with this version"}


class Refused(Exception):
    """The configuration is not a safe isolated installation."""


class Uncertain(Exception):
    """A process is not shown to be this installation's, or did not die. Nothing more is signalled."""


@dataclass(frozen=True)
class Installation:
    root: Path
    database: Path

    def file(self, suffix):
        return self.database.with_name(self.database.name + suffix)

    @property
    def state_file(self):
        return self.file(".supervisor.json")

    @property
    def log_file(self):
        return self.file(".supervisor.log")

    def state(self):
        try:
            return json.loads(self.state_file.read_text())
        except FileNotFoundError:
            return None
        except ValueError as error:
            raise Uncertain(f"{self.state_file} is unreadable") from error

    def save(self, state):
        temporary = self.file(".supervisor.json.tmp")
        with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as handle:
            json.dump(state, handle)
        os.replace(temporary, self.state_file)

    def lock(self):
        """The supervisor lock, held until closed, or None. The file is never unlinked."""
        self.database.parent.mkdir(parents=True, exist_ok=True)
        handle = os.fdopen(os.open(self.file(".supervisor.lock"), os.O_WRONLY | os.O_CREAT, 0o600), "w")
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            handle.close()
            return None
        return handle


def installation(root, environ):
    """Check the paths alone. Nothing is created or opened here."""
    root = Path(root)
    if not root.is_absolute() or not root.is_dir():
        raise Refused("--root must be an absolute path to an existing directory")
    value = environ.get("STOCKPOT_PLATFORM_DB")
    if not value or not Path(value).is_absolute():
        raise Refused("Set STOCKPOT_PLATFORM_DB to an absolute path inside --root")
    root, database = root.resolve(), Path(value).resolve()
    if database == root or not database.is_relative_to(root):
        raise Refused("STOCKPOT_PLATFORM_DB must be inside --root")
    household = Path(environ.get("RECIPE_DEPLOY_DATA_DIR") or Path.home() / ".local/share/recipe-app").resolve()
    if root.is_relative_to(household) or household.is_relative_to(root):
        raise Refused("--root must be apart from the household data directory")
    return Installation(root, database)


# Processes, read from /proc

@cache
def _boot():
    return Path("/proc/sys/kernel/random/boot_id").read_text().strip()


def _process(pid):
    """(parent, group, started) of a live process. None once it has exited, even before it is reaped."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_bytes()
    except OSError:
        return None
    fields = stat[stat.rindex(b")") + 2:].split()  # The name before the last ")" may hold anything.
    if fields[0] in (b"Z", b"X"):
        return None
    return int(fields[1]), int(fields[2]), f"{_boot()}:{int(fields[19])}"


def _alive(recorded):
    found = _process(recorded["pid"])
    return bool(found) and found[2] == recorded["started"]


def _members(group):
    return [int(entry) for entry in os.listdir("/proc")
            if entry.isdigit() and (found := _process(int(entry))) and found[1] == group]


def _null_separated(pid, name):
    try:
        return Path(f"/proc/{pid}/{name}").read_bytes().split(b"\0")
    except OSError:
        return []


def _owned(pid, database):
    """Whether this is a worker some supervisor of this database launched."""
    if b"platform_app.worker" not in _null_separated(pid, "cmdline"):
        return False
    environment = _null_separated(pid, "environ")
    return f"{SUPERVISED}=1".encode() in environment and b"STOCKPOT_PLATFORM_DB=" + os.fsencode(database) in environment


def _worker_groups(database):
    """The process groups holding a supervised worker of this database, whether or not one was recorded."""
    return sorted({found[1] for entry in os.listdir("/proc")
                   if entry.isdigit() and _owned(int(entry), database) and (found := _process(int(entry)))})


def _foreign(group, database):
    """Members of the group that are not shown to be this installation's worker."""
    for _ in range(10):  # A process inside exec briefly shows no command line.
        foreign = [pid for pid in _members(group) if not _owned(pid, database) and _process(pid)]
        if not foreign:
            break
        time.sleep(0.05)
    return foreign


def _wait(done, seconds):
    deadline = time.monotonic() + seconds
    while not (result := done()) and time.monotonic() < deadline:
        time.sleep(0.05)
    return result


def end_group(group, database):
    """Stop this installation's worker group, then kill what remains. True when something was signalled.

    A live parent alone gets SIGTERM and stops its child. A second SIGTERM can hang that child.
    """
    signalled = False
    for signum, seconds in ((signal.SIGTERM, TERM_SECONDS), (signal.SIGKILL, KILL_SECONDS)):
        if not _members(group):
            return signalled
        if foreign := _foreign(group, database):
            raise Uncertain(f"process group {group} holds {foreign}, not shown to be this worker")
        try:
            if signum == signal.SIGTERM and _process(group):
                os.kill(group, signum)
            else:
                os.killpg(group, signum)
            signalled = True
        except ProcessLookupError:
            pass
        _wait(lambda: not _members(group), seconds)
    if _members(group):
        raise Uncertain(f"process group {group} outlived SIGKILL")
    return signalled


def _end_supervisor(recorded):
    for signum, seconds in ((signal.SIGTERM, STOP_SECONDS), (signal.SIGKILL, KILL_SECONDS)):
        if not _alive(recorded):
            return
        try:
            os.kill(recorded["pid"], signum)
        except ProcessLookupError:
            return
        _wait(lambda: not _alive(recorded), seconds)
    if _alive(recorded):
        raise Uncertain("the supervisor outlived SIGKILL")


def _recorded_group(state):
    """The worker group a state file names, unless it was recorded before a reboot."""
    if state and state["supervisor"]["started"].startswith(_boot() + ":"):
        return state["worker_group"]
    return None


def _reclaim(database, recorded_group):
    """End every worker an earlier supervisor left. Call only while holding the supervisor lock."""
    groups = set(_worker_groups(database))
    if recorded_group and _members(recorded_group):
        groups.add(recorded_group)  # One that is not ours raises rather than being ignored.
    return any([end_group(group, database) for group in sorted(groups)])


def _database_free(database):
    try:
        worker.claim_single_instance(database).close()
    except RuntimeError:
        return False
    return True


def _consumer(database):
    """The process holding the database's worker lock, or None."""
    try:
        inode = database.with_name(database.name + ".worker.lock").stat().st_ino
    except FileNotFoundError:
        return None
    for line in Path("/proc/locks").read_text().splitlines():
        fields = line.split()
        if fields[1] == "FLOCK" and fields[5].endswith(f":{inode}"):
            return int(fields[4])
    return None


# Commands

class _Stop:
    """A stop request for signal handlers to set. It takes no lock: a second signal deadlocks `Event.set`."""

    requested = False

    def set(self, *_):
        self.requested = True

    def is_set(self):
        return self.requested

    def wait(self, seconds):
        deadline = time.monotonic() + seconds
        while not self.requested and time.monotonic() < deadline:
            time.sleep(0.05)
        return self.requested


class _RecordedStop:
    """The stop event `worker.supervise` sees, so that `status` can show the delay it is waiting out."""

    def __init__(self, stop, record):
        self.stop, self.record = stop, record

    def is_set(self):
        return self.stop.is_set()

    def wait(self, seconds):
        self.record(next_delay=seconds)
        self.stop.wait(seconds)
        self.record(next_delay=None)


def run(target):
    """Supervise in the foreground until stopped or until the worker exits for good."""
    stop = _Stop()
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, stop.set)
    os.umask(0o077)  # The worker's heartbeat and lock are created by these processes too.
    lock = target.lock()
    if not lock:
        log.error("already supervising this database")
        return worker.ALREADY_RUNNING
    with lock:
        left = _recorded_group(target.state())
        state = {"supervisor": {"pid": os.getpid(), "started": _process(os.getpid())[2]},
                 "worker_group": left, "restarts": 0, "last_exit": None, "next_delay": None}

        def record(**values):
            state.update(values)
            target.save(state)

        record()
        if _reclaim(target.database, left):
            log.warning("Ended the worker an earlier supervisor left running.")
        record(worker_group=None)

        def run_child():
            if stop.is_set():
                return 0
            if state["last_exit"] is not None:
                state["restarts"] += 1
            process = subprocess.Popen(
                [sys.executable, "-m", "platform_app.worker"], cwd=BACKEND, process_group=0,
                env={**os.environ, "STOCKPOT_PLATFORM_DB": str(target.database), SUPERVISED: "1"})
            record(worker_group=process.pid)
            log.info("Started worker %s.", process.pid)
            # WNOWAIT leaves an exited parent unreaped, so its group ID cannot be reused while the group is ended.
            while not stop.is_set() and not os.waitid(os.P_PID, process.pid, os.WEXITED | os.WNOWAIT | os.WNOHANG):
                stop.wait(0.1)
            end_group(process.pid, target.database)
            code = process.wait()
            record(worker_group=None, last_exit=code)
            log.info("Worker %s and its group ended with %s.", process.pid, code)
            if not stop.is_set() and code not in FINAL:
                if not _wait(lambda: _database_free(target.database), LOCK_SECONDS):
                    return worker.ALREADY_RUNNING
            return code

        code = worker.supervise(run_child, _RecordedStop(stop, record))
        target.state_file.unlink(missing_ok=True)
        if stop.is_set():
            log.info("Stopped.")
            return 0
        log.error("Supervision ended: %s.", FINAL.get(code, code))
        return code


def start(target):
    """Detach `run` and return once its worker holds the database and has touched the heartbeat."""
    target.database.parent.mkdir(parents=True, exist_ok=True)
    heartbeat = target.file(".worker")

    def beat():
        try:
            return heartbeat.stat().st_mtime_ns
        except FileNotFoundError:
            return None

    before = beat()
    with os.fdopen(os.open(target.log_file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600), "a") as output:
        process = subprocess.Popen(
            [sys.executable, "-m", "platform_app.worker_supervisor", "run", "--root", str(target.root)],
            cwd=BACKEND, stdin=subprocess.DEVNULL, stdout=output, stderr=output, start_new_session=True)

    def ours():
        """Another supervisor's worker, or a hand-run one, is not the answer to this start."""
        consumer = _process(_consumer(target.database) or 0)
        parent = consumer and _process(consumer[0])
        return bool(parent) and parent[0] == process.pid and beat() != before

    up = _wait(lambda: ours() or process.poll() is not None, START_SECONDS)
    if up and process.poll() is None:
        print(f"supervising (pid {process.pid}); log: {target.log_file}")
        return 0
    code = process.poll()
    if code is None:
        process.terminate()
        try:
            process.wait(STOP_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()  # The next start or stop ends its worker.
            process.wait()
        reason = f"no heartbeat in {START_SECONDS} s"
    else:
        reason = FINAL.get(code, f"the supervisor exited with {code}")
    print(f"not started: {reason}. See {target.log_file}", file=sys.stderr)
    return code if code and code > 0 else FAILED


def status(target):
    state = target.state()
    running = bool(state) and _alive(state["supervisor"])
    group = _recorded_group(state)
    members = _members(group) if group else []
    uncertain = bool(members) and bool(_foreign(group, target.database))
    if uncertain:
        line = f"uncertain (group {group})"
    elif running and group in members:
        child = next((str(pid) for pid in members if b"--child" in _null_separated(pid, "cmdline")), "none")
        line = f"running (pid {group}, child {child})"
    elif left := _worker_groups(target.database):
        line = f"{'ending' if running else 'orphaned'} (group {left[0]})"
    else:
        line = "stopped"
    supervisor = f"running (pid {state['supervisor']['pid']})" if running else "stopped"
    last = state and state["last_exit"]
    delay = state and state["next_delay"]
    print(f"database   : {target.database}")
    print(f"supervisor : {supervisor}")
    print(f"worker     : {line}")
    print(f"heartbeat  : {'ok' if worker.worker_status(target.database)['alive'] else 'missing'}")
    print(f"restarts   : {state['restarts'] if state else 0}" + (f" (last exit {last})" if last is not None else ""))
    print(f"next delay : {f'{delay}s' if running and delay else 'none'}")
    if uncertain:
        return FAILED
    return 0 if running else NOT_RUNNING


def stop(target):
    if not target.state_file.exists() and not target.file(".supervisor.lock").exists():
        print("not running")
        return 0
    stopped = False
    deadline = time.monotonic() + UNRECORDED_SECONDS
    while not (lock := target.lock()):
        state = target.state()
        if state and _alive(state["supervisor"]):
            _end_supervisor(state["supervisor"])
            stopped = True
            deadline = time.monotonic() + UNRECORDED_SECONDS
        elif time.monotonic() > deadline:
            raise Uncertain("the supervisor lock is held, but no recorded supervisor is running")
        else:
            time.sleep(0.1)
    with lock:
        group = _recorded_group(target.state())  # Left when the supervisor was lost or could not finish.
        ended = _reclaim(target.database, group)
        stopped = stopped or ended
        if (group or ended) and not _wait(lambda: _database_free(target.database), LOCK_SECONDS):
            raise Uncertain("another worker has the database. The state file is kept")
        target.state_file.unlink(missing_ok=True)
    print("stopped" if stopped else "not running")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog="platform-worker.sh")
    parser.add_argument("command", choices=("start", "run", "status", "stop"))
    parser.add_argument("--root", required=True, help="the isolated installation's directory")
    arguments = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s supervisor: %(message)s",
                        force=True)  # A library the worker imports configures logging first.
    try:
        target = installation(arguments.root, os.environ)
        if arguments.command in ("start", "run"):
            try:
                provider = queue_client.from_environment()
            except ValueError as error:
                raise Refused(str(error)) from error
            if not provider or provider.verification == "disabled":
                print(NOT_SENDING)
                return 0
        return {"start": start, "run": run, "status": status, "stop": stop}[arguments.command](target)
    except Refused as error:
        print(error, file=sys.stderr)
        return REFUSED
    except Uncertain as error:
        print(f"uncertain: {error}. Nothing more was signalled.", file=sys.stderr)
        return FAILED


if __name__ == "__main__":
    raise SystemExit(main())
