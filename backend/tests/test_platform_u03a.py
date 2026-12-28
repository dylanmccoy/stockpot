"""Every page has an address, and the server answers it with the app (U03A)."""

import pytest
from fastapi.testclient import TestClient

from platform_app.main import create_app

APP = "<html>the app</html>"


@pytest.fixture(scope="module")
def dist(tmp_path_factory):
    folder = tmp_path_factory.mktemp("app") / "dist"
    (folder / "assets").mkdir(parents=True)
    (folder / "platform.html").write_text(APP)
    (folder / "secret.txt").write_text("secret")
    (folder / "assets" / "app.js").write_text("code")
    return folder


@pytest.fixture(scope="module")
def client(dist):
    app = create_app(dist.with_name("platform.sqlite"), "fixture-code", dist)
    # An address is answered as it is, without following a redirect.
    with TestClient(app, follow_redirects=False) as client:
        yield client
    app.state.engine.dispose()


@pytest.mark.parametrize("address", [
    "/", "/platform.html", "/recipes", "/recipes/x", "/recipes/x/edit-text?format=json", "/shopping/", "/nope",
    "/apiary", "/assets-list", "/secret.txt", "/..%2fsecret.txt", "/%2e%2e/platform.sqlite", "/parts.html",
])
def test_other_addresses_send_only_the_app(client, address):
    reply = client.get(address)
    assert (reply.status_code, reply.text) == (200, APP)
    assert reply.headers["content-type"].startswith("text/html")
    # Else a browser could open an old copy, whose files are gone, after an update.
    assert reply.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize(("method", "address", "status"), [
    ("GET", "/api", 404), ("GET", "/api/", 404), ("GET", "/api/nope", 404), ("GET", "/api/recipes/x/nope", 404),
    ("GET", "/%61pi/nope", 404), ("GET", "/assets/nope.js", 404), ("GET", "/assets/..%2fsecret.txt", 404),
    ("GET", "/assets/app.js", 200), ("POST", "/api/nope", 404), ("GET", "/api/login", 405),
    ("GET", "/api/recipes/", 307), ("POST", "/recipes/x", 404), ("PUT", "/recipes/x", 404), ("POST", "/", 405),
    ("GET", "/docs", 200), ("GET", "/openapi.json", 200), ("GET", "/api/recipes", 401),
])
def test_api_and_asset_answers_stay(client, method, address, status):
    reply = client.request(method, address)
    assert reply.status_code == status
    assert APP not in reply.text


def test_a_missing_api_route_says_so_in_json(client):
    assert client.get("/api/nope").json()["detail"]["code"] == "not_found"


@pytest.mark.parametrize("address", ["/", "/recipes/x", "/platform.html"])
def test_without_a_frontend_other_addresses_are_404(tmp_path, address):
    app = create_app(tmp_path / "platform.sqlite", "fixture-code")
    with TestClient(app) as client:
        assert client.get(address).status_code == 404
    app.state.engine.dispose()
