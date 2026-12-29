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
    "STOCKPOT_NIGHTLY": "off",
    "STOCKPOT_NIGHTLY_TIME": "04:00",
    "STOCKPOT_NIGHTLY_SOURCE": "https://github.com/dylanmccoy/stockpot",
    "STOCKPOT_PROXY_PORT": "8011",
}
NIGHTLY, NIGHTLY_PATH, COPIES = "STOCKPOT_NIGHTLY", "STOCKPOT_NIGHTLY_PATH", "STOCKPOT_BACKUP_COPIES"
DOMAIN, TOKEN_FILE = "STOCKPOT_DOMAIN", "STOCKPOT_DNS_TOKEN_FILE"
NAMES = ("STOCKPOT_HOME", *DEFAULTS, NIGHTLY_PATH, COPIES, DOMAIN, TOKEN_FILE, *APP)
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
    nightly: bool = False
    looks_only: bool = False  # A night then installs nothing, and Settings offers what it found.
    nightly_minute: int = 240  # Of the day, in local time.
    nightly_source: str = DEFAULTS["STOCKPOT_NIGHTLY_SOURCE"]
    nightly_path: tuple[str, ...] = ()  # Folders with `uv`, `node` and `npm`.
    copies: Path | None = None  # The second folder of the backups.
    domain: str | None = None
    domain_problem: str | None = None  # Why the settings of the domain cannot be used. It stops neither app nor address.
    dns_token_file: Path = Path("/dev/null")
    proxy_port: int = 8011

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
    domain, token_file, proxy_port, domain_problem = _of_the_domain(values, path)
    return Settings(
        file=path, home=_home(values.get("STOCKPOT_HOME")),
        port=_number(values, "STOCKPOT_PORT", 1024, 65535),
        backup_minute=_time(values, "STOCKPOT_BACKUP_TIME"),
        max_age_hours=_number(values, "STOCKPOT_BACKUP_MAX_AGE_HOURS", 1, 24 * 365),
        tailscale=values["STOCKPOT_TAILSCALE"],
        https_port=_number(values, "STOCKPOT_HTTPS_PORT", 1, 65535),
        app={name: values[name] for name in APP if values.get(name)},
        nightly=_nightly(values) != "off", looks_only=_nightly(values) == "look",
        nightly_minute=_time(values, "STOCKPOT_NIGHTLY_TIME"),
        nightly_source=_source(values["STOCKPOT_NIGHTLY_SOURCE"]),
        nightly_path=_folders(values.get(NIGHTLY_PATH)),
        copies=_copies(values.get(COPIES), values.get("STOCKPOT_HOME")),
        domain=domain, dns_token_file=token_file, proxy_port=proxy_port, domain_problem=domain_problem)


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


def named(path):
    """The names that the operator file sets, in its order. For a message, so without the values."""
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return [line.partition("=")[0].strip() for line in lines if line and not line.startswith("#")]


def _number(values, name, least, most):
    text = values[name]
    if not re.fullmatch(r"[0-9]{1,6}", text) or not least <= int(text) <= most:
        raise refuse(f"{name} must be a whole number from {least} to {most}")
    return int(text)


def _time(values, name):
    found = re.fullmatch(r"([01][0-9]|2[0-3]):([0-5][0-9])", values[name])
    if not found:
        raise refuse(f"{name} must be a time such as {DEFAULTS[name]}")
    return int(found[1]) * 60 + int(found[2])


def _nightly(values):
    if values[NIGHTLY] not in ("on", "look", "off"):
        raise refuse(f"{NIGHTLY} must be look, on or off")
    return values[NIGHTLY]


def _source(text):
    """A repository on GitHub. The other form is for a stand-in on this PC."""
    if not re.fullmatch(r"(https://github\.com|http://127\.0\.0\.1:[0-9]{1,5})(/[A-Za-z0-9_.-]+){2}", text):
        raise refuse("STOCKPOT_NIGHTLY_SOURCE must be a repository such as https://github.com/owner/name")
    return text


def _folders(text):
    folders = tuple(text.split(":")) if text else ()
    if not all(Path(folder).is_absolute() for folder in folders):
        raise refuse(f"{NIGHTLY_PATH} must be absolute paths with a colon between them")
    return folders


def _copies(text, home):
    """Whether it is there is no matter of this file: a drive that is away must not stop the app."""
    if not text:
        return None
    if not Path(text).is_absolute():
        raise refuse(f"{COPIES} must be an absolute path")
    if home and Path(os.path.normpath(text)).is_relative_to(os.path.normpath(home)):
        raise refuse(f"{COPIES} must be outside of STOCKPOT_HOME, on another disk")
    return Path(text)


def _of_the_domain(values, path):
    """A mistake here is noted and not refused, because the address in use may lead through the proxy."""
    try:
        return _domain(values.get(DOMAIN)), _token_file(values.get(TOKEN_FILE), path), _proxy_port(values), None
    except Problem as exc:
        return None, _token_file(None, path), int(DEFAULTS["STOCKPOT_PROXY_PORT"]), str(exc)


def _domain(text):
    if not text:
        return None
    text = text.lower()
    if not re.fullmatch(r"(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]", text) or text.endswith(".ts.net"):
        raise refuse(f"{DOMAIN} must be a name of your own, such as stockpot.example.com, without https:// and without a port")
    return text


def _token_file(text, operator_file):
    if text and not Path(text).is_absolute():
        raise refuse(f"{TOKEN_FILE} must be an absolute path")
    return Path(text) if text else operator_file.with_name("dns-token")


def _proxy_port(values):
    port = _number(values, "STOCKPOT_PROXY_PORT", 1024, 65535)
    if values.get(DOMAIN) and port == _number(values, "STOCKPOT_PORT", 1024, 65535):
        raise refuse("STOCKPOT_PROXY_PORT must be another one than STOCKPOT_PORT")
    return port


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
