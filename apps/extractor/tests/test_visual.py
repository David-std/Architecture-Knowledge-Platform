import base64
import hashlib
import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app import visual
from app.main import app

# Rendering needs the optional visual extra; CI installs the base runtime.
pytest.importorskip("pypdfium2")

FIXTURE = Path(__file__).resolve().parents[3] / "test/fixtures/document-intelligence/s1-digital-two-page.pdf"


class FakeEncoder:
    def __init__(self) -> None:
        self.descriptor = {
            "provider": "fake",
            "model": "fake",
            "dimensions": 3,
            "normalization": "l2",
        }

    def embed_images(self, images):
        return [[1.0, 0.0, float(index)] for index, _ in enumerate(images)]

    def embed_texts(self, texts):
        return [[0.0, 1.0, 0.0] for _ in texts]


def test_renders_every_pdf_page_and_embeds_it() -> None:
    pages = visual.embed_source(FIXTURE, "application/pdf", FakeEncoder())
    assert [page.page for page in pages] == [1, 2]
    assert all(page.width > 1000 for page in pages)  # 150 DPI letter/A4
    assert Image.open(io.BytesIO(pages[0].image_jpeg)).format == "JPEG"
    assert pages[1].vector == [1.0, 0.0, 1.0]


def test_channel_is_off_unless_configured(monkeypatch) -> None:
    monkeypatch.setenv("AKP_EXTRACTOR_TOKEN", "expected")
    monkeypatch.delenv("AKP_VISUAL_PROVIDER", raising=False)
    client = TestClient(app)
    response = client.post(
        "/v1/visual/embed-text",
        json={"texts": ["architecture diagram"]},
        headers={"x-akp-extractor-token": "expected"},
    )
    assert response.status_code == 503


def test_upload_is_authenticated_hash_checked_and_embedded(monkeypatch) -> None:
    monkeypatch.setenv("AKP_EXTRACTOR_TOKEN", "expected")
    monkeypatch.setattr(visual, "configured_visual_encoder", lambda: FakeEncoder())
    content = FIXTURE.read_bytes()
    digest = hashlib.sha256(content).hexdigest()
    client = TestClient(app)
    form = {"expected_sha256": digest, "media_type": "application/pdf"}
    files = {"file": ("doc.pdf", content, "application/pdf")}
    assert (
        client.post("/v1/visual/embed-upload", files=files, data=form).status_code == 401
    )
    mismatch = client.post(
        "/v1/visual/embed-upload",
        files=files,
        data={**form, "expected_sha256": "0" * 64},
        headers={"x-akp-extractor-token": "expected"},
    )
    assert mismatch.status_code == 409
    response = client.post(
        "/v1/visual/embed-upload",
        files=files,
        data=form,
        headers={"x-akp-extractor-token": "expected"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["descriptor"]["provider"] == "fake"
    assert [page["page"] for page in body["pages"]] == [1, 2]
    image = base64.b64decode(body["pages"][0]["imageJpegBase64"])
    assert hashlib.sha256(image).hexdigest() == body["pages"][0]["imageSha256"]
    texts = client.post(
        "/v1/visual/embed-text",
        json={"texts": ["sequence diagram"]},
        headers={"x-akp-extractor-token": "expected"},
    )
    assert texts.json()["vectors"] == [[0.0, 1.0, 0.0]]
