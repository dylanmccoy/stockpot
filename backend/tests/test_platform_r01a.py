"""R01A: disposable installations, real worker processes and a fake loopback queue. Linux only.

Every test ends its own processes by PID. They are the ones naming its temporary database.
"""

import fcntl
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Thread

import pytest
from fastapi.testclient import TestClient

from platform_app import worker_supervisor
from platform_app.database import write_transaction
from platform_app.main import create_app
from platform_app.persistence import execute
from platform_app.queue_client import Provider
from platform_app.worker import ALREADY_RUNNING, INCOMPATIBLE, supervise
from platform_app.worker_ticks import Worker
from tests.platform_fixtures import queue
from tests.test_platform_p01 import register
from tests.test_platform_p20 import ANSWER, ask, capture, check, outcomes, rows

BACKEND = Path(__file__).resolve().parent.parent
SCRIPT = BACKEND.parent / "deploy" / "platform-worker.sh"
DISABLED = "inference disabled; no worker started"


def until(condition, timeout=30, message="condition"):
    deadline = time.monotonic() + timeout
    while not (result := condition()):
        assert time.monotonic() < deadline, f"timed out waiting for {message}"
        time.sleep(0.05)
    return result


def alive(pid):
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return False
    return stat[stat.rindex(")") + 2] not in "ZX"


class Installation:
    """One temporary installation, and what the operator can see and run."""

    def __init__(self, base, url):
        self.root = base / "installation"
        self.root.mkdir(parents=True)
        self.database = self.root / "platform.sqlite"
        self.env = {name: value for name, value in os.environ.items() if not name.startswith("STOCKPOT_")}
        self.env["STOCKPOT_PLATFORM_DB"] = str(self.database)
        self.env["RECIPE_DEPLOY_DATA_DIR"] = str(base / "household")
        if url:
            self.env["STOCKPOT_PLATFORM_INFERENCE_URL"] = url

    def file(self, suffix):
        return self.database.with_name(self.database.name + suffix)

    def command(self, name, root=None, env=None):
        return subprocess.run([str(SCRIPT), name, "--root", str(root or self.root)], env=env or self.env,
                              capture_output=True, text=True, timeout=90)

    def start(self):
        result = self.command("start")
        assert result.returncode == 0, result.stdout + result.stderr + self.log()
        return result

    def stop(self):
        result = self.command("stop")
        assert result.returncode == 0, result.stdout + result.stderr + self.log()
        return result.stdout.strip()

    def status(self):
        result = self.command("status")
        lines = dict(line.split(":", 1) for line in result.stdout.splitlines())
        return {"code": result.returncode, **{name.strip(): value.strip() for name, value in lines.items()}}

    def recorded(self):
        """The state file. It is quicker to read than `status`, which a short delay can outrun."""
        path = self.file(".supervisor.json")
        return json.loads(path.read_text()) if path.exists() else {}

    def log(self):
        path = self.file(".supervisor.log")
        return path.read_text() if path.exists() else ""

    def processes(self):
        """Live supervisor, parent and child PIDs that name this database, read straight from /proc."""
        found = {"supervisor": [], "parent": [], "child": []}
        wanted = b"STOCKPOT_PLATFORM_DB=" + os.fsencode(self.database)
        for entry in os.listdir("/proc"):
            if not entry.isdigit():
                continue
            try:
                arguments = Path(f"/proc/{entry}/cmdline").read_bytes().split(b"\0")
                environment = Path(f"/proc/{entry}/environ").read_bytes().split(b"\0")
            except OSError:
                continue
            if wanted not in environment or not alive(entry):
                continue
            if b"platform_app.worker_supervisor" in arguments and b"run" in arguments:
                found["supervisor"].append(int(entry))
            elif b"platform_app.worker" in arguments:
                found["child" if b"--child" in arguments else "parent"].append(int(entry))
        return found

    def running(self):
        """(supervisor, parent, child) once exactly one of each is up and the heartbeat is there."""
        def one_of_each():
            found = self.processes()
            if all(len(pids) == 1 for pids in found.values()) and self.file(".worker").exists():
                return tuple(found[role][0] for role in ("supervisor", "parent", "child"))
        return until(one_of_each, message="one supervisor, parent and child\n" + self.log())

    def beat(self):
        return self.file(".worker").stat().st_mtime_ns

    def beats_after(self, mark):
        until(lambda: self.beat() > mark, message="a fresh heartbeat")

    def gone(self):
        return not any(self.processes().values())

    def cleanup(self):
        try:
            self.command("stop")
        finally:
            for pids in self.processes().values():
                for pid in pids:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass


