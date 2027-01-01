from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app.adapters.deterministic import extract_pdf_text
from app.adapters.pdf_outline import Chapter, outline_chapters, places_of
from app.ports import DocumentExtractionRequest


def _book(path: Path, pages: list[str], outline: list[tuple[str, int, int | None]]) -> Path:
    writer = PdfWriter()
    for text in pages:
        page = writer.add_blank_page(width=400, height=600)
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})}
        )
        lines = "".join(
            f"BT /F1 12 Tf 40 {560 - 40 * at} Td ({line}) Tj ET\n"
            for at, line in enumerate(text.split("\n"))
        )
        stream = DecodedStreamObject()
        stream.set_data(lines.encode("latin-1"))
        page[NameObject("/Contents")] = writer._add_object(stream)
    made = []
    for title, page_number, parent in outline:
        made.append(
            writer.add_outline_item(
                title, page_number, parent=None if parent is None else made[parent]
            )
        )
    with path.open("wb") as file:
        writer.write(file)
    return path


def _extract(path: Path):
    return extract_pdf_text(
        DocumentExtractionRequest(
            source_id="s", source_path=path, media_type="application/pdf"
        )
    )


def test_a_passage_is_under_the_chapter_that_the_outline_names(tmp_path: Path) -> None:
    path = _book(
        tmp_path / "book.pdf",
        ["The first words of the book.", "What an aggregate is and what it keeps.", "More of it."],
        [("Part One", 0, None), ("2 Aggregates", 1, 0), ("....", 2, None)],
    )
    chapters = outline_chapters(PdfReader(str(path)))
    assert [(one.level, one.title) for page in chapters.values() for one in page] == [
        (1, "Part One"),
        (2, "2 Aggregates"),
    ]
    artifact = _extract(path)
    assert [(one.text, one.locator.page, one.metadata["level"]) for one in artifact.headings] == [
        ("Part One", 1, 2),
        ("2 Aggregates", 2, 3),
    ]
    by_id = {item.id: item.text for item in artifact.blocks}
    in_order = [by_id[each] for each in artifact.reading_order]
    assert in_order.index("2 Aggregates") + 1 == in_order.index(
        "What an aggregate is and what it keeps."
    )


def test_a_book_without_outline_is_read_as_before(tmp_path: Path) -> None:
    artifact = _extract(_book(tmp_path / "plain.pdf", ["Only words."], []))
    assert artifact.headings == []
    assert [item.text for item in artifact.blocks] == ["Only words."]


def test_a_title_goes_where_the_page_has_it() -> None:
    chapters = [Chapter(7, 2, "3.1 Value Objects"), Chapter(7, 2, "3.2 Entities")]
    texts = ["the end of what came before", "3.1  VALUE  OBJECTS", "a value", "Entities have"]
    assert places_of(chapters, texts) == [1, 3]
    # Where it is not found, it is not put before one that was.
    assert places_of([Chapter(7, 1, "Unseen"), chapters[1]], texts) == [0, 3]
