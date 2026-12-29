"""The private address: Tailscale passes one HTTPS port of this PC on, for devices of the household only.

Without a domain the port leads to the app. With one it leads to the proxy, untouched, because Tailscale has no
certificate for the domain. Tailscale serves a port in one of these ways, never both, so a change of the way takes the
old one off first. Tailscale can serve other ports for other programs, so nothing here resets it.
"""
from contextlib import contextmanager, nullcontext, suppress
import dataclasses
from dataclasses import dataclass, field
import fcntl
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

    def ways(self, app, proxies):
        """Each port that leads to the app or to one of these ports of the proxy, and to which."""
        found = {port: next((to for to in proxies if served.forward == f"127.0.0.1:{to}"),
                            proxy.APP if app in served.targets.values() else None) for port, served in self.ports.items()}
        return {port: to for port, to in found.items() if to is not None}


def _ask(settings, *arguments):
    done = tailscale(settings, *arguments)
    try:
        if done.returncode == 0:
            return json.loads(done.stdout or "{}") or {}
    except ValueError:
        pass
    raise Problem(f"{settings.tailscale} {' '.join(arguments)} gave no answer to go by")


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


@dataclass(frozen=True)
class Way:
    """How a port of Tailscale is served: to the app, or untouched to the proxy."""
    port: int
    app: str
    proxy_port: int | None = None

    @property
    def command(self):
        if self.proxy_port:
            return "serve", "--bg", f"--tcp={self.port}", f"tcp://127.0.0.1:{self.proxy_port}"
        return "serve", "--bg", f"--https={self.port}", self.app


