"""The private address: Tailscale passes one HTTPS port of this PC on to the app, for devices of the household only.

Tailscale can serve other ports for other programs, so nothing here resets it.
"""
import json
import subprocess

from platform_deploy import app
from platform_deploy.problems import DONE, FAILED, UNUSABLE, Problem

SECONDS = 60


def _tailscale(settings, *arguments):
    try:
        return subprocess.run([settings.tailscale, *arguments], capture_output=True, text=True, timeout=SECONDS,
                              stdin=subprocess.DEVNULL, cwd="/")
    except FileNotFoundError:
        raise Problem(f"cannot find {settings.tailscale}. Set STOCKPOT_TAILSCALE", UNUSABLE) from None
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise Problem(f"{settings.tailscale} did not run: {type(exc).__name__}") from exc


def _ask(settings, *arguments):
    done = _tailscale(settings, *arguments)
    try:
        if done.returncode == 0:
            return json.loads(done.stdout or "{}") or {}
    except ValueError:
        pass
    raise Problem(f"{settings.tailscale} {' '.join(arguments)} gave no answer to go by. Nothing was changed")


def _look(settings):
    """The addresses of our port, where they lead, and which ports the whole internet can reach."""
    found = _ask(settings, "serve", "status", "--json")
    targets, public = {}, set()
    # What someone serves without `--bg` lasts as long as their terminal, and has a part of its own.
    for part in (found, *(found.get("Foreground") or {}).values()):
        targets |= _targets(part, settings.https_port)
        public |= {place for place, on in (part.get("AllowFunnel") or {}).items() if on}
    return targets, sorted(public)


def _targets(part, port):
    targets = {}
    for place, site in (part.get("Web") or {}).items():
        if place.endswith(f":{port}"):
            for path, handler in (site.get("Handlers") or {}).items():
                targets[f"https://{place.removesuffix(':443')}{path}"] = handler.get("Proxy") or "something else"
    if not targets and str(port) in (part.get("TCP") or {}):
        targets[f"port {port}"] = "something else"
    return targets


def address(installation, action, replace=False):
    settings = installation.settings
    target = f"http://127.0.0.1:{settings.port}"
    targets, public = _look(settings)
    others = sorted({place for place in targets.values() if place != target})
    if action == "show":
        return _shown(settings, targets, public, target)
    if action == "map":
        if public:
            raise Problem(f"Tailscale Funnel opens {', '.join(public)} to the internet. Turn it off first")
        if others and not replace:
            raise Problem(f"port {settings.https_port} leads to {', '.join(others)}. Add --replace to take it over",
                          UNUSABLE)
        _, problem = app.health(installation, installation.pair(), settings.port)
        if problem:
            raise Problem(f"the app is down: {problem}")
        done = _tailscale(settings, "serve", "--bg", f"--https={settings.https_port}", target)
    else:
        if not targets:
            return _shown(settings, targets, public, target)
        if others:
            raise Problem(f"port {settings.https_port} leads to {', '.join(others)}, not to this app", UNUSABLE)
        done = _tailscale(settings, "serve", f"--https={settings.https_port}", "off")
    targets, public = _look(settings)
    lines, code = _shown(settings, targets, public, target)
    if done.returncode or (target in targets.values()) != (action == "map"):
        raise Problem(f"Tailscale refused: {(done.stderr or done.stdout).strip()}")
    return lines, code


def _shown(settings, targets, public, target):
    lines = [("https_port", settings.https_port)]
    lines += [("address", f"{place} leads to {to}") for place, to in sorted(targets.items())] or [("address", "none")]
    lines.append(("funnel", f"on for {', '.join(public)}" if public else "off"))
    return lines, FAILED if public else DONE if target in targets.values() or not targets else FAILED
