"""`address` and `status` through sequences of commands, refusals and kills, with a Tailscale that is only a dictionary.

After each step `status` has to name exactly the ports that had an address of the household and have none now. The runs
with the real programs are in `test_platform_h12.py`.
"""
from contextlib import nullcontext, suppress
import itertools
import json
import os
from pathlib import Path
import shutil
import subprocess
from types import SimpleNamespace

import pytest

from platform_deploy import address, certificates, domain, proxy
from platform_deploy.problems import DONE, FAILED, NO_WAY_BACK, UNUSABLE, Problem

WEB, TCP = "https", "tcp"
APP, PROXY = (WEB, "http://127.0.0.1:8010"), (TCP, "127.0.0.1:8011")
OTHER = (TCP, "127.0.0.1:22")
COMMANDS = {
    "map": {"action": "map"}, "trial": {"action": "map", "port": 8444}, "replace": {"action": "map", "replace": True},
    "without": {"action": "map", "without_domain": True}, "unmap": {"action": "unmap"},
    "end trial": {"action": "unmap", "port": 8444}, "show": {"action": "show"}}
FAULTS = {
    "well": {}, "no new one": {"refuse": {(WEB, "on"), (TCP, "on")}}, "no off": {"refuse": {(WEB, "off"), (TCP, "off")}},
    "silent": {"silent": True}, "silent, no new one": {"silent": True, "refuse": {(WEB, "on"), (TCP, "on")}},
    "killed after 1": {"kill": 1}, "killed after 2": {"kill": 2}, "look 3 fails": {"blind": 3}, "look 4 fails": {"blind": 4}}
STEPS = [(command, fault) for command in COMMANDS for fault in FAULTS if command != "show" or fault == "well"]


class Killed(BaseException):
    pass


class Tailscale:
    """What it serves on each port, and what goes wrong in this command."""

    def __init__(self, serves):
        self.serves = dict(serves)
        self.goes_wrong()

    def goes_wrong(self, refuse=(), silent=False, kill=None, blind=None):
        self.refuse, self.silent, self.kill, self.blind = refuse, silent, kill, blind
        self.changes = self.looks = 0

    def __call__(self, _, *words, **__):
        if words == ("serve", "status", "--json"):
            self.looks += 1
            silent = self.silent and self.changes or self.looks == self.blind
            return self._answer("not running" if silent else None, json.dumps({
                "TCP": {str(port): {"HTTPS": True} if kind == WEB else {"TCPForward": to}
                        for port, (kind, to) in self.serves.items()},
                "Web": {f"pc.example.ts.net:{port}": {"Handlers": {"/": {"Proxy": to}}}
                        for port, (kind, to) in self.serves.items() if kind == WEB}}))
        self.changes += 1
        problem = self._change(*words)
        if self.kill == self.changes:
            raise Killed
        return self._answer(problem)

    def _change(self, *words):
        option = next(word for word in words if word.startswith(("--https=", "--tcp=")))
        kind, port = option.removeprefix("--").split("=")
        there = self.serves.get(int(port), (None,))[0]
        if (kind, "off" if words[-1] == "off" else "on") in self.refuse:
            return "said no"
        if words[-1] == "off":
            if there != kind:
                return "does not exist"
            del self.serves[int(port)]
        elif there not in (None, kind):
            return "already serving"
        else:
            self.serves[int(port)] = kind, words[-1].removeprefix("tcp://")
        return None

    @staticmethod
    def _answer(problem, text=""):
        return subprocess.CompletedProcess((), 1 if problem else 0, "" if problem else text, problem or "")


class Home:
    """As much of an installation as `address` and `status` use."""

    def __init__(self, home, tailscale, name="stockpot.example.com"):
        self.home, self.run, self.tailscale = home, home / "run", tailscale
        self.run.mkdir()
        self.settings = SimpleNamespace(https_port=443, port=8010, proxy_port=8011, domain=name, domain_problem=None,
                                        tailscale="tailscale")

    def record(self):
        return {}

    def pair(self):
        return {"release": "one"}

    def one_at_a_time(self):
        return nullcontext()

    def command(self, command, fault="well"):
        """Its exit code and what it says. No exit code after a kill."""
        self.tailscale.goes_wrong(**FAULTS[fault])
        try:
            return address.address(self, **COMMANDS[command])[1], ""
        except Problem as exc:
            return exc.code, str(exc)
        except Killed:
            return None, ""
        finally:
            self.tailscale.goes_wrong()

    def status(self):
        lines, down = domain.status(self, self.pair())
        return " | ".join(text for name, text in lines if name == "domain_problem"), down


