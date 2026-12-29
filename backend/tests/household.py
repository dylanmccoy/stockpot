"""A disposable household installation of invented commits, driven as an operator drives it. Linux only.

`uv`, `npm` and `node` are stand-ins, because the backend job of CI has no packages for the page. A release then uses
the packages of this test run. The rehearsal in the ticket builds with the real ones.
"""
import compileall
import fcntl
import json
import os
from pathlib import Path
import py_compile
import random
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import textwrap
import time
import urllib.error
import urllib.request

from platform_deploy.installation import holder

BACKEND = Path(__file__).resolve().parent.parent
ROOT = BACKEND.parent
CODE = "operator-registration-code"
PASSWORD = "password123"
NO_ROOM = ("prlimit", "--fsize=0:")  # Every write to a file fails, as on a full disk. No real disk has to fill up.
PRELOAD = "    ingredient_backup.load()  # Now, so that no cook waits for it.\n"

# The last one starts the threads that a stop has to end.
BASICS = ("refusals", "account_routes", "health", "recipe_routes", "import_routes", "updates")
PACKAGES = ("platform_app", "platform_deploy", "scripts")

FAKES = {
    # The marks show what the shell let through. The app's bytecode comes along, because each release that a test builds
    # would otherwise compile the whole app at its first start. Python checks it against the source.
    "uv": f"""
        mkdir -p .venv/bin site
        for package in {' '.join(PACKAGES)}; do cp -r "$CHECKOUT/backend/$package/__pycache__" $package/; done
        printf '#!/bin/sh\\nexec {sys.executable} "$@"\\n' > .venv/bin/python
        chmod +x .venv/bin/python
        env > site/environment
        test ! -e broken-uv""",
    # The tests in WebKit can do something meanwhile, note their ports, hang, or fail.
    "npm": """
        if [ "$1" = run ]; then
            echo "tests $PLATFORM_TEST_API_PORT $PLATFORM_TEST_WEB_PORT" >> "$TESTED"
            if [ -e during-tests ]; then sh ./during-tests; fi
            test ! -e slow-tests || { sleep 300 & echo $! > "$TESTED.sleeper"; wait; }
            test ! -e failing-test
            exit
        fi
        mkdir -p node_modules/vite/bin
        test ! -e broken-npm""",
    "node": """
        if [ "$1" = -e ]; then test ! -e no-webkit; exit; fi
        test ! -e slow-node || { sleep 300 & echo $! > sleeper; wait; }
        mkdir -p dist-platform/assets
        { echo '<html>'; cat page; env | grep ^VITE_ || true; cat .env 2>/dev/null || true; } > dist-platform/platform.html""",
}


def free_port():
    """Below the range that outgoing connections use."""
    while True:
        port = random.randrange(20000, 32000)
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port


def until(condition, seconds=60, message="the condition"):
    deadline = time.monotonic() + seconds
    while not (result := condition()):
        assert time.monotonic() < deadline, f"timed out waiting for {message}"
        time.sleep(0.05)
    return result


def alive(pid):
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return False
    return stat[stat.rindex(")") + 2] not in "ZX"


def names(text):
    return dict(line.split(": ", 1) for line in text.splitlines() if ": " in line)


