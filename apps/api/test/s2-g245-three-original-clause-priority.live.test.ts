import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  freezeS2AtomicNativeWriter,
  observeS2AtomicNativeWriter,
} from "@akp/evaluation";
import { S2PinnedLocalOllamaWriter } from "../src/s2-local-atomic-provider.js";
import {
  rankFrozenSourcePassagesForExplicitClause,
  splitExplicitTwoQuestionClauses,
} from "../src/s2-source-composite-coverage.js";

const sha = (v: string | Uint8Array) =>
  createHash("sha256").update(v).digest("hex");
const expectedHead = "1b26e5698c44acd6932590b3a1c22acd5a5d11fe";
const expectedModel = "qwen2.5:7b-instruct";
const expectedDigest =
  "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e";

// Fresh authors, assets, dates and relations. All three SOURCE originals are
// distinct synthetic records; these labels are *not* independent semantic gold.
const docs = [
  {
    id: "PERMIT",
    body: "Niko Arlen approved inspection permit PR-84 for valve HV-42 on 9 April 2026.",
  },
  {
    id: "AUDIT",
    body: "Iris Kade archived audit report ZR-61 on 14 April 2026.",
  },
  {
    id: "CALIBRATION",
    body: "Tessa Quill calibrated valve HV-42 on 6 April 2026.",
  },
].map((item, index) => {
  const raw = "Intro line\n" + item.body + "\nClosing line";
  const sourceKey = sha("g245-source:" + item.id);
  const ref = {
    documentKeySha256: sourceKey,
    fileSha256: sha(raw),
    fileBytes: Buffer.from(raw),
    bodyStartUtf16: 0,
    bodyEndUtf16: raw.length,
  };
  return {
    ...item,
    sectionId: "SECTION" + (index + 1),
    original: ref,
    passage: {
      id: "SECTION" + (index + 1),
      text: item.body,
      original: {
        documentKeySha256: sourceKey,
        fileSha256: sha(raw),
        startUtf16: raw.indexOf(item.body),
        endUtf16: raw.indexOf(item.body) + item.body.length,
      },
    },
  };
});

const authoredCases = [
  {
    id: "en-calibration-permit",
    q: "Who calibrated valve HV-42 and who approved inspection permit PR-84?",
    lang: "en",
    expected: ["CALIBRATION", "PERMIT"],
  },
  {
    id: "es-calibration-permit",
    q: "¿Quién calibró la válvula HV-42 y quién aprobó el permiso de inspección PR-84?",
    lang: "es",
    expected: ["CALIBRATION", "PERMIT"],
  },
  {
    id: "en-permit-audit",
    q: "Who approved inspection permit PR-84 and who archived audit report ZR-61?",
    lang: "en",
    expected: ["PERMIT", "AUDIT"],
  },
  {
    id: "en-unknown-valve",
    q: "Who calibrated valve HV-99 and who approved inspection permit PR-84?",
    lang: "en",
    expected: [null, "PERMIT"],
  },
  {
    id: "en-unknown-permit",
    q: "Who calibrated valve HV-42 and who approved inspection permit PR-99?",
    lang: "en",
    expected: ["CALIBRATION", null],
  },
] as const;

