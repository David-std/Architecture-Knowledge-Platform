"""One page of a stored source as a bounded PNG, for an agent or viewer to look at.

Text extraction and generated descriptions lose what a figure shows: which box
an arrow joins, where a part sits. The original page lets a multimodal reader
check it. PDFs are rasterized with ``pdftoppm`` (already required for local
OCR); raster images are decoded and re-encoded, so the response is always a
plain PNG no larger than ``MAX_SIDE`` pixels on its longer side.
"""

from __future__ import annotations

import io
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

MAX_SIDE = 2000
PDF_DPI = 150
IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp"}
PAGE_TYPES = {"application/pdf", *IMAGE_TYPES}


class PageImageError(ValueError):
    """The page cannot be produced; ``code`` is a stable reason."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def page_picture(
    path: Path, media_type: str, page: int, largest_bytes: int | None = None
) -> tuple[bytes, str, int]:
    """``(bytes, media_type, page_count)``: the PNG, or a JPEG when that is too big."""

    png, count = page_png(path, media_type, page)
    if largest_bytes is None or len(png) <= largest_bytes:
        return png, "image/png", count
    with Image.open(io.BytesIO(png)) as image:
        for quality in (90, 75, 55):
            output = io.BytesIO()
            image.save(output, format="JPEG", quality=quality)
            if output.tell() <= largest_bytes:
                break
    return output.getvalue(), "image/jpeg", count


def page_png(path: Path, media_type: str, page: int) -> tuple[bytes, int]:
    """Return ``(png_bytes, page_count)`` for one 1-based page of a source."""

    if media_type not in PAGE_TYPES:
        raise PageImageError("PAGE_IMAGE_UNSUPPORTED_MEDIA_TYPE")
    if page < 1:
        raise PageImageError("PAGE_IMAGE_PAGE_OUT_OF_RANGE")
    if media_type in IMAGE_TYPES:
        if page != 1:
            raise PageImageError("PAGE_IMAGE_PAGE_OUT_OF_RANGE")
        with Image.open(path) as image:
            return _bounded_png(image), 1
    count = _pdf_page_count(path)
    if page > count:
        raise PageImageError("PAGE_IMAGE_PAGE_OUT_OF_RANGE")
    executable = shutil.which("pdftoppm")
    if executable is None:
        raise PageImageError("PAGE_IMAGE_RENDERER_UNAVAILABLE")
    with tempfile.TemporaryDirectory(prefix="akp-page-") as directory:
        prefix = Path(directory) / "page"
        process = subprocess.run(
            [executable, "-png", "-r", str(PDF_DPI), "-f", str(page), "-l", str(page),
             "-singlefile", str(path), str(prefix)],
            capture_output=True,
            check=False,
            timeout=120,
        )
        rendered = prefix.with_suffix(".png")
        if process.returncode != 0 or not rendered.exists():
            raise PageImageError("PAGE_IMAGE_RENDER_FAILED")
        with Image.open(rendered) as image:
            return _bounded_png(image), count


def _pdf_page_count(path: Path) -> int:
    executable = shutil.which("pdfinfo")
    if executable is None:
        raise PageImageError("PAGE_IMAGE_RENDERER_UNAVAILABLE")
    process = subprocess.run(
        [executable, str(path)], capture_output=True, text=True, check=False, timeout=60
    )
    for line in process.stdout.splitlines():
        if line.startswith("Pages:"):
            return int(line.split(":", 1)[1].strip())
    raise PageImageError("PAGE_IMAGE_RENDER_FAILED")


def _bounded_png(image: Image.Image) -> bytes:
    converted = image.convert("RGB")
    converted.thumbnail((MAX_SIDE, MAX_SIDE))
    output = io.BytesIO()
    converted.save(output, format="PNG", optimize=True)
    return output.getvalue()
