"""Content of Office files that the plain readers pass over without a word:
content controls, accepted insertions, tables inside cells, grouped shapes,
and worksheets that do not follow the usual names."""

from __future__ import annotations

import posixpath
import re
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph
from docx.text.run import Run

from .markdown_text import markdown_table

_MAIN = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_RELATION = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_PACKAGE = "{http://schemas.openxmlformats.org/package/2006/relationships}"
_FALLBACK = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"
_DROPPED = {qn("w:del"), qn("w:moveFrom")}
_DATE_FORMATS = {14, 15, 16, 17, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58}
_TIME_FORMATS = {18, 19, 20, 21}
_DATE_TIME_FORMATS = {22}


# Word ------------------------------------------------------------------


def _outer(node: Any, limit: Any) -> bool:
    return any(ancestor is limit for ancestor in node.iterancestors())


def _docx_children(container: Any, parent: Any) -> Iterator[Paragraph | Table]:
    for child in container:
        if child.tag == qn("w:p"):
            yield Paragraph(child, parent)
            for box in child.iter(qn("w:txbxContent")):
                # Word writes a text box twice: the second is for old readers.
                if not any(_outer(node, child) for node in box.iterancestors(_FALLBACK)):
                    yield from _docx_children(box, parent)
        elif child.tag == qn("w:tbl"):
            yield Table(child, parent)
        elif child.tag == qn("w:sdt"):
            content = child.find(qn("w:sdtContent"))
            if content is not None:
                yield from _docx_children(content, parent)
        elif child.tag in {qn("w:ins"), qn("w:moveTo"), qn("w:customXml")}:
            yield from _docx_children(child, parent)


def docx_blocks(document: Any) -> Iterator[Paragraph | Table]:
    """Paragraphs and tables in the order of the body, those inside a content
    control included."""

    return _docx_children(document.element.body, document._body)


def docx_paragraph_text(paragraph: Paragraph) -> str:
    """The text as Word shows it with its changes accepted."""

    parts: list[str] = []

    def walk(element: Any) -> None:
        for child in element:
            if child.tag == qn("w:r"):
                parts.append(Run(child, paragraph).text)
            elif isinstance(child.tag, str) and child.tag not in _DROPPED:
                walk(child)

    walk(paragraph._p)
    return "".join(parts)


def docx_cell_text(cell: Any) -> str:
    parts: list[str] = []
    for block in _docx_children(cell._tc, cell):
        if isinstance(block, Table):
            parts.append(
                "\n".join(
                    " | ".join(docx_cell_text(inner).strip() for inner in row.cells)
                    for row in block.rows
                )
            )
        else:
            parts.append(docx_paragraph_text(block))
    return "\n".join(parts)


# PowerPoint ------------------------------------------------------------


def _shape_text(value: Any) -> str:
    # PowerPoint keeps a line break inside a paragraph as a vertical tab.
    return str(value).replace("\v", "\n").strip()


def pptx_slide_parts(shapes: Any) -> list[str]:
    parts: list[str] = []
    for shape in shapes:
        if hasattr(shape, "shapes"):
            parts.extend(pptx_slide_parts(shape.shapes))
        elif getattr(shape, "has_table", False):
            table = shape.table
            rows = [[_shape_text(cell.text) for cell in row.cells] for row in table.rows]
            rows = [row for row in rows if any(row)]
            if rows:
                # A line of its own on both sides keeps it apart from the rest.
                parts.append(f"\n{markdown_table(rows, header=bool(table.first_row))}\n")
        elif hasattr(shape, "text") and _shape_text(shape.text):
            parts.append(_shape_text(shape.text))
    return parts


# Excel -----------------------------------------------------------------


def _string(element: ET.Element) -> str:
    """The text of a shared or inline string without its phonetic guide."""

    direct = "".join(node.text or "" for node in element.findall(f"{_MAIN}t"))
    runs = "".join(node.text or "" for node in element.findall(f"{_MAIN}r/{_MAIN}t"))
    return (direct + runs).strip()


def _format_kind(identifier: int, code: str | None) -> str | None:
    if code is None:
        if identifier in _DATE_FORMATS:
            return "date"
        if identifier in _TIME_FORMATS:
            return "time"
        return "datetime" if identifier in _DATE_TIME_FORMATS else None
    # Quoted text, escaped characters, colors and locales say nothing of it;
    # an elapsed time such as [h]:mm is an amount and stays a number.
    plain = re.sub(r'"[^"]*"|\\.|_.|\*.', "", code.split(";")[0]).lower()
    if re.search(r"\[(?:h+|m+|s+)\]", plain):
        return None
    plain = re.sub(r"\[[^\]]*\]|general", "", plain)
    date = bool(re.search(r"[dy]", plain)) or "mmm" in plain
    time = bool(re.search(r"[hs]", plain))
    if date and time:
        return "datetime"
    return "date" if date else "time" if time else None


