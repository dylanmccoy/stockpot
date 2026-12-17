"""Exercise local conversion through a controlled loopback provider."""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from app.config import LocalAIProvider


@pytest.fixture
def local_provider(test_settings):
    calls = []
    result = {"response": json.dumps({
        "recipe": {"title": "Soup", "ingredients": ["1 onion"], "steps": ["Chop onion."]},
        "uncertainties": [{"kind": "quantity", "text": "onion", "question": "Confirm the amount."}],
    })}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            calls.append((self.path, None))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(
                {"cloud": {"disabled": result.get("cloud_disabled", True)}}
                if self.path == "/api/status" else {"models": [{"name": "cook:local"}]}
            ).encode())

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append((self.path, body))
            if result.get("slow"):
                time.sleep(1.5)
            self.send_response(result.get("status", 200))
            if result.get("redirect"):
                self.send_header("Location", result["redirect"])
            self.end_headers()
            try:
                self.wfile.write(json.dumps(result).encode())
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    test_settings.local_ai_providers = {
        "kitchen": LocalAIProvider(endpoint=f"http://127.0.0.1:{server.server_port}", model="cook:local", timeout_seconds=1)
    }
    try:
        yield calls, result
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_local_conversion_previews_tests_and_reviews(auth_client, local_provider, monkeypatch):
    calls, _ = local_provider
    monkeypatch.setenv("HTTP_PROXY", "http://example.invalid:9999")
    providers = auth_client.get("/api/conversion-drafts/local-ai/providers").json()
    assert providers[0]["name"] == "kitchen"
    assert calls == []
    assert auth_client.post("/api/conversion-drafts/local-ai/providers/kitchen/test").status_code == 200
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    path = f"/api/conversion-drafts/{draft['id']}/local-ai"
    preview = auth_client.get(path + "/preview?provider=kitchen").json()
    assert "Soup" in preview["prompt"]
    assert [call[0] for call in calls] == ["/api/status", "/api/tags"]
    response = auth_client.post(path, json={
        "revision": draft["revision"], "provider": "kitchen", "preview_token": preview["token"],
    })
    assert response.status_code == 200, response.text
    converted = response.json()
    assert converted["proposal"]["title"] == "Soup"
    assert converted["conversion_metadata"]["method"] == "local_ai"
    assert any(flag["question"] == "Confirm the amount." for flag in converted["flags"])
    assert converted["reviewed_flags"] == []
    assert calls[2][0] == "/api/status"
    assert calls[3][0] == "/api/generate"
    assert calls[3][1]["prompt"] == preview["prompt"]
    assert calls[3][1]["model"] == "cook:local"
    assert auth_client.get("/api/recipes").json() == []


@pytest.mark.parametrize("failure", ["slow", "malformed", "incomplete", "redirect"])
def test_local_failure_keeps_corrections_and_never_writes(auth_client, local_provider, failure):
    calls, result = local_provider
    if failure == "slow":
        result["slow"] = True
    elif failure == "malformed":
        result["response"] = "not json"
    elif failure == "incomplete":
        result["response"] = json.dumps({"recipe": {"title": "Soup"}, "uncertainties": []})
    else:
        result.update(status=302, redirect="/redirect-target")
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    edited = auth_client.patch(path, json={"revision": draft["revision"], "proposal": {"title": "My correction"}}).json()
    preview = auth_client.get(path + "/local-ai/preview?provider=kitchen").json()
    response = auth_client.post(path + "/local-ai", json={
        "revision": edited["revision"], "provider": "kitchen", "preview_token": preview["token"],
    })
    assert response.status_code in (422, 503, 504), response.text
    after = auth_client.get(path).json()
    assert after["proposal"]["title"] == "My correction"
    assert after["revision"] == edited["revision"]
    assert auth_client.get("/api/recipes").json() == []
    assert [call[0] for call in calls] == ["/api/status", "/api/generate"]


