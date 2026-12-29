"""Changes which pair is in use: install, update, rollback, restore and migrate.

Everything is prepared on a copy, while the pair in use stays as it is. One write of `current.json` then switches.
"""
from contextlib import contextmanager, suppress
import errno
import json
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import tempfile
import time

from platform_deploy import app, compare, nights, processes, proxy
from platform_deploy.installation import Installation, holder, new_name, now, prepare, read_json, sync_folder
from platform_deploy.keeper import BACKUP_SECONDS
from platform_deploy.leftover import describe, recorded_since
from platform_deploy.problems import (
    DONE, FAILED, IN_USE, NO_WAY_BACK, OTHER_VERSION, UNUSABLE, NotNow, Problem, Unfit)
from platform_deploy.releases import BACKUPS, admin, build, commit_of, ignore_signals, python, say, task
from platform_deploy.takeover import refuse_unready

ANSWER_SECONDS = 120
HOPELESS = 4  # Starts that failed in a row.
NO_ROOM = {errno.ENOSPC, errno.EDQUOT, errno.EFBIG}


# --- Commands -----------------------------------------------------------------------

def install(settings, checkout, commit):
    installation = Installation(settings)
    if (installation.home / "current.json").exists():
        raise Problem(f"{installation.home} has an installation. Use update", UNUSABLE)
    commit = commit_of(checkout, commit)
    prepare(installation)
    with installation.lock() as hold:
        build(installation, hold, checkout, commit)
        pair = {"release": commit, "database": new_name(), "version": None, "since": now(), "baseline": None}
        with _workspace(installation) as folder:
            say("creating the database")
            _create(installation, hold, commit, folder / "new.sqlite")
            app.try_out(installation, hold, {**pair, "database": _within(installation, folder / "new.sqlite")})
            pair["version"] = _back_up(installation, hold, commit, folder / "new.sqlite")["version"]
            _place(folder / "new.sqlite", installation.database(pair))
        say("putting it in use")
        _launch_from(installation, commit)
        installation.save({"pairs": [pair]})
    return _shown(installation, pair)


def update(installation, checkout, commit, night=None):
    """A `night` is asked before the build and before the stop. Its release must read the same as the one before, and
    may change the version of the database only if whoever asked for it was told."""
    record, commit = installation.record(), commit_of(checkout, commit)
    current = record["pairs"][-1]
    if current["release"] == commit:
        say("this release is in use already")
        return _shown(installation, current)
    with installation.lock() as hold, _way_back(installation, hold):
        record = installation.record()  # Read again, now that nobody else changes it.
        current = record["pairs"][-1]
        if night:
            night.before_build()
        build(installation, hold, checkout, commit)
        refuse_unready(installation, commit)
        _let_backup_finish(installation)
        if night:
            night.before_stop()
        stop_programs(installation)
        say("backing up")
        archive = _back_up(installation, hold, current["release"], installation.database(current))["archive"]
        with _workspace(installation) as folder:
            pair = _prepare_pair(installation, hold, commit, current, archive, folder, night)
        if "before" not in record:  # It was confirmed, so no rollback from it stands.
            nights.allow(installation, current["release"])
        if night:
            pair["by_hand"] = nights.by_hand(current)
        # Only `rollback` comes back to it, and then by hand. A way back by itself takes the record from before.
        left = {**current, "by_hand": secrets.token_hex(8)}
        _switch(installation, hold, record, {"pairs": [*record["pairs"][:-1], left, pair], **({"compared": True} if night else {})})
    return [*_shown(installation, pair), ("archive", archive)]


