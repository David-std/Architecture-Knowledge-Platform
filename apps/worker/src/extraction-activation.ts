import { recordProviderActivation } from "@akp/observability";

/** Adapters the extractor registry can select; anything else is "extractor". */
const KNOWN_EXTRACTOR_PROVIDERS = new Set([
  "deterministic-baseline",
  "pdf-by-page",
  "rapidocr",
  "tesseract-ocr",
  "docling",
  "openai-compatible-transcription",
]);
const OCR_PROVIDERS = new Set(["pdf-by-page", "rapidocr", "tesseract-ocr"]);

export function boundedExtractorProvider(value: unknown): string {
  return typeof value === "string" && KNOWN_EXTRACTOR_PROVIDERS.has(value)
    ? value
    : "extractor";
}

interface ExtractionRoutingPayload {
  extractor?: unknown;
  routing?: {
    selected_adapter?: unknown;
    fallback?: unknown;
    ocr_required?: unknown;
  };
}

/**
 * Counts one extractor call from its routing decision only: the selected
 * adapter, whether the registry fell back to the deterministic extractor and
 * whether OCR served the document. Source bytes, paths and text are never
 * read here. A failed call (HTTP error or unreadable response) counts as an
 * extraction failure of the extractor service.
 */
export function recordExtractionActivation(
  payload: ExtractionRoutingPayload | null,
): string {
  if (!payload) {
    recordProviderActivation("extraction", "extractor", "FAILED");
    return "extractor";
  }
  const provider = boundedExtractorProvider(
    payload.routing?.selected_adapter ?? payload.extractor,
  );
  recordProviderActivation("extraction", provider, "SELECTED");
  if (payload.routing?.fallback === true)
    recordProviderActivation("extraction", provider, "FALLBACK");
  if (OCR_PROVIDERS.has(provider))
    recordProviderActivation("ocr", provider, "SELECTED");
  else if (payload.routing?.ocr_required === true)
    // OCR was required but a non-OCR adapter served the document.
    recordProviderActivation("ocr", provider, "FALLBACK");
  return provider;
}
