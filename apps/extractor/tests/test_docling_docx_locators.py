"""Docling DOCX items must carry the same structural locators as python-docx.

Docling's Word backend emits no provenance, so the mapper derives body
paragraph/table ordinals from the source. The synthetic document mirrors the
shape Docling produces for DOCX: no ``prov``, empty paragraphs dropped, a
mixed-format paragraph split into an inline group of fragments, cell text as
children of the table and page headers in the furniture layer.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, ClassVar

from docx import Document

from app.adapters.deterministic import DeterministicTextAdapter
from app.adapters.docling_native import map_docling_document
from app.ports import DocumentExtractionRequest

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _write_docx(path: Path) -> None:
    document = Document()
    document.sections[0].header.paragraphs[0].text = "Running header"
    document.add_heading("Rollback policy", level=1)
    document.add_paragraph("")
    mixed = document.add_paragraph("Timeout is ")
    mixed.add_run("47 minutes").bold = True
    mixed.add_run(" for every deployment.")
    table = document.add_table(rows=2, cols=2)
    table.rows[0].cells[0].text = "control"
    table.rows[0].cells[1].text = "timeout"
    table.rows[1].cells[0].text = "rollback"
    table.rows[1].cells[1].text = "47 minutes"
    document.add_paragraph("Escalate after the timeout.")
    document.add_paragraph("Not present in Docling output")
    document.save(str(path))


def _item(ref: str, label: str, parent: str, text: str | None = None, **extra: Any) -> Any:
    return SimpleNamespace(
        self_ref=ref,
        label=label,
        text=text,
        prov=[],
        children=[],
        parent=SimpleNamespace(cref=parent),
        content_layer=extra.pop("content_layer", "body"),
        **extra,
    )


class _DoclingDocxDocument:
    version = "2-test"
    pages: ClassVar[dict[int, Any]] = {}

    def __init__(self) -> None:
        cells = [
            {
                "start_row_offset": row,
                "end_row_offset": row + 1,
                "start_col_offset": col,
                "end_col_offset": col + 1,
                "text": text,
                "column_header": False,
                "row_header": False,
            }
            for row, col, text in [
                (0, 0, "control"),
                (0, 1, "timeout"),
                (1, 0, "rollback"),
                (1, 1, "47 minutes"),
            ]
        ]
        self.items = [
            (_item("#/texts/0", "page_header", "#/furniture", "Running header",
                   content_layer="furniture"), 1),
            (_item("#/texts/1", "section_header", "#/body", "Rollback policy", level=1), 1),
            (_item("#/groups/0", "inline", "#/texts/1"), 2),
            (_item("#/texts/2", "text", "#/groups/0", "Timeout is"), 3),
            (_item("#/texts/3", "text", "#/groups/0", "47 minutes"), 3),
            (_item("#/texts/4", "text", "#/groups/0", "for every deployment."), 3),
            (_item("#/tables/0", "table", "#/texts/1", None,
                   data=SimpleNamespace(table_cells=cells)), 2),
            (_item("#/texts/5", "text", "#/tables/0", "47 minutes"), 3),
            (_item("#/texts/6", "text", "#/texts/1", "Escalate after the timeout."), 2),
            (_item("#/texts/7", "text", "#/texts/1", "Docling-only text"), 2),
        ]

    def iterate_items(self, *, with_groups: bool, traverse_pictures: bool):
        yield from self.items


def _request(path: Path) -> DocumentExtractionRequest:
    return DocumentExtractionRequest(
        source_path=path,
        source_id="fixture:docling-docx",
        source_uri="fixture://docling-docx.docx",
        media_type=_DOCX,
    )


def test_docling_docx_items_carry_deterministic_paragraph_and_table_locators(
    tmp_path: Path,
) -> None:
    source = tmp_path / "docling-docx.docx"
    _write_docx(source)

    artifact = map_docling_document(_DoclingDocxDocument(), _request(source))
    by_ref = {item.id: item.locator for item in artifact.blocks}

    # Body paragraph 1 is the heading, 2 the empty paragraph Docling drops.
    assert by_ref["#/texts/1"].kind == "docx-paragraph"
    assert by_ref["#/texts/1"].paragraph == 1
    assert by_ref["#/texts/1"].heading_path == ["Rollback policy"]
    # The inline fragments, including "47 minutes", stay in paragraph 3.
    assert [by_ref[f"#/texts/{n}"].paragraph for n in (2, 3, 4)] == [3, 3, 3]
    table = by_ref["#/tables/0"]
    assert (table.kind, table.table, table.row, table.paragraph) == ("docx-table", 1, 1, None)
    # Cell text resolves to its table, not to a later "47 minutes" paragraph.
    assert (by_ref["#/texts/5"].table, by_ref["#/texts/5"].paragraph) == (1, None)
    assert by_ref["#/texts/6"].paragraph == 4
    # Furniture and text absent from the body get no fabricated coordinate.
    for ref in ("#/texts/0", "#/texts/7", "#/groups/0"):
        assert by_ref[ref].paragraph is None and by_ref[ref].table is None
        assert by_ref[ref].page is None
    assert "DOCLING_DOCX_STRUCTURAL_LOCATORS_UNAVAILABLE" not in artifact.warnings

    deterministic = DeterministicTextAdapter().extract(_request(source))
    expected = {
        (item.text, item.locator.paragraph)
        for item in deterministic.blocks
        if item.kind in {"heading", "paragraph"}
    }
    produced = {
        (item.text, item.locator.paragraph)
        for item in artifact.blocks
        if item.locator.paragraph is not None and item.metadata.get("parent") != "#/groups/0"
    }
    assert produced <= expected
    assert deterministic.tables[0].locator.table == table.table


def test_docling_docx_unreadable_source_keeps_mapping_and_warns(tmp_path: Path) -> None:
    source = tmp_path / "corrupt.docx"
    source.write_bytes(b"not a zip archive")

    artifact = map_docling_document(_DoclingDocxDocument(), _request(source))

    assert "DOCLING_DOCX_STRUCTURAL_LOCATORS_UNAVAILABLE" in artifact.warnings
    assert all(item.locator.paragraph is None for item in artifact.blocks)
