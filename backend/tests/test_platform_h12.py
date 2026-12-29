"""H12: a domain of the household. Tailscale, `lego` and the certificate authority are pretended. Linux only."""
import asyncio
from contextlib import closing, suppress
import hashlib
import http.client
import http.server
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tarfile
from threading import Event, Thread
import time

import pytest

from platform_deploy import address, certificates, domain, processes, proxy, settings as operator
from platform_deploy.installation import Installation
from platform_deploy.problems import DONE, FAILED, IN_USE, NO_WAY_BACK, UNUSABLE
from tests.fake_github import FakeGitHub
from tests.fake_names import DOMAIN, LEGO, MINE, OLD, TAILSCALE, TOKEN, Authority, fill, write_wish
from tests.household import BACKEND, ROOT, Checkout, Household, built_once, free_port, until
from tests.test_platform_h10 import READ, is_now
from tests.test_platform_h11 import Kitchen

SETTINGS = ("STOCKPOT_DOMAIN", "STOCKPOT_DNS_TOKEN_FILE", "STOCKPOT_PROXY_PORT")
DEPLOY = "backend/platform_deploy"


# --- What every test starts from ---------------------------------------------------------

@pytest.fixture(scope="session")
def start(tmp_path_factory):
    """A checkout whose code trusts the invented authority, and a home that is not running."""
    def build(folder):
        authority = Authority(folder / "authority")
        checkout = Checkout(folder / "checkout", files={f"{DEPLOY}/proxy.py": lambda text: _once(
            text, "AUTHORITIES = None", f"AUTHORITIES = {str(authority.file)!r}")})
        household = Household(folder / "installed", checkout)
        household.install()
        first = checkout.first
        broken = checkout.commit({f"{DEPLOY}/proxy.py": lambda text: _once(
            text, "def run(installation):\n", "def run(installation):\n    raise SystemExit(1)\n")}, base=first)
        newer = checkout.commit({"frontend/page": "second page\n"}, base=first)
        return {"first": first, "newer": newer, "broken": broken, "older": _without_the_ticket(checkout)}
    return built_once(tmp_path_factory, "h12", build)


def _once(text, old, new):
    assert text.count(old) == 1, old
    return text.replace(old, new)


def _without_the_ticket(checkout):
    """A release as from before: it knows no setting of the domain, and has no proxy by that name."""
    checkout.git("mv", f"{DEPLOY}/proxy.py", f"{DEPLOY}/later.py")
    files = {f"{DEPLOY}/settings.py": lambda text: _once(_once(_once(
        text, "COPIES, DOMAIN, TOKEN_FILE,", "COPIES,"), '    "STOCKPOT_PROXY_PORT": "8011",\n', ""),
        "domain, token_file, proxy_port, domain_problem = _of_the_domain(values, path)",
        "domain, token_file, proxy_port, domain_problem = None, path, 8011, None")}
    for path in (checkout.path / DEPLOY).glob("*.py"):
        if re.search(r"\bproxy\b", path.read_text()) and path.name != "later.py":
            files.setdefault(f"{DEPLOY}/{path.name}", lambda text: text)
    change = {name: (lambda text, edit=edit: re.sub(
        r"(from platform_deploy import (?:\([^)]*?|.*?))\bproxy\b", r"\1later as proxy", edit(text), count=1))
              for name, edit in files.items()}
    return checkout.commit(change)


@pytest.fixture(scope="session")
def authority(start):
    return Authority(start[0] / "authority")


@pytest.fixture(scope="session")
def checkout(start, tmp_path_factory):
    path = tmp_path_factory.mktemp("h12") / "checkout"
    shutil.copytree(start[0] / "checkout", path, symlinks=True)
    return Checkout(path, start[1]["first"])


@pytest.fixture(scope="session")
def releases(start):
    return start[1]


class Named(Household):
    """A home with the stand-ins for a domain. Without `with_domain` it knows nothing of one."""

    def __init__(self, base, checkout, authority):
        super().__init__(base, checkout)
        self.authority, self.proxy_port = authority, free_port()
        fake = base / "bin/tailscale"
        fake.write_text(fill(TAILSCALE, base, authority))
        fake.chmod(0o755)
        self.serves({"TCP": {"443": {"HTTPS": True}}, "Web": {f"{OLD}:443": {"Handlers": {"/": {"Proxy": self.app}}}}})
        self.wish()

    @property
    def app(self):
        return f"http://127.0.0.1:{self.port}"

    @property
    def through_proxy(self):
        return {"TCPForward": f"127.0.0.1:{self.proxy_port}"}

    def wish(self, **wish):
        write_wish(self.base, **wish)

    def serves(self, state=None):
        path = self.base / "serve.json"
        if state is not None:
            path.write_text(json.dumps(state))
        return json.loads(path.read_text())

    def with_domain(self, **settings):
        token, folder = self.base / "dns-token", self.home / "proxy"
        token.write_text(TOKEN + "\n")
        token.chmod(0o600)
        folder.mkdir(mode=0o700, exist_ok=True)
        (folder / f"lego-{certificates.LEGO}").write_text(fill(LEGO, self.base, self.authority))
        (folder / f"lego-{certificates.LEGO}").chmod(0o700)
        self.set(**{"STOCKPOT_DOMAIN": DOMAIN, "STOCKPOT_PROXY_PORT": str(self.proxy_port), **settings})
        return self

    def without_domain(self):
        self.set(**dict.fromkeys(SETTINGS))

    def mapped(self):
        """Running, with the usual port through the proxy."""
        self.with_domain()
        self.run()
        self.do("address", "map")
        return self

    def phone(self, name, port=443, method="GET", path="/api/health", body=None, headers=None):
        """What a phone of the tailnet gets at https://<name>:<port>. The status and the text of the answer."""
        served = self.serves()
        forward = served["TCP"][str(port)].get("TCPForward")
        if not forward:  # Tailscale ends TLS itself, for its own name only.
            assert name == OLD
            target = served["Web"][f"{OLD}:{port}"]["Handlers"]["/"]["Proxy"]
            connection = http.client.HTTPConnection(target.removeprefix("http://"), timeout=20)
        else:
            connection = http.client.HTTPConnection("127.0.0.1", timeout=20)
            connection.sock = secured(int(forward.rpartition(":")[2]), name, self.authority)
        with closing(connection):
            connection.request(method, path, body=body, headers=headers or {})
            answer = connection.getresponse()
            return answer.status, answer.read().decode()

    def answers(self, name, port=443):
        try:
            status, text = self.phone(name, port)
            return json.loads(text)["build"] if status == 200 else None
        except (OSError, KeyError, ValueError, AssertionError, http.client.HTTPException):
            return None

    def both_answer(self, release=None, port=443):
        wanted = release or self.record()["pairs"][-1]["release"]
        until(lambda: self.answers(DOMAIN, port) == wanted and self.answers(OLD, port) == wanted, 60,
              f"both names to answer\n{self.logs()}")

    def certificate(self, name):
        return self.home / "proxy" / f"{hashlib.sha256(name.encode()).hexdigest()[:20]}.pem"

    @property
    def installation(self):
        return Installation(operator.load(str(self.file)))

    def called(self, program):
        path = self.base / "called"
        return [words[1:] for line in (path.read_text().splitlines() if path.exists() else [])
                if (words := json.loads(line))[0] == program]


