"""The spaces between words that a reader of lines leaves out.

A recognizer reads the letters of a line and sometimes joins two words, above
all in small print that was scanned. The white space is still in the image: it
is measured between each two letters, and where it is as wide as the other
spaces of the line, or of the page, a space was missing. No word list takes
part, so it holds for a name or a language nobody listed.
"""

from __future__ import annotations

import itertools
import re
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from statistics import median
from typing import Any

# Up to what share of the darkest ink around it a dot is grain of the paper.
_GRAIN = 0.3

# From what share of missing spaces a page counts as one with joined words.
_JOINED = 0.02
# Fewer than these in a page are not enough to tell.
_FEW = 4


_WORDS = re.compile(r"[^\W\d_]+")
_LAST = re.compile(r"[^\W\d_]+$")


@dataclass(frozen=True)
class ReadLine:
    """A line with, for each character but the spaces, where its middle is."""

    text: str
    left: float
    top: float
    right: float
    bottom: float
    slope: float
    middles: tuple[float, ...]


def _gaps(gray: Any, line: ReadLine) -> list[float] | None:
    """The widest white band between the middles of each two letters."""

    import numpy

    left, right = max(0, int(line.left)), min(gray.shape[1], int(line.right) + 1)
    width = right - left
    lean = abs(line.slope) * (line.right - line.left)
    high = max(4.0, line.bottom - line.top - lean)
    # The box can cut the foot of the letters, and an L without it is a bar.
    start = line.top + (lean if line.slope < 0 else 0) - high * 0.06
    tall = int(high * 1.12)
    if width < 8 or len(line.middles) < 2:
        return None
    columns = numpy.arange(width)
    rows = numpy.arange(tall)[:, None] + numpy.round(start + line.slope * columns).astype(int)
    strip = gray[numpy.clip(rows, 0, gray.shape[0] - 1), left + columns]
    # The light changes along a photographed line, so paper and ink are
    # measured around each place and not once for the whole line.
    reach = max(tall * 3, 24)
    places = numpy.arange(0, width, reach // 2)
    papers, inks = [], []
    for place in places:
        near = strip[:, max(0, place - reach) : place + reach]
        papers.append(float(numpy.median(near)))
        inks.append(float(numpy.percentile(numpy.abs(near - papers[-1]), 96)))
    if max(inks) < 10:
        return None
    paper = numpy.interp(columns, places, papers)
    ink = numpy.maximum(numpy.interp(columns, places, inks), max(inks) * 0.3)
    # The ink of a column adds up: the thin arm of a T counts as much as a
    # blurred one, while the grain of the paper stays out.
    dark = numpy.abs(strip - paper) / ink
    column_ink = numpy.where(dark > _GRAIN, numpy.minimum(dark, 1.0), 0.0).sum(axis=0)
    inked = column_ink >= max(0.8, tall * 0.03)
    found: list[float] = []
    for one, two in zip(line.middles, line.middles[1:], strict=False):
        begin, end = int(max(0, one - left)), int(min(width, two - left))
        best = run = 0
        for column in range(begin, end):
            run = 0 if inked[column] else run + 1
            best = max(best, run)
        found.append(best / max(1.0, float(tall)))
    return found


def _around(text: str, place: int) -> tuple[str, str]:
    """The letters before and after a place, up to where their word ends."""

    before = _LAST.search(text[: place + 1])
    after = _WORDS.match(text[place + 1 :])
    return (before[0].lower() if before else "", after[0].lower() if after else "")


def with_spaces(gray: Any, lines: Sequence[ReadLine]) -> list[str]:
    """The text of each line with the spaces that were missing."""

    measured: list[tuple[list[float], list[bool]] | None] = []
    for line in lines:
        gaps = _gaps(gray, line)
        letters = [index for index, each in enumerate(line.text) if not each.isspace()]
        if gaps is None or len(letters) != len(line.middles):
            measured.append(None)
            continue
        spaced = [two - one > 1 for one, two in itertools.pairwise(letters)]
        measured.append((gaps, spaced))
    pairs = [pair for each in measured if each for pair in zip(*each, strict=True)]
    wide = [gap for gap, spaced in pairs if spaced]
    close = [gap for gap, spaced in pairs if not spaced]
    if len(wide) < 8 or len(close) < 20:
        return [line.text for line in lines]
    page_wide, page_close = median(wide), median(close)
    if page_wide < page_close * 2 or page_wide < 0.12:
        return [line.text for line in lines]

    alone = Counter(word for line in lines for word in _WORDS.findall(line.text.lower()))
    cuts: list[list[int]] = []
    for line, each in zip(lines, measured, strict=True):
        cuts.append([])
        if each is None:
            continue
        gaps, spaced = each
        own = [gap for gap, is_space in zip(gaps, spaced, strict=True) if is_space]
        usual = median(own) if len(own) >= 3 else page_wide
        if usual < page_wide * 0.7:
            # The spaces that were read do not show here: neither would others.
            continue
        inside = sorted(gap for gap, is_space in zip(gaps, spaced, strict=True) if not is_space)
        # Letters of one width, as those of code, stand further apart: a space
        # has to be wider than nearly all of what is between the line's letters.
        apart = inside[int(len(inside) * 0.9)] if inside else page_close
        limit = max(page_close + (min(usual, page_wide * 1.3) - page_close) * 0.5, apart * 1.5)
        letters = [index for index, one in enumerate(line.text) if not one.isspace()]
        for place in range(len(gaps)):
            if spaced[place] or gaps[place] < limit:
                continue
            # The place of a letter is approximate. When the space that was read
            # beside it shows no white of its own, this white is that space.
            if any(
                0 <= near < len(gaps) and spaced[near] and gaps[near] < limit
                for near in (place - 1, place + 1)
            ):
                continue
            before, after = line.text[letters[place]], line.text[letters[place + 1]]
            if not (before.isalpha() and after.isalpha()):
                # A figure is never divided. One beside a word needs as much
                # space as any other; next to a sign none is missed.
                beside = before.isalnum() and after.isalnum() and before.isdigit() != after.isdigit()
                if not beside or gaps[place] < max(limit, usual * 0.85):
                    continue
            elif gaps[place] < usual * 0.8:
                # A narrow space needs a second sign: the two words are in the
                # page on their own, or the letters together are not.
                one, two = _around(line.text, letters[place])
                if not (alone[one] and alone[two]) and (
                    alone[one + two] > 1 or min(len(one), len(two)) < 3
                ):
                    continue
            cuts[-1].append(letters[place] + 1)
    # A recognizer that joins words does it all over a page. Here and there a
    # single one is more often a letter whose place was read a little off.
    if sum(map(len, cuts)) < max(_FEW, len(wide) * _JOINED):
        return [line.text for line in lines]
    result: list[str] = []
    for line, places in zip(lines, cuts, strict=True):
        text = list(line.text)
        for place in reversed(places):
            text.insert(place, " ")
        result.append("".join(text))
    return result