def rollback(installation, leave_records, ask):
    record = installation.record()
    if len(record["pairs"]) < 2:
        raise Problem("there is no earlier release to go back to", UNUSABLE)
    with installation.lock() as hold:
        record = installation.record()
        *earlier, target, current = record["pairs"]
        refuse_unready(installation, target["release"])
        loses = target["version"] != current["version"]
        counted = None
        if loses:
            counted = _agree(installation, current, target, None, leave_records, ask)
        with _way_back(installation, hold):
            if not loses:  # Otherwise it can go back without a backup.
                _let_backup_finish(installation)
            stop_programs(installation)
            if loses:  # Someone can have saved something while the question stood there.
                _agree(installation, current, target, counted, leave_records, ask)
                pair = target
            else:
                pair = {**target, "database": current["database"]}
            say("backing up")
            # The earlier release can do it when it reads this version, and the later one may be what is broken.
            _back_up(installation, hold, (current if loses else target)["release"], installation.database(current),
                     needed=not loses)
            say("trying the earlier release")
            with _workspace(installation) as folder:
                copy = folder / "copy.sqlite"
                shutil.copyfile(installation.database(pair), copy)
                app.try_out(installation, hold, {**pair, "database": _within(installation, copy)})
            # Before the switch, so that nothing after it can lose this. While the release stays in use it does no harm.
            nights.refuse(installation, current["release"], nights.LEFT)
            _switch(installation, hold, record, {"pairs": [*earlier, pair]})
    lines = _shown(installation, pair)
    return [*lines, ("left_behind", installation.database(current))] if loses else lines


def restore(installation, archive):
    if not archive.name.endswith(".manifest.json") or not archive.is_file():
        raise Problem(f"{archive} is not the .manifest.json file of a backup", UNUSABLE)
    with installation.lock() as hold:
        _refuse_running(installation)
        record = installation.record()
        current = record["pairs"][-1]
        release = current["release"]
        with _workspace(installation) as folder:
            restored = folder / "restored.sqlite"
            say("restoring")
            _run_admin(installation, hold, release, "restore", "--archive", archive, "--to", restored)
            version = _migrate(installation, hold, release, restored)["version"]
            pair = {**current, "database": new_name(), "version": version}
            say("trying it")
            app.try_out(installation, hold, {**pair, "database": _within(installation, restored)})
            _place(restored, installation.database(pair))
        say("putting it in use")
        installation.set_stopped(True)
        # A release that never answered stays unconfirmed, so the next start can still go back from it.
        unconfirmed = {name: record[name] for name in ("before", "compared", "proxied") if name in record}
        installation.save({"pairs": [*record["pairs"][:-1], pair], **unconfirmed})
    kept = installation.database(current)
    return [*_shown(installation, pair), ("kept", kept if kept.exists() else "nothing, the file was missing")]


def migrate(installation):
    """Move the database in use to the version of the release in use, if it is behind."""
    with installation.lock() as hold:
        _refuse_running(installation)
        record = installation.record()
        pair = record["pairs"][-1]
        say("migrating")
        lines = _migrate(installation, hold, pair["release"], installation.database(pair))
        pair["version"] = lines["version"]
        installation.save(record)
    return list(lines.items())


def settle(installation):
    """Confirm the last change once it answers, or go back from it."""
    with installation.lock() as hold:
        _settle(installation, hold)
    return _shown(installation, installation.pair())


# --- Steps ----------------------------------------------------------------------------

def _shown(installation, pair):
    lines = [("release", pair["release"]), ("database", installation.database(pair)), ("version", pair["version"])]
    return lines if installation.should_run() else [*lines, ("state", "stopped")]


@contextmanager
def _workspace(installation):
    folder = Path(tempfile.mkdtemp(prefix=".trial-", dir=installation.data))
    try:
        yield folder
    finally:
        shutil.rmtree(folder)


def _within(installation, path):
    return str(path.relative_to(installation.data))


def _was_cut_off(database):
    """Whether SQLite left something beside the file that it still has to apply. The file alone is then damaged."""
    for suffix in ("-journal", "-wal"):
        with suppress(FileNotFoundError), open(f"{database}{suffix}", "rb") as file:
            # A journal that starts with a zero has nothing to undo: that write never reached the file.
            if file.read(1) not in ((b"", b"\0") if suffix == "-journal" else (b"",)):
                return True
    return False


def _place(source, target):
    """Move a finished database out of the workspace, on disk before the switch names it."""
    if _was_cut_off(source):
        raise Problem("a write to the new database was cut off, so it was not put in use. Nothing was changed, and an "
                      "app that was stopped stays stopped. Run the same command again")
    with open(source, "rb") as file:
        os.fsync(file.fileno())
    os.rename(source, target)
    sync_folder(target.parent)


