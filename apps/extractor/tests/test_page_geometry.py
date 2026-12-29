"""Normalized page geometry on extracted units (W3 region highlighting)."""

from __future__ import annotations

import shutil
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from PIL import Image, ImageDraw, ImageFont
from pydantic import ValidationError

from app.adapters.deterministic import DeterministicTextAdapter
from app.adapters.docling_native import map_docling_document
from app.adapters.ocr_local import (
    TesseractOcrAdapter,
    _lines_of_words,
    _OcrWord,
    page_items,
)
from app.adapters.page_reading import READ, PageReading
from app.adapters.pdf_text_geometry import TextLine, locate_units
from app.models import PageBox
from app.ports import DocumentExtractionRequest

PAGE_WIDTH = 612
PAGE_HEIGHT = 792
SOURCE_HASH = "a" * 64


def _request(path: Path, media_type: str) -> DocumentExtractionRequest:
    return DocumentExtractionRequest(
        source_path=path,
        source_id=f"fixture:{path.name}",
        source_uri=f"fixture://{path.name}",
        media_type=media_type,
    )


def _pdf(*page_streams: str) -> bytes:
    """A minimal PDF with Helvetica text, one content stream per page."""

    count = len(page_streams)
    kids = " ".join(f"{3 + index * 2} 0 R" for index in range(count))
    font_number = 3 + count * 2
    objects: list[bytes] = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {count} >>".encode(),
    ]
    for index, stream_text in enumerate(page_streams):
        stream = stream_text.encode("latin-1")
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_WIDTH} {PAGE_HEIGHT}] "
                f"/Resources << /Font << /F1 {font_number} 0 R >> >> "
                f"/Contents {4 + index * 2} 0 R >>"
            ).encode()
        )
        objects.append(
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"
        )
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    output = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(output))
        output += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(output)
    output += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        output += b"%010d 00000 n \n" % offset
    output += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
        len(objects) + 1,
        xref,
    )
    return bytes(output)


def test_page_box_normalizes_and_clips_to_the_page() -> None:
    box = PageBox.from_edges(61.2, 79.2, 306, 158.4, page_width=612, page_height=792)
    assert box == PageBox(x=0.1, y=0.1, width=0.4, height=0.1)
    clipped = PageBox.from_edges(-10, 700, 700, 900, page_width=612, page_height=792)
    assert clipped is not None
    assert clipped.x == 0 and clipped.x + clipped.width == 1
    assert clipped.y + clipped.height == 1
    assert PageBox.from_edges(700, 10, 800, 20, page_width=612, page_height=792) is None
    with pytest.raises(ValidationError):
        PageBox(x=0.8, y=0.1, width=0.5, height=0.1)


def test_text_layer_pdf_units_carry_one_box_per_line_on_their_page(tmp_path: Path) -> None:
    source = tmp_path / "generated.pdf"
    source.write_bytes(
        _pdf(
            "BT /F1 12 Tf 72 700 Td (Introduction to the service.) Tj ET",
            "BT /F1 12 Tf 72 640 Td (Parked deliveries add random jitter) Tj "
            "0 -16 Td (before each retry.) Tj ET",
        )
    )
    artifact = DeterministicTextAdapter().extract(_request(source, "application/pdf"))

    second = next(item for item in artifact.paragraphs if item.locator.page == 2)
    assert second.text == "Parked deliveries add random jitter\nbefore each retry."
    boxes = second.locator.page_boxes
    assert len(boxes) == 2
    first, last = boxes
    # x = 72 pt of 612; the baseline at 640 pt from the bottom of a 792 pt page.
    assert first.x == pytest.approx(72 / PAGE_WIDTH, abs=1e-3)
    assert first.y < (PAGE_HEIGHT - 640) / PAGE_HEIGHT < first.y + first.height
    assert last.y > first.y
    assert last.width < first.width
    assert all(0 < box.x + box.width <= 1 and 0 < box.y + box.height <= 1 for box in boxes)
    # The same geometry is in the artifact's locator list the worker persists.
    assert any(locator.page_boxes == boxes for locator in artifact.locators)
    on_first = next(item for item in artifact.paragraphs if item.locator.page == 1)
    assert len(on_first.locator.page_boxes) == 1


