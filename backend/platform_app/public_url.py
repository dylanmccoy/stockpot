"""Bounded public HTTP acquisition. Each hop connects to its validated IP."""

import http.client
import ipaddress
import queue
import re
import socket
import ssl
import threading
import time
import unicodedata
import zlib
from urllib.parse import parse_qsl, quote, urljoin, urlsplit, urlunsplit

from platform_app.capture import MAX_BYTES, SECRET_NAME


# What IDNA makes of a host can hold a backslash or a space, as from "good.com＼x.example".
HOST = re.compile(r"[a-z0-9._:-]+")
SIGNED_QUERY = re.compile(r"^(?:sig|signature|credential|accesskey|key|sas|x-amz-.+|x-goog-.+|se|sp|sv)$", re.I)


class FetchError(ValueError):
    """A safe, user-facing acquisition failure."""


def destination(url):
    if len(url) > 2048 or any(ord(c) < 33 or c == "\\" for c in url):
        raise FetchError("Enter a valid public HTTP(S) URL.")
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username is not None or parsed.password is not None:
            raise ValueError()
        host = parsed.hostname.encode("idna").decode("ascii").lower().rstrip(".")
        port = parsed.port if parsed.port is not None else (443 if parsed.scheme == "https" else 80)
        if not HOST.fullmatch(host) or port != (443 if parsed.scheme == "https" else 80):
            raise ValueError()
        names = ["".join(key.split()) for key, _ in parse_qsl(parsed.query)]  # "api key" is one too.
        if any(SECRET_NAME.search(name) or SIGNED_QUERY.search(name) for name in names):
            raise ValueError()
    except (ValueError, UnicodeError) as exc:
        raise FetchError("Use a public HTTP(S) URL without credentials or private tokens.") from exc
    authority = f"[{host}]" if ":" in host else host
    path = quote(parsed.path or "/", safe="/%:@!$&'()*+,;=-._~")
    query = quote(parsed.query, safe="%/?@!$&'()*+,;=:-._~")
    return urlunsplit((parsed.scheme, authority, path, query, "")), host, port


def redirected(url, location):
    """Where a page at `url` sends us, with accents and spaces as a browser reads them. The caller checks it like any address."""
    try:
        # http.client reads a header as Latin-1. A site that sends its accents as they are writes UTF-8.
        location = location.encode("latin-1").decode("utf-8")
    except UnicodeError:
        pass
    location = location.strip(" ")
    # `urljoin` would drop some of these without a word.
    if any(unicodedata.category(char) in ("Cc", "Zl", "Zp") for char in location):
        raise FetchError("The page sent an invalid redirect. Paste it instead.")
    try:
        return urljoin(url, location.replace(" ", "%20"))
    except ValueError as exc:
        raise FetchError("The page sent an invalid redirect. Paste it instead.") from exc


def public_address(value):
    address = ipaddress.ip_address(value)
    if not address.is_global or address.is_multicast or address.is_reserved:
        return False
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped or address.sixtofour or address.teredo or address.is_site_local:
            return False
        # Exclude NAT64 and other translation ranges.
        if address not in ipaddress.ip_network("2000::/3"):
            return False
    return True


def _until(deadline):
    return max(0.001, deadline - time.monotonic())


def resolve(host, port, deadline):
    result = queue.Queue(maxsize=1)

    def lookup():
        try:
            result.put(socket.getaddrinfo(host, port, type=socket.SOCK_STREAM))
        except OSError:
            result.put(None)

    threading.Thread(target=lookup, daemon=True).start()
    try:
        addresses = result.get(timeout=_until(deadline))
    except queue.Empty as exc:
        raise FetchError("The address lookup timed out. Paste the page instead.") from exc
    if not addresses:
        raise FetchError("The page address could not be resolved. Paste the page instead.")
    if any(not public_address(item[4][0]) for item in addresses):
        raise FetchError("Only public internet addresses can be imported.")
    return addresses


def _few(addresses):
    """The first two addresses and a third, of the other family if those two share one, as a network may lack IPv6."""
    first, rest = addresses[:2], addresses[2:]
    other = [each for each in rest if each[0] not in {family for family, *_ in first}]
    return first + (other or rest)[:1]