@pytest.fixture
def installations(tmp_path):
    made = []

    def make(url, name="one"):
        made.append(Installation(tmp_path / name, url))
        return made[-1]

    yield make
    for installation in made:
        installation.cleanup()


@pytest.fixture
def installation(installations, queue):
    return installations(queue.url)


@pytest.fixture
def app(installation, queue):
    application = create_app(installation.database, "fixture-code", inference=Provider(queue.url))
    yield application
    application.state.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield client


@pytest.fixture
def auth(client):
    return register(client)


def stage(app):
    return rows(app, "SELECT state, external_id, attempt, lease_until, problem FROM import_stages "
                     "ORDER BY attempt DESC, rowid DESC")[0]


def poll_now(app):
    """Skip the real-time poll backoff in the fixture row."""
    with write_transaction(app.state.engine) as connection:
        execute(connection, "UPDATE import_stages SET next_at = 0")


def polls(queue):
    return queue.requests.count(("GET", "/queue/jobs/job-1"))


def submissions(queue):
    return queue.requests.count(("POST", "/queue/submit"))


def acknowledged(app, client, auth):
    """Capture one import and wait until its job is acknowledged and no claim is held."""
    draft = capture(client, auth)
    until(lambda: stage(app)["state"] == "submitted" and stage(app)["lease_until"] is None,
          message="an acknowledged job")
    return draft


def approve(client, auth, draft):
    response = client.post(f"/api/imports/{draft['id']}/approve", headers=auth,
                           json={"operation_id": "approve-" + draft["id"], "draft_id": draft["draft_id"]})
    assert response.status_code == 200, response.text
    return response.json()


# Configuration

def no_database(one, env):
    del env["STOCKPOT_PLATFORM_DB"]


def relative_database(one, env):
    env["STOCKPOT_PLATFORM_DB"] = "platform.sqlite"


def outside_database(one, env):
    env["STOCKPOT_PLATFORM_DB"] = str(one.root / ".." / "elsewhere.sqlite")


def symlinked_database(one, env):
    (one.root / "escape").symlink_to(one.root.parent)
    env["STOCKPOT_PLATFORM_DB"] = str(one.root / "escape" / "elsewhere.sqlite")


def household_root(one, env):
    env["RECIPE_DEPLOY_DATA_DIR"] = str(one.root)


def household_inside_root(one, env):
    env["RECIPE_DEPLOY_DATA_DIR"] = str(one.root / "data")


def default_household_root(one, env):
    del env["RECIPE_DEPLOY_DATA_DIR"]
    env["HOME"] = str(one.root.parent / "home")
    household = Path(env["HOME"]) / ".local/share/recipe-app"
    household.parent.mkdir(parents=True)
    household.symlink_to(one.root)


@pytest.mark.parametrize("unsafe, reason", [
    (no_database, "STOCKPOT_PLATFORM_DB"), (relative_database, "STOCKPOT_PLATFORM_DB"),
    (outside_database, "inside --root"), (symlinked_database, "inside --root"), (household_root, "household"),
    (household_inside_root, "household"), (default_household_root, "household"),
])
def test_unsafe_configuration_is_refused(installation, unsafe, reason):
    env = dict(installation.env)
    unsafe(installation, env)
    before = sorted(installation.root.parent.rglob("*"))
    for name in ("start", "run", "status", "stop"):
        result = installation.command(name, env=env)
        assert result.returncode == 2, (name, result.stdout, result.stderr)
        assert reason in result.stderr
    assert sorted(installation.root.parent.rglob("*")) == before
    assert installation.gone()


@pytest.mark.parametrize("root", ["installation", "/nonexistent/stockpot-r01a"])
def test_root_must_be_an_existing_absolute_directory(installation, root):
    result = installation.command("start", root=root)
    assert result.returncode == 2 and "--root" in result.stderr
    assert list(installation.root.iterdir()) == []


