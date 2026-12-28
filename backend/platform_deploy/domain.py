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
    lines, problems, down = [], [settings.domain_problem] if settings.domain_problem else [], False
    if not settings.domain and not found.listening:
        return [("domain_problem", problem) for problem in problems], False
    names = found.names or {"domain": settings.domain, "old": noted.get("old")}
    listening = found.listening or {settings.proxy_port}
    usual = settings.https_port
    where = f"port {', '.join(map(str, sorted(found.ports)))}" if found.ports else "no port yet, so run address map"
    lines.append(("domain_mapped", where))
    for kind, name in names.items():
        if not name:
            continue
        looks = [proxy.look(installation, name, port, pair["release"]) for port in sorted(listening)]
        problem = next((seen.problem for seen in looks if seen.problem), None)
        lines.append((LABELS[kind], f"does not answer: {problem}" if problem else "answers"))
        down = down or bool(problem and found.ports)
        until = min((seen.until for seen in looks if seen.until), default=None)
        if until:
            lines.append((f"{LABELS[kind]}_certificate", f"until {datetime.fromtimestamp(until).astimezone():%Y-%m-%d}"))
            if until - time.time() < certificates.NEAR:
                problems.append(f"the certificate of the {LABELS[kind].replace('_', ' ')} ends in "
                                f"{max(0, int((until - time.time()) // 86400))} days and was not renewed")
    if found.switching:
        nothing_there, told = _cut_off(installation, found.switching[0])
        down = down or nothing_there
        problems.append(told)
    problems += [f"{LABELS[kind].replace('_', ' ')}: {text}" for kind, text in noted.get("problems", {}).items()]
    if not noted:
        problems.append("nothing has looked after the certificates yet")
    elif datetime.now().astimezone() - datetime.fromisoformat(noted["at"]) > SILENT:
        problems.append("nothing has looked after the certificates for a day")
    if noted.get("leads"):
        problems.append(noted["leads"])
    if found.ports and (settings.domain != found.names.get("domain")
                        or usual in found.ports and found.ports[usual] != settings.proxy_port):
        problems.append("the operator file says something else than the address in use. The address goes on as it is. "
                        "To change it, run address map")
    return [*lines, *(("domain_problem", problem) for problem in problems)], down


def _cut_off(installation, port):
    """After a kill in the middle of `address`, only Tailscale knows what is there."""
    again = f"a change of port {port} was cut off. Run the same address command again"
    try:
        served = address.look(installation.settings).at(port).targets
    except Problem:
        return True, f"{again}. Tailscale does not tell what is there now"
    return not served, again if served else f"no address is mapped on port {port}, because {again}"
