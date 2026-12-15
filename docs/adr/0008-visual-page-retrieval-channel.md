# ADR 0008 — A visual page retrieval channel

- **Status:** Accepted by the owner 2026-12-09 as direction; off by default until the evaluation below passes.
- **Date:** 2026-12-09.

## Context

AKP reads PDF, DOCX and images by extracting their text (OCR when needed) with page and row locators, so text inside them is searchable and citable. What it cannot find is meaning carried by pixels: an architecture diagram whose boxes have little text, a sequence diagram, a screenshot, a chart, an ultrasound atlas figure. A system the owner showed (an atlas knowledge base) renders every PDF page at 150 DPI, embeds the page image with SigLIP (768 dimensions) into pgvector and stores the images in object storage, so a text query finds the visually matching page. Engineering documentation has the same gap: diagrams and figures.

That design has known limits. A page is one vector, so a small figure on a text-heavy page is diluted. SigLIP's text tower takes short queries, so a precise question about a paragraph retrieves poorly. A page hit has no citation beyond the page.

AKP already has one visual path: when an administrator configures a vision model (`AKP_VISION_ENDPOINT`), the OCR adapter gives each image page a generated description, labelled as generated and removable in review, that is indexed as text. It covers image sources and scanned pages, not figures inside digital PDFs, and it finds an image only through words a model chose to write.

## Decision

Add a visual channel beside the lexical and text-vector channels, improving on page-only embedding:

1. **What is embedded.** Every rendered page of a PDF (150 DPI) and every standalone image source, plus each figure region the extractor already detects (cropped from the page), so a figure is not diluted by its page's text.
2. **Model.** A SigLIP-family image–text encoder behind the existing provider port, selected per space like other model roles. The default candidate is a multilingual SigLIP 2 checkpoint, so Spanish queries reach English diagrams. Weights are pinned by version and license-reviewed (S4.4) before any deployment uses them.
3. **Where it runs.** An optional `visual` extra of the extractor service renders pages and embeds images. The API embeds the query with the same model's text tower through the same service. No provider is enabled by default.
4. **Storage.** Rendered page and figure images go to the existing object store, keyed by source hash, page and region. Their vectors go to a pgvector table keyed the same way, with the source's vault and permissions, so retrieval enforces the same scope as every other channel.
5. **Descriptions for figures too.** Figure regions of digital PDFs go through the existing vision describer when it is configured, so a figure is findable both by appearance (this channel) and by words (its generated description), with one implementation of each.
6. **Results and citations.** A visual hit is the page or figure with its source, page and region locator, shown as an image in Web and returned to agents with the extracted text of that page or figure. It enters fusion as its own channel, so its contribution is visible in traces. It never becomes an answer claim by itself: the Writer still cites text, and a figure-only hit is offered as "see figure" evidence.

## Evidence before default

A new, sealed mixed-format set (PDF with tables and diagrams, scanned pages, DOCX, PNG diagrams; English and Spanish questions, some answerable only from a figure), written before any run. Arms: manual search (an agent with file tools, which cannot read binaries), AKP text-only, AKP text + visual. The channel becomes a default only if text + visual is more accurate than text-only at equal or lower cost, with no increase in wrong answers.

## Consequences

Ingestion of PDFs gains a render-and-embed step (GPU recommended, CPU possible) and storage for page images. Retrieval gains one channel with its own latency. Documents without visual content are unaffected.
