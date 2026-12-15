#!/usr/bin/env python3
"""Generate the raw files of the multimodal ingestion pack.

Reads ``evals/generic/multimodal-ingestion/pack.json`` and writes one real file
per document (PDF with a text layer, scanned PDF without one, DOCX, PPTX,
XLSX, HTML, PNG figures, a PDF whose only content is a raster drawing, and
Markdown) into an output directory, plus ``manifest.json`` with each file's
SHA-256. The files are inputs for the product's own ingestion; nothing here
extracts or indexes them.

Requires Pillow, python-docx, python-pptx, openpyxl and PyMuPDF. Byte output
can vary between library versions, so each run records its own hashes.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import io
import json
import random
from pathlib import Path
from typing import Any

import openpyxl
import pymupdf
from docx import Document
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pptx import Presentation
from pptx.util import Inches, Pt

ROOT = Path(__file__).resolve().parents[2]
PACK = ROOT / "evals" / "generic" / "multimodal-ingestion" / "pack.json"


def font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for name in ("DejaVuSans.ttf", "arial.ttf", "Arial.ttf", "LiberationSans-Regular.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size)


def text_pdf(target: Path, pages: list[list[str]], language: str = "es") -> None:
    document = pymupdf.open()
    for number, lines in enumerate(pages, start=1):
        page = document.new_page(width=595, height=842)
        heading, *body = lines
        page.insert_text((72, 96), heading, fontsize=20, fontname="helv")
        overflow = page.insert_textbox(
            pymupdf.Rect(72, 130, 523, 760), "\n\n".join(body), fontsize=12, fontname="helv"
        )
        if overflow < 0:
            raise ValueError(f"{target.name}: page {number} text does not fit")
        footer = "Page {} of {}" if language == "en" else "Página {} de {}"
        page.insert_text((72, 800), footer.format(number, len(pages)), fontsize=9)
    document.save(target, deflate=True, garbage=4)


def raster_page(lines: list[str], seed: int) -> Image.Image:
    """A page as a phone photo or scan would capture it: no text layer."""
    image = Image.new("L", (1240, 1754), 250)
    draw = ImageDraw.Draw(image)
    y = 200
    for index, line in enumerate(lines):
        draw.text((140, y), line, fill=20, font=font(64 if index == 0 else 44))
        y += 140 if index == 0 else 90
    rng = random.Random(seed)
    pixels = image.load()
    for _ in range(9000):
        x, yy = rng.randrange(image.width), rng.randrange(image.height)
        pixels[x, yy] = rng.choice((90, 160, 200))
    return image.rotate(0.6, fillcolor=250).filter(ImageFilter.GaussianBlur(0.6))


def image_pdf(target: Path, images: list[Image.Image], footer: str | None = None) -> None:
    document = pymupdf.open()
    for image in images:
        page = document.new_page(width=595, height=842)
        buffer = io.BytesIO()
        image.convert("RGB").save(buffer, format="PNG")
        page.insert_image(pymupdf.Rect(0, 0, 595, 842), stream=buffer.getvalue())
        if footer:
            page.insert_text((72, 820), footer, fontsize=9)
    document.save(target, deflate=True, garbage=4)


def router_figure() -> Image.Image:
    image = Image.new("RGB", (1400, 900), "white")
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((420, 260, 1000, 640), radius=30, outline="black", width=6)
    draw.text((560, 420), "ROUTER", fill="black", font=font(56))
    # Fibre port on the left side, drawn as a port with an arrow pointing to it.
    draw.rectangle((420 - 14, 420, 420 + 14, 480), fill="black")
    draw.line((130, 450, 390, 450), fill="black", width=8)
    draw.polygon([(390, 430), (420, 450), (390, 470)], fill="black")
    draw.text((60, 360), "FIBRA (ONT)", fill="black", font=font(40))
    # Rear ports along the bottom edge.
    for index in range(4):
        x = 520 + index * 90
        draw.rectangle((x, 626, x + 50, 654), fill="black")
    draw.text((560, 680), "LAN 1-4", fill="black", font=font(36))
    draw.ellipse((900, 620, 950, 670), outline="black", width=6)
    draw.text((870, 690), "POWER", fill="black", font=font(32))
    draw.text((60, 820), "Figura 3. Vista del router", fill="black", font=font(30))
    return image


def warning_light_figure() -> Image.Image:
    image = Image.new("RGB", (1200, 700), (20, 20, 20))
    draw = ImageDraw.Draw(image)
    orange = (255, 150, 0)
    # A horseshoe: an open arc with a flat bottom and an exclamation mark inside.
    draw.arc((120, 140, 520, 540), start=150, end=390, fill=orange, width=34)
    draw.line((150, 520, 230, 520), fill=orange, width=34)
    draw.line((410, 520, 490, 520), fill=orange, width=34)
    draw.rectangle((305, 240, 335, 410), fill=orange)
    draw.ellipse((300, 440, 340, 480), fill=orange)
    draw.text((620, 300), "Testigo de presión", fill="white", font=font(44))
    draw.text((620, 360), "de neumáticos", fill="white", font=font(44))
    return image


def assembly_figure() -> Image.Image:
    image = Image.new("L", (1240, 1754), 255)
    draw = ImageDraw.Draw(image)
    draw.rectangle((300, 300, 900, 1300), outline=0, width=8)
    draw.rectangle((330, 330, 870, 1270), outline=0, width=4)
    for y in (500, 1100):
        draw.line((900, y, 1040, y), fill=0, width=6)
        draw.ellipse((1040, y - 22, 1084, y + 22), outline=0, width=6)
    draw.text((960, 560), "M4 x 12", fill=0, font=font(48))
    draw.text((960, 1160), "M4 x 12", fill=0, font=font(48))
    draw.text((300, 1400), "Paso 7: puerta", fill=0, font=font(56))
    return image


def drawing_figure(drawing: dict[str, Any]) -> Image.Image:
    """A figure declared in the pack as a list of simple shapes."""
    image = Image.new(
        "RGB", (drawing["width"], drawing["height"]), drawing.get("background", "#ffffff")
    )
    draw = ImageDraw.Draw(image)
    for shape in drawing["shapes"]:
        kind, points = shape["kind"], shape["points"]
        fill, outline = shape.get("fill"), shape.get("outline")
        width = shape.get("width", 4)
        if kind == "text":
            draw.text(points, shape["text"], fill=fill or "#000000", font=font(shape.get("size", 36)))
        elif kind == "line":
            draw.line(points, fill=fill or outline or "#000000", width=width)
        elif kind == "polygon":
            draw.polygon(points, fill=fill, outline=outline)
        elif kind == "arc":
            draw.arc(
                points, shape.get("start", 0), shape.get("end", 180),
                fill=outline or fill or "#000000", width=width,
            )
        elif kind == "rect":
            draw.rectangle(points, fill=fill, outline=outline, width=width)
        elif kind == "ellipse":
            draw.ellipse(points, fill=fill, outline=outline, width=width)
        else:
            raise ValueError(f"unknown shape {kind}")
    return image


def figure_image(document: dict[str, Any]) -> Image.Image:
    if "drawing" in document:
        return drawing_figure(document["drawing"])
    return FIGURES[document["figure"]]()


FIGURES = {
    "router": router_figure,
    "warning-light": warning_light_figure,
    "assembly": assembly_figure,
}


def docx_file(target: Path, blocks: list[Any]) -> None:
    document = Document()
    for block in blocks:
        if isinstance(block, dict):
            document.add_heading(block["heading"], level=1)
        else:
            document.add_paragraph(block)
    document.save(target)


def pptx_file(target: Path, slides: list[list[str]]) -> None:
    presentation = Presentation()
    for title, body in slides:
        slide = presentation.slides.add_slide(presentation.slide_layouts[1])
        slide.shapes.title.text = title
        frame = slide.placeholders[1].text_frame
        frame.text = body
        for paragraph in frame.paragraphs:
            for run in paragraph.runs:
                run.font.size = Pt(24)
    presentation.slide_width = Inches(13.333)
    presentation.save(target)


def xlsx_file(target: Path, sheet: str, rows: list[list[str]]) -> None:
    workbook = openpyxl.Workbook()
    worksheet = workbook.active
    worksheet.title = sheet
    for row in rows:
        worksheet.append(row)
    workbook.save(target)


def html_file(target: Path, title: str, blocks: list[Any]) -> None:
    body = []
    for block in blocks:
        if isinstance(block, dict):
            body.append(f"<h1>{html.escape(block['heading'])}</h1>")
        else:
            body.append(f"<p>{html.escape(block)}</p>")
    target.write_text(
        '<!doctype html><html lang="es"><head><meta charset="utf-8">'
        f"<title>{html.escape(title)}</title></head><body>{''.join(body)}</body></html>\n",
        encoding="utf-8",
    )


def markdown_file(target: Path, blocks: list[Any]) -> None:
    lines = []
    for block in blocks:
        lines.append(f"# {block['heading']}" if isinstance(block, dict) else block)
        lines.append("")
    target.write_text("\n".join(lines), encoding="utf-8")


def paragraphs(blocks: list[Any]) -> list[Any]:
    """Blocks are headings ``{"heading": ...}`` and paragraphs, either bare
    strings or ``{"paragraph": ...}``."""
    return [
        block["paragraph"] if isinstance(block, dict) and "paragraph" in block else block
        for block in blocks
    ]


def generate(document: dict[str, Any], target: Path, language: str = "es") -> None:
    kind = document["format"]
    if "blocks" in document:
        document = {**document, "blocks": paragraphs(document["blocks"])}
    if kind == "pdf":
        text_pdf(target, document["pages"], document.get("language", language))
    elif kind == "scanned-pdf":
        image_pdf(target, [raster_page(page, 7) for page in document["pages"]])
    elif kind == "figure":
        figure_image(document).save(target, format="PNG")
    elif kind == "figure-pdf":
        image_pdf(
            target,
            [figure_image(document)],
            footer=None if "drawing" in document else "Página 1 — Figura 7",
        )
    elif kind == "docx":
        docx_file(target, document["blocks"])
    elif kind == "pptx":
        pptx_file(target, document["slides"])
    elif kind == "xlsx":
        xlsx_file(target, document["sheet"], document["rows"])
    elif kind == "html":
        html_file(target, document["title"], document["blocks"])
    elif kind == "markdown":
        markdown_file(target, document["blocks"])
    else:
        raise ValueError(f"unknown format {kind}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack", type=Path, default=PACK)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    pack = json.loads(args.pack.read_text(encoding="utf-8"))
    args.out.mkdir(parents=True, exist_ok=True)
    files = []
    for document in pack["documents"]:
        target = args.out / document["file"]
        generate(document, target, pack.get("language", "es"))
        files.append(
            {
                "id": document["id"],
                "file": document["file"],
                "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
                "bytes": target.stat().st_size,
            }
        )
    manifest = {
        "pack": str(args.pack.relative_to(ROOT)).replace("\\", "/")
        if args.pack.is_relative_to(ROOT)
        else args.pack.name,
        "packSha256": hashlib.sha256(args.pack.read_bytes()).hexdigest(),
        "files": files,
    }
    (args.out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"out": str(args.out), "files": len(files)}))


if __name__ == "__main__":
    main()