@pytest.mark.parametrize("verification", ["always", "disabled"])
def test_non_loopback_queue_is_refused(installation, queue, verification):
    env = {**installation.env, "STOCKPOT_PLATFORM_INFERENCE_URL": "http://192.0.2.1:8080",
           "STOCKPOT_PLATFORM_INFERENCE_VERIFICATION": verification}
    for name in ("start", "run"):
        result = installation.command(name, env=env)
        assert result.returncode == 2 and "loopback" in result.stderr, (name, result.stdout, result.stderr)
    assert list(installation.root.iterdir()) == []
    assert queue.requests == []


@pytest.mark.parametrize("off", ["unset", "disabled"])
def test_disabled_worker_leaves_manual_import_usable(installation, queue, off):
    provider = None
    if off == "unset":
        del installation.env["STOCKPOT_PLATFORM_INFERENCE_URL"]
    else:
        installation.env["STOCKPOT_PLATFORM_INFERENCE_VERIFICATION"] = "disabled"
        provider = Provider(queue.url, verification="disabled")
    for name in ("start", "run"):
        result = installation.command(name)
        assert result.returncode == 0 and result.stdout.strip() == DISABLED, (name, result.stderr)
    assert list(installation.root.iterdir()) == []
    assert installation.gone()
    assert installation.status()["code"] == 3
    assert installation.stop() == "not running"
    app = create_app(installation.database, "fixture-code", inference=provider)
    with TestClient(app) as client:
        auth = register(client)
        assert approve(client, auth, capture(client, auth))["state"] == "approved"
    app.state.engine.dispose()
    assert queue.requests == []


def test_import_saves_while_supervision_is_stopped(installation, queue, app, client, auth):
    installation.start()
    assert installation.stop() == "stopped"
    draft = capture(client, auth)
    assert check(client, auth, draft)["check"]["state"] == "queued"
    assert approve(client, auth, draft)["state"] == "approved"
    assert installation.gone()
    assert queue.requests == []


# Supervision

def test_start_status_and_stop(installation, queue, app, client, auth):
    started = installation.start()
    supervisor, parent, child = installation.running()
    assert started.stdout.strip() == f"supervising (pid {supervisor}); log: {installation.file('.supervisor.log')}"
    assert [os.getpgid(pid) for pid in (supervisor, parent, child)] == [supervisor, parent, parent]
    acknowledged(app, client, auth)  # The job reaches the fixture queue over loopback.
    assert submissions(queue) == 1
    until(lambda: installation.status()["heartbeat"] == "ok")
    status = installation.status()
    assert status == {"code": 0, "database": str(installation.database), "supervisor": f"running (pid {supervisor})",
                      "worker": f"running (pid {parent}, child {child})", "heartbeat": "ok", "restarts": "0",
                      "next delay": "none"}
    for suffix in (".supervisor.lock", ".supervisor.json", ".supervisor.log", ".worker", ".worker.lock"):
        assert installation.file(suffix).stat().st_mode & 0o777 == 0o600, suffix
    for pid in (supervisor, parent, child):
        for descriptor in Path(f"/proc/{pid}/fd").iterdir():
            try:
                target = os.readlink(descriptor)
            except FileNotFoundError:
                continue
            if target.startswith("/") and target != "/dev/null":
                assert Path(target).is_relative_to(installation.root), target
    assert queue.url not in installation.log()

    again = installation.command("start")
    assert again.returncode == ALREADY_RUNNING and "already" in again.stderr
    assert installation.running() == (supervisor, parent, child)

    assert installation.stop() == "stopped"
    assert installation.gone()
    assert f"Worker {parent} and its group ended with 0." in installation.log()
    assert not installation.file(".supervisor.json").exists()
    assert installation.stop() == "not running"
    after = installation.status()
    assert (after["code"], after["supervisor"], after["worker"]) == (3, "stopped", "stopped")


@pytest.mark.parametrize("signals", [(signal.SIGTERM,), (signal.SIGINT,), (signal.SIGHUP,),
                                     (signal.SIGTERM, signal.SIGHUP), (signal.SIGHUP, signal.SIGTERM)])