class PinnedConnection(http.client.HTTPConnection):
    """Tries a few of the checked `addresses` in order. Each gets an equal share of the time that is left to connect."""

    def __init__(self, host, port, addresses, secure, timeout):
        super().__init__(host, port, timeout=timeout)
        self.addresses = _few(addresses)
        self.deadline = time.monotonic() + timeout
        self.secure = secure
        self.active_socket = None
        self.interrupted = False

    def _open(self, address, timeout):
        family, kind, proto, _, sockaddr = address
        sock = socket.socket(family, kind, proto)
        self.active_socket = sock
        try:
            if self.interrupted:
                raise TimeoutError()
            sock.settimeout(timeout)
            sock.connect(sockaddr)
            return sock
        except BaseException:
            sock.close()
            raise

    def _reach(self):
        *others, last = self.addresses
        for number, address in enumerate(others):
            try:
                return self._open(address, _until(self.deadline) / (len(self.addresses) - number))
            except OSError:
                if self.interrupted:
                    raise
        return self._open(last, _until(self.deadline))

    def connect(self):
        sock = self._reach()
        try:
            sock.settimeout(_until(self.deadline))
            if self.secure:
                sock = ssl.create_default_context().wrap_socket(sock, server_hostname=self.host, do_handshake_on_connect=False)
                self.active_socket = sock
                if self.interrupted:
                    raise TimeoutError()
                sock.do_handshake()
            self.sock = sock
        except BaseException:
            sock.close()
            raise

    def interrupt(self):
        self.interrupted = True
        if self.active_socket:
            try:
                self.active_socket.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.active_socket.close()


def fetch_public(url, *, timeout=15, max_bytes=MAX_BYTES, redirects=4):
    deadline = time.monotonic() + timeout
    for hop in range(redirects + 1):
        url, host, port = destination(url)
        addresses = resolve(host, port, deadline)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise FetchError("The page timed out. Paste it instead.")
        conn = PinnedConnection(host, port, addresses, url.startswith("https:"), remaining)
        timer = threading.Timer(remaining, conn.interrupt)
        timer.daemon = True
        timer.start()
        try:
            parsed = urlsplit(url)
            target = parsed.path + ("?" + parsed.query if parsed.query else "")
            conn.request("GET", target, headers={
                "Accept": "text/html, text/plain;q=0.8",
                "Accept-Encoding": "gzip",
                "User-Agent": "Stockpot-Public-Importer/1",
                "Connection": "close",
            })
            response = conn.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                location = response.getheader("Location")
                if not location or hop == redirects:
                    raise FetchError("The page redirected too many times. Paste it instead.")
                url = redirected(url, location)
                continue
            if response.status != 200:
                raise FetchError("The page is blocked or unavailable. Paste it instead.")
            media = (response.getheader("Content-Type") or "").split(";")[0].strip().lower()
            if media not in ("text/html", "text/plain"):
                raise FetchError("The page is not HTML or plain text. Paste the recipe instead.")
            encoding = (response.getheader("Content-Encoding") or "identity").strip().lower()
            if encoding not in ("identity", "gzip"):
                raise FetchError("Unsupported page compression. Paste it instead.")
            inflater = zlib.decompressobj(16 + zlib.MAX_WBITS) if encoding == "gzip" else None
            body = bytearray()
            wire_size = 0
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise FetchError("The page timed out. Paste it instead.")
                # HTTPResponse owns the socket after Connection: close.
                sock = getattr(getattr(response.fp, "raw", None), "_sock", None)
                if sock:
                    sock.settimeout(remaining)
                chunk = response.read1(65536)
                if time.monotonic() >= deadline or getattr(conn, "interrupted", False):
                    raise FetchError("The page timed out. Paste it instead.")
                if not chunk:
                    if getattr(response, "length", None):
                        raise FetchError("The page ended before the complete response arrived.")
                    break
                wire_size += len(chunk)
                if wire_size > max_bytes:
                    raise FetchError("The page exceeds the import size limit.")
                if not inflater:
                    body.extend(chunk)
                while inflater and chunk:
                    if inflater.eof:  # A gzip body may have several members, which count as one page.
                        inflater = zlib.decompressobj(16 + zlib.MAX_WBITS)
                    body.extend(inflater.decompress(chunk, max_bytes + 1 - len(body)))
                    if len(body) > max_bytes or inflater.unconsumed_tail:
                        raise FetchError("The decompressed page exceeds the import size limit.")
                    chunk = inflater.unused_data
            if inflater and not inflater.eof:
                raise FetchError("The compressed page is incomplete or unsupported.")
            if not body:
                raise FetchError("The page is empty. Paste the recipe instead.")
            if time.monotonic() >= deadline or getattr(conn, "interrupted", False):
                raise FetchError("The page timed out. Paste it instead.")
            return bytes(body), media, url
        except FetchError:
            raise
        except zlib.error as exc:
            raise FetchError("The compressed page is incomplete or unsupported.") from exc
        except (OSError, http.client.HTTPException) as exc:
            raise FetchError("The page could not be fetched or timed out. Paste it instead.") from exc
        finally:
            timer.cancel()
            conn.close()
    raise FetchError("The page redirected too many times.")
