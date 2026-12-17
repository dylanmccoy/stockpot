"""Exercise explicit hosted consent with a controlled provider."""
import json
import threading
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from pydantic import ValidationError

from app.config import HostedAIProvider


@pytest.fixture
def hosted_provider(test_settings, monkeypatch):
    calls = []
    result = {"status": 200, "content": json.dumps({
        "recipe": {"title": "Soup", "ingredients": ["1 onion"], "steps": ["Chop onion."]},
        "uncertainties": [{"kind": "quantity", "text": "onion", "question": "Confirm amount."}],
    })}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            calls.append((self.path, self.headers.get("Authorization"),
                          json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(result["status"])
            if result["status"] == 302:
                self.send_header("Location", "/other")
            self.end_headers()
            self.wfile.write(json.dumps({"choices": [{"message": {"content": result["content"]}}]}).encode())

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    monkeypatch.setattr("app.services.hosted_ai.HTTPSConnection",
                        lambda *_args, **_kwargs: HTTPConnection("127.0.0.1", server.server_port, timeout=2))
    test_settings.hosted_ai_providers = {
        "external": HostedAIProvider(endpoint="https://provider.example/v1/chat/completions",
                                     model="cook", api_key="private-provider-key", enabled=True)
    }
    try:
        yield calls, result
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_hosted_requires_explicit_consent_and_exact_preview(auth_client, hosted_provider):
    calls, _ = hosted_provider
    draft = auth_client.post("/api/conversion-drafts", json={
        "source_text": "Soup\n1 onion\napi_key=private-provider-key", "attribution": "Unrelated author"
    }).json()
    path = f"/api/conversion-drafts/{draft['id']}/hosted-ai"
    providers = auth_client.get("/api/conversion-drafts/hosted-ai/providers").json()
    assert providers == [{"name": "external", "endpoint": "https://provider.example/v1/chat/completions", "model": "cook"}]
    preview = auth_client.get(path + "/preview?provider=external").json()
    assert "private-provider-key" not in json.dumps(preview)
    assert "Unrelated author" not in json.dumps(preview)
    assert calls == []
    body = {"revision": draft["revision"], "provider": "external", "preview_token": preview["token"]}
    assert auth_client.post(path, json=body).status_code == 422
    assert auth_client.post(path, json={**body, "consent": False}).status_code == 422
    assert auth_client.post(path, json={**body, "consent": True, "preview_token": "0" * 64}).status_code == 409
    assert calls == []
    response = auth_client.post(path, json={**body, "consent": True})
    assert response.status_code == 200, response.text
    assert calls == [("/v1/chat/completions", "Bearer private-provider-key", preview["payload"])]
    converted = response.json()
    assert converted["conversion_metadata"]["method"] == "hosted_ai"
    assert converted["proposal"]["title"] == "Soup"
    assert auth_client.get("/api/recipes").json() == []


@pytest.mark.parametrize("status,content", [(401, ""), (302, ""), (500, ""), (200, "invalid"),
                                             (200, "private-provider-key")])
def test_hosted_failure_preserves_edits_and_can_retry(auth_client, hosted_provider, status, content):
    calls, result = hosted_provider
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    base = f"/api/conversion-drafts/{draft['id']}"
    edited = auth_client.patch(base, json={"revision": draft["revision"], "proposal": {"title": "My soup"}}).json()
    preview = auth_client.get(base + "/hosted-ai/preview?provider=external").json()
    result.update(status=status, content=content)
    response = auth_client.post(base + "/hosted-ai", json={
        "revision": edited["revision"], "provider": "external", "preview_token": preview["token"], "consent": True
    })
    assert response.status_code in (422, 502)
    assert "private-provider-key" not in response.text
    assert auth_client.get(base).json()["proposal"]["title"] == "My soup"
    assert len(calls) == 1
    assert auth_client.post(base + "/cancel", json={"revision": edited["revision"]}).status_code == 200
    assert len(calls) == 1


def test_hosted_is_disabled_by_default(auth_client, test_settings):
    assert auth_client.get("/api/conversion-drafts/hosted-ai/providers").json() == []
    test_settings.hosted_ai_providers = {
        "external": HostedAIProvider(endpoint="https://provider.example/v1/chat/completions", model="cook", api_key="secret")
    }
    assert auth_client.get("/api/conversion-drafts/hosted-ai/providers").json() == []
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    assert auth_client.get(f"/api/conversion-drafts/{draft['id']}/hosted-ai/preview?provider=external").status_code == 404


@pytest.mark.parametrize("endpoint", ["http://provider.example/v1/chat/completions",
                                       "https://user:password@provider.example/v1/chat/completions",
                                       "https://provider.example/v1/chat/completions?key=secret"])
def test_hosted_requires_safe_https_endpoint(endpoint):
    with pytest.raises(ValidationError):
        HostedAIProvider(endpoint=endpoint, model="cook", api_key="secret")


def test_hosted_retry_requires_review_before_approval(auth_client, hosted_provider):
    calls, result = hosted_provider
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    base = f"/api/conversion-drafts/{draft['id']}"
    edited = auth_client.patch(base, json={"revision": draft["revision"], "proposal": {"title": "My soup"}}).json()
    preview = auth_client.get(base + "/hosted-ai/preview?provider=external").json()
    body = {"revision": edited["revision"], "provider": "external", "preview_token": preview["token"], "consent": True}
    for consent in (1, 1.0, "true"):
        assert auth_client.post(base + "/hosted-ai", json={**body, "consent": consent}).status_code == 422
    result["status"] = 401
    assert auth_client.post(base + "/hosted-ai", json=body).status_code == 502
    assert auth_client.get(base).json()["proposal"]["title"] == "My soup"
    result["status"] = 200
    response = auth_client.post(base + "/hosted-ai", json=body)
    assert response.status_code == 200, response.text
    converted = response.json()
    assert converted["proposal"]["title"] == "My soup"
    assert len(calls) == 2
    assert auth_client.post(base + "/approve", json={"revision": converted["revision"]}).status_code == 422
    reviewed = auth_client.patch(base, json={"revision": converted["revision"], "proposal": converted["proposal"],
                                           "reviewed_flags": list(range(len(converted["flags"])))})
    assert reviewed.status_code == 200, reviewed.text
    approved = auth_client.post(base + "/approve", json={"revision": reviewed.json()["revision"]})
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "approved"
    assert len(calls) == 2


def test_manual_export_redacts_configured_keys_without_contacting_provider(auth_client, hosted_provider):
    calls, _ = hosted_provider
    response = auth_client.post("/api/conversion-drafts/manual-prompt/redact", json={"source": "Soup private-provider-key"})
    assert response.status_code == 200
    assert response.json() == {"source": "Soup [credential removed]"}
    assert calls == []


def test_invalid_configuration_does_not_log_secrets():
    from app.config import Settings

    for create in (
        lambda: HostedAIProvider(endpoint="https://provider.example/v1/chat/completions", model="cook",
                                 api_key="sensitive key"),
        lambda: Settings(hosted_ai_providers={"cloud": {"endpoint": "https://provider.example/v1/chat/completions",
                                                       "api_key": "sensitive-key"}}),
        lambda: HostedAIProvider(endpoint="https://provider.example/sensitive-key/chat/completions", model="cook",
                                 api_key="sensitive-key"),
    ):
        with pytest.raises(ValidationError) as error:
            create()
        assert "sensitive" not in str(error.value)
