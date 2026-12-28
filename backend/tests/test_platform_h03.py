"""H03: the household deployment, driven as an operator drives it. Linux only."""
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import pty
import re
import resource
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
from threading import Thread
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from platform_app import backup
from platform_app.database import open_database
from platform_app.main import create_app
from platform_deploy import change, keeper, processes, settings as operator
from platform_deploy.__main__ import COMMANDS
from platform_deploy.installation import Installation, holder
from platform_deploy.problems import FAILED, IN_USE, NO_WAY_BACK, OTHER_VERSION, TOO_OLD, UNUSABLE, Problem
from tests.fake_queue import FakeQueue
from tests.household import BACKEND, CODE, PASSWORD, Checkout, Household, alive, built_once, rows, until
from tests.test_platform_f03 import REWRITE, crash, fill

KEY = "STOCKPOT_PLATFORM_REGISTRATION_CODE"


def test_health_tells_only_three_things(tmp_path, monkeypatch):
    monkeypatch.setattr("platform_app.build.current", lambda: "abc123")
    app = create_app(tmp_path / "platform.sqlite", "a-code")
    with TestClient(app) as client:
        answer = client.get("/api/health")
        assert (answer.status_code, answer.json()) == (200, {
            "status": "ok", "build": "abc123", "registration_open": True})
        assert answer.headers["Cache-Control"] == "no-store"
        app.state.engine.dispose()
        (tmp_path / "platform.sqlite").write_bytes(b"not a database, for a long while" * 200)
        broken = client.get("/api/health")
        assert broken.status_code == 503
        assert set(broken.json()["detail"]) == {"code", "message"}


@pytest.mark.parametrize("code", [None, ""])
def test_closed_registration_still_takes_a_join_code(tmp_path, code):
    path = tmp_path / "platform.sqlite"
    person = {"password": "password123"}
    with TestClient(create_app(path, "a-code")) as open_app:
        alice = open_app.post("/api/register", json={"username": "alice", **person},
                              headers={"X-Registration-Code": "a-code"}).json()["token"]
        headers = {"Authorization": f"Bearer {alice}"}
        open_app.post("/api/join-codes", json={"operation_id": "one", "code": "7K3MQ9ZT4XWN2HRB"},
                      headers=headers).raise_for_status()
    with TestClient(create_app(path, code)) as closed:
        assert closed.get("/api/health").json()["registration_open"] is False
        for headers in ({}, {"X-Registration-Code": ""}, {"X-Registration-Code": "a-code"}):
            assert closed.post("/api/register", json={"username": "eve", **person}, headers=headers).status_code == 403
        joined = closed.post("/api/register", json={"username": "bob", **person, "join_code": "7K3M-Q9ZT-4XWN-2HRB"})
        assert joined.status_code == 201
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT count(*) FROM households").fetchone() == (1,)
        assert db.execute("SELECT username FROM users ORDER BY username").fetchall() == [("alice",), ("bob",)]


# --- The installation -----------------------------------------------------------

@pytest.fixture(scope="session")
def start(tmp_path_factory):
    """What every test here starts from: a checkout with three releases, and a home as `install` leaves it. To copy."""
    def build(folder):
        checkout = Checkout(folder / "checkout")
        household = Household(folder / "installed", checkout)
        household.install()
        return {"first": checkout.first, "newer": checkout.commit({"frontend/page": "second page\n"}, base=checkout.first),
                "migrated": checkout.next_version(checkout.first)}
    return built_once(tmp_path_factory, "h03", build)


@pytest.fixture(scope="session")
def checkout(start, tmp_path_factory):
    """This worker's own checkout, because tests add commits to it and move it."""
    folder, commits = start
    path = tmp_path_factory.mktemp("h03") / "checkout"
    shutil.copytree(folder / "checkout", path, symlinks=True)
    return Checkout(path, commits["first"])


@pytest.fixture(scope="session")
def installed(start):
    return start[0] / "installed/stockpot"


@pytest.fixture
def household(checkout, installed, tmp_path):
    """The first release, installed and not running."""
    made = Household(tmp_path / "place", checkout)
    shutil.copytree(installed, made.home, symlinks=True)
    yield made
    made.close()


def test_status_names_every_part_and_no_secret(household):
    household.run()
    token = household.register()
    household.save_recipe(token, "Soup")
    until(lambda: household.status().get("backup_age_hours", "none") != "none" and
          not household.status().get("backup_failed"), message="the first backup")
    found = household.status(code=0)
    assert found["release"] == household.checkout.first
    assert found["database"] == str(household.database())
    assert found["app"].startswith("running since 20")
    assert found["worker"] == "off, because local AI is off"
    assert found["backup"].endswith(".manifest.json")
    assert found["registration"] == "open"
    done = household.try_to("status")
    assert CODE not in done.stdout + done.stderr


@pytest.mark.long
def test_only_the_operator_file_sets_anything(household, checkout, tmp_path):
    """Settings in the checkout and in the shell change neither the build nor what runs."""
    for name in ("backend/.env", "frontend/.env", "frontend/.env.production", "deploy/deploy.env"):
        (checkout.path / name).write_text(f"STOCKPOT_PORT=1\n{KEY}=from-a-dotenv\nVITE_MARK=from-a-dotenv\n")
    shell = {"STOCKPOT_PLATFORM_DB": str(tmp_path / "other.sqlite"), "VITE_MARK": "from-the-shell", KEY: "from-the-shell",
             "STOCKPOT_PORT": "1", "UV_LINK_MODE": "hardlink", "PYTHONPATH": str(tmp_path), "NODE_ENV": "development",
             "RECIPE_DEPLOY_DATA_DIR": str(tmp_path)}
    try:
        commit = checkout.commit({"frontend/page": "a page\n"}, base=checkout.first)
        household.env |= shell
        household.update(commit)
    finally:
        for name in ("backend/.env", "frontend/.env", "frontend/.env.production", "deploy/deploy.env"):
            (checkout.path / name).unlink()
    release = household.home / "releases" / commit
    assert (release / "frontend/dist-platform/platform.html").read_text() == "<html>\na page\n"
    built_with = (release / "backend/site/environment").read_text()
    assert "from-" not in built_with and "UV_LINK_MODE" not in built_with
    assert not [path for path in release.rglob(".env*") if path.name != ".env.example"]
    household.run()
    household.register()  # With the code of the operator file.
    pid, = household.pids("app")
    running = Path(f"/proc/{pid}/environ").read_bytes()
    assert b"from-" not in running and b"RECIPE_" not in running and b"PYTHONPATH" not in running
    assert not (tmp_path / "other.sqlite").exists()


@pytest.mark.long
def test_a_release_outlives_its_checkout(checkout, household, tmp_path):
    """A1, A23: later edits change nothing, and neither does losing the checkout."""
    release = household.home / "releases" / checkout.first
    assert (release / "backend/BUILD").read_text() == checkout.first + "\n"
    before = {path: path.read_bytes() for path in release.rglob("*.py")}
    app = checkout.path / "backend/platform_app/main.py"
    text = app.read_text()
    app.write_text("raise SystemExit('edited')\n")
    away = checkout.path.with_name("moved-away")
    checkout.path.rename(away)
    try:
        household.run()
        assert household.health()["build"] == checkout.first
        assert before == {path: path.read_bytes() for path in before}
        for command in (("status",), ("backup",), ("stop",), ("start",), ("stop",), ("migrate",)):
            household.do(*command)
        archive = household.do("backup")["archive"]
        household.do("restore", "--archive", archive)
        household.do("start")
        assert household.try_to("update", "--checkout", checkout.path, "--commit", "main").returncode == UNUSABLE
    finally:
        away.rename(checkout.path)
        app.write_text(text)


@pytest.mark.parametrize("home, says", [
    (None, "set STOCKPOT_HOME"), ("stockpot", "absolute"), ("{user}/.local/share/recipe-app", "earlier app"),
    ("{user}/.local/share/recipe-app/platform", "earlier app"), ("{user}/.local/share/stockpot-releases/x", "earlier app"),
    ("{user}/.local", "earlier app"), ("{user}/link/platform", "earlier app"), ("{checkout}/data", "checkout"),
    ("/mnt/c/stockpot", "Linux file system")])
def test_an_unusable_data_path_creates_nothing(checkout, tmp_path, home, says):
    household = Household(tmp_path / "place", checkout)
    user = tmp_path / "place/user"
    (user / ".local/share/recipe-app").mkdir(parents=True)
    (user / "link").symlink_to(user / ".local/share/recipe-app")
    household.set(STOCKPOT_HOME=home and home.format(user=user, checkout=checkout.path))
    before = sorted(tmp_path.rglob("*"))
    for command in (("install", "--checkout", checkout.path, "--commit", checkout.first), ("run",), ("status",)):
        done = household.try_to(*command)
        assert (done.returncode, done.stdout) == (UNUSABLE, "") and says in done.stderr
    assert sorted(tmp_path.rglob("*")) == before
    assert not (checkout.path / "data").exists()


def test_the_first_install_needs_an_unused_folder(checkout, tmp_path):
    household = Household(tmp_path / "place", checkout)
    household.home.mkdir()
    (household.home / "platform-20261223.sqlite").write_bytes(b"a development database")
    household.do("install", "--checkout", checkout.path, "--commit", checkout.first, code=UNUSABLE)
    assert [path.name for path in household.home.iterdir()] == ["platform-20261223.sqlite"]
    # The folder of the platform's development databases and that of the earlier app's releases look like this too.