def secured(port, name, authority, **options):
    """A connection as a phone makes it: it trusts the authority and wants a certificate for this name."""
    context = ssl.create_default_context(cafile=str(authority.file))
    plain = socket.create_connection(("127.0.0.1", port), 10)
    try:
        return context.wrap_socket(plain, server_hostname=name, **options)
    except BaseException:
        plain.close()
        raise


@pytest.fixture
def household(start, checkout, authority, tmp_path):
    """Installed and not running. Tailscale leads 443 to the app, as before this ticket."""
    made = Named(tmp_path / "place", checkout, authority)
    shutil.copytree(start[0] / "installed/stockpot", made.home, symlinks=True)
    yield made
    made.close()


# --- Both addresses ------------------------------------------------------------------------

def test_map_gives_both_addresses(household):
    """A1, A2: the old name goes on, and a session of before stays."""
    household.run()
    token = household.register()
    household.save_recipe(token, "Soup")
    session = {"Authorization": f"Bearer {token}"}
    assert household.phone(OLD, path="/api/recipes", headers=session)[0] == 200
    household.with_domain()
    done = household.try_to("address", "map")
    assert done.returncode == DONE, done.stderr + household.logs()
    for found in (done, household.try_to("address", "show")):
        for name in (DOMAIN, OLD):
            assert f"address: https://{name}/ leads to {household.app} through the proxy" in found.stdout
        assert "funnel: off" in found.stdout
    assert household.serves() == {"TCP": {"443": household.through_proxy}, "Web": {}}
    household.both_answer()
    for name in (DOMAIN, OLD):
        status, text = household.phone(name, path="/api/recipes", headers=session)
        assert status == 200 and "Soup" in text
        assert household.phone(name, path="/")[1].startswith("<html>")
    assert household.do("address", "map")  # Again changes nothing.
    assert household.serves()["TCP"] == {"443": household.through_proxy}
    found = household.status(code=0)
    assert (found["domain"], found["old_address"]) == ("answers", "answers")


def test_without_a_domain_nothing_is_new(household):
    """A9."""
    household.run()
    assert not household.pids("proxy") and not household.pids("certificates")
    assert not [line for line in household.status() if line.startswith(("domain", "old_address"))]
    household.do("address", "unmap")
    household.do("address", "map")
    household.do("address", "show")
    assert household.answers(OLD)
    assert household.called("tailscale") and not household.called("lego")
    assert {words[0][0] for words in household.called("tailscale")} == {"serve"}
    assert not (household.home / "proxy").exists()
    assert household.try_to("address", "map", "--port", "8444").returncode == UNUSABLE
    assert not (household.home / "run/proxy.log").exists()


def test_the_proxy_listens_on_loopback_only(household):
    """A3."""
    household.mapped()
    assert {place for place, _ in processes.listeners(household.proxy_port)} == {"0100007F"}
    with pytest.raises(OSError):
        secured(household.proxy_port, "someone.example.org", household.authority)
    with pytest.raises(OSError), closing(http.client.HTTPConnection("127.0.0.1", household.proxy_port, timeout=5)) as plain:
        plain.request("GET", "/api/health")
        plain.getresponse().read()


def test_funnel_stops_the_new_layout_too(household):
    """A3."""
    household.with_domain()
    household.run()
    before = {**household.serves(), "AllowFunnel": {f"{OLD}:443": True}}
    household.serves(before)
    for command in (("map",), ("map", "--port", "8444"), ("map", "--without-domain")):
        done = household.try_to("address", *command)
        assert done.returncode == FAILED and "Funnel" in done.stderr
    assert household.serves() == before
    assert not [words for words in household.called("tailscale") if "funnel" in words[0]]


# --- The bytes that go through -----------------------------------------------------------------

class Echo(http.server.BaseHTTPRequestHandler):
    """An app that tells what arrived, and answers slowly or largely when asked to."""
    protocol_version = "HTTP/1.1"
    big = os.urandom(1024 * 1024) * 25

    def do_POST(self):
        digest, left = hashlib.sha256(), int(self.headers["Content-Length"])
        self.server.first.append(self.rfile.read(1))
        digest.update(self.server.first[-1])
        left -= 1
        while left:
            part = self.rfile.read(min(left, 65536))
            left -= len(part)
            digest.update(part)
        self._answer(digest.hexdigest().encode())

    def do_GET(self):
        if self.path == "/slow":
            self.server.go_on.wait(30)
        self._answer(self.big if self.path == "/big" else b"here")

    def _answer(self, content):
        self.send_response(200)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, *_):
        pass


@pytest.fixture
def passed(authority, tmp_path, monkeypatch):
    """The proxy alone, in this process, in front of an app that echoes."""
    monkeypatch.setattr(proxy, "AUTHORITIES", str(authority.file))
    app = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Echo)
    app.first, app.go_on, app.daemon_threads = [], Event(), True
    Thread(target=app.serve_forever, daemon=True).start()
    file = tmp_path / "operator.env"
    file.write_text(f"STOCKPOT_HOME={tmp_path / 'home'}\nSTOCKPOT_PORT={app.server_port}\nSTOCKPOT_DOMAIN={DOMAIN}\n"
                    f"STOCKPOT_PROXY_PORT={free_port()}\n")
    file.chmod(0o600)
    installation = Installation(operator.load(str(file)))
    (tmp_path / "home").mkdir()
    for name in (DOMAIN, OLD):
        put(installation, name, authority)
    code = f"""
import sys
from platform_deploy import proxy, settings
from platform_deploy.installation import Installation
proxy.run(Installation(settings.load({str(file)!r})))"""
    port = installation.settings.proxy_port
    process = subprocess.Popen([sys.executable, "-c", code], cwd=BACKEND, env={
        **os.environ, proxy.PLAN: json.dumps([app.server_port, [port]])})
    until(lambda: processes.listeners(port), message="the proxy")
    installation.app, installation.pid = app, process.pid
    yield installation
    process.terminate()
    assert process.wait(20) == 0
    app.go_on.set()
    app.shutdown()
    app.server_close()


def put(installation, name, authority, days=90):
    proxy.folder(installation)
    certificates._put(installation, name, "".join(authority.issue(installation.home.parent / "made", name, days)).encode())


def through(installation, name, authority):
    connection = http.client.HTTPConnection("127.0.0.1", timeout=60)
    connection.sock = secured(installation.settings.proxy_port, name, authority)
    return closing(connection)


@pytest.mark.parametrize("name", [DOMAIN, OLD])
def test_large_bodies_pass_whole(passed, authority, name):
    """A11."""
    photo = os.urandom(10 * 1024 * 1024)
    with through(passed, name, authority) as phone:
        phone.request("POST", "/photo", body=photo)
        assert phone.getresponse().read().decode() == hashlib.sha256(photo).hexdigest()
        phone.request("GET", "/big")  # On the same connection.
        assert hashlib.sha256(phone.getresponse().read()).digest() == hashlib.sha256(Echo.big).digest()


