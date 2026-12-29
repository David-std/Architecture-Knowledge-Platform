"""What a page is worth, in which order it is read and which pages are looked
at as an image. The engines are replaced where the rule is what is tested."""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any

import pytest
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

from app.adapters import ocr_local, pdf_by_page
from app.adapters.ocr_engines import OcrLine, RapidOcrEngine, rapidocr_available
from app.adapters.ocr_local import UNREADABLE_PAGE_TEXT, LocalOcrAdapter
from app.adapters.page_reading import (
    BLANK,
    DOUBTFUL,
    PARTIAL,
    PICTURE,
    READ,
    UNREADABLE,
    PageReading,
    judge,
    place_on_page,
    read_page,
)
from app.adapters.pdf_pages import (
    BROKEN_TEXT_LAYER,
    NO_TEXT_LAYER,
    TEXT,
    broken_text,
    page_plans,
    page_ranges,
)
from app.adapters.reading_order import paragraphs_of
from app.ports import DocumentExtractionRequest
from app.registry import build_default_registry, pdf_complexity

needs_engine = pytest.mark.skipif(not rapidocr_available(), reason="rapidocr is not installed")


def _font(size: int) -> Any:
    for candidate in (
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/dejavu/DejaVuSans.ttf"),
        Path("C:/Windows/Fonts/arial.ttf"),
    ):
        if candidate.exists():
            return ImageFont.truetype(str(candidate), size=size)
    return ImageFont.load_default(size)


def _page(*lines: str, size: int = 34) -> Image.Image:
    image = Image.new("RGB", (1240, 900), "white")
    draw = ImageDraw.Draw(image)
    for index, line in enumerate(lines):
        draw.text((90, 90 + index * 60), line, fill="black", font=_font(size))
    return image


def _line(
    text: str, left: float, top: float, width: float = 300, score: float = 0.99, height: float = 20
) -> OcrLine:
    return OcrLine(text, score, left, top, left + width, top + height)


