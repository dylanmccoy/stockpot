"""The operator's commands, and moving a database to a later version of the schema.

Every file is temporary. `later_build` stands for the versions to come. Apps and workers are real processes,
started here and ended by their process ID.
"""
from contextlib import closing
import io
import json
import os
from pathlib import Path
import pty
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import time

import httpx
import pytest

from platform_app import accounts, admin, backup, build, cook_sessions, database, migrations, readings, schema, upgrade
from platform_app.schema import Feature
from tests import later_build, platform_fixtures as fixtures
from tests.platform_fixtures import platform, queue
from tests.test_platform_f03 import FOREIGN, GROW, REWRITE, crash, dump, fill, listing, reseal
from tests.test_platform_p13a2b import Kitchen, kitchen, mia
from tests.test_platform_persistence_contract import UNFILLED, full

BACKEND = Path(__file__).resolve().parents[1]
DOCS = BACKEND.parent / "docs" / "platform"
# Version 1 is what the build at b3edcdc5 makes. A real household file has this identity, so it never changes.
NOW = later_build.NOW.number
BASELINE = "fbf061440672fca93164161ed04cb3383f5e48945155bb7dba084a9fc958097f"
SECRET = "correct horse battery"


# --- Helpers --------------------------------------------------------------------

class Commands:
    """Runs a command in this process. The tests of real processes use `later_build` as a program."""

    def __init__(self, capsys, monkeypatch):
        self.capsys, self.monkeypatch = capsys, monkeypatch

    def __call__(self, name, *arguments, typed="", **options):
        for option, value in options.items():
            arguments += (f"--{option.replace('_', '-')}", str(value))
        raw = typed if isinstance(typed, bytes) else typed.encode()
        self.monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(raw)))
        try:
            code = admin.main([name, *arguments])
        except SystemExit as exit:
            code = exit.code
        shown = self.capsys.readouterr()
        self.lines = [tuple(line.split(": ", 1)) for line in shown.out.splitlines()]
        self.out, self.problem = dict(self.lines), shown.err
        assert bool(shown.err) == (code != 0) or name == "status", shown
        return code


@pytest.fixture
def command(capsys, monkeypatch):
    return Commands(capsys, monkeypatch)


@pytest.fixture
def later(monkeypatch):
    """Turns this process into the build of a later version."""
    return lambda ahead=1: later_build.install(ahead, monkeypatch.setattr)


@pytest.fixture
def home(tmp_path):
    """A database with one recipe, in a folder of its own, and an empty folder for archives beside it."""
    path = tmp_path / "data" / "platform.sqlite"
    with fixtures.installation(path) as instance:
        fixtures.recipe(instance.register())
    return path


@pytest.fixture
def archives(tmp_path):
    return tmp_path / "archives"


class Programs:
    """Real processes on one database, with what they wrote."""

    def __init__(self, tmp_path, queue):
        self.folder, self.queue, self.started = tmp_path, queue, []

    def start(self, path, *arguments, ahead=0, **env):
        log = self.folder / f"program-{len(self.started)}.log"
        clean = {name: value for name, value in os.environ.items() if not name.startswith("STOCKPOT_")}
        with log.open("w") as output:
            process = subprocess.Popen(
                [sys.executable, "-m", "tests.later_build", str(ahead), *map(str, arguments)], cwd=BACKEND,
                stdin=subprocess.DEVNULL, stdout=output, stderr=output, env={
                    **clean, "STOCKPOT_PLATFORM_DB": str(path), "STOCKPOT_PLATFORM_REGISTRATION_CODE": "fixture-code",
                    "STOCKPOT_PLATFORM_INFERENCE_URL": self.queue.url, **env})
        process.log = log.read_text
        self.started.append(process)
        return process

    def app(self, path, ahead=0):
        """An app that is ready, with the address it serves."""
        process = self.start(path, "uvicorn", "platform_app.main:from_environment", "--factory", "--port", "0",
                             ahead=ahead)
        found = until(lambda: re.search(r"running on (http://\S+)", process.log()) or process.poll() is not None,
                      process.log)
        assert found is not True, process.log()
        process.client = httpx.Client(base_url=found[1], timeout=30)
        return process

    def worker(self, path):
        beat = path.with_name(path.name + ".worker")
        process = self.start(path, "platform_app.worker")
        until(beat.exists, process.log)
        return process

    def migrate(self, path, archives, **env):
        return self.start(path, "platform_app.admin", "migrate", "--database", path, "--archives", archives,
                          ahead=1, **env)

    def stop(self, process):
        process.terminate()
        process.wait(timeout=30)


def until(condition, explain=lambda: "", seconds=30):
    deadline = time.monotonic() + seconds
    while not (found := condition()):
        assert time.monotonic() < deadline, explain()
        time.sleep(0.02)
    return found


@pytest.fixture
def programs(tmp_path, queue):
    made = Programs(tmp_path, queue)
    yield made
    for process in made.started:
        if process.poll() is None:
            made.stop(process)


def token(client, method="login", name="alice"):
    response = client.post(f"/api/{method}", json={"username": name, "password": "password123"},
                           headers={"X-Registration-Code": "fixture-code"})
    assert response.is_success, response.text
    client.headers["Authorization"] = "Bearer " + response.json()["token"]
    return client


def query(path, sql, *values):
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as db:
        return db.execute(sql, values).fetchall()


def change(path, sql, *values):
    with closing(sqlite3.connect(path)) as db:
        db.execute(sql, values)
        db.commit()


def kept_rows(path, like):
    """Every row with its row ID, in the columns that the file `like` has."""
    names = [name for name, in query(
        like, "SELECT name FROM pragma_table_list WHERE schema='main' AND type<>'shadow' AND name NOT GLOB 'sqlite_*'")]
    columns = {name: [f'"{row[1]}"' for row in query(like, f'PRAGMA table_info("{name}")')] for name in names}
    return {name: dict((row[0], row[1:]) for row in query(path, f'SELECT rowid, {", ".join(found)} FROM "{name}"'))
            for name, found in columns.items()}


def make_old(path, version=NOW):
    """An empty file of a version."""
    found = migrations.versions()[version - 1]
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        schema.create(db, found.features)
    return path


# --- The commands ----------------------------------------------------------------

COMPLETE = {
    "backup": {"database": "/x/platform.sqlite", "archives": "/x/archives"},
    "verify": {"archive": "/x/a.manifest.json"},
    "status": {"archives": "/x/archives", "max-age-hours": "30"},
    "restore": {"archive": "/x/a.manifest.json", "to": "/x/new.sqlite"},
    "reset-password": {"database": "/x/platform.sqlite", "username": "alice"},
    "migrate": {"database": "/x/platform.sqlite", "archives": "/x/archives"},
    "cooking": {"database": "/x/platform.sqlite", "hours": "3"},
    "readings": {"database": "/x/platform.sqlite"},
}


