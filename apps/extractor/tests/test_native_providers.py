from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

from app.adapters.docling_native import map_docling_document
from app.ports import DocumentExtractionRequest


def _request(
    path: Path,
    media_type: str = "application/pdf",
    **configuration: Any,
) -> DocumentExtractionRequest:
    return DocumentExtractionRequest(
        source_path=path,
        source_id=f"fixture:{path.name}",
        source_uri=f"fixture://{path.name}",
        media_type=media_type,
        configuration=configuration,
    )


class _FakeDoclingDocument:
    version = "2-test"

    def __init__(self) -> None:
        prov_heading = SimpleNamespace(
            page_no=1,
            bbox=SimpleNamespace(l=10, t=10, r=200, b=30, coord_origin="TOPLEFT"),
            charspan=(0, 8),
        )
        prov_paragraph = SimpleNamespace(
            page_no=1,
            bbox=SimpleNamespace(l=10, t=40, r=400, b=80, coord_origin="TOPLEFT"),
            charspan=(9, 40),
        )
        prov_table = SimpleNamespace(
            page_no=1,
            bbox=SimpleNamespace(l=10, t=100, r=400, b=220, coord_origin="TOPLEFT"),
            charspan=(41, 80),
        )
        cells = [
            {
                "start_row_offset": 0,
                "end_row_offset": 1,
                "start_col_offset": 0,
                "end_col_offset": 1,
                "text": "Key",
                "column_header": True,
                "row_header": False,
            },
            {
                "start_row_offset": 0,
                "end_row_offset": 1,
                "start_col_offset": 1,
                "end_col_offset": 2,
                "text": "Value",
                "column_header": True,
                "row_header": False,
            },
            {
                "start_row_offset": 1,
                "end_row_offset": 2,
                "start_col_offset": 0,
                "end_col_offset": 1,
                "text": "mode",
                "column_header": False,
                "row_header": False,
            },
            {
                "start_row_offset": 1,
                "end_row_offset": 2,
                "start_col_offset": 1,
                "end_col_offset": 2,
                "text": "native",
                "column_header": False,
                "row_header": False,
            },
        ]
        self.heading = SimpleNamespace(
            self_ref="#/texts/0",
            label="section_header",
            text="Evidence",
            level=1,
            prov=[prov_heading],
            children=[],
            parent=SimpleNamespace(cref="#/body"),
            content_layer="body",
            meta={"language": "en"},
        )
        self.paragraph = SimpleNamespace(
            self_ref="#/texts/1",
            label="text",
            text="Native paragraph",
            prov=[prov_paragraph],
            children=[],
            parent=SimpleNamespace(cref="#/texts/0"),
            content_layer="body",
            meta={},
        )
        self.table = SimpleNamespace(
            self_ref="#/tables/0",
            label="table",
            text=None,
            prov=[prov_table],
            children=[],
            parent=SimpleNamespace(cref="#/texts/0"),
            data=SimpleNamespace(table_cells=cells),
            captions=[],
            references=[],
            footnotes=[],
            content_layer="body",
            meta={},
        )
        self.pages = {
            1: SimpleNamespace(
                size=SimpleNamespace(width=612, height=792),
                image=None,
            )
        }

    def iterate_items(self, *, with_groups: bool, traverse_pictures: bool):
        assert with_groups is True
        assert traverse_pictures is True
        yield self.heading, 1
        yield self.paragraph, 2
        yield self.table, 2

    def export_to_markdown(self) -> str:  # pragma: no cover - should never be called
        raise AssertionError("native Docling mapping must not flatten to Markdown")


def test_docling_mapper_preserves_native_hierarchy_table_bbox_and_charspan(
    tmp_path: Path,
) -> None:
    source = tmp_path / "doc.pdf"
    source.write_bytes(b"provider-fixture")
    artifact = map_docling_document(_FakeDoclingDocument(), _request(source))

    assert artifact.extractor == "docling"
    assert artifact.configuration["mapping"] == "native-docling-document"
    assert artifact.configuration["flattened_before_mapping"] is False
    assert artifact.reading_order == ["#/texts/0", "#/texts/1", "#/tables/0"]
    assert artifact.paragraphs[0].parent_id == "#/texts/0"
    assert artifact.paragraphs[0].locator.page == 1
    assert artifact.paragraphs[0].locator.start_char == 9
    assert artifact.paragraphs[0].locator.end_char == 40
    assert artifact.paragraphs[0].locator.region is not None
    assert artifact.tables[0].headers == ["Key", "Value"]
    assert artifact.tables[0].rows == [["mode", "native"]]
    assert artifact.tables[0].metadata["docling_table_cells"]
    assert artifact.pages[0].page == 1
