"""The real app in a process of its own, for tests that kill it while it reads a link.

Every site is the test's own server on this machine: only the address lookup is replaced, by `STOCKPOT_TEST_SITE`.
`STOCKPOT_TEST_KILL` names the step at which the process kills itself, as a crash would. `slow` only makes saving slow.
"""
import os
from pathlib import Path
import signal
import socket
import sys
import time

import uvicorn

from platform_app import import_links, imports, owned_jobs, public_url
from platform_app.main import create_app


def kill(*_, **__):
    os.kill(os.getpid(), signal.SIGKILL)


def then_kill(step):
    def run(*args, **values):
        step(*args, **values)
        kill()
    return run


def slowly(step):
    def run(*args, **values):
        saved = step(*args, **values)
        print("SAVING", flush=True)
        time.sleep(1.5)
        return saved
    return run


STEPS = {
    "slow": lambda: setattr(imports, "save_as_recipe", slowly(imports.save_as_recipe)),
    "queued": lambda: setattr(owned_jobs, "claim_local", kill),
    "claimed": lambda: setattr(import_links.Links, "_read", kill),
    "read": lambda: setattr(import_links, "capture", kill),
    "finishing": lambda: setattr(owned_jobs, "blank_input", then_kill(owned_jobs.blank_input)),
    "saving": lambda: setattr(imports, "save_as_recipe", then_kill(imports.save_as_recipe)),
    "committed": lambda: setattr(import_links, "capture", then_kill(import_links.capture)),
}


def main():
    site = ("127.0.0.1", int(os.environ["STOCKPOT_TEST_SITE"]))
    public_url.resolve = lambda host, port, deadline: [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", site)]
    if step := os.environ.get("STOCKPOT_TEST_KILL"):
        STEPS[step]()
    later = float(os.environ.get("STOCKPOT_TEST_LATER", "0"))
    app = create_app(Path(sys.argv[1]), clock=lambda: time.time() + later)
    uvicorn.run(app, host="127.0.0.1", port=0)


if __name__ == "__main__":
    main()
