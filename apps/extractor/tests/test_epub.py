"""A book as a zip of web pages: its order, its headings and its locks."""

from __future__ import annotations

import zipfile
from pathlib import Path

import pytest

from app.ports import DocumentExtractionRequest, DocumentIntelligenceError
from app.registry import build_default_registry

CONTAINER = (
    '<container><rootfiles><rootfile full-path="OPS/book.opf" '
    'media-type="application/oebps-package+xml"/></rootfiles></container>'
)
PACKAGE = """<opf:package xmlns:opf="http://www.idpf.org/2007/opf"><opf:manifest>
<opf:item id="two" href="text/chapter%202.xhtml" media-type="application/xhtml+xml"/>
<opf:item id="one" href="text/one.xhtml" media-type="application/xhtml+xml"/>
<opf:item id="nav" href="nav.xhtml" media-type="application/xhtml+xml"/>
<opf:item id="font" href="font.otf" media-type="font/otf"/>
</opf:manifest><opf:spine>
<opf:itemref idref="nav"/><opf:itemref idref="one"/><opf:itemref idref="two"/>
</opf:spine></opf:package>"""


def book(path: Path, **extra: str) -> Path:
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("mimetype", "application/epub+zip")
        archive.writestr("META-INF/container.xml", CONTAINER)
        archive.writestr("OPS/book.opf", PACKAGE)
        archive.writestr("OPS/text/chapter 2.xhtml", "<html><body><h1>Cobros</h1><p>Se paga en enero.</p></body></html>")
        archive.writestr(
            "OPS/text/one.xhtml",
            "<html><head><title>x</title></head><body><h1>Política</h1><p>Acepta devoluciones.</p>"
            "<table><tr><th>Mes</th><th>Total</th></tr><tr><td>Mayo</td><td>40</td></tr></table></body></html>",
        )
        archive.writestr("OPS/nav.xhtml", '<html><body><nav epub:type="toc"><ol><li>Cobros</li></ol></nav></body></html>')
        for name, text in extra.items():
            archive.writestr(name.replace("__", "/"), text)
    return path


def read(path: Path):
    return build_default_registry().extract(
        DocumentExtractionRequest(source_path=path, source_id="book", media_type="application/epub+zip")
    ).artifact


def test_reads_the_chapters_in_the_order_of_the_book(tmp_path: Path) -> None:
    artifact = read(book(tmp_path / "book.epub"))
    assert [item.text for item in artifact.headings] == ["Política", "Cobros"]
    assert [item.text for item in artifact.paragraphs] == ["Acepta devoluciones.", "Se paga en enero."]
    assert artifact.tables[0].rows == [["Mayo", "40"]]
    assert artifact.media_type == "application/epub+zip"


def test_a_locked_book_says_so_and_one_with_only_its_fonts_locked_is_read(tmp_path: Path) -> None:
    lock = '<encryption><EncryptedData><CipherReference URI="{}"/></EncryptedData></encryption>'
    fonts = book(tmp_path / "fonts.epub", **{"META-INF__encryption.xml": lock.format("OPS/font.otf")})
    assert read(fonts).paragraphs
    locked = book(tmp_path / "locked.epub", **{"META-INF__encryption.xml": lock.format("OPS/text/one.xhtml")})
    with pytest.raises(DocumentIntelligenceError, match="EPUB_LOCKED"):
        read(locked)


def test_another_zip_is_not_a_book(tmp_path: Path) -> None:
    path = tmp_path / "other.epub"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("word/document.xml", "<w/>")
    with pytest.raises(DocumentIntelligenceError, match="EPUB_WITHOUT_ITS_LIST"):
        read(path)