def _run_admin(installation, hold, release, command, *arguments):
    code, lines = admin(installation, release, command, *arguments, locks=hold.files)
    if code != DONE:
        raise Problem(f"{command} failed with {code}", code if code in (IN_USE, OTHER_VERSION) else FAILED)
    return lines


def _back_up(installation, hold, release, database, needed=True):
    try:
        return _run_admin(installation, hold, release, "backup", "--database", database,
                          "--archives", installation.archives)
    except Problem as exc:
        if needed:
            raise
        say(f"{exc}. The file itself stays where it is")
        return {}


def _migrate(installation, hold, release, database):
    return _run_admin(installation, hold, release, "migrate", "--database", database,
                      "--archives", installation.archives)


def _create(installation, hold, release, database):
    code = ("import pathlib, sys; from platform_app.database import open_database; "
            "open_database(pathlib.Path(sys.argv[1])).dispose()")
    folder = installation.releases / release
    task(installation, hold, [python(folder), "-c", code, database], folder / "backend")


def _snapshot(archive):
    """The database file of an archive."""
    manifest = Path(archive)
    return manifest.with_name(json.loads(manifest.read_text(encoding="utf-8"))["snapshot_file"])


def _prepare_pair(installation, hold, release, current, archive, folder, night=None):
    """A pair for the new release that has shown its page. A database of the same version stays the one it is."""
    copy, compared = folder / "copy.sqlite", bool(night)
    shutil.copyfile(_snapshot(archive), copy)
    copy.chmod(0o600)
    read = compare.known(installation, hold, current["release"], copy) if compared else {}
    say("migrating a copy")
    try:
        moved = _migrate(installation, hold, release, copy)
    except Problem as exc:
        if not (night and night.changes_database):
            raise
        _try_as_it_was(installation, hold, current, archive, copy)
        raise Unfit(f"it cannot move the database to its version: {exc}") from exc
    if night and not night.changes_database and "from" in moved:
        raise Unfit("it changes the version of the database, although its files did not say so")
    pair = {"release": release, "database": current["database"], "version": moved["version"], "since": now(),
            "baseline": None}
    say("trying the new release")
    trial = _within(installation, copy)
    try:
        app.try_out(installation, hold, {**pair, "database": trial})
    except Problem as exc:
        if not compared:
            raise
        _try_as_it_was(installation, hold, current, archive, copy)
        raise Unfit(str(exc)) from exc
    if compared and (wrong := compare.difference(read, compare.readings(installation, hold, release, copy))):
        raise Unfit(wrong)
    if "from" in moved:
        pair["database"] = new_name()
        pair["baseline"] = _back_up(installation, hold, release, copy)["archive"]
        _place(copy, installation.database(pair))
    return pair


def _try_as_it_was(installation, hold, current, archive, copy):
    """Try the release in use on the copy, as it was before anything moved it. If this fails too, the PC is at fault."""
    for path in (copy, *copy.parent.glob(f"{copy.name}?*")):
        path.unlink(missing_ok=True)
    shutil.copyfile(_snapshot(archive), copy)
    app.try_out(installation, hold, {**current, "database": _within(installation, copy)})


def _backs_up(installation):
    """Whether a backup runs. It takes the folder only once it has started, and one without `platform.sh` has no role."""
    return bool(processes.running(installation.home, *BACKUPS)) or holder(installation.archives) is not None


def _let_backup_finish(installation):
    """Wait before the app stops, because the backup of a change needs the folder. No daily one starts meanwhile."""
    if not _backs_up(installation):
        return
    say("letting a running backup finish")
    deadline = time.monotonic() + BACKUP_SECONDS
    while _backs_up(installation):
        if time.monotonic() > deadline:
            raise Problem("a backup is still running", IN_USE)
        time.sleep(0.2)


def stop_programs(installation):
    say("stopping the app and worker")
    processes.end(installation.home, ("app", "worker"))


def _refuse_running(installation):
    if processes.running(installation.home, "app", "worker"):
        raise Problem("the app or its worker is running. Run stop first", IN_USE)