@pytest.mark.parametrize("name, missing", [(name, option) for name, given in COMPLETE.items() for option in given])
def test_a_command_without_its_path_creates_nothing(command, tmp_path, home, monkeypatch, name, missing):
    # A path in the environment never fills the gap, and a shortened name is no path either.
    monkeypatch.setenv("STOCKPOT_PLATFORM_DB", str(home))
    monkeypatch.chdir(tmp_path)
    before = listing(tmp_path)
    given = [part for option, value in COMPLETE[name].items() if option != missing
             for part in (f"--{option}", value.replace("/x", str(tmp_path)))]
    assert command(name, *given) == 2
    assert f"--{missing}" in command.problem and not command.out
    assert command(name, *given, f"--{missing[:4]}", str(home)) == 2
    assert listing(tmp_path) == before


@pytest.mark.parametrize("name, option", [
    (name, option) for name, given in COMPLETE.items() for option in given if option not in ("username", "max-age-hours", "hours")])
def test_a_relative_path_is_refused(command, tmp_path, home, monkeypatch, name, option):
    monkeypatch.chdir(home.parent)
    before = listing(tmp_path)
    given = {**COMPLETE[name], option: "platform.sqlite"}
    assert command(name, *(part for each, value in given.items() for part in (f"--{each}", value))) == 2
    assert "platform.sqlite is not an absolute path" in command.problem
    assert listing(tmp_path) == before


@pytest.mark.parametrize("kind", FOREIGN)
def test_an_unusable_file_is_refused_unchanged(command, tmp_path, archives, later, kind):
    path = tmp_path / "existing.sqlite"
    FOREIGN[kind](path)
    before = listing(tmp_path)
    for _ in range(2):  # This build, then one that could also migrate.
        assert command("backup", database=path, archives=archives) == 4
        assert command("migrate", database=path, archives=archives) == 4
        assert command("reset-password", database=path, username="alice", typed=SECRET) == 4
        assert command("cooking", database=path, hours=3) == 4
        assert command("readings", database=path) == 4
        assert str(path.name) in command.problem or "not a" in command.problem
        later()
    assert listing(tmp_path) == before and not archives.exists()


def test_a_missing_file_is_not_created(command, tmp_path, archives):
    gone = tmp_path / "gone.sqlite"
    assert command("backup", database=gone, archives=archives) == 2
    assert command("migrate", database=gone, archives=archives) == 2
    assert command("reset-password", database=gone, username="alice", typed=SECRET) == 2
    assert command("cooking", database=gone, hours=3) == 2
    assert command("readings", database=gone) == 2
    assert command("verify", archive=gone) == 2
    assert command("restore", archive=gone, to=tmp_path / "new.sqlite") == 2
    assert command("status", archives=archives, max_age_hours=1) == 5
    assert list(tmp_path.iterdir()) == []


def saved(command, path, archives):
    assert command("backup", database=path, archives=archives) == 0, command.problem
    return Path(command.out["archive"])


def test_backup_beside_a_running_app_and_worker(command, archives, home, programs):
    app, worker = programs.app(home), programs.worker(home)
    client = token(app.client)
    fixtures.recipe(client, "while-running", {"title": "Stew"})
    archive = saved(command, home, archives)
    assert [name for name, _ in command.lines] == ["archive", "version", "build"]
    assert archive.is_file() and archive.parent == archives
    fixtures.recipe(client, "afterwards", {"title": "Bread"})
    assert app.poll() is None and worker.poll() is None
    assert command("verify", archive=archive) == 0
    snapshot = archives / json.loads(archive.read_text())["snapshot_file"]
    assert query(snapshot, "SELECT count(*) FROM recipes") == [(2,)]


def test_a_backup_waits_for_no_long_save(command, home, archives, monkeypatch):
    """Another writer keeps the file locked for longer than a backup waits."""
    monkeypatch.setattr(schema, "_connect", lambda path, mode: sqlite3.connect(
        f"{path.resolve().as_uri()}?{mode}", uri=True, timeout=0.1))
    with closing(sqlite3.connect(home, isolation_level=None)) as other:
        other.execute("BEGIN EXCLUSIVE")
        assert command("backup", database=home, archives=archives) == 3
        assert "locked" in command.problem and not archives.exists()


def test_one_backup_writes_to_a_folder_at_a_time(command, home, archives, monkeypatch):
    first = saved(command, home, archives)
    monkeypatch.setattr(backup, "WAIT_FOR_ANOTHER", 0)
    unfinished = archives / ".platform-20260101T000000000000Z.sqlite.tmp"
    unfinished.touch()
    with backup._only_writer(archives):
        assert command("backup", database=home, archives=archives) == 3
        assert command("restore", archive=first, to=archives / "platform.sqlite") == 3
        assert unfinished.exists()
    assert "in use" in command.problem and not (archives / "platform.sqlite").exists()
    saved(command, home, archives)
    assert not unfinished.exists()
    archives.joinpath(Path(command.out["archive"]).name).unlink()
    assert list(archives.glob("*.manifest.json")) == [first]


def break_archive(archive, how):
    content = json.loads(archive.read_text())
    snapshot = archive.parent / content["snapshot_file"]
    if how == "cut short":
        snapshot.write_bytes(snapshot.read_bytes()[:-1])
        return "digest/size mismatch"
    if how == "snapshot gone":
        snapshot.unlink()
        return "Snapshot file missing"
    if how == "manifest":
        archive.write_text("{")
        return "Corrupt backup manifest"
    if how == "build":
        reseal(archive, build="one\ndamaged: two")
        return "build"
    change(snapshot, "PRAGMA foreign_keys=OFF")
    change(snapshot, {"reference": "UPDATE recipes SET head_id = 'nowhere'",
                      "table": "DROP TABLE join_codes"}[how])
    reseal(archive)
    return {"reference": "Foreign key check failed", "table": "missing table join_codes"}[how]


@pytest.mark.parametrize("how", ["cut short", "snapshot gone", "manifest", "build", "reference", "table"])
def test_verify_names_the_damage(command, tmp_path, home, archives, how):
    archive = saved(command, home, archives)
    good = command.out
    assert command("verify", archive=archive) == 0
    assert command.out == good and good["version"] == str(NOW)
    problem = break_archive(archive, how)
    before = listing(tmp_path)
    assert command("verify", archive=archive) == 1
    assert problem in command.problem and not command.out
    assert command("restore", archive=archive, to=tmp_path / "new.sqlite") == 1
    assert listing(tmp_path) == before


def test_the_database_of_a_good_archive_is_not_called_damaged(command, tmp_path, home, archives):
    archive = saved(command, home, archives)
    snapshot = archive.with_name(archive.name.replace(".manifest.json", ".sqlite"))
    before = listing(tmp_path)
    for name, more in (("verify", {}), ("restore", {"to": tmp_path / "new.sqlite"})):
        assert command(name, archive=snapshot, **more) == 2
        assert "Name the .manifest.json file" in command.problem
    assert listing(tmp_path) == before


