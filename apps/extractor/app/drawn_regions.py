"""The parts of a page that are drawn and not written.

A line of text is as tall as its letters. A diagram, a photo, a chart or a
ruled table holds together over several lines, and that is what is looked for,
in the image of the page, so it holds for a scan as for a digital file.
"""

from __future__ import annotations

from statistics import median
from typing import Any

from PIL import Image

#: Left, top, right and bottom, in the pixels of the page.
Region = tuple[int, int, int, int]

_LOOKED_AT = 900
_LARGEST = 4


def _near(one: list[int], two: list[int], gap: float) -> bool:
    return (
        one[0] - gap <= two[2]
        and two[0] - gap <= one[2]
        and one[1] - gap <= two[3]
        and two[1] - gap <= one[3]
    )


def _joined(parts: list[list[int]], gap: float) -> list[list[int]]:
    """Parts next to each other are one drawing: its box, its arrows, its key."""

    whole: list[list[int]] = []
    for part in parts:
        merged = part
        while True:
            beside = [each for each in whole if _near(each, merged, gap)]
            if not beside:
                break
            whole = [each for each in whole if each not in beside]
            for each in beside:
                merged = [
                    min(merged[0], each[0]),
                    min(merged[1], each[1]),
                    max(merged[2], each[2]),
                    max(merged[3], each[3]),
                ]
        whole.append(merged)
    return whole


def drawn_regions(page: Image.Image) -> list[Region]:
    """The drawings of a page, the largest first."""

    import cv2
    import numpy

    gray: Any = numpy.asarray(page.convert("L"))
    scale = max(1, round(max(gray.shape) / _LOOKED_AT))
    small: Any = cv2.resize(
        gray,
        (max(1, gray.shape[1] // scale), max(1, gray.shape[0] // scale)),
        interpolation=cv2.INTER_AREA,
    ).astype("float32")
    height, width = small.shape
    ink = (numpy.abs(small - float(numpy.median(small))) > 28).astype("uint8")
    touching = cv2.dilate(ink, numpy.ones((3, 5), "uint8"))
    _, _, found, _ = cv2.connectedComponentsWithStats(touching, connectivity=8)
    parts = [[int(value) for value in each] for each in found[1:]]
    heights = [each[3] for each in parts if each[2] > 8 and each[4] > 20]
    if not heights:
        return []
    line = float(median(heights))
    # On a page with nothing written, what is drawn sets its own measure.
    line = min(line, height * 0.03)
    tall = [
        [left, top, left + wide, top + high]
        for left, top, wide, high, _ in parts
        if high > max(line * 2.6, height * 0.02) and wide > width * 0.03
    ]
    regions = [
        (each[0] * scale, each[1] * scale, each[2] * scale, each[3] * scale)
        for each in _joined(tall, max(line * 1.2, 6))
        if (each[2] - each[0]) * (each[3] - each[1]) >= 0.02 * height * width
        and each[3] - each[1] > line * 3
    ]
    regions.sort(key=lambda each: (each[0] - each[2]) * (each[3] - each[1]))
    return regions[:_LARGEST]
