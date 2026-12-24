"""Runs one command and breaks off at one of its steps, by a kill or by a failure. Started in a release's `backend`.

    python3 household_break.py <list|kill|fail> <number> <operator file> <command> …

The steps are what it tells the operator, and each time before it puts a file in place. Nothing else changes which pair
is in use, so a kill anywhere leaves the same files as a kill at one of them.
"""
import os
import signal
import sys

sys.path.insert(0, os.getcwd())

from platform_deploy import __main__, change, releases

how, wanted, *arguments = sys.argv[1:]
seen = []


def step(name):
    seen.append(name)
    if how != "list" and len(seen) == int(wanted):
        print(f"breaking at {name}", file=sys.stderr, flush=True)
        if how == "kill":
            os.kill(os.getpid(), signal.SIGKILL)
        raise OSError("injected failure")


def around(module, name):
    original = getattr(module, name)

    def wrapped(source, target, *rest, **options):
        place = os.path.basename(str(target)).split("-")[0]
        step(f"placing {place}")
        return original(source, target, *rest, **options)
    setattr(module, name, wrapped)


def saying(text, original=releases.say):
    original(text)
    step(text.split(" ")[0])


releases.say = change.say = saying
around(os, "replace")
around(os, "rename")
code = __main__.main(arguments)
if how == "list":
    print("\n".join(seen))
raise SystemExit(code)