@pytest.fixture
def make(monkeypatch, tmp_path):
    monkeypatch.setattr(address, "ignore_signals", lambda: None)
    monkeypatch.setattr(address, "say", lambda _: None)
    monkeypatch.setattr(address.app, "health", lambda *_: ({}, None))
    monkeypatch.setattr(address.Address, "_wait_for_proxy", lambda *_: None)
    monkeypatch.setattr(certificates, "renew", lambda *_, **__: {"old": "pc.example.ts.net", "problems": {}, "leads": {}, "untold": None})
    monkeypatch.setattr(certificates, "noted", lambda _: {"old": "pc.example.ts.net", "at": "2999-01-01T00:00:00+00:00"})
    monkeypatch.setattr(proxy, "look", lambda *_, **__: proxy.Seen())
    monkeypatch.setattr(proxy, "write", lambda path, text: path.write_text(text))
    folder = Path("/dev/shm") if os.access("/dev/shm", os.W_OK) else tmp_path
    made = []

    def make(serves, **settings):
        path = folder / f"h12-{os.getpid()}-{len(made)}"
        path.mkdir()
        made.append(path)
        tailscale = Tailscale(serves)
        monkeypatch.setattr(address, "tailscale", tailscale)
        return Home(path, tailscale, **settings)

    yield make
    for path in made:
        shutil.rmtree(path, ignore_errors=True)


@pytest.mark.parametrize("start", ["the app", "nothing", "the proxy", "another program"])
def test_status_names_what_was_lost_after_any_two_commands(make, start):
    """A16–A20, A23, A32."""
    for steps in itertools.product(STEPS, repeat=2):
        home = make({"the app": {443: APP}, "nothing": {}, "the proxy": {443: APP}, "another program": {443: OTHER}}[start])
        if start == "the proxy":
            home.command("map")
        serves, had = home.tailscale.serves, {}
        for number, (command, fault) in enumerate(steps):
            told = start, steps[:number + 1]
            had |= {port: way for port, way in serves.items() if way in (APP, PROXY)}
            before, port = dict(serves), COMMANDS[command].get("port", 443)
            owned = had.get(port)
            code, says = home.command(command, fault)
            assert {place: way for place, way in serves.items() if place != port} == \
                {place: way for place, way in before.items() if place != port}, told
            if command in ("unmap", "end trial"):
                if code in (DONE, UNUSABLE):
                    had.pop(port, None)
                elif serves.get(port) is None:  # It did what the person asked for, so either is right to say.
                    break
            had |= {place: way for place, way in serves.items() if way in (APP, PROXY)}
            _outcome(home, command, port, owned, code, says, told)
            lost = {place for place in had if serves.get(place) not in (APP, PROXY)}
            problems, down = home.status()
            assert down == bool(lost), (told, lost, problems)
            assert all(f"port {place}" in problems for place in lost), (told, lost, problems)
            leads = {int(to.rpartition(":")[2]) for way in serves.values() if way == PROXY for to in way[1:]}
            assert leads <= set((proxy.plan(home, home.settings, 8010) or (0, ()))[1]), told
            home.command("show")  # A look takes nothing away.
            assert home.status()[1] == down, told


def _outcome(home, command, port, owned, code, says, told):
    """What the command says is true, and after exit 6 its last line works."""
    serves = home.tailscale.serves
    if code == DONE and command in ("map", "trial", "replace", "without"):
        assert serves[port] == (APP if command == "without" else PROXY), told
    if "is back" in says:
        assert code == FAILED and serves[port] == owned, (told, says)
    if code == NO_WAY_BACK:
        assert owned, (told, says)
        kept = dict(serves)
        home.tailscale(None, *says.partition("Run: tailscale ")[2].split())
        assert serves[port] == owned, (told, says)
        serves.clear()
        serves.update(kept)
    elif code and command not in ("unmap", "end trial"):
        assert not owned or port in serves, (told, says)


NAME, OTHER_NAME = "stockpot.example.com", "kitchen.example.com"


def test_a_port_keeps_its_name_until_it_is_switched(make):
    """A4, A16, A20, A34: with another domain in the operator file, only a switch that ended well changes the name of 443."""
    for steps in itertools.product(STEPS, repeat=2):
        home = make({443: APP})
        home.command("map")
        home.settings.domain, its, trial = OTHER_NAME, NAME, False
        for number, (command, fault) in enumerate(steps):
            code, says = home.command(command, fault)
            told = steps[:number + 1], says
            if code is None:  # Nothing tells whether a change that was killed got there. `status` says what to run.
                break
            if command == "trial":
                trial = True
            elif command == "end trial" and code == DONE:
                trial = False
            elif code == DONE and command != "show":
                its = {"map": OTHER_NAME, "replace": OTHER_NAME}.get(command)
            noted, serves = proxy.layout(home), home.tailscale.serves
            if serves.get(443) == PROXY and its:
                assert noted.names[443]["domain"] == its, told
                assert its in noted.every("domain"), told
            home.command("show")
            if not trial and serves.get(443) == PROXY and its:
                assert ("the operator file says something else" in home.status()[0]) == (its == NAME), told
                assert list(proxy.layout(home).every("domain")) == [its], told


