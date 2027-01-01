"""Which pages of a PDF have words of their own and which are only a picture.

It is decided page by page. A digital book whose cover is a picture has five
hundred pages with their exact text, and a report with three scanned annexes
has three pages without any: reading the whole file one way or the other loses
one of the two.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

TEXT = "TEXT"
NO_TEXT_LAYER = "NO_TEXT_LAYER"
BROKEN_TEXT_LAYER = "BROKEN_TEXT_LAYER"
SCAN_WITH_TEXT_LAYER = "SCAN_WITH_TEXT_LAYER"
BLANK = "BLANK"
#: Pages that only an image reader can read, or can read better.
TO_BE_READ = frozenset({NO_TEXT_LAYER, BROKEN_TEXT_LAYER, SCAN_WITH_TEXT_LAYER})

IMAGE_ONLY_PAGE_TEXT_CHARACTERS = 32
# A blank page or a ruled frame draws less than this; a line of outlined
# letters already draws more.
OUTLINED_PAGE_DRAWING_BYTES = 4_000
# Pixels of the picture of a whole scanned page, from about 100 dpi.
_PAGE_PICTURE_PIXELS = 800 * 1100
_WORD = re.compile(r"[^\W\d_]{3,}|\S*[\ue000-\uf8ff\ufffd]\S*")
_NO_LETTER = re.compile(r"[\ue000-\uf8ff\ufffd\x00-\x08\x0e-\x1f]")
_LATIN = re.compile(r"[a-z\u00c0-\u024f]", re.IGNORECASE)
_VOWEL = re.compile(r"[aeiouy\u00e0-\u00e6\u00e8-\u00ef\u00f2-\u00f6\u00f8-\u00fd]", re.IGNORECASE)
_INVISIBLE_TEXT = re.compile(rb"(?<![\d.])3\s+Tr\b")


@dataclass(frozen=True)
class PagePlan:
    page: int
    reason: str
    text: str


def broken_text(text: str) -> bool:
    """Whether the letters of a text layer are not those that are printed.

    A font without its table of characters gives private codes, or other
    letters in their place. Words then hold characters that no alphabet has, or
    lose their vowels. A few symbols between words are bullets, not a fault.
    """

    words = [word for word in _WORD.findall(text) if len(word) > 1]
    if len(words) < 8:
        return False
    odd = sum(bool(_NO_LETTER.search(word)) for word in words)
    if odd > len(words) * 0.05:
        return True
    latin = [word for word in words if _LATIN.match(word)]
    # Acronyms and code have words without vowels; half a page of them has not.
    silent = sum(not _VOWEL.search(word) for word in latin)
    return len(latin) >= 20 and silent > len(latin) * 0.45


def _pictures(page: Any) -> list[Any]:
    resources = page.get("/Resources")
    resources = resources.get_object() if resources is not None else {}
    objects = resources.get("/XObject") if resources else None
    objects = objects.get_object() if objects is not None else {}
    found = [objects[name].get_object() for name in objects]
    return [each for each in found if each.get("/Subtype") in {"/Image", "/Form"}]


def _reason(page: Any, text: str) -> str:
    if len("".join(text.split())) < IMAGE_ONLY_PAGE_TEXT_CHARACTERS:
        if any(each.get("/Subtype") == "/Image" for each in _pictures(page)):
            return NO_TEXT_LAYER
        contents = page.get_contents() if not text.strip() else None
        if contents is not None and len(contents.get_data()) >= OUTLINED_PAGE_DRAWING_BYTES:
            return NO_TEXT_LAYER
        return TEXT if text.strip() else BLANK
    if broken_text(text):
        return BROKEN_TEXT_LAYER
    covering = any(
        each.get("/Subtype") == "/Image"
        and int(each.get("/Width", 0)) * int(each.get("/Height", 0)) >= _PAGE_PICTURE_PIXELS
        for each in _pictures(page)
    )
    if covering:
        contents = page.get_contents()
        if contents is not None and _INVISIBLE_TEXT.search(contents.get_data()):
            return SCAN_WITH_TEXT_LAYER
    return TEXT


@lru_cache(maxsize=4)
def _plan(path: str, _changed: int, _size: int) -> tuple[PagePlan, ...]:
    from pypdf import PdfReader

    from .deterministic import _whole_characters

    plans: list[PagePlan] = []
    for number, page in enumerate(PdfReader(path).pages, start=1):
        text = _whole_characters(page.extract_text() or "")
        try:
            reason = _reason(page, text)
        except Exception:  # noqa: BLE001 - an odd resource is no reason to lose the text
            reason = TEXT if text.strip() else NO_TEXT_LAYER
        plans.append(PagePlan(number, reason, text))
    return tuple(plans)


def page_plans(path: Path) -> tuple[PagePlan, ...]:
    """The plan of every page; it raises what the PDF reader raises."""

    state = path.stat()
    return _plan(str(path), state.st_mtime_ns, state.st_size)


def page_ranges(pages: Sequence[int]) -> str:
    """``[1, 2, 3, 7]`` as ``1-3,7``."""

    parts: list[list[int]] = []
    for page in sorted(set(pages)):
        if parts and page == parts[-1][1] + 1:
            parts[-1][1] = page
        else:
            parts.append([page, page])
    return ",".join(str(a) if a == b else f"{a}-{b}" for a, b in parts)
