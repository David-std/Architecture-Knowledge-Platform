"""Parser comparison on one controlled vault (S4.3); runs inside the extractor image.

usage: python document_intelligence_parser_comparison.py <vault-dir> <build-dir> <out.jsonl> [adapter ...]
Ground truth: scans -> the same pages of the clean digital PDF they were rendered from;
digital PDF / DOCX -> the source Markdown; diagrams -> the labels of their Graphviz source.
"""
from __future__ import annotations

import json
import re
import sys
import time
import traceback
from pathlib import Path

from pypdf import PdfReader
from rapidfuzz.distance import Levenshtein

sys.path.insert(0, "/app")
from app.adapters.deterministic import DeterministicTextAdapter
from app.adapters.docling_native import DoclingAdapter
from app.adapters.ocr_local import TesseractOcrAdapter
from app.ports import DocumentExtractionRequest

VAULT, BUILD, OUT = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
WANTED = sys.argv[4:] or ["deterministic", "tesseract", "docling"]
ADAPTERS = {
    "deterministic": DeterministicTextAdapter(),
    "tesseract": TesseractOcrAdapter(),
    "docling": DoclingAdapter(),
}
MEDIA = {".pdf": "application/pdf", ".png": "image/png",
         ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}


def norm(text: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[#*_`>|\-=:]+", " ", text)
    return " ".join(text.lower().split())


def md_cells(md: str) -> list[str]:
    cells = []
    for line in md.splitlines():
        if line.strip().startswith("|") and not re.fullmatch(r"[\s|:\-]+", line):
            cells += [norm(c) for c in line.strip().strip("|").split("|") if norm(c)]
    return cells


def truth(entry: dict) -> dict:
    stem = Path(entry["file"]).stem
    kind = entry["kind"]
    if kind in ("scan-png", "scan-pdf"):
        reader = PdfReader(str(BUILD / "scanpdf" / f"{stem}.pdf"))
        pages = 1 if kind == "scan-png" else min(4, len(reader.pages))
        text = "\n".join(reader.pages[i].extract_text() or "" for i in range(pages))
        return {"text": norm(text), "cells": [], "pages": pages, "labels": []}
    if kind == "diagram":
        dot = (BUILD / "dot" / f"{stem}.dot").read_text(encoding="utf-8")
        labels = [norm(x.replace("\\n", " ")) for x in re.findall(r'label\s*=\s*"((?:[^"\\]|\\.)*)"', dot)]
        return {"text": " ".join(labels), "cells": [], "pages": 1, "labels": [x for x in labels if x]}
    md = (BUILD / "src" / f"{stem}.md").read_text(encoding="utf-8")
    return {"text": norm(md), "cells": md_cells(md), "pages": entry.get("pages"), "labels": []}


def artifact_text(art) -> tuple[str, list[str], int, float]:
    items = [*art.headings, *art.paragraphs, *art.lists, *art.blocks, *art.code, *art.figures]
    parts = [i.text for i in items if i.text]
    cells = []
    for table in art.tables:
        row_cells = [*table.headers, *[c for row in table.rows for c in row]]
        cells += [norm(c) for c in row_cells if norm(c)]
        parts.append(" ".join(row_cells))
    if not parts and art.chunks:
        parts = [str(c.get("text", "")) for c in art.chunks]
    located = [i for i in items if i.locator and (i.locator.page or i.locator.paragraph or i.locator.start_char is not None)]
    loc_rate = len(located) / len(items) if items else 0.0
    return norm("\n".join(parts)), cells, len(art.pages), loc_rate


manifest = json.loads((BUILD / "manifest.json").read_text(encoding="utf-8"))
with OUT.open("a", encoding="utf-8") as out:
    for entry in manifest:
        path = VAULT / entry["file"]
        gold = truth(entry)
        for name in WANTED:
            adapter = ADAPTERS[name]
            rec = {"file": entry["file"], "kind": entry["kind"], "adapter": name}
            request = DocumentExtractionRequest(
                source_path=path, source_id=entry["file"], media_type=MEDIA[path.suffix],
                ocr_required=entry["kind"] in ("scan-png", "scan-pdf", "diagram"),
                tables=bool(gold["cells"]))
            start = time.perf_counter()
            try:
                art = adapter.extract(request)
                rec["ms"] = int((time.perf_counter() - start) * 1000)
                text, cells, pages, loc = artifact_text(art)
                gw, hw = gold["text"].split(), text.split()
                rec.update({
                    "status": "OK", "chars": len(text), "warnings": art.warnings[:5],
                    "empty": not text,
                    "cer": round(Levenshtein.normalized_distance(gold["text"], text), 4) if gold["text"] else None,
                    "wer": round(Levenshtein.normalized_distance(gw, hw), 4) if gw else None,
                    "wordRecall": round(len(set(gw) & set(hw)) / len(set(gw)), 4) if gw else None,
                    "goldCells": len(gold["cells"]),
                    "cellsStructured": sum(c in set(cells) for c in gold["cells"]),
                    "cellsInText": sum(c in text for c in gold["cells"]),
                    "tables": len(art.tables),
                    "pages": pages, "goldPages": gold["pages"],
                    "locatorRate": round(loc, 3),
                    "labelRecall": (round(sum(lbl in text for lbl in gold["labels"]) / len(gold["labels"]), 3)
                                    if gold["labels"] else None),
                })
            except Exception as error:  # noqa: BLE001 - recorded as failure transparency
                rec.update({"ms": int((time.perf_counter() - start) * 1000), "status": "ERROR",
                            "error": type(error).__name__, "message": str(error)[:300],
                            "trace": traceback.format_exc()[-400:]})
            out.write(json.dumps(rec) + "\n")
            out.flush()
            print(entry["file"], name, rec["status"], rec.get("ms"), rec.get("wer"), flush=True)