@pytest.mark.parametrize("line, says", [
    ("STOCKPOT_SECRET=hunter2", "line 3"), ("just hunter2", "line 3"), ("STOCKPOT_PORT='hunter2'", "line 3"),
    (f"{KEY}=hunter2", "repeats"), ("STOCKPOT_PORT=hunter2", "STOCKPOT_PORT must be"),
    ("STOCKPOT_BACKUP_TIME=hunter2", "STOCKPOT_BACKUP_TIME must be")])
def test_a_bad_operator_file_is_refused_without_its_values(household, line, says):
    household.file.write_text(f"STOCKPOT_HOME={household.home}\n{KEY}=hunter1\n{line}\n")
    done = household.try_to("status")
    assert done.returncode == UNUSABLE and says in done.stderr
    assert "hunter" not in done.stdout + done.stderr
    household.set()
    household.file.chmod(0o640)
    assert "chmod 600" in household.try_to("status").stderr
    assert household.try_to("status").returncode == UNUSABLE


@pytest.mark.long
def test_an_unfinished_release_never_starts(checkout, tmp_path):
    """A21: after a failed and after a killed build. The same command then completes it."""
    household = Household(tmp_path / "place", checkout)
    slow = checkout.commit({"frontend/slow-node": ""}, base=checkout.first)
    install = ("install", "--checkout", checkout.path, "--commit", slow)
    try:
        process = household.begin(*install)
        sleeper = household.home / "releases" / slow / "frontend/sleeper"
        pid = int(until(lambda: sleeper.exists() and sleeper.read_text()))
        process.send_signal(signal.SIGKILL)
        # A42: whoever gets the lock next finds nothing of it left.
        (household.base / "bin/node").write_text("#!/bin/sh\nexit 1\n")
        until(lambda: household.try_to(*install).returncode == FAILED, message="the lock")
        assert not alive(pid)
        for command in ("run", "start", "status"):
            assert household.try_to(command).returncode == UNUSABLE
        assert not household.pids("app")
        (household.base / "bin/node").write_text("#!/bin/sh\nmkdir -p dist-platform/assets; echo '<html>' > dist-platform/platform.html\n")
        household.do(*install)
        household.run()
        # Damaged later, as by a hand that deletes something.
        household.do("stop")
        (household.home / "releases" / slow / "complete.json").unlink()
        assert household.try_to("status").returncode == FAILED
    finally:
        household.close()


def words_of(pid):
    try:
        return Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")
    except OSError:  # It ended meanwhile.
        return []


def guard_of(household, program):
    guard, = [pid for pid in household.everything() if {b"-I", program} <= set(words_of(pid))]
    return guard


def releases(household):
    return {path.name for path in (household.home / "releases").iterdir()}


@pytest.mark.parametrize("how", ["fails", "is full", "is killed"])
def test_a_failed_build_gives_its_room_back(household, checkout, how):
    """Also when a step loses its guard, and what it ran would go on writing."""
    slow = checkout.commit({"frontend/broken-npm" if how == "fails" else "frontend/slow-node": ""}, base=checkout.first)
    household.run()
    token = household.register()
    command = ("update", "--checkout", checkout.path, "--commit", slow)
    if how == "is killed":
        process = household.begin(*command)
        sleeper = household.home / "releases" / slow / "frontend/sleeper"
        pid = int(until(lambda: sleeper.exists() and sleeper.read_text()))
        os.kill(guard_of(household, b"node"), signal.SIGKILL)
        said, _ = process.communicate(timeout=60)
        assert not alive(pid)
    else:
        process = household.begin(*command, full=how == "is full")
        said, _ = process.communicate(timeout=60)
    assert process.returncode and "failed" in said, said
    assert releases(household) == {checkout.first}
    household.save_recipe(token, "Soup")
    assert household.health()["build"] == checkout.first


def test_an_impatient_stop_still_gives_the_room_back(household, checkout):
    """Ctrl-C twice: the second one comes while the first one is handled."""
    slow = checkout.commit({"frontend/slow-node": ""}, base=checkout.first)
    process = household.begin("update", "--checkout", checkout.path, "--commit", slow)
    sleeper = household.home / "releases" / slow / "frontend/sleeper"
    pid = int(until(lambda: sleeper.exists() and sleeper.read_text()))
    guard = guard_of(household, b"node")
    os.kill(guard, signal.SIGSTOP)  # So that the first one takes a while.
    for _ in range(2):
        process.send_signal(signal.SIGINT)
        time.sleep(0.5)
    os.kill(guard, signal.SIGCONT)
    assert process.wait(60) == FAILED and not alive(pid)
    assert releases(household) == {checkout.first}


def test_the_next_command_removes_only_what_a_killed_build_left(household, checkout, newer):
    """Never a finished release, one that the record names, or a folder that is not a release."""
    slow = checkout.commit({"frontend/slow-node": ""}, base=checkout.first)
    household.update(newer)
    household.run()
    household.settled()
    process = household.begin("update", "--checkout", checkout.path, "--commit", slow)
    sleeper = household.home / "releases" / slow / "frontend/sleeper"
    until(lambda: sleeper.exists() and sleeper.read_text())
    process.kill()
    folder = household.home / "releases"
    finished = "a" * 40
    for name in (finished, "notes"):
        (folder / name).mkdir()
    (folder / finished / "complete.json").write_text(json.dumps({"commit": finished}))
    (folder / checkout.first / "complete.json").unlink()  # Damaged, but the way back.
    until(lambda: household.try_to("start").returncode == 0, message="the lock")
    assert releases(household) == {checkout.first, newer, finished, "notes"}
    assert household.health()["build"] == newer


def test_a_release_shares_no_file(household):
    """A22: `uv` is told to copy, and no file of a release has a second name elsewhere."""
    release = household.home / "releases" / household.checkout.first
    assert not [path for path in release.rglob("*") if path.is_file() and path.stat().st_nlink > 1]
    source = (BACKEND / "platform_deploy/releases.py").read_text()
    assert '"--link-mode=copy"' in source


def test_a_missing_database_is_not_replaced(household):
    database = household.database()
    database.rename(database.with_name("elsewhere"))
    household.run(up=False)
    until(lambda: "is missing" in household.status(code=FAILED)["app"], message="the reason")
    assert household.status()["database_problem"] == "the file is missing"
    assert not household.pids("app") and not database.exists()
    database.with_name("elsewhere").rename(database)
    household.up()


def test_install_and_restart_keep_the_records(household):
    """S18, S19."""
    household.run()
    token = household.register()
    saved = household.save_recipe(token, "Soup")
    before = rows(household.database())
    household.do("stop")
    household.do("start")
    assert rows(household.database()) == before
    recipe, = household.ask("GET", "/api/recipes", token=token)["recipes"]
    assert (recipe["id"], recipe["title"]) == (saved["id"], "Soup")
    assert household.save_recipe(token, "Soup") == saved  # The same request, answered again.
    assert rows(household.database()) == before


def test_the_app_listens_on_loopback_only(household):
    household.run()
    assert {address for address, _ in processes.listeners(household.port)} == {"0100007F"}


# --- Running --------------------------------------------------------------------

@pytest.fixture
def queue():
    made = FakeQueue()
    yield made
    made.close()


def with_ai(household, queue):
    household.set(STOCKPOT_PLATFORM_INFERENCE_URL=queue.url)
    return household


@pytest.mark.long
def test_app_and_worker_come_back_after_a_crash(household, queue):
    with_ai(household, queue).run()
    until(lambda: household.status()["worker"].startswith("running"), message="the worker")
    for role, child in (("app", False), ("worker", False), ("worker", True)):
        old, = until(lambda: household.pids(role, child), message=f"the {role}")
        os.kill(old, signal.SIGKILL)
        until(lambda: (now := household.pids(role, child)) and now != [old], message=f"a new {role}")
        household.up()
    until(lambda: household.status()["worker"].startswith("running"), message="the worker")
    assert len(household.pids("app")) == len(household.pids("worker")) == len(household.pids("worker", child=True)) == 1


def test_without_local_ai_no_worker_starts(household, queue):
    household.run()
    found = household.status()
    assert (found["local_ai"], found["worker"]) == ("off", "off, because local AI is off")
    household.save_recipe(household.register(), "Soup")
    with_ai(household, queue).set(STOCKPOT_PLATFORM_INFERENCE_VERIFICATION="disabled")
    household.do("stop")
    household.do("start")
    assert household.status()["local_ai"] == "off"
    assert not household.pids("worker") and not queue.requests


def test_status_shows_what_came_back_after_a_boot(household, queue):
    with_ai(household, queue).run()
    household.do("stop", "--all")
    assert household.status(code=FAILED)["app"] == "stopped"
    # What a restart leaves: the files, no process, and another boot ID.
    (household.home / "run/stopped").write_text("the boot before")
    began = datetime.now().astimezone().replace(microsecond=0)
    household.run()
    found = until(lambda: (now := household.status())["worker"].startswith("running") and now, message="the worker")
    for part in ("app", "worker"):
        assert datetime.fromisoformat(found[part].removeprefix("running since ")) >= began
    assert datetime.fromisoformat(found["linux_started"]) < began