def aged(archive, hours):
    """The same archive, made this long ago."""
    made = time.time() - hours * 3600
    stamp = time.strftime("%Y%m%dT%H%M%S", time.gmtime(made)) + "000000Z"
    content = json.loads(archive.read_text())
    snapshot = archive.with_name(f"platform-{stamp}.sqlite")
    (archive.parent / content["snapshot_file"]).rename(snapshot)
    content.update(created_at=time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(made)), snapshot_file=snapshot.name)
    archive.unlink()
    moved = archive.with_name(f"platform-{stamp}.manifest.json")
    moved.write_text(json.dumps(content))
    return moved


def test_status_reports_the_newest_good_archive(command, tmp_path, home, archives):
    old, good, damaged = (aged(saved(command, home, archives), hours) for hours in (50, 26, 3))
    break_archive(damaged, "cut short")
    break_archive(old, "manifest")  # Older than the good one, so it does not matter.
    before = listing(tmp_path)
    assert command("status", archives=archives, max_age_hours=30) == 0
    assert command.lines[0] == ("archive", str(good)) and command.lines[-1] == ("damaged", str(damaged))
    assert [name for name, _ in command.lines] == ["archive", "version", "build", "age_hours", "damaged"]
    assert float(command.out["age_hours"]) == pytest.approx(26, abs=0.05)
    assert "digest/size mismatch" in command.problem and str(old) not in command.problem
    assert command("status", archives=archives, max_age_hours=25.5) == 5
    assert command.out["archive"] == str(good) and "25.5 hours old" in command.problem
    break_archive(good, "cut short")
    assert command("status", archives=archives, max_age_hours=1000) == 5
    assert [name for name, _ in command.lines] == ["damaged"] * 3
    before.update({name: each for name, each in listing(tmp_path).items() if name.endswith(good.stem[:20])})
    assert listing(tmp_path).keys() == before.keys()


def test_an_archive_is_on_the_disk_before_it_gets_its_name(command, home, archives, monkeypatch):
    """Otherwise a power cut could leave a reported archive with an empty manifest."""
    steps, sync, publish = [], backup.sync, backup._publish_no_replace
    monkeypatch.setattr(backup, "sync", lambda path: (steps.append(("sync", path)), sync(path)))
    monkeypatch.setattr(backup, "_publish_no_replace", lambda temp, final: (steps.append(("name", temp)), publish(temp, final)))
    saved(command, home, archives)
    temp, = [path for step, path in steps if step == "name" and path.name.endswith(".manifest.json.tmp")]
    assert steps.index(("sync", temp)) < steps.index(("name", temp))


def test_status_passes_over_an_archive_it_cannot_read(command, home, archives, monkeypatch):
    good, newest = aged(saved(command, home, archives), 5), saved(command, home, archives)
    read = backup._sha256_file

    def unreadable(path):
        if path.name.startswith(newest.name.split(".")[0]):
            raise PermissionError(13, "Permission denied")
        return read(path)

    monkeypatch.setattr(backup, "_sha256_file", unreadable)
    assert command("status", archives=archives, max_age_hours=30) == 0
    assert command.out["archive"] == str(good) and command.out["damaged"] == str(newest)


def test_status_trusts_no_archive_from_the_future(command, home, archives):
    ahead = aged(saved(command, home, archives), -5)
    assert command("status", archives=archives, max_age_hours=30) == 5
    assert not command.out and str(ahead) in command.problem and "future" in command.problem


@pytest.mark.parametrize("limit", ["0", "-1", "nan", "inf", "soon"])
def test_status_needs_a_usable_limit(command, archives, limit):
    assert command("status", f"--max-age-hours={limit}", archives=archives) == 2
    assert "--max-age-hours" in command.problem


def test_what_an_update_at_night_asks(command, tmp_path, home, monkeypatch):
    assert command("cooking", database=home, hours=3) == 0 and command.out == {"cooking": "no", "cooks": "none"}
    copy = tmp_path / "copy.sqlite"
    shutil.copy(home, copy)
    assert command("readings", database=copy) == 0 and command.out["recipes/1/1"].startswith("1 ")
    monkeypatch.setitem(readings.PARTS, "recipes", readings.Part(1, lambda get, _: get("/api/nothing")))
    assert command("readings", database=copy) == 1 and "answers 404" in command.problem

    def quotes_a_record(*_):
        raise ValueError("Soup")
    monkeypatch.setitem(readings.PARTS, "recipes", readings.Part(1, quotes_a_record))
    assert command("readings", database=copy) == 1 and "ValueError" in command.problem and "Soup" not in command.problem
    monkeypatch.setattr(cook_sessions, "somebody_cooks", quotes_a_record)
    assert command("cooking", database=home, hours=3) == 1 and "ValueError" in command.problem and "Soup" not in command.problem


def test_whether_somebody_cooks_waits_for_a_locked_file(command, home):
    with closing(sqlite3.connect(home, isolation_level=None)) as other:
        other.execute("BEGIN EXCLUSIVE")
        assert command("cooking", database=home, hours=3) == 3 and "locked" in command.problem


def test_restore_needs_an_unused_path_and_signs_out(command, tmp_path, home, archives):
    archive = saved(command, home, archives)
    before = listing(tmp_path)
    folder = tmp_path / "folder"
    folder.mkdir()
    link = tmp_path / "link"
    link.symlink_to(tmp_path / "nowhere")
    for used in (home, folder, link):
        assert command("restore", archive=archive, to=used) == 2
        assert "existing path" in command.problem
    assert listing(tmp_path) == before
    target = tmp_path / "new" / "platform.sqlite"
    assert command("restore", archive=archive, to=target) == 0
    assert command.lines == [("database", str(target)), ("version", str(NOW)), ("build", build.current()),
                             ("sessions_ended", "1")]
    assert query(target, "SELECT count(*) FROM sessions") == [(0,)]
    assert dump(target) == {**dump(home), "sessions": []}
    assert {name: each for name, each in listing(tmp_path).items() if name in before} == before


def test_backup_keeps_the_mode_of_an_existing_folder(command, tmp_path, home, archives):
    archives.mkdir(mode=0o755)
    archives.chmod(0o755)
    archive = saved(command, home, archives)
    assert archives.stat().st_mode & 0o777 == 0o755
    assert archive.stat().st_mode & 0o777 == 0o600
    assert saved(command, home, tmp_path / "made").parent.stat().st_mode & 0o777 == 0o700


# --- Passwords --------------------------------------------------------------------

def test_a_reset_changes_only_that_person(command, home):
    with fixtures.installation(home) as instance:
        instance.login()
        other = instance.register("bob")
        before = dump(home)
        # A username is found in any case, as at sign-in. A password may hold spaces and any script.
        assert command("reset-password", database=home, username="ALICE", typed=f" {SECRET} é\n") == 0
        assert command.lines == [("username", "alice"), ("sessions_ended", "2")]
        after = dump(home)
        assert {name for name in before if before[name] != after[name]} == {"users", "sessions"}
        assert len(after["sessions"]) == 1 and other.get("/api/recipes").status_code == 200
        (mine, old), = query(home, "SELECT id, password_hash FROM users WHERE username = 'alice'")
        assert [row for row in after["users"] if row[0] != mine] == [row for row in before["users"] if row[0] != mine]
        assert old not in repr(before["users"]) and old.startswith("$argon2")
        for password, status in ((f" {SECRET} é", 200), (SECRET, 401), ("password123", 401)):
            answer = instance.client().post("/api/login", json={"username": "alice", "password": password})
            assert answer.status_code == status