def _cell_kinds(archive: zipfile.ZipFile, names: set[str]) -> list[str | None]:
    if "xl/styles.xml" not in names:
        return []
    styles = ET.fromstring(archive.read("xl/styles.xml"))
    codes = {
        int(entry.attrib["numFmtId"]): entry.attrib.get("formatCode", "")
        for entry in styles.findall(f"{_MAIN}numFmts/{_MAIN}numFmt")
    }
    identifiers = [
        int(entry.attrib.get("numFmtId", "0"))
        for entry in styles.findall(f"{_MAIN}cellXfs/{_MAIN}xf")
    ]
    return [_format_kind(value, codes.get(value)) for value in identifiers]


def _date_text(value: str, kind: str, base: datetime) -> str:
    try:
        number = float(value)
        if number < 0:
            return value
        moment = base + timedelta(seconds=round(number * 86_400))
    except (ValueError, OverflowError):
        return value
    if kind == "time":
        return moment.strftime("%H:%M:%S")
    day = f"{moment.year:04d}-{moment:%m-%d}"
    return day if kind == "date" else f"{day} {moment:%H:%M:%S}"


def _worksheets(
    archive: zipfile.ZipFile, names: set[str], workbook: ET.Element
) -> Iterator[tuple[int, str, str]]:
    """Each sheet with the file that the workbook itself says holds it."""

    targets: dict[str, tuple[str, str]] = {}
    if "xl/_rels/workbook.xml.rels" in names:
        relations = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        for relation in relations.findall(f"{_PACKAGE}Relationship"):
            target = relation.attrib.get("Target", "")
            targets[relation.attrib.get("Id", "")] = (
                target.lstrip("/")
                if target.startswith("/")
                else posixpath.normpath(posixpath.join("xl", target)),
                relation.attrib.get("Type", ""),
            )
    for number, sheet in enumerate(workbook.findall(f"{_MAIN}sheets/{_MAIN}sheet"), start=1):
        name = sheet.attrib.get("name", f"Sheet{number}")
        target, kind = targets.get(
            sheet.attrib.get(_RELATION, ""), (f"xl/worksheets/sheet{number}.xml", "/worksheet")
        )
        if kind.endswith("/worksheet") and target in names:
            yield number, name, target


def xlsx_sheets(
    archive: zipfile.ZipFile,
) -> Iterator[tuple[int, str, dict[int, dict[int, str]]]]:
    """Each worksheet as ``(number, name, {row: {column: text}})``."""

    names = set(archive.namelist())
    shared: list[str] = []
    if "xl/sharedStrings.xml" in names:
        root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
        shared = [_string(item) for item in root.findall(f"{_MAIN}si")]
    workbook = ET.fromstring(archive.read("xl/workbook.xml"))
    properties = workbook.find(f"{_MAIN}workbookPr")
    from_1904 = properties is not None and properties.attrib.get("date1904") in {"1", "true"}
    base = datetime(1904, 1, 1) if from_1904 else datetime(1899, 12, 30)  # noqa: DTZ001
    kinds = _cell_kinds(archive, names)
    for number, name, target in _worksheets(archive, names, workbook):
        rows: dict[int, dict[int, str]] = {}
        row_number = 0
        for row in ET.fromstring(archive.read(target)).iterfind(f".//{_MAIN}sheetData/{_MAIN}row"):
            # Rows and cells may leave out where they are: they follow the last.
            row_number = int(row.attrib.get("r", row_number + 1))
            column = 0
            values: dict[int, str] = {}
            for cell in row.findall(f"{_MAIN}c"):
                letters = re.match(r"[A-Za-z]+", cell.attrib.get("r", ""))
                if letters is None:
                    column += 1
                else:
                    column = 0
                    for character in letters.group(0):
                        column = column * 26 + ord(character.upper()) - 64
                text = _cell_text(cell, shared, kinds, base)
                # A cell with only a style is not content, and one at the last
                # column would make every row as wide as the sheet.
                if text:
                    values[column] = text
            if values:
                rows[row_number] = values
        yield number, name, rows


def _cell_text(
    cell: ET.Element, shared: list[str], kinds: list[str | None], base: datetime
) -> str:
    value = cell.find(f"{_MAIN}v")
    inline = cell.find(f"{_MAIN}is")
    text = "" if value is None else "".join(value.itertext()).strip()
    kind = cell.attrib.get("t", "n")
    if inline is not None:
        text = _string(inline)
    elif kind == "s" and text:
        text = shared[int(text)]
    elif kind == "b" and text:
        text = "TRUE" if text == "1" else "FALSE"
    elif kind == "n" and text:
        style = int(cell.attrib.get("s", "0"))
        shown = kinds[style] if style < len(kinds) else None
        if shown:
            text = _date_text(text, shown, base)
    formula = cell.find(f"{_MAIN}f")
    if formula is not None and formula.text:
        text = f"={formula.text}" + (f" ({text})" if text else "")
    return text