@pytest.mark.long
def test_the_daily_backup_runs_and_is_tried_again(household):
    household.run()
    good = until(lambda: household.status(code=0).get("backup"), message="the first backup")
    household.do("stop")
    # A day later, with a folder that takes no file.
    noted = household.home / "run/backup.json"
    found = json.loads(noted.read_text())
    past = datetime.now().astimezone()
    yesterday = (past - timedelta(days=1, minutes=1)).isoformat()
    noted.write_text(json.dumps({**found, "good": yesterday, "tried": yesterday}))
    archives = household.home / "archives"
    archives.chmod(0o500)
    household.do("start")
    failed = until(lambda: household.status().get("backup_failed"), message="the failure")
    assert "running since" in household.status()["app"] and household.status()["backup"] == good
    archives.chmod(0o700)
    time.sleep(1)
    assert household.status()["backup_failed"] == failed  # Not at once.
    found = json.loads(noted.read_text())
    noted.write_text(json.dumps({**found, "tried": (past - timedelta(minutes=31)).isoformat()}))
    until(lambda: household.status()["backup"] != good, message="another try")
    until(lambda: "backup_failed" not in household.status(code=0), message="the good news")


def disk(household, full):
    """Fill the disk for every process of the installation, and for what they start: no file takes a byte more."""
    for pid in household.everything():
        try:
            _, most = resource.prlimit(pid, resource.RLIMIT_FSIZE)
            resource.prlimit(pid, resource.RLIMIT_FSIZE, (0 if full else most, most))
        except ProcessLookupError:
            pass


@pytest.mark.long
def test_a_full_disk_leaves_the_app_up(household):
    """The logs and the state files fail too, and each part still comes back after a crash."""
    process = household.run()
    token = household.register()
    household.save_recipe(token, "Soup")
    noted = household.home / "run/backup.json"
    until(lambda: noted.exists() and not household.pids("backup"), message="the first backup")
    app, = household.pids("app")
    log = household.home / "run/keeper.log"
    disk(household, full=True)
    size = log.stat().st_size
    yesterday = (datetime.now().astimezone() - timedelta(days=1, minutes=1)).isoformat()
    noted.write_text(json.dumps({**json.loads(noted.read_text()), "good": yesterday, "tried": yesterday}))
    until(lambda: household.pids("backup"), message="the daily backup")
    until(lambda: not household.pids("backup"), message="the backup to fail")
    for _ in range(60):
        assert not household.pids("backup"), "the next try is after half an hour"
        time.sleep(0.1)
    assert process.poll() is None and household.pids("app") == [app]
    assert household.titles(token) == ["Soup"]
    assert household.call("POST", "/api/recipes", {"operation_id": "b", "document": {"title": "Bread"}}, token)[0] == 500

    os.kill(app, signal.SIGKILL)
    until(lambda: household.pids("app") not in ([], [app]), message="another app")
    household.up()
    supervisor, = [pid for pid in household.everything() if b"supervise" in words_of(pid)]
    app, = household.pids("app")
    os.kill(supervisor, signal.SIGKILL)
    until(lambda: household.pids("app") not in ([], [app]), message="another supervisor with its app")
    household.up()
    assert process.poll() is None and household.titles(token) == ["Soup"]
    assert log.stat().st_size == size  # The disk was full all the while.

    disk(household, full=False)

    def backed_up():
        found = json.loads(noted.read_text())
        if found["good"] == yesterday != found["tried"]:  # The last failure was noted after all, and holds up the next.
            noted.write_text(json.dumps({**found, "tried": yesterday}))
        return found["good"] > yesterday
    until(backed_up, message="a backup, now that there is room")
    household.save_recipe(token, "Bread")
    assert household.status(code=0)["app"].startswith("running")


def test_a_start_on_a_full_disk_leaves_a_good_release_in_use(household, newer):
    """As the Windows task does after a restart. There is no room to confirm the last change, or to go back from it."""
    def settles():
        return any(b"settle" in words_of(pid) for pid in household.everything())
    household.update(newer)
    process = household.run(up=False, full=True)
    until(settles, message="the keeper to look at the change")  # It ends soon after the app answers.
    household.up()
    app, = household.pids("app")
    until(lambda: not settles(), message="the end of that")
    assert process.poll() is None and household.pids("app") == [app]
    assert household.health()["build"] == newer and "before" in household.record()
    household.close()
    household.run()
    household.settled()
    assert household.health()["build"] == newer


def test_an_overdue_backup_is_reported(household):
    household.run()
    until(lambda: (household.home / "run/backup.json").exists(), message="the first backup")
    for manifest in (household.home / "archives").glob("*.manifest.json"):
        content = json.loads(manifest.read_text())
        content["created_at"] = (datetime.now(timezone.utc) - timedelta(hours=27)).isoformat()
        manifest.write_text(json.dumps(content))
    found = household.status(code=TOO_OLD)
    assert found["app"].startswith("running") and "26 hours" in found["backup_problem"]
    shutil.rmtree(household.home / "archives")
    (household.home / "archives").mkdir()
    assert household.status(code=TOO_OLD)["backup"] == "none"


def test_a_backup_is_due_once_a_day(household):
    """At the time of the operator file, and again half an hour after a failure."""
    household.set(STOCKPOT_BACKUP_TIME="00:00")
    installation = Installation(operator.load(str(household.file)))
    backup = keeper.Backup(installation)
    moment = datetime.now().astimezone()

    def noted(**values):
        (household.home / "run/backup.json").write_text(json.dumps({"database": "x", **values}))
    today = moment.replace(hour=0, minute=0, second=0, microsecond=0)
    for values, due in (
            ({}, True), ({"good": moment}, False), ({"good": today}, False),
            ({"good": today - timedelta(seconds=1)}, True), ({"good": moment + timedelta(hours=1)}, True),
            ({"tried": moment - timedelta(minutes=29)}, False), ({"tried": moment - timedelta(minutes=31)}, True),
            ({"tried": moment + timedelta(days=9)}, True)):
        noted(**{name: value.isoformat() for name, value in values.items()})
        assert backup.is_due("x") == due, values
    assert backup.is_due("another file")
    # Today's good backup was of the file from before, and the first one of this file fails.
    noted(good=moment.isoformat())
    keeper.note_backup(installation, "another file", FAILED, "the disk is full")
    assert not backup.is_due("another file")
    found = json.loads((household.home / "run/backup.json").read_text())
    (household.home / "run/backup.json").write_text(json.dumps(
        {**found, "tried": (moment - timedelta(minutes=31)).isoformat()}))
    assert backup.is_due("another file")


def test_a_failed_backup_waits_half_an_hour_without_a_note(household, monkeypatch):
    """The disk is full, so only the supervisor knows of the try. It counts as if it was in the file."""
    household.set(STOCKPOT_BACKUP_TIME="00:00")
    installation = Installation(operator.load(str(household.file)))
    noted = household.home / "run/backup.json"
    moment = datetime.now().astimezone()
    yesterday = (moment - timedelta(days=1, minutes=1)).isoformat()
    in_file = json.dumps({"database": "x", "good": yesterday, "tried": yesterday, "problem": None})
    noted.write_text(in_file)
    full, write = [True], keeper.write

    def writes(path, text):
        if full[0]:
            raise OSError(28, "No space left on device")
        write(path, text)
    monkeypatch.setattr(keeper, "write", writes)

    def ended(code, ago=0, backup=None):
        """A supervisor whose backup ended so many minutes ago."""
        backup = backup or keeper.Backup(installation)
        backup.process, backup.database = SimpleNamespace(poll=lambda: code), "x"
        with monkeypatch.context() as clock:
            clock.setattr(keeper, "now", lambda: (moment - timedelta(minutes=ago)).isoformat())
            backup.turn(False, None)
        assert noted.read_text() == in_file
        return backup
    assert not ended(FAILED, 29).is_due("x")
    assert ended(FAILED, 31).is_due("x")
    assert ended(FAILED, -60).is_due("x")  # The clock was set back since.
    assert ended(FAILED).is_due("another file")
    assert keeper.Backup(installation).is_due("x")  # After a restart, as after any other one.
    good = ended(0)
    assert not good.is_due("x")
    assert ended(FAILED, backup=good).noted()["good"] == moment.isoformat()

    # A backup by hand is newer than what the supervisor still has to write.
    failed = ended(FAILED)
    full[0] = False
    keeper.note_backup(installation, "x", 0)
    by_hand = noted.read_text()
    failed.turn(False, None)
    assert noted.read_text() == by_hand and not failed.is_due("x")
    # With room again it is noted, and `status` can show it.
    noted.write_text(in_file)
    full[0] = True
    failed = ended(FAILED, 5)
    full[0] = False
    failed.turn(False, None)
    found = json.loads(noted.read_text())
    assert found["problem"] and found["good"] == yesterday and not failed.is_due("x")


def test_a_second_run_starts_nothing(household):
    household.run()
    pid, = household.pids("app")
    assert household.run(up=False).wait(20) == IN_USE
    assert household.pids("app") == [pid]


