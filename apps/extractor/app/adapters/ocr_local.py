"""Reading scanned pages and pictures on this machine.

Two engines do it, RapidOCR and the Tesseract CLI (``ocr_engines``), and what
comes after is the same for both: the reading order, the paragraphs with their
boxes, and what each page is worth. A page that cannot be read is said to be
so and keeps its place in the document; it never becomes invented text, nor
makes the rest of the file fail.
"""

from __future__ import annotations

import contextlib
import csv
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
from collections import defaultdict
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx
from PIL import Image, ImageFilter, ImageOps

from ..models import (
    ArtifactItem,
    BoundingBox,
    DocumentArtifact,
    PageArtifact,
    StructuralLocator,
)
from ..ports import (
    AdapterAvailability,
    CapabilityNotConfigured,
    CapabilityStatus,
    CostPolicy,
    DocumentExtractionRequest,
    DocumentIntelligenceError,
    DocumentIntelligencePort,
    PrivacyPolicy,
)
from .base import infer_media_type, sha256_path
from .ocr_engines import (
    RAPIDOCR,
    TESSERACT,
    OcrEngine,
    OcrLine,
    RapidOcrEngine,
    ocr_workers,
    rapidocr_available,
)
from .page_reading import (
    BLANK,
    DOUBTFUL,
    NOT_IN_WORDS,
    PARTIAL,
    PICTURE,
    READ,
    UNREADABLE,
    PageReading,
    place_on_page,
    read_page,
)
from .pdf_pages import page_ranges
from .reading_order import paragraphs_of
from .vision import configured_vision_describer


class _OcrWord(dict[str, Any]):
    pass


def _tool(name: str) -> str | None:
    return shutil.which(name)


def _render_page(path: Path, page: int, dpi: int, directory: Path) -> Image.Image:
    """One page as an image. A book of hundreds is never on disk at once."""

    executable = _tool("pdftoppm")
    if executable is None:
        raise CapabilityNotConfigured("Local PDF OCR requires pdftoppm (poppler-utils)")
    prefix = directory / f"page-{page}-{dpi}"
    process = subprocess.run(
        [executable, "-png", "-r", str(dpi), "-f", str(page), "-l", str(page),
         "-singlefile", str(path), str(prefix)],
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )
    rendered = prefix.with_suffix(".png")
    if process.returncode != 0 or not rendered.exists():
        raise DocumentIntelligenceError(
            f"PDF rasterization failed: {process.stderr.strip() or 'pdftoppm failed'}"
        )
    try:
        with Image.open(rendered) as image:
            return image.convert("RGB")
    finally:
        rendered.unlink(missing_ok=True)


# ISO 639-1 document language -> Tesseract model, with English kept for the
# identifiers, codes and loanwords that technical documents mix in.
_TESSERACT_LANGUAGES = {"es": "spa+eng", "en": "eng"}
_CONFIDENT_WORD = 60.0


def _installed_tesseract_languages() -> set[str]:
    executable = _tool("tesseract")
    if executable is None:
        return set()
    process = subprocess.run(
        [executable, "--list-langs"], capture_output=True, text=True, check=False, timeout=30
    )
    lines = (process.stdout or "").splitlines()
    return {line.strip() for line in lines[1:] if line.strip()}


def _ocr_language(configured: str | None, document_language: str | None) -> str | None:
    """The explicit OCR language, else the model for the document language when
    every model it needs is installed."""

    if configured:
        return configured
    wanted = _TESSERACT_LANGUAGES.get((document_language or "").lower())
    if not wanted:
        return None
    installed = _installed_tesseract_languages()
    return wanted if all(part in installed for part in wanted.split("+")) else None


def _layout_image(path: Path, directory: Path) -> Path:
    """A copy of the page for layout OCR: grey, full contrast, and without the
    thin dark rules (box borders, table lines, arrows) that make Tesseract
    discard the labels they enclose. Word boxes keep the page's coordinates."""

    target = directory / f"layout-{path.stem}.png"
    with Image.open(path) as image:
        grey = ImageOps.autocontrast(image.convert("L"))
        grey.filter(ImageFilter.MaxFilter(3)).save(target, format="PNG")
    return target