def test_page_level_transform_of_a_browser_pdf_places_the_boxes(tmp_path: Path) -> None:
    source = tmp_path / "browser.pdf"
    # Browsers print with a page-wide scale and vertical flip before any q or BT.
    source.write_bytes(
        _pdf(
            ".5 0 0 -.5 0 792 cm q 1 0 0 1 0 0 cm "
            "BT /F1 24 Tf 1 0 0 -1 144 304 Tm (Printed from a browser.) Tj ET Q"
        )
    )
    artifact = DeterministicTextAdapter().extract(_request(source, "application/pdf"))

    (box,) = artifact.paragraphs[0].locator.page_boxes
    # 144 and 304 page units at half scale: 72 pt from the left, 152 pt from the top.
    assert box.x == pytest.approx(72 / PAGE_WIDTH, abs=1e-3)
    assert box.y < 152 / PAGE_HEIGHT < box.y + box.height
    assert box.height == pytest.approx(12 * 1.15 / PAGE_HEIGHT, abs=1e-3)


def test_unit_text_absent_from_the_text_layer_gets_no_box() -> None:
    line = TextLine(text="Retrypolicy", box=PageBox(x=0.1, y=0.1, width=0.2, height=0.02))
    body = TextLine(text="Bodytext", box=PageBox(x=0.1, y=0.2, width=0.2, height=0.02))
    located = locate_units([line, body], ["Body text", "Not on this page", ""])
    # The heading line before the match is never included.
    assert located == [[body.box], [], []]


def test_ocr_line_boxes_are_normalized_by_the_scanned_page_size() -> None:
    words = [
        _OcrWord(
            text=text,
            confidence=92.0,
            left=left,
            top=50,
            width=width,
            height=20,
            block_num=1,
            par_num=1,
            line_num=1,
            word_num=index,
        )
        for index, (text, left, width) in enumerate(
            [("Retry", 100, 60), ("policy", 170, 70)], start=1
        )
    ]
    items = page_items(
        PageReading(
            status=READ,
            confidence=0.92,
            lines=tuple(_lines_of_words(words)),
            engine="tesseract",
            size=(1000, 500),
        ),
        source_hash=SOURCE_HASH,
        source_ref="fixture://scan.png",
        page=1,
    )
    assert items[0].text == "Retry policy"
    assert items[0].locator.region is not None
    assert items[0].locator.page_boxes == [PageBox(x=0.1, y=0.1, width=0.14, height=0.04)]


def _font(size: int) -> Any:
    for candidate in (
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/dejavu/DejaVuSans.ttf"),
        Path("C:/Windows/Fonts/arial.ttf"),
    ):
        if candidate.exists():
            return ImageFont.truetype(str(candidate), size=size)
    return ImageFont.load_default()


def test_scanned_image_ocr_places_the_line_where_it_was_drawn(tmp_path: Path) -> None:
    if shutil.which("tesseract") is None:
        pytest.skip("tesseract system binary is not installed in this environment")
    source = tmp_path / "scan.png"
    image = Image.new("RGB", (1400, 600), "white")
    ImageDraw.Draw(image).text((140, 300), "AKP EVIDENCE 123", fill="black", font=_font(72))
    image.save(source)

    artifact = TesseractOcrAdapter().extract(_request(source, "image/png"))

    line = next(item for item in artifact.paragraphs if "AKP" in (item.text or "").upper())
    (box,) = line.locator.page_boxes
    assert box.x == pytest.approx(140 / 1400, abs=0.03)
    assert 0.45 < box.y < 0.6
    assert box.height < 0.2


def test_docling_bottom_left_boxes_are_flipped_to_the_top_of_the_page(tmp_path: Path) -> None:
    provenance = SimpleNamespace(
        page_no=1,
        bbox=SimpleNamespace(l=61.2, t=712.8, r=306, b=633.6, coord_origin="BOTTOMLEFT"),
        charspan=(0, 16),
    )
    paragraph = SimpleNamespace(
        self_ref="#/texts/0",
        label="text",
        text="Native paragraph",
        prov=[provenance],
        children=[],
        parent=None,
        content_layer="body",
        meta={},
    )
    document = SimpleNamespace(
        version="2-test",
        pages={1: SimpleNamespace(size=SimpleNamespace(width=612, height=792))},
        iterate_items=lambda **_: iter([(paragraph, 1)]),
    )
    source = tmp_path / "doc.pdf"
    source.write_bytes(b"provider-fixture")

    artifact = map_docling_document(document, _request(source, "application/pdf"))

    (box,) = artifact.paragraphs[0].locator.page_boxes
    assert box == PageBox(x=0.1, y=0.1, width=0.4, height=0.1)