def test_a_lost_supervisor_is_replaced(household, checkout, installed, tmp_path):
    other = Household(tmp_path / "other", checkout)
    shutil.copytree(installed, other.home, symlinks=True)
    decoy = subprocess.Popen(["sleep", "300"], env={"STOCKPOT_ROLE": "app"})
    try:
        other.run()
        first = household.run()
        theirs = other.pids("app")
        old, = household.pids("app")
        # The guard would end the app, so it goes first. Then the app holds the port with nobody above it.
        above = [pid for pid in household.everything() if pid != old]
        for pid in sorted(above, key=lambda pid: b"guard.py" not in Path(f"/proc/{pid}/cmdline").read_bytes()):
            os.kill(pid, signal.SIGKILL)
        first.wait()
        assert household.pids("app") == [old]
        household.run(up=False)
        until(lambda: not alive(old), message="the old app to end")
        household.up()
        assert len(household.pids("app")) == 1
        assert other.pids("app") == theirs and decoy.poll() is None
        assert household.status()["app"].startswith("running")
        # Without the guard's loss, nothing outlives the supervisor.
        for pid in household.everything():
            if b"-m\0platform_deploy" in Path(f"/proc/{pid}/cmdline").read_bytes():
                os.kill(pid, signal.SIGKILL)
        until(lambda: not household.pids("app"), message="the app to end with its supervisor")
    finally:
        other.close()
        decoy.kill()
        decoy.wait()


def test_a_trial_takes_a_port_that_no_outgoing_connection_gets(household, monkeypatch):
    installation, used = Installation(operator.load(str(household.file))), []

    def start(home, role, command, **_):
        used.append(int(command[command.index("--port") + 1]))
        raise Problem("far enough")
    monkeypatch.setattr(processes, "start", start)

    def port():
        with installation.lock() as hold, pytest.raises(Problem, match="far enough"):
            change.app.try_out(installation, hold, installation.pair())
        return used.pop()
    assert all(20000 <= port() < 32000 for _ in range(5))  # Linux gives those 32768 and up.
    # Nor one that is taken, nor the household's own while its app is stopped.
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        free = household.port + 1 if change.app.port_is_free(household.port + 1) else household.port - 1
        monkeypatch.setattr(change.app.random, "sample", lambda *_: [household.port, other.getsockname()[1], free])
        assert port() == free


def test_a_taken_port_is_not_healthy(household):
    class Other(BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps({"status": "ok", "build": household.checkout.first, "registration_open": True}).encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass
    server = ThreadingHTTPServer(("127.0.0.1", household.port), Other)
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        household.run(up=False)
        until(lambda: f"another program has port {household.port}" in household.status(code=FAILED)["app"],
              message="the reason")
        assert household.health()["status"] == "ok"  # The other one still answers.
        assert not household.pids("app")
    finally:
        server.shutdown()
        server.server_close()
    until(lambda: household.pids("app"), message="the app")
    household.up()


def test_restarts_slow_down(household, checkout):
    delays, delay = [], 0
    for _ in range(8):
        delay = keeper.next_delay(delay, 3)
        delays.append(delay)
    assert delays == [1, 2, 4, 8, 16, 32, 60, 60]
    assert keeper.next_delay(60, keeper.STEADY) == 1
    # And in life, with an app that ends as soon as it starts.
    main = household.home / "releases" / checkout.first / "backend/platform_app/main.py"
    main.write_text("raise SystemExit(7)\n")
    household.run(up=False)
    log = household.home / "run/keeper.log"
    until(lambda: log.exists() and "the app ended with 7. Next start in 4 s" in log.read_text(),
          message="the third failure")
    assert household.status(code=FAILED)["app"] == "down: it ended with 7"


@pytest.mark.long
def test_an_incompatible_worker_stays_down(household, queue):
    release = household.home / "releases" / household.checkout.first
    program = release / "backend/platform_app/worker.py"
    whole = program.read_text()
    program.write_text(whole.replace("def main(argv=None):\n", "def main(argv=None):\n    return INCOMPATIBLE\n", 1))
    with_ai(household, queue).run()
    until(lambda: "another version" in household.status(code=FAILED)["worker"], message="the reason")
    program.write_text(whole)
    supervisor, = [pid for pid in household.everything()
                   if b"supervise" in Path(f"/proc/{pid}/cmdline").read_bytes().split(b"\0")]
    os.kill(supervisor, signal.SIGKILL)  # A new supervisor does not try either.
    until(lambda: not alive(supervisor))
    household.up()
    time.sleep(3)
    assert not household.pids("worker") and "another version" in household.status()["worker"]
    household.do("start")
    assert household.status()["worker"].startswith("running")


def test_stopped_stays_stopped(household):
    process = household.run()
    assert household.do("stop") == {"state": "stopped"}
    assert household.run(up=False).wait(20) == IN_USE
    time.sleep(1)
    assert not household.pids("app") and process.poll() is None  # Linux stays up.
    found = household.status(code=FAILED)
    assert (found["app"], found["keeper"]) == ("stopped", "running")
    household.do("stop", "--all")
    assert process.wait(10) == 0
    household.do("start", code=FAILED)  # Nothing is there to start it.
    household.do("stop", "--all")
    household.run(up=False)
    until(lambda: household.status()["keeper"] == "running", message="the keeper")
    time.sleep(2)
    assert not household.pids("app")
    household.do("start")
    assert household.health()


def test_secrets_are_shown_nowhere(household):
    household.run()
    household.register()
    shown = [household.try_to("reset-password", "--username", "alice", stdin="a-new-password\n")]
    assert shown[0].returncode == 0
    assert household.call("POST", "/api/login", {"username": "alice", "password": PASSWORD})[0] == 401
    household.ask("POST", "/api/login", {"username": "alice", "password": "a-new-password"})
    shown += [household.try_to(*command) for command in (
        ("status",), ("reset-password", "--username", "nobody"), ("reset-password", "--username", "alice", "a-new-password"),
        ("backup",), ("stop",), ("start",))]
    commands = [Path(f"/proc/{pid}/cmdline").read_text() for pid in household.everything()]
    text = "\n".join([*(done.stdout + done.stderr for done in shown), *commands, household.logs(),
                      *(path.read_text() for path in (household.home / "run").glob("*.json"))])
    for secret in (CODE, PASSWORD, "a-new-password"):
        assert secret not in text


# --- Changing versions ----------------------------------------------------------

@pytest.fixture(scope="session")
def newer(start):
    """A release with a page of its own."""
    return start[1]["newer"]


@pytest.fixture(scope="session")
def migrated(start):
    """A release whose database has another version."""
    return start[1]["migrated"]


def fails_live(checkout, base, files=None, also="", schema=False):
    """A release that passes its trial and then does not start. Only the real app gets a registration code."""
    text = f"    if os.environ.get('{KEY}'):\n{also}        raise SystemExit(9)\n"
    change = {"backend/platform_app/main.py": lambda main: main.replace(
        "def from_environment():\n", "def from_environment():\n" + text), **(files or {})}
    return checkout.next_version(base, change) if schema else checkout.commit(change, base=base)


@pytest.mark.long
def test_an_update_keeps_every_record(household, newer, migrated):
    process = household.run()
    token = household.register()
    household.save_recipe(token, "Soup")
    old = household.database()
    found = household.update(newer)
    assert (found["release"], found["database"]) == (newer, str(old))
    assert household.health()["build"] == newer and "second page" in household.call("GET", "/")[1]
    household.save_recipe(token, "Bread")
    before = {table: rows(old, table) for table in ("recipes", "revisions", "users", "sessions", "observations")}
    found = household.update(migrated)
    new = household.database()
    assert found["database"] == str(new) != str(old)
    assert {table: rows(new, table) for table in before} == before
    assert household.titles(token) == ["Bread", "Soup"]  # Still signed in.
    assert household.health()["build"] == migrated and "newer database" in household.call("GET", "/")[1]
    assert rows(old) == before["recipes"]
    assert process.poll() is None and "before" not in household.record()
    assert (household.home / "platform.sh").resolve().parts[-3] == migrated
    assert household.status(code=0)["release"] == migrated
    household.do("rollback", "--leave-records")
    assert household.update(migrated)["release"] == migrated  # Once more, now that it is built.


@pytest.mark.long
def test_the_whole_app_goes_through_every_change(tmp_path_factory, tmp_path, queue):
    """The other tests leave out the features that they do not use. This is `main.py` as it is."""
    checkout = Checkout(tmp_path_factory.mktemp("whole") / "checkout", whole=True)
    assert (checkout.path / "backend/platform_app/main.py").read_bytes() == (BACKEND / "platform_app/main.py").read_bytes()
    household = with_ai(Household(tmp_path / "place", checkout), queue)
    try:
        household.install()
        household.run()
        token = household.register()
        household.save_recipe(token, "Soup")
        groceries = household.ask("GET", "/api/groceries", token=token)
        household.update(checkout.next_version(checkout.first))
        assert household.titles(token) == ["Soup"] and household.ask("GET", "/api/groceries", token=token) == groceries
        checkout.path.rename(checkout.path.with_name("moved-away"))  # No feature reads anything from there.
        archive = household.do("backup")["archive"]
        household.do("stop")
        household.do("restore", "--archive", archive)
        household.do("start")
        later = household.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})["token"]
        assert household.titles(later) == ["Soup"] and household.ask("GET", "/api/groceries", token=later) == groceries
        household.do("rollback", "--leave-records")
        assert household.titles(token) == ["Soup"] and household.health()["build"] == checkout.first
        assert household.status(code=0)["worker"].startswith("running")
    finally:
        household.close()


