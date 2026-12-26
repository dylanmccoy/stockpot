"""Starts the app and the worker of a pair, and tells whether they answer."""
import json
import random
import socket
import time
import urllib.error
import urllib.request

from platform_deploy import processes
from platform_deploy.problems import Problem
from platform_deploy.releases import PAGE, is_complete, python
from platform_deploy.settings import clean_environment

HEARTBEAT_SECONDS = 60  # The app calls an older one missing too.
TRIAL_SECONDS = 90  # To start listening,
TRIAL_ANSWER_SECONDS = 20  # and then to give the right answer.


def environment(installation, pair, **values):
    return clean_environment(
        STOCKPOT_PLATFORM_DB=str(installation.database(pair)),
        STOCKPOT_PLATFORM_FRONTEND=str(installation.release(pair) / PAGE), PYTHONUNBUFFERED="1", **values)


def app_command(installation, pair, port):
    # One request is one log line without a limit, so there is no access log.
    return [python(installation.release(pair)), "-m", "uvicorn", "platform_app.main:from_environment", "--factory",
            "--host", "127.0.0.1", "--port", port, "--no-access-log",
            "--timeout-graceful-shutdown", 10]


def worker_command(installation, pair):
    return [python(installation.release(pair)), "-m", "platform_app.worker"]


def obstacle(installation, pair):
    """Why this pair cannot be started at all, or None."""
    if not is_complete(installation.release(pair)):
        return f"the release {pair['release']} is missing or its build did not finish"
    if not installation.database(pair).is_file():  # The app would create an empty one.
        return f"the database {installation.database(pair)} is missing"
    return None


def port_is_free(port):
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def _trial_port(taken):
    """Below the range that outgoing connections use, since one of those could take it before the trial does."""
    for port in random.sample(range(20000, 32000), 100):
        if port != taken and port_is_free(port):
            return port
    raise Problem("found no free port for the trial")


def ask(port, path="/api/health", seconds=5):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(f"http://127.0.0.1:{port}{path}", timeout=seconds) as answer:
        return answer.read()


def health(installation, pair, port, role="app"):
    """What the app of this pair says of itself, and else why it is down."""
    if not processes.listens(installation.home, role, port):
        if processes.listeners(port):
            return None, f"another program has port {port}"
        return None, "it does not listen"
    try:
        found = json.loads(ask(port))
    except urllib.error.HTTPError as exc:
        return None, f"it answers {exc.code}"
    except (OSError, ValueError) as exc:
        return None, f"it does not answer: {type(exc).__name__}"
    if found.get("build") != pair["release"]:
        return None, "it runs another release"
    return found, None


def heartbeat(installation, pair):
    """When the worker of this database last said that it runs, or None."""
    database = installation.database(pair)
    try:
        return database.with_name(database.name + ".worker").stat().st_mtime
    except FileNotFoundError:
        return None


def worker_problem(installation, pair, since=0.0):
    """Why the worker does not run, or None."""
    if not processes.running(installation.home, "worker"):
        return "it does not run"
    seen = heartbeat(installation, pair)
    if seen is None or seen < since or time.time() - seen > HEARTBEAT_SECONDS:
        return "it gives no sign of life"
    return None


def try_out(installation, hold, pair):
    """Start the app of a pair on a private port, with no local AI and no registration, and look at its page."""
    if problem := obstacle(installation, pair):
        raise Problem(problem)
    # Never the port that the household uses, even while its own app is stopped.
    port = _trial_port(installation.settings.port)
    log_path = installation.run / "trial.log"
    with open(log_path, "wb") as log:
        process = processes.start(installation.home, "task", app_command(installation, pair, port), log=log,
                                  folder=installation.release(pair) / "backend", locks=hold.files,
                                  environment=environment(installation, pair))
        try:
            listening, deadline = False, time.monotonic() + TRIAL_SECONDS
            while True:
                found, problem = health(installation, pair, port, "task")
                if found:
                    break
                if not listening and processes.listens(installation.home, "task", port):
                    listening, deadline = True, time.monotonic() + TRIAL_ANSWER_SECONDS
                if process.poll() is not None or time.monotonic() > deadline:
                    raise Problem(f"the trial of release {pair['release']} failed: {problem}. See {log_path}")
                time.sleep(0.1)
            if b"<html" not in ask(port, "/"):
                raise Problem(f"the trial of release {pair['release']} shows no page")
        except OSError as exc:
            raise Problem(f"the trial of release {pair['release']} failed: {exc}. See {log_path}") from exc
        finally:
            process.terminate()
            process.wait()
