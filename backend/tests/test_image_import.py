"""Image import uses controlled images and local OCR responses."""

import base64
import io
import subprocess

import pytest
from PIL import Image, ImageDraw

from app.services import image_import


def image_fixture(text="Soup\n1/2 cup butter"):
    image = Image.new("RGB", (320, 120), "white")
    ImageDraw.Draw(image).multiline_text((10, 10), text, fill="black")
    output = io.BytesIO()
    image.save(output, format="PNG")
    return base64.b64encode(output.getvalue()).decode()


def request_image(**kwargs):
    return {"data": image_fixture(), "media_type": "image/png", "filename": "soup.png", **kwargs}


def test_preview_correct_cancel_retry_and_approve(auth_client, monkeypatch):
    def no_hosted(*_args, **_kwargs):
        pytest.fail("Image import must not contact a hosted provider")

    monkeypatch.setattr("app.services.hosted_ai.generate", no_hosted)
    monkeypatch.setattr("app.routers.image_import.transcribe", lambda _: (
        "Soup\n1/3 cup butter",
        [{"kind": "recognition", "line": 2, "text": "1/3 cup butter", "question": "Check fraction."}],
    ))
    body = request_image(source_url="https://example.org/book", attribution="A Cook")
    draft = auth_client.post("/api/image-import/preview", json=body).json()
    assert draft["conversion_metadata"]["source_image"]["data"] == body["data"]
    assert draft["flags"][0]["kind"] == "recognition"
    path = f"/api/conversion-drafts/{draft['id']}"
    cancelled = auth_client.post(path + "/cancel", json={"revision": draft["revision"]})
    assert cancelled.status_code == 200
    assert auth_client.get("/api/recipes").json() == []

    retry = auth_client.post("/api/image-import/preview", json=body).json()
    path = f"/api/conversion-drafts/{retry['id']}"
    proposal = {"title": "Soup", "ingredients": ["1/2 cup butter"], "steps": ["Melt butter."]}
    corrected = auth_client.patch(path, json={
        "revision": retry["revision"], "proposal": proposal,
        "source_text": "Soup\n1/2 cup butter", "reviewed_flags": [],
    }).json()
    assert corrected["flags"][-1]["text"] == "Corrected transcription"
    assert auth_client.post(path + "/approve", json={"revision": corrected["revision"]}).status_code == 422
    reviewed = auth_client.patch(path, json={
        "revision": corrected["revision"], "proposal": proposal,
        "reviewed_flags": list(range(len(corrected["flags"]))),
    }).json()
    approved = auth_client.post(path + "/approve", json={"revision": reviewed["revision"]}).json()
    again = auth_client.post(path + "/approve", json={"revision": reviewed["revision"]}).json()
    assert again["recipe_id"] == approved["recipe_id"]
    assert len(auth_client.get("/api/recipes").json()) == 1
    provenance = auth_client.get(f"/api/conversion-drafts/provenance/{approved['recipe_id']}").json()
    assert provenance["source_text"] == "Soup\n1/2 cup butter"
    assert provenance["source_url"] == body["source_url"]
    assert provenance["attribution"] == "A Cook"
    assert provenance["conversion_metadata"]["source_image"]["data"] == body["data"]


@pytest.mark.parametrize("changes", [
    {"media_type": "application/pdf"}, {"data": "not-base64"},
    {"media_type": "image/jpeg"}, {"data": base64.b64encode(b"not an image").decode()},
])
def test_reject_unsupported_files_without_creating_drafts(auth_client, changes):
    response = auth_client.post("/api/image-import/preview", json=request_image(**changes))
    assert response.status_code == 422
    assert auth_client.get("/api/conversion-drafts").json() == []


def test_local_recognition_unavailable_allows_manual_transcription(auth_client, monkeypatch):
    def missing(*_args, **_kwargs):
        raise FileNotFoundError("tesseract")

    monkeypatch.setattr(image_import.subprocess, "run", missing)
    response = auth_client.post("/api/image-import/preview", json=request_image())
    assert response.status_code == 422
    assert "manually" in response.json()["detail"]
    response = auth_client.post("/api/image-import/preview", json=request_image(
        source_text="Soup\n1/2 cup butter\nMelt butter.",
    ))
    assert response.status_code == 200
    assert response.json()["source_text"].startswith("Soup")


def test_low_confidence_words_are_flagged(monkeypatch):
    tsv = (
        "page_num\tblock_num\tpar_num\tline_num\tconf\ttext\n"
        "1\t1\t1\t1\t98\tSoup\n"
        "1\t1\t1\t2\t45\t1/3\n"
        "1\t1\t1\t2\t99\tcup\n"
    )
    monkeypatch.setattr(image_import.subprocess, "run", lambda *_a, **_kw:
                        subprocess.CompletedProcess([], 0, stdout=tsv.encode()))
    source, flags = image_import.transcribe(base64.b64decode(image_fixture()))
    assert source == "Soup\n1/3 cup"
    assert flags[0]["line"] == 2
    assert flags[0]["text"] == "1/3 cup"


def test_transcribe_preserves_lines_after_unclosed_quote(monkeypatch):
    tsv = (
        "page_num\tblock_num\tpar_num\tline_num\tconf\ttext\n"
        "1\t1\t1\t1\t98\t\"Grandma's\n"
        "1\t1\t1\t1\t96\tSoup\n"
        "1\t1\t1\t2\t45\t1/3\n"
        "1\t1\t1\t2\t99\tcup\n"
        "1\t1\t1\t2\t95\tbutter\n"
    )
    monkeypatch.setattr(image_import.subprocess, "run", lambda *_a, **_kw:
                        subprocess.CompletedProcess([], 0, stdout=tsv.encode()))
    source, flags = image_import.transcribe(base64.b64decode(image_fixture()))
    assert source == "\"Grandma's Soup\n1/3 cup butter"
    assert len(flags) == 1
    assert flags[0]["line"] == 2
    assert flags[0]["text"] == "1/3 cup butter"
