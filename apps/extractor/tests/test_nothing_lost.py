"""Content that a reader of the original sees must reach the artifact."""

import asyncio
import hashlib
import io
import time
import zipfile
from pathlib import Path

import httpx
import pytest
from docx import Document as WordDocument
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls
from pptx import Presentation
from pptx.util import Inches
from pypdf import PdfWriter
from pypdf.generic import DictionaryObject, NameObject, StreamObject

from app import main
from app.adapters.deterministic import DeterministicTextAdapter
from app.models import DocumentArtifact
from app.ports import DocumentExtractionRequest

W = nsdecls("w")


def _read(path: Path, content: bytes, media_type: str) -> DocumentArtifact:
    path.write_bytes(content)
    return DeterministicTextAdapter().extract(
        DocumentExtractionRequest(source_path=path, source_id="s", media_type=media_type)
    )


def _blocks(artifact: DocumentArtifact) -> list[tuple[str, str | None]]:
    return [(block.kind, block.text) for block in artifact.blocks]


def test_html_keeps_tables_and_loose_text_once_each(tmp_path: Path) -> None:
    html = (
        "<head><title>T</title></head><body><h1>Rates</h1><div>Loose <b>te</b>xt</div>"
        "<ul><li><p>first</p></li><li>parent<ul><li>child</li></ul></li></ul>"
        "<table><tr><th>plan</th><th>price</th></tr><tr><td>a|b</td><td>47</td></tr></table>"
        "<table><tr><td><table><tr><td>k</td><td>v</td></tr></table></td></tr></table>"
        "<blockquote>Quoted</blockquote><dl><dt>Term</dt><dd>Meaning</dd></dl>"
        "<pre># not a heading\n  x = 1</pre></body>"
    )
    artifact = _read(tmp_path / "a.html", html.encode(), "text/html")
    assert _blocks(artifact) == [
        ("heading", "Rates"),
        ("paragraph", "Loose text"),
        ("list-item", "first"),
        ("list-item", "parent"),
        ("list-item", "child"),
        ("table", "plan | price"),
        ("paragraph", "k | v"),
        ("paragraph", "Quoted"),
        ("paragraph", "Term"),
        ("paragraph", "Meaning"),
        ("code", "# not a heading\n  x = 1"),
    ]
    assert artifact.tables[0].rows == [["a|b", "47"]]


def test_docx_keeps_controls_insertions_boxes_and_inner_tables(tmp_path: Path) -> None:
    document = WordDocument()
    document.add_paragraph("plain")
    body = document.element.body
    for position, xml in enumerate(
        [
            f"<w:sdt {W}><w:sdtContent><w:p><w:r><w:t>in a control</w:t></w:r></w:p></w:sdtContent></w:sdt>",
            (f'<w:p {W}><w:r><w:t xml:space="preserve">due </w:t></w:r>'
            '<w:del w:id="1" w:author="a"><w:r><w:delText>May</w:delText></w:r></w:del>'
            '<w:ins w:id="2" w:author="a"><w:r><w:t>June</w:t></w:r></w:ins></w:p>'),
            (f'<w:p {W}><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox>'
            "<w:txbxContent><w:p><w:r><w:t>in a box</w:t></w:r></w:p></w:txbxContent>"
            "</v:textbox></v:shape></w:pict></w:r></w:p>"),
        ],
        start=1,
    ):
        body.insert(position, parse_xml(xml))
    cell = document.add_table(1, 1).cell(0, 0)
    cell.text = "outer"
    cell.add_table(1, 1).cell(0, 0).text = "inner"
    source = tmp_path / "a.docx"
    document.save(str(source))
    artifact = _read(source, source.read_bytes(), "")
    assert [text for _, text in _blocks(artifact)] == [
        "plain",
        "in a control",
        "due June",
        "in a box",
        "outer\ninner",
    ]


def test_pptx_keeps_tables_groups_and_slides_without_notes_text(tmp_path: Path) -> None:
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = "Two\vlines"
    unit = Inches(1)
    table = slide.shapes.add_table(2, 2, unit, unit, unit, unit).table
    for row, values in enumerate([("plan", "price"), ("basic", "47")]):
        for column, value in enumerate(values):
            table.cell(row, column).text = value
    group = slide.shapes.add_group_shape()
    group.shapes.add_textbox(unit, unit, unit, unit).text_frame.text = "in a group"
    for placeholder in list(slide.notes_slide.placeholders):
        placeholder._element.getparent().remove(placeholder._element)
    source = tmp_path / "a.pptx"
    presentation.save(str(source))
    artifact = _read(source, source.read_bytes(), "")
    assert _blocks(artifact) == [
        ("paragraph", "Two\nlines"),
        ("table", "plan | price"),
        ("paragraph", "in a group"),
    ]
    assert artifact.tables[0].rows == [["basic", "47"]]