def _confident_words(words: list[_OcrWord]) -> int:
    return sum(
        1
        for word in words
        if float(word["confidence"]) >= _CONFIDENT_WORD
        and sum(character.isalnum() for character in str(word["text"])) >= 2
    )


def _tesseract_tsv(path: Path, *, language: str | None, psm: int) -> list[_OcrWord]:
    executable = _tool("tesseract")
    if executable is None:
        raise CapabilityNotConfigured("Local OCR requires the tesseract binary")
    command = [executable, str(path), "stdout", "--psm", str(psm), "tsv"]
    if language:
        command[3:3] = ["-l", language]
    process = subprocess.run(
        command,
        capture_output=True,
        text=True,
        check=False,
        timeout=180,
    )
    if process.returncode != 0:
        raise DocumentIntelligenceError(
            f"Tesseract OCR failed: {process.stderr.strip() or 'unknown error'}"
        )
    # Tesseract never quotes its columns: a quotation mark is a character it
    # read, and taking it as CSV quoting swallows the words that follow.
    reader = csv.DictReader(
        process.stdout.split("\n"), delimiter="\t", quoting=csv.QUOTE_NONE
    )
    words: list[_OcrWord] = []
    for row in reader:
        text = str(row.get("text", "") or "").strip()
        if not text:
            continue
        try:
            confidence = float(row.get("conf", "-1") or -1)
            left = int(row.get("left", "0") or 0)
            top = int(row.get("top", "0") or 0)
            width = int(row.get("width", "0") or 0)
            height = int(row.get("height", "0") or 0)
            block_num = int(row.get("block_num", "0") or 0)
            par_num = int(row.get("par_num", "0") or 0)
            line_num = int(row.get("line_num", "0") or 0)
            word_num = int(row.get("word_num", "0") or 0)
        except ValueError:
            continue
        if width <= 0 or height <= 0:
            continue
        words.append(
            _OcrWord(
                text=text,
                confidence=confidence,
                left=left,
                top=top,
                width=width,
                height=height,
                block_num=block_num,
                par_num=par_num,
                line_num=line_num,
                word_num=word_num,
            )
        )
    return words


class TesseractEngine:
    """The Tesseract CLI: a pass over the page as a block and another over its
    layout, and the one that reads more words with confidence stays."""

    name = TESSERACT
    version = "local-cli"
    read_from = 0.93

    def __init__(self, *, psm: int = 6, layout_pass: bool = True) -> None:
        self.psm = psm
        self.layout_pass = layout_pass

    def read(self, image: Image.Image, *, language: str | None) -> list[OcrLine]:
        with tempfile.TemporaryDirectory(prefix="akp-ocr-") as directory:
            page = Path(directory) / "page.png"
            image.save(page)
            words = _tesseract_tsv(page, language=language, psm=self.psm)
            if self.layout_pass:
                layout = _tesseract_tsv(
                    _layout_image(page, Path(directory)), language=language, psm=3
                )
                if _confident_words(layout) > _confident_words(words):
                    words = layout
        return _lines_of_words(words)

    def upside_down(self, image: Image.Image, lines: list[OcrLine]) -> bool:
        return False


def _lines_of_words(words: list[_OcrWord]) -> list[OcrLine]:
    grouped: dict[tuple[int, int, int], list[_OcrWord]] = defaultdict(list)
    for word in words:
        key = (int(word["block_num"]), int(word["par_num"]), int(word["line_num"]))
        grouped[key].append(word)
    lines: list[OcrLine] = []
    for _, members in sorted(grouped.items()):
        members.sort(key=lambda word: int(word["word_num"]))
        known = [float(word["confidence"]) for word in members if float(word["confidence"]) >= 0]
        lines.append(
            OcrLine(
                text=" ".join(str(word["text"]) for word in members),
                confidence=(sum(known) / len(known) if known else 0.0) / 100,
                left=min(int(word["left"]) for word in members),
                top=min(int(word["top"]) for word in members),
                right=max(int(word["left"]) + int(word["width"]) for word in members),
                bottom=max(int(word["top"]) + int(word["height"]) for word in members),
                words=tuple(dict(word) for word in members),
            )
        )
    return lines


DEFAULT_DPI = 200
#: A page read with doubts is looked at again, larger, before giving it up.
_SECOND_LOOK_DPI = 300
UNREADABLE_PAGE_TEXT = "Page that could not be read"