def test_a_slow_phone_gets_the_end_too(passed, authority):
    """A11: the app has closed its side long before the last part is read."""
    with secured(passed.settings.proxy_port, DOMAIN, authority) as phone:
        phone.sendall(b"GET /big HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        time.sleep(7)
        content = b""
        while part := phone.recv(1024 * 1024):
            content += part
    assert content.partition(b"\r\n\r\n")[2] == Echo.big


def test_a_body_is_passed_on_as_it_arrives(passed, authority):
    """A12."""
    with secured(passed.settings.proxy_port, DOMAIN, authority) as phone:
        phone.sendall(b"POST /photo HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\na")
        until(lambda: passed.app.first == [b"a"], 10, "the first part")
        phone.sendall(b"b")
        answer = b""
        while hashlib.sha256(b"ab").hexdigest().encode() not in answer:
            assert (part := phone.recv(4096)), answer
            answer += part


def test_the_proxy_sets_no_time_limit(passed, authority):
    """A13. Three minutes are rehearsed. Here nothing is said for longer than any limit of a connection's start."""
    assert proxy.SILENT_SECONDS >= 3600
    with through(passed, DOMAIN, authority) as phone:
        phone.request("GET", "/slow")
        time.sleep(3)
        passed.app.go_on.set()
        assert phone.getresponse().read() == b"here"


def test_cut_off_connections_leave_nothing_open(passed, authority):
    """A14: half of them in the handshake or in the middle of a body."""
    def files():
        return len(os.listdir(f"/proc/{passed.pid}/fd"))

    port = passed.settings.proxy_port
    with secured(port, DOMAIN, authority):
        pass
    before = files()
    for number in range(1000):
        if number % 4 == 0:
            plain = socket.create_connection(("127.0.0.1", port), 10)
            plain.sendall(b"\x16\x03\x01")
        else:
            plain = secured(port, DOMAIN, authority)
            if number % 4 != 1:
                plain.sendall(b"POST /photo HTTP/1.1\r\nHost: x\r\nContent-Length: 200\r\n\r\nab")
        plain.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, b"\1\0\0\0\0\0\0\0")  # Gone without a goodbye.
        plain.close()
    until(lambda: files() <= before, 60, "the files to be closed")
    with through(passed, DOMAIN, authority) as phone:
        phone.request("GET", "/")
        assert phone.getresponse().read() == b"here"


def test_an_app_that_is_down_is_told(passed, authority):
    passed.app.shutdown()
    passed.app.server_close()
    with through(passed, DOMAIN, authority) as phone:
        phone.request("GET", "/")
        assert phone.getresponse().status == 502


def test_a_phone_that_is_silent_for_long_is_let_go(monkeypatch):
    """So that phones that vanished do not use up the connections."""
    monkeypatch.setattr(proxy, "SILENT_SECONDS", -1)
    waited = []

    async def wait(ways, timeout, return_when):
        waited.append(timeout)
        return set(), ways

    async def scenario():
        async def app(reader, writer):
            assert await reader.read() == b""
            writer.close()
            gone.set()

        gone = asyncio.Event()
        server = await asyncio.start_server(app, "127.0.0.1", 0)
        front = await asyncio.start_server(proxy.PassOn(server.sockets[0].getsockname()[1]), "127.0.0.1", 0)
        monkeypatch.setattr(proxy.asyncio, "wait", wait)
        reader, writer = await asyncio.open_connection(*front.sockets[0].getsockname())
        assert await asyncio.wait_for(reader.read(), 10) == b""
        await asyncio.wait_for(gone.wait(), 10)
        writer.close()
        front.close()
        server.close()

    asyncio.run(scenario())
    assert waited == [60]


# --- The switch and the way back ---------------------------------------------------------------------

@pytest.mark.long
@pytest.mark.parametrize("wish, says", [
    ({"lego_fails": True}, "domain"), ({"lego_name": "other.example.com"}, "another name"),
    ({"cert_fails": True}, "old"), ({"tailscale_down": True}, "gave no answer")])
def test_nothing_changes_before_both_names_answer(household, wish, says):
    """A15."""
    household.with_domain()
    household.wish(**wish)
    household.run()
    before = household.serves()
    done = household.try_to("address", "map")
    assert done.returncode == FAILED and says in done.stderr, done.stderr
    assert household.serves() == before
    assert household.answers(OLD)
    assert not [words for words in household.called("tailscale") if "--bg" in words[0] or "off" in words[0]]


@pytest.mark.long
def test_no_proxy_no_switch(household):
    """A15, A31: another program has the port of the proxy."""
    household.with_domain()
    with socket.create_server(("127.0.0.1", household.proxy_port)):
        household.run()
        done = household.try_to("address", "map")
        assert done.returncode == FAILED and f"another program has port {household.proxy_port}" in done.stderr
        found = household.status(code=0)
        assert found["domain"].startswith("not in use: another program has port")
        assert found["old_address"] == "leads to the app without the proxy"
    assert household.answers(OLD)
    household.do("address", "map")
    household.both_answer()


def test_one_command_back_needs_nothing_else(household):
    """A6, A21: with the proxy, the app, Cloudflare and the setting gone."""
    household.mapped()
    household.wish(lego_fails=True, cert_fails=True)
    household.without_domain()
    household.do("stop")
    assert not household.pids("proxy") and not household.pids("app")
    found = household.do("address", "map", "--without-domain")
    assert found["address"] == f"https://{OLD}/ leads to {household.app}"
    assert household.serves() == {
        "TCP": {"443": {"HTTPS": True}}, "Web": {f"{OLD}:443": {"Handlers": {"/": {"Proxy": household.app}}}}}
    household.do("start")
    assert household.answers(OLD)
    until(lambda: not household.pids("proxy"), message="the proxy to end")
    assert not [line for line in household.status() if line.startswith("domain")]


def test_the_way_back_leaves_the_app_running(household):
    """A6: also while the domain is still in the operator file."""
    household.mapped()
    app = household.pids("app")
    household.do("address", "map", "--without-domain")
    assert household.answers(OLD) and household.pids("app") == app
    found = household.status(code=0)
    assert found["domain_mapped"].startswith("no port yet") and found["domain"] == "not in use: ready"
    assert found["old_address"] == "leads to the app without the proxy"


@pytest.mark.parametrize("there", [True, False])
def test_a_refused_switch_goes_back(household, there):
    """A16: from either layout to the other."""
    household.mapped() if there else household.with_domain().run()
    before = household.serves()
    household.wish(refuse=["https on"] if there else ["tcp on"])
    done = household.try_to("address", "map", *(["--without-domain"] if there else []))
    assert done.returncode == FAILED and "The layout from before is back" in done.stderr, done.stderr
    assert household.serves()["TCP"] == before["TCP"]
    assert household.answers(OLD)
    household.wish()
    assert not json.loads((household.home / "proxy/layout.json").read_text())["owed"]


