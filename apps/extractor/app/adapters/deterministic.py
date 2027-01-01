"""Deterministic local document parser.

This adapter intentionally favours reproducibility and source locators over
aggressive layout inference.  It is a useful baseline for every supported
media type and remains functional when optional document-intelligence
providers are not installed.
"""

from __future__ import annotations

import re
import zipfile
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any, ClassVar

from bs4 import BeautifulSoup
from docx import Document
from docx.oxml.ns import qn
from docx.table import Table
from PIL import Image
from pptx import Presentation
from pypdf import PdfReader

from ..models import (
    ArtifactItem,
    BoundingBox,
    DocumentArtifact,
    DocumentItemKind,
    PageArtifact,
    StructuralLocator,
    TableArtifact,
)
from ..ports import (
    AdapterAvailability,
    CapabilityStatus,
    DocumentExtractionRequest,
    DocumentIntelligenceError,
    DocumentIntelligencePort,
    UnsupportedMediaType,
)
from .base import infer_media_type, sha256_path
from .epub import EPUB_MEDIA_TYPE, epub_chapters
from .html_blocks import html_blocks
from .office import (
    docx_blocks,
    docx_cell_text,
    docx_paragraph_text,
    pptx_slide_parts,
    xlsx_sheets,
)
from .pdf_outline import Chapter, outline_chapters, places_of
from .pdf_pages import page_plans
from .pdf_text_geometry import locate_units, page_text_lines

_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_LIST = re.compile(r"^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+?)\s*$")
_IMAGE = re.compile(r"!\[([^]]*)\]\(([^)]+)\)")
# A line that opens with a dollar sign and does not close it is a price.
_EQUATION = re.compile(
    r"^(?:\$\$?.*\$|(?:\\\[|\\\(|\\begin\{).*)$"
)
# Extraction-semantic changes must not overwrite an older derived projection
# under the same (source, extractor, version, configuration) persistence key.
DETERMINISTIC_EXTRACTOR_VERSION = "0.3.4"

_TABLE_SEPARATOR = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$")


@dataclass
class _ParsedUnits:
    blocks: list[ArtifactItem | TableArtifact] = field(default_factory=list)
    headings: list[ArtifactItem] = field(default_factory=list)
    paragraphs: list[ArtifactItem] = field(default_factory=list)
    lists: list[ArtifactItem] = field(default_factory=list)
    tables: list[TableArtifact] = field(default_factory=list)
    figures: list[ArtifactItem] = field(default_factory=list)
    equations: list[ArtifactItem] = field(default_factory=list)
    code: list[ArtifactItem] = field(default_factory=list)
    reading_order: list[str] = field(default_factory=list)
    locators: list[StructuralLocator] = field(default_factory=list)


def _split_table_row(line: str) -> list[str]:
    value = line.strip()
    value = value.removeprefix("|").removesuffix("|")
    return [
        cell.strip().replace("\\|", "|") for cell in re.split(r"(?<!\\)\|", value)
    ]


def _decode_text(raw: bytes) -> tuple[str, list[str]]:
    """The text of a file and what was lost in reading it.

    Windows writes a mark at the start that names the encoding; it is not part
    of the text, and in front of a heading it hides the heading.
    """

    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return raw.decode("utf-16"), []
        except UnicodeDecodeError:
            pass
    try:
        return raw.decode("utf-8-sig"), []
    except UnicodeDecodeError:
        # Replacing invalid bytes is a lossy extraction, never EXACT_TEXT.
        return raw.decode("utf-8-sig", errors="replace"), ["INVALID_UTF8_REPLACED"]


def _whole_characters(text: str) -> str:
    """A font can map a glyph to half a character, common in formulas. Two
    halves in a row are joined; one alone, which no response can carry, is
    replaced."""

    return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")


def _new_locator(
    source_hash: str,
    source_ref: str,
    *,
    kind: str,
    line_start: int | None = None,
    line_end: int | None = None,
    page: int | None = None,
    slide: int | None = None,
    paragraph: int | None = None,
    table: int | None = None,
    row: int | None = None,
    sheet: str | None = None,
    heading_path: list[str] | None = None,
    region: dict[str, Any] | None = None,
) -> StructuralLocator:
    values: dict[str, Any] = {
        "kind": kind,
        "source_hash": source_hash,
        "path": source_ref,
        "start_line": line_start,
        "end_line": line_end,
        "page": page,
        "slide": slide,
        "paragraph": paragraph,
        "table": table,
        "row": row,
        "sheet": sheet,
        "heading_path": heading_path or [],
    }
    if region:
        values["region"] = region
    return StructuralLocator.model_validate({key: value for key, value in values.items() if value is not None})