@dataclass(frozen=True)
class OcrSettings:
    language: str | None
    description_language: str | None
    psm: int
    layout_pass: bool
    dpi: int

    @classmethod
    def of(cls, request: DocumentExtractionRequest) -> OcrSettings:
        def whole(name: str, default: int, low: int, high: int) -> int:
            raw = request.configuration.get(name, default)
            try:
                value = int(raw)
            except (TypeError, ValueError) as error:
                raise DocumentIntelligenceError(f"{name} must be an integer") from error
            if value < low or value > high:
                raise DocumentIntelligenceError(f"{name} must be between {low} and {high}")
            return value

        spoken = request.configuration.get("language")
        described = str(spoken).strip() if spoken else None
        configured = request.configuration.get("ocr_language")
        return cls(
            language=_ocr_language(str(configured).strip() if configured else None, described),
            description_language=described,
            psm=whole("ocr_psm", 6, 0, 13),
            layout_pass=request.configuration.get("ocr_layout_pass", True) is not False,
            dpi=whole("ocr_pdf_dpi", DEFAULT_DPI, 72, 600),
        )


class _PagesDone:
    """The pages already read of a file, so that a long book whose reading was
    interrupted goes on where it was instead of starting again. The notes are
    deleted when the file is finished, and after two days in any case."""

    def __init__(self, source_hash: str, engine: OcrEngine, settings: OcrSettings) -> None:
        made_with = f"{engine.name}|{engine.version}|{settings}"
        root = Path(
            os.getenv("AKP_OCR_NOTES_DIR", "").strip()
            or Path(tempfile.gettempdir()) / "akp-ocr-pages"
        )
        key = hashlib.sha256(made_with.encode()).hexdigest()[:16]
        self.directory = root / f"{source_hash}-{key}"
        try:
            root.mkdir(parents=True, exist_ok=True, mode=0o700)
            for each in root.iterdir():
                if each.is_dir() and each.stat().st_mtime < time.time() - 2 * 86_400:
                    shutil.rmtree(each, ignore_errors=True)
            self.directory.mkdir(exist_ok=True, mode=0o700)
        except OSError:
            self.directory = Path()

    def get(self, page: int) -> PageReading | None:
        try:
            saved = json.loads((self.directory / f"{page}.json").read_text("utf-8"))
            saved["lines"] = tuple(
                OcrLine(**{**line, "words": tuple(line["words"])}) for line in saved["lines"]
            )
            return PageReading(**{**saved, "size": tuple(saved["size"])})
        except (OSError, ValueError, TypeError, KeyError):
            return None

    def keep(self, page: int, reading: PageReading) -> None:
        if self.directory == Path():
            return
        target = self.directory / f"{page}.json"
        try:
            partial = target.with_suffix(".part")
            partial.write_text(json.dumps(asdict(reading)), "utf-8")
            partial.replace(target)
        except OSError:
            pass

    def finish(self) -> None:
        if self.directory != Path():
            shutil.rmtree(self.directory, ignore_errors=True)


def _read_pdf_page(
    path: Path, page: int, engine: OcrEngine, settings: OcrSettings, directory: Path
) -> PageReading:
    try:
        image = _render_page(path, page, settings.dpi, directory)
    except (DocumentIntelligenceError, OSError, subprocess.TimeoutExpired):
        # One damaged page is one page lost, not the book.
        return PageReading(status=UNREADABLE, confidence=0.0, engine=engine.name)
    reading = read_page(image, engine, language=settings.language, dpi=settings.dpi)
    if reading.status in {DOUBTFUL, UNREADABLE} and settings.dpi < _SECOND_LOOK_DPI:
        with contextlib.suppress(DocumentIntelligenceError, OSError, subprocess.TimeoutExpired):
            larger = _render_page(path, page, _SECOND_LOOK_DPI, directory)
            again = read_page(larger, engine, language=settings.language, dpi=_SECOND_LOOK_DPI)
            if again.better_than(reading):
                return again
    return reading


