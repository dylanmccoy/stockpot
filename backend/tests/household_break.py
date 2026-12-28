"""Runs one command and breaks off at one of its steps, by a kill or by a failure. Started in a release's `backend`.

    python3 household_break.py <list|kill|fail|cut> <number> <operator file> <command> …

The steps are what it tells the operator, and each time before it puts a file in place. Nothing else changes which pair
is in use, so a kill anywhere leaves the same files as a kill at one of them.

`cut` runs the whole command, and the app of the trial is killed in the middle of a write to its database.
"""
import os
import signal
import subprocess
import sys

sys.path.insert(0, os.getcwd())

from platform_deploy import __main__, app, change, nightly, releases

how, wanted, *arguments = sys.argv[1:]
seen = []


def step(name):
    seen.append(name)
    if how in ("kill", "fail") and len(seen) == int(wanted):
        print(f"breaking at {name}", file=sys.stderr, flush=True)
        if how == "kill":
            os.kill(os.getpid(), signal.SIGKILL)
        raise OSError("injected failure")


def around(module, name):
    original = getattr(module, name)

    def wrapped(source, target, *rest, **options):
        place = os.path.basename(str(target)).split("-")[0]
        step(f"placing {place}")
        return original(source, target, *rest, **options)
    setattr(module, name, wrapped)


def saying(text, original=releases.say):
    original(text)
    if text != "letting a running backup finish":  # Only now and then, so it has no number.
        step(text.split(" ")[0])


CUT_OFF = """if True:
    import os, signal, sqlite3, sys
    db = sqlite3.connect(sys.argv[1], isolation_level=None)
    db.execute("PRAGMA cache_size=1")
    db.execute("BEGIN IMMEDIATE")
    db.executemany("INSERT INTO households VALUES (?)", ((f"{n:060}",) for n in range(20000)))
    os.kill(os.getpid(), signal.SIGKILL)"""


def cut_off(installation, hold, pair, original=app.try_out):
    original(installation, hold, pair)
    database = installation.database(pair)
    subprocess.run([sys.executable, "-c", CUT_OFF, str(database)])
    assert database.with_name(database.name + "-journal").read_bytes()[:1] == b"\xd9", "SQLite has nothing to undo"


if how == "cut":
    app.try_out = cut_off
releases.say = change.say = nightly.say = saying
around(os, "replace")
around(os, "rename")
code = __main__.main(arguments)
if how == "list":
    print("\n".join(seen))
raise SystemExit(code)
