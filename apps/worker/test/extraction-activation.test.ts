import { beforeEach, describe, expect, it } from "vitest";
import {
  providerActivationSnapshot,
  resetProviderActivations,
} from "@akp/observability";
import { recordExtractionActivation } from "../src/extraction-activation.js";
import { observedJsonModel } from "../src/model-json.js";

const counters = () =>
  providerActivationSnapshot().counters.map(
    ({ capability, provider, outcome, count }) =>
      `${capability}/${provider}/${outcome}=${count}`,
  );

describe("extraction provider activation", () => {
  beforeEach(() => resetProviderActivations());

  it("counts the routed adapter, its fallback and OCR from the routing decision", () => {
    recordExtractionActivation({
      extractor: "deterministic-baseline",
      routing: { selected_adapter: "docling" },
    });
    recordExtractionActivation({
      routing: {
        selected_adapter: "deterministic-baseline",
        fallback: true,
        ocr_required: true,
      },
    });
    recordExtractionActivation({
      routing: { selected_adapter: "tesseract-ocr", ocr_required: true },
    });
    recordExtractionActivation(null);
    expect(counters()).toEqual([
      "extraction/deterministic-baseline/FALLBACK=1",
      "extraction/deterministic-baseline/SELECTED=1",
      "extraction/docling/SELECTED=1",
      "extraction/extractor/FAILED=1",
      "extraction/tesseract-ocr/SELECTED=1",
      "ocr/deterministic-baseline/FALLBACK=1",
      "ocr/tesseract-ocr/SELECTED=1",
    ]);
  });

  it("never turns an unknown adapter string into a label", () => {
    recordExtractionActivation({
      routing: { selected_adapter: "/srv/private/contract.pdf" },
    });
    expect(counters()).toEqual(["extraction/extractor/SELECTED=1"]);
  });

  it("counts structured model calls per provider and their failures", async () => {
    const model = observedJsonModel({
      identity: { providerKind: "ANTHROPIC", model: "hosted-model" },
      complete: () => Promise.reject(new Error("MODEL_PROVIDER_529")),
    });
    await expect(model.complete("system", "document", {})).rejects.toThrow(
      "MODEL_PROVIDER_529",
    );
    expect(counters()).toEqual([
      "model-route/anthropic/FAILED=1",
      "model-route/anthropic/SELECTED=1",
    ]);
  });
});