@pytest.mark.parametrize("typed", ["seven77", "x" * 129, "", "\n", b"\xff\xfe" * 9], ids=repr)
def test_a_refused_reset_changes_nothing(command, home, typed):
    before = dump(home)
    assert command("reset-password", database=home, username="alice", typed=typed) == 2
    assert "8 to 128 characters" in command.problem and "77" not in command.problem and "xx" not in command.problem
    assert command("reset-password", database=home, username="nobody", typed=SECRET) == 2
    assert "nobody" in command.problem and SECRET not in command.problem
    assert dump(home) == before


@pytest.mark.parametrize("typed", ["12345678", "x" * 128])
def test_a_reset_takes_the_shortest_and_longest_password(command, home, typed):
    assert command("reset-password", database=home, username="alice", typed=typed) == 0


def on_a_terminal(home, *entries):
    """What the terminal shows while someone types each entry when asked, and the exit code."""
    ours, theirs = pty.openpty()
    process = subprocess.Popen(
        [sys.executable, "-m", "platform_app.admin", "reset-password", "--database", str(home), "--username", "alice"],
        cwd=BACKEND, stdin=theirs, stdout=theirs, stderr=theirs, start_new_session=True)
    os.close(theirs)
    shown = b""
    try:
        while True:
            try:
                read = os.read(ours, 1000)
            except OSError:  # Linux says so when the program has closed the terminal.
                break
            shown += read
            # Only a prompt itself: what is typed before the next one is thrown away, and both would wait forever.
            if entries and read.rstrip().endswith(b":"):
                os.write(ours, entries[0].encode() + b"\n")
                entries = entries[1:]
    finally:
        os.close(ours)
    return process.wait(timeout=30), shown.decode()


def test_a_reset_password_is_shown_nowhere(command, home, caplog, monkeypatch):
    code, shown = on_a_terminal(home, SECRET, SECRET + "!")
    assert code == 2 and "differ" in shown and SECRET not in shown
    code, shown = on_a_terminal(home, SECRET, SECRET)
    assert code == 0 and shown.count("New password") == 2 and "sessions_ended: 1" in shown and SECRET not in shown
    with fixtures.installation(home) as instance:
        answer = instance.client().post("/api/login", json={"username": "alice", "password": SECRET})
        assert answer.status_code == 200
    # Someone who types it as an argument is refused without seeing it again.
    code, shown = on_a_terminal(home, SECRET, "\x04")
    assert code == 2 and "Traceback" not in shown and SECRET not in shown
    with monkeypatch.context() as patch:
        patch.setattr(sys, "stdin", None)  # A shell's `<&-`
        assert admin.main(["reset-password", "--database", str(home), "--username", "alice"]) == 2
    for wrong in (("--password", SECRET), (f"--password={SECRET}",), (SECRET,)):
        assert command("reset-password", *wrong, database=home, username="alice") == 2
        assert SECRET not in command.problem and "unrecognized arguments" in command.problem
    assert SECRET not in caplog.text


def test_a_failed_reset_keeps_password_and_sessions(command, home, monkeypatch):
    before, execute = dump(home), accounts.execute

    def failing(connection, sql, **values):
        if sql.startswith("DELETE FROM sessions"):
            raise sqlite3.OperationalError("disk I/O error")
        return execute(connection, sql, **values)

    monkeypatch.setattr(accounts, "execute", failing)
    assert command("reset-password", database=home, username="alice", typed=SECRET) == 1
    assert "disk I/O error" in command.problem and SECRET not in command.problem
    assert dump(home) == before


def test_a_reset_waits_for_a_save_and_then_gives_up(command, home):
    with closing(sqlite3.connect(home, isolation_level=None)) as other:
        other.execute("BEGIN IMMEDIATE")
        assert command("reset-password", database=home, username="alice", typed=SECRET) == 3
        assert "locked" in command.problem and "argon2" not in command.problem


def test_a_reset_beside_a_running_app(command, home, programs):
    app = programs.app(home)
    client = token(app.client)
    assert client.get("/api/recipes").status_code == 200
    assert command("reset-password", database=home, username="alice", typed=SECRET + "\r\n") == 0
    assert client.get("/api/recipes").status_code == 401
    assert client.post("/api/login", json={"username": "alice", "password": SECRET}).status_code == 200
    assert SECRET not in app.log()


def test_a_reset_makes_an_open_merge_preview_stale(command, kitchen, mia):
    """The marks of another member's private rows are keyed by their password hash."""
    first, second = kitchen.food("Garden scallions"), kitchen.food("Market scallions")
    mia.units(first, "oz")
    body = kitchen.reviewed(first, second)
    assert command("reset-password", database=kitchen.path, username="mia", typed=SECRET) == 0
    assert kitchen.refused(body, 409, "preview_changed")
    kitchen.merge(first, second)


# --- Versions of the schema -------------------------------------------------------

def uncovered():
    """Why this build could not bring every earlier file to its schema, or None."""
    current, known = database.current_version(), migrations.versions()
    if current.number != len(known):
        return "The tables or starter foods changed. Run `python -m scripts.freeze_schema`, then add its step"
    if set(migrations.STEPS) != set(range(2, len(known) + 1)):
        return "Every version after the first needs its step in migrations.STEPS"
    with closing(sqlite3.connect(":memory:", isolation_level=None)) as oldest:
        # A file that came all the way keeps starter rows that a fresh one of the version before never had.
        schema.create(oldest, known[0].features)
        for source, target in zip(known, known[1:]):
            with closing(sqlite3.connect(":memory:", isolation_level=None)) as fresh:
                schema.create(fresh, source.features)
                for db in (fresh, oldest):
                    migrations.advance(db, source, target)
                    for table, wanted in schema.seed_rows(target.features).items():
                        rows = db.execute(f'SELECT * FROM "{table}"')
                        names = [column[0] for column in rows.description]
                        found = {row["id"]: row for row in (dict(zip(names, each)) for each in rows)}
                        if any(found[identity] != row for identity, row in wanted.items()):
                            return f"Version {target.number} leaves other starter rows in {table} than a new file has"
    return None


def test_every_schema_change_has_a_migration():
    assert uncovered() is None, "See docs/platform/implementation.md#schema-changes"


def test_an_uncovered_change_is_found(monkeypatch, later):
    current = database.FEATURES
    food = ("INSERT INTO foods(id,name,normalized,form,state) VALUES (?,?,?,?,?)",
            ("food:quince-paste", "Quince paste", "quince paste", "", "curated"))
    for changed in (Feature(ddl=("CREATE TABLE extra (id TEXT)",)), Feature(ddl=(), seeds=(food,))):
        with monkeypatch.context() as patch:
            patch.setattr(database, "FEATURES", (*current, changed))
            assert "freeze_schema" in uncovered()
    later()
    assert uncovered() is None
    with monkeypatch.context() as patch:
        steps = dict(migrations.STEPS)
        patch.setattr(migrations, "STEPS", {})
        assert "needs its step" in uncovered()
        patch.setattr(migrations, "STEPS", {**steps, NOW + 1: lambda move: None})
        with pytest.raises(schema.SchemaError, match="different table"):
            uncovered()


