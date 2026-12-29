"""What `status` tells of the domain. No line names it, the old address or an address in the tailnet."""
from datetime import datetime, timedelta
import time

from platform_deploy import address, certificates, proxy
from platform_deploy.problems import Problem

LABELS = {"domain": "domain", "old": "old_address"}
SILENT = timedelta(hours=26)  # Without a look at the certificates.


def status(installation, pair):
    """The lines to print, and whether an address of the household does not answer."""
    settings, found, noted = installation.settings, proxy.layout(installation), certificates.noted(installation)
    lines, problems = [], [settings.domain_problem] if settings.domain_problem else []
    if not settings.domain and not found.listening:
        return [("domain_problem", problem) for problem in problems], False
    seen = _Tailscale(settings, found)
    names = found.names or {"domain": settings.domain, "old": noted.get("old")}
    asked = set(seen.ports.values()) or found.listening or {settings.proxy_port}
    lines.append(("domain_mapped", seen.mapped()))
    down = seen.gone
    problems += seen.problems()
    for kind, name in names.items():
        if not name:
            continue
        label = LABELS[kind]
        looks = [proxy.look(installation, name, port, pair["release"]) for port in sorted(asked)]
        problem = next((look.problem for look in looks if look.problem), None)
        lines.append((label, seen.answers(kind, problem)))
        down = down or bool(problem and seen.ports)
        until = min((look.until for look in looks if look.until), default=None)
        if until:
            lines.append((f"{label}_certificate", f"until {datetime.fromtimestamp(until).astimezone():%Y-%m-%d}"))
            if until - time.time() < certificates.NEAR:
                problems.append(f"the certificate of the {label.replace('_', ' ')} ends in "
                                f"{max(0, int((until - time.time()) // 86400))} days and was not renewed")
    problems += [f"{LABELS[kind].replace('_', ' ')}: {text}" for kind, text in noted.get("problems", {}).items()]
    if not noted:
        problems.append("nothing has looked after the certificates yet")
    elif datetime.now().astimezone() - datetime.fromisoformat(noted["at"]) > SILENT:
        problems.append("nothing has looked after the certificates for a day")
    if noted.get("leads"):
        problems.append(noted["leads"])
    usual = settings.https_port
    if found.ports and (settings.domain != found.names.get("domain")
                        or usual in found.ports and found.ports[usual] != settings.proxy_port):
        problems.append("the operator file says something else than the address in use. The address goes on as it is. "
                        "To change it, run address map")
    return [*lines, *(("domain_problem", problem) for problem in problems)], down


class _Tailscale:
    """Where Tailscale leads now, beside what `address` noted. Only Tailscale knows whether a name leads anywhere."""

    def __init__(self, settings, found):
        self.noted, self.usual = found, settings.https_port
        try:
            view = address.look(settings)
        except Problem:  # Then the note has to do, and nothing is said to answer.
            self.silent, self.ports, self.gone, self.to_app = True, found.ports, found.switching is not None, False
            return
        ours = {f"127.0.0.1:{to}": to for to in found.listening | ({settings.proxy_port} if settings.domain else set())}
        self.silent = False
        self.ports = {port: ours[served.forward] for port, served in view.ports.items() if served.forward in ours}
        self.gone = self.usual in found.leading_here and not view.at(self.usual).targets
        self.to_app = f"http://127.0.0.1:{settings.port}" in view.at(self.usual).targets.values()

    def mapped(self):
        if self.ports:
            where = f"port {', '.join(map(str, sorted(self.ports)))}"
            return f"unchecked, last seen on {where}" if self.silent else where
        return "unchecked" if self.silent else "no port yet, so run address map"

    def answers(self, kind, problem):
        """Whether a name leads to the app. `problem` is what the proxy lacks for it."""
        if self.silent:
            return f"unchecked: {problem or 'the proxy is ready, but Tailscale does not tell whether it leads there'}"
        through = f"does not answer: {problem}" if problem else "answers"
        if kind == "old" and self.to_app:
            trial = f". On port {', '.join(map(str, sorted(self.ports)))} it {through}" if self.ports else ""
            return f"leads to the app without the proxy{trial}"
        if self.ports:
            return through
        return f"not in use: {problem or 'ready'}"

    def problems(self):
        if self.silent:
            yield "Tailscale does not tell where its ports lead"
        switch = self.noted.switching
        if switch:
            again = f"a change of port {switch.port} was cut off. Run the same address command again"
            nothing = self.gone and not self.silent and switch.port == self.usual
            yield f"no address is mapped on port {switch.port}, because {again}" if nothing else again
        elif self.gone:
            yield f"no address is mapped on port {self.usual}. Something other than this app took it off. Run address map"
        elif not self.silent and self.noted.ports != self.ports:
            yield "Tailscale leads its ports in another way than address left them. To take note of it, run address show"
