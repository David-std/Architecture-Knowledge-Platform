# ADR 0008 — A visual page retrieval channel

- **Status:** Accepted. On in `.env.example` and in the team node since 2026-12-29 ([what was measured](#what-was-measured-before-turning-it-on)).
- **Date:** 2026-12-09.

## Context

AKP reads PDF, DOCX and images by extracting their text (OCR when needed) with page and row locators, so text inside them is searchable and citable. What it cannot find is meaning carried by pixels: an architecture diagram whose boxes have little text, a sequence diagram, a screenshot, a chart, an ultrasound atlas figure. A known design renders every PDF page at 150 DPI, embeds the page image with SigLIP (768 dimensions) into pgvector and stores the images in object storage, so a text query finds the visually matching page. Engineering documentation has the same gap: diagrams and figures.

That design has known limits. A page is one vector, so a small figure on a text-heavy page is diluted. SigLIP's text tower takes short queries, so a precise question about a paragraph retrieves poorly. A page hit has no citation beyond the page.

AKP already has one visual path: when an administrator configures a vision model (`AKP_VISION_ENDPOINT`), the OCR adapter gives each image page a generated description, labelled as generated and removable in review, that is indexed as text. It covers image sources and scanned pages, not figures inside digital PDFs, and it finds an image only through words a model chose to write.

## Decision

Add a visual channel beside the lexical and text-vector channels, improving on page-only embedding:

1. **What is embedded.** Every rendered page of a PDF (150 DPI) and every standalone image source, plus each figure region the extractor already detects (cropped from the page), so a figure is not diluted by its page's text.
2. **Model.** A SigLIP-family image–text encoder behind the existing provider port, selected per space like other model roles. The default candidate is a multilingual SigLIP 2 checkpoint, so Spanish queries reach English diagrams. Weights are pinned by version and license-reviewed before any deployment uses them.
3. **Where it runs.** An optional `visual` extra of the extractor service renders pages and embeds images. The API embeds the query with the same model's text tower through the same service. The example settings and the container image bring it; `AKP_VISUAL_ENABLED=false` turns it off.
4. **Storage.** Rendered page and figure images go to the existing object store, keyed by source hash, page and region. Their vectors go to a pgvector table keyed the same way, with the source's vault and permissions, so retrieval enforces the same scope as every other channel.
5. **Descriptions for figures too.** Figure regions of digital PDFs go through the existing vision describer when it is configured, so a figure is findable both by appearance (this channel) and by words (its generated description), with one implementation of each.
6. **Results and citations.** A visual hit is the page or figure with its source, page and region locator, shown as an image in Web and returned to agents with the extracted text of that page or figure. It enters fusion as its own channel, so its contribution is visible in traces. It never becomes an answer claim by itself: the Writer still cites text, and a figure-only hit is offered as "see figure" evidence.

## Evidence before default

A new, sealed mixed-format set (PDF with tables and diagrams, scanned pages, DOCX, PNG diagrams; English and Spanish questions, some answerable only from a figure), written before any run. Arms: manual search (an agent with file tools, which cannot read binaries), AKP text-only, AKP text + visual. The channel becomes a default only if text + visual is more accurate than text-only at equal or lower cost, with no increase in wrong answers.

## What was measured before turning it on

Two sets made for this. The first, to choose with, has 236 pages, 56 of them with a diagram, a chart or a photograph; the second, to confirm, 155 pages and 35 drawings. Each drawing is asked for in Spanish and in English (112 and 70 questions), and 400 questions about texts show how often a picture comes when none was wanted. SigLIP 2 base, 224 pixels, on a processor.

- **A drawing on its own is found better than its page.** The right page came first for 80 questions in 100 with whole pages, and for 89 with each drawing cut out. The page around it is left out: with it the same questions had an image they did not need twice as often. The drawings are now found in the image of the page, so a scan has them too: 55 of 56 were found, and none was invented in 180 pages of text.
- **Pages of text are not embedded.** They are found by their words, and their images only took places from the drawings. Those embedded are the pages with something drawn and those that could not be read well.
- **A picture has to be clearly alike.** Every image looks a little like every question. A page counts when it looks like the question more than a plain page of words does, by a margin (`AKP_VISUAL_MATCH_MARGIN`, 0.065). With it, on the set kept apart, the right page came first for 83 questions in 100, and among the three shown for 86, about a drawing, and 1 question in 100 about the text got a picture it did not need.
- **It takes its place in the list.** Up to three pages take turns with the passages. They were weighted so low that they practically never reached the first results, and the reader of passages judged them by a text they do not have.
- **Time.** 0.11 seconds for each page and 0.2 for each image on a processor, once, when the document is added.

What is still missing is the sealed set of mixed formats this decision asked for, with the answers written and judged. Until it exists, what is known is that the right page is found, not that the answers get better.

## Consequences

Ingestion of PDFs gains a render-and-embed step (GPU recommended, CPU possible) and storage for page images. Retrieval gains one channel with its own latency. Documents without visual content are unaffected.