def test_a_starter_row_that_comes_back_needs_its_former_id(monkeypatch, later):
    """Files that came from an earlier version still have the row, so its name is taken."""
    later(2)
    assert uncovered() is None
    *known, last = migrations.versions()
    feature, = last.features
    seeds = tuple((sql, ("alias:vinegar-again", *values[1:]) if values[0] == "alias:acv" else values)
                  for sql, values in feature.seeds)
    assert seeds != feature.seeds
    changed = (Feature(feature.ddl, seeds),)
    monkeypatch.setattr(database, "FEATURES", changed)
    monkeypatch.setattr(migrations, "versions", lambda: (
        *known, migrations.Version(last.number, schema.identity_of(changed), changed)))
    with pytest.raises(sqlite3.IntegrityError, match="alias_scope_name"):
        uncovered()


def test_the_baseline_identity_is_frozen(tmp_path):
    first = migrations.versions()[0]
    assert (first.number, first.identity) == (1, BASELINE)
    assert query(make_old(tmp_path / "one.sqlite", 1), "SELECT version FROM platform_version") == [(BASELINE,)]


def test_a_changed_version_file_is_refused(tmp_path):
    text = (migrations.FOLDER / "0001.json").read_text()
    file = tmp_path / "0001.json"
    file.write_text(text.replace("password_hash TEXT NOT NULL", "password_hash TEXT"))
    with pytest.raises(schema.SchemaError, match="Restore it from Git"):
        migrations.read_version(file)


def test_freezing_writes_the_next_version_once(tmp_path, monkeypatch, capsys):
    from scripts import freeze_schema
    for file in migrations.FOLDER.glob("*.json"):
        shutil.copy(file, tmp_path)
    monkeypatch.setattr(migrations, "FOLDER", tmp_path)
    assert freeze_schema.main() == 0 and len(list(tmp_path.iterdir())) == NOW
    monkeypatch.setattr(database, "FEATURES", (*database.FEATURES, Feature(ddl=("CREATE TABLE extra (id TEXT)",))))
    assert freeze_schema.main() == 0
    assert f"STEPS[{NOW + 1}]" in capsys.readouterr().out
    made = migrations.read_version(tmp_path / f"{NOW + 1:04}.json")
    assert (made.number, made.identity) == (NOW + 1, schema.identity_of(database.FEATURES))


def moved(command, path, archives):
    assert command("migrate", database=path, archives=archives) == 0, command.problem
    return Path(command.out["kept"])


@pytest.fixture
def filled(full, tmp_path):
    """The file of every retryable write, with a row in the tables that those leave empty."""
    path = tmp_path / "filled" / "platform.sqlite"
    path.parent.mkdir()
    shutil.copy(full[0], path)
    with closing(sqlite3.connect(path)) as db:
        def one(sql):
            return db.execute(sql).fetchone()[0]
        home, user = one("SELECT id FROM households"), one("SELECT id FROM users")
        for table, values in {
            "purge_authorizations": (one("SELECT id FROM recipes"),),
            "owned_job_grants": (home, "key", "kind", "owner", "task", "calls", 1.5, 2.5),
            "import_stage_grants": ("grant", home, "budget", "import", "task", "calls", 3.5, user, "key", None, "hash", "2026-12-24"),
            "learning_invalidations": (home, "observation", 1, "2026-12-24T00:00:00+00:00", "[]"),
        }.items():
            db.execute(f"INSERT INTO {table} VALUES ({','.join('?' * len(values))})", values)
        # The last stock change of a removed household once had a higher number.
        db.execute("UPDATE sqlite_sequence SET seq = seq + 5")
        db.commit()
    assert not [name for name, rows in dump(path).items() if not rows], UNFILLED
    return path


def test_a_migration_keeps_every_row_of_every_table(command, filled, archives, later):
    before = shutil.copy(filled, filled.parent.parent / "before.sqlite")
    sequence = query(filled, "SELECT * FROM sqlite_sequence ORDER BY name")
    later()
    kept = moved(command, filled, archives)
    assert command.lines[:2] == [("version", str(NOW + 1)), ("from", str(NOW))]
    assert [name for name, _ in command.lines] == ["version", "from", "archive", "kept"]
    old, new = kept_rows(before, before), kept_rows(filled, before)
    for name in ("foods", "platform_version"):  # A starter food was added and one renamed.
        old.pop(name), new.pop(name)
    assert new == old
    foods = [{row[0]: row[1:] for row in query(path, "SELECT * FROM foods")} for path in (before, filled)]
    assert foods[1].keys() - foods[0].keys() == {"food:dragon-fruit"}
    assert {food for food in foods[0] if foods[0][food] != foods[1][food]} == {later_build.RENAMED[0]}
    assert query(filled, "SELECT * FROM sqlite_sequence ORDER BY name") == sequence
    assert query(filled, "PRAGMA foreign_key_check") == []
    assert query(filled, "SELECT DISTINCT note FROM join_codes") == [("none",)]
    assert kept_rows(kept, before) == kept_rows(before, before)


def test_a_migrated_file_restarts_and_restores(command, full, archives, tmp_path, later):
    source, tokens = full
    path = tmp_path / "platform.sqlite"
    shutil.copy(source, path)
    urls = ("/api/recipes", "/api/groceries", "/api/shopping", "/api/meals", "/api/planned-meals?from=2026-12-01&to=2026-12-31")

    def answers(tokens):
        with fixtures.installation(path) as instance:
            client = instance.client()
            return [client.get(url, headers={"Authorization": each}).json() for each in tokens for url in urls]

    before = answers(tokens)
    assert len(str(before)) > 5000
    later()
    moved(command, path, archives)
    migrated = dump(path)
    assert answers(tokens) == before and dump(path) == migrated
    restored = tmp_path / "restored.sqlite"
    assert command("restore", archive=saved(command, path, archives), to=restored) == 0
    assert command.out["version"] == str(NOW + 1)
    closed = [tuple("cancelled" if value == "open" else value for value in row) for row in migrated["join_codes"]]
    assert dump(restored) == {**migrated, "sessions": [], "join_codes": sorted(closed, key=repr)}
    database.open_database(restored).dispose()


def test_a_migration_and_a_restore_leave_no_deleted_text(command, home, archives, tmp_path, later, monkeypatch):
    """Not even in unused parts of the file, with a Python whose SQLite leaves it there."""
    connect = sqlite3.connect

    def leaves_it(*arguments, **options):
        connection = connect(*arguments, **options)
        connection.execute("PRAGMA secure_delete=OFF")
        return connection
    monkeypatch.setattr(sqlite3, "connect", leaves_it)
    secret = b"only once" * 1000  # Longer than a page.
    change(home, "INSERT INTO households VALUES (?)", secret.decode())
    (session,), = query(home, "SELECT token_hash FROM sessions")
    pages = home.read_bytes()
    assert pages.count(secret[:900]) and session.encode() in pages
    restored = tmp_path / "restored.sqlite"
    assert command("restore", archive=saved(command, home, archives), to=restored) == 0
    assert session.encode() not in restored.read_bytes()
    later()
    moved(command, home, archives)
    assert home.read_bytes().count(secret[:900]) == pages.count(secret[:900])


