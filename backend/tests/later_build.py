"""Builds that come after this one, with a changed schema and the steps that lead to it.

`install(number)` turns the current process into such a build. As a program it runs one module of it, or tries
a kill or failure at every point of a migration:

    python -m tests.later_build 2 platform_app.admin migrate --database …
    python -m tests.later_build 2 break kill 1/4 <database> <folder>
"""
from contextlib import closing
import hashlib
import os
from pathlib import Path
import runpy
import shutil
import signal
import sqlite3
import sys
import time

from platform_app import database, migrations, schema, upgrade
from platform_app.migrations import Version
from platform_app.schema import Feature

FIRST = migrations.versions()[0]
NOTE = "note TEXT NOT NULL DEFAULT 'none'"
RENAMED = ("food:garlic", "Garlic", "Garlic bulb")


def _second():
    """Every table gets other SQL text, `join_codes` a column. A table, index, trigger and food are new."""
    def changed(sql):
        if sql.startswith("CREATE TABLE join_codes ("):
            sql = sql.replace("(", f"({NOTE},", 1)
        if sql.startswith("CREATE TABLE "):
            return sql[:sql.rindex(")")] + "/* 2 */" + sql[sql.rindex(")"):]
        return sql.replace("Cook records are immutable", "A cook record never changes")

    def seeded(seed):
        sql, values = seed
        if values[0] == RENAMED[0]:
            values = tuple({RENAMED[1]: RENAMED[2], RENAMED[1].lower(): RENAMED[2].lower()}.get(v, v) for v in values)
        return sql, values

    feature, = FIRST.features
    ddl = tuple(changed(sql) for sql in feature.ddl if "INDEX owned_jobs_due" not in sql)
    seeds = tuple(seeded(seed) for seed in feature.seeds if seed[1][0] != "alias:acv")
    return Feature(
        (*ddl, "CREATE INDEX owned_jobs_due ON owned_jobs(next_due)",
         "CREATE TABLE test_notes (id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL REFERENCES households(id))",
         "CREATE TRIGGER fixed_note BEFORE UPDATE ON test_notes BEGIN SELECT RAISE(ABORT,'fixed'); END"),
        (*seeds, ("INSERT INTO foods(id,name,normalized,form,category_id,state) VALUES (?,?,?,?,?,?)",
                  ("food:dragon-fruit", "Dragon fruit", "dragon fruit", "", "category:produce", "curated"))))


def _third():
    second = _second()
    return Feature(tuple(sql.replace(NOTE, "remark TEXT NOT NULL, made_by TEXT NOT NULL") for sql in second.ddl),
                   second.seeds)


def _to_second(move):
    for name in schema.definitions(FIRST.features):
        kind, table = name.split(" ", 1)
        if kind == "table" and table != "platform_version":
            move.rebuild(table)
    _pause("step")


def _to_third(move):
    move.rebuild("join_codes", {"remark": "'was ' || note", "made_by": "created_by"}, removed=("note",))


def _pause(where):
    """Wait here until the test says go, if it asked for that."""
    folder = os.environ.get("LATER_BUILD_PAUSE_" + where.upper())
    if folder:
        Path(folder, "waiting").touch()
        while not Path(folder, "go").exists():
            time.sleep(0.02)


def install(number, patch=setattr):
    """Make this process the build of version 2 or 3."""
    features = [(feature,) for feature in (_second(), _third())]
    made = [Version(place, schema.identity_of(each), each) for place, each in enumerate(features, 2)]
    patch(database, "FEATURES", features[number - 2])
    patch(migrations, "versions", lambda: (FIRST, *made)[:number])
    patch(migrations, "STEPS", dict([(2, _to_second), (3, _to_third)][:number - 1]))


# --- Killing and failing at every point ----------------------------------------

PACKAGE = str(Path(database.__file__).parent)


def watch(at):
    """Call `at` before and after every call to the system or SQLite, once for each place in the package.

    Nothing else changes a file, so a kill anywhere between two of these leaves the same files as one of them.
    """
    seen = set()

    def profile(frame, event, function):
        if event not in ("c_call", "c_return"):
            return
        owner = getattr(function, "__self__", None)
        if function.__module__ not in ("posix", "fcntl") and not isinstance(owner, (sqlite3.Connection, sqlite3.Cursor)):
            return
        while frame and not frame.f_code.co_filename.startswith(PACKAGE):
            frame = frame.f_back
        if frame:
            place = (Path(frame.f_code.co_filename).name, frame.f_lineno, event, function.__name__)
            if place not in seen:
                seen.add(place)
                at(place)
    sys.setprofile(profile)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def rows(path):
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as db:
        names = [name for name, in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")]
        return {name: sorted(map(repr, db.execute(f'SELECT * FROM "{name}"'))) for name in names}


def break_everywhere(how, part, source, folder):
    index, count = map(int, part.split("/"))
    folder.mkdir()
    before, places = digest(source), []
    whole = folder / "whole"
    whole.mkdir()
    shutil.copy(source, whole / "db.sqlite")
    watch(places.append)
    upgrade.migrate(whole / "db.sqlite", whole / "archives")
    sys.setprofile(None)
    expected = rows(whole / "db.sqlite")
    reached = moved = 0
    for number, place in list(enumerate(places))[index - 1::count]:
        one = folder / str(number)
        one.mkdir()
        path = one / "db.sqlite"
        shutil.copy(source, path)
        child = os.fork()
        if not child:
            def stop(here, place=place):
                if here == place:
                    if how == "kill":
                        os.kill(os.getpid(), signal.SIGKILL)
                    raise OSError("injected failure")
            watch(stop)
            try:
                upgrade.migrate(path, one / "archives")
            except BaseException:
                os._exit(1)
            os._exit(0)
        _, status = os.waitpid(child, 0)
        reached += status != 0
        check(place, path, before, expected)
        moved += path.stat().st_nlink == 1 and digest(path) != before
        upgrade.migrate(path, one / "archives")
        assert rows(path) == expected, place
        kept = list(one.glob("db.sqlite.version-1-*"))
        assert [digest(file) for file in kept] == [before], place
        assert {file.name for file in one.iterdir()} == {"db.sqlite", kept[0].name, "archives"}, place
        archives = {file.name for file in (one / "archives").iterdir()}
        manifests = {name for name in archives if name.endswith(".manifest.json")}
        assert archives - manifests == {name.replace(".manifest.json", ".sqlite") for name in manifests}, place
        shutil.rmtree(one)
    print(len(places), reached, moved)


def check(place, path, before, expected):
    """Straight after the break: the file is the original, or the complete result with the original beside it."""
    if digest(path) == before:
        with closing(schema.open_read_only(path, FIRST.features)):
            return
    connection, version = database.open_known(path)
    connection.close()
    assert version.number == 2 and rows(path) == expected, place
    kept, = path.parent.glob("db.sqlite.version-1-*")
    assert digest(kept) == before, place


def main():
    number, module, *arguments = sys.argv[1:]
    if number != "1":
        install(int(number))
    link = os.link

    def pausing(source, target):
        if ".version-" in str(target):
            _pause("swap")
        link(source, target)
    os.link = pausing
    if module == "break":
        how, part, source, folder = arguments
        break_everywhere(how, part, Path(source), Path(folder))
    else:
        sys.argv = [module, *arguments]
        runpy.run_module(module, run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    main()