def read_pdf_pages(
    path: Path, pages: Sequence[int], engine: OcrEngine, settings: OcrSettings, source_hash: str
) -> dict[int, PageReading]:
    """Read pages of a PDF, several at a time, each one rendered on its own."""

    done = _PagesDone(source_hash, engine, settings)
    with tempfile.TemporaryDirectory(prefix="akp-ocr-") as directory:

        def one(page: int) -> PageReading:
            known = done.get(page)
            if known is None:
                known = _read_pdf_page(path, page, engine, settings, Path(directory))
                done.keep(page, known)
            return known

        with ThreadPoolExecutor(min(ocr_workers(), max(1, len(pages)))) as readers:
            readings = dict(zip(pages, readers.map(one, pages), strict=True))
    done.finish()
    return readings


def page_items(
    reading: PageReading, *, source_hash: str, source_ref: str, page: int
) -> list[ArtifactItem]:
    """The paragraphs of a page as it is read, each with the boxes of its lines."""

    items: list[ArtifactItem] = []
    for index, (text, lines) in enumerate(paragraphs_of(reading.lines), start=1):
        left, top = min(line.left for line in lines), min(line.top for line in lines)
        region = BoundingBox(
            x=max(0.0, left),
            y=max(0.0, top),
            width=max(1.0, max(line.right for line in lines) - left),
            height=max(1.0, max(line.bottom for line in lines) - top),
            unit="pixel",
        )
        boxes = [place_on_page(line, reading) for line in lines]
        letters = sum(len(line.text) for line in lines) or 1
        items.append(
            ArtifactItem(
                id=f"ocr-p{page}-l{index}",
                kind="paragraph",
                text=text,
                locator=StructuralLocator(
                    kind="paragraph",
                    source_hash=source_hash,
                    path=source_ref,
                    page=page,
                    index=index,
                    region=region,
                    page_boxes=[box for box in boxes if box is not None],
                ),
                metadata={
                    "provider": reading.engine,
                    "confidence": round(
                        100 * sum(line.confidence * len(line.text) for line in lines) / letters, 1
                    ),
                    **(
                        {"words": [word for line in lines for word in line.words]}
                        if any(line.words for line in lines)
                        else {}
                    ),
                },
            )
        )
    return items


def unreadable_page_item(
    reading: PageReading, *, source_hash: str, source_ref: str, page: int
) -> ArtifactItem:
    """What stands for a page whose content is not in words, so that it can be
    found by what it shows, opened and cited. It claims nothing about it."""

    return ArtifactItem(
        id=f"ocr-p{page}-image",
        kind="figure",
        text=UNREADABLE_PAGE_TEXT if reading.status == UNREADABLE else None,
        locator=StructuralLocator(
            kind="figure", source_hash=source_hash, path=source_ref, page=page
        ),
        metadata={"page_status": reading.status, "provider": reading.engine},
    )


def reading_warnings(readings: dict[int, PageReading], pages: int) -> list[str]:
    """What whoever reviews has to know, with the pages it is about, of a
    source of so many pages."""

    found = {
        status: [page for page, reading in sorted(readings.items()) if reading.status == status]
        for status in (UNREADABLE, DOUBTFUL, PARTIAL, PICTURE)
    }
    warnings = [
        f"{code}:{page_ranges(found[status])}"
        for status, code in (
            (UNREADABLE, "PAGES_UNREADABLE"),
            (DOUBTFUL, "PAGES_READ_WITH_DOUBTS"),
            (PARTIAL, "PAGES_WITH_MORE_THAN_TEXT"),
            (PICTURE, "PAGES_WITHOUT_WORDS"),
        )
        if found[status]
    ]
    # The pages say which ones; this is about the source as a whole, and one
    # difficult page of a long book is no reason to doubt the rest.
    if (len(found[DOUBTFUL]) + len(found[UNREADABLE])) * 5 >= max(1, pages):
        warnings.append("OCR_LOW_CONFIDENCE_WORDS_PRESENT")
    return warnings


def reading_metrics(readings: dict[int, PageReading]) -> dict[str, float | int | str | bool]:
    with_text = [each for each in readings.values() if each.lines]
    return {
        "pages_by_ocr": len(readings),
        **{
            f"pages_{status.lower()}": sum(
                each.status == status for each in readings.values()
            )
            for status in (READ, PARTIAL, DOUBTFUL, UNREADABLE, PICTURE, BLANK)
        },
        "ocr_lines": sum(len(each.lines) for each in with_text),
        "ocr_words": sum(len(line.text.split()) for each in with_text for line in each.lines),
        "average_confidence": round(
            100 * sum(each.confidence for each in with_text) / len(with_text), 1
        )
        if with_text
        else 0.0,
    }


