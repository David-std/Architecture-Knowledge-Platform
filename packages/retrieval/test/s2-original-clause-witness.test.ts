import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  selectS2OriginalClauseWitness,
  type S2OriginalClauseWitnessInput,
} from "../src/s2-original-clause-witness.js";

const hash = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
function fixture(
  question: string,
  originalText: string,
  start = 0,
  end = originalText.length,
): S2OriginalClauseWitnessInput {
  const original = {
    scopeId: "vault-authorized",
    documentId: "document-1",
    revision: "revision-current",
    sourceSha256: hash(originalText),
    originalText,
  };
  return {
    question,
    scopeId: original.scopeId,
    authorizedOriginals: [original],
    window: {
      scopeId: original.scopeId,
      documentId: original.documentId,
      revision: original.revision,
      sourceSha256: original.sourceSha256,
      startUtf16: start,
      endUtf16: end,
      text: originalText.slice(start, end),
    },
  };
}
function expectCandidate(input: S2OriginalClauseWitnessInput, kind: string) {
  const result = selectS2OriginalClauseWitness(input);
  expect(result).toMatchObject({
    status: "EXACT_CLAUSE_CANDIDATE",
    candidateOnly: true,
    evidenceAdmitted: false,
    productionEnabled: false,
    sourceAuthorizationRecheckedAfterSelection: false,
    candidate: {
      kind,
      sourceSha256: input.window.sourceSha256,
      originalBound: true,
      evidenceAdmitted: false,
    },
  });
  const original = input.authorizedOriginals[0]!.originalText;
  expect(
    original.slice(result.candidate!.startUtf16, result.candidate!.endUtf16),
  ).toBe(result.candidate!.text);
}