def _parse_text_units(
    content: str,
    *,
    source_hash: str,
    source_ref: str,
    id_prefix: str,
    page: int | None = None,
    slide: int | None = None,
    line_offset: int = 0,
) -> _ParsedUnits:
    result = _ParsedUnits()
    lines = content.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    heading_stack: list[str] = []
    sequence = 0

    def make_id(kind: str, line: int) -> str:
        nonlocal sequence
        sequence += 1
        return f"{id_prefix}-{kind}-{line}-{sequence}"

    def append_item(item: ArtifactItem | TableArtifact, category: list[Any]) -> None:
        result.blocks.append(item)
        category.append(item)
        if item.id:
            result.reading_order.append(item.id)
        result.locators.append(item.locator)

    pending: list[tuple[int, str]] = []
    in_code = False
    code_start = 0
    code_language = ""
    code_lines: list[str] = []

    def flush_paragraph() -> None:
        if not pending:
            return
        first_line = pending[0][0]
        last_line = pending[-1][0]
        text = "\n".join(value for _, value in pending).strip()
        pending.clear()
        if not text:
            return
        locator = _new_locator(
            source_hash,
            source_ref,
            kind="paragraph",
            line_start=first_line + line_offset,
            line_end=last_line + line_offset,
            page=page,
            slide=slide,
            heading_path=heading_stack,
        )
        item = ArtifactItem(
            id=make_id("paragraph", first_line),
            kind="paragraph",
            text=text,
            locator=locator,
            metadata={"heading_path": [*heading_stack]},
        )
        append_item(item, result.paragraphs)

    line_number = 0
    while line_number < len(lines):
        raw_line = lines[line_number]
        line = raw_line.strip()
        current = line_number + 1

        if line.startswith(("```", "~~~")):
            flush_paragraph()
            marker = line[:3]
            if not in_code:
                in_code = True
                code_start = current
                code_language = line[3:].strip()
                code_lines = []
            elif line.startswith(marker):
                locator = _new_locator(
                    source_hash,
                    source_ref,
                    kind="code",
                    line_start=code_start + line_offset,
                    line_end=current + line_offset,
                    page=page,
                    slide=slide,
                    heading_path=heading_stack,
                )
                item = ArtifactItem(
                    id=make_id("code", code_start),
                    kind="code",
                    text="\n".join(code_lines),
                    locator=locator,
                    metadata={"language": code_language, "heading_path": [*heading_stack]},
                )
                append_item(item, result.code)
                in_code = False
                code_lines = []
            else:
                code_lines.append(raw_line)
            line_number += 1
            continue
        if in_code:
            code_lines.append(raw_line)
            line_number += 1
            continue

        heading = _HEADING.match(line)
        if heading:
            flush_paragraph()
            level = len(heading.group(1))
            title = heading.group(2).strip()
            heading_stack = heading_stack[: level - 1] + [title]
            locator = _new_locator(
                source_hash,
                source_ref,
                kind="heading",
                line_start=current + line_offset,
                line_end=current + line_offset,
                page=page,
                slide=slide,
                heading_path=heading_stack,
            )
            item = ArtifactItem(
                id=make_id("heading", current),
                kind="heading",
                text=title,
                locator=locator,
                metadata={"level": level, "heading_path": [*heading_stack]},
            )
            append_item(item, result.headings)
            line_number += 1
            continue

        if line and line_number + 1 < len(lines) and "|" in line and _TABLE_SEPARATOR.match(lines[line_number + 1]):
            flush_paragraph()
            table_start = current
            table_lines = [line]
            line_number += 2
            while line_number < len(lines) and "|" in lines[line_number] and lines[line_number].strip():
                table_lines.append(lines[line_number].strip())
                line_number += 1
            headers = _split_table_row(table_lines[0])
            rows = [_split_table_row(row) for row in table_lines[1:]]
            locator = _new_locator(
                source_hash,
                source_ref,
                kind="table",
                line_start=table_start + line_offset,
                line_end=table_start + len(table_lines) + line_offset,
                page=page,
                slide=slide,
                heading_path=heading_stack,
            )
            table = TableArtifact(
                id=make_id("table", table_start),
                kind="table",
                text=" | ".join(headers),
                locator=locator,
                headers=headers,
                rows=rows,
                metadata={"heading_path": [*heading_stack]},
            )
            append_item(table, result.tables)
            continue

        list_match = _LIST.match(line)
        if list_match:
            flush_paragraph()
            locator = _new_locator(
                source_hash,
                source_ref,
                kind="list-item",
                line_start=current + line_offset,
                line_end=current + line_offset,
                page=page,
                slide=slide,
                heading_path=heading_stack,
            )
            item = ArtifactItem(
                id=make_id("list", current),
                kind="list-item",
                text=list_match.group(1),
                locator=locator,
                metadata={"heading_path": [*heading_stack]},
            )
            append_item(item, result.lists)
            line_number += 1
            continue

        image_match = _IMAGE.search(line)
        equation = bool(_EQUATION.match(line))
        if image_match:
            flush_paragraph()
            locator = _new_locator(
                source_hash,
                source_ref,
                kind="figure",
                line_start=current + line_offset,
                line_end=current + line_offset,
                page=page,
                slide=slide,
                heading_path=heading_stack,
            )
            item = ArtifactItem(
                id=make_id("figure", current),
                kind="figure",
                text=image_match.group(1) or None,
                locator=locator,
                metadata={"uri": image_match.group(2), "heading_path": [*heading_stack]},
            )
            append_item(item, result.figures)
            line_number += 1
            continue

        if equation:
            flush_paragraph()
            locator = _new_locator(
                source_hash,
                source_ref,
                kind="equation",
                line_start=current + line_offset,
                line_end=current + line_offset,
                page=page,
                slide=slide,
                heading_path=heading_stack,
            )
            item = ArtifactItem(
                id=make_id("equation", current),
                kind="equation",
                text=line,
                locator=locator,
                metadata={"heading_path": [*heading_stack]},
            )
            append_item(item, result.equations)
            line_number += 1
            continue

        if not line:
            flush_paragraph()
        else:
            pending.append((current, raw_line.rstrip()))
        line_number += 1
    if in_code:
        locator = _new_locator(
            source_hash,
            source_ref,
            kind="code",
            line_start=code_start + line_offset,
            line_end=len(lines) + line_offset,
            page=page,
            slide=slide,
            heading_path=heading_stack,
        )
        item = ArtifactItem(
            id=make_id("code", code_start),
            kind="code",
            text="\n".join(code_lines),
            locator=locator,
            metadata={"language": code_language, "unterminated": True},
        )
        append_item(item, result.code)
    flush_paragraph()
    return result


