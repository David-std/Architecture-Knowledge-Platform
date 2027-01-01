"""The chapters a PDF names in its own outline, and where each one begins.

The text of a page seldom says which of its lines is the title of a chapter;
the outline that most books and reports carry does, with its page. A passage
in the middle of a chapter is then known to be in it.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Any

from pypdf import PdfReader

# An outline is somebody else's data: it may be endless or go round in circles.
_MOST_TITLES = 5_000
_DEEPEST = 5
_LONGEST_TITLE = 200


@dataclass(frozen=True)
class Chapter:
    page: int
    level: int
    title: str


def outline_chapters(reader: PdfReader) -> dict[int, list[Chapter]]:
    """The titles that begin on each page, in their order; none if it has none."""

    found: dict[int, list[Chapter]] = {}
    seen = 0

    def walk(entries: list[Any], level: int) -> None:
        nonlocal seen
        for entry in entries:
            if seen >= _MOST_TITLES:
                return
            if isinstance(entry, list):
                if level < _DEEPEST:
                    walk(entry, level + 1)
                continue
            seen += 1
            title = " ".join(str(entry.title or "").split())[:_LONGEST_TITLE]
            page = reader.get_destination_page_number(entry)
            # A row of dots or a number is not the name of anything.
            if page is None or page < 0 or not re.search(r"[^\W\d_]{2}", title):
                continue
            found.setdefault(page + 1, []).append(Chapter(page + 1, level, title))

    try:
        walk(reader.outline, 1)
    # A broken outline is no reason not to read the book.
    except Exception:  # noqa: BLE001
        return found
    return found


def _bare(text: str) -> str:
    """Only its letters and figures: a title is set with other spaces and dots."""

    plain = unicodedata.normalize("NFKD", text)
    return "".join(letter for letter in plain.casefold() if letter.isalnum())


def places_of(chapters: list[Chapter], texts: list[str]) -> list[int]:
    """Before which block of its page each title goes; the first, when it is
    not found: what the page has is of that chapter or of the one before."""

    bare = [_bare(text) for text in texts]
    places: list[int] = []
    least = 0
    for chapter in chapters:
        wanted = _bare(chapter.title)
        # "3 Aggregates" is often printed as "Aggregates", with its number apart.
        named = re.sub(r"^(?:chapter|capitulo|parte?|appendix|apendice)?\d*", "", wanted)
        at = next(
            (
                index
                for index in range(least, len(bare))
                if wanted
                and (wanted in bare[index][: len(wanted) + 40])
                or len(named) > 5
                and named in bare[index][: len(named) + 40]
            ),
            least,
        )
        places.append(at)
        least = at
    return places
