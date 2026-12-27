"""The one supervised worker: `python -m platform_app.worker`.

This module starts, supervises and stops the worker process. `worker_ticks` does the
work. Only the child loads it, so a supervisor starts without the rest of the application.
"""

import fcntl
import logging
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from platform_app.worker_log import log_failure

log = logging.getLogger("stockpot.worker")

RESTART_CAP = 60
HEARTBEAT_STALE_SECONDS = 60
ALREADY_RUNNING = 3
INCOMPATIBLE = 4
NOT_SENDING = "inference disabled; no worker started"


def _heartbeat(database: Path):
    return database.with_name(database.name + ".worker")


def worker_status(database: Path, now=None):
    try:
        seen = _heartbeat(database).stat().st_mtime
    except OSError:
        return {"alive": False}
    return {"alive": (now or time.time()) - seen < HEARTBEAT_STALE_SECONDS}


def claim_single_instance(database: Path):
    """An exclusive lock held for the life of the returned file."""
    handle = database.with_name(database.name + ".worker.lock").open("a")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        handle.close()
        raise RuntimeError("Another worker is already running for this database") from error
    return handle


class Stop:
    """A stop request for signal handlers to set. It takes no lock: a second signal deadlocks `Event.set`."""

    requested = False

    def set(self, *_):
        self.requested = True

    def is_set(self):
        return self.requested

    def wait(self, seconds):
        deadline = time.monotonic() + seconds
        while not self.requested and time.monotonic() < deadline:
            time.sleep(0.05)
        return self.requested


def run(worker, database: Path, stop: Stop, interval=1.0):
    """Tick until stopped. One failing stage must not end the loop."""
    with claim_single_instance(database):
        while not stop.is_set():
            _heartbeat(database).touch()
            try:
                busy = worker.tick()
            except Exception:
                log_failure("Worker tick failed")
                busy = False
            if not busy:
                stop.wait(interval)


def supervise(run_child, stop: Stop, clock=time.monotonic):
    """Restart the worker when it exits, doubling the delay while it keeps failing.

    A second worker or an incompatible database stays that way, so those exits are final.
    """
    delay = 1
    while not stop.is_set():
        started = clock()
        code = run_child()
        if code in (ALREADY_RUNNING, INCOMPATIBLE) or stop.is_set():
            return code
        delay = 1 if clock() - started >= RESTART_CAP else min(delay * 2, RESTART_CAP)
        log.warning("Worker exited with %s. Restarting in %ss.", code, delay)
        stop.wait(delay)
    return 0


def main(argv=None):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", force=True)
    argv = sys.argv[1:] if argv is None else argv
    path, url = os.environ.get("STOCKPOT_PLATFORM_DB"), os.environ.get("STOCKPOT_PLATFORM_INFERENCE_URL")
    if not path or not url:
        raise SystemExit("Set STOCKPOT_PLATFORM_DB and STOCKPOT_PLATFORM_INFERENCE_URL")
    if os.environ.get("STOCKPOT_PLATFORM_INFERENCE_VERIFICATION") == "disabled":
        # What is queued waits unchanged until it is enabled again.
        print(NOT_SENDING)
        return 0
    stop = Stop()
    signal.signal(signal.SIGTERM, stop.set)
    signal.signal(signal.SIGINT, stop.set)
    if "--child" in argv:
        # Only the child needs these. The process that watches it stays small.
        from platform_app import queue_client
        from platform_app.database import IncompatibleDatabase, open_database
        from platform_app.worker_ticks import Worker

        database = Path(path).resolve()
        try:
            engine = open_database(database)
        except IncompatibleDatabase as error:
            log.error("%s", error)
            return INCOMPATIBLE
        try:
            run(Worker(engine, queue_client.from_environment()), database, stop)
        except RuntimeError as error:
            log.error("%s", error)
            return ALREADY_RUNNING
        finally:
            engine.dispose()
        return 0

    def run_child():
        child = subprocess.Popen([sys.executable, "-m", "platform_app.worker", "--child"])
        while child.poll() is None:
            if stop.wait(0.1):
                child.terminate()
                child.wait(timeout=30)
        return child.returncode

    return supervise(run_child, stop)


if __name__ == "__main__":
    code = main()
    # Python drops its handlers while it exits. A second signal then would end a clean stop with an error.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    raise SystemExit(code)
