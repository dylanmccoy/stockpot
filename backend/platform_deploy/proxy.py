"""Ends TLS for the names of the household and passes the bytes on to the app.

Tailscale has certificates for its own names only. So with a domain it hands a port on as it is, and this answers there
for the domain and for the old name. It listens on this PC alone, reads nothing of what it passes on, and takes the
certificate of a name from its file at each new connection.

`layout.json` notes which ports of Tailscale lead here. While one does, this runs, whatever the operator file says.
"""
import asyncio
from contextlib import suppress
from dataclasses import dataclass, field, replace
import hashlib
import http.client
import json
import os
import signal
import socket
import ssl
import time
from typing import NamedTuple

from platform_deploy import processes
from platform_deploy.installation import now, read_json, write
from platform_deploy.problems import DONE, Problem
from platform_deploy.settings import clean_environment

ROLE, PLAN = "proxy", "STOCKPOT_PROXY_PLAN"
AUTHORITIES = None  # Those that this Linux trusts. A test puts its own here.
CHUNK = 64 * 1024
MOST = 400  # Connections. Each needs two of the 1024 files that a process may open.
HANDSHAKE_SECONDS = 30
TRY_PORT_SECONDS = 5  # Until another try to listen on a port that was taken.
SILENT_SECONDS = 3600  # A phone that is gone says nothing. The longest request of the app takes minutes.
NO_APP = b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"


# --- What is kept of it ---------------------------------------------------------------

def folder(installation):
    """Certificates with their keys, and what names the household. Only the user can read it."""
    path = installation.home / "proxy"
    path.mkdir(mode=0o700, exist_ok=True)
    return path


def certificate(installation, name):
    """The file with the certificate and key of a name. It does not tell the name."""
    return installation.home / "proxy" / f"{hashlib.sha256(name.encode()).hexdigest()[:20]}.pem"


APP = 0  # In place of a port of the proxy: Tailscale leads to the app itself.


class Owed(NamedTuple):
    """A port of Tailscale that is not known to have its address: a change of it began, or it lost the address."""
    had: int | None  # Where its last address led: a port of the proxy or APP. None if it never had one of ours.
    to: int | None = None  # The port of the proxy that a change may still have led it to,
    names: dict | None = None  # and the names it would lead for then.


@dataclass(frozen=True)
class Layout:
    """What `address` last did or saw: which ports of Tailscale lead to which port of the proxy, and for which names."""
    ports: dict
    names: dict  # For each of those ports, the name that is the `domain` and the one that is the `old` address.
    owed: dict = field(default_factory=dict)  # Each port that is `Owed` an address.

    def seen(self, ways):
        """What to note after a look. `ways` has each port with an address of ours, and where that leads.

        A port that had one stays owed it until a look finds one there. Only `unmap` ends that otherwise.
        """
        owed = {port: Owed(to) for port, to in self.ports.items() if port not in ways} | self.owed
        names = dict(self.names)
        for port, (had, to, others) in list(owed.items()):
            if to is not None and to == ways.get(port):
                if others and (to != had or port not in names):  # Else nothing tells whether that change got there.
                    names[port] = others
                to = others = None
            had = ways.get(port, had)
            owed[port] = Owed(had, to, others)
            if to is None and (had is None or port in ways):
                del owed[port]
        ports = {port: to for port, to in ways.items() if to != APP}
        # A port has names while it leads to the proxy, or did when it last had an address.
        return Layout(ports, {port: found for port, found in names.items()
                              if port in ports or port in owed and owed[port].had}, owed)

    def put(self, port, owed, names):
        """The same with only this owed to the port, and with these names of it."""
        def one(all_of_them, its):
            rest = {other: value for other, value in all_of_them.items() if other != port}
            return {**rest, port: its} if its else rest
        return replace(self, owed=one(self.owed, owed), names=one(self.names, names))

    def every(self, kind):
        """The names of this kind that a port leads for or may lead for. After a change of the domain a trial can have
        another one."""
        return dict.fromkeys(names[kind] for names in (*(names for _, names in sorted(self.names.items())),
                                                       *(owed.names for owed in self.owed.values() if owed.names)))

    @property
    def served(self):
        """Each port of the proxy that Tailscale leads to, with a name that has to answer there."""
        return {(to, name) for port, to in self.ports.items() for name in self.names.get(port, {}).values()}

    @property
    def listening(self):
        """Every port of the proxy that Tailscale may lead to."""
        return {to for to in (*self.ports.values(), *(to for owed in self.owed.values() for to in (owed.had, owed.to))) if to}

    @property
    def leading_here(self):
        """Every port of Tailscale that may lead to the proxy, or did when it last had an address."""
        return {*self.ports, *(port for port, owed in self.owed.items() if owed.had or owed.to)}


