"""The commands of `deploy/platform.sh`. docs/platform/operations.md lists them, and a test compares it with this."""
import argparse
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys

from platform_deploy import (
    asked, certificates, change, copies, keeper, nightly, processes, proxy, settings as operator, webkit)
from platform_deploy.address import address
from platform_deploy.installation import Installation
from platform_deploy.problems import DONE, FAILED, Problem
from platform_deploy.releases import admin, python
from platform_deploy.settings import clean_environment
from platform_deploy.status import status


def _absolute(text):
    path = Path(text)
    if not path.is_absolute() or not text.isprintable():
        raise argparse.ArgumentTypeError("must be an absolute path")
    return path


def _ask(question):
    if not sys.stdin.isatty():
        return False
    print(question, end="", flush=True)
    return sys.stdin.readline().strip().lower() == "yes"


# --- Commands -------------------------------------------------------------------------

def _install(options):
    return change.install(options.settings, options.checkout, options.commit)


def _update(options):
    return change.update(options.installation, options.checkout, options.commit)


def _rollback(options):
    return change.rollback(options.installation, options.leave_records, _ask)


def _restore(options):
    return change.restore(options.installation, options.archive)


def _start(options):
    installation = options.installation
    installation.pair()  # Refuses a folder where nothing is installed.
    with installation.lock():
        installation.set_stopped(False)
        (installation.run / "worker-refused.json").unlink(missing_ok=True)
    if not installation.kept_running():
        raise Problem("the app may start again, but nothing runs that starts it. Start the Windows task, or `run`")
    if problem := change.wait_for(installation, installation.pair()):
        raise Problem(f"it does not answer: {problem}")
    return [("state", "running")]


def _stop(options):
    installation = options.installation
    installation.pair()
    if options.all:
        _end_the_night(installation)  # It can have the lock.
    with installation.lock():
        installation.set_stopped(True)
        change.stop_programs(installation)
        processes.end(installation.home, (proxy.ROLE, certificates.ROLE))
        if options.all:
            keeper.end(installation)
            _end_the_night(installation)  # `run` can have started it again.
    return [("state", "stopped")]


def _end_the_night(installation):
    """`run` leaves it alone, because an update at night replaces `supervise`."""
    for role in ("night", webkit.ROLE):
        processes.end(installation.home, (role,))


def _backup(options):
    installation = options.installation
    pair = installation.pair()
    code, lines = admin(installation, pair["release"], "backup", "--database", installation.database(pair),
                        "--archives", installation.archives, role="backup-by-hand")
    keeper.note_backup(installation, pair["database"], code, None if code == DONE else f"backup ended with {code}")
    return list(lines.items()), code


def _reset_password(options):
    """With the operator's own terminal, because it asks for the password there."""
    installation = options.installation
    with installation.one_at_a_time() as lock:  # An update would replace the database that gets the new password.
        pair = installation.pair()
        folder = installation.release(pair)
        done = subprocess.run([python(folder), "-m", "platform_app.admin", "reset-password", "--database",
                               installation.database(pair), "--username", options.username],
                              cwd=folder / "backend", pass_fds=[lock.fileno()], env=clean_environment(TERM=os.environ.get("TERM", "dumb")))
    return [], done.returncode


CHECKOUT = ("--checkout", {"type": _absolute, "required": True, "help": "the checkout that has the commit"})
COMMIT = ("--commit", {"required": True, "help": "what to build, such as origin/main"})
COMMANDS = {
    "install": (_install, "build a release and create an empty database", (CHECKOUT, COMMIT)),
    "run": (lambda options: ([], keeper.run(options.installation)), "keep it running. Windows starts this", ()),
    "status": (lambda options: status(options.installation), "show what runs and whether it is well", ()),
    "start": (_start, "let the app and worker run", ()),
    "stop": (_stop, "stop the app and worker until start or the next boot",
             (("--all", {"action": "store_true", "help": "end what Windows started too"}),)),
    "update": (_update, "move to another commit, or stay where it is", (CHECKOUT, COMMIT)),
    "rollback": (_rollback, "go back to the release before", (
        ("--leave-records", {"action": "store_true", "help": "do not ask before leaving records behind"}),)),
    "backup": (_backup, "save a checked copy now", ()),
    "restore": (_restore, "use the database of a backup", (
        ("--archive", {"type": _absolute, "required": True, "help": "the .manifest.json file of a backup"}),)),
    "migrate": (lambda options: change.migrate(options.installation), "move an older database to this release", ()),
    "reset-password": (_reset_password, "set a password and sign that person out", (
        ("--username", {"required": True, "help": "whose password to set"}),)),
    "address": (lambda options: address(options.installation, options.action, options.replace, options.port,
                                        options.without_domain),
                "show, map or unmap the private address", (
        ("action", {"choices": ("show", "map", "unmap")}),
        ("--port", {"type": int, "help": "try the domain on this port and leave the usual one alone"}),
        ("--without-domain", {"action": "store_true", "help": "go back to the address from before the domain"}),
        ("--replace", {"action": "store_true", "help": "take the port over from another program"}))),
}
# These are for `run` alone.
INTERNAL = {"supervise": lambda options: ([], keeper.supervise(options.installation)),
            "settle": lambda options: change.settle(options.installation),
            "night": lambda options: nightly.run(options.installation),
            "asked": lambda options: asked.run(options.installation),
            "copy": lambda options: copies.run(options.installation),
            "certificates": lambda options: certificates.run(options.installation),
            "proxy": lambda options: proxy.run(options.installation)}


class _Parser(argparse.ArgumentParser):
    def __init__(self, **options):
        super().__init__(allow_abbrev=False, **options)

    def error(self, message):
        # What it did not expect can be a password, so it is not repeated.
        if message.startswith("unrecognized arguments"):
            message = "unrecognized arguments. This command takes only the ones above"
        super().error(message)


def _parser():
    parser = _Parser(prog="platform.sh", description="Install and run the platform for a household.")
    parser.add_argument("operator_file", help="the absolute path of the operator file")
    commands = parser.add_subparsers(dest="command", required=True, metavar="command")
    for name, (_, summary, arguments) in COMMANDS.items():
        command = commands.add_parser(name, help=summary, description=summary)
        for argument, details in arguments:
            command.add_argument(argument, **details)
    for name in INTERNAL:
        commands.add_parser(name)
    return parser


def _cut_off(signum, _):
    raise KeyboardInterrupt(signal.Signals(signum).name)


def main(argv=None):
    options = _parser().parse_args(argv)
    for signum in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(signum, _cut_off)
    try:
        options.settings = operator.load(options.operator_file)
        options.installation = Installation(options.settings)
        run = INTERNAL.get(options.command) or COMMANDS[options.command][0]
        result = run(options)
    except Problem as exc:
        print(exc, file=sys.stderr)
        return exc.code
    except (OSError, RuntimeError, ValueError, sqlite3.Error) as exc:
        print(f"{options.command} failed: {exc}", file=sys.stderr)
        return FAILED
    except KeyboardInterrupt as exc:
        print(f"{options.command} was cut off: {exc or 'SIGINT'}", file=sys.stderr)
        return FAILED
    lines, code = result if isinstance(result, tuple) else (result, DONE)
    for name, value in lines:
        print(f"{name}: {value}")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
