"""Which build this is, so that a backup leads back to the code that can open it."""
import os
from pathlib import Path
import subprocess

BACKEND = Path(__file__).resolve().parents[1]


class UnknownBuild(Exception):
    """Neither a BUILD file nor Git says what is running."""


def current():
    """The text of `backend/BUILD`, which a release has, or else the Git commit of this checkout."""
    # The file comes first, because Git would name the commit of any checkout that a release lies in.
    file = BACKEND / "BUILD"
    if file.is_file():
        name = file.read_text(encoding="utf-8").strip()
        if not name or not name.isprintable():
            raise UnknownBuild(f"{file} must hold one line with the commit of this release")
        return name
    try:
        _git("ls-files", "--error-unmatch", "platform_app/build.py")
        commit, changes = _git("rev-parse", "HEAD"), _git("status", "--porcelain", "--", ".")
    except (OSError, subprocess.CalledProcessError) as exc:
        raise UnknownBuild(f"{file} is missing and Git does not know this folder. Write the commit of this "
                           "release into that file") from exc
    return commit + ("-dirty" if changes else "")


def _git(*arguments):
    # A hook sets GIT_DIR for the repository it runs in, which can be another one.
    env = {name: value for name, value in os.environ.items() if not name.startswith("GIT_")}
    return subprocess.run(["git", *arguments], cwd=BACKEND, env=env, capture_output=True, text=True,
                          check=True).stdout.strip()
