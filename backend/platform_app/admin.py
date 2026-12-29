"""Commands for whoever runs the installation: `python -m platform_app.admin <command>`.

They keep and recover the database file. Each names its paths in full, because a default could reach another
database. Results are `name: value` lines on stdout and problems are on stderr. Scripts read both and the exit
codes below, so docs/platform/install.md lists them and a test compares it with this file.
"""
import argparse
from contextlib import closing
from datetime import datetime, timedelta, timezone
import getpass
import math
from pathlib import Path
import sqlite3
import sys
import traceback
from typing import Annotated
import warnings

from pydantic import TypeAdapter, ValidationError
from sqlalchemy.exc import DBAPIError

from platform_app import accounts, backup, migrations, upgrade
from platform_app.database import IncompatibleDatabase, is_busy, is_other_version, open_database, open_known
from platform_app.schema import SchemaError

DONE, FAILED, UNUSABLE, IN_USE, OTHER_VERSION, TOO_OLD = range(6)


class Refused(Exception):
    """An argument or password that cannot be used."""


class _Parser(argparse.ArgumentParser):
    def __init__(self, **options):
        super().__init__(allow_abbrev=False, **options)

    def error(self, message):
        # The arguments it did not expect can hold a password, so they are not repeated.
        if message.startswith("unrecognized arguments"):
            message = "unrecognized arguments. This command takes only the ones above"
        super().error(message)


def _path(text):
    path = Path(text)
    if not path.is_absolute():
        raise argparse.ArgumentTypeError(f"{text} is not an absolute path")
    if not text.isprintable():
        raise argparse.ArgumentTypeError("the path holds a character that cannot be printed")
    return path


def _hours(text):
    hours = float(text)
    if not math.isfinite(hours) or hours <= 0:
        raise ValueError
    return hours


def _existing(path):
    if not path.is_file():
        raise Refused(f"{path} does not exist or is not a file")
    return path.resolve()


def _manifest(path):
    """An archive is named by its manifest. Its database beside that would otherwise look damaged."""
    if not path.name.endswith(".manifest.json"):
        raise Refused(f"{path} is not a manifest. Name the .manifest.json file of the archive")
    return _existing(path)


def _folder(path):
    if path.exists() and not path.is_dir():
        raise Refused(f"{path} is not a folder")
    return path


def _archive(manifest_path, manifest):
    return [("archive", manifest_path), ("version", _label(manifest["platform_db_version"])),
            ("build", manifest.get("build", "not recorded"))]


def _label(identity):
    version = migrations.find(identity)
    return version.label if version else "unfrozen"


# --- Commands -------------------------------------------------------------------

def _backup(options):
    made = backup.create_platform_backup(_existing(options.database), _folder(options.archives))
    return _archive(made["manifest_path"], made["manifest"])


def _verify(options):
    checked = backup.validate_backup_archive(_manifest(options.archive))
    return _archive(checked["manifest_path"], checked["manifest"])


def _status(options):
    found, age, problems = backup.newest_good_archive(_folder(options.archives), datetime.now(timezone.utc))
    lines = _archive(found["manifest_path"], found["manifest"]) if found else []
    hours = age.total_seconds() / 3600 if age is not None else None
    if hours is not None:
        lines.append(("age_hours", f"{hours:.2f}"))
    for manifest_path, damaged, reason in problems:
        _complain(f"{manifest_path}: {reason}")
        if damaged:
            lines.append(("damaged", manifest_path))
    if hours is None or hours > options.max_age_hours:
        _complain(f"no good archive in {options.archives} is at most {options.max_age_hours:g} hours old")
        return lines, TOO_OLD
    return lines


def _restore(options):
    archive = _manifest(options.archive)
    restored = backup.stage_restore(archive, options.to)
    source = dict(_archive(archive, restored["manifest"]))
    return [("database", restored["target_path"]), ("version", source["version"]), ("build", source["build"]),
            ("sessions_ended", restored["cleared_sessions"])]


def _reset_password(options):
    path = _existing(options.database)
    engine = open_database(path)
    try:
        return list(accounts.reset_password(engine, options.username, _new_password()).items())
    except accounts.UnknownUser:
        raise Refused(f"nobody has the username {options.username}") from None
    finally:
        engine.dispose()


def _migrate(options):
    return list(upgrade.migrate(_existing(options.database), _folder(options.archives)).items())