def _launch_from(installation, release):
    """Let the installation's own command come from this release."""
    unfinished = installation.home / ".platform.sh.unfinished"
    unfinished.unlink(missing_ok=True)
    unfinished.symlink_to(Path("releases", release, "deploy", "platform.sh"))
    os.replace(unfinished, installation.launcher)
    sync_folder(installation.home)


def _agree(installation, current, target, counted, leave_records, ask):
    """Show what going back leaves behind, and go on only after a yes. Returns what was shown."""
    found = _recorded(installation, current)
    if found == counted:
        return found
    print(f"Going back to {target['release']} leaves behind what was recorded since {current['since']}:")
    print(found, flush=True)
    if not leave_records and not ask("Leave this behind? Type yes: "):
        raise Problem("nothing was changed. To go on, answer yes at a terminal or add --leave-records", UNUSABLE)
    return found


def _recorded(installation, pair, separator="\n"):
    try:
        return describe(recorded_since(installation.database(pair), _snapshot(pair["baseline"])), separator)
    except (OSError, ValueError, sqlite3.Error) as exc:  # Going back must work with a damaged file too.
        return f"unknown, because it cannot be read: {exc}"


# --- The switch and the way back --------------------------------------------------------

class _Settled(Problem):
    """The change was undone after the switch, or could not be."""


@contextmanager
def _way_back(installation, hold):
    """After a failure, start the pair from before again and see that it answers."""
    before = installation.record()
    try:
        yield
    except (_Settled, NotNow):
        raise
    except BaseException as exc:
        ignore_signals()
        reason = str(exc) or type(exc).__name__
        if installation.record() != before:
            _settle(installation, hold, reason)
            raise
        say(f"stopped: {reason}")
        if installation.should_run():
            say("starting the release from before")
            hold.lend()
            if problem := wait_for(installation, before["pairs"][-1]):
                raise Problem(f"{reason}. The release from before does not answer either: {problem}",
                              NO_WAY_BACK) from exc
        if isinstance(exc, Problem):
            raise
        raise Problem(f"{reason}. The release from before is in use") from exc


def _switch(installation, hold, before, record):
    ignore_signals()  # From here it is either confirmed or undone.
    say("switching")
    if proxy.has_certificates(installation):  # Then it has to hold with the new release too.
        record = {**record, "proxied": True}
    (installation.run / "supervisor.json").unlink(missing_ok=True)  # It can tell of an earlier try.
    installation.save({**record, "before": before})
    if installation.should_run():
        _settle(installation, hold)
    else:
        say("the installation is stopped. The next start confirms this change or goes back")


class _NobodysFault(str):
    """Why a change is undone that says nothing about the new release."""


def _settle(installation, hold, problem=None):
    """Confirm the pair in use once it answers. Go back while it does not, or at once from a known problem."""
    ignore_signals()
    undone, blamed = [], False
    try:
        while "before" in (record := installation.record()):
            pair = record["pairs"][-1]
            if not problem:
                if not installation.should_run():
                    return
                problem = _confirm(installation, hold, record)
                if not problem:
                    break
                if not installation.should_run():
                    return  # It was ended meanwhile. The next start looks at it again.
            say(f"release {pair['release']} does not work: {problem}")
            hold.take()
            stop_programs(installation)
            before = record["before"]
            # Noted first, or a kill could leave a commit that the next night takes again.
            if "compared" in record and not isinstance(problem, _NobodysFault) and nights.has_room(installation):
                blamed = True
                with suppress(OSError, Problem):  # The way back matters more than this note.
                    nights.refuse(installation, pair["release"], problem, open=True)
            undone.append(f"release {pair['release']} did not work: {problem}{_left(installation, pair, before)}")
            say("going back")
            installation.save({**before, "note": f"{now()} went back, because {'; '.join(undone)}"})
            _launch_from(installation, before["pairs"][-1]["release"])
            problem = None
        if undone and installation.should_run():
            hold.lend()
            problem = wait_for(installation, installation.pair())
            if blamed and installation.should_run():  # If neither answers, the new one is not at fault.
                with suppress(OSError, Problem):  # The next night judges it then.
                    nights.judge(installation, answers=not problem)
    except (OSError, RuntimeError) as exc:
        problem = str(exc)
    if problem:
        raise _Settled(f"{'; '.join(undone) or 'the change was not finished'}. The way back failed too: {problem}",
                       NO_WAY_BACK)
    if undone:
        raise _Settled(f"{'; '.join(undone)}. The release from before is in use")