class Address:
    """One use of the command. It keeps the note of the layout only while it is alone."""

    def __init__(self, installation, port, alone):
        self.installation, self.settings = installation, installation.settings
        self.port = port or self.settings.https_port
        self.app = f"http://127.0.0.1:{self.settings.port}"
        self.noted = proxy.layout(installation)
        # Without a domain and a note, whatever leads to that port belongs to another program.
        usual = {self.settings.proxy_port} if self.settings.domain else set()
        self.proxies = self.noted.listening | usual
        self.said, self.alone = "", alone
        self.look_again()

    # --- What is there ------------------------------------------------------------------

    def look_again(self):
        self.view = look(self.settings)
        self._note(self.noted.seen(self.view.ways(self.app, self.proxies)))

    def ours(self):
        """The ports that lead to the proxy."""
        return {port: to for port, to in self.view.ways(self.app, self.proxies).items() if to != proxy.APP}

    def others(self):
        """Where the port leads, unless to this app or its proxy."""
        if self.port in self.ours():
            return []
        return sorted({place for place in self.view.at(self.port).targets.values() if place != self.app})

    def way(self):
        """How the port is served now, or None if it is not ours."""
        to = self.view.ways(self.app, self.proxies).get(self.port)
        return None if to is None else Way(self.port, self.app, to or None)

    def last_way(self):
        """How the port was served when it last had an address of ours, or None if it never had one."""
        owed = self.noted.owed.get(self.port)
        return self.way() or (Way(self.port, self.app, owed.had or None) if owed and owed.had is not None else None)

    def _note(self, found, needed=False):
        """Keep it for the proxy, `status` and a change of the release. Nothing is noted where no domain ever was."""
        self.noted = found
        if self.alone:
            with nullcontext() if needed else suppress(OSError):  # A full disk must not stand in the way of the way back.
                proxy.note_layout(self.installation, found)

    def _name(self, names):
        """The names that the port leads for. The next note keeps them. Those of other ports stay."""
        rest = {port: others for port, others in self.noted.names.items() if port != self.port}
        self.noted = dataclasses.replace(self.noted, names={**rest, self.port: names} if names else rest)

    def _owe(self, owed, needed=False):
        """Note what the port is owed, or with None that it is owed nothing."""
        rest = {port: other for port, other in self.noted.owed.items() if port != self.port}
        self._note(dataclasses.replace(self.noted, owed={**rest, self.port: owed} if owed else rest), needed)

    def shown(self):
        port, targets, public = self.settings.https_port, {}, self.view.public
        ours = self.ours()
        for place in sorted({port, *ours}):
            if place in ours:
                suffix = "" if place == 443 else f":{place}"
                targets |= {f"https://{name}{suffix}/": f"{self.app} through the proxy"
                            for name in self.noted.names.get(place, {}).values()} or {f"port {place}": "the proxy"}
            else:
                targets |= self.view.at(place).targets
        lines = [("https_port", port)]
        lines += [("address", f"{place} leads to {to}") for place, to in sorted(targets.items())] or [("address", "none")]
        lines.append(("funnel", f"on for {', '.join(public)}" if public else "off"))
        well = self.way() or not self.view.at(self.port).targets
        return lines, DONE if well and not public else FAILED

    # --- What changes it ------------------------------------------------------------------

    def map_app(self, replace, needs_app=True):
        """Lead the port to the app, as without a domain."""
        self._refuse_taken(replace)
        if needs_app:
            self._refuse_down()
        self._change(Way(self.port, self.app), replace)
        return self.shown()

    def map_proxy(self, replace):
        """Lead the port to the proxy, once both names answer there."""
        installation = self.installation
        with installation.one_at_a_time():
            if "before" in installation.record():
                raise Problem("the last change is not confirmed yet, and could go back to a release without the proxy. "
                              "See status", IN_USE)
            self._refuse_taken(replace)
            self._refuse_down()
            found = certificates.renew(installation, wait=RENEWAL_SECONDS)
            if not found["old"]:
                raise Problem(f"nothing was changed: {found['problems'].get('old')}")
            names = {"domain": self.settings.domain, "old": found["old"]}
            say("asking the proxy for both names")
            if problem := self._wait_for_proxy(names):
                reasons = "; ".join([problem, *found["problems"].values()])
                raise Problem(f"nothing was changed, because the app does not answer for both names: {reasons}")
            self._change(Way(self.port, self.app, self.settings.proxy_port), replace, names)
        lines, code = self.shown()
        return [*lines, *([("domain_problem", found["leads"])] if found["leads"] else [])], code

    def unmap(self):
        others = self.others()
        if self.view.at(self.port).targets and not others:
            self._take_off("tcp" if self.view.at(self.port).forward else "https")
            self.look_again()
            if self.view.at(self.port).targets:
                raise Problem(f"Tailscale refused: {self.said}")
        if not self.way():  # Whoever has the port now, the person wants no address of ours there.
            self._owe(None)
        if others:
            raise Problem(f"port {self.port} leads to {', '.join(others)}, not to this app", UNUSABLE)
        return self.shown()

    def _change(self, new, replace, names=None):
        """Serve the port in another way. It ends with that one, or with the last one that it had."""
        self.look_again()  # The certificates can have taken minutes.
        self._refuse_taken(replace)
        old, others, before = self.last_way(), self.others(), self.noted.names.get(self.port)
        ignore_signals()
        if new.proxy_port or self.port in self.noted.leading_here:
            # Before anything changes, so that a kill at any moment leaves the proxy up and the lost address known.
            self._name(names or before)
            self._owe(proxy.Owed((old.proxy_port or proxy.APP) if old else None, new.proxy_port), bool(new.proxy_port))
        there = self.way()
        problem = self._serve(new)
        if there == new and self.refused:  # It goes on as it was, and the person still hears of it.
            self._name(before)
            self._note(self.noted)
            raise Problem(f"Tailscale refused: {self.said}")
        if not problem:
            return
        if old:
            say("going back to the address from before")
            self._serve(old)
        seen = self._over(before)
        nowhere = not self.view.at(self.port).targets
        if others and nowhere or others and self.way():
            problem += f". Port {self.port} led to {', '.join(others)} before, and does not any more"
        if old and seen and self.way() == old:
            raise Problem(f"{problem}. The layout from before is back")
        if not old or not nowhere:
            raise Problem(problem)
        raise Problem(f"{problem}. Port {self.port} is not seen to lead anywhere now, and the way back was not seen to work. "
                      f"Run: {' '.join([self.settings.tailscale, *old.command])}", NO_WAY_BACK)

    def _over(self, names):
        """The change is over without the new address. While Tailscale is silent it can still turn out to be there."""
        try:
            self.look_again()
        except Problem:
            return False
        owed = self.noted.owed.get(self.port)
        if owed:
            self._name(names)
            self._owe(owed._replace(to=None))
            self.look_again()
        return True

    def _serve(self, way):
        """Returns why Tailscale is not seen to serve the port this way now, or None."""
        there, no = None, None
        with suppress(Problem):
            self.look_again()
            there = self.view.at(self.port)
        # Tailscale refuses the one kind until the other is off. While it is silent, either can be there.
        if self.proxies and (there is None or there.targets and bool(there.forward) != bool(way.proxy_port)):
            say(f"taking port {self.port} off for a moment")
            self._take_off("https" if way.proxy_port else "tcp")
            no = self.said if there and self.refused else None  # The reason that counts. The next one only follows from it.
        self._run(way.command)
        said = no or self.said
        try:
            self.look_again()
        except Problem as exc:
            return str(exc)
        return None if self.way() == way else f"Tailscale refused: {said or 'it gave no reason'}"

    def _take_off(self, kind):
        self._run(("serve", f"--{kind}={self.port}", "off"))
        self.view.ports.pop(self.port, None)  # Until a look tells otherwise.

    def _run(self, arguments):
        try:
            done = tailscale(self.settings, *arguments)
            self.said, self.refused = (done.stderr or done.stdout).strip(), done.returncode != 0
        except Problem as exc:  # It can have done it all the same, so look before saying that it failed.
            self.said, self.refused = str(exc), False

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

    def _wait_for_proxy(self, names):
        release = self.installation.pair()["release"]
        return proxy.wait_for(lambda: next(
            (f"{kind}: {seen.problem}" for kind, name in names.items()
             if (seen := proxy.look(self.installation, name, self.settings.proxy_port, release)).problem), None))


def address(installation, action, replace=False, port=None, without_domain=False):
    settings = installation.settings
    if without_domain and (action != "map" or port):
        raise Problem("--without-domain belongs to map, and always means the usual port", UNUSABLE)
    if port is not None and (action == "show" or not 1 <= port <= 65535):
        raise Problem("--port belongs to map and unmap, and is a number from 1 to 65535", UNUSABLE)
    if action == "map" and settings.domain_problem and not without_domain:
        raise Problem(settings.domain_problem, UNUSABLE)
    if port and action == "map" and not settings.domain:
        raise Problem("--port tries the domain, and the operator file names none. Set STOCKPOT_DOMAIN", UNUSABLE)
    with _alone(installation, needed=action != "show") as alone:
        command = Address(installation, port, alone)
        if action == "show":
            return command.shown()
        if action == "unmap":
            return command.unmap()
        if settings.domain and not without_domain:
            return command.map_proxy(replace)
        return command.map_app(replace, needs_app=not without_domain)


@contextmanager
def _alone(installation, needed=True):
    """Yields whether no other address command runs. If that is `needed`, another one is a problem."""
    with open(installation.run / "address.lock", "a", encoding="utf-8") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if needed:
                raise Problem("another address command is running", IN_USE) from None
            yield False
            return
        yield True