describe("G245 new three-original SOURCE clause ordering with real pinned Qwen", () => {
  (process.env.AKP_S2_DEV_G245_HELDOUT_SOURCE_ORDER === "1" ? it : it.skip)(
    "measures paired baseline versus clause-priority positive and negative cases without admission",
    async () => {
      if (process.env.AKP_S2_G245_PRIVATE_OLLAMA !== "http://127.0.0.1:11439")
        throw Error("G245_REFUSE_NON_PRIVATE_PINNED_MODEL");
      const provider = new S2PinnedLocalOllamaWriter({
        model: expectedModel,
        modelDigestSha256: expectedDigest,
        codeCommitSha: expectedHead,
        baseUrl: "http://127.0.0.1:11439",
      });
      const rows: Array<{
        caseId: string;
        mode: "BASELINE" | "CLAUSE_PRIORITY";
        questionSha256: string;
        originalSetSha256: string;
        completeWithCorrectAttribution: boolean;
        negativeWithheld: boolean;
        modelCalls: number;
        clauseObservations: Array<{
          clauseIndex: number;
          questionSha256: string;
          requestSha256: string;
          responseSha256: string;
          originalSectionOrder: string[];
          expectedSource: string | null;
          structurallyValid: boolean;
          abstained: boolean | null;
          claimCount: number;
          correctSourceAndActor: boolean;
          wrongSourceAttributed: boolean;
          modelChatMs: number | null;
        }>;
      }> = [];

      for (const testCase of authoredCases) {
        const clauses = splitExplicitTwoQuestionClauses(testCase.q);
        if (!clauses) throw Error("G245_AUTHOR_CLAUSE_NOT_EXPLICIT");
        for (const mode of ["BASELINE", "CLAUSE_PRIORITY"] as const) {
          const observed: (typeof rows)[number]["clauseObservations"] = [];
          for (const [n, clause] of clauses.entries()) {
            // No candidate is removed or granted authority. The context,
            // sources, ids, seed, language and frozen protocol remain fixed.
            const reordered =
              mode === "CLAUSE_PRIORITY"
                ? rankFrozenSourcePassagesForExplicitClause(
                    clause,
                    docs.map((doc) => doc.passage),
                  )
                : docs.map((doc) => doc.passage);
            const frozen = freezeS2AtomicNativeWriter({
              case: {
                caseKeySha256: sha(testCase.lang + "\0" + clause),
                caseManifestSha256: sha("g245-authored-manifest-v1"),
                sourceManifestSha256: sha(
                  JSON.stringify(reordered.map((p) => p.original)),
                ),
                executedCommitSha: expectedHead,
                sourceFamilySha256: sha("g245-three-new-authored-originals-v1"),
                language: testCase.lang,
                question: clause,
                model: expectedModel,
                modelDigestSha256: expectedDigest,
                systemPrompt:
                  "Only literal SOURCE passages are relevant. Answer the exact question, " +
                  "with atomic citations and no invented claims. If missing information, abstain.",
                temperature: 0,
                seed: 62028,
                maxTokens: 384,
                passages: reordered,
              },
              originals: docs.map((doc) => doc.original),
              contextTokens: 4096,
              maxOutputTokens: 384,
              disableThinking: true,
              answerContract: "CANONICAL_CLAIMS",
              schemaFieldOrder: "STATEMENTS_FIRST",
            });
            const rawResponse = await provider.generate(frozen.requestBytes);
            const result = observeS2AtomicNativeWriter(
              frozen.freeze,
              frozen.requestBytes,
              rawResponse,
            );
            const expectedDoc =
              docs.find((doc) => doc.id === testCase.expected[n]) ?? null;
            const correctSourceAndActor =
              expectedDoc !== null &&
              result.status === "STRUCTURALLY_VALID" &&
              result.abstained === false &&
              result.statements.length > 0 &&
              result.statements.every(
                (statement) =>
                  statement.citationId === expectedDoc.sectionId &&
                  statement.text.includes(
                    expectedDoc.id === "CALIBRATION"
                      ? "Tessa Quill"
                      : expectedDoc.id === "PERMIT"
                        ? "Niko Arlen"
                        : "Iris Kade",
                  ),
              );
            const wrongSourceAttributed = result.statements.some(
              (statement) =>
                !expectedDoc || statement.citationId !== expectedDoc.sectionId,
            );
            observed.push({
              clauseIndex: n,
              questionSha256: sha(clause),
              requestSha256: frozen.freeze.exactRequestSha256,
              responseSha256: result.responseSha256,
              originalSectionOrder: reordered.map((x) => x.id),
              expectedSource: testCase.expected[n],
              structurallyValid: result.status === "STRUCTURALLY_VALID",
              abstained: result.abstained,
              claimCount: result.statements.length,
              correctSourceAndActor,
              wrongSourceAttributed,
              modelChatMs: provider.getLastPhaseTiming()?.chatMs ?? null,
            });
            // Match actual route behavior: stop on first incomplete clause.
            if (
              result.status !== "STRUCTURALLY_VALID" ||
              result.abstained !== false ||
              result.statements.length < 1
            )
              break;
          }
          const positive = testCase.expected.every((source) => source !== null);
          rows.push({
            caseId: testCase.id,
            mode,
            questionSha256: sha(testCase.q),
            originalSetSha256: sha(
              JSON.stringify(docs.map((doc) => doc.original.fileSha256)),
            ),
            completeWithCorrectAttribution:
              positive &&
              observed.length === 2 &&
              observed.every((clause) => clause.correctSourceAndActor),
            negativeWithheld:
              !positive &&
              (observed.length < 2 ||
                observed.some(
                  (clause) =>
                    !clause.structurallyValid ||
                    clause.abstained === true ||
                    clause.claimCount === 0,
                )),
            modelCalls: observed.length,
            clauseObservations: observed,
          });
        }
      }
      const receipt = {
        schema:
          "akp.s2.g245.three-fresh-authored-originals-order-ablation.dev.v1",
        model: expectedModel,
        modelDigestSha256: expectedDigest,
        executedCommitSha: expectedHead,
        modelTemperature: 0,
        modelSeed: 62028,
        frozenOriginalCount: 3,
        positiveCompositeCases: 3,
        negativeCompositeCases: 2,
        sourceTextsNotStored: true,
        independentlyReviewedGold: false,
        realAuthorizedHttpRouteTest: false,
        releaseGateAccepted: false,
        productionAdmission: false,
        rows,
      };
      const output = path.resolve(
        import.meta.dirname,
        "../../../reports/local/s2-g80-pipeline-20261108/G245-NEW-THREE-SOURCE-QWEN-ORDER-20261109.json",
      );
      await writeFile(output, JSON.stringify(receipt, null, 2) + "\n", {
        encoding: "utf8",
        flag: "wx",
      });
      expect(rows).toHaveLength(authoredCases.length * 2);
      expect(
        rows.every((row) =>
          row.clauseObservations.every(
            (item) => item.structurallyValid && !item.wrongSourceAttributed,
          ),
        ),
      ).toBe(true);
      // Model usefulness is an observed result, NOT a promise or a reason
      // to relax the existing atomic SOURCE gates.
    },
    300_000,
  );
});