@pytest.mark.long
def test_a_trial_sends_nothing(household, checkout, queue):
    """A40, and a release that fails its trial changes nothing."""
    seen = household.base / "seen"
    commit = checkout.commit({"backend/platform_app/main.py": lambda text: text.replace(
        "def from_environment():\n", "def from_environment():\n    with open(" + repr(str(seen)) + ", 'a') as file:\n"
        "        print(os.environ.get('STOCKPOT_PLATFORM_INFERENCE_URL'), os.environ['STOCKPOT_PLATFORM_DB'], file=file)\n"
        "    raise SystemExit(9)\n")}, base=checkout.first)
    with_ai(household, queue).run()
    until(lambda: household.status()["worker"].startswith("running"))
    household.save_recipe(household.register(), "Soup")
    household.do("stop")
    before = household.database().read_bytes()
    household.do("start")
    queue.requests.clear()
    done = household.try_to("update", "--checkout", checkout.path, "--commit", commit)
    assert done.returncode == FAILED and "the trial of release" in done.stderr
    assert household.database().read_bytes() == before
    used, = seen.read_text().splitlines()
    assert used.startswith("None ") and str(household.database()) not in used
    assert household.health()["build"] == checkout.first
    until(lambda: household.status()["worker"].startswith("running"))
    assert not queue.submissions


@pytest.mark.long
@pytest.mark.parametrize("answer, says", [
    ("", "it answers 404"),
    ("    @app.get('/api/health', response_class=__import__('fastapi').responses.HTMLResponse)\n"
     "    def health():\n        return '<html>'\n", "it does not answer")])
def test_a_page_is_no_proof_of_health(household, checkout, answer, says):
    """The app answers most addresses with its page and 200."""
    commit = checkout.commit({"backend/platform_app/main.py": lambda text: text.replace(
        "    health.install(app, engine, registration_code)\n", answer)}, base=checkout.first)
    household.run()
    assert household.call("GET", "/health")[0] == 200
    assert household.call("GET", "/api/nothing")[0] == 404
    done = household.try_to("update", "--checkout", checkout.path, "--commit", commit)
    assert done.returncode == FAILED and says in done.stderr, done.stderr
    assert household.health()["build"] == checkout.first


def broken(household, how, number, *command):
    """Run a command that is broken off at one of its steps."""
    release = household.script.resolve().parents[1]
    return subprocess.run(["python3", "-E", "-s", str(BACKEND / "tests/household_break.py"), how, str(number),
                           str(household.file), *map(str, command)], cwd=release / "backend", env=household.env,
                          stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=240)


@pytest.fixture(scope="session")
def ready(checkout, installed, migrated, tmp_path_factory):
    """A home with records, whose next release is built already."""
    def build(folder):
        made = Household(folder, checkout)
        try:
            shutil.copytree(installed, made.home, symlinks=True)
            made.run()
            token = made.register()
            made.save_recipe(token, "Soup")
            made.update(migrated)
            made.do("rollback", "--leave-records")
            archive = made.do("backup")["archive"]
            made.do("stop", "--all")
        finally:
            made.close()
        (made.home / "run/stopped").unlink()
        return token, Path(archive).name
    folder, (token, archive) = built_once(tmp_path_factory, "h03-ready", build)
    return folder / "stockpot", token, archive


@pytest.fixture
def prepared(checkout, ready, tmp_path):
    home, token, archive = ready
    made = Household(tmp_path / "place", checkout)
    shutil.copytree(home, made.home, symlinks=True)
    made.token, made.archive = token, made.home / "archives" / archive
    yield made
    made.close()


def steps_of(household, *command):
    done = broken(household, "list", 0, *command)
    assert done.returncode == 0, done.stderr
    return [line for line in done.stdout.splitlines() if ": " not in line]


UPDATE_STEPS = ["release", "stopping", "backing", "migrating", "trying", "placing platform", "switching",
                "placing current.json", "waiting", "confirming", "placing platform.sh", "placing current.json"]
ROLLBACK_STEPS = ["stopping", "backing", "trying", "placing refused.json", "switching", "placing current.json", "waiting",
                  "confirming", "placing platform.sh", "placing current.json"]
RESTORE_STEPS = ["restoring", "trying", "placing platform", "putting", "placing stopped", "placing current.json"]


def in_parts(size, **commands):
    """Each command with all its steps and a few numbered ones to break off at, so that no test takes minutes."""
    return [pytest.param(command, steps, list(enumerate(steps, 1))[first:first + size], id=f"{command}-{first + 1}")
            for command, steps in commands.items() for first in range(0, len(steps), size)]


@pytest.mark.long
@pytest.mark.parametrize("command, steps, part", in_parts(4, update=UPDATE_STEPS))
def test_an_update_that_fails_at_any_step_goes_back(prepared, checkout, migrated, command, steps, part):
    """A11, A39. Each failure goes back to the pair from before, so the next can follow in the same home."""
    process = prepared.run()
    old = prepared.database()
    arguments = (command, "--checkout", checkout.path, "--commit", migrated)
    for number, name in part:
        done = broken(prepared, "fail", number, *arguments)
        assert f"breaking at {name}" in done.stderr and done.returncode == FAILED, done.stderr
        assert prepared.health()["build"] == checkout.first and prepared.database() == old, name
        assert "before" not in prepared.record() and not list((prepared.home / "data").glob(".trial-*")), name
        assert (prepared.home / "platform.sh").resolve().parts[-3] == checkout.first, name
    assert prepared.titles(prepared.token) == ["Soup"] and process.poll() is None
    assert steps_of(prepared, *arguments) == steps
    assert prepared.health()["build"] == migrated and prepared.titles(prepared.token) == ["Soup"]


@pytest.mark.long
@pytest.mark.parametrize("command, steps, part", in_parts(3, update=UPDATE_STEPS, rollback=ROLLBACK_STEPS,
                                                           restore=RESTORE_STEPS))
def test_a_kill_at_any_step_leaves_a_whole_pair(prepared, checkout, newer, migrated, command, steps, part):
    """A41, A42: a kill of everything, as when the power goes, and then the boot command."""
    prepared.run()
    if command == "rollback":
        prepared.update(newer)
    arguments = {"update": ("update", "--checkout", checkout.path, "--commit", migrated), "rollback": ("rollback",),
                 "restore": ("restore", "--archive", prepared.archive)}[command]
    for number, name in part:
        if command == "restore":
            prepared.do("stop")
        old = prepared.record()["pairs"][-1]
        done = broken(prepared, "kill", number, *arguments)
        assert f"breaking at {name}" in done.stderr and done.returncode == -signal.SIGKILL, done.stderr
        prepared.close()
        (prepared.home / "run/stopped").unlink(missing_ok=True)  # The next boot has another ID.
        prepared.run()
        prepared.settled(message=f"the change to be settled after {name}")
        pair = prepared.record()["pairs"][-1]
        prepared.up(pair["release"])
        assert "Soup" in str(rows(prepared.database(), "revisions")), name
        if pair["release"] != old["release"]:
            assert number > steps.index("placing current.json") + 1, name
            assert pair["release"] == (migrated if command == "update" else checkout.first), name
            if command == "rollback":  # So no night takes it again.
                assert old["release"] in (prepared.home / "run/refused.json").read_text(), name
            if command == "update":
                prepared.do("rollback", "--leave-records")
            else:
                prepared.update(newer)
        else:
            assert pair["database"] == old["database"], name  # Of a restore too: its last step is the switch.
    if command == "restore":
        prepared.do("stop")
    assert steps_of(prepared, *arguments) == steps
    assert not list((prepared.home / "data").glob(".trial-*"))  # The next command removes what a killed one left.


@pytest.mark.long
def test_an_update_that_does_not_answer_goes_back(household, checkout, queue):
    """A11, A43, A45: after the switch, with something recorded in the newer database."""
    record = ("        import sqlite3\n        with sqlite3.connect(os.environ['STOCKPOT_PLATFORM_DB']) as db:\n"
              "            db.execute(\"INSERT OR IGNORE INTO test_notes VALUES ('n', 'x')\")\n"
              "            db.execute(\"INSERT OR IGNORE INTO households VALUES ('late')\")\n")
    commit = fails_live(checkout, checkout.first, also=record, schema=True)
    process = household.run()
    token = household.register()
    household.save_recipe(token, "Soup")
    old = household.database()
    done = household.try_to("update", "--checkout", checkout.path, "--commit", commit)
    assert done.returncode == FAILED, done.stderr
    assert "households: 1 added, 0 changed, 0 removed" in done.stderr and "test_notes: 1 added" in done.stderr
    assert household.health()["build"] == checkout.first and household.titles(token) == ["Soup"]
    assert household.database() == old and process.poll() is None
    kept, = [path for path in (household.home / "data").glob("platform-*.sqlite") if path != old]
    assert str(kept) in done.stderr and str(kept) in household.status(code=0)["note"]
    assert (household.home / "platform.sh").resolve().parts[-3] == checkout.first


