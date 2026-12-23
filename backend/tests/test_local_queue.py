"""Local queue ownership, recovery and revision safety."""
import json
from uuid import uuid4

import pytest

from app.config import LocalAIProvider
from app.services import local_ai


@pytest.fixture
def queue(test_settings, monkeypatch):
    test_settings.local_ai_providers = {
        "kitchen": LocalAIProvider(endpoint="http://127.0.0.1:11439", model="cook", queued=True)
    }
    jobs = {}
    calls = []
    def submit(provider, prompt):
        key = str(uuid4())
        jobs[key] = {"status": "paused"}
        calls.append((key, prompt))
        return key
    monkeypatch.setattr(local_ai, "queue_submit", submit)
    monkeypatch.setattr(local_ai, "queue_status", lambda provider, key: jobs[key])
    monkeypatch.setattr(local_ai, "queue_cancel", lambda provider, key: jobs[key]["status"] == "paused")
    return jobs, calls


def start(client):
    draft = client.post("/api/conversion-drafts", json={"source_text": "Soup\n1 onion\nChop onion."}).json()
    path = f"/api/conversion-drafts/{draft['id']}/local-ai"
    token = client.get(path + "/preview?provider=kitchen").json()["token"]
    body = {"revision": draft["revision"], "provider": "kitchen", "preview_token": token}
    return draft, path, body


def test_queue_resume_apply_and_deduplicate(auth_client, queue):
    jobs, calls = queue
    draft, path, body = start(auth_client)
    assert auth_client.get(path + "/queue").json() is None
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    assert len(calls) == 1
    assert auth_client.get(path + "/queue").json()["status"] == "paused"
    assert auth_client.post(path + "/queue/apply", json={"revision": draft["revision"]}).status_code == 409
    jobs[calls[0][0]] = {"status": "completed", "response": json.dumps({
        "recipe": {"title": "Soup", "ingredients": ["1 onion"], "steps": ["Chop onion."]},
        "uncertainties": [],
    })}
    assert auth_client.get(path + "/queue").json()["status"] == "completed"
    result = auth_client.post(path + "/queue/apply", json={"revision": draft["revision"]})
    assert result.status_code == 200, result.text
    assert result.json()["proposal"]["title"] == "Soup"
    assert auth_client.get(path + "/queue").json() is None
    assert auth_client.get("/api/recipes").json() == []


def test_queue_stale_and_discard(auth_client, queue):
    jobs, calls = queue
    draft, path, body = start(auth_client)
    auth_client.post(path + "/queue", json=body)
    jobs[calls[0][0]] = {"status": "completed", "response": "invalid"}
    edited = auth_client.patch(path.removesuffix("/local-ai"), json={
        "revision": draft["revision"], "proposal": {"title": "My soup"},
    }).json()
    assert auth_client.get(path + "/queue").json()["status"] == "stale"
    assert auth_client.post(path + "/queue/apply", json={"revision": edited["revision"]}).status_code == 409
    assert auth_client.post(path + "/queue/discard").status_code == 200
    assert auth_client.get(path + "/queue").json() is None
    assert auth_client.get(path.removesuffix("/local-ai")).json()["proposal"]["title"] == "My soup"