class LocalOcrAdapter(DocumentIntelligencePort):
    """A scan or a picture, read whole by one local engine."""

    engine_name = RAPIDOCR
    name = "rapidocr"
    version = "1.0"

    def _available(self) -> bool:
        return rapidocr_available()

    def _missing(self) -> str:
        return "PACKAGE_NOT_INSTALLED:rapidocr"

    def engine(self, settings: OcrSettings) -> OcrEngine:
        return _rapidocr()

    def availability(self) -> AdapterAvailability:
        available = self._available()
        return AdapterAvailability(
            adapter=self.name,
            version=self.version,
            status=(
                CapabilityStatus.CONFIGURED
                if available
                else CapabilityStatus.CAPABILITY_NOT_CONFIGURED
            ),
            reason=f"LOCAL_{self.engine_name.upper()}_AVAILABLE" if available else self._missing(),
            media=["application/pdf", "image/png", "image/jpeg", "image/webp", "image/tiff"],
            complexities=["scanned", "ocr", "image", "unknown"],
            locators=available,
            structured_output=available,
            local=True,
            provider=self.engine_name,
            benchmark_required=False,
            ocr=True,
            visual_captioning=available and configured_vision_describer() is not None,
        )

    def describe_pages(
        self,
        request: DocumentExtractionRequest,
        readings: dict[int, PageReading],
        settings: OcrSettings,
        *,
        source_hash: str,
        source_ref: str,
    ) -> tuple[dict[int, ArtifactItem], list[str], str | None]:
        """What a vision model says of the pages, when an administrator chose
        one: first of those whose content is not in words."""

        describer = configured_vision_describer()
        if describer is None or (
            # A remote provider may not see this source, or may charge for it.
            describer.mode == "remote"
            and (
                request.privacy_policy == PrivacyPolicy.LOCAL_ONLY
                or request.cost_policy == CostPolicy.NO_PAID
            )
        ):
            return {}, [], None
        pdf = _is_pdf(request)
        wanted = sorted(
            (page for page, each in readings.items() if not pdf or each.status != BLANK),
            key=lambda page: (readings[page].status not in NOT_IN_WORDS, page),
        )[: describer.max_images]
        described: dict[int, ArtifactItem] = {}
        failed = False
        with tempfile.TemporaryDirectory(prefix="akp-vision-") as directory:
            for page in wanted:
                try:
                    if pdf:
                        shown = Path(directory) / f"{page}.png"
                        _render_page(
                            request.source_path, page, settings.dpi, Path(directory)
                        ).save(shown)
                    else:
                        shown = request.source_path
                    text = describer.describe(
                        shown,
                        language=settings.description_language,
                        recognised_text=" ".join(line.text for line in readings[page].lines),
                    )
                except (httpx.HTTPError, OSError, ValueError, DocumentIntelligenceError):
                    # A description enriches OCR; its absence never fails it.
                    failed = True
                else:
                    described[page] = describer.item(
                        text, source_hash=source_hash, source_ref=source_ref, page=page
                    )
        warnings = ["VISION_DESCRIPTION_FAILED"] if failed else []
        if described and describer.mode == "remote":
            warnings.append("REMOTE_VISION_PROVIDER_USED")
        return described, warnings, describer.model if described else None

    def read(
        self, request: DocumentExtractionRequest, settings: OcrSettings, source_hash: str
    ) -> dict[int, PageReading]:
        engine = self.engine(settings)
        if not _is_pdf(request):
            with Image.open(request.source_path) as image:
                upright = ImageOps.exif_transpose(image) or image
                return {1: read_page(upright.convert("RGB"), engine, language=settings.language)}
        count = _pdf_pages(request.source_path)
        return read_pdf_pages(
            request.source_path, range(1, count + 1), engine, settings, source_hash
        )

    def extract(self, request: DocumentExtractionRequest) -> DocumentArtifact:
        if not self._available():
            raise CapabilityNotConfigured(f"{self.engine_name} OCR is not installed")
        source_hash = sha256_path(request.source_path)
        source_ref = request.source_uri or request.source_id
        settings = OcrSettings.of(request)
        readings = self.read(request, settings, source_hash)
        described, vision_warnings, vision_model = self.describe_pages(
            request, readings, settings, source_hash=source_hash, source_ref=source_ref
        )
        pages: list[PageArtifact] = []
        paragraphs: list[ArtifactItem] = []
        figures: list[ArtifactItem] = []
        ordered: list[ArtifactItem] = []
        for number, reading in sorted(readings.items()):
            pages.append(ocr_page(number, reading, source_hash=source_hash, source_ref=source_ref))
            items = page_items(
                reading, source_hash=source_hash, source_ref=source_ref, page=number
            )
            paragraphs.extend(items)
            ordered.extend(items)
            if number in described:
                figures.append(described[number])
                ordered.append(described[number])
            elif _is_pdf(request) and reading.status in NOT_IN_WORDS:
                shown = unreadable_page_item(
                    reading, source_hash=source_hash, source_ref=source_ref, page=number
                )
                figures.append(shown)
                ordered.append(shown)

        warnings = [
            *([] if paragraphs else ["OCR_NO_TEXT_DETECTED"]),
            *vision_warnings,
            *reading_warnings(readings, len(readings)),
        ]
        source_locator = StructuralLocator(kind="source", source_hash=source_hash, path=source_ref)
        return DocumentArtifact(
            source_id=request.source_id,
            source_hash=source_hash,
            media_type=infer_media_type(request.source_path, request.media_type),
            extractor=self.name,
            extractor_version=self.version,
            configuration={
                "provider": self.engine_name,
                "ocr_executed": True,
                "ocr_engine_version": self.engine(settings).version,
                "ocr_language": settings.language,
                "ocr_psm": settings.psm,
                "ocr_layout_pass": settings.layout_pass,
                "ocr_pdf_dpi": settings.dpi,
                "visual_captioning": bool(described),
                **({"vision_model": vision_model} if vision_model else {}),
                **request.configuration,
            },
            pages=pages,
            blocks=list(ordered),
            paragraphs=paragraphs,
            figures=figures,
            bounding_boxes=[item.locator.region for item in paragraphs if item.locator.region],
            reading_order=[item.id for item in ordered if item.id],
            locators=[
                source_locator,
                *[page.locator for page in pages],
                *[item.locator for item in ordered],
            ],
            warnings=warnings,
            quality="OCR_EXECUTED",
            quality_metrics={
                "pages": len(pages),
                **reading_metrics(readings),
                "generated_descriptions": len(described),
            },
        )


