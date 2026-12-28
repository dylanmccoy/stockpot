"""The private address: Tailscale passes one HTTPS port of this PC on, for devices of the household only.

Without a domain the port leads to the app. With one it leads to the proxy, untouched, because Tailscale has no
certificate for the domain. Tailscale serves a port in one of these ways, never both, so a change of the way takes the
old one off first. Tailscale can serve other ports for other programs, so nothing here resets it.
"""
from dataclasses import dataclass, field
import json

from platform_deploy import app, certificates, proxy
from platform_deploy.certificates import tailscale
from platform_deploy.problems import DONE, FAILED, IN_USE, NO_WAY_BACK, UNUSABLE, Problem
from platform_deploy.releases import ignore_signals, say

RENEWAL_SECONDS = 900  # What another look at the certificates may still take.


@dataclass
class Served:
    """What Tailscale serves on one port."""
    targets: dict = field(default_factory=dict)  # Each address with where it leads.
    forward: str | None = None  # Where the port leads as it is, such as `127.0.0.1:8011`.


@dataclass(frozen=True)
class View:
    ports: dict
    public: list  # The addresses that the whole internet can reach.

    def at(self, port):
        return self.ports.get(port) or Served()


def _ask(settings, *arguments):
    done = tailscale(settings, *arguments)
    try:
        if done.returncode == 0:
            return json.loads(done.stdout or "{}") or {}
    except ValueError:
        pass
    raise Problem(f"{settings.tailscale} {' '.join(arguments)} gave no answer to go by. Nothing was changed")


def look(settings):
    """What Tailscale serves on each port, and which addresses the whole internet can reach."""
    found = _ask(settings, "serve", "status", "--json")
    ports, public = {}, set()
    # What someone serves without `--bg` lasts as long as their terminal, and has a part of its own.
    for part in (found, *(found.get("Foreground") or {}).values()):
        for place, site in (part.get("Web") or {}).items():
            served = ports.setdefault(int(place.rpartition(":")[2]), Served())
            for path, handler in (site.get("Handlers") or {}).items():
                served.targets[f"https://{place.removesuffix(':443')}{path}"] = handler.get("Proxy") or "something else"
        for port, handler in (part.get("TCP") or {}).items():
            served = ports.setdefault(int(port), Served())
            if not served.targets:
                served.targets[f"port {port}"] = "something else"
                served.forward = handler.get("TCPForward") if not handler.get("TerminateTLS") else None
        public |= {place for place, on in (part.get("AllowFunnel") or {}).items() if on}
    return View(ports, sorted(public))


