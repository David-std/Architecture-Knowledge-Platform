import hashlib
import io
import shutil

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.main import app


def _post(client: TestClient, content: bytes, media_type: str, page: int, **overrides: str):
    data = {
        "expected_sha256": hashlib.sha256(content).hexdigest(),
        "media_type": media_type,
        "page": str(page),
        **overrides,
    }
    return client.post(
        "/v1/page-image",
        files={"file": ("source", content, media_type)},
        data=data,
        headers={"x-akp-extractor-token": "expected"},
    )


def _png(width: int, height: int) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(output, format="PNG")
    return output.getvalue()


def test_an_image_page_comes_back_as_a_bounded_png(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AKP_EXTRACTOR_TOKEN", "expected")
    client = TestClient(app)
    content = _png(3200, 400)

    denied = client.post(
        "/v1/page-image",
        files={"file": ("source", content, "image/png")},
        data={"expected_sha256": hashlib.sha256(content).hexdigest(), "media_type": "image/png", "page": "1"},
        headers={"x-akp-extractor-token": "wrong"},
    )
    assert denied.status_code == 401
    assert _post(client, content, "image/png", 1, expected_sha256="0" * 64).status_code == 409
    assert _post(client, b"<svg/>", "image/svg+xml", 1).status_code == 415
    assert _post(client, content, "image/png", 2).status_code == 404

    response = _post(client, content, "image/png", 1)
    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    assert response.headers["x-akp-page-count"] == "1"
    with Image.open(io.BytesIO(response.content)) as image:
        assert image.size == (2000, 250)


@pytest.mark.skipif(shutil.which("pdftoppm") is None, reason="pdftoppm not installed")
def test_one_pdf_page_is_rendered(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AKP_EXTRACTOR_TOKEN", "expected")
    client = TestClient(app)
    first = Image.new("RGB", (600, 800), "white")
    second = Image.new("RGB", (800, 600), "black")
    output = io.BytesIO()
    first.save(output, format="PDF", save_all=True, append_images=[second], resolution=72)
    content = output.getvalue()

    response = _post(client, content, "application/pdf", 2)
    assert response.status_code == 200
    assert response.headers["x-akp-page-count"] == "2"
    with Image.open(io.BytesIO(response.content)) as image:
        assert image.width > image.height
        assert image.getpixel((10, 10)) == (0, 0, 0)
    assert _post(client, content, "application/pdf", 3).status_code == 404