def layout(installation):
    found = read_json(installation.home / "proxy" / "layout.json") or {}
    return Layout({int(port): to for port, to in found.get("ports", {}).items()},
                  {int(port): names for port, names in found.get("names", {}).items()},
                  {int(port): Owed(*owed) for port, owed in found.get("owed", {}).items()})


def note_layout(installation, found):
    if found != layout(installation):
        write(folder(installation) / "layout.json", json.dumps(vars(found)))


def plan(installation, settings, app_port):
    """The port of the app and the ports to listen on, or None while nobody needs the proxy."""
    ports = layout(installation).listening
    if settings.domain:
        ports.add(settings.proxy_port)
    return (app_port, tuple(sorted(ports))) if ports else None


def start(installation, launcher, planned, log):
    """It gets the plan, because the operator file can say something else before the app follows it."""
    return processes.start(installation.home, ROLE, [launcher, installation.settings.file, "proxy"], folder="/",
                           environment=clean_environment(**{PLAN: json.dumps(planned)}), log=log)


# --- The program ------------------------------------------------------------------------

class Certificates:
    """The certificate for each name that somebody asks for, read again when its file changes."""

    def __init__(self, installation):
        self.installation, self.known = installation, {}

    def choose(self, connection, name, _):
        found = self._of(name.lower()) if name else None
        if not found:
            return ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME
        connection.context = found
        return None

    def _of(self, name):
        path = certificate(self.installation, name)
        seen, context = self.known.get(name, (None, None))
        with suppress(OSError):  # Also a file that cannot be used, which `certificates` never puts there.
            state = path.stat()
            if (state.st_ino, state.st_mtime_ns) != seen:
                context = server_context(path)
                self.known[name] = (state.st_ino, state.st_mtime_ns), context
        return context


def server_context(path=None):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.set_alpn_protocols(["http/1.1"])
    if path:
        context.load_cert_chain(path)
    return context


class PassOn:
    """Joins each connection with one to the app. Bytes go on as they come, and wait when the other side is slow."""

    def __init__(self, app_port):
        self.app_port, self.open = app_port, 0

    async def __call__(self, reader, writer):
        # So that all but a little has left before it is closed. With 0 at the top it would never go on.
        writer.transport.set_write_buffer_limits(high=1, low=0)
        self.open += 1
        try:
            if self.open <= MOST:
                await self._join(reader, writer)
        except (OSError, asyncio.TimeoutError):  # One side is gone.
            pass
        finally:
            self.open -= 1
            writer.close()

    async def _join(self, reader, writer):
        try:
            from_app, to_app = await asyncio.open_connection("127.0.0.1", self.app_port)
        except OSError:
            async with asyncio.timeout(HANDSHAKE_SECONDS):
                with suppress(asyncio.IncompleteReadError, asyncio.LimitOverrunError):
                    await reader.readuntil(b"\r\n\r\n")  # A browser takes no answer before it has asked.
                writer.write(NO_APP)
                await writer.drain()
            return
        loop = asyncio.get_running_loop()
        seen = [loop.time()]
        ways = [asyncio.ensure_future(_copy(reader, to_app, seen)),
                asyncio.ensure_future(_copy(from_app, writer, seen))]
        try:
            # Whoever ends first ends both: a browser that closes its side waits for no answer.
            while not (await asyncio.wait(ways, timeout=60, return_when=asyncio.FIRST_COMPLETED))[0]:
                if loop.time() - seen[0] > SILENT_SECONDS:
                    break
        finally:
            for way in ways:
                way.cancel()
            await asyncio.gather(*ways, return_exceptions=True)
            to_app.close()


async def _copy(reader, writer, seen):
    while data := await reader.read(CHUNK):
        writer.write(data)
        await writer.drain()
        seen[0] = asyncio.get_running_loop().time()


def run(installation):
    """Serve until told to stop. `supervise` starts this."""
    app_port, ports = json.loads(os.environ[PLAN])
    asyncio.run(_serve(installation, app_port, ports))
    return [], DONE


async def _serve(installation, app_port, ports):
    loop, stop = asyncio.get_running_loop(), asyncio.Event()
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        loop.add_signal_handler(signum, stop.set)
    loop.set_exception_handler(_note_fault)
    context, pass_on = server_context(), PassOn(app_port)
    context.sni_callback = Certificates(installation).choose
    servers, told_of = {}, set()
    while not stop.is_set():
        for port in set(ports) - set(servers):  # One that is taken must not hold up another that Tailscale leads to.
            try:
                servers[port] = await asyncio.start_server(
                    pass_on, "127.0.0.1", port, ssl=context, ssl_handshake_timeout=HANDSHAKE_SECONDS,
                    ssl_shutdown_timeout=HANDSHAKE_SECONDS)
            except OSError as exc:
                if port not in told_of:
                    print(f"{now()} cannot listen on port {port}: {exc.strerror}", flush=True)
                told_of.add(port)
        with suppress(asyncio.TimeoutError):
            await asyncio.wait_for(stop.wait(), TRY_PORT_SECONDS if len(servers) < len(ports) else None)
    for server in servers.values():
        server.close()