@pytest.mark.long
def test_the_first_process_outlives_every_change(household, checkout, newer):
    """A43, with a new release whose supervisor cannot start."""
    process = household.run()
    commit = checkout.commit({"backend/platform_deploy/keeper.py": lambda text: text.replace(
        "def supervise(installation):\n", "def supervise(installation):\n    raise RuntimeError('broken')\n")},
        base=checkout.first)
    done = household.try_to("update", "--checkout", checkout.path, "--commit", commit)
    assert done.returncode == FAILED and "its supervisor does not start" in done.stderr, done.stderr
    assert household.health()["build"] == checkout.first and process.poll() is None
    household.update(newer)
    household.do("rollback")
    assert household.health()["build"] == checkout.first and process.poll() is None


@pytest.mark.long
def test_a_failed_way_back_has_its_own_code(household, checkout):
    ruin = (f"        os.rename({str(household.home / 'releases' / checkout.first / 'complete.json')!r},"
            f" {str(household.home / 'ruined')!r}) if not os.path.exists({str(household.home / 'ruined')!r}) else None\n")
    commit = fails_live(checkout, checkout.first, also=ruin)
    household.run()
    done = household.try_to("update", "--checkout", checkout.path, "--commit", commit)
    assert done.returncode == NO_WAY_BACK and "The way back failed too" in done.stderr, done.stderr
    household.status(code=FAILED)


@pytest.mark.long
def test_the_app_answers_while_a_release_is_built(household, checkout):
    """A38, A39, A14."""
    slow = checkout.commit({"frontend/slow-node": ""}, base=checkout.first)
    household.run()
    process = household.begin("update", "--checkout", checkout.path, "--commit", slow)
    sleeper = household.home / "releases" / slow / "frontend/sleeper"
    asleep = int(until(lambda: sleeper.exists() and sleeper.read_text()))
    assert household.health()["build"] == checkout.first
    before = household.record()
    archive = household.do("backup")["archive"]
    for command in (("update", "--checkout", checkout.path, "--commit", slow), ("rollback",), ("migrate",),
                    ("restore", "--archive", archive)):
        done = household.try_to(*command)
        expected = UNUSABLE if command == ("rollback",) else IN_USE  # There is nothing earlier yet.
        assert done.returncode == expected, done.stderr
    assert household.record() == before
    # No watcher starts it while the lock is held.
    pid, = household.pids("app")
    os.kill(pid, signal.SIGKILL)
    time.sleep(3)
    assert not household.pids("app") and "waits for a command" in household.status()["app"]
    process.send_signal(signal.SIGTERM)
    assert process.wait(120) == FAILED
    assert not alive(asleep)
    household.up(checkout.first)


def test_nothing_starts_while_the_lock_is_held(household, newer, checkout):
    """A14, A38: at every command, also for a supervisor that starts meanwhile."""
    installation = Installation(operator.load(str(household.file)))
    with installation.lock() as hold:
        household.run(up=False)
        time.sleep(3)
        assert not household.pids("app")
        for command in (("update", "--checkout", checkout.path, "--commit", newer), ("migrate",), ("start",), ("stop",)):
            assert household.try_to(*command).returncode == IN_USE
        assert not household.pids("app")
        hold.lend()
        household.up()
    assert household.pids("app")


def test_restore_and_migrate_refuse_a_running_installation(household):
    household.run()
    archive = household.do("backup")["archive"]
    before = household.record()
    for command in (("restore", "--archive", archive), ("migrate",)):
        assert "Run stop first" in household.try_to(*command).stderr
        household.do(*command, code=IN_USE)
    assert household.record() == before and household.health()


@pytest.mark.long
def test_rollback_returns_the_whole_release(household, newer, checkout):
    """A13, A46: with the same database version every record stays, and nothing is asked."""
    household.run()
    token = household.register()
    household.update(newer)
    household.save_recipe(token, "Soup")
    done = household.try_to("rollback")
    assert done.returncode == 0 and "leaves behind" not in done.stdout
    assert household.health()["build"] == checkout.first and "first page" in household.call("GET", "/")[1]
    pid, = household.pids("app")
    assert Path(f"/proc/{pid}/cwd").resolve() == household.home / "releases" / checkout.first / "backend"
    assert household.titles(token) == ["Soup"]
    household.do("rollback", code=UNUSABLE)


@pytest.mark.long
def test_rollback_asks_before_it_leaves_records(household, migrated, checkout):
    household.run()
    token = household.register()
    soup = household.save_recipe(token, "Soup")
    old = household.database()
    household.update(migrated)
    newer = household.database()
    household.save_recipe(token, "Bread")
    household.ask("PUT", f"/api/recipes/{soup['id']}", {
        "operation_id": "rename", "base_revision": soup["revision_id"],
        "document": {**soup["document"], "title": "Stew"}}, token)
    household.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})
    before = household.record()
    done = household.try_to("rollback")
    assert done.returncode == UNUSABLE and household.record() == before and household.health()["build"] == migrated
    assert "recipes: 1 added, 1 changed, 0 removed" in done.stdout and "sessions" not in done.stdout

    def answer(text):
        """At a terminal."""
        leader, follower = pty.openpty()
        process = subprocess.Popen([str(household.script), str(household.file), "rollback"], env=household.env,
                                   stdin=follower, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        os.close(follower)
        os.write(leader, text.encode() + b"\n")
        printed = process.communicate(timeout=200)[0]
        os.close(leader)
        return process.returncode, printed
    assert answer("no")[0] == UNUSABLE
    assert household.record() == before
    code, printed = answer("yes")
    assert code == 0, printed
    assert f"left_behind: {newer}" in printed and newer.exists()
    assert household.database() == old and household.titles(token) == ["Soup"]
    assert household.health()["build"] == checkout.first


@pytest.mark.long
def test_a_stopped_installation_stays_stopped_through_a_change(household, newer, checkout):
    """The next start confirms the change, or goes back from one that does not answer."""
    assert household.update(newer)["state"] == "stopped"
    assert "unconfirmed" in household.status(code=FAILED)
    household.run()
    household.settled(message="the change to be confirmed")
    assert household.health()["build"] == newer
    household.do("stop")
    bad = fails_live(checkout, checkout.first)
    assert household.update(bad)["state"] == "stopped"
    assert not household.pids("app")
    household.do("start", code=FAILED)
    until(lambda: "before" not in household.record(), 120, "the way back")
    household.up(newer)
    assert bad in household.status()["note"]


@pytest.mark.long
def test_an_update_after_a_killed_write(household, migrated):
    """A44: the last commit counts, and what was being written does not."""
    household.run()
    token = household.register()
    household.save_recipe(token, "Soup")
    household.do("stop", "--all")
    writer = subprocess.Popen([sys.executable, "-c", (
        "import sqlite3, sys, time\n"
        "db = sqlite3.connect(sys.argv[1], isolation_level=None)\n"
        "db.execute('PRAGMA cache_size=1')\n"
        "db.execute('BEGIN IMMEDIATE')\n"
        "db.executemany('INSERT INTO households VALUES (?)', ((f'{n:060}',) for n in range(20000)))\n"
        "print('written', flush=True)\n"
        "time.sleep(60)\n"), str(household.database())], stdout=subprocess.PIPE, text=True)
    assert writer.stdout.readline() == "written\n"
    writer.kill()
    writer.wait()
    journal = household.database().with_name(household.database().name + "-journal")
    assert journal.stat().st_size > 0
    household.do("start", code=FAILED)  # Nobody runs it. It may start again, though.
    household.update(migrated)
    household.run()
    assert household.titles(token) == ["Soup"]
    assert len(rows(household.database(), "households")) == 1


@pytest.mark.long
@pytest.mark.parametrize("damage", ["damaged", "missing"])
def test_restore_beside_a_damaged_database(household, damage):
    """A48, S20: from a daily backup."""
    household.run()
    token = household.register()
    saved = household.save_recipe(token, "Soup")
    (household.home / "run/backup.json").unlink(missing_ok=True)
    until(lambda: (household.home / "run/backup.json").exists() and not household.pids("backup"), message="the backup")
    archive = household.status()["backup"]
    household.save_recipe(token, "Later")
    household.do("stop")
    old = household.database()
    if damage == "missing":
        old.unlink()
    else:
        old.write_bytes(b"ruined" * 1000)
    found = household.do("restore", "--archive", archive)
    assert found["state"] == "stopped" and household.database() != old
    assert found["kept"] == (str(old) if damage == "damaged" else "nothing, the file was missing")
    assert damage == "missing" or old.read_bytes() == b"ruined" * 1000
    assert not household.pids("app")
    household.do("start")
    token = household.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})["token"]
    recipe, = household.ask("GET", "/api/recipes", token=token)["recipes"]
    assert (recipe["id"], recipe["title"]) == (saved["id"], "Soup")
    assert household.ask("GET", f"/api/recipes/{saved['id']}", token=token)["revision_id"] == saved["revision_id"]


@pytest.mark.long
def test_restore_across_versions(prepared, migrated, checkout):
    """A49."""
    prepared.do("restore", "--archive", prepared.archive)
    prepared.update(migrated)
    later = prepared.do("backup")["archive"]
    prepared.do("restore", "--archive", prepared.archive)
    assert prepared.record()["pairs"][-1]["release"] == migrated
    prepared.run(up=False)
    until(lambda: prepared.status()["keeper"] == "running", message="the keeper")
    prepared.do("start")
    prepared.settled()
    prepared.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})
    assert rows(prepared.database(), "test_notes") == []
    prepared.do("stop")
    prepared.do("rollback", "--leave-records")
    before = prepared.record()
    prepared.do("restore", "--archive", later, code=OTHER_VERSION)
    assert prepared.record() == before
    prepared.do("restore", "--archive", later.replace(".manifest.json", ".sqlite"), code=UNUSABLE)


