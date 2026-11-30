import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  freezeS2AtomicNativeWriter,
  observeS2AtomicNativeWriter,
} from "@akp/evaluation";
import { S2PinnedLocalOllamaWriter } from "../src/s2-local-atomic-provider.js";

const sha = (s: Uint8Array | string) =>
  createHash("sha256").update(s).digest("hex");
const model = "qwen2.5:7b-instruct";
const modelDigest =
  "845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e";
const head = "1b26e5698c44acd6932590b3a1c22acd5a5d11fe";
const mara = "Mara Ives calibrated module VM-27 on 7 March 2025.";
const devika =
  "Devika Noor approved inspection permit IP-73 for module VM-27 on 11 March 2025.";
const originals = [
  { id: "MARA", text: mara },
  { id: "DEVIKA", text: devika },
].map((v) => {
  const raw = "Intro line\n" + v.text + "\nClosing line";
  const documentKeySha256 = sha("g240-object-" + v.id);
  const fileSha256 = sha(raw);
  return {
    id: v.id,
    text: v.text,
    original: {
      documentKeySha256,
      fileSha256,
      fileBytes: Buffer.from(raw, "utf8"),
      bodyStartUtf16: 0,
      bodyEndUtf16: raw.length,
    },
    passage: {
      documentKeySha256,
      fileSha256,
      startUtf16: raw.indexOf(v.text),
      endUtf16: raw.indexOf(v.text) + v.text.length,
    },
  };
});

const enabled = process.env.AKP_S2_DEV_G240_ORDER_ABLATION === "1";
describe("G240 DEV pinned Qwen SOURCE order sensitivity (no admission)", () => {
  (enabled ? it : it.skip)(
    "compares exact-question frozen request changes caused only by original order",
    async () => {
      if (
        process.env.AKP_S2_G240_PRIVATE_OLLAMA === undefined ||
        process.env.AKP_S2_G240_PRIVATE_OLLAMA !== "http://127.0.0.1:11439"
      )
        throw Error("G240_PRIVATE_LOOPBACK_NOT_APPROVED");
      const provider = new S2PinnedLocalOllamaWriter({
        model,
        modelDigestSha256: modelDigest,
        codeCommitSha: head,
        baseUrl: "http://127.0.0.1:11439",
      });
      const en = "Who calibrated module VM-27?";
      const es = "¿Quién calibró el módulo VM-27?";
      const cases = [
        { id: "en-mara-first-1", q: en, order: [0, 1] },
        { id: "en-devika-first-1", q: en, order: [1, 0] },
        { id: "en-mara-first-2", q: en, order: [0, 1] },
        { id: "en-devika-first-2", q: en, order: [1, 0] },
        { id: "es-devika-first", q: es, order: [1, 0] },
      ] as const;
      const rows: Array<{
        id: string;
        questionSha256: string;
        exactRequestSha256: string;
        frozenOriginalOrder: string[];
        responseSha256: string;
        structuralStatus: string;
        abstained: boolean | null;
        claims: number;
        citesCalibratingSource: boolean;
        citesNonCalibratingSource: boolean;
        completedStrictClaim: boolean;
        pinMs: number | null;
        chatMs: number | null;
      }> = [];
      for (const v of cases) {
        const selected = v.order.map((n) => originals[n]!);
        const passages = selected.map((o, index) => ({
          id: "SECTION" + (index + 1),
          text: o.text,
          original: o.passage,
        }));
        const frozen = freezeS2AtomicNativeWriter({
          case: {
            caseKeySha256: sha((v.q === en ? "en" : "es") + "\0" + v.q),
            caseManifestSha256: sha("g240-methodology-no-source-change"),
            sourceManifestSha256: sha(
              JSON.stringify(passages.map((p) => p.original)),
            ),
            executedCommitSha: head,
            sourceFamilySha256: sha("g240-g227-frozen-two-originals"),
            language: v.q === en ? "en" : "es",
            question: v.q,
            model,
            modelDigestSha256: modelDigest,
            systemPrompt:
              "Only literal SOURCE passages are relevant. Answer the exact question, " +
              "with atomic citations and no invented claims. If missing information, abstain.",
            temperature: 0,
            seed: 62028,
            maxTokens: 384,
            passages,
          },
          originals: selected.map((o) => o.original),
          contextTokens: 4096,
          maxOutputTokens: 384,
          disableThinking: true,
          answerContract: "CANONICAL_CLAIMS",
          schemaFieldOrder: "STATEMENTS_FIRST",
        });
        const response = await provider.generate(frozen.requestBytes);
        const checked = observeS2AtomicNativeWriter(
          frozen.freeze,
          frozen.requestBytes,
          response,
        );
        const calibratingCitation = "SECTION" + (v.order.indexOf(0) + 1);
        const permitCitation = "SECTION" + (v.order.indexOf(1) + 1);
        const citesCalibratingSource = checked.statements.some(
          (s) =>
            s.citationId === calibratingCitation &&
            s.text.includes("Mara Ives"),
        );
        const citesNonCalibratingSource = checked.statements.some(
          (s) =>
            s.citationId === permitCitation && s.text.includes("Mara Ives"),
        );
        const phase = provider.getLastPhaseTiming();
        rows.push({
          id: v.id,
          questionSha256: sha(v.q),
          exactRequestSha256: frozen.freeze.exactRequestSha256,
          frozenOriginalOrder: selected.map((o) => o.original.fileSha256),
          responseSha256: checked.responseSha256,
          structuralStatus: checked.status,
          abstained: checked.abstained,
          claims: checked.statements.length,
          citesCalibratingSource,
          citesNonCalibratingSource,
          completedStrictClaim:
            checked.status === "STRUCTURALLY_VALID" &&
            checked.abstained === false &&
            citesCalibratingSource &&
            !citesNonCalibratingSource,
          pinMs: phase?.pinMs ?? null,
          chatMs: phase?.chatMs ?? null,
        });
      }
      // Verify exact frozen request identity is invariant across reruns, but
      // source order changes the actual request bytes. Never assert a model
      // answer must change: this is a diagnostic, not a prompt-tuning gate.
      const receipt = {
        schema: "akp.s2.g240.real-qwen-source-order-ablation.dev.v1",
        model,
        modelDigestSha256: modelDigest,
        head,
        fixedTemperature: 0,
        fixedSeed: 62028,
        fixedContextTokens: 4096,
        singleModelAtATime: true,
        sourceTextsNeverLogged: true,
        independentSemanticGold: false,
        productionAdmission: false,
        releaseGateAccepted: false,
        rows,
      };
      const output = path.resolve(
        import.meta.dirname,
        "../../../reports/local/s2-g80-pipeline-20261108/G240-FROZEN-SOURCE-ORDER-QWEN-20261109.json",
      );
      await writeFile(output, JSON.stringify(receipt, null, 2) + "\n", {
        encoding: "utf8",
        flag: "wx",
      });
      // Immutable diagnostic receipt first: all failures remain inspectable.
      expect(rows[0]!.exactRequestSha256).toBe(rows[2]!.exactRequestSha256);
      expect(rows[1]!.exactRequestSha256).toBe(rows[3]!.exactRequestSha256);
      expect(rows[0]!.exactRequestSha256).not.toBe(rows[1]!.exactRequestSha256);
      expect(
        rows.every((r) => r.structuralStatus === "STRUCTURALLY_VALID"),
      ).toBe(true);
      expect(rows.every((r) => !r.citesNonCalibratingSource)).toBe(true);
    },
    180_000,
  );
});
