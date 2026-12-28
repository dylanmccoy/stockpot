"""Whether another release can take this installation over as it is set up now. Asked before anything stops."""
import subprocess

from platform_deploy import proxy
from platform_deploy.problems import UNUSABLE, Problem
from platform_deploy.releases import say
from platform_deploy.settings import clean_environment, named

# Run by the release itself, because only it knows what it takes.
LOAD = """
import sys
from platform_deploy import problems, settings
try:
    settings.load(sys.argv[1])
except problems.Problem as exc:
    print("refused", exc, sep="\\n")
    print(*getattr(settings, "NAMES", ()))
"""


def refuse_unready(installation, release):
    """Raise Problem when the release would leave the household without its address, or without the app."""
    backend = installation.releases / release / "backend"
    found = proxy.layout(installation)
    ports = {*found.ports, *([found.switching[0]] if found.switching else [])}
    if ports and not (backend / "platform_deploy" / "proxy.py").is_file():
        usual = installation.settings.https_port
        first = [f"address unmap --port {port}" for port in sorted(ports) if port != usual]
        if usual in ports:
            first.append("address map --without-domain")
        raise Problem(f"release {release} has no proxy for the domain, and Tailscale leads to it. First run: "
                      f"{', then '.join(first)}", UNUSABLE)
    try:
        done = subprocess.run(["python3", "-E", "-s", "-c", LOAD, str(installation.settings.file)], cwd=backend,
                              capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
                              env=clean_environment())
    except (OSError, subprocess.TimeoutExpired) as exc:
        say(f"cannot ask release {release} about the operator file: {type(exc).__name__}")
        return
    marked, _, rest = done.stdout.partition("\n")
    if marked != "refused":  # It takes the file, or is broken in a way that the trial of it shows.
        return
    reason, _, known = rest.partition("\n")
    unknown = [name for name in named(installation.settings.file) if name not in known.split()] if known.strip() else []
    raise Problem(f"release {release} does not know these settings, so first take their lines out of the operator file: "
                  f"{', '.join(unknown)}" if unknown else
                  f"release {release} refuses the operator file: {reason}", UNUSABLE)