def _new_password():
    """Ask twice without showing it, or read one line from a pipe."""
    if sys.stdin is None:
        raise Refused("no password was entered")
    if sys.stdin.isatty():
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)  # It would show what is typed.
            try:
                password, again = getpass.getpass("New password: "), getpass.getpass("New password again: ")
            except getpass.GetPassWarning:
                raise Refused("this terminal cannot hide a password") from None
            except EOFError:
                raise Refused("no password was entered") from None
        if password != again:
            raise Refused("the two passwords differ")
    else:
        line = sys.stdin.buffer.readline().removesuffix(b"\n").removesuffix(b"\r")
        password = line.decode("utf-8", "surrogateescape")
    try:
        password.encode()
        return TypeAdapter(Annotated[str, accounts.NewPassword]).validate_python(password)
    except (UnicodeEncodeError, ValidationError):  # Both quote the password.
        raise Refused("a password has 8 to 128 characters of ordinary text") from None


# These two import the features of the app, which would double the time of each other command.

def _cooking(options):
    from platform_app import cook_sessions
    with closing(open_known(_existing(options.database))[0]) as connection:
        now, within = datetime.now(timezone.utc), timedelta(hours=options.hours)
        found = cook_sessions.somebody_cooks(connection, now, within)
        names = sorted(map(cook_sessions.name_for_update, cook_sessions.under_way_anywhere(connection, now, within)))
    return [("cooking", found or "no"), ("cooks", " ".join(names) or "none")]


def _readings(options):
    from platform_app import readings
    return readings.read(_existing(options.database))


COMMANDS = {
    "backup": (_backup, "save a checked copy, also while the app runs", ("database", "archives")),
    "verify": (_verify, "check an archive completely", ("archive",)),
    "status": (_status, "find the newest good archive", ("archives", "max-age-hours")),
    "restore": (_restore, "write an archive to an unused path", ("archive", "to")),
    "reset-password": (_reset_password, "set a password and sign that person out", ("database", "username")),
    "migrate": (_migrate, "move a database to this build's version", ("database", "archives")),
    "cooking": (_cooking, "say whether somebody cooks, before an update at night", ("database", "hours")),
    "readings": (_readings, "sum up what each household reads, to compare two builds. Only for a copy", ("database",)),
}
ARGUMENTS = {
    "database": (_path, "the database file"),
    "archives": (_path, "the folder that holds the backups"),
    "archive": (_path, "the .manifest.json file of a backup"),
    "to": (_path, "the unused path to restore to"),
    "username": (str, "whose password to set"),
    "hours": (_hours, "how long after its last use a cook still counts"),
    "max-age-hours": (_hours, "the greatest age of a good backup"),
}


def _parser():
    parser = _Parser(prog="python -m platform_app.admin", description="Keep and recover a platform database.")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, (_, summary, arguments) in COMMANDS.items():
        command = commands.add_parser(name, help=summary, description=summary)
        for argument in arguments:
            kind, explanation = ARGUMENTS[argument]
            command.add_argument(f"--{argument}", type=kind, required=True, help=explanation)
    return parser


def _complain(problem):
    print(problem, file=sys.stderr)


def _code(exc):
    """The exit code for a failure, from the first cause that has its own."""
    cause, stepped = exc, False
    while cause is not None:
        if isinstance(cause, (Refused, backup.TargetInUse)):
            return UNUSABLE
        if isinstance(cause, (upgrade.InUse, backup.FolderInUse)) or is_busy(cause):
            return IN_USE
        if isinstance(cause, IncompatibleDatabase):
            return OTHER_VERSION
        if isinstance(cause, SchemaError):
            return OTHER_VERSION if is_other_version(cause) and not stepped else FAILED
        stepped = stepped or isinstance(cause, upgrade.UpgradeError)
        cause = cause.__cause__
    return FAILED


def main(argv=None):
    options = _parser().parse_args(argv)
    try:
        result = COMMANDS[options.command][0](options)
    except DBAPIError as exc:
        _complain(f"{options.command} failed: {exc.orig}")  # Its own text would quote the values.
        return _code(exc)
    except (Refused, SchemaError, RuntimeError, OSError, sqlite3.Error, backup.BackupError, backup.RestoreError,
            upgrade.UpgradeError) as exc:
        _complain(str(exc))
        return _code(exc)
    except Exception as exc:  # Its text can quote a record, and what reads this keeps it in a log.
        last = traceback.extract_tb(exc.__traceback__)[-1]
        _complain(f"{options.command} failed: {type(exc).__name__} in {Path(last.filename).name}:{last.lineno}")
        return FAILED
    lines, code = result if isinstance(result, tuple) else (result, DONE)
    for name, value in lines:
        print(f"{name}: {value}")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
