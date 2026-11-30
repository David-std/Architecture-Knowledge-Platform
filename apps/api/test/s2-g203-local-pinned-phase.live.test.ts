import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { it, expect } from "vitest";
import {
  freezeS2AtomicNativeWriter,
  observeS2AtomicNativeWriter,
} from "@akp/evaluation";
import { S2PinnedLocalOllamaWriter } from "../src/s2-local-atomic-provider.js";

/**
 * Never part of the normal test suite. Local, synthetic, bounded pinned-Qwen
 * phase experiment; NOT an RAG acceptance test or independently reviewed gold.
 * No provider content is emitted to stdout, logs, receipts or API.
 */
const enabled = process.env.AKP_S2_DEV_G203_PINNED_PHASES === "1";
const sha = (s: string | Uint8Array) =>
  createHash("sha256").update(s).digest("hex");
const model = "qwen2.5:7b-instruct";
const digest =
  "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e";
const statement = "Lia Meron inspected valve VP-31 on 8 August 2025.";
const original = "Archive start.\n" + statement + "\nArchive end.";
const start = original.indexOf(statement);
const key = sha("g203-local-probe-original");
const questions = {
  positive: "Who inspected valve VP-31?",
  negative: "Who inspected valve VP-99?",
};
const cases = [
  {
    id: "canonical-4096-positive",
    contract: "CANONICAL_CLAIMS" as const,
    ctx: 4096 as const,
    question: questions.positive,
  },
  {
    id: "canonical-8192-positive",
    contract: "CANONICAL_CLAIMS" as const,
    ctx: 8192 as const,
    question: questions.positive,
  },
  {
    id: "claims-only-4096-positive",
    contract: "CLAIMS_ONLY" as const,
    ctx: 4096 as const,
    question: questions.positive,
  },
  {
    id: "canonical-4096-negative",
    contract: "CANONICAL_CLAIMS" as const,
    ctx: 4096 as const,
    question: questions.negative,
  },
] as const;

const run = enabled ? it : it.skip;
run(
  "G203 phase-separates real pinned Ollama tags and chat for synthetic original SOURCE",
  async () => {
    if (
      process.env.AKP_S2_REAL_NATIVE_MODEL !== model ||
      process.env.AKP_S2_REAL_NATIVE_DIGEST !== digest ||
      process.env.AKP_BUILD_COMMIT_SHA !==
        "1b26e5698c44acd6932590b3a1c22acd5a5d11fe" ||
      process.env.AKP_S2_SOURCE_CLAIMS_ONLY_EVAL_ENABLED === "true" ||
      process.env.AKP_S2_CANONICAL_CLAIMS_EVAL_ENABLED === "true" ||
      process.env.AKP_S2_SOURCE_STATEMENTS_FIRST_EVAL_ENABLED === "true"
    )
      throw Error("G203_REFUSE_UNPINNED_MODEL_OR_PRODUCTION_FLAGS");
    const provider = new S2PinnedLocalOllamaWriter({
      model,
      modelDigestSha256: digest,
      codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA,
    });
    const rows: Array<{
      id: string;
      contract: string;
      numCtx: number;
      requestSha256: string;
      phase: string | null;
      pinMs: number | null;
      chatMs: number | null;
      totalMs: number | null;
      result: string;
      observationReason: string | null;
      claimCount: number;
      abstained: boolean | null;
    }> = [];
    for (const item of cases) {
      const frozen = freezeS2AtomicNativeWriter({
        answerContract: item.contract,
        ...(item.contract === "CANONICAL_CLAIMS"
          ? { schemaFieldOrder: "STATEMENTS_FIRST" as const }
          : {}),
        contextTokens: item.ctx,
        maxOutputTokens: 256,
        disableThinking: true,
        case: {
          caseKeySha256: sha("en\0" + item.question),
          caseManifestSha256: sha("g203-local-case-manifest-v1"),
          sourceManifestSha256: sha(original),
          executedCommitSha: process.env.AKP_BUILD_COMMIT_SHA,
          sourceFamilySha256: sha("g203-new-synthetic-lia-meron"),
          language: "en",
          question: item.question,
          model,
          modelDigestSha256: digest,
          systemPrompt: "Answer only directly supported original-source facts.",
          temperature: 0,
          seed: 47,
          maxTokens: 256,
          passages: [
            {
              id: "SECTION1",
              text: statement,
              original: {
                documentKeySha256: key,
                fileSha256: sha(original),
                startUtf16: start,
                endUtf16: start + statement.length,
              },
            },
          ],
        },
        originals: [
          {
            documentKeySha256: key,
            fileSha256: sha(original),
            fileBytes: Buffer.from(original),
            bodyStartUtf16: 0,
            bodyEndUtf16: original.length,
          },
        ],
      });
      let result = "NOT_INVOKED";
      let observationReason: string | null = null;
      let claimCount = 0;
      let abstained: boolean | null = null;
      try {
        const bytes = await provider.generate(frozen.requestBytes);
        const observation = observeS2AtomicNativeWriter(
          frozen.freeze,
          frozen.requestBytes,
          bytes,
        );
        result = observation.status;
        observationReason = observation.reason;
        claimCount = observation.statements.length;
        abstained = observation.abstained;
      } catch (error) {
        result =
          error instanceof DOMException &&
          ["TimeoutError", "AbortError"].includes(error.name)
            ? error.name
            : error instanceof Error &&
                /^S2_WRITER_PROVIDER_[A-Z_]+$/u.test(error.message)
              ? error.message
              : "OTHER_WITHHELD";
      }
      const timing = provider.getLastPhaseTiming();
      rows.push({
        id: item.id,
        contract: item.contract,
        numCtx: item.ctx,
        requestSha256: frozen.freeze.exactRequestSha256,
        phase: timing?.phase ?? null,
        pinMs: timing?.pinMs ?? null,
        chatMs: timing?.chatMs ?? null,
        totalMs: timing?.totalMs ?? null,
        result,
        observationReason,
        claimCount,
        abstained,
      });
    }
    const receipt = {
      schema: "akp.s2.g203.real-local-ollama-transport-phases.dev.v1",
      modelDigestSha256: digest,
      codeCommitSha: process.env.AKP_BUILD_COMMIT_SHA,
      originalSha256: sha(original),
      questionsSha256: sha(JSON.stringify(questions)),
      observationScope:
        "SYNTHETIC_ONLY_LOCAL_PROVIDER_WITHOUT_HTTP_OR_SOURCE_ACL",
      sameWriterBudgetMs: 18000,
      noTimeoutExtension: true,
      independentSemanticGold: false,
      fullClaimEntailmentVerified: false,
      productionAdmission: false,
      releaseGateAccepted: false,
      rows,
    };
    const asText = JSON.stringify(receipt, null, 2) + "\n";
    expect(asText).not.toContain(statement);
    expect(asText).not.toContain(questions.positive);
    const file = path.resolve(
      import.meta.dirname,
      "../../../reports/local/s2-g80-pipeline-20261108/G203-PINNED-OLLAMA-PHASES-20261109.json",
    );
    await writeFile(file, asText, { encoding: "utf8", flag: "wx" });
    expect(rows).toHaveLength(4);
    // A RED run is retained before failing: all provider timeouts are not success.
    expect(rows.some((x) => x.phase === "DONE")).toBe(true);
  },
  180_000,
);
