"""Image mappings preserve reviewed corrections and recognition flags."""

from app.config import LocalAIProvider
from app.services.image_recipe_mapping import map_transcription
from tests.test_image_import import request_image


def test_map_correct_cancel_resume_and_retry(auth_client):
    source = "Soup\nIngredients\n- 1/2 cup butter\nInstructions\n1. Melt butter."
    draft = auth_client.post("/api/image-import/preview", json=request_image(source_text=source)).json()
    path = f"/api/conversion-drafts/{draft['id']}"
    assert auth_client.post(path + "/approve", json={"revision": draft["revision"]}).status_code == 422
    mapped = auth_client.post(path + "/image-map", json={"revision": draft["revision"]}).json()
    assert mapped["proposal"]["ingredients"] == ["1/2 cup butter"]
    assert mapped["proposal"]["steps"] == ["Melt butter."]
    proposal = {**mapped["proposal"], "title": "My soup"}
    edited = auth_client.patch(path, json={"revision": mapped["revision"], "proposal": proposal}).json()
    cancelled = auth_client.post(path + "/cancel", json={"revision": edited["revision"]}).json()
    cancelled_list = auth_client.get("/api/conversion-drafts?state=cancelled").json()
    assert cancelled_list[0]["id"] == draft["id"]
    resumed = auth_client.post(path + "/resume", json={"revision": cancelled["revision"]}).json()
    assert resumed["proposal"]["title"] == "My soup"
    retry = auth_client.post(path + "/image-map", json={"revision": resumed["revision"]}).json()
    assert retry["proposal"]["title"] == "My soup"
    assert auth_client.get("/api/recipes").json() == []


def test_provider_mapping_keeps_unreviewed_recognition(auth_client, test_settings, monkeypatch):
    monkeypatch.setattr("app.routers.image_import.transcribe", lambda _: (
        "Soup\n1/3 cup butter",
        [{"kind": "recognition", "line": 2, "text": "1/3 cup butter", "question": "Check fraction."}],
    ))
    test_settings.local_ai_providers = {
        "kitchen": LocalAIProvider(endpoint="http://127.0.0.1:11434", model="cook:local")
    }
    monkeypatch.setattr("app.services.local_ai.generate", lambda *_: (
        {"title": "Soup", "ingredients": ["1/3 cup butter"], "steps": ["Melt butter."]}, [],
    ))
    draft = auth_client.post("/api/image-import/preview", json=request_image()).json()
    path = f"/api/conversion-drafts/{draft['id']}/local-ai"
    preview = auth_client.get(path + "/preview?provider=kitchen").json()
    converted = auth_client.post(path, json={
        "revision": draft["revision"], "provider": "kitchen", "preview_token": preview["token"],
    }).json()
    assert any(flag["kind"] == "recognition" for flag in converted["flags"])
    assert converted["conversion_metadata"]["source_image"]
    assert auth_client.post(path.removesuffix("/local-ai") + "/approve",
                            json={"revision": converted["revision"]}).status_code == 422


def test_correcting_one_line_retains_other_recognition_flags(auth_client, monkeypatch):
    monkeypatch.setattr("app.routers.image_import.transcribe", lambda _: (
        "Soup\n1/3 cup butter\n2 tsp salt", [
            {"kind": "recognition", "line": 2, "text": "1/3 cup butter", "question": "Check butter."},
            {"kind": "recognition", "line": 3, "text": "2 tsp salt", "question": "Check salt."},
        ],
    ))
    draft = auth_client.post("/api/image-import/preview", json=request_image()).json()
    path = "/api/conversion-drafts/" + str(draft["id"])
    edited = auth_client.patch(path, json={
        "revision": draft["revision"], "proposal": draft["proposal"],
        "source_text": "Soup\n1/2 cup butter\n2 tsp salt",
    }).json()
    assert any(flag["text"] == "2 tsp salt" for flag in edited["flags"])
    assert not any(flag["text"] == "1/3 cup butter" for flag in edited["flags"])


def test_mapping_requires_headings():
    import pytest
    with pytest.raises(ValueError):
        map_transcription("Soup\nButter\nMelt it.")