def test_foreground_run_stops_cleanly(installation, signals):
    output = installation.root / "run.log"
    with output.open("w") as sink:
        process = subprocess.Popen([str(SCRIPT), "run", "--root", str(installation.root)], env=installation.env,
                                   stdout=sink, stderr=sink)
    try:
        supervisor, parent, _ = installation.running()
        assert supervisor == process.pid
        for signum in signals:
            os.kill(process.pid, signum)
        assert process.wait(10) == 0, output.read_text()
        assert f"Worker {parent} and its group ended with 0." in output.read_text()
        assert installation.gone()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def test_concurrent_starts_leave_one_consumer(installation):
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: installation.command("start"), range(2)))
    assert sorted(result.returncode for result in results) == [0, ALREADY_RUNNING], [r.stderr for r in results]
    installation.running()


def test_start_looks_past_a_lock_on_another_file_with_the_same_inode(installation, monkeypatch):
    read_text = Path.read_text

    def with_foreign_lock(path, *args, **options):
        """The kernel can list a lock on another file system first. Two of them cannot be made without mounting."""
        text = read_text(path, *args, **options)
        lock = installation.file(".worker.lock")
        if path != Path("/proc/locks") or not lock.exists():
            return text
        return f"1: FLOCK  ADVISORY  WRITE {os.getpid()} 00:4f:{lock.stat().st_ino} 0 EOF\n{text}"

    monkeypatch.setattr(Path, "read_text", with_foreign_lock)
    for name in ("STOCKPOT_PLATFORM_DB", "STOCKPOT_PLATFORM_INFERENCE_URL", "RECIPE_DEPLOY_DATA_DIR"):
        monkeypatch.setenv(name, installation.env[name])
    target = worker_supervisor.Installation(installation.root, installation.database)
    assert worker_supervisor.start(target) == 0, installation.log()
    installation.running()


def test_missing_heartbeat_is_reported(installation):
    installation.start()
    before = installation.running()
    child = before[2]
    os.kill(child, signal.SIGSTOP)
    try:
        old = time.time() - 61
        os.utime(installation.file(".worker"), (old, old))
        assert installation.status()["heartbeat"] == "missing"
        time.sleep(1)  # A stale heartbeat alone starts nothing.
        assert installation.running() == before
    finally:
        os.kill(child, signal.SIGCONT)
    until(lambda: installation.status()["heartbeat"] == "ok")


def test_child_loss_keeps_the_worker_parent(installation, queue, app, client, auth):
    installation.start()
    supervisor, parent, child = installation.running()
    acknowledged(app, client, auth)
    os.kill(child, signal.SIGKILL)
    until(lambda: not alive(child))
    mark = installation.beat()
    until(lambda: installation.processes()["child"] not in ([], [child]))
    supervisor_after, parent_after, child_after = installation.running()
    assert (supervisor_after, parent_after) == (supervisor, parent) and child_after != child
    installation.beats_after(mark)
    assert installation.status()["restarts"] == "0"
    assert "Restarting in 2s" in installation.log()

    seen = polls(queue)
    poll_now(app)
    until(lambda: polls(queue) > seen, message="another poll of job-1")
    assert submissions(queue) == 1
    assert (stage(app)["external_id"], stage(app)["attempt"]) == ("job-1", 1)