@pytest.mark.parametrize("endpoint", [
    "https://example.org", "http://localhost:11434", "http://192.168.1.2:11434",
    "http://127.0.0.1@evil.example", "http://127.0.0.1/path",
])
def test_provider_configuration_rejects_non_loopback_endpoints(endpoint):
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        LocalAIProvider(endpoint=endpoint, model="cook")


def test_local_retry_preserves_corrections_and_saved_recipe(auth_client, local_provider):
    calls, result = local_provider
    recipe = auth_client.post("/api/recipes", json={
        "title": "Original soup", "ingredients": ["1 onion"], "steps": ["Chop onion."],
        "notes": "password=private-value",
    }).json()
    draft = auth_client.post("/api/conversion-drafts", json={"recipe_id": recipe["id"]}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    preview = auth_client.get(path + "/local-ai/preview?provider=kitchen").json()
    assert "private-value" not in preview["prompt"]
    edited = auth_client.patch(path, json={
        "revision": draft["revision"], "proposal": {**draft["proposal"], "title": "My soup"},
    }).json()
    result["response"] = json.dumps({"recipe": {
        "title": "Other soup",
        "ingredients": [{"id": recipe["ingredients"][0]["id"], "item": "onion"}],
        "steps": [{"id": recipe["step_ids"][0], "text": "Chop onion."}],
    }, "uncertainties": []})
    converted = auth_client.post(path + "/local-ai", json={
        "revision": edited["revision"], "provider": "kitchen", "preview_token": preview["token"],
    })
    assert converted.status_code == 200, converted.text
    assert converted.json()["proposal"]["title"] == "My soup"
    assert auth_client.get(f"/api/recipes/{recipe['id']}").json()["title"] == "Original soup"
    assert calls[1][1]["prompt"] == preview["prompt"]


def test_unknown_provider_never_falls_back_to_hosted(auth_client):
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Soup"}).json()
    response = auth_client.post(f"/api/conversion-drafts/{draft['id']}/local-ai", json={
        "revision": draft["revision"], "provider": "unconfigured", "preview_token": "0" * 64,
    })
    assert response.status_code == 404
    assert auth_client.get("/api/recipes").json() == []


def test_cloud_enabled_or_changed_preview_never_receives_source(auth_client, local_provider):
    calls, result = local_provider
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Private soup"}).json()
    path = f"/api/conversion-drafts/{draft['id']}/local-ai"
    preview = auth_client.get(path + "/preview?provider=kitchen").json()
    assert auth_client.post(path, json={
        "revision": draft["revision"], "provider": "kitchen", "preview_token": "0" * 64,
    }).status_code == 409
    assert calls == []
    result["cloud_disabled"] = False
    assert auth_client.post(path, json={
        "revision": draft["revision"], "provider": "kitchen", "preview_token": preview["token"],
    }).status_code == 503
    assert [call[0] for call in calls] == ["/api/status"]


def test_reconversion_uses_current_recipe_not_historical_source(auth_client, local_provider):
    draft = auth_client.post("/api/conversion-drafts", json={"source_text": "Old soup with one onion"}).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    edited = auth_client.patch(path, json={
        "revision": draft["revision"],
        "proposal": {"title": "Soup", "ingredients": [{"item": "onion", "quantity": 1}], "steps": ["Chop."]},
    }).json()
    approved = auth_client.post(path + "/approve", json={"revision": edited["revision"]}).json()
    recipe_id = approved["recipe_id"]
    updated = auth_client.put(f"/api/recipes/{recipe_id}", json={
        "title": "Double onion soup", "ingredients": [{"item": "onion", "quantity": 2}], "steps": ["Chop."],
    })
    assert updated.status_code == 200, updated.text
    current = auth_client.post("/api/conversion-drafts", json={"recipe_id": recipe_id}).json()
    assert current["source_text"] == "Old soup with one onion"
    preview = auth_client.get(f"/api/conversion-drafts/{current['id']}/local-ai/preview?provider=kitchen").json()
    assert "Double onion soup" in preview["prompt"]
    assert '"quantity": 2.0' in preview["prompt"]
