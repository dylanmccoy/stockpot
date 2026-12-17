"""Fetch public recipe pages and extract schema.org recipe data without executing it."""

import http.client
import ipaddress
import json
import queue
import socket
import ssl
import threading
import time
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit, urlunsplit

MAX_BYTES = 1_000_000
TIMEOUT = 10
MAX_REDIRECTS = 3


class WebsiteImportError(ValueError):
    """A page could not be safely fetched or interpreted."""


def _address(url, deadline):
    try:
        parts = urlsplit(url)
        port = parts.port if parts.port is not None else (443 if parts.scheme == "https" else 80)
        host = parts.hostname
        if (parts.scheme not in ("http", "https") or not host or parts.username is not None
                or parts.password is not None or port != (443 if parts.scheme == "https" else 80)
                or any(ord(c) < 33 for c in url)):
            raise ValueError
        host = host.encode("idna").decode("ascii")
    except (ValueError, UnicodeError) as exc:
        raise WebsiteImportError("Use a public HTTP or HTTPS URL on its default port.") from exc

    # DNS resolution has a deadline too. Pin the validated address for the connection.
    answers = queue.Queue(maxsize=1)

    def resolve():
        try:
            answers.put(socket.getaddrinfo(host, port, type=socket.SOCK_STREAM))
        except OSError:
            answers.put([])

    threading.Thread(target=resolve, daemon=True).start()
    try:
        records = answers.get(timeout=max(0, deadline - time.monotonic()))
    except queue.Empty as exc:
        raise WebsiteImportError("Website lookup timed out.") from exc
    addresses = list(dict.fromkeys(row[4][0] for row in records))
    if not addresses:
        raise WebsiteImportError("Website could not be found.")
    for address in addresses:
        ip = ipaddress.ip_address(address)
        if (not ip.is_global or ip.is_multicast or ip.is_reserved
                or getattr(ip, "is_site_local", False) or getattr(ip, "ipv4_mapped", None)
                or getattr(ip, "sixtofour", None) or getattr(ip, "teredo", None)):
            raise WebsiteImportError("Only public website destinations are permitted.")
    path = urlunsplit(("", "", parts.path or "/", parts.query, ""))
    return parts.scheme, host, port, addresses[0], path


def fetch_page(url):
    deadline = time.monotonic() + TIMEOUT
    try:
        for _ in range(MAX_REDIRECTS + 1):
            scheme, host, port, address, path = _address(url, deadline)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError
            sock = socket.create_connection((address, port), timeout=remaining)
            # Closing the socket at the deadline also bounds slow headers and response bodies.
            sockets = [sock]
            def interrupt():
                try:
                    sockets[0].shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
            timer = threading.Timer(max(0, deadline - time.monotonic()), interrupt)
            timer.daemon = True
            timer.start()
            conn = http.client.HTTPConnection(host, port, timeout=remaining)
            try:
                if scheme == "https":
                    sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host, do_handshake_on_connect=False)
                    sockets[0] = sock
                    sock.do_handshake()
                conn.sock = sock
                conn.request("GET", path, headers={
                    "Accept": "text/html, application/xhtml+xml",
                    "Accept-Encoding": "identity",
                    "User-Agent": "StockpotRecipeImporter/1.0",
                })
                response = conn.getresponse()
                if response.status in (301, 302, 303, 307, 308):
                    location = response.getheader("Location")
                    if not location:
                        raise WebsiteImportError("Website redirected without a destination.")
                    url = urljoin(url, location)
                    continue
                if response.status != 200:
                    raise WebsiteImportError("Website returned an unsuccessful response.")
                if response.getheader("Content-Encoding", "identity").lower() != "identity":
                    raise WebsiteImportError("Compressed pages are not supported.")
                content_type = response.getheader("Content-Type", "").lower()
                if not any(t in content_type for t in ("text/html", "application/xhtml+xml")):
                    raise WebsiteImportError("The URL did not return a web page.")
                body = response.read(MAX_BYTES + 1)
                if len(body) > MAX_BYTES:
                    raise WebsiteImportError("Website page exceeds the size limit.")
                charset = response.headers.get_content_charset() or "utf-8"
                try:
                    return body.decode(charset, errors="replace"), url
                except LookupError:
                    return body.decode("utf-8", errors="replace"), url
            finally:
                timer.cancel()
                conn.close()
                sock.close()
        raise WebsiteImportError("Website redirected too many times.")
    except WebsiteImportError:
        raise
    except (OSError, http.client.HTTPException, ValueError) as exc:
        raise WebsiteImportError("Website could not be reached within the allowed limits.") from exc