def test_parent_loss_leaves_one_consumer(installation, queue, app, client, auth):
    installation.start()
    supervisor, parent, child = installation.running()
    draft = acknowledged(app, client, auth)
    assert submissions(queue) == 1

    os.kill(parent, signal.SIGKILL)
    until(lambda: not alive(parent) and not alive(child), message="the old group to end")
    mark = installation.beat()
    waiting = until(lambda: (state := installation.recorded()).get("next_delay") and state, message="the backoff")
    assert (waiting["next_delay"], waiting["restarts"], waiting["last_exit"]) == (2, 0, -9)
    until(lambda: installation.processes()["parent"] not in ([], [parent]))
    supervisor_after, parent_after, child_after = installation.running()
    assert supervisor_after == supervisor and parent_after != parent and child_after != child
    assert os.getpgid(child_after) == parent_after
    installation.beats_after(mark)
    until(lambda: installation.status()["restarts"] == "1 (last exit -9)")

    seen = polls(queue)
    poll_now(app)
    until(lambda: polls(queue) > seen, message="another poll of job-1")
    assert submissions(queue) == 1
    assert (stage(app)["external_id"], stage(app)["attempt"]) == ("job-1", 1)
    assert installation.processes()["child"] == [child_after]

    queue.complete(ANSWER)
    poll_now(app)
    until(lambda: stage(app)["state"] == "complete", message="the result")
    assert check(client, auth, draft)["check"]["state"] == "complete"
    assert outcomes(app) == ["complete"]

    assert installation.stop() == "stopped"
    assert not any(alive(pid) for pid in (supervisor, parent_after, child_after)) and installation.gone()
    assert not installation.file(".supervisor.json").exists()
    assert installation.stop() == "not running"


def test_second_delivery_applies_once(installation, queue, app, client, auth):
    installation.start()
    installation.running()
    draft = acknowledged(app, client, auth)
    assert installation.stop() == "stopped"
    queue.complete(ANSWER)
    poll_now(app)

    # The first delivery is held at the queue until its claim has been replaced.
    seen = polls(queue)
    held = queue.gate = Event()
    queue.entered.clear()
    slow = Worker(app.state.engine, Provider(queue.url), clock=lambda: time.time() - 121)
    late = Thread(target=slow.tick)
    late.start()
    try:
        assert queue.entered.wait(5)
        queue.gate = None
        installation.start()
        until(lambda: stage(app)["state"] == "complete", message="the second delivery")
        applied = rows(app, "SELECT * FROM import_stages")
    finally:
        held.set()
        late.join(15)
    assert not late.is_alive()
    assert rows(app, "SELECT * FROM import_stages") == applied
    assert outcomes(app) == ["complete"]
    assert polls(queue) == seen + 2 and submissions(queue) == 1
    assert check(client, auth, draft)["check"]["state"] == "complete"


def test_lost_acknowledgement_stays_uncertain(installation, queue, app, client, auth):
    queue.dedup = True
    queue.lose_acknowledgement = True
    installation.start()
    _, parent, _ = installation.running()
    draft = capture(client, auth)
    until(lambda: stage(app)["problem"] == "uncertain_submission", message="an uncertain submission")
    os.kill(parent, signal.SIGKILL)
    until(lambda: installation.processes()["parent"] not in ([], [parent]))
    installation.running()
    time.sleep(2)  # Two idle ticks of the replacement.
    assert (stage(app)["state"], submissions(queue)) == ("needs_attention", 1)

    queue.lose_acknowledgement = False
    first = check(client, auth, draft)["check"]
    assert ask(client, auth, draft, first["job_id"]).status_code == 200
    until(lambda: stage(app)["state"] == "submitted", message="the explicit retry")
    assert submissions(queue) == 2 and len(queue.jobs) == 1  # The broker saw the same client key twice.
    assert stage(app)["external_id"] == "job-1"


def test_restart_delay_is_capped():
    waits, exits = [], iter([1] * 8 + [ALREADY_RUNNING])

    class Stop:
        def is_set(self):
            return False

        def wait(self, seconds):
            waits.append(seconds)

    assert supervise(lambda: next(exits), Stop(), clock=lambda: 0.0) == ALREADY_RUNNING
    assert waits == [2, 4, 8, 16, 32, 60, 60, 60]


@pytest.mark.alone
def test_stop_interrupts_backoff(installation):
    installation.start()
    for delay in (2, 4, 8):
        _, parent, _ = installation.running()
        os.kill(parent, signal.SIGKILL)
        until(lambda: installation.recorded()["next_delay"] == delay, message=f"a {delay} s delay")
        if delay != 8:
            until(lambda: installation.processes()["parent"] not in ([], [parent]))
    status = installation.status()  # Well inside the 8 s delay.
    assert (status["code"], status["worker"], status["restarts"], status["next delay"]) == (
        0, "stopped", "2 (last exit -9)", "8s")
    began = time.monotonic()
    assert installation.stop() == "stopped"
    assert time.monotonic() - began < 5
    assert installation.gone()


