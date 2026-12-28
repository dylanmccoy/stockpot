"""Builds a release: one commit in its own folder, with its dependencies and page, needing nothing from a checkout."""
from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tarfile

from platform_deploy import processes
from platform_deploy.installation import COMPLETE, now, read_json, write
from platform_deploy.problems import UNUSABLE, Problem
from platform_deploy.settings import clean_environment

BACKUPS = ("backup", "backup-by-hand")  # The roles of the daily one, which a new supervisor ends, and of the command.
PARTS = ("backend", "frontend", "deploy")
PAGE = "frontend/dist-platform"
SOURCE = Path(__file__).resolve().parents[2]  # The release or checkout that these commands run from.
RELEASE = SOURCE.name


def say(step):
    """Tell the operator what happens now."""
    with suppress(OSError):  # The terminal can be gone. That is no reason to stop halfway.
        print(f"-- {step}", file=sys.stderr, flush=True)


def ignore_signals():
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, lambda *_: None)  # Not SIG_IGN, which the programs it starts would inherit.


def git(checkout, *arguments):
    # A hook sets GIT_DIR for its own repository, which can be another one.
    done = subprocess.run(["git", "-C", str(checkout), *arguments], env=clean_environment(), capture_output=True,
                          text=True)
    if done.returncode:
        raise Problem(f"git {arguments[0]} failed in {checkout}: {done.stderr.strip()}", UNUSABLE)
    return done.stdout.strip()


def commit_of(checkout, name):
    return git(checkout, "rev-parse", "--verify", "--end-of-options", name + "^{commit}")


def code_key(listing):
    """What `.github/code-key.sh` makes of `git ls-tree -r --full-tree`: the same for two commits that differ only in docs."""
    kept = [line + "\n" for line in listing.splitlines() if _is_code(line.split("\t")[1])]
    return hashlib.sha256("".join(kept).encode()).hexdigest()


def _is_code(path):
    return path.startswith("backend/tests/fixtures/") or not (path.startswith("docs/") or path.endswith(".md"))


def key_of(folder):
    """The code key of a release, or None for one from before it was noted."""
    return (read_json(folder / COMPLETE) or {}).get("key")


def is_complete(folder):
    found = read_json(folder / COMPLETE)
    return bool(found) and found["commit"] == folder.name


def build(installation, hold, checkout, commit):
    """Make the release of this commit, unless it is there. A failure leaves nothing of it, because it may have taken
    the last room on the disk."""
    folder = installation.releases / commit
    if is_complete(folder):
        say(f"release {commit} is built already")
        return
    say(f"building release {commit}")
    try:
        _build(installation, hold, checkout, commit, folder)
    except BaseException:
        ignore_signals()  # The command has failed already, and a second Ctrl-C must not leave half of it.
        with suppress(OSError, RuntimeError):
            processes.end(installation.home, ("task",))  # One that lost its guard would go on writing.
        installation.remove_unfinished(folder)
        raise


def _build(installation, hold, checkout, commit, folder):
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(mode=0o700)
    archive = folder / "source.tar"
    git(checkout, "archive", "--format=tar", f"--output={archive}", commit, *PARTS)
    with tarfile.open(archive) as source:
        source.extractall(folder, filter="tar")
    archive.unlink()
    write(folder / "backend" / "BUILD", commit + "\n")

    # Copies, because uv would otherwise share each file with its cache and with every checkout.
    task(installation, hold, ["uv", "sync", "--frozen", "--no-dev", "--link-mode=copy", "--compile-bytecode"],
         folder / "backend")
    task(installation, hold, ["npm", "ci", "--no-audit", "--no-fund"], folder / "frontend")
    task(installation, hold, ["node", "node_modules/vite/bin/vite.js", "build", "--config", "vite.platform.config.ts",
                              "--mode", "production"], folder / "frontend")
    if not (folder / PAGE / "platform.html").is_file():
        raise Problem("the build of the page left no platform.html")
    shutil.rmtree(folder / "frontend" / "node_modules")
    os.sync()  # A power cut must not leave a complete release with empty files.
    key = code_key(git(checkout, "ls-tree", "-r", "--full-tree", commit))
    write(folder / COMPLETE, json.dumps({"commit": commit, "built": now(), "key": key}) + "\n")


def task(installation, hold, command, folder):
    """Run a program to its end. It ends with this command, and until then no other command can start."""
    code, _ = _finish(processes.start(installation.home, "task", command, folder=folder, locks=hold.files,
                                      environment=clean_environment()))
    if code:
        raise Problem(f"{command[0]} {command[1]} failed with {code}")


def admin(installation, commit, command, *arguments, locks=(), role="look"):
    """Run an operator command of a release. Returns its exit code and what it printed, by name."""
    folder = installation.releases / commit
    # The next command that takes the locks ends every "task", and one without them is none of its business.
    role = "task" if locks else role
    code, printed = _finish(processes.start(
        installation.home, role, [python(folder), "-m", "platform_app.admin", command, *arguments],
        folder=folder / "backend", environment=clean_environment(), locks=locks, capture=True))
    return code, dict(line.split(": ", 1) for line in printed.splitlines() if ": " in line)


def _finish(process):
    try:
        printed, _ = process.communicate()
    except BaseException:
        process.terminate()
        process.wait()
        raise
    return process.returncode, (printed or b"").decode(errors="replace")


def python(folder):
    return folder / "backend" / ".venv" / "bin" / "python"
