"""Public URL acquisition with controlled DNS and HTTP responses."""

import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import socket
from threading import Thread

import pytest
from fastapi.testclient import TestClient

from platform_app import public_url
from platform_app.main import create_app
from tests.test_platform_p01 import register

PAGE = b"<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Steps</h2><p>Simmer</p>"


def address(ip, port=443):
    family = socket.AF_INET6 if ":" in ip else socket.AF_INET
    return (family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (ip, port))


class Response:
    def __init__(self, status=200, body=PAGE, **headers):
        self.status = status
        self.body = io.BytesIO(body)
        self.headers = {"Content-Type": "text/html", **headers}
        self.fp = None

    def getheader(self, name):
        return self.headers.get(name)

    def read1(self, size):
        return self.body.read(size)


def transport(monkeypatch, replies, dns=None):
    calls = []
    answers = iter(replies)

    def lookup(host, port, **kwargs):
        ip = dns(host) if dns else "93.184.216.34"
        return [address(ip, port)]

    class Connection:
        def __init__(self, host, port, addresses, secure, timeout):
            calls.append((host, addresses[0][4][0], secure))
        def request(self, method, target, headers):
            assert method == "GET"
            assert "Authorization" not in headers and "Cookie" not in headers
        def getresponse(self):
            value = next(answers)
            if isinstance(value, Exception):
                raise value
            return value
        def interrupt(self):
            pass
        def close(self):
            pass

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
    monkeypatch.setattr(public_url, "PinnedConnection", Connection)
    return calls


@pytest.mark.parametrize("url", [
    "file:///etc/passwd", "http://user:pass@example.org", "http://example.org:0",
    "http://example.org:8080", "https://example.org/?token=secret",
    "http://example.org\\@127.0.0.1", "http://example.org/\n",
    "http://good.com＼x.example.org/", "http://a\u3000b.example.org/", "http://a\xa0b.example.org/", "http://%61.example.org/",
    "https://example.org/?api%20key=x", "https://example.org/?sig%20=1",
])
def test_reject_unsafe_urls(url):
    with pytest.raises(public_url.FetchError):
        public_url.destination(url)


@pytest.mark.parametrize("ip", [
    "127.0.0.1", "10.1.2.3", "169.254.169.254", "0.0.0.0", "224.0.0.1",
    "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "64:ff9b::7f00:1",
])
def test_nonpublic_addresses(ip):
    assert not public_url.public_address(ip)


def test_redirect_revalidates_dns_and_pins_public_address(monkeypatch):
    calls = transport(monkeypatch, [Response(302, Location="/next"), Response()],
                      lambda host: "93.184.216.34")
    raw, media, final = public_url.fetch_public("https://example.org/start")
    assert (raw, media, final) == (PAGE, "text/html", "https://example.org/next")
    assert calls == [("example.org", "93.184.216.34", True)] * 2


@pytest.mark.parametrize("location", ["/next", "http://127.0.0.1/private", "http://[::1]/private"])
def test_redirect_and_changed_dns_blocked(monkeypatch, location):
    lookups = iter(["93.184.216.34", "127.0.0.1" if location == "/next" else
                    ("::1" if "[::1]" in location else "127.0.0.1")])
    calls = transport(monkeypatch, [Response(302, Location=location)], lambda host: next(lookups))
    with pytest.raises(public_url.FetchError, match="public"):
        public_url.fetch_public("https://example.org/start")
    assert len(calls) == 1


def test_public_ipv6_and_mixed_dns(monkeypatch):
    assert public_url.public_address("2606:4700:4700::1111")
    monkeypatch.setattr(socket, "getaddrinfo",
                        lambda *a, **kw: [address("93.184.216.34"), address("::1")])
    with pytest.raises(public_url.FetchError):
        public_url.resolve("example.org", 443, public_url.time.monotonic() + 2)


