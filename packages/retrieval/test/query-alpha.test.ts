import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { queryAlphaFeatures, queryHybridAlpha } from "../src/query-alpha.js";

const ROOT = path.resolve(import.meta.dirname, "../../..");

describe("per-query hybrid alpha", () => {
  it("recognizes identifier shapes, not words", () => {
    expect(
      queryAlphaFeatures(
        "Does PX-200 log E-4012, v2.3.1, max_retries, timeoutMs, SKU or config/app.yaml?",
      ).identifierTokens,
    ).toBe(7);
    // Hyphenated words, single capitals and plain numbers are not identifiers.
    expect(
      queryAlphaFeatures("Is the X-ray on-call rota in Lima 24 hours?"),
    ).toMatchObject({ identifierTokens: 0, numberTokens: 1 });
  });

  it("counts quoted phrases in straight, curly, guillemet and code quotes", () => {
    expect(
      queryAlphaFeatures(
        'What do "cold chain", “stock out”, «fin de serie» and `retry` mean?',
      ).quotedPhrases,
    ).toBe(4);
  });

  it("is neutral for a short question without literal anchors", () => {
    expect(queryHybridAlpha("When does the library open?")).toMatchObject({
      alpha: 0.5,
      lexicalFactor: 1,
      vectorFactor: 1,
    });
  });

  it("favours exact words for identifiers and quotes, meaning for long paraphrases", () => {
    const identifier = queryHybridAlpha(
      "What does alarm AL-305 on oven H2 mean?",
    );
    expect(identifier.alpha).toBeLessThan(0.5);
    expect(identifier.lexicalFactor).toBe(2);
    expect(identifier.vectorFactor).toBe(0.5);

    const paraphrase = queryHybridAlpha(
      "If I keep a novel two weeks too long, how much will I end up paying?",
    );
    expect(paraphrase.alpha).toBeGreaterThan(0.5);
    expect(paraphrase.lexicalFactor).toBeCloseTo(Math.SQRT1_2);
  });

  it("never moves a weight by more than a factor of two", () => {
    const extreme = queryHybridAlpha(
      'Compare "A" "B" "C" with RX-40 RX-41 RX-42 and 1 2 3 4 5 6 7 8 9 10 11 12 13',
    );
    expect(extreme.lexicalFactor).toBe(2);
    expect(extreme.vectorFactor).toBe(0.5);
  });

  it("treats the labelled identifier class as lexical and no paraphrase as more lexical than neutral", () => {
    const pack = JSON.parse(
      readFileSync(
        path.join(ROOT, "evals/generic/query-routing/development.json"),
        "utf8",
      ),
    ) as { questions: { class: string; question: string }[] };
    for (const question of pack.questions) {
      const { alpha } = queryHybridAlpha(question.question);
      if (question.class === "identifier-heavy")
        expect(alpha, question.question).toBeLessThan(0.5);
      if (question.class === "paraphrased")
        expect(alpha, question.question).toBeGreaterThanOrEqual(0.5);
    }
  });
});