def test_a_failed_way_back_says_what_to_run(household):
    """A17."""
    household.with_domain()
    household.run()
    household.wish(refuse=["tcp on", "https on"])
    done = household.try_to("address", "map")
    assert done.returncode == NO_WAY_BACK, done.stderr
    command = done.stderr.partition("Run: ")[2].strip()
    assert command.endswith(f"serve --bg --https=443 {household.app}")
    assert household.serves()["TCP"] == {}
    household.wish()
    subprocess.run(command.split(), check=True)
    assert household.answers(OLD)


@pytest.mark.parametrize("signum", [signal.SIGINT, signal.SIGHUP, signal.SIGTERM])
def test_a_cut_off_switch_leaves_one_layout(household, signum):
    """A18: in the gap between the two."""
    household.with_domain()
    household.run()
    household.do("address", "show")
    household.wish(serve_seconds=0.5)
    process = household.begin("address", "map")
    until(lambda: household.serves()["TCP"] == {}, message="the gap")
    process.send_signal(signum)
    said, _ = process.communicate(timeout=60)
    assert process.returncode == DONE, said
    assert household.serves()["TCP"] == {"443": household.through_proxy}
    household.both_answer()


def test_a_killed_switch_is_finished_by_the_next_map(household):
    """A19."""
    household.with_domain()
    household.run()
    household.wish(after_serve_seconds=2)
    process = household.begin("address", "map")
    until(lambda: household.serves()["TCP"] == {}, message="the gap")
    process.kill()
    process.wait()
    process.stdout.close()
    household.wish()
    said = household.try_to("status")
    assert said.returncode == FAILED and "domain_problem: no address is mapped on port 443" in said.stdout
    household.do("address", "show")  # A look does not take that away.
    assert household.try_to("status").stdout == said.stdout
    household.wish(refuse=["tcp on", "https on"])  # Nor does a refusal, or a trial beside it.
    again = household.try_to("address", "map")
    assert again.returncode == NO_WAY_BACK and f"serve --bg --https=443 {household.app}" in again.stderr
    assert household.try_to("address", "map", "--port", "8444").returncode == FAILED
    assert household.try_to("status").stdout == said.stdout
    household.wish()
    household.do("address", "map")
    household.both_answer()
    until(lambda: household.try_to("status").returncode == DONE, 30, "the status to be well")
    assert "443, which had one" not in household.try_to("status").stdout


@pytest.mark.parametrize("how", ["killed", "refused"])
def test_a_move_to_another_proxy_port_keeps_the_old_one(household, how):
    """A16, A18, A34: until Tailscale is seen to lead to the new one."""
    household.mapped()
    before = household.serves()
    household.proxy_port = free_port()
    household.set(STOCKPOT_PROXY_PORT=str(household.proxy_port))
    until(lambda: processes.listeners(household.proxy_port), message="the proxy on the new port")
    if how == "killed":
        household.wish(serve_seconds=5)
        process = household.begin("address", "map")
        until(lambda: [words for words in household.called("tailscale") if f"tcp://127.0.0.1:{household.proxy_port}" in words[0]],
              message="Tailscale to be asked")
        process.kill()
        process.communicate()
        subprocess.run(["pkill", "-f", str(household.base / "bin/tailscale")])
    else:
        household.wish(refuse=["tcp on"])
        done = household.try_to("address", "map")
        assert done.returncode == FAILED and "from before is back" in done.stderr
    household.wish()
    assert household.serves() == before
    household.both_answer()
    household.do("stop")
    household.do("start")
    household.both_answer()
    if how == "killed":
        assert "a change of port 443 did not end" in household.try_to("status").stdout
    household.do("address", "map")
    household.both_answer()
    assert household.serves()["TCP"]["443"] == household.through_proxy != before["TCP"]["443"]
    household.do("address", "map", "--without-domain")
    assert household.answers(OLD)


@pytest.mark.parametrize("port", ["443", "8444"])
def test_a_refusal_where_nothing_was_mapped_loses_nothing(household, port):
    """A9, A17: there is no way back to speak of, with the domain or without."""
    if port == "8444":
        household.with_domain()
    else:
        household.serves({"TCP": {}, "Web": {}})
    household.run()
    before = household.serves()
    household.wish(refuse=["tcp on", "https on"])
    done = household.try_to("address", "map", *(["--port", port] if port == "8444" else []))
    assert done.returncode == FAILED and "Tailscale refused" in done.stderr and "way back" not in done.stderr
    assert household.serves() == before
    assert f"port {port}" not in household.try_to("status").stdout


def test_without_a_domain_no_forward_is_ours(household):
    """A9, A23: also one that leads to the port that the proxy would have."""
    household.set(STOCKPOT_PROXY_PORT=str(household.proxy_port))
    household.run()
    for port in ("443", "9000"):
        other = {"TCP": {port: household.through_proxy}, "Web": {}}
        household.serves(other)
        assert household.try_to("address", "show").returncode == (FAILED if port == "443" else DONE)
        assert household.try_to("address", "map").returncode == (UNUSABLE if port == "443" else DONE)
        assert household.serves()["TCP"][port] == household.through_proxy
    assert not (household.home / "proxy/layout.json").exists() and not household.pids("proxy")


def test_status_asks_tailscale_where_it_leads(household):
    """A32: a note of `address` is no proof that a name still leads anywhere."""
    household.mapped()
    well = household.serves()
    direct = {"TCP": {"443": {"HTTPS": True}}, "Web": {f"{OLD}:443": {"Handlers": {"/": {"Proxy": household.app}}}}}
    household.serves(direct)
    said = household.try_to("status")
    assert said.returncode == DONE and "domain: not in use" in said.stdout and "run address show" in said.stdout
    assert "old_address: leads to the app without the proxy" in said.stdout
    household.do("address", "show")
    assert "run address show" not in household.try_to("status").stdout
    household.serves(well)
    household.do("address", "show")
    household.serves({"TCP": {}, "Web": {}})
    said = household.try_to("status")
    assert said.returncode == FAILED and "no address is mapped on port 443" in said.stdout and "answers" not in said.stdout
    household.serves(well)
    household.wish(tailscale_down=True)
    said = household.try_to("status")
    assert "domain: unchecked" in said.stdout and "old_address: unchecked" in said.stdout
    assert "domain_problem: Tailscale does not tell" in said.stdout


@pytest.mark.long
def test_a_port_that_was_taken_is_tried_again(household):
    """A5, A34: also while the proxy already listens on another one."""
    household.mapped()
    old, household.proxy_port = household.proxy_port, free_port()
    household.do("stop")
    household.set(STOCKPOT_PROXY_PORT=str(household.proxy_port))
    with socket.create_server(("127.0.0.1", old)):
        household.do("start")
        until(lambda: processes.listeners(household.proxy_port), message="the proxy on its new port")
        assert not household.answers(OLD)
    household.both_answer()


def test_one_address_command_at_a_time(household):
    household.run()
    with address._alone(household.installation):
        assert household.try_to("address", "map").returncode == IN_USE
        household.do("address", "show")


def test_a_trial_leaves_the_usual_port_alone(household):
    """A20."""
    household.with_domain()
    household.run()
    before = household.serves()
    found = household.try_to("address", "map", "--port", "8444").stdout
    assert f"address: https://{DOMAIN}:8444/ leads to {household.app} through the proxy" in found
    assert f"address: https://{OLD}/ leads to {household.app}\n" in found
    household.both_answer(port=8444)
    now = household.serves()
    assert now["TCP"] == {**before["TCP"], "8444": household.through_proxy} and now["Web"] == before["Web"]
    assert "port 8444" in household.status()["domain_mapped"]
    household.do("address", "unmap", "--port", "8444")
    assert household.serves() == before
    assert household.answers(OLD)


