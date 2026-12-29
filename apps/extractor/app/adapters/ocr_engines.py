"""The engines that read the words of a page image, all on this machine.

``RapidOcrEngine`` (PP-OCRv6 on ONNX Runtime) is the default: ADR 0010 has the
measures against Tesseract, which stays as the engine for whoever chooses it
and wherever the first one is not installed. An engine returns lines with a box
and a confidence; order, paragraphs and what a page is worth are decided after
it, in the same way for both.
"""

from __future__ import annotations

import os
import threading
from dataclasses import dataclass, field
from typing import Any, Protocol

from PIL import Image

from .word_spaces import ReadLine, with_spaces

RAPIDOCR = "rapidocr"
TESSERACT = "tesseract"
# A page is not enlarged, and a larger one is reduced to this side. Boxes come
# back in the pixels of the page that was given.
_MAX_SIDE = 2400


@dataclass(frozen=True)
class OcrLine:
    """A line as it was read: its box in page pixels and 0 to 1 of confidence."""

    text: str
    confidence: float
    left: float
    top: float
    right: float
    bottom: float
    #: How much the line goes down for each pixel it goes right: a page that was
    #: not straight on the glass.
    slope: float = 0.0
    words: tuple[dict[str, Any], ...] = field(default=(), compare=False)

    @property
    def width(self) -> float:
        return self.right - self.left

    @property
    def height(self) -> float:
        return self.bottom - self.top


class OcrEngine(Protocol):
    name: str
    version: str

    def read(self, image: Image.Image, *, language: str | None) -> list[OcrLine]: ...

    def upside_down(self, image: Image.Image, lines: list[OcrLine]) -> bool: ...


def rapidocr_available() -> bool:
    from importlib.util import find_spec

    return find_spec("rapidocr") is not None and find_spec("onnxruntime") is not None


def _package_version(name: str) -> str:
    from importlib.metadata import PackageNotFoundError, version

    try:
        return version(name)
    except PackageNotFoundError:
        return "unknown"


class RapidOcrEngine:
    """PP-OCRv6 small, one model for 50 languages. It reads with one thread:
    several pages at a time finish a book sooner than several threads a page."""

    name = RAPIDOCR

    def __init__(self) -> None:
        self.version = f"{_package_version('rapidocr')}+pp-ocrv6-small"
        self._local = threading.local()

    def _reader(self) -> Any:
        reader = getattr(self._local, "reader", None)
        if reader is None:
            from rapidocr import RapidOCR

            reader = RapidOCR(
                params={
                    "Global.log_level": "error",
                    # What was read badly is needed to tell a page that cannot
                    # be read from an empty one; it is left out of the text later.
                    "Global.text_score": 0.0,
                    "Global.max_side_len": _MAX_SIDE,
                    "EngineConfig.onnxruntime.intra_op_num_threads": 1,
                    "EngineConfig.onnxruntime.inter_op_num_threads": 1,
                }
            )
            self._local.reader = reader
        return reader

    def read(self, image: Image.Image, *, language: str | None) -> list[OcrLine]:
        import numpy

        # The three steps are named each time: the reader remembers the last ones.
        pixels = numpy.asarray(image.convert("RGB"))
        result = self._reader()(
            pixels,
            use_det=True,
            use_cls=True,
            use_rec=True,
            return_word_box=True,
            return_single_char_box=True,
        )
        if getattr(result, "boxes", None) is None or not result.txts:
            return []
        found: list[ReadLine] = []
        for box, text, letters in zip(
            result.boxes, result.txts, result.word_results, strict=True
        ):
            across = [float(point[0]) for point in box]
            down = [float(point[1]) for point in box]
            run = across[1] - across[0]
            found.append(
                ReadLine(
                    text=str(text),
                    left=min(across),
                    top=min(down),
                    right=max(across),
                    bottom=max(down),
                    slope=(down[1] - down[0]) / run if run > abs(down[1] - down[0]) else 0.0,
                    middles=tuple(
                        (float(place[0][0]) + float(place[1][0])) / 2
                        for letter, _, place in letters
                        if str(letter).strip()
                    ),
                )
            )
        return [
            OcrLine(
                clean, float(score), line.left, line.top, line.right, line.bottom, line.slope
            )
            for line, text, score in zip(
                found, with_spaces(pixels.mean(axis=2), found), result.scores, strict=True
            )
            if (clean := " ".join(text.split()))
        ]

    def upside_down(self, image: Image.Image, lines: list[OcrLine]) -> bool:
        """Lines are turned one by one before they are read, so an upside-down
        page is read well and from its end. A few lines read as they stand and
        turned around tell which way the page is."""

        import numpy

        votes = 0
        wide = [line for line in lines if line.width > line.height * 2]
        for line in sorted(wide, key=lambda each: -len(each.text))[:3]:
            crop = image.convert("RGB").crop(
                (int(line.left), int(line.top), int(line.right) + 1, int(line.bottom) + 1)
            )
            scores = []
            for turned in (crop, crop.rotate(180)):
                result = self._reader()(
                    numpy.asarray(turned), use_det=False, use_cls=False, use_rec=True
                )
                scores.append(float((getattr(result, "scores", None) or [0.0])[0]))
            votes += 1 if scores[1] > scores[0] + 0.05 else -1
        return votes > 0


def chosen_engine_name(requested: object = None) -> str:
    """The engine a request or the administrator named, or the best one here."""

    for value in (requested, os.getenv("AKP_OCR_ENGINE", "")):
        name = str(value or "").strip().lower().removesuffix("-ocr")
        if name in {RAPIDOCR, TESSERACT}:
            return name
    return RAPIDOCR if rapidocr_available() else TESSERACT


def ocr_workers() -> int:
    """How many pages are read at a time (``AKP_OCR_WORKERS``). Each one takes
    a processor and about 700 MB while it reads."""

    configured = os.getenv("AKP_OCR_WORKERS", "").strip()
    if configured.isdigit() and int(configured) > 0:
        return min(int(configured), 32)
    return max(1, min(4, os.cpu_count() or 1))
