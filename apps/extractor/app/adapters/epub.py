"""The chapters of an EPUB, in the order the book gives them. An EPUB is a zip
of web pages with a list that says which are the book and in which order."""

from __future__ import annotations

import posixpath
import re
import zipfile
from collections.abc import Iterator
from pathlib import Path
from urllib.parse import unquote

from bs4 import BeautifulSoup

from ..ports import DocumentIntelligenceError
from .html_blocks import html_blocks

EPUB_MEDIA_TYPE = "application/epub+zip"
_PAGES = {"application/xhtml+xml", "text/html", "application/x-dtbook+xml"}
#: A book of a thousand pages has some three million characters; one page that
#: takes more than this is not a page.
_LONGEST_PAGE_BYTES = 32 * 1024 * 1024
_LONGEST_BOOK_BYTES = 256 * 1024 * 1024


def _read(archive: zipfile.ZipFile, name: str) -> bytes:
    try:
        if archive.getinfo(name).file_size > _LONGEST_PAGE_BYTES:
            raise DocumentIntelligenceError("EPUB_PAGE_TOO_LARGE")
        return archive.read(name)
    except KeyError as error:
        raise DocumentIntelligenceError("EPUB_WITHOUT_ITS_LIST") from error


def _soup(raw: bytes) -> BeautifulSoup:
    return BeautifulSoup(raw, "html.parser")


def _name(tag: object) -> str:
    """The name of an XML tag without its prefix: ``opf:item`` is ``item``."""

    return str(getattr(tag, "name", "") or "").rsplit(":", 1)[-1].lower()


def _reading_order(archive: zipfile.ZipFile) -> list[str]:
    root = next(
        (tag for tag in _soup(_read(archive, "META-INF/container.xml")).find_all(True)
         if _name(tag) == "rootfile" and tag.get("full-path")),
        None,
    )
    if root is None:
        raise DocumentIntelligenceError("EPUB_WITHOUT_ITS_LIST")
    package = str(root["full-path"])
    folder = posixpath.dirname(package)
    tags = _soup(_read(archive, package)).find_all(True)
    pages = {
        str(tag["id"]): posixpath.normpath(posixpath.join(folder, unquote(str(tag["href"]))))
        for tag in tags
        if _name(tag) == "item"
        and tag.get("id")
        and tag.get("href")
        and str(tag.get("media-type", "")).lower() in _PAGES
    }
    return [
        pages[str(tag["idref"])]
        for tag in tags
        if _name(tag) == "itemref" and str(tag.get("idref", "")) in pages
    ]


def _locked(archive: zipfile.ZipFile) -> set[str]:
    """What the file says it has under a lock. Many books lock only their fonts."""

    if "META-INF/encryption.xml" not in archive.namelist():
        return set()
    return {
        unquote(str(tag["uri"]))
        for tag in _soup(_read(archive, "META-INF/encryption.xml")).find_all(True)
        if _name(tag) == "cipherreference" and tag.get("uri")
    }


def epub_chapters(path: Path) -> Iterator[list[str]]:
    """Each page of the book as its blocks of text, in Markdown."""

    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        order = [name for name in _reading_order(archive) if name in names]
        if not order:
            raise DocumentIntelligenceError("EPUB_WITHOUT_ITS_LIST")
        if _locked(archive) & set(order):
            raise DocumentIntelligenceError("EPUB_LOCKED")
        if sum(archive.getinfo(name).file_size for name in order) > _LONGEST_BOOK_BYTES:
            raise DocumentIntelligenceError("EPUB_TOO_LARGE")
        for name in dict.fromkeys(order):
            page = _soup(_read(archive, name))
            for element in page(["script", "style", "noscript", "template", "head"]):
                element.decompose()
            # The list of contents of the book repeats the title of every part.
            for menu in page.find_all("nav", attrs={"epub:type": re.compile(r"\b(toc|landmarks|page-list)\b")}):
                menu.decompose()
            blocks = html_blocks(page.body or page)
            if blocks:
                yield blocks