def _artifact_from_units(
    request: DocumentExtractionRequest,
    source_hash: str,
    *,
    extractor: str,
    version: str,
    media_type: str,
    units: Iterable[_ParsedUnits],
    pages: list[PageArtifact] | None = None,
    warnings: list[str] | None = None,
    quality: str = "EXACT_TEXT",
) -> DocumentArtifact:
    merged = _ParsedUnits()
    for unit in units:
        merged.blocks.extend(unit.blocks)
        merged.headings.extend(unit.headings)
        merged.paragraphs.extend(unit.paragraphs)
        merged.lists.extend(unit.lists)
        merged.tables.extend(unit.tables)
        merged.figures.extend(unit.figures)
        merged.equations.extend(unit.equations)
        merged.code.extend(unit.code)
        merged.reading_order.extend(unit.reading_order)
        merged.locators.extend(unit.locators)
    source_locator = _new_locator(source_hash, request.source_uri or request.source_id, kind="source")
    merged.locators.insert(0, source_locator)
    all_pages = pages or []
    merged.locators.extend(page.locator for page in all_pages)
    # No source blocks means no faithful Markdown can be emitted. An empty
    # page-only result is not a successful extraction, regardless of format.
    if not merged.blocks:
        raise DocumentIntelligenceError("DOCUMENT_EXTRACTION_EMPTY")
    return DocumentArtifact(
        source_id=request.source_id,
        source_hash=source_hash,
        media_type=media_type,
        extractor=extractor,
        extractor_version=version,
        configuration={"adapter": "deterministic-baseline", **request.configuration},
        pages=all_pages,
        blocks=merged.blocks,
        headings=merged.headings,
        paragraphs=merged.paragraphs,
        lists=merged.lists,
        tables=merged.tables,
        figures=merged.figures,
        equations=merged.equations,
        code=merged.code,
        reading_order=merged.reading_order,
        locators=merged.locators,
        warnings=warnings or [],
        quality=quality,
        quality_metrics={
            "structured_units": len(merged.blocks),
            "locator_count": len(merged.locators),
            "pages": len(all_pages),
        },
    )


