import { describe, expect, it } from "vitest";
import {
  splitExplicitTwoQuestionClauses,
  assembleTwoClauseNativeEvidence,
  rankFrozenSourcePassagesForExplicitClause,
} from "../src/s2-source-composite-coverage.js";

describe("G232 explicit two-question evidence coverage boundary", () => {
  it("G241 prioritizes already-frozen SOURCE per explicit clause without dropping or relabeling original citations", () => {
    const permit = {
      id: "SECTION1",
      text: "Devika Noor approved inspection permit IP-73 for module VM-27 on 11 March 2025.",
      original: "permit-original-sha",
    };
    const calibration = {
      id: "SECTION2",
      text: "Mara Ives calibrated module VM-27 on 7 March 2025.",
      original: "calibration-original-sha",
    };
    const input = [permit, calibration];
    const first = rankFrozenSourcePassagesForExplicitClause(
      "Who calibrated module VM-27?",
      input,
    );
    expect(first).toEqual([calibration, permit]);
    const second = rankFrozenSourcePassagesForExplicitClause(
      "Who approved its inspection permit IP-73?",
      input,
    );
    expect(second).toEqual([permit, calibration]);
    expect(input).toEqual([permit, calibration]);
    expect(first[0]).toBe(calibration);
    expect(first[1]).toBe(permit);
    // The cross-language clause has no exact relationship lexeme shared
    // with English originals; do not invent an equivalent translation.
    expect(
      rankFrozenSourcePassagesForExplicitClause(
        "¿Quién calibró el módulo VM-27?",
        input,
      ),
    ).toEqual(input);
    expect(
      rankFrozenSourcePassagesForExplicitClause(
        "Who referenced module VM-27?",
        input,
      ),
    ).toEqual(input);
    expect(rankFrozenSourcePassagesForExplicitClause("invalid", input)).toEqual(
      input,
    );
    expect(
      rankFrozenSourcePassagesForExplicitClause(
        "Who calibrated module VM-27?",
        [permit],
      ),
    ).toEqual([permit]);
  });
  it("assembles only two independently valid, non-abstaining cited clauses verbatim", () => {
    const first = {
      status: "STRUCTURALLY_VALID" as const,
      abstained: false,
      statements: [
        { text: "Mara calibrated the module.", citationId: "SECTION1" },
      ],
      promptTokens: 120,
      completionTokens: 20,
    };
    const second = {
      ...first,
      statements: [
        { text: "Devika approved its permit.", citationId: "SECTION2" },
      ],
      promptTokens: 130,
      completionTokens: 22,
    };
    const bytes = assembleTwoClauseNativeEvidence([first, second]);
    expect(bytes).not.toBeNull();
    const envelope = JSON.parse(new TextDecoder().decode(bytes!));
    expect(envelope.prompt_eval_count).toBe(130);
    expect(envelope.eval_count).toBe(42);
    expect(JSON.parse(envelope.message.content)).toEqual({
      statements: [...first.statements, ...second.statements],
      abstained: false,
    });
  });
  it("withholds all claims when either clause abstains, has an unverified shape, or duplicates claims", () => {
    const good = {
      status: "STRUCTURALLY_VALID" as const,
      abstained: false,
      statements: [{ text: "Mara calibrated it.", citationId: "SECTION1" }],
      promptTokens: 50,
      completionTokens: 10,
    };
    expect(
      assembleTwoClauseNativeEvidence([
        good,
        { ...good, abstained: true, statements: [] },
      ]),
    ).toBeNull();
    expect(
      assembleTwoClauseNativeEvidence([good, { ...good, status: "REJECTED" }]),
    ).toBeNull();
    expect(assembleTwoClauseNativeEvidence([good, good])).toBeNull();
    expect(assembleTwoClauseNativeEvidence([good])).toBeNull();
    expect(
      assembleTwoClauseNativeEvidence([
        good,
        { ...good, statements: [{ text: "Unbound", citationId: "INJECTED" }] },
      ]),
    ).toBeNull();
  });
  it("separates two independent English interrogatives without rewriting either fact", () => {
    expect(
      splitExplicitTwoQuestionClauses(
        "Who calibrated module VM-27 and who approved its inspection permit IP-73?",
      ),
    ).toEqual([
      "Who calibrated module VM-27?",
      "who approved its inspection permit IP-73?",
    ]);
  });

  it("separates Spanish interrogatives preserving original words and accents", () => {
    expect(
      splitExplicitTwoQuestionClauses(
        "¿Quién calibró el módulo VM-27 y quién aprobó su permiso de inspección IP-73?",
      ),
    ).toEqual([
      "¿Quién calibró el módulo VM-27?",
      "quién aprobó su permiso de inspección IP-73?",
    ]);
  });

  it.each([
    "Did Devika approve permit IP-73 because Mara calibrated VM-27?",
    "Who calibrated the module and why did the permit get approved?",
    "Who inspected VM-27?",
    "Who calibrated VM-27 and who approved the permit and who signed the log?",
    "Who calibrated VM-27; who approved the permit?",
    "Who calibrated VM-27 and approved the permit?",
    "Who changed the data and when?",
    "Who changed the data\nand who verified it?",
  ])(
    "refuses to infer clause coverage from unsafe or unstructured questions: %s",
    (q) => {
      expect(splitExplicitTwoQuestionClauses(q)).toBeNull();
    },
  );

  it("rejects oversized input without interpreting or mutating it", () => {
    expect(
      splitExplicitTwoQuestionClauses(
        "Who " + "calibrated ".repeat(60) + " and who approved a permit?",
      ),
    ).toBeNull();
  });
});