@pytest.mark.long
def test_fresh_and_migrated_files_are_equal(command, tmp_path, archives, later):
    old = make_old(tmp_path / "old.sqlite")
    later()
    moved(command, old, archives)
    fresh = tmp_path / "fresh.sqlite"
    for path in (old, fresh, old, fresh):
        database.open_database(path).dispose()
    objects = "SELECT type, name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name"
    assert query(old, objects) == query(fresh, objects)
    left = {name: set(rows) - set(dump(fresh)[name]) for name, rows in dump(old).items()}
    # A name that is gone from the list stays in files that had it.
    assert {name: [row[0] for row in rows] for name, rows in left.items() if rows} == {"food_aliases": ["alias:acv"]}


def test_a_new_starter_food_keeps_the_households_own(command, home, archives, later):
    with fixtures.installation(home) as instance:
        client = instance.login()
        own = fixtures.food(client, "Dragon fruit")
        Kitchen(instance, client=client).track(own["id"], "quantity")
        fixtures.stock(client, own["id"], "300", operation="own")
        recipe = fixtures.recipe(client, "salad", {"title": "Salad", "ingredients": [{
            "text": "100 g dragon fruit", "interpretation": {"requirements": [{"choices": [{
                "food": "Dragon fruit", "food_id": own["id"], "amount": {"value": "100", "unit": "g"}}]}]}}]})
        headers = dict(client.headers)

    def shown():
        with fixtures.installation(home) as instance:
            client = instance.client()
            client.headers.update(headers)
            return [client.get(url).json() for url in (
                f"/api/recipes/{recipe['id']}", f"/api/stock/history/{own['id']}",
                f"/api/recipes/{recipe['id']}/cooking-plan")]

    before = shown()
    later()
    moved(command, home, archives)
    assert query(home, "SELECT id, household_id IS NULL FROM foods WHERE normalized = 'dragon fruit' ORDER BY 2") == [
        (own["id"], 0), ("food:dragon-fruit", 1)]
    assert shown() == before


def test_two_versions_in_one_run(command, filled, archives, later):
    old = query(filled, "SELECT id, created_by, code_hash FROM join_codes ORDER BY rowid")
    later(2)
    moved(command, filled, archives)
    assert command.lines[:2] == [("version", str(NOW + 2)), ("from", str(NOW))]
    found = query(filled, "SELECT id, made_by, code_hash, remark FROM join_codes ORDER BY rowid")
    assert found == [(*row, "was none") for row in old] and old


def test_a_current_file_is_left_alone(command, tmp_path, home, archives, programs, later):
    before = listing(home.parent)
    programs.app(home)
    assert command("migrate", database=home, archives=archives) == 0
    assert command.lines == [("version", str(NOW))]
    assert listing(home.parent) == before and not archives.exists()


@pytest.mark.parametrize("problem, step", [
    ("would lose note", lambda move: move.rebuild("join_codes", {"remark": "''", "made_by": "''"})),
    ("has no value for the new made_by", lambda move: move.rebuild("join_codes", {"remark": "''"}, ("note",))),
    ("has no nota", lambda move: move.rebuild("join_codes", {"remark": "''", "made_by": "''"}, ("note", "nota"))),
    ("different table join_codes", lambda move: None),
])
def test_a_step_that_would_lose_or_guess_a_value_fails(command, home, archives, monkeypatch, later, problem, step):
    before = listing(home.parent)
    later(2)
    monkeypatch.setitem(migrations.STEPS, NOW + 2, step)
    assert command("migrate", database=home, archives=archives) == 1
    assert problem in command.problem and "was not changed" in command.problem
    assert listing(home.parent) == before


# --- Putting the result in place --------------------------------------------------