class Address:
    """One use of the command."""

    def __init__(self, installation, port):
        self.installation, self.settings = installation, installation.settings
        self.port = port or self.settings.https_port
        self.app = f"http://127.0.0.1:{self.settings.port}"
        self.noted = proxy.layout(installation)
        self.proxies = {f"127.0.0.1:{to}": to for to in (*self.noted.ports.values(), self.settings.proxy_port)}
        self.names = self.noted.names
        self.view = look(self.settings)
        self.to = self.ours().get(self.port, self.settings.proxy_port)  # Where the proxy is, or will be, for this port.
        self._note()

    # --- What is there ------------------------------------------------------------------

    def ours(self):
        """The ports that lead to the proxy."""
        return {port: self.proxies[served.forward] for port, served in self.view.ports.items()
                if served.forward in self.proxies}

    def others(self):
        """Where the port leads, unless to this app or its proxy."""
        if self.port in self.ours():
            return []
        return sorted({place for place in self.view.at(self.port).targets.values() if place != self.app})

    def leads_to_app(self):
        return self.app in self.view.at(self.port).targets.values()

    def look_again(self):
        self.view = look(self.settings)
        self._note()

    def _note(self, switching=False, needed=False):
        """Keep it for the proxy, `status` and a change of the release. Nothing is noted where no domain ever was."""
        ports = self.ours()
        if switching:  # Before it is there, so that a kill in between leaves the proxy running.
            ports[self.port] = self.to
        try:
            proxy.note_layout(self.installation, proxy.Layout(ports, self.names if ports else {},
                                                              self.port if switching else None))
        except OSError:  # A full disk must not stand in the way of the way back.
            if needed:
                raise

    def shown(self):
        port, targets, public = self.settings.https_port, {}, self.view.public
        ours = self.ours()
        for place in sorted({port, *ours}):
            if place in ours:
                suffix = "" if place == 443 else f":{place}"
                targets |= {f"https://{name}{suffix}/": f"{self.app} through the proxy"
                            for name in self.names.values()} or {f"port {place}": "the proxy"}
            else:
                targets |= self.view.at(place).targets
        lines = [("https_port", port)]
        lines += [("address", f"{place} leads to {to}") for place, to in sorted(targets.items())] or [("address", "none")]
        lines.append(("funnel", f"on for {', '.join(public)}" if public else "off"))
        well = port in ours or self.app in self.view.at(port).targets.values() or not self.view.at(port).targets
        return lines, DONE if well and not public else FAILED

    # --- What changes it ------------------------------------------------------------------

    def map_app(self, replace, needs_app=True):
        """Lead the port to the app, as without a domain."""
        self._refuse_taken(replace)
        if needs_app:
            self._refuse_down()
        if self.port in self.ours():
            self._switch(self._serve_app, self._serve_proxy, self.leads_to_app)
        else:
            self._run(self._serve_app())
            self.look_again()
            if not self.leads_to_app():
                raise Problem(f"Tailscale refused: {self.said}")
        return self.shown()

    def map_proxy(self, replace):
        """Lead the port to the proxy, once both names answer there."""
        installation, self.to = self.installation, self.settings.proxy_port
        with installation.one_at_a_time():
            if "before" in installation.record():
                raise Problem("the last change is not confirmed yet, and could go back to a release without the proxy. "
                              "See status", IN_USE)
            self._refuse_taken(replace)
            self._refuse_down()
            found = certificates.renew(installation, wait=RENEWAL_SECONDS)
            self.names = {"domain": self.settings.domain, "old": found["old"]}
            if not found["old"]:
                raise Problem(f"nothing was changed: {found['problems'].get('old')}")
            say("asking the proxy for both names")
            if problem := self._wait_for_proxy():
                reasons = "; ".join([problem, *found["problems"].values()])
                raise Problem(f"nothing was changed, because the app does not answer for both names: {reasons}")
            self._note(switching=True, needed=True)
            if self.port in self.ours() or not self.view.at(self.port).targets:
                self._run(self._serve_proxy())
                self.look_again()
                if not self._leads_to_proxy():
                    raise Problem(f"Tailscale refused: {self.said}")
            else:
                self._switch(self._serve_proxy, self._serve_app if self.leads_to_app() else None, self._leads_to_proxy)
        lines, code = self.shown()
        return [*lines, *([("domain_problem", found["leads"])] if found["leads"] else [])], code

    def unmap(self):
        if not self.view.at(self.port).targets:
            return self.shown()
        if others := self.others():
            raise Problem(f"port {self.port} leads to {', '.join(others)}, not to this app", UNUSABLE)
        self._run(self._off())
        self.look_again()
        if self.view.at(self.port).targets:
            raise Problem(f"Tailscale refused: {self.said}")
        return self.shown()

    def _switch(self, new, old, reached):
        """Take the port from one way to the other. It ends with the new one, or with the old one."""
        self._note(switching=True)
        ignore_signals()
        say(f"switching port {self.port}")
        try:
            if self._run(self._off()) and self._run(new()):
                self.look_again()
                if reached():
                    return
        except Problem as exc:
            self.said = str(exc)
        reason = self.said
        way_back = old and " ".join([self.settings.tailscale, *old()])
        say("going back to the layout from before")
        try:
            self.view = look(self.settings)
            if self.view.at(self.port).targets:
                self._run(self._off())
            if old:
                self._run(old())
            self.look_again()
        except Problem as exc:
            self.said = str(exc)
        else:
            if old and (self.leads_to_app() if old == self._serve_app else self._leads_to_proxy()):
                raise Problem(f"Tailscale refused: {reason}. The layout from before is back")
        raise Problem(f"Tailscale refused: {reason}. Port {self.port} leads nowhere now, because the way back failed too"
                      f"{f': {self.said}. Run: {way_back}' if way_back else ''}", NO_WAY_BACK)

    def _leads_to_proxy(self):
        return self.ours().get(self.port) == self.to

    def _serve_app(self):
        return "serve", "--bg", f"--https={self.port}", self.app

    def _serve_proxy(self):
        return "serve", "--bg", f"--tcp={self.port}", f"tcp://127.0.0.1:{self.to}"

    def _off(self):
        return "serve", f"--{'tcp' if self.view.at(self.port).forward else 'https'}={self.port}", "off"

    def _run(self, arguments):
        done = tailscale(self.settings, *arguments)
        self.said = (done.stderr or done.stdout).strip()
        return done.returncode == 0

    # --- What has to hold first -------------------------------------------------------------

    def _refuse_taken(self, replace):
        if self.view.public:
            raise Problem(f"Tailscale Funnel opens {', '.join(self.view.public)} to the internet. Turn it off first")
        if (others := self.others()) and not replace:
            raise Problem(f"port {self.port} leads to {', '.join(others)}. Add --replace to take it over", UNUSABLE)

    def _refuse_down(self):
        _, problem = app.health(self.installation, self.installation.pair(), self.settings.port)
        if problem:
            raise Problem(f"the app is down: {problem}")

    def _wait_for_proxy(self):
        release = self.installation.pair()["release"]
        return proxy.wait_for(lambda: next(
            (f"{kind}: {seen.problem}" for kind, name in self.names.items()
             if (seen := proxy.look(self.installation, name, self.settings.proxy_port, release)).problem), None))


def address(installation, action, replace=False, port=None, without_domain=False):
    settings = installation.settings
    if without_domain and (action != "map" or port):
        raise Problem("--without-domain belongs to map, and always means the usual port", UNUSABLE)
    if port is not None and (action == "show" or not 1 <= port <= 65535):
        raise Problem("--port belongs to map and unmap, and is a number from 1 to 65535", UNUSABLE)
    if port and action == "map" and not settings.domain:
        raise Problem("--port tries the domain, and the operator file names none. Set STOCKPOT_DOMAIN", UNUSABLE)
    command = Address(installation, port)
    if action == "show":
        return command.shown()
    if action == "unmap":
        return command.unmap()
    if settings.domain and not without_domain:
        return command.map_proxy(replace)
    return command.map_app(replace, needs_app=not without_domain)