def test_trouble_of_a_name_that_was_left_is_not_told_of_the_new_one(make, monkeypatch):
    """A24, A33."""
    home = make({443: APP})
    home.command("map")
    home.settings.domain = OTHER_NAME
    found = {"old": "pc.example.ts.net", "problems": {NAME: "no certificate"}, "leads": {NAME: "no address"}, "untold": None,
             "at": "2999-01-01T00:00:00+00:00"}
    monkeypatch.setattr(certificates, "renew", lambda *_, **__: found)
    monkeypatch.setattr(certificates, "noted", lambda _: found)
    assert "domain: no certificate" in home.status()[0] and "domain: no address" in home.status()[0]
    lines, code = address.address(home, "map")
    assert code == DONE and "domain_problem" not in dict(lines) and home.status() == ("", False)
    home.settings.domain = NAME
    problems, _ = home.status()
    assert "the domain in the operator file: no certificate" in problems and "domain: no certificate" not in problems.replace(
        "the domain in the operator file: no certificate", "")


def test_a_trial_of_another_domain_has_lines_of_its_own(make, monkeypatch):
    """A25, A32: what is wrong with one name is not told of the other."""
    home = make({443: APP})
    home.command("map")
    home.settings.domain = OTHER_NAME
    home.command("trial")
    monkeypatch.setattr(proxy, "look", lambda _, name, *__: proxy.Seen(problem="it is gone" if name == NAME else None))
    lines, down = domain.status(home, home.pair())
    assert [text for name, text in lines if name == "domain"] == ["does not answer: it is gone", "on port 8444 it answers"]
    assert [text for name, text in lines if name == "old_address"] == ["answers"] and down
    shown = dict.fromkeys(text for name, text in address.address(home, "show")[0] if name == "address")
    through = "leads to http://127.0.0.1:8010 through the proxy"
    assert f"https://{NAME}/ {through}" in shown and f"https://{OTHER_NAME}:8444/ {through}" in shown


@pytest.mark.parametrize("command", ["map", "without"])
@pytest.mark.parametrize("first", ["killed after 1", "no new one"])
def test_a_second_refusal_still_says_how_to_get_the_address_back(make, first, command):
    """A17, A19."""
    home = make({443: APP})
    home.command("map", first)
    home.tailscale.serves.pop(443, None)
    code, says = home.command(command, "no new one")
    assert code == NO_WAY_BACK and says.endswith("Run: tailscale serve --bg --https=443 http://127.0.0.1:8010")
    assert home.status() == ("no address is mapped on port 443, which had one. Run address map, or address unmap if it "
                             "needs none", True)
    assert home.command("unmap")[0] == DONE and home.status() == ("", False)


@pytest.mark.parametrize("serves, command, fault, code, after", [
    ({443: APP}, "map", "no new one", FAILED, {443: APP}),
    ({}, "map", "well", DONE, {443: APP}),
    ({}, "map", "no new one", FAILED, {}),
    ({443: OTHER}, "map", "well", UNUSABLE, {443: OTHER}),
    ({443: OTHER}, "replace", "well", FAILED, {443: OTHER}),
    ({443: PROXY}, "map", "well", UNUSABLE, {443: PROXY}),
    ({443: PROXY}, "replace", "well", FAILED, {443: PROXY}),
    ({443: (WEB, "http://127.0.0.1:9")}, "replace", "well", DONE, {443: APP}),
    ({443: APP}, "unmap", "well", DONE, {}),
    ({443: APP}, "unmap", "no off", FAILED, {443: APP}),
    ({443: OTHER}, "unmap", "well", UNUSABLE, {443: OTHER}),
])
def test_without_a_domain_each_command_does_what_it_did(make, serves, command, fault, code, after):
    """A9: the exit code and the ports are those of the release before this ticket, and nothing is noted."""
    home = make(serves, name=None)
    assert home.command(command, fault)[0] == code
    assert home.tailscale.serves == after
    assert not (home.home / "proxy").exists() and home.status() == ("", False)


def test_a_refused_off_is_the_reason(make):
    home = make({443: APP})
    assert "said no" in home.command("map", "no off")[1]


def test_another_program_after_the_proxy_is_named(make):
    """A23, A32: until the person takes the port back or gives it up."""
    home = make({443: APP})
    home.command("map")
    home.tailscale.serves[443] = OTHER
    problems, down = home.status()
    assert down and "port 443 leads to another program now" in problems
    lines = dict(domain.status(home, home.pair())[0])
    assert lines["old_address"] == "port 443 leads to something else than this app"
    assert home.command("unmap")[0] == UNUSABLE and home.tailscale.serves == {443: OTHER}
    assert not home.status()[1]


def test_a_full_disk_does_not_stop_the_way_back(make, monkeypatch):
    """A21."""
    home = make({443: APP})
    home.command("map")

    def full(*_):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(proxy, "write", full)
    assert home.command("without")[0] == DONE and home.tailscale.serves == {443: APP}
    with suppress(OSError):
        home.command("map")
    assert home.tailscale.serves == {443: APP}