def test_no_switch_during_another_change(household, releases):
    """A22."""
    household.with_domain()
    household.run()
    before = household.serves()
    with household.installation.one_at_a_time():
        assert household.try_to("address", "map").returncode == IN_USE
    household.do("stop")
    household.update(releases["newer"])
    done = household.try_to("address", "map")
    assert done.returncode == IN_USE and "not confirmed" in done.stderr
    assert household.serves() == before


def test_another_program_keeps_its_port(household):
    """A23."""
    household.with_domain()
    household.run()
    theirs = {"TCP": {"443": {"TCPForward": "127.0.0.1:22"}, "8443": {"HTTPS": True}},
              "Web": {f"{OLD}:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8767"}}}}}
    household.serves(theirs)
    for command in ("map", "unmap"):
        assert household.try_to("address", command).returncode == UNUSABLE
    done = household.try_to("address", "map", "--port", "8443")
    assert done.returncode == UNUSABLE and "127.0.0.1:8767" in done.stderr
    assert household.serves() == theirs
    household.do("address", "map", "--replace")
    household.both_answer()
    household.do("address", "unmap")
    assert household.serves() == {**theirs, "TCP": {"8443": {"HTTPS": True}}}


# --- Certificates --------------------------------------------------------------------------------------

@pytest.fixture
def alone(household, authority, monkeypatch):
    """The installation with its domain, looked at from this process and not running."""
    monkeypatch.setattr(proxy, "AUTHORITIES", str(authority.file))
    monkeypatch.setattr(certificates, "_addresses_of", lambda _: {MINE})
    household.with_domain()
    return household


def test_a_certificate_near_its_end_is_renewed(alone):
    """A4."""
    certificates.renew(alone.installation)
    first = alone.certificate(DOMAIN).read_bytes()
    assert not certificates.renew(alone.installation)["problems"]
    assert alone.certificate(DOMAIN).read_bytes() == first and len(alone.called("lego")) == 1
    alone.wish(lego_days=29)
    alone.certificate(DOMAIN).unlink()
    certificates.renew(alone.installation)
    short = alone.certificate(DOMAIN).read_bytes()
    alone.wish()
    assert not certificates.renew(alone.installation)["problems"]
    assert alone.certificate(DOMAIN).read_bytes() not in (first, short)
    # Tailscale is asked each time, so that a way that is broken shows long before the end.
    asked = [words[0] for words in alone.called("tailscale") if words[0][0] == "cert"]
    assert len(asked) == 4 and {"--min-validity=720h", "--key-file=-", "--cert-file=-"} < set(asked[0])


def test_a_failed_renewal_is_named_at_once(household):
    """A24, A32: from the first failure, for either one, and it changes no exit code."""
    household.wish(lego_days=29, old_days=90)
    household.mapped()
    assert "run/certificates.log" not in household.try_to("status").stdout
    household.wish(lego_fails=True, cert_fails=True)
    household.do("stop")
    household.do("start")
    until(lambda: household.try_to("status").stdout.count("run/certificates.log") == 2, 60, "both failures")
    household.both_answer()
    said = household.try_to("status")
    assert said.returncode == DONE, said.stdout
    assert "domain_problem: domain: the authority gave no certificate" in said.stdout
    assert "domain_problem: old address: Tailscale gave no certificate" in said.stdout


def test_an_end_that_is_near_is_named(household):
    """A4, A24, A25: what the proxy hands out counts, whatever the notes say."""
    household.mapped()
    until(lambda: not household.pids("certificates"), message="the certificates to be looked at")
    note = household.home / "proxy/certificates.json"
    assert not json.loads(note.read_text())["problems"]
    certificate, key = household.authority.issue(household.base / "made", DOMAIN, 20)
    household.certificate(DOMAIN).write_text(certificate + key)
    said = household.try_to("status")
    assert said.returncode == DONE and "the certificate of the domain ends in 19 days and was not renewed" in said.stdout
    ends = time.strftime("%Y-%m-%d", time.localtime(time.time() + 20 * 86400))
    assert f"domain_certificate: until {ends}" in said.stdout
    certificate, key = household.authority.issue(household.base / "made", DOMAIN, -1)
    household.certificate(DOMAIN).write_text(certificate + key)
    said = household.try_to("status")
    assert said.returncode == FAILED and "domain: does not answer: its certificate ran out" in said.stdout


def test_status_reads_what_the_proxy_hands_out(household):
    """A25: with a file that the proxy cannot use, the one that it still has counts."""
    household.mapped()
    before = household.status(code=0)["domain_certificate"]
    household.certificate(DOMAIN).write_text("half a certificate")
    assert household.status(code=0)["domain_certificate"] == before
    household.certificate(DOMAIN).unlink()
    assert household.status(code=0)["domain_certificate"] == before


def test_nobody_looking_is_named(alone):
    """A4: when the look itself never ends well, its last note grows old."""
    alone.run()
    certificates.renew(alone.installation, wait=60)
    note = alone.home / "proxy/certificates.json"
    found = json.loads(note.read_text())
    until(lambda: not alone.pids("certificates"), message="the look to end")
    note.write_text(json.dumps({**found, "at": "2026-12-01T00:00:00+00:00"}))
    lines, _ = domain.status(alone.installation, alone.installation.pair())
    assert ("domain_problem", "nothing has looked after the certificates for a day") in lines


def test_a_new_certificate_needs_no_restart(household):
    """A26."""
    household.mapped()
    proxy_before = household.pids("proxy")

    def handed_out():
        with secured(household.proxy_port, DOMAIN, household.authority) as phone:
            return phone.getpeercert(binary_form=True)

    with secured(household.proxy_port, DOMAIN, household.authority) as open_all_along:
        first = handed_out()
        certificate, key = household.authority.issue(household.base / "made", DOMAIN)
        household.certificate(DOMAIN).with_suffix(".x").write_text(certificate + key)
        household.certificate(DOMAIN).with_suffix(".x").replace(household.certificate(DOMAIN))
        assert handed_out() != first
        open_all_along.sendall(b"GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n")
        assert b"200 OK" in open_all_along.recv(4096)
    assert household.pids("proxy") == proxy_before


@pytest.mark.parametrize("wish, says", [
    ({"lego_days": -1}, "ran out"), ({"lego_name": "other.example.com"}, "another name"), ({"lego_key": "other"}, "do not fit")])
def test_a_bad_certificate_replaces_nothing(alone, wish, says):
    """A27."""
    alone.wish(lego_days=10)
    certificates.renew(alone.installation)
    before = alone.certificate(DOMAIN).read_bytes()
    alone.wish(**wish)
    assert says in certificates.renew(alone.installation)["problems"][DOMAIN]
    assert alone.certificate(DOMAIN).read_bytes() == before
    assert not list((alone.home / "proxy").glob("*.new"))