@pytest.mark.long
def test_a_restore_whose_trial_was_cut_off_changes_nothing(prepared):
    """Without its journal the copy would keep half of that write."""
    prepared.run()
    prepared.save_recipe(prepared.token, "Bread")
    prepared.do("stop")
    archive = [prepared.archive, prepared.archive.with_name(json.loads(prepared.archive.read_text())["snapshot_file"])]

    def kept():
        return [prepared.record(), sorted((prepared.home / "data").iterdir()),
                *(path.read_bytes() for path in (prepared.database(), *archive))]
    before = kept()
    done = broken(prepared, "cut", 0, "restore", "--archive", prepared.archive)
    assert done.returncode == FAILED, done.stderr
    assert "Nothing was changed" in done.stderr and "Run the same command again" in done.stderr
    assert kept() == before
    assert prepared.do("restore", "--archive", prepared.archive)["state"] == "stopped"
    prepared.do("start")
    token = prepared.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})["token"]
    assert prepared.titles(token) == ["Soup"] and len(rows(prepared.database(), "households")) == 1


@pytest.mark.long
def test_an_update_and_an_install_finish_a_write_that_was_cut_off(prepared, checkout, migrated, tmp_path):
    """Both make a backup of the copy after its trial, and that lets SQLite undo the write."""
    prepared.run()
    done = broken(prepared, "cut", 0, "update", "--checkout", checkout.path, "--commit", migrated)
    assert done.returncode == 0, done.stderr
    assert prepared.health()["build"] == migrated and prepared.titles(prepared.token) == ["Soup"]
    assert len(rows(prepared.database(), "households")) == 1
    fresh = Household(tmp_path / "fresh", checkout)
    try:
        done = broken(fresh, "cut", 0, "install", "--checkout", checkout.path, "--commit", checkout.first)
        assert done.returncode == 0, done.stderr
        assert rows(fresh.database(), "households") == []
    finally:
        fresh.close()


ONE_ROW = "UPDATE foods SET name = 'x' WHERE id = 'food:tap-water'"  # Killed before it reaches the file.


@pytest.mark.parametrize("statement, suffix, placed", [
    (None, "-journal", True), (None, "-wal", True), (ONE_ROW, "-journal", True), (REWRITE, "-journal", False),
    (REWRITE, "-wal", False)], ids=["empty journal", "empty log", "nothing written yet", "cut-off write", "log"])
def test_only_a_leftover_that_sqlite_would_apply_stops_a_new_database(tmp_path, statement, suffix, placed):
    copy, target = tmp_path / "copy.sqlite", tmp_path / "placed.sqlite"
    beside, journal = (copy.with_name(copy.name + name) for name in (suffix, "-journal"))
    open_database(copy).dispose()
    fill(copy)
    if statement:
        crash(copy, statement)
        journal.replace(beside)  # Any content will do for a log.
    else:
        beside.touch()
    if placed:
        change._place(copy, target)
        assert len(rows(target, "households")) == 4000
    else:
        with pytest.raises(Problem, match="Run the same command again"):
            change._place(copy, target)
        assert copy.exists() and not target.exists()


def test_the_pair_is_on_disk_before_the_next_step(household, monkeypatch):
    """A41, a power cut: a file is written out before it gets its name, and its folder after."""
    installation, done = Installation(operator.load(str(household.file))), []
    real_sync, real_replace, real_rename = os.fsync, os.replace, os.rename

    def sync(handle):
        done.append(("sync", Path(os.readlink(f"/proc/self/fd/{handle}")).name))
        real_sync(handle)
    monkeypatch.setattr(os, "fsync", sync)
    monkeypatch.setattr(os, "replace", lambda a, b: (done.append(("name", Path(b).name)), real_replace(a, b)))
    monkeypatch.setattr(os, "rename", lambda a, b: (done.append(("name", Path(b).name)), real_rename(a, b)))
    installation.save(installation.record())
    assert done == [("sync", ".current.json.unfinished"), ("name", "current.json"), ("sync", "stockpot")]
    done.clear()
    (household.home / "new").write_bytes(b"x")
    change._place(household.home / "new", household.home / "data/placed")
    assert done == [("sync", "new"), ("name", "placed"), ("sync", "data")]


@pytest.mark.long
def test_a_restore_does_not_confirm_a_release_that_never_answered(prepared, checkout):
    bad = fails_live(checkout, checkout.first)
    assert prepared.update(bad)["state"] == "stopped"
    prepared.do("restore", "--archive", prepared.archive)
    assert "unconfirmed" in prepared.status(code=FAILED)
    prepared.run(up=False)
    until(lambda: prepared.status()["keeper"] == "running", message="the keeper")
    prepared.do("start", code=FAILED)
    until(lambda: "before" not in prepared.record(), 120, "the way back")
    prepared.up(checkout.first)
    assert (prepared.home / "platform.sh").resolve().parts[-3] == checkout.first


def test_a_password_reset_never_goes_to_a_database_that_is_replaced(household):
    household.run()
    household.register()
    with Installation(operator.load(str(household.file))).lock():
        household.do("reset-password", "--username", "alice", code=IN_USE, stdin="a-new-password\n")
    household.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})
    household.do("reset-password", "--username", "alice", stdin="a-new-password\n")
    household.ask("POST", "/api/login", {"username": "alice", "password": "a-new-password"})


@pytest.mark.long
def test_after_a_restore_the_question_names_the_day_of_the_update(prepared, migrated):
    prepared.run()
    prepared.update(migrated)
    since = prepared.record()["pairs"][-1]["since"]
    prepared.save_recipe(prepared.token, "Bread")
    archive = prepared.do("backup")["archive"]
    prepared.do("stop")
    time.sleep(1.1)
    prepared.do("restore", "--archive", archive)
    done = prepared.try_to("rollback")
    assert done.returncode == UNUSABLE and f"recorded since {since}:" in done.stdout
    assert "recipes: 1 added" in done.stdout


def test_a_command_leaves_a_running_backup_alone(household):
    """And a backup that fails before `run` ever ran is recorded too."""
    slow = household.home / "releases" / household.checkout.first / "backend/platform_app/admin.py"
    slow.write_text(slow.read_text().replace("def main(argv=None):\n", (
        "def main(argv=None):\n    import pathlib, time\n"
        f"    pathlib.Path({str(household.base / 'began')!r}).touch()\n    time.sleep(3)\n"), 1))
    process = household.begin("backup")
    until(lambda: (household.base / "began").exists())
    household.do("stop")
    assert process.poll() is None
    assert process.wait(30) == 0, process.stdout.read()
    household.database().write_bytes(b"ruined" * 1000)
    done = household.try_to("backup")
    assert done.returncode not in (0, 143) and "Errno" not in done.stderr
    assert json.loads((household.home / "run/backup.json").read_text())["problem"]


@pytest.mark.long
def test_a_change_lets_a_running_backup_finish(household, newer):
    """The app stays up meanwhile, also when the backup has not taken its folder yet."""
    first = household.checkout.first

    def slow(commit):
        """Let the first backup of this release wait for a file before it does anything."""
        program = household.home / "releases" / commit / "backend/platform_app/backup.py"
        began, finish = household.base / f"began-{commit}", household.base / f"finish-{commit}"
        start = "    source_db = Path(source_db)\n    dest_dir = Path(dest_dir)\n"
        text = program.read_text()
        assert text.count(start) == 1
        program.write_text(text.replace(start, start + (
            f"    first = not Path({str(began)!r}).exists()\n    Path({str(began)!r}).touch()\n"
            f"    while first and not Path({str(finish)!r}).exists():\n        time.sleep(0.05)\n")))
        return began, finish

    def change(finish, before, after, *command):
        running = household.begin(*command)
        assert any("running backup" in line for line in iter(running.stdout.readline, "")), "it did not wait"
        assert holder(household.home / "archives") is None
        time.sleep(1)
        assert running.poll() is None and household.health()["build"] == before
        finish.touch()
        said, _ = running.communicate(timeout=120)
        assert running.returncode == 0 and household.health()["build"] == after, said

    began, finish = slow(first)
    household.run()  # The first daily backup is due at once.
    until(began.exists, message="the daily backup")
    change(finish, first, newer, "update", "--checkout", household.checkout.path, "--commit", newer)
    assert json.loads((household.home / "run/backup.json").read_text())["problem"] is None

    began, finish = slow(newer)
    by_hand = household.begin("backup")
    until(began.exists, message="the backup by hand")
    change(finish, newer, first, "rollback")
    assert by_hand.wait(30) == 0, by_hand.stdout.read()