def _pdf(path: Path, pages: list[Image.Image | str]) -> Path:
    """A PDF whose pages are pictures or have a text of their own."""

    from pypdf import PdfReader, PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    for each in pages:
        if isinstance(each, Image.Image):
            buffer = io.BytesIO()
            each.save(buffer, format="PDF", resolution=150)
            writer.add_page(PdfReader(buffer).pages[0])
            continue
        page = writer.add_blank_page(width=595, height=842)
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 60 760 Td ({each}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    with path.open("wb") as target:
        writer.write(target)
    return path


def _request(path: Path, media: str = "application/pdf", **options: Any) -> DocumentExtractionRequest:
    return DocumentExtractionRequest(
        source_path=path,
        source_id="fixture:source",
        source_uri="fixture://source",
        media_type=media,
        configuration=options,
    )


class _Scripted:
    """An engine that says of each page what the test decides."""

    name = "scripted"
    version = "1"

    def __init__(self, *readings: list[OcrLine]) -> None:
        self.readings = list(readings)
        self.calls = 0

    def read(self, image: Image.Image, *, language: str | None) -> list[OcrLine]:
        self.calls += 1
        return self.readings[min(self.calls, len(self.readings)) - 1]

    def upside_down(self, image: Image.Image, lines: list[OcrLine]) -> bool:
        return False


def _scripted(monkeypatch: pytest.MonkeyPatch, engine: Any) -> None:
    monkeypatch.setattr(ocr_local, "_rapidocr", lambda: engine)
    monkeypatch.setattr(ocr_local, "rapidocr_available", lambda: True)
    monkeypatch.setenv("AKP_OCR_WORKERS", "1")


@pytest.mark.parametrize(
    ("scores", "expected"),
    [
        ([0.99, 0.98], READ),
        ([0.9, 0.86], DOUBTFUL),
        ([0.6, 0.55], UNREADABLE),
        # Read well what little was read, and most of the page was not.
        ([0.97, 0.3, 0.2, 0.1], UNREADABLE),
        # The line that was left out was writing too.
        ([0.99, 0.99, 0.99, 0.4], DOUBTFUL),
    ],
)
def test_a_page_is_worth_what_was_read_of_it(scores: list[float], expected: str) -> None:
    lines = [_line("a line of the page", 90, 40 * n, score=s) for n, s in enumerate(scores)]
    status, _, kept = judge(lines, Image.new("RGB", (1240, 900), "white"))
    assert status == expected
    assert bool(kept) is (expected in {READ, DOUBTFUL})


def test_a_drawing_and_an_empty_page_are_not_a_text_badly_read() -> None:
    drawing = Image.new("RGB", (800, 800), "white")
    ImageDraw.Draw(drawing).ellipse((100, 100, 700, 700), outline="black", width=12)
    assert judge([], drawing)[0] == PICTURE
    assert judge([_line("x", 10, 10, score=0.4)], drawing)[0] == PICTURE
    assert judge([], Image.new("RGB", (800, 800), (240, 236, 225)))[0] == BLANK


def _half(page: Image.Image, spoiled: Image.Image) -> Image.Image:
    result = page.copy()
    middle = page.height // 2
    result.paste(spoiled.crop((0, middle, page.width, page.height)), (0, middle))
    return result


@pytest.mark.parametrize("paper", ["light", "dark"])
def test_what_is_seen_and_was_not_read_is_said(paper: str) -> None:
    said = [f"Sentence number {n} of a page that is read" for n in range(12)]
    page = _page(*said)
    lines = [_line(text, 90, 92 + 60 * n, width=760, score=0.995) for n, text in enumerate(said)]
    upper = [line for line in lines if line.bottom < page.height / 2]
    drawing = _page(*said[:4])
    ImageDraw.Draw(drawing).ellipse((200, 420, 700, 800), outline="black", width=14)

    def status(found: list[OcrLine], image: Image.Image) -> str:
        shown = image if paper == "light" else ImageOps.invert(image)
        return judge(found, shown)[0]

    assert status(lines, page) == READ
    # Half of it is out of focus, and the engine only says what it could read.
    blurred = _half(page, page.filter(ImageFilter.GaussianBlur(9)))
    assert status(upper, blurred) == PARTIAL
    assert status(lines[:4], drawing) == PARTIAL
    # A rule under a title and the shadow at the edge of a scan are neither.
    marked = page.copy()
    ImageDraw.Draw(marked).line((90, 850, 1100, 850), fill="black", width=3)
    ImageDraw.Draw(marked).rectangle((0, 0, 30, 900), fill="black")
    assert status(lines, marked) == READ


def test_writing_lost_in_the_grain_is_not_an_empty_page() -> None:
    written = _page(*[f"Sentence number {n} that nobody can read now" for n in range(12)])
    grain = Image.effect_noise(written.size, 120)
    empty = Image.new("L", written.size, 235)
    assert judge([], ImageChops.add(empty, grain, 1, -128))[0] == BLANK
    lost = written.convert("L").filter(ImageFilter.GaussianBlur(8))
    assert judge([], ImageChops.add(lost, grain, 1, -128))[0] == PICTURE


def test_columns_are_read_one_after_the_other() -> None:
    left = [_line(f"left column sentence number {n} goes on", 50, 100 + 26 * n) for n in range(6)]
    right = [_line(f"right column sentence number {n} goes on", 420, 100 + 26 * n) for n in range(6)]
    mixed = [line for pair in zip(left, right, strict=True) for line in pair]
    title = OcrLine("A title across both columns", 0.99, 50, 40, 720, 66)
    said = " ".join(text for text, _ in paragraphs_of([title, *mixed]))
    assert said.index("A title") < said.index("left column sentence number 0")
    assert said.index("left column sentence number 5") < said.index("right column sentence number 0")


def test_the_columns_of_a_page_that_leans_are_told_apart() -> None:
    lean = 0.05
    lines = [
        OcrLine(f"{side} column sentence number {n} goes on", 0.99, left, top, left + 300, top + 35, lean)
        for n in range(30)
        for side, start in (("left", 100), ("right", 440))
        for left, top in [(start - lean * 26 * n, 100 + 26 * n + lean * start)]
    ]
    said = " ".join(text for text, _ in paragraphs_of(lines))
    assert said.index("left column sentence number 29") < said.index("right column sentence number 0")


def test_a_table_is_read_by_rows() -> None:
    cells = [
        _line(text, 50 + 220 * column, 100 + 60 * row, width=120)
        for row, values in enumerate([("Plan", "Price"), ("Basic", "S/ 40"), ("Total", "S/ 95")])
        for column, text in enumerate(values)
    ]
    assert [text for text, _ in paragraphs_of(cells)] == [
        "Plan | Price",
        "Basic | S/ 40",
        "Total | S/ 95",
    ]


def test_a_word_cut_by_the_margin_is_put_together() -> None:
    lines = [_line("the page holds a para-", 50, 100), _line("graph of two lines", 50, 124)]
    assert paragraphs_of(lines)[0][0] == "the page holds a paragraph of two lines"


@pytest.mark.parametrize("turned", [90, 180, 270])
def test_a_line_keeps_its_place_on_a_page_that_was_turned(turned: int) -> None:
    page = Image.new("L", (400, 200), 255)
    ImageDraw.Draw(page).rectangle((40, 20, 100, 30), fill=0)
    box = page.rotate(turned, expand=True).point(lambda v: 255 - v).getbbox()
    assert box
    upright = page.rotate(turned, expand=True)
    place = place_on_page(
        OcrLine("x", 1, *(float(v) for v in box)),
        PageReading(READ, 1, size=upright.size, turned=turned),
    )
    assert place is not None
    assert place.x == pytest.approx(0.1, abs=0.01)
    assert place.y == pytest.approx(0.1, abs=0.01)
    assert place.width == pytest.approx(0.15, abs=0.01)


def test_a_layer_with_letters_of_another_alphabet_is_broken() -> None:
    good = "The aggregate keeps its invariants and publishes an event when it changes state"
    assert not broken_text(good)
    assert not broken_text("\uf0b7 First point of the list\n\uf0b7 Second point\n" + good)
    assert broken_text(good.replace("e", "\uf065"))
    assert broken_text(" ".join(["Wkh", "djjuhjdwh", "nhhsv", "lwv", "lqyduldqwv"] * 6))
    assert page_ranges([7, 1, 2, 3, 3]) == "1-3,7"


def test_a_cover_does_not_send_a_digital_book_to_ocr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = _Scripted([_line("COVER TITLE", 90, 90)])
    _scripted(monkeypatch, engine)
    exact = "The exact words of page {} are 1,234.56 and not another figure"
    book = _pdf(tmp_path / "book.pdf", [_page("COVER TITLE"), *(exact.format(n) for n in range(2, 6))])
    assert [plan.reason for plan in page_plans(book)] == [NO_TEXT_LAYER, *[TEXT] * 4]
    assert pdf_complexity(book) == "mixed"

    routed = build_default_registry().extract(_request(book))

    assert routed.decision.selected_adapter == "pdf-by-page"
    assert routed.decision.ocr_required
    assert engine.calls == 1
    text = routed.artifact.text_content()
    assert "COVER TITLE" in text
    assert exact.format(5) in text
    assert routed.artifact.quality_metrics["pages"] == 5
    assert routed.artifact.quality_metrics["pages_by_ocr"] == 1
    assert [page.page for page in routed.artifact.pages] == [1, 2, 3, 4, 5]


def test_a_page_after_the_two_hundredth_is_seen_too(tmp_path: Path) -> None:
    book = _pdf(tmp_path / "long.pdf", ["A page with its own words, all of them exact"] * 205 + [_page("x")])
    assert pdf_complexity(book) == "mixed"


def test_a_page_nobody_can_read_keeps_its_place_and_invents_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    good = [_line("the first page is read", 90, 90)]
    guess = [_line("xq lorr vna wiib", 90, 90, score=0.55), _line("oo rn iil", 90, 130, score=0.2)]
    # The unreadable page is looked at twice: once more, larger.
    _scripted(monkeypatch, _Scripted(good, guess, guess, good))
    scan = _pdf(tmp_path / "scan.pdf", [_page("one"), _page("two"), _page("three")])

    artifact = build_default_registry().extract(_request(scan)).artifact

    assert artifact.extractor == "rapidocr"
    assert "xq lorr" not in artifact.text_content()
    [figure] = artifact.figures
    assert (figure.locator.page, figure.text) == (2, UNREADABLE_PAGE_TEXT)
    assert artifact.pages[1].metadata["status"] == UNREADABLE
    assert "PAGES_UNREADABLE:2" in artifact.warnings
    assert artifact.quality_metrics["pages_unreadable"] == 1
    assert [block.locator.page for block in artifact.blocks] == [1, 2, 3]


def test_one_damaged_page_does_not_lose_the_book(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _scripted(monkeypatch, _Scripted([_line("this page is read", 90, 90, height=160)]))
    render = ocr_local._render_page

    def damaged(path: Path, page: int, dpi: int, directory: Path) -> Image.Image:
        if page == 2:
            raise ocr_local.DocumentIntelligenceError("PDF rasterization failed: page 2")
        return render(path, page, dpi, directory)

    monkeypatch.setattr(ocr_local, "_render_page", damaged)
    scan = _pdf(tmp_path / "scan.pdf", [_page("one"), _page("two"), _page("three")])
    artifact = LocalOcrAdapter().extract(_request(scan))
    assert [page.metadata["status"] for page in artifact.pages] == [READ, UNREADABLE, READ]


def test_a_long_reading_goes_on_where_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AKP_OCR_NOTES_DIR", str(tmp_path / "notes"))
    scan = _pdf(tmp_path / "scan.pdf", [_page("one"), _page("two"), _page("three")])

    class Stops(_Scripted):
        def read(self, image: Image.Image, *, language: str | None) -> list[OcrLine]:
            if self.calls == 2:
                raise RuntimeError("the machine was switched off")
            return super().read(image, language=language)

    first = Stops([_line("this page is read", 90, 90, height=160)])
    _scripted(monkeypatch, first)
    with pytest.raises(RuntimeError):
        LocalOcrAdapter().extract(_request(scan))

    second = _Scripted([_line("this page is read", 90, 90, height=160)])
    _scripted(monkeypatch, second)
    artifact = LocalOcrAdapter().extract(_request(scan))
    assert second.calls == 1
    assert artifact.quality_metrics["pages_read"] == 3
    # Nothing of the document stays behind once it is finished.
    assert list((tmp_path / "notes").iterdir()) == []


def test_a_poor_reading_never_replaces_a_layer_that_only_looks_odd(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    guess = [_line("xq lorr vna wiib", 90, 90, score=0.55)]
    _scripted(monkeypatch, _Scripted(guess))
    odd = "Wkh djjuhjdwh nhhsv lwv lqyduldqwv dqg sxeolvkhv hyhqwv zkhq fkdqjhv " * 4
    book = _pdf(tmp_path / "odd.pdf", ["A page with its own words, all of them exact", odd])
    assert page_plans(book)[1].reason == BROKEN_TEXT_LAYER
    artifact = build_default_registry().extract(_request(book)).artifact
    assert artifact.extractor == pdf_by_page.PdfByPageAdapter.name
    assert "djjuhjdwh" in artifact.text_content()


@needs_engine
def test_the_engine_reads_accents_figures_and_turned_pages() -> None:
    said = ("El precio del plan básico es S/ 1,249.90 al año", "Message queue: 35 ms, 98.7 %")
    engine = RapidOcrEngine()
    for turned in (0, 90, 180):
        reading = read_page(_page(*said).rotate(turned, expand=True), engine, language=None)
        text = " ".join(text for text, _ in paragraphs_of(reading.lines))
        assert reading.status == READ
        assert "básico" in text and "1,249.90" in text and "98.7" in text
        assert text.index("precio") < text.index("queue")


def test_a_missing_space_is_found_in_the_image_and_a_figure_is_not_cut() -> None:
    numpy = pytest.importorskip("numpy")
    from app.adapters.word_spaces import ReadLine, with_spaces

    drawn = [
        "con el plan de la casa y el mar",
        "por la puerta sale quien llega tarde",
        "en su mesa queda el libro de notas",
        "para que nadie lo pierda se guarda",
        "el precio de hoy es 1,249.90 de lo que se ve",
    ]
    joined = [
        "conel plan de la casa y el mar",
        "porla puerta sale quien llega tarde",
        "ensu mesa queda el libro de notas",
        "paraque nadie lo pierda se guarda",
        "el precio de hoy es 1,249.90 de lo que se ve",
    ]
    image = Image.new("L", (1100, 400), 255)
    draw, font = ImageDraw.Draw(image), _font(30)

    def lines(texts: list[str]) -> list[ReadLine]:
        found = []
        for row, (text, real) in enumerate(zip(texts, drawn, strict=True)):
            middles = [
                20 + draw.textlength(real[:index], font=font) + draw.textlength(letter, font=font) / 2
                for index, letter in enumerate(real)
                if letter != " "
            ]
            top = 20 + 70 * row
            width = draw.textlength(real, font=font)
            draw.text((20, top), real, fill=0, font=font)
            found.append(ReadLine(text, 20, top, 20 + width, top + 38, 0.0, tuple(middles)))
        return found

    read = lines(joined)
    assert with_spaces(numpy.asarray(image), read) == drawn
    # A page read well is left as it was: one odd gap alone proves nothing.
    almost = [joined[0], *drawn[1:]]
    assert with_spaces(numpy.asarray(image), lines(almost)) == almost


@needs_engine
def test_the_engine_does_not_claim_what_it_cannot_read() -> None:
    page = _page(*["El agregado guarda sus reglas y publica un evento"] * 10, size=24)
    tiny = page.resize((page.width // 7, page.height // 7)).filter(ImageFilter.GaussianBlur(1))
    reading = read_page(tiny.resize(page.size), RapidOcrEngine(), language=None)
    assert reading.status in {UNREADABLE, PICTURE}
    assert reading.lines == ()
