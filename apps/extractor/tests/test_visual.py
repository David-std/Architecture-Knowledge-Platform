import base64
import hashlib
import io
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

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


def test_a_page_of_words_is_embedded_only_when_asked() -> None:
    assert visual.embed_source(FIXTURE, "application/pdf", FakeEncoder()) == []
    pages = visual.embed_source(FIXTURE, "application/pdf", FakeEncoder(), asked={1, 2})
    assert [page.page for page in pages] == [1, 2]
    assert all(page.width > 1000 for page in pages)  # 150 DPI letter/A4
    assert Image.open(io.BytesIO(pages[0].image_jpeg)).format == "JPEG"
    assert pages[1].vector == [1.0, 0.0, 1.0]


def test_a_drawing_is_embedded_without_the_words_around_it(tmp_path: Path) -> None:
    page = visual.plain_page(1, 22)
    draw = ImageDraw.Draw(page)
    draw.rectangle((0, 440, 1240, 1060), fill="white")
    draw.rectangle((200, 500, 1000, 1000), outline="black", width=4)
    draw.rectangle((300, 600, 500, 700), outline="black", width=4)
    draw.line((500, 650, 800, 850), fill="black", width=4)
    source = tmp_path / "two.pdf"
    page.save(source, save_all=True, append_images=[visual.plain_page(2, 22)], resolution=150)
    pages = visual.embed_source(source, "application/pdf", FakeEncoder())
    assert [(each.page, each.region_index) for each in pages] == [(1, 1)]
    left, top, width, height = pages[0].region
    assert (left, top) == pytest.approx((200 / 1240, 500 / 1754), abs=0.02)
    assert (width, height) == pytest.approx((800 / 1240, 500 / 1754), abs=0.02)
    whole = visual.embed_source(source, "application/pdf", FakeEncoder(), asked={1})
    assert [each.region for each in whole] == [None, pages[0].region]


def test_a_picture_is_always_embedded_and_pages_come_in_parts(tmp_path: Path) -> None:
    picture = tmp_path / "one.png"
    Image.new("RGB", (300, 200), "white").save(picture)
    assert len(visual.embed_source(picture, "image/png", FakeEncoder())) == 1
    second = visual.embed_source(FIXTURE, "application/pdf", FakeEncoder(), asked={1, 2}, first=2)
    assert [each.page for each in second] == [2]
    assert visual.page_count(FIXTURE, "application/pdf") == 2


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
    form = {
        "expected_sha256": digest,
        "media_type": "application/pdf",
        "asked_pages": "1,2",
    }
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
    assert body["pageCount"] == 2
    image = base64.b64decode(body["pages"][0]["imageJpegBase64"])
    assert hashlib.sha256(image).hexdigest() == body["pages"][0]["imageSha256"]
    texts = client.post(
        "/v1/visual/embed-text",
        json={"texts": ["sequence diagram"]},
        headers={"x-akp-extractor-token": "expected"},
    )
    assert texts.json()["vectors"] == [[0.0, 1.0, 0.0]]
    assert texts.json()["plainLikeness"] == [0.0]


def test_the_image_model_leaves_most_of_the_computer_to_whoever_uses_it(monkeypatch) -> None:
    monkeypatch.delenv("AKP_MODEL_THREADS", raising=False)
    monkeypatch.setattr(visual.os, "cpu_count", lambda: 32)
    assert visual.model_threads() == 4
    monkeypatch.setattr(visual.os, "cpu_count", lambda: 1)
    assert visual.model_threads() == 1
    monkeypatch.setenv("AKP_MODEL_THREADS", "12")
    assert visual.model_threads() == 12