def test_stop_leaves_other_installation_running(installations, queue):
    first, second = installations(queue.url, "one"), installations(queue.url, "two")
    first.start()
    second.start()
    first.running()
    kept = second.running()
    assert first.stop() == "stopped"
    assert first.gone()
    assert second.running() == kept
    second.beats_after(second.beat())
    assert second.status()["heartbeat"] == "ok"


@pytest.mark.parametrize("record", ["group", "no group", "no file"])
@pytest.mark.parametrize("reclaim", ["start", "stop"])
def test_supervisor_loss_is_reclaimed(installation, reclaim, record):
    installation.start()
    supervisor, parent, child = installation.running()
    os.kill(supervisor, signal.SIGKILL)
    until(lambda: not alive(supervisor))
    if record == "no group":  # Lost between launching the worker and recording it.
        installation.file(".supervisor.json").write_text(json.dumps({**installation.recorded(), "worker_group": None}))
    elif record == "no file":
        installation.file(".supervisor.json").unlink()
    status = installation.status()
    assert (status["code"], status["supervisor"], status["worker"]) == (3, "stopped", f"orphaned (group {parent})")
    assert alive(parent) and alive(child)
    if reclaim == "start":
        installation.start()
        assert not alive(parent) and not alive(child)
        after = installation.running()
        assert not set(after) & {supervisor, parent, child}
    else:
        assert installation.stop() == "stopped"
        assert not alive(parent) and not alive(child) and installation.gone()
        assert not installation.file(".supervisor.json").exists()


def record_stranger(installation, pid, boot=None):
    """A state file that names a process this installation did not start."""
    boot = boot or Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    installation.file(".supervisor.json").write_text(json.dumps({
        "supervisor": {"pid": pid, "started": f"{boot}:1"}, "worker_group": pid, "restarts": 0,
        "last_exit": None, "next_delay": None}))


@pytest.fixture
def stranger():
    process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"], start_new_session=True)
    yield process
    process.kill()
    process.wait()


def test_unverified_process_is_never_signalled(installation, stranger):
    record_stranger(installation, stranger.pid)
    for name in ("stop", "start"):
        result = installation.command(name)
        assert result.returncode == 1, (name, result.stdout, result.stderr, installation.log())
        assert stranger.poll() is None
    assert "uncertain" in installation.command("stop").stderr
    assert installation.status()["worker"] == f"uncertain (group {stranger.pid})"
    assert installation.status()["code"] == 1
    assert installation.file(".supervisor.json").exists() and installation.gone()

    # A lock held by someone the state file does not identify signals nobody either.
    record_stranger(installation, stranger.pid)
    with installation.file(".supervisor.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        result = installation.command("stop")
    assert result.returncode == 1 and "uncertain" in result.stderr
    assert stranger.poll() is None

    # Nothing recorded before a reboot is still running.
    record_stranger(installation, stranger.pid, boot="an-earlier-boot")
    assert installation.stop() == "not running"
    assert stranger.poll() is None
    assert not installation.file(".supervisor.json").exists()


def test_final_exits_are_not_retried(installation):
    by_hand = subprocess.Popen([sys.executable, "-m", "platform_app.worker"], cwd=BACKEND, env=installation.env,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        until(lambda: installation.file(".worker").exists())
        for name in ("start", "run"):
            result = installation.command(name)
            assert result.returncode == ALREADY_RUNNING, (name, result.stdout, result.stderr)
            assert "already" in result.stderr or "another worker" in result.stderr
        assert by_hand.poll() is None
        assert installation.processes()["supervisor"] == []
        assert installation.stop() == "not running"
        assert by_hand.poll() is None
    finally:
        by_hand.terminate()
        by_hand.wait(30)


def test_incompatible_database_is_not_retried(installation):
    with sqlite3.connect(installation.database) as connection:
        connection.execute("CREATE TABLE unrelated (id)")
    connection.close()
    before = installation.database.read_bytes()
    result = installation.command("start")
    assert result.returncode == INCOMPATIBLE and "incompatible" in result.stderr, result.stderr + installation.log()
    assert installation.gone()
    assert installation.database.read_bytes() == before
    assert "Restarting" not in installation.log()