@pytest.mark.long
@pytest.mark.parametrize("part", ["1/4", "2/4", "3/4", "4/4"])
@pytest.mark.parametrize("how", ["kill", "failure"])
def test_a_break_at_any_step_keeps_the_original(home, tmp_path, how, part):
    """`later_build` breaks a migration at one point after another, checks the files and runs it again."""
    result = subprocess.run([sys.executable, "-m", "tests.later_build", "1", "break", how, part, home, tmp_path / "all"],
                            cwd=BACKEND, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    places, broken, completed = map(int, result.stdout.split()[-3:])
    # Of this quarter, most points stopped the run, and most of those before the new file was in place.
    assert places > 200 and broken > places // 5 and completed < broken // 2


@pytest.mark.parametrize("running", ["app", "worker"])
def test_migrate_refuses_a_running_app_or_worker(tmp_path, home, archives, programs, running):
    """The app has answered no request yet, so it has had no reason to open the file."""
    process = getattr(programs, running)(home)
    before = {name: each for name, each in listing(home.parent).items() if not name.endswith(".worker")}
    refused = programs.migrate(home, archives)
    assert refused.wait(timeout=60) == 3
    assert f"in use: {home}" in refused.log() and process.poll() is None
    assert {name: each for name, each in listing(home.parent).items() if not name.endswith(".worker")} == before
    assert not archives.exists()
    programs.stop(process)
    assert programs.migrate(home, archives).wait(timeout=60) == 0


def test_a_failed_backup_stops_the_migration(command, home, archives, monkeypatch, later):
    before = listing(home.parent)
    later()
    archives.write_text("a file")
    assert command("migrate", database=home, archives=archives) == 2
    archives.unlink()
    with monkeypatch.context() as patch:
        patch.setattr(backup, "_online_copy", lambda *_: (_ for _ in ()).throw(OSError("disk full")))
        assert command("migrate", database=home, archives=archives) == 1
    assert "disk full" in command.problem and listing(home.parent) == before
    # The backup is complete before the copy exists.
    advance = upgrade._advance

    def after_backup(copy, source, target):
        manifest, = archives.glob("*.manifest.json")
        assert backup.validate_backup_archive(manifest)["valid"]
        advance(copy, source, target)

    monkeypatch.setattr(upgrade, "_advance", after_backup)
    moved(command, home, archives)


def test_the_app_and_worker_name_the_command_for_an_older_file(home, archives, programs):
    before = listing(home.parent)
    app = programs.start(home, "uvicorn", "platform_app.main:from_environment", "--factory", "--port", "0", ahead=1)
    worker = programs.start(home, "platform_app.worker", "--child", ahead=1)
    assert app.wait(timeout=60) != 0 and worker.wait(timeout=60) == 4
    for process in (app, worker):
        assert f"has version {NOW}, and this build needs version {NOW + 1}" in process.log()
        assert f"platform_app.admin migrate --database {home}" in process.log()
    assert listing(home.parent) == before


def test_this_build_refuses_a_newer_file_unchanged(command, tmp_path, home, archives, programs):
    assert programs.migrate(home, archives).wait(timeout=60) == 0
    newer = tmp_path / "newer"
    assert programs.start(home, "platform_app.admin", "backup", "--database", home, "--archives", newer,
                          ahead=1).wait(timeout=60) == 0
    archive, = newer.glob("*.manifest.json")
    before = listing(tmp_path)
    with pytest.raises(database.IncompatibleDatabase):
        database.open_database(home)
    assert command("migrate", database=home, archives=archives) == 4
    assert command("backup", database=home, archives=archives) == 4
    assert command("reset-password", database=home, username="alice", typed=SECRET) == 4
    assert command("verify", archive=archive) == 4
    assert command("restore", archive=archive, to=tmp_path / "new.sqlite") == 4
    # It is not damaged. This build cannot tell.
    assert command("status", archives=newer, max_age_hours=30) == 5
    assert not command.out and str(archive) in command.problem
    after = {name: each for name, each in listing(tmp_path).items() if not name.startswith("program-")}
    assert after == {name: each for name, each in before.items() if not name.startswith("program-")}


def test_an_older_known_version_is_backed_up_and_restored(command, tmp_path, home, archives, later):
    before = saved(command, home, archives)
    later()
    after = saved(command, home, archives)
    assert command.out["version"] == str(NOW)
    for archive in (before, after):
        assert command("verify", archive=archive) == 0 and command.out["version"] == str(NOW)
    assert command("status", archives=archives, max_age_hours=1) == 0
    assert command.out["archive"] == str(after) and command.out["version"] == str(NOW)
    restored = tmp_path / "restored.sqlite"
    assert command("restore", archive=before, to=restored) == 0
    assert command.out["version"] == str(NOW) and dump(restored) == {**dump(home), "sessions": []}
    moved(command, restored, archives)
    database.open_database(restored).dispose()


def paused(programs, home, archives, tmp_path, where):
    """A migration that waits at one place, and what lets it go on."""
    folder = tmp_path / where
    folder.mkdir()
    process = programs.migrate(home, archives, **{f"LATER_BUILD_PAUSE_{where.upper()}": str(folder)})
    until((folder / "waiting").exists, process.log)
    return process, (folder / "go").touch


@pytest.mark.parametrize("end", ["keeps running", "is killed"])
def test_an_app_that_starts_during_a_migration_loses_nothing(home, archives, programs, tmp_path, end):
    migration, go_on = paused(programs, home, archives, tmp_path, "step")
    app = programs.app(home)
    fixtures.recipe(token(app.client), "meanwhile", {"title": "Stew"})
    if end == "is killed":
        os.kill(app.pid, signal.SIGKILL)
        app.wait()
    go_on()
    assert migration.wait(timeout=60) == 3, migration.log()
    assert query(home, "SELECT count(*) FROM recipes") == [(2,)]
    assert not list(home.parent.glob("*migrating*")) and not list(home.parent.glob("*.version-*"))
    if end == "keeps running":
        assert app.client.get("/api/recipes").status_code == 200
        programs.stop(app)
    again = programs.migrate(home, archives)
    assert again.wait(timeout=60) == 0, again.log()
    assert query(home, "SELECT count(*) FROM recipes") == [(2,)]


def test_an_app_that_starts_during_the_swap_serves_nothing(home, archives, programs, tmp_path):
    """It opened the old file by name just before that name meant the new one."""
    migration, go_on = paused(programs, home, archives, tmp_path, "swap")
    app = programs.start(home, "uvicorn", "platform_app.main:from_environment", "--factory", "--port", "0")
    until(lambda: waits_to_open(app.pid), app.log)
    go_on()
    assert migration.wait(timeout=60) == 0, migration.log()
    assert app.wait(timeout=60) != 0
    assert "was replaced during the start" in app.log() or "incompatible database" in app.log()
    assert query(home, "SELECT count(*) FROM sessions") == [(1,)]


def waits_to_open(pid):
    """Linux holds back whoever opens a file under a lease, and says where in the kernel each process waits."""
    return any("lease" in task.read_text() for task in Path(f"/proc/{pid}/task").glob("*/wchan"))


def test_a_file_replaced_during_the_start_is_refused(tmp_path, home, monkeypatch):
    copy = shutil.copy(home, tmp_path / "copy.sqlite")
    opened = database._open_as

    def replaced(path, version):
        found = opened(path, version)
        os.replace(copy, home)
        return found

    monkeypatch.setattr(database, "_open_as", replaced)
    with pytest.raises(RuntimeError, match="was replaced during the start"):
        database.open_database(home)


def test_one_migration_runs_at_a_time(command, home, archives, programs, tmp_path, later):
    first, go_on = paused(programs, home, archives, tmp_path, "step")
    before = listing(home.parent)
    later()
    assert command("migrate", database=home, archives=archives) == 3
    assert listing(home.parent) == before
    go_on()
    assert first.wait(timeout=60) == 0, first.log()


SMALL = "UPDATE foods SET name = 'Lost' WHERE id = 'food:tap-water'"


@pytest.mark.parametrize("statement", [REWRITE, GROW, SMALL], ids=["rewrite", "growth", "nothing written yet"])
def test_an_interrupted_write_is_settled_before_the_backup(command, tmp_path, archives, later, statement):
    path = make_old(tmp_path / "platform.sqlite")
    fill(path)
    before = dump(path)["households"]
    crash(path, statement)
    # A journal without its header has nothing to undo, so SQLite leaves it there when it reads.
    assert (statement == SMALL) == path.with_name(path.name + "-journal").read_bytes().startswith(b"\0")
    later()
    kept = moved(command, path, archives)
    assert dump(path)["households"] == dump(kept)["households"] == before
    assert not schema.side_files(path)


def leave_write_ahead(path):
    """A row that a killed process committed to the write-ahead file only."""
    subprocess.run([sys.executable, "-c", """if True:
        import os, signal, sqlite3, sys
        db = sqlite3.connect(sys.argv[1], isolation_level=None)
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("INSERT INTO households VALUES ('last commit')")
        os.kill(os.getpid(), signal.SIGKILL)""", str(path)])
    assert path.with_name(path.name + "-wal").stat().st_size


def test_leftover_journals_are_never_applied(command, tmp_path, home, archives, later):
    """Each leftover is a real one of another file, so SQLite would roll it into the new one."""
    other = make_old(tmp_path / "other.sqlite")
    fill(other)
    crash(other, REWRITE)
    journal = other.with_name(other.name + "-journal")
    archive, target = saved(command, home, archives), tmp_path / "new" / "platform.sqlite"
    target.parent.mkdir()
    for suffix in ("-journal", "-wal"):
        beside = target.with_name(target.name + suffix)
        shutil.copy(journal, beside)
        before = listing(tmp_path)
        assert command("restore", archive=archive, to=target) == 2
        assert str(beside) in command.problem
        with pytest.raises(RuntimeError, match=re.escape(beside.name)):
            database.open_database(target)
        assert listing(tmp_path) == before
        beside.unlink()
    # Beside the unfinished copies of a restore and a migration that were killed.
    shutil.copy(journal, target.parent / ".platform.sqlite.tmp-journal")
    assert command("restore", archive=archive, to=target) == 0
    assert dump(target) == {**dump(home), "sessions": []}
    assert [file.name for file in target.parent.iterdir()] == ["platform.sqlite"]
    recipes = dump(home)["recipes"]
    leave_write_ahead(home)
    shutil.copy(journal, home.parent / ".platform.sqlite.migrating-journal")
    later()
    kept = moved(command, home, archives)
    assert {file.name for file in home.parent.iterdir()} == {home.name, kept.name}
    assert ("last commit",) in dump(home)["households"] and dump(home)["recipes"] == recipes


def test_a_moved_file_keeps_its_owner(command, home, archives, later, monkeypatch):
    """Root may run the command for the person whose database it is."""
    others = [group for group in os.getgroups() if group != home.stat().st_gid]
    if not others:
        pytest.skip("This user has one group, so no other owner can be set")
    os.chown(home, -1, others[0])
    later()
    moved(command, home, archives)
    assert home.stat().st_gid == others[0]


def test_the_kept_original_is_the_file_from_before(command, home, archives, later, monkeypatch):
    home.chmod(0o640)
    content, before = home.read_bytes(), dump(home)
    with monkeypatch.context() as patch:
        later_build.install(1, patch.setattr)
        kept = moved(command, home, archives)
    assert kept.parent == home.parent and kept.read_bytes() == content
    assert home.stat().st_mode & 0o777 == 0o640
    # The build from before opens it again.
    with fixtures.installation(kept) as instance:
        assert len(instance.login().get("/api/recipes").json()["recipes"]) == 1
    assert {**dump(kept), "sessions": []} == {**before, "sessions": []}


# --- Builds -----------------------------------------------------------------------

def test_an_archive_names_its_build(command, tmp_path, home, archives, monkeypatch):
    commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=BACKEND, capture_output=True, text=True, check=True)
    archive = saved(command, home, archives)
    assert command.out["build"].removesuffix("-dirty") == commit.stdout.strip()
    assert json.loads(archive.read_text())["build"] == command.out["build"]
    # A release says so itself, also when it lies in a checkout.
    monkeypatch.setattr(build, "BACKEND", tmp_path)
    (tmp_path / "BUILD").write_text("4f8c74e3\n")
    released = saved(command, home, archives)
    assert command.out["build"] == "4f8c74e3"
    assert command("verify", archive=released) == 0 and command.out["build"] == "4f8c74e3"
    content = json.loads(archive.read_text())
    del content["build"]
    archive.write_text(json.dumps(content))
    assert command("verify", archive=archive) == 0 and command.out["build"] == "not recorded"