@pytest.mark.long
def test_a_change_gives_up_on_an_endless_backup(household, newer):
    program = household.home / "releases" / household.checkout.first / "backend/platform_deploy/keeper.py"
    text = program.read_text()
    assert text.count("BACKUP_SECONDS = 1800\n") == 1
    program.write_text(text.replace("BACKUP_SECONDS = 1800\n", "BACKUP_SECONDS = 6\n"))
    household.run()
    until(lambda: (household.home / "run/backup.json").exists(), message="the first backup")
    before, app = household.record(), household.pids("app")
    with backup._only_writer(household.home / "archives"):
        update = "update", "--checkout", household.checkout.path, "--commit", newer
        done = household.try_to(*update)
        assert done.returncode == IN_USE and "a backup is still running" in done.stderr, done.stderr
        assert "stopping" not in done.stderr
        assert (household.record(), household.pids("app")) == (before, app) and household.health()
        # H03-A14: an app that crashes meanwhile stays down until the command gives up.
        running = household.begin(*update)
        assert any("running backup" in line for line in iter(running.stdout.readline, "")), "it did not wait"
        os.kill(*app, signal.SIGKILL)
        time.sleep(3)
        assert running.poll() is None and not household.pids("app")
        said, _ = running.communicate(timeout=60)
        assert running.returncode == IN_USE and household.health(), said
    assert household.record() == before


def listed(monkeypatch, path, *pids):
    """Let the kernel name these first for a lock on this file, as it does for one with that number elsewhere."""
    read_text = Path.read_text

    def with_more(self, *arguments, **options):
        text = read_text(self, *arguments, **options)
        if self != Path("/proc/locks"):
            return text
        return "".join(f"1: FLOCK  ADVISORY  WRITE {pid} 00:4f:{path.stat().st_ino} 0 EOF\n" for pid in pids) + text
    monkeypatch.setattr(Path, "read_text", with_more)


def test_a_lock_on_another_file_is_not_ours(household, monkeypatch):
    installation = Installation(operator.load(str(household.file)))
    process = household.run()
    stranger = subprocess.Popen(["sleep", "300"])
    try:
        for name in ("command.lock", "keeper.lock"):
            (installation.run / name).touch()
            with monkeypatch.context() as patched:
                listed(patched, installation.run / name, stranger.pid)
                assert holder(installation.run / name) == (process.pid if name == "keeper.lock" else None)
        with monkeypatch.context() as patched:
            listed(patched, installation.run / "keeper.lock", stranger.pid)
            keeper.end(installation)
            assert process.wait(5) == 0 and not installation.kept_running()
            keeper.end(installation)
        assert stranger.poll() is None
    finally:
        stranger.kill()
        stranger.wait()


def test_a_lock_outlives_the_process_that_took_it(household):
    installation = Installation(operator.load(str(household.file)))
    take = ("import fcntl, subprocess, sys\nlock = open(sys.argv[1], 'a')\nfcntl.flock(lock, fcntl.LOCK_EX)\n"
            "print(subprocess.Popen(['sleep', '300'], pass_fds=[lock.fileno()], stdout=subprocess.DEVNULL,\n"
            "                       stderr=subprocess.DEVNULL).pid)")
    taken = subprocess.run([sys.executable, "-c", take, str(installation.run / "command.lock")], check=True,
                           capture_output=True, text=True)
    child = int(taken.stdout)
    try:
        assert holder(installation.run / "command.lock") == child and installation.busy()
    finally:
        os.kill(child, signal.SIGKILL)
    until(lambda: not installation.busy(), 10, "the lock to be free")


def test_a_lock_of_an_unknown_process_counts_and_gets_no_signal(household, monkeypatch):
    installation = Installation(operator.load(str(household.file)))
    lock = installation.run / "keeper.lock"
    lock.touch()
    gone = subprocess.Popen(["true"])
    gone.wait()
    # The first process belongs to root, whose files nobody else can see.
    for pid in (gone.pid, *([1] if os.geteuid() else [])):
        with monkeypatch.context() as patched:
            listed(patched, lock, pid)
            assert installation.kept_running()
            with pytest.raises(Problem, match="cannot tell"):
                keeper.end(installation)
    assert not installation.kept_running()


# --- The private address ----------------------------------------------------------

TAILSCALE = """#!/usr/bin/env python3
import json, pathlib, sys
place = pathlib.Path(__file__).with_name("serve.json")
state = json.loads(place.read_text())
with open(place.with_name("calls"), "a") as calls:
    print(*sys.argv[1:], file=calls)
if sys.argv[1:] == ["serve", "status", "--json"]:
    print(json.dumps(state))
elif sys.argv[1:3] == ["serve", "--bg"]:
    port = sys.argv[3].removeprefix("--https=")
    state.setdefault("TCP", {})[port] = {"HTTPS": True}
    state.setdefault("Web", {})[f"pc.example.ts.net:{port}"] = {"Handlers": {"/": {"Proxy": sys.argv[4]}}}
elif sys.argv[1] == "serve" and sys.argv[3] == "off":
    port = sys.argv[2].removeprefix("--https=")
    del state["TCP"][port], state["Web"][f"pc.example.ts.net:{port}"]
else:
    sys.exit("unexpected " + repr(sys.argv))
place.write_text(json.dumps(state))
"""


def test_the_address_command_touches_one_port(household):
    """A50, S13."""
    fake, state = household.base / "bin/tailscale", household.base / "bin/serve.json"
    fake.write_text(TAILSCALE)
    fake.chmod(0o755)
    others = {"TCP": {"443": {"HTTPS": True}, "8443": {"HTTPS": True}}, "Web": {
        "pc.example.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8000"}}},
        "pc.example.ts.net:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8767"}}}}}
    state.write_text(json.dumps(others))
    household.do("address", "map", "--replace", code=FAILED)  # The app is down.
    household.run()
    done = household.try_to("address", "map")
    assert done.returncode == UNUSABLE and "127.0.0.1:8000" in done.stderr
    household.do("address", "unmap", code=UNUSABLE)
    assert json.loads(state.read_text()) == others
    state.write_text(json.dumps({**others, "AllowFunnel": {"pc.example.ts.net:8443": True}}))
    done = household.try_to("address", "map", "--replace")
    assert done.returncode == FAILED and "Funnel" in done.stderr
    # `tailscale funnel` without `--bg` is a session of its own.
    state.write_text(json.dumps({**others, "Foreground": {"1": {"AllowFunnel": {"pc.example.ts.net:10000": True}}}}))
    household.do("address", "map", "--replace", code=FAILED)
    assert household.do("address", "show", code=FAILED)["funnel"] == "on for pc.example.ts.net:10000"
    state.write_text(json.dumps({"Foreground": {"1": others}}))
    household.do("address", "map", code=UNUSABLE)
    state.write_text("not json")
    household.do("address", "map", "--replace", code=FAILED)
    state.write_text(json.dumps(others))
    found = household.do("address", "map", "--replace")
    assert found["address"] == f"https://pc.example.ts.net/ leads to http://127.0.0.1:{household.port}"
    assert household.do("address", "map") == household.do("address", "show") == found
    now = json.loads(state.read_text())
    assert now["Web"]["pc.example.ts.net:8443"] == others["Web"]["pc.example.ts.net:8443"]
    assert household.do("address", "unmap")["address"] == "none"
    assert json.loads(state.read_text()) == {
        "TCP": {"8443": {"HTTPS": True}}, "Web": {"pc.example.ts.net:8443": others["Web"]["pc.example.ts.net:8443"]}}
    assert "reset" not in (household.base / "bin/calls").read_text()


def test_stopping_asks_every_program_to_end_before_it_waits_for_one(tmp_path):
    """T09-A17. One after the other could outlast the time that a stopped supervisor gets."""
    told = []

    class Program:
        def __init__(self, name):
            self.name = name

        def terminate(self):
            told.append(("end", self.name))

        def wait(self):
            told.append(("wait", self.name))

    supervisor = keeper.Supervisor(SimpleNamespace(run=tmp_path), SimpleNamespace(requested=True))
    parts = {"worker": supervisor.worker, "app": supervisor.app, "backup": supervisor.backup}
    for name, part in parts.items():
        part.process = Program(name)
    supervisor.loop()
    assert set(told[:3]) == {("end", name) for name in parts}
    assert {name for what, name in told if what == "wait"} == set(parts)
    assert all(part.process is None for part in parts.values())


@pytest.mark.docs
def test_the_runbook_lists_every_command_and_code():
    """A51. Each has a test above, which names the command and the constant of its code."""
    assert os.access(BACKEND.parent / "deploy/platform.sh", os.X_OK)
    guide = (BACKEND.parent / "docs/platform/operations.md").read_text()
    commands, codes = (guide.split(f"\n## {title}\n")[1].split("\n## ")[0] for title in ("Commands", "Exit codes"))
    assert set(re.findall(r"^\| `([a-z-]+)", commands, re.M)) == set(COMMANDS)
    assert [int(code) for code in re.findall(r"^\| (\d) \|", codes, re.M)] == list(range(7))
    tests = Path(__file__).read_text()
    for name in COMMANDS:
        assert re.search(rf'"{name}"|\.{name}\(', tests), name
    settings = guide.split("\n## Operator file\n")[1].split("\n## ")[0]
    assert set(re.findall(r"^\| `(STOCKPOT_\w+)", settings, re.M)) == set(operator.NAMES)
    example = (BACKEND.parent / "deploy/platform.env.example").read_text()
    assert set(re.findall(r"^#?(STOCKPOT_\w+)=", example, re.M)) == set(operator.NAMES)
    switch = guide.split("\n## Switch from v1\n")[1].split("\n## ")[0]
    assert "### Go back to v1" in switch