def _confirm(installation, hold, record):
    """Confirm the pair in use once it answers. Returns what went wrong, or None."""
    pair = record["pairs"][-1]
    try:
        say("waiting for it to answer")
        hold.lend()
        if problem := wait_for(installation, pair):
            return problem
        # The release before cannot read another version. It read the same from the copy that this one goes on with.
        same_version = pair["version"] == record["before"]["pairs"][-1]["version"]
        if "compared" in record and same_version and (problem := _reads_wrongly(installation, hold, record)):
            return problem
        if "proxied" in record and (problem := proxy.wait_until_it_answers(installation, pair["release"])):
            return problem
        say("confirming")
        _launch_from(installation, pair["release"])
        installation.save({"pairs": record["pairs"]})
    except (OSError, RuntimeError, sqlite3.Error) as exc:
        if isinstance(exc, OSError) and exc.errno in NO_ROOM:  # Going back needs room too, and stops an app that answers.
            raise _Settled(f"release {pair['release']} answers, but the disk has no room to confirm it: {exc}. It stays "
                           "in use, and `run` tries again each minute", NO_WAY_BACK) from exc
        return str(exc)
    return None


def _reads_wrongly(installation, hold, record):
    """What the pair in use reads wrongly, or None. Both releases read one copy, so what is saved meanwhile is no difference."""
    say("comparing what it reads with the release before")
    pair = record["pairs"][-1]
    try:
        with _workspace(installation) as folder:
            copy = folder / "read.sqlite"
            compare.snapshot(installation.database(pair), copy)
            read = compare.readings(installation, hold, record["before"]["pairs"][-1]["release"], copy)
            if not read:
                return "the release before cannot read what is recorded since"
            return compare.difference(read, compare.readings(installation, hold, pair["release"], copy))
    except (OSError, RuntimeError, sqlite3.Error) as exc:
        return _NobodysFault(f"what it reads could not be compared: {exc}")


def _left(installation, pair, before):
    """What was recorded in the newer database that is no longer in use."""
    if pair["database"] == before["pairs"][-1]["database"]:
        return ""
    kept = f". Its database {installation.database(pair)} is kept"
    if not pair["baseline"]:  # It was restored from a backup.
        return kept
    return f"{kept}. Recorded in it: {_recorded(installation, pair, ', ')}"


def wait_for(installation, pair):
    """Give the supervisor time to start this pair. Returns why it does not answer, or None."""
    since = time.time()
    deadline = time.monotonic() + ANSWER_SECONDS
    while True:
        _, problem = app.health(installation, pair, installation.settings.port)
        if not problem and installation.settings.sends:
            problem = (why := app.worker_problem(installation, pair, since)) and f"worker: {why}"
        if not problem:
            return None
        if time.monotonic() > deadline or _is_hopeless(installation, pair) or not installation.should_run():
            return _told_reason(installation, pair) or problem
        time.sleep(0.2)


def _told(installation, pair, name):
    told = read_json(installation.run / name) or {}
    return told if told.get("release") == pair["release"] else {}


def _is_hopeless(installation, pair):
    if app.obstacle(installation, pair):
        return True
    told = _told(installation, pair, "supervisor.json")
    counts = [_told(installation, pair, "keeper.json").get("failures", 0),
              *(told.get(name, {}).get("failures", 0) for name in ("app", "worker"))]
    return max(counts) >= HOPELESS


def _told_reason(installation, pair):
    if _told(installation, pair, "keeper.json").get("failures"):
        return "its supervisor does not start"
    told = _told(installation, pair, "supervisor.json")
    return next((f"{name}: {told[name]['reason']}" for name in ("app", "worker")
                 if told and told[name]["reason"]), None)