@pytest.mark.parametrize("response", [
    Response(403), Response(429), Response(200, **{"Content-Type": "application/pdf"}),
    Response(200, gzip.compress(b"x" * 2000), **{"Content-Encoding": "gzip"}),
    Response(200, b"bad gzip", **{"Content-Encoding": "gzip"}),
    TimeoutError("timeout"),
])
def test_bounded_or_blocked_response(monkeypatch, response):
    transport(monkeypatch, [response])
    with pytest.raises(public_url.FetchError):
        public_url.fetch_public("https://example.org", max_bytes=1024)


def test_gzip_success_and_redirect_limit(monkeypatch):
    transport(monkeypatch, [Response(200, gzip.compress(PAGE), **{"Content-Encoding": "gzip"})])
    assert public_url.fetch_public("https://example.org")[0] == PAGE
    transport(monkeypatch, [Response(302, Location="/again")] * 3)
    with pytest.raises(public_url.FetchError, match="redirected"):
        public_url.fetch_public("https://example.org", redirects=2)


def test_a_gzip_page_may_have_several_members(monkeypatch):
    split = PAGE[:20], PAGE[20:]
    body = b"".join(map(gzip.compress, split))
    transport(monkeypatch, [Response(200, body, **{"Content-Encoding": "gzip"})])
    assert public_url.fetch_public("https://example.org")[0] == PAGE
    # A member may also end where a read ends.
    transport(monkeypatch, [Response(200, body, **{"Content-Encoding": "gzip"})])
    monkeypatch.setattr(Response, "read1", lambda self, size: self.body.read(len(gzip.compress(split[0]))))
    assert public_url.fetch_public("https://example.org")[0] == PAGE


@pytest.mark.parametrize("last, reason", [
    (gzip.compress(b"x" * 600), "size limit"), (gzip.compress(b"x" * 2_000_000), "size limit"),
    (gzip.compress(b"x")[:-4], "incomplete"), (b"no gzip", "incomplete"), (bytes(512), "incomplete"),
], ids=["together too long", "alone too long", "cut off", "not gzip", "padding"])
def test_all_gzip_members_share_the_limits(monkeypatch, last, reason):
    body = gzip.compress(b"x" * 600) + last
    transport(monkeypatch, [Response(200, body, **{"Content-Encoding": "gzip"})])
    with pytest.raises(public_url.FetchError, match=reason):
        public_url.fetch_public("https://example.org", max_bytes=3000 if len(last) > 1000 else 1024)


def test_pinned_socket_uses_validated_address_and_tls_hostname(monkeypatch):
    calls = []
    class Sock:
        def settimeout(self, timeout):
            pass
        def connect(self, addr):
            calls.append(addr)
        def close(self):
            pass
        def do_handshake(self):
            calls.append("handshake")
    sock = Sock()
    class Context:
        def wrap_socket(self, s, server_hostname, do_handshake_on_connect):
            assert do_handshake_on_connect is False
            assert s is sock
            calls.append(server_hostname)
            return s
    monkeypatch.setattr(socket, "socket", lambda *a: sock)
    monkeypatch.setattr(public_url.ssl, "create_default_context", Context)
    conn = public_url.PinnedConnection("example.org", 443, [address("93.184.216.34")], True, 2)
    conn.connect()
    assert calls == [("93.184.216.34", 443), "example.org", "handshake"]