@pytest.mark.parametrize("text", [None, "", "one\ntwo"])
def test_a_backup_without_a_known_build_is_refused(command, tmp_path, home, archives, monkeypatch, text):
    monkeypatch.setattr(build, "BACKEND", tmp_path)
    if text is not None:
        (tmp_path / "BUILD").write_text(text)
    assert command("backup", database=home, archives=archives) == 1
    assert str(tmp_path / "BUILD") in command.problem and not archives.exists()


# --- The guide --------------------------------------------------------------------

# One test for every exit code that the guide gives a command.
CODES = {
    ("backup", 0): test_backup_beside_a_running_app_and_worker,
    ("backup", 1): test_a_backup_without_a_known_build_is_refused,
    ("backup", 2): test_a_missing_file_is_not_created,
    ("backup", 3): test_a_backup_waits_for_no_long_save,
    ("backup", 4): test_an_unusable_file_is_refused_unchanged,
    ("verify", 0): test_verify_names_the_damage,
    ("verify", 1): test_verify_names_the_damage,
    ("verify", 2): test_a_missing_file_is_not_created,
    ("verify", 4): test_this_build_refuses_a_newer_file_unchanged,
    ("status", 0): test_status_reports_the_newest_good_archive,
    ("status", 2): test_status_needs_a_usable_limit,
    ("status", 5): test_status_reports_the_newest_good_archive,
    ("restore", 0): test_restore_needs_an_unused_path_and_signs_out,
    ("restore", 1): test_verify_names_the_damage,
    ("restore", 2): test_restore_needs_an_unused_path_and_signs_out,
    ("restore", 3): test_one_backup_writes_to_a_folder_at_a_time,
    ("restore", 4): test_this_build_refuses_a_newer_file_unchanged,
    ("reset-password", 0): test_a_reset_changes_only_that_person,
    ("reset-password", 1): test_a_failed_reset_keeps_password_and_sessions,
    ("reset-password", 2): test_a_refused_reset_changes_nothing,
    ("reset-password", 3): test_a_reset_waits_for_a_save_and_then_gives_up,
    ("reset-password", 4): test_an_unusable_file_is_refused_unchanged,
    ("migrate", 0): test_a_migration_keeps_every_row_of_every_table,
    ("migrate", 1): test_a_step_that_would_lose_or_guess_a_value_fails,
    ("migrate", 2): test_a_missing_file_is_not_created,
    ("migrate", 3): test_migrate_refuses_a_running_app_or_worker,
    ("migrate", 4): test_an_unusable_file_is_refused_unchanged,
    ("cooking", 0): test_what_an_update_at_night_asks,
    ("cooking", 1): test_what_an_update_at_night_asks,
    ("cooking", 3): test_whether_somebody_cooks_waits_for_a_locked_file,
    ("cooking", 2): test_a_missing_file_is_not_created,
    ("cooking", 4): test_an_unusable_file_is_refused_unchanged,
    ("readings", 0): test_what_an_update_at_night_asks,
    ("readings", 1): test_what_an_update_at_night_asks,
    ("readings", 2): test_a_missing_file_is_not_created,
    ("readings", 4): test_an_unusable_file_is_refused_unchanged,
}


def table(text, heading):
    """The rows of the first table after a heading."""
    lines = text[text.index(heading):].splitlines()
    start = next(number for number, line in enumerate(lines) if line.startswith("| --- "))
    found = []
    for line in lines[start + 1:]:
        if not line.startswith("|"):
            break
        found.append([cell.strip() for cell in line.strip("|").split(" | ")])
    return found


@pytest.mark.docs
def test_the_guide_lists_every_tested_command_and_code():
    guide = (DOCS / "install.md").read_text()
    commands = {row[0].strip("`"): set(re.findall(r"--[a-z-]+", row[1])) for row in table(guide, "## Operator commands")}
    assert commands == {name: {f"--{option}" for option in given} for name, given in COMPLETE.items()}
    assert commands == {name: {f"--{option}" for option in options} for name, (_, _, options) in admin.COMMANDS.items()}
    codes = {(name, int(row[0])) for row in table(guide, "### Exit codes")
             for name in (COMPLETE if row[2] == "all" else re.findall(r"`([a-z-]+)`", row[2]))}
    assert codes == CODES.keys()
