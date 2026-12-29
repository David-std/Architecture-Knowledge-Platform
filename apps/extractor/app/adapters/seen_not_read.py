"""What a page shows besides the text that was read of it.

Text recognition says how sure it is of what it read, and nothing of the lines
it did not find: half a page out of focus goes unsaid. The ink tells. Blurred,
smeared or drawn, it still darkens the paper, and what lies outside the lines
that were read was not read.
"""

from __future__ import annotations

from collections.abc import Sequence
from statistics import median
from typing import Any

from PIL import Image

from .ocr_engines import OcrLine

#: A line of text is brought to this many pixels: letters blend into bands.
_LINE = 10.0
#: Of the usual darkness of a line, what is taken for the paper and its grain.
_PAPER_SHARE = 0.3
#: The edges, where a scan has the shadow of the cover and other pages.
_EDGE = 0.04
#: Shades between the paper and the faintest line that is read.
_FAINTEST = 0.5


def _paper(small: Any, line: float) -> Any:
    """How light the paper is at each point, whatever the light on it."""

    import cv2
    import numpy

    height, width = small.shape
    tile = max(8, round(6 * line))
    rows = numpy.array_split(small, max(1, round(height / tile)), axis=0)
    light = numpy.array(
        [
            [
                numpy.percentile(part, 85)
                for part in numpy.array_split(row, max(1, round(width / tile)), axis=1)
            ]
            for row in rows
        ],
        dtype="float32",
    )
    if min(light.shape) > 1:
        light = cv2.GaussianBlur(light, (0, 0), 1)
    return cv2.resize(light, (width, height), interpolation=cv2.INTER_LINEAR)


def share_not_read(image: Image.Image, lines: Sequence[OcrLine]) -> float:
    """Of the ink of a page, the part outside the lines that were read, 0 to 1.
    It may be writing, a drawing or a stain."""

    import cv2
    import numpy

    heights = [min(line.height, line.width) for line in lines if len(line.text) > 2]
    if not heights:
        return 0.0
    scale = max(1.0, median(heights) / _LINE)
    line_height = median(heights) / scale
    small: Any = cv2.resize(
        numpy.asarray(image.convert("L")).astype("float32"),
        (max(1, int(image.width / scale)), max(1, int(image.height / scale))),
        interpolation=cv2.INTER_AREA,
    )
    height, width = small.shape

    def within(grid: Any, line: OcrLine, across: float = 0.0, down: float = 0.0) -> Any:
        return grid[
            max(0, int(line.top / scale - down)) : int(line.bottom / scale + down) + 1,
            max(0, int(line.left / scale - across)) : int(line.right / scale + across) + 1,
        ]

    dark_on_light = 0
    for line in lines:
        part = within(small, line)
        if part.size:
            darkest, middle, lightest = numpy.percentile(part, (5, 50, 95))
            dark_on_light += 1 if middle - darkest >= lightest - middle else -1
    if dark_on_light < 0:
        small = 255 - small

    ink: Any = cv2.GaussianBlur(
        numpy.clip(_paper(small, line_height) - small, 0, None), (0, 0), 0.4 * line_height
    )
    was_read = numpy.zeros((height, width), dtype=bool)
    usual = []
    for line in lines:
        part = within(ink, line)
        if part.size:
            usual.append(float(part.mean()))
        within(was_read, line, line_height, line_height / 2)[...] = True
    typical = median(usual) if usual else 0.0
    if typical < _FAINTEST:
        return 0.0
    rest = ink[~was_read]
    grain = float(numpy.median(rest)) if rest.size else 0.0
    # What is very black counts as a line of letters, or a rule would weigh
    # as much as a paragraph.
    ink = numpy.clip(ink - grain - _PAPER_SHARE * typical, 0, 2 * typical)
    top, side = int(_EDGE * height), int(_EDGE * width)
    inner = numpy.zeros_like(was_read)
    inner[top : height - top, side : width - side] = True
    read = float(ink[inner & was_read].sum())
    not_read = float(ink[inner & ~was_read].sum())
    return not_read / (read + not_read) if not_read else 0.0
