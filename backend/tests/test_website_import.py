"""Website imports use fixtures and never contact a live website."""

import json
import socket

import pytest

from app.services import website_import as website

STRUCTURED = """<html><script type="application/ld+json">
{"@graph":[{"@type":"WebPage"},{"@type":["Recipe"],"name":"Onion soup",
"author":{"@type":"Person","name":"A Cook"},
"recipeIngredient":["2 onions","1 tbsp butter"],
"recipeInstructions":[{"@type":"HowToSection","itemListElement":[
{"@type":"HowToStep","text":"Slice onions."},{"text":"Melt butter."}]}]}]}
</script></html>"""


def test_structured_preview_correction_and_approval(auth_client, monkeypatch):
    def no_hosted_request(*_args, **_kwargs):
        pytest.fail("Website import must not call a hosted provider")

    monkeypatch.setattr("app.services.hosted_ai.generate", no_hosted_request)
    monkeypatch.setattr(
        "app.routers.website_import.fetch_page",
        lambda url: (STRUCTURED, "https://example.org/final"),
    )
    response = auth_client.post("/api/website-import/preview", json={"url": "https://example.org/soup"})
    assert response.status_code == 200, response.text
    draft = response.json()
    assert draft["source_url"] == "https://example.org/soup"
    assert draft["attribution"] == "A Cook"
    assert draft["conversion_metadata"]["resolved_url"] == "https://example.org/final"
    assert json.loads(draft["source_text"])["name"] == "Onion soup"
    assert draft["proposal"]["steps"] == ["Slice onions.", "Melt butter."]
    assert auth_client.get("/api/recipes").json() == []
    path = f"/api/conversion-drafts/{draft['id']}"
    corrected = dict(draft["proposal"], title="My onion soup")
    edited = auth_client.patch(path, json={
        "revision": draft["revision"], "proposal": corrected,
        "reviewed_flags": list(range(len(draft["flags"]))),
    }).json()
    approved = auth_client.post(path + "/approve", json={"revision": edited["revision"]})
    assert approved.status_code == 200, approved.text
    recipe_id = approved.json()["recipe_id"]
    provenance = auth_client.get(f"/api/conversion-drafts/provenance/{recipe_id}").json()
    assert provenance["attribution"] == "A Cook"
    assert provenance["source_url"] == "https://example.org/soup"
    assert provenance["conversion_metadata"]["method"] == "website"
    assert auth_client.get(f"/api/recipes/{recipe_id}").json()["title"] == "My onion soup"


def test_incomplete_and_unstructured_pages(auth_client, monkeypatch):
    monkeypatch.setattr(
        "app.routers.website_import.fetch_page",
        lambda url: ('<script type="application/ld+json">{"@type":"Recipe","name":"Toast","author":"A Cook"}</script>', url),
    )
    draft = auth_client.post("/api/website-import/preview", json={"url": "https://example.org"}).json()
    assert draft["proposal"]["title"] == "Toast"
    assert draft["proposal"]["ingredients"] == []
    assert {flag["text"] for flag in draft["flags"] if flag["kind"] == "incomplete"} == {"ingredients", "steps"}
    cancelled = auth_client.post(f"/api/conversion-drafts/{draft['id']}/cancel",
                                 json={"revision": draft["revision"]})
    assert cancelled.status_code == 200
    assert cancelled.json()["source_url"] == "https://example.org"
    assert cancelled.json()["attribution"] == "A Cook"
    assert '"Toast"' in cancelled.json()["source_text"]
    assert auth_client.get("/api/recipes").json() == []
    monkeypatch.setattr("app.routers.website_import.fetch_page", lambda url: ("<p>Toast</p>", url))
    failed = auth_client.post("/api/website-import/preview", json={"url": "https://example.org"})
    assert failed.status_code == 422
    assert "Paste" in failed.json()["detail"]


@pytest.mark.parametrize("url", [
    "file:///etc/passwd", "http://user@example.org", "https://example.org:444/",
    "http://127.0.0.1/", "http://169.254.169.254/", "http://[::1]/",
])
def test_rejects_unsafe_destinations(url):
    with pytest.raises(website.WebsiteImportError):
        website.fetch_page(url)


def test_redirect_rechecks_destination_and_blocks_private_dns(monkeypatch):
    def resolve(host, port, **kwargs):
        address = "93.184.216.34" if host == "example.org" else "127.0.0.1"
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port))]

    class Socket:
        def shutdown(self, _): pass
        def close(self): pass

    class Connection:
        def __init__(self, *args, **kwargs): pass
        def request(self, *args, **kwargs): pass
        def getresponse(self): return self
        status = 302
        def getheader(self, name, default=None): return "http://internal.example/"
        def close(self): pass

    addresses = []
    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setattr(socket, "create_connection", lambda addr, **kw: addresses.append(addr) or Socket())
    monkeypatch.setattr(website.http.client, "HTTPConnection", Connection)
    with pytest.raises(website.WebsiteImportError, match="public"):
        website.fetch_page("http://example.org")
    assert addresses == [("93.184.216.34", 80)]


def test_unreachable_page_preserves_manual_path(auth_client, monkeypatch):
    def unreachable(_):
        raise website.WebsiteImportError("Website could not be reached. Paste the source manually.")

    monkeypatch.setattr("app.routers.website_import.fetch_page", unreachable)
    assert auth_client.post("/api/website-import/preview", json={"url": "https://example.org"}).status_code == 422
    draft = auth_client.post("/api/conversion-drafts", json={
        "source_text": "Toast\n1 slice bread", "source_url": "https://example.org",
    }).json()
    assert draft["source_url"] == "https://example.org"
    assert auth_client.get("/api/recipes").json() == []
