"""What was read of a page image, and how far it can be relied on.

A page is one of five things. The limits between them come from pages with a
known text, made worse step by step until nobody could read them (ADR 0010):

- ``READ``: about nine words in ten or more are right.
- ``DOUBTFUL``: around half of them are; the text stays, marked.
- ``UNREADABLE``: there is writing and it cannot be read. What the engine
  guessed is not text of the document, so it is not kept as if it were.
- ``PICTURE``: something is drawn and no writing was found in it.
- ``BLANK``: nothing is on it.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from PIL import Image

from ..models import PageBox
from .ocr_engines import OcrEngine, OcrLine

READ = "READ"
DOUBTFUL = "DOUBTFUL"
UNREADABLE = "UNREADABLE"
PICTURE = "PICTURE"
BLANK = "BLANK"
#: The pages whose text is not enough: they are looked for as an image.
NOT_IN_WORDS = frozenset({UNREADABLE, PICTURE})

_KEPT_LINE = 0.5
_READ_FROM = 0.93
_DOUBTFUL_FROM = 0.75
_KEPT_SHARE = 0.6
_RANK = {READ: 3, DOUBTFUL: 2, UNREADABLE: 1, PICTURE: 1, BLANK: 0}


@dataclass(frozen=True)
class PageReading:
    status: str
    confidence: float
    lines: tuple[OcrLine, ...] = ()
    engine: str = ""
    size: tuple[int, int] = (0, 0)
    #: Degrees the page was turned so that its lines run across.
    turned: int = 0
    dpi: int | None = None

    def better_than(self, other: PageReading) -> bool:
        mine = (_RANK[self.status], round(self.confidence, 2), len(self.lines))
        return mine > (_RANK[other.status], round(other.confidence, 2), len(other.lines))


def place_on_page(line: OcrLine, reading: PageReading) -> PageBox | None:
    """Where a line is on the page as it is in the file, before turning it."""

    width, height = reading.size
    if not width or not height:
        return None
    x0, x1 = line.left / width, line.right / width
    y0, y1 = line.top / height, line.bottom / height
    if reading.turned == 90:
        x0, y0, x1, y1 = 1 - y1, x0, 1 - y0, x1
    elif reading.turned == 180:
        x0, y0, x1, y1 = 1 - x1, 1 - y1, 1 - x0, 1 - y0
    elif reading.turned == 270:
        x0, y0, x1, y1 = y0, 1 - x1, y1, 1 - x0
    return PageBox.from_edges(x0, y0, x1, y1, page_width=1, page_height=1)


def has_ink(image: Image.Image) -> bool:
    """Whether something is on the page besides the paper and its grain."""

    small = image.convert("L")
    small.thumbnail((400, 400))
    histogram = small.histogram()
    total = sum(histogram)
    seen, paper = 0, 255
    for shade, count in enumerate(histogram):
        seen += count
        if seen * 2 >= total:
            paper = shade
            break
    far = sum(count for shade, count in enumerate(histogram) if abs(shade - paper) > 48)
    return far > total * 0.002


def judge(lines: Iterable[OcrLine], image: Image.Image) -> tuple[str, float, list[OcrLine]]:
    """The page's status, its confidence and the lines worth keeping."""

    found = list(lines)
    kept = [line for line in found if line.confidence >= _KEPT_LINE]
    letters = sum(len(line.text) for line in found)
    good = sum(len(line.text) for line in kept)
    if not good:
        if letters > 12:
            return UNREADABLE, 0.0, []
        return (PICTURE if has_ink(image) else BLANK), 0.0, []
    confidence = sum(len(line.text) * line.confidence for line in kept) / good
    if confidence < _DOUBTFUL_FROM or good < letters * _KEPT_SHARE:
        # A few loose letters found in a drawing are not a text badly read.
        return (UNREADABLE if letters > 12 else PICTURE), confidence, []
    return (READ if confidence >= _READ_FROM else DOUBTFUL), confidence, kept


def _runs_upwards(lines: list[OcrLine]) -> bool:
    long = [line for line in lines if len(line.text) > 5]
    tall = sum(line.height > line.width * 1.5 for line in long)
    return len(long) > 2 and tall > len(long) * 0.6


def read_page(
    image: Image.Image, engine: OcrEngine, *, language: str | None, dpi: int | None = None
) -> PageReading:
    """Read a page image, turned if its lines run from bottom to top."""

    lines = engine.read(image, language=language)
    turned = 0
    if _runs_upwards(lines):
        turned = 90
        lines = engine.read(image.rotate(turned, expand=True), language=language)
    if lines and engine.upside_down(image.rotate(turned, expand=True), lines):
        turned += 180
        lines = engine.read(image.rotate(turned, expand=True), language=language)
    if turned:
        image = image.rotate(turned, expand=True)
    status, confidence, kept = judge(lines, image)
    return PageReading(
        status=status,
        confidence=confidence,
        lines=tuple(kept),
        engine=engine.name,
        size=image.size,
        turned=turned,
        dpi=dpi,
    )
