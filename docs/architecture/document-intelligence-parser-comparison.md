# Document intelligence parser comparison (S4.3, S4.5)

This records how the deterministic extractor, Tesseract OCR and Docling compare on the _same_ controlled documents, and which provider AKP prefers for each document class. Marker and Chunkr were retired before this run (S4.6) and are not compared.

## Corpus and ground truth

64 files generated from this repository's own Markdown documents, so every file has an exact reference:

| Class            | Files | Built from                                                                         | Reference used for scoring                          |
| ---------------- | ----: | ---------------------------------------------------------------------------------- | --------------------------------------------------- |
| Digital PDF      |    24 | Markdown rendered to PDF (17 with tables)                                          | the source Markdown                                 |
| DOCX             |    16 | Markdown converted to Word                                                         | the source Markdown                                 |
| Scanned PDF      |     4 | up to four pages of a digital PDF, rasterized at 150 dpi, rotated, noised, blurred | the text of the same pages of the clean digital PDF |
| Scanned page PNG |     8 | the first page, scanned the same way                                               | the text of that page of the clean digital PDF      |
| Diagram PNG      |    12 | Graphviz diagrams whose flows appear nowhere else                                  | the node and edge labels of the Graphviz source     |

Every adapter ran on every file inside one extractor image built from `apps/extractor/Dockerfile` with the `docling-cpu` extra (Docling 2.x on CPU, Tesseract with English and Spanish data), on a 16 GB laptop without a GPU. Harness: `scripts/document_intelligence_parser_comparison.py` and its summary script; it calls each adapter directly, forcing it even where the registry would not route that file to it.

Metrics: word error rate (WER) and character error rate (CER) against the reference, word recall (share of the reference's distinct words found), table cells found as structured table output and anywhere in the text, page count against the source, the share of extracted items carrying a source locator, label recall for diagrams, per-file latency, and failures. WER and CER also count reading-order, header, footer and Markdown-syntax differences, so their absolute values are high for every adapter; compare them between adapters, and read word recall for coverage.

## Results (2026-12-13)

| Class       | Adapter       | OK        | WER med |   Word recall med | Table cells structured / in text | Pages match | Locators | Latency p50 / p95            |
| ----------- | ------------- | --------- | ------: | ----------------: | -------------------------------- | ----------- | -------: | ---------------------------- |
| Digital PDF | Deterministic | 24/24     |    0.60 |              0.86 | 0/900 / 649/900                  | 24/24       |     100% | 0.1 / 0.3 s                  |
| Digital PDF | Tesseract     | 24/24     |    0.54 |              0.95 | 0/900 / 638/900                  | 24/24       |     100% | 10.5 / 24.2 s                |
| Digital PDF | Docling       | 24/24     |    0.56 |              0.93 | 460/900 / 665/900                | 24/24       |      94% | 14.8 / 34.0 s                |
| DOCX        | Deterministic | 16/16     |    0.54 |              0.97 | 857/885 / 863/885                | n/a         |      98% | 0.1 / 0.2 s                  |
| DOCX        | Docling       | 16/16     |    0.54 |              0.98 | 857/885 / 875/885                | n/a         |   **0%** | 0.3 / 1.3 s                  |
| DOCX        | Tesseract     | 0/16      |       — |                 — | —                                | —           |        — | explicit error               |
| Scanned PDF | Deterministic | 0/4       |       — |                 — | —                                | —           |        — | `DOCUMENT_EXTRACTION_EMPTY`  |
| Scanned PDF | Tesseract     | 4/4       |    0.59 |              0.87 | —                                | 4/4         |     100% | 14.7 / 14.9 s                |
| Scanned PDF | Docling       | 4/4       |    0.61 |              0.83 | —                                | 4/4         |      95% | 19.5 / 21.5 s                |
| Scanned PNG | Deterministic | 8/8 empty |       — |                 — | —                                | —           |        — | `OCR_NOT_CONFIGURED` warning |
| Scanned PNG | Tesseract     | 8/8       |    0.56 |              0.89 | —                                | 8/8         |     100% | 1.6 / 1.8 s                  |
| Scanned PNG | Docling       | 8/8       |    0.60 |              0.86 | —                                | 8/8         |      92% | 25.4 / 32.2 s                |
| Diagram     | Tesseract     | 12/12     |    0.73 | label recall 0.45 | —                                | 12/12       |     100% | 0.5 / 0.7 s                  |
| Diagram     | Docling       | 12/12     |    0.69 | label recall 0.81 | —                                | 12/12       |      98% | 24.4 / 53.3 s                |

Failure transparency: no adapter failed silently. The deterministic extractor returns no text for an image together with the `OCR_NOT_CONFIGURED` warning, refuses a scanned PDF with `DOCUMENT_EXTRACTION_EMPTY`, and Tesseract rejects a DOCX with an explicit error. All three adapters run locally; none sends content off the machine. Cost is CPU time only.

## Preferred provider per class (S4.5)

| Class                           | Preferred                           | Alternative kept                                                | Reason                                                                                                     |
| ------------------------------- | ----------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Digital PDF, DOCX, text formats | Deterministic                       | Docling, opt-in per request or benchmark selection              | Same or near text coverage, full locators, 100–150 times faster.                                           |
| Scanned PDF and page images     | Tesseract                           | Deterministic fail-closed refusal or warning when OCR is absent | Higher word recall than Docling, full locators, 10–15 times faster per page.                               |
| Table-heavy PDF                 | Docling (opt-in)                    | Deterministic text with cells inline                            | The only adapter that returns structured table cells (460 of 900 against 0).                               |
| Diagrams                        | Tesseract plus the vision describer | Docling (opt-in)                                                | Docling reads more labels (0.81 against 0.45) at about 24 s each; the vision description carries the flow. |

This is the routing the registry already applies: the deterministic extractor by default, Tesseract when OCR is required, and Docling only when requested or selected by a benchmark (`BENCHMARK_SELECTION_REQUIRED`). OCR is never turned off to avoid licensing; Tesseract is Apache-2.0 ([license audit](third-party-license-audit.md)).

## Findings to act on

- Docling's DOCX artifacts carried no source locators in this run (the 0% above): Docling emits no provenance for Word documents. Commit `1805810d` fixes this in the native mapper, which now aligns Docling items with the Word body order and assigns the same paragraph and table locators as the deterministic extractor. The DOCX locator rate has not been re-measured since that fix; the table keeps the measured value, and Docling should stay unselected for DOCX until a re-run confirms the locators.
- Docling is the only structured-table path. Selecting it automatically for table-heavy PDFs would need a table detector in routing and its 15–34 s per PDF on CPU; that remains a per-knowledge-base choice.
- The corpus is synthetic and generated from this repository's documents; scans are simulated. Re-run the harness on representative customer documents before changing a default.
