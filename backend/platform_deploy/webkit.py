"""Runs the tests in WebKit, the engine of Safari, on a checkout. It needs no command lock, so everything else goes on."""
import os
import time

from platform_deploy import app, processes
from platform_deploy.problems import Problem, Unfit
from platform_deploy.settings import clean_environment

ROLE = "night-task"
MINUTES = 60  # On 2026-12-28 the 157 tests took 8 minutes and 3.1 GB on the household PC.
MOST_MEMORY = 6 * 1024**3
FREE_MEMORY = 4 * 1024**3
PREPARE_SECONDS = 1800
POLL = 0.5
SOUND = "/usr/lib/x86_64-linux-gnu/gstreamer-1.0"  # Has a silent device. What Windows starts has no other.
# Starts WebKit as the tests do, because its files can be there without the system libraries that it needs.
PROBE = ("require('@playwright/test').webkit.launch({ executablePath: process.env.PLATFORM_TEST_WEBKIT })"
         ".then((browser) => browser.close())"
         ".catch((problem) => { console.error(problem.message); process.exit(1); })")


class NoBrowser(Problem):
    """WebKit does not start on this PC."""


class OverLimit(Problem):
    """The tests took too long or too much memory."""


def free_memory():
    with open("/proc/meminfo", encoding="utf-8") as file:
        return next(int(line.split()[1]) * 1024 for line in file if line.startswith("MemAvailable:"))


def test(installation, checkout):
    """Returns when every test passed. Unfit means that one failed."""
    log_path = installation.run / "night-tests.log"
    backend, frontend = checkout / "backend", checkout / "frontend"
    with open(log_path, "wb") as log:
        def go(command, folder, seconds, **values):
            return _go(installation, command, folder, seconds, log, values)
        for command, folder in ((["uv", "sync", "--frozen"], backend), (["npm", "ci", "--no-audit", "--no-fund"], frontend)):
            if go(command, folder, PREPARE_SECONDS):
                raise Problem(f"{command[0]} {command[1]} failed in the checkout. See {log_path}")
        if go(["node", "-e", PROBE], frontend, 120):
            raise NoBrowser("WebKit does not start on this PC. Run `npx playwright install --with-deps webkit` in "
                            f"{frontend}. See {log_path}")
        ours = installation.settings.port
        api = app.free_port(ours)
        sound = {"GST_PLUGIN_PATH_1_0": SOUND} if os.path.isdir(SOUND) else {}
        code = go(["npm", "run", "test:e2e:webkit"], frontend, MINUTES * 60, PLATFORM_TEST_API_PORT=str(api),
                  PLATFORM_TEST_WEB_PORT=str(app.free_port(ours, api)), **sound)
    if code >= 128:
        raise OverLimit(f"the tests in WebKit were ended by signal {code - 128}. See {log_path}")
    if code:
        raise Unfit(f"a test in WebKit failed. See {log_path}")


def _go(installation, command, folder, seconds, log, values):
    """Run one program to its end or to a limit. Nothing that it started is left afterwards."""
    process = processes.start(installation.home, ROLE, ["nice", "-n", "10", *command], folder=folder, log=log,
                              environment=clean_environment(**values))
    began = time.time(), time.monotonic()
    try:
        while (code := process.poll()) is None:
            # The second clock stands still while the PC sleeps.
            if max(time.time() - began[0], time.monotonic() - began[1]) > seconds:
                raise OverLimit(f"{command[0]} {command[1]} took over {seconds / 60:g} minutes")
            if processes.memory(installation.home, ROLE) > MOST_MEMORY:
                raise OverLimit(f"{command[0]} {command[1]} needed over {MOST_MEMORY / 1024**3:g} GB of memory")
            time.sleep(POLL)
        return code
    finally:
        process.terminate()
        process.wait()
        processes.end(installation.home, (ROLE,))
