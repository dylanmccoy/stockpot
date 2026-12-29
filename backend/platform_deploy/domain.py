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
    if not settings.domain and not found.listening and not found.owed:
        return [("domain_problem", problem) for problem in problems], False
    seen = _Tailscale(settings, found)
    lines.append(("domain_mapped", seen.mapped()))
    down = seen.lost
    problems += seen.problems()
    for kind, name, ports in seen.names({"domain": settings.domain, "old": noted.get("old")}):
        label = LABELS[kind]
        asked = {seen.ports[port] for port in ports} or found.listening or {settings.proxy_port}
        looks = [proxy.look(installation, name, port, pair["release"]) for port in sorted(asked)]
        problem = next((look.problem for look in looks if look.problem), None)
        lines.append((label, seen.told_of(kind, problem, ports)))
        down = down or bool(problem and ports)
        until = min((look.until for look in looks if look.until), default=None)
        if until:
            lines.append((f"{label}_certificate", f"until {datetime.fromtimestamp(until).astimezone():%Y-%m-%d}"))
            if until - time.time() < certificates.NEAR:
                problems.append(f"the certificate of the {label.replace('_', ' ')} ends in "
                                f"{max(0, int((until - time.time()) // 86400))} days and was not renewed")
    problems += seen.of_certificates(settings.domain, noted)
    if not noted:
        problems.append("nothing has looked after the certificates yet")
    elif datetime.now().astimezone() - datetime.fromisoformat(noted["at"]) > SILENT:
        problems.append("nothing has looked after the certificates for a day")
    if seen.differs(settings):
        problems.append("the operator file says something else than the address in use. The address goes on as it is. "
                        "To change it, run address map")
    return [*lines, *(("domain_problem", problem) for problem in problems)], down


class _Tailscale:
    """Where Tailscale leads now, beside what `address` noted. Only Tailscale knows whether a name leads anywhere."""

    def __init__(self, settings, found):
        self.noted, self.usual = found, settings.https_port
        self.by_port = bool(settings.domain)
        own = {settings.proxy_port} if settings.domain else set()
        try:
            view = address.look(settings)
        except Problem:  # Then the note has to do, and nothing is said to answer.
            self.untold, self.now, self.view, self.ways = True, found, address.View({}, []), dict(found.ports)
        else:
            ways = view.ways(f"http://127.0.0.1:{settings.port}", found.listening | own)
            self.untold, self.now, self.view, self.ways = False, found.seen(ways), view, ways
        self.ports, self.to_app = self.now.ports, self.ways.get(self.usual) == proxy.APP
        self.lost = any(owed.had is not None and (self.untold or port not in self.ways) for port, owed in self.now.owed.items())

    def mapped(self):
        if self.ports:
            where = f"port {', '.join(map(str, sorted(self.ports)))}"
            return f"unchecked, last seen on {where}" if self.untold else where
        return "unchecked" if self.untold else "no port yet, so run address map"

    def names(self, planned):
        """Each kind of name with a name and the ports of Tailscale that lead for it. `planned` are those of no port yet."""
        for kind in planned:
            found = {}
            for port in sorted(self.ports):
                found.setdefault(self.now.names.get(port, planned)[kind], []).append(port)
            unused = dict.fromkeys(names[kind] for _, names in sorted(self.now.names.items())) or [planned[kind]]
            for name, ports in (found or dict.fromkeys(unused, ())).items():
                if name:
                    yield kind, name, ports

    def differs(self, settings):
        """Whether an address in use is another one than the operator file says."""
        known = [port for port in self.ports if not (self.untold and port in self.now.owed)]
        return any(self.now.names[port]["domain"] != settings.domain for port in known if port in self.now.names) or (
            self.usual in known and self.ports[self.usual] != settings.proxy_port)

    def of_certificates(self, planned, noted):
        """What the last look at the certificates found wrong with a name in use, or with the one of the operator file.
        Of a name that was left behind it says nothing."""
        if noted.get("untold"):
            yield f"old address: {noted['untold']}"
        used = {}
        for port, names in sorted(self.now.names.items()):
            for kind, name in names.items():
                used.setdefault(kind, {}).setdefault(name, []).append(port)
        for kind, other in (("domain", planned), ("old", noted.get("old"))):
            names = used.get(kind, {})
            for name in dict.fromkeys((*names, *([other] if other and (kind == "domain" or not names) else []))):
                label = LABELS[kind].replace("_", " ")
                if names and name == planned and (len(names) > 1 or name not in names):
                    label = "the domain in the operator file"
                elif len(names) > 1:
                    label += f" on port {', '.join(map(str, names[name]))}"
                for text in (noted.get("problems", {}).get(name), noted.get("leads", {}).get(name)):
                    if text:
                        yield f"{label}: {text}"

    def told_of(self, kind, problem, ports):
        """What to say of a name: whether it leads to the app. `problem` is what the proxy lacks for it."""
        if self.untold:
            return f"unchecked: {problem or 'the proxy is ready, but Tailscale does not tell whether it leads there'}"
        through = f"does not answer: {problem}" if problem else "answers"
        if ports and self.usual not in ports:  # A trial.
            through = f"on port {', '.join(map(str, ports))} it {through}"
        if kind == "old" and self.to_app:
            return f"leads to the app without the proxy{f'. {through.capitalize()}' if ports else ''}"
        if ports:
            return through
        if kind == "old" and self.view.at(self.usual).targets:
            return f"port {self.usual} leads to something else than this app"
        return f"not in use: {problem or 'ready'}"

    def problems(self):
        if self.untold:
            yield "Tailscale does not tell where its ports lead"
        for port, (had, *_) in sorted(self.now.owed.items()):
            its = "" if port == self.usual else f" --port {port}"
            again = f"address map{its}, or " if self.by_port or not its else ""  # Without a domain there is no `--port`.
            if self.untold:
                yield f"port {port} was not seen to have its address again after a change or a loss"
            elif had is None or port in self.ways:
                yield f"a change of port {port} did not end. Run {again}address unmap{its}"
            elif self.view.at(port).targets:
                yield f"port {port} leads to another program now. Run {again.replace(',', ' --replace,')}address unmap{its}"
            else:
                yield (f"no address is mapped on port {port}, which had one. Run {again}address unmap{its} "
                       f"if it needs none")
        if not self.now.owed and self.noted.ports != self.now.ports:
            yield "Tailscale leads its ports in another way than address left them. To take note of it, run address show"