def test_an_authority_that_nobody_trusts_replaces_nothing(alone, tmp_path, monkeypatch):
    """A27."""
    monkeypatch.setattr(proxy, "AUTHORITIES", str(Authority(tmp_path / "another").file))
    found = certificates.renew(alone.installation)["problems"]
    assert "not trusted" in found[DOMAIN] and "not trusted" in found[OLD]
    assert not list((alone.home / "proxy").glob("*.pem"))


@pytest.mark.parametrize("step", ["write", "check", "replace", "sync"])
def test_a_kill_at_any_step_of_a_renewal(alone, monkeypatch, step):
    """A28."""
    class Killed(BaseException):
        pass

    def kill(*_, **__):
        raise Killed

    alone.wish(lego_days=10)
    certificates.renew(alone.installation)
    alone.wish()
    with monkeypatch.context() as patched:
        if step == "write":
            patched.setattr(certificates.os, "fsync", kill)
        elif step == "check":
            check = proxy.check
            patched.setattr(proxy, "check", lambda path, name: kill() if path.suffix == ".new" else check(path, name))
        elif step == "replace":
            patched.setattr(certificates.os, "replace", kill)
        else:
            patched.setattr(certificates, "sync_folder", kill)
        with pytest.raises(Killed):
            certificates.renew(alone.installation)
    for name in (DOMAIN, OLD):
        if alone.certificate(name).exists():
            assert proxy.check(alone.certificate(name), name) > time.time()
    # What a real kill also leaves.
    (alone.home / "proxy" / alone.certificate(DOMAIN).with_suffix(".new").name).write_text("half")
    assert not certificates.renew(alone.installation)["problems"]
    assert proxy.check(alone.certificate(DOMAIN), DOMAIN) > time.time() + 60 * 86400


def test_a_start_after_both_ran_out(household):
    """A29."""
    household.mapped()
    household.do("stop", "--all")
    (household.home / "run/stopped").unlink()  # As a restart of the PC does.
    for name in (DOMAIN, OLD):
        household.certificate(name).write_text("".join(household.authority.issue(household.base / "made", name, -1)))
    household.run()
    household.both_answer()


@pytest.fixture
def download(alone, monkeypatch):
    """What GitHub hands out for `lego`. Nothing is there yet."""
    (alone.home / "proxy" / f"lego-{certificates.LEGO}").unlink()
    packed = io.BytesIO()
    with tarfile.open(fileobj=packed, mode="w:gz") as archive:
        content = fill(LEGO, alone.base, alone.authority).encode()
        entry = tarfile.TarInfo("lego")
        entry.size = len(content)
        archive.addfile(entry, io.BytesIO(content))
    asked = []
    monkeypatch.setattr(certificates.urllib.request, "urlopen",
                        lambda url, timeout: asked.append(url) or io.BytesIO(packed.getvalue()))
    return packed.getvalue(), asked


def test_a_download_that_is_cut_short_is_told(alone, download, monkeypatch):
    """A24: and the other certificate comes all the same."""
    class Cut(io.BytesIO):
        def read(self, *_):
            raise http.client.IncompleteRead(b"")

    monkeypatch.setattr(certificates.urllib.request, "urlopen", lambda *_, **__: Cut())
    assert certificates.renew(alone.installation)["problems"] == {DOMAIN: "IncompleteRead"}
    assert certificates.noted(alone.installation)["problems"] and alone.certificate(OLD).exists()


def test_another_checksum_is_never_run(alone, download, monkeypatch):
    """A30."""
    content, asked = download
    alone.certificate(DOMAIN).write_text("".join(alone.authority.issue(alone.base / "made", DOMAIN, 10)))
    before = alone.certificate(DOMAIN).read_bytes()
    assert "another checksum" in certificates.renew(alone.installation)["problems"][DOMAIN]
    assert not alone.called("lego") and not list((alone.home / "proxy").glob("lego*"))
    assert alone.certificate(DOMAIN).read_bytes() == before
    monkeypatch.setattr(certificates, "LEGO_SHA256", hashlib.sha256(content).hexdigest())
    assert not certificates.renew(alone.installation)["problems"]
    assert len(alone.called("lego")) == 1 and set(asked) == {certificates.LEGO_URL}
    alone.certificate(DOMAIN).unlink()
    certificates.renew(alone.installation)
    assert len(asked) == 2  # Once for each try, and never again.


# --- Running it ---------------------------------------------------------------------------------------------

def test_the_proxy_comes_back_after_a_crash(household):
    """A5. `run` has no terminal and no input here, as Windows starts it."""
    household.mapped()
    for _ in range(2):
        pid, = household.pids("proxy")
        os.kill(pid, signal.SIGKILL)
        until(lambda pid=pid: household.pids("proxy") not in ([], [pid]), message="another proxy")
        household.both_answer()
    household.do("stop", "--all")
    assert not household.everything()


@pytest.mark.parametrize("trouble", ["port", "no token", "open token", "no token in it", "no certificate"])
def test_trouble_with_the_domain_leaves_the_app_up(household, trouble):
    """A31."""
    household.with_domain()
    token, says = household.base / "dns-token", "DNS token"
    taken = None
    if trouble == "port":
        taken, says = socket.create_server(("127.0.0.1", household.proxy_port)), "another program has port"
    elif trouble == "no token":
        token.unlink()
    elif trouble == "open token":
        token.chmod(0o640)
    elif trouble == "no token in it":
        token.write_text("one two")
        says = "does not hold one token"
    else:
        household.wish(lego_fails=True, tailscale_down=True)
        says = "Tailscale does not run"
    household.run()
    until(lambda: says in household.try_to("status").stdout, 30, f"status to name it\n{household.logs()}")
    until(lambda: household.status().get("backup", "none") != "none", 60, "the daily backup")
    assert household.health() and household.status(code=0)["app"].startswith("running since")
    assert TOKEN not in household.try_to("status").stdout
    if taken:
        taken.close()


def test_what_the_exit_code_means(household):
    """A32: only an address that does not work is something that is down."""
    household.mapped()
    assert household.status(code=0)
    child, = household.pids("proxy")
    os.kill(child, signal.SIGSTOP)
    try:
        found = household.status(code=FAILED)
        assert found["domain"].startswith("does not answer") and found["app"].startswith("running since")
    finally:
        os.kill(child, signal.SIGCONT)


@pytest.mark.parametrize("found, says", [
    ([MINE], None), (["203.0.113.9"], "does not hold the Tailscale address"), (OSError(), "the router drops the answer")])
def test_a_name_that_leads_elsewhere_is_told(alone, monkeypatch, found, says):
    """A33."""
    def resolve(name):
        assert name == DOMAIN
        if isinstance(found, OSError):
            raise found
        return set(found)

    monkeypatch.setattr(certificates, "_addresses_of", resolve)
    told = certificates.renew(alone.installation)
    assert told["problems"] == {} and (says in told["leads"][DOMAIN] if says else told["leads"] == {})
    alone.run()
    monkeypatch.setattr(address.certificates, "renew", lambda *_, **__: told)
    lines, code = address.address(alone.installation, "map")
    assert code == DONE and alone.serves()["TCP"]["443"] == alone.through_proxy
    assert [text for name, text in lines if name == "domain_problem"] == list(told["leads"].values())
    until(lambda: not alone.pids("certificates"), message="the look to end")
    (alone.home / "proxy/certificates.json").write_text(json.dumps(told))
    status, down = domain.status(alone.installation, alone.installation.pair())
    assert not down and [text for _, text in status if "Tailscale address" in text or "router" in text] == [
        f"domain: {text}" for text in told["leads"].values()]