def test_url_review_duplicates_retry_and_household_isolation(tmp_path, monkeypatch):
    calls = []
    def fetch(url):
        calls.append(url)
        return PAGE, "text/html", url
    monkeypatch.setattr("platform_app.import_routes.fetch_public", fetch)
    app = create_app(tmp_path / "urls.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            alice, bob = register(client), register(client, "bob")
            payload = {"operation_id": "first", "url": "https://example.org/soup"}
            assert client.post("/api/imports/url", json=payload).status_code == 401
            first = client.post("/api/imports/url", headers=alice, json=payload)
            assert first.status_code == 201
            draft = first.json()
            assert draft["source"]["method"] == "url"
            assert client.post("/api/imports/url", headers=alice, json=payload).json() == draft
            assert len(calls) == 1
            approve = {"operation_id": "approve", "draft_id": draft["draft_id"]}
            assert client.post(f"/api/imports/{draft['id']}/approve", headers=alice, json=approve).status_code == 200
            duplicate = client.post("/api/imports/url", headers=alice, json={**payload, "operation_id": "again"})
            assert duplicate.status_code == 409
            assert duplicate.json()["detail"]["matches"][0]["id"] == draft["id"]
            copy = client.post("/api/imports/url", headers=alice,
                               json={**payload, "operation_id": "copy", "decision": "copy"})
            assert copy.status_code == 201 and copy.json()["id"] != draft["id"]
            assert len(client.get("/api/recipes", headers=alice).json()["recipes"]) == 1
            assert client.post("/api/imports/url", headers=bob, json=payload).status_code == 201
            assert client.get(f"/api/imports/{draft['id']}", headers=bob).status_code == 404
            other = client.post("/api/imports/url", headers=alice,
                                json={**payload, "operation_id": "digest", "url": "https://example.net/other"})
            assert other.status_code == 409
    finally:
        app.state.engine.dispose()


def test_fetch_failure_offers_paste_without_mutation(tmp_path, monkeypatch):
    def fail(url):
        raise public_url.FetchError("The page is blocked. Paste it instead.")
    monkeypatch.setattr("platform_app.import_routes.fetch_public", fail)
    app = create_app(tmp_path / "blocked.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            auth = register(client)
            response = client.post("/api/imports/url", headers=auth,
                                   json={"operation_id": "blocked", "url": "https://example.org"})
            assert response.status_code == 422
            assert response.json()["detail"]["fallback"] == "paste"
            assert client.get("/api/imports", headers=auth).json()["imports"] == []
    finally:
        app.state.engine.dispose()


@pytest.mark.parametrize("url", [
    "https://example.org/?X-Amz-Signature=abc",
    "https://example.org/?X-Amz-Credential=abc",
    "https://example.org/?sig=abc",
])
def test_signed_urls_are_rejected_before_dns(monkeypatch, url):
    def unexpected(*args, **kwargs):
        pytest.fail("Credential URL must not be resolved")
    monkeypatch.setattr(socket, "getaddrinfo", unexpected)
    with pytest.raises(public_url.FetchError):
        public_url.fetch_public(url)


def header(raw):
    """A header as http.client gives it."""
    return raw.decode("latin-1")


@pytest.mark.parametrize("location, final", [
    ("/crème-brûlée/".encode(), "https://example.org/cr%C3%A8me-br%C3%BBl%C3%A9e/"),
    ("/Åland?q=blåbär".encode(), "https://example.org/%C3%85land?q=bl%C3%A5b%C3%A4r"),  # One of its bytes is a line break in Latin-1.
    ("/甘い 🍰".encode(), "https://example.org/%E7%94%98%E3%81%84%20%F0%9F%8D%B0"),
    (b"/my cake?with=two eggs ", "https://example.org/my%20cake?with=two%20eggs"),
    (b"/cr%C3%A8me%20cake", "https://example.org/cr%C3%A8me%20cake"),
    ("https://bücher.example/kuchen".encode(), "https://xn--bcher-kva.example/kuchen"),
    (b"/cr\xe8me", "https://example.org/cr%C3%A8me"),  # Latin-1 itself.
])
def test_a_redirect_may_have_accents_and_spaces(monkeypatch, location, final):
    calls = transport(monkeypatch, [Response(301, Location=header(location)), Response()])
    assert public_url.fetch_public("https://example.org/old") == (PAGE, "text/html", final)
    assert public_url.destination(final)[0] == final and len(calls) == 2


@pytest.mark.parametrize("location", [
    b"/a\tb", b"/a\r\n b", b"/a\nb", b"/a\x00b", b"/a\x7fb", "/a\x85b".encode(), "/a\u2028b".encode(), b"\thttps://example.org/\x01",
])
def test_a_redirect_with_control_characters_is_refused(monkeypatch, location):
    calls = transport(monkeypatch, [Response(302, Location=header(location)), Response()])
    with pytest.raises(public_url.FetchError, match="invalid redirect"):
        public_url.fetch_public("https://example.org/old")
    assert len(calls) == 1


@pytest.mark.parametrize("location", [
    b"http://exam ple.org/", b"http://example.org @127.0.0.1/", b"http://example.org\\@127.0.0.1/", b"http://user:pass@example.org/a b",
    b"http://example.org:8080/a b", b"/a b?token=secret", b"/a b?X-Amz-Signature=1", b"file:///etc/pass wd", "http://127。0。0。1/é".encode(),
    "http://good.com＼x.example.org/".encode(), "http://a\u3000b.example.org/".encode(), b"/?api key=x", b"/?sig =1",
    "http://１２７.0.0.1/".encode(), "//127.0.0.1/é".encode(), b"http://[::1]/a b",
])
def test_a_redirect_with_accents_or_spaces_is_checked_like_any_other(monkeypatch, location):
    """The address is checked as it is asked for, and each new host is resolved again."""
    calls = transport(monkeypatch, [Response(302, Location=header(location)), Response()],
                      lambda host: "93.184.216.34" if host in ("example.org", "exam ple.org") else host.strip("[]"))
    with pytest.raises(public_url.FetchError):
        public_url.fetch_public("https://example.org/old")
    assert len(calls) == 1


@pytest.mark.parametrize("sent, asked", [
    ("/crème-Å/".encode(), "/cr%C3%A8me-%C3%85/"), (b"/my cake", "/my%20cake"),
])
def test_a_real_server_redirects_to_accents_and_spaces(monkeypatch, sent, asked):
    """Over a real connection, because http.client reads the header."""
    seen = []

    class Site(BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append(self.path)
            head = b"301 Moved\r\nLocation: " + sent if self.path == "/old" else b"200 OK\r\nContent-Type: text/html"
            body = b"" if self.path == "/old" else PAGE
            self.wfile.write(b"HTTP/1.1 " + head + f"\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)

        def log_message(self, *args):
            pass
    with ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        monkeypatch.setattr(public_url, "resolve", lambda *args: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", server.server_address)])
        try:
            assert public_url.fetch_public("http://example.org/old") == (PAGE, "text/html", "http://example.org" + asked)
        finally:
            server.shutdown()
    assert seen == ["/old", asked]


def test_malformed_redirect_and_truncated_response(monkeypatch):
    transport(monkeypatch, [Response(302, Location="http://[broken")])
    with pytest.raises(public_url.FetchError, match="redirect"):
        public_url.fetch_public("https://example.org")
    truncated = Response()
    truncated.length = 10
    transport(monkeypatch, [truncated])
    with pytest.raises(public_url.FetchError, match="complete"):
        public_url.fetch_public("https://example.org")


def test_known_redirect_recovery_and_recorded_failures(tmp_path, monkeypatch):
    calls = []
    def fetch(url):
        calls.append(url)
        if len(calls) > 1:
            raise public_url.FetchError("The page is blocked. Paste it instead.")
        return PAGE, "text/html", "https://example.org/final"
    monkeypatch.setattr("platform_app.import_routes.fetch_public", fetch)
    app = create_app(tmp_path / "redirect.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            auth = register(client)
            payload = {"operation_id": "start", "url": "https://example.org/start?recipe=1"}
            first = client.post("/api/imports/url", headers=auth, json=payload).json()
            again = client.post("/api/imports/url", headers=auth,
                                json={**payload, "operation_id": "again"})
            assert again.status_code == 409 and len(calls) == 1
            assert again.json()["detail"]["matches"][0]["title"] == "Soup"
            final = client.post("/api/imports/url", headers=auth,
                                json={**payload, "operation_id": "final", "url": "https://example.org/final"})
            assert final.status_code == 409
            failed = {**payload, "operation_id": "recheck", "decision": "recheck"}
            assert client.post("/api/imports/url", headers=auth, json=failed).status_code == 422
            assert client.post("/api/imports/url", headers=auth, json=failed).status_code == 422
            with app.state.engine.connect() as connection:
                count = connection.exec_driver_sql(
                    "SELECT count(*) FROM observations WHERE event_key='import.url_failed'").scalar_one()
                assert count == 1
            assert client.get("/api/imports/" + first["id"], headers=auth).status_code == 200
    finally:
        app.state.engine.dispose()


def test_challenge_page_offers_paste(tmp_path, monkeypatch):
    monkeypatch.setattr("platform_app.import_routes.fetch_public",
                        lambda url: (b"<h1>Access denied</h1><p>Enable Javascript</p>", "text/html", url))
    app = create_app(tmp_path / "challenge.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            auth = register(client)
            result = client.post("/api/imports/url", headers=auth,
                                 json={"operation_id": "challenge", "url": "https://example.org"})
            assert result.status_code == 422
            assert result.json()["detail"]["fallback"] == "paste"
            assert client.get("/api/imports", headers=auth).json()["imports"] == []
    finally:
        app.state.engine.dispose()


def test_interrupt_targets_tls_during_handshake(monkeypatch):
    import threading

    stopped = threading.Event()

    class Raw:
        def settimeout(self, timeout):
            pass
        def connect(self, addr):
            pass
        def close(self):
            pass

    class TLS(Raw):
        def do_handshake(self):
            assert stopped.wait(2)
            raise TimeoutError()
        def shutdown(self, how):
            stopped.set()
        def close(self):
            stopped.set()

    class Context:
        def wrap_socket(self, raw, **kwargs):
            return TLS()

    monkeypatch.setattr(socket, "socket", lambda *a: Raw())
    monkeypatch.setattr(public_url.ssl, "create_default_context", Context)
    conn = public_url.PinnedConnection("example.org", 443, [address("93.184.216.34")], True, 2)
    timer = threading.Timer(0.05, conn.interrupt)
    timer.start()
    try:
        with pytest.raises(TimeoutError):
            conn.connect()
        assert stopped.is_set()
    finally:
        timer.cancel()


def test_pasted_origin_and_approved_review_preferred(tmp_path, monkeypatch):
    from tests.test_platform_p02 import capture, decision

    monkeypatch.setattr("platform_app.import_routes.fetch_public",
                        lambda url: (PAGE, "text/html", url))
    app = create_app(tmp_path / "origin.sqlite", "fixture-code")
    try:
        with TestClient(app) as client:
            auth = register(client)
            pasted = capture(client, auth, **{"X-Source-Origin": "https://example.org/soup"}).json()
            assert decision(client, auth, pasted, "approve", "approve").status_code == 200
            payload = {"url": "https://example.org/soup", "operation_id": "lookup"}
            duplicate = client.post("/api/imports/url", headers=auth, json=payload)
            assert duplicate.status_code == 409
            assert duplicate.json()["detail"]["matches"][0]["id"] == pasted["id"]
            copy = client.post("/api/imports/url", headers=auth,
                               json={**payload, "operation_id": "copy", "decision": "copy"}).json()
            assert decision(client, auth, copy, "reject", "reject").status_code == 200
            recheck = client.post("/api/imports/url", headers=auth,
                                  json={**payload, "operation_id": "recheck", "decision": "recheck"}).json()
            assert recheck["evidence"]["recheck_of"] == pasted["id"]
            assert len(client.get("/api/recipes", headers=auth).json()["recipes"]) == 1
    finally:
        app.state.engine.dispose()


def test_timeout_eof_cannot_capture_partial_page(monkeypatch):
    transport(monkeypatch, [Response()])
    base = public_url.PinnedConnection
    connections = []

    class Interrupted(base):
        def __init__(self, *args):
            super().__init__(*args)
            self.interrupted = False
            connections.append(self)

    monkeypatch.setattr(public_url, "PinnedConnection", Interrupted)
    original = Response.read1

    def interrupted(self, size):
        chunk = original(self, size)
        if not chunk:
            connections[0].interrupted = True
        return chunk

    monkeypatch.setattr(Response, "read1", interrupted)
    with pytest.raises(public_url.FetchError, match="timed out"):
        public_url.fetch_public("https://example.org")


class Addresses:
    """Sockets to test addresses. One in `dead` refuses, one in `silent` waits until its time is up and one in `slow`
    needs that many seconds."""

    def __init__(self, monkeypatch, *ips, dead=(), silent=(), slow={}):
        self.tried, self.waits, self.closed = [], [], []
        used = self

        class Sock:
            def settimeout(self, seconds):
                self.seconds = seconds
            def connect(self, where):
                self.ip = where[0]
                used.tried.append(self.ip)
                if self.ip in dead:
                    raise OSError("Network is unreachable")
                if self.ip in silent or slow.get(self.ip, 0) > self.seconds:
                    used.waits.append(self.seconds)
                    public_url.time.sleep(self.seconds)
                    raise TimeoutError("timed out")
                public_url.time.sleep(slow.get(self.ip, 0))
            def sendall(self, data):
                pass
            def makefile(self, mode):
                return io.BytesIO(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n" + PAGE)
            def shutdown(self, how):
                pass
            def close(self):
                used.closed.append(getattr(self, "ip", None))
        monkeypatch.setattr(socket, "socket", lambda *a: Sock())
        monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **kw: [address(ip, 80) for ip in ips])


V6, V4 = "2606:4700:4700::1111", "93.184.216.34"


def test_the_next_checked_address_is_tried_when_one_does_not_connect(monkeypatch):
    used = Addresses(monkeypatch, V6, V4, dead=[V6])
    assert public_url.fetch_public("http://example.org")[0] == PAGE
    assert used.tried == [V6, V4] and used.closed[0] == V6
    used = Addresses(monkeypatch, V6, V4, silent=[V6])
    assert public_url.fetch_public("http://example.org", timeout=0.4)[0] == PAGE
    assert used.tried == [V6, V4]


def test_no_address_is_tried_when_one_is_private_or_when_time_is_up(monkeypatch):
    used = Addresses(monkeypatch, V4, "10.0.0.1", dead=[V4])
    with pytest.raises(public_url.FetchError, match="public"):
        public_url.fetch_public("http://example.org")
    assert used.tried == []
    used = Addresses(monkeypatch, V6, V4, "1.1.1.1", silent=[V6, V4, "1.1.1.1"])
    started = public_url.time.monotonic()
    with pytest.raises(public_url.FetchError):
        public_url.fetch_public("http://example.org", timeout=0.3)
    assert public_url.time.monotonic() - started < 1 and sum(used.waits) < 0.35


@pytest.mark.parametrize("found, tried", [
    ([f"2606:4700::{n}" for n in range(1, 9)] + [f"1.1.1.{n}" for n in range(1, 9)], ["2606:4700::1", "2606:4700::2", "1.1.1.1"]),
    (["1.1.1.1", "1.1.1.2", "1.1.1.3", V6], ["1.1.1.1", "1.1.1.2", V6]),
    ([V6, V4, "1.1.1.1", "1.1.1.2"], [V6, V4, "1.1.1.1"]),
    ([f"1.1.1.{n}" for n in range(1, 17)], ["1.1.1.1", "1.1.1.2", "1.1.1.3"]),
])
def test_only_a_few_addresses_are_tried_with_both_families_among_them(monkeypatch, found, tried):
    used = Addresses(monkeypatch, *found, dead=found)
    with pytest.raises(public_url.FetchError):
        public_url.fetch_public("http://example.org")
    assert used.tried == tried


def test_a_slow_host_with_many_addresses_still_connects(monkeypatch):
    ips = [f"1.1.1.{n}" for n in range(1, 17)]
    used = Addresses(monkeypatch, *ips, slow={ip: 0.2 for ip in ips})
    assert public_url.fetch_public("http://example.org", timeout=1.5)[0] == PAGE
    assert used.tried == ["1.1.1.1"]


def test_an_address_that_is_not_tried_must_be_public_too(monkeypatch):
    used = Addresses(monkeypatch, *(f"1.1.1.{n}" for n in range(1, 17)), "10.0.0.1")
    with pytest.raises(public_url.FetchError, match="public"):
        public_url.fetch_public("http://example.org")
    assert used.tried == []