def _workbook(sheets: list[tuple[str, str, str]], files: dict[str, str]) -> bytes:
    main_ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    package = "http://schemas.openxmlformats.org/package/2006/relationships"
    entries = {
        "xl/workbook.xml": f'<workbook {main_ns} xmlns:r="{office}"><sheets>'
        + "".join(
            f'<sheet name="{name}" sheetId="{n}" r:id="r{n}"/>'
            for n, (name, _, _) in enumerate(sheets, 1)
        )
        + "</sheets></workbook>",
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{package}">'
        + "".join(
            f'<Relationship Id="r{n}" Type="{office}/{kind}" Target="{target}"/>'
            for n, (_, kind, target) in enumerate(sheets, 1)
        )
        + "</Relationships>",
        "xl/styles.xml": f'<styleSheet {main_ns}><numFmts><numFmt numFmtId="164" '
        'formatCode="[$-C0A]d &quot;de&quot; mmmm"/><numFmt numFmtId="165" formatCode="[h]:mm"/>'
        '<numFmt numFmtId="166" formatCode="0.00 &quot;days&quot;"/></numFmts><cellXfs>'
        + "".join(f'<xf numFmtId="{n}"/>' for n in (0, 14, 22, 20, 164, 165, 166))
        + "</cellXfs></styleSheet>",
        **{
            name: f"<worksheet {main_ns}><sheetData>{rows}</sheetData></worksheet>"
            for name, rows in files.items()
        },
    }
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return output.getvalue()


def test_xlsx_reads_each_sheet_from_the_file_that_holds_it(tmp_path: Path) -> None:
    content = _workbook(
        [
            ("One", "worksheet", "worksheets/data.xml"),
            ("Chart", "chartsheet", "chartsheets/sheet1.xml"),
            ("Two", "worksheet", "/xl/worksheets/sheet2.xml"),
        ],
        {
            # Neither rows nor cells say where they are, which is allowed.
            "xl/worksheets/data.xml": "<row><c><v>1</v></c><c><v>2</v></c></row>"
            "<row><c><v>3</v></c><c><v>4</v></c></row>",
            "xl/worksheets/sheet2.xml": '<row r="1"><c r="A1"><v>5</v></c><c r="XFD1" s="1"/></row>',
        },
    )
    artifact = _read(tmp_path / "a.xlsx", content, "")
    assert [
        (table.metadata["sheet"], table.headers, table.rows) for table in artifact.tables
    ] == [("One", ["1", "2"], [["3", "4"]]), ("Two", ["5"], [])]


def test_xlsx_shows_dates_and_times_as_the_sheet_does(tmp_path: Path) -> None:
    cells = "".join(f'<c s="{style}"><v>46024.5</v></c>' for style in range(7))
    content = _workbook(
        [("One", "worksheet", "worksheets/sheet1.xml")],
        {"xl/worksheets/sheet1.xml": f'<row>{cells}<c t="b"><v>1</v></c></row>'},
    )
    artifact = _read(tmp_path / "a.xlsx", content, "")
    assert artifact.tables[0].headers == [
        "46024.5",
        "2026-01-02",
        "2026-01-02 12:00:00",
        "12:00:00",
        "2026-01-02",
        "46024.5",
        "46024.5",
        "TRUE",
    ]


@pytest.mark.parametrize("encoding", ["utf-8-sig", "utf-16"])
def test_the_mark_that_windows_writes_is_not_part_of_the_text(
    tmp_path: Path, encoding: str
) -> None:
    artifact = _read(tmp_path / "a.md", "# Señal\n\ntexto".encode(encoding), "text/markdown")
    assert _blocks(artifact) == [("heading", "Señal"), ("paragraph", "texto")]
    assert artifact.quality == "EXACT_TEXT"


def test_a_price_is_not_an_equation(tmp_path: Path) -> None:
    text = "$100 is the price\n\n$x = 1$\n\n| a \\| b | c |\n| --- | --- |\n| 1 | 2 |\n"
    artifact = _read(tmp_path / "a.md", text.encode(), "text/markdown")
    assert [block.kind for block in artifact.blocks] == ["paragraph", "equation", "table"]
    assert artifact.tables[0].headers == ["a | b", "c"]


def test_a_pdf_with_half_characters_is_read(tmp_path: Path) -> None:
    halves = "<41> <D835> <42> <DC65>"
    writer = PdfWriter()
    page = writer.add_blank_page(300, 300)
    unicode_map, content = StreamObject(), StreamObject()
    unicode_map.set_data(
        f"1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar {halves} endbfchar".encode()
    )
    content.set_data(b"BT /F1 12 Tf 20 200 Td (AB) Tj 0 -20 Td (A) Tj ET")
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
            NameObject("/ToUnicode"): writer._add_object(unicode_map),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
    )
    page[NameObject("/Contents")] = writer._add_object(content)
    source = tmp_path / "a.pdf"
    writer.write(source)
    artifact = _read(source, source.read_bytes(), "application/pdf")
    assert artifact.pages[0].text == "\U0001d465\n\ufffd"
    assert artifact.model_dump_json()


def test_the_service_answers_while_it_reads_a_file(monkeypatch) -> None:
    monkeypatch.setenv("AKP_EXTRACTOR_TOKEN", "expected")
    extract = main._extract_path

    def slow(*args, **kwargs):
        time.sleep(1)
        return extract(*args, **kwargs)

    monkeypatch.setattr(main, "_extract_path", slow)
    content = b"# Slow"

    async def scenario() -> tuple[bool, int]:
        transport = httpx.ASGITransport(app=main.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://x") as client:
            upload = asyncio.create_task(
                client.post(
                    "/v1/extract-upload",
                    files={"file": ("a.md", content, "text/markdown")},
                    data={
                        "source_uri": "a.md",
                        "media_type": "text/markdown",
                        "expected_sha256": hashlib.sha256(content).hexdigest(),
                    },
                    headers={"x-akp-extractor-token": "expected"},
                )
            )
            await asyncio.sleep(0.3)
            assert (await client.get("/health")).status_code == 200
            waiting = not upload.done()
            return waiting, (await upload).status_code

    assert asyncio.run(scenario()) == (True, 200)


