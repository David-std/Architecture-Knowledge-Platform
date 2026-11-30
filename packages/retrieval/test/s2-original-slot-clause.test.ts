import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { selectS2OriginalSlotClause } from "../src/s2-original-slot-clause.js";
import type { S2OriginalClauseWitnessInput } from "../src/s2-original-clause-witness.js";
const hash = (s: string) =>
  createHash("sha256").update(s, "utf8").digest("hex");
function frozen(question: string, body: string): S2OriginalClauseWitnessInput {
  const scopeId = "current-scoped-vault";
  const sourceSha256 = hash(body);
  return {
    question,
    scopeId,
    authorizedOriginals: [
      {
        scopeId,
        documentId: "document",
        revision: "rev-current",
        sourceSha256,
        originalText: body,
      },
    ],
    window: {
      scopeId,
      documentId: "document",
      revision: "rev-current",
      sourceSha256,
      startUtf16: 0,
      endUtf16: body.length,
      text: body,
    },
  };
}
describe("G56 role-scoped original clause candidate (no admission)", () => {
  it("binds a requested relation value to the ORIGINAL EN clause", () => {
    const f = frozen(
      "What is the service cost of ORION NIMBUS?",
      "The service cost of ORION NIMBUS is 30 credits.",
    );
    const r = selectS2OriginalSlotClause(f);
    expect(r).toMatchObject({
      status: "SOURCE_CLAUSE_CANDIDATE",
      evidenceAdmitted: false,
      productionEnabled: false,
      postInferenceAuthorizationRechecked: false,
      candidate: {
        role: "RELATION_VALUE",
        matchedBoundArguments: 2,
        originalBound: true,
        fullQuestionSemanticSupportVerified: false,
        evidenceAdmitted: false,
      },
    });
    expect(
      f.authorizedOriginals[0]!.originalText.slice(
        r.candidate!.startUtf16,
        r.candidate!.endUtf16,
      ),
    ).toBe(r.candidate!.text);
  });
  it("binds a requested relation value in ES without translating or inventing a source", () => {
    const r = selectS2OriginalSlotClause(
      frozen(
        "¿Cuál es el costo operativo de ORION NIMBUS?",
        "El costo operativo de ORION NIMBUS es de 30 créditos.",
      ),
    );
    expect(r.status).toBe("SOURCE_CLAUSE_CANDIDATE");
    expect(r.candidate?.role).toBe("RELATION_VALUE");
  });
  it("requires requested entity anchors inside the same source clause", () => {
    const r = selectS2OriginalSlotClause(
      frozen(
        "What is the service cost of ORION NIMBUS?",
        "The service cost is 30 credits. ORION NIMBUS is an organization.",
      ),
    );
    expect(r.status).toBe("NO_ROLE_ANCHOR_CLAUSE");
    expect(r.candidate).toBeNull();
  });
  it("will not treat a quote from an unrelated document as authorized", () => {
    const f = frozen(
      "What is the service cost of ORION NIMBUS?",
      "The service cost of ORION NIMBUS is 30 credits.",
    );
    expect(() =>
      selectS2OriginalSlotClause({
        ...f,
        window: { ...f.window, revision: "rev-stale" },
      }),
    ).toThrow(/WINDOW_SOURCE_NOT_AUTHORIZED/);
  });
  it("rejects a changed original SHA before evaluating the role", () => {
    const f = frozen(
      "What is the service cost of ORION NIMBUS?",
      "The service cost of ORION NIMBUS is 30 credits.",
    );
    expect(() =>
      selectS2OriginalSlotClause({
        ...f,
        authorizedOriginals: [
          {
            ...f.authorizedOriginals[0]!,
            originalText: "Forged.",
          },
        ],
      }),
    ).toThrow(/ORIGINAL_CUSTODY_INVALID/);
  });
  it("refuses qualified negative or conditional questions in an unsafe simple slot", () => {
    for (const question of [
      "What is the service cost of ORION NIMBUS only if approved?",
      "What is the service cost of ORION NIMBUS before 2026?",
      "What is the service cost of ORION NIMBUS without access?",
      "¿Cuál es el costo operativo de ORION NIMBUS si falla?",
    ]) {
      const r = selectS2OriginalSlotClause(
        frozen(question, "The service cost of ORION NIMBUS is 30 credits."),
      );
      expect(r.status).not.toBe("SOURCE_CLAUSE_CANDIDATE");
    }
  });
  it("refuses a negated source proposition even when names and attribute overlap", () => {
    const r = selectS2OriginalSlotClause(
      frozen(
        "What is the service cost of ORION NIMBUS?",
        "The service cost of ORION NIMBUS is not recorded.",
      ),
    );
    expect(r.status).toBe("NO_ROLE_ANCHOR_CLAUSE");
  });
  it("returns an ambiguity state for two plausible clauses rather than picking one", () => {
    const r = selectS2OriginalSlotClause(
      frozen(
        "What is the service cost of ORION NIMBUS?",
        "The service cost of ORION NIMBUS is 30 credits. The service cost of ORION NIMBUS is 40 credits.",
      ),
    );
    expect(r.status).toBe("AMBIGUOUS_SOURCE_CLAUSES");
    expect(r.candidate).toBeNull();
  });
  it("does not project a question of unspecified grammar", () => {
    const r = selectS2OriginalSlotClause(
      frozen(
        "How can we prevent NIMBUS from breaking ORION?",
        "NIMBUS and ORION have been mentioned in this file.",
      ),
    );
    expect(r.status).toBe("UNPROJECTABLE_QUESTION");
  });
  it("does not claim support even when a quote is found", () => {
    const r = selectS2OriginalSlotClause(
      frozen(
        "What is the service cost of ORION NIMBUS?",
        "The service cost of ORION NIMBUS is 30 credits.",
      ),
    );
    expect(r.candidate?.fullQuestionSemanticSupportVerified).toBe(false);
    expect(r.candidate?.evidenceAdmitted).toBe(false);
    expect(r.evidenceAdmitted).toBe(false);
  });
});