# --- The operator file and other releases ------------------------------------------------------------------------

@pytest.mark.parametrize("edit", ["taken out", "another domain", "a typo in the domain", "another port", "a typo in the port",
                                  "another token file"])
def test_an_edited_file_cuts_nothing_off(household, edit):
    """A34."""
    household.mapped()
    if edit == "taken out":
        household.without_domain()
    else:
        household.set(**{"another domain": {"STOCKPOT_DOMAIN": "kitchen.example.com"},
                         "a typo in the domain": {"STOCKPOT_DOMAIN": f"https://{DOMAIN}/"},
                         "a typo in the port": {"STOCKPOT_PROXY_PORT": "80 11"},
                         "another port": {"STOCKPOT_PROXY_PORT": str(free_port())},
                         "another token file": {"STOCKPOT_DNS_TOKEN_FILE": str(household.base / "nothing")}}[edit])
    household.both_answer()
    household.do("stop")
    household.do("start")
    household.both_answer()
    if edit != "another token file":
        assert "the operator file says something else than the address in use" in household.try_to("status").stdout
    household.status(code=0)
    household.do("address", "map", "--without-domain")
    assert household.answers(OLD)


def test_a_trial_of_another_domain_keeps_the_one_in_use(household):
    """A4, A20, A34: its certificate goes on being renewed too."""
    household.mapped()
    household.set(STOCKPOT_DOMAIN="kitchen.example.com")
    for action in ("map", "unmap"):
        household.do("address", action, "--port", "8444")
    assert f"https://{DOMAIN}/" in household.try_to("address", "show").stdout
    assert "says something else than the address in use" in household.try_to("status").stdout
    household.certificate(DOMAIN).unlink()
    household.do("stop")
    household.do("start")
    until(household.certificate(DOMAIN).exists, 30, "the certificate of the name in use")
    household.both_answer()


def test_the_proxy_follows_the_port_of_the_app(household):
    """A35: once the app itself has moved, and not when the file changes."""
    household.mapped()
    household.port = free_port()
    household.set(STOCKPOT_PORT=str(household.port))
    time.sleep(1.5)
    assert household.answers(DOMAIN) and household.answers(OLD)
    household.do("stop")
    household.do("start")
    household.both_answer()


@pytest.mark.long
def test_every_change_leaves_the_address_alone(household, releases):
    """A7."""
    household.mapped()
    token = household.register()
    household.save_recipe(token, "Soup")
    mapped, files = household.serves(), {path: path.read_bytes() for path in (household.home / "proxy").glob("*.pem")}
    household.update(releases["newer"])
    household.both_answer(releases["newer"])
    household.do("rollback")
    household.both_answer(releases["first"])
    archive = household.do("backup")["archive"]
    household.do("stop")
    household.do("restore", "--archive", archive)
    household.do("start")
    household.both_answer(releases["first"])
    assert household.serves() == mapped
    assert files == {path: path.read_bytes() for path in files}
    changes = [words[0] for words in household.called("tailscale") if words[0][0] == "serve" and words[0][1] != "status"]
    assert len(changes) == 2  # Those of `map`: off and on.


@pytest.mark.long
def test_an_update_from_settings_leaves_the_address_alone(authority, tmp_path):
    """A7: with a new version of the database, asked for at the new address. Until it is confirmed nothing can be saved,
    and the phone hears so from the app itself."""
    checkout = Checkout(tmp_path / "checkout", also=READ, files={
        ".github/code-key.sh": (ROOT / ".github/code-key.sh").read_text(),
        f"{DEPLOY}/proxy.py": lambda text: _once(text, "AUTHORITIES = None", f"AUTHORITIES = {str(authority.file)!r}")})
    migrated = checkout.next_version(checkout.first)
    github, household = FakeGitHub(tmp_path / "github", checkout), Named(tmp_path / "place", checkout, authority)
    try:
        github.push(checkout.first)
        github.push(migrated)
        household.install()
        (tmp_path / "second disk").mkdir()
        household.set(STOCKPOT_NIGHTLY="look", STOCKPOT_NIGHTLY_TIME=is_now(), STOCKPOT_NIGHTLY_SOURCE=github.url,
                      STOCKPOT_NIGHTLY_PATH=household.base / "bin", STOCKPOT_BACKUP_COPIES=tmp_path / "second disk")
        household.mapped()
        household.token = household.register()
        household.save_recipe(household.token, "Soup")
        household.do("backup")
        session = {"Authorization": f"Bearer {household.token}", "Content-Type": "application/json"}
        serves, kept = household.serves(), household.certificate(DOMAIN).read_bytes()
        kitchen = Kitchen(household)
        offer = kitchen.offered()["update"]["offer"]
        status, _ = household.phone(DOMAIN, method="POST", path="/api/updates", headers=session, body=json.dumps(
            {"operation_id": "press", "offer": offer, "cooks_digest": None}))
        assert status == 202
        refused, done = [], Event()

        def save():  # An empty recipe is refused in any case, so this leaves nothing behind.
            while not done.wait(0.05):
                with suppress(OSError, http.client.HTTPException):
                    found = household.phone(DOMAIN, method="POST", path="/api/recipes", headers=session, body="{}")
                    if "busy" in found[1]:
                        refused.append(found)

        saving = Thread(target=save)
        saving.start()
        try:
            assert kitchen.ended()["problem"] is None
        finally:
            done.set()
            saving.join()
        household.both_answer(migrated)
        assert household.serves() == serves and household.certificate(DOMAIN).read_bytes() == kept
        assert household.phone(OLD, path="/api/recipes", headers=session)[0] == 200
        assert refused and all(status == 503 and json.loads(text)["detail"]["starting"] is True for status, text in refused)
    finally:
        household.close()
        github.close()


def test_no_release_that_would_lose_the_address(household, releases):
    """A36: the domain is out of the file already, but the port still leads to the proxy."""
    household.update(releases["older"])
    household.update(releases["newer"])
    household.with_domain()
    household.run()
    household.settled()
    household.do("address", "map")
    household.without_domain()
    app = household.pids("app")
    older = ("update", "--checkout", household.checkout.path, "--commit", releases["older"])
    for command in (("rollback",), older):
        done = household.try_to(*command)
        assert done.returncode == UNUSABLE and "address map --without-domain" in done.stderr, done.stderr
    assert household.pids("app") == app
    household.both_answer(releases["newer"])


def test_no_release_that_refuses_the_file(household, releases):
    """A37."""
    household.update(releases["older"])
    household.update(releases["newer"])
    household.with_domain()
    household.run()
    household.settled()
    app = household.pids("app")
    done = household.try_to("rollback")
    assert done.returncode == UNUSABLE and "STOCKPOT_DOMAIN, STOCKPOT_PROXY_PORT" in done.stderr, done.stderr
    assert DOMAIN not in done.stderr and household.pids("app") == app


