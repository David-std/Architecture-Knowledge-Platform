"""Where extracted units sit on a PDF page, read from the page's text layer.

pypdf's layout mode tracks every text-show operation's position and advance
(font widths, character and word spacing, horizontal scaling and the current
transformation). This module reads those text lines without layout mode's
left alignment, so each keeps its place on the page, and matches extracted
units to them by their text with whitespace removed. A unit gets one
normalized box per line it was read from; a unit whose text is not found on
the page gets none and keeps its page-only location. Geometry never changes a
unit's text, so it never changes what is cited.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from ..models import PageBox

_WHITESPACE = re.compile(r"\s+")
# Above the baseline a line reaches about one font height; below it, the
# descenders. The box covers both so a highlight does not clip the glyphs.
_ASCENT = 0.9
_DESCENT = 0.25
_MAX_BOXES_PER_UNIT = 200


@dataclass(frozen=True)
class TextLine:
    """One rendered line: its text without whitespace and its box on the page."""

    text: str
    box: PageBox


def compact(text: str) -> str:
    return _WHITESPACE.sub("", text)


def _text_groups(page: Any) -> list[dict[str, Any]]:
    from pypdf._text_extraction._layout_mode._fixed_width_page import (
        recurse_to_target_op,
        resolve_font,
    )
    from pypdf._text_extraction._layout_mode._text_state_manager import TextStateManager
    from pypdf.generic import ContentStream

    contents = page.get("/Contents")
    if contents is None:
        return []
    fonts = page._layout_mode_fonts()
    operations = iter(ContentStream(contents.get_object(), page.pdf, "bytes").operations)
    state = TextStateManager()
    groups: list[dict[str, Any]] = []
    for operands, operator in operations:
        if operator in (b"BT", b"q"):
            found, _ = recurse_to_target_op(
                operations, state, b"ET" if operator == b"BT" else b"Q", fonts, True
            )
            groups.extend(dict(group) for group in found)
        elif operator == b"Tf":
            state.set_font(resolve_font(fonts, operands[0]), operands[1])
        elif operator == b"cm":
            # Browsers scale and flip the whole page before the first q or BT.
            state.add_cm(*operands)
        else:
            state.set_state_param(operator, operands)
    return groups


def page_text_lines(page: Any) -> list[TextLine]:
    """The page's text lines in content-stream order; empty when unreadable.

    Rotated pages and upside-down text are left without geometry rather
    than given boxes in the wrong place.
    """

    try:
        if int(page.get("/Rotate", 0) or 0) % 360:
            return []
        media = page.mediabox
        left, bottom = float(media.left), float(media.bottom)
        width, height = float(media.width), float(media.height)
        groups = _text_groups(page)
    except Exception:  # noqa: BLE001 - geometry is optional; text extraction stands
        return []
    lines: list[TextLine] = []
    for group in groups:
        text = compact(str(group.get("text", "")))
        if not text or group.get("flip_sort", 1) != 1:
            continue
        font_height = abs(float(group.get("font_height") or group.get("font_size") or 0))
        if font_height <= 0:
            continue
        baseline = float(group["ty"]) - bottom
        box = PageBox.from_edges(
            float(group["tx"]) - left,
            height - (baseline + font_height * _ASCENT),
            float(group["displaced_tx"]) - left,
            height - (baseline - font_height * _DESCENT),
            page_width=width,
            page_height=height,
        )
        if box is not None:
            lines.append(TextLine(text=text, box=box))
    return lines


def _find(lines: list[TextLine], target: str, begin: int) -> tuple[int, int] | None:
    """First run of consecutive lines from ``begin`` whose text holds ``target``.

    The match must start inside the run's first line, so a preceding line is
    never included.
    """

    for start in range(begin, len(lines)):
        first = lines[start].text
        joined = ""
        for end in range(start, len(lines)):
            joined += lines[end].text
            position = joined.find(target)
            if position != -1:
                if position < len(first):
                    return start, end
                break
            if len(joined) >= len(first) + len(target):
                break
    return None


def locate_units(lines: list[TextLine], texts: list[str]) -> list[list[PageBox]]:
    """Boxes for each unit text, matched in reading order; ``[]`` when not found."""

    located: list[list[PageBox]] = []
    cursor = 0
    for text in texts:
        target = compact(text)
        found = (_find(lines, target, cursor) or _find(lines, target, 0)) if target else None
        if found is None:
            located.append([])
            continue
        start, end = found
        located.append([line.box for line in lines[start : end + 1]][:_MAX_BOXES_PER_UNIT])
        cursor = end + 1
    return located