def built_once(factory, name, build):
    """A folder that `build` fills, shared by the workers of a test run, and what `build` returned. Copy it to change it."""
    base = factory.getbasetemp()
    folder = (base.parent if "PYTEST_XDIST_WORKER" in os.environ else base) / name
    with open(folder.with_name(name + ".lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        done = folder.with_name(name + ".json")
        if not done.exists():
            shutil.rmtree(folder, ignore_errors=True)  # Of a worker whose build failed.
            folder.mkdir()
            done.write_text(json.dumps(build(folder)))
        return folder, json.loads(done.read_text())


def only_the_basics(main, also=()):
    """`main.py` without the features that no deployment test asks for.

    These tests start the app over and over, about twenty times in the longest, and a start is mostly the import of all
    features and the reading of their routes. One test takes the whole app through the same commands.
    The ingredient library would still load for the first line that needs it.
    """
    assert main.count(PRELOAD) == 1
    installs = re.findall(r"^    (?:\w+ = )?(\w+)\.install\(", main, re.M)
    extra = [name for name in installs if name not in (*BASICS, *also)]
    assert set(BASICS) < set(installs) and len(extra) > 20, "main.py no longer installs its features line by line"
    main = main.replace(PRELOAD, "")
    for name in extra:
        main, count = re.subn(rf"^    {name}\.install\(.*\n(?: {{5,}}.*\n)*", "", main, flags=re.M)
        assert count == 1, name
        if not re.search(rf"\b{name}\.", main):
            main = main.replace(f"    {name},\n", "", 1)
    return main


class Checkout:
    """A repository with this code. Each release under test is a commit of it."""

    def __init__(self, path, first=None, whole=False, also=(), files=None):
        """With `first`, the repository is there already. Its app has every feature only if it is `whole`, and else the
        basic ones and those of `also`. `files` come on top."""
        self.path, self.first = path, first
        if not first:
            self._make(path, whole, also, files or {})

    def _make(self, path, whole, also, files):
        backend = path / "backend"
        for name in PACKAGES:
            shutil.copytree(BACKEND / name, backend / name, ignore=shutil.ignore_patterns("__pycache__"))
        if not whole:
            main = backend / "platform_app" / "main.py"
            main.write_text(only_the_basics(main.read_text(), also))
        for name in PACKAGES:  # By the content of a source file, because each commit gives it another time.
            compileall.compile_dir(backend / name, quiet=1, invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)
        (path / "deploy").mkdir()
        shutil.copy2(ROOT / "deploy" / "platform.sh", path / "deploy")
        (path / "frontend").mkdir()
        self.git("init", "-q", "-b", "main")
        self.first = self.commit({"frontend/page": "first page\n", ".gitignore": "__pycache__\n.env\n.env.production\ndeploy.env\n", **files})

    def git(self, *arguments):
        environment = {name: value for name, value in os.environ.items() if not name.startswith("GIT_")}
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *arguments],
                              cwd=self.path, env=environment, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, files, base=None):
        """A commit with these files changed, on top of `base` or of the last one."""
        if base:
            self.git("checkout", "-q", "--detach", base)
        for name, change in files.items():
            path = self.path / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(change(path.read_text()) if callable(change) else change)
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", "a release")
        return self.git("rev-parse", "HEAD")

    def next_version(self, base, files=None):
        """A commit whose database has a table more, with the migration that leads there."""
        self.git("checkout", "-q", "--detach", base)
        schema = self.path / "backend/platform_app/view_schema.py"
        text = schema.read_text()
        assert "SCHEMA = Feature(ddl=(" in text
        schema.write_text(text.replace("SCHEMA = Feature(ddl=(", 'SCHEMA = Feature(ddl=(\n    "CREATE TABLE test_notes '
                                       '(id TEXT PRIMARY KEY NOT NULL, note TEXT NOT NULL)",', 1))
        subprocess.run([sys.executable, "-m", "scripts.freeze_schema"], cwd=self.path / "backend", check=True,
                       capture_output=True)
        steps = self.path / "backend/platform_app/migrations.py"
        with steps.open("a") as file:
            file.write("\nSTEPS[len(versions())] = lambda move: None\n")
        return self.commit(files or {"frontend/page": "newer database\n"})


