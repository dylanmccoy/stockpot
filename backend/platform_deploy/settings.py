"""The operator file: the only place that settings come from."""
from dataclasses import dataclass
import os
from pathlib import Path
import pwd
import re

from platform_deploy.problems import UNUSABLE, Problem

# Handed to the app and the worker under the name that they read.
APP = ("STOCKPOT_PLATFORM_REGISTRATION_CODE", "STOCKPOT_PLATFORM_INFERENCE_URL",
       "STOCKPOT_PLATFORM_INFERENCE_MODEL_POLICY", "STOCKPOT_PLATFORM_INFERENCE_VERIFICATION",
       "STOCKPOT_PLATFORM_INFERENCE_IMAGES")
DEFAULTS = {
    "STOCKPOT_PORT": "8010",
    "STOCKPOT_BACKUP_TIME": "03:30",
    "STOCKPOT_BACKUP_MAX_AGE_HOURS": "26",
    "STOCKPOT_TAILSCALE": "tailscale.exe",
    "STOCKPOT_HTTPS_PORT": "443",
}
NAMES = ("STOCKPOT_HOME", *DEFAULTS, *APP)
V1_FOLDERS = (".local/share/recipe-app", ".local/share/stockpot-releases")


@dataclass(frozen=True)
class Settings:
    file: Path
    home: Path
    port: int
    backup_minute: int  # Of the day, in local time.
    max_age_hours: float
    tailscale: str
    https_port: int
    app: dict

    @property
    def sends(self):
        """Whether anything goes to the local queue. Only then is there a worker."""
        return bool(self.app.get("STOCKPOT_PLATFORM_INFERENCE_URL")) and (
            self.app.get("STOCKPOT_PLATFORM_INFERENCE_VERIFICATION") != "disabled")


def refuse(message):
    return Problem(message, UNUSABLE)


def load(text):
    path = Path(text)
    if not path.is_absolute():
        raise refuse("name the operator file by its absolute path")
    try:
        found = path.stat()
        content = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise refuse(f"cannot read the operator file {path}: {type(exc).__name__}") from None
    if found.st_mode & 0o077:
        raise refuse(f"other users can use the operator file {path}. Run: chmod 600 {path}")
    values = _parse(path, content)
    return Settings(
        file=path, home=_home(values.get("STOCKPOT_HOME")),
        port=_number(values, "STOCKPOT_PORT", 1024, 65535),
        backup_minute=_time(values["STOCKPOT_BACKUP_TIME"]),
        max_age_hours=_number(values, "STOCKPOT_BACKUP_MAX_AGE_HOURS", 1, 24 * 365),
        tailscale=values["STOCKPOT_TAILSCALE"],
        https_port=_number(values, "STOCKPOT_HTTPS_PORT", 1, 65535),
        app={name: values[name] for name in APP if values.get(name)})


def _parse(path, content):
    values = {}
    for number, line in enumerate(content.splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        name, equals, value = (part.strip() for part in line.partition("="))
        # A value can be a secret, so no message repeats the line.
        wrong = ("is not NAME=value" if not equals
                 else "names no setting of this file" if name not in NAMES
                 else f"repeats {name}" if name in values
                 else f"has quotes or a character that cannot be printed in {name}"
                 if not value.isprintable() or value[:1] in ("'", '"') else None)
        if wrong:
            raise refuse(f"line {number} of {path} {wrong}")
        values[name] = value
    return DEFAULTS | {name: value for name, value in values.items() if value}


def _number(values, name, least, most):
    text = values[name]
    if not re.fullmatch(r"[0-9]{1,6}", text) or not least <= int(text) <= most:
        raise refuse(f"{name} must be a whole number from {least} to {most}")
    return int(text)


def _time(text):
    found = re.fullmatch(r"([01][0-9]|2[0-3]):([0-5][0-9])", text)
    if not found:
        raise refuse("STOCKPOT_BACKUP_TIME must be a time such as 03:30")
    return int(found[1]) * 60 + int(found[2])


def _home(text):
    if not text:
        raise refuse("set STOCKPOT_HOME to the folder that holds the installation")
    if not Path(text).is_absolute():
        raise refuse("STOCKPOT_HOME must be an absolute path")
    home = Path(text).resolve()
    if home.is_relative_to("/mnt"):
        raise refuse(f"STOCKPOT_HOME must be on a Linux file system, and {home} is not")
    people = {Path.home().resolve(), Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()}
    for folder in (person / name for person in people for name in V1_FOLDERS):
        folder = folder.resolve()
        if home.is_relative_to(folder) or folder.is_relative_to(home):
            raise refuse(f"STOCKPOT_HOME must be apart from {folder}, which belongs to the earlier app")
    for folder in (home, *home.parents):
        if (folder / ".git").exists():
            raise refuse(f"STOCKPOT_HOME must be outside of the checkout {folder}")
    if (home / "recipe.db").exists():
        raise refuse(f"{home} holds a database of the earlier app")
    return home


def clean_environment(**values):
    """What a program gets. Nothing else that the operator's shell exported reaches it."""
    kept = {name: os.environ[name] for name in ("PATH", "HOME", "LANG", "LC_ALL", "TZ") if name in os.environ}
    return {"PATH": os.defpath, "LANG": "C.UTF-8", **kept, **values}
