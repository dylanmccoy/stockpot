"""Exercise malformed and adversarial website data without network access."""

import socket
import time

import pytest

from app.services import website_import as website


@pytest.mark.parametrize("address", ["fec0::1", "::ffff:127.0.0.1", "2002:7f00:1::", "ff02::1"])
def test_rejects_special_ipv6(monkeypatch, address):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *args, **kwargs: [
        (socket.AF_INET6, socket.SOCK_STREAM, 6, "", (address, 443, 0, 0)),
    ])
    with pytest.raises(website.WebsiteImportError, match="public"):
        website._address("https://example.org", time.monotonic() + 10)


def test_prefers_complete_recipe_over_empty_metadata():
    html = """
    <script type="application/ld+json">{"@type":"Recipe"}</script>
    <script type="application/ld+json">
    {"@type":"Recipe","name":"Toast","recipeIngredient":["Bread"],"recipeInstructions":["Toast it."]}
    </script>
    """
    _, proposal, _ = website.extract_recipe(html, "https://example.org")
    assert proposal["title"] == "Toast"
    assert proposal["ingredients"] == ["Bread"]


def test_invalid_unicode_and_oversize_recipe_fall_back():
    for name in ["\\ud800", "x" * 100001]:
        html = '<script type="application/ld+json">{"@type":"Recipe","name":"' + name + '"}</script>'
        with pytest.raises(website.WebsiteImportError):
            website.extract_recipe(html, "https://example.org")


def test_malformed_html_falls_back():
    with pytest.raises(website.WebsiteImportError):
        website.extract_recipe("<![unknown]>", "https://example.org")