class Household:
    """One installation in a folder of the test."""

    def __init__(self, base, checkout, **settings):
        base.mkdir(parents=True, exist_ok=True)
        self.base, self.checkout = base, checkout
        self.home, self.file = base / "stockpot", base / "operator.env"
        self.port = free_port()
        self.runs = []
        fakes = base / "bin"
        fakes.mkdir(exist_ok=True)
        for name, script in FAKES.items():
            (fakes / name).write_text(f"#!/bin/sh\nset -e\nCHECKOUT='{checkout.path}'\nTESTED='{base / 'tested'}'\n" + textwrap.dedent(script) + "\n")
            (fakes / name).chmod(0o755)
        (base / "user").mkdir(exist_ok=True)
        self.env = {"PATH": f"{fakes}:{os.environ['PATH']}", "HOME": str(base / "user"), "LANG": "C.UTF-8"}
        self.settings = {"STOCKPOT_HOME": str(self.home), "STOCKPOT_PORT": str(self.port),
                         "STOCKPOT_TAILSCALE": str(fakes / "tailscale"),
                         "STOCKPOT_PLATFORM_REGISTRATION_CODE": CODE}
        self.set(**settings)

    def set(self, **settings):
        self.settings.update(settings)
        self.file.write_text("".join(f"{name}={value}\n" for name, value in self.settings.items() if value is not None))
        self.file.chmod(0o600)

    # --- Commands -------------------------------------------------------------

    @property
    def script(self):
        launcher = self.home / "platform.sh"
        return launcher if launcher.exists() else self.checkout.path / "deploy" / "platform.sh"

    def try_to(self, *command, stdin="", env=None):
        return subprocess.run([str(self.script), str(self.file), *map(str, command)], env={**self.env, **(env or {})},
                              input=stdin, capture_output=True, text=True, timeout=240, cwd="/")

    def do(self, *command, code=0, **options):
        done = self.try_to(*command, **options)
        assert done.returncode == code, f"{command} ended with {done.returncode}\n{done.stdout}\n{done.stderr}\n{self.logs()}"
        return names(done.stdout)

    def begin(self, *command, full=False):
        return subprocess.Popen([*(NO_ROOM if full else ()), str(self.script), str(self.file), *map(str, command)], env=self.env, cwd="/",
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def install(self, commit=None):
        return self.do("install", "--checkout", self.checkout.path, "--commit", commit or self.checkout.first)

    def update(self, commit, code=0):
        return self.do("update", "--checkout", self.checkout.path, "--commit", commit, code=code)

    def run(self, up=True, full=False):
        """What Windows starts: no terminal, no input, in a session of its own."""
        process = subprocess.Popen([*(NO_ROOM if full else ()), str(self.script), str(self.file), "run"],
                                   env=self.env, cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, start_new_session=True)
        self.runs.append(process)
        if up:
            self.up()
        return process

    def logs(self):
        return "\n".join(f"== {path.name}\n{path.read_text(errors='replace')[-3000:]}"
                         for path in sorted((self.home / "run").glob("*.log")))

    # --- What can be seen -----------------------------------------------------

    def status(self, code=None):
        done = self.try_to("status")
        if code is not None:
            assert done.returncode == code, done.stdout + done.stderr + self.logs()
        return names(done.stdout)

    def up(self, release=None):
        def well():
            found = self.health()
            return found and (release is None or found["build"] == release)
        until(well, 90, f"the app to answer\n{self.logs()}")

    def settled(self, seconds=60, message="the change to be settled"):
        """The last change is confirmed or undone, and the keeper's command that did it has ended.

        Until then another command stops with "another command is running".
        """
        until(lambda: "before" not in self.record() and holder(self.home / "run/command.lock") is None, seconds, message)

    def health(self):
        try:
            return json.loads(self.call("GET", "/api/health")[1])
        except (OSError, ValueError):
            return None

    def call(self, method, path, body=None, token=None, headers=None):
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}", method=method, data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json", **(headers or {}),
                     **({"Authorization": f"Bearer {token}"} if token else {})})
        try:
            with urllib.request.urlopen(request, timeout=10) as answer:
                return answer.status, answer.read().decode()
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read().decode()

    def ask(self, method, path, body=None, token=None, headers=None):
        """Sent again while an update to another database is not confirmed yet, as a page does."""
        def answer():
            status, text = self.call(method, path, body, token, headers)
            return None if status == 503 and "updated a moment ago" in text else (status, text)
        status, text = until(answer, 20, "the app to save")
        assert status < 300, (status, text)
        return json.loads(text)

    def register(self, name="alice"):
        return self.ask("POST", "/api/register", {"username": name, "password": PASSWORD},
                        headers={"X-Registration-Code": CODE})["token"]

    def save_recipe(self, token, title):
        return self.ask("POST", "/api/recipes", {"operation_id": title, "document": {"title": title}}, token)

    def titles(self, token):
        return sorted(recipe["title"] for recipe in self.ask("GET", "/api/recipes", token=token)["recipes"])

    def record(self):
        return json.loads((self.home / "current.json").read_text())

    def database(self):
        return self.home / "data" / self.record()["pairs"][-1]["database"]

    def pids(self, role, child=False):
        """The processes with this role, without their guard."""
        found = []
        for entry in os.listdir("/proc"):
            if entry.isdigit():
                try:
                    environment = Path(f"/proc/{entry}/environ").read_bytes().split(b"\0")
                    command = Path(f"/proc/{entry}/cmdline").read_bytes()
                except OSError:
                    continue
                if (f"STOCKPOT_INSTALLATION={self.home}".encode() in environment
                        and f"STOCKPOT_ROLE={role}".encode() in environment
                        and b"guard.py" not in command and (b"--child" in command) == child and alive(entry)):
                    found.append(int(entry))
        return found

    def everything(self):
        """Every process of this installation, for the test to end."""
        found = [process.pid for process in self.runs if process.poll() is None]
        for entry in os.listdir("/proc"):
            if entry.isdigit() and int(entry) != os.getpid():
                try:
                    command = Path(f"/proc/{entry}/cmdline").read_bytes().split(b"\0")
                    environment = Path(f"/proc/{entry}/environ").read_bytes()
                except OSError:
                    continue
                if (os.fsencode(self.file) in command
                        or f"STOCKPOT_INSTALLATION={self.home}\0".encode() in environment):
                    found.append(int(entry))
        return found

    def close(self):
        until(self._kill, 20, "the processes of the test to end")
        for process in self.runs:
            process.wait()

    def _kill(self):
        found = self.everything()
        for pid in found:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        for process in self.runs:
            process.poll()
        return not found


def rows(path, table="recipes"):
    db = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)
    try:
        columns = "token_hash, user_id" if table == "sessions" else "*"  # A session gets another day at midnight UTC.
        return sorted(map(repr, db.execute(f'SELECT {columns} FROM "{table}"')))
    finally:
        db.close()