class TesseractOcrAdapter(LocalOcrAdapter):
    """The same with the Tesseract CLI."""

    engine_name = TESSERACT
    name = "tesseract-ocr"
    version = "local-cli-2"

    def _available(self) -> bool:
        return _tool("tesseract") is not None

    def _missing(self) -> str:
        return "BINARY_NOT_INSTALLED:tesseract"

    def engine(self, settings: OcrSettings) -> OcrEngine:
        return TesseractEngine(psm=settings.psm, layout_pass=settings.layout_pass)


@lru_cache(maxsize=1)
def _rapidocr() -> RapidOcrEngine:
    return RapidOcrEngine()


def _is_pdf(request: DocumentExtractionRequest) -> bool:
    media = infer_media_type(request.source_path, request.media_type)
    return media == "application/pdf" or request.source_path.suffix.lower() == ".pdf"


def _pdf_pages(path: Path) -> int:
    from pypdf import PdfReader

    try:
        count = len(PdfReader(str(path)).pages)
    except Exception as error:
        raise DocumentIntelligenceError("PDF rasterization failed: unreadable file") from error
    if not count:
        raise DocumentIntelligenceError("PDF rasterization produced no pages")
    return count


def ocr_page(
    number: int, reading: PageReading, *, source_hash: str, source_ref: str
) -> PageArtifact:
    return PageArtifact(
        id=f"ocr-page-{number}",
        page=number,
        locator=StructuralLocator(
            kind="page", source_hash=source_hash, path=source_ref, page=number
        ),
        metadata={
            "provider": reading.engine,
            "status": reading.status,
            "confidence": round(100 * reading.confidence, 1),
            "image_width": reading.size[0],
            "image_height": reading.size[1],
            "dpi": reading.dpi,
            **({"turned": reading.turned} if reading.turned else {}),
        },
    )