def artifact_from_text(
    request: DocumentExtractionRequest,
    content: str,
    *,
    extractor: str = "deterministic-text",
    media_type: str | None = None,
    source_hash: str | None = None,
    warnings: list[str] | None = None,
    quality: str = "EXACT_TEXT",
) -> DocumentArtifact:
    digest = source_hash or sha256_path(request.source_path)
    media = media_type or infer_media_type(request.source_path, request.media_type)
    units = _parse_text_units(
        content,
        source_hash=digest,
        source_ref=request.source_uri or request.source_id,
        id_prefix="document",
    )
    page_locator = _new_locator(digest, request.source_uri or request.source_id, kind="page", page=1)
    page = PageArtifact(id="page-1", kind="page", page=1, text=content, locator=page_locator)
    return _artifact_from_units(
        request,
        digest,
        extractor=extractor,
        version=DETERMINISTIC_EXTRACTOR_VERSION,
        media_type=media,
        units=[units],
        pages=[page],
        warnings=warnings,
        quality=quality,
    )


def _name_chapters(
    units: _ParsedUnits,
    chapters: list[Chapter],
    source_hash: str,
    source_ref: str,
) -> None:
    """Puts the titles of the outline that begin on a page where they are."""

    if not chapters or not units.blocks:
        return
    places = places_of(chapters, [item.text or "" for item in units.blocks])
    # From the last one, so that the places of the others hold.
    for index, (chapter, at) in reversed(list(enumerate(zip(chapters, places, strict=True)))):
        heading = ArtifactItem(
            id=f"page-{chapter.page}-chapter-{index + 1}",
            kind="heading",
            text=chapter.title,
            locator=_new_locator(source_hash, source_ref, kind="heading", page=chapter.page),
            metadata={"level": chapter.level + 1, "from": "outline"},
        )
        following = units.blocks[at].id
        units.blocks.insert(at, heading)
        units.headings.insert(0, heading)
        units.locators.append(heading.locator)
        if following in units.reading_order:
            units.reading_order.insert(units.reading_order.index(following), str(heading.id))
        else:
            units.reading_order.insert(0, str(heading.id))


def extract_pdf_text(
    request: DocumentExtractionRequest,
    *,
    extractor: str = "deterministic-pypdf",
    version: str = DETERMINISTIC_EXTRACTOR_VERSION,
    seen: Mapping[int, tuple[PageArtifact, list[ArtifactItem]]] | None = None,
) -> DocumentArtifact:
    """The text layer of a PDF. ``seen`` has the pages that were read as an
    image, each with what was read of it, in place of their text layer."""

    digest = sha256_path(request.source_path)
    source_ref = request.source_uri or request.source_id
    reader = PdfReader(str(request.source_path))
    units: list[_ParsedUnits] = []
    pages: list[PageArtifact] = []
    warnings: list[str] = []
    chapters = outline_chapters(reader)
    for plan, page in zip(page_plans(request.source_path), reader.pages, strict=True):
        number = plan.page
        if seen and number in seen:
            page_artifact, items = seen[number]
            page_artifact.text = "\n\n".join(item.text for item in items if item.text) or None
            pages.append(page_artifact)
            units.append(
                _ParsedUnits(
                    blocks=list(items),
                    paragraphs=[item for item in items if item.kind == "paragraph"],
                    figures=[item for item in items if item.kind == "figure"],
                    reading_order=[item.id for item in items if item.id],
                    locators=[item.locator for item in items],
                )
            )
            _name_chapters(units[-1], chapters.get(number, []), digest, source_ref)
            continue
        text = plan.text
        if not text.strip():
            warnings.append(f"PAGE_{number}_NO_TEXT_EXTRACTED")
        pages.append(
            PageArtifact(
                id=f"page-{number}",
                kind="page",
                page=number,
                text=text,
                locator=_new_locator(digest, source_ref, kind="page", page=number),
            )
        )
        page_units = _parse_text_units(
            text,
            source_hash=digest,
            source_ref=source_ref,
            id_prefix=f"page-{number}",
            page=number,
        )
        lines = page_text_lines(page) if page_units.blocks else []
        if lines:
            for item, boxes in zip(
                page_units.blocks,
                locate_units(lines, [item.text or "" for item in page_units.blocks]),
                strict=True,
            ):
                item.locator.page_boxes = boxes
        _name_chapters(page_units, chapters.get(number, []), digest, source_ref)
        units.append(page_units)
    if warnings and not seen:
        warnings.append("LAYOUT_AND_OCR_LIMITED_TO_DETERMINISTIC_BASELINE")
    return _artifact_from_units(
        request,
        digest,
        extractor=extractor,
        version=version,
        media_type="application/pdf",
        units=units,
        pages=pages,
        warnings=warnings,
        quality="MACHINE_EXTRACTED",
    )