def test_queue_auth_and_invalid_result(auth_client, client, queue):
    jobs, calls = queue
    draft, path, body = start(auth_client)
    assert client.get(path + "/queue", headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert client.post(path + "/queue", json=body, headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert auth_client.post(path + "/queue", json={**body, "preview_token": "0"*64}).status_code == 409
    assert not calls
    auth_client.post(path + "/queue", json=body)
    jobs[calls[0][0]] = {"status": "completed", "response": "invalid"}
    assert auth_client.post(path + "/queue/apply", json={"revision": draft["revision"]}).status_code == 422
    assert auth_client.get(path + "/queue").json()["status"] == "completed"
    assert auth_client.post(path + "/queue/discard").status_code == 200


def test_queue_submission_failure_requires_discard(auth_client, queue, monkeypatch):
    def fail(*args):
        raise local_ai.LocalAIError("Unavailable")
    monkeypatch.setattr(local_ai, "queue_submit", fail)
    _, path, body = start(auth_client)
    assert auth_client.post(path + "/queue", json=body).status_code == 503
    assert auth_client.get(path + "/queue").json()["status"] == "unknown"
    assert auth_client.post(path + "/queue/discard").status_code == 200
    assert auth_client.get(path + "/queue").json() is None


def test_other_user_cannot_observe_or_discard_queue(auth_client, queue):
    _, path, body = start(auth_client)
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    login = {"username": "queue-other", "password": "correct horse battery"}
    assert auth_client.post("/api/auth/register", json={
        **login, "code": "phase2-test-registration-code",
    }).status_code == 201
    token = auth_client.post("/api/auth/login", json=login).json()["token"]
    headers = {"Authorization": "Bearer " + token}
    assert auth_client.get(path + "/queue", headers=headers).status_code == 404
    assert auth_client.post(path + "/queue/discard", headers=headers).status_code == 404
    assert auth_client.get(path + "/queue").json()["status"] == "paused"


def test_removed_provider_leaves_discardable_stale_request(auth_client, queue, test_settings):
    _, path, body = start(auth_client)
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    test_settings.local_ai_providers = {}
    assert auth_client.get(path + "/queue").json()["status"] == "stale"
    assert auth_client.post(path + "/queue/discard").status_code == 200
    assert auth_client.get(path + "/queue").json() is None



def test_unavailable_queue_remains_discardable_after_reload(auth_client, queue, monkeypatch):
    _, path, body = start(auth_client)
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    def unavailable(*args):
        raise local_ai.LocalAIError("Unavailable")
    monkeypatch.setattr(local_ai, "queue_status", unavailable)
    monkeypatch.setattr(local_ai, "queue_cancel", unavailable)
    result = auth_client.get(path + "/queue")
    assert result.status_code == 200
    assert result.json() == {"provider": "kitchen", "status": "unavailable"}
    assert auth_client.post(path + "/queue/discard").json() == {"cancelled": False}
    assert auth_client.get(path + "/queue").json() is None



def test_discard_cancels_stale_job_only_for_same_provider(auth_client, queue, monkeypatch, test_settings):
    _, calls = queue
    draft, path, body = start(auth_client)
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    cancelled = []
    monkeypatch.setattr(local_ai, "queue_cancel", lambda provider, key: cancelled.append(key) or True)
    edited = auth_client.patch(path.removesuffix("/local-ai"), json={
        "revision": draft["revision"], "proposal": {"title": "Edited soup"},
    })
    assert edited.status_code == 200
    assert auth_client.get(path + "/queue").json()["status"] == "stale"
    assert auth_client.post(path + "/queue/discard").json() == {"cancelled": True}
    assert cancelled == [calls[0][0]]

    current = edited.json()
    body["revision"] = current["revision"]
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    test_settings.local_ai_providers["kitchen"] = LocalAIProvider(
        endpoint="http://127.0.0.1:11440", model="cook", queued=True
    )
    assert auth_client.post(path + "/queue/discard").json() == {"cancelled": False}
    assert cancelled == [calls[0][0]]



def test_apply_rechecks_provider_after_status_request(auth_client, queue, monkeypatch, test_settings):
    draft, path, body = start(auth_client)
    assert auth_client.post(path + "/queue", json=body).status_code == 200
    def changed_provider(provider, job_id):
        test_settings.local_ai_providers["kitchen"] = LocalAIProvider(
            endpoint="http://127.0.0.1:11440", model="cook", queued=True
        )
        return {"status": "completed", "response": json.dumps({
            "recipe": {"title": "Soup", "ingredients": ["1 onion"], "steps": ["Chop onion."]},
            "uncertainties": [],
        })}
    monkeypatch.setattr(local_ai, "queue_status", changed_provider)
    assert auth_client.post(path + "/queue/apply", json={"revision": draft["revision"]}).status_code == 409
    assert auth_client.get(path.removesuffix("/local-ai")).json()["proposal"] == draft["proposal"]
    assert auth_client.get(path + "/queue").json()["status"] == "stale"