def _note_fault(_, context):
    """A connection that fails is a matter of the phone, and its text could name it."""
    if not isinstance(context.get("exception"), OSError):
        print(f"{now()} a connection ended with {type(context.get('exception')).__name__}", flush=True)


# --- Looking at it ------------------------------------------------------------------------

@dataclass(frozen=True)
class Seen:
    """What the proxy hands out for a name: until when the certificate holds, and what is wrong."""
    until: float | None = None
    problem: str | None = None


def client_context():
    return ssl.create_default_context(cafile=AUTHORITIES)


def told(exc):
    """What is wrong with a certificate, without the name that Python would tell."""
    if isinstance(exc, ssl.SSLCertVerificationError):
        return {10: "its certificate ran out", 62: "its certificate is for another name"}.get(
            exc.verify_code, "its certificate is not trusted")
    if isinstance(exc, (ssl.SSLError, ConnectionResetError)):  # It hangs up when it has none for the name.
        return "it has no certificate for this name"
    return f"it does not answer: {type(exc).__name__}"


def look(installation, name, port, release=None, trusted=True):
    """Ask the proxy on this port for a name, as a phone would. With a release, the app of it has to answer behind it."""
    if not processes.listens(installation.home, ROLE, port):
        return Seen(problem=f"another program has port {port}" if processes.listeners(port) else "the proxy does not run")
    context = client_context()
    if not trusted:
        context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
    until = None
    try:
        with (socket.create_connection(("127.0.0.1", port), 5) as plain,
              context.wrap_socket(plain, server_hostname=name) as secured):
            if trusted:
                until = _end_of(secured)
            if release:
                return Seen(until, _app_behind(secured, name, release))
    except (OSError, http.client.HTTPException, ValueError) as exc:
        return Seen(until, told(exc))
    return Seen(until)


def _app_behind(secured, name, release):
    connection = http.client.HTTPConnection(name)
    connection.sock = secured
    connection.request("GET", "/api/health", headers={"Connection": "close"})
    answer = connection.getresponse()
    content = answer.read()
    if answer.status != 200:
        return "the app behind it does not answer"
    return None if json.loads(content).get("build") == release else "another release answers behind it"


def check(path, name):
    """Try a certificate with its key, before it is used. Returns until when it holds, or raises Problem."""
    try:
        server, client = server_context(path), client_context()
    except OSError:
        raise Problem("the new certificate and its key do not fit") from None
    to_client, to_server = ssl.MemoryBIO(), ssl.MemoryBIO()
    ours = server.wrap_bio(to_server, to_client, server_side=True)
    phone = client.wrap_bio(to_client, to_server, server_hostname=name)
    left = {phone, ours}
    try:
        for side in (phone, ours) * 4:
            if side in left:
                with suppress(ssl.SSLWantReadError):
                    side.do_handshake()
                    left.discard(side)
    except ssl.SSLError as exc:
        raise Problem(f"the new certificate is of no use: {told(exc)}") from None
    if left:
        raise Problem("the new certificate is of no use")
    return _end_of(phone)


def _end_of(connection):
    """Until when the certificate of the other side holds. Python tells it only of one that it trusts."""
    return ssl.cert_time_to_seconds(str((connection.getpeercert() or {})["notAfter"]))


def has_certificates(installation):
    """Whether each mapped port has a proxy with a certificate for each name. For a change of the release: nothing here
    depends on the network or on how long a certificate holds."""
    found = layout(installation)
    return bool(found.ports) and all(not look(installation, name, port, trusted=False).problem
                                     for port, name in found.served)


def wait_for(problem, seconds=30):
    """Ask until there is no problem, but no longer than this. Returns the last answer."""
    deadline = time.monotonic() + seconds
    while (found := problem()) and time.monotonic() < deadline:
        time.sleep(0.2)
    return found


def wait_until_it_answers(installation, release):
    """Whether every mapped name leads to this release. Returns the problem, or None."""
    def problem():
        return next((f"the proxy of the domain: {seen.problem}" for port, name in layout(installation).served
                     if (seen := look(installation, name, port, release, trusted=False)).problem), None)
    return wait_for(problem)