class DeterministicTextAdapter(DocumentIntelligencePort):
    name = "deterministic-baseline"
    version = DETERMINISTIC_EXTRACTOR_VERSION
    media_suffixes: ClassVar[set[str]] = {
        ".md",
        ".markdown",
        ".txt",
        ".csv",
        ".json",
        ".yaml",
        ".yml",
        ".xml",
        ".py",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".java",
        ".cs",
        ".sql",
        ".html",
        ".htm",
        ".pdf",
        ".docx",
        ".pptx",
        ".xlsx",
        ".epub",
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
    }

    def availability(self) -> AdapterAvailability:
        return AdapterAvailability(
            adapter=self.name,
            version=self.version,
            status=CapabilityStatus.CONFIGURED,
            reason="stdlib-and-declared-local-parsers",
            media=[
                "markdown-text",
                "code",
                "html-snapshot",
                "pdf",
                "docx",
                "pptx",
                "xlsx",
                "epub",
                "image-metadata",
            ],
            complexities=["simple", "digital", "complex", "scanned", "formula", "table-heavy"],
            locators=True,
            structured_output=True,
            local=True,
        )

    def extract(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        path = request.source_path
        suffix = path.suffix.lower()
        media = infer_media_type(path, request.media_type)
        if suffix in {".html", ".htm"} or media == "text/html":
            return self._extract_html(request)
        if (
            suffix in self.media_suffixes
            and suffix
            not in {
                ".html",
                ".htm",
                ".pdf",
                ".docx",
                ".pptx",
                ".xlsx",
                ".epub",
                ".png",
                ".jpg",
                ".jpeg",
                ".webp",
                ".gif",
            }
        ) or media.startswith("text/") or media in {
            "application/json",
            "application/xml",
            "application/javascript",
            "application/x-yaml",
            "application/yaml",
        }:
            raw = path.read_bytes()
            content, decode_warnings = _decode_text(raw)
            return artifact_from_text(
                request,
                content,
                extractor="deterministic-text",
                media_type=media,
                warnings=decode_warnings,
                quality="MACHINE_EXTRACTED" if decode_warnings else "EXACT_TEXT",
            )
        if suffix == ".pdf" or media == "application/pdf":
            return self._extract_pdf(request)
        if suffix == ".epub" or media == EPUB_MEDIA_TYPE:
            return artifact_from_text(
                request,
                "\n\n".join(block for page in epub_chapters(path) for block in page),
                extractor="deterministic-epub",
                media_type=EPUB_MEDIA_TYPE,
            )
        if suffix == ".docx":
            return self._extract_docx(request)
        if suffix == ".pptx":
            return self._extract_pptx(request)
        if suffix == ".xlsx":
            return self._extract_xlsx(request)
        if suffix in {".png", ".jpg", ".jpeg", ".webp", ".gif"} or media.startswith("image/"):
            return self._extract_image(request)
        raise UnsupportedMediaType(f"unsupported media type: {media}")

    def _extract_html(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        raw = request.source_path.read_bytes()
        soup = BeautifulSoup(raw, "html.parser")
        for element in soup(["script", "style", "noscript", "template", "head"]):
            element.decompose()
        lines = html_blocks(soup.body or soup)
        return artifact_from_text(
            request,
            "\n\n".join(lines),
            extractor="deterministic-html",
            media_type="text/html",
            source_hash=sha256_path(request.source_path),
        )

    def _extract_pdf(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        return extract_pdf_text(request, version=self.version)

    def _extract_docx(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        digest = sha256_path(request.source_path)
        document = Document(str(request.source_path))
        units = _ParsedUnits()
        heading_stack: list[str] = []
        paragraph_number = 0
        table_number = 0
        warnings: list[str] = []
        # python-docx's separate paragraphs/tables lists lose their original
        # interleaving. Body-order iteration is required for quote replay.
        for block in docx_blocks(document):
            if isinstance(block, Table):
                table_number += 1
                rows = [
                    [docx_cell_text(cell).strip() for cell in row.cells]
                    for row in block.rows
                ]
                if not rows:
                    continue
                # A merged Word cell may appear in multiple grid slots.
                # Preserve text but mark the reconstructed grid as uncertain.
                if any(
                    cell._tc.grid_span != 1 or cell._tc.vMerge is not None
                    for row in block.rows
                    for cell in row.cells
                ):
                    warnings.append(f"DOCX_TABLE_{table_number}_MERGED_CELL_UNCERTAIN")
                locator = _new_locator(
                    digest,
                    request.source_uri or request.source_id,
                    kind="docx-table",
                    table=table_number,
                    row=1,
                    heading_path=heading_stack,
                )
                # DOCX has no implicit first-row header semantics. Only the
                # native w:tblHeader marker may classify a row as a header.
                first_row_properties = block.rows[0]._tr.trPr
                header_flag = (
                    first_row_properties.find(qn("w:tblHeader"))
                    if first_row_properties is not None
                    else None
                )
                has_header = (
                    header_flag is not None
                    and str(header_flag.get(qn("w:val"), "1")).lower()
                    not in {"0", "false", "off"}
                )
                table_item = TableArtifact(
                    id=f"table-{table_number}",
                    kind="table",
                    text=" | ".join(rows[0]),
                    locator=locator,
                    headers=rows[0] if has_header else [],
                    rows=rows[1:] if has_header else rows,
                    metadata={
                        "heading_path": [*heading_stack],
                        "header_row_declared": has_header,
                    },
                )
                units.blocks.append(table_item)
                units.tables.append(table_item)
                units.locators.append(locator)
                units.reading_order.append(table_item.id or "")
                continue

            paragraph_number += 1
            paragraph = block
            text = docx_paragraph_text(paragraph).strip()
            if not text:
                continue
            style = paragraph.style.name if paragraph.style else ""
            heading_match = re.search(r"heading\s*(\d+)", style, re.IGNORECASE)
            if heading_match:
                level = int(heading_match.group(1))
                heading_stack = heading_stack[: level - 1] + [text]
                kind: DocumentItemKind = "heading"
                metadata = {"level": level, "style": style, "heading_path": [*heading_stack]}
            else:
                kind = "paragraph"
                metadata = {"style": style, "heading_path": [*heading_stack]}
            locator = _new_locator(
                digest,
                request.source_uri or request.source_id,
                kind="docx-paragraph",
                paragraph=paragraph_number,
                heading_path=heading_stack,
            )
            item = ArtifactItem(
                id=f"paragraph-{paragraph_number}",
                kind=kind,
                text=text,
                locator=locator,
                metadata=metadata,
            )
            units.blocks.append(item)
            units.locators.append(locator)
            units.reading_order.append(item.id or "")
            (units.headings if kind == "heading" else units.paragraphs).append(item)
        return _artifact_from_units(
            request,
            digest,
            extractor="python-docx",
            version=self.version,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            units=[units],
            warnings=warnings,
            quality="MACHINE_EXTRACTED" if warnings else "EXACT_TEXT",
        )

    def _extract_pptx(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        digest = sha256_path(request.source_path)
        presentation = Presentation(str(request.source_path))
        units: list[_ParsedUnits] = []
        pages: list[PageArtifact] = []
        for slide_number, slide in enumerate(presentation.slides, start=1):
            text_parts = pptx_slide_parts(slide.shapes)
            notes = slide.notes_slide.notes_text_frame if slide.has_notes_slide else None
            if notes is not None:
                text_parts.extend(
                    str(paragraph.text).replace("\v", "\n").strip()
                    for paragraph in notes.paragraphs
                    if str(paragraph.text).strip()
                )
            text = "\n".join(text_parts).strip()
            locator = _new_locator(
                digest,
                request.source_uri or request.source_id,
                kind="pptx-slide",
                slide=slide_number,
            )
            pages.append(
                PageArtifact(
                    id=f"slide-{slide_number}",
                    kind="page",
                    page=slide_number,
                    text=text,
                    locator=locator,
                )
            )
            units.append(
                _parse_text_units(
                    text,
                    source_hash=digest,
                    source_ref=request.source_uri or request.source_id,
                    id_prefix=f"slide-{slide_number}",
                    slide=slide_number,
                )
            )
        return _artifact_from_units(
            request,
            digest,
            extractor="python-pptx",
            version=self.version,
            media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
            units=units,
            pages=pages,
            warnings=["SLIDE_SHAPE_GEOMETRY_NOT_EXTRACTED"],
            quality="MACHINE_EXTRACTED",
        )

    def _extract_image(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        digest = sha256_path(request.source_path)
        with Image.open(request.source_path) as image:
            width, height, image_format, mode = image.width, image.height, image.format, image.mode
        locator = _new_locator(
            digest,
            request.source_uri or request.source_id,
            kind="image",
            region={"x": 0, "y": 0, "width": width, "height": height, "unit": "pixel"},
        )
        figure = ArtifactItem(
            id="figure-1",
            kind="figure",
            text=None,
            locator=locator,
            metadata={"width": width, "height": height, "format": image_format, "mode": mode},
        )
        return DocumentArtifact(
            source_id=request.source_id,
            source_hash=digest,
            media_type=infer_media_type(request.source_path, request.media_type),
            extractor="pillow-metadata",
            extractor_version=self.version,
            configuration={"adapter": "deterministic-baseline", **request.configuration},
            figures=[figure],
            bounding_boxes=[BoundingBox(x=0, y=0, width=width, height=height, unit="pixel")],
            reading_order=["figure-1"],
            locators=[locator],
            warnings=["OCR_NOT_CONFIGURED"],
            quality="DETERMINISTIC_METADATA",
            quality_metrics={"width": width, "height": height},
        )

    def _extract_xlsx(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        digest = sha256_path(request.source_path)
        tables: list[TableArtifact] = []
        blocks: list[ArtifactItem | TableArtifact] = []
        locators: list[StructuralLocator] = []
        reading_order: list[str] = []
        with zipfile.ZipFile(request.source_path) as archive:
            for sheet_number, sheet_name, rows in xlsx_sheets(archive):
                if not rows:
                    continue
                max_column = max(max(values) for values in rows.values())
                matrix = [
                    [rows[row_number].get(column, "") for column in range(1, max_column + 1)]
                    for row_number in sorted(rows)
                ]
                headers = matrix[0]
                data_rows = matrix[1:]
                locator = _new_locator(
                    digest,
                    request.source_uri or request.source_id,
                    kind="xlsx-table",
                    sheet=sheet_name,
                    row=1,
                )
                table = TableArtifact(
                    id=f"table-{sheet_number}",
                    kind="table",
                    text=" | ".join(headers),
                    locator=locator,
                    headers=headers,
                    rows=data_rows,
                    metadata={"sheet": sheet_name, "sheet_index": sheet_number},
                )
                tables.append(table)
                blocks.append(table)
                locators.append(locator)
                reading_order.append(table.id or "")
        return DocumentArtifact(
            source_id=request.source_id,
            source_hash=digest,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            extractor="stdlib-xlsx",
            extractor_version=self.version,
            configuration={"adapter": "deterministic-baseline", **request.configuration},
            blocks=blocks,
            tables=tables,
            reading_order=reading_order,
            locators=locators,
            warnings=[] if tables else ["NO_WORKSHEET_VALUES"],
            quality="STRUCTURED_TABLE",
            quality_metrics={"sheets": len(tables), "tables": len(tables)},
        )