describe("G54 original SOURCE clause witness (candidate only)", () => {
  it("returns an exact SOURCE-bound English definition clause", () => {
    expectCandidate(
      fixture(
        "What is adaptive routing?",
        "Adaptive routing is the selection of a viable path based on network health.",
      ),
      "EXACT_COPULAR_DEFINITION",
    );
  });
  it("returns an exact SOURCE-bound accented Spanish definition clause", () => {
    expectCandidate(
      fixture(
        "¿Qué es un índice semántico?",
        "Un índice semántico es una estructura de búsqueda para consultas relacionadas.",
      ),
      "EXACT_COPULAR_DEFINITION",
    );
  });
  it("returns a directed English relation with a third-person verb", () => {
    expectCandidate(
      fixture("Does ORION require NIMBUS?", "ORION requires NIMBUS."),
      "EXACT_DIRECTED_RELATION",
    );
  });
  it("returns a directed Spanish relation without a synthetic translation", () => {
    expectCandidate(
      fixture("¿ORION requiere NIMBUS?", "ORION requiere NIMBUS."),
      "EXACT_DIRECTED_RELATION",
    );
  });
  it("can find a single bounded witness after a catalog sentence and a semicolon", () => {
    const text =
      "ORION and NIMBUS appear in the catalog; ORION requires NIMBUS; the register remains current.";
    const result = selectS2OriginalClauseWitness(
      fixture("Does ORION require NIMBUS?", text),
    );
    expect(result.status).toBe("EXACT_CLAUSE_CANDIDATE");
    expect(result.candidate!.text).toBe("ORION requires NIMBUS");
  });
  it("uses exact Unicode UTF-16 offsets inside a previously authorized window", () => {
    const text = "🙂 Note first.\nORION requires NIMBUS.";
    const input = fixture(
      "Does ORION require NIMBUS?",
      text,
      "🙂 Note first.\n".length,
      text.length,
    );
    expectCandidate(input, "EXACT_DIRECTED_RELATION");
    const result = selectS2OriginalClauseWitness(input);
    expect(result.candidate!.startUtf16).toBe("🙂 Note first.\n".length);
  });
  it("rejects the inverse relation even when both entities appear", () => {
    for (const [question, text] of [
      ["Does NIMBUS require ORION?", "ORION requires NIMBUS."],
      ["¿NIMBUS requiere ORION?", "ORION requiere NIMBUS."],
      [
        "Does NIMBUS require ORION?",
        "NIMBUS and ORION are in the catalog. ORION requires NIMBUS.",
      ],
      [
        "¿NIMBUS requiere ORION?",
        "NIMBUS y ORION figuran en el catálogo; ORION requiere NIMBUS.",
      ],
    ]) {
      const result = selectS2OriginalClauseWitness(fixture(question!, text!));
      expect(result.status).toBe("NO_EXACT_CLAUSE_CANDIDATE");
      expect(result.candidate).toBeNull();
    }
  });
  it("rejects a topical catalog mention and cross-clause relation assembly", () => {
    const result = selectS2OriginalClauseWitness(
      fixture(
        "Does NIMBUS require ORION?",
        "NIMBUS is a project. Reviewers require ORION for their audit.",
      ),
    );
    expect(result.status).toBe("NO_EXACT_CLAUSE_CANDIDATE");
  });
  it("rejects negated, conditional and exception-bound affirmations", () => {
    for (const text of [
      "ORION does not require NIMBUS.",
      "ORION requires NIMBUS only if the license is active.",
      "ORION requires NIMBUS unless there is a failure.",
      "ORION requires NIMBUS, except on weekends.",
      "ORION requires no NIMBUS.",
      "ORION requires NIMBUS before 2028.",
    ]) {
      expect(
        selectS2OriginalClauseWitness(
          fixture("Does ORION require NIMBUS?", text),
        ).status,
      ).toBe("NO_EXACT_CLAUSE_CANDIDATE");
    }
  });
  it("rejects an echo question inside SOURCE", () => {
    expect(
      selectS2OriginalClauseWitness(
        fixture(
          "Does ORION require NIMBUS?",
          "Does ORION require NIMBUS? A reviewer should check.",
        ),
      ).status,
    ).toBe("NO_EXACT_CLAUSE_CANDIDATE");
  });
  it("rejects ambiguous duplicate clauses instead of selecting favorably", () => {
    expect(
      selectS2OriginalClauseWitness(
        fixture(
          "Does ORION require NIMBUS?",
          "ORION requires NIMBUS. ORION requires NIMBUS.",
        ),
      ).status,
    ).toBe("AMBIGUOUS_MULTIPLE_CLAUSES");
  });
  it("rejects a substantive term-only definition without an asserted copula", () => {
    expect(
      selectS2OriginalClauseWitness(
        fixture(
          "What is adaptive routing?",
          "The catalog lists adaptive routing among other operations.",
        ),
      ).status,
    ).toBe("NO_EXACT_CLAUSE_CANDIDATE");
  });
  it("refuses partial multi-part, quantitative, temporal and negative questions", () => {
    for (const q of [
      "What is adaptive routing, and where is it deployed?",
      "When was ORION deployed in 2026?",
      "Did ORION require NIMBUS in 2026?",
      "Does ORION not require NIMBUS?",
      "How much does ORION cost?",
      "¿ORION requiere NIMBUS antes de 2026?",
      "What is the monthly cost of ORION?",
    ]) {
      const answer = selectS2OriginalClauseWitness(
        fixture(
          q,
          "ORION requires NIMBUS. Adaptive routing is a managed path.",
        ),
      );
      expect(answer.status).toBe("QUESTION_NOT_SUPPORTED_BY_NARROW_GRAMMAR");
    }
  });
  it("denies a quote from a different scope rather than trusting a retrieved hit", () => {
    const f = fixture("Does ORION require NIMBUS?", "ORION requires NIMBUS.");
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        window: { ...f.window, scopeId: "other-vault" },
      }),
    ).toThrow(/WINDOW_INVALID|WINDOW_SOURCE_NOT_AUTHORIZED/);
  });
  it("denies a stale revision and a changed SHA without fallback", () => {
    const f = fixture("Does ORION require NIMBUS?", "ORION requires NIMBUS.");
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        window: { ...f.window, revision: "stale" },
      }),
    ).toThrow(/WINDOW_SOURCE_NOT_AUTHORIZED/);
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        authorizedOriginals: [
          { ...f.authorizedOriginals[0]!, originalText: "changed" },
        ],
      }),
    ).toThrow(/ORIGINAL_CUSTODY_INVALID/);
  });
  it("denies forged excerpt text or spans, including a half-surrogate boundary", () => {
    const f = fixture(
      "Does ORION require NIMBUS?",
      "🙂 ORION requires NIMBUS.",
    );
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        window: { ...f.window, text: "ORION requires NIMBUS." },
      }),
    ).toThrow(/WINDOW_NOT_ORIGINAL_BOUND/);
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        window: {
          ...f.window,
          startUtf16: 1,
          text: f.authorizedOriginals[0]!.originalText.slice(1),
        },
      }),
    ).toThrow(/WINDOW_NOT_ORIGINAL_BOUND/);
  });
  it("denies duplicate originals and a foreign original mixed into the set", () => {
    const f = fixture("Does ORION require NIMBUS?", "ORION requires NIMBUS.");
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        authorizedOriginals: [
          f.authorizedOriginals[0]!,
          f.authorizedOriginals[0]!,
        ],
      }),
    ).toThrow(/ORIGINAL_IDENTITY_COLLISION/);
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        authorizedOriginals: [
          f.authorizedOriginals[0]!,
          { ...f.authorizedOriginals[0]!, scopeId: "other-vault" },
        ],
      }),
    ).toThrow(/ORIGINAL_CUSTODY_INVALID/);
  });
  it("fails closed on malformed UTF-16, unbounded input and missing custody", () => {
    const f = fixture("Does ORION require NIMBUS?", "ORION requires NIMBUS.");
    expect(() =>
      selectS2OriginalClauseWitness({ ...f, authorizedOriginals: [] }),
    ).toThrow(/WINDOW_SOURCE_NOT_AUTHORIZED/);
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        authorizedOriginals: [
          {
            ...f.authorizedOriginals[0]!,
            originalText: "\ud83d",
            sourceSha256: hash("\ud83d"),
          },
        ],
      }),
    ).toThrow(/ORIGINAL_CUSTODY_INVALID/);
    expect(() =>
      selectS2OriginalClauseWitness({
        ...f,
        question: "x".repeat(2049),
      }),
    ).toThrow(/INPUT_INVALID/);
  });
});
