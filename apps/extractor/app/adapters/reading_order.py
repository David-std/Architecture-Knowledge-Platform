"""The order in which a page is read, and its paragraphs, from its lines.

An engine gives lines from top to bottom, which mixes the columns of a page.
Here the page is cut where white space crosses it from side to side or from top
to bottom, again and again (recursive X-Y cut, Nagy and Seth, 1984), and the
pieces are read top to bottom and left to right. Nothing is known about any
kind of document: every measure is relative to the height of its lines.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import replace
from statistics import median

from .ocr_engines import OcrLine

# White space between columns is wider than the space between words.
_COLUMN_GAP = 1.2
# Between two blocks, more than the space between the lines of a paragraph.
_BLOCK_GAP = 0.9
_MOST_CUTS = 60


def _cuts(spans: list[tuple[float, float]], gap: float) -> list[float]:
    """Middles of the white bands of at least ``gap`` that no span crosses."""

    found: list[float] = []
    reach = None
    for start, end in sorted(spans):
        if reach is not None and start - reach >= gap:
            found.append((start + reach) / 2)
        reach = end if reach is None else max(reach, end)
    return found


def _split(lines: list[OcrLine], at: list[float], across: bool) -> list[list[OcrLine]]:
    groups: list[list[OcrLine]] = [[] for _ in range(len(at) + 1)]
    for line in lines:
        middle = (line.left + line.right) / 2 if across else (line.top + line.bottom) / 2
        groups[sum(middle > cut for cut in at)].append(line)
    return [group for group in groups if group]


def _rows(lines: list[OcrLine]) -> list[list[OcrLine]]:
    """Lines at the same height, left to right: the cells of a row."""

    rows: list[list[OcrLine]] = []
    for line in sorted(lines, key=lambda each: (each.top + each.bottom) / 2):
        if rows:
            last = rows[-1]
            middle = (line.top + line.bottom) / 2
            top = min(each.top for each in last)
            bottom = max(each.bottom for each in last)
            if top + (bottom - top) * 0.2 < middle < bottom - (bottom - top) * 0.2:
                last.append(line)
                continue
        rows.append([line])
    return [sorted(row, key=lambda each: each.left) for row in rows]


def _is_grid(lines: list[OcrLine]) -> bool:
    """Whether the columns are those of a table, which is read by rows: most
    of its lines are short and share their row with others."""

    rows = _rows(lines)
    shared = [row for row in rows if len(row) > 1]
    if len(shared) < 2 or len(shared) < len(rows) * 0.6:
        return False
    # In a page with columns the lines of a row are long: whole sentences.
    return median(len(line.text) for row in shared for line in row) < 25


def _with_whole_tables(bands: list[list[OcrLine]]) -> list[list[OcrLine]]:
    """The white space between the rows of a table does not divide it."""

    whole: list[list[OcrLine]] = []
    open_table = False
    for band in bands:
        cells = len(_rows(band)) == 1 and len(band) > 1
        cells = cells and median(len(line.text) for line in band) < 25
        if cells and open_table:
            whole[-1] = [*whole[-1], *band]
        else:
            whole.append(band)
        open_table = cells
    return whole


def blocks_of(lines: Sequence[OcrLine], depth: int = 0) -> list[list[OcrLine]]:
    """The page's blocks in the order they are read; each with its lines."""

    page = list(lines)
    if len(page) < 2 or depth > _MOST_CUTS:
        return [page] if page else []
    height = median(line.height for line in page)
    if _is_grid(page):
        return [page]
    columns = _cuts([(line.left, line.right) for line in page], height * _COLUMN_GAP)
    if columns:
        return [
            block
            for column in _split(page, columns, True)
            for block in blocks_of(column, depth + 1)
        ]
    bands = _cuts([(line.top, line.bottom) for line in page], height * _BLOCK_GAP)
    pieces = _with_whole_tables(_split(page, bands, False)) if bands else [page]
    if len(pieces) > 1:
        return [
            block
            for band in pieces
            for block in blocks_of(band, depth + 1)
        ]
    # A title or a figure over the columns hides the white band between them:
    # the first gap from side to side that uncovers it tells the two apart.
    for cut in _cuts([(line.top, line.bottom) for line in page], height * 0.35):
        above, below = _split(page, [cut], False)
        if any(
            len(part) > 3
            and _cuts([(line.left, line.right) for line in part], height * _COLUMN_GAP)
            and not _is_grid(part)
            for part in (above, below)
        ):
            return [*blocks_of(above, depth + 1), *blocks_of(below, depth + 1)]
    return [page]


def _joined(previous: str, following: str) -> str:
    """Two lines as one text; a word cut by a hyphen is put together."""

    if (
        len(previous) > 2
        and previous.endswith(("-", "\u00ad", "\u2010"))
        and previous[-2].isalpha()
        and following[:1].islower()
    ):
        return previous[:-1] + following
    return f"{previous} {following}"


def _straightened(lines: Sequence[OcrLine]) -> list[OcrLine]:
    """The lines where they would be on a page laid straight. A lean of two
    degrees is enough to close the white space between two columns."""

    long = [line for line in lines if line.width > line.height * 4]
    slope = median(line.slope for line in long) if long else 0.0
    if abs(slope) < 0.002:
        return list(lines)
    straight: list[OcrLine] = []
    for line in lines:
        x, y = (line.left + line.right) / 2, (line.top + line.bottom) / 2
        middle_x, middle_y = x + slope * y, y - slope * x
        tall = max(line.height - abs(slope) * line.width, line.height * 0.3)
        straight.append(
            replace(
                line,
                left=middle_x - line.width / 2,
                right=middle_x + line.width / 2,
                top=middle_y - tall / 2,
                bottom=middle_y + tall / 2,
            )
        )
    return straight


def paragraphs_of(lines: Sequence[OcrLine]) -> list[tuple[str, list[OcrLine]]]:
    """The text of the page by paragraphs, in reading order, with its lines."""

    straight = _straightened(lines)
    own = {id(there): here for there, here in zip(straight, lines, strict=True)}
    return [
        (text, [own[id(line)] for line in members])
        for text, members in _paragraphs(straight)
    ]


def _paragraphs(lines: list[OcrLine]) -> list[tuple[str, list[OcrLine]]]:
    result: list[tuple[str, list[OcrLine]]] = []
    for block in blocks_of(lines):
        rows = _rows(block)
        grid = _is_grid(block)
        right = max(line.right for line in block)
        left = min(line.left for line in block)
        text = ""
        members: list[OcrLine] = []
        for index, row in enumerate(rows):
            said = ("  " if not grid else " | ").join(line.text for line in row)
            before = rows[index - 1] if index else None
            starts = (
                grid
                or before is None
                # The line before ended well before the margin,
                or before[-1].right < right - (right - left) * 0.25
                # or this one is indented.
                or row[0].left - left > row[0].height * 0.8
                and before[0].left - left <= before[0].height * 0.8
                # or its letters are of another size, as those of a title.
                or not 0.72 < row[0].height / max(1.0, before[0].height) < 1.38
            )
            if starts and members:
                result.append((text, members))
                text, members = "", []
            text = _joined(text, said) if text else said
            members = [*members, *row]
        if members:
            result.append((text, members))
    return result