class _RecipeScripts(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.scripts = []
        self.current = None

    def handle_starttag(self, tag, attrs):
        if tag.lower() == "script" and (dict(attrs).get("type") or "").lower().split(";")[0].strip() == "application/ld+json":
            self.current = []

    def handle_data(self, data):
        if self.current is not None:
            self.current.append(data)

    def handle_endtag(self, tag):
        if tag.lower() == "script" and self.current is not None:
            self.scripts.append("".join(self.current))
            self.current = None


def _recipes(value):
    if isinstance(value, dict):
        types = value.get("@type", [])
        if isinstance(types, str):
            types = [types]
        if isinstance(types, list) and any(t in ("Recipe", "https://schema.org/Recipe", "http://schema.org/Recipe") for t in types):
            yield value
        for item in value.values():
            yield from _recipes(item)
    elif isinstance(value, list):
        for item in value:
            yield from _recipes(item)


def _instructions(value):
    if isinstance(value, str):
        return [value] if value.strip() else []
    if isinstance(value, list):
        return [step for item in value for step in _instructions(item)]
    if isinstance(value, dict):
        if "itemListElement" in value:
            return _instructions(value["itemListElement"])
        return _instructions(value.get("text", ""))
    return []


def extract_recipe(html, source_url):
    parser = _RecipeScripts()
    try:
        parser.feed(html)
        candidates = []
        for script in parser.scripts:
            try:
                candidates.extend(list(_recipes(json.loads(script))))
            except (ValueError, RecursionError):
                continue
        if candidates:
            recipe = max(candidates, key=lambda item: sum(bool(item.get(key)) for key in
                         ("name", "recipeIngredient", "recipeInstructions")))
            chunks = []
            size = 0
            for chunk in json.JSONEncoder(ensure_ascii=False, indent=2).iterencode(recipe):
                size += len(chunk)
                if size > 100000:
                    raise WebsiteImportError("Recipe data is too large. Paste the source manually.")
                chunks.append(chunk)
            original = "".join(chunks)
            try:
                original.encode("utf-8")
            except UnicodeEncodeError as exc:
                raise WebsiteImportError("Recipe data has invalid text. Paste the source manually.") from exc
            name = recipe.get("name")
            ingredients = recipe.get("recipeIngredient", [])
            if isinstance(ingredients, str):
                ingredients = [ingredients]
            if not isinstance(ingredients, list):
                ingredients = []
            ingredients = [line for line in ingredients if isinstance(line, str) and line.strip()]
            steps = _instructions(recipe.get("recipeInstructions", []))
            author = recipe.get("author", "")
            if isinstance(author, list):
                author = ", ".join(a.get("name", "") if isinstance(a, dict) else a for a in author if isinstance(a, (str, dict)) and isinstance(a.get("name", "") if isinstance(a, dict) else a, str))
            elif isinstance(author, dict):
                author = author.get("name", "")
            attribution = author[:500] if isinstance(author, str) else ""
            proposal = {
                "title": name[:200] if isinstance(name, str) and name.strip() else "Imported recipe",
                "ingredients": ingredients,
                "steps": [step[:2000] for step in steps],
                "source_url": source_url,
            }
            return original, proposal, attribution
    except (RecursionError, AssertionError) as exc:
        raise WebsiteImportError("Recipe data could not be read. Paste the source manually.") from exc
    raise WebsiteImportError("No structured recipe was found. Paste the source manually.")