@pytest.mark.long
def test_a_release_from_before_and_back(household, releases):
    """A38."""
    household.update(releases["older"])
    household.update(releases["first"])
    household.with_domain()
    household.run()
    household.settled()
    household.do("address", "map")
    household.do("address", "map", "--without-domain")
    mapped = household.serves()
    household.without_domain()
    household.do("rollback")
    assert household.answers(OLD) == releases["older"]
    household.do("address", "show")
    household.update(releases["first"])
    assert household.answers(OLD) == releases["first"] and household.serves() == mapped


@pytest.mark.long
@pytest.mark.parametrize("killed", [False, True])
def test_an_update_that_breaks_the_proxy_goes_back(household, releases, killed):
    """A39: the app itself answers with the new release."""
    household.mapped()
    if killed:
        process = household.begin("update", "--checkout", household.checkout.path, "--commit", releases["broken"])
        until(lambda: "before" in household.record(), 120, "the switch")
        process.kill()
        process.wait()
        process.stdout.close()
        household.settled(180)
        assert "the proxy of the domain" in household.record()["note"]
    else:
        done = household.try_to("update", "--checkout", household.checkout.path, "--commit", releases["broken"])
        assert done.returncode == FAILED and "the proxy of the domain" in done.stderr
    household.both_answer(releases["first"])


@pytest.mark.long
def test_a_proxy_that_was_down_blames_no_update(household, releases):
    """A40: and one that is not mapped has no say either."""
    household.with_domain()
    household.run()
    household.update(releases["broken"])
    assert household.health()["build"] == releases["broken"]
    household.do("rollback")
    household.do("address", "map")
    with_none = {path: path.read_bytes() for path in (household.home / "proxy").glob("*.pem")}
    household.wish(lego_fails=True, cert_fails=True)
    for path in with_none:
        path.unlink()
    pid, = household.pids("proxy")
    os.kill(pid, signal.SIGKILL)  # It forgets what it had.
    until(lambda: household.pids("proxy") not in ([], [pid]), message="another proxy")
    household.update(releases["newer"])
    assert household.health()["build"] == releases["newer"]


# --- Secrets -------------------------------------------------------------------------------------------------------

def test_secrets_and_names_are_shown_nowhere(household, releases):
    """A8, A41–A43."""
    household.mapped()
    seen = []

    def look():
        for pid in filter(str.isdigit, os.listdir("/proc")):
            try:
                found = [Path(f"/proc/{pid}/{part}").read_bytes() for part in ("cmdline", "environ")]
            except OSError:
                continue
            if any(os.fsencode(household.base) in part for part in found):
                seen.extend(found)

    household.wish(lego_seconds=1)
    household.certificate(DOMAIN).unlink()
    process = household.begin("address", "map")
    while process.poll() is None:
        look()
    said = process.communicate()[0]
    household.wish(lego_fails=True, cert_fails=True)
    household.certificate(DOMAIN).unlink()
    failed = household.try_to("address", "map")
    household.do("stop")
    household.do("start")
    household.update(releases["newer"])
    archive = household.do("backup")["archive"]
    status = household.try_to("status")
    until(lambda: not household.pids("certificates"), message="the look to end")
    texts = [path.read_text() for path in (household.home / "proxy").rglob("*.*") if path.suffix in (".pem", ".key")]
    texts += json.loads((household.base / "tailscale-certificate.json").read_text())
    keys = [line for text in texts for line in re.findall(r"PRIVATE KEY-----\n\S+\n(\S+)", text)]
    assert keys and any(b"LEGO_DOMAINS" in found for found in seen)
    everywhere = [said, failed.stdout, failed.stderr, status.stdout, status.stderr,
                  *(found.decode(errors="replace") for found in seen)]
    logs = [path.read_text(errors="replace") for path in (household.home / "run").iterdir() if path.is_file()]
    assert any("<hidden>" in text for text in logs)
    kept = [path.read_bytes().decode(errors="replace") for folder in ("releases", "archives", "data")
            for path in (household.home / folder).rglob("*") if path.is_file()]
    assert archive and kept
    for secret in (TOKEN, *keys):
        assert not [text for text in (*everywhere, *logs, *kept) if secret in text]
    for name in (DOMAIN, "example.com", "EXAMPLE.COM", OLD, "example.ts.net", MINE):
        assert not [text for text in (*logs, status.stdout, status.stderr) if name in text], name
    # Only the user reads what has a key, a name or the token.
    folder = household.home / "proxy"
    assert folder.stat().st_mode & 0o777 == 0o700
    assert not [path for path in folder.rglob("*.pem") if path.stat().st_mode & 0o077]


def test_who_gets_what(alone):
    """S13: the authority and Cloudflare are asked by `lego`, which gets the domain and the place of the token."""
    certificates.renew(alone.installation)
    (arguments, given), = alone.called("lego")
    assert given == {"LEGO_PATH": str(alone.home / "proxy/lego"), "LEGO_DOMAINS": DOMAIN, "LEGO_CERT_NAME": "domain",
                     "CLOUDFLARE_DNS_API_TOKEN_FILE": str(alone.base / "dns-token")}
    assert not [word for word in arguments if DOMAIN in word or TOKEN in word or "mail" in word or "server" in word]


@pytest.mark.parametrize("value", ["https://stockpot.example.com", "stockpot.example.com:443", "*.example.com", "pc.example.ts.net",
                                   "localhost", "a_b.example.com", "example..com"])
def test_a_domain_that_cannot_be_one_is_refused(household, value):
    """A31: by `map` and in `status`, while the app goes on."""
    household.set(STOCKPOT_DOMAIN=value)
    for done in (household.try_to("address", "map"), household.try_to("status")):
        assert "STOCKPOT_DOMAIN must be" in done.stdout + done.stderr and value not in done.stdout + done.stderr
    assert household.try_to("address", "map").returncode == UNUSABLE


def test_the_proxy_has_a_port_of_its_own(household):
    household.set(STOCKPOT_DOMAIN=DOMAIN, STOCKPOT_PROXY_PORT=str(household.port))
    assert "another one than STOCKPOT_PORT" in household.try_to("status").stdout


# --- The guide ------------------------------------------------------------------------------------------------------

@pytest.mark.docs
def test_the_guide_says_what_dylan_does():
    """A10, A44–A47."""
    guide = (ROOT / "docs/platform/operations.md").read_text().split("\n## A domain of your own\n")[1].split("\n## ")[0]
    steps = re.findall(r"^### (.+)$", guide, re.M)
    assert steps[:6] == ["Before you begin", "Make the token", "Point the name at this PC", "Try it on another port",
                         "Switch", "Go back"]
    for part in ("Zone Read", "DNS Edit", "certificate logs", "wildcard", "DNS only", "address map --port 8444",
                 "address unmap --port 8444", "address map --without-domain", "serve --bg --https=443", "Chrome",
                 "read -rs", "1.1.1.1", "sign in once", "text that is not sent"):
        assert part.lower() in guide.lower(), part
