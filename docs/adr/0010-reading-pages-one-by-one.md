# ADR 0010 — Reading a document page by page

- **Status:** Accepted.
- **Date:** 2026-12-29.

## Context

A PDF was read in one way from its first page to its last. A digital book with a scanned cover went whole to text recognition, and its exact text was replaced by a guess. A long scan was read in one go, with a time limit that a book does not fit in. Nothing said which pages had been read well: a page that nobody could read left loose letters that looked like text of the document.

Text recognition was Tesseract. Of 60 legible pages made with a known text (Spanish and English; books, columns, tables, code and diagrams; clean, scanned, crooked, small, faint and photographed), it read 85 words in 100, and 41 in 100 of the photographed ones.

## Decision

1. **Each page on its own.** The text a page already has is used when it is good. Recognition reads the pages without text, those whose text is broken (a font that does not say its letters), and those of a scan. A page that fails does not lose the rest, and a long document goes on where it was left.
2. **RapidOCR** (PP-OCRv6 small, on ONNX Runtime, Apache-2.0) replaces Tesseract, which stays for whoever chooses it (`AKP_OCR_ENGINE=tesseract`) and where the first one is not installed. It runs on the processor, its models come inside its package, and one model reads fifty languages.
3. **The order of reading** comes from cutting the page by its white, across and down, so that columns are not mixed.
4. **The spaces** that recognition leaves out in small print are put back where the ink of the line opens as much as between its other words.
5. **Every page has a state.** `READ`, `PARTIAL`, `DOUBTFUL`, `UNREADABLE`, `PICTURE` or `BLANK`, from how sure the recognition is of all its lines, also of those it threw away, and from the ink of the page that no line read explains. `PARTIAL` is a page whose lines are right and that shows something else: a drawing, a stain, or a part that was lost. What was guessed on an unreadable page is not kept as its text.
6. **Three ways for a page**, by its state:
   - a page read well is searched by its text;
   - a partial, doubtful or unreadable one, or a picture, also goes to the model of the `IMAGE_READER` role, when the space has one: a paid service, a local model or somebody's assistant. It compares the page with what was read, writes it again if it was wrong, and says whether the page itself has to be looked at. What it writes goes **after** what was recognised, never over it, and a person approves it with the rest of the proposal. A document gives at most `AKP_PAGE_READINGS_MAX` pages, the worst first;
   - a page whose words are right and that has something drawn goes after those, for what the drawing shows and the words do not say. Its words are not the model's to touch.
   - those same pages, and every one with something drawn, are also found by their image ([ADR 0008](0008-visual-page-retrieval-channel.md)).
7. **The answer says when to look.** The record of a document keeps the pages to look at and why (`look_at_pages`). A result on one of them carries `lookAtOriginal`, and an assistant opens that page with `akp_view_source_page`.

The first evaluation is made with measures and not by a model because it is made on every page: a book of 500 pages would cost 500 calls to learn that nearly all of them are fine.

## Results

Measured on pages that were not used to tune anything ([quality](../quality.md)):

| 60 legible pages                  | Tesseract | RapidOCR |
| --------------------------------- | --------- | -------- |
| Words of the page that were read  | 85.4%     | 99.7%    |
| Words read that are right         | 89.9%     | 99.8%    |
| Words read, on photographed pages | 41.1%     | 99.4%    |

Whether a page is told apart when it was read badly. 60 pages damaged on purpose (blurred, faint, torn, small, crooked, stained, half lost), again not used to tune:

| 60 damaged pages                                           | Before | Now |
| ---------------------------------------------------------- | ------ | --- |
| Given as well read with less than 90% of their words right | 11     | 1   |

The one left had 87% of its words. The error goes to the safe side: some pages read well are also looked at, because they carry a drawing or a stain.

## Consequences

- The extractor image keeps Tesseract, for whoever chooses it.
- Known limits: handwriting, formulas and scripts other than Latin have not been measured. Docling remains the option for the cells of complex tables.
- A page that a model rewrites is generated text. It says so in the document, and the original is one step away.
